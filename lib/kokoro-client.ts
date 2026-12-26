type WorkerResult = { id: number; ok: boolean; audio?: ArrayBuffer; error?: string };

export class KokoroClient {
  private id = 0;
  private pending = new Map<number, { resolve: (value: WorkerResult) => void; reject: (reason: Error) => void }>();
  private failed = false;
  constructor(private worker: Worker) {
    worker.onmessage = (event: MessageEvent<WorkerResult>) => {
      const job = this.pending.get(event.data.id);
      if (!job) return;
      this.pending.delete(event.data.id);
      if (event.data.ok) job.resolve(event.data);
      else job.reject(new Error(event.data.error || "Kokoro speech failed."));
    };
    worker.onerror = () => this.dispose();
    worker.onmessageerror = () => this.dispose();
  }
  get closed() { return this.failed; }
  request(type: "warmup" | "speak", text = "", signal?: AbortSignal): Promise<WorkerResult> {
    if (this.failed) return Promise.reject(new Error("Kokoro worker stopped."));
    if (signal?.aborted) return Promise.reject(new Error("Speech cancelled."));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
      };
      const onAbort = () => { cleanup(); reject(new Error("Speech cancelled.")); };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("Kokoro timed out. Check first-run model download or try again."));
        this.dispose();
      }, 180_000);
      this.pending.set(id, {
        resolve: value => { cleanup(); resolve(value); },
        reject: error => { cleanup(); reject(error); },
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      try { this.worker.postMessage({ id, type, text }); }
      catch { cleanup(); reject(new Error("Cannot send text to Kokoro.")); }
    });
  }
  async speak(text: string, signal: AbortSignal): Promise<Blob> {
    const result = await this.request("speak", text, signal);
    if (!result.audio) throw new Error("Kokoro did not return audio.");
    return new Blob([result.audio], { type: "audio/wav" });
  }
  dispose() {
    if (this.failed) return;
    this.failed = true;
    for (const job of [...this.pending.values()]) job.reject(new Error("Kokoro worker stopped."));
    this.worker.terminate();
  }
}
