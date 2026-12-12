import type { Catalog, ItemAlias, LinkResult } from "./catalog";
import { phraseScore } from "./catalog";
import type { LoadedModel } from "./model";
import type { Extra, Intent, Line, Subst } from "./types";
import { INTENTS } from "./types";
import { tokenize, skeleton , normalizeText } from "./text";
import { matchCue, type CueType, STOP , CUE_TOKENS } from "./lexicon";
import { parseQty, type Qty } from "./numbers";
import { prepare, tokenFeatures, intentFeatures, hashFeatures, type Prepared } from "./features";

export type MentionKind = "ITEM" | "ING" | "QTY" | "SIZE" | "NOTE" | "CUE";
export interface Mention { kind: MentionKind; start: number; end: number; raw: string[]; sk: string[]; cue?: CueType; qty?: Qty; noteId?: string; catIds?: string[] }

export interface ParsedLine extends Line { definite?: boolean; pos?: number; qtyExplicit: boolean; sizeExplicit: boolean; variantExplicit: boolean; text: string; ingAlt?: string }
export interface Floating { removals: string[]; extras: Extra[]; notes: string[]; subs: Subst[]; sizeTokens?: string[]; all: boolean; category?: string[]; dropNotes?: string[] }
export interface QuestionInfo { kind: "price" | "ingredients" | "diet" | "allergen" | "category" | "have" | "menu" | "recommend"; tag?: string; category?: string }
export interface Parse {
  text: string;
  tokens: string[];
  tags: string[];
  act: Intent;
  intentP: number;
  intentSource: "model" | "rules" | "override";
  lines: ParsedLine[];
  removeRefs: ParsedLine[];
  replaces: { from: ParsedLine; to: ParsedLine }[];
  unknown: { text: string; qty: number; suggestions: string[] }[];
  orderNotes: string[];
  floating: Floating;
  danglingQty?: Qty;
  times?: number;
  question?: QuestionInfo;
  mentions: Mention[];
  /** "направи ги три", "не две, а три": set the quantity instead of adding */
  setQty?: boolean;
  negDropped?: boolean;
  corrected?: boolean;
  /** token i is followed by a comma or other pause punctuation in the original text */
  commaAfter?: boolean[];
  /** "махни я/го/ги": gender of the referenced line */
  pronoun?: "f" | "m" | "pl" | "any";
}

let uidCounter = 0;
export function newUid(prefix = "l"): string { uidCounter++; return prefix + Date.now().toString(36).slice(-4) + uidCounter.toString(36); }

const MOD_CUES = new Set<CueType>(["REMOVE", "EXTRA", "SUBST", "DOUBLE", "SCOPE"]);

export class Parser {
  constructor(readonly cat: Catalog, readonly model: LoadedModel) {}

  intentOf(p: Prepared, hasQ: boolean): { act: Intent; p: number } {
    const r = this.model.intent.predict(hashFeatures(intentFeatures(p, hasQ), this.model.intent.D));
    return { act: r.label as Intent, p: r.p };
  }

  tag(p: Prepared): string[] {
    const feats = p.sk.map((_, i) => hashFeatures(tokenFeatures(p, i), this.model.tagger.emit.D));
    return this.model.tagger.viterbi(feats).labels;
  }

  parse(text: string): Parse {
    const raw = tokenize(text);
    const p = prepare(raw, this.cat);
    const hasQ = /\?\s*$|\?/.test(text);
    const tags = this.tag(p);
    const commas = commaMap(text, raw.length);
    // a pause always ends a span: "hold the feta, fried egg" is two ingredients
    for (let k = 0; k + 1 < tags.length; k++) if (commas[k] && tags[k + 1] === "I-ING") tags[k + 1] = "B-" + tags[k + 1].slice(2);
    const mentions = this.mentions(p, tags);
    let { act, p: ip } = raw.length ? this.intentOf(p, hasQ) : { act: "filler" as Intent, p: 1 };
    let source: Parse["intentSource"] = "model";
    if (ip < 0.55) { const r = ruleIntent(p.sk, hasQ); if (r) { act = r; source = "rules"; } }
    const res: Parse = {
      text, tokens: raw, tags, act, intentP: ip, intentSource: source,
      lines: [], removeRefs: [], replaces: [], unknown: [], orderNotes: [],
      floating: { removals: [], extras: [], notes: [], subs: [], all: false }, mentions,
    };
    res.commaAfter = commas;
    this.walk(mentions, res);
    // overrides that keep the dialogue sane when the classifier and the slots disagree
    if (act === "remove" && has(p.sk, "don't forget", "do not forget", "не забравяй", "не забравяйте") && !mentions.some((m) => m.cue === "REMOVE")) { act = res.lines.some((l) => l.definite) ? "add" : "modify"; source = "override"; }
    if ((act === "filler" || act === "greeting") && mentions[0]?.kind === "CUE" && mentions[0].cue === "REMOVE" && mentions[0].start === 0) { act = "remove"; source = "override"; }
    const strongItems = res.lines.length > 0;
    const hasFloat = res.floating.removals.length + res.floating.extras.length + res.floating.notes.length + res.floating.subs.length > 0 || !!res.floating.sizeTokens;
    if ((act === "greeting" || act === "filler" || act === "note" || act === "confirm") && strongItems) { act = "add"; source = "override"; }
    if ((act === "greeting" || act === "filler") && !strongItems && res.unknown.length) { act = "add"; source = "override"; }
    if (act === "add" && !strongItems && !res.unknown.length && !res.danglingQty && !res.removeRefs.length && !res.replaces.length) {
      if (hasFloat) { act = "modify"; source = "override"; }
      else if (res.orderNotes.length) { act = "note"; source = "override"; }
    }
    if (act === "add" && res.replaces.length && !strongItems) { act = "replace"; source = "override"; }
    // "one of them without onion" across turns
    if ((act === "add" || act === "repeat" || act === "remove") && !strongItems && !res.removeRefs.length && res.danglingQty && mentions.some((m) => m.cue === "SCOPE") && hasFloat) { act = "modify"; source = "override"; }
    // "едните без сирене", "one of them with ketchup": a partitive quantity plus modifiers edits what is there
    if ((act === "add" || act === "remove" || act === "repeat") && !strongItems && !res.removeRefs.length && res.danglingQty?.scope && hasFloat) { act = "modify"; source = "override"; }
    if (act === "add" && !strongItems && res.danglingQty && mentions.some((m) => m.cue === "SAME")) { act = "repeat"; source = "override"; }
    if (res.removeRefs.length && !strongItems && (act === "add" || act === "modify" || act === "note" || act === "filler" || act === "greeting")) { act = "remove"; source = "override"; }
    const first = firstContent(p.sk);
    if (act !== "question" && first >= 0 && QWORDS.has(p.sk[first]) && !(p.sk[first] === "ima" && p.sk[first + 1] !== "li")) { act = "question"; source = "override"; }
    if (act !== "replace" && first >= 0 && REPLACE_VERBS.has(p.sk[first]) && res.lines.length + res.removeRefs.length + res.replaces.length >= 1) { act = "replace"; source = "override"; }
    if (act !== "replace" && first >= 0 && NEGS.has(p.sk[first]) && res.lines.length + res.removeRefs.length >= 2) { act = "replace"; source = "override"; }
    if ((act === "question" || act === "remove") && strongItems && !res.removeRefs.length && startsWithAny(p.sk, first, ORDER_LEADS)) { act = "add"; source = "override"; }
    if (act !== "add" && !hasQ && strongItems && isPureOrder(p.sk, mentions)) { act = "add"; source = "override"; }
    if ((act === "modify" || act === "add") && res.lines.length === 1 && !hasFloat && MAKE_IT.some((ph) => containsPhrase(p.sk, ph))) {
      const l = res.lines[0];
      if (!l.removals.length && !l.extras.length && !l.subs.length && !l.notes.length && !l.sizeExplicit) { act = "replace"; source = "override"; }
    }
    // "make one of the cokes a large", "направи едната кола голяма": resize existing lines
    if (act !== "question" && first >= 0 && RESIZE_VERBS.has(p.sk[first]) && mentions.some((m) => m.kind === "SIZE")) {
      if (!res.lines.length && res.removeRefs.length) { res.lines = res.removeRefs; res.removeRefs = []; }
      if (res.lines.length) { act = "modify"; source = "override"; }
    }
    // the classifier says "remove" but nothing in the sentence removes anything
    if (act === "remove" && !res.removeRefs.length && !strongItems && res.floating.extras.length && !res.floating.removals.length && !mentions.some((m) => m.cue === "REMOVE")) { act = "modify"; source = "override"; }
    if ((act === "remove" || act === "replace") && res.corrected && strongItems && !res.removeRefs.length && !res.replaces.length) { act = "add"; source = "override"; }
    if ((act === "greeting" || act === "filler") && mentions.some((m) => m.kind === "NOTE" || m.kind === "SIZE")) { act = strongItems ? "add" : "modify"; source = "override"; }
    if (act === "remove" && strongItems && !res.removeRefs.length && mentions.some((m) => m.cue === "CORR") && !mentions.some((m) => m.cue === "REMOVE")) { act = "replace"; source = "override"; }
    if (act === "cancel" && res.orderNotes.length) { act = strongItems ? "add" : "note"; source = "override"; }
    // "шопска, ама не искам много лук": an item with its own modifiers is an order, not a removal
    if (act === "remove" && !res.removeRefs.length && res.lines.some((l) => l.removals.length || l.extras.length || l.subs.length)) { act = "add"; source = "override"; }
    if (res.floating.dropNotes?.length && !strongItems && act !== "question") { act = "modify"; source = "override"; }
    if (res.negDropped && (act === "replace" || act === "remove") && !res.replaces.length && !res.removeRefs.length && strongItems) { act = "add"; source = "override"; }
    // "махни таратора и дай пилешка супа"
    if (res.removeRefs.length && strongItems && mentions.some((m) => m.cue === "ORDER")) { act = "add"; source = "override"; }
    // an order with a question tacked on: add the items, answer the question too
    if (act === "question" && strongItems) {
      const qi = p.sk.findIndex((t) => QWORDS.has(t));
      const fi = Math.min(...res.lines.map((l) => l.pos ?? 99));
      const clause = qi > 0 && (res.commaAfter?.[qi - 1] || CUE_TOKENS.get(p.sk[qi - 1]) === "AND");
      if (qi > fi && clause) { act = "add"; source = "override"; res.question = questionInfo(p.sk, this.cat); }
    }
    if (act === "add" && strongItems && hasQ && !mentions.some((m) => m.kind === "QTY" || m.cue === "ORDER") && has(p.sk, "с какво е", "какво има в", "what's in", "what is in", "vegetarian", "вегетарианск", "вегетарианско ли е", "люто ли е", "is it spicy")) { act = "question"; source = "override"; }
    // a bare size follow-up: "голям", "large please"
    const contentToks = p.sk.filter((t, k) => !FILLERS.has(t) && !STOP.has(t) && !mentions.some((m) => m.kind === "CUE" && m.start <= k && k < m.end));
    if (!strongItems && !res.removeRefs.length && res.floating.sizeTokens && contentToks.length <= res.floating.sizeTokens.length && !res.floating.removals.length && !res.floating.extras.length && act !== "question" && act !== "confirm" && act !== "cancel") { act = "modify"; source = "override"; }
    // quantity corrections: "не две, а три", "направи ги три", "make it three", "една шопска стига", "just two cokes", "намали колите на две"
    {
      const qs = p.raw.map((r, k) => ({ k, q: (STOP.has(p.sk[k]) && !/\d/.test(r)) || (k > 0 && INTO.has(p.sk[k - 1]) && !QTY_VERBS.has(first >= 0 ? p.sk[first] : "")) ? null : parseQty([r]) })).filter((x) => x.q).map((x) => ({ qty: x.q! }));
      const sizeSaid = mentions.some((m) => m.kind === "SIZE");
      const firstTok = first >= 0 ? p.sk[first] : "";
      const firstRaw = p.sk[0] ?? "";
      const lastQ = qs[qs.length - 1]?.qty?.n;
      let setTo: number | undefined;
      if (qs.length >= 2 && NEGS.has(firstTok) && res.lines.length <= 1 && !res.removeRefs.length && qs[0].qty!.n !== lastQ) setTo = lastQ;
      else if (qs.length >= 1 && RESIZE_VERBS.has(firstTok) && !sizeSaid && !hasFloat && res.lines.length <= 1) setTo = lastQ;
      else if (qs.length === 1 && res.lines.length <= 1 && (has(p.sk, "стига", "стигат", "е достатъчно", "са достатъчни", "is enough", "are enough") || ONLY.has(firstTok))) setTo = lastQ;
      else if (qs.length >= 1 && res.lines.length <= 1 && QTY_VERBS.has(firstTok)) setTo = lastQ;
      else if (qs.length === 1 && res.lines.length === 1 && res.lines[0].qtyExplicit && (SORRY.has(firstTok) || SORRY.has(firstRaw)) && !mentions.some((m) => m.cue === "AND")) setTo = lastQ;
      if (setTo !== undefined && act !== "question") {
        res.setQty = true; act = "modify"; source = "override";
        for (const l of res.lines) { l.qty = setTo; l.qtyExplicit = true; }
        if (!res.lines.length) res.danglingQty = { n: setTo };
      }
    }
    // pronoun removals: "махни я", "remove it"
    if (act === "remove" && !res.removeRefs.length && !res.lines.length) {
      const pr = p.raw.map((x) => x.toLowerCase());
      res.pronoun = pr.includes("я") ? "f" : pr.includes("го") ? "m" : pr.includes("ги") || pr.includes("them") ? "pl" : undefined;
    }
    if (act === "question") res.question ??= questionInfo(p.sk, this.cat);
    res.act = act;
    res.intentSource = source;
    return res;
  }

  /** Turn BIO tags + lexicons into an ordered list of mentions. */
  mentions(p: Prepared, tags: string[]): Mention[] {
    const n = p.sk.length;
    const kind: (MentionKind | null)[] = new Array(n).fill(null);
    const spans: Mention[] = [];
    const used = new Array<boolean>(n).fill(false);
    const mk = (k: MentionKind, s: number, e: number, extra: Partial<Mention> = {}): Mention => ({ kind: k, start: s, end: e, raw: p.raw.slice(s, e), sk: p.sk.slice(s, e), ...extra });
    // 1. note phrases from the lexicon win over everything (e.g. "без глутен", "по-люто", "to go")
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      for (let len = Math.min(5, n - i); len >= 1; len--) {
        const w = p.sk.slice(i, i + len);
        if (STOP.has(w[0]) && len === 1) continue;
        const r = this.cat.linkNote(w, 0.9);
        if (r && r.start === 0 && r.end === len && r.score >= 0.9 && !(r.score < 0.999 && matchCue(p.sk, i)?.type === "REMOVE")) {
          // don't steal an item name ("люто" inside an item alias is fine to keep as note)
          spans.push(mk("NOTE", i, i + len, { noteId: r.alias.noteId }));
          for (let k = i; k < i + len; k++) used[k] = true;
          i += len - 1;
          break;
        }
      }
    }
    // 1a. multi-word fillers ("за жена ми", "трима сме") and "не махай" before the tagger can grab them
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const c = matchCue(p.sk, i);
      if (c && (c.type === "FILL" || c.type === "KEEP" || c.type === "CORR") && c.tokens.length >= 2 && !c.tokens.some((_, k) => used[i + k])) {
        spans.push(mk("CUE", i, i + c.tokens.length, { cue: c.type }));
        for (let k = i; k < i + c.tokens.length; k++) used[k] = true;
        i += c.tokens.length - 1;
      }
    }
    // 1b. category references: "салатите", "the salads"
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const w = p.raw[i].toLowerCase();
      const c = CAT_REFS[w] ?? (i > 0 && p.raw[i - 1].toLowerCase() === "the" ? CAT_REFS_EN[w] : undefined);
      if (c) { spans.push(mk("CUE", i, i + 1, { cue: "CAT", catIds: c })); used[i] = true; }
    }
    // 2. tagger spans
    let i = 0;
    while (i < n) {
      const t = tags[i];
      if (used[i] || t === "O") { i++; continue; }
      const type = t.slice(2) as MentionKind;
      let j = i + 1;
      while (j < n && !used[j] && tags[j] === "I-" + type) j++;
      const jEnd = j;
      // split off leading cue words the tagger swallowed
      let s = i;
      while (s < j) { const c = matchCue(p.sk, s); if (c && c.tokens.length <= j - s && (MOD_CUES.has(c.type) || c.type === "AND" || c.type === "NEG" || c.type === "TIMES") && type !== "QTY" && !(type === "SIZE" && c.type === "DOUBLE")) s += c.tokens.length; else break; }
      // trailing cue words that the tagger glued onto a mention ("дюнер всички")
      if (type === "ITEM" || type === "ING") {
        while (j > s) {
          let trimmed = false;
          for (let k = s; k < j; k++) {
            const c = matchCue(p.sk, k);
            if (c && k + c.tokens.length === j && c.type !== "FROM") {
              const whole = this.cat.linkItem(p.sk.slice(s, j), 0.9);
              if (whole && whole.start === 0 && whole.end === j - s && whole.alias.toks.length >= j - s) break;
              j = k; trimmed = true; break;
            }
          }
          if (!trimmed) break;
        }
      }
      if (type === "ITEM" && j - s >= 2 && p.num[j - 1] && parseQty([p.raw[j - 1]])) {
        const whole = this.cat.linkItem(p.sk.slice(s, j), 0.9);
        if (!(whole && whole.start === 0 && whole.end === j - s)) { j--; }
      }
      if ((type === "ITEM" || type === "ING") && j - s >= 3) {
        // split "шоколад и орехи" unless the whole thing is one alias ("кисело мляко с мед и орехи")
        const whole = this.cat.linkItem(p.sk.slice(s, j), 0.9);
        const single = whole && whole.start === 0 && whole.end === j - s;
        const andAt: number[] = [];
        for (let k = s + 1; k < j - 1; k++) { const c = matchCue(p.sk, k); if (c?.type === "AND" && c.tokens.length === 1) andAt.push(k); }
        if (!single && andAt.length) {
          let a = s;
          for (const k of [...andAt, j]) {
            if (k > a) { spans.push(mk(type, a, k)); for (let x = a; x < k; x++) used[x] = true; }
            if (k < j) { spans.push(mk("CUE", k, k + 1, { cue: "AND" })); used[k] = true; }
            a = k + 1;
          }
          i = jEnd; continue;
        }
      }
      if (s < j) {
        if (type === "QTY") {
          let e = s;
          while (e < j && parseQty([p.raw[e]])) e++;
          if (e === s) { const q = parseQty(p.raw.slice(s, j)); if (q) { spans.push(mk("QTY", s, j, { qty: q })); for (let k = s; k < j; k++) used[k] = true; } i = jEnd; continue; }
          const q = parseQty(p.raw.slice(s, e));
          if (q) spans.push(mk("QTY", s, e, { qty: q }));
          for (let k = s; k < e; k++) used[k] = true;
          i = jEnd; continue;
        } else if (type === "NOTE") {
          const r = this.cat.linkNote(p.sk.slice(s, j), 0.75);
          if (r) {
            spans.push(mk("NOTE", s + r.start, s + r.end, { noteId: r.alias.noteId }));
            for (let k = s + r.start; k < s + r.end; k++) used[k] = true;
          } else if (j - s === 1 && s > 0 && parseQty([p.raw[s]]) && ["CORR", "NEG", "REMOVE"].includes(matchCue(p.sk, s - 1)?.type ?? "")) {
            spans.push(mk("QTY", s, j, { qty: parseQty([p.raw[s]])! })); used[s] = true;
          } else if (sizeIn(this.cat, p.sk.slice(s, j))) {
            const k0 = p.sk.slice(s, j).findIndex((t) => !STOP.has(t) && !BE.has(t));
            spans.push(mk("SIZE", s + k0, j)); for (let k = s; k < j; k++) used[k] = true;
          } else if (p.sk.slice(s, j).some((t, k) => !STOP.has(t) && !matchCue(p.sk, s + k))) {
            spans.push(mk("NOTE", s, j, { noteId: "text:" + p.raw.slice(s, j).join(" ") }));
            for (let k = s; k < j; k++) used[k] = true;
          }
          i = jEnd; continue;
        } else if ((type === "ITEM" || type === "ING") && j - s >= 2) {
          // the tagger may glue neighbours together ("два айряна шкембе"): segment by the lexicon
          const segs = this.segment(p.sk.slice(s, j));
          if (segs.length >= 2) for (const [a, b, k] of segs) { spans.push(mk(k, s + a, s + b)); for (let x = s + a; x < s + b; x++) used[x] = true; }
          else {
            // "чай с мед" glued together: cut the span at the first modifier cue after the linked words
            const r = type === "ITEM" ? this.cat.linkItem(p.sk.slice(s, j)) : null;
            if (r && s + r.end < j) {
              for (let k = s + r.end; k < j; k++) {
                const c = matchCue(p.sk, k);
                if (c && (MOD_CUES.has(c.type) || c.type === "AND")) { j = k; break; }
              }
            }
            spans.push(mk(type, s, j)); for (let k = s; k < j; k++) used[k] = true;
          }
          i = jEnd; continue;
        } else spans.push(mk(type, s, j));
        for (let k = s; k < j; k++) used[k] = true;
      }
      i = jEnd;
    }
    // 2b. extend item spans over a neighbouring misspelt word ("шопкса салата")
    for (const m of spans) {
      if (m.kind !== "ITEM") continue;
      for (const dir of [-1, 1]) {
        const k = dir < 0 ? m.start - 1 : m.end;
        if (k < 0 || k >= n || used[k] || STOP.has(p.sk[k]) || matchCue(p.sk, k) || p.num[k] || p.sk[k].length < 4) continue;
        const s2 = dir < 0 ? k : m.start, e2 = dir < 0 ? m.end : k + 1;
        const r = this.cat.linkItem(p.sk.slice(s2, e2), 0.85);
        if (r && r.start === 0 && r.end === e2 - s2 && r.alias.toks.length >= e2 - s2) {
          used[k] = true; m.start = s2; m.end = e2; m.raw = p.raw.slice(s2, e2); m.sk = p.sk.slice(s2, e2);
        }
      }
    }
    // 3. O tokens: numbers, cues, and lexicon rescue of missed items / sizes
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      if (/^\d+(\.\d+)?$/.test(p.raw[i])) {
        // "0.5" / "0.33" are sizes when an item follows/precedes
        if (p.raw[i].includes(".")) { spans.push(mk("SIZE", i, i + 1)); used[i] = true; continue; }
        const q = parseQty([p.raw[i]]); if (q) { spans.push(mk("QTY", i, i + 1, { qty: q })); used[i] = true; continue; }
      }
      let c = matchCue(p.sk, i);
      if (c && p.raw[i].toLowerCase() === "но") c = { type: "AND", tokens: [p.sk[i]] }; // Bulgarian "but", not English "no"
      if (c && c.type === "TIMES" && /[a-z]/.test(p.raw[i]) && this.cat.linkIng([p.sk[i]], undefined, 0.99)) c = null; // "patty" is not "пъти"
      if (c) {
        let free = true;
        for (let k = i; k < i + c.tokens.length; k++) if (used[k]) free = false;
        if (free) {
          // a lone number word followed by item-ish words is a quantity, not a cue
          spans.push(mk("CUE", i, i + c.tokens.length, { cue: c.type }));
          for (let k = i; k < i + c.tokens.length; k++) used[k] = true;
          i += c.tokens.length - 1;
          continue;
        }
      }
      if (p.num[i] && !STOP.has(p.sk[i])) {
        // number words the tagger missed: only if a menu word is near
        const near = [i + 1, i + 2, i - 1, i - 2].some((k) => k >= 0 && k < n && /[IN]/.test(p.gaz[k]));
        if (near) { const q = parseQty([p.raw[i]]); if (q) { spans.push(mk("QTY", i, i + 1, { qty: q })); used[i] = true; continue; } }
      }
    }
    // item rescue: longest windows of unused, non-stop tokens that link almost exactly
    for (let i = 0; i < n; i++) {
      if (used[i] || STOP.has(p.sk[i])) continue;
      for (let len = Math.min(4, n - i); len >= 1; len--) {
        let ok = true;
        for (let k = i; k < i + len; k++) if (used[k]) ok = false;
        if (!ok) continue;
        const w = p.sk.slice(i, i + len);
        if (STOP.has(w[w.length - 1])) continue;
        const r = this.cat.linkItem(w, 0.8);
        if (r && r.start === 0 && r.end === len && (r.score >= 0.92 || w.every((t) => t.length >= 5))) { spans.push(mk("ITEM", i, i + len)); for (let k = i; k < i + len; k++) used[k] = true; i += len - 1; break; }
        const g = this.cat.linkIng(w, undefined, 0.95);
        if (g && g.start === 0 && g.end === len) { spans.push(mk("ING", i, i + len)); for (let k = i; k < i + len; k++) used[k] = true; i += len - 1; break; }
        if (len === 1) {
          const s = this.cat.linkSize(w, undefined, 0.95);
          if (s && p.gaz[i].includes("S")) { spans.push(mk("SIZE", i, i + 1)); used[i] = true; }
        }
      }
    }
    spans.sort((a, b) => a.start - b.start);
    return spans;
  }

  /** Greedy longest-match segmentation of a span into separate menu mentions. */
  segment(sk: string[]): [number, number, MentionKind][] {
    const full = this.cat.linkItem(sk);
    if (full && full.start === 0 && full.end === sk.length) return [];
    const out: [number, number, MentionKind][] = [];
    let s = 0;
    while (s < sk.length) {
      let found = false;
      for (let len = sk.length - s; len >= 1; len--) {
        const w = sk.slice(s, s + len);
        const r = this.cat.linkItem(w, 0.85);
        if (r && r.start === 0 && r.end === len) { out.push([s, s + len, "ITEM"]); s += len; found = true; break; }
      }
      if (!found) s++;
    }
    return out;
  }

  private walk(ms: Mention[], res: Parse) {
    const cat = this.cat;
    let cur = null as ParsedLine | null;
    let splitOrigin = null as ParsedLine | null;
    type Mode = "none" | "REMOVE" | "EXTRA" | "SUBST" | "SUBST_TO" | "SUBST_TO_ITEM";
    let mode: Mode = "none";
    const is = (m: Mode) => mode === m;
    let pendingQty: Qty | null = null, distrib: Qty | null = null, distribNext = false;
    let pendingSize: string[] | null = null, pendingDouble = false, pendingNotes: string[] = [];
    let ingQty: number | null = null;
    let allScope = false;
    let lastMod: { type: "remove" | "extra"; id: string; qty: number } | null = null;
    let subToCandidate: { line: ParsedLine; ing: string } | null = null;
    let substFromIng: string | null = null;
    let substFromItem = null as ParsedLine | null;
    let prevKind: MentionKind | null = null;
    let corr = false, negDrop = false, refineNext = false;
    let unk: Parse["unknown"][number] | null = null;
    const refine = (t: ParsedLine, l: ParsedLine) => {
      if (l.variantExplicit && l.variant) { t.variant = l.variant; t.variantExplicit = true; delete t.needsVariant; }
      if (l.sizeExplicit && l.size) { t.size = l.size; t.sizeExplicit = true; }
      for (const nt of l.notes) if (!t.notes.includes(nt)) t.notes.push(nt);
      cur = t; resetAfterItem();
    };

    const options = (l: ParsedLine) => {
      const it = cat.item(l.itemId);
      return new Set([...it.components, ...it.extras.map((e) => e.id), ...(it.subs?.to ?? []), ...(it.subs?.from ?? [])]);
    };
    const supports = (l: ParsedLine, ing: string, kind: "remove" | "extra") => {
      const it = cat.item(l.itemId);
      return kind === "remove" ? it.components.includes(ing) : it.extras.some((e) => e.id === ing);
    };
    const applyMod = (l: ParsedLine, type: "remove" | "extra", id: string, qty: number) => {
      if (type === "remove") { if (!l.removals.includes(id)) l.removals.push(id); }
      else { const e = l.extras.find((x) => x.id === id); if (e) e.qty = Math.max(e.qty, qty); else l.extras.push({ id, qty }); }
    };
    const applyAll = (type: "remove" | "extra", id: string, qty: number) => {
      const targets = res.lines.filter((l) => supports(l, id, type));
      if (targets.length) for (const l of targets) applyMod(l, type, id, qty);
      else if (type === "remove") { if (!res.floating.removals.includes(id)) res.floating.removals.push(id); res.floating.all = true; }
      else { res.floating.extras.push({ id, qty }); res.floating.all = true; }
    };
    const resetAfterItem = () => { mode = "none"; pendingQty = null; pendingSize = null; pendingDouble = false; pendingNotes = []; lastMod = null; allScope = false; };

    const makeLine = (link: LinkResult<ItemAlias>, m: Mention): ParsedLine => {
      const it = cat.item(link.alias.itemId);
      const q = pendingQty ?? distrib;
      const line: ParsedLine = {
        uid: newUid(), itemId: it.id, qty: q?.n ?? 1, qtyExplicit: !!q, approx: q?.approx || undefined,
        removals: [], extras: [], subs: [], notes: [...pendingNotes],
        variant: link.alias.variantId ?? it.defaultVariant, variantExplicit: !!link.alias.variantId,
        size: undefined, sizeExplicit: false, text: m.raw.join(" "), pos: m.start,
      };
      {
        const last = (m.raw[m.raw.length - 1] ?? "").toLowerCase();
        const forms = new Set([it.bg, ...it.aliases.bg].map((x) => x.toLowerCase().split(/\s+/).pop()!));
        const art = /(та|то|те|ът|ят)$/.exec(last);
        const stem = art ? last.slice(0, -art[1].length) : "";
        if ((art && (forms.has(stem) || [...forms].some((f) => f.length >= 4 && stem.length - f.length <= 2 && stem.length >= f.length && stem.startsWith(f.slice(0, -1))))) || (m.start > 0 && (res.tokens[m.start - 1] ?? "").toLowerCase() === "the")) line.definite = true;
      }
      // leftover words inside the span: maybe a size ("голяма") or a note
      let leftover = [...m.sk.slice(0, link.start), ...m.sk.slice(link.end)].filter((t) => !STOP.has(t));
      let sizeToks = pendingSize;
      if (leftover.length && it.variants?.length && !link.alias.variantId) {
        let bestV: string | null = null, bestS = 0;
        for (const v of it.variants) for (const a of [v.bg, v.en, ...v.aliases.bg, ...v.aliases.en]) {
          const sc = phraseScore(tokenize(a).map(skeleton), leftover);
          if (sc > bestS) { bestS = sc; bestV = v.id; }
        }
        if (bestV && bestS >= 0.6) { line.variant = bestV; line.variantExplicit = true; leftover = []; }
      }
      if (leftover.length) {
        const s = cat.linkSize(leftover, it.id, 0.85);
        if (s) sizeToks = leftover;
        else { const nt = cat.linkNote(leftover, 0.85); if (nt) line.notes.push(nt.alias.noteId); }
      }
      if (link.alias.sizeId) { line.size = link.alias.sizeId; line.sizeExplicit = true; }
      if (sizeToks) setSize(line, sizeToks);
      if (pendingDouble) {
        if (it.sizes?.some((s) => s.id === "double")) { line.size = "double"; line.sizeExplicit = true; }
        else if (it.sizes?.some((s) => s.id === "large")) { line.size = "large"; line.sizeExplicit = true; }
        else if (it.extras.some((e) => e.id === "patty")) line.extras.push({ id: "patty", qty: 1 });
      }
      if (!line.size && it.sizes?.length) line.size = it.defaultSize ?? it.sizes[0].id;
      line.needsVariant = !!it.requiresVariant && !line.variant || undefined;
      return line;
    };
    const setSize = (l: ParsedLine, toks: string[]) => {
      const it = cat.item(l.itemId);
      if (!it.sizes?.length) {
        const s = cat.linkSize(toks, undefined, 0.85);
        if (s && s.alias.sizeId === "double" && it.extras.some((e) => e.id === "patty")) applyMod(l, "extra", "patty", 1);
        else l.notes.push("text:" + toks.join(" "));
        return;
      }
      const s = cat.linkSize(toks, it.id, 0.85);
      if (s) { l.size = s.alias.sizeId; l.sizeExplicit = true; }
      else {
        const g = cat.linkSize(toks, undefined, 0.85);
        // map generic size words onto what this item has (e.g. "голяма" rakia -> large)
        if (g) {
          const map: Record<string, string[]> = { small: ["small", "single", "glass"], large: ["large", "double", "bottle"], double: ["double", "large"], single: ["single", "small"], medium: ["medium", "small"], glass: ["glass", "small"], bottle: ["bottle", "large"] };
          const hit = (map[g.alias.sizeId] ?? []).find((id) => it.sizes!.some((x) => x.id === id));
          if (hit) { l.size = hit; l.sizeExplicit = true; return; }
        }
        l.notes.push("text:" + toks.join(" "));
      }
    };
    const handleItem = (link: LinkResult<ItemAlias>, m: Mention) => {
      const line = makeLine(link, m);
      if (refineNext && cur && line.itemId === cur.itemId) { refineNext = false; refine(cur, line); return; }
      refineNext = false;
      if (corr && cur && res.lines.includes(cur)) {
        corr = false; res.corrected = true;
        if (line.itemId === cur.itemId && !line.qtyExplicit) { refine(cur, line); return; }
        if (!line.qtyExplicit) { line.qty = cur.qty; line.qtyExplicit = cur.qtyExplicit; }
        res.lines.splice(res.lines.indexOf(cur), 1); cur = null;
      }
      if (negDrop) { negDrop = false; res.negDropped = true; resetAfterItem(); return; }
      unk = null;
      if (is("SUBST") || is("SUBST_TO")) {
        // whole-item substitution: "фанта вместо кола" / "make it a fanta instead of the coke"
        if (cur && res.lines[res.lines.length - 1] === cur && prevKind !== null) {
          res.lines.pop();
          res.replaces.push({ from: line, to: cur });
          cur = null; resetAfterItem(); return;
        }
        substFromItem = line; mode = "SUBST_TO_ITEM"; return;
      }
      if (is("SUBST_TO_ITEM") && substFromItem) {
        res.replaces.push({ from: substFromItem, to: line });
        substFromItem = null; resetAfterItem(); cur = null; return;
      }
      if (is("REMOVE") && !cur) { res.removeRefs.push(line); resetAfterItem(); mode = "REMOVE"; return; }
      res.lines.push(line);
      cur = line; splitOrigin = null; subToCandidate = null;
      resetAfterItem();
    };
    const handleIng = (ing: string, m: Mention) => {
      const q = ingQty ?? (pendingDouble ? 2 : 1);
      ingQty = null; pendingDouble = false;
      const name = m.raw.join(" ");
      if (is("REMOVE")) {
        if (allScope) { applyAll("remove", ing, 1); lastMod = { type: "remove", id: ing, qty: 1 }; return; }
        if (!cur && unk) { unk.text += " без " + name; return; }
        if (!cur) { if (!res.floating.removals.includes(ing)) res.floating.removals.push(ing); return; }
        let target: ParsedLine | null = supports(cur, ing, "remove") ? cur : null;
        if (!target) for (let k = res.lines.length - 1; k >= 0; k--) if (supports(res.lines[k], ing, "remove")) { target = res.lines[k]; break; }
        if (target) { applyMod(target, "remove", ing, 1); lastMod = { type: "remove", id: ing, qty: 1 }; }
        else cur.notes.push("text:" + ("без ") + name);
        return;
      }
      if (is("EXTRA")) {
        if (allScope) { applyAll("extra", ing, q); lastMod = { type: "extra", id: ing, qty: q }; return; }
        if (!cur && unk) { unk.text += " + " + name; return; }
        if (!cur) { res.floating.extras.push({ id: ing, qty: q }); return; }
        const it = cat.item(cur.itemId);
        if (it.components.includes(ing) && !it.extras.some((e) => e.id === ing)) { if (q > 1 || pendingDoubleUsed) applyMod(cur, "extra", ing, q); return; }
        if (supports(cur, ing, "extra")) { applyMod(cur, "extra", ing, q); lastMod = { type: "extra", id: ing, qty: q }; return; }
        if (it.subs?.to.includes(ing)) { subToCandidate = { line: cur, ing }; return; }
        // maybe it's a side dish / another item ("кебапчета с картофи")
        const asItem = cat.linkItem(m.sk);
        if (asItem) { const saveMode = mode; mode = "none"; handleItem(asItem, m); void saveMode; return; }
        cur.notes.push("text:+ " + name);
        return;
      }
      if (is("SUBST")) {
        if (subToCandidate && cur) { cur.subs.push({ from: ing, to: subToCandidate.ing }); subToCandidate = null; mode = "none"; return; }
        substFromIng = ing; mode = "SUBST_TO"; return;
      }
      if (is("SUBST_TO")) {
        if (cur && substFromIng) cur.subs.push({ from: substFromIng, to: ing });
        else if (!cur && substFromIng) res.floating.subs.push({ from: substFromIng, to: ing });
        else if (cur) cur.notes.push("text:" + name);
        substFromIng = null; mode = "none"; return;
      }
    };
    let pendingDoubleUsed = false;

    for (let idx = 0; idx < ms.length; idx++) {
      const m = ms[idx];
      const next = ms[idx + 1];
      const prev = prevKind;
      prevKind = m.kind;
      pendingDoubleUsed = false;
      switch (m.kind) {
        case "CUE": {
          const c = m.cue!;
          if (c === "REMOVE" && m.end - m.start === 1 && NEGS.has(m.sk[0]) && res.commaAfter?.[m.end - 1] && cur && res.lines.includes(cur)) { corr = true; }
          else if (c === "REMOVE") { mode = "REMOVE"; }
          else if (c === "NEG") {
            if (is("REMOVE")) mode = "none";
            else if (cur && res.lines.includes(cur) && res.commaAfter?.[m.end - 1]) corr = true; // "кола, не, фанта"
            else if (cur && !corr && next?.kind === "ITEM") negDrop = true; // "бургер, не чийзбургер"
          }
          else if (c === "CORR") { if (cur && res.lines.includes(cur)) corr = true; negDrop = false; }
          else if (c === "ORDER") { mode = "none"; }
          else if (c === "KEEP") { if (next?.kind === "ITEM") negDrop = true; mode = "none"; }
          else if (c === "AND") { if (is("REMOVE") && !cur && unk) mode = "none"; }
          else if (c === "CAT") { if (!cur) res.floating.category = m.catIds; }
          else if (c === "FROM") { if (!cur && (res.floating.removals.length || res.floating.extras.length) && (is("REMOVE") || is("EXTRA"))) mode = "none"; }
          else if (c === "EXTRA") { if (!is("SUBST") && !is("SUBST_TO")) mode = "EXTRA"; }
          else if (c === "DOUBLE") {
            // "двойно сирене" (extra) vs "двойно кафе" (size) is decided when the next mention arrives
            pendingDouble = true; pendingDoubleUsed = true;
            if (next && (next.kind === "ING") ) mode = "EXTRA";
            if (!next && cur) { pendingDouble = false; setSize(cur, m.sk); }
          }
          else if (c === "SUBST") {
            mode = "SUBST";
            // "бургер и салата вместо картофи": the item just added is really the substitute side
            const L = res.lines.length;
            if (prev === "ITEM" && L >= 2 && cur === res.lines[L - 1]) {
              const before = res.lines[L - 2];
              const to = cat.item(before.itemId).subs?.to;
              const g = to ? cat.linkIng(tokenize(cur.text).map(skeleton), new Set(to)) : null;
              if (g) { res.lines.pop(); cur = before; subToCandidate = { line: before, ing: g.alias.ingId }; }
            }
          }
          else if (c === "SCOPE") {
            if (cur && pendingQty && cur.qty > pendingQty.n) { split(pendingQty.n); pendingQty = null; }
          }
          else if (c === "REST") {
            if (splitOrigin) {
              cur = splitOrigin;
              const nl = next?.kind === "ITEM" ? cat.linkItem(next.sk) : null;
              if (nl && nl.alias.itemId === cur.itemId) refineNext = true;
            }
          }
          else if (c === "ALL") {
            const lm = lastMod as { type: "remove" | "extra"; id: string; qty: number } | null;
            if (lm) { applyAll(lm.type, lm.id, lm.qty); lastMod = null; }
            else if (pendingNotes.length && !cur) { /* handled at end */ }
            else allScope = true;
          }
          else if (c === "DISTRIB") { if (next?.kind === "QTY") distribNext = true; }
          else if (c === "TIMES") {
            if (pendingQty && next?.kind === "ITEM") { /* "три пъти шопска" = 3 shopska */ }
            else if (pendingQty) { res.times = pendingQty.n; pendingQty = null; }
            else res.times = m.sk[0] === "tvice" || m.sk[0] === "twice" ? 2 : 1;
          }
          break;
        }
        case "QTY": {
          const q = m.qty!;
          if (distribNext) { distrib = q; distribNext = false; break; }
          refineNext = false;
          if ((is("REMOVE") || is("EXTRA")) && next?.kind === "ING") { ingQty = q.n; break; }
          if (corr && cur && res.lines.includes(cur) && next?.kind !== "ITEM") { cur.qty = q.n; cur.qtyExplicit = true; corr = false; res.corrected = true; break; }
          if (cur && res.lines.includes(cur) && (prev === "ITEM" || prev === "ING" || prev === "SIZE" || prev === "NOTE" || prev === "CUE")) {
            const nk = next?.kind;
            const modNext = next && ((nk === "CUE" && MOD_CUES.has(next.cue!)) || nk === "NOTE" || (nk === "SIZE" && ms[idx + 2]?.kind !== "ITEM"));
            // sequential subsets ("четири бургера, два без лук, един с бекон и един без майонеза") split the original line
            const base: ParsedLine = splitOrigin && cur !== splitOrigin && res.lines.includes(splitOrigin) && splitOrigin.itemId === cur.itemId ? splitOrigin : cur;
            const nl = nk === "ITEM" ? cat.linkItem(next!.sk) : null;
            const refineIt = !!nl && nl.alias.itemId === base.itemId && !!(nl.alias.variantId || nl.alias.sizeId) && (!!q.scope || !!base.needsVariant || (!base.variantExplicit && next!.sk.length === 1));
            if ((modNext || q.scope || refineIt) && q.n < base.qty) {
              cur = base;
              if (next?.kind === "CUE" && next.cue === "SCOPE") { pendingQty = q; break; }
              split(q.n); if (refineIt) refineNext = true; break;
            }
            if (base === splitOrigin && q.n === base.qty && (modNext || q.scope || refineIt || !next || (nk === "CUE" && (next.cue === "AND" || next.cue === "FILL")))) {
              cur = base; mode = "none"; if (refineIt) refineNext = true; break;
            }
            if (prev === "ITEM" && !cur.qtyExplicit && res.commaAfter?.[m.end - 1]) { cur.qty = q.n; cur.qtyExplicit = true; break; }
            if (prev === "ITEM" && !cur.qtyExplicit && (!next || (nk !== "ITEM" && nk !== "SIZE" && nk !== "ING" && !(nk === "CUE" && next.cue === "DOUBLE")))) {
              if (!(nk === "CUE" && next!.cue === "TIMES")) { cur.qty = q.n; cur.qtyExplicit = true; break; }
            }
          }
          pendingQty = q;
          if (!is("SUBST") && !is("SUBST_TO") && !is("SUBST_TO_ITEM") && !(is("REMOVE") && !cur)) mode = "none";
          break;
        }
        case "SIZE": {
          if (corr && cur) { corr = false; res.corrected = true; setSize(cur, m.sk); break; }
          const nextIsItem = next?.kind === "ITEM" || (next?.kind === "CUE" && next.cue === "DOUBLE" && ms[idx + 2]?.kind === "ITEM");
          if (nextIsItem) pendingSize = m.sk;
          else if (cur) setSize(cur, m.sk);
          else pendingSize = m.sk;
          break;
        }
        case "NOTE": {
          const id = m.noteId!;
          const def = cat.notes.get(id);
          if (is("REMOVE") && ms[idx - 1]?.kind === "CUE" && ms[idx - 1].cue === "REMOVE" && !id.startsWith("text:") && !id.startsWith("allergy")) { (res.floating.dropNotes ??= []).push(id); break; }
          if (def?.scope === "order") { if (!res.orderNotes.includes(id)) res.orderNotes.push(id); break; }
          if (cur && prev === "ITEM") { if (!cur.notes.includes(id)) cur.notes.push(id); }
          else if (next?.kind === "ITEM" || (next?.kind === "QTY" && ms[idx + 2]?.kind === "ITEM")) pendingNotes.push(id);
          else if (cur) { if (!cur.notes.includes(id)) cur.notes.push(id); }
          else res.floating.notes.push(id);
          break;
        }
        case "ITEM":
        case "ING": {
          const itemLink = cat.linkItem(m.sk);
          const inMode = is("REMOVE") || is("EXTRA") || is("SUBST") || is("SUBST_TO");
          if (inMode && cur) {
            const ingLink = cat.linkIng(m.sk, options(cur));
            if (ingLink) { handleIng(ingLink.alias.ingId, m); break; }
            if (m.kind === "ING" || !itemLink) {
              const any = cat.linkIng(m.sk);
              if (any) { handleIng(any.alias.ingId, m); break; }
            }
            if (itemLink) { handleItem(itemLink, m); break; }
            if (is("REMOVE")) cur.notes.push("text:без " + m.raw.join(" "));
            else if (is("EXTRA") && m.kind === "ITEM") { res.unknown.push({ text: m.raw.join(" "), qty: (pendingQty ?? distrib)?.n ?? 1, suggestions: cat.suggest(m.sk) }); mode = "none"; pendingQty = null; }
            else if (is("EXTRA")) cur.notes.push("text:+ " + m.raw.join(" "));
            else cur.notes.push("text:" + m.raw.join(" "));
            break;
          }
          if (inMode && !cur && !is("SUBST") && !is("SUBST_TO")) {
            const any = cat.linkIng(m.sk);
            if (any && (m.kind === "ING" || !itemLink || (itemLink.score < 0.99 && any.score >= 0.99))) {
              // floating modifier; remember the item alternative (e.g. "картофите" = fries line or fries component)
              if (is("REMOVE") && itemLink) { const l = makeLine(itemLink, m); l.ingAlt = any.alias.ingId; res.removeRefs.push(l); pendingQty = null; break; }
              handleIng(any.alias.ingId, m); break;
            }
            if (itemLink && is("REMOVE") && !any && prev === "CUE" && ms[idx - 1]?.cue === "AND" && ms[idx - 2]?.kind === "ING") { mode = "none"; handleItem(itemLink, m); break; }
            if (itemLink) {
              if (is("REMOVE")) { const l = makeLine(itemLink, m); if (any) l.ingAlt = any.alias.ingId; res.removeRefs.push(l); pendingQty = null; break; }
              handleItem(itemLink, m); break;
            }
          }
          if (itemLink) { handleItem(itemLink, m); break; }
          if (m.kind === "ING") {
            if (cur) {
              const ingLink = cat.linkIng(m.sk, options(cur));
              if (ingLink) { const sv: string = mode; mode = "EXTRA"; handleIng(ingLink.alias.ingId, m); mode = sv as typeof mode; break; }
            }
            const any = cat.linkIng(m.sk);
            if (any && !cur) { res.floating.extras.push({ id: any.alias.ingId, qty: 1 }); break; }
          }
          // unknown food: flag it, never give it a menu id
          const txt = m.raw.filter((r, k) => !STOP.has(m.sk[k])).join(" ");
          if (txt) {
            const parts: [number, number][] = []; let a = 0;
            for (let k = 0; k < m.sk.length; k++) if (res.commaAfter?.[m.start + k] && k < m.sk.length - 1) { parts.push([a, k + 1]); a = k + 1; }
            parts.push([a, m.sk.length]);
            for (const [x, y] of parts) {
              const t2 = m.raw.slice(x, y).filter((r, k) => !STOP.has(m.sk[x + k])).join(" ");
              if (t2) res.unknown.push({ text: t2, qty: x === 0 ? (pendingQty ?? distrib)?.n ?? 1 : 1, suggestions: cat.suggest(m.sk.slice(x, y)) });
            }
            unk = res.unknown[res.unknown.length - 1]; cur = null; mode = "none"; negDrop = false;
          }
          pendingQty = null;
          break;
        }
      }
    }
    if (subToCandidate) {
      const s = subToCandidate as { line: ParsedLine; ing: string };
      const it = cat.item(s.line.itemId);
      const from = it.subs?.from[0];
      if (from) s.line.subs.push({ from, to: s.ing });
    }
    if (substFromItem && !cur && res.floating.extras.length) {
      const g = cat.linkIng(tokenize(substFromItem.text).map(skeleton));
      if (g) { const x = res.floating.extras.pop()!; res.floating.subs.push({ from: g.alias.ingId, to: x.id }); substFromItem = null; }
    }
    if (substFromItem) res.removeRefs.push(substFromItem);
    if (substFromIng && !cur && res.floating.extras.length) { const x = res.floating.extras.pop()!; res.floating.subs.push({ from: substFromIng, to: x.id }); }
    if (pendingQty && !res.lines.length) res.danglingQty = pendingQty;
    if (pendingSize) { if (cur) setSize(cur, pendingSize); else res.floating.sizeTokens = pendingSize; }
    if (pendingNotes.length) { if (cur) cur.notes.push(...pendingNotes); else res.floating.notes.push(...pendingNotes); }
    if (allScope && !res.lines.length) res.floating.all = true;

    function split(k: number) {
      if (!cur) return;
      const c = cur;
      const part: ParsedLine = { ...c, uid: newUid(), qty: k, qtyExplicit: true, removals: [...c.removals], extras: c.extras.map((e) => ({ ...e })), subs: [...c.subs], notes: [...c.notes] };
      c.qty -= k;
      res.lines.push(part);
      splitOrigin = c;
      cur = part;
      mode = "none";
    }
  }
}

// ---------------- fallback rules and question typing ----------------
const FILLERS = new Set(["aaa", "a", "ami", "abe", "znachi", "mm", "ee", "eee", "um", "uh", "so", "okay", "right", "well", "oh", "o", "sorbah", "sorry", "dobre", "ok"].map(skeleton));
const QWORDS = new Set(["какво", "какви", "колко", "кое", "кои", "каква", "какъв", "имате", "има", "what", "what's", "whats", "how", "which", "do", "does", "is", "are"].map(skeleton));
const REPLACE_VERBS = new Set(["смени", "сменете", "замени", "заменете", "смениш", "change", "replace", "swap", "switch", "exchange"].map(skeleton));
const NEGS = new Set(["не", "not", "no"].map(skeleton));
const ORDER_LEADS = ["може ли", "можем ли", "може да", "can i", "can we", "could i", "could we", "may i", "may we"].map((x) => tokenize(x).map(skeleton));
function startsWithAny(sk: string[], i: number, phr: string[][]): boolean { return i >= 0 && phr.some((p) => p.every((t, k) => sk[i + k] === t)); }
const PURE_OK = new Set(["of", "the", "a", "an", "please", "моля"].map(skeleton));
const PURE_CUES = new Set<CueType>(["AND", "FILL", "EXTRA", "DISTRIB", "DOUBLE", "SCOPE", "REST", "ALL", "REMOVE", "SUBST"]);
/** Every word is a menu mention, a quantity/size/note, or a harmless connector, and no editing verb leads. */
function isPureOrder(sk: string[], ms: Mention[]): boolean {
  const cov = new Array<boolean>(sk.length).fill(false);
  let firstKind: Mention | null = null;
  for (const m of ms) {
    if (m.kind === "CUE" && !PURE_CUES.has(m.cue!)) return false;
    if (!firstKind && !(m.kind === "CUE" && m.cue === "FILL")) firstKind = m;
    for (let k = m.start; k < m.end; k++) cov[k] = true;
  }
  if (firstKind && firstKind.kind === "CUE" && (firstKind.cue === "REMOVE" || firstKind.cue === "SUBST")) return false;
  return sk.every((t, i) => cov[i] || PURE_OK.has(t));
}
const BE = new Set(["са", "е", "бъде", "бъдат", "be", "is", "are"].map(skeleton));
function sizeIn(cat: Catalog, sk: string[]): boolean {
  const c = sk.filter((t) => !STOP.has(t) && !BE.has(t));
  if (!c.length || c.length > 2) return false;
  const r = cat.linkSize(c, undefined, 0.9);
  return !!r && r.start === 0 && r.end === c.length;
}
/** For each token of tokenize(text), whether a pause mark (, ; : — ! ?) follows it. */
function commaMap(text: string, n: number): boolean[] {
  const t = normalizeText(text);
  const re = /\d+(?:\.\d+)?|[\p{L}\p{M}']+/gu;
  const out: boolean[] = [];
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(t))) {
    if (!mm[0].replace(/^'+|'+$/g, "")) continue;
    const rest = t.slice(re.lastIndex);
    out.push(/^\s*[,;:—–!?…]/.test(rest) || /^\s+-\s/.test(rest));
  }
  return out.length === n ? out : new Array(n).fill(false);
}
const ONLY = new Set(["just", "only", "само"].map(skeleton));
const SORRY = new Set(["sorry", "извинявай", "извинявайте", "извинете", "пардон"].map(skeleton));
const INTO = new Set(["на", "in", "into"].map(skeleton));
const QTY_VERBS = new Set(["намали", "намалете", "увеличи", "увеличете", "reduce", "increase", "change"].map(skeleton));
const CAT_REFS: Record<string, string[]> = { "салатите": ["salads"], "супите": ["soups"], "чорбите": ["soups"], "десертите": ["desserts"], "напитките": ["soft", "hot", "alcohol"], "питиетата": ["soft", "hot", "alcohol"], "безалкохолните": ["soft"], "скарата": ["grill"] };
const CAT_REFS_EN: Record<string, string[]> = { "salads": ["salads"], "soups": ["soups"], "desserts": ["desserts"], "drinks": ["soft", "hot", "alcohol"], "soft": ["soft"] };
const RESIZE_VERBS = new Set(["make", "change", "направи", "направете", "нека", "смени", "сменете"].map(skeleton));
const MAKE_IT = ["make it", "make that", "change it to", "change that to", "нека да е", "нека е", "направи го", "направи я", "направете го", "по добре", "instead make it"].map((x) => tokenize(x).map(skeleton));
function containsPhrase(sk: string[], ph: string[]): boolean { for (let i = 0; i + ph.length <= sk.length; i++) if (ph.every((t, k) => sk[i + k] === t)) return true; return false; }
function firstContent(sk: string[]): number { for (let i = 0; i < sk.length; i++) if (!FILLERS.has(sk[i])) return i; return -1; }

const has = (sk: string[], ...phr: string[]) => {
  const s = " " + sk.join(" ") + " ";
  return phr.some((p) => s.includes(" " + tokenize(p).map(skeleton).join(" ") + " "));
};

export function ruleIntent(sk: string[], hasQ: boolean): Intent | null {
  if (!sk.length) return "filler";
  if (has(sk, "откажи поръчката", "изтрий всичко", "отначало", "cancel the order", "cancel order", "start over", "clear the order", "забрави всичко")) return "cancel";
  if (has(sk, "това е всичко", "това е", "потвърди", "потвърждавам", "готово", "that's all", "that's it", "confirm", "send it", "this is all")) return "confirm";
  if (has(sk, "същото", "same again", "повтори", "the same")) return "repeat";
  if (hasQ || has(sk, "имате ли", "има ли", "колко струва", "какво", "какви", "do you have", "how much", "what", "which", "is the", "are the", "can i see")) return "question";
  if (has(sk, "смени", "замени", "change", "replace", "swap") || (sk[0] === "ne" && sk.includes("a"))) return "replace";
  if (has(sk, "махни", "премахни", "изтрий", "remove", "take off", "не искам", "cancel the")) return "remove";
  if (has(sk, "за вкъщи", "алергия", "алергичен", "to go", "allergic", "allergy", "takeaway")) return "note";
  if (has(sk, "здравей", "здравейте", "добър вечер", "добър ден", "hello", "hi", "good evening", "благодаря", "thanks", "thank you", "мерси")) return "greeting";
  return null;
}

export function questionInfo(sk: string[], cat: Catalog): QuestionInfo {
  if (has(sk, "колко струва", "колко струват", "колко е", "цена", "цената", "how much", "price", "cost", "колко ще", "колко излиза")) return { kind: "price" };
  if (has(sk, "ядки", "nuts", "глутен", "gluten", "лактоза", "lactose", "мляко", "dairy", "алерген", "allergens")) {
    const tag = has(sk, "ядки", "nuts", "орехи") ? "nuts" : has(sk, "глутен", "gluten") ? "gluten" : "dairy";
    return { kind: "allergen", tag };
  }
  if (has(sk, "вегетариан", "вегетарианско", "вегетариански", "вегетарианска", "vegetarian", "веган", "веганско", "vegan", "постно", "без месо", "meatless", "veggie")) return { kind: "diet", tag: has(sk, "веган", "веганско", "vegan", "постно") ? "vegan" : "vegetarian" };
  if (has(sk, "какво има в", "какво съдържа", "от какво е", "съставки", "what's in", "whats in", "what is in", "ingredients", "comes with", "what comes", "какво има на", "с какво е", "what does the")) return { kind: "ingredients" };
  for (const c of cat.menu.categories) {
    const words: Record<string, string[]> = {
      soft: ["безалкохолно", "безалкохолни", "сокове", "soft drinks", "juice"], alcohol: ["алкохол", "пиене", "напитки", "drinks", "drink", "alcohol", "пиеш", "пием"],
      desserts: ["десерт", "десерти", "сладко", "dessert", "desserts", "sweet"], salads: ["салати", "salads"], soups: ["супи", "чорби", "soups"],
      grill: ["скара", "грил", "grill", "месо", "meat"], burgers: ["бургери", "burgers", "сандвичи"], hot: ["топли напитки", "кафе", "hot drinks"], sides: ["гарнитури", "гарнитура", "sides"], mains: ["основни", "основно", "mains", "main"],
    };
    if (has(sk, ...(words[c.id] ?? []))) return { kind: "category", category: c.id };
  }
  if (has(sk, "препоръчай", "препоръчате", "препоръчвате", "recommend", "best", "най хубаво", "какво да взема", "suggest")) return { kind: "recommend" };
  if (has(sk, "имате ли", "има ли", "do you have", "do you serve", "got any", "can i get")) return { kind: "have" };
  return { kind: "menu" };
}
