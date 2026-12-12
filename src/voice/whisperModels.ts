/** Whisper checkpoints Berta can run in the browser (ONNX, fetched from the Hugging Face hub). */
export type WhisperModelId = "small" | "turbo";

export interface WhisperModelDef {
  id: WhisperModelId;
  repo: string;
  dtype: Record<string, string>;
  /** approximate one-time download, MB */
  sizeMB: number;
  label: { bg: string; en: string };
}

export const WHISPER_MODELS: Record<WhisperModelId, WhisperModelDef> = {
  small: {
    id: "small",
    repo: "onnx-community/whisper-small",
    // 4-bit encoder + 8-bit decoder: same accuracy as q4/q4 in our tests, 25% smaller
    dtype: { encoder_model: "q4", decoder_model_merged: "q8" },
    sizeMB: 225,
    label: { bg: "Whisper small — по-бърз (~225 MB)", en: "Whisper small — faster (~225 MB)" },
  },
  turbo: {
    id: "turbo",
    repo: "onnx-community/whisper-large-v3-turbo",
    dtype: { encoder_model: "q4", decoder_model_merged: "q4" },
    sizeMB: 760,
    label: { bg: "Whisper large-v3-turbo — най-точен за български (~760 MB)", en: "Whisper large-v3-turbo — best Bulgarian (~760 MB)" },
  },
};
