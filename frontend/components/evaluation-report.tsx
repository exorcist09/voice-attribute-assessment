'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchEvaluationReport } from '../lib/api';
import { AttributeMetrics, ConfusionMatrix, EvaluationReport } from '../lib/contracts';
import { ChartBarIcon, RefreshIcon } from './icons';
import {
  Button,
  EmptyState,
  Panel,
  PanelHeader,
  ProgressBar,
  StatGrid,
  StatTile,
  StatusBadge,
} from './ui';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; report: EvaluationReport };

type BreakdownTab = 'condition' | 'quality';

const ATTRIBUTE_TITLES: Array<{
  key: 'gender' | 'age_bracket' | 'language';
  label: string;
}> = [
  { key: 'gender', label: 'Gender' },
  { key: 'age_bracket', label: 'Age bracket' },
  { key: 'language', label: 'Language' },
];

function formatPercent(value: number | null): string {
  if (value === null) {
    return 'Unavailable';
  }
  return `${(value * 100).toFixed(1)}%`;
}

function formatDecimal(value: number | null, digits = 3): string {
  if (value === null) {
    return 'Unavailable';
  }
  return value.toFixed(digits);
}

function formatMilliseconds(value: number | null): string {
  if (value === null) {
    return 'Unavailable';
  }
  return `${value.toFixed(1)} ms`;
}

function formatTimestamp(iso: string | undefined): string {
  if (!iso) {
    return 'Unknown';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function MetricBarCell({ value }: { value: number | null }) {
  if (value === null) {
    return <span className="muted">Unavailable</span>;
  }
  const pct = Math.max(0, Math.min(100, value * 100));
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: '124px' }}>
      <ProgressBar value={pct} maxWidth="64px" />
      <span className="mono">{pct.toFixed(1)}%</span>
    </div>
  );
}

function ConfusionTable({ title, matrix }: { title: string; matrix: ConfusionMatrix }) {
  if (matrix.labels.length === 0) {
    return (
      <div className="matrix-card">
        <h3>{title}</h3>
        <p className="small muted">No labeled samples recorded.</p>
      </div>
    );
  }

  let maxCount = 0;
  for (const row of matrix.counts) {
    for (const count of row) {
      if (count > maxCount) {
        maxCount = count;
      }
    }
  }

  return (
    <div className="matrix-card">
      <h3>{title}</h3>
      <div className="table-wrap">
        <table className="data-table matrix-table">
          <thead>
            <tr>
              <th scope="col">True \ Pred</th>
              {matrix.labels.map((label) => (
                <th key={label} scope="col" className="mono">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.labels.map((rowLabel, rowIndex) => (
              <tr key={rowLabel}>
                <th scope="row" className="mono">
                  {rowLabel}
                </th>
                {matrix.labels.map((colLabel, colIndex) => {
                  const count = matrix.counts[rowIndex]?.[colIndex] ?? 0;
                  const isDiagonal = rowIndex === colIndex && rowLabel !== 'unknown';
                  const intensity = maxCount > 0 && count > 0 ? 0.08 + (count / maxCount) * 0.24 : 0;
                  const className = [
                    'mono',
                    isDiagonal && count > 0 ? 'matrix-cell-diag' : '',
                    count === 0 ? 'matrix-cell-zero' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <td
                      key={colLabel}
                      className={className}
                      style={
                        intensity > 0
                          ? { backgroundColor: `rgba(13, 122, 108, ${intensity.toFixed(3)})` }
                          : undefined
                      }
                    >
                      {count}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function AttributeRow({ label, metrics }: { label: string; metrics: AttributeMetrics }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td className="mono">{metrics.labeled}</td>
      <td className="mono">{metrics.answered}</td>
      <td>
        <MetricBarCell value={metrics.coverage} />
      </td>
      <td>
        <MetricBarCell value={metrics.accuracy} />
      </td>
      <td className="mono">{formatDecimal(metrics.macro_f1)}</td>
      <td className="mono">{formatDecimal(metrics.ece)}</td>
      <td className="mono">{formatDecimal(metrics.brier)}</td>
    </tr>
  );
}

function StratifiedTable({
  groups,
}: {
  groups: Record<string, Record<string, AttributeMetrics>>;
}) {
  const entries = Object.entries(groups);
  if (entries.length === 0) {
    return <p className="small muted">No stratified entries recorded.</p>;
  }

  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Stratum</th>
            {ATTRIBUTE_TITLES.map(({ key, label }) => (
              <th key={key} scope="col">
                {label} (ans / acc)
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {entries.map(([groupName, attrs]) => (
            <tr key={groupName}>
              <th scope="row" className="mono">
                {groupName}
              </th>
              {ATTRIBUTE_TITLES.map(({ key }) => {
                const m = attrs[key];
                if (!m) {
                  return (
                    <td key={key} className="muted small">
                      —
                    </td>
                  );
                }
                return (
                  <td key={key} className="mono small">
                    {m.answered}/{m.labeled} · {formatPercent(m.accuracy)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function EvaluationReportView() {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>('condition');

  const loadReport = useCallback(async (signal?: AbortSignal) => {
    setState({ kind: 'loading' });
    try {
      const response = await fetchEvaluationReport(signal);
      if (signal?.aborted) {
        return;
      }
      if (response.status === 'missing') {
        setState({ kind: 'missing' });
      } else {
        setState({ kind: 'ready', report: response.report });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
      const message =
        error instanceof ApiError
          ? error.message
          : 'Failed to load evaluation metrics from /evaluation/report.json.';
      setState({ kind: 'error', message });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadReport(controller.signal);
    return () => controller.abort();
  }, [loadReport]);

  if (state.kind === 'loading') {
    return (
      <div className="stack-lg">
        <Panel role="status" busy live="polite">
          <PanelHeader
            title="Loading evaluation report…"
            subtitle="Fetching /evaluation/report.json"
            badge={
              <StatusBadge tone="info" icon={<span className="spinner" aria-hidden="true" />}>
                Loading
              </StatusBadge>
            }
          />
          <StatGrid>
            {Array.from({ length: 4 }).map((_, index) => (
              <StatTile
                key={index}
                label="Loading"
                value={<div className="skeleton-line" style={{ width: '96px', height: '1.1rem' }} />}
              />
            ))}
          </StatGrid>
        </Panel>
      </div>
    );
  }

  if (state.kind === 'missing') {
    return (
      <Panel labelledBy="missing-report-heading">
        <PanelHeader
          title="No evaluation report available"
          titleId="missing-report-heading"
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshIcon size={13} />}
              onClick={() => void loadReport()}
            >
              Check again
            </Button>
          }
        />
        <EmptyState
          icon={<ChartBarIcon size={17} />}
          title="Report JSON not found (404)"
          description="Generate an aggregate report from held-out datasets before viewing metrics here."
        />
        <pre className="code-block">
          <code>{`python -m scripts.prepare_fleurs
python -m scripts.prepare_vctk
python -m scripts.evaluate datasets/fleurs/manifest.csv datasets/vctk/manifest.csv --dataset "FLEURS + VCTK pilot" --variants --out reports/evaluation.json`}</code>
        </pre>
        <p className="small muted">
          In Docker Compose, mount the dataset and reports directories as documented in{' '}
          <code>docs/RUNBOOK.md</code>, or set <code>REPORT_PATH</code> to the generated JSON file.
        </p>
      </Panel>
    );
  }

  if (state.kind === 'error') {
    return (
      <Panel role="alert">
        <PanelHeader
          title="Unable to load evaluation report"
          subtitle={state.message}
          badge={<StatusBadge tone="danger">Error</StatusBadge>}
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshIcon size={14} />}
              onClick={() => void loadReport()}
            >
              Retry
            </Button>
          }
        />
      </Panel>
    );
  }

  const { report } = state;
  const latencyEntries = Object.entries(report.latency_ms);
  const maxP95 = latencyEntries.reduce((max, [, stats]) => {
    const val = stats.p95 ?? stats.mean ?? 0;
    return val > max ? val : max;
  }, 0);

  const hasConditions = report.by_condition && Object.keys(report.by_condition).length > 0;
  const hasQualities = report.by_quality && Object.keys(report.by_quality).length > 0;
  const activeBreakdownTab: BreakdownTab =
    breakdownTab === 'condition' && !hasConditions && hasQualities ? 'quality' : breakdownTab;
  const modelEntries = Object.entries(report.models ?? {});

  return (
    <div className="stack-lg">
      <Panel labelledBy="report-summary-heading">
        <PanelHeader
          title={report.dataset}
          titleId="report-summary-heading"
          subtitle={
            <>
              Split: <span className="mono">{report.split ?? 'test'}</span> · Generated:{' '}
              <span className="mono">{formatTimestamp(report.generated_at)}</span>
              {report.cpu || modelEntries.length > 0 ? (
                <div className="env-meta-row">
                  {report.cpu ? (
                    <span className="env-chip">
                      <strong>CPU:</strong> <span className="mono">{report.cpu}</span>
                    </span>
                  ) : null}
                  {typeof report.model_threads === 'number' ? (
                    <span className="env-chip">
                      <strong>Threads:</strong> <span className="mono">{report.model_threads}</span>
                    </span>
                  ) : null}
                  {modelEntries.map(([name, rev]) => (
                    <span key={name} className="env-chip" title={rev}>
                      <strong>{name}:</strong>{' '}
                      <span className="mono">{rev.length > 16 ? `${rev.slice(0, 12)}…` : rev}</span>
                    </span>
                  ))}
                </div>
              ) : null}
            </>
          }
          actions={
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshIcon size={13} />}
              onClick={() => void loadReport()}
            >
              Refresh
            </Button>
          }
        />

        <StatGrid>
          <StatTile label="Evaluated clips" value={report.clip_count} mono />
          <StatTile
            label="Age MAE"
            value={
              report.age_mae.years !== null
                ? `${report.age_mae.years.toFixed(2)} yrs (n=${report.age_mae.count})`
                : `Unavailable (n=${report.age_mae.count})`
            }
            mono
          />
          <StatTile label="Analysis window" value={`${report.window_seconds ?? 5} s`} mono />
          <StatTile label="Analysis errors" value={report.counts?.analysis_errors ?? 0} mono />
          {typeof report.cold_model_load_ms === 'number' && report.cold_model_load_ms > 0 ? (
            <StatTile
              label="Cold model load"
              value={`${(report.cold_model_load_ms / 1000).toFixed(1)} s`}
              mono
            />
          ) : null}
        </StatGrid>
      </Panel>

      <Panel labelledBy="attribute-metrics-heading">
        <PanelHeader
          title="Attribute metrics"
          titleId="attribute-metrics-heading"
          subtitle="Coverage is answered divided by labeled clips. Accuracy, macro F1, ECE, and Brier score are measured over answered clips."
        />
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Attribute</th>
                <th scope="col">Labeled</th>
                <th scope="col">Answered</th>
                <th scope="col">Coverage</th>
                <th scope="col">Accepted accuracy</th>
                <th scope="col">Macro F1</th>
                <th scope="col">ECE</th>
                <th scope="col">Brier score</th>
              </tr>
            </thead>
            <tbody>
              {ATTRIBUTE_TITLES.map(({ key, label }) => (
                <AttributeRow key={key} label={label} metrics={report.attributes[key]} />
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {hasConditions || hasQualities ? (
        <Panel labelledBy="stratified-heading">
          <PanelHeader
            title="Stratified performance"
            titleId="stratified-heading"
            subtitle="Answered / labeled counts and accepted accuracy across recording conditions and quality flags."
            actions={
              <div className="tab-strip" role="tablist" aria-label="Stratification dimension">
                {hasConditions ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeBreakdownTab === 'condition'}
                    className={
                      activeBreakdownTab === 'condition' ? 'tab-btn tab-btn-active' : 'tab-btn'
                    }
                    onClick={() => setBreakdownTab('condition')}
                  >
                    By condition
                  </button>
                ) : null}
                {hasQualities ? (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeBreakdownTab === 'quality'}
                    className={
                      activeBreakdownTab === 'quality' ? 'tab-btn tab-btn-active' : 'tab-btn'
                    }
                    onClick={() => setBreakdownTab('quality')}
                  >
                    By quality
                  </button>
                ) : null}
              </div>
            }
          />

          {activeBreakdownTab === 'condition' && report.by_condition ? (
            <StratifiedTable groups={report.by_condition} />
          ) : null}
          {activeBreakdownTab === 'quality' && report.by_quality ? (
            <StratifiedTable groups={report.by_quality} />
          ) : null}
        </Panel>
      ) : null}

      <Panel labelledBy="latency-heading">
        <PanelHeader
          title="Stage latency"
          titleId="latency-heading"
          subtitle="Offline stage timings recorded in milliseconds."
        />
        {latencyEntries.length === 0 ? (
          <p className="small muted">No stage latency entries recorded.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Stage</th>
                  <th scope="col">Count</th>
                  <th scope="col">Mean</th>
                  <th scope="col">p50</th>
                  <th scope="col">p95</th>
                  <th scope="col">p95 scale</th>
                </tr>
              </thead>
              <tbody>
                {latencyEntries.map(([stage, stats]) => {
                  const p95 = stats.p95 ?? stats.mean ?? 0;
                  const pct = maxP95 > 0 ? Math.min(100, (p95 / maxP95) * 100) : 0;
                  return (
                    <tr key={stage}>
                      <th scope="row" className="mono">
                        {stage}
                      </th>
                      <td className="mono">{stats.count}</td>
                      <td className="mono">{formatMilliseconds(stats.mean)}</td>
                      <td className="mono">{formatMilliseconds(stats.p50)}</td>
                      <td className="mono">{formatMilliseconds(stats.p95)}</td>
                      <td style={{ minWidth: '120px' }}>
                        <ProgressBar value={pct} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel labelledBy="confusion-heading">
        <PanelHeader
          title="Confusion matrices"
          titleId="confusion-heading"
          subtitle={
            <>
              Rows are ground-truth labels; columns are predictions (including{' '}
              <code>unknown</code> abstentions).
            </>
          }
        />
        <div className="matrix-grid">
          {ATTRIBUTE_TITLES.map(({ key, label }) => (
            <ConfusionTable
              key={key}
              title={label}
              matrix={report.attributes[key].confusion}
            />
          ))}
        </div>
      </Panel>
    </div>
  );
}
