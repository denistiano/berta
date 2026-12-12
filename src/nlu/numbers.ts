import { isCyrillic, isLatin, skeleton } from "./text";

export interface Qty { n: number; approx?: boolean; scope?: boolean }

const BG: Record<string, Qty> = {
  един: { n: 1 }, една: { n: 1 }, едно: { n: 1 }, единия: { n: 1, scope: true }, единият: { n: 1, scope: true }, едната: { n: 1, scope: true }, едното: { n: 1, scope: true }, едните: { n: 1, scope: true }, единя: { n: 1, scope: true },
  два: { n: 2 }, две: { n: 2 }, двама: { n: 2 }, двете: { n: 2, scope: true }, двата: { n: 2, scope: true }, двамата: { n: 2, scope: true },
  три: { n: 3 }, трима: { n: 3 }, трите: { n: 3, scope: true }, четири: { n: 4 }, четирима: { n: 4 }, пет: { n: 5 }, петима: { n: 5 },
  шест: { n: 6 }, шестима: { n: 6 }, седем: { n: 7 }, осем: { n: 8 }, девет: { n: 9 }, десет: { n: 10 },
  единайсет: { n: 11 }, единадесет: { n: 11 }, дванайсет: { n: 12 }, дванадесет: { n: 12 }, тринайсет: { n: 13 }, тринадесет: { n: 13 },
  четиринайсет: { n: 14 }, четиринадесет: { n: 14 }, петнайсет: { n: 15 }, петнадесет: { n: 15 }, шестнайсет: { n: 16 }, шестнадесет: { n: 16 },
  седемнайсет: { n: 17 }, седемнадесет: { n: 17 }, осемнайсет: { n: 18 }, осемнадесет: { n: 18 }, деветнайсет: { n: 19 }, деветнадесет: { n: 19 },
  двайсет: { n: 20 }, двадесет: { n: 20 }, няколко: { n: 3, approx: true }, чифт: { n: 2 }, дузина: { n: 12 },
};
const EN: Record<string, Qty> = {
  one: { n: 1 }, a: { n: 1 }, an: { n: 1 }, single: { n: 1 }, two: { n: 2 }, three: { n: 3 }, four: { n: 4 }, five: { n: 5 }, six: { n: 6 }, seven: { n: 7 },
  eight: { n: 8 }, nine: { n: 9 }, ten: { n: 10 }, eleven: { n: 11 }, twelve: { n: 12 }, thirteen: { n: 13 }, fourteen: { n: 14 }, fifteen: { n: 15 },
  sixteen: { n: 16 }, seventeen: { n: 17 }, eighteen: { n: 18 }, nineteen: { n: 19 }, twenty: { n: 20 }, couple: { n: 2, approx: true }, few: { n: 3, approx: true },
  several: { n: 3, approx: true }, dozen: { n: 12 }, pair: { n: 2 },
};
// Latin-typed Bulgarian numerals ("dve biri"), keyed by skeleton; "a" is excluded (Bulgarian conjunction "а").
const BG_LAT = new Map<string, Qty>();
for (const [w, q] of Object.entries(BG)) { const sk = skeleton(w); if (sk.length > 1) BG_LAT.set(sk, q); }

export function parseNumberToken(raw: string): Qty | null {
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0 || n > 99) return null;
    return { n };
  }
  if (isCyrillic(raw)) return BG[raw] ?? null;
  if (isLatin(raw)) {
    if (EN[raw]) return EN[raw];
    const q = BG_LAT.get(skeleton(raw));
    return q ?? null;
  }
  return null;
}

/** Parse a QTY span ("две", "2", "a couple of", "двайсет и две"). */
export function parseQty(tokens: string[]): Qty | null {
  let total = 0, found: Qty | null = null;
  for (const t of tokens) {
    const q = parseNumberToken(t);
    if (q) { total += q.n; found = { ...q, n: total }; }
  }
  return found;
}

export function isNumberWord(raw: string): boolean { return parseNumberToken(raw) !== null; }

/** Bulgarian numeral agreeing with a gender, for the data generator. */
export function bgNumber(n: number, gender: string): string {
  if (n === 1) return gender === "f" ? "една" : gender === "n" ? "едно" : gender === "pl" ? "едни" : "един";
  if (n === 2) return gender === "m" ? "два" : "две";
  const w = ["", "", "", "три", "четири", "пет", "шест", "седем", "осем", "девет", "десет", "единайсет", "дванайсет"];
  return w[n] ?? String(n);
}
export function enNumber(n: number): string {
  return ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"][n] ?? String(n);
}
