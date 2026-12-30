export type LiveVoice = "Leda" | "Despina";
type LiveMessage = {
  error?: string;
  setupComplete?: object;
  goAway?: object;
  serverContent?: {
    interrupted?: boolean;
    turnComplete?: boolean;
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    modelTurn?: { parts?: { inlineData?: { data?: string; mimeType?: string }; thought?: boolean }[] };
  };
};
export type LiveBridge = {
  liveAvailable: () => Promise<boolean>;
  liveOpen: (request: { id: string; voice: LiveVoice; memory: string }) => Promise<{ ok: boolean; error?: string; model?: string }>;
  liveAudio: (id: string, data: string) => void;
  liveEnd: (id: string) => void;
  liveClose: (id: string) => void;
  onLiveEvent: (callback: (id: string, data: LiveMessage) => void) => () => void;
};
type Options = {
  bridge: LiveBridge;
  voice: LiveVoice;
  signal: AbortSignal;
  memory: () => string;
  onArmed: () => void;
  onSpeech: () => void;
  onSpeechEnd: () => void;
  onAudio: (analyser: AnalyserNode) => void;
  onPlaying: (playing: boolean, finished: boolean) => void;
  onText: (text: string) => void;
  onTurn: (user: string, assistant: string) => void;
  onStatus: (status: string) => void;
};

const toBase64 = (pcm: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(pcm)));
function fromPCM(data: string, context: AudioContext) {
  const raw = atob(data);
  const samples = context.createBuffer(1, Math.floor(raw.length / 2), 24000);
  const channel = samples.getChannelData(0);
  for (let i = 0; i < channel.length; i++) {
    const n = raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8);
    channel[i] = (n & 32768 ? n - 65536 : n) / 32768;
  }
  return samples;
}

// Keep one local mic open; connect only on detected speech. Model VAD remains
// responsible for turn-taking. PCM audio is scheduled continuously, not converted
// into independent MP3/WAV clips, preserving natural speech cadence.
export async function runGeminiLive(o: Options): Promise<void> {
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    video: false,
  });
  let capture: AudioContext | undefined;
  let output: AudioContext | undefined;
  try {
    if (o.signal.aborted) return;
    capture = new AudioContext({ sampleRate: 16000 });
    output = new AudioContext();
    const ctx = capture, player = output;
    await Promise.all([ctx.resume(), player.resume(), ctx.audioWorklet.addModule("/serie-live-worklet.js")]);
    if (o.signal.aborted) return;
    if (ctx.sampleRate !== 16000) throw new Error("Live mic requires 16 kHz capture.");
    const source = ctx.createMediaStreamSource(mic);
    const node = new AudioWorkletNode(ctx, "serie-live-mic", { channelCount: 1, channelCountMode: "explicit" });
    const mute = ctx.createGain(); mute.gain.value = 0;
    const analyser = player.createAnalyser(); analyser.fftSize = 2048;
    analyser.connect(player.destination);
    await new Promise<void>((resolve, reject) => {
      let id = "", ready = false, done = false, speaking = false, waiting = false;
      let user = "", assistant = "", active = false, quiet = 0, evidence = 0, floor = 0.004;
      let started = 0, lastActivity = performance.now(), nextTime = 0, goAway = false;
      let pending: (ArrayBuffer | null)[] = [], ring: ArrayBuffer[] = [];
      const sources = new Set<AudioBufferSourceNode>();
      let turnDone = false;
      const stopPlayback = (finished: boolean) => {
        for (const s of sources) { s.onended = null; try { s.stop(); } catch {} s.disconnect(); }
        sources.clear(); nextTime = 0;
        if (speaking) { speaking = false; o.onPlaying(false, finished); }
      };
      const closeSession = () => {
        const old = id; id = ""; ready = false; waiting = false; pending = [];
        goAway = false; user = ""; assistant = ""; turnDone = false;
        if (old) o.bridge.liveClose(old);
        o.onStatus("Standby");
      };
      const sendFrame = (pcm: ArrayBuffer) => {
        if (ready) o.bridge.liveAudio(id, toBase64(pcm));
        else {
          pending.push(pcm);
          if (pending.length > 320) finish(new Error("Live connection took too long. Please repeat."));
        }
      };
      const open = () => {
        if (id) return;
        id = crypto.randomUUID(); const current = id;
        started = performance.now();
        o.onStatus("Connecting");
        void o.bridge.liveOpen({ id, voice: o.voice, memory: o.memory() }).then(result => {
          if (done || id !== current) return;
          if (!result.ok) finish(new Error(result.error || "Gemini Live unavailable."));
        }).catch(() => { if (!done && id === current) finish(new Error("Gemini Live bridge unavailable.")); });
      };
      const play = (data: string) => {
        const buffer = fromPCM(data, player);
        if (!buffer.length) return;
        if (nextTime - player.currentTime > 15) { finish(new Error("Live playback backlog exceeded 15 seconds.")); return; }
        const s = player.createBufferSource(); s.buffer = buffer; s.connect(analyser);
        nextTime = Math.max(nextTime, player.currentTime + 0.035);
        sources.add(s);
        s.onended = () => {
          sources.delete(s); s.disconnect();
          if (!sources.size && turnDone) stopPlayback(true);
        };
        if (!speaking) { speaking = true; o.onAudio(analyser); o.onPlaying(true, false); }
        s.start(nextTime); nextTime += buffer.duration;
      };
      const unsub = o.bridge.onLiveEvent((eventId, msg) => {
        if (done || eventId !== id) return;
        lastActivity = performance.now();
        if (msg.error) { finish(new Error(msg.error)); return; }
        if (msg.setupComplete) {
          ready = true; o.onStatus("Listening");
          for (const frame of pending) {
            if (frame) o.bridge.liveAudio(id, toBase64(frame)); else o.bridge.liveEnd(id);
          }
          pending = [];
        }
        if (msg.goAway) goAway = true;
        const c = msg.serverContent;
        if (!c) return;
        if (c.interrupted) {
          stopPlayback(false); assistant = ""; turnDone = false;
          o.onText("");
        }
        if (c.inputTranscription?.text) user += c.inputTranscription.text;
        if (c.outputTranscription?.text) { assistant += c.outputTranscription.text; o.onText(assistant); }
        for (const part of c.modelTurn?.parts || []) {
          if (!part.thought && part.inlineData?.data && part.inlineData.mimeType?.startsWith("audio/pcm")) {
            turnDone = false;
            try { play(part.inlineData.data); } catch { finish(new Error("Invalid Live audio.")); return; }
          }
        }
        if (c.turnComplete) {
          waiting = false; turnDone = true;
          if (user.trim() || assistant.trim()) o.onTurn(user.trim(), assistant.trim());
          user = ""; assistant = "";
          if (!sources.size) stopPlayback(true);
        }
      });
      const interval = setInterval(() => {
        if (done) return;
        const now = performance.now();
        if (id && !active && !waiting && !speaking && (goAway || now - started > 8 * 60_000 || now - lastActivity > 45000)) closeSession();
        if (id && waiting && !active && !speaking && now - lastActivity > 30000) finish(new Error("Live response timed out. Please repeat."));
      }, 250);
      const abort = () => finish();
      const ended = () => finish(new Error("Microphone disconnected."));
      function finish(error?: Error) {
        if (done) return;
        done = true;
        clearInterval(interval); unsub(); closeSession(); stopPlayback(false);
        node.port.onmessage = null; node.port.close(); node.onprocessorerror = null;
        source.disconnect(); node.disconnect(); mute.disconnect(); analyser.disconnect();
        o.signal.removeEventListener("abort", abort);
        mic.getTracks().forEach(t => t.removeEventListener("ended", ended));
        o.onSpeechEnd();
        if (error) reject(error); else resolve();
      }
      node.port.onmessage = ({ data }: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
        if (done || o.signal.aborted) return;
        const { pcm, rms } = data;
        // Energy gate saves idle upload. Echo cancellation and a higher threshold
        // during playback help avoid false starts; use headphones when testing.
        const threshold = Math.max(speaking ? 0.022 : 0.008, Math.min(0.06, floor * (speaking ? 4 : 2.7)));
        const voiced = rms > threshold;
        if (!active) {
          ring.push(pcm); if (ring.length > 12) ring.shift();
          if (!speaking && !voiced) floor = Math.max(0.0015, floor * 0.96 + rms * 0.04);
          evidence = voiced ? evidence + 1 : Math.max(0, evidence - 1);
          if (evidence < (speaking ? 6 : 3)) return;
          active = true; waiting = true; quiet = 0; evidence = 0; turnDone = false;
          lastActivity = performance.now();
          o.onSpeech(); open();
          for (const frame of ring) sendFrame(frame);
          ring = [];
          return;
        }
        lastActivity = performance.now();
        sendFrame(pcm);
        quiet = rms > Math.max(0.005, floor * 1.7) ? 0 : quiet + 1;
        if (quiet >= 22) {
          active = false; waiting = !turnDone; quiet = 0; evidence = 0; o.onSpeechEnd();
          if (ready) o.bridge.liveEnd(id); else pending.push(null);
        }
      };
      node.onprocessorerror = () => finish(new Error("Live microphone processor failed."));
      mic.getAudioTracks().forEach(t => t.addEventListener("ended", ended));
      o.signal.addEventListener("abort", abort, { once: true });
      if (o.signal.aborted) { finish(); return; }
      try { source.connect(node); node.connect(mute); mute.connect(ctx.destination); o.onArmed(); o.onStatus("Standby"); }
      catch { finish(new Error("Live microphone setup failed.")); }
    });
  } finally {
    mic.getTracks().forEach(t => t.stop());
    if (capture) await capture.close().catch(() => {});
    if (output) await output.close().catch(() => {});
  }
}
