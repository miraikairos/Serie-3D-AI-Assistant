import type { AnimationName } from "../components/Avatar";

export type SerieCommand = { kind: "stop" } | { kind: "animation"; name: AnimationName };
const clean = (text: string) => text.toLowerCase().replace(/[’']/g, "")
  .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();

// Strict whole-utterance commands: a conversation ABOUT jumping is not a command.
const actions: Array<[RegExp, AnimationName]> = [
  [/^(?:spin(?: around)?|turn around|(?:do )?(?:a )?(?:spin|twirl)|twirl(?: around)?)$/, "Spin"],
  [/^(?:jump(?: up)?|(?:do )?(?:a )?jump|hop)$/, "Jump"],
  [/^(?:clap(?: your hands)?|applaud|(?:do )?(?:some )?clapping)$/, "Clapping"],
  [/^(?:wave(?: your hand| at me| hello)?|say hi|say hello|greet me|(?:do )?(?:a )?greeting)$/, "Greeting"],
  [/^(?:wave goodbye|say goodbye|say bye|(?:do )?(?:a )?goodbye)$/, "Goodbye"],
  [/^(?:blush|act shy|look shy|(?:do )?(?:a )?blush)$/, "Blush"],
  [/^(?:pose(?: for me)?|(?:do|strike|show(?: me)?) (?:a |your )?(?:model )?pose|model pose)$/, "ModelPose"],
  [/^(?:show (?:me )?(?:your )?full body|show full body)$/, "ShowFullBody"],
  [/^(?:peace(?: sign)?|(?:do|make|show(?: me)?) (?:a |the )?peace sign|v sign)$/, "PeaceSign"],
  [/^(?:look around(?: you)?|look left and right)$/, "LookAround"],
  [/^(?:squat(?: down)?|(?:do )?(?:a )?squat)$/, "Squat"],
  [/^(?:relax|rest|take a break|act relaxed)$/, "Relax"],
  [/^(?:act sleepy|look sleepy|sleep|go to sleep|yawn|be sleepy)$/, "Sleepy"],
  [/^(?:act angry|look angry|be angry|get angry|make an angry face)$/, "Angry"],
  [/^(?:act sad|look sad|be sad|make a sad face)$/, "Sad"],
  [/^(?:act surprised|look surprised|be surprised|surprise me)$/, "Surprised"],
  [/^(?:think|act like youre thinking|look thoughtful|do a thinking pose)$/, "Thinking"],
];

export function parseSerieCommand(text: string): SerieCommand | null {
  const s = clean(text);

  // Avoid unwanted actions from negative commands.
  if (/\b(dont|do not|never)\b/.test(s)) {
    return null;
  }

  // Stop takes priority over other actions.
  if (/\b(stop|cancel|wait|pause|shut up|be quiet|hold on)\b/.test(s)) {
    return { kind: "stop" };
  }

  let best: { name: AnimationName; length: number } | null = null;

  for (const [pattern, name] of actions) {
    // Remove exact-sentence restrictions.
    const flexible = new RegExp(
      "\\b(?:" +
      pattern.source.replace(/^\^/, "").replace(/\$$/, "") +
      ")\\b",
      "i"
    );

    const match = s.match(flexible);

    if (match && (!best || match[0].length > best.length)) {
      best = { name, length: match[0].length };
    }
  }

  return best
    ? { kind: "animation", name: best.name }
    : null;
}

// Reject likely playback echo without dropping arbitrary new utterances.
// A single-word interruption is ignored only if the generated chunk is
// itself exactly that word.
export function resemblesPlayback(transcript: string, chunks: string[]): boolean {
  const t = clean(transcript);
  if (!t) return true;
  return chunks.some(chunk => {
    const c = clean(chunk);
    if (c === t) return true;
    return t.split(" ").length >= 2 && (" " + c + " ").includes(" " + t + " ");
  });
}
