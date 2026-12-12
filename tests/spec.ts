/** Compact order notation for the complex suites, and an order-independent comparison. */
import type { Catalog, Order } from "../src/nlu/index";

export interface Want { lines: string[]; notes: string[]; unknown: number; status: string }

function lineKey(cat: Catalog, itemId: string, variant: string | undefined, size: string | undefined, needs: boolean, rem: string[], ext: { id: string; qty: number }[], subs: { from: string; to: string }[], notes: string[]): string {
  const it = cat.item(itemId);
  const v = variant ?? (needs ? "?" : it.defaultVariant ?? "");
  const sz = size ?? (it.sizes?.length ? it.defaultSize ?? it.sizes[0].id : "");
  return [itemId, needs ? "?" : v, sz, [...rem].sort().join(","), ext.map((e) => e.id + (e.qty > 1 ? "*" + e.qty : "")).sort().join(","), subs.map((s) => s.from + ">" + s.to).sort().join(","), notes.map((n) => (n.startsWith("text:") ? "text" : n)).sort().join(",")].join("|");
}
function collect(m: Map<string, number>): string[] { return [...m].map(([k, q]) => q + " " + k).sort(); }

export function parseWant(cat: Catalog, spec: string): Want {
  const m = new Map<string, number>(); const notes: string[] = []; let unknown = 0; let status = "open";
  for (const part of spec.split(";").map((s) => s.trim()).filter(Boolean)) {
    if (part.startsWith("N:")) { notes.push(part.slice(2)); continue; }
    if (part.startsWith("U:")) { unknown += Number(part.slice(2)); continue; }
    if (part.startsWith("S:")) { status = part.slice(2); continue; }
    const [q, head, ...mods] = part.split(/\s+/);
    const hm = /^([a-z_]+)(?:#([a-z?]+))?(?:@([a-z]+))?$/.exec(head);
    if (!hm) throw new Error("bad spec " + part);
    const [, id, v, sz] = hm;
    cat.item(id); // throws on unknown ids
    const rem: string[] = [], ext: { id: string; qty: number }[] = [], subs: { from: string; to: string }[] = [], nts: string[] = [];
    for (const md of mods) {
      if (md.startsWith("-")) rem.push(md.slice(1));
      else if (md.startsWith("+")) { const [i, n] = md.slice(1).split("*"); ext.push({ id: i, qty: n ? Number(n) : 1 }); }
      else if (md.startsWith("!")) nts.push(md.slice(1));
      else if (md.includes(">")) { const [a, b] = md.split(">"); subs.push({ from: a, to: b }); }
      else throw new Error("bad mod " + md);
    }
    const k = lineKey(cat, id, v === "?" ? undefined : v, sz, v === "?", rem, ext, subs, nts);
    m.set(k, (m.get(k) ?? 0) + Number(q));
  }
  return { lines: collect(m), notes: notes.sort(), unknown, status };
}

export function actual(cat: Catalog, o: Order): Want {
  const m = new Map<string, number>();
  for (const l of o.lines) {
    const k = lineKey(cat, l.itemId, l.needsVariant ? undefined : l.variant, l.size, !!l.needsVariant, l.removals, l.extras, l.subs, l.notes);
    m.set(k, (m.get(k) ?? 0) + l.qty);
  }
  return { lines: collect(m), notes: o.notes.map((n) => (n.startsWith("text:") ? "text" : n)).sort(), unknown: o.unknown.length, status: o.status };
}
