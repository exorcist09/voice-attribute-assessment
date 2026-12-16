'use client';

import { ChangeEvent, DragEvent, useEffect, useRef, useState } from 'react';
import {
  ALLOWED_AUDIO_ACCEPT,
  ApiError,
  MAX_UPLOAD_BYTES,
  analyzeAudioClip,
  extensionForMimeType,
  formatBytes,
} from '../lib/api';
import { AnalyzeResponse } from '../lib/contracts';
import { AudioLevelMeter } from './audio-level-meter';
import { Estimates } from './estimates';
import { MicIcon, UploadCloudIcon } from './icons';
import {
  Button,
  EmptyState,
  Notice,
  Panel,
  PanelHeader,
  ProgressBar,
  StatusBadge,
} from './ui';

const MAX_RECORD_MS = 10_000;

const PREFERRED_RECORDING_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/mpeg',
];

const SUPPORTED_FORMATS = ['WAV', 'MP3', 'WebM', 'OGG', 'M4A', 'FLAC'];

interface SelectedAudio {
  blob: Blob;
  filename: string;
  source: 'upload' | 'recording';
  mimeType: string;
  previewUrl: string;
}

function chooseRecordingMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  return PREFERRED_RECORDING_MIMES.find((mime) => MediaRecorder.isTypeSupported(mime));
}

function describeMicrophoneError(error: unknown): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Microphone permission was denied. Allow microphone access in your browser site settings and try again, or upload an audio file instead.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No microphone was found on this device. Connect a microphone or upload an audio file instead.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'The microphone could not be read because another application or hardware lock is using it. Close other audio apps and retry, or upload a file.';
      case 'SecurityError':
        return 'Microphone recording requires a secure browser context (localhost or HTTPS).';
      default:
        return `Microphone access failed (${error.name}). Try again or upload an audio file.`;
    }
  }
  return 'Could not access the microphone. Check device settings or upload an audio file.';
}

export function ClipAnalyzer() {
  const [selected, setSelected] = useState<SelectedAudio | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [isRequestingMic, setIsRequestingMic] = useState(false);
  const [recordElapsedMs, setRecordElapsedMs] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [result, setResult] = useState<AnalyzeResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);

  const previewUrlRef = useRef<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const meterContextRef = useRef<AudioContext | null>(null);
  const tickTimerRef = useRef<number | null>(null);
  const stopTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const captureRequestRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  function releasePreviewUrl() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
  }

  function releaseRecorderResources() {
    if (tickTimerRef.current !== null) {
      window.clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (meterContextRef.current) {
      const ctx = meterContextRef.current;
      meterContextRef.current = null;
      void ctx.close().catch(() => undefined);
    }
    if (mountedRef.current) {
      setAnalyserNode(null);
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    recorderRef.current = null;
  }

  useEffect(() => {
    mountedRef.current = true;
    const release = () => {
      captureRequestRef.current += 1;
      abortRef.current?.abort();
      const recorder = recorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        recorder.onerror = null;
        recorder.ondataavailable = null;
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // Ignore stop errors during teardown.
          }
        }
      }
      releaseRecorderResources();
      releasePreviewUrl();
    };
    const onPageHide = () => {
      release();
      setSelected(null);
      setResult(null);
      setIsRequestingMic(false);
      setIsRecording(false);
      setRecordElapsedMs(0);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', onPageHide);
      release();
    };
  }, []);

  function replaceSelection(next: Omit<SelectedAudio, 'previewUrl'>) {
    releasePreviewUrl();
    const previewUrl = URL.createObjectURL(next.blob);
    previewUrlRef.current = previewUrl;
    setSelected({ ...next, previewUrl });
    setResult(null);
    setErrorMessage(null);
    setCaptureError(null);
  }

  function applySelectedFile(file: File | undefined) {
    if (!file) {
      return;
    }
    const mimeType = file.type || 'application/octet-stream';
    replaceSelection({
      blob: file,
      filename: file.name || 'upload.bin',
      source: 'upload',
      mimeType,
    });
    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMessage(
        `This file is ${formatBytes(file.size)}, which exceeds the safe ${formatBytes(MAX_UPLOAD_BYTES)} upload limit inside the 8 MiB request cap. Select or record a smaller clip.`,
      );
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    applySelectedFile(file);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    if (!inputsDisabled) {
      setIsDragging(true);
    }
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    if (inputsDisabled) {
      return;
    }
    const file = event.dataTransfer.files?.[0];
    applySelectedFile(file);
  }

  async function startRecording() {
    if (isRecording || isAnalyzing || isRequestingMic) {
      return;
    }
    setCaptureError(null);
    setErrorMessage(null);

    if (typeof window === 'undefined' || !window.isSecureContext) {
      setCaptureError(
        'Microphone recording is unsupported in an insecure context. Open this page on localhost or HTTPS, or upload an audio file.',
      );
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setCaptureError(
        'This browser does not support MediaRecorder audio capture. Use a current Chromium, Firefox, or Safari browser, or upload an audio file.',
      );
      return;
    }

    setIsRequestingMic(true);
    const request = ++captureRequestRef.current;
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (mountedRef.current && request === captureRequestRef.current) {
        setIsRequestingMic(false);
        setCaptureError(describeMicrophoneError(error));
      }
      return;
    }

    if (!mountedRef.current || request !== captureRequestRef.current) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }
    setIsRequestingMic(false);

    streamRef.current = stream;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 128;
        source.connect(analyser);
        meterContextRef.current = ctx;
        setAnalyserNode(analyser);
      }
    } catch {
      // Visual meter is optional; continue recording even if AudioContext is unavailable.
    }

    const preferredMime = chooseRecordingMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch {
      releaseRecorderResources();
      setCaptureError(
        'Unable to initialize the browser audio recorder with a supported format. Try uploading an audio file instead.',
      );
      return;
    }

    recorderRef.current = recorder;
    const chunks: Blob[] = [];
    const startedAt = performance.now();

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };

    recorder.onerror = () => {
      releaseRecorderResources();
      if (mountedRef.current) {
        setIsRecording(false);
        setRecordElapsedMs(0);
        setCaptureError('Recording stopped unexpectedly due to a browser capture error. Try again.');
      }
    };

    recorder.onstop = () => {
      const negotiatedMime =
        recorder.mimeType || preferredMime || chunks[0]?.type || 'audio/webm';
      releaseRecorderResources();
      if (!mountedRef.current) {
        return;
      }
      setIsRecording(false);
      setRecordElapsedMs(0);

      const blob = new Blob(chunks, { type: negotiatedMime });
      if (blob.size === 0) {
        setCaptureError('No audio samples were captured. Check your microphone and try recording again.');
        return;
      }
      const ext = extensionForMimeType(negotiatedMime);
      replaceSelection({
        blob,
        filename: `recording.${ext}`,
        source: 'recording',
        mimeType: negotiatedMime,
      });
    };

    setIsRecording(true);
    setRecordElapsedMs(0);

    tickTimerRef.current = window.setInterval(() => {
      if (mountedRef.current) {
        setRecordElapsedMs(Math.min(MAX_RECORD_MS, performance.now() - startedAt));
      }
    }, 100);

    stopTimerRef.current = window.setTimeout(() => {
      stopRecording();
    }, MAX_RECORD_MS);

    try {
      recorder.start(250);
    } catch {
      releaseRecorderResources();
      setIsRecording(false);
      setCaptureError('The browser could not start recording. Try again or upload an audio file.');
    }
  }

  function stopRecording() {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      releaseRecorderResources();
      setIsRecording(false);
      setRecordElapsedMs(0);
    }
  }

  async function handleAnalyze() {
    if (!selected || isRecording || isAnalyzing || isRequestingMic) {
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsAnalyzing(true);
    setResult(null);
    setErrorMessage(null);

    try {
      const response = await analyzeAudioClip(selected.blob, selected.filename, controller.signal);
      if (mountedRef.current && abortRef.current === controller) {
        setResult(response);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      if (mountedRef.current) {
        if (error instanceof ApiError) {
          setErrorMessage(error.message);
        } else {
          setErrorMessage('Analysis failed unexpectedly. Please retry with your clip.');
        }
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        if (mountedRef.current) {
          setIsAnalyzing(false);
        }
      }
    }
  }

  function handleClearSelection() {
    if (isRecording || isAnalyzing) {
      return;
    }
    releasePreviewUrl();
    setSelected(null);
    setResult(null);
    setErrorMessage(null);
    setCaptureError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  const inputsDisabled = isRecording || isAnalyzing || isRequestingMic;
  const recordPct = Math.min(100, (recordElapsedMs / MAX_RECORD_MS) * 100);

  return (
    <div className="stack-lg">
      <Panel labelledBy="clip-input-heading">
        <PanelHeader
          title="Audio input"
          titleId="clip-input-heading"
          subtitle={`Drop an audio clip under ${formatBytes(MAX_UPLOAD_BYTES)} or record up to 10 seconds. Decoded in memory and discarded after inference.`}
          badge={
            isRecording ? (
              <StatusBadge tone="danger" pulse>
                Recording
              </StatusBadge>
            ) : selected ? (
              <StatusBadge tone="accent">Clip ready</StatusBadge>
            ) : (
              <StatusBadge tone="neutral">Waiting for audio</StatusBadge>
            )
          }
        />

        <div className="input-grid">
          <div className="input-card">
            <div className="stack-sm">
              <div className="input-card-head">
                <span className="input-card-icon">
                  <UploadCloudIcon size={17} />
                </span>
                <h3>Upload audio file</h3>
              </div>

              <div
                className={[
                  'dropzone',
                  isDragging ? 'dropzone-active' : '',
                  inputsDisabled ? 'dropzone-disabled' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <span className="dropzone-icon-ring" aria-hidden="true">
                  <UploadCloudIcon size={18} />
                </span>
                <label htmlFor="audio-file-input" className="dropzone-title">
                  {isDragging ? 'Drop audio clip here' : 'Choose a file or drag and drop'}
                </label>
                <span className="dropzone-hint">Max size {formatBytes(MAX_UPLOAD_BYTES)}</span>
                <input
                  ref={fileInputRef}
                  id="audio-file-input"
                  type="file"
                  accept={ALLOWED_AUDIO_ACCEPT}
                  disabled={inputsDisabled}
                  onChange={handleFileChange}
                  className="file-input-hidden"
                />
              </div>
            </div>

            <div className="format-pills" aria-label="Supported audio formats">
              {SUPPORTED_FORMATS.map((fmt) => (
                <span key={fmt} className="format-pill">
                  {fmt}
                </span>
              ))}
            </div>
          </div>

          <div className="input-card">
            <div className="stack-sm">
              <div className="input-card-head">
                <span className="input-card-icon">
                  <MicIcon size={17} />
                </span>
                <h3>Record from microphone</h3>
              </div>

              <div className={isRecording ? 'recorder-box recorder-box-active' : 'recorder-box'}>
                <div className="recorder-meter-row">
                  <span className="recorder-clock tabular">
                    {(recordElapsedMs / 1000).toFixed(1)}s{' '}
                    <span className="xs" style={{ color: '#94a3b8' }}>
                      / 10.0s
                    </span>
                  </span>
                  <AudioLevelMeter
                    analyser={analyserNode}
                    active={isRecording}
                    variant="recording"
                    barCount={8}
                  />
                </div>
                <ProgressBar
                  value={recordPct}
                  tone={isRecording ? 'danger' : 'accent'}
                />
              </div>
            </div>

            <div className="button-row">
              {!isRecording ? (
                <Button
                  variant="secondary"
                  icon={<MicIcon size={15} />}
                  onClick={startRecording}
                  disabled={isAnalyzing || isRequestingMic}
                >
                  {isRequestingMic ? 'Requesting mic…' : 'Record clip'}
                </Button>
              ) : (
                <Button
                  variant="danger"
                  icon={<span className="status-dot status-dot-pulse" aria-hidden="true" />}
                  onClick={stopRecording}
                >
                  Stop recording
                </Button>
              )}
            </div>
          </div>
        </div>

        {captureError ? (
          <Notice tone="error" role="alert">
            {captureError}
          </Notice>
        ) : null}

        {selected ? (
          <div className="selection-box" aria-live="polite">
            <div className="selection-top">
              <div className="selection-meta">
                <div className="selection-title-row">
                  <StatusBadge tone="neutral">
                    {selected.source === 'recording' ? 'Microphone clip' : 'Uploaded file'}
                  </StatusBadge>
                  <strong className="mono small">{selected.filename}</strong>
                </div>
                <div className="xs muted mono">
                  {formatBytes(selected.blob.size)} · {selected.mimeType}
                </div>
              </div>

              <div className="button-row">
                <Button
                  variant="primary"
                  loading={isAnalyzing}
                  onClick={handleAnalyze}
                  disabled={inputsDisabled}
                >
                  {isAnalyzing ? 'Analyzing…' : 'Analyze clip'}
                </Button>
                <Button
                  variant="ghost"
                  onClick={handleClearSelection}
                  disabled={inputsDisabled}
                >
                  Clear
                </Button>
              </div>
            </div>

            <div className="audio-shell">
              <audio controls src={selected.previewUrl} className="audio-preview">
                Your browser does not support audio playback.
              </audio>
            </div>
          </div>
        ) : (
          <EmptyState
            title="No clip selected"
            description="Choose an audio file or record up to 10 seconds to preview playback and enable analysis."
          />
        )}

        {isAnalyzing ? (
          <Notice tone="info" role="status" live="polite">
            Submitting audio to <code>POST /analyze</code> and running voice attribute inference…
          </Notice>
        ) : null}

        {errorMessage ? (
          <Notice
            tone="error"
            role="alert"
            actions={
              selected && !isRecording && !isAnalyzing ? (
                <Button variant="secondary" size="sm" onClick={handleAnalyze}>
                  Retry with current selection
                </Button>
              ) : undefined
            }
          >
            <strong>Analysis error:</strong> {errorMessage}
          </Notice>
        ) : null}
      </Panel>

      <Estimates result={result} heading="Clip estimates" isLoading={isAnalyzing} />
    </div>
  );
}
