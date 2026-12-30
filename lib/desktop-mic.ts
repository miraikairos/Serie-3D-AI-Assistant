import type { LiveBridge } from "./gemini-live";
// Desktop-only voice capture. No continuous upload: only a detected utterance
// is sent to the authenticated server-side transcription endpoint.
declare global {
  interface Window {
    serieDesktop?: Partial<LiveBridge> & {
      hide: () => void;
      runTask?: (text: string) => Promise<{ ok: boolean; message: string } | null>;
      cancelDraft?: (clearPending?: boolean) => void;
      toggleTop: () => void;
      onHidden: (callback: () => void) => () => void;
    };
  }
}

type Options = {
  signal: AbortSignal;
  onArmed: () => void;
  playbackActive?: () => boolean;
  onSpeech: () => void;
  onEnd: () => void;
};

// Serie audio worklet: only speech-start and final WAV cross to the UI thread.
export async function captureDesktopSpeech({ signal, onArmed, onSpeech, onEnd, playbackActive }: Options): Promise<Blob | null> {
  const media = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    video: false,
  });
  let context: AudioContext | null = null;
  try {
    if (signal.aborted) return null;
    context = new AudioContext();
    const ctx = context;
    await ctx.resume();
    if (signal.aborted) return null;
    await ctx.audioWorklet.addModule("/serie-mic-worklet.js");
    if (signal.aborted) return null;
    const source = ctx.createMediaStreamSource(media);
    let playing = playbackActive?.() ?? false;
    const node = new AudioWorkletNode(ctx, "serie-mic-worklet", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
      channelCount: 1, channelCountMode: "explicit",
      processorOptions: { playing },
    });
    const mute = ctx.createGain();
    mute.gain.value = 0;
    return await new Promise<Blob | null>((resolve, reject) => {
      let done = false;
      let active = false;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let playbackTimer: ReturnType<typeof setInterval> | undefined;
      const complete = (result: Blob | null, error?: Error) => {
        if (done) return;
        done = true;
        clearTimeout(idleTimer);
        clearInterval(playbackTimer);
        signal.removeEventListener("abort", cancel);
        for (const track of media.getTracks()) track.removeEventListener("ended", ended);
        node.port.onmessage = null;
        node.onprocessorerror = null;
        node.port.close();
        source.disconnect(); node.disconnect(); mute.disconnect();
        try { onEnd(); } catch (e) { reject(e); return; }
        if (error) reject(error); else resolve(result);
      };
      const cancel = () => complete(null);
      const ended = () => complete(null, new Error("Microphone disconnected."));
      idleTimer = setTimeout(() => { if (!active) complete(null); }, 45_000);
      // Only changes in playback state are sent across threads.
      playbackTimer = setInterval(() => {
        const next = playbackActive?.() ?? false;
        if (!done && next !== playing) {
          playing = next;
          node.port.postMessage({ type: "playback", playing });
        }
      }, 40);
      signal.addEventListener("abort", cancel, { once: true });
      for (const track of media.getTracks()) track.addEventListener("ended", ended);
      node.onprocessorerror = () => complete(null, new Error("Microphone audio processor failed."));
      node.port.onmessage = ({ data }) => {
        if (done) return;
        if (signal.aborted) { complete(null); return; }
        if (data?.type === "speech" && !active) {
          active = true;
          clearTimeout(idleTimer);
          onSpeech();
        } else if (data?.type === "result") {
          complete(data.buffer instanceof ArrayBuffer
            ? new Blob([data.buffer], { type: "audio/wav" }) : null);
        }
      };
      if (signal.aborted) { complete(null); return; }
      try {
        source.connect(node); node.connect(mute); mute.connect(ctx.destination);
        onArmed();
      } catch (error) {
        complete(null, error instanceof Error ? error : new Error(String(error)));
      }
    });
  } finally {
    media.getTracks().forEach(t => t.stop());
    if (context) void context.close().catch(() => {});
  }
}

export async function transcribeDesktopSpeech(blob: Blob, signal: AbortSignal): Promise<string> {
  const form = new FormData(); form.append("audio", blob, "speech.wav");
  const response = await fetch("/api/desktop-stt", { method: "POST", body: form, signal });
  if (!(response.headers.get("content-type") || "").includes("application/json")) {
    throw new Error("Desktop speech endpoint returned HTTP " + response.status + ". Check Next.js terminal.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Desktop transcription failed.");
  return typeof data.text === "string" ? data.text.trim() : "";
}
