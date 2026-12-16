import {
  AnalyzeResponse,
  EvaluationReport,
  parseAnalyzeResponse,
  parseEvaluationReport,
} from './contracts';

export const REQUEST_BODY_LIMIT_BYTES = 8 * 1024 * 1024;
export const MULTIPART_OVERHEAD_RESERVE_BYTES = 64 * 1024;
export const MAX_UPLOAD_BYTES = REQUEST_BODY_LIMIT_BYTES - MULTIPART_OVERHEAD_RESERVE_BYTES;

export const ALLOWED_AUDIO_ACCEPT =
  '.wav,.mp3,.webm,.ogg,.opus,.aac,.m4a,.flac,audio/wav,audio/x-wav,audio/mpeg,audio/mp3,audio/webm,audio/ogg,audio/opus,audio/aac,audio/mp4,audio/x-m4a,audio/flac';

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterSeconds: number | null;

  constructor(message: string, status = 0, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function readErrorDetail(response: Response): Promise<string | null> {
  try {
    const data: unknown = await response.json();
    if (
      typeof data === 'object' &&
      data !== null &&
      'detail' in data &&
      typeof (data as { detail: unknown }).detail === 'string'
    ) {
      return (data as { detail: string }).detail;
    }
  } catch {
    return null;
  }
  return null;
}

function parseRetryAfter(response: Response): number | null {
  const header = response.headers.get('Retry-After');
  if (!header) {
    return null;
  }
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export async function analyzeAudioClip(
  audio: Blob,
  filename: string,
  signal?: AbortSignal,
): Promise<AnalyzeResponse> {
  if (audio.size > MAX_UPLOAD_BYTES) {
    throw new ApiError(
      `Selected audio is ${formatBytes(audio.size)}, which leaves too little room inside the 8 MiB request limit. Choose or record a clip under ${formatBytes(MAX_UPLOAD_BYTES)}.`,
      413,
    );
  }

  const body = new FormData();
  body.append('audio', audio, filename);

  let response: Response;
  try {
    response = await fetch('/analyze', {
      method: 'POST',
      body,
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(
      'Connection to the analysis service was lost before receiving a response. Check that the service is running and try again.',
      0,
    );
  }

  if (!response.ok) {
    const detail = await readErrorDetail(response);
    const retryAfter = parseRetryAfter(response);
    if (response.status === 413) {
      throw new ApiError(
        detail ?? 'The audio request exceeds the 8 MiB server limit. Try a shorter or smaller clip.',
        413,
      );
    }
    if (response.status === 422) {
      throw new ApiError(
        detail ?? 'The server could not read the uploaded audio field. Re-select your clip and try again.',
        422,
      );
    }
    if (response.status === 503) {
      const waitHint = retryAfter ? ` Wait about ${retryAfter}s and retry.` : ' Retry in a moment.';
      throw new ApiError(
        `${detail ?? 'The analysis service is currently warming up or busy.'}${waitHint}`,
        503,
        retryAfter,
      );
    }
    throw new ApiError(detail ?? `Analysis request failed (HTTP ${response.status}).`, response.status, retryAfter);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('The server returned an unreadable JSON response.', response.status);
  }

  const parsed = parseAnalyzeResponse(payload);
  if (!parsed) {
    throw new ApiError('The analysis response did not match the expected contract.', response.status);
  }
  return parsed;
}

export type EvaluationReportResult =
  | { status: 'ok'; report: EvaluationReport }
  | { status: 'missing' };

export async function fetchEvaluationReport(signal?: AbortSignal): Promise<EvaluationReportResult> {
  let response: Response;
  try {
    response = await fetch('/evaluation/report.json', {
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError(
      'Unable to reach /evaluation/report.json. Check that the service is running and try again.',
      0,
    );
  }

  if (response.status === 404) {
    return { status: 'missing' };
  }

  if (!response.ok) {
    throw new ApiError(
      `Failed to load the evaluation report (HTTP ${response.status}).`,
      response.status,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('The evaluation report response could not be parsed as valid JSON.', response.status);
  }

  const report = parseEvaluationReport(payload);
  if (!report) {
    throw new ApiError('The evaluation report JSON is missing required fields.', response.status);
  }

  return { status: 'ok', report };
}

export function buildWebSocketUrl(path = '/websocket/analyze'): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${path}`;
}

export function extensionForMimeType(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(';')[0].trim();
  switch (normalized) {
    case 'audio/webm':
      return 'webm';
    case 'audio/ogg':
    case 'audio/opus':
      return 'ogg';
    case 'audio/mp4':
    case 'audio/x-m4a':
    case 'audio/aac':
      return 'm4a';
    case 'audio/mpeg':
    case 'audio/mp3':
      return 'mp3';
    case 'audio/wav':
    case 'audio/x-wav':
    case 'audio/wave':
      return 'wav';
    case 'audio/flac':
      return 'flac';
    default:
      return 'webm';
  }
}
