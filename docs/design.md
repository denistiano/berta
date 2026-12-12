# Berta design

## Tech stack summary

- **Model / classifier:** A trained linear intent classifier (hashed character n-grams plus cue features) and a trained token-level logistic-regression BIO tagger with a learned transition matrix, decoded by Viterbi. Menu ids come from fuzzy linking over Bulgarian inflection, Cyrillic/Latin transliteration, and per-item aliases. The whole model is a JSON file of a few hundred kilobytes. No GPU, no PyTorch at runtime.
- **Speech recognition:** The browser Web Speech API, `bg-BG` by default and `en-US` when the UI is in English, with interim results and menu-phrase hints where the browser supports them. Typed input always works.
- **Frontend:** Vite and TypeScript. One responsive waiter screen: menu, conversation with a large mic button and live transcript, order cards, printable ticket. Bulgarian UI by default, English toggle. Typeface: Sofia Sans (Cyrillic).
- **Runtime:** Static files in the browser. The same TypeScript parses an order on a laptop and inside the page. No application server.
- **Deploy:** GitHub Actions runs training, held-out eval thresholds, the test suite, and the production build. GitHub Pages serves the `dist/` output from Actions. The site base path is `/berta/`.

## Goal

A waiter or a customer says or types an order in Bulgarian or English. Berta turns that into a structured order that only contains real menu items, plus a kitchen ticket. The order accumulates across turns until it is confirmed.

The machine this has to fit is a modest laptop with no discrete GPU, and a phone in a waiter's hand. Accuracy on a **fixed menu** matters more than open-domain language coverage.

## Constraints

- Bulgarian first, English as well, including mixed utterances and Latin transliteration (`shopska salata`).
- Orders resolve only to the catalog. Anything else is flagged, with nearest names.
- New menus are supported by editing the catalog and rerunning one training command. No hand-labeled corpus.
- Model artifacts stay small enough for git. Nothing multi-hundred-megabyte is committed.
- Runtime is local to the browser. Speech may use the browser's recognizer (see below); the NLU never leaves the device.
- Licenses stay permissive. We do not ship a model whose weights are restricted.

## Decision

Use a **catalog-grounded hybrid**, trained in TypeScript and executed in the browser.

1. **Normalize** the utterance: case, homoglyphs (Latin `a` inside a Cyrillic word), `2x` / `х2`, punctuation.
2. **Classify the dialogue act** with the trained linear model. A small rule table is the fallback when the model's probability is below 0.55.
3. **Tag tokens** with the trained BIO model (Viterbi). High-confidence tags can set modifier mode (`REMOVE`, `EXTRA`, …) in addition to the cue lexicon.
4. **Link spans to the menu** with exact alias match, generated inflections, transliteration, and Damerau-Levenshtein. Below the accept threshold the span is unknown and the nearest items are returned.
5. **Apply a grammar** for quantities (digits and inflected Bulgarian words, `по две`, `няколко`), scope (`един от тях`), substitutions, and order-level notes.
6. **Update the session** (add, remove, replace, repeat, cancel, confirm, question) and render JSON plus a ticket.

The model is on the path for every utterance: it chooses the act, and its slot tags participate in modifier attachment. The catalog linker is what guarantees the kitchen never sees a free-typed item id.

### Why this and not a fine-tuned multilingual BERT

Bertsonify's model, `distilbert-base-multilingual-cased`, is the obvious "reuse it" choice. It is Apache-2.0, multilingual, and already aimed at this JSON-extraction task. We do not ship it.

- **Size and CPU.** About 135M parameters. A fine-tuned checkpoint is hundreds of megabytes; a quantized ONNX export is still on the order of 100MB plus `onnxruntime-web`. Cold load on a phone over café Wi-Fi is a bad waiter UI. CPU fine-tuning is too slow and too brittle to repeat on every CI run.
- **The errors we measured in the predecessor are not "needs a bigger encoder".** They are span rebuild bugs, verbatim-only labels, and no catalog. A transformer trained on the same synthetic templates still emits surface strings. Something else has to map `кола` and `coke` onto one SKU and reject `пица`.
- **Closed catalog.** Forty dishes with aliases, genders, and allowed toppings is a small structured space. Fuzzy linking plus inflection covers typos, speech substitutions, and `шопската` vs `шопска` more reliably than subword NER, and it retrains in seconds when the menu changes.
- **Browser deploy.** GitHub Pages can host a JSON weight file. It should not have to host a 130MB ONNX graph for this task.

XLM-RoBERTa and LaBSE-style embedders were set aside for the same reason: 270M–470M parameters to score a few dozen aliases. MobileBERT joint intent/slot models (roughly 35MB after INT8) are a fair middle ground and would be the right upgrade if the menu became open-vocabulary or the grammar started to miss paraphrases the linear model cannot see. They are not justified for the first system.

A classical linear-chain CRF (sklearn-crfsuite) is very close to what we train. We use multinomial logistic regression emissions plus a learned transition matrix and Viterbi, which is the same decoding story, with weights stored as JSON so the browser does not need a Python runtime. Feature hashing keeps the file small.

### Why one TypeScript pipeline

Bertsonify trains in Python and predicts in Python. Berta has to predict in a static page. Two implementations of the parser would drift, and the test suite would not be the code the waiter runs. Training, eval, tests, and the page all import the same modules. `npm run train` is the one command. Node 22 runs it; no Python, no CUDA.

### Speech

| Option | Bulgarian quality | Weight on device | Fits a no-GPU laptop in the browser? |
| --- | --- | --- | --- |
| Web Speech API `bg-BG` | Best practical quality. Chrome has recognized Bulgarian for years via its cloud recognizer. | None | Yes |
| Vosk small | No official Bulgarian model. Maintainer, March 2025: not planned ([vosk-api#1721](https://github.com/alphacep/vosk-api/issues/1721)). A 2026 paper still treats a compact BG model as future work. `vosk-browser` itself is unmaintained. | ~50MB for languages that exist | No BG model to run |
| Whisper tiny (transformers.js / whisper.cpp) | FLEURS word error rate about **81%** (Radford et al. 2022, Table 13). Unusable for orders. | ~40–75MB | Runs, but the text is wrong |
| Whisper small | FLEURS WER about **37%** — still roughly four words in ten wrong on clean read speech, worse in a noisy room. Bulgarian had ~86 hours in the Whisper corpus. | Hundreds of MB; CPU WASM is slower than real time for a back-and-forth order | No |

**Choice:** Web Speech API with `lang=bg-BG` or `en-US`, `interimResults` so the transcript is live, and `SpeechRecognition.phrases` set from the menu when that API exists (Chrome's contextual biasing). The microphone button degrades to a clear message on browsers without the API. The parser still accepts pasted text, so Firefox and offline use are not blocked.

This is cloud speech, not an on-device acoustic model. MDN documents that `SpeechRecognition` is often server-side; `processLocally` is not available for Bulgarian in a way we can depend on. We accept that because the local alternatives get the Bulgarian wrong or do not exist, and a wrong transcript cannot be saved by a good parser. Audio is handled by the browser's own recognizer; Berta does not add a second network client.

Language follows the UI toggle. The parser itself does not need a language switch: it scores Cyrillic and Latin aliases on every utterance, and it will interpret a Latin-Bulgarian sentence (`dve biri i shopska`) through the transliteration index.

## Architecture

```text
mic / keyboard
    → Web Speech API or plain text
    → normalize (case, homoglyphs, 2x)
    → intent model  ──fallback rules if p < 0.55──►  act
    → slot model (Viterbi) ──high-confidence tags──► modifier mode
    → catalog linker (aliases, inflection, translit, Damerau)
    → quantity / scope / note grammar
    → session (running order)
    → Order JSON + kitchen ticket + chat reply (bg and en)
```

### Catalog

`menu/menu.json` is the source of truth. Each item has Bulgarian and English names, aliases, transliterations, a grammatical gender (so inflections can be generated), prices, sizes or variants, removable components, extras, and tags (`vegetarian`, `nuts`). Components are not free text: `без лук` only attaches when that item lists onion as removable. `без глутен`, when gluten is not a component, becomes a kitchen note rather than a fake ingredient.

An unrecognized food span is returned on the order as `unknown`, with up to three suggestions above a lower score threshold. It is never given a menu id.

Ambiguous generics are explicit. `бира` is one item with variants Загорка and Каменица; the line is kept and the reply asks which beer. `салата` is an alias of the house green salad only; Шопска and Овчарска must be named, so a bare salad word does not silently pick the wrong dish. Short aliases that are intentional (`кола`, `coke`, `шопска`) are exact entries, not fuzzy accidents.

### Quantities and scope

Digits, `2x` / `х2`, and words: `един/една/едно`, `два/две/двама`, `три` … `двайсет`, including `-надесет` and `-найсет` forms. Agreement is not required (`една бургер` still means one). `по две` applies that quantity to each following item in the utterance. `няколко` / `a few` becomes 3 and is marked approximate so the reply says so. `един от тях` splits one unit off a line of identical items and attaches the modifier only to that unit.

### Dialogue

The session is the order. Each utterance returns the updated order; nothing is sent to a kitchen until status is `confirmed`.

| Act | Effect |
| --- | --- |
| add | Merge lines. Identical item, size, removals, extras, notes increment quantity. |
| remove | `махни салатата` drops the matching line; `махни една бира` decrements. |
| replace | `не кола, а фанта` removes the first and adds the second. |
| repeat | `същото още веднъж` duplicates the last line. |
| note | Allergy and doneness. `за вкъщи` / `to go` is order-level; `добре изпечено` sticks to the item. |
| question | Menu, vegetarian filter, price, ingredients. The order does not change. |
| greeting, filler | A reply only. |
| confirm | Status `confirmed`, ticket ready. A later edit reopens the order. |
| cancel | Clears the order. |

### Training

`scripts/train.ts` (`npm run train`):

1. Reads the menu.
2. Expands templates (Bulgarian and English, mixed, transliterated, with typos and speech-like edits) into utterances whose BIO labels come from the template spans, not from regex search. This is the bertsonify training pair, with the alignment bug removed.
3. Holds out entire template ids (`hash(id) % 5 === 0`) so test sentences are not paraphrases of a training template that was merely resampled.
4. Trains intent and slot models by seeded SGD (averaged logistic regression). Slot decoding uses a smoothed transition matrix.
5. Writes `model/nlu.json` and `docs/eval-report.md`.

Reported metrics, on the held-out template set: intent accuracy, token-level slot micro-F1, item-set F1, and exact structural match (ids, quantities, size, removals, extras, substitutions, notes). Hand-written cases in `tests/cases.ts` are never training data. They cover the phenomena in `docs/order-cases.md`.

CI runs `npm run train` before `npm test`, so a menu change cannot pass on a stale weight file. Training is seconds. The threshold gate lives in the test suite.

### User interface

A three-pane waiter screen, collapsing to thumb-reachable tabs on a phone.

- **Menu.** Categories, prices, tap to add one. Shows removable bits and extras so the waiter can edit without talking.
- **Conversation.** Transcript bubbles, a large push-to-talk button, live interim transcript, text field as the always-on path.
- **Order.** One card per line: name, quantity steppers, size, chips for `без` / extras / notes, line price. Unknown lines and variant questions are visible. Confirm opens the ticket.
- **Ticket.** Monospace, print stylesheet, items and modifiers only, total in EUR. The raw JSON is on the same screen for anything that wants to consume it.

Visual direction: warm paper and paprika, not a purple chat gradient. High contrast for a dim dining room. Sofia Sans throughout so Bulgarian is not a fallback font. The UI copy is Bulgarian until the waiter switches to English; the parser reply is produced in both languages on every turn.

### Deploy

- `ci.yml` on pull requests and pushes: `npm ci`, `npm run train`, `npm test`, `npm run build` (`tsc --noEmit` is part of test).
- `pages.yml` on pushes to `master`: build with `BASE_PATH=/berta/` and deploy to GitHub Pages via Actions.

Manual repository setting: **Settings → Pages → Build and deployment → Source: GitHub Actions.** The workflow does not change that setting. The default branch of this repository is `master`; there is no `main`.

## What we deliberately do not do

- No large language model, no network call for parsing.
- No claim that Web Speech is offline. If the recognizer cannot be reached, the waiter types.
- No attempt to understand arbitrary chit-chat beyond greetings, fillers, and the order acts above.
- Morphology is a generator of regular Bulgarian forms plus listed irregulars (`картофи`, `кюфтета`), not a full morphological analyzer. Unusual slang that is also absent from aliases will come back as unknown, with suggestions.

## Success bar

On the held-out synthetic set we expect intent accuracy at or above 0.92 and exact structural match at or above 0.80, with item-set F1 at or above 0.90. The hand-written suite is pass/fail and covers every case family in the spec, in both languages. Those are the numbers CI enforces after each training run; the measured values are written into `docs/eval-report.md`.
