import { describe, it, expect } from "vitest";
import menuJson from "../menu/menu.json";
import modelJson from "../model/nlu.json";
import { tokenize, skeleton, tokenSim, toLatin } from "../src/nlu/text";
import { parseQty } from "../src/nlu/numbers";
import { createBerta, say, type Menu } from "../src/nlu/index";
import type { ModelFile } from "../src/nlu/model";
import { menuHash } from "../src/train/train";
import { toOrderJSON, renderTicket } from "../src/nlu/ticket";

const menu = menuJson as unknown as Menu;
const model = modelJson as unknown as ModelFile;
const berta = createBerta(menu, model);

describe("text", () => {
  it("normalizes hyphens, counts and decimals", () => {
    expect(tokenize("Кока-Кола 2x")).toEqual(["кока", "кола", "2"]);
    expect(tokenize("бира х2")).toEqual(["бира", "2"]);
    expect(tokenize("кола 0,5")).toEqual(["кола", "0.5"]);
    expect(tokenize("по-люто, моля!")).toEqual(["по", "люто", "моля"]);
  });
  it("repairs Latin homoglyphs inside Cyrillic words", () => {
    expect(tokenize("кoлa")).toEqual(["кола"]);
  });
  it("maps Cyrillic and Latin-typed Bulgarian onto one skeleton", () => {
    expect(skeleton("шопска")).toBe(skeleton("shopska"));
    expect(skeleton("кюфте")).toBe(skeleton("kiufte"));
    expect(skeleton("жълто")).toBe(skeleton("zhalto"));
    expect(toLatin("щастие")).toBe("shtastie");
  });
  it("is inflection-aware and typo-tolerant but strict on short words", () => {
    expect(tokenSim(skeleton("колата"), skeleton("кола"))).toBeGreaterThan(0.9);
    expect(tokenSim(skeleton("кебапчетата"), skeleton("кебапче"))).toBeGreaterThan(0.9);
    expect(tokenSim(skeleton("бургр"), skeleton("бургер"))).toBeGreaterThan(0.75);
    expect(tokenSim(skeleton("пица"), skeleton("питка"))).toBe(0);
    expect(tokenSim(skeleton("may"), skeleton("mayo"))).toBe(0);
  });
});

describe("numbers", () => {
  it("parses Bulgarian and English quantities", () => {
    expect(parseQty(["две"])!.n).toBe(2);
    expect(parseQty(["една"])!.n).toBe(1);
    expect(parseQty(["двайсет"])!.n).toBe(20);
    expect(parseQty(["единадесет"])!.n).toBe(11);
    expect(parseQty(["няколко"])).toEqual({ n: 3, approx: true });
    expect(parseQty(["dve"])!.n).toBe(2);
    expect(parseQty(["couple"])!.approx).toBe(true);
    expect(parseQty(["а"])).toBeNull();
  });
});

describe("catalog linker", () => {
  const c = berta.catalog;
  const link = (s: string) => c.linkItem(tokenize(s).map(skeleton))?.alias;
  it("links inflected, transliterated and aliased names", () => {
    expect(link("шопската")?.itemId).toBe("shopska");
    expect(link("shopska salata")?.itemId).toBe("shopska");
    expect(link("coke")?.itemId).toBe("coke");
    expect(link("кола зеро")?.itemId).toBe("coke_zero");
    expect(link("бира загорка")).toMatchObject({ itemId: "beer", variantId: "zagorka" });
    expect(link("червено вино")).toMatchObject({ itemId: "wine", variantId: "red" });
  });
  it("never invents an item and suggests neighbours", () => {
    expect(link("пица")).toBeUndefined();
    expect(link("sushi")).toBeUndefined();
    expect(c.suggest(tokenize("бургерче").map(skeleton)).length).toBeGreaterThan(0);
  });
  it("every menu item links from its own names", () => {
    for (const it of menu.items) {
      for (const n of [it.bg, it.en, ...it.aliases.bg.slice(0, 2)]) expect(link(n)?.itemId, n).toBe(it.id);
    }
  });
});

describe("trained model", () => {
  it("was trained on the current menu (run npm run train after editing the menu)", () => {
    expect(model.menuHash).toBe(menuHash(menu));
  });
  it("meets the held-out quality bar", () => {
    expect(model.metrics.intentAccuracy).toBeGreaterThanOrEqual(0.92);
    expect(model.metrics.exactMatch).toBeGreaterThanOrEqual(0.8);
    expect(model.metrics.itemSetF1).toBeGreaterThanOrEqual(0.9);
    expect(model.metrics.slotF1).toBeGreaterThanOrEqual(0.9);
  });
  it("is small", () => {
    expect(JSON.stringify(model).length).toBeLessThan(600 * 1024);
  });
});

describe("order JSON and ticket", () => {
  it("renders a kitchen ticket with modifiers, notes and totals", () => {
    const s = berta.session();
    say(berta, s, "два бургера без лук с бекон и една голяма кола");
    say(berta, s, "за вкъщи");
    const r = say(berta, s, "това е всичко");
    expect(s.order.status).toBe("confirmed");
    const j = toOrderJSON(berta.catalog, s.order, (l) => s.lineAllergens(l));
    expect(j.lines).toHaveLength(2);
    const burger = j.lines.find((l) => l.itemId === "classic_burger")!;
    expect(burger.qty).toBe(2);
    expect(burger.remove.map((x) => x.id)).toEqual(["onion"]);
    expect(burger.unitPrice).toBeCloseTo(9.9 + 1.5);
    expect(j.total).toBeCloseTo(2 * 11.4 + 3.4);
    const t = renderTicket(j, "bg", 7, berta.catalog);
    expect(t).toContain("БЕЗ ЛУК");
    expect(t).toContain("За вкъщи".toUpperCase());
    expect(t).toContain("#0007");
    expect(renderTicket(j, "en", 7, berta.catalog)).toContain("NO ONION");
    expect(r.reply.bg).toMatch(/потвърдена/);
  });
  it("flags allergen clashes on the ticket", () => {
    const s = berta.session();
    say(berta, s, "таратор и баклава");
    const r = say(berta, s, "алергия към ядки");
    expect(r.reply.bg).toMatch(/Внимание/);
    expect(renderTicket(toOrderJSON(berta.catalog, s.order, (l) => s.lineAllergens(l)), "bg")).toContain("АЛЕРГЕН");
  });
});

describe("session edits from the UI", () => {
  it("adds, edits and confirms with blockers", () => {
    const s = berta.session();
    const l = s.addItem("beer");
    expect(l.needsVariant).toBe(true);
    expect(s.confirm().changed).toBe(false);
    s.setVariant(l.uid, "zagorka");
    const b = s.addItem("classic_burger");
    s.toggleRemoval(b.uid, "onion");
    s.toggleExtra(b.uid, "bacon");
    s.edit(b.uid, (x) => { x.qty = 3; });
    expect(s.order.lines.find((x) => x.itemId === "classic_burger")).toMatchObject({ qty: 3, removals: ["onion"], extras: [{ id: "bacon", qty: 1 }] });
    expect(s.confirm().changed).toBe(true);
    expect(s.order.status).toBe("confirmed");
    s.addItem("coke");
    expect(s.order.status).toBe("open");
  });
  it("keeps unknown food out of the order and can resolve it", () => {
    const s = berta.session();
    say(berta, s, "искам пица");
    expect(s.order.lines).toHaveLength(0);
    expect(s.order.unknown).toHaveLength(1);
    expect(s.confirm().changed).toBe(false);
    s.resolveUnknown(s.order.unknown[0].uid, "garlic_bread");
    expect(s.order.lines[0].itemId).toBe("garlic_bread");
  });
});
