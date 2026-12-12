// Screenshot of the voice settings panel and the first-use model download progress (uses a throttled/blocked HF hub).
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, globSync } from "node:fs";
const out = process.env.OUT_DIR || "docs/screens";
mkdirSync(out, { recursive: true });
const exe = process.env.CHROME_PATH || [...globSync((process.env.HOME || "") + "/.cache/ms-playwright/chromium-*/chrome-linux*/chrome"), "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p));
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--port", "4318", "--strictPort"], { stdio: "ignore", env: { ...process.env, BASE_PATH: "/berta/" } });
await new Promise((r) => setTimeout(r, 4500));
const b = await chromium.launch({ executablePath: exe, args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, permissions: ["microphone"] });
const p = await ctx.newPage();
await p.addInitScript(() => { localStorage.setItem("berta.lang", "bg"); localStorage.setItem("berta.engine", "whisper"); });
// simulate a slow model download so the progress bar is visible
await p.route("**/huggingface.co/**", async (route) => { await new Promise((r) => setTimeout(r, 60000)); route.abort(); });
await p.goto("http://localhost:4318/berta/");
await p.waitForSelector("#mic");
await p.click('[data-action="settings"]');
await p.click("#mic");
await p.waitForTimeout(1500);
await p.screenshot({ path: out + "/voice-settings-listening.png" });
await b.close(); server.kill();
console.log("saved", out + "/voice-settings-listening.png");
