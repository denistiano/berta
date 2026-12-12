import type { Menu } from "../nlu/types";
import { BIO_LABELS, INTENTS } from "../nlu/types";
import { Catalog } from "../nlu/catalog";
import { LinearModel, Tagger, serializeLinear, loadModel, type ModelFile } from "../nlu/model";
import { prepare, tokenFeatures, intentFeatures, hashFeatures } from "../nlu/features";
import { Parser } from "../nlu/parser";
import { OrderSession, canonical } from "../nlu/session";
import { hashStr } from "../nlu/text";
import { generate, isHeldOut, mulberry32, type Sample } from "./generate";

export const INTENT_D = 1 << 13;
export const TAGGER_D = 1 << 14;

interface Ex { f: number[]; y: number }

export function trainLinear(data: Ex[], D: number, labels: string[], epochs: number, lr: number, seed = 1): LinearModel {
  const L = labels.length;
  const W = new Float64Array(D * L), U = new Float64Array(D * L), b = new Float64Array(L), ub = new Float64Array(L);
  const z = new Float64Array(L);
  const rnd = mulberry32(seed);
  const idx = data.map((_, i) => i);
  let c = 1;
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
    const eta = lr / (1 + ep * 0.5);
    for (const k of idx) {
      const ex = data[k];
      for (let y = 0; y < L; y++) z[y] = b[y];
      for (const f of ex.f) { const off = f * L; for (let y = 0; y < L; y++) z[y] += W[off + y]; }
      let m = -Infinity; for (let y = 0; y < L; y++) if (z[y] > m) m = z[y];
      let s = 0; for (let y = 0; y < L; y++) { z[y] = Math.exp(z[y] - m); s += z[y]; }
      for (let y = 0; y < L; y++) {
        const g = z[y] / s - (y === ex.y ? 1 : 0);
        if (g > -1e-3 && g < 1e-3) continue;
        const step = eta * g;
        b[y] -= step; ub[y] -= c * step;
        for (const f of ex.f) { const o = f * L + y; W[o] -= step; U[o] -= c * step; }
      }
      c++;
    }
  }
  const Wf = new Float32Array(D * L), bf = new Float32Array(L);
  for (let i = 0; i < W.length; i++) Wf[i] = W[i] - U[i] / c;
  for (let y = 0; y < L; y++) bf[y] = b[y] - ub[y] / c;
  return new LinearModel(D, labels, Wf, bf);
}

export function transitions(seqs: string[][], labels: string[]): Float32Array {
  const L = labels.length;
  const counts = new Float64Array((L + 1) * L).fill(0.1);
  const id = new Map(labels.map((l, i) => [l, i]));
  for (const s of seqs) { let prev = -1; for (const l of s) { const c = id.get(l)!; counts[(prev + 1) * L + c]++; prev = c; } }
  const out = new Float32Array((L + 1) * L);
  for (let p = -1; p < L; p++) {
    let tot = 0; for (let c = 0; c < L; c++) tot += counts[(p + 1) * L + c];
    for (let c = 0; c < L; c++) {
      const cur = labels[c], prev = p < 0 ? "O" : labels[p];
      const invalid = cur.startsWith("I-") && !(prev === "B-" + cur.slice(2) || prev === cur);
      out[(p + 1) * L + c] = invalid ? -20 : Math.log(counts[(p + 1) * L + c] / tot);
    }
  }
  return out;
}

function spans(labels: string[]): Set<string> {
  const out = new Set<string>();
  let i = 0;
  while (i < labels.length) {
    if (labels[i] === "O") { i++; continue; }
    const t = labels[i].slice(2); let j = i + 1;
    while (j < labels.length && labels[j] === "I-" + t) j++;
    out.add(i + ":" + j + ":" + t); i = j;
  }
  return out;
}

export interface EvalResult {
  n: number; intentAcc: number; slotF1: number; slotP: number; slotR: number; tokenAcc: number; itemSetF1: number; exactMatch: number;
  byFamily: Record<string, { n: number; exact: number; intent: number }>;
  confusion: Record<string, Record<string, number>>;
  failures: { text: string; family: string; got: string[]; want: string[]; act: string; intent: string }[];
}

export function evaluate(menu: Menu, file: ModelFile, data: Sample[], maxFailures = 25): EvalResult {
  const cat = new Catalog(menu);
  const parser = new Parser(cat, loadModel(file));
  let intentOk = 0, tp = 0, fp = 0, fn = 0, tokOk = 0, tokN = 0, itp = 0, ifp = 0, ifn = 0, exact = 0;
  const byFamily: EvalResult["byFamily"] = {};
  const confusion: EvalResult["confusion"] = {};
  const failures: EvalResult["failures"] = [];
  for (const s of data) {
    const p = prepare(s.tokens, cat);
    const tags = parser.tag(p);
    const pr = parser.parse(s.text);
    const it = parser.intentOf(p, /\?/.test(s.text)).act;
    const okI = pr.act === s.intent || (it === s.intent);
    if (pr.act === s.intent) intentOk++;
    (confusion[s.intent] ??= {})[pr.act] = ((confusion[s.intent] ??= {})[pr.act] ?? 0) + 1;
    void okI;
    const gs = spans(s.labels), ps = spans(tags);
    for (const x of ps) if (gs.has(x)) tp++; else fp++;
    for (const x of gs) if (!ps.has(x)) fn++;
    for (let i = 0; i < tags.length; i++) { tokN++; if (tags[i] === s.labels[i]) tokOk++; }
    const sess = new OrderSession(cat);
    sess.load(s.context);
    sess.apply(pr);
    const got = canonical(sess.order);
    const want = canonical({ lines: s.expected, notes: s.expectedNotes, unknown: Array.from({ length: s.expectedUnknown }, () => ({ uid: "", text: "", qty: 1, suggestions: [] })), status: s.expectedStatus });
    const ok = got.join("\n") === want.join("\n");
    if (ok) exact++;
    else if (failures.length < maxFailures) failures.push({ text: s.text, family: s.family, got, want, act: pr.act, intent: s.intent });
    const gi = new Set(sess.order.lines.map((l) => l.itemId)), wi = new Set(s.expected.map((l) => l.itemId));
    for (const x of gi) if (wi.has(x)) itp++; else ifp++;
    for (const x of wi) if (!gi.has(x)) ifn++;
    const f = (byFamily[s.family] ??= { n: 0, exact: 0, intent: 0 });
    f.n++; if (ok) f.exact++; if (pr.act === s.intent) f.intent++;
  }
  const P = tp / (tp + fp || 1), Rr = tp / (tp + fn || 1);
  const iP = itp / (itp + ifp || 1), iR = itp / (itp + ifn || 1);
  return {
    n: data.length, intentAcc: intentOk / data.length, slotP: P, slotR: Rr, slotF1: (2 * P * Rr) / (P + Rr || 1), tokenAcc: tokOk / tokN,
    itemSetF1: (2 * iP * iR) / (iP + iR || 1), exactMatch: exact / data.length, byFamily, confusion, failures,
  };
}

export function menuHash(menu: Menu): string { return hashStr(JSON.stringify(menu)).toString(16); }

export function trainAll(menu: Menu, opts: { n?: number; seed?: number; log?: (s: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const n = opts.n ?? 20000;
  const t0 = Date.now();
  const all = generate(menu, n, opts.seed ?? 7);
  const train = all.filter((s) => !isHeldOut(s.tid));
  const test = all.filter((s) => isHeldOut(s.tid));
  log("generated " + all.length + " utterances (" + train.length + " train / " + test.length + " held-out templates) in " + (Date.now() - t0) + " ms");
  const cat = new Catalog(menu);
  const iEx: Ex[] = [], tEx: Ex[] = [];
  const lab = new Map(BIO_LABELS.map((l, i) => [l, i]));
  for (const s of train) {
    const p = prepare(s.tokens, cat);
    iEx.push({ f: hashFeatures(intentFeatures(p, /\?/.test(s.text)), INTENT_D), y: INTENTS.indexOf(s.intent) });
    for (let i = 0; i < s.tokens.length; i++) tEx.push({ f: hashFeatures(tokenFeatures(p, i), TAGGER_D), y: lab.get(s.labels[i])! });
  }
  const t1 = Date.now();
  const intent = trainLinear(iEx, INTENT_D, INTENTS, 8, 0.25, 11);
  log("intent model: " + iEx.length + " examples, " + (Date.now() - t1) + " ms");
  const t2 = Date.now();
  const emit = trainLinear(tEx, TAGGER_D, BIO_LABELS, 8, 0.25, 13);
  const trans = transitions(train.map((s) => s.labels), BIO_LABELS);
  log("tagger: " + tEx.length + " tokens, " + (Date.now() - t2) + " ms");
  void Tagger;
  const file: ModelFile = {
    version: 1, trainedAt: new Date().toISOString(), menuHash: menuHash(menu),
    intent: serializeLinear(intent),
    tagger: { emit: serializeLinear(emit), trans: [...trans].map((x) => +x.toFixed(3)) },
    metrics: {}, stats: { trainUtterances: train.length, testUtterances: test.length, trainTokens: tEx.length, intentDim: INTENT_D, taggerDim: TAGGER_D },
  };
  const t3 = Date.now();
  const ev = evaluate(menu, file, test);
  log("held-out eval: " + (Date.now() - t3) + " ms");
  const trainEv = evaluate(menu, file, train.slice(0, 2000), 0);
  file.metrics = {
    intentAccuracy: round(ev.intentAcc), slotF1: round(ev.slotF1), slotPrecision: round(ev.slotP), slotRecall: round(ev.slotR), tokenAccuracy: round(ev.tokenAcc),
    itemSetF1: round(ev.itemSetF1), exactMatch: round(ev.exactMatch), trainExactMatch: round(trainEv.exactMatch), trainIntentAccuracy: round(trainEv.intentAcc),
  };
  return { file, ev, trainEv, train, test };
}
const round = (x: number) => Math.round(x * 10000) / 10000;
