export const MOODS = [
  "neutral", "happy", "shy", "sad", "surprised", "thinking",
  "greeting", "goodbye", "angry", "excited", "sleepy", "relaxed", "playful",
  "clap", "jump", "spin", "squat", "pose", "wave", "peace",
] as const;
export type Mood = (typeof MOODS)[number];

// Strip a model mood marker even if it arrives across multiple tokens.
export class MoodPrefix {
  mood: Mood = "neutral";
  private pending = "";
  private parsed = false;
  push(text: string, final = false): string {
    if (this.parsed) return text;
    this.pending += text;
    const start = this.pending.trimStart();
    if (!final && (!start || start === "[" || (start.startsWith("[[") && !start.includes("]]") && start.length < 32))) return "";
    const match = start.match(/^\[\[([a-z][a-z_-]{0,28})\]\]\s*/i);
    if (match) {
      const candidate = match[1].toLowerCase() as Mood;
      if (MOODS.includes(candidate)) this.mood = candidate;
    }
    this.parsed = true;
    const value = match ? start.slice(match[0].length) : this.pending;
    this.pending = "";
    return value;
  }
}

// Prefer natural sentence boundaries. For the first longer sentence, emit a
// short phrase at a word boundary to reduce first-audio latency.
export class SpeechChunker {
  private buffer = "";
  private first = true;
  push(text: string, final = false): string[] {
    this.buffer += text;
    const out: string[] = [];
    while (this.buffer.trim()) {
      const sentence = this.buffer.match(/[.!?]+["')\]]*(?=\s|$)|\n/);
      const cut = sentence && sentence.index !== undefined ? sentence.index + sentence[0].length : -1;
      const words = [...this.buffer.matchAll(/\S+\s+/g)];
      const target = this.first ? 8 : 22;
      const word = words[target - 1];
      const wordCut = word && word.index !== undefined ? word.index + word[0].length : -1;
      const boundary = cut >= 0 && (wordCut < 0 || cut <= wordCut) ? cut : wordCut;
      if (boundary < 0 && !final) break;
      const n = boundary >= 0 ? boundary : this.buffer.length;
      const chunk = this.buffer.slice(0, n).trim();
      this.buffer = this.buffer.slice(n);
      if (chunk) { out.push(chunk); this.first = false; }
    }
    if (final) this.buffer = "";
    return out;
  }
}

export class TextQueue {
  private values: string[] = [];
  private waiting: ((value: string | null) => void) | null = null;
  private closed = false;
  push(value: string) {
    if (this.closed) return;
    if (this.waiting) {
      const resolve = this.waiting;
      this.waiting = null;
      resolve(value);
    } else this.values.push(value);
  }
  next(): Promise<string | null> {
    if (this.values.length) return Promise.resolve(this.values.shift()!);
    if (this.closed) return Promise.resolve(null);
    return new Promise(resolve => { this.waiting = resolve; });
  }
  finish(discard = false) {
    this.closed = true;
    if (discard) this.values = [];
    this.waiting?.(null);
    this.waiting = null;
  }
}

export async function* readChatEvents<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as T;
      if (done) {
        if (pending.trim()) yield JSON.parse(pending) as T;
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
