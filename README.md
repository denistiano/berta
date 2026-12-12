# Berta · Берта

**A lightweight, on-device voice ordering assistant for restaurants — Bulgarian first, English too.**
Say or type an order in plain language; Berta turns it into a structured order made only of real menu items, with removals, extras, substitutions, sizes, notes and corrections, and prints a kitchen ticket. No large language model, no GPU, no server: a ~350 KB model that runs in the browser.

**Лек гласов асистент за поръчки в ресторант, който работи изцяло на устройството — на български и английски.**
Кажете или напишете поръчката свободно; Берта я превръща в структурирана поръчка само от ястия от менюто — с „без“, „допълнително“, „вместо“, размери, бележки и корекции — и печата бон за кухнята. Без голям езиков модел, без видеокарта, без сървър: модел от ~350 KB, който работи в браузъра.

[English](#english) · [Български](#български) · Live demo (after Pages is enabled): https://denistiano.github.io/berta/

| Order (BG) | Corrections & questions (BG) |
| --- | --- |
| ![Bulgarian order](docs/screens/01-bg-order.png) | ![Corrections](docs/screens/02-bg-corrections.png) |
| **Kitchen ticket** | **English** |
| ![Ticket](docs/screens/03-bg-ticket.png) | ![English](docs/screens/05-en-order.png) |

<p align="center"><img src="docs/screens/04-bg-mobile.png" width="260" alt="Mobile"></p>

---

## English

### What it understands

| Case | Example |
| --- | --- |
| Several items, quantities (digits, words, Bulgarian counted forms) | `Искам две бири Загорка, дванайсет кебапчета и една шопска` |
| Removals / extras / substitutions | `бургер без лук, с допълнително сирене, със салата вместо картофи` |
| Sizes and variants, with a follow-up question when needed | `голяма кола`, `кола 0,5`, `две бири` → “Which beer?” → `Загорка` |
| Scope: one of them / all of them / each | `три бургера, единият без лук`, `всички без лук`, `по две кебапчета и кюфтета` |
| Item notes and order notes, allergies | `пържола добре изпечена`, `всичко за вкъщи`, `имам алергия към ядки` (flags clashing dishes) |
| Corrections, removals, “more”, repeat | `не, не кола, а фанта`, `махни салатата`, `още една бира`, `същото още веднъж`, `едните без сирене` |
| Questions about the menu | `имате ли нещо вегетарианско?`, `колко струва мусаката?`, `има ли ядки в снежанката?` |
| Confirm / cancel / small talk | `това е всичко`, `откажи поръчката`, `здравейте` |
| Typos, Latin-script Bulgarian (shliokavitsa), ASR slips, mixed BG/EN | `shopska i dve biri`, `кебабчета`, `two бири` |
| Things not on the menu | kept as “not on the menu” with nearest suggestions — never invented |

The complete list of case families and the `tests/cases.ts` suite is in [docs/order-cases.md](docs/order-cases.md).

### How it works

```
mic (Web Speech API, bg-BG/en-US) or keyboard
  → normalise (homoglyphs, numbers, Cyrillic/Latin skeletons)
  → intent classifier   (multinomial logistic regression, hashed char n-grams + cue features)
  → slot tagger         (token logistic regression + learned BIO transitions, Viterbi decoding)
  → catalog linker      (fuzzy, inflection-aware matching to menu/menu.json ids)
  → order grammar       (without / extra / instead of / one of them / all / each …)
  → dialogue session    (add, remove, replace, repeat, modify, note, question, confirm, cancel)
  → order JSON + kitchen ticket
```

Training data is generated from the menu itself, so changing the menu and running `npm run train` is the whole retraining story. Training, evaluation and the runtime are the same TypeScript code. Why this instead of a BERT-style model like [bertsonify](https://github.com/denistiano/bertsonify): see [docs/bertsonify-analysis.md](docs/bertsonify-analysis.md) and [docs/design.md](docs/design.md).

**Current numbers** (held-out *templates* the model never saw, from [docs/eval-report.md](docs/eval-report.md)): intent accuracy 98.5%, slot F1 96.2%, item-set F1 99.4%, exact structural match 97.3%. Hand-written suite: 190/190 tests pass (unit + end-to-end conversations).

### Run locally

Needs Node.js 20+ (Arch: `sudo pacman -S nodejs npm`).

```bash
git clone https://github.com/denistiano/berta && cd berta
npm install
npm run dev        # http://localhost:5173 — use Chrome/Edge for the microphone
```

The microphone uses the browser's speech recognition (Chrome, Edge, Safari; Chrome sends the audio to Google's recogniser, so it needs a connection). Typing works everywhere, and all language understanding runs locally. Allow the microphone when asked; `localhost` counts as a secure origin.

Other commands:

```bash
npm test                         # typecheck + all tests
npm run train                    # retrain from menu/menu.json → model/nlu.json + docs/eval-report.md (~1 min, CPU only)
npx tsx scripts/parse.ts "две бири" "още една"   # try utterances in the terminal
npx tsx scripts/eval-family.ts remove            # print held-out failures for one case family
npx tsx scripts/complex.ts ses                   # run the complex-request suite (optionally one id prefix), show failures
npm run build && npm run preview # production build in dist/
npm run screenshots              # regenerate docs/screens (needs Chrome/Chromium; CHROME_PATH to override)
```

### Change the menu / retrain

1. Edit [menu/menu.json](menu/menu.json): each item has `bg`/`en` names, grammatical `gender`, `aliases` (colloquial and inflected forms), `price`, `components` (removable), `extras`, `subs`, `sizes`/`variants` and `tags` (vegetarian, nuts …).
2. `npm run train` — regenerates the synthetic data, trains both models and prints the metrics. `BERTA_SAMPLES=40000` for more data, `BERTA_CHECK=1` to fail below the quality bar.
3. `npm test`, then commit `menu/menu.json` and `model/nlu.json`. The app refuses a model whose menu hash doesn't match the menu (a unit test checks this).

### Deploy (GitHub Actions)

- `.github/workflows/ci.yml` — on every PR/push: typecheck, tests, build; and a second job that retrains from scratch, enforces the quality bar (intent ≥ 92%, exact match ≥ 80%, item-set F1 ≥ 90%), re-runs the suite on the fresh model, posts the eval report to the job summary and uploads the model as an artifact.
- `.github/workflows/pages.yml` — on push to the default branch (`master`): retrain, test, build with base path `/berta/` and publish to GitHub Pages.
- One-time setup: **Settings → Pages → Build and deployment → Source: GitHub Actions**. The site then appears at `https://<user>.github.io/berta/`.

### Project layout

```
menu/menu.json        the catalogue (source of truth)
model/nlu.json        trained model (int8-quantized, ~350 KB)
src/nlu/              normaliser, numbers, lexicon, catalog linker, features, models, parser, session, ticket
src/train/            synthetic data generator + trainer/evaluator
src/ui/               the web app (Vite + TypeScript, no framework)
tests/                unit tests + hand-written BG/EN conversations
scripts/              train, parse, eval-family, screenshots
docs/                 design, bertsonify analysis, order cases, eval report, screenshots
```

### Known limitations

- Speech recognition comes from the browser: not available in Firefox, and in Chrome it is online. Berta re-ranks the recogniser's alternatives with the parser and biases it with menu phrases where the browser supports it.
- Understands ordering language, not open conversation; anything off-menu is kept as “not on the menu” rather than guessed.
- Training data is synthetic; real waiter/guest transcripts would be the next big step for robustness. Numbers above are on held-out synthetic templates plus a 190-test hand-written suite, not on field recordings.
- Bulgarian morphology is handled by suffix rules and aliases, not a full morphological analyser; rare forms may need an alias in the menu.
- Orders are kept in the browser (localStorage); there is no POS/kitchen-printer integration yet — the ticket prints via the browser and the order is available as JSON.

---

## Български

### Какво разбира

| Случай | Пример |
| --- | --- |
| Няколко ястия, бройки (цифри, думи, бройна форма) | `Искам две бири Загорка, дванайсет кебапчета и една шопска` |
| Без / допълнително / вместо | `бургер без лук, с допълнително сирене, със салата вместо картофи` |
| Размери и видове, с уточняващ въпрос | `голяма кола`, `кола 0,5`, `две бири` → „Коя бира?“ → `Загорка` |
| Обхват: единият / всички / по | `три бургера, единият без лук`, `всички без лук`, `по две кебапчета и кюфтета` |
| Бележки към ястие и към поръчката, алергии | `пържола добре изпечена`, `всичко за вкъщи`, `имам алергия към ядки` |
| Корекции, махане, „още“, повторение | `не, не кола, а фанта`, `махни салатата`, `още една бира`, `същото още веднъж`, `едните без сирене` |
| Въпроси за менюто | `имате ли нещо вегетарианско?`, `колко струва мусаката?` |
| Потвърждение / отказ | `това е всичко`, `откажи поръчката` |
| Правописни грешки, шльокавица, грешки на разпознаването, смесен език | `shopska i dve biri`, `кебабчета` |
| Неща извън менюто | остават като „няма го в менюто“ с най-близки предложения — никога не се измислят |

### Как работи

Разпознаване на говор в браузъра (Web Speech API, `bg-BG`) или клавиатура → нормализация → класификатор на намерението (логистична регресия) → BIO тагер с Витерби → свързване с менюто (размито, с отчитане на окончанията) → граматика на поръчката → диалогова сесия → JSON и бон. Данните за обучение се генерират от самото меню. Резултати върху непознати шаблони: намерение 98,5%, слотове F1 96,2%, пълно съвпадение на поръчката 97,3%; 190/190 теста минават.

### Стартиране локално

Нужен е Node.js 20+ (Arch: `sudo pacman -S nodejs npm`).

```bash
git clone https://github.com/denistiano/berta && cd berta
npm install
npm run dev        # http://localhost:5173 — за микрофона ползвайте Chrome или Edge
```

Разрешете микрофона при поискване. Писането работи във всеки браузър; разбирането на езика е изцяло локално (разпознаването на говор в Chrome минава през Google и иска интернет).

### Промяна на менюто и преобучение

1. Редактирайте [menu/menu.json](menu/menu.json) — имена на двата езика, род, синоними и форми, цена, съставки, добавки, замени, размери, видове, етикети.
2. `npm run train` — генерира данни, обучава моделите и показва метриките (около минута, само процесор).
3. `npm test` и комитнете `menu/menu.json` и `model/nlu.json`.

### Публикуване

- `ci.yml` — тестове и build при всеки PR; отделна задача преобучава модела и проверява минималното качество.
- `pages.yml` — при push в основния клон (`master`) преобучава, тества и публикува в GitHub Pages.
- Еднократно: **Settings → Pages → Source: GitHub Actions**. Сайтът е на `https://<user>.github.io/berta/`.

### Ограничения

- Гласът зависи от браузъра: няма го във Firefox, а в Chrome е онлайн.
- Разбира поръчки, не свободен разговор; ястия извън менюто не се познават, а се маркират.
- Обучението е върху синтетични данни; истински записи от ресторант биха го подобрили най-много.
- Българската морфология е с правила за окончания и синоними, не с пълен морфологичен анализатор.
- Поръчката се пази в браузъра; няма връзка с POS или кухненски принтер — бонът се печата през браузъра, а поръчката е достъпна като JSON.

---

Made by [@vibecodersacademy](https://vibecoders-academy.eu)
