/// <reference lib="webworker" />
/**
 * Whisper speech-to-text in a Web Worker (transformers.js + ONNX Runtime Web).
 * WebGPU when the browser exposes a usable adapter, otherwise multi-threaded WASM on the CPU.
 * Model files are downloaded once from the Hugging Face hub and kept in the Cache API.
 */
import { pipeline, env, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import { WHISPER_MODELS, type WhisperModelId } from "./whisperModels";

export type WorkerIn =
  | { type: "load"; model: WhisperModelId; device?: "auto" | "webgpu" | "wasm" }
  | { type: "transcribe"; id: number; audio: Float32Array; lang: "bg" | "en" };

export type WorkerOut =
  | { type: "progress"; file: string; loaded: number; total: number; status: string }
  | { type: "ready"; model: WhisperModelId; device: string; ms: number; warmMs: number; threads: number }
  | { type: "result"; id: number; text: string; ms: number }
  | { type: "error"; id?: number; message: string };

env.allowLocalModels = false;
env.useBrowserCache = true;
// ONNX Runtime uses up to 4 WASM threads when the page is cross-origin isolated (see public/coi-sw.js);
// more threads measured no faster for Whisper on an 8-core CPU.

let asr: AutomaticSpeechRecognitionPipeline | null = null;
let loaded: WhisperModelId | null = null;
let loading: Promise<void> | null = null;
let device = "wasm";

const post = (m: WorkerOut) => (self as unknown as Worker).postMessage(m);

async function pickDevice(pref: "auto" | "webgpu" | "wasm"): Promise<"webgpu" | "wasm"> {
  if (pref === "wasm") return "wasm";
  try {
    const gpu = (navigator as any).gpu;
    if (!gpu) return "wasm";
    const adapter = await gpu.requestAdapter();
    if (!adapter) return "wasm";
    // software adapters (SwiftShader / llvmpipe) are slower than WASM
    const info = adapter.info ?? {};
    if (/swiftshader|llvmpipe|software/i.test(String(info.vendor) + " " + String(info.architecture) + " " + String(info.description)) || adapter.isFallbackAdapter) return "wasm";
    return "webgpu";
  } catch { return "wasm"; }
}

async function load(model: WhisperModelId, pref: "auto" | "webgpu" | "wasm") {
  if (loaded === model && asr) return;
  const def = WHISPER_MODELS[model];
  const t0 = performance.now();
  if (asr) { try { await (asr as any).dispose?.(); } catch { /* ignore */ } asr = null; loaded = null; }
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: any) => {
    if (p.status === "progress" || p.status === "done" || p.status === "initiate") {
      const f = files.get(p.file) ?? { loaded: 0, total: 0 };
      if (p.total) f.total = p.total;
      if (p.loaded != null) f.loaded = p.loaded;
      if (p.status === "done" && f.total) f.loaded = f.total;
      files.set(p.file, f);
      let loaded = 0, total = 0;
      for (const v of files.values()) { loaded += v.loaded; total += v.total; }
      post({ type: "progress", file: p.file, loaded, total, status: p.status });
    }
  };
  device = await pickDevice(pref);
  const make = (dev: string) => pipeline("automatic-speech-recognition", def.repo, { dtype: def.dtype as any, device: dev as any, progress_callback }) as Promise<AutomaticSpeechRecognitionPipeline>;
  try { asr = await make(device); }
  catch (e) {
    if (device === "webgpu") { device = "wasm"; asr = await make("wasm"); }
    else throw e;
  }
  const t1 = performance.now();
  // warm-up: the first inference compiles kernels; do it on silence so the user's first utterance is fast
  try { await asr(new Float32Array(16000), { language: "bulgarian", task: "transcribe", max_new_tokens: 4 } as any); } catch { /* ignore */ }
  loaded = model;
  post({ type: "ready", model, device, ms: Math.round(t1 - t0), warmMs: Math.round(performance.now() - t1), threads: Number((env.backends.onnx as any)?.wasm?.numThreads ?? 0) });
}

self.onmessage = async (ev: MessageEvent<WorkerIn>) => {
  const m = ev.data;
  try {
    if (m.type === "load") {
      loading = load(m.model, m.device ?? "auto");
      await loading;
    } else if (m.type === "transcribe") {
      if (loading) await loading;
      if (!asr) throw new Error("model not loaded");
      const t0 = performance.now();
      const out: any = await asr(m.audio, {
        language: m.lang === "bg" ? "bulgarian" : "english",
        task: "transcribe",
        chunk_length_s: m.audio.length > 16000 * 29 ? 30 : undefined,
        stride_length_s: m.audio.length > 16000 * 29 ? 5 : undefined,
        // greedy decoding; Whisper's own repetition guard
        no_repeat_ngram_size: 4,
      } as any);
      const text = (Array.isArray(out) ? out.map((o: any) => o.text).join(" ") : out.text) as string;
      post({ type: "result", id: m.id, text: text.trim(), ms: Math.round(performance.now() - t0) });
    }
  } catch (e: any) {
    loading = null;
    post({ type: "error", id: (m as any).id, message: String(e?.message ?? e) });
  }
};
