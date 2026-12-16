'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, fetchEvaluationReport } from '../lib/api';
import { AttributeMetrics, ConfusionMatrix, EvaluationReport } from '../lib/contracts';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; report: EvaluationReport };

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

function ConfusionTable({ title, matrix }: { title: string; matrix: ConfusionMatrix }) {
  if (matrix.labels.length === 0) {
    return (
      <div className="matrix-card">
        <h3>{title}</h3>
        <p className="small muted">No labeled samples recorded.</p>
      </div>
    );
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
                {matrix.labels.map((colLabel, colIndex) => (
                  <td key={colLabel} className="mono">
                    {matrix.counts[rowIndex]?.[colIndex] ?? 0}
                  </td>
                ))}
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
      <td className="mono">{formatPercent(metrics.coverage)}</td>
      <td className="mono">{formatPercent(metrics.accuracy)}</td>
      <td className="mono">{formatDecimal(metrics.macro_f1)}</td>
      <td className="mono">{formatDecimal(metrics.ece)}</td>
      <td className="mono">{formatDecimal(metrics.brier)}</td>
    </tr>
  );
}

export function EvaluationReportView() {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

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
      <section className="panel" role="status" aria-busy="true" aria-live="polite">
        <h2>Evaluation report</h2>
        <p className="muted">Loading aggregate measurements from /evaluation/report.json…</p>
      </section>
    );
  }

  if (state.kind === 'missing') {
    return (
      <section className="panel" aria-labelledby="missing-report-heading">
        <div className="panel-header">
          <h2 id="missing-report-heading">No evaluation report available</h2>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadReport()}>
            Check again
          </button>
        </div>
        <p>
          <code>GET /evaluation/report.json</code> returned <code>404</code>. Generate a real
          aggregate report from held-out datasets before viewing metrics here:
        </p>
        <pre className="code-block">
          <code>{`python -m scripts.prepare_fleurs
python -m scripts.prepare_vctk
python -m scripts.evaluate datasets/fleurs/manifest.csv datasets/vctk/manifest.csv --dataset "FLEURS + VCTK pilot" --variants --out reports/evaluation.json`}</code>
        </pre>
        <p className="small muted">
          In Docker Compose, mount the dataset and reports directories as documented in{' '}
          <code>docs/RUNBOOK.md</code>, or set <code>REPORT_PATH</code> to the generated JSON file.
        </p>
      </section>
    );
  }

  if (state.kind === 'error') {
    return (
      <section className="panel" role="alert">
        <h2>Unable to load evaluation report</h2>
        <p>{state.message}</p>
        <div className="button-row">
          <button type="button" className="btn btn-secondary" onClick={() => void loadReport()}>
            Retry
          </button>
        </div>
      </section>
    );
  }

  const { report } = state;
  const latencyEntries = Object.entries(report.latency_ms);

  return (
    <div className="stack-lg">
      <section className="panel" aria-labelledby="report-summary-heading">
        <div className="panel-header">
          <div>
            <h2 id="report-summary-heading">{report.dataset}</h2>
            <p className="small muted">
              Split: <span className="mono">{report.split}</span> · Generated:{' '}
              <span className="mono">{report.generated_at}</span>
            </p>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadReport()}>
            Refresh
          </button>
        </div>

        <dl className="meta-strip">
          <div>
            <dt>Evaluated clips</dt>
            <dd className="mono">{report.clip_count}</dd>
          </div>
          <div>
            <dt>Age MAE</dt>
            <dd className="mono">
              {report.age_mae.years !== null
                ? `${report.age_mae.years.toFixed(2)} yrs (n=${report.age_mae.count})`
                : `Unavailable (n=${report.age_mae.count})`}
            </dd>
          </div>
          <div>
            <dt>Analysis window</dt>
            <dd className="mono">{report.window_seconds} s</dd>
          </div>
          <div>
            <dt>Analysis errors</dt>
            <dd className="mono">{report.counts.analysis_errors}</dd>
          </div>
        </dl>
      </section>

      <section className="panel" aria-labelledby="attribute-metrics-heading">
        <div className="panel-header">
          <div>
            <h2 id="attribute-metrics-heading">Attribute metrics</h2>
            <p className="small muted">
              Coverage is answered divided by labeled clips. Accuracy, macro F1, ECE, and Brier
              score are measured over answered clips.
            </p>
          </div>
        </div>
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
      </section>

      <section className="panel" aria-labelledby="latency-heading">
        <div className="panel-header">
          <div>
            <h2 id="latency-heading">Stage latency</h2>
            <p className="small muted">Offline stage timings recorded in milliseconds.</p>
          </div>
        </div>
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
                </tr>
              </thead>
              <tbody>
                {latencyEntries.map(([stage, stats]) => (
                  <tr key={stage}>
                    <th scope="row" className="mono">
                      {stage}
                    </th>
                    <td className="mono">{stats.count}</td>
                    <td className="mono">{formatMilliseconds(stats.mean)}</td>
                    <td className="mono">{formatMilliseconds(stats.p50)}</td>
                    <td className="mono">{formatMilliseconds(stats.p95)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="confusion-heading">
        <div className="panel-header">
          <div>
            <h2 id="confusion-heading">Confusion matrices</h2>
            <p className="small muted">
              Rows are ground-truth labels; columns are predictions (including{' '}
              <code>unknown</code> abstentions).
            </p>
          </div>
        </div>
        <div className="matrix-grid">
          {ATTRIBUTE_TITLES.map(({ key, label }) => (
            <ConfusionTable
              key={key}
              title={label}
              matrix={report.attributes[key].confusion}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
