# Ordering case families

Every family below is covered by hand-written conversations in `tests/cases.ts` (run with `npm test`; never used for training) and, where it applies, by a synthetic family in `src/train/generate.ts` that is evaluated on held-out templates (see [eval-report.md](eval-report.md)).

| Family | What it covers | Examples |
| --- | --- | --- |
| multi | Several items in one utterance | `Искам две бири Загорка и една шопска салата` · `a burger and a coke` |
| quantity | Digits, number words, Bulgarian counted/inflected forms, 'a couple' | `дванайсет кебапчета` · `два бургера` · `3x кола` · `a couple of beers` |
| distributive | 'по две …' — the quantity applies to each item | `по две кебапчета и кюфтета` |
| removal | Without an ingredient (component of the dish) | `бургер без лук` · `no pickles` |
| extra | Extra / double / with additional ingredient(s) | `шопска с допълнително сирене` · `чай с мед и лимон` |
| substitution | Swap a component for another | `бургер със салата вместо картофи` · `rice instead of fries` |
| size | Sizes by word or volume, resizing later | `голяма кола` · `кола 0,5` · `make one of the cokes a large` |
| variant / variant-followup | Kinds of an item (beer brand, water); asks when required and fills the answer | `две бири → „Загорка“` |
| scope / scope-all | One of them / some of them / all of them | `три бургера, един от тях без лук` · `без лук на всички` |
| partitive | Edits a part of an existing line afterwards; takes back extras | `две картофки със сирене → едните без сирене` |
| note-item | Free or catalogued notes on a dish | `пържола добре изпечена` · `кафе без захар` |
| note-order / note-free | Notes for the whole order; allergies are cross-checked against dishes | `всичко за вкъщи` · `имам алергия към ядки` |
| replace | Corrections: 'not X but Y', 'change X to Y', 'make it a Y' | `не, не кола, а фанта` · `actually make it a cheeseburger` |
| remove | Remove a whole item or part of a quantity, fuzzy reference to the line | `махни салатата` · `махни една бира` · `не искам колата` |
| more | 'Още една …' adds to what is there | `още една бира` · `още две шопски` |
| repeat | Repeat the last addition | `същото още веднъж` · `още един такъв` · `same again` |
| modify | Modifiers for something already ordered | `бургерът да е без лук` · `с допълнително сирене` |
| question | Price, ingredients, diet, allergens, categories, availability, recommendations | `имате ли вегетарианско?` · `колко струва мусаката?` |
| confirm / confirm-blocked / reopen | Close the order; blocked while a variant or unknown item is unresolved; reopen by adding | `това е всичко` · `that's all` |
| cancel | Clear the order | `откажи поръчката` · `start over` |
| greeting / filler | Small talk and hesitations do not change the order | `здравейте` · `ъъъ` |
| unknown | Dish not on the menu: kept aside with suggestions, never invented | `a pizza and a coke` |
| typo / asr / homoglyph / translit / synonym / mixed | Robustness: misspellings, recogniser slips, Latin look-alike letters, shliokavitsa, diminutives and colloquial names, mixed BG/EN | `shopska i dve biri` · `айрянче` · `two бири` |

Each case runs its turns through parser + session starting from an empty order and compares the final order exactly (items, quantities, sizes, variants, removals, extras, substitutions, notes, unknowns and status).

## Complex-request suite (`tests/complex*.ts`)

488 extra end-to-end cases of long, messy, realistic requests — mostly Bulgarian, plus English, mixed BG/EN and Latin-script Bulgarian (shliokavitsa). 248 are hand-written (`tests/complex-cases.ts`); 240 are generated from a fixed seed (`tests/complex-gen.ts`): table orders split by person, the same orders in Latin script and in ALL CAPS without punctuation, and 5–8 turn sessions. Expectations use a compact notation (`tests/spec.ts`): `2 beer#zagorka@small; 1 classic_burger -onion +cheddar*2 fries>side_salad !well_done; N:to_go; U:1; S:confirmed`.

| Family | What it stresses | Example |
| --- | --- | --- |
| table | Whole-table orders split per person, sizes/variants/modifiers per item | `за мен шопска и три кебапчета, за жена ми снежанка, а за детето палачинка с шоколад` |
| chain | Long modifier chains on one item | `a burger with no onion and no tomato, extra bacon and cheddar, salad instead of fries` |
| subset | Modifiers on a subset of identical items | `три бургера, два без лук и един с двойно сирене` · `четири бири, две Загорка и две Каменица` |
| self-correct | Hesitations and corrections inside one turn | `голяма кола, ъъъ, не, малка` · `три чеснови питки, не, по-добре две` |
| neg-keep | Negations that must NOT remove anything | `не махай лука` · `шопска, не, не я махай` |
| notes | Order notes vs item notes: allergies, take-away, timing, `първо салатите`, `десертите после` | `две шопски и два бургера, първо салатите моля` |
| unknown | Off-menu dishes mixed with real ones | `пица маргарита и две коли` |
| question-in-order | A question embedded in an order | `две бири Загорка и шопска, а имате ли вегетариански бургер?` |
| quantity | Number words in every gender, colloquial counts, digits, `по две` | `чаша бяло вино и бутилка червено` · `петнайсет кебапчета` |
| asr / translit | Recogniser slips, no punctuation, Latin-script Bulgarian, ALL CAPS | `DVE SHOPSKI I EDNA GOLYAMA BIRA` |
| session | 5–15 turn conversations: add, remove, replace, change quantities, `същото`, `още едно от последното`, questions, confirm | `три бургера ⏎ единият без лук ⏎ и три коли ⏎ колите да са големи ⏎ …` |
| back-ref / undo | Pronouns and back-references (`махни я`, `the last one`), undoing a modifier | `a burger without onion ⏎ actually with onion` |

Status: 470 of 488 pass. The other 18 are kept as `it.todo` with the reason in `tests/complex-known.ts` (e.g. distributive `по X` counts tied to a head-count, `не искам много лук` = *less* onion, adjective-only references like `пилешкия`). Run `npx tsx scripts/complex.ts [id-prefix]` to see what the parser produces for any of them.
