import type { Menu } from "./types";
import { Catalog } from "./catalog";
import { loadModel, type ModelFile } from "./model";
import { Parser } from "./parser";
import { OrderSession } from "./session";
import { toOrderJSON, renderTicket } from "./ticket";

export * from "./types";
export { Catalog } from "./catalog";
export { Parser } from "./parser";
export { OrderSession, canonical } from "./session";
export { toOrderJSON, renderTicket } from "./ticket";

export interface Berta { catalog: Catalog; parser: Parser; session(): OrderSession }

export function createBerta(menu: Menu, model: ModelFile): Berta {
  const catalog = new Catalog(menu);
  const parser = new Parser(catalog, loadModel(model));
  return { catalog, parser, session: () => new OrderSession(catalog) };
}

/** Parse one utterance and apply it to the session; returns reply + order snapshot. */
export function say(b: Berta, s: OrderSession, text: string) {
  const parse = b.parser.parse(text);
  const reply = s.apply(parse);
  return { parse, reply, order: s.order, json: toOrderJSON(b.catalog, s.order, (l) => s.lineAllergens(l)), ticket: (lang: "bg" | "en") => renderTicket(toOrderJSON(b.catalog, s.order, (l) => s.lineAllergens(l)), lang, 1, b.catalog) };
}
