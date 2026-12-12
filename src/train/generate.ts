/**
 * Synthetic training data generated from the menu. Every sample carries
 *  - BIO labels that come from the template spans (not from regex search),
 *  - an intent label,
 *  - a starting order (context) and the expected final order, so the full
 *    parse -> session pipeline can be scored end to end.
 */
import type { Menu, MenuItem, Line, Intent, Lang } from "../nlu/types";
import { tokenize, toLatin, hashStr } from "../nlu/text";
import { bgNumber, enNumber } from "../nlu/numbers";
import { mergeAll } from "../nlu/session";

export type Tag = "O" | "ITEM" | "QTY" | "ING" | "SIZE" | "NOTE";
export type Chunk = [string, Tag];
export interface Sample {
  tid: string; family: string; lang: Lang; intent: Intent;
  text: string; tokens: string[]; labels: string[];
  context: Line[]; expected: Line[]; expectedNotes: string[]; expectedUnknown: number; expectedStatus: "open" | "confirmed" | "cancelled";
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const CYR = /[\u0400-\u04FF]/;
const UNKNOWN = { bg: ["пица", "суши", "паеля", "лазаня", "тако", "рамен", "фалафел", "бурито", "омар", "спагети", "пад тай", "начос", "миди", "калмари"], en: ["pizza", "sushi", "paella", "lasagna", "tacos", "ramen", "falafel", "burrito", "lobster", "spaghetti", "pad thai", "nachos", "mussels", "calamari"] };

export class Generator {
  rnd: () => number;
  items: MenuItem[];
  uid = 0;
  constructor(readonly menu: Menu, seed = 7) { this.rnd = mulberry32(seed); this.items = menu.items; }

  r() { return this.rnd(); }
  chance(p: number) { return this.rnd() < p; }
  pick<T>(xs: readonly T[]): T { return xs[Math.floor(this.rnd() * xs.length)]; }
  int(a: number, b: number) { return a + Math.floor(this.rnd() * (b - a + 1)); }

  // ---------- surfaces ----------
  aliasesOf(list: { bg: string[]; en: string[] }, lang: Lang) { return lang === "bg" ? list.bg.filter((s) => CYR.test(s)) : list.en; }
  itemSurface(it: MenuItem, lang: Lang, qty: number, mixed = false): string {
    const L = mixed ? "en" : lang;
    if (L === "bg") {
      if (qty > 1 && it.forms?.pl && this.chance(0.75)) return it.forms.pl;
      return this.pick([it.bg.toLowerCase(), it.bg.toLowerCase(), ...this.aliasesOf(it.aliases, "bg")]);
    }
    let s = this.pick([it.en.toLowerCase(), ...it.aliases.en]);
    if (qty > 1 && !/s$/.test(s) && this.chance(0.7)) s += "s";
    return s;
  }
  defSurface(it: MenuItem, lang: Lang): string {
    if (lang === "bg") return it.forms?.def && this.chance(0.75) ? it.forms.def : this.pick(this.aliasesOf(it.aliases, "bg"));
    return this.pick([it.en.toLowerCase(), ...it.aliases.en]);
  }
  ingSurface(id: string, lang: Lang): string { return this.pick(this.aliasesOf(this.menu.ingredients[id].aliases, lang)); }
  qtySurface(n: number, it: MenuItem, lang: Lang): string {
    if (this.chance(0.25)) return String(n) + (this.chance(0.1) ? "x" : "");
    if (lang === "bg") return this.chance(0.9) ? bgNumber(n, it.gender) : bgNumber(n, this.pick(["m", "f", "n"]));
    if (n === 1) return this.pick(["a", "one", "a", "an"]);
    return enNumber(n);
  }
  sizeSurface(it: MenuItem, sizeId: string, lang: Lang): string {
    const sd = it.sizes!.find((s) => s.id === sizeId)!;
    const own = (sd.aliases ?? []).filter((a) => (lang === "bg") === CYR.test(a) || /^[\d.]+$/.test(a));
    if (own.length && this.chance(0.25)) return this.pick(own);
    const g = this.menu.sizes[sizeId];
    if (lang === "en") return this.pick(g.aliases.en);
    const byG: Record<string, Record<string, string>> = {
      small: { m: "малък", f: "малка", n: "малко", pl: "малки" }, large: { m: "голям", f: "голяма", n: "голямо", pl: "големи" },
      medium: { m: "среден", f: "средна", n: "средно", pl: "средни" }, double: { m: "двоен", f: "двойна", n: "двойно", pl: "двойни" },
      single: { m: "единичен", f: "единична", n: "единично", pl: "единични" },
    };
    return byG[sizeId]?.[it.gender] ?? this.pick(g.aliases.bg);
  }

  newLine(it: MenuItem, qty: number): Line {
    const l: Line = { uid: "g" + this.uid++, itemId: it.id, qty, removals: [], extras: [], subs: [], notes: [] };
    if (it.sizes?.length) l.size = it.defaultSize ?? it.sizes[0].id;
    if (it.defaultVariant) l.variant = it.defaultVariant;
    if (it.requiresVariant) l.needsVariant = true;
    return l;
  }

  /** One item phrase with optional quantity, size, variant and modifiers. */
  itemPhrase(lang: Lang, opts: { qty?: number; noMods?: boolean; forceQty?: boolean; item?: MenuItem; mixed?: boolean } = {}): { chunks: Chunk[]; line: Line } {
    const it = opts.item ?? this.pick(this.items);
    const qty = opts.qty ?? (this.chance(0.5) ? 1 : this.chance(0.75) ? this.int(2, 3) : this.int(4, 8));
    const line = this.newLine(it, qty);
    const chunks: Chunk[] = [];
    const mixed = opts.mixed ?? (lang === "bg" && this.chance(0.07));
    const showQty = opts.forceQty || qty > 1 || this.chance(0.5);
    let sizeChunk: Chunk | null = null, sizeAfter = false;
    if (it.sizes?.length && this.chance(0.35)) {
      const s = this.pick(it.sizes);
      line.size = s.id;
      sizeChunk = [this.sizeSurface(it, s.id, lang), "SIZE"];
      sizeAfter = this.chance(0.2);
    }
    let itemText = this.itemSurface(it, lang, qty, mixed);
    if (it.variants?.length && this.chance(it.requiresVariant ? 0.7 : 0.3)) {
      const v = this.pick(it.variants);
      line.variant = v.id; delete line.needsVariant;
      const va = this.pick(this.aliasesOf(v.aliases, lang).concat([lang === "bg" ? v.bg.toLowerCase() : v.en]));
      const forms = lang === "bg" ? [itemText + " " + va, va, itemText + " " + va] : [va + " " + itemText, itemText + " " + va, va];
      if (it.id === "wine" && lang === "bg") forms.push(va.split(" ")[0] + " " + itemText);
      itemText = this.pick(forms);
    }
    if (showQty) chunks.push([this.qtySurface(qty, it, lang), "QTY"]);
    if (sizeChunk && !sizeAfter) chunks.push(sizeChunk);
    chunks.push([itemText, "ITEM"]);
    if (sizeChunk && sizeAfter) chunks.push(sizeChunk);
    if (!opts.noMods) chunks.push(...this.modifiers(it, line, lang));
    return { chunks, line };
  }

  modifiers(it: MenuItem, line: Line, lang: Lang, pRemove = 0.25, pExtra = 0.2): Chunk[] {
    const out: Chunk[] = [];
    if (it.components.length && this.chance(pRemove)) {
      const k = this.chance(0.75) ? 1 : 2;
      const comps = shuffle([...it.components], this.rnd).slice(0, k);
      if (lang === "bg") {
        out.push([this.pick(["без", "без", "но без", "и без", ", без"]), "O"]);
        comps.forEach((c, i) => { if (i) out.push([this.pick(["и", ",", "и без"]), "O"]); out.push([this.ingSurface(c, "bg"), "ING"]); });
      } else {
        out.push([this.pick(["without", "no", "hold the", "but no", "without any"]), "O"]);
        comps.forEach((c, i) => { if (i) out.push([this.pick(["and", ",", "or"]), "O"]); out.push([this.ingSurface(c, "en"), "ING"]); });
      }
      line.removals.push(...comps);
    }
    if (it.extras.length && this.chance(pExtra)) {
      const e = this.pick(it.extras);
      const dbl = this.chance(0.12);
      if (lang === "bg") {
        const ing = this.ingSurface(e.id, "bg");
        const s = /^[сз]/.test(ing) ? "със" : "с";
        out.push([dbl ? this.pick(["с двойно", "двойно"]) : this.pick([s + " допълнително", s, "допълнително", s + " повече", "и допълнително", "плюс", s + " още"]), "O"]);
        out.push([ing, "ING"]);
      } else {
        out.push([dbl ? this.pick(["double", "with double"]) : this.pick(["with extra", "extra", "add", "with", "plus", "with some extra", "and extra"]), "O"]);
        out.push([this.ingSurface(e.id, "en"), "ING"]);
      }
      line.extras.push({ id: e.id, qty: dbl ? 2 : 1 });
    }
    if (it.subs && this.chance(0.12)) {
      const from = this.pick(it.subs.from), to = this.pick(it.subs.to);
      const F = this.ingSurface(from, lang), T = this.ingSurface(to, lang);
      if (lang === "bg") {
        const s = /^[сз]/.test(T) ? "със" : "с";
        this.pick([
          () => out.push([s, "O"], [T, "ING"], ["вместо", "O"], [F, "ING"]),
          () => out.push(["вместо", "O"], [F, "ING"], [T, "ING"]),
          () => out.push(["вместо", "O"], [F, "ING"], [s, "O"], [T, "ING"]),
          () => out.push(["но", "O"], [s, "O"], [T, "ING"], ["вместо", "O"], [F, "ING"]),
        ])();
      } else {
        this.pick([
          () => out.push(["with", "O"], [T, "ING"], ["instead of", "O"], [F, "ING"]),
          () => out.push([T, "ING"], ["instead of", "O"], [F, "ING"]),
          () => out.push(["but", "O"], [T, "ING"], ["instead of the", "O"], [F, "ING"]),
        ])();
      }
      line.subs.push({ from, to });
    }
    if (this.chance(0.07)) {
      const n = this.pick(this.menu.notes.filter((x) => x.scope === "item"));
      out.push([this.pick(this.aliasesOf(n.aliases, lang)), "NOTE"]);
      line.notes.push(n.id);
    }
    return out;
  }

  contextLines(k: number, filter?: (it: MenuItem) => boolean): Line[] {
    const used = new Set<string>();
    const out: Line[] = [];
    let guard = 0;
    while (out.length < k && guard++ < 50) {
      const it = this.pick(this.items.filter((x) => !filter || filter(x)));
      if (used.has(it.id)) continue;
      used.add(it.id);
      const l = this.newLine(it, this.chance(0.6) ? 1 : this.int(2, 3));
      if (it.requiresVariant) { l.variant = this.pick(it.variants!).id; delete l.needsVariant; }
      out.push(l);
    }
    return out;
  }

  // ---------- families ----------
  sample(): Sample | null {
    const f = weighted(this.rnd, FAMILY_WEIGHTS);
    const lang: Lang = this.chance(0.62) ? "bg" : "en";
    return (this as any)["fam_" + f](lang);
  }

  build(family: string, lang: Lang, tIdx: number, intent: Intent, chunks: Chunk[], context: Line[], expected: Line[], extra: Partial<Sample> = {}): Sample | null {
    // augmentation: Latin-typed Bulgarian
    let ch = chunks.filter(([t]) => t.trim().length);
    if (lang === "bg" && this.chance(0.1)) ch = ch.map(([t, g]) => [toLatin(t), g]);
    // typos / ASR slips in food words
    ch = ch.map(([t, g]) => (g === "ITEM" || g === "ING") && this.chance(0.07) ? [typo(t, this.rnd), g] : [t, g]);
    // filler at the start, politeness at the end
    if (this.chance(0.08)) ch.unshift([this.pick(lang === "bg" ? ["ъъъ", "ами", "значи", "абе", "мм"] : ["um", "uh", "so", "okay so", "right"]), "O"]);
    let q = "";
    if (intent === "question" && this.chance(0.6)) q = "?";
    const tokens: string[] = [], labels: string[] = [];
    for (const [t, g] of ch) {
      const toks = tokenize(t);
      toks.forEach((tk, i) => { tokens.push(tk); labels.push(g === "O" ? "O" : (i === 0 ? "B-" : "I-") + g); });
    }
    if (!tokens.length) return null;
    const text = ch.map(([t]) => t).join(" ").replace(/\s+,/g, ",") + q;
    const check = tokenize(text);
    if (check.length !== tokens.length) return null;
    return {
      tid: family + ":" + lang + ":" + tIdx, family, lang, intent, text, tokens, labels,
      context, expected: mergeAll(expected.map((l) => ({ ...l, removals: [...l.removals], extras: l.extras.map((e) => ({ ...e })), subs: [...l.subs], notes: [...l.notes] }))),
      expectedNotes: extra.expectedNotes ?? [], expectedUnknown: extra.expectedUnknown ?? 0, expectedStatus: extra.expectedStatus ?? "open",
    };
  }

  fam_add(lang: Lang): Sample | null {
    const pre = lang === "bg" ? BG_PREFIX : EN_PREFIX;
    const tIdx = this.chance(0.2) ? 0 : Math.floor(this.r() * pre.length);
    const n = this.chance(0.45) ? 1 : this.chance(0.6) ? 2 : 3;
    const chunks: Chunk[] = [];
    if (this.chance(0.1)) chunks.push([this.pick(lang === "bg" ? ["здравейте", "добър вечер", "добър ден"] : ["hi", "hello", "good evening"]), "O"]);
    if (pre[tIdx]) chunks.push([pre[tIdx], "O"]);
    const lines: Line[] = [];
    const used = new Set<string>();
    let unknown = 0;
    for (let i = 0; i < n; i++) {
      if (i) chunks.push([this.pick(lang === "bg" ? ["и", ",", "и", ", и", "плюс", "и още"] : ["and", ",", "and", ", and", "plus", "and also"]), "O"]);
      if (this.chance(0.05)) {
        const u = this.pick(UNKNOWN[lang]);
        if (this.chance(0.5)) chunks.push([lang === "bg" ? "една" : "a", "QTY"]);
        chunks.push([u, "ITEM"]); unknown++; continue;
      }
      let it = this.pick(this.items);
      let guard = 0;
      while (used.has(it.id) && guard++ < 10) it = this.pick(this.items);
      used.add(it.id);
      const ph = this.itemPhrase(lang, { item: it });
      chunks.push(...ph.chunks);
      lines.push(ph.line);
    }
    const notes: string[] = [];
    if (this.chance(0.08)) {
      const nd = this.pick(this.menu.notes.filter((x) => x.scope === "order"));
      chunks.push([",", "O"], [this.pick(this.aliasesOf(nd.aliases, lang)), "NOTE"]);
      notes.push(nd.id);
    }
    const suf = lang === "bg" ? BG_SUFFIX : EN_SUFFIX;
    if (this.chance(0.3)) chunks.push([this.pick(suf), "O"]);
    if (!lines.length && !unknown) return null;
    return this.build("add", lang, tIdx, "add", chunks, [], lines, { expectedNotes: notes, expectedUnknown: unknown });
  }

  fam_add_scope(lang: Lang): Sample | null {
    const it = this.pick(this.items.filter((x) => x.components.length || x.extras.length || x.sizes?.length));
    const n = this.int(2, 4);
    const k = 1;
    const tIdx = this.int(0, 4);
    const base = this.newLine(it, n - k);
    const part = this.newLine(it, k);
    if (it.requiresVariant) { const v = this.pick(it.variants!).id; base.variant = part.variant = v; delete base.needsVariant; delete part.needsVariant; }
    const itemText = this.itemSurface(it, lang, n) + (it.requiresVariant ? " " + (lang === "bg" ? it.variants!.find((v) => v.id === base.variant)!.bg.toLowerCase() : it.variants!.find((v) => v.id === base.variant)!.en) : "");
    const chunks: Chunk[] = [];
    const pre = lang === "bg" ? this.pick(["", "искам", "дайте ни", "ще вземем"]) : this.pick(["", "we'll have", "can we get", "i want"]);
    chunks.push([pre, "O"], [this.qtySurface(n, it, lang), "QTY"], [itemText, "ITEM"], [",", "O"]);
    const one = lang === "bg" ? bgNumber(1, it.gender === "pl" ? "m" : it.gender) : "one";
    const scopeForms = lang === "bg"
      ? [[[one, "QTY"], ["от тях", "O"]], [[{ m: "единият", f: "едната", n: "едното", pl: "единият" }[it.gender]!, "QTY"]], [["но", "O"], [one, "QTY"], ["от тях", "O"]], [[one, "QTY"]], [["а", "O"], [one, "QTY"], ["от тях", "O"]]]
      : [[["one", "QTY"], ["of them", "O"]], [["but", "O"], ["one", "QTY"]], [["one", "QTY"]], [["and", "O"], ["one", "QTY"], ["of those", "O"]], [["but", "O"], ["one", "QTY"], ["of them", "O"]]];
    chunks.push(...(scopeForms[tIdx] as Chunk[]));
    let mods = this.modifiers(it, part, lang, 0.7, 0.5);
    if (!mods.length && it.sizes && it.sizes.length > 1) {
      const s = it.sizes.find((x) => x.id !== part.size)!; part.size = s.id;
      mods = [[this.sizeSurface(it, s.id, lang), "SIZE"]];
    }
    if (!mods.length) return null;
    chunks.push(...mods);
    return this.build("add_scope", lang, tIdx, "add", chunks, [], [base, part]);
  }

  fam_add_distrib(lang: Lang): Sample | null {
    if (lang === "en") return this.fam_add("en");
    const tIdx = this.int(0, 4);
    const n = this.int(2, 4);
    const its = shuffle(this.items.filter((x) => !x.requiresVariant), this.rnd).slice(0, this.chance(0.7) ? 2 : 3);
    const pre = ["", "дайте", "искаме", "ще вземем", "за масата"][tIdx];
    const chunks: Chunk[] = [[pre, "O"], ["по", "O"], [this.chance(0.8) ? bgNumber(n, its[0].gender) : String(n), "QTY"]];
    its.forEach((it, i) => { if (i) chunks.push([i === its.length - 1 ? "и" : ",", "O"]); chunks.push([this.itemSurface(it, "bg", n), "ITEM"]); });
    return this.build("add_distrib", "bg", tIdx, "add", chunks, [], its.map((it) => this.newLine(it, n)));
  }

  fam_add_people(lang: Lang): Sample | null {
    const forms = lang === "bg"
      ? [["за мен", "а за нея"], ["аз ще взема", "а той ще вземе"], ["за мен", "а за детето"], ["на мен", "а на колегата"], ["аз искам", "а приятелката ми"], ["за жена ми", "а за мен"], ["за мъжа ми", "а за сина ми"], ["за колегата", "а за мен"]]
      : [["for me", "and for her"], ["i'll have", "and she'll have"], ["for me", "and for the kid"], ["i'd like", "and my friend wants"], ["for him", "and for me"]];
    const tIdx = this.int(0, forms.length - 1);
    const a = this.itemPhrase(lang), b = this.itemPhrase(lang);
    if (a.line.itemId === b.line.itemId) return null;
    const chunks: Chunk[] = [[forms[tIdx][0], "O"], ...a.chunks, [",", "O"], [forms[tIdx][1], "O"], ...b.chunks];
    return this.build("add_people", lang, tIdx, "add", chunks, [], [a.line, b.line]);
  }

  /** In-sentence self-corrections: "две коли, ъъъ, не, по-добре фанта", "три кебапчета, всъщност четири". */
  fam_correct(lang: Lang): Sample | null {
    const forms = lang === "bg"
      ? [", ъъъ, по-добре", ", ъъъ, чакай, по-скоро", ", всъщност", ", или по-скоро", ", тоест"]
      : [", uh, actually", ", uh, wait, make that", ", actually", ", i mean", ", or rather", ", hold on, make that"];
    const tIdx = this.int(0, forms.length - 1);
    const a = this.pick(this.items.filter((x) => !x.requiresVariant));
    const n = this.chance(0.5) ? 1 : this.int(2, 4);
    const num = (k: number, it: MenuItem) => lang === "bg" ? bgNumber(k, it.gender) : k === 1 ? "a" : enNumber(k);
    const chunks: Chunk[] = [[num(n, a), "QTY"], [this.itemSurface(a, lang, n), "ITEM"], [forms[tIdx], "O"]];
    if (this.chance(0.35)) {
      const m = this.int(1, 6);
      if (m === n) return null;
      chunks.push([lang === "bg" ? bgNumber(m, a.gender) : enNumber(m), "QTY"]);
      return this.build("correct", lang, tIdx, "add", chunks, [], [this.newLine(a, m)]);
    }
    const b = this.pick(this.items.filter((x) => !x.requiresVariant && x.id !== a.id && x.cat === a.cat));
    if (!b) return null;
    chunks.push([this.itemSurface(b, lang, 1), "ITEM"]);
    return this.build("correct", lang, tIdx, "add", chunks, [], [this.newLine(b, n)]);
  }

  /** Subsets that pick variants: "четири бири, две Загорка и две Каменица", "две бири, едната Загорка, другата Каменица". */
  fam_subset_variant(lang: Lang): Sample | null {
    const it = this.pick(this.items.filter((x) => x.requiresVariant && (x.variants?.length ?? 0) >= 2));
    if (!it) return null;
    const vs = shuffle([...it.variants!], this.rnd);
    const tIdx = this.int(0, 1);
    const total = tIdx === 1 ? 2 : this.int(3, 5);
    const k = tIdx === 1 ? 1 : this.int(1, total - 1);
    const mk = (q: number, v: string) => { const l = this.newLine(it, q); l.variant = v; delete l.needsVariant; return l; };
    const vName = (v: (typeof vs)[number]) => (lang === "bg" ? v.bg : v.en);
    const chunks: Chunk[] = [[lang === "bg" ? bgNumber(total, it.gender) : enNumber(total), "QTY"], [this.itemSurface(it, lang, total), "ITEM"], [",", "O"]];
    if (tIdx === 1) {
      chunks.push([lang === "bg" ? (it.gender === "f" ? "едната" : "единият") : "one", "QTY"], [vName(vs[0]), "ITEM"], [lang === "bg" ? (it.gender === "f" ? ", другата" : ", другото") : ", the other", "O"], [vName(vs[1]), "ITEM"]);
    } else {
      chunks.push([lang === "bg" ? bgNumber(k, it.gender) : enNumber(k), "QTY"], [vName(vs[0]), "ITEM"], [lang === "bg" ? "и" : "and", "O"], [lang === "bg" ? bgNumber(total - k, it.gender) : enNumber(total - k), "QTY"], [vName(vs[1]), "ITEM"]);
    }
    return this.build("subset_variant", lang, tIdx, "add", chunks, [], [mk(k, vs[0].id), mk(total - k, vs[1].id)]);
  }

  fam_add_more(lang: Lang): Sample | null {
    const forms = lang === "bg" ? ["още", "и още", "дайте още", "донесете още", "още по"] : ["more", "another", "and another", "can we get another", "one more"];
    const tIdx = this.int(0, forms.length - 1);
    const ctx = this.contextLines(this.int(0, 2));
    const it = this.chance(0.5) && ctx.length ? this.items.find((x) => x.id === ctx[0].itemId)! : this.pick(this.items);
    const n = this.chance(0.7) ? 1 : 2;
    const chunks: Chunk[] = [];
    const line = this.newLine(it, n);
    const known = ctx.filter((l) => l.itemId === it.id && l.variant);
    if (it.requiresVariant && known.length === 1) { line.variant = known[0].variant; delete line.needsVariant; }
    if (lang === "bg") {
      if (tIdx === 4 && n === 1) return null;
      chunks.push([forms[tIdx], "O"], [bgNumber(n, it.gender), "QTY"], [this.itemSurface(it, "bg", n), "ITEM"]);
    } else {
      if (forms[tIdx] === "more" || forms[tIdx] === "one more") chunks.push([n === 1 ? "one" : "two", "QTY"], ["more", "O"], [this.itemSurface(it, "en", n), "ITEM"]);
      else { if (n > 1) return null; chunks.push([forms[tIdx], "O"], [this.itemSurface(it, "en", 1), "ITEM"]); }
    }
    return this.build("add_more", lang, tIdx, "add", chunks, ctx, [...ctx, line]);
  }

  fam_remove(lang: Lang): Sample | null {
    const ctx = this.contextLines(this.int(1, 3));
    const t = this.pick(ctx);
    const it = this.items.find((x) => x.id === t.itemId)!;
    const verbs = lang === "bg" ? ["махни", "премахни", "изтрий", "откажи", "не искам", "махнете", "отмени", "разкарай", "не искаме вече", "махай"] : ["remove", "cancel", "take off", "drop", "i don't want", "scratch", "get rid of", "forget", "lose"];
    const V = this.pick(verbs);
    const leads = lang === "bg" ? ["", "абе", "всъщност", "и", "ами"] : ["", "actually", "please", "oh and", "sorry,"];
    const tails = lang === "bg" ? ["", "моля", "от поръчката", "все пак", "нямаме нужда"] : ["", "please", "from the order", "after all", "we don't need it"];
    const structure = this.int(0, 5);
    const lead = structure >= 3 ? this.pick(leads.slice(1)) : "";
    const tail = structure === 2 || structure === 5 ? this.pick(tails.slice(1)) : "";
    const expected = ctx.map((l) => ({ ...l }));
    const e = expected.find((l) => l.uid === t.uid)!;
    const chunks: Chunk[] = [[lead, "O"], [V, "O"]];
    const partial = t.qty > 1 && (structure === 1 || structure === 4);
    if (partial) {
      const k = this.int(1, t.qty - 1);
      chunks.push([lang === "bg" ? bgNumber(k, it.gender) : this.pick(["one", "a", String(k)]).replace(/^(one|a)$/, k === 1 ? "$1" : enNumber(k)), "QTY"], [this.itemSurface(it, lang, k), "ITEM"]);
      e.qty -= k;
    } else {
      if (lang === "en") chunks.push(["the", "O"]);
      chunks.push([lang === "bg" ? this.defSurface(it, "bg") : this.itemSurface(it, "en", 1), "ITEM"]);
      expected.splice(expected.indexOf(e), 1);
    }
    chunks.push([tail, "O"]);
    return this.build("remove", lang, structure, "remove", chunks, ctx, expected);
  }

  fam_replace(lang: Lang): Sample | null {
    const ctx = this.contextLines(this.int(1, 3), (x) => !x.requiresVariant);
    const from = this.pick(ctx);
    const fit = this.items.find((x) => x.id === from.itemId)!;
    const pool = this.items.filter((x) => x.id !== fit.id && !ctx.some((l) => l.itemId === x.id) && !x.requiresVariant);
    const same = pool.filter((x) => x.cat === fit.cat);
    const tit = this.pick(same.length && this.chance(0.7) ? same : pool);
    const F = lang === "bg" ? this.itemSurface(fit, "bg", 1) : this.itemSurface(fit, "en", 1);
    const Fd = lang === "bg" ? this.defSurface(fit, "bg") : F;
    const T = this.itemSurface(tit, lang, 1);
    const forms: Chunk[][] = lang === "bg" ? [
      [["не", "O"], [F, "ITEM"], [", а", "O"], [T, "ITEM"]],
      [["не, не", "O"], [F, "ITEM"], [", а", "O"], [T, "ITEM"]],
      [["смени", "O"], [Fd, "ITEM"], ["с", "O"], [T, "ITEM"]],
      [["вместо", "O"], [Fd, "ITEM"], [this.pick(["дайте", "искам", "донесете", ""]), "O"], [T, "ITEM"]],
      [[T, "ITEM"], ["вместо", "O"], [Fd, "ITEM"]],
      [["сбърках, не", "O"], [F, "ITEM"], ["а", "O"], [T, "ITEM"]],
      [["замени", "O"], [Fd, "ITEM"], ["със", "O"], [T, "ITEM"]],
      [["абе не", "O"], [F, "ITEM"], [", дай", "O"], [T, "ITEM"]],
    ] : [
      [["not", "O"], [F, "ITEM"], [",", "O"], [T, "ITEM"]],
      [["no, not the", "O"], [F, "ITEM"], [", a", "O"], [T, "ITEM"]],
      [["change the", "O"], [F, "ITEM"], ["to a", "O"], [T, "ITEM"]],
      [["make that a", "O"], [T, "ITEM"], ["instead of the", "O"], [F, "ITEM"]],
      [["replace the", "O"], [F, "ITEM"], ["with a", "O"], [T, "ITEM"]],
      [["swap the", "O"], [F, "ITEM"], ["for a", "O"], [T, "ITEM"]],
      [["actually", "O"], [T, "ITEM"], ["instead of", "O"], [F, "ITEM"]],
      [["sorry, i meant", "O"], [T, "ITEM"], [", not", "O"], [F, "ITEM"]],
    ];
    const tIdx = this.int(0, forms.length - 1);
    if (lang === "en" && tIdx === 7) return null; // "X, not Y" order is reversed; skipped to keep labels honest
    const expected = ctx.filter((l) => l !== from).map((l) => ({ ...l }));
    const nl = this.newLine(tit, from.qty);
    if (tit.sizes?.some((s) => s.id === from.size)) nl.size = from.size;
    expected.push(nl);
    return this.build("replace", lang, tIdx, "replace", forms[tIdx], ctx, expected);
  }

  fam_repeat(lang: Lang): Sample | null {
    const ctx = this.contextLines(this.int(1, 2));
    const all = lang === "bg" ? ["същото още веднъж", "още веднъж същото", "пак същото", "повтори", "същото, моля", "и още веднъж същото", "повтори поръчката"] : ["same again", "the same again please", "same again, please", "repeat that", "again the same", "repeat the last one", "the same once more"];
    const one = lang === "bg" ? ["още едно такова", "още един такъв", "още една такава", "дай още едно от същото"] : ["one more of those", "another one of those", "another one"];
    const useOne = this.chance(0.35);
    const list = useOne ? one : all;
    const tIdx = this.int(0, list.length - 1);
    const expected = ctx.map((l) => ({ ...l }));
    if (useOne) expected[expected.length - 1].qty += 1;
    else for (const l of ctx) expected.push({ ...l, uid: l.uid + "r" });
    const chunks: Chunk[] = list[tIdx].split(" ").map((w) => [w, /^(едно|един|една|one)$/.test(w) ? "QTY" : "O"] as Chunk);
    return this.build(useOne ? "repeat_one" : "repeat", lang, tIdx, "repeat", chunks, ctx, expected);
  }

  fam_modify(lang: Lang): Sample | null {
    const ctx = this.contextLines(this.int(1, 3), (x) => !x.requiresVariant);
    const cand = ctx.filter((l) => { const it = this.items.find((x) => x.id === l.itemId)!; return it.components.length || it.extras.length || (it.sizes?.length ?? 0) > 1; });
    if (!cand.length) return null;
    const t = this.pick(cand);
    const it = this.items.find((x) => x.id === t.itemId)!;
    const expected = ctx.map((l) => ({ ...l, removals: [...l.removals], extras: [...l.extras], notes: [...l.notes] }));
    const e = expected.find((l) => l.uid === t.uid)!;
    const X = lang === "bg" ? this.defSurface(it, "bg") : this.itemSurface(it, "en", 1);
    const ops: string[] = [];
    if (it.components.length) ops.push("remove", "remove", "float_remove");
    if (it.extras.length) ops.push("extra", "float_extra");
    if ((it.sizes?.length ?? 0) > 1) ops.push("size");
    ops.push("note");
    const op = this.pick(ops);
    let chunks: Chunk[] = [];
    let tIdx = 0;
    // floating modifiers only make sense when the target is the latest matching line
    if (op === "remove" || op === "float_remove") {
      const c = this.pick(it.components);
      const I = this.ingSurface(c, lang);
      if (op === "float_remove") {
        const later = ctx.slice(ctx.indexOf(t) + 1).some((l) => this.items.find((x) => x.id === l.itemId)!.components.includes(c));
        if (later) return null;
        const f = lang === "bg" ? [["без", "O"], [I, "ING"]] : [["no", "O"], [I, "ING"]];
        const f2 = lang === "bg" ? [["и без", "O"], [I, "ING"], ["моля", "O"]] : [["without", "O"], [I, "ING"], ["please", "O"]];
        const f3 = lang === "bg" ? [["махни", "O"], [I, "ING"]] : [["hold the", "O"], [I, "ING"]];
        const all = [f, f2, f3] as Chunk[][];
        tIdx = 10 + this.int(0, 2); chunks = all[tIdx - 10];
      } else {
        const forms: Chunk[][] = lang === "bg" ? [
          [[X, "ITEM"], ["да е без", "O"], [I, "ING"]], [["направете", "O"], [X, "ITEM"], ["без", "O"], [I, "ING"]], [["на", "O"], [X, "ITEM"], ["без", "O"], [I, "ING"]],
          [["махни", "O"], [I, "ING"], ["от", "O"], [X, "ITEM"]], [["без", "O"], [I, "ING"], ["на", "O"], [X, "ITEM"]], [[X, "ITEM"], ["без", "O"], [I, "ING"], [", моля", "O"]],
        ] : [
          [["make the", "O"], [X, "ITEM"], ["without", "O"], [I, "ING"]], [["no", "O"], [I, "ING"], ["on the", "O"], [X, "ITEM"]], [["the", "O"], [X, "ITEM"], ["without", "O"], [I, "ING"], ["please", "O"]],
          [["take the", "O"], [I, "ING"], ["off the", "O"], [X, "ITEM"]], [["can the", "O"], [X, "ITEM"], ["come without", "O"], [I, "ING"]], [["hold the", "O"], [I, "ING"], ["on the", "O"], [X, "ITEM"]],
        ];
        tIdx = this.int(0, forms.length - 1); chunks = forms[tIdx];
      }
      if (!e.removals.includes(c)) e.removals.push(c);
    } else if (op === "extra" || op === "float_extra") {
      const x = this.pick(it.extras);
      const I = this.ingSurface(x.id, lang);
      if (op === "float_extra") {
        const later = ctx.slice(ctx.indexOf(t) + 1).some((l) => this.items.find((y) => y.id === l.itemId)!.extras.some((z) => z.id === x.id));
        if (later) return null;
        const all: Chunk[][] = lang === "bg" ? [[["с допълнително", "O"], [I, "ING"]], [["и допълнително", "O"], [I, "ING"], ["моля", "O"]], [["сложете още", "O"], [I, "ING"]]] : [[["extra", "O"], [I, "ING"], ["please", "O"]], [["add", "O"], [I, "ING"]], [["with extra", "O"], [I, "ING"]]];
        tIdx = 20 + this.int(0, 2); chunks = all[tIdx - 20];
      } else {
        const s = /^[сз]/.test(I) ? "със" : "с";
        const forms: Chunk[][] = lang === "bg" ? [
          [["на", "O"], [X, "ITEM"], ["сложете допълнително", "O"], [I, "ING"]], [["добавете", "O"], [I, "ING"], ["на", "O"], [X, "ITEM"]], [[X, "ITEM"], ["да е " + s + " допълнително", "O"], [I, "ING"]], [["сложи", "O"], [I, "ING"], ["на", "O"], [X, "ITEM"]],
        ] : [
          [["add extra", "O"], [I, "ING"], ["to the", "O"], [X, "ITEM"]], [["the", "O"], [X, "ITEM"], ["with extra", "O"], [I, "ING"]], [["put some", "O"], [I, "ING"], ["on the", "O"], [X, "ITEM"]], [["can i get extra", "O"], [I, "ING"], ["on the", "O"], [X, "ITEM"]],
        ];
        tIdx = 30 + this.int(0, forms.length - 1); chunks = forms[tIdx - 30];
      }
      const ex = e.extras.find((y) => y.id === x.id);
      if (ex) ex.qty = Math.max(ex.qty, 1); else e.extras = [...e.extras, { id: x.id, qty: 1 }];
    } else if (op === "size") {
      const s = this.pick(it.sizes!.filter((z) => z.id !== t.size));
      const S = this.sizeSurface(it, s.id, lang);
      const forms: Chunk[][] = lang === "bg" ? [[[X, "ITEM"], ["да е", "O"], [S, "SIZE"]], [["направете", "O"], [X, "ITEM"], [S, "SIZE"]], [["нека", "O"], [X, "ITEM"], ["да е", "O"], [S, "SIZE"]]] : [[["make the", "O"], [X, "ITEM"], [S, "SIZE"]], [["can the", "O"], [X, "ITEM"], ["be", "O"], [S, "SIZE"]], [["make it a", "O"], [S, "SIZE"], [X, "ITEM"]]];
      tIdx = 40 + this.int(0, 2); chunks = forms[tIdx - 40];
      e.size = s.id;
    } else {
      const nd = this.pick(this.menu.notes.filter((x) => x.scope === "item"));
      const N = this.pick(this.aliasesOf(nd.aliases, lang));
      const forms: Chunk[][] = lang === "bg" ? [[[X, "ITEM"], ["да е", "O"], [N, "NOTE"]], [["направете", "O"], [X, "ITEM"], [N, "NOTE"]], [["за", "O"], [X, "ITEM"], ["-", "O"], [N, "NOTE"]]] : [[["make the", "O"], [X, "ITEM"], [N, "NOTE"]], [["the", "O"], [X, "ITEM"], [N, "NOTE"], ["please", "O"]], [["can you make the", "O"], [X, "ITEM"], [N, "NOTE"]]];
      tIdx = 50 + this.int(0, 2); chunks = forms[tIdx - 50];
      if (!e.notes.includes(nd.id)) e.notes.push(nd.id);
    }
    return this.build("modify", lang, tIdx, "modify", chunks, ctx, expected);
  }

  fam_note(lang: Lang): Sample | null {
    const ctx = this.contextLines(this.int(1, 2), (x) => !x.requiresVariant);
    const nd = this.pick(this.menu.notes.filter((x) => x.scope === "order"));
    const N = this.pick(this.aliasesOf(nd.aliases, lang));
    const forms: Chunk[][] = lang === "bg" ? [[[N, "NOTE"]], [["и", "O"], [N, "NOTE"], ["моля", "O"]], [["между другото", "O"], [N, "NOTE"]], [["ще е", "O"], [N, "NOTE"]], [["имайте предвид", "O"], [N, "NOTE"]], [["всичко", "O"], [N, "NOTE"]]]
      : [[[N, "NOTE"], ["please", "O"]], [["by the way", "O"], [N, "NOTE"]], [["it's", "O"], [N, "NOTE"]], [["note", "O"], [N, "NOTE"]], [["just so you know", "O"], [N, "NOTE"]], [["and", "O"], [N, "NOTE"]]];
    const tIdx = this.int(0, forms.length - 1);
    return this.build("note", lang, tIdx, "note", forms[tIdx], ctx, ctx, { expectedNotes: [nd.id] });
  }

  fam_question(lang: Lang): Sample | null {
    const ctx = this.contextLines(this.int(0, 2), (x) => !x.requiresVariant);
    const it = this.pick(this.items);
    const unk = this.chance(0.2);
    const X: Chunk = unk ? [this.pick(UNKNOWN[lang]), "ITEM"] : [lang === "bg" ? this.itemSurface(it, "bg", 1) : this.itemSurface(it, "en", 1), "ITEM"];
    const Xd: Chunk = unk ? X : [lang === "bg" ? this.defSurface(it, "bg") : X[0], "ITEM"];
    const forms: Chunk[][] = lang === "bg" ? [
      [["имате ли", "O"], X], [["има ли", "O"], X], [["колко струва", "O"], Xd], [["колко е", "O"], Xd], [["какво има в", "O"], Xd], [["какво съдържа", "O"], Xd],
      [["имате ли нещо вегетарианско", "O"]], [["какво вегетарианско имате", "O"]], [["какво имате за пиене", "O"]], [["какви бири имате", "O"]], [["какви десерти имате", "O"]],
      [Xd, ["вегетарианско ли е", "O"]], [["има ли ядки в", "O"], Xd], [["какво препоръчвате", "O"]], [["може ли менюто", "O"]], [["какви салати имате", "O"]], [["а", "O"], Xd, ["с какво е", "O"]],
    ] : [
      [["do you have", "O"], X], [["do you have any", "O"], X], [["how much is the", "O"], Xd], [["what's in the", "O"], Xd], [["what comes with the", "O"], Xd],
      [["do you have anything vegetarian", "O"]], [["what drinks do you have", "O"]], [["what desserts do you have", "O"]], [["is the", "O"], Xd, ["vegetarian", "O"]],
      [["does the", "O"], Xd, ["have nuts", "O"]], [["what do you recommend", "O"]], [["can i see the menu", "O"]], [["what kind of beer do you have", "O"]], [["how much does the", "O"], Xd, ["cost", "O"]], [["which salads do you have", "O"]],
    ];
    const tIdx = this.int(0, forms.length - 1);
    return this.build("question", lang, tIdx, "question", forms[tIdx], ctx, ctx);
  }

  simple(family: string, intent: Intent, lang: Lang, bg: string[], en: string[], status: "open" | "confirmed" | "cancelled" = "open"): Sample | null {
    const ctx = family === "confirm" ? this.contextLines(this.int(1, 3)) : this.contextLines(this.int(0, 2), (x) => !x.requiresVariant);
    const list = lang === "bg" ? bg : en;
    const leads = lang === "bg" ? LEADS_BG : LEADS_EN;
    const tails = lang === "bg" ? TAILS_BG : TAILS_EN;
    // template = (lead, tail) structure; the core phrase vocabulary is shared between train and test
    const li = this.int(0, leads.length - 1), ti = this.int(0, tails.length - 1);
    const tIdx = li * 10 + ti;
    const chunks: Chunk[] = [[leads[li], "O"], [this.pick(list), "O"], [tails[ti], "O"]];
    const core = chunks[1][0].split(" ");
    const qtyWord = /^(един|една|едно|one)$/;
    const out: Chunk[] = [chunks[0], ...core.map((w) => [w, qtyWord.test(w) && family !== "filler" ? "QTY" : "O"] as Chunk), chunks[2]];
    return this.build(family, lang, tIdx, intent, out, ctx, status === "cancelled" ? [] : ctx, { expectedStatus: status });
  }
  fam_confirm(lang: Lang) { return this.simple("confirm", "confirm", lang, ["това е всичко", "това е", "потвърждавам", "потвърди поръчката", "готово", "да, това е всичко", "точно така, потвърждавам", "пускай поръчката", "изпрати я в кухнята", "това е, благодаря", "да, точно така", "приключихме"], ["that's all", "that's it", "confirm", "confirm the order", "yes, that's everything", "send it to the kitchen", "that's everything, thanks", "we're done", "place the order", "that will be all", "nothing else, thanks"], "confirmed"); }
  fam_cancel(lang: Lang) { return this.simple("cancel", "cancel", lang, ["откажи поръчката", "изтрий всичко", "започни отначало", "няма да поръчваме", "отказваме се", "изчисти поръчката", "забрави всичко", "отмени всичко", "анулирай поръчката"], ["cancel the order", "start over", "forget everything", "clear the order", "cancel everything", "never mind, cancel it", "scrap the order", "let's start again"], "cancelled"); }
  fam_greeting(lang: Lang) { return this.simple("greeting", "greeting", lang, ["здравейте", "добър вечер", "добър ден", "здрасти", "здравей", "добро утро", "благодаря", "мерси", "благодаря ви", "здравейте, как сте", "привет", "ехо"], ["hello", "hi", "good evening", "hi there", "thanks", "thank you", "good afternoon", "hey", "good morning", "cheers"]); }
  fam_filler(lang: Lang) { return this.simple("filler", "filler", lang, ["ъъъ", "хм", "момент", "чакай малко", "да видим", "ами", "ами не знам", "еее", "абе", "един момент", "секунда", "мм чакай да помисля", "значи така"], ["um", "uh", "hmm", "let me see", "one second", "wait", "hold on", "let me think", "er", "so", "okay let me check"]); }
}

const LEADS_BG = ["", "", "ами", "добре", "така", "ок", "е", "да"];
const LEADS_EN = ["", "", "okay", "alright", "so", "well", "right", "yes"];
const TAILS_BG = ["", "", "моля", "благодаря", "значи", "тогава"];
const TAILS_EN = ["", "", "please", "thanks", "then", "for now"];
const FAMILY_WEIGHTS: [string, number][] = [
  ["add", 30], ["add_scope", 5], ["add_distrib", 3], ["add_people", 4], ["add_more", 5], ["remove", 8], ["replace", 8], ["repeat", 4],
  ["modify", 10], ["question", 9], ["note", 4], ["confirm", 4], ["cancel", 3], ["greeting", 3], ["filler", 2], ["correct", 2], ["subset_variant", 2],
];
const BG_PREFIX = ["", "искам", "ще искам", "дайте ми", "може ли", "бих искал", "бих искала", "за мен", "ще взема", "ще вземем", "донесете ни", "за масата", "искаме", "аз ще взема", "може ли да ни донесете", "моля", "ще поръчам", "ще си поръчам", "дай", "донеси ми", "може ли да получа", "ще пием", "за начало", "ще ядем", "нека да е"];
const EN_PREFIX = ["", "i want", "i'd like", "can i get", "give me", "we'll have", "could we get", "i'll have", "can we have", "let me get", "we would like", "i'll take", "bring us", "for the table", "may i have", "we'll take", "get me", "i would like", "let's do"];
const BG_SUFFIX = ["моля", "ако обичате", "благодаря", "това е засега", "моля ви"];
const EN_SUFFIX = ["please", "thanks", "thank you", "for now", "please and thanks"];

function weighted(rnd: () => number, ws: [string, number][]): string {
  const tot = ws.reduce((s, [, w]) => s + w, 0);
  let x = rnd() * tot;
  for (const [k, w] of ws) { x -= w; if (x < 0) return k; }
  return ws[0][0];
}
function shuffle<T>(a: T[], rnd: () => number): T[] { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function typo(s: string, rnd: () => number): string {
  const words = s.split(" ");
  const idx = words.findIndex((w) => w.length >= 6);
  if (idx < 0) return s;
  const w = [...words[idx]];
  const i = 1 + Math.floor(rnd() * (w.length - 2));
  const op = Math.floor(rnd() * 3);
  if (op === 0) [w[i], w[i + 1]] = [w[i + 1] ?? w[i], w[i]];
  else if (op === 1) w.splice(i, 1);
  else w.splice(i, 0, w[i]);
  words[idx] = w.join("");
  return words.join(" ");
}

/** Hold out whole templates: hash(tid) % 5 === 0 goes to the test split. */
export function isHeldOut(tid: string): boolean { return hashStr(tid) % 5 === 0; }

export function generate(menu: Menu, n: number, seed = 7): Sample[] {
  const g = new Generator(menu, seed);
  const out: Sample[] = [];
  let guard = 0;
  while (out.length < n && guard++ < n * 5) { const s = g.sample(); if (s) out.push(s); }
  return out;
}
