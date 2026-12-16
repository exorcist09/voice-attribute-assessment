import { setupClip } from './clip.js';
import { setupLive } from './live.js';
import { setupEvaluation } from './evaluation.js';

const path = location.pathname.replace(/\/$/, '') || '/';
const view = path === '/live' ? 'live' : path === '/evaluation' ? 'evaluation' : 'clip';
document.querySelector(`[data-view="${view}"]`).hidden = false;
document.querySelector(`nav a[href="${path}"]`)?.setAttribute('aria-current', 'page');
document.getElementById('workspace').hidden = view === 'evaluation';

if (view === 'clip') setupClip();
if (view === 'live') setupLive();
if (view === 'evaluation') setupEvaluation();

export function showStatus(element, message, isError = false) {
  element.textContent = message;
  element.toggleAttribute('data-error', isError);
}

export function resetResults() {
  document.getElementById('result-empty').hidden = false;
  document.getElementById('result-detail').hidden = true;
  document.getElementById('result-title').textContent = 'Estimates';
}

export function renderResults(result, title = 'Estimates') {
  document.getElementById('result-title').textContent = title;
  document.getElementById('result-empty').hidden = true;
  for (const key of ['gender', 'age_bracket', 'language']) {
    const { prediction, confidence } = result[key];
    const estimate = document.getElementById(key);
    let label = prediction === 'unknown' ? 'Unknown' : prediction;
    if (key === 'language' && prediction !== 'unknown') {
      const name = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(prediction);
      if (name) label = `${name} (${prediction})`;
    } else if (key === 'gender') {
      label = label[0].toUpperCase() + label.slice(1);
    }
    estimate.textContent = label;
    if (prediction !== 'unknown') {
      const score = document.createElement('span');
      score.textContent = `${Math.round(confidence * 100)}% confidence`;
      estimate.append(score);
    }
  }
  document.getElementById('quality').textContent = result.audio_quality;
  document.getElementById('processing').textContent = `${result.processing_ms} ms`;
  document.getElementById('result-note').textContent = result.audio_quality === 'insufficient'
    ? 'Try at least a few seconds of clear speech.' : 'Confidence scores are uncalibrated.';
  document.getElementById('result-detail').hidden = false;
}

export function microphoneError(error) {
  if (error?.name === 'NotAllowedError') return 'Microphone access was denied. Allow access in your browser and try again.';
  if (error?.name === 'NotFoundError') return 'No microphone was found.';
  return 'Could not start the microphone. Check your device and try again.';
}
