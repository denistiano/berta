/**
 * Microphone capture: getUserMedia -> AudioWorklet (ScriptProcessor fallback) -> Float32 PCM,
 * with live level metering and energy-based auto-stop. stop() returns 16 kHz mono audio.
 */
import { resampleTo16k, rms, SilenceDetector, type VadEvent, type VadOptions } from "./audio";

export type MicErrorCode = "mic-denied" | "no-mic" | "mic-busy" | "insecure" | "mic-unsupported" | "mic-error";

export class MicError extends Error {
  constructor(readonly code: MicErrorCode, message?: string) { super(message ?? code); }
}

const WORKLET = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(2048); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("berta-tap", Tap);
`;

export interface RecorderHandlers {
  onLevel?(level: number, speaking: boolean): void;
  onVad?(ev: VadEvent): void;
}

export class Recorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: AudioNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private chunks: Float32Array[] = [];
  private rate = 48000;
  vad: SilenceDetector | null = null;
  active = false;

  static async getStream(): Promise<MediaStream> {
    if (!window.isSecureContext) throw new MicError("insecure");
    if (!navigator.mediaDevices?.getUserMedia) throw new MicError("mic-unsupported");
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e: any) {
      const n = e?.name ?? "";
      if (n === "NotAllowedError" || n === "SecurityError" || n === "PermissionDeniedError") throw new MicError("mic-denied", e.message);
      if (n === "NotFoundError" || n === "DevicesNotFoundError" || n === "OverconstrainedError") throw new MicError("no-mic", e.message);
      if (n === "NotReadableError" || n === "TrackStartError" || n === "AbortError") throw new MicError("mic-busy", e.message);
      throw new MicError("mic-error", String(e?.message ?? e));
    }
  }

  async start(h: RecorderHandlers = {}, vadOpts?: VadOptions): Promise<void> {
    this.chunks = [];
    if (!window.isSecureContext) throw new MicError("insecure");
    // Build the audio graph (AudioContext + worklet module) WHILE the permission prompt / device
    // open is pending, so no speech is lost between getUserMedia resolving and the tap running.
    const AC: typeof AudioContext = (window as any).AudioContext || (window as any).webkitAudioContext;
    const ctx = new AC();
    this.ctx = ctx;
    this.rate = ctx.sampleRate;
    let workletReady: Promise<boolean> = Promise.resolve(false);
    if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      workletReady = ctx.audioWorklet.addModule(url).then(() => true, () => false).finally(() => URL.revokeObjectURL(url));
    }
    const [stream, useWorklet] = await Promise.all([
      Recorder.getStream().catch(async (e) => { await ctx.close().catch(() => {}); this.ctx = null; throw e; }),
      workletReady,
      ctx.state === "suspended" ? ctx.resume().catch(() => {}) : Promise.resolve(),
    ]);
    this.stream = stream;
    this.src = ctx.createMediaStreamSource(stream);
    this.vad = new SilenceDetector(vadOpts);
    this.active = true;
    const onFrame = (f: Float32Array) => {
      if (!this.active) return;
      this.chunks.push(f);
      const lvl = rms(f);
      const ev = this.vad!.push(lvl, (f.length / this.rate) * 1000);
      h.onLevel?.(lvl, this.vad!.speaking);
      if (ev !== "none") h.onVad?.(ev);
    };
    if (useWorklet) {
      const node = new AudioWorkletNode(ctx, "berta-tap");
      node.port.onmessage = (e) => onFrame(e.data as Float32Array);
      this.src.connect(node);
      // keep the graph pulled without playing anything back
      const mute = ctx.createGain(); mute.gain.value = 0; node.connect(mute).connect(ctx.destination);
      this.node = node;
    } else {
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = (e) => onFrame(new Float32Array(e.inputBuffer.getChannelData(0)));
      this.src.connect(sp); sp.connect(ctx.destination);
      this.node = sp;
    }
  }

  /** Stop and return 16 kHz mono PCM. */
  async stop(): Promise<Float32Array> {
    this.active = false;
    try { this.src?.disconnect(); this.node?.disconnect(); } catch { /* ignore */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    await this.ctx?.close().catch(() => {});
    this.stream = null; this.ctx = null; this.node = null; this.src = null;
    const n = this.chunks.reduce((a, c) => a + c.length, 0);
    const all = new Float32Array(n);
    let o = 0;
    for (const c of this.chunks) { all.set(c, o); o += c.length; }
    this.chunks = [];
    return resampleTo16k(all, this.rate);
  }
}
