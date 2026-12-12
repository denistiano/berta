/**
 * Complex cases the parser does not handle yet. Each one stays in the suite as `it.todo`
 * with the reason, so it is visible (and turns into a real test once fixed).
 * Run `npx tsx scripts/complex.ts` to see what the parser currently produces for them.
 */
export const KNOWN: Record<string, string> = {
  "tbl-1": "distributive 'за двете деца по едни картофи и по един айрян' — 'по X' does not yet multiply by the people count named in the same clause (gets 1 fries, 1 ayran)",
  "tbl-26": "English twin of tbl-1: 'for the two kids fries and an ayran each' — 'each' after a list multiplies only the nearest item",
  "tbl-9": "'по една шопска за всеки, ние сме трима' — the head-count comes after the distributive phrase; needs a people-count slot",
  "tbl-11": "'мешана скара за двама, тоест две' — the correction 'тоест две' is applied to the last line (water) instead of the grill",
  "tbl-15": "per-person split of two identical items with different extras ('за първото дете палачинка с шоколад, за второто палачинка с мед') merges the extras into one line",
  "tbl-29": "'a glass of red wine' in a long clause leaves a stray free-text note on the pork chop",
  "neg-1": "'не искам много лук' means *less* onion, not *no* onion — needs a 'less' modifier the menu does not model",
  "neg-7": "'a burger, not a cheeseburger' — contrastive 'not X' after a comma is read as a second order line",
  "unk-4": "the tagger does not mark 'паста карбонара' as an item at all, so the off-menu dish (and its 'без бекон') disappears",
  "unk-7": "'текила' is tagged O — unknown drinks with no menu neighbour are not surfaced as off-menu",
  "qty-7": "'един-два хляба' (one or two breads): vague range + 'хляб' fuzzily links to garlic bread",
  "qty-25": "ellipsis 'two small and two large Kamenitza' — the first quantity has no head noun of its own",
  "asr-c10": "'кафе капучино' — ASR doubled noun is read as two drinks (espresso + cappuccino)",
  "ses-14": "'едната да е с мед вместо шоколад' — partitive substitution of an *extra* (not a component) on one of two items",
  "ses-18": "'смени пилешкия с веги бургер' — adjective-only reference ('пилешкия' = the chicken one) to an order line",
  "ses-19": "'едната зеро' — partitive variant switch to a *different menu item* (Coke → Coke Zero) on one of two lines",
  "ref-8": "'картофите да са със сирене' — 'картофите' refers to the side of the chicken fillet, not a new fries line",
  "ref-15": "'още едно такова и едно капучино' — 'такова' (one like that) followed by a new item in the same turn",
};
