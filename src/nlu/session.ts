import type { Catalog } from "./catalog";
import type { Line, Order, Lang, L10n } from "./types";
import { newUid, type Parse, type ParsedLine } from "./parser";
import { phraseScore } from "./catalog";
import { tokenize, skeleton } from "./text";

export interface Reply { bg: string; en: string; changed: boolean; needs?: string[] }

export function lineKey(l: Line): string {
  return [l.itemId, l.variant ?? "", l.size ?? "", l.needsVariant ? "?" : "", [...l.removals].sort().join(","), l.extras.map((e) => e.id + "x" + e.qty).sort().join(","), l.subs.map((s) => s.from + ">" + s.to).sort().join(","), [...l.notes].sort().join(",")].join("|");
}

/** Canonical, order-independent description of an order, used by tests and eval. */
export function canonical(o: Order): string[] {
  const lines = mergeAll(o.lines.map(stripLine)).map((l) => lineKey(l) + "|q" + l.qty);
  lines.sort();
  if (o.notes.length) lines.push("notes:" + [...o.notes].sort().join(","));
  if (o.unknown.length) lines.push("unknown:" + o.unknown.length);
  if (o.status !== "open") lines.push("status:" + o.status);
  return lines;
}

export function stripLine(l: Line | ParsedLine): Line {
  const out: Line = { uid: l.uid, itemId: l.itemId, qty: l.qty, removals: [...l.removals], extras: l.extras.map((e) => ({ ...e })), subs: l.subs.map((s) => ({ ...s })), notes: [...l.notes] };
  if (l.size) out.size = l.size;
  if (l.variant) out.variant = l.variant;
  if (l.approx) out.approx = true;
  if (l.needsVariant) out.needsVariant = true;
  return out;
}

export function mergeAll(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (const l of lines) mergeInto(out, l);
  return out;
}
export function mergeInto(lines: Line[], l: Line): Line {
  const k = lineKey(l);
  const hit = lines.find((x) => lineKey(x) === k);
  if (hit) { hit.qty += l.qty; if (l.approx) hit.approx = true; return hit; }
  lines.push(l);
  return l;
}

type Ev = L10n;

export class OrderSession {
  order: Order = { lines: [], notes: [], unknown: [], status: "open" };
  lastAdded: Line[] = [];
  history: { text: string; act: string; reply: Reply }[] = [];

  constructor(readonly cat: Catalog) {}

  /** Seed lines directly (tests, eval, UI restore). */
  load(lines: Line[], lastAdded = true) {
    for (const l of lines) mergeInto(this.order.lines, stripLine(l));
    if (lastAdded) this.lastAdded = lines.map(stripLine);
  }

  private touch(ev: Ev[]) {
    if (this.order.status === "confirmed") { this.order.status = "open"; ev.unshift({ bg: "Поръчката е отворена отново за промени.", en: "The order is open again for changes." }); }
    if (this.order.status === "cancelled") this.order.status = "open";
  }

  describe(l: Line, lang: Lang, withQty = true): string {
    const c = this.cat;
    let s = (withQty ? l.qty + (l.approx ? "~" : "") + "× " : "") + c.itemName(l.itemId, lang);
    const it = c.items.get(l.itemId);
    if (l.variant && it?.variants && (it.requiresVariant || l.variant !== it.defaultVariant)) s += " " + c.variantName(l.itemId, l.variant, lang);
    if (l.size && it?.sizes && l.size !== it.defaultSize) s += " (" + c.sizeLabel(l.itemId, l.size, lang) + ")";
    const mods: string[] = [];
    for (const r of l.removals) mods.push((lang === "bg" ? "без " : "no ") + c.ingName(r, lang).toLowerCase());
    for (const e of l.extras) mods.push("+" + (e.qty > 1 ? e.qty + "× " : "") + c.ingName(e.id, lang).toLowerCase());
    for (const sb of l.subs) mods.push(c.ingName(sb.to, lang).toLowerCase() + (lang === "bg" ? " вместо " : " instead of ") + c.ingName(sb.from, lang).toLowerCase());
    for (const n of l.notes) mods.push(c.noteName(n, lang).toLowerCase());
    if (mods.length) s += " — " + mods.join(", ");
    return s;
  }

  apply(p: Parse): Reply {
    const ev: Ev[] = [];
    let changed = false;
    const needs: string[] = [];
    const add = (l: ParsedLine | Line, record: Line[]) => {
      const line = stripLine(l);
      line.uid = newUid();
      // a bare variant ("Загорка") answers an open "which beer?" question
      if ((l as ParsedLine).variantExplicit) {
        const open = [...this.order.lines].reverse().find((x) => x.itemId === line.itemId && x.needsVariant);
        if (open && (!(l as ParsedLine).qtyExplicit || line.qty >= open.qty)) {
          open.variant = line.variant; delete open.needsVariant;
          if ((l as ParsedLine).sizeExplicit && line.size) open.size = line.size;
          const extra = (l as ParsedLine).qtyExplicit ? line.qty - open.qty : 0;
          record.push({ ...open });
          if (extra <= 0) return;
          line.qty = extra;
        } else if (open && line.qty < open.qty) {
          open.qty -= line.qty;
        } else if (!open && !(l as ParsedLine).qtyExplicit && p.tokens.length <= 3 && !line.removals.length && !line.extras.length && !line.subs.length) {
          // "сливова" / "газирана" right after "една ракия" / "четири чаши вода"
          const prev = this.lastLine(line.itemId);
          if (prev) { prev.variant = line.variant; if ((l as ParsedLine).sizeExplicit && line.size) prev.size = line.size; record.push({ ...prev }); return; }
        }
      }
      if (line.needsVariant) {
        const it = this.cat.item(line.itemId);
        const known = new Set(this.order.lines.filter((x) => x.itemId === line.itemId && x.variant).map((x) => x.variant));
        if (known.size === 1 && it.requiresVariant) { line.variant = [...known][0]; delete line.needsVariant; }
      }
      const merged = mergeInto(this.order.lines, line);
      record.push({ ...line });
      void merged;
    };
    const findLines = (ref: ParsedLine) => this.findLines(ref);

    switch (p.act) {
      case "greeting": {
        return this.finish(p, { bg: "Здравейте! Кажете какво да поръчам — например „две шопски и голяма бира“.", en: "Hello! Tell me what you'd like — for example “two shopska salads and a large beer”.", changed: false });
      }
      case "filler": {
        return this.finish(p, { bg: "Слушам ви.", en: "I'm listening.", changed: false });
      }
      case "question": {
        const a = this.answer(p);
        return this.finish(p, { ...a, changed: false });
      }
      case "confirm": {
        const blockers = this.blockers();
        if (!this.order.lines.length) return this.finish(p, { bg: "Поръчката е празна.", en: "The order is empty.", changed: false });
        if (blockers.length) return this.finish(p, { bg: "Преди да потвърдя: " + blockers.map((b) => b.bg).join(" "), en: "Before I confirm: " + blockers.map((b) => b.en).join(" "), changed: false });
        this.order.status = "confirmed";
        return this.finish(p, { bg: "Поръчката е потвърдена и готова за кухнята.", en: "Order confirmed and ready for the kitchen.", changed: true });
      }
      case "cancel": {
        this.order = { lines: [], notes: [], unknown: [], status: "cancelled" };
        this.lastAdded = [];
        return this.finish(p, { bg: "Поръчката е изчистена. Започваме отначало.", en: "Order cleared. Starting over.", changed: true });
      }
      case "repeat": {
        this.touch(ev);
        const rec: Line[] = [];
        if (p.danglingQty && !p.times && this.order.lines.length) {
          const last = this.lastAdded[this.lastAdded.length - 1] ?? this.order.lines[this.order.lines.length - 1];
          add({ ...last, qty: p.danglingQty.n }, rec);
        } else {
          const src = this.lastAdded.length ? this.lastAdded : this.order.lines.slice(-1);
          const times = p.times ?? 1;
          for (let t = 0; t < times; t++) for (const l of src) add({ ...l }, rec);
        }
        if (!rec.length) return this.finish(p, { bg: "Няма какво да повторя още.", en: "There's nothing to repeat yet.", changed: false });
        changed = true;
        ev.push({ bg: "Добавих отново: " + rec.map((l) => this.describe(l, "bg")).join("; ") + ".", en: "Added again: " + rec.map((l) => this.describe(l, "en")).join("; ") + "." });
        this.lastAdded = rec;
        break;
      }
      case "remove": {
        this.touch(ev);
        const refs = [...p.removeRefs, ...p.lines];
        const hasFloat = p.floating.removals.length > 0 || !!p.floating.dropNotes?.length;
        if (hasFloat && p.lines.length) { changed = this.modify(p, ev) || changed; break; }
        if (!refs.length && hasFloat) { changed = this.modify(p, ev) || changed; break; }
        if (!refs.length) {
          const g = p.pronoun;
          const fits = (l: Line) => { if (!g || g === "any") return true; const gi = this.cat.item(l.itemId).gender; return g === "f" ? gi === "f" : g === "m" ? gi === "m" || gi === "n" : gi === "pl" || l.qty > 1; };
          const last = [...this.order.lines].reverse().find(fits) ?? this.lastLine();
          if (!last) { ev.push({ bg: "Няма какво да махна.", en: "There's nothing to remove." }); break; }
          if (p.danglingQty && p.danglingQty.n < last.qty) {
            last.qty -= p.danglingQty.n; changed = true;
            ev.push({ bg: "Махнах " + p.danglingQty.n + "× " + this.cat.itemName(last.itemId, "bg") + ".", en: "Removed " + p.danglingQty.n + "× " + this.cat.itemName(last.itemId, "en") + "." });
            break;
          }
          this.order.lines.splice(this.order.lines.indexOf(last), 1); changed = true;
          ev.push({ bg: "Махнах: " + this.describe(last, "bg") + ".", en: "Removed: " + this.describe(last, "en") + "." });
          break;
        }
        changed = this.removeRefs(refs, ev) || changed;
        break;
      }
      case "replace": {
        this.touch(ev);
        let pairs = [...p.replaces];
        if (!pairs.length) {
          const seq = [...p.removeRefs, ...p.lines].sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
          if (p.removeRefs.length && p.lines.length) pairs = [{ from: p.removeRefs[0], to: p.lines[0] }];
          else if (seq.length >= 2) pairs = [{ from: seq[0], to: seq[1] }];
          else if (p.lines.length === 1) {
            const to = p.lines[0];
            const last = [...this.order.lines].reverse().find((x) => x.itemId !== to.itemId || x.variant !== to.variant);
            if (last) pairs = [{ from: { ...last, qtyExplicit: false, sizeExplicit: false, variantExplicit: true, text: "" }, to }];
            else { const rec: Line[] = []; add(to, rec); changed = true; ev.push({ bg: "Добавих: " + this.describe(rec[0], "bg") + ".", en: "Added: " + this.describe(rec[0], "en") + "." }); break; }
          } else if (p.floating.removals.length || p.floating.extras.length || p.floating.subs.length) { changed = this.modify(p, ev) || changed; break; }
        }
        for (const { from, to } of pairs) {
          const hits = findLines(from);
          const rec: Line[] = [];
          if (!hits.length) {
            add(to, rec); changed = true;
            ev.push({ bg: this.cat.itemName(from.itemId, "bg") + " няма в поръчката, добавих " + this.describe(rec[0], "bg") + ".", en: this.cat.itemName(from.itemId, "en") + " wasn't on the order, so I added " + this.describe(rec[0], "en") + "." });
            continue;
          }
          const old = hits[0];
          const toItem = this.cat.item(to.itemId);
          const qty = to.qtyExplicit && to.qty > 1 ? to.qty : old.qty;
          let size = to.sizeExplicit ? to.size : toItem.sizes?.some((s) => s.id === old.size) ? old.size : to.size;
          if (from.qtyExplicit && from.qty < old.qty) old.qty -= from.qty;
          else this.order.lines.splice(this.order.lines.indexOf(old), 1);
          const nl: ParsedLine = { ...to, qty: from.qtyExplicit ? from.qty : qty, size };
          add(nl, rec);
          changed = true;
          ev.push({ bg: "Смених " + this.describe(old, "bg", false) + " с " + this.describe(rec[rec.length - 1], "bg") + ".", en: "Changed " + this.describe(old, "en", false) + " to " + this.describe(rec[rec.length - 1], "en") + "." });
          this.lastAdded = rec;
        }
        break;
      }
      case "modify": {
        this.touch(ev);
        changed = this.modify(p, ev) || changed;
        break;
      }
      case "note":
      case "add":
      default: {
        this.touch(ev);
        const rec: Line[] = [];
        for (const l of p.lines) {
          if (l.definite && !l.qtyExplicit && (l.sizeExplicit || l.notes.length || l.removals.length || l.extras.length || l.subs.length)) {
            const hit = this.findLines(l)[0];
            if (hit) {
              if (l.sizeExplicit && l.size) hit.size = l.size;
              for (const n of l.notes) if (!hit.notes.includes(n)) hit.notes.push(n);
              for (const r of l.removals) if (!hit.removals.includes(r)) hit.removals.push(r);
              for (const e of l.extras) if (!hit.extras.some((x) => x.id === e.id)) hit.extras.push({ ...e });
              for (const x of l.subs) if (!hit.subs.some((y) => y.from === x.from)) hit.subs.push({ ...x });
              changed = true;
              ev.push({ bg: "Променено: " + this.describe(hit, "bg") + ".", en: "Updated: " + this.describe(hit, "en") + "." });
              continue;
            }
          }
          add(l, rec);
        }
        if (p.removeRefs.length) changed = this.removeRefs(p.removeRefs, ev) || changed;
        if (p.replaces.length) { changed = this.apply({ ...p, act: "replace", lines: [], removeRefs: [] }).changed || changed; }
        if (!p.lines.length && p.danglingQty) {
          const last = this.lastAdded[this.lastAdded.length - 1] ?? this.order.lines[this.order.lines.length - 1];
          if (last) add({ ...last, qty: p.danglingQty.n }, rec);
        }
        if (rec.length) {
          changed = true;
          ev.push({ bg: "Добавих: " + rec.map((l) => this.describe(l, "bg")).join("; ") + ".", en: "Added: " + rec.map((l) => this.describe(l, "en")).join("; ") + "." });
          this.lastAdded = rec;
        }
        const fl = p.floating;
        if (fl.removals.length || fl.extras.length || fl.notes.length || fl.subs.length || fl.sizeTokens) {
          changed = this.modify({ ...p, lines: [] }, ev) || changed;
        }
        if (p.question) ev.push(this.answer(p));
        break;
      }
    }
    // order-level notes
    for (const n of p.orderNotes) if (!this.order.notes.includes(n)) { this.order.notes.push(n); changed = true; ev.push({ bg: "Бележка към поръчката: " + this.cat.noteName(n, "bg") + ".", en: "Order note: " + this.cat.noteName(n, "en") + "." }); }
    // allergy warnings
    for (const n of p.orderNotes) {
      const al = this.cat.notes.get(n)?.allergen;
      if (!al) continue;
      const bad = this.order.lines.filter((l) => this.lineAllergens(l).has(al));
      if (bad.length) ev.push({ bg: "Внимание: " + bad.map((l) => this.cat.itemName(l.itemId, "bg")).join(", ") + " съдържа алергена.", en: "Warning: " + bad.map((l) => this.cat.itemName(l.itemId, "en")).join(", ") + " contains that allergen." });
    }
    // unknown food
    for (const u of p.unknown) {
      if (this.order.unknown.some((x) => x.text === u.text)) continue;
      this.order.unknown.push({ uid: newUid("u"), ...u });
      changed = true;
      const sg = u.suggestions.slice(0, 3);
      ev.push({
        bg: "„" + u.text + "“ го няма в менюто." + (sg.length ? " Може би: " + sg.map((s) => this.cat.itemName(s, "bg")).join(", ") + "?" : ""),
        en: "“" + u.text + "” is not on the menu." + (sg.length ? " Maybe: " + sg.map((s) => this.cat.itemName(s, "en")).join(", ") + "?" : ""),
      });
    }
    // open variant questions
    const seen = new Set<string>();
    for (const l of this.order.lines) if (l.needsVariant && !seen.has(l.itemId)) {
      seen.add(l.itemId);
      const it = this.cat.item(l.itemId);
      const vs = it.variants ?? [];
      needs.push(l.uid);
      ev.push({ bg: "Коя " + it.bg.toLowerCase() + ": " + vs.map((v) => v.bg).join(", ") + "?", en: "Which " + it.en.toLowerCase() + ": " + vs.map((v) => v.en).join(", ") + "?" });
    }
    if (!ev.length) ev.push({ bg: "Не разбрах какво да променя. Кажете ястие от менюто.", en: "I didn't catch what to change. Please name a dish from the menu." });
    return this.finish(p, { bg: ev.map((e) => e.bg).join(" "), en: ev.map((e) => e.en).join(" "), changed, needs });
  }

  private finish(p: Parse, r: Reply): Reply {
    this.history.push({ text: p.text, act: p.act, reply: r });
    return r;
  }

  lineAllergens(l: Line): Set<string> {
    const it = this.cat.item(l.itemId);
    const s = new Set<string>(it.tags.filter((t) => t === "nuts" || t === "gluten" || t === "dairy"));
    for (const e of l.extras) { const a = this.cat.ing(e.id)?.allergen; if (a) s.add(a); }
    for (const c of it.components) if (!l.removals.includes(c)) { const a = this.cat.ing(c)?.allergen; if (a) s.add(a); }
    return s;
  }

  blockers(): L10n[] {
    const out: L10n[] = [];
    for (const l of this.order.lines) if (l.needsVariant) { const it = this.cat.item(l.itemId); out.push({ bg: "коя " + it.bg.toLowerCase() + " (" + (it.variants ?? []).map((v) => v.bg).join(" / ") + ")?", en: "which " + it.en.toLowerCase() + " (" + (it.variants ?? []).map((v) => v.en).join(" / ") + ")?" }); }
    for (const u of this.order.unknown) out.push({ bg: "„" + u.text + "“ не е в менюто — махнете го или изберете ястие.", en: "“" + u.text + "” is not on the menu — remove it or pick a dish." });
    return out;
  }

  /** Lines an utterance refers to: same item (and variant if said), else a same-category dish whose name contains the word ("салатата" -> Шопска салата). */
  findLines(ref: ParsedLine): Line[] {
    const exact = this.order.lines.filter((x) => x.itemId === ref.itemId && (!ref.variantExplicit || x.variant === ref.variant)).reverse();
    if (exact.length || !ref.text) return exact;
    const span = tokenize(ref.text).map(skeleton);
    const cat = this.cat.item(ref.itemId).cat;
    return this.order.lines.filter((x) => {
      const it = this.cat.item(x.itemId);
      if (it.cat !== cat) return false;
      return [it.bg, it.en, ...it.aliases.bg, ...it.aliases.en].some((n) => phraseScore(span, tokenize(n).map(skeleton)) >= 0.55);
    }).reverse();
  }

  private removeRefs(refs: ParsedLine[], ev: Ev[]): boolean {
    let changed = false;
    for (const ref of refs) {
      const hits = this.findLines(ref);
      if (!hits.length) {
        // "махни картофите" may mean the fries that come with a burger
        if (ref.ingAlt) {
          const ing = ref.ingAlt;
          const withIt = [...this.order.lines].reverse().find((x) => this.cat.item(x.itemId).components.includes(ing) && !x.removals.includes(ing));
          if (withIt) { withIt.removals.push(ing); changed = true; ev.push({ bg: "Без " + this.cat.ingName(ing, "bg").toLowerCase() + " за " + this.cat.itemName(withIt.itemId, "bg") + ".", en: "No " + this.cat.ingName(ing, "en").toLowerCase() + " on the " + this.cat.itemName(withIt.itemId, "en") + "." }); continue; }
        }
        ev.push({ bg: this.cat.itemName(ref.itemId, "bg") + " няма в поръчката.", en: this.cat.itemName(ref.itemId, "en") + " is not on the order." });
        continue;
      }
      let n = ref.qtyExplicit ? ref.qty : Infinity;
      let removed = 0;
      for (const h of hits) {
        if (n <= 0) break;
        const take = Math.min(h.qty, n);
        h.qty -= take; n -= take; removed += take;
        if (h.qty <= 0) this.order.lines.splice(this.order.lines.indexOf(h), 1);
      }
      changed = true;
      ev.push({ bg: "Махнах " + removed + "× " + this.cat.itemName(ref.itemId, "bg") + ".", en: "Removed " + removed + "× " + this.cat.itemName(ref.itemId, "en") + "." });
    }
    return changed;
  }

  /** Apply modifiers to existing lines. */
  /** The line most recently added (optionally of one item). */
  lastLine(itemId?: string): Line | undefined {
    const ok = (l: Line) => !itemId || l.itemId === itemId;
    for (let k = this.lastAdded.length - 1; k >= 0; k--) {
      const a = this.lastAdded[k];
      if (!ok(a)) continue;
      const hit = [...this.order.lines].reverse().find((l) => l.uid === a.uid) ?? [...this.order.lines].reverse().find((l) => l.itemId === a.itemId && l.variant === a.variant);
      if (hit) return hit;
    }
    return [...this.order.lines].reverse().find(ok);
  }

  private modify(p: Parse, ev: Ev[]): boolean {
    let changed = false;
    const fl = p.floating;
    const targets: Line[] = [];
    if (p.setQty) {
      const n = p.lines[0]?.qty ?? p.danglingQty?.n;
      if (!n) return false;
      if (p.lines.length) {
        const hits = this.findLines(p.lines[0]);
        if (!hits.length) { const nl = stripLine(p.lines[0]); nl.uid = newUid(); this.order.lines.push(nl); this.lastAdded = [{ ...nl }]; ev.push({ bg: "Добавих: " + this.describe(nl, "bg") + ".", en: "Added: " + this.describe(nl, "en") + "." }); return true; }
        hits[0].qty = n; for (const h of hits.slice(1)) this.order.lines.splice(this.order.lines.indexOf(h), 1);
        ev.push({ bg: "Променено: " + this.describe(hits[0], "bg") + ".", en: "Updated: " + this.describe(hits[0], "en") + "." });
        return true;
      }
      const last = this.lastLine();
      if (!last) return false;
      last.qty = n;
      ev.push({ bg: "Променено: " + this.describe(last, "bg") + ".", en: "Updated: " + this.describe(last, "en") + "." });
      return true;
    }
    for (const pl of p.lines) {
      const hits = this.findLines(pl);
      if (!hits.length) {
        const nl = stripLine(pl); nl.uid = newUid();
        for (const r of fl.removals) if (this.cat.item(nl.itemId).components.includes(r) && !nl.removals.includes(r)) nl.removals.push(r);
        mergeInto(this.order.lines, nl); changed = true;
        ev.push({ bg: "Добавих: " + this.describe(nl, "bg") + ".", en: "Added: " + this.describe(nl, "en") + "." });
        continue;
      }
      let target = hits[0];
      if (pl.qtyExplicit && pl.qty < target.qty) {
        const part = { ...stripLine(target), uid: newUid(), qty: pl.qty };
        target.qty -= pl.qty;
        this.order.lines.splice(this.order.lines.indexOf(target) + 1, 0, part);
        target = part;
      }
      for (const e of pl.extras) { const ri = target.removals.indexOf(e.id); if (ri >= 0) { target.removals.splice(ri, 1); e.qty = 0; } }
      pl.extras = pl.extras.filter((e) => e.qty > 0);
      for (const r of pl.removals) { const xi = target.extras.findIndex((x) => x.id === r); if (xi >= 0) target.extras.splice(xi, 1); else if (!target.removals.includes(r)) target.removals.push(r); }
      for (const e of pl.extras) { const x = target.extras.find((y) => y.id === e.id); if (x) x.qty = Math.max(x.qty, e.qty); else target.extras.push({ ...e }); }
      for (const s of pl.subs) if (!target.subs.some((y) => y.from === s.from)) target.subs.push({ ...s });
      for (const n of pl.notes) if (!target.notes.includes(n)) target.notes.push(n);
      if (pl.sizeExplicit && pl.size) target.size = pl.size;
      if (pl.variantExplicit && pl.variant) { target.variant = pl.variant; delete target.needsVariant; }
      targets.push(target);
      changed = true;
    }
    for (const n of fl.dropNotes ?? []) {
      const oi = this.order.notes.indexOf(n);
      if (oi >= 0) { this.order.notes.splice(oi, 1); changed = true; }
      const t = [...this.order.lines].reverse().find((l) => l.notes.includes(n));
      if (t) { t.notes.splice(t.notes.indexOf(n), 1); changed = true; targets.push(t); }
    }
    const hasFl = fl.removals.length || fl.extras.length || fl.notes.length || fl.subs.length || fl.sizeTokens;
    if (hasFl) {
      const catPool = fl.category ? this.order.lines.filter((l) => fl.category!.includes(this.cat.item(l.itemId).cat)) : [];
      const pool = targets.length ? targets : catPool.length ? catPool : fl.all ? this.order.lines : [];
      const last = this.order.lines[this.order.lines.length - 1];
      const pick = (pred: (l: Line) => boolean): Line[] => {
        if (pool.length) return pool.filter(pred);
        let lastHit = [...(this.lastAdded.length ? this.order.lines.filter((l) => this.lastAdded.some((a) => a.itemId === l.itemId)) : []), ...this.order.lines].reverse().find(pred);
        // "едните без сирене" / "one of them with ketchup": peel the partial quantity off first
        const dq = p.danglingQty;
        if (lastHit && dq && dq.n >= 1 && dq.n < lastHit.qty) {
          if (!splitDone.has(lastHit)) {
            const part = { ...stripLine(lastHit), uid: newUid(), qty: dq.n };
            lastHit.qty -= dq.n;
            this.order.lines.splice(this.order.lines.indexOf(lastHit) + 1, 0, part);
            splitDone.set(lastHit, part);
          }
          lastHit = splitDone.get(lastHit)!;
        } else if (lastHit && splitDone.has(lastHit)) lastHit = splitDone.get(lastHit)!;
        return lastHit ? [lastHit] : [];
      };
      const splitDone = new Map<Line, Line>();
      const dropOrRemove = (t: Line, r: string): boolean => {
        const xi = t.extras.findIndex((x) => x.id === r);
        if (xi >= 0) { t.extras.splice(xi, 1); return true; }
        if (!t.removals.includes(r)) { t.removals.push(r); return true; }
        return false;
      };
      for (const r of fl.removals) {
        const ts = pick((l) => this.cat.item(l.itemId).components.includes(r) || l.extras.some((x) => x.id === r));
        if (!ts.length) {
          if (last) { last.notes.push("text:без " + this.cat.ingName(r, "bg").toLowerCase()); changed = true; targets.push(last); }
          continue;
        }
        for (const t of ts) if (dropOrRemove(t, r)) { changed = true; targets.push(t); }
      }
      for (const e of fl.extras) {
        const ts = pick((l) => this.cat.item(l.itemId).extras.some((x) => x.id === e.id) || l.removals.includes(e.id));
        for (const t of ts) {
          const ri = t.removals.indexOf(e.id);
          if (ri >= 0) { t.removals.splice(ri, 1); changed = true; targets.push(t); continue; }
          const x = t.extras.find((y) => y.id === e.id); if (x) x.qty = Math.max(x.qty, e.qty); else t.extras.push({ ...e }); changed = true; targets.push(t); }
        if (!ts.length && last) { last.notes.push("text:+ " + this.cat.ingName(e.id, "bg").toLowerCase()); changed = true; targets.push(last); }
      }
      for (const sb of fl.subs) {
        const ts = pick((l) => !!this.cat.item(l.itemId).subs?.from.includes(sb.from) && !l.subs.some((y) => y.from === sb.from));
        for (const t of ts) { t.subs.push({ ...sb }); changed = true; targets.push(t); }
      }
      const lastL = this.lastLine();
      const noteTargets = pool.length ? pool : p.danglingQty ? pick(() => true) : lastL ? [lastL] : [];
      for (const n of fl.notes) for (const t of noteTargets) if (!t.notes.includes(n)) { t.notes.push(n); changed = true; targets.push(t); }
      if (fl.sizeTokens) {
        const sizeTargets = pool.length ? pool : p.danglingQty ? pick((l) => !!this.cat.item(l.itemId).sizes?.length) : noteTargets;
        for (const t of sizeTargets) {
          const it = this.cat.item(t.itemId);
          const s = this.cat.linkSize(fl.sizeTokens, it.id, 0.85);
          if (s) { t.size = s.alias.sizeId; changed = true; targets.push(t); }
        }
      }
    }
    // re-merge identical lines
    const merged = mergeAll(this.order.lines);
    this.order.lines = merged;
    const uniqT = [...new Set(targets)].filter((t) => this.order.lines.includes(t));
    if (uniqT.length) ev.push({ bg: "Променено: " + uniqT.map((l) => this.describe(l, "bg")).join("; ") + ".", en: "Updated: " + uniqT.map((l) => this.describe(l, "en")).join("; ") + "." });
    else if (!changed) ev.push({ bg: "Нямам към какво да приложа промяната.", en: "There's nothing on the order to apply that to." });
    return changed;
  }

  answer(p: Parse): L10n {
    const c = this.cat;
    const q = p.question ?? { kind: "menu" as const };
    const items = p.lines.map((l) => c.item(l.itemId));
    const list = (ids: string[], lang: Lang) => ids.map((id) => c.itemName(id, lang)).join(", ");
    const price = (id: string) => c.item(id).price.toFixed(2) + " €";
    if (items.length === 1 && items[0].variants?.length && (q.kind === "menu" || q.kind === "have" || q.kind === "category")) {
      const it = items[0];
      return { bg: "Имаме " + it.bg.toLowerCase() + ": " + it.variants!.map((v) => v.bg).join(", ") + " — от " + price(it.id) + ".", en: "We have " + it.en.toLowerCase() + ": " + it.variants!.map((v) => v.en).join(", ") + " — from " + price(it.id) + "." };
    }
    if (p.unknown.length && !items.length && (q.kind === "have" || q.kind === "menu" || q.kind === "price" || q.kind === "ingredients")) {
      const u = p.unknown[0];
      return { bg: "За съжаление нямаме „" + u.text + "“." + (u.suggestions.length ? " Може би: " + list(u.suggestions, "bg") + "?" : ""), en: "Sorry, we don't have “" + u.text + "”." + (u.suggestions.length ? " Maybe: " + list(u.suggestions, "en") + "?" : "") };
    }
    switch (q.kind) {
      case "price": {
        if (!items.length) return { bg: "Цената на кое ястие ви интересува?", en: "Which dish would you like the price of?" };
        return { bg: items.map((it) => it.bg + ": " + price(it.id) + (it.sizes?.length ? " (" + it.sizes.map((s) => s.label.bg + " " + s.price.toFixed(2) + " €").join(", ") + ")" : "")).join("; "), en: items.map((it) => it.en + ": " + price(it.id) + (it.sizes?.length ? " (" + it.sizes.map((s) => s.label.en + " " + s.price.toFixed(2) + " €").join(", ") + ")" : "")).join("; ") };
      }
      case "ingredients": {
        if (!items.length) return { bg: "За кое ястие да ви кажа съставките?", en: "Which dish should I describe?" };
        const d = (it: typeof items[0], lang: Lang) => it[lang] + ": " + (it.components.length ? it.components.map((x) => c.ingName(x, lang).toLowerCase()).join(", ") : lang === "bg" ? "по рецепта на шефа" : "chef's recipe") + (it.extras.length ? (lang === "bg" ? ". Може допълнително: " : ". Extras: ") + it.extras.map((x) => c.ingName(x.id, lang).toLowerCase()).join(", ") : "");
        return { bg: items.map((it) => d(it, "bg")).join(". ") + ".", en: items.map((it) => d(it, "en")).join(". ") + "." };
      }
      case "allergen": {
        const tag = q.tag ?? "nuts";
        const tagBg: Record<string, string> = { nuts: "ядки", gluten: "глутен", dairy: "млечни продукти" };
        if (items.length) return {
          bg: items.map((it) => it.bg + (it.tags.includes(tag) ? " съдържа " : " не съдържа ") + tagBg[tag]).join("; ") + ".",
          en: items.map((it) => it.en + (it.tags.includes(tag) ? " contains " : " does not contain ") + tag).join("; ") + ".",
        };
        const ids = c.menu.items.filter((it) => it.tags.includes(tag)).map((it) => it.id);
        return { bg: "С " + tagBg[tag] + " са: " + list(ids, "bg") + ".", en: "Dishes with " + tag + ": " + list(ids, "en") + "." };
      }
      case "diet": {
        const tag = q.tag ?? "vegetarian";
        if (items.length) return { bg: items.map((it) => it.bg + (it.tags.includes(tag) ? " е " : " не е ") + (tag === "vegan" ? "веганско" : "вегетарианско")).join("; ") + ".", en: items.map((it) => it.en + (it.tags.includes(tag) ? " is " : " is not ") + tag).join("; ") + "." };
        const ids = c.menu.items.filter((it) => it.tags.includes(tag) && !["soft", "hot", "alcohol"].includes(it.cat)).map((it) => it.id);
        return { bg: (tag === "vegan" ? "Веганско" : "Вегетарианско") + " имаме: " + list(ids, "bg") + ".", en: "Our " + tag + " dishes: " + list(ids, "en") + "." };
      }
      case "category": {
        let cats = [q.category!];
        if (q.category === "alcohol" && /drink|напит|пиене|пием|пиеш|pien|napit/i.test(p.tokens.join(" ") + " " + p.text)) cats = ["soft", "hot", "alcohol"];
        if (items.length === 1 && items[0].variants?.length) {
          const it = items[0];
          return { bg: "Имаме " + it.bg.toLowerCase() + ": " + it.variants!.map((v) => v.bg).join(", ") + ".", en: "We have " + it.en.toLowerCase() + ": " + it.variants!.map((v) => v.en).join(", ") + "." };
        }
        const ids = c.menu.items.filter((it) => cats.includes(it.cat)).map((it) => it.id);
        const names = cats.map((id) => c.menu.categories.find((x) => x.id === id)!);
        return { bg: names.map((n) => n.bg).join(", ") + ": " + list(ids, "bg") + ".", en: names.map((n) => n.en).join(", ") + ": " + list(ids, "en") + "." };
      }
      case "recommend": {
        const ids = ["shopska", "kavarma", "mixed_grill", "palachinka"];
        return { bg: "Препоръчваме: " + list(ids, "bg") + ".", en: "We recommend: " + list(ids, "en") + "." };
      }
      case "have": {
        if (items.length) {
          const it = items[0];
          const vs = it.variants?.length ? " (" + it.variants.map((v) => v.bg).join(", ") + ")" : "";
          const vsEn = it.variants?.length ? " (" + it.variants.map((v) => v.en).join(", ") + ")" : "";
          return { bg: "Да, имаме " + it.bg + vs + " — " + price(it.id) + ".", en: "Yes, we have " + it.en + vsEn + " — " + price(it.id) + "." };
        }
        return { bg: "Какво точно търсите? Мога да ви кажа менюто по категории.", en: "What exactly are you looking for? I can read the menu by category." };
      }
      default: {
        if (items.length) return { bg: items.map((it) => it.bg + " — " + price(it.id)).join("; "), en: items.map((it) => it.en + " — " + price(it.id)).join("; ") };
        return { bg: "Имаме: " + c.menu.categories.map((x) => x.bg.toLowerCase()).join(", ") + ". Какво ви интересува?", en: "We have " + c.menu.categories.map((x) => x.en.toLowerCase()).join(", ") + ". What would you like?" };
      }
    }
  }

  // ---- direct UI edits ----
  addItem(itemId: string, variant?: string): Line {
    const it = this.cat.item(itemId);
    const ev: Ev[] = [];
    this.touch(ev);
    const l: Line = { uid: newUid(), itemId, qty: 1, removals: [], extras: [], subs: [], notes: [], size: it.sizes?.length ? it.defaultSize ?? it.sizes[0].id : undefined, variant: variant ?? it.defaultVariant };
    if (!l.size) delete l.size;
    if (!l.variant) delete l.variant;
    if (it.requiresVariant && !l.variant) l.needsVariant = true;
    const m = mergeInto(this.order.lines, l);
    this.lastAdded = [l];
    return m;
  }
  edit(uid: string, fn: (l: Line) => void) {
    const l = this.order.lines.find((x) => x.uid === uid);
    if (!l) return;
    this.touch([]);
    fn(l);
    if (l.qty <= 0) this.order.lines.splice(this.order.lines.indexOf(l), 1);
  }
  toggleRemoval(uid: string, ing: string) { this.edit(uid, (l) => { const i = l.removals.indexOf(ing); if (i >= 0) l.removals.splice(i, 1); else l.removals.push(ing); }); }
  toggleExtra(uid: string, ing: string) { this.edit(uid, (l) => { const i = l.extras.findIndex((e) => e.id === ing); if (i >= 0) l.extras.splice(i, 1); else l.extras.push({ id: ing, qty: 1 }); }); }
  setVariant(uid: string, v: string) { this.edit(uid, (l) => { l.variant = v; delete l.needsVariant; }); }
  setSize(uid: string, s: string) { this.edit(uid, (l) => { l.size = s; }); }
  dismissUnknown(uid: string) { this.order.unknown = this.order.unknown.filter((u) => u.uid !== uid); }
  resolveUnknown(uid: string, itemId: string) {
    const u = this.order.unknown.find((x) => x.uid === uid);
    if (!u) return;
    const l = this.addItem(itemId);
    l.qty += u.qty - 1;
    this.dismissUnknown(uid);
  }
  confirm(): Reply { return this.apply({ text: "", tokens: [], tags: [], act: "confirm", intentP: 1, intentSource: "override", lines: [], removeRefs: [], replaces: [], unknown: [], orderNotes: [], floating: { removals: [], extras: [], notes: [], subs: [], all: false }, mentions: [] }); }
  reset() { this.order = { lines: [], notes: [], unknown: [], status: "open" }; this.lastAdded = []; this.history = []; }
}
