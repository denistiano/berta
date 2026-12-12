import { COMPLEX } from "../tests/complex-cases";
import { generated } from "../tests/complex-gen";
import { readFileSync } from "node:fs";
import { createBerta } from "../src/nlu/index";
import { parseWant, actual } from "../tests/spec";
const b = createBerta(JSON.parse(readFileSync("menu/menu.json", "utf8")), JSON.parse(readFileSync("model/nlu.json", "utf8")));
const only = process.argv[2];
let pass = 0, fail = 0; const fams: Record<string, [number, number]> = {};
for (const c of [...COMPLEX, ...generated()]) {
  if (only && !c.id.startsWith(only)) continue;
  const s = b.session();
  for (const t of c.turns) s.apply(b.parser.parse(t));
  const got = actual(b.catalog, s.order); const want = parseWant(b.catalog, c.want);
  const ok = JSON.stringify(got) === JSON.stringify(want);
  fams[c.family] ??= [0, 0]; fams[c.family][ok ? 0 : 1]++;
  if (ok) { pass++; continue; }
  fail++;
  if (process.env.Q) continue;
  console.log("✗ " + c.id + ": " + c.turns.join(" ⏎ "));
  const fmt = (w: any) => [...w.lines, ...w.notes.map((n: string) => "N:" + n), w.unknown ? "U:" + w.unknown : "", w.status !== "open" ? "S:" + w.status : ""].filter(Boolean).join(" ; ");
  console.log("   want: " + fmt(want)); console.log("   got:  " + fmt(got));
}
console.log("pass", pass, "fail", fail);
console.log(Object.entries(fams).map(([k, v]) => k + " " + v[0] + "/" + (v[0] + v[1])).join(" | "));
