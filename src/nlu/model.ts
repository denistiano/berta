/** Linear models with hashed features: a multinomial logistic regression and a BIO tagger decoded with Viterbi. */

export class LinearModel {
  constructor(readonly D: number, readonly labels: string[], readonly W: Float32Array, readonly b: Float32Array) {}
  static zeros(D: number, labels: string[]) { return new LinearModel(D, labels, new Float32Array(D * labels.length), new Float32Array(labels.length)); }

  logits(feats: number[]): Float64Array {
    const L = this.labels.length, z = new Float64Array(L);
    for (let c = 0; c < L; c++) z[c] = this.b[c];
    for (const f of feats) { const off = f * L; for (let c = 0; c < L; c++) z[c] += this.W[off + c]; }
    return z;
  }
  probs(feats: number[]): Float64Array { return softmax(this.logits(feats)); }
  predict(feats: number[]): { label: string; p: number; probs: Float64Array } {
    const p = this.probs(feats);
    let k = 0;
    for (let c = 1; c < p.length; c++) if (p[c] > p[k]) k = c;
    return { label: this.labels[k], p: p[k], probs: p };
  }
}

export function softmax(z: Float64Array): Float64Array {
  let m = -Infinity;
  for (const v of z) if (v > m) m = v;
  let s = 0;
  const out = new Float64Array(z.length);
  for (let i = 0; i < z.length; i++) { out[i] = Math.exp(z[i] - m); s += out[i]; }
  for (let i = 0; i < z.length; i++) out[i] /= s;
  return out;
}

export class Tagger {
  /** trans[(prev+1)*L + cur], prev = -1 is the start state; log probabilities. */
  constructor(readonly emit: LinearModel, readonly trans: Float32Array) {}

  viterbi(featsPerToken: number[][]): { labels: string[]; conf: number[] } {
    const L = this.emit.labels.length, n = featsPerToken.length;
    if (n === 0) return { labels: [], conf: [] };
    const em: Float64Array[] = featsPerToken.map((f) => {
      const p = this.emit.probs(f);
      return p.map((x) => Math.log(Math.max(x, 1e-12))) as Float64Array;
    });
    const score = new Float64Array(n * L), back = new Int32Array(n * L);
    for (let c = 0; c < L; c++) score[c] = this.trans[c] + em[0][c];
    for (let t = 1; t < n; t++) {
      for (let c = 0; c < L; c++) {
        let best = -Infinity, arg = 0;
        for (let p = 0; p < L; p++) {
          const s = score[(t - 1) * L + p] + this.trans[(p + 1) * L + c];
          if (s > best) { best = s; arg = p; }
        }
        score[t * L + c] = best + em[t][c];
        back[t * L + c] = arg;
      }
    }
    let k = 0;
    for (let c = 1; c < L; c++) if (score[(n - 1) * L + c] > score[(n - 1) * L + k]) k = c;
    const path = new Array<number>(n);
    path[n - 1] = k;
    for (let t = n - 1; t > 0; t--) path[t - 1] = back[t * L + path[t]];
    return { labels: path.map((c) => this.emit.labels[c]), conf: path.map((c, t) => Math.exp(em[t][c])) };
  }
}

// ---- serialization: int8-quantized weights, base64 ----
export interface SerializedLinear { D: number; labels: string[]; scale: number; w: string; b: number[] }

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function serializeLinear(m: LinearModel): SerializedLinear {
  let max = 0;
  for (const v of m.W) max = Math.max(max, Math.abs(v));
  const scale = max / 127 || 1;
  const q = new Int8Array(m.W.length);
  for (let i = 0; i < m.W.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(m.W[i] / scale)));
  return { D: m.D, labels: m.labels, scale, w: toBase64(new Uint8Array(q.buffer)), b: [...m.b].map((x) => +x.toFixed(4)) };
}
export function deserializeLinear(s: SerializedLinear): LinearModel {
  const q = new Int8Array(fromBase64(s.w).buffer);
  const W = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) W[i] = q[i] * s.scale;
  return new LinearModel(s.D, s.labels, W, Float32Array.from(s.b));
}

export interface ModelFile {
  version: number;
  trainedAt: string;
  menuHash: string;
  intent: SerializedLinear;
  tagger: { emit: SerializedLinear; trans: number[] };
  metrics: Record<string, number>;
  stats: Record<string, number>;
}
export interface LoadedModel { intent: LinearModel; tagger: Tagger; file: ModelFile }
export function loadModel(f: ModelFile): LoadedModel {
  return { intent: deserializeLinear(f.intent), tagger: new Tagger(deserializeLinear(f.tagger.emit), Float32Array.from(f.tagger.trans)), file: f };
}
