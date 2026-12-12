import { skeleton, tokenize } from "./text";

/** Function-word cues that steer the grammar. Matched on skeletons, so Latin-typed Bulgarian works too. */
export type CueType = "REMOVE" | "EXTRA" | "SUBST" | "DOUBLE" | "SCOPE" | "REST" | "ALL" | "AND" | "NEG" | "DISTRIB" | "MORE" | "TIMES" | "FROM" | "FILL" | "SAME" | "CORR" | "ORDER" | "CAT" | "KEEP";

const RAW: [CueType, string[]][] = [
  ["REMOVE", ["без", "without", "no", "minus", "hold the", "but no", "не слагай", "не слагайте", "махни", "махнете", "премахни", "премахнете", "remove", "take off", "skip the", "skip", "без да има", "forget the", "forget", "i don't want", "i do not want", "don't want", "we don't want", "lose the", "lose", "не искам", "не искаме", "не ща", "не искам вече", "не искаме вече", "nothing", "leave out", "leave off", "cancel", "cancel the", "drop", "drop the", "scratch", "scratch the", "get rid of", "get rid of the", "отмени", "откажи", "изтрий", "изтрийте", "разкарай", "махай", "забрави"]],
  ["EXTRA", ["с", "със", "with", "plus", "допълнително", "допълнителен", "допълнителна", "допълнителни", "extra", "добави", "добавете", "сложи", "сложете", "add", "повече", "more", "and extra", "отгоре", "on top", "още"]],
  ["SUBST", ["вместо", "instead of", "instead", "в замяна на", "rather than"]],
  ["DOUBLE", ["двойно", "двойна", "двоен", "двойни", "double", "extra double"]],
  ["SCOPE", ["от тях", "от които", "of them", "of those", "of these", "от бургерите", "измежду тях"]],
  ["REST", ["другите", "другият", "другия", "останалите", "the rest", "the others", "the other", "другата", "другото"]],
  ["ALL", ["на всичките", "всичките", "all of the", "every one of them", "на всички", "за всички", "всички", "всичко", "навсякъде", "all of them", "on all", "for all", "everything", "for everyone", "all"]],
  ["AND", ["и", "and", "а", "also", "също", "както и", "after that", "after", "after that a", "плюс още", "then"]],
  ["NEG", ["не", "not", "nope"]],
  ["DISTRIB", ["по", "each"]],
  ["TIMES", ["пъти", "пъть", "times", "веднъж", "once", "twice"]],
  ["FROM", ["от", "from", "on the", "на", "off", "off the", "for the", "to the", "за"]],
  ["SAME", ["същото", "такъв", "такова", "такава", "такива", "от същото", "от същите", "от тях също", "the same", "same", "of those", "of the same", "like that", "същия", "същата"]],
  ["KEEP", ["не махай", "не махайте", "не маха", "don't remove", "do not remove", "keep the"]],
  ["CORR", ["тоест", "i e", "that is", "по добре", "по скоро", "всъщност", "actually", "make that", "or rather", "rather", "i mean", "искам да кажа", "чакай", "чакайте", "wait", "hold on", "абе не"]],
  ["ORDER", ["дай", "дайте", "дай ми", "дайте ми", "дайте ни", "донеси", "донесете", "донеси ми", "донесете ни", "give me", "bring", "bring me", "bring us", "i'll have", "i'll take", "we'll have", "we'll take", "i'd like", "i want", "искам", "искаме", "ще взема", "ще вземем", "ще искам"]],
  ["FILL", ["чакай малко", "чакайте малко", "един момент", "момент", "все пак", "без значение каква", "без значение какъв", "без значение какво", "няма значение каква", "без значение", "няма значение", "doesn't matter", "no matter", "за десерт", "for dessert", "после", "не забравяйте", "не забравяй", "don't forget", "do not forget", "no that's fine", "no that's ok", "that's fine", "това е добре", "нормален", "нормална", "нормално", "обикновен", "обикновена", "regular", "normal", "броя", "бройки",
    "за мен", "за нея", "за него", "за нас", "за малкия", "за малката", "за детето", "за жена ми", "за мъжа ми", "за колегата", "за колежката", "за приятеля ми", "за приятелката ми", "за сина ми", "за дъщеря ми", "за майка ми", "за баща ми", "за брат ми", "за сестра ми", "за първото дете", "за второто дете", "за първото", "за второто", "за баба", "за дядо",
    "for me", "for her", "for him", "for us", "for my wife", "for my husband", "for my son", "for my daughter", "for my friend", "for my colleague", "for my mum", "for my mom", "for my dad", "for the kid", "for the first kid", "for the second kid",
    "трима сме", "двама сме", "четирима сме", "петима сме", "ние сме трима", "ние сме двама", "ние сме четирима", "маса за двама", "маса за трима", "маса за четирима", "we are three", "there are three of us", "there are four of us", "table for two", "table for three", "table for four",
    "между другото", "by the way", "just so you know", "имайте предвид", "note", "забележка", "и още нещо", "one more thing", "значи", "ами", "абе", "ъъъ", "um", "uh", "okay so", "моля", "please", "благодаря", "thanks", "thank you", "ако обичате"]],
];

export interface CuePhrase { type: CueType; tokens: string[] }
export const CUES: CuePhrase[] = RAW.flatMap(([type, list]) => list.map((p) => ({ type, tokens: tokenize(p).map(skeleton) })))
  .sort((a, b) => b.tokens.length - a.tokens.length);

/** Longest cue phrase starting at token i (skeleton tokens). */
export function matchCue(skels: string[], i: number): CuePhrase | null {
  for (const c of CUES) {
    if (i + c.tokens.length > skels.length) continue;
    let ok = true;
    for (let k = 0; k < c.tokens.length; k++) if (skels[i + k] !== c.tokens[k]) { ok = false; break; }
    if (ok) return c;
  }
  return null;
}

export const CUE_TOKENS = new Map<string, CueType>();
for (const c of CUES) if (c.tokens.length === 1 && !CUE_TOKENS.has(c.tokens[0])) CUE_TOKENS.set(c.tokens[0], c.type);

/** Words that never start or end a menu mention on their own. */
export const STOP = new Set(["i", "a", "s", "sas", "na", "ot", "za", "da", "e", "ne", "po", "v", "and", "the", "of", "with", "to", "for", "an", "or", "ili", "mi", "ni", "me", "please", "mola", "ot", "i", "it", "is", "be", "that", "this", "some"].map(skeleton));
