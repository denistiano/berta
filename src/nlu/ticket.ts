import type { Catalog } from "./catalog";
import type { Lang, Line, Order } from "./types";

export interface TicketLine {
  uid: string; itemId: string; name: { bg: string; en: string }; qty: number; approx?: boolean;
  size?: { id: string; label: { bg: string; en: string } };
  variant?: { id: string; bg: string; en: string };
  needsVariant?: boolean;
  remove: { id: string; bg: string; en: string }[];
  extras: { id: string; bg: string; en: string; qty: number; price: number }[];
  substitutions: { from: string; to: string; bg: string; en: string }[];
  notes: { id: string; bg: string; en: string }[];
  allergens: string[];
  unitPrice: number; total: number;
}
export interface OrderJSON {
  restaurant: string; currency: string; status: Order["status"]; createdAt: string;
  lines: TicketLine[]; notes: { id: string; bg: string; en: string }[];
  unresolved: { text: string; qty: number; suggestions: string[] }[];
  itemsCount: number; total: number;
}

export function unitPrice(cat: Catalog, l: Line): number {
  const it = cat.item(l.itemId);
  let p = it.price;
  if (l.size && it.sizes) p = it.sizes.find((s) => s.id === l.size)?.price ?? p;
  for (const e of l.extras) p += (it.extras.find((x) => x.id === e.id)?.price ?? 0) * e.qty;
  return Math.round(p * 100) / 100;
}

export function toOrderJSON(cat: Catalog, o: Order, allergensOf: (l: Line) => Set<string>, now = new Date()): OrderJSON {
  const lines: TicketLine[] = o.lines.map((l) => {
    const it = cat.item(l.itemId);
    const u = unitPrice(cat, l);
    const v = l.variant ? it.variants?.find((x) => x.id === l.variant) : undefined;
    return {
      uid: l.uid, itemId: l.itemId, name: { bg: it.bg, en: it.en }, qty: l.qty, ...(l.approx ? { approx: true } : {}),
      ...(l.size ? { size: { id: l.size, label: { bg: cat.sizeLabel(l.itemId, l.size, "bg"), en: cat.sizeLabel(l.itemId, l.size, "en") } } } : {}),
      ...(v ? { variant: { id: v.id, bg: v.bg, en: v.en } } : {}),
      ...(l.needsVariant ? { needsVariant: true } : {}),
      remove: l.removals.map((id) => ({ id, bg: cat.ingName(id, "bg"), en: cat.ingName(id, "en") })),
      extras: l.extras.map((e) => ({ id: e.id, bg: cat.ingName(e.id, "bg"), en: cat.ingName(e.id, "en"), qty: e.qty, price: it.extras.find((x) => x.id === e.id)?.price ?? 0 })),
      substitutions: l.subs.map((s) => ({ ...s, bg: cat.ingName(s.to, "bg") + " вместо " + cat.ingName(s.from, "bg").toLowerCase(), en: cat.ingName(s.to, "en") + " instead of " + cat.ingName(s.from, "en").toLowerCase() })),
      notes: l.notes.map((id) => ({ id, bg: cat.noteName(id, "bg"), en: cat.noteName(id, "en") })),
      allergens: [...allergensOf(l)],
      unitPrice: u, total: Math.round(u * l.qty * 100) / 100,
    };
  });
  return {
    restaurant: cat.menu.restaurant.name, currency: cat.menu.restaurant.currency, status: o.status, createdAt: now.toISOString(),
    lines, notes: o.notes.map((id) => ({ id, bg: cat.noteName(id, "bg"), en: cat.noteName(id, "en") })),
    unresolved: o.unknown.map((u) => ({ text: u.text, qty: u.qty, suggestions: u.suggestions })),
    itemsCount: lines.reduce((s, l) => s + l.qty, 0),
    total: Math.round(lines.reduce((s, l) => s + l.total, 0) * 100) / 100,
  };
}

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));
const lpad = (s: string, n: number) => (s.length >= n ? s : " ".repeat(n - s.length) + s);

/** Plain-text kitchen ticket (monospace, 40 columns). */
export function renderTicket(j: OrderJSON, lang: Lang, ticketNo = 1, cat?: Catalog): string {
  const W = 40;
  const T = lang === "bg"
    ? { kitchen: "КУХНЯ / БАР", order: "Поръчка", total: "Общо", notes: "БЕЛЕЖКИ", draft: "ЧЕРНОВА — НЕ Е ПОТВЪРДЕНА", unresolved: "НЕРАЗПОЗНАТО", allergy: "АЛЕРГЕН" }
    : { kitchen: "KITCHEN / BAR", order: "Order", total: "Total", notes: "NOTES", draft: "DRAFT — NOT CONFIRMED", unresolved: "UNRESOLVED", allergy: "ALLERGEN" };
  const out: string[] = [];
  const name = lang === "bg" ? j.restaurant : cat?.menu.restaurant.nameEn ?? j.restaurant;
  out.push(center(name.toUpperCase(), W), center(T.kitchen, W));
  const d = new Date(j.createdAt);
  const ts = d.toLocaleString(lang === "bg" ? "bg-BG" : "en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  out.push(pad(T.order + " #" + String(ticketNo).padStart(4, "0"), W - ts.length) + ts);
  if (j.status !== "confirmed") out.push(center("*** " + T.draft + " ***", W));
  out.push("=".repeat(W));
  const orderAllergens = new Set(j.notes.map((n) => n.id).filter((id) => id.startsWith("allergy_")).map((id) => id.slice(8)));
  for (const l of j.lines) {
    let head = l.qty + (l.approx ? "~" : "") + " x " + l.name[lang] + (l.variant ? " " + l.variant[lang] : "") + (l.size ? " " + l.size.label[lang] : "");
    const price = l.total.toFixed(2);
    out.push(pad(head, W - price.length - 1).slice(0, W - price.length - 1) + " " + price);
    if (l.needsVariant) out.push("    ? " + (lang === "bg" ? "уточни вида" : "which kind?"));
    for (const r of l.remove) out.push("    - " + (lang === "bg" ? "БЕЗ " : "NO ") + r[lang].toUpperCase());
    for (const e of l.extras) out.push("    + " + (e.qty > 1 ? e.qty + "x " : "") + e[lang]);
    for (const s of l.substitutions) out.push("    ~ " + s[lang]);
    for (const n of l.notes) out.push("    ! " + n[lang]);
    const clash = l.allergens.filter((a) => orderAllergens.has(a));
    if (clash.length) out.push("    !! " + T.allergy + ": " + clash.join(", ").toUpperCase());
  }
  if (j.unresolved.length) { out.push("-".repeat(W)); for (const u of j.unresolved) out.push("?? " + T.unresolved + ": " + u.qty + " x " + u.text); }
  if (j.notes.length) { out.push("-".repeat(W)); out.push(T.notes + ": " + j.notes.map((n) => n[lang].toUpperCase()).join(" | ")); }
  out.push("=".repeat(W));
  out.push(pad(T.total, W - 10) + lpad(j.total.toFixed(2) + " €", 10));
  return out.join("\n");
}
function center(s: string, w: number) { const k = Math.max(0, Math.floor((w - s.length) / 2)); return " ".repeat(k) + s; }
