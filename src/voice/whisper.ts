/** Main-thread client for the Whisper worker. */
import type { WorkerIn, WorkerOut } from "./whisper.worker";
import { WHISPER_MODELS, type WhisperModelId } from "./whisperModels";

export interface LoadProgress { loaded: number; total: number; file: string }

export class WhisperClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve(t: { text: string; ms: number }): void; reject(e: Error): void }>();
  private loadWaiters: { resolve(): void; reject(e: Error): void }[] = [];
  model: WhisperModelId | null = null;
  requested: WhisperModelId | null = null;
  device = "";
  ready = false;
  loading = false;
  onProgress: (p: LoadProgress) => void = () => {};
  onReady: () => void = () => {};

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL("./whisper.worker.ts", import.meta.url), { type: "module", name: "berta-whisper" });
    w.onmessage = (e: MessageEvent<WorkerOut>) => this.onMessage(e.data);
    w.onerror = (e) => this.fail(new Error(e.message || "worker crashed"));
    this.worker = w;
    return w;
  }

  private fail(err: Error) {
    this.loading = false; this.ready = false;
    for (const w of this.loadWaiters) w.reject(err);
    this.loadWaiters = [];
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.worker?.terminate(); this.worker = null; this.model = null;
  }

  private onMessage(m: WorkerOut) {
    if (m.type === "progress") this.onProgress({ loaded: m.loaded, total: m.total, file: m.file });
    else if (m.type === "ready") {
      this.ready = true; this.loading = false; this.model = m.model; this.device = m.device;
      console.info("[berta] whisper " + m.model + " ready on " + m.device + " (threads " + m.threads + "): load " + m.ms + " ms, warm-up " + m.warmMs + " ms");
      for (const w of this.loadWaiters) w.resolve();
      this.loadWaiters = [];
      this.onReady();
    } else if (m.type === "result") {
      this.pending.get(m.id)?.resolve({ text: m.text, ms: m.ms });
      this.pending.delete(m.id);
    } else if (m.type === "error") {
      if (m.id != null && this.pending.has(m.id)) { this.pending.get(m.id)!.reject(new Error(m.message)); this.pending.delete(m.id); }
      else this.fail(new Error(m.message));
    }
  }

  /** Download (first time) and initialise the model. Resolves when ready. */
  load(model: WhisperModelId, device: "auto" | "webgpu" | "wasm" = "auto"): Promise<void> {
    if (this.ready && this.model === model) return Promise.resolve();
    if (this.loading && this.requested === model) return new Promise((resolve, reject) => this.loadWaiters.push({ resolve, reject }));
    if (this.ready || this.loading) this.fail(new Error("switching model"));
    this.requested = model; this.loading = true; this.ready = false;
    const w = this.ensureWorker();
    const p = new Promise<void>((resolve, reject) => this.loadWaiters.push({ resolve, reject }));
    w.postMessage({ type: "load", model, device } satisfies WorkerIn);
    return p;
  }

  async transcribe(audio: Float32Array, lang: "bg" | "en"): Promise<{ text: string; ms: number }> {
    if (!this.ready) await this.load(this.requested ?? "small");
    const id = this.nextId++;
    const w = this.ensureWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ type: "transcribe", id, audio, lang } satisfies WorkerIn, [audio.buffer]);
    });
  }

  /** Is the model already in the browser cache (no download needed)? */
  static async isCached(model: WhisperModelId): Promise<boolean> {
    try {
      if (!("caches" in self)) return false;
      const c = await caches.open("transformers-cache");
      const keys = await c.keys();
      const repo = WHISPER_MODELS[model].repo;
      return keys.some((k) => k.url.includes(repo) && /encoder_model/.test(k.url));
    } catch { return false; }
  }
}
