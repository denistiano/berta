import type { Menu, MenuItem, Ingredient, NoteDef, Lang } from "./types";
import { skeleton, stems, tokenize, tokenSim, stemOk } from "./text";
import { STOP } from "./lexicon";

export interface Alias { text: string; toks: string[] }
export interface ItemAlias extends Alias { itemId: string; variantId?: string; sizeId?: string }
export interface IngAlias extends Alias { ingId: string }
export interface NoteAlias extends Alias { noteId: string }
export interface SizeAlias extends Alias { sizeId: string; itemId?: string }

export interface LinkResult<T> { alias: T; score: number; start: number; end: number }

function mkAlias(text: string): Alias { return { text, toks: tokenize(text).map(skeleton) }; }

/** Score how well span tokens realise an alias. 1 = exact. */
export function phraseScore(alias: string[], span: string[]): number {
  const m = alias.length, n = span.length;
  if (!m || !n) return 0;
  let j = 0, sum = 0, matched = 0;
  for (let i = 0; i < m; i++) {
    let best = 0, bestK = -1;
    for (let k = j; k < n; k++) {
      const s = tokenSim(alias[i], span[k]);
      if (s > best) { best = s; bestK = k; if (s === 1) break; }
    }
    if (best >= 0.7) { sum += best; matched++; j = bestK + 1; }
  }
  const extra = n - matched;
  return sum / (m + 0.6 * extra);
}

export const ITEM_ACCEPT = 0.8;
export const ING_ACCEPT = 0.8;
export const SUGGEST_MIN = 0.4;

export class Catalog {
  readonly items = new Map<string, MenuItem>();
  readonly itemAliases: ItemAlias[] = [];
  readonly ingAliases: IngAlias[] = [];
  readonly noteAliases: NoteAlias[] = [];
  readonly sizeAliases: SizeAlias[] = [];
  readonly notes = new Map<string, NoteDef>();
  /** stems of tokens that appear in each lexicon (for tagger gazetteer features) */
  readonly gaz = { item: new Set<string>(), ing: new Set<string>(), size: new Set<string>(), note: new Set<string>() };
  private firstTok = new Map<string, number[]>();

  constructor(readonly menu: Menu) {
    for (const it of menu.items) {
      this.items.set(it.id, it);
      const names = uniq([it.bg, it.en, ...it.aliases.bg, ...it.aliases.en, it.forms?.pl, it.forms?.def].filter(Boolean) as string[]);
      for (const n of names) this.itemAliases.push({ ...mkAlias(n), itemId: it.id });
      for (const v of it.variants ?? []) {
        const vnames = uniq([v.bg, v.en, ...v.aliases.bg, ...v.aliases.en]);
        const base = uniq([it.bg, it.en, ...it.aliases.bg.slice(0, 3), ...it.aliases.en.slice(0, 2), it.forms?.pl].filter(Boolean) as string[]);
        for (const vn of vnames) {
          this.itemAliases.push({ ...mkAlias(vn), itemId: it.id, variantId: v.id });
          for (const b of base) {
            this.itemAliases.push({ ...mkAlias(b + " " + vn), itemId: it.id, variantId: v.id });
            this.itemAliases.push({ ...mkAlias(vn + " " + b), itemId: it.id, variantId: v.id });
          }
        }
      }
      for (const s of it.sizes ?? []) for (const a of s.aliases ?? []) this.sizeAliases.push({ ...mkAlias(a), sizeId: s.id, itemId: it.id });
    }
    for (const [id, ing] of Object.entries(menu.ingredients)) {
      for (const n of uniq([ing.name.bg, ing.name.en, ...ing.aliases.bg, ...ing.aliases.en])) this.ingAliases.push({ ...mkAlias(n), ingId: id });
    }
    for (const nd of menu.notes) {
      this.notes.set(nd.id, nd);
      for (const n of uniq([nd.bg, nd.en, ...nd.aliases.bg, ...nd.aliases.en])) this.noteAliases.push({ ...mkAlias(n), noteId: nd.id });
    }
    for (const [id, s] of Object.entries(menu.sizes)) for (const n of uniq([s.bg, s.en, ...s.aliases.bg, ...s.aliases.en])) this.sizeAliases.push({ ...mkAlias(n), sizeId: id });
    const addGaz = (set: Set<string>, toks: string[]) => { for (const t of toks) if (!STOP.has(t) && t.length >= 2) { set.add("=" + t); for (const s of stems(t)) if (stemOk(s, t)) set.add(s); } };
    for (const a of this.itemAliases) addGaz(this.gaz.item, a.toks);
    for (const a of this.ingAliases) addGaz(this.gaz.ing, a.toks);
    for (const a of this.sizeAliases) addGaz(this.gaz.size, a.toks);
    for (const a of this.noteAliases) addGaz(this.gaz.note, a.toks);
  }

  item(id: string): MenuItem { const it = this.items.get(id); if (!it) throw new Error("unknown item " + id); return it; }
  ing(id: string): Ingredient { return this.menu.ingredients[id]; }
  itemName(id: string, lang: Lang): string { const it = this.items.get(id); return it ? it[lang] : id; }
  ingName(id: string, lang: Lang): string { return this.menu.ingredients[id]?.name[lang] ?? id; }
  noteName(id: string, lang: Lang): string {
    if (id.startsWith("text:")) return id.slice(5);
    const n = this.notes.get(id); return n ? n[lang] : id;
  }
  sizeLabel(itemId: string, sizeId: string, lang: Lang): string {
    const s = this.items.get(itemId)?.sizes?.find((x) => x.id === sizeId);
    return s ? s.label[lang] : (this.menu.sizes[sizeId]?.[lang] ?? sizeId);
  }
  variantName(itemId: string, variantId: string, lang: Lang): string {
    const v = this.items.get(itemId)?.variants?.find((x) => x.id === variantId);
    return v ? v[lang] : variantId;
  }

  gazFlags(skel: string): string {
    let f = "";
    const st = stems(skel).filter((s) => stemOk(s, skel));
    const has = (set: Set<string>) => set.has("=" + skel) || st.some((s) => set.has(s));
    if (STOP.has(skel)) return "";
    if (has(this.gaz.item)) f += "I";
    if (has(this.gaz.ing)) f += "N";
    if (has(this.gaz.size)) f += "S";
    if (has(this.gaz.note)) f += "T";
    return f;
  }

  private best<T extends Alias>(aliases: T[], span: string[], filter?: (a: T) => boolean): { alias: T; score: number } | null {
    let best: { alias: T; score: number } | null = null;
    for (const a of aliases) {
      if (filter && !filter(a)) continue;
      const s = phraseScore(a.toks, span);
      if (!best || s > best.score + 1e-9 || (Math.abs(s - best.score) < 1e-9 && a.toks.length > best.alias.toks.length)) best = { alias: a, score: s };
    }
    return best;
  }

  /** Link a span to the best item alias, also trying sub-windows when the full span has extra words. */
  linkItem(span: string[], accept = ITEM_ACCEPT): LinkResult<ItemAlias> | null {
    return this.linkWindows(this.itemAliases, span, accept);
  }
  linkIng(span: string[], allowed?: Set<string>, accept = ING_ACCEPT): LinkResult<IngAlias> | null {
    return this.linkWindows(this.ingAliases, span, accept, allowed ? (a) => allowed.has(a.ingId) : undefined);
  }
  linkNote(span: string[], accept = 0.85): LinkResult<NoteAlias> | null { return this.linkWindows(this.noteAliases, span, accept); }
  linkSize(span: string[], itemId?: string, accept = 0.85): LinkResult<SizeAlias> | null {
    const it = itemId ? this.items.get(itemId) : undefined;
    const ids = it?.sizes ? new Set(it.sizes.map((s) => s.id)) : null;
    return this.linkWindows(this.sizeAliases, span, accept, (a) => (a.itemId ? a.itemId === itemId : true) && (!ids || ids.has(a.sizeId)));
  }

  private linkWindows<T extends Alias>(aliases: T[], span: string[], accept: number, filter?: (a: T) => boolean): LinkResult<T> | null {
    const full = this.best(aliases, span, filter);
    if (full && full.score >= accept) return { ...full, start: 0, end: span.length };
    let best: LinkResult<T> | null = null;
    for (let len = Math.min(span.length - 1, 5); len >= 1; len--) {
      for (let s = 0; s + len <= span.length; s++) {
        const w = span.slice(s, s + len);
        if (STOP.has(w[0]) || STOP.has(w[w.length - 1])) continue;
        const b = this.best(aliases, w, filter);
        if (b && b.score >= accept && (!best || b.score > best.score + 1e-9)) best = { ...b, start: s, end: s + len };
      }
      if (best) return best;
    }
    return null;
  }

  /** Nearest item names for an unknown span. */
  suggest(span: string[], k = 3): string[] {
    const scored = new Map<string, number>();
    for (const a of this.itemAliases) {
      let s = phraseScore(a.toks, span);
      // character-level closeness helps for words that share no stem
      const j = span.join(" "), t = a.toks.join(" ");
      s = Math.max(s, charSim(j, t));
      if (s > (scored.get(a.itemId) ?? 0)) scored.set(a.itemId, s);
    }
    return [...scored.entries()].filter(([, s]) => s >= SUGGEST_MIN).sort((a, b) => b[1] - a[1]).slice(0, k).map(([id]) => id);
  }

  allStems(): number { return this.gaz.item.size; }
}

function uniq<T>(xs: T[]): T[] { return [...new Set(xs)]; }

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = " " + s + " ";
  for (let i = 0; i < t.length - 1; i++) { const g = t.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}
/** Dice coefficient over character bigrams. */
export function charSim(a: string, b: string): number {
  const A = bigrams(a), B = bigrams(b);
  let inter = 0, na = 0, nb = 0;
  for (const v of A.values()) na += v;
  for (const v of B.values()) nb += v;
  for (const [g, v] of A) inter += Math.min(v, B.get(g) ?? 0);
  return (2 * inter) / (na + nb || 1);
}
