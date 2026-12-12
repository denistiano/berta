import type { Catalog, ItemAlias, LinkResult } from "./catalog";
import { phraseScore } from "./catalog";
import type { LoadedModel } from "./model";
import type { Extra, Intent, Line, Subst } from "./types";
import { INTENTS } from "./types";
import { tokenize, skeleton } from "./text";
import { matchCue, type CueType, STOP } from "./lexicon";
import { parseQty, type Qty } from "./numbers";
import { prepare, tokenFeatures, intentFeatures, hashFeatures, type Prepared } from "./features";

export type MentionKind = "ITEM" | "ING" | "QTY" | "SIZE" | "NOTE" | "CUE";
export interface Mention { kind: MentionKind; start: number; end: number; raw: string[]; sk: string[]; cue?: CueType; qty?: Qty; noteId?: string }

export interface ParsedLine extends Line { pos?: number; qtyExplicit: boolean; sizeExplicit: boolean; variantExplicit: boolean; text: string; ingAlt?: string }
export interface Floating { removals: string[]; extras: Extra[]; notes: string[]; subs: Subst[]; sizeTokens?: string[]; all: boolean }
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
    const mentions = this.mentions(p, tags);
    let { act, p: ip } = raw.length ? this.intentOf(p, hasQ) : { act: "filler" as Intent, p: 1 };
    let source: Parse["intentSource"] = "model";
    if (ip < 0.55) { const r = ruleIntent(p.sk, hasQ); if (r) { act = r; source = "rules"; } }
    const res: Parse = {
      text, tokens: raw, tags, act, intentP: ip, intentSource: source,
      lines: [], removeRefs: [], replaces: [], unknown: [], orderNotes: [],
      floating: { removals: [], extras: [], notes: [], subs: [], all: false }, mentions,
    };
    this.walk(mentions, res);
    // overrides that keep the dialogue sane when the classifier and the slots disagree
    const strongItems = res.lines.length > 0;
    const hasFloat = res.floating.removals.length + res.floating.extras.length + res.floating.notes.length + res.floating.subs.length > 0 || !!res.floating.sizeTokens;
    if ((act === "greeting" || act === "filler" || act === "note" || act === "confirm") && strongItems) { act = "add"; source = "override"; }
    if ((act === "greeting" || act === "filler") && !strongItems && res.unknown.length) { act = "add"; source = "override"; }
    if (act === "add" && !strongItems && !res.unknown.length && !res.danglingQty && !res.removeRefs.length && !res.replaces.length) {
      if (hasFloat) { act = "modify"; source = "override"; }
      else if (res.orderNotes.length) { act = "note"; source = "override"; }
    }
    if (act === "add" && res.replaces.length && !strongItems) { act = "replace"; source = "override"; }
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
    if (act === "question") res.question = questionInfo(p.sk, this.cat);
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
        if (r && r.start === 0 && r.end === len && r.score >= 0.9) {
          // don't steal an item name ("люто" inside an item alias is fine to keep as note)
          spans.push(mk("NOTE", i, i + len, { noteId: r.alias.noteId }));
          for (let k = i; k < i + len; k++) used[k] = true;
          i += len - 1;
          break;
        }
      }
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
      while (s < j) { const c = matchCue(p.sk, s); if (c && c.tokens.length <= j - s && (MOD_CUES.has(c.type) || c.type === "AND" || c.type === "NEG") && type !== "QTY" && !(type === "SIZE" && c.type === "DOUBLE")) s += c.tokens.length; else break; }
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
      const c = matchCue(p.sk, i);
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
        const near = [i + 1, i + 2].some((k) => k < n && /[IN]/.test(p.gaz[k]));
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
    let cur: ParsedLine | null = null;
    let splitOrigin: ParsedLine | null = null;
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
    let substFromItem: ParsedLine | null = null;
    let prevKind: MentionKind | null = null;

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
          const map: Record<string, string[]> = { small: ["small", "single", "glass"], large: ["large", "double", "bottle"], double: ["double", "large"], single: ["single", "small"], medium: ["medium", "small"], glass: ["glass"], bottle: ["bottle", "large"] };
          const hit = (map[g.alias.sizeId] ?? []).find((id) => it.sizes!.some((x) => x.id === id));
          if (hit) { l.size = hit; l.sizeExplicit = true; return; }
        }
        l.notes.push("text:" + toks.join(" "));
      }
    };
    const handleItem = (link: LinkResult<ItemAlias>, m: Mention) => {
      const line = makeLine(link, m);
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
        if (!cur) { if (!res.floating.removals.includes(ing)) res.floating.removals.push(ing); return; }
        let target: ParsedLine | null = supports(cur, ing, "remove") ? cur : null;
        if (!target) for (let k = res.lines.length - 1; k >= 0; k--) if (supports(res.lines[k], ing, "remove")) { target = res.lines[k]; break; }
        if (target) { applyMod(target, "remove", ing, 1); lastMod = { type: "remove", id: ing, qty: 1 }; }
        else cur.notes.push("text:" + ("без ") + name);
        return;
      }
      if (is("EXTRA")) {
        if (allScope) { applyAll("extra", ing, q); lastMod = { type: "extra", id: ing, qty: q }; return; }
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
          if (c === "REMOVE") { mode = "REMOVE"; }
          else if (c === "NEG") { if (is("REMOVE")) mode = "none"; }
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
          else if (c === "REST") { if (splitOrigin) cur = splitOrigin; }
          else if (c === "ALL") {
            const lm = lastMod as { type: "remove" | "extra"; id: string; qty: number } | null;
            if (lm) { applyAll(lm.type, lm.id, lm.qty); lastMod = null; }
            else if (pendingNotes.length && !cur) { /* handled at end */ }
            else allScope = true;
          }
          else if (c === "DISTRIB") { if (next?.kind === "QTY") distribNext = true; }
          else if (c === "TIMES") {
            if (pendingQty) { res.times = pendingQty.n; pendingQty = null; }
            else res.times = m.sk[0] === "tvice" || m.sk[0] === "twice" ? 2 : 1;
          }
          break;
        }
        case "QTY": {
          const q = m.qty!;
          if (distribNext) { distrib = q; distribNext = false; break; }
          if ((is("REMOVE") || is("EXTRA")) && next?.kind === "ING") { ingQty = q.n; break; }
          if (cur && res.lines.includes(cur) && (prev === "ITEM" || prev === "ING" || prev === "SIZE" || prev === "NOTE" || prev === "CUE")) {
            const nk = next?.kind;
            const modNext = next && ((nk === "CUE" && MOD_CUES.has(next.cue!)) || nk === "NOTE" || (nk === "SIZE" && ms[idx + 2]?.kind !== "ITEM"));
            if ((modNext || q.scope) && q.n < cur.qty) {
              if (next?.kind === "CUE" && next.cue === "SCOPE") { pendingQty = q; break; }
              split(q.n); break;
            }
            if (prev === "ITEM" && !cur.qtyExplicit && (!next || (nk !== "ITEM" && nk !== "SIZE" && nk !== "ING" && !(nk === "CUE" && next.cue === "DOUBLE")))) {
              if (!(nk === "CUE" && next!.cue === "TIMES")) { cur.qty = q.n; cur.qtyExplicit = true; break; }
            }
          }
          pendingQty = q;
          if (!is("SUBST") && !is("SUBST_TO") && !is("SUBST_TO_ITEM") && !(is("REMOVE") && !cur)) mode = "none";
          break;
        }
        case "SIZE": {
          const nextIsItem = next?.kind === "ITEM" || (next?.kind === "CUE" && next.cue === "DOUBLE" && ms[idx + 2]?.kind === "ITEM");
          if (nextIsItem) pendingSize = m.sk;
          else if (cur) setSize(cur, m.sk);
          else pendingSize = m.sk;
          break;
        }
        case "NOTE": {
          const id = m.noteId!;
          const def = cat.notes.get(id);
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
          if (txt) res.unknown.push({ text: txt, qty: (pendingQty ?? distrib)?.n ?? 1, suggestions: cat.suggest(m.sk) });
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
    if (substFromItem) res.removeRefs.push(substFromItem);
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
