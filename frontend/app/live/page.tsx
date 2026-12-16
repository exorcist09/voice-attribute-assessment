import { LiveAnalyzer } from '../../components/live-analyzer';
import { PageHeader } from '../../components/ui';

export default function LivePage() {
  return (
    <>
      <PageHeader
        title="Live streaming analysis"
        description="Stream microphone audio in real time as 16 kHz mono PCM16 to receive progressive and final attribute estimates."
      />
      <LiveAnalyzer />
    </>
  );
}
