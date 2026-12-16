import { ClipAnalyzer } from '../components/clip-analyzer';

export default function HomePage() {
  return (
    <>
      <header className="page-header">
        <h1>Clip analysis</h1>
        <p>
          Upload an audio clip or record up to 10 seconds to estimate gender, age bracket, and
          spoken language.
        </p>
      </header>
      <ClipAnalyzer />
    </>
  );
}
