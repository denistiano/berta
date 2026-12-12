import type { Catalog } from "./catalog";
import { skeleton, hashStr } from "./text";
import { CUE_TOKENS } from "./lexicon";
import { isNumberWord } from "./numbers";

export interface Prepared { raw: string[]; sk: string[]; gaz: string[]; cue: string[]; num: boolean[] }

export function prepare(raw: string[], cat: Catalog): Prepared {
  const sk = raw.map(skeleton);
  return {
    raw, sk,
    gaz: sk.map((s) => cat.gazFlags(s)),
    cue: sk.map((s) => CUE_TOKENS.get(s) ?? ""),
    num: raw.map((r) => isNumberWord(r)),
  };
}

function shape(raw: string): string {
  if (/^\d+(\.\d+)?$/.test(raw)) return "D";
  if (/[\u0400-\u04FF]/.test(raw)) return "C";
  return "L";
}

/** Token features for the BIO tagger. */
export function tokenFeatures(p: Prepared, i: number): string[] {
  const n = p.sk.length;
  const w = (k: number) => (k < 0 ? "<s>" : k >= n ? "</s>" : p.sk[k]);
  const g = (k: number) => (k < 0 || k >= n ? "_" : p.gaz[k] + (p.num[k] ? "Q" : "") + (p.cue[k] ? "c" + p.cue[k] : ""));
  const s = p.sk[i];
  const f = [
    "b", "w=" + s, "p3=" + s.slice(0, 3), "s3=" + s.slice(-3), "s2=" + s.slice(-2), "sh=" + shape(p.raw[i]),
    "w-1=" + w(i - 1), "w+1=" + w(i + 1), "w-2=" + w(i - 2), "w+2=" + w(i + 2),
    "w-1w=" + w(i - 1) + "|" + s, "ww+1=" + s + "|" + w(i + 1),
    "g=" + g(i), "g-1=" + g(i - 1), "g+1=" + g(i + 1), "g-2=" + g(i - 2), "g+2=" + g(i + 2),
    "g-1g=" + g(i - 1) + "|" + g(i), "gg+1=" + g(i) + "|" + g(i + 1), "g-1gg+1=" + g(i - 1) + "|" + g(i) + "|" + g(i + 1),
    "len=" + Math.min(s.length, 8),
  ];
  if (i === 0) f.push("first");
  if (i === n - 1) f.push("last");
  return f;
}

/** Utterance features for the intent classifier: hashed char n-grams + words + cues. */
export function intentFeatures(p: Prepared, hasQuestionMark: boolean): string[] {
  const f: string[] = ["b"];
  const n = p.sk.length;
  const text = " " + p.sk.join(" ") + " ";
  for (let k = 3; k <= 5; k++) for (let i = 0; i + k <= text.length; i++) f.push("c" + k + "=" + text.slice(i, i + k));
  for (let i = 0; i < n; i++) {
    f.push("u=" + p.sk[i]);
    if (i + 1 < n) f.push("bi=" + p.sk[i] + "_" + p.sk[i + 1]);
  }
  f.push("f0=" + (p.sk[0] ?? "<e>"), "f01=" + (p.sk[0] ?? "") + "_" + (p.sk[1] ?? ""), "last=" + (p.sk[n - 1] ?? "<e>"));
  let items = 0, ings = 0, nums = 0;
  const gp: string[] = [];
  for (let i = 0; i < n; i++) {
    if (p.gaz[i].includes("I")) items++;
    if (p.gaz[i].includes("N")) ings++;
    if (p.num[i]) nums++;
    const sym = p.num[i] ? "Q" : p.cue[i] ? p.cue[i][0] + p.cue[i][1] : p.gaz[i] ? p.gaz[i][0] : "o";
    if (gp[gp.length - 1] !== sym) gp.push(sym);
  }
  f.push("items=" + Math.min(items, 3), "ings=" + Math.min(ings, 3), "nums=" + Math.min(nums, 2), "len=" + Math.min(n, 12));
  f.push("gp=" + gp.slice(0, 6).join(""));
  for (let i = 0; i + 1 < gp.length; i++) f.push("gb=" + gp[i] + gp[i + 1]);
  if (hasQuestionMark) f.push("QMARK");
  return f;
}

export function hashFeatures(fs: string[], D: number): number[] {
  const out = new Array<number>(fs.length);
  for (let i = 0; i < fs.length; i++) out[i] = hashStr(fs[i]) & (D - 1);
  return out;
}
