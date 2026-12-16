const OUTPUT_RATE = 16000;
const BLOCK_SAMPLES = 1600;

class PCMEncoder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.width = sampleRate / OUTPUT_RATE;
    this.remaining = this.width;
    this.sum = 0;
    this.size = 0;
    this.block = new DataView(new ArrayBuffer(BLOCK_SAMPLES * 2));
    this.active = true;
    this.port.onmessage = () => {
      this.active = false;
      this.sendBlock();
      this.port.postMessage({ flushed: true });
    };
  }

  sendBlock() {
    if (!this.size) return;
    const bytes = this.block.buffer.slice(0, this.size * 2);
    this.port.postMessage({ bytes }, [bytes]);
    this.size = 0;
  }

  process(inputs) {
    if (!this.active) return false;
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    for (const value of mono) {
      let available = 1;
      while (available > 1e-8) {
        const weight = Math.min(available, this.remaining);
        this.sum += value * weight;
        this.remaining -= weight;
        available -= weight;
        if (this.remaining < 1e-8) {
          const scaled = Math.max(-32768, Math.min(32767, Math.round(this.sum / this.width * 32768)));
          this.block.setInt16(this.size++ * 2, scaled, true);
          if (this.size === BLOCK_SAMPLES) this.sendBlock();
          this.sum = 0;
          this.remaining = this.width;
        }
      }
    }
    return true;
  }
}

registerProcessor('pcm-encoder', PCMEncoder);
