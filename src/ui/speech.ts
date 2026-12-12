/** Thin wrapper around the Web Speech API (Chrome/Edge/Safari). */
type AnyRec = any;

export function speechSupported(): boolean {
  const w = window as any;
  return !!(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export interface MicHandlers {
  onInterim(text: string): void;
  onFinal(alternatives: string[]): void;
  onEnd(): void;
  onError(code: string): void;
}

export class Mic {
  private rec: AnyRec | null = null;
  listening = false;

  start(lang: "bg-BG" | "en-US", phrases: string[], h: MicHandlers) {
    const w = window as any;
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) { h.onError("unsupported"); return; }
    const rec: AnyRec = new Ctor();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 4;
    // Contextual biasing with menu phrases where the browser supports it (Chrome 2025+).
    try {
      const P = w.SpeechRecognitionPhrase;
      if (P && "phrases" in rec) rec.phrases = phrases.slice(0, 400).map((p) => new P(p, 5.0));
    } catch { /* optional */ }
    rec.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const alts: string[] = [];
          for (let k = 0; k < r.length; k++) alts.push(r[k].transcript);
          h.onFinal(alts);
        } else interim += r[0].transcript;
      }
      if (interim) h.onInterim(interim);
    };
    rec.onerror = (e: any) => h.onError(e.error ?? "error");
    rec.onend = () => { this.listening = false; this.rec = null; h.onEnd(); };
    this.rec = rec;
    this.listening = true;
    try { rec.start(); } catch (err) { this.listening = false; h.onError(String(err)); }
  }

  stop() { try { this.rec?.stop(); } catch { /* ignore */ } }
}
