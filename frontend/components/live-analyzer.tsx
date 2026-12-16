'use client';

import { useEffect, useRef, useState } from 'react';
import { buildWebSocketUrl } from '../lib/api';
import { AnalyzeResponse, parseStreamServerMessage } from '../lib/contracts';
import { Estimates } from './estimates';

type LiveStatus = 'idle' | 'connecting' | 'recording' | 'stopping' | 'completed' | 'error';

const TARGET_SAMPLE_RATE = 16000;
const MAX_FRAME_BYTES = TARGET_SAMPLE_RATE * 2; // 1 second of 16 kHz mono PCM16
const MAX_BUFFERED_AMOUNT_BYTES = 128 * 1024;
const MAX_CAPTURE_SECONDS = 48; // Stop early inside the 60s server session limit for final inference
const FLUSH_TIMEOUT_MS = 400;

const STATUS_LABELS: Record<LiveStatus, string> = {
  idle: 'Ready',
  connecting: 'Connecting…',
  recording: 'Streaming live audio',
  stopping: 'Finalizing…',
  completed: 'Completed',
  error: 'Disconnected / Error',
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
  const flushResolverRef = useRef<(() => void) | null>(null);
  const stopInFlightRef = useRef(false);
  const mountedRef = useRef(true);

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
  }

  function releaseAudioGraph() {
    if (flushResolverRef.current) {
      const resolve = flushResolverRef.current;
      flushResolverRef.current = null;
      resolve();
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
    clearTimers();
    releaseAudioGraph();
    closeSocket(code);
    stopInFlightRef.current = false;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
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

  async function flushWorkletAndStopAudio(): Promise<void> {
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

    releaseAudioGraph();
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

    await flushWorkletAndStopAudio();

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

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (mountedRef.current) {
        setErrorMessage(describeLiveStartError(error));
        updateStatus('error');
      }
      return;
    }

    if (!mountedRef.current || currentStatus() !== 'connecting') {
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
      releaseAll(1000);
      if (mountedRef.current) {
        setErrorMessage(describeLiveStartError(error));
        updateStatus('error');
      }
      return;
    }

    if (!mountedRef.current || currentStatus() !== 'connecting') {
      releaseAll(1000);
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

    socket.onopen = () => {
      if (statusRef.current !== 'connecting') {
        return;
      }
      socket.send(
        JSON.stringify({
          type: 'start',
          sample_rate: TARGET_SAMPLE_RATE,
          channels: 1,
          encoding: 'pcm_s16le',
        }),
      );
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
          try {
            const source = audioContext.createMediaStreamSource(stream);
            const worklet = new AudioWorkletNode(audioContext, 'pcm16-worklet', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              channelCount: 1,
            });
            const silentGain = audioContext.createGain();
            silentGain.gain.value = 0;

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

            source.connect(worklet);
            worklet.connect(silentGain);
            silentGain.connect(audioContext.destination);

            sourceNodeRef.current = source;
            workletNodeRef.current = worklet;
            gainNodeRef.current = silentGain;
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

  return (
    <div className="stack-lg">
      <section className="panel" aria-labelledby="live-controls-heading">
        <div className="panel-header">
          <div>
            <h2 id="live-controls-heading">Live microphone stream</h2>
            <p className="small muted">
              Streams mono 16 kHz PCM16 over WebSocket to <code>/websocket/analyze</code>. Capture
              stops automatically at {MAX_CAPTURE_SECONDS} seconds so final inference finishes
              inside the 60-second session limit.
            </p>
          </div>
          <span className={`badge badge-status-${status}`} role="status" aria-live="polite">
            {STATUS_LABELS[status]}
          </span>
        </div>

        <dl className="meta-strip">
          <div>
            <dt>Connection status</dt>
            <dd>{STATUS_LABELS[status]}</dd>
          </div>
          <div>
            <dt>Elapsed audio</dt>
            <dd className="mono">
              {elapsedSeconds.toFixed(1)} s / {MAX_CAPTURE_SECONDS} s
            </dd>
          </div>
        </dl>

        <div className="button-row">
          {!isBusy ? (
            <button type="button" className="btn btn-primary" onClick={() => void startSession()}>
              {status === 'completed' || status === 'error'
                ? 'Start new live session'
                : 'Start live analysis'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void stopSession('user')}
              disabled={status === 'stopping'}
              aria-busy={status === 'stopping'}
            >
              {status === 'stopping' ? 'Waiting for final result…' : 'Stop and finalize'}
            </button>
          )}
        </div>

        {retryNotice ? (
          <div className="notice notice-info" role="status" aria-live="polite">
            {retryNotice}
          </div>
        ) : null}

        {errorMessage ? (
          <div className="notice notice-error" role="alert">
            <strong>Live session error:</strong> {errorMessage}
          </div>
        ) : null}
      </section>

      <Estimates
        result={result}
        heading="Live estimates"
        stageLabel={result ? (isFinal ? 'Final estimate' : 'Progressive estimate') : undefined}
        audioSeconds={audioSeconds}
      />
    </div>
  );
}
