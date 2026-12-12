/**
 * Voice pipeline tests that run in CI without a browser or model download:
 * resampling, voice-activity / auto-stop state machine, silence trimming, the menu-aware ASR
 * clean-up, and real Whisper transcripts (captured by scripts/voice-e2e.mjs) → parser → order.
 */
import { describe, it, expect } from "vitest";
import menuJson from "../menu/menu.json";
import modelJson from "../model/nlu.json";
import { resampleTo16k, SilenceDetector, trimSilence, rms, toMono } from "../src/voice/audio";
import { AsrFixer, isHallucination } from "../src/voice/asrFix";
import { createBerta, say, type Menu } from "../src/nlu/index";
import type { ModelFile } from "../src/nlu/model";
import { CASES } from "./cases";

const menu = menuJson as unknown as Menu;
const berta = createBerta(menu, modelJson as unknown as ModelFile);
const fixer = new AsrFixer(menu);

const sine = (freq: number, rate: number, secs: number, amp = 0.5) => Float32Array.from({ length: Math.round(rate * secs) }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate));
/** dominant frequency by zero crossings */
const zcFreq = (a: Float32Array, rate: number) => { let z = 0; for (let i = 1; i < a.length; i++) if ((a[i - 1] < 0) !== (a[i] < 0)) z++; return (z / 2) * (rate / a.length); };

describe("resampleTo16k", () => {
  it("keeps duration and pitch when downsampling 48k and 44.1k", () => {
    for (const rate of [48000, 44100, 22050]) {
      const out = resampleTo16k(sine(440, rate, 1), rate);
      expect(Math.abs(out.length - 16000)).toBeLessThanOrEqual(1);
      expect(zcFreq(out, 16000)).toBeGreaterThan(430);
      expect(zcFreq(out, 16000)).toBeLessThan(450);
      expect(rms(out.subarray(200, -200))).toBeGreaterThan(0.33); // ~0.354 for a 0.5 sine
    }
  });
  it("suppresses content above the new Nyquist (anti-aliasing)", () => {
    const out = resampleTo16k(sine(12000, 48000, 1), 48000);
    expect(rms(out.subarray(200, -200))).toBeLessThan(0.02);
  });
  it("passes 16k through and upsamples 8k", () => {
    const a = sine(300, 16000, 0.5);
    expect(resampleTo16k(a, 16000)).toEqual(a);
    expect(resampleTo16k(sine(300, 8000, 0.5), 8000).length).toBe(8000);
  });
  it("mixes stereo to mono", () => {
    expect(Array.from(toMono([Float32Array.from([1, 0]), Float32Array.from([0, 1])]))).toEqual([0.5, 0.5]);
  });
});

describe("SilenceDetector (auto-stop)", () => {
  const run = (levels: [number, number][], opts = {}) => {
    const d = new SilenceDetector(opts); const evs: string[] = [];
    for (const [lvl, ms] of levels) for (let t = 0; t < ms; t += 20) { const e = d.push(lvl, 20); if (e !== "none") evs.push(e); }
    return evs;
  };
  it("detects speech then auto-stops after trailing silence", () => {
    expect(run([[0.002, 500], [0.1, 1500], [0.002, 2000]])).toEqual(["speech-start", "auto-stop"]);
  });
  it("does not stop on short pauses between words", () => {
    expect(run([[0.002, 300], [0.1, 800], [0.002, 700], [0.1, 800], [0.002, 400]])).toEqual(["speech-start"]);
  });
  it("gives up when nobody speaks", () => {
    expect(run([[0.002, 8000]])).toEqual(["no-speech"]);
  });
  it("ignores clicks shorter than the minimum speech time", () => {
    expect(run([[0.002, 500], [0.2, 60], [0.002, 7000]])).toEqual(["no-speech"]);
  });
  it("adapts to steady background noise", () => {
    expect(run([[0.02, 3000], [0.2, 1000], [0.02, 2000]])).toEqual(["speech-start", "auto-stop"]);
  });
  it("caps very long utterances", () => {
    expect(run([[0.1, 30000]], { maxMs: 5000 })).toEqual(["speech-start", "max-length"]);
  });
});

describe("trimSilence", () => {
  it("cuts long leading/trailing silence but keeps padding", () => {
    const a = new Float32Array(16000 * 4);
    a.set(sine(200, 16000, 1, 0.3), 16000 * 2);
    const t = trimSilence(a);
    expect(t.length).toBeGreaterThan(16000);
    expect(t.length).toBeLessThan(16000 * 1.7);
  });
});

describe("ASR clean-up", () => {
  it("leaves every hand-written parser case unchanged (no false corrections)", () => {
    const changed = CASES.flatMap((c) => c.turns).filter((t) => fixer.fix(t) !== t.trim().split(/\s+/).join(" "));
    expect(changed).toEqual([]);
  });
  it.each([
    ["три бири за горка", "три бири загорка"],
    ["една бобчорба", "една боб чорба"],
    ["една боб чурба", "една боб чорба"],
    ["салата в место картофи", "салата вместо картофи"],
    ["голяма кула", "голяма кола"],
    ["бургер без лук са салата", "бургер без лук със салата"],
    ["3 Kebabs and 2 beers", "3 Kebapche and 2 beers"],
  ])("%s → %s", (a, b) => expect(fixer.fix(a)).toBe(b));
  it("drops Whisper's silence hallucinations", () => {
    for (const h of ["Продължение следва...", "Субтитры сделал DimaTorzok", "Thank you.", " ", "..."]) expect(isHallucination(h)).toBe(true);
    expect(isHallucination("Две бири")).toBe(false);
  });
});

/** Raw Whisper output recorded by scripts/voice-e2e.mjs (small = default model, turbo = large-v3-turbo). */
const WHISPER_OUTPUTS: { model: string; text: string; expect: [string, number, string?][] }[] = [
  { model: "small", text: "Искам 2 шопски салати, едната без лук и 3 бири за горка.", expect: [["shopska", 2, "onion"], ["beer", 3]] },
  { model: "small", text: "Искам две шопски селати, едната без лук и три бири за горка.", expect: [["shopska", 2, "onion"], ["beer", 3]] },
  { model: "small", text: "Един классически бургер без лук, с салата в место картофи и голяма кула.", expect: [["classic_burger", 1, "onion"], ["coke", 1]] },
  { model: "small", text: "Един классический бургер без лук са салата в месту картофи и голяма кола.", expect: [["classic_burger", 1, "onion"], ["coke", 1]] },
  { model: "small", text: "Три кебабчета, две кюфтета и една бобчурба, моля.", expect: [["kebapche", 3], ["kyufte", 2], ["bean_soup", 1]] },
  { model: "small", text: "2 cheeseburgers, 1 without onions, and a large Coke.", expect: [["cheeseburger", 2, "onion"], ["coke", 1]] },
  { model: "small", text: "A Shopska Salad, 3 Kebabs and 2 beers please.", expect: [["shopska", 1], ["kebapche", 3], ["beer", 2]] },
  { model: "turbo", text: "Един класически бургер без лук, с салата вместо картофи и голяма кола.", expect: [["classic_burger", 1, "onion"], ["coke", 1]] },
  { model: "turbo", text: "Три кебабчета, две кюфтета и една боб чурба, моля.", expect: [["kebapche", 3], ["kyufte", 2], ["bean_soup", 1]] },
  { model: "turbo", text: "A Shopska salad, three kebap and two beers, please.", expect: [["shopska", 1], ["kebapche", 3], ["beer", 2]] },
];

describe("Whisper transcripts → order", () => {
  it.each(WHISPER_OUTPUTS.map((w) => [w.model + ": " + w.text, w] as const))("%s", (_, w) => {
    const s = berta.session();
    say(berta, s, fixer.fix(w.text));
    for (const [id, qty, removed] of w.expect) {
      const lines = s.order.lines.filter((l) => l.itemId === id);
      expect(lines.reduce((a, l) => a + l.qty, 0), id).toBe(qty);
      if (removed) expect(lines.some((l) => l.removals.includes(removed)), id + " without " + removed).toBe(true);
    }
    expect(s.order.lines.length).toBeGreaterThan(0);
  });
});
