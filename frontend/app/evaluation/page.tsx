import { EvaluationReportView } from '../../components/evaluation-report';
import { PageHeader } from '../../components/ui';

export default function EvaluationPage() {
  return (
    <>
      <PageHeader
        title="Evaluation report"
        description="Aggregate coverage, accepted accuracy, calibration, confusion matrices, and stage latency from held-out evaluation runs."
      />
      <EvaluationReportView />
    </>
  );
}
