import { showStatus } from './app.js';

const labels = { gender: 'Gender', age_bracket: 'Age bracket', language: 'Language' };
const decimal = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const asNumber = value => Number.isFinite(value) ? decimal.format(value) : '—';
const asPercent = value => Number.isFinite(value) ? percent.format(value) : '—';

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function table(title, headings, rows) {
  const wrap = element('div');
  wrap.className = 'table-wrap';
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', title);
  const grid = element('table');
  grid.append(element('caption', title));
  const header = grid.createTHead().insertRow();
  for (const value of headings) {
    const cell = element('th', value);
    cell.scope = 'col';
    header.append(cell);
  }
  const body = grid.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    const label = element('th', values[0]);
    label.scope = 'row';
    row.append(label);
    for (const value of values.slice(1)) row.insertCell().textContent = value;
  }
  wrap.append(grid);
  return wrap;
}

function metricTable(title, metrics) {
  return table(title,
    ['Attribute', 'Labeled', 'Answered', 'Coverage', 'Accuracy', 'Macro F1', 'ECE', 'Brier'],
    Object.entries(labels).map(([attribute, title]) => {
      const item = metrics[attribute] || {};
      return [title, asNumber(item.labeled), asNumber(item.answered), asPercent(item.coverage),
        asPercent(item.accuracy), asPercent(item.macro_f1), asNumber(item.ece), asNumber(item.brier)];
    }));
}

export async function setupEvaluation() {
  const state = document.getElementById('report-state');
  const container = document.getElementById('report');
  try {
    const response = await fetch('/evaluation/report.json', { cache: 'no-store' });
    if (response.status === 404) {
      showStatus(state, 'No evaluation report is available. Run the evaluation harness to view results here.');
      return;
    }
    if (!response.ok) throw new Error('Could not load the evaluation report.');
    const report = await response.json();
    showStatus(state, `${report.dataset} · ${report.clip_count} analyzed clips and variants`);
    const results = element('section');
    results.className = 'panel';
    results.append(metricTable('Overall results', report.attributes));
    const age = report.age_mae;
    const note = element('p', age.count
      ? `Continuous age MAE was ${asNumber(age.years)} years over ${age.count} exact-age labels.`
      : 'Continuous age MAE is unavailable for this evaluation set.');
    note.className = 'hint';
    results.append(note);
    for (const [key, title] of Object.entries(labels)) {
      const matrix = report.attributes[key].confusion;
      if (!matrix.labels.length) continue;
      const details = element('details');
      details.append(element('summary', `${title} confusion matrix`));
      details.append(table(`${title} · actual by predicted`, ['Actual', ...matrix.labels],
        matrix.labels.map((label, index) => [label, ...matrix.counts[index]])));
      results.append(details);
    }
    container.append(results);
    const timing = element('section');
    timing.className = 'panel';
    timing.append(table('Warm processing latency', ['Stage', 'Samples', 'Mean (ms)', 'p50 (ms)', 'p95 (ms)'],
      Object.entries(report.latency_ms).map(([stage, summary]) => [stage.replaceAll('_', ' '),
        asNumber(summary.count), asNumber(summary.mean), asNumber(summary.p50), asNumber(summary.p95)])));
    container.append(timing);
  } catch (error) {
    container.replaceChildren();
    showStatus(state, 'Could not read the evaluation report.', true);
  }
}
