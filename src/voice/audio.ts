/**
 * Pure audio helpers used by the in-browser recorder (no DOM, unit-tested in Node).
 *  - resampleTo16k: anti-aliased downsampling to Whisper's 16 kHz mono
 *  - SilenceDetector: energy-based voice activity / auto-stop state machine
 */

export const TARGET_RATE = 16000;

/** Mix an array of channels down to mono. */
export function toMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const n = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] / channels.length;
  return out;
}

/**
 * Resample to 16 kHz. Downsampling uses a windowed-sinc low-pass (Blackman, cutoff at
 * the new Nyquist) so that 44.1/48 kHz mic audio does not alias into the speech band.
 */
export function resampleTo16k(input: Float32Array, fromRate: number, toRate = TARGET_RATE): Float32Array {
  if (!input.length) return new Float32Array(0);
  if (fromRate === toRate) return input.slice();
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(outLen);
  if (ratio < 1) {
    // upsampling: linear interpolation is fine for speech
    for (let i = 0; i < outLen; i++) {
      const x = i * ratio, i0 = Math.floor(x), f = x - i0;
      const a = input[i0] ?? 0, b = input[Math.min(i0 + 1, input.length - 1)] ?? a;
      out[i] = a + (b - a) * f;
    }
    return out;
  }
  const cutoff = 0.5 / ratio * 0.95; // normalized to the source rate
  const half = Math.ceil(8 * ratio); // taps on each side
  const taps = new Float32Array(2 * half + 1);
  let sum = 0;
  for (let k = -half; k <= half; k++) {
    const x = 2 * cutoff * k;
    const sinc = k === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.42 + 0.5 * Math.cos((Math.PI * k) / half) + 0.08 * Math.cos((2 * Math.PI * k) / half);
    taps[k + half] = 2 * cutoff * sinc * w;
    sum += taps[k + half];
  }
  for (let k = 0; k < taps.length; k++) taps[k] /= sum;
  for (let i = 0; i < outLen; i++) {
    const center = Math.round(i * ratio);
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const j = center + k;
      if (j >= 0 && j < input.length) acc += input[j] * taps[k + half];
    }
    out[i] = acc;
  }
  return out;
}

export function rms(frame: Float32Array): number {
  let s = 0;
  for (let i = 0; i < frame.length; i++) s += frame[i] * frame[i];
  return Math.sqrt(s / Math.max(1, frame.length));
}

export type VadEvent = "none" | "speech-start" | "auto-stop" | "no-speech" | "max-length";

export interface VadOptions {
  /** silence after speech that ends the utterance (ms) */
  endSilenceMs?: number;
  /** give up if nobody speaks for this long (ms) */
  noSpeechMs?: number;
  /** hard cap on one utterance (ms) — Whisper handles 30 s windows */
  maxMs?: number;
  /** minimum voiced time before we consider it speech (ms) */
  minSpeechMs?: number;
}

/**
 * Energy-based voice activity detector with an adaptive noise floor.
 * Feed it per-frame RMS values with the frame duration; it reports when speech starts and
 * when the utterance should be auto-stopped.
 */
export class SilenceDetector {
  readonly opts: Required<VadOptions>;
  private t = 0;
  private noise = 0.003;
  private voicedMs = 0;
  private silenceMs = 0;
  speaking = false;
  heardSpeech = false;
  done = false;
  peak = 0;

  constructor(opts: VadOptions = {}) {
    this.opts = { endSilenceMs: 1300, noSpeechMs: 7000, maxMs: 28000, minSpeechMs: 180, ...opts };
  }

  /** Threshold above the adaptive noise floor. */
  get threshold(): number { return Math.max(0.012, this.noise * 3.2); }

  private calib: number[] = [];

  push(level: number, frameMs: number): VadEvent {
    if (this.done) return "none";
    this.t += frameMs;
    this.peak = Math.max(this.peak, level);
    // calibrate the noise floor on the first ~300 ms (people start talking after the "listening" cue)
    if (this.t <= 300) {
      this.calib.push(level);
      const sorted = [...this.calib].sort((x, y) => x - y);
      this.noise = Math.min(0.02, Math.max(0.001, sorted[Math.floor(sorted.length / 2)]));
      return "none";
    }
    const voiced = level > this.threshold;
    // noise floor: follows quiet frames (fast down, slow up) and drifts up very slowly during
    // "voiced" frames, so a noise source that starts later (a fan, a crowd) is eventually absorbed
    if (!voiced) this.noise = level < this.noise ? this.noise * 0.9 + level * 0.1 : this.noise * 0.995 + level * 0.005;
    else this.noise = this.noise * 0.9995 + level * 0.0005;
    let ev: VadEvent = "none";
    if (voiced) {
      this.voicedMs += frameMs; this.silenceMs = 0;
      if (!this.heardSpeech && this.voicedMs >= this.opts.minSpeechMs) { this.heardSpeech = true; ev = "speech-start"; }
      this.speaking = true;
    } else {
      this.silenceMs += frameMs;
      if (this.silenceMs > 250) { this.speaking = false; if (!this.heardSpeech) this.voicedMs = 0; }
    }
    if (this.heardSpeech && this.silenceMs >= this.opts.endSilenceMs) { this.done = true; return "auto-stop"; }
    if (!this.heardSpeech && this.t >= this.opts.noSpeechMs) { this.done = true; return "no-speech"; }
    if (this.t >= this.opts.maxMs) { this.done = true; return "max-length"; }
    return ev;
  }
}

/** Trim leading/trailing near-silence (keeps a little padding) to speed up transcription. */
export function trimSilence(a: Float32Array, rate = TARGET_RATE, padMs = 250): Float32Array {
  const frame = Math.round(rate * 0.02);
  const levels: number[] = [];
  for (let i = 0; i < a.length; i += frame) levels.push(rms(a.subarray(i, i + frame)));
  if (!levels.length) return a;
  const sorted = [...levels].sort((x, y) => x - y);
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const thr = Math.max(0.01, floor * 3);
  let s = levels.findIndex((l) => l > thr);
  if (s < 0) return a;
  let e = levels.length - 1;
  while (e > s && levels[e] <= thr) e--;
  const pad = Math.round((rate * padMs) / 1000);
  return a.slice(Math.max(0, s * frame - pad), Math.min(a.length, (e + 1) * frame + pad));
}
