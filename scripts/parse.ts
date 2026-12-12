import { readFileSync } from "node:fs";
import { createBerta, say } from "../src/nlu/index";
const menu = JSON.parse(readFileSync("menu/menu.json", "utf8"));
const model = JSON.parse(readFileSync("model/nlu.json", "utf8"));
const b = createBerta(menu, model);
const s = b.session();
for (const t of process.argv.slice(2)) {
  const r = say(b, s, t);
  console.log(">>", t, "| act:", r.parse.act, r.parse.intentP.toFixed(2), r.parse.intentSource);
  console.log("   tags:", r.parse.tokens.map((x, i) => x + "/" + r.parse.tags[i]).join(" "));
  console.log("   reply:", r.reply.bg);
}
console.log(r2(s));
function r2(s: any) { return s.order.lines.map((l: any) => s.describe(l, "bg")).join("\n") + (s.order.notes.length ? "\nnotes: " + s.order.notes.join(",") : "") + "\nstatus: " + s.order.status; }
