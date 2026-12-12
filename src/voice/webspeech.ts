/** Browser Web Speech API (Google's cloud service in Chrome, Apple's in Safari, Microsoft's in Edge). */
export function webSpeechCtor(): any {
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/**
 * Whether the Web Speech API is likely to actually work here. Chromium forks (Chromium, Brave,
 * Opera, Vivaldi, …) expose the API but have no access to Google's speech servers, so it fails
 * with "network" / silent "no-speech". Firefox has no implementation.
 */
export function webSpeechLikelyWorks(): boolean {
  if (!webSpeechCtor()) return false;
  const nav = navigator as any;
  if (nav.brave) return false;
  const brands: string[] = (nav.userAgentData?.brands ?? []).map((b: any) => b.brand);
  if (brands.length) return brands.some((b) => /Google Chrome|Microsoft Edge/.test(b));
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return true;
  if (/OPR\/|Vivaldi|YaBrowser|SamsungBrowser|HeadlessChrome/.test(ua)) return false;
  if (/Safari\//.test(ua) && !/Chrome|Chromium/.test(ua)) return true;
  return /Chrome\//.test(ua) && !/Chromium\//.test(ua);
}

export interface WebSpeechHandlers {
  onStart?(): void;
  onInterim(text: string): void;
  onFinal(alternatives: string[]): void;
  onEnd(gotResult: boolean): void;
  onError(code: string): void;
}

/** Errors that mean "this engine cannot work here" (switch to Whisper) rather than a one-off. */
export const FATAL_WEBSPEECH = new Set(["network", "service-not-allowed", "language-not-supported", "phrases-not-supported", "unsupported", "bad-grammar"]);

export class WebSpeech {
  private rec: any = null;
  listening = false;

  start(lang: "bg-BG" | "en-US", h: WebSpeechHandlers) {
    const Ctor = webSpeechCtor();
    if (!Ctor) { h.onError("unsupported"); return; }
    const rec = new Ctor();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 4;
    // NOTE: we deliberately do NOT set rec.phrases (contextual biasing). Chrome only supports it
    // for on-device recognition and otherwise aborts every session with "phrases-not-supported",
    // which is what broke the mic in Berta v0.1.
    let got = false;
    rec.onstart = () => h.onStart?.();
    rec.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const alts: string[] = [];
          for (let k = 0; k < r.length; k++) if (r[k].transcript?.trim()) alts.push(r[k].transcript);
          if (alts.length) { got = true; h.onFinal(alts); }
        } else interim += r[0].transcript;
      }
      if (interim) h.onInterim(interim);
    };
    rec.onerror = (e: any) => h.onError(e.error ?? "error");
    rec.onend = () => { this.listening = false; this.rec = null; h.onEnd(got); };
    this.rec = rec;
    this.listening = true;
    try { rec.start(); } catch (err: any) { this.listening = false; this.rec = null; h.onError(String(err?.name === "InvalidStateError" ? "busy" : err?.message ?? err)); }
  }

  stop() { try { this.rec?.stop(); } catch { /* ignore */ } }
  abort() { try { this.rec?.abort(); } catch { /* ignore */ } }
}
