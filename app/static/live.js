import { microphoneError, renderResults, resetResults, showStatus } from './app.js';

const MAX_BACKLOG = 64 * 1024;

export function setupLive() {
  const start = document.getElementById('live-start');
  const stop = document.getElementById('live-stop');
  const status = document.getElementById('live-status');
  const time = document.getElementById('live-time');
  let current = null;

  function releaseAudio(run) {
    run.encoder?.disconnect();
    run.input?.disconnect();
    run.stream?.getTracks().forEach(track => track.stop());
    if (run.context && run.context.state !== 'closed') void run.context.close().catch(() => {});
  }

  function finish(run, message, error = false) {
    if (current !== run) return;
    current = null;
    clearTimeout(run.timeout);
    releaseAudio(run);
    run.socket?.close();
    start.disabled = false;
    stop.disabled = true;
    showStatus(status, message, error);
  }

  function requestStop() {
    if (!current || stop.disabled) return;
    const run = current;
    stop.disabled = true;
    showStatus(status, 'Finishing live analysis.');
    clearTimeout(run.timeout);
    run.timeout = setTimeout(() => finish(run, 'The final estimate timed out. Try again.', true), 22_000);
    run.encoder.port.postMessage('flush');
  }

  stop.addEventListener('click', requestStop);
  start.addEventListener('click', async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      showStatus(status, 'Live analysis requires a supported browser on localhost or HTTPS.', true);
      return;
    }
    const run = { sent: 0 };
    current = run;
    start.disabled = true;
    resetResults();
    time.textContent = '0.0 seconds';
    showStatus(status, 'Waiting for microphone access.');
    try {
      run.context = new AudioContext();
      const resume = run.context.resume().catch(() => {});
      run.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      if (current !== run) {
        releaseAudio(run);
        return;
      }
      await resume;
      await run.context.audioWorklet.addModule('/assets/pcm-worklet.js');
      if (current !== run) return;
      run.input = run.context.createMediaStreamSource(run.stream);
      run.encoder = new AudioWorkletNode(run.context, 'pcm-encoder', {
        channelCount: 1, channelCountMode: 'explicit', numberOfOutputs: 0,
      });
      const url = new URL('/websocket/analyze', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(url);
      run.socket = socket;
      showStatus(status, 'Connecting to live analysis.');
      run.timeout = setTimeout(() => finish(run, 'Could not connect. Try again.', true), 8000);
      socket.onopen = () => socket.send(JSON.stringify({
        type: 'start', sample_rate: 16000, channels: 1, encoding: 'pcm_s16le',
      }));
      socket.onclose = () => finish(run, 'Live analysis disconnected. Try again.', true);
      socket.onerror = () => finish(run, 'Could not connect to live analysis. Try again.', true);
      socket.onmessage = event => {
        const message = JSON.parse(event.data);
        if (message.type === 'started') {
          clearTimeout(run.timeout);
          run.timeout = setTimeout(requestStop, 38_000);
          run.input.connect(run.encoder);
          stop.disabled = false;
          showStatus(status, 'Microphone live.');
        } else if (message.type === 'progress') {
          renderResults(message, 'Live estimates');
          if (!stop.disabled) showStatus(status, 'Microphone live.');
        } else if (message.type === 'final') {
          renderResults(message, 'Final estimates');
          finish(run, 'Live analysis complete.');
        } else if (message.type === 'retry') {
          if (!stop.disabled) showStatus(status, 'Service busy. Waiting for the next estimate.');
        } else if (message.type === 'error') {
          finish(run, message.detail, true);
        }
      };
      run.encoder.port.onmessage = ({ data }) => {
        if (current !== run || socket.readyState !== WebSocket.OPEN) return;
        if (data.bytes) {
          if (socket.bufferedAmount > MAX_BACKLOG) {
            finish(run, 'The audio connection is too slow. Try again.', true);
            return;
          }
          socket.send(data.bytes);
          run.sent += data.bytes.byteLength / 32000;
          time.textContent = `${run.sent.toFixed(1)} seconds`;
        } else if (data.flushed) {
          releaseAudio(run);
          socket.send(JSON.stringify({ type: 'stop' }));
        }
      };
    } catch (error) {
      finish(run, microphoneError(error), true);
    }
  });

  window.addEventListener('pagehide', () => {
    if (current) finish(current, 'Microphone idle.');
  });
}
