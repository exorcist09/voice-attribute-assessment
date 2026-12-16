import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { SiteNav } from '../components/site-nav';
import './globals.css';

export const metadata: Metadata = {
  title: 'Caller Attribute Inference',
  description:
    'Estimate gender, adult age bracket, and spoken language from uploaded or live-streamed speech.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main-content" className="skip-link">
          Skip to content
        </a>
        <header className="site-header">
          <div className="container header-inner">
            <div className="brand-block">
              <span className="brand-title">Caller Attribute Inference</span>
              <span className="brand-subtitle">Local speech analysis</span>
            </div>
            <SiteNav />
          </div>
        </header>
        <main id="main-content" className="container main-content">
          {children}
        </main>
      </body>
    </html>
  );
}
