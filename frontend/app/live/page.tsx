import { LiveAnalyzer } from '../../components/live-analyzer';

export default function LivePage() {
  return (
    <>
      <header className="page-header">
        <h1>Live streaming analysis</h1>
        <p>
          Stream microphone audio in real time as 16 kHz mono PCM16 to receive progressive and
          final attribute estimates.
        </p>
      </header>
      <LiveAnalyzer />
    </>
  );
}
