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
mic (on-device Whisper, or the browser's Web Speech API) or keyboard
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
npm run dev        # http://localhost:5173 — the microphone works in Chrome, Edge, Brave, Firefox, Safari
```

### Voice input

Two speech engines, chosen automatically (the ⚙ next to the mic overrides it):

| Engine | Where it works | Notes |
|---|---|---|
| **On-device Whisper** (default everywhere except Google Chrome / Edge / Safari) | any modern browser with a microphone: Chromium, Brave, Opera, Vivaldi, Firefox, Chrome, Edge, Safari 16.4+ | runs in a Web Worker with transformers.js + ONNX Runtime Web (WebGPU if available, otherwise multi-threaded WASM on the CPU). Audio never leaves the device. The model is downloaded once from the Hugging Face hub (~225 MB for *small*, ~760 MB for *large-v3-turbo*) and kept in the browser cache; a progress bar shows the download. |
| **Browser speech service** (Web Speech API) | Google Chrome, Microsoft Edge, Safari | instant, but sends audio to Google/Microsoft/Apple. If it errors (`network`, `service-not-allowed`, ...) or hears nothing while audio was clearly present, Berta switches to Whisper automatically and re-uses the audio it already recorded. |

Why this exists: Chromium builds other than Google Chrome (Chromium, Brave, Opera, Vivaldi, Arch's `chromium`) expose `webkitSpeechRecognition` but ship no Google speech keys, so it silently returns nothing or fails with `network`; Firefox has no implementation at all. Berta v0.1 also set `recognition.phrases` for menu biasing, which makes current Chrome abort every session with `phrases-not-supported`. That is removed.

Tap the mic (or press Space), speak, and stop talking: recording auto-stops after ~1.3 s of silence (or tap again). Clear messages are shown for: microphone blocked, no microphone, microphone busy, insecure origin (needs https:// or localhost), model download failed, nothing heard.

Whisper model choice (CPU, 8 cores, 5-8 s Bulgarian/English order clips; see `scripts/voice-e2e.mjs`):

| Model | Download | Time after you stop talking | Bulgarian word error (TTS clips) |
|---|---|---|---|
| whisper-base (q8) | 74 MB | ~1.5 s | 76 % (unusable) |
| **whisper-small (q4 encoder + q8 decoder), default** | ~225 MB | ~4-5 s | ~40 %, but the menu-aware clean-up (`src/voice/asrFix.ts`) repairs menu words and every test order comes out right |
| whisper-large-v3-turbo (q4) | ~760 MB | ~20 s on CPU (fast with WebGPU) | ~19 % |

Pick *large-v3-turbo* in ⚙ if you have a GPU / WebGPU. Whisper output is cleaned (Russian-style spellings like "классически", split/glued menu words like "за горка" → "загорка", "бобчорба" → "боб чорба", silence hallucinations) before the parser sees it. The page registers a tiny service worker (`public/coi-sw.js`) that makes it cross-origin isolated so WASM can use several threads (about 2.8x faster); it is skipped if unsupported.

Typing works everywhere. All language understanding runs locally. Allow the microphone when asked; `localhost` counts as a secure origin.

#### Testing the voice path

```bash
npm test                                   # includes tests/voice.test.ts: resampling, auto-stop state machine, ASR clean-up, Whisper transcripts -> order
npm run build && npm run test:voice        # real Chromium + fake microphone fed from tests/fixtures/audio/*.wav + the real Whisper model (downloads it once); asserts the resulting order
node scripts/voice-e2e.mjs --engine auto --spoof-chrome tests/fixtures/audio/bg1_kalina.wav   # Web Speech fails headless -> automatic Whisper fallback
```
![voice order](docs/screens-voice/voice-bg1_kalina.png)

A manual GitHub Actions job (**Voice e2e**, `workflow_dispatch`) runs the same thing in CI.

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

- Whisper needs a one-time model download (225 MB) and is slower on CPU (~5 s per order); the browser speech service is faster but online and Chrome/Edge/Safari only. Bulgarian accuracy of the small model is moderate; the large-v3-turbo option is much better but needs a GPU to be quick.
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

Разпознаване на говор (Whisper на устройството или Web Speech API на браузъра) или клавиатура → нормализация → класификатор на намерението (логистична регресия) → BIO тагер с Витерби → свързване с менюто (размито, с отчитане на окончанията) → граматика на поръчката → диалогова сесия → JSON и бон. Данните за обучение се генерират от самото меню. Резултати върху непознати шаблони: намерение 98,5%, слотове F1 96,2%, пълно съвпадение на поръчката 97,3%; 190/190 теста минават.

### Стартиране локално

Нужен е Node.js 20+ (Arch: `sudo pacman -S nodejs npm`).

```bash
git clone https://github.com/denistiano/berta && cd berta
npm install
npm run dev        # http://localhost:5173 — микрофонът работи в Chrome, Edge, Brave, Firefox, Safari
```

### Глас

Два двигателя за говор, избират се автоматично (⚙ до микрофона за ръчна промяна):

- **Whisper на устройството** — работи във всеки модерен браузър (Chromium, Brave, Opera, Vivaldi, Firefox, Chrome, Edge, Safari). Изпълнява се в Web Worker (WebGPU, а иначе WASM на процесора); звукът не напуска устройството. Моделът се тегли еднократно от Hugging Face (~225 MB за *small*, ~760 MB за *large-v3-turbo*), пази се в кеша на браузъра и има лента за напредъка.
- **Гласова услуга на браузъра** (Web Speech API) — само Google Chrome, Edge и Safari; праща звука към Google/Microsoft/Apple. При грешка или ако не чуе нищо, докато звукът е имало, Берта автоматично превключва на Whisper със същия запис.

Защо: Chromium без ключовете на Google (Chromium, Brave, Opera, Vivaldi, Arch `chromium`) показва `webkitSpeechRecognition`, но той не връща нищо или дава `network`; Firefox го няма. Освен това старата версия задаваше `recognition.phrases`, от което Chrome прекъсваше всяка сесия с `phrases-not-supported` — премахнато.

Натиснете микрофона (или интервал), говорете и млъкнете — записът спира сам след ~1,3 сек тишина. Има ясни съобщения при блокиран/липсващ/зает микрофон, незащитен адрес (нужен е https:// или localhost), неуспешно изтегляне на модела и при „не чух нищо“.

Тестове: `npm test` (в т.ч. `tests/voice.test.ts`), `npm run build && npm run test:voice` (истински Chromium с фалшив микрофон от WAV файлове и истинския Whisper модел).

Разрешете микрофона при поискване. Писането работи във всеки браузър; разбирането на езика е изцяло локално.

### Промяна на менюто и преобучение

1. Редактирайте [menu/menu.json](menu/menu.json) — имена на двата езика, род, синоними и форми, цена, съставки, добавки, замени, размери, видове, етикети.
2. `npm run train` — генерира данни, обучава моделите и показва метриките (около минута, само процесор).
3. `npm test` и комитнете `menu/menu.json` и `model/nlu.json`.

### Публикуване

- `ci.yml` — тестове и build при всеки PR; отделна задача преобучава модела и проверява минималното качество.
- `pages.yml` — при push в основния клон (`master`) преобучава, тества и публикува в GitHub Pages.
- Еднократно: **Settings → Pages → Source: GitHub Actions**. Сайтът е на `https://<user>.github.io/berta/`.

### Ограничения

- Whisper иска еднократно теглене на модела (225 MB) и на процесор отнема ~5 сек за поръчка; услугата на браузъра е по-бърза, но е онлайн и само за Chrome/Edge/Safari. Точността на *small* за български е умерена (меню думите се поправят автоматично); *large-v3-turbo* е много по-точен, но иска GPU.
- Разбира поръчки, не свободен разговор; ястия извън менюто не се познават, а се маркират.
- Обучението е върху синтетични данни; истински записи от ресторант биха го подобрили най-много.
- Българската морфология е с правила за окончания и синоними, не с пълен морфологичен анализатор.
- Поръчката се пази в браузъра; няма връзка с POS или кухненски принтер — бонът се печата през браузъра, а поръчката е достъпна като JSON.

---

Made by [@vibecodersacademy](https://vibecoders-academy.eu)
