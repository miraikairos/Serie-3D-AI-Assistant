"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import dynamic from "next/dynamic";
import type { ChatEvent } from "@/lib/chat-router";
import { MoodPrefix, SpeechChunker, TextQueue, readChatEvents, type Mood } from "@/lib/speech-stream";
import { KokoroClient } from "@/lib/kokoro-client";
import { captureDesktopSpeech, transcribeDesktopSpeech } from "@/lib/desktop-mic";
import { runGeminiLive, type LiveVoice, type LiveBridge } from "@/lib/gemini-live";
import { parseSerieCommand, resemblesPlayback } from "@/lib/serie-commands";

import type {
  AnimationCommand,
  AnimationName,
} from "@/components/Avatar";

const AvatarLoader = dynamic(
  () => import("@/components/AvatarLoader"),
  { ssr: false }
);

type Message = {
  role: "user" | "assistant";
  content: string;
};

type SpeechRecognitionResultLike = {
  transcript: string;
};

type SpeechRecognitionEventLike = {
  results: ArrayLike<ArrayLike<SpeechRecognitionResultLike> & { isFinal: boolean }>;
};

type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

const HISTORY_KEY = "anime-assistant-history-v1";
const GREETING: Message = {
  role: "assistant",
  content: "Hey, Boss! It's Serie. What would you like to do today?",
};
const USE_REMOTE_TTS = process.env.NEXT_PUBLIC_TTS_ENGINE === "gpt-sovits";
const USE_NATIVE_TTS =
  process.env.NEXT_PUBLIC_TTS_ENGINE === "native";
const MOOD_ANIMATION: Record<Mood, AnimationName> = {
  neutral: "ModelPose", happy: "Blush", shy: "Blush",
  sad: "Sad", surprised: "Surprised", thinking: "Thinking",
  greeting: "Greeting", goodbye: "Goodbye", angry: "Angry",
  excited: "Clapping", sleepy: "Sleepy", relaxed: "Relax",
  playful: "LookAround", clap: "Clapping", jump: "Jump",
  spin: "Spin", squat: "Squat", pose: "ShowFullBody",
  wave: "Greeting", peace: "PeaceSign",
};

const FULL_ACTIONS = new Set<Mood>(["clap", "jump", "spin", "squat", "pose", "wave", "peace"]);

function speechErrorMessage(code?: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone access is blocked. Click the lock icon in the address bar, allow the microphone, then try again.";
    case "no-speech":
      return "I didn't hear anything. Tap the mic and try again.";
    case "audio-capture":
      return "No microphone was found. Check that one is connected and enabled.";
    case "network":
      return "The speech service couldn't be reached. Check your internet connection (Brave doesn't support this; use Chrome or Edge).";
    default:
      return "Couldn't hear you. Please try again.";
  }
}

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([GREETING]);
  const messagesRef = useRef<Message[]>([GREETING]);
  const [historyReady, setHistoryReady] = useState(false);
  const [chatError, setChatError] = useState("");
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [voiceEnabled] = useState(true);
  const [listening, setListening] = useState(false);
  const [handsFree, setHandsFree] = useState(false);
  const [voiceLoading, setVoiceLoading] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [liveAvailable, setLiveAvailable] = useState(false);
  const [liveMode, setLiveMode] = useState<LiveVoice | "Standard">("Standard");
  const [liveStatus, setLiveStatus] = useState("Standby");
  const liveModeRef = useRef<LiveVoice | "Standard">("Standard");
  const liveCaptureRef = useRef<AbortController | null>(null);
  const liveMemoryRef = useRef("");
  useEffect(() => {
    let active = true;
    void window.serieDesktop?.liveAvailable?.().then(value => {
      if (active) setLiveAvailable(value);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  // Serie desktop mode is separate from the normal website.
  const [desktopMode, setDesktopMode] = useState<boolean | null>(null);
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);
  const [desktopChatOpen, setDesktopChatOpen] = useState(false);
  const [desktopTranscribing, setDesktopTranscribing] = useState(false);
  const [pokeBubble, setPokeBubble] = useState("");
  // Serie interrupt upgrade: arm the desktop mic even while speaking.
  const desktopCaptureRef = useRef<AbortController | null>(null);
  const [micCycle, setMicCycle] = useState(0);
  const micRetryAtRef = useRef(0);
  const recentPlaybackRef = useRef<{ text: string; at: number }[]>([]);
  const pokeTimesRef = useRef<number[]>([]);
  const lastAngryRef = useRef(-100000);
  const pokeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const desktop = !!window.serieDesktop ||
      new URLSearchParams(window.location.search).get("desktop") === "1";
    setDesktopMode(desktop);
    if (desktop) {
      document.documentElement.classList.add("serie-desktop");
      document.body.classList.add("serie-desktop");
      return () => {
        document.documentElement.classList.remove("serie-desktop");
        document.body.classList.remove("serie-desktop");
      };
    }
  }, []);

  // Live subtitle shown over the avatar while she speaks.
  const [subtitle, setSubtitle] = useState("");
  const subtitleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Keep the command state consistent with the Avatar animation type.
  const [animationCommand, setAnimationCommand] =
    useState<AnimationCommand>({
      name: "Blush",
      loop: false,
      id: 1,
    });

  const commandIdRef = useRef(1);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const startingMicRef = useRef(false);
  const handsFreeRef = useRef(false);
  const micAttemptRef = useRef(0);
  const micPermissionRef = useRef(false);
  const micSentRef = useRef(false);
  const sendMessageRef = useRef<((text: string) => Promise<void>) | null>(
    null
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const voiceAbortRef = useRef<AbortController | null>(null);
  const speechQueueRef = useRef<TextQueue | null>(null);
  const kokoroRef = useRef<KokoroClient | null>(null);
  const busyRef = useRef(false);
  const desktopTaskTurnRef = useRef(0);
  // Serie background document jobs v1
  const backgroundDraftRef = useRef<object | null>(null);
  const lastGeneratedDocumentAtRef = useRef(0);
  const draftFollowupRef = useRef<{ kind: "topic" | "confirm" | "writing-confirm" | "writing-location"; until: number } | null>(null);
  const draftStatusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [draftStatus, setDraftStatus] = useState<{ label: string; detail: string } | null>(null);
  const [draftWriting, setDraftWriting] = useState(false);
  const currentDraftVoiceRef = useRef(voiceEnabled);
  currentDraftVoiceRef.current = voiceEnabled;

  const showDraftStatus = useCallback((label: string, detail: string, persistent = false) => {
    if (draftStatusTimerRef.current) clearTimeout(draftStatusTimerRef.current);
    setDraftStatus({ label, detail });
    if (!persistent) draftStatusTimerRef.current = setTimeout(() => {
      if (!backgroundDraftRef.current) setDraftStatus(null);
      draftStatusTimerRef.current = null;
    }, 10000);
  }, []);
  const mountedRef = useRef(true);

  const getKokoro = useCallback(() => {
    if (!kokoroRef.current || kokoroRef.current.closed) {
      kokoroRef.current = new KokoroClient(
        new Worker(new URL("./kokoro.worker.ts", import.meta.url), { type: "module" })
      );
    }
    return kokoroRef.current;
  }, []);

  useEffect(() => {
    // User's local history stays in this browser, not a separate database.
    try {
      const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "null");
      if (Array.isArray(stored)) {
        const valid = stored.filter((m: Message | null) => m && ["user", "assistant"].includes(m.role) && typeof m.content === "string");
        if (valid.length) { messagesRef.current = valid.slice(-100); setMessages(messagesRef.current); }
      }
    } catch { /* storage unavailable */ }
    setHistoryReady(true);
  }, []);

  useEffect(() => {
    if (!historyReady || loading) return;
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(messages.slice(-100))); }
    catch { /* browser storage may be disabled */ }
  }, [messages, historyReady, loading]);

  // Serie tiny AI provider label
  const [lastAiProvider, setLastAiProvider] = useState<{ provider: string; model: string } | null>(null);

  useEffect(() => {
    if (USE_REMOTE_TTS || USE_NATIVE_TTS || !voiceEnabled) return;
    // Download and load the model before the first message if possible.
    try { void getKokoro().request("warmup").catch(() => {}); }
    catch { /* the first speech request can retry */ }
  }, [getKokoro, voiceEnabled]);

  const generateSpeech = useCallback(async (text: string, signal: AbortSignal): Promise<Blob> => {
    if (USE_NATIVE_TTS) {
  try {
    const response = await fetch("/api/native-tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal,
    });

    if (!response.ok) {
      throw new Error("Native TTS failed");
    }

    const audio = await response.blob();

    console.log("Using native Kokoro");
    return audio;

  } catch {
    if (signal.aborted) {
      throw new Error("Speech cancelled");
    }

    console.warn("Falling back to browser Kokoro");
    return getKokoro().speak(text, signal);
  }
}
    if (!USE_REMOTE_TTS) return getKokoro().speak(text, signal);
    // Preserve the previous custom voice option, but only when explicitly enabled.
    const response = await fetch("/api/tts", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }), signal,
    });
    if (!response.ok) throw new Error("GPT-SoVITS speech failed (" + response.status + ").");
    return await response.blob();
  }, [getKokoro]);

  const triggerAnimation = useCallback(
    (name: AnimationName, loop = false) => {
      commandIdRef.current += 1;

      setAnimationCommand({
        name,
        loop,
        id: commandIdRef.current,
      });
    },
    []
  );

  const setHandsFreeMode = useCallback((enabled: boolean) => {
    handsFreeRef.current = enabled;
    setHandsFree(enabled);
  }, []);

  // Cancel both the active recognition and any pending permission request.
  // Removing the reference first prevents late recognition events sending text.
  const stopListening = useCallback(() => {
    micAttemptRef.current += 1;
    startingMicRef.current = false;
    if (liveCaptureRef.current) {
      const live = liveCaptureRef.current;
      liveCaptureRef.current = null;
      live.abort();
      setIsSpeaking(false);
      setSubtitle("");
      window.dispatchEvent(new CustomEvent("anime-assistant-stop"));
    }
    desktopCaptureRef.current?.abort();
    desktopCaptureRef.current = null;
    setDesktopTranscribing(false);
    setMicCycle(n => n + 1);
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    try {
      if (recognition?.abort) recognition.abort();
      else recognition?.stop();
    } catch { /* already ended */ }
    setListening(false);
    window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop"));
  }, []);

  const stopSpeaking = useCallback(() => {
    voiceAbortRef.current?.abort();
    voiceAbortRef.current = null;
    speechQueueRef.current?.finish(true);
    speechQueueRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
      audioRef.current.load();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (subtitleTimerRef.current) clearTimeout(subtitleTimerRef.current);
    setSubtitle("");
    setVoiceLoading(false);
    setIsSpeaking(false);
    window.dispatchEvent(new CustomEvent("anime-assistant-stop"));
  }, []);

  const cancelReply = useCallback((preserveBackgroundDraft = false) => {
    desktopTaskTurnRef.current += 1;
    if (!preserveBackgroundDraft || !backgroundDraftRef.current) {
      const hadDraft = !!backgroundDraftRef.current;
      backgroundDraftRef.current = null;
      window.serieDesktop?.cancelDraft?.();
      if (hadDraft) {
        setDraftWriting(false);
        showDraftStatus("Writing stopped", "Background document cancelled.");
      }
    }
    const chat = chatAbortRef.current;
    chatAbortRef.current = null;
    busyRef.current = false;
    chat?.abort();
    setLoading(false);
    stopSpeaking();
  }, [stopSpeaking, showDraftStatus]);

  const stopNow = useCallback(() => {
    draftFollowupRef.current = null;
    window.serieDesktop?.cancelDraft?.(true);
    stopListening();
    cancelReply();
    triggerAnimation("ModelPose", true);
    setChatError("");
    setVoiceError("");
  }, [cancelReply, stopListening, triggerAnimation]);

  const playBlob = useCallback(async (
    blob: Blob, text: string, signal: AbortSignal, onFirstAudio: () => void, reactionMood: string, targetDurationSeconds?: number
  ) => {
    if (signal.aborted) return;
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.preload = "auto";
    // Serie acknowledgement pacing v2
    if (targetDurationSeconds && targetDurationSeconds > 0) {
      const matchDuration = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          audio.preservesPitch = true;
          audio.playbackRate = Math.max(0.5, Math.min(1.25, audio.duration / targetDurationSeconds));
        }
      };
      if (audio.readyState >= 1) matchDuration();
      else audio.addEventListener("loadedmetadata", matchDuration, { once: true });
    }
    audioRef.current = audio;
    audioUrlRef.current = url;
    const words = text.split(/\s+/).filter(Boolean);
    let raf = 0;
    let started = false;
    let shown = -1;
    const tick = () => {
      if (signal.aborted) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        const count = Math.min(words.length, Math.max(1, Math.ceil(audio.currentTime / audio.duration * words.length)));
        if (count !== shown) { shown = count; setSubtitle(words.slice(0, count).join(" ")); }
      }
      raf = requestAnimationFrame(tick);
    };
    try {
      await new Promise<void>((resolve, reject) => {
        const stop = () => { audio.pause(); resolve(); };
        signal.addEventListener("abort", stop, { once: true });
        const finish = (error?: Error) => {
          signal.removeEventListener("abort", stop);
          if (error) reject(error); else resolve();
        };
        audio.onended = () => finish();
        audio.onerror = () => finish(new Error("Audio playback failed."));
        audio.onplaying = () => {
          if (started || signal.aborted) return;
          started = true;
          const now = performance.now();
          recentPlaybackRef.current = [
            ...recentPlaybackRef.current.filter(item => now - item.at < 30_000).slice(-5),
            { text, at: now }
          ];
          setIsSpeaking(true);
          // Speaking reaction upgrade: dispatch when sound actually begins.
          window.dispatchEvent(new CustomEvent("anime-assistant-speaking-phrase", {
            detail: { mood: reactionMood, text }
          }));
          onFirstAudio();
          setSubtitle(words[0] ?? "");
          raf = requestAnimationFrame(tick);
        };
        // Preserve the existing avatar's WebAudio lip-sync integration.
        window.dispatchEvent(new CustomEvent("anime-assistant-audio-start", { detail: { audio } }));
        void audio.play().catch(() => finish(new Error("Voice playback was blocked. Click the page and try again.")));
      });
    } finally {
      cancelAnimationFrame(raf);
      audio.onended = audio.onerror = audio.onplaying = null;
      if (audioRef.current === audio) audioRef.current = null;
      if (audioUrlRef.current === url) { URL.revokeObjectURL(url); audioUrlRef.current = null; }
      if (!signal.aborted) {
        setSubtitle(text);
        setIsSpeaking(false);
      }
    }
  }, []);

  // Serie cached reply acknowledgement v1
  const replyAckCacheRef = useRef<Array<{ text: string; blob: Blob }>>([]);
  const replyAckIndexRef = useRef(0);
  useEffect(() => {
    // Only play native Kokoro clips for the native Kokoro voice configuration.
    if (!USE_NATIVE_TTS) return;
    const controller = new AbortController();
    const lines = [
      { text: "Hold on, cutie... thinking.", url: "/serie-reply-ack/hold-on-cutie-thinking.wav" },
      { text: "Alright, boss... thinking.", url: "/serie-reply-ack/alright-boss-thinking.wav" },
    ];
    void Promise.all(lines.map(async line => {
      try {
        const response = await fetch(line.url, { signal: controller.signal, cache: "force-cache" });
        if (!response.ok) return null;
        const blob = await response.blob();
        return blob.size > 44 && blob.size <= 1_000_000 ? { text: line.text, blob } : null;
      } catch { return null; }
    })).then(items => {
      if (!controller.signal.aborted)
        replyAckCacheRef.current = items.filter((item): item is { text: string; blob: Blob } => item !== null);
    });
    return () => { controller.abort(); };
  }, []);

  const runSpeech = useCallback(async (
    queue: TextQueue, controller: AbortController, mood: () => Mood, startedAt: number, withAck = false
  ) => {
    const signal = controller.signal;
    let first = true;
    let deferredAction: AnimationName | null = null;
    let speechFailed = false;
    // At most one inference runs at a time, with one chunk prepared while the
    // preceding chunk plays. This keeps CPU/RAM usage bounded on your laptop.
    const prepare = async () => {
      const text = await queue.next();
      if (!text || signal.aborted) return null;
      const blob = await generateSpeech(text, signal);
      return { text, blob };
    };
    let pending: ReturnType<typeof prepare> | null = prepare();
    void pending.catch(() => {});
    try {
      // First response generation is already running in "pending".
      // Give a fast answer priority; otherwise play ONE local WAV using the
      // same audio player, lips, captions, echo protection and abort signal.
      if (withAck && USE_NATIVE_TTS && pending && replyAckCacheRef.current.length && !signal.aborted) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let answerReady = false;
        const ready = pending.then(
          () => { answerReady = true; return false; },
          () => { answerReady = true; return false; }
        );
        try {
          const shouldAck = await Promise.race([
            ready,
            new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), 300); }),
          ]);
          if (shouldAck && !answerReady && !signal.aborted && voiceAbortRef.current === controller) {
            const cached = replyAckCacheRef.current;
            const clip = cached[replyAckIndexRef.current % cached.length];
            replyAckIndexRef.current += 1;
            // Await the clip, not the generation. The real answer can prepare
            // in parallel, but its playback never overlaps this clip.
            try {
              await playBlob(clip.blob, clip.text, signal, () => {
                console.info("Serie cached acknowledgement:", clip.text);
              }, "neutral", 3);
            } catch { /* optional filler must never prevent the real reply */ }
            if (!signal.aborted && voiceAbortRef.current === controller) setSubtitle("");
          }
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      }
      while (!signal.aborted && pending) {
        const item = await pending;
        if (!item || signal.aborted) break;
        pending = prepare();
        void pending.catch(() => {});
        await playBlob(item.blob, item.text, signal, () => {
          if (!first) return;
          first = false;
          console.info("First voice:", Math.round(performance.now() - startedAt), "ms");
          const reaction = mood();
          if (FULL_ACTIONS.has(reaction)) deferredAction = MOOD_ANIMATION[reaction];
        }, mood());
      }
    } catch (error) {
      speechFailed = true;
      if (!signal.aborted) {
        setVoiceError(error instanceof Error ? error.message : "Speech failed.");
        queue.finish(true);
      }
    } finally {
      if (voiceAbortRef.current === controller) {
        voiceAbortRef.current = null;
        speechQueueRef.current = null;
        setVoiceLoading(false);
        setIsSpeaking(false);
        subtitleTimerRef.current = setTimeout(() => setSubtitle(""), 1500);
        window.dispatchEvent(new CustomEvent("anime-assistant-stop", {
          detail: { finished: !speechFailed && !signal.aborted },
        }));
        if (deferredAction && !speechFailed && !signal.aborted) triggerAnimation(deferredAction);
      }
      controller.abort();
    }
  }, [generateSpeech, playBlob, triggerAnimation]);

  const sendMessage = useCallback(async (messageText: string) => {
    const content = messageText.trim();
    if (!content) return;
    const direct = parseSerieCommand(content);
    if (direct?.kind === "stop" || /^(?:please\s+)?(?:stop|cancel|abort)\s+(?:writing|the draft|the essay|draft|essay)(?:\s+please)?[.!?]*$/i.test(content)) {
      stopNow();
      setInput("");
      return;
    }
    // New typed or recognized input wins over the old reply.
    // Invalidate refs BEFORE starting the next request, so old finally blocks
    // cannot clear a newer request's state or restart its audio.
    stopListening();
    // New conversation interrupts existing speech, not an independent document job.
    cancelReply(!!backgroundDraftRef.current);
    if (direct?.kind === "animation") {
      setInput("");
      setChatError("");
      setVoiceError("");
      triggerAnimation(direct.name, false);
      const history: Message[] = [...messagesRef.current, { role: "user", content },
        { role: "assistant", content: "Of course, Boss!" }];
      messagesRef.current = history;
      setMessages(history);
      return; // no LLM call, no TTS that could override the requested clip
    }
    // Long, explicit document requests use the existing validated executor in the background.
    // The heuristic selects the UI path only; the desktop parser still decides whether to execute.
    const desktopRequest = /\b(?:open|launch|start|bring up|pull up|close|shut down|exit|write|writer|right|type|put|jot|dictate|draft|compose|generate|create)\b/i.test(content)
      && (/\b(?:notepad|note pad|nodepad|woodpad|calculator|calc|chrome|brave|edge|explorer|settings|vs code|vscode|app|application|browser|window)\b/i.test(content)
      || /^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please\s+|(?:can|could|would|will) you\s+)*(?:open|close|write|draft|compose|type|launch|start)\b/i.test(content));
    // Serie spoken writing fix v1
    const explicitDraft = /^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please[,\s]+|(?:can|could|would|will) (?:you|u)\s+|i want you to\s+|i would like you to\s+|(?:no[,\s]+)?(?:i (?:said|meant|mean|asked(?: you)? to|told you to)|what i (?:said|meant) was)[,:\s]+|i\s+(?=(?:write|writer|right|draft|compose|generate|create|type)\b)|(?:and )?then\s+)*(?:write|writer|right|draft|compose|generate|create|type|put)\b/i.test(content)
      && /\b(?:essay|paragraph|story|poem|letter|email|article|report|summary|speech|program|code|function|algorithm|script)\b/i.test(content)
      && /\b(?:in|into|on)\s+(?:(?:the|a)\s+)?(?:notepad|note\s*pad|nodepad|woodpad|vs\s*code|vscode|visual studio code|vs)\b/i.test(content);
    function isDraftExpansion(value: string) {
      if(typeof value!=="string" || value.length>150) return false;
      const text=value.trim().replace(/^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please[,\s]+|(?:can|could|would|will) (?:you|u)\s+|i want you to\s+|i would like you to\s+|now\s+|(?:and )?then\s+)+/i,"").replace(/[.!?]+$/,"").trim();
      return /^(?:write|add|include|give|put)\s+(?:me\s+)?(?:(?:a bit|a little|some|even)\s+)?more(?:\s+(?:details?|information|content|paragraphs?|examples?|points?|sections?))?(?:\s+(?:on|about|to|in|into)\s+(?:that|this|it|(?:(?:the|my|that|this|last|previous)\s+)?(?:article|essay|draft|document|report|story)))?(?:\s+please)?$/i.test(text)
        || /^(?:expand|extend|continue|elaborate on)\s+(?:writing(?:\s+(?:it|that|this))?|it|that|this|(?:(?:the|my|that|this|last|previous)\s+)?(?:article|essay|draft|document|report|story))(?:\s+(?:a bit|a little|more|please))?$/i.test(text)
        || /^make\s+(?:it|that|this|(?:(?:the|my|that|this|last|previous)\s+)?(?:article|essay|draft|document|report|story))\s+(?:(?:a bit|a little|even)\s+)?(?:longer|more detailed)(?:\s+please)?$/i.test(text);
    }
    const paragraphEdit = /^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please[,\s]+|(?:can|could|would|will) (?:you|u)\s+|i want you to\s+|now\s+|(?:and )?then\s+)*(?:remove|delete|cut|take out|omit)\s+(?:the\s+)?(?:first|last|final)\s+(?:(?:one|two|three|four|five|[1-5])\s+)?paragraphs?\b/i.test(content);
    const expansionDraft = isDraftExpansion(content);
    const recentExpansion = expansionDraft && Date.now()-lastGeneratedDocumentAtRef.current < 1800000;
    const pendingDraft = draftFollowupRef.current;
    draftFollowupRef.current = null;
    // Serie missing writing verb v1
    const editorReply = /^(?:(?:yes|yeah|yep|sure|no)[,\s]+)?(?:(?:in|into|on|use|using)\s+)?(?:the\s+)?(?:notepad|note\s*pad|nodepad|woodpad|vs\s*code|vscode|visual studio code|vs)(?:\s+please)?[.!?]*$/i.test(content);
    const confirmReply = /^(?:yes|yeah|yep|correct|sure|yes please|go ahead|do it|that's right)[.!?]*$/i.test(content);
    const followupDraft = !!pendingDraft && pendingDraft.until > Date.now()
      && (pendingDraft.kind === "writing-confirm" ? (editorReply || confirmReply)
        : pendingDraft.kind === "writing-location" ? editorReply
        : pendingDraft.kind === "confirm"
        ? /^(?:yes|yeah|yep|correct|sure|yes please|go ahead|do it)[.!?]*$/i.test(content)
        : !desktopRequest && !/^(?:no|nope|cancel|never mind)[.!?]*$/i.test(content));

    const registryRequest = /^(?:(?:hey\s+)?(?:serie|siri)[,\s]+|please[,\s]+|(?:can|could|would|will) (?:you|u)\s+)*(?:open|go to|navigate|visit|search|look up|find|list|show|create|make|copy|reveal|bring up|take me to)\b/i.test(content)
      && /\b(?:folder|directory|drive|file|files|browser|tab|website|site|youtube|google|downloads|documents|desktop|pictures|music|videos|explorer|settings)\b|https?:\/\/|[a-z]:[\\/]/i.test(content);
    if (backgroundDraftRef.current && (desktopRequest || explicitDraft || expansionDraft || paragraphEdit || registryRequest)) {
      setInput("");
      setChatError("I'm still writing your first document. Wait a moment or say stop writing.");
      return;
    }
    if (!backgroundDraftRef.current && window.serieDesktop?.runTask && (explicitDraft || followupDraft || recentExpansion)) {
      const job = {};
      backgroundDraftRef.current = job;
      setDraftWriting(true);
      showDraftStatus("Writing…", "Generating your document in the background.", true);
      setInput("");
      setChatError("");
      setVoiceError("");
      const acknowledgement = recentExpansion ? "Of course, sweetheart. I'll work on expanding your document." : "Of course, sweetheart. I'm working on your document.";
      const history: Message[] = [...messagesRef.current,
        { role: "user", content: "Prepare a document in Notepad." },
        { role: "assistant", content: acknowledgement }];
      messagesRef.current = history;
      setMessages(history);
      // Do not wait here, and never let task audio replace an active conversation.
      const speakTask = (text: string, happy: boolean) => {
        if (!mountedRef.current || !currentDraftVoiceRef.current || busyRef.current || chatAbortRef.current || voiceAbortRef.current) return;
        const controller = new AbortController();
        const queue = new TextQueue();
        queue.push(text);
        queue.finish();
        voiceAbortRef.current = controller;
        speechQueueRef.current = queue;
        setVoiceLoading(true);
        void runSpeech(queue, controller, () => happy ? "happy" : "neutral", performance.now());
      };
      speakTask(acknowledgement, true);
      const bridge = window.serieDesktop;
      void (async () => {
        let result: { ok: boolean; message: string; private?: boolean } | null = null;
        try { result = await bridge.runTask!(content); }
        catch (error) { console.warn("Background document task failed:", error); }
        if (!mountedRef.current || backgroundDraftRef.current !== job) return;
        backgroundDraftRef.current = null;
        setDraftWriting(false);
        const message = result?.message || "I couldn't start that document. Please specify what to write in Notepad.";
        // Serie writing context v1
        const needsTopic = /^(?:What should I write|Should I write it in Notepad or VS Code|What should the program do)/i.test(message) || message === "What topic should I write about?" || /^Which programming language should I use|^What program should I write/i.test(message);
        const needsConfirm = /Did you mean Notepad|Do you mean expand the last document in Notepad/i.test(message);
        if (result?.ok && /(?:draft|expanded copy|edited copy)\s+in Notepad|Your draft is ready/i.test(message))
          lastGeneratedDocumentAtRef.current = Date.now();
        if (/^Should I write that in (?:Notepad|VS Code)\?/i.test(message))
          draftFollowupRef.current = { kind: "writing-confirm", until: Date.now() + 60000 };
        else if (/^Should I write that\? If so/i.test(message))
          draftFollowupRef.current = { kind: "writing-location", until: Date.now() + 60000 };
        else if (needsTopic || needsConfirm)
          draftFollowupRef.current = { kind: needsTopic ? "topic" : "confirm", until: Date.now() + (needsTopic ? 60000 : 45000) };
        showDraftStatus(result?.ok ? "Draft ready" : needsTopic || needsConfirm ? "Needs clarification" : "Writing not completed", message);
        // A streaming chat owns its message snapshot; don't overwrite it or interrupt its audio.
        if (!chatAbortRef.current && !busyRef.current) {
          const updated: Message[] = [...messagesRef.current, { role: "assistant", content: message }];
          messagesRef.current = updated;
          setMessages(updated);
          speakTask(message, !!result?.ok);
        }
      })();
      return;
    }

    // Ordinary chat bypasses the busy desktop executor while a document is being written.
    // Short commands otherwise retain the original request/response path.
    if (!backgroundDraftRef.current && window.serieDesktop?.runTask) {
      const taskTurn = desktopTaskTurnRef.current;
      busyRef.current = true;
      // Serie grounded folder choices v1
      let result: { ok: boolean; message: string; private?: boolean; folderChoice?: boolean } | null = null;
      try { result = await window.serieDesktop.runTask(content); }
      catch (error) { console.warn("Desktop task bridge unavailable:", error); }
      if (!mountedRef.current || taskTurn !== desktopTaskTurnRef.current) return;
      busyRef.current = false;
      if (result) {
        if (/^(?:What should I write|Should I write it in Notepad or VS Code|What should the program do)/i.test(result.message) || result.message === "What topic should I write about?" || /^Which programming language should I use|^What program should I write/i.test(result.message))
          draftFollowupRef.current = { kind: "topic", until: Date.now() + 60000 };
        if (/^Should I write that in (?:Notepad|VS Code)\?/i.test(result.message))
          draftFollowupRef.current = { kind: "writing-confirm", until: Date.now() + 60000 };
        else if (/^Should I write that\? If so/i.test(result.message))
          draftFollowupRef.current = { kind: "writing-location", until: Date.now() + 60000 };
        else if (/Do you mean expand the last document in Notepad/i.test(result.message))
          draftFollowupRef.current = { kind: "confirm", until: Date.now() + 45000 };
        if (result.ok && /(?:draft|expanded copy|edited copy)\s+in Notepad|Your draft is ready/i.test(result.message))
          lastGeneratedDocumentAtRef.current = Date.now();
        setInput("");
        setChatError("");
        setVoiceError("");
        // Show local folder choices in the existing small status/error area.
        // Keep names out of the history passed to the cloud chat.
        if (result.folderChoice) setChatError(result.message);
        // Do not store the actual text of a private Notepad note in AI history.
        const summary = /\b(?:write|writer|right|type|put|jot|dictate|draft|compose|generate|create)\b/i.test(content)
          ? "Write a note in Notepad." : content;
        const history: Message[] = [...messagesRef.current,
          { role: "user", content: result.private ? "Run a local desktop action." : summary },
          { role: "assistant", content: result.private ? (result.ok ? "Desktop action completed." : "Desktop action needs attention.") : result.message }];
        messagesRef.current = history;
        setMessages(history);
        if (voiceEnabled) {
          const controller = new AbortController();
          const queue = new TextQueue();
          queue.push(result.message);
          queue.finish();
          voiceAbortRef.current = controller;
          speechQueueRef.current = queue;
          setVoiceLoading(true);
          void runSpeech(queue, controller, () => result.ok ? "happy" : "neutral", performance.now(), true);
        }
        return;
      }
    }
    busyRef.current = true;
    const startedAt = performance.now();
    const abort = new AbortController();
    chatAbortRef.current = abort;
    const mood = new MoodPrefix();
    const chunks = new SpeechChunker();
    const queue = voiceEnabled ? new TextQueue() : null;
    if (queue) {
      const voiceController = new AbortController();
      voiceAbortRef.current = voiceController;
      speechQueueRef.current = queue;
      setVoiceLoading(true);
      void runSpeech(queue, voiceController, () => mood.mood, startedAt, true);
    }
    window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop"));
    window.dispatchEvent(new CustomEvent("anime-assistant-thinking-start"));
    setInput("");
    setChatError("");
    setVoiceError("");
    setLoading(true);
    const nextMessages: Message[] = [...messagesRef.current, { role: "user", content }];
    messagesRef.current = nextMessages;
    setMessages(nextMessages);
    let reply = "";
    let complete = false;
    const append = (text: string) => {
      if (!text || abort.signal.aborted || chatAbortRef.current !== abort) return;
      if (!reply.trim() && text.trim()) console.info("First text:", Math.round(performance.now() - startedAt), "ms");
      reply += text;
      messagesRef.current = [...nextMessages, { role: "assistant", content: reply }];
      setMessages(messagesRef.current);
      if (queue) for (const chunk of chunks.push(text)) queue.push(chunk);
    };
    try {
      const response = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: nextMessages.slice(-20) }),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) throw new Error("Chat request failed (" + response.status + ").");
      for await (const event of readChatEvents<ChatEvent>(response.body)) {
        if (abort.signal.aborted) break;
        if (event.type === "provider") {
          console.info("AI provider:", event.provider + " · " + event.model);
          setLastAiProvider({ provider: event.provider, model: event.model });
        }
        if (event.type === "text") append(mood.push(event.text));
        if (event.type === "done") { complete = true; break; }
        if (event.type === "error") throw new Error(event.message);
      }
      if (abort.signal.aborted) return;
      if (!complete) throw new Error("The connection ended before the reply finished.");
      append(mood.push("", true));
      if (!reply.trim()) throw new Error("The AI returned an empty reply.");
      if (queue) for (const chunk of chunks.push("", true)) queue.push(chunk);
      if (!queue) {
        window.dispatchEvent(new CustomEvent("anime-assistant-stop"));
        if (mood.mood !== "neutral") triggerAnimation(MOOD_ANIMATION[mood.mood]);
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      setChatError(error instanceof Error ? error.message : "Chat failed. Please try again.");
      if (!reply.trim()) {
        stopSpeaking();
        triggerAnimation("Sad");
      }
      // Preserve already displayed/queued text; do not speak an unfinished suffix.
    } finally {
      queue?.finish();
      if (chatAbortRef.current === abort) {
        chatAbortRef.current = null;
        busyRef.current = false;
        if (mountedRef.current) {
          setLoading(false);
          if (!voiceAbortRef.current && !reply.trim()) window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop"));
        }
      }
    }
  }, [cancelReply, runSpeech, stopListening, stopSpeaking, stopNow, triggerAnimation, voiceEnabled, showDraftStatus]);

  // Always point the mic handlers at the latest sendMessage.
  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    window.dispatchEvent(new CustomEvent("anime-assistant-audio-unlock"));
    void sendMessage(input);
  };

  const startListening = useCallback(async () => {
    if (!handsFreeRef.current || startingMicRef.current || recognitionRef.current ||
        desktopCaptureRef.current || liveCaptureRef.current || !mountedRef.current) return;
    // Browser Web Speech remains half-duplex; Electron supports full-duplex
    // capture through the existing echo-cancelled PCM input.
    if (!window.serieDesktop && (busyRef.current || voiceAbortRef.current)) return;

    window.dispatchEvent(new CustomEvent("anime-assistant-audio-unlock"));

    if (window.serieDesktop && liveModeRef.current !== "Standard") {
      // Typed tasks and Kokoro replies retain exclusive access to the mic/audio.
      if (busyRef.current || voiceAbortRef.current || backgroundDraftRef.current) return;
      const bridge = window.serieDesktop;
      if (bridge.liveOpen && bridge.liveAudio && bridge.liveEnd && bridge.liveClose && bridge.onLiveEvent && bridge.liveAvailable) {
        const voice = liveModeRef.current;
        const controller = new AbortController();
        liveCaptureRef.current = controller;
        startingMicRef.current = true;
        const active = () => mountedRef.current && !controller.signal.aborted && liveCaptureRef.current === controller;
        let phrase = "", lastMoodText = "", playing = false;
        const react = () => {
          if (!playing || !phrase || phrase === lastMoodText) return;
          if (lastMoodText && phrase.length - lastMoodText.length < 55) return;
          window.dispatchEvent(new CustomEvent("anime-assistant-speaking-phrase", {
            detail: { mood: "neutral", text: phrase.slice(lastMoodText.length) }
          }));
          lastMoodText = phrase;
        };
        try {
          await runGeminiLive({
            bridge: bridge as LiveBridge, voice, signal: controller.signal,
            memory: () => liveMemoryRef.current,
            onArmed: () => { if (active()) { setListening(true); setVoiceError(""); } },
            onSpeech: () => {
              if (active() && !playing) window.dispatchEvent(new CustomEvent("anime-assistant-listen-start"));
            },
            onSpeechEnd: () => { if (active()) window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop")); },
            onAudio: analyser => {
              if (active()) window.dispatchEvent(new CustomEvent("serie-live-audio", { detail: { analyser } }));
            },
            onPlaying: (value, finished) => {
              if (!active()) return;
              playing = value;
              setIsSpeaking(value);
              if (value) react();
              else {
                lastMoodText = ""; phrase = "";
                setSubtitle("");
                window.dispatchEvent(new CustomEvent("anime-assistant-stop", { detail: { finished } }));
              }
            },
            onText: text => { if (active()) { phrase = text; setSubtitle(text); react(); } },
            onTurn: (user, assistant) => {
              if (!active()) return;
              // Only completed live turns enter history. Never execute model text.
              const additions: Message[] = [];
              if (user) additions.push({ role: "user", content: user });
              if (assistant) additions.push({ role: "assistant", content: assistant });
              messagesRef.current = [...messagesRef.current, ...additions].slice(-100);
              setMessages(messagesRef.current);
              liveMemoryRef.current = (liveMemoryRef.current + "\n" +
                additions.map(m => m.role + ": " + m.content).join("\n")).slice(-2400);
              setLastAiProvider({ provider: "Gemini Live", model: voice });
            },
            onStatus: status => { if (active()) setLiveStatus(status); },
          });
        } catch (error) {
          if (active()) {
            liveModeRef.current = "Standard"; setLiveMode("Standard");
            setVoiceError((error instanceof Error ? error.message : "Gemini Live unavailable.") + " Switched to Standard; please repeat.");
            micRetryAtRef.current = performance.now() + 1000;
          }
        } finally {
          if (liveCaptureRef.current === controller) {
            liveCaptureRef.current = null; startingMicRef.current = false;
            setListening(false); setIsSpeaking(false); setSubtitle("");
            window.dispatchEvent(new CustomEvent("anime-assistant-stop"));
            setMicCycle(n => n + 1);
          }
        }
        return;
      }
      liveModeRef.current = "Standard"; setLiveMode("Standard");
    }

    if (window.serieDesktop) {
      // Electron does not need Chrome's Web Speech service. Capture locally
      // only while armed, then transcribe spoken chunks through the existing key.
      const attempt = ++micAttemptRef.current;
      const controller = new AbortController();
      desktopCaptureRef.current = controller;
      startingMicRef.current = true;
      let transcribing = false;
      const active = () => !controller.signal.aborted && mountedRef.current &&
        handsFreeRef.current && desktopCaptureRef.current === controller &&
        micAttemptRef.current === attempt;
      let heardDuringReply = false;
      try {
        const blob = await captureDesktopSpeech({
          signal: controller.signal,
          onArmed: () => { if (active()) setListening(true); },
          playbackActive: () => !!audioRef.current && !audioRef.current.paused && !audioRef.current.ended,
          onSpeech: () => {
            if (!active()) return;
            heardDuringReply = !!voiceAbortRef.current || busyRef.current;
            // Do not cut a reaction or speaking pose for unconfirmed noise.
            if (!heardDuringReply) window.dispatchEvent(new CustomEvent("anime-assistant-listen-start"));
          },
          onEnd: () => {
            if (desktopCaptureRef.current === controller)
              window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop"));
          },
        });
        if (!blob || !active()) return;
        setDesktopTranscribing(true);
        transcribing = true;
        const transcript = await transcribeDesktopSpeech(blob, controller.signal);
        if (active()) {
          micRetryAtRef.current = 0;
          setVoiceError("");
          console.warn("Serie mic result:", transcript || "(no words recognized)");
        }
        if (active() && transcript) {
          const recent = recentPlaybackRef.current.filter(item => performance.now() - item.at < 30_000)
            .map(item => item.text);
          const stop = parseSerieCommand(transcript)?.kind === "stop";
          // Prevent the character from conversing with her own loudspeaker.
          // Explicit stop words take precedence over the echo heuristic.
          if (!stop && heardDuringReply && resemblesPlayback(transcript, recent)) {
            console.debug("Ignored likely Serie playback echo");
            return;
          }
          void sendMessageRef.current?.(transcript);
        }
      } catch (error) {
        if (active()) {
          setVoiceError(error instanceof Error ? error.message : "Desktop microphone could not start.");
          if (transcribing) {
            // A temporary backend error should not permanently switch the mic off.
            // Rearm after a brief cooldown; only send again on real speech.
            micRetryAtRef.current = performance.now() + 1800;
          } else {
            setHandsFreeMode(false);
            stopListening();
          }
        }
      } finally {
        if (desktopCaptureRef.current === controller) {
          desktopCaptureRef.current = null;
          startingMicRef.current = false;
          setListening(false);
          setDesktopTranscribing(false);
          setMicCycle(n => n + 1);
          window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop"));
        }
      }
      return;
    }
    const speechWindow = window as SpeechWindow;
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;

    if (!Recognition) {
      setHandsFreeMode(false);
      setVoiceError("Speech recognition isn't supported in this browser. Use Chrome or Edge.");
      return;
    }

    const attempt = ++micAttemptRef.current;
    startingMicRef.current = true;
    setVoiceError("");

    try {
      // Request permission once. Subsequent listening sessions reuse it.
      if (!micPermissionRef.current) {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new DOMException("Insecure context", "SecurityError");
        }
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach(track => track.stop());
        if (attempt !== micAttemptRef.current || !mountedRef.current) return;
        micPermissionRef.current = true;
      }

      if (attempt !== micAttemptRef.current || !handsFreeRef.current ||
          busyRef.current || voiceAbortRef.current || !mountedRef.current) return;

      const recognition = new Recognition();
      recognition.lang = "en-US";
      recognition.continuous = false;
      recognition.interimResults = true;
      micSentRef.current = false;

      // Confirm recognized words before moving the avatar.
      let speechEnded = false;
      let poseActive = false;

      recognition.onspeechstart = () => {
        speechEnded = false;
        // Raw speech detection can be triggered by background noise.
      };

      recognition.onspeechend = () => {
        if (recognitionRef.current !== recognition) return;
        speechEnded = true;
        if (poseActive) {
          poseActive = false;
          window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop"));
        }
      };

      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition || !handsFreeRef.current ||
            micSentRef.current || busyRef.current || voiceAbortRef.current) return;

        const results = Array.from(event.results);
        const transcript = results.filter(result => result.isFinal)
          .map(result => result[0]?.transcript ?? "").join(" ").trim();

        // Only send completed recognition, never partial words.
        if (transcript) {
          micSentRef.current = true;
          void sendMessageRef.current?.(transcript);
          return;
        }

        const interim = results.filter(result => !result.isFinal)
          .map(result => result[0]?.transcript ?? "").join(" ").trim();

        // Wait for a recognizable English word rather than a sound event.
        if (!speechEnded && !poseActive && /[a-z0-9]{2,}/i.test(interim)) {
          poseActive = true;
          window.dispatchEvent(new CustomEvent("anime-assistant-listen-start"));
        }
      };

      recognition.onerror = (event) => {
        if (recognitionRef.current !== recognition) return;
        if (event.error === "no-speech" || event.error === "aborted") {
          // Normal silence: onend will re-arm hands-free listening.
          return;
        }
        setHandsFreeMode(false);
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          micPermissionRef.current = false;
        }
        stopListening();
        setVoiceError(speechErrorMessage(event.error));
      };

      recognition.onend = () => {
        if (recognitionRef.current !== recognition) return;
        recognitionRef.current = null;
        setListening(false);
        window.dispatchEvent(new CustomEvent("anime-assistant-listen-stop"));
      };

      recognitionRef.current = recognition;
      recognition.start();
      setListening(true); // Armed; lean in only on speech detection.
    } catch (error) {
      if (attempt !== micAttemptRef.current || !mountedRef.current) return;
      micPermissionRef.current = false;
      setHandsFreeMode(false);
      stopListening();
      const name = error instanceof DOMException ? error.name : "";
      setVoiceError(
        name === "NotAllowedError" ? "Microphone access is blocked. Allow access in your browser."
        : name === "NotFoundError" ? "No microphone was found."
        : name === "SecurityError" ? "Microphone access requires HTTPS or localhost."
        : "Couldn't start the microphone. Try again."
      );
    } finally {
      if (attempt === micAttemptRef.current) startingMicRef.current = false;
    }
  }, [setHandsFreeMode, stopListening]);

  // Keep Electron armed through thinking, speech and pauses in speech.
  // Do not spawn overlapping captures: startListening also guards its refs.
  useEffect(() => {
    if (!handsFree || listening) return;
    if (!window.serieDesktop && (loading || voiceLoading || isSpeaking)) return;
    const delay = window.serieDesktop ? Math.max(100, micRetryAtRef.current - performance.now()) : 600;
    const timer = setTimeout(() => void startListening(), delay);
    return () => clearTimeout(timer);
  }, [handsFree, loading, voiceLoading, isSpeaking, listening, micCycle, draftWriting, startListening]);

  const toggleHandsFree = () => {
    if (handsFreeRef.current) {
      setHandsFreeMode(false);
      stopListening();
      return;
    }
    setHandsFreeMode(true);
    window.dispatchEvent(new CustomEvent("anime-assistant-audio-unlock"));
    if (window.serieDesktop || (!busyRef.current && !voiceAbortRef.current)) void startListening();
  };

  const cycleVoiceMode = () => {
    const next = liveModeRef.current === "Standard" ? "Leda" : liveModeRef.current === "Leda" ? "Despina" : "Standard";
    stopListening();
    liveModeRef.current = next;
    setLiveMode(next);
    setLiveStatus("Standby");
    setVoiceError("");
  };

  const pokeSerie = () => {
    const now = performance.now();
    const hits = pokeTimesRef.current.filter(t => now - t < 1500);
    hits.push(now); pokeTimesRef.current = hits;
    if (hits.length === 1) { setDesktopMenuOpen(open => !open); return; }
    setDesktopMenuOpen(true);
    if (hits.length === 2) {
      setPokeBubble("Eep! Boss?!");
      if (!busyRef.current && !voiceAbortRef.current && !isSpeaking) triggerAnimation("Surprised");
    } else if (hits.length >= 4 && now - lastAngryRef.current > 7000) {
      lastAngryRef.current = now;
      pokeTimesRef.current = [];
      const lines = ["Hey, Boss! Stop poking me!", "Boss! Let me relax!", "Heeey! That's enough poking!"];
      const line = lines[Math.floor(Math.random() * lines.length)];
      setPokeBubble(line);
      if (!busyRef.current && !voiceAbortRef.current && !isSpeaking) {
        stopListening();
        window.dispatchEvent(new CustomEvent("anime-assistant-audio-unlock"));
        triggerAnimation("Angry");
        const controller = new AbortController();
        const queue = new TextQueue();
        queue.push(line); queue.finish();
        voiceAbortRef.current = controller;
        speechQueueRef.current = queue;
        setVoiceLoading(true);
        void runSpeech(queue, controller, () => "angry", performance.now());
      }
    }
    if (pokeTimeoutRef.current) clearTimeout(pokeTimeoutRef.current);
    pokeTimeoutRef.current = setTimeout(() => setPokeBubble(""), 2200);
  };

  // Hiding the pet must never leave its microphone or voice running.
  useEffect(() => {
    if (!desktopMode || !window.serieDesktop) return;
    return window.serieDesktop.onHidden(() => {
      setHandsFreeMode(false);
      stopListening();
      cancelReply();
      setDesktopMenuOpen(false);
      setDesktopChatOpen(false);
    });
  }, [desktopMode, setHandsFreeMode, stopListening, cancelReply]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (backgroundDraftRef.current) {
        backgroundDraftRef.current = null;
        window.serieDesktop?.cancelDraft?.(true);
      }
      if (draftStatusTimerRef.current) clearTimeout(draftStatusTimerRef.current);
      liveCaptureRef.current?.abort();
      desktopCaptureRef.current?.abort();
      if (pokeTimeoutRef.current) clearTimeout(pokeTimeoutRef.current);
      chatAbortRef.current?.abort();
      voiceAbortRef.current?.abort();
      speechQueueRef.current?.finish(true);
      kokoroRef.current?.dispose();
      kokoroRef.current = null;
      micAttemptRef.current += 1;
      startingMicRef.current = false;
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      try {
        if (recognition?.abort) recognition.abort();
        else recognition?.stop();
      } catch { /* already ended */ }
      if (subtitleTimerRef.current) clearTimeout(subtitleTimerRef.current);
      audioRef.current?.pause();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    };
  }, []);

  const providerFullName = lastAiProvider ? lastAiProvider.provider + " · " + lastAiProvider.model : "";
  const providerShortModel = lastAiProvider?.model.split("/").pop() ?? "";
  const providerLabel = lastAiProvider || draftStatus ? (
    <span
      aria-label={[providerFullName ? "Last AI response: " + providerFullName : "", draftStatus?.detail].filter(Boolean).join(". ")}
      title={[providerFullName, draftStatus?.detail].filter(Boolean).join(" · ")}
      role="status"
      style={{
        position: "absolute",
        bottom: "calc(100% + 3px)",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 1,
        maxWidth: "min(210px, 88vw)",
        overflow: "hidden",
        whiteSpace: "nowrap",
        textOverflow: "ellipsis",
        fontSize: 10,
        lineHeight: "12px",
        fontWeight: 400,
        color: "rgba(255,255,255,0.80)",
        background: "rgba(18,18,24,0.64)",
        padding: "1px 5px",
        borderRadius: 6,
      }}
    >
      {draftStatus ? draftStatus.label : lastAiProvider ? lastAiProvider.provider + " · " + providerShortModel : ""}
    </span>
  ) : null;

  if (desktopMode === null) return null;
  return (
    <main className={`relative h-screen w-screen overflow-hidden text-white ${desktopMode ? "bg-transparent" : "bg-[#101018]"}`}>
      <div className="absolute inset-0">
        <AvatarLoader
          animationCommand={animationCommand}
          onAnimationDone={() => {}}
          desktopMode={desktopMode}
        />
      </div>
      {desktopMode && (
        <>
          {/* Serie desktop portrait v1 */}
          <div className="serie-portrait-controls">
            <span className="serie-portrait-grip" title="Drag to move Serie" aria-label="Drag to move Serie">⠿</span>
            <button type="button" title="Toggle always on top" aria-label="Toggle always on top"
              onClick={() => window.serieDesktop?.toggleTop()}>⌖</button>
            {/* Serie local music playback button v1 */}
            <button type="button" title="Pause or resume local music" aria-label="Pause or resume local music"
              onClick={async () => {
                try {
                  const result = await window.serieDesktop?.runTask?.("toggle local music");
                  if (!result?.ok) setVoiceError(result?.message || "Local music controls are unavailable.");
                } catch {
                  setVoiceError("Could not reach the local music player.");
                }
              }}>⏯</button>
            {liveAvailable && <button type="button"
              title={"Voice mode: " + liveMode + " • Click to switch Standard / Leda / Despina"}
              aria-label={"Voice mode: " + liveMode + ". Change voice mode"}
              onClick={cycleVoiceMode}>{liveMode === "Standard" ? "S" : liveMode === "Leda" ? "L" : "D"}</button>}
            <button type="button" title="Hide to tray" aria-label="Hide Serie"
              onClick={() => window.serieDesktop?.hide()}>−</button>
          </div>
          <button type="button" className="serie-poke-target"
            aria-label="Interact with Serie" title="Click Serie; double-click to surprise her"
            onClick={pokeSerie} />
          {pokeBubble && <p className="serie-poke-bubble">{pokeBubble}</p>}
          {(desktopMenuOpen || desktopChatOpen || handsFree || loading || voiceLoading || isSpeaking || draftWriting || draftStatus) && (
            <div className={`serie-desktop-menu ${desktopChatOpen ? "with-chat" : ""}`}>
              {providerLabel}
              <button type="button" onClick={() => setDesktopChatOpen(open => !open)}
                aria-pressed={desktopChatOpen}>Chat {desktopChatOpen ? "×" : ""}</button>
              <button type="button" onClick={toggleHandsFree} aria-pressed={handsFree}
                title={liveMode === "Standard" ? "Desktop microphone transcribes detected speech" : "Gemini Live microphone · " + liveMode}
                className={handsFree ? "active" : ""}>
                {desktopTranscribing ? "Recognizing…" : handsFree ? "Mic on" : "Mic"}
              </button>
              {(loading || voiceLoading || isSpeaking || draftWriting) && (
                <button type="button" aria-label="Stop reply" title="Stop reply or background writing"
                  onClick={stopNow} className="active">Stop</button>
              )}
            </div>
          )}
          {handsFree && !desktopChatOpen && (
            <p className="serie-mic-note">Mic armed · {liveMode !== "Standard" ? liveMode + " · " + liveStatus : window.serieDesktop ? "desktop recognition" : "browser recognition"}</p>
          )}
          {!desktopChatOpen && (voiceError || chatError) && (
            <p className="serie-desktop-error" role="alert">{voiceError || chatError}</p>
          )}
        </>
      )}

      {/* Live subtitles while she speaks */}
      {subtitle && (
        <div className={`pointer-events-none absolute left-1/2 z-10 w-[min(640px,90vw)] -translate-x-1/2 text-center ${desktopMode ? (desktopChatOpen ? "bottom-36" : "bottom-20") : "bottom-28"}`}>
          <p className={`inline-block rounded-xl bg-black/55 px-5 py-3 font-medium leading-snug text-white shadow-lg backdrop-blur-md ${desktopMode ? "text-sm" : "text-lg"}`}>
            {subtitle}
          </p>
        </div>
      )}

      {/* Chat composer is collapsed until Chat is selected in desktop mode. */}
      {(!desktopMode || desktopChatOpen) && (
      <div className="absolute bottom-6 left-1/2 z-20 w-[min(480px,92vw)] -translate-x-1/2">
        {!desktopMode && providerLabel}
        {(voiceError || chatError) && (
          <p role="alert" className="mb-2 rounded-xl bg-black/60 px-3 py-2 text-center text-xs text-pink-200">
            {voiceError || chatError}
          </p>
        )}

        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 rounded-full border border-white/15 bg-[#191923]/90 p-2 shadow-2xl backdrop-blur-xl"
        >
          <button
            type="button"
            aria-label={handsFree ? "Disable hands-free microphone" : "Enable hands-free microphone"}
            aria-pressed={handsFree}
            title={handsFree ? "Turn hands-free listening off" : "Turn hands-free listening on"}
            onClick={toggleHandsFree}
            className={`serie-composer-mic relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition focus-visible:outline-2 focus-visible:outline-pink-400 ${
              listening
                ? "bg-pink-500 text-white"
                : handsFree
                  ? "bg-pink-500/20 text-pink-300"
                  : "bg-white/10 text-white/65 hover:bg-white/15"
            }`}
          >
            {listening && <span className="absolute inset-0 animate-ping rounded-full bg-pink-400/25" />}
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="relative h-5 w-5">
              <rect x="9" y="2" width="6" height="12" rx="3" />
              <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" />
              {!handsFree && <path d="M3 3l18 18" />}
            </svg>
          </button>

          <input
            aria-label="Message your companion"
            autoFocus={desktopMode && desktopChatOpen}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={isSpeaking ? "Speaking..." : loading ? "Thinking..." : voiceLoading ? "Preparing voice..." : listening ? "Listening..." : handsFree ? "Mic on — listening soon..." : "Say something to her..."}
            className="min-w-0 flex-1 bg-transparent px-2 py-3 text-sm text-white outline-none placeholder:text-white/45 disabled:opacity-70"
          />

          <button
            type="submit"
            title="Send message"
            aria-label="Send message"
            disabled={!input.trim()}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-pink-600 text-white transition hover:bg-pink-500 focus-visible:outline-2 focus-visible:outline-pink-300 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
              <path d="M12 19V5m-6 6 6-6 6 6"/>
            </svg>
          </button>
        </form>
      </div>
      )}
    </main>
  );
}