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
