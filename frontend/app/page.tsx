import { ClipAnalyzer } from '../components/clip-analyzer';
import { PageHeader } from '../components/ui';

export default function HomePage() {
  return (
    <>
      <PageHeader
        title="Clip analysis"
        description="Upload an audio clip or record up to 10 seconds to estimate gender, adult age bracket, and spoken language."
      />
      <ClipAnalyzer />
    </>
  );
}
