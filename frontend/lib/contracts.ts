export type AudioQuality = 'good' | 'degraded' | 'insufficient';

export interface AttributeEstimate {
  prediction: string;
  confidence: number;
}

export interface AnalyzeResponse {
  contact_id: string;
  gender: AttributeEstimate;
  age_bracket: AttributeEstimate;
  language: AttributeEstimate;
  processing_ms: number;
  audio_quality: AudioQuality;
}

export interface StreamStartMessage {
  type: 'start';
  sample_rate: 16000;
  channels: 1;
  encoding: 'pcm_s16le';
}

export interface StreamStopMessage {
  type: 'stop';
}

export type StreamClientMessage = StreamStartMessage | StreamStopMessage;

export interface StreamStartedMessage {
  type: 'started';
}

export interface StreamProgressMessage extends AnalyzeResponse {
  type: 'progress';
  audio_seconds: number;
}

export interface StreamFinalMessage extends AnalyzeResponse {
  type: 'final';
  audio_seconds: number;
}

export interface StreamRetryMessage {
  type: 'retry';
  detail: string;
}

export interface StreamErrorMessage {
  type: 'error';
  detail: string;
}

export type StreamServerMessage =
  | StreamStartedMessage
  | StreamProgressMessage
  | StreamFinalMessage
  | StreamRetryMessage
  | StreamErrorMessage;

export interface PerClassMetrics {
  precision: number;
  recall: number;
  f1: number;
  accepted_support: number;
}

export interface ConfusionMatrix {
  labels: string[];
  counts: number[][];
}

export interface AttributeMetrics {
  labeled: number;
  answered: number;
  correct: number;
  coverage: number | null;
  accuracy: number | null;
  macro_f1: number | null;
  ece: number | null;
  brier: number | null;
  per_class: Record<string, PerClassMetrics>;
  confusion: ConfusionMatrix;
}

export interface AgeMaeMetrics {
  count: number;
  years: number | null;
}

export interface LatencySummary {
  count: number;
  mean: number | null;
  p50: number | null;
  p95: number | null;
}

export interface ReportCounts {
  file_errors: number;
  oversized: number;
  analysis_errors: number;
  excluded_age_labels: number;
}

export interface EvaluationReport {
  generated_at: string;
  cpu: string;
  platform: string;
  python: string;
  window_seconds: number;
  models: Record<string, string>;
  dataset: string;
  split: string;
  manifest_rows: number;
  model_threads: number;
  cold_model_load_ms: number;
  clip_count: number;
  counts: ReportCounts;
  attributes: {
    gender: AttributeMetrics;
    age_bracket: AttributeMetrics;
    language: AttributeMetrics;
  };
  by_quality: Record<string, Record<string, AttributeMetrics>>;
  by_condition: Record<string, Record<string, AttributeMetrics>>;
  age_mae: AgeMaeMetrics;
  latency_ms: Record<string, LatencySummary>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAudioQuality(value: unknown): value is AudioQuality {
  return value === 'good' || value === 'degraded' || value === 'insufficient';
}

function parseAttributeEstimate(value: unknown): AttributeEstimate | null {
  if (!isRecord(value)) {
    return null;
  }
  const { prediction, confidence } = value;
  if (typeof prediction !== 'string' || typeof confidence !== 'number' || !Number.isFinite(confidence)) {
    return null;
  }
  return { prediction, confidence };
}

export function parseAnalyzeResponse(value: unknown): AnalyzeResponse | null {
  if (!isRecord(value)) {
    return null;
  }
  const gender = parseAttributeEstimate(value.gender);
  const ageBracket = parseAttributeEstimate(value.age_bracket);
  const language = parseAttributeEstimate(value.language);
  if (
    typeof value.contact_id !== 'string' ||
    !gender ||
    !ageBracket ||
    !language ||
    typeof value.processing_ms !== 'number' ||
    !Number.isFinite(value.processing_ms) ||
    !isAudioQuality(value.audio_quality)
  ) {
    return null;
  }
  return {
    contact_id: value.contact_id,
    gender,
    age_bracket: ageBracket,
    language,
    processing_ms: value.processing_ms,
    audio_quality: value.audio_quality,
  };
}

export function parseStreamServerMessage(raw: string): StreamServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') {
    return null;
  }
  switch (parsed.type) {
    case 'started':
      return { type: 'started' };
    case 'retry':
      return {
        type: 'retry',
        detail: typeof parsed.detail === 'string' ? parsed.detail : 'Analysis capacity is busy',
      };
    case 'error':
      return {
        type: 'error',
        detail: typeof parsed.detail === 'string' ? parsed.detail : 'Stream analysis failed',
      };
    case 'progress':
    case 'final': {
      const base = parseAnalyzeResponse(parsed);
      if (!base || typeof parsed.audio_seconds !== 'number' || !Number.isFinite(parsed.audio_seconds)) {
        return null;
      }
      return {
        ...base,
        type: parsed.type,
        audio_seconds: parsed.audio_seconds,
      };
    }
    default:
      return null;
  }
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function isAttributeMetrics(value: unknown): value is AttributeMetrics {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.labeled === 'number' &&
    typeof value.answered === 'number' &&
    typeof value.correct === 'number' &&
    isNullableNumber(value.coverage) &&
    isNullableNumber(value.accuracy) &&
    isNullableNumber(value.macro_f1) &&
    isNullableNumber(value.ece) &&
    isNullableNumber(value.brier) &&
    isRecord(value.per_class) &&
    isRecord(value.confusion) &&
    Array.isArray(value.confusion.labels) &&
    Array.isArray(value.confusion.counts)
  );
}

export function parseEvaluationReport(value: unknown): EvaluationReport | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.dataset !== 'string' ||
    typeof value.clip_count !== 'number' ||
    !isRecord(value.attributes) ||
    !isAttributeMetrics(value.attributes.gender) ||
    !isAttributeMetrics(value.attributes.age_bracket) ||
    !isAttributeMetrics(value.attributes.language) ||
    !isRecord(value.age_mae) ||
    typeof value.age_mae.count !== 'number' ||
    !isNullableNumber(value.age_mae.years) ||
    !isRecord(value.latency_ms)
  ) {
    return null;
  }
  return value as unknown as EvaluationReport;
}
