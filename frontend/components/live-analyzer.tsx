'use client';

import { useEffect, useRef, useState } from 'react';
import { buildWebSocketUrl } from '../lib/api';
import { AnalyzeResponse, parseStreamServerMessage } from '../lib/contracts';
import { AudioLevelMeter } from './audio-level-meter';
import { Estimates } from './estimates';
import { RadioIcon } from './icons';
import {
  BadgeTone,
  Button,
  Notice,
  Panel,
  PanelHeader,
  ProgressBar,
  StatusBadge,
} from './ui';

type LiveStatus = 'idle' | 'connecting' | 'recording' | 'stopping' | 'completed' | 'error';

const TARGET_SAMPLE_RATE = 16000;
const MAX_FRAME_BYTES = TARGET_SAMPLE_RATE * 2; // 1 second of 16 kHz mono PCM16
const MAX_BUFFERED_AMOUNT_BYTES = 128 * 1024;
const MAX_CAPTURE_SECONDS = 38; // Leave roughly one 20s analysis budget before the session expires.
const HANDSHAKE_TIMEOUT_MS = 10_000;
const FLUSH_TIMEOUT_MS = 400;

const STATUS_META: Record<LiveStatus, { label: string; tone: BadgeTone; pulse?: boolean }> = {
  idle: { label: 'Ready', tone: 'neutral' },
  connecting: { label: 'Connecting…', tone: 'info', pulse: true },
  recording: { label: 'Streaming live audio', tone: 'danger', pulse: true },
  stopping: { label: 'Finalizing…', tone: 'info', pulse: true },
  completed: { label: 'Completed', tone: 'accent' },
  error: { label: 'Disconnected / Error', tone: 'danger' },
};

function describeLiveStartError(error: unknown): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Microphone permission was denied. Allow microphone access in browser settings and click Start live analysis again.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No microphone was detected on this device. Connect a microphone to stream live audio.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'The microphone is busy or unavailable. Close other applications using it and retry.';
      case 'SecurityError':
        return 'Live microphone capture requires localhost or HTTPS.';
      default:
        return `Unable to start live audio capture (${error.name}).`;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Unable to start live streaming session.';
}

export function LiveAnalyzer() {
  const [status, setStatus] = useState<LiveStatus>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);
  const [result, setResult] = useState<AnalyzeResponse | null>(null);
  const [isFinal, setIsFinal] = useState(false);
  const [audioSeconds, setAudioSeconds] = useState<number | null>(null);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const statusRef = useRef<LiveStatus>('idle');
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const durationTimerRef = useRef<number | null>(null);
  const autoStopTimerRef = useRef<number | null>(null);
  const handshakeTimerRef = useRef<number | null>(null);
  const flushResolverRef = useRef<(() => void) | null>(null);
  const stopInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const attemptRef = useRef(0);

  function updateStatus(next: LiveStatus) {
    statusRef.current = next;
    if (mountedRef.current) {
      setStatus(next);
    }
  }

  function currentStatus(): LiveStatus {
    return statusRef.current;
  }

  function clearTimers() {
    if (durationTimerRef.current !== null) {
      window.clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
    if (autoStopTimerRef.current !== null) {
      window.clearTimeout(autoStopTimerRef.current);
      autoStopTimerRef.current = null;
    }
    if (handshakeTimerRef.current !== null) {
      window.clearTimeout(handshakeTimerRef.current);
      handshakeTimerRef.current = null;
    }
  }

  function releaseAudioGraph() {
    if (flushResolverRef.current) {
      const resolve = flushResolverRef.current;
      flushResolverRef.current = null;
      resolve();
    }
    if (mountedRef.current) {
      setAnalyserNode(null);
    }
    if (workletNodeRef.current) {
      workletNodeRef.current.port.onmessage = null;
      try {
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup.
      }
      workletNodeRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup.
      }
      sourceNodeRef.current = null;
    }
    if (gainNodeRef.current) {
      try {
        gainNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup.
      }
      gainNodeRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      void ctx.close().catch(() => undefined);
    }
  }

  function closeSocket(code = 1000) {
    const socket = socketRef.current;
    socketRef.current = null;
    if (!socket) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      try {
        socket.close(code);
      } catch {
        // Ignore close errors.
      }
    }
  }

  function releaseAll(code = 1000) {
    attemptRef.current += 1;
    clearTimers();
    releaseAudioGraph();
    closeSocket(code);
    stopInFlightRef.current = false;
  }

  useEffect(() => {
    mountedRef.current = true;
    const onPageHide = () => {
      releaseAll(1000);
      updateStatus('idle');
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('pagehide', onPageHide);
      releaseAll(1000);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function failSession(message: string) {
    releaseAll(1000);
    if (!mountedRef.current) {
      return;
    }
    setRetryNotice(null);
    setErrorMessage(message);
    updateStatus('error');
  }

  function sendPcmBuffer(socket: WebSocket, buffer: ArrayBuffer): boolean {
    const usableLength = buffer.byteLength - (buffer.byteLength % 2);
    if (usableLength <= 0) {
      return true;
    }
    for (let offset = 0; offset < usableLength; offset += MAX_FRAME_BYTES) {
      if (socket.readyState !== WebSocket.OPEN) {
        return false;
      }
      if (socket.bufferedAmount > MAX_BUFFERED_AMOUNT_BYTES) {
        failSession(
          'Live upload fell behind the network buffer limit. Check your connection and start a new session.',
        );
        return false;
      }
      const end = Math.min(offset + MAX_FRAME_BYTES, usableLength);
      const frame = buffer.slice(offset, end);
      socket.send(frame);
    }
    return true;
  }

  async function flushWorkletAndStopAudio(attempt: number): Promise<void> {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }

    const worklet = workletNodeRef.current;
    if (worklet) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (!settled) {
            settled = true;
            flushResolverRef.current = null;
            resolve();
          }
        };
        flushResolverRef.current = finish;
        window.setTimeout(finish, FLUSH_TIMEOUT_MS);
        try {
          worklet.port.postMessage({ type: 'flush' });
        } catch {
          finish();
        }
      });
    }

    if (attempt === attemptRef.current) {
      releaseAudioGraph();
    }
  }

  async function stopSession(reason: 'user' | 'limit' = 'user') {
    if (stopInFlightRef.current) {
      return;
    }
    const current = statusRef.current;
    if (current !== 'recording' && current !== 'connecting') {
      return;
    }
    stopInFlightRef.current = true;
    clearTimers();

    if (current === 'connecting') {
      releaseAll(1000);
      updateStatus('idle');
      return;
    }

    updateStatus('stopping');
    if (reason === 'limit' && mountedRef.current) {
      setRetryNotice(
        `Reached the ${MAX_CAPTURE_SECONDS}s capture limit so final inference can complete within the 60s session window.`,
      );
    }

    const attempt = attemptRef.current;
    await flushWorkletAndStopAudio(attempt);
    if (attempt !== attemptRef.current) {
      return;
    }

    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      failSession('Connection closed before the final analysis request could be sent.');
      return;
    }

    try {
      socket.send(JSON.stringify({ type: 'stop' }));
    } catch {
      failSession('Failed to send the stop message for final analysis.');
    }
  }

  async function startSession() {
    if (
      statusRef.current === 'connecting' ||
      statusRef.current === 'recording' ||
      statusRef.current === 'stopping'
    ) {
      return;
    }

    releaseAll(1000);
    setErrorMessage(null);
    setRetryNotice(null);
    setResult(null);
    setIsFinal(false);
    setAudioSeconds(null);
    setElapsedSeconds(0);

    if (typeof window === 'undefined' || !window.isSecureContext) {
      setErrorMessage(
        'Live microphone streaming requires a secure context (localhost or HTTPS).',
      );
      updateStatus('error');
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!navigator.mediaDevices?.getUserMedia || !AudioCtx || typeof WebSocket === 'undefined') {
      setErrorMessage(
        'This browser does not support WebSocket and AudioWorklet microphone streaming.',
      );
      updateStatus('error');
      return;
    }

    updateStatus('connecting');
    const attempt = attemptRef.current;
    const isCurrentAttempt = () => mountedRef.current && attempt === attemptRef.current;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (isCurrentAttempt()) {
        setErrorMessage(describeLiveStartError(error));
        updateStatus('error');
      }
      return;
    }

    if (!isCurrentAttempt() || currentStatus() !== 'connecting') {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }
    streamRef.current = stream;

    let audioContext: AudioContext;
    try {
      try {
        audioContext = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
      } catch {
        audioContext = new AudioCtx();
      }
      audioContextRef.current = audioContext;
      if (!audioContext.audioWorklet) {
        throw new Error('AudioWorklet is unavailable in this browser.');
      }
      await audioContext.audioWorklet.addModule('/pcm-worklet.js');
      if (audioContext.state === 'suspended') {
        await audioContext.resume();
      }
    } catch (error) {
      if (isCurrentAttempt()) {
        failSession(describeLiveStartError(error));
      }
      return;
    }

    if (!isCurrentAttempt() || currentStatus() !== 'connecting') {
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(buildWebSocketUrl('/websocket/analyze'));
      socket.binaryType = 'arraybuffer';
    } catch {
      releaseAll(1000);
      if (mountedRef.current) {
        setErrorMessage('Could not open a WebSocket connection to /websocket/analyze.');
        updateStatus('error');
      }
      return;
    }

    socketRef.current = socket;
    handshakeTimerRef.current = window.setTimeout(() => {
      failSession('The live service did not respond in time. Try again.');
    }, HANDSHAKE_TIMEOUT_MS);

    socket.onopen = () => {
      if (statusRef.current !== 'connecting') {
        return;
      }
      try {
        socket.send(JSON.stringify({
          type: 'start',
          sample_rate: TARGET_SAMPLE_RATE,
          channels: 1,
          encoding: 'pcm_s16le',
        }));
      } catch {
        failSession('Could not start the live session. Try again.');
      }
    };

    socket.onerror = () => {
      if (statusRef.current === 'completed' || statusRef.current === 'error') {
        return;
      }
      failSession('WebSocket connection error while streaming to /websocket/analyze.');
    };

    socket.onclose = (event: CloseEvent) => {
      if (statusRef.current === 'completed' || statusRef.current === 'error' || statusRef.current === 'idle') {
        return;
      }
      if (statusRef.current === 'stopping') {
        failSession(
          'The session closed while waiting for final inference (likely due to the 60s server session limit or capacity timeout).',
        );
        return;
      }
      if (event.code === 1013) {
        failSession('Live analysis capacity is currently full or timed out. Retry in a moment.');
        return;
      }
      if (event.code === 1008) {
        failSession('The live stream configuration or origin was rejected by the server.');
        return;
      }
      failSession('The live streaming connection closed unexpectedly.');
    };

    socket.onmessage = (event: MessageEvent) => {
      if (typeof event.data !== 'string') {
        return;
      }
      const message = parseStreamServerMessage(event.data);
      if (!message) {
        return;
      }

      switch (message.type) {
        case 'started': {
          if (!mountedRef.current || statusRef.current !== 'connecting') {
            return;
          }
          clearTimers();
          try {
            const source = audioContext.createMediaStreamSource(stream);
            const worklet = new AudioWorkletNode(audioContext, 'pcm16-worklet', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              channelCount: 1,
            });
            const silentGain = audioContext.createGain();
            silentGain.gain.value = 0;

            const analyser = audioContext.createAnalyser();
            analyser.fftSize = 128;

            worklet.port.onmessage = (portEvent: MessageEvent) => {
              const payload = portEvent.data as { type?: string; buffer?: ArrayBuffer } | null;
              if (!payload) {
                return;
              }
              if (payload.type === 'audio' && payload.buffer instanceof ArrayBuffer) {
                if (statusRef.current === 'recording' || statusRef.current === 'stopping') {
                  sendPcmBuffer(socket, payload.buffer);
                }
              } else if (payload.type === 'flushed') {
                flushResolverRef.current?.();
              }
            };

            source.connect(analyser);
            source.connect(worklet);
            worklet.connect(silentGain);
            silentGain.connect(audioContext.destination);

            sourceNodeRef.current = source;
            workletNodeRef.current = worklet;
            gainNodeRef.current = silentGain;
            setAnalyserNode(analyser);
          } catch {
            failSession('Failed to wire the AudioWorklet microphone graph.');
            return;
          }

          const startedAt = performance.now();
          updateStatus('recording');
          durationTimerRef.current = window.setInterval(() => {
            if (mountedRef.current) {
              setElapsedSeconds((performance.now() - startedAt) / 1000);
            }
          }, 100);
          autoStopTimerRef.current = window.setTimeout(() => {
            void stopSession('limit');
          }, MAX_CAPTURE_SECONDS * 1000);
          break;
        }
        case 'progress': {
          if (!mountedRef.current) {
            return;
          }
          setRetryNotice(null);
          setResult(message);
          setIsFinal(false);
          setAudioSeconds(message.audio_seconds);
          break;
        }
        case 'retry': {
          if (!mountedRef.current) {
            return;
          }
          setRetryNotice(`${message.detail}. Continuing to stream audio…`);
          break;
        }
        case 'final': {
          if (!mountedRef.current) {
            releaseAll(1000);
            return;
          }
          setRetryNotice(null);
          setResult(message);
          setIsFinal(true);
          setAudioSeconds(message.audio_seconds);
          updateStatus('completed');
          releaseAll(1000);
          break;
        }
        case 'error': {
          failSession(message.detail);
          break;
        }
      }
    };
  }

  const isBusy = status === 'connecting' || status === 'recording' || status === 'stopping';
  const progressPct = Math.min(100, (elapsedSeconds / MAX_CAPTURE_SECONDS) * 100);
  const statusMeta = STATUS_META[status];

  return (
    <div className="stack-lg">
      <Panel labelledBy="live-controls-heading">
        <PanelHeader
          title="Live microphone stream"
          titleId="live-controls-heading"
          subtitle={
            <>
              Streams mono 16 kHz PCM16 over WebSocket. Stops automatically at{' '}
              {MAX_CAPTURE_SECONDS}s so final inference finishes inside the 60s session window.
              <div className="protocol-chips" aria-label="Stream protocol configuration">
                <span className="format-pill">16 kHz</span>
                <span className="format-pill">Mono PCM16</span>
                <span className="format-pill">Rolling 5s window</span>
                <span className="format-pill">WS /websocket/analyze</span>
              </div>
            </>
          }
          badge={
            <StatusBadge tone={statusMeta.tone} pulse={statusMeta.pulse} role="status" live="polite">
              {statusMeta.label}
            </StatusBadge>
          }
        />

        <div className="live-telemetry">
          <div>
            <div className="live-timer-row">
              <span className="live-timer-label">Elapsed stream duration</span>
              <span className="live-timer-value mono">
                {elapsedSeconds.toFixed(1)}s{' '}
                <span className="live-timer-cap">/ {MAX_CAPTURE_SECONDS}s</span>
              </span>
            </div>
            <ProgressBar
              value={progressPct}
              tone={status === 'recording' ? 'danger' : 'accent'}
            />
          </div>

          <div className="live-meter-group">
            <span className="xs muted">Input level</span>
            <AudioLevelMeter
              analyser={analyserNode}
              active={status === 'recording'}
              variant="recording"
              barCount={12}
            />
          </div>
        </div>

        <div className="button-row">
          {!isBusy ? (
            <Button
              variant="primary"
              icon={<RadioIcon size={15} />}
              onClick={() => void startSession()}
            >
              {status === 'completed' || status === 'error'
                ? 'Start new live session'
                : 'Start live analysis'}
            </Button>
          ) : (
            <Button
              variant="danger"
              loading={status === 'stopping'}
              icon={
                status !== 'stopping' ? (
                  <span className="status-dot status-dot-pulse" aria-hidden="true" />
                ) : undefined
              }
              onClick={() => void stopSession('user')}
              disabled={status === 'stopping'}
            >
              {status === 'stopping' ? 'Waiting for final result…' : 'Stop and finalize'}
            </Button>
          )}
        </div>

        {retryNotice ? (
          <Notice tone="info" role="status" live="polite">
            {retryNotice}
          </Notice>
        ) : null}

        {errorMessage ? (
          <Notice tone="error" role="alert">
            <strong>Live session error:</strong> {errorMessage}
          </Notice>
        ) : null}
      </Panel>

      <Estimates
        result={result}
        heading="Live estimates"
        stageLabel={result ? (isFinal ? 'Final estimate' : 'Progressive estimate') : undefined}
        audioSeconds={audioSeconds}
        isLoading={status === 'connecting' || status === 'stopping'}
      />
    </div>
  );
}
