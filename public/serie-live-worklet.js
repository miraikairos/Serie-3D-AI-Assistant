class SerieLiveMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(640);
    this.offset = 0;
    this.energy = 0;
  }
  process(inputs) {
    for (const sample of inputs[0]?.[0] || []) {
      const x = Math.max(-1, Math.min(1, sample));
      this.frame[this.offset++] = x < 0 ? x * 32768 : x * 32767;
      this.energy += x * x;
      if (this.offset === this.frame.length) {
        const pcm = this.frame.buffer;
        this.port.postMessage({ pcm, rms: Math.sqrt(this.energy / this.frame.length) }, [pcm]);
        this.frame = new Int16Array(640);
        this.offset = 0;
        this.energy = 0;
      }
    }
    return true;
  }
}
registerProcessor("serie-live-mic", SerieLiveMic);
