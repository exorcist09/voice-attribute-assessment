import { microphoneError, renderResults, resetResults, showStatus } from './app.js';

const MAX_AUDIO = 8 * 1024 * 1024 - 1024;
const RECORD_MS = 10_000;

export function setupClip() {
  const picker = document.getElementById('audio-file');
  const record = document.getElementById('record');
  const analyze = document.getElementById('analyze');
  const preview = document.getElementById('preview');
  const timer = document.getElementById('record-time');
  const status = document.getElementById('clip-status');
  const panel = status.parentElement;
  let clip = null;
  let objectUrl = null;
  let recorder = null;
  let stream = null;
  let tick;
  let cutoff;
  let state = 'idle';
  let recordingToken = 0;

  function controls() {
    picker.disabled = state !== 'idle';
    record.disabled = state === 'permission' || state === 'analyzing' || state === 'stopping';
    analyze.disabled = state !== 'idle' || !clip;
    record.textContent = state === 'recording' ? 'Stop recording' : 'Record audio';
    panel.setAttribute('aria-busy', String(state === 'analyzing'));
  }

  function select(file) {
    clip = null;
    preview.pause();
    preview.removeAttribute('src');
    preview.hidden = true;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    resetResults();
    if (file && file.size > MAX_AUDIO) {
      showStatus(status, 'Choose a file smaller than 8 MiB.', true);
    } else if (file && file.size > 0) {
      clip = file;
      objectUrl = URL.createObjectURL(clip);
      preview.src = objectUrl;
      preview.hidden = false;
      showStatus(status, `${clip.name} is ready to analyze.`);
    } else {
      showStatus(status, file ? 'The selected file is empty.' : '', Boolean(file));
    }
    controls();
  }

  function releaseMicrophone() {
    clearInterval(tick);
    clearTimeout(cutoff);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    timer.textContent = '';
  }

  function stopRecording() {
    if (recorder?.state !== 'recording') return;
    state = 'stopping';
    controls();
    recorder.stop();
    releaseMicrophone();
  }

  picker.addEventListener('change', () => select(picker.files[0]));
  record.addEventListener('click', async () => {
    if (state === 'recording') {
      stopRecording();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showStatus(status, 'Recording requires a supported browser on localhost or HTTPS.', true);
      return;
    }
    state = 'permission';
    controls();
    showStatus(status, 'Waiting for microphone access.');
    const token = ++recordingToken;
    try {
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (token !== recordingToken) {
        input.getTracks().forEach(track => track.stop());
        return;
      }
      stream = input;
      const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
        .find(type => MediaRecorder.isTypeSupported(type));
      recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      const chunks = [];
      recorder.addEventListener('dataavailable', event => {
        if (event.data.size) chunks.push(event.data);
      });
      recorder.addEventListener('error', () => {
        recordingToken++;
        releaseMicrophone();
        state = 'idle';
        controls();
        showStatus(status, 'The recording stopped unexpectedly. Try again.', true);
      });
      recorder.addEventListener('stop', () => {
        if (token !== recordingToken) return;
        const type = recorder.mimeType || chunks[0]?.type || 'application/octet-stream';
        const subtype = type.split('/')[1]?.split(';')[0];
        const extension = subtype === 'mp4' ? 'm4a' : (subtype || 'audio');
        recorder = null;
        releaseMicrophone();
        state = 'idle';
        picker.value = '';
        select(new File(chunks, `recording.${extension}`, { type }));
      });
      preview.pause();
      recorder.start();
      state = 'recording';
      controls();
      showStatus(status, 'Recording. Speak clearly near the microphone.');
      const started = performance.now();
      timer.textContent = '0.0 s';
      tick = setInterval(() => {
        timer.textContent = `${((performance.now() - started) / 1000).toFixed(1)} s`;
      }, 100);
      cutoff = setTimeout(stopRecording, RECORD_MS);
    } catch (error) {
      releaseMicrophone();
      state = 'idle';
      controls();
      showStatus(status, microphoneError(error), true);
    }
  });

  analyze.addEventListener('click', async () => {
    if (!clip || state !== 'idle') return;
    state = 'analyzing';
    controls();
    resetResults();
    showStatus(status, 'Analyzing audio.');
    try {
      const data = new FormData();
      data.append('audio', clip, clip.name);
      const response = await fetch('/analyze', { method: 'POST', body: data, signal: AbortSignal.timeout(40_000) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.detail || 'Analysis failed. Try again.');
      renderResults(body);
      showStatus(status, 'Analysis complete.');
    } catch (error) {
      showStatus(status, error.name === 'TimeoutError' ? 'Analysis timed out. Try again.'
        : error instanceof TypeError ? 'Could not reach the service. Try again.' : error.message, true);
    } finally {
      state = 'idle';
      controls();
    }
  });

  window.addEventListener('pagehide', () => {
    recordingToken++;
    if (recorder?.state === 'recording') recorder.stop();
    releaseMicrophone();
    recorder = null;
    state = 'idle';
    picker.value = '';
    select(null);
  });
}
