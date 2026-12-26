import { KokoroTTS } from "kokoro-js";

type WorkerRequest =
  | { id: number; type: "warmup" }
  | { id: number; type?: "speak"; text: string };

// This file runs in a dedicated Web Worker, not Window. Keep the worker
// typing narrow because the existing Next.js tsconfig targets the DOM.
const workerScope = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

let ttsPromise: Promise<KokoroTTS> | null = null;

async function getTts(): Promise<KokoroTTS> {
  if (!ttsPromise) {
    ttsPromise = KokoroTTS.from_pretrained(
      "onnx-community/Kokoro-82M-v1.0-ONNX",
      {
       dtype: "q8",
device: "wasm",
      }
    ).catch((error) => {
      ttsPromise = null;
      throw error;
    });
  }

  return ttsPromise;
}

async function handleMessage(event: MessageEvent<WorkerRequest>) {
  const { id } = event.data;

  try {
    const loadStart = performance.now();
    const tts = await getTts();
    const loadTime = performance.now() - loadStart;

    if (event.data.type === "warmup") {
      workerScope.postMessage({
        id,
        ok: true,
        warmed: true,
        loadTime,
      });
      return;
    }

    const text = event.data.text.trim();

    if (!text) {
      workerScope.postMessage({
        id,
        ok: false,
        error: "No text to speak.",
      });
      return;
    }

    const speechStart = performance.now();

    const result = await tts.generate(text, {
      voice: "af_heart",
      speed: 1.0,
    });

    const generationTime = performance.now() - speechStart;
    const audio = await result.toBlob().arrayBuffer();

    console.log(
      `Kokoro: load ${loadTime.toFixed(0)}ms, ` +
      `speech ${generationTime.toFixed(0)}ms`
    );

    workerScope.postMessage(
      {
        id,
        ok: true,
        audio,
        loadTime,
        generationTime,
      },
      [audio]
    );
  } catch (error) {
    workerScope.postMessage({
      id,
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : "Kokoro speech generation failed.",
    });
  }
}

let queue = Promise.resolve();
workerScope.onmessage = (event: MessageEvent<WorkerRequest>) => {
  queue = queue.then(() => handleMessage(event)).catch(console.error);
};
