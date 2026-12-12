/**
 * Menu-aware clean-up of raw speech-recognition text before it reaches the parser.
 *
 * Whisper is multilingual and sometimes writes Bulgarian with Russian spelling ("классический",
 * "в место", "чурба"), splits or glues menu words ("за горка" → "загорка", "бобчорба" →
 * "боб чорба") or anglicises dish names ("kebabs"). We only rewrite a word when the result is a
 * known menu / ordering word and the original is not, so ordinary sentences pass through untouched
 * (tests/voice.test.ts checks every hand-written parser case is left unchanged).
 */
import type { Menu } from "../nlu/types";
import { skeleton, tokenSim } from "../nlu/text";

/** Known Whisper hallucinations on silence / noise (subtitle artefacts from its training data). */
const HALLUCINATIONS = [
  /^(продължение следва|субтитри.*|субтитры.*|абонирайте се.*|благодаря за вниманието|thank you|thanks for watching.*|you|\.+|…)$/i,
  /amara\.org/i,
];

export function isHallucination(text: string): boolean {
  const s = text.trim().replace(/[!?.,]+$/g, "").trim();
  if (!s) return true;
  return HALLUCINATIONS.some((r) => r.test(s)) || /^[\s\p{P}\p{S}]*$/u.test(s);
}

/** Ordering words that are not menu items but matter to the parser. */
const ORDER_WORDS = ["вместо", "без", "със", "допълнително", "голяма", "голям", "малка", "малък", "половинка", "двойна", "instead", "without", "extra", "large", "small"];

/** Frequent recogniser confusions in a restaurant context (lower-case word -> replacement). */
const CONFUSIONS: Record<string, string> = {
  "кула": "кола", "кули": "коли", "кулата": "колата",
  "чурба": "чорба", "чурби": "чорби",
  "кебаб": "кебапче", "кебаба": "кебапчета", "кебабчета": "кебапчета", "кебабче": "кебапче",
  "kebab": "kebapche", "kebabs": "kebapche", "kebap": "kebapche", "kebaps": "kebapche",
};

const LETTERS = /^\p{L}+$/u;

export class AsrFixer {
  private vocab = new Set<string>();
  private vocabList: string[] = [];

  constructor(menu: Menu) {
    const words = new Set<string>(ORDER_WORDS);
    const add = (s?: string) => { if (s) for (const w of s.toLowerCase().split(/[^\p{L}]+/u)) if (w.length >= 3) words.add(w); };
    for (const it of menu.items) {
      add(it.bg); add(it.en); add(it.forms?.pl); add(it.forms?.def);
      it.aliases.bg.forEach(add); it.aliases.en.forEach(add);
      for (const v of it.variants ?? []) { add(v.bg); add(v.en); v.aliases.bg.forEach(add); v.aliases.en.forEach(add); }
    }
    for (const ing of Object.values(menu.ingredients ?? {})) { add(ing.name.bg); add(ing.name.en); ing.aliases.bg.forEach(add); ing.aliases.en.forEach(add); }
    for (const w of words) { const k = skeleton(w); if (k.length >= 3) this.vocab.add(k); }
    this.vocabList = [...this.vocab];
  }

  /** best similarity of a word against the menu vocabulary (0..1) */
  score(word: string): number {
    const k = skeleton(word.toLowerCase());
    if (k.length < 3) return 0;
    if (this.vocab.has(k)) return 1;
    let best = 0;
    for (const v of this.vocabList) { if (Math.abs(v.length - k.length) > 3) continue; const s = tokenSim(v, k); if (s > best) best = s; }
    return best;
  }

  /** Russian-style spellings Whisper produces for Bulgarian words. */
  private bulgarianize(w: string): string[] {
    const out = new Set<string>();
    const dd = w.replace(/(\p{L})\1/gu, "$1");
    out.add(dd);
    for (const x of [w, dd]) {
      out.add(x.replace(/ий$/u, "и").replace(/ый$/u, "и").replace(/ы/gu, "и").replace(/э/gu, "е").replace(/ё/gu, "е"));
      out.add(x.replace(/ий$/u, "и").replace(/ая$/u, "а").replace(/ое$/u, "о"));
    }
    out.delete(w);
    return [...out];
  }

  private fixWord(core: string): string {
    const lower = core.toLowerCase();
    const keepCase = (r: string) => (core[0] !== lower[0] ? r[0].toUpperCase() + r.slice(1) : r);
    if (CONFUSIONS[lower]) return keepCase(CONFUSIONS[lower]);
    if (core.length < 4 || !LETTERS.test(core) || this.score(core) >= 0.85) return core;
    for (const c of this.bulgarianize(lower)) if (this.score(c) >= 0.92) return keepCase(c);
    return core;
  }

  fix(text: string): string {
    // phrase-level Russian-isms: "в место" / "в месту" -> "вместо"
    text = text.replace(/(^|[\s,])[вВ]\s+мест[оуа](?=$|[\s,.!?])/gu, "$1вместо");
    const parts = text.trim().split(/\s+/).filter(Boolean);
    const out: string[] = [];
    const core = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i];
      const b = parts[i + 1];
      const ca = core(a);
      // join: "за горка" -> "загорка", "в место" -> "вместо" (only if neither half is itself a menu word)
      if (b && !/[,.;!?]$/.test(a)) {
        const cb = core(b);
        if (ca && cb && LETTERS.test(ca) && LETTERS.test(cb) && ca.length <= 6) {
          const joined = (ca + cb).toLowerCase();
          if (this.score(joined) >= 0.92 && this.score(cb) < 0.85 && this.score(ca) < 0.85) {
            out.push(a.slice(0, a.indexOf(ca)) + joined + b.slice(b.indexOf(cb) + cb.length));
            i++;
            continue;
          }
        }
      }
      // split: "бобчорба" -> "боб чорба"
      if (ca.length >= 7 && LETTERS.test(ca) && this.score(ca) < 0.75) {
        let split = "";
        for (let k = 3; k <= ca.length - 3 && !split; k++) {
          const l = this.fixWord(ca.slice(0, k)), r = this.fixWord(ca.slice(k));
          if (this.score(l) >= 0.92 && this.score(r) >= 0.9) split = l + " " + r;
        }
        if (split) { out.push(a.replace(ca, split)); continue; }
      }
      // "са салата" -> "със салата" (Whisper's spelling of the preposition before a dish/ingredient)
      if (ca.toLowerCase() === "са" && b && i > 0 && !/[?]/.test(text) && this.score(core(b)) >= 0.92 && !/^(кои|какви|те|това|тези|колко)$/i.test(core(parts[i - 1]))) {
        out.push(a.replace(ca, ca[0] === "С" ? "Със" : "със"));
        continue;
      }
      if (ca) { const f = this.fixWord(ca); if (f !== ca) { out.push(a.replace(ca, f)); continue; } }
      out.push(a);
    }
    return out.join(" ");
  }
}
