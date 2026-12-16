import { EvaluationReportView } from '../../components/evaluation-report';

export default function EvaluationPage() {
  return (
    <>
      <header className="page-header">
        <h1>Evaluation report</h1>
        <p>
          Aggregate coverage, accepted accuracy, calibration, confusion matrices, and stage latency
          from held-out evaluation runs.
        </p>
      </header>
      <EvaluationReportView />
    </>
  );
}
