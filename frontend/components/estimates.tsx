'use client';

import { AnalyzeResponse, AttributeEstimate, AudioQuality } from '../lib/contracts';
import {
  AlertIcon,
  AudioWaveIcon,
  ClockIcon,
  GlobeIcon,
  SparkCheckIcon,
  UserIcon,
} from './icons';
import {
  BadgeTone,
  EmptyState,
  Notice,
  Panel,
  PanelHeader,
  ProgressBar,
  StatGrid,
  StatTile,
  StatusBadge,
} from './ui';

interface EstimatesProps {
  result: AnalyzeResponse | null;
  heading?: string;
  stageLabel?: string;
  audioSeconds?: number | null;
  isLoading?: boolean;
}

const QUALITY_META: Record<AudioQuality, { label: string; tone: BadgeTone }> = {
  good: { label: 'Good quality', tone: 'accent' },
  degraded: { label: 'Degraded quality', tone: 'warning' },
  insufficient: { label: 'Insufficient speech', tone: 'danger' },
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
      return `${code} · ${name}`;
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
  isLoading = false,
}: EstimatesProps) {
  if (isLoading && !result) {
    return (
      <Panel labelledBy="estimates-heading" busy>
        <PanelHeader
          title={heading}
          titleId="estimates-heading"
          subtitle="Decoding audio and running attribute estimators…"
          badge={
            <StatusBadge tone="info" icon={<span className="spinner" aria-hidden="true" />}>
              Analyzing
            </StatusBadge>
          }
        />

        <StatGrid>
          <StatTile
            label="Audio quality"
            value={<div className="skeleton-line" style={{ width: '96px', marginTop: '4px' }} />}
          />
          <StatTile
            label="Processing time"
            value={<div className="skeleton-line" style={{ width: '72px', marginTop: '4px' }} />}
          />
        </StatGrid>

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
              {['Gender', 'Age bracket', 'Language'].map((label) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>
                    <div className="skeleton-line" style={{ width: '108px' }} />
                  </td>
                  <td>
                    <div className="skeleton-line" style={{ width: '160px' }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    );
  }

  if (!result) {
    return (
      <Panel labelledBy="estimates-heading">
        <PanelHeader title={heading} titleId="estimates-heading" />
        <EmptyState
          icon={<AudioWaveIcon size={17} />}
          title="No estimates yet"
          description="Select or record an audio clip and run analysis to view gender, age bracket, and language predictions."
        />
      </Panel>
    );
  }

  const qualityInfo = QUALITY_META[result.audio_quality];
  const QualityIcon = result.audio_quality === 'good' ? SparkCheckIcon : AlertIcon;

  const rows: Array<{
    key: 'gender' | 'age_bracket' | 'language';
    label: string;
    estimate: AttributeEstimate;
    Icon: typeof UserIcon;
  }> = [
    { key: 'gender', label: 'Gender', estimate: result.gender, Icon: UserIcon },
    { key: 'age_bracket', label: 'Age bracket', estimate: result.age_bracket, Icon: ClockIcon },
    { key: 'language', label: 'Language', estimate: result.language, Icon: GlobeIcon },
  ];

  return (
    <Panel labelledBy="estimates-heading" live="polite">
      <PanelHeader
        title={heading}
        titleId="estimates-heading"
        subtitle={
          <>
            Confidence scores are <strong>uncalibrated</strong> acoustic estimates.
          </>
        }
        badge={stageLabel ? <StatusBadge tone="neutral">{stageLabel}</StatusBadge> : undefined}
      />

      <StatGrid>
        <StatTile
          label="Audio quality"
          value={
            <StatusBadge tone={qualityInfo.tone} icon={<QualityIcon size={13} />}>
              {qualityInfo.label}
            </StatusBadge>
          }
        />
        <StatTile label="Processing time" value={`${result.processing_ms} ms`} mono />
        {audioSeconds !== null ? (
          <StatTile label="Session audio" value={`${audioSeconds.toFixed(1)} s`} mono />
        ) : null}
        <StatTile
          label="Contact ID"
          value={`${result.contact_id.slice(0, 8)}…`}
          mono
          title={result.contact_id}
        />
      </StatGrid>

      {result.audio_quality === 'insufficient' ? (
        <Notice tone="warning" role="status">
          <strong>Insufficient speech detected.</strong> Record or upload a few seconds of clear
          speech with minimal background noise, then try again.
        </Notice>
      ) : null}

      {result.audio_quality === 'degraded' ? (
        <Notice tone="info" role="status">
          Audio quality is degraded (noise, clipping, or narrowband input). Uncertain attributes
          abstain as Unknown.
        </Notice>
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
            {rows.map(({ key, label, estimate, Icon }) => {
              const isUnknown = estimate.prediction === 'unknown';
              const pct = isUnknown ? 0 : Math.max(0, Math.min(100, estimate.confidence * 100));
              return (
                <tr key={key}>
                  <th scope="row">
                    <span className="attr-cell">
                      <Icon size={15} className="attr-icon" />
                      <span>{label}</span>
                    </span>
                  </th>
                  <td>
                    <span className={isUnknown ? 'prediction-unknown-pill' : 'prediction-pill'}>
                      {formatPrediction(key, estimate.prediction)}
                    </span>
                  </td>
                  <td>
                    <div className="confidence-cell">
                      <ProgressBar
                        value={pct}
                        tone={isUnknown ? 'muted' : 'accent'}
                        maxWidth="120px"
                      />
                      <span className="mono small">{formatConfidence(estimate)}</span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
