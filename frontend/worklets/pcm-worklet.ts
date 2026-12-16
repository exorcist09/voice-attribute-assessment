declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}

declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;

declare const sampleRate: number;

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 1600; // 100 ms at 16 kHz (3200 bytes)

type WorkletControlMessage = {
  type: 'flush';
};

class Pcm16WorkletProcessor extends AudioWorkletProcessor {
  private tail: number[] = [];
  private cursor = 0;
  private lpState = 0;
  private hasLpState = false;
  private outBuffer = new Int16Array(CHUNK_SAMPLES);
  private outIndex = 0;
  private stopped = false;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<WorkletControlMessage>) => {
      if (event.data?.type === 'flush') {
        this.flush();
      }
    };
  }

  private pushSample(sample: number): void {
    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
    const pcm = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    this.outBuffer[this.outIndex] = pcm;
    this.outIndex += 1;
    if (this.outIndex >= CHUNK_SAMPLES) {
      this.emitChunk();
    }
  }

  private emitChunk(): void {
    if (this.outIndex === 0) {
      return;
    }
    const slice = this.outBuffer.slice(0, this.outIndex);
    this.outIndex = 0;
    this.port.postMessage({ type: 'audio', buffer: slice.buffer }, [slice.buffer]);
  }

  private flush(): void {
    if (this.tail.length === 1 && this.cursor < 0.5) {
      this.pushSample(this.tail[0]);
    }
    this.tail = [];
    this.cursor = 0;
    this.emitChunk();
    this.stopped = true;
    this.port.postMessage({ type: 'flushed' });
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.stopped) {
      return false;
    }
    const input = inputs[0];
    if (!input || input.length === 0 || input[0].length === 0) {
      return true;
    }

    const channels = input.length;
    const frameCount = input[0].length;
    const inputRate = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : TARGET_SAMPLE_RATE;

    if (inputRate === TARGET_SAMPLE_RATE) {
      for (let i = 0; i < frameCount; i += 1) {
        let mono = 0;
        for (let ch = 0; ch < channels; ch += 1) {
          mono += input[ch][i] ?? 0;
        }
        this.pushSample(mono / channels);
      }
      return true;
    }

    const combined: number[] = this.tail.slice();
    const shouldPrefilter = inputRate > TARGET_SAMPLE_RATE;
    const wc = shouldPrefilter ? (2 * Math.PI * 7200) / inputRate : 0;
    const alpha = shouldPrefilter ? wc / (1 + wc) : 1;

    for (let i = 0; i < frameCount; i += 1) {
      let mono = 0;
      for (let ch = 0; ch < channels; ch += 1) {
        mono += input[ch][i] ?? 0;
      }
      mono /= channels;
      if (shouldPrefilter) {
        if (!this.hasLpState) {
          this.lpState = mono;
          this.hasLpState = true;
        } else {
          this.lpState += alpha * (mono - this.lpState);
        }
        combined.push(this.lpState);
      } else {
        combined.push(mono);
      }
    }

    const step = inputRate / TARGET_SAMPLE_RATE;
    while (this.cursor + 1 < combined.length) {
      const idx = Math.floor(this.cursor);
      const frac = this.cursor - idx;
      const sample = combined[idx] + frac * (combined[idx + 1] - combined[idx]);
      this.pushSample(sample);
      this.cursor += step;
    }

    const consumed = Math.min(combined.length, Math.floor(this.cursor));
    this.tail = combined.slice(consumed);
    this.cursor -= consumed;
    return true;
  }
}

registerProcessor('pcm16-worklet', Pcm16WorkletProcessor);

export {};
