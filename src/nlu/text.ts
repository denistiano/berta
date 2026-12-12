// Text normalization, transliteration and fuzzy string helpers shared by
// training, the parser and the browser.

const LAT_HOMOGLYPH: Record<string, string> = { a: "а", e: "е", o: "о", p: "р", c: "с", x: "х", y: "у", k: "к", m: "м", t: "т", b: "в", h: "н", i: "і" };
const CYR_RE = /[\u0400-\u04FF]/;
const LAT_RE = /[a-z]/;

export function isCyrillic(w: string): boolean { return CYR_RE.test(w); }
export function isLatin(w: string): boolean { return LAT_RE.test(w) && !CYR_RE.test(w); }

/** Replace stray Latin look-alike letters inside a mostly Cyrillic word (common with mixed keyboards / ASR). */
function fixHomoglyphs(w: string): string {
  if (!CYR_RE.test(w) || !LAT_RE.test(w)) return w;
  let cyr = 0, lat = 0;
  for (const ch of w) { if (CYR_RE.test(ch)) cyr++; else if (LAT_RE.test(ch)) lat++; }
  if (cyr < lat) return w;
  return [...w].map((ch) => (LAT_HOMOGLYPH[ch] && ch !== "i" ? LAT_HOMOGLYPH[ch] : ch === "i" ? "и" : ch)).join("");
}

export function normalizeText(s: string): string {
  let t = s.normalize("NFC").toLowerCase();
  t = t.replace(/[„“”"«»]/g, " ").replace(/[’‘`´]/g, "'");
  t = t.replace(/ѝ/g, "и").replace(/ё/g, "йо");
  t = t.replace(/\p{L}+/gu, (w) => fixHomoglyphs(w));
  t = t.replace(/(\d),(\d)/g, "$1.$2");
  // Latin-typed Bulgarian: kebap4eta -> kebapcheta, 6opska -> shopska, golqma -> golyama
  t = t.replace(/[a-z0-9]*[a-z][a-z0-9]*/g, (w) => /\d/.test(w) || w.includes("q") ? w.replace(/(?<=[a-z])4|4(?=[a-z]{2})/g, "ch").replace(/(?<=[a-z])6|6(?=[a-z]{2})/g, "sh").replace(/q(?!u)/g, "ya") : w);
  // 2x, 2 х, 2бр., 2 броя, 2 pcs  -> 2
  t = t.replace(/(\d+(?:\.\d+)?)\s*(?:x|х|бр\.?|броя|брой|pcs|pieces)(?=$|[\s,.!?;])/g, "$1 ");
  // x2 / х2 -> 2
  t = t.replace(/(^|[\s,])(?:x|х)\s?(\d+)(?=$|[\s,.!?;])/g, "$1$2");
  // hyphen between letters -> space (кока-кола, по-люто, хот-дог)
  t = t.replace(/(\p{L})-(?=\p{L})/gu, "$1 ");
  return t;
}

export function tokenize(s: string): string[] {
  const t = normalizeText(s);
  const m = t.match(/\d+(?:\.\d+)?|[\p{L}\p{M}']+/gu) ?? [];
  return m.map((x) => x.replace(/^'+|'+$/g, "")).filter((x) => x.length > 0);
}

const BG_LAT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya", і: "i", ѣ: "e", ѫ: "a",
};

/** Bulgarian official (streamlined) transliteration, character by character. */
export function toLatin(s: string): string {
  let out = "";
  for (const ch of s) out += BG_LAT[ch] ?? ch;
  return out;
}

const skelCache = new Map<string, string>();
/**
 * A lossy phonetic skeleton used for matching: Cyrillic and Latin-typed Bulgarian
 * collapse onto the same string ("шопска" and "shopska" -> "shopska").
 */
export function skeleton(token: string): string {
  const hit = skelCache.get(token);
  if (hit !== undefined) return hit;
  let s = token.toLowerCase();
  if (isCyrillic(s)) s = toLatin(s);
  s = s.normalize("NFD").replace(/\p{M}+/gu, "");
  if (/[a-z]/.test(s)) s = s.replace(/6/g, "sh").replace(/4/g, "ch");
  s = s.replace(/'/g, "");
  s = s.replace(/zh/g, "j").replace(/sht/g, "st").replace(/t[sz]/g, "c").replace(/[yij]u/g, "u").replace(/[yij]a/g, "a")
    .replace(/ph/g, "f").replace(/w/g, "v").replace(/y/g, "i").replace(/q/g, "k").replace(/ck/g, "k").replace(/x/g, "ks");
  s = s.replace(/(.)\1+/g, "$1");
  if (skelCache.size > 50000) skelCache.clear();
  skelCache.set(token, s);
  return s;
}

const SUFFIXES = ["ovete", "ite", "ata", "ato", "eta", "ove", "ovi", "ta", "to", "te", "at", "ut", "es", "a", "o", "e", "i", "s"];
const stemCache = new Map<string, string[]>();
/** Candidate stems of a skeleton: the word plus up to two rounds of inflection stripping. */
export function stems(skel: string): string[] {
  const hit = stemCache.get(skel);
  if (hit) return hit;
  const out = new Set<string>([skel]);
  let frontier = [skel];
  for (let round = 0; round < 2; round++) {
    const next: string[] = [];
    for (const w of frontier) {
      for (const suf of SUFFIXES) {
        if (w.endsWith(suf) && w.length - suf.length >= 3) {
          const st = w.slice(0, -suf.length);
          if (!out.has(st)) { out.add(st); next.push(st); }
        }
      }
    }
    frontier = next;
  }
  const arr = [...out];
  if (stemCache.size > 50000) stemCache.clear();
  stemCache.set(skel, arr);
  return arr;
}

/** Optimal string alignment (restricted Damerau-Levenshtein) distance. */
export function damerau(a: string, b: string): number {
  const n = a.length, m = b.length;
  if (n === 0) return m;
  if (m === 0) return n;
  let p2 = new Array(m + 1).fill(0), p1 = new Array(m + 1), cur = new Array(m + 1);
  for (let j = 0; j <= m; j++) p1[j] = j;
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(p1[j] + 1, cur[j - 1] + 1, p1[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
      cur[j] = v;
    }
    [p2, p1, cur] = [p1, cur, p2];
  }
  return p1[m];
}

/** Similarity of two skeleton tokens in [0,1]. Inflection-aware, typo-tolerant, strict on short words. */
const SUF3 = new Set(["", "s", "es", "a", "i", "ta", "at", "te", "ut", "ia"]);
function ok3(stem: string, w: string): boolean { return w.startsWith(stem) && SUF3.has(w.slice(stem.length)); }
/** true if the token's lexicon match is trustworthy: 3-letter stems only via safe endings */
export function stemOk(stem: string, w: string): boolean { return stem.length >= 4 || (stem.length === 3 && ok3(stem, w)); }
const simCache = new Map<string, number>();
export function tokenSim(a: string, b: string): number {
  if (a === b) return 1;
  const key = a < b ? a + "|" + b : b + "|" + a;
  const hit = simCache.get(key);
  if (hit !== undefined) return hit;
  const v = tokenSimRaw(a, b);
  if (simCache.size > 200000) simCache.clear();
  simCache.set(key, v);
  return v;
}
function tokenSimRaw(a: string, b: string): number {
  const sa = stems(a), sb = stems(b);
  const short = Math.min(a.length, b.length);
  for (const x of sa) {
    if (x.length < 3) continue;
    if (x.length === 3 && !(ok3(x, a) && ok3(x, b))) continue;
    for (const y of sb) if (x === y) return 0.95;
  }
  const minLen = Math.min(a.length, b.length);
  const maxEdits = minLen <= 4 ? 0 : minLen <= 7 ? 1 : 2;
  if (maxEdits === 0) return 0;
  // compare the shortest stems too, so "бургерът" ~ "бургр"
  let best = 0;
  const pairs: [string, string][] = [[a, b]];
  for (const [x, y] of pairs) {
    if (Math.abs(x.length - y.length) > maxEdits) continue;
    const d = damerau(x, y);
    if (d <= maxEdits) best = Math.max(best, 0.9 - 0.08 * d);
  }
  return best;
}

export function hashStr(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
