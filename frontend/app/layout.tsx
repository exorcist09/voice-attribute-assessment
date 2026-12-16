import type { Metadata } from 'next';
import { JetBrains_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { SiteNav } from '../components/site-nav';
import './globals.css';

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Caller Attribute Inference · Local Speech Analysis',
  description:
    'Estimate gender, adult age bracket, and spoken language from uploaded or live-streamed speech.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${plusJakarta.variable} ${jetbrainsMono.variable}`}>
      <body>
        <a href="#main-content" className="skip-link">
          Skip to content
        </a>
        <header className="site-header">
          <div className="container header-inner">
            <div className="brand-block">
              <div className="brand-mark" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                  <rect x="2.5" y="9" width="2.5" height="6" rx="1.25" fill="currentColor" />
                  <rect x="7" y="5" width="2.5" height="14" rx="1.25" fill="currentColor" />
                  <rect x="11.5" y="3" width="2.5" height="18" rx="1.25" fill="currentColor" />
                  <rect x="16" y="7" width="2.5" height="10" rx="1.25" fill="currentColor" />
                  <rect x="20.5" y="10" width="2.5" height="4" rx="1.25" fill="currentColor" />
                </svg>
              </div>
              <div className="brand-text">
                <span className="brand-title">Caller Attribute Inference</span>
                <span className="brand-subtitle">Local acoustic inference · No audio persisted</span>
              </div>
            </div>

            <div className="header-controls">
              <SiteNav />
            </div>
          </div>
        </header>
        <main id="main-content" className="container main-content">
          {children}
        </main>
        <footer className="site-footer">
          <div className="container footer-inner">
            <span>On-device inference · Wav2Vec2 &amp; Whisper Tiny + Silero VAD</span>
            <span className="muted">Confidence scores are uncalibrated acoustic estimates</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
