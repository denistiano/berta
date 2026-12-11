# Bertsonify analysis

Bertsonify is the public predecessor of Berta: [denistiano/bertsonify](https://github.com/denistiano/bertsonify) (commit `203533e`, MIT). The published project is four files: `README.md`, `LICENSE`, an empty `__init__.py`, and `core.py` (202 lines). There is no menu catalog, no trained checkpoint, no `requirements.txt`, and no `pyproject.toml` / `setup.py`, even though the README says `pip install -e .`.

This note is based on a read-only clone of that repository. Nothing there was modified.

## What it is for

Bertsonify is a small Python library that fine-tunes a Hugging Face BERT-style encoder for **token classification**, then tries to rebuild a JSON object from the tagged words. The only worked example is a Bulgarian drink order:

- Input: `Искам две бири и две води.`
- Output JSON: `{"items":[{"quantity":"две","name":"бира"},{"quantity":"две","name":"вода"}]}`
- Model named in the example: `distilbert-base-multilingual-cased`
- Tags: `B-QUANTITY` → JSON field `quantity`, `B-ITEM` → JSON field `name`

So the *intent* of the project is exactly Berta's ancestor: turn a short natural-language request into structured items. The *mechanism* is generic. Any `(sentence, JSON)` pair can be turned into token labels by string-matching the JSON values back into the sentence. It is not a restaurant system. It does not know about a menu, prices, modifiers, or dialogue.

## Algorithm

`GenericNER` in `core.py` does five things.

### 1. Label inventory

The tag set is `O` plus the keys of `tag_field_map`. The default map is `{B-QUANTITY: quantity, B-ITEM: name}`. There are no `I-` tags. Despite the README saying "BIO format", every token of an entity gets the same `B-` tag. A multi-word name is not a span; it is several tokens that share a type.

### 2. Supervision by string matching

`_convert_json_to_token_labels` parses `sample["output"]` (a JSON string). It accepts either a list or `{"items": [...]}`. For each object it lowercases every mapped field and runs `re.finditer` for that substring over the lowercased sentence. Any whitespace-delimited word whose character span sits entirely inside a match is labeled with that field's tag.

Consequences:

- Labels exist only where the target string occurs **verbatim**. A synonym, an inflected form, or a transliteration that is not copied into the JSON produces an `O` label.
- Every occurrence of the substring is labeled, including accidental ones (a quantity word that also appears inside an item name).
- Alignment is whitespace-`split()` plus `str.find`, so punctuation glued to a word (`вода.`) shifts or misses the span.

### 3. A broken second tokenization

The same function then runs `tokenizer.tokenize(word)` on each whitespace word and stores those **subword pieces** as `tokens`, with the word's tag copied onto each piece.

`_tokenize_and_align_labels` feeds those pieces back into `tokenizer(..., is_split_into_words=True)`. The tokenizer treats each subword string as if it were a word and splits it again. `word_ids()` therefore no longer line up with the labels produced in step 2 whenever a word became more than one WordPiece — the common case for Bulgarian Cyrillic in DistilBERT's multilingual vocabulary.

Training can still decrease loss, but the supervision signal is misaligned on the words that most need subword modeling.

### 4. Fine-tuning

`train` builds a Hugging Face `Dataset`, maps the aligner over it, and runs `Trainer` with:

- `per_device_train_batch_size=4`
- `num_train_epochs` default 5
- `max_length=64`
- `save_strategy="epoch"`
- no validation split, no metric, no warmup, no class weights

`AutoModelForTokenClassification` is loaded **without** passing `id2label` / `label2id`. The head is a freshly initialized linear layer of size `len(tags)`. The model and tokenizer are saved to `model_dir`.

A training file, if used, is not JSONL. It is alternating lines: odd lines are utterances, even lines are JSON strings (`load_training_file`).

`distilbert-base-multilingual-cased` is about 135M parameters (Apache-2.0). On disk the fine-tuned checkpoint is several hundred megabytes. That fits a laptop but not a snappy phone browser, and a CPU fine-tune of even a few thousand sentences is minutes, not a check you want inside every CI run.

### 5. Prediction and JSON rebuild

`predict` tokenizes the raw string (a third tokenization path, different from training), takes argmax labels, and keeps one label per `word_idx`. It then walks `text.split()` and fills a dict until **every** field in `tag_field_map` has been seen once:

```text
"две" → quantity, "бири" → name  ⇒ emit an item, start a new one
```

The returned object is `{"results": [...]}`. The README tells the caller to iterate `result["items"]`. That key is never produced.

Rebuild rules that matter:

- A field that spans several words keeps only the **last** word, because assignment overwrites `current_item[field]`. `шопска салата` becomes `name: "салата"`.
- An item is emitted only when all mapped fields have appeared. `бира и вода` (two items, no quantities) collapses into one object whose name is `вода`.
- There is no notion of "this word is a modifier of that item". `без`, sizes, and extras would have to be extra tags, and the "all fields filled ⇒ new item" rule would then split or merge them in the wrong places.
- Nothing checks the extracted string against a catalog. Unknown food is returned as whatever surface word the tagger liked.

## What "trained on a menu catalog" actually means here

The repository does not contain a catalog. The README sample hard-codes the strings `бира` and `вода` in both the sentence and the JSON, and the trainer labels a token when those strings match. If someone built a catalog, it would only enter the picture as more `(utterance, JSON)` lines generated elsewhere. Bertsonify itself never loads items, prices, aliases, or allowed modifiers.

That training style — project structured fields back onto the sentence — is still the right *idea* for synthetic supervision. Berta keeps it, but generates the labels from the template that built the sentence instead of rediscovering them with a regex. That avoids the verbatim-match and double-tokenization bugs.

## Limitations that Berta should not inherit

| Limitation | Why it hurts ordering |
| --- | --- |
| Surface-string NER only | `кола`, `coke`, and `кока-кола` are different entities unless every variant was written out in the JSON. |
| No closed catalog | The kitchen can be sent a word that is not for sale. No nearest-item suggestion. |
| Last-word overwrite, no real BIO spans | Multi-word Bulgarian names (`шопска салата`, `пилешка супа`, `пържени картофи`) lose all but the last token. |
| Item boundary = "all fields seen" | Quantities, removals, and extras do not group reliably. Two items of the same shape merge or split by accident. |
| Misaligned WordPiece labels | Bulgarian morphology is exactly where the multilingual tokenizer splits words, and that is where labels are wrong. |
| `max_length` 64, no eval | Longer orders are truncated. There is no held-out number to trust. |
| README / code mismatch | Callers following the README crash on `result["items"]`. |
| No dialogue | Corrections, "the same again", questions, and confirmations are out of scope. |
| No speech, no UI | It is a training helper, not a waiter-facing system. |
| Heavy runtime | PyTorch + a 135M multilingual DistilBERT. Uncomfortable in-browser on a machine with no GPU. |
| Install docs drift | `pip install -e .` has no package metadata to install. |

Debug prints also run for every training sample (`[Sample] Tokens`, `[Sample] Labels`), which will swamp a real synthetic corpus.

## What is worth reusing

- **Task shape.** An utterance in, a structured list of items out. The caller should not have to read logits.
- **Multilingual encoder instinct.** Bulgarian and English in one model, Cyrillic included. DistilBERT-multilingual was a reasonable 2024 default for that.
- **Token-level tags for quantity and item**, learned from `(text, structure)` pairs rather than hand-labeled CoNLL.
- **Tiny public API.** Construct, `train`, `predict`. Berta's one-command `npm run train` is the same promise, with metrics added.
- **MIT license and the food-order example.** The example is the specification seed: quantities as words, more than one item, Bulgarian.

## What Berta replaces, and why

A closed menu is a linking problem more than an open NER problem. The kitchen needs a **menu id**, plus only those removals and extras that item allows. A 135M token classifier that emits the last word of a span does not do that job well, and it is the wrong size for a CPU-only browser session.

Berta keeps synthetic `(utterance → structure)` training and token tags, and replaces the DistilBERT fine-tune with a small linear intent classifier and a linear-chain slot tagger whose weights are JSON. Catalog linking, Bulgarian inflection, transliteration, and the dialogue state sit beside the model, because those are where bertsonify's errors actually came from.
