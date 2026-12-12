import { describe, it, expect } from "vitest";
import menuJson from "../menu/menu.json";
import modelJson from "../model/nlu.json";
import { createBerta, canonical, type Menu, type Line } from "../src/nlu/index";
import type { ModelFile } from "../src/nlu/model";
import { CASES, type ExpLine } from "./cases";

const menu = menuJson as unknown as Menu;
const berta = createBerta(menu, modelJson as unknown as ModelFile);

function toLine(e: ExpLine, i: number): Line {
  const it = berta.catalog.item(e.item);
  const l: Line = { uid: "e" + i, itemId: e.item, qty: e.qty ?? 1, removals: e.remove ?? [], extras: (e.extras ?? []).map((x) => (Array.isArray(x) ? { id: x[0], qty: x[1] } : { id: x, qty: 1 })), subs: (e.subs ?? []).map(([from, to]) => ({ from, to })), notes: e.notes ?? [] };
  const size = e.size ?? (it.sizes?.length ? it.defaultSize ?? it.sizes[0].id : undefined);
  if (size) l.size = size;
  const variant = e.variant ?? it.defaultVariant;
  if (variant) l.variant = variant;
  if (e.needsVariant) l.needsVariant = true;
  return l;
}

describe("hand-written ordering cases (" + CASES.length + ")", () => {
  for (const c of CASES) {
    it(c.id + " [" + c.family + "] " + c.turns.join(" ⏎ "), () => {
      const s = berta.session();
      let last: ReturnType<typeof s.apply> | null = null;
      let lastAct = "";
      for (const t of c.turns) { const p = berta.parser.parse(t); lastAct = p.act; last = s.apply(p); }
      const want = canonical({ lines: c.lines.map(toLine), notes: c.notes ?? [], unknown: Array.from({ length: c.unknown ?? 0 }, () => ({ uid: "", text: "", qty: 1, suggestions: [] })), status: c.status ?? "open" });
      expect(canonical(s.order)).toEqual(want);
      if (c.act) expect(lastAct).toBe(c.act);
      if (c.reply) expect(last!.bg + " " + last!.en).toMatch(c.reply);
    });
  }
});
