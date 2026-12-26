

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { timingSafeEqual } from "node:crypto";

// Only the validated local HTTPS gateway can use the mobile exception.
// This secret is never included in a browser response or a public environment variable.
async function authorizedMobileGateway(request: Request): Promise<boolean> {
  const supplied = request.headers.get("x-serie-mobile-token");
  if (!supplied || !/^[a-f0-9]{64}$/.test(supplied)) return false;
  try {
    const tokenPath = join(process.env.LOCALAPPDATA || homedir(), "SerieMobile", "gateway-token");
    const expected = (await readFile(tokenPath, "utf8")).trim();
    return /^[a-f0-9]{64}$/.test(expected) &&
      timingSafeEqual(Buffer.from(supplied, "hex"), Buffer.from(expected, "hex"));
  } catch { return false; }
}

// Groq-first microphone; local Whisper is used only for quota cooldown.
let groqMicUntil = 0;
function micRetryMs(response: Response) {
  const header = response.headers.get("retry-after");
  if (!header) return 60_000;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.max(5_000, Math.min(86_400_000, ms)) : 60_000;
}
async function localWhisper(file: File, request: Request): Promise<Response> {
  try {
    const response = await fetch("http://127.0.0.1:5001/transcribe", {
      method: "POST",
      headers: {"Content-Type": "audio/wav"},
      body: await file.arrayBuffer(),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(45_000)]),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) return Response.json({
      error: "Local Whisper failed. Check the whisper_stt.py terminal.",
    }, {status: 502});
    const result = await response.json() as { text?: string };
    return Response.json({text: typeof result.text === "string" ? result.text.trim().slice(0, 2000) : ""});
  } catch {
    return Response.json({
      error: "Local Whisper unavailable or timed out. Start whisper_stt.py.",
    }, {status: 503});
  }
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  // Desktop uses its original same-origin loopback check. Mobile requests
  // are accepted only after the dedicated gateway validates the LAN origin.
  const localDesktop = ["localhost", "127.0.0.1"].includes(url.hostname) &&
    request.headers.get("origin") === url.origin;
  if (!localDesktop && !(await authorizedMobileGateway(request))) {
    return Response.json({ error: "Desktop transcription is local-only. Start the Serie mobile HTTPS gateway for phone input." }, { status: 403 });
  }
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key || key.includes("YOUR_")) {
    return Response.json({ error: "Set GROQ_API_KEY in .env.local to use desktop mic." }, { status: 503 });
  }
  const max = 3 * 1024 * 1024;
  if (Number(request.headers.get("content-length") || 0) > max) {
    return Response.json({ error: "Speech clip is too long." }, { status: 413 });
  }
  try {
    const body = await request.formData();
    const file = body.get("audio");
    if (!(file instanceof File) || file.size < 48 || file.size > max || file.type !== "audio/wav") {
      return Response.json({ error: "Invalid speech clip." }, { status: 400 });
    }
    if (Date.now() < groqMicUntil) return await localWhisper(file, request);
    const form = new FormData();
    form.append("file", file, "speech.wav");
    form.append("model", "whisper-large-v3-turbo");
    form.append("response_format", "verbose_json");
    const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: "Bearer " + key },
      body: form, signal: AbortSignal.any([request.signal, AbortSignal.timeout(22_000)]),
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status === 429) {
        groqMicUntil = Date.now() + micRetryMs(response);
        console.info("Groq mic quota exhausted; using local Whisper.");
        await response.body?.cancel().catch(() => {});
        return await localWhisper(file, request);
      }
      return Response.json({ error: "Groq speech recognition is unavailable." }, { status: 502 });
    }
    const result = await response.json() as {
      text?: string; segments?: Array<{ no_speech_prob?: number }>;
    };
    if (result.segments?.length && result.segments.every(s => (s.no_speech_prob ?? 0) > 0.7)) {
      return Response.json({ text: "" });
    }
    const text = (result.text || "").trim().slice(0, 2000);
    console.log("Groq heard:", text || "(empty)");
    return Response.json({ text });
  } catch {
    return Response.json({ error: "Could not transcribe the microphone audio." }, { status: 502 });
  }
}
