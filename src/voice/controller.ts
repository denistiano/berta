/**
 * Voice input orchestration: picks a speech engine, records, auto-stops on silence,
 * falls back from Web Speech to on-device Whisper (re-using the audio just recorded), and
 * reports a small UI state.
 */
import { Recorder, MicError } from "./recorder";
import { WebSpeech, webSpeechCtor, webSpeechLikelyWorks, FATAL_WEBSPEECH } from "./webspeech";
import { WhisperClient } from "./whisper";
import { WHISPER_MODELS, type WhisperModelId } from "./whisperModels";
import { trimSilence, TARGET_RATE } from "./audio";

export type EnginePref = "auto" | "webspeech" | "whisper";
export type Engine = "webspeech" | "whisper";
export type Phase = "idle" | "starting" | "listening" | "transcribing";

export type VoiceErrorCode =
  | "mic-denied" | "no-mic" | "mic-busy" | "insecure" | "mic-unsupported" | "mic-error"
  | "no-speech" | "not-understood" | "model-failed" | "engine-failed" | "unsupported";

export interface VoiceState {
  phase: Phase;
  engine: Engine;
  level: number;
  speaking: boolean;
  interim: string;
  /** model download / init progress, 0..1, or null when not loading */
  modelProgress: number | null;
  modelBytes: { loaded: number; total: number } | null;
  modelReady: boolean;
  device: string;
  error: { code: VoiceErrorCode; detail?: string } | null;
  notice: "fallback" | null;
  lastMs: number | null;
}

export interface VoiceSettings { engine: EnginePref; model: WhisperModelId }

export interface VoiceCallbacks {
  onState(s: VoiceState): void;
  /** recognised text alternatives, best first */
  onText(alternatives: string[], engine: Engine): void;
}

const LS_BROKEN = "berta.webspeechBroken";

export class VoiceController {
  readonly whisper = new WhisperClient();
  private recorder: Recorder | null = null;
  private ws: WebSpeech | null = null;
  private session = 0;
  settings: VoiceSettings;
  state: VoiceState;

  constructor(private cb: VoiceCallbacks, settings: Partial<VoiceSettings> = {}) {
    this.settings = { engine: "auto", model: "small", ...settings };
    this.state = { phase: "idle", engine: this.pickEngine(), level: 0, speaking: false, interim: "", modelProgress: null, modelBytes: null, modelReady: false, device: "", error: null, notice: null, lastMs: null };
    this.whisper.onProgress = (p) => {
      this.set({ modelBytes: { loaded: p.loaded, total: p.total }, modelProgress: p.total ? Math.min(0.99, p.loaded / p.total) : 0 });
    };
    this.whisper.onReady = () => this.set({ modelProgress: null, modelReady: true, device: this.whisper.device });
  }

  /** Which engine will be used right now. */
  pickEngine(): Engine {
    const pref = this.settings.engine;
    if (pref === "whisper") return "whisper";
    if (pref === "webspeech") return webSpeechCtor() ? "webspeech" : "whisper";
    if (localStorage.getItem(LS_BROKEN) === "1") return "whisper";
    return webSpeechLikelyWorks() ? "webspeech" : "whisper";
  }

  static webSpeechAvailable() { return !!webSpeechCtor(); }

  configure(s: Partial<VoiceSettings>) {
    const modelChanged = s.model && s.model !== this.settings.model;
    this.settings = { ...this.settings, ...s };
    if (s.engine) localStorage.removeItem(LS_BROKEN);
    this.set({ engine: this.pickEngine(), error: null, notice: null, modelReady: modelChanged ? false : this.state.modelReady });
    if (modelChanged && (this.whisper.ready || this.whisper.loading)) this.preload();
  }

  private set(p: Partial<VoiceState>) { this.state = { ...this.state, ...p }; this.cb.onState(this.state); }

  /** Start downloading/initialising Whisper in the background. */
  preload() {
    if (this.whisper.ready && this.whisper.model === this.settings.model) return Promise.resolve();
    this.set({ modelProgress: this.state.modelProgress ?? 0, modelReady: false });
    return this.whisper.load(this.settings.model).catch((e) => {
      this.set({ modelProgress: null, error: { code: "model-failed", detail: String(e?.message ?? e) } });
      throw e;
    });
  }

  get busy() { return this.state.phase !== "idle"; }

  toggle(lang: "bg" | "en") {
    if (this.state.phase === "listening") return this.stop();
    if (this.state.phase === "transcribing" || this.state.phase === "starting") return;
    return this.start(lang);
  }

  async start(lang: "bg" | "en") {
    const sid = ++this.session;
    this.lastLang = lang;
    this.ws = null;
    const engine = this.pickEngine();
    this.set({ phase: "starting", engine, error: null, notice: null, interim: "", level: 0, speaking: false });
    if (engine === "whisper") {
      // fetch/initialise the model while the user is speaking
      if (!(this.whisper.ready && this.whisper.model === this.settings.model)) this.preload().catch(() => {});
      await this.startRecorder(sid, lang, true);
    } else {
      await this.startWebSpeech(sid, lang);
    }
  }

  private async startRecorder(sid: number, lang: "bg" | "en", primary: boolean): Promise<boolean> {
    const rec = new Recorder();
    this.recorder = rec;
    try {
      await rec.start({
        onLevel: (level, speaking) => { if (sid === this.session) this.set({ level, speaking }); },
        onVad: (ev) => {
          if (sid !== this.session || !primary) return;
          if (ev === "auto-stop" || ev === "max-length") this.stop();
          else if (ev === "no-speech") { this.session++; this.recorder?.stop(); this.recorder = null; this.set({ phase: "idle", level: 0, error: { code: "no-speech" } }); }
        },
      });
      // only now are we really capturing audio: tell the user to speak
      if (sid === this.session && primary) this.set({ phase: "listening" });
      return true;
    } catch (e) {
      this.recorder = null;
      if (primary) this.set({ phase: "idle", error: { code: e instanceof MicError ? e.code : "mic-error", detail: String((e as Error)?.message ?? e) } });
      return false;
    }
  }

  private async startWebSpeech(sid: number, lang: "bg" | "en") {
    // record in parallel: drives the level meter and lets us retry with Whisper if Google fails
    const recOk = await this.startRecorder(sid, lang, false);
    if (sid !== this.session) return;
    let finished = false;
    const ws = new WebSpeech();
    this.ws = ws;
    const fallback = async (reason: string) => {
      if (finished) return; finished = true;
      ws.abort(); this.ws = null;
      const audio = recOk && this.recorder ? await this.recorder.stop() : null;
      this.recorder = null;
      if (this.settings.engine === "auto") localStorage.setItem(LS_BROKEN, "1");
      this.set({ engine: "whisper", notice: "fallback" });
      console.warn("[berta] Web Speech failed (" + reason + "), using on-device Whisper");
      if (audio && this.heard(audio)) await this.transcribeWhisper(sid, audio, lang);
      else if (this.settings.engine === "auto") { this.set({ phase: "idle" }); this.start(lang); }
      else this.set({ phase: "idle", error: { code: "engine-failed", detail: reason } });
    };
    ws.start(lang === "bg" ? "bg-BG" : "en-US", {
      onStart: () => { if (sid === this.session && !finished) this.set({ phase: "listening" }); },
      onInterim: (t) => { if (sid === this.session) this.set({ interim: t }); },
      onFinal: (alts) => {
        if (finished || sid !== this.session) return;
        finished = true;
        this.recorder?.stop(); this.recorder = null;
        this.set({ phase: "idle", interim: "", level: 0 });
        this.cb.onText(alts, "webspeech");
      },
      onError: (code) => {
        if (finished || sid !== this.session) return;
        if (code === "aborted") return;
        if (code === "not-allowed") { finished = true; this.recorder?.stop(); this.recorder = null; this.set({ phase: "idle", level: 0, error: { code: "mic-denied" } }); return; }
        if (code === "audio-capture") { finished = true; this.recorder?.stop(); this.recorder = null; this.set({ phase: "idle", level: 0, error: { code: "no-mic" } }); return; }
        if (FATAL_WEBSPEECH.has(code) && this.settings.engine === "auto") { fallback(code); return; }
        if (code === "no-speech") {
          // Chromium forks without Google's service report "no-speech" even when you talk.
          if (this.recorder?.vad?.heardSpeech && this.settings.engine === "auto") { fallback("no-speech while audio had speech"); return; }
          finished = true; this.recorder?.stop(); this.recorder = null; this.set({ phase: "idle", level: 0, error: { code: "no-speech" } }); return;
        }
        finished = true; this.recorder?.stop(); this.recorder = null;
        this.set({ phase: "idle", level: 0, error: { code: "engine-failed", detail: code } });
      },
      onEnd: (got) => {
        if (finished || sid !== this.session) return;
        if (!got && this.recorder?.vad?.heardSpeech && this.settings.engine === "auto") { fallback("ended without result"); return; }
        finished = true; this.recorder?.stop(); this.recorder = null;
        this.set({ phase: "idle", interim: "", level: 0, error: got ? null : { code: "no-speech" } });
      },
    });
  }

  private heard(a: Float32Array) {
    let peak = 0;
    for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > peak) peak = v; }
    return a.length > TARGET_RATE * 0.3 && peak > 0.02;
  }

  async stop() {
    if (this.state.phase !== "listening") return;
    if (this.ws) { this.ws.stop(); this.ws = null; return; } // Web Speech ends via onEnd/onFinal
    const rec = this.recorder; this.recorder = null;
    if (!rec) { this.set({ phase: "idle" }); return; }
    const sid = this.session;
    const audio = await rec.stop();
    if (!this.heard(audio)) { this.set({ phase: "idle", level: 0, error: { code: "no-speech" } }); return; }
    await this.transcribeWhisper(sid, audio, this.lastLang);
  }

  private lastLang: "bg" | "en" = "bg";
  /** last captured utterance (16 kHz) for debugging */
  lastAudio: { raw: Float32Array; trimmed: Float32Array } | null = null;
  setLang(l: "bg" | "en") { this.lastLang = l; }

  /** Transcribe already-captured 16 kHz audio (also used by tests / file upload). */
  async transcribeWhisper(sid: number, audio: Float32Array, lang: "bg" | "en") {
    this.set({ phase: "transcribing", level: 0, speaking: false, interim: "" });
    try {
      await this.preload();
      const clip = trimSilence(audio);
      this.lastAudio = { raw: audio.slice(), trimmed: clip.slice() };
      const { text, ms } = await this.whisper.transcribe(clip, lang);
      if (sid !== this.session) return;
      this.set({ phase: "idle", lastMs: ms });
      this.cb.onText([text], "whisper");
    } catch (e: any) {
      this.set({ phase: "idle", error: { code: "model-failed", detail: String(e?.message ?? e) } });
    }
  }

  modelInfo() { return WHISPER_MODELS[this.settings.model]; }
}
