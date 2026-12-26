// Serie expressive director: local, deterministic and safe across audio chunks.
import type { AnimationName } from "../components/Avatar";

const ACTIONS = new Set(["clap", "jump", "spin", "squat", "pose", "wave", "peace"]);

// Calm alternatives keep reactions from turning into a dance routine.
// Large actions such as Spin, Squat and ShowFullBody stay opt-in or idle.
const POOLS: Record<string, readonly AnimationName[]> = {
  neutral: ["LookAround", "Relax", "Thinking", "ModelPose"],
  happy: ["Blush", "PeaceSign", "Relax", "LookAround", "ShowFullBody"],
  shy: ["Blush", "LookAround", "Relax", "ModelPose"],
  sad: ["Sad", "Relax", "LookAround", "ModelPose"],
  surprised: ["Surprised", "LookAround", "Relax", "ModelPose"],
  thinking: ["Thinking", "LookAround", "Relax", "ModelPose"],
  greeting: ["Greeting", "PeaceSign", "Blush", "LookAround"],
  goodbye: ["Goodbye", "Blush", "Relax", "ModelPose"],
  angry: ["Angry", "LookAround", "ModelPose"],
  excited: ["Clapping", "Jump", "PeaceSign", "Blush", "Surprised", "ShowFullBody"],
  sleepy: ["Sleepy", "Relax", "ModelPose"],
  relaxed: ["Relax", "LookAround", "Sleepy", "ModelPose"],
  playful: ["PeaceSign", "Blush", "ShowFullBody", "Surprised", "LookAround", "Relax"],
};

export function phraseMood(mood: string, text: string, first: boolean): string {
  if (ACTIONS.has(mood)) return mood;
  if (!Object.prototype.hasOwnProperty.call(POOLS, mood)) mood = "neutral";
  if (mood !== "neutral" && mood !== "happy" && mood !== "playful") return mood;
  // Refine only generic positive/neutral moods with clear, spoken cues.
  // Do not select big actions by matching arbitrary user/API text.
  const s = text.trim().replace(/^[\s~✨♡]+/, "");
  if (/^(?:i(?:'m| am) (?:so )?sorry to hear|that sounds (?:really )?(?:hard|painful|upsetting)|oh no)\b/i.test(s)) return "sad";
  if (/^(?:aww|awww|you(?:'re| are) making me blush|that(?:'s| is) so sweet)\b/i.test(s)) return "shy";
  if (/^(?:wow|whoa|oh my gosh|really[?!])\b/i.test(s)) return "surprised";
  if (/^(?:congratulations|well done|you did it|hooray|yay|that's amazing)\b/i.test(s)) return "excited";
  if (first && /^(?:hey|hi|hello|good morning|good evening)\b/i.test(s)) return "greeting";
  if (/^(?:bye|goodbye|good night|goodnight|see you)\b/i.test(s)) return "goodbye";
  if (/^(?:hmm|let me think|let's see|good question)\b/i.test(s)) return "thinking";
  if (/^(?:thanks|thank you|anytime|you're welcome|of course)\b/i.test(s) && mood === "neutral") return "happy";
  return mood;
}

export class SpeechGestureDirector {
  private cursors = new Map<string, number>();
  private recent: AnimationName[] = [];
  private first = true;
  private tone = "neutral";
  private explicit = false;
  private chosen = 0;

  beginReply() {
    this.first = true;
    this.tone = "neutral";
    this.explicit = false;
    this.chosen = 0;
  }

  observe(mood: string, text: string) {
    const initial = this.first;
    this.first = false;
    this.tone = phraseMood(mood, text, initial);
    this.explicit = ACTIONS.has(mood);
    return { tone: this.tone, initial };
  }

  next(available: (animation: AnimationName) => boolean): AnimationName | null {
    if (this.first || this.explicit) return null;
    // Greeting/farewell should not repeat halfway through one spoken answer.
    const tone = this.chosen > 0 && (this.tone === "greeting" || this.tone === "goodbye")
      ? "neutral" : this.tone;
    const pool = POOLS[tone] ?? POOLS.neutral;
    const cursor = this.cursors.get(tone) ?? 0;
    let picked: AnimationName | null = null;
    for (let i = 0; i < pool.length; i++) {
      const index = (cursor + i) % pool.length;
      const candidate = pool[index];
      if (!available(candidate)) continue;
      // Prefer a real reaction. Reserve the calm pose for exhausted options.
      if (candidate === "ModelPose" || this.recent.includes(candidate)) continue;
      picked = candidate;
      this.cursors.set(tone, (index + 1) % pool.length);
      break;
    }
    // Reuse the least recent matching gesture if needed, but never
    // immediately repeat it when a different loaded gesture exists.
    if (!picked) {
      for (let i = 0; i < pool.length; i++) {
        const index = (cursor + i) % pool.length;
        const candidate = pool[index];
        if (candidate !== "ModelPose" && available(candidate) && candidate !== this.recent[0]) {
          picked = candidate;
          this.cursors.set(tone, (index + 1) % pool.length);
          break;
        }
      }
    }
    if (!picked && ["neutral", "happy", "playful", "greeting", "thinking"].includes(tone)) {
      picked = POOLS.neutral.find(candidate =>
        candidate !== "ModelPose" && available(candidate) && candidate !== this.recent[0]) ?? null;
    }
    if (!picked && available("ModelPose")) picked = "ModelPose";
    if (!picked) return null;
    this.chosen++;
    if (picked !== "ModelPose") {
      this.recent = [picked, ...this.recent].slice(0, 2);
    } else {
      // Resting turns gradually release the cooldown.
      this.recent = this.recent.slice(0, Math.max(0, this.recent.length - 1));
    }
    return picked;
  }
}
