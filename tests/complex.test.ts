import { describe, it, expect } from "vitest";
import menuJson from "../menu/menu.json";
import modelJson from "../model/nlu.json";
import { createBerta, type Menu } from "../src/nlu/index";
import type { ModelFile } from "../src/nlu/model";
import { COMPLEX, type XCase } from "./complex-cases";
import { generated } from "./complex-gen";
import { KNOWN } from "./complex-known";
import { parseWant, actual } from "./spec";

const berta = createBerta(menuJson as unknown as Menu, modelJson as unknown as ModelFile);

export function run(c: XCase) {
  const s = berta.session();
  for (const t of c.turns) s.apply(berta.parser.parse(t));
  return { got: actual(berta.catalog, s.order), want: parseWant(berta.catalog, c.want) };
}

const ALL = [...COMPLEX, ...generated()];
describe("complex orders (" + ALL.length + ")", () => {
  for (const c of ALL) {
    const title = c.id + " [" + c.family + "] " + c.turns.join(" ⏎ ");
    const known = KNOWN[c.id];
    if (known) { it.todo(title + "  — KNOWN: " + known); continue; }
    it(title, () => { const { got, want } = run(c); expect(got).toEqual(want); });
  }
});
