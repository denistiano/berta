// Capture README screenshots of the built app with a headless browser.
// Usage: npm run build && npm run screenshots   (needs Chrome/Chromium; set CHROME_PATH if not found)
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";

const out = process.env.OUT_DIR || "docs/screens";
mkdirSync(out, { recursive: true });
const port = 4199;
const server = spawn("npx", ["vite", "preview", "--port", String(port), "--strictPort"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 2500));
const candidates = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));
const browser = await chromium.launch({ executablePath, args: ["--lang=bg-BG"] });
const base = "http://localhost:" + port + "/";
const enc = (a) => encodeURIComponent(a.join("|"));
const shots = [
  { name: "01-bg-order", w: 1440, h: 900, q: "?say=" + enc(["Две бири Загорка, една шопска и бургер без лук, със салата вместо картофи", "и три кебапчета, едното без кимион", "всичко е за вкъщи, моля"]) },
  { name: "02-bg-corrections", w: 1440, h: 900, q: "?say=" + enc(["Две коли и пица маргарита", "не, не кола, а фанта", "Добавете още една бира", "Каменица", "имате ли нещо вегетарианско?"]) },
  { name: "03-bg-ticket", w: 1440, h: 900, q: "?say=" + enc(["Две бири Загорка, шопска салата и бургер без лук", "Три кебапчета и едно таратор", "Това е всичко"]) + "&ticket=1" },
  { name: "04-bg-mobile", w: 390, h: 844, q: "?say=" + enc(["Пилешка супа и две пържени картофки със сирене", "едните без сирене"]) + "&tab=order" },
  { name: "05-en-order", w: 1440, h: 900, q: "?lang=en&say=" + enc(["Three burgers, one of them without pickles, and two cokes", "make one of the cokes a large", "Do you have anything vegetarian?"]) },
];
for (const s of shots) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2, locale: "bg-BG" });
  const page = await ctx.newPage();
  const lang = s.q.includes("lang=en") ? "en" : "bg";
  await page.addInitScript((l) => { localStorage.clear(); localStorage.setItem("berta.lang", l); }, lang);
  await page.goto(base + s.q);
  await page.waitForTimeout(900);
  await page.screenshot({ path: out + "/" + s.name + ".png" });
  console.log("saved", out + "/" + s.name + ".png");
  await ctx.close();
}
await browser.close();
server.kill();
