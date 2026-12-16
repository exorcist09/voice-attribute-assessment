'use client';

import { AnalyzeResponse, AttributeEstimate, AudioQuality } from '../lib/contracts';

interface EstimatesProps {
  result: AnalyzeResponse | null;
  heading?: string;
  stageLabel?: string;
  audioSeconds?: number | null;
}

const QUALITY_LABELS: Record<AudioQuality, string> = {
  good: 'Good',
  degraded: 'Degraded',
  insufficient: 'Insufficient',
};

const GENDER_LABELS: Record<string, string> = {
  female: 'Female',
  male: 'Male',
  unknown: 'Unknown',
};

function formatLanguagePrediction(code: string): string {
  if (code === 'unknown') {
    return 'Unknown';
  }
  try {
    const display = new Intl.DisplayNames(['en'], { type: 'language' });
    const name = display.of(code);
    if (name && name.toLowerCase() !== code.toLowerCase()) {
      return `${code} (${name})`;
    }
  } catch {
    // Keep canonical code if Intl.DisplayNames does not recognize it.
  }
  return code;
}

function formatPrediction(key: 'gender' | 'age_bracket' | 'language', value: string): string {
  if (value === 'unknown') {
    return 'Unknown';
  }
  if (key === 'gender') {
    return GENDER_LABELS[value] ?? value;
  }
  if (key === 'language') {
    return formatLanguagePrediction(value);
  }
  return value;
}

function formatConfidence(estimate: AttributeEstimate): string {
  if (estimate.prediction === 'unknown') {
    return `${estimate.confidence.toFixed(2)} (abstained)`;
  }
  return `${(estimate.confidence * 100).toFixed(1)}% (${estimate.confidence.toFixed(2)})`;
}

export function Estimates({
  result,
  heading = 'Estimates',
  stageLabel,
  audioSeconds = null,
}: EstimatesProps) {
  if (!result) {
    return (
      <section className="panel" aria-labelledby="estimates-heading">
        <div className="panel-header">
          <h2 id="estimates-heading">{heading}</h2>
        </div>
        <p className="muted">
          No estimates yet. Select or record an audio clip and run analysis to view predictions.
        </p>
      </section>
    );
  }

  const rows: Array<{
    key: 'gender' | 'age_bracket' | 'language';
    label: string;
    estimate: AttributeEstimate;
  }> = [
    { key: 'gender', label: 'Gender', estimate: result.gender },
    { key: 'age_bracket', label: 'Age bracket', estimate: result.age_bracket },
    { key: 'language', label: 'Language', estimate: result.language },
  ];

  return (
    <section className="panel" aria-labelledby="estimates-heading" aria-live="polite">
      <div className="panel-header">
        <div>
          <h2 id="estimates-heading">{heading}</h2>
          <p className="small muted">
            Confidence scores are <strong>uncalibrated</strong> acoustic estimates.
          </p>
        </div>
        {stageLabel ? <span className="badge badge-neutral">{stageLabel}</span> : null}
      </div>

      <dl className="meta-strip">
        <div>
          <dt>Audio quality</dt>
          <dd>
            <span className={`badge badge-quality-${result.audio_quality}`}>
              {QUALITY_LABELS[result.audio_quality]}
            </span>
          </dd>
        </div>
        <div>
          <dt>Processing time</dt>
          <dd className="mono">{result.processing_ms} ms</dd>
        </div>
        {audioSeconds !== null ? (
          <div>
            <dt>Session audio</dt>
            <dd className="mono">{audioSeconds.toFixed(1)} s</dd>
          </div>
        ) : null}
      </dl>

      {result.audio_quality === 'insufficient' ? (
        <div className="notice notice-warning" role="status">
          <strong>Insufficient speech detected.</strong> Record or upload a few seconds of clear
          speech with minimal background noise, then try again.
        </div>
      ) : null}

      {result.audio_quality === 'degraded' ? (
        <div className="notice notice-info" role="status">
          Audio quality is degraded (noise, clipping, or narrowband input). Uncertain attributes
          abstain as Unknown.
        </div>
      ) : null}

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Attribute</th>
              <th scope="col">Prediction</th>
              <th scope="col">Uncalibrated confidence</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, label, estimate }) => {
              const isUnknown = estimate.prediction === 'unknown';
              return (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>
                    <span className={isUnknown ? 'prediction-unknown' : 'prediction-value'}>
                      {formatPrediction(key, estimate.prediction)}
                    </span>
                  </td>
                  <td className="mono">{formatConfidence(estimate)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
