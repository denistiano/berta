/**
 * Generated complex orders: whole tables with per-person splits, in Bulgarian, English,
 * Latin-script Bulgarian and shouty/no-punctuation ASR style, plus short multi-turn sessions.
 * Deterministic (seeded). Phrasings here are independent of src/train/generate.ts.
 */
import { toLatin } from "../src/nlu/text";
import type { XCase } from "./complex-cases";

function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
type G = "m" | "f" | "n";
const BGN: Record<G, string[]> = { m: ["", "един", "два", "три", "четири", "пет"], f: ["", "една", "две", "три", "четири", "пет"], n: ["", "едно", "две", "три", "четири", "пет"] };
const ENN = ["", "a", "two", "three", "four", "five"];
interface P { spec: string; g: G; bg1: string; bgN: string; en1: string; enN: string; mods?: [string, string, string][] }
// mods: [bg, en, spec-suffix]
const POOL: P[] = [
  { spec: "shopska", g: "f", bg1: "шопска салата", bgN: "шопски салати", en1: "shopska salad", enN: "shopska salads", mods: [["без лук", "without onion", "-onion"], ["с маслини", "with olives", "+olives"]] },
  { spec: "tarator", g: "m", bg1: "таратор", bgN: "таратора", en1: "tarator", enN: "tarators" },
  { spec: "kebapche", g: "n", bg1: "кебапче", bgN: "кебапчета", en1: "kebapche", enN: "kebapche" },
  { spec: "kyufte", g: "n", bg1: "кюфте", bgN: "кюфтета", en1: "kyufte", enN: "kyufte" },
  { spec: "classic_burger", g: "m", bg1: "бургер", bgN: "бургера", en1: "burger", enN: "burgers", mods: [["без лук", "without onion", "-onion"], ["с бекон", "with bacon", "+bacon"], ["със салата вместо картофи", "with salad instead of fries", "fries>side_salad"]] },
  { spec: "cheeseburger", g: "m", bg1: "чийзбургер", bgN: "чийзбургера", en1: "cheeseburger", enN: "cheeseburgers", mods: [["без кисели краставички", "without pickles", "-pickles"], ["с халапеньо", "with jalapenos", "+jalapeno"]] },
  { spec: "musaka", g: "f", bg1: "мусака", bgN: "мусаки", en1: "moussaka", enN: "moussakas" },
  { spec: "beer#zagorka", g: "f", bg1: "бира Загорка", bgN: "бири Загорка", en1: "Zagorka beer", enN: "Zagorka beers" },
  { spec: "beer#kamenitza", g: "f", bg1: "бира Каменица", bgN: "бири Каменица", en1: "Kamenitza beer", enN: "Kamenitza beers" },
  { spec: "coke", g: "f", bg1: "кола", bgN: "коли", en1: "coke", enN: "cokes", mods: [["без лед", "without ice", "-ice"]] },
  { spec: "coke@large", g: "f", bg1: "голяма кола", bgN: "големи коли", en1: "large coke", enN: "large cokes" },
  { spec: "ayran", g: "m", bg1: "айрян", bgN: "айряна", en1: "ayran", enN: "ayrans" },
  { spec: "espresso", g: "n", bg1: "кафе", bgN: "кафета", en1: "coffee", enN: "coffees" },
  { spec: "palachinka", g: "f", bg1: "палачинка", bgN: "палачинки", en1: "pancake", enN: "pancakes", mods: [["с шоколад", "with chocolate", "+chocolate"], ["с мед", "with honey", "+honey"]] },
  { spec: "duner", g: "m", bg1: "дюнер", bgN: "дюнера", en1: "doner", enN: "doners", mods: [["без лук", "without onion", "-onion"], ["с люто", "spicy", "!spicy"]] },
  { spec: "lemonade", g: "f", bg1: "лимонада", bgN: "лимонади", en1: "lemonade", enN: "lemonades" },
  { spec: "chicken_soup", g: "f", bg1: "пилешка супа", bgN: "пилешки супи", en1: "chicken soup", enN: "chicken soups" },
  { spec: "pork_chop", g: "f", bg1: "свинска пържола", bgN: "свински пържоли", en1: "pork chop", enN: "pork chops", mods: [["добре изпечена", "well done", "!well_done"], ["с ориз вместо картофи", "with rice instead of fries", "fries>rice"]] },
  { spec: "baklava", g: "f", bg1: "баклава", bgN: "баклави", en1: "baklava", enN: "baklavas" },
  { spec: "caesar", g: "f", bg1: "салата Цезар", bgN: "салати Цезар", en1: "caesar salad", enN: "caesar salads", mods: [["без крутони", "without croutons", "-croutons"]] },
  { spec: "fresh_orange", g: "m", bg1: "фреш портокал", bgN: "фреша портокал", en1: "fresh orange juice", enN: "fresh orange juices" },
  { spec: "hot_dog", g: "m", bg1: "хот-дог", bgN: "хот-дога", en1: "hot dog", enN: "hot dogs", mods: [["без горчица", "without mustard", "-mustard"]] },
];
const PERSONS_BG = ["за мен", "за жена ми", "за мъжа ми", "за колегата", "за сина ми", "за дъщеря ми", "за приятеля ми", "за майка ми"];
const PERSONS_EN = ["for me", "for my wife", "for my husband", "for my colleague", "for my son", "for my daughter", "for my friend", "for my mum"];
const LEADS_BG = ["", "Здравейте, ", "Значи, ", "Добре, ", "Ами ", "Моля, "];
const LEADS_EN = ["", "Hi, ", "So, ", "Okay, ", "Right, "];

interface Pick { p: P; n: number; mod?: [string, string, string] }
function table(r: () => number) {
  const persons = 2 + Math.floor(r() * 3);
  const pidx = [...PERSONS_BG.keys()].sort(() => r() - 0.5).slice(0, persons);
  const groups: { who: number; picks: Pick[] }[] = [];
  for (const who of pidx) {
    const k = 1 + Math.floor(r() * 3);
    const used = new Set<string>();
    const picks: Pick[] = [];
    while (picks.length < k) {
      const p = POOL[Math.floor(r() * POOL.length)];
      if (used.has(p.spec)) continue; used.add(p.spec);
      const n = r() < 0.6 ? 1 : 2 + Math.floor(r() * 4);
      const mod = p.mods && r() < 0.45 ? p.mods[Math.floor(r() * p.mods.length)] : undefined;
      picks.push({ p, n, mod });
    }
    groups.push({ who, picks });
  }
  return groups;
}
function joinList(xs: string[], and: string) { return xs.length === 1 ? xs[0] : xs.slice(0, -1).join(", ") + " " + and + " " + xs[xs.length - 1]; }
function bgPick(k: Pick) { return BGN[k.p.g][k.n] + " " + (k.n === 1 ? k.p.bg1 : k.p.bgN) + (k.mod ? " " + k.mod[0] : ""); }
function enPick(k: Pick) { return ENN[k.n] + " " + (k.n === 1 ? k.p.en1 : k.p.enN) + (k.mod ? " " + k.mod[1] : ""); }
function wantOf(groups: { picks: Pick[] }[]) {
  return groups.flatMap((g) => g.picks.map((k) => { const [id, ...rest] = k.p.spec.split(" "); return k.n + " " + id + (k.mod ? " " + k.mod[2] : "") + (rest.length ? " " + rest.join(" ") : ""); })).join("; ");
}
function bgSentence(groups: ReturnType<typeof table>, r: () => number) {
  const parts = groups.map((g, i) => (i === groups.length - 1 && i > 0 ? "а " : "") + PERSONS_BG[g.who] + " " + joinList(g.picks.map(bgPick), "и"));
  return LEADS_BG[Math.floor(r() * LEADS_BG.length)] + parts.join(", ");
}
function enSentence(groups: ReturnType<typeof table>, r: () => number) {
  const parts = groups.map((g, i) => (i === groups.length - 1 && i > 0 ? "and " : "") + PERSONS_EN[g.who] + " " + joinList(g.picks.map(enPick), "and"));
  return LEADS_EN[Math.floor(r() * LEADS_EN.length)] + parts.join(", ");
}

export function generated(): XCase[] {
  const out: XCase[] = [];
  const r = rng(20261212);
  for (let i = 0; i < 100; i++) { const g = table(r); out.push({ id: "gen-bg-" + i, lang: "bg", family: "gen-table", turns: [bgSentence(g, r)], want: wantOf(g) }); }
  for (let i = 0; i < 40; i++) { const g = table(r); out.push({ id: "gen-en-" + i, lang: "en", family: "gen-table", turns: [enSentence(g, r)], want: wantOf(g) }); }
  for (let i = 0; i < 40; i++) { const g = table(r); out.push({ id: "gen-lat-" + i, lang: "lat", family: "gen-translit", turns: [toLatin(bgSentence(g, r).toLowerCase())], want: wantOf(g) }); }
  for (let i = 0; i < 30; i++) { const g = table(r); out.push({ id: "gen-caps-" + i, lang: "bg", family: "gen-asr", turns: [bgSentence(g, r).replace(/[,.]/g, "").toUpperCase()], want: wantOf(g) }); }
  // sessions: one person per turn, then "още едно" of a previous single item, then confirm
  for (let i = 0; i < 30; i++) {
    const g = table(r);
    const turns = g.map((x) => joinList(x.picks.map(bgPick), "и"));
    const single = g.flatMap((x) => x.picks).find((k) => !k.mod && k.n === 1 && !k.p.spec.includes("@"));
    let want = wantOf(g);
    if (single) { turns.push("още " + BGN[single.p.g][1] + " " + single.p.bg1); want += "; 1 " + single.p.spec; }
    turns.push(r() < 0.5 ? "това е всичко" : "потвърждавам");
    out.push({ id: "gen-ses-" + i, lang: "bg", family: "gen-session", turns, want: want + "; S:confirmed" });
  }
  return out;
}
