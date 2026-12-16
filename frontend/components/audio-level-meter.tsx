'use client';

import { useEffect, useState } from 'react';

interface AudioLevelMeterProps {
  analyser: AnalyserNode | null;
  active: boolean;
  variant?: 'accent' | 'recording';
  barCount?: number;
}

const DEFAULT_IDLE_LEVELS = [0.18, 0.28, 0.4, 0.24, 0.48, 0.32, 0.22, 0.35, 0.26, 0.18];

export function AudioLevelMeter({
  analyser,
  active,
  variant = 'accent',
  barCount = 10,
}: AudioLevelMeterProps) {
  const [levels, setLevels] = useState<number[]>(() => DEFAULT_IDLE_LEVELS.slice(0, barCount));

  useEffect(() => {
    if (!active || !analyser) {
      setLevels(DEFAULT_IDLE_LEVELS.slice(0, barCount));
      return;
    }

    const buffer = new Uint8Array(analyser.frequencyBinCount);
    let rafId = 0;
    let lastUpdate = 0;

    const sample = (timestamp: number) => {
      if (timestamp - lastUpdate >= 65) {
        lastUpdate = timestamp;
        analyser.getByteFrequencyData(buffer);

        const next: number[] = [];
        const usableBins = Math.max(barCount, Math.floor(buffer.length * 0.45));
        const step = Math.max(1, Math.floor(usableBins / barCount));

        for (let i = 0; i < barCount; i += 1) {
          let sum = 0;
          for (let j = 0; j < step; j += 1) {
            sum += buffer[i * step + j] ?? 0;
          }
          const avg = sum / (step * 255);
          next.push(Math.min(1, Math.max(0.14, avg * 1.45)));
        }
        setLevels(next);
      }
      rafId = window.requestAnimationFrame(sample);
    };

    rafId = window.requestAnimationFrame(sample);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [active, analyser, barCount]);

  return (
    <div className="level-meter" aria-hidden="true">
      {levels.map((level, index) => {
        const heightPct = Math.round(level * 100);
        const barClass = active
          ? variant === 'recording'
            ? 'level-bar level-bar-recording'
            : 'level-bar level-bar-active'
          : 'level-bar';
        return (
          <span
            key={index}
            className={barClass}
            style={{ height: `${heightPct}%` }}
          />
        );
      })}
    </div>
  );
}
