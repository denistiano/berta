// End-to-end voice test: real Chromium, fake microphone fed from WAV files, real Whisper model.
// Usage:  npm run build && node scripts/voice-e2e.mjs [--model small|turbo] [--engine auto|whisper|webspeech] [--shots dir] [clip.wav ...]
// Needs Chrome/Chromium (CHROME_PATH or Playwright's chromium) and internet for the first model download
// (later runs reuse the browser cache in .e2e-profile/).
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, basename } from "node:path";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf("--" + k); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const model = opt("model", "small");
const engine = opt("engine", "whisper");
const shots = opt("shots", "");
const base = opt("base", "/berta/");
// "inject": the WAV becomes the getUserMedia stream exactly when the app opens the mic (deterministic).
// "device": Chrome's --use-file-for-fake-audio-capture (starts playing on its own clock; clip starts can be lost).
const feed = opt("feed", "inject");
// pretend to be Google Chrome so "auto" picks Web Speech first (headless Chromium has no Google speech service,
// so this exercises the automatic fallback to Whisper with the audio already recorded)
const spoofChrome = args.includes("--spoof-chrome") ? (args.splice(args.indexOf("--spoof-chrome"), 1), true) : false;
const silence = resolve(".e2e-silence.wav");
if (!existsSync(silence)) { const n = 16000 * 30, b = Buffer.alloc(44 + n * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40); writeFileSync(silence, b); }
const port = 4317;
const clips = args.length ? args.map((a) => resolve(a)) : readdirSync("tests/fixtures/audio").filter((f) => f.endsWith(".wav")).map((f) => resolve("tests/fixtures/audio", f));

// expected order per clip prefix: item id -> total qty, plus required modifications
const EXPECT = {
  bg1: { items: { shopska: 2, beer: 3 }, removals: ["shopska:onion"] },
  bg2: { items: { classic_burger: 1, coke: 1 }, removals: ["classic_burger:onion"] },
  bg3: { items: { kebapche: 3, kyufte: 2, bean_soup: 1 } },
  en1: { items: { cheeseburger: 2, coke: 1 }, removals: ["cheeseburger:onion"] },
  en2: { items: { shopska: 1, kebapche: 3, beer: 2 } },
};

const exe = process.env.CHROME_PATH || [
  ...globSync((process.env.HOME || "") + "/.cache/ms-playwright/chromium-*/chrome-linux*/chrome"),
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((p) => existsSync(p));

const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--port", String(port), "--strictPort"], { stdio: "ignore", env: { ...process.env, BASE_PATH: base } });
await new Promise((r) => setTimeout(r, 2500));
const url = "http://localhost:" + port + base;
if (shots) mkdirSync(shots, { recursive: true });

let pass = 0;
const results = [];
for (const wav of clips) {
  const name = basename(wav, ".wav");
  const lang = name.startsWith("en") ? "en" : "bg";
  const ctx = await chromium.launchPersistentContext(resolve(process.env.E2E_PROFILE || ".e2e-profile"), {
    executablePath: exe,
    headless: true,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: shots ? 2 : 1,
    permissions: ["microphone"],
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-file-for-fake-audio-capture=" + (feed === "device" ? wav + "%noloop" : silence), "--enable-features=SharedArrayBuffer"],
  });
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  if (spoofChrome) await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgentData", { get: () => ({ brands: [{ brand: "Google Chrome", version: "160" }, { brand: "Chromium", version: "160" }], mobile: false }) });
  });
  if (feed === "inject") {
    await page.addInitScript((b64) => {
      const md = navigator.mediaDevices;
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = async (c) => {
        if (!c || !c.audio || !window.__e2eArmed) return orig(c);
        window.__e2eArmed = false;
        const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
        const ctx = new AudioContext();
        const buf = await ctx.decodeAudioData(bytes.buffer);
        const src = ctx.createBufferSource(); src.buffer = buf;
        const dest = ctx.createMediaStreamDestination(); src.connect(dest);
        src.start(ctx.currentTime + 0.25);
        return dest.stream;
      };
    }, readFileSync(wav).toString("base64"));
  }
  const logs = [];
  page.on("console", (m) => { const t = m.text(); if (/berta|error/i.test(t)) logs.push(m.type() + ": " + t); });
  page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
  await page.goto(url + (process.env.E2E_NOCOI ? "?nocoi=1" : ""));
  await page.evaluate(({ lang, engine, model }) => { localStorage.clear(); localStorage.setItem("berta.lang", lang); localStorage.setItem("berta.engine", engine); localStorage.setItem("berta.whisperModel", model); }, { lang, engine, model });
  await page.goto(url + (process.env.E2E_NOCOI ? "?nocoi=1" : "")); // reload with settings (service worker now controls the page)
  await page.waitForSelector("#mic");
  const isolated = await page.evaluate(() => crossOriginIsolated);
  const t0 = Date.now();
  // warm the model first so the timing below is the user-visible latency after speaking
  await page.evaluate(() => window.__bertaVoice.preload());
  const loadMs = Date.now() - t0;
  const t1 = Date.now();
  // record phase transitions in the page (independent of Playwright polling)
  await page.evaluate(() => { const t0 = performance.now(); window.__e2eT = {}; let last = ""; setInterval(() => { const p = window.__bertaVoice.state.phase; if (p !== last) { last = p; window.__e2eT[p + (window.__e2eT[p] != null ? "2" : "")] = Math.round(performance.now() - t0); } }, 20); });
  await page.evaluate(() => { window.__e2eArmed = true; });
  await page.click("#mic");
  let transcript = "", order = null, err = "";
  try {
    await page.waitForFunction(() => document.querySelectorAll("#log .msg.user:not(.interim)").length > 0 || document.querySelector("#mic-label .warn"), null, { timeout: 180000, polling: 250 });
    transcript = (await page.locator("#log .msg.user:not(.interim) .bubble").last().textContent().catch(() => "")) ?? "";
    err = (await page.locator("#mic-label .warn").textContent().catch(() => "")) ?? "";
    order = await page.evaluate(() => JSON.parse(localStorage.getItem("berta.order") || "null"));
  } catch (e) { err = String(e); }
  const T = await page.evaluate(() => window.__e2eT);
  const recMs = (T.transcribing ?? 0) - (T.listening ?? 0), asrMs = (T.idle2 ?? T.idle ?? 0) - (T.transcribing ?? 0);
  if (process.env.DUMP) {
    const a = await page.evaluate(() => { const x = window.__bertaVoice.lastAudio; return x ? { raw: Array.from(x.raw), trimmed: Array.from(x.trimmed) } : null; });
    if (a) for (const k of ["raw", "trimmed"]) { const b = Buffer.alloc(a[k].length * 2); a[k].forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2)); (await import("node:fs")).writeFileSync(process.env.DUMP + "/" + name + "." + k + ".pcm", b); }
  }
  const st = await page.evaluate(() => ({ lastMs: window.__bertaVoice.state.lastMs, device: window.__bertaVoice.state.device, engine: window.__bertaVoice.state.engine }));
  const lines = (order?.lines ?? []).map((l) => ({ id: l.itemId, qty: l.qty, variant: l.variant, size: l.size, removals: l.removals }));
  const exp = EXPECT[name.slice(0, 3)];
  let ok = !!lines.length;
  if (exp) {
    for (const [id, q] of Object.entries(exp.items)) if (lines.filter((l) => l.id === id).reduce((a, l) => a + l.qty, 0) !== q) ok = false;
    for (const r of exp.removals ?? []) { const [id, ing] = r.split(":"); if (!lines.some((l) => l.id === id && l.removals.includes(ing))) ok = false; }
  }
  if (ok) pass++;
  const summary = lines.map((l) => l.qty + "x " + l.id + (l.variant ? "(" + l.variant + ")" : "") + (l.size ? "[" + l.size + "]" : "") + (l.removals.length ? " -" + l.removals.join(",-") : "")).join("; ");
  console.log((ok ? "PASS" : "FAIL") + "  " + name.padEnd(16) + " engine=" + st.engine + "/" + st.device + " isolated=" + isolated + " model-load=" + loadMs + "ms recording=" + recMs + "ms (incl. auto-stop) end-of-speech→order=" + asrMs + "ms (whisper " + st.lastMs + "ms)");
  console.log("      heard: " + transcript.trim());
  console.log("      order: " + summary + (err ? "   ERROR: " + err : ""));
  for (const l of logs) console.log("      " + l);
  results.push({ name, ok, transcript, summary, ms: st.lastMs });
  if (shots) { await page.waitForTimeout(400); await page.screenshot({ path: shots + "/voice-" + name + ".png" }); }
  await ctx.close();
}
server.kill();
console.log("\n" + pass + "/" + clips.length + " clips produced the expected order");
process.exit(pass === clips.length ? 0 : 1);
