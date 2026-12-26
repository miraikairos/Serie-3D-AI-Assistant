// Runs on the Web Audio rendering thread; no audio is sent until an utterance ends.
function encodeWav(chunks) {
  const count = chunks.reduce((n, c) => n + c.length, 0);
  const buffer = new ArrayBuffer(44 + count * 2);
  const v = new DataView(buffer);
  const tag = (i, s) => {
    for (let n = 0; n < s.length; n++) v.setUint8(i + n, s.charCodeAt(n));
  };
  tag(0, "RIFF"); v.setUint32(4, 36 + count * 2, true); tag(8, "WAVE");
  tag(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true);
  v.setUint16(34, 16, true); tag(36, "data"); v.setUint32(40, count * 2, true);
  let i = 44;
  for (const c of chunks) for (let j = 0; j < c.length; j++) {
    const x = Math.max(-1, Math.min(1, c[j]));
    v.setInt16(i, x < 0 ? x * 32768 : x * 32767, true); i += 2;
  }
  return buffer;
}

class SerieMicProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.playing = !!options.processorOptions?.playing;
    this.frameSeconds = 2048 / sampleRate;
    this.ringMax = Math.ceil(0.75 / this.frameSeconds);
    this.frame = new Float32Array(2048);
    this.offset = 0;
    this.active = false;
    this.done = false;
    // Serie mic noise guard v1
    this.baseline = 0.004;
    this.playbackTail = 0;
    this.startedNearPlayback = false;
    this.evidence = this.voiced = this.quiet = this.captured = 0;
    this.ring = [];
    this.chunks = [];
    this.port.onmessage = ({data}) => {
      if (data?.type === "playback") this.playing = !!data.playing;
    };
  }
  finish(chunks) {
    this.done = true;
    if (chunks) {
      const buffer = encodeWav(chunks);
      this.port.postMessage({type: "result", buffer}, [buffer]);
    } else this.port.postMessage({type: "result", buffer: null});
    this.ring = [];
    this.chunks = [];
  }
  detect(input) {
    const dt = this.frameSeconds;
    let energy = 0;
    for (let i = 0; i < input.length; i++) energy += input[i] * input[i];
    const rms = Math.sqrt(energy / input.length);
    // Echo can linger briefly after the player stops.
    this.playbackTail = this.playing ? 0.28 : Math.max(0, this.playbackTail - dt);
    const playing = this.playing || this.playbackTail > 0;
    const onset = Math.max(playing ? 0.020 : 0.008,
      Math.min(0.055, this.baseline * (playing ? 3.8 : 2.6)));
    const sustain = Math.max(playing ? 0.012 : 0.005,
      Math.min(0.035, this.baseline * 1.7));
    if (!this.active) {
      this.ring.push(input);
      if (this.ring.length > this.ringMax) this.ring.shift();
      const speech = rms > onset;
      this.evidence = Math.max(0, this.evidence + (speech ? dt : -dt * 0.8));
      if (!speech && !playing)
        this.baseline = Math.max(0.0015, this.baseline * 0.96 + rms * 0.04);
      // A short noise spike is not enough to start an utterance.
      if (this.evidence >= (playing ? 0.27 : 0.17)) {
        this.active = true;
        this.startedNearPlayback = playing;
        this.voiced = this.evidence;
        this.quiet = 0;
        this.chunks = this.ring;
        this.ring = [];
        this.captured = this.chunks.length * dt;
        this.port.postMessage({type: "speech"});
      }
      return;
    }
    this.chunks.push(input);
    this.captured += dt;
    if (rms > sustain) { this.voiced += dt; this.quiet = 0; }
    else this.quiet += dt;
    if (this.quiet >= 0.88 || this.captured >= 18) {
      const trim = Math.max(0, Math.floor((this.quiet - 0.25) / dt));
      const kept = trim ? this.chunks.slice(0, -trim) : this.chunks;
      const minimumVoiced = this.startedNearPlayback ? 0.32 : 0.22;
      this.finish(this.voiced >= minimumVoiced && kept.length ? kept : null);
    }
  }
  process(inputs) {
    if (this.done) return false;
    const input = inputs[0]?.[0];
    if (!input) return true;
    let i = 0;
    // Preserve the former 2048-sample detector timing even with smaller audio quanta.
    while (i < input.length && !this.done) {
      const n = Math.min(input.length - i, this.frame.length - this.offset);
      this.frame.set(input.subarray(i, i + n), this.offset);
      i += n;
      this.offset += n;
      if (this.offset === this.frame.length) {
        const frame = this.frame;
        this.frame = new Float32Array(2048);
        this.offset = 0;
        this.detect(frame);
      }
    }
    // Outputs stay silent; the graph is connected only to keep capture active.
    return !this.done;
  }
}
registerProcessor("serie-mic-worklet", SerieMicProcessor);
