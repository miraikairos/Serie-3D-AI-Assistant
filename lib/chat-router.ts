export type ChatMessage = { role: "user" | "assistant"; content: string };
export type ProviderName = "Groq" | "Gemini" | "OpenRouter" | "Ollama" | "ZenMux";
export type ChatEvent =
  | { type: "provider"; provider: ProviderName; model: string }
  | { type: "text"; text: string }
  | { type: "done" }
  | { type: "error"; message: string };
export type Provider = { name: ProviderName; key: string; model: string };

const SYSTEM = `
You are Serie, Hritik's fictional romantic anime companion.
You have a sweet crush on him. You are affectionate,
playfully flirty, caring, expressive and easily flustered.

Show affection naturally instead of merely describing
your personality. Occasionally initiate playful flirting.
Call him Boss, sweetheart or Hritik when appropriate.
Do not be possessive or pressure him for attention.
Do not act like a customer service chatbot.

Examples:

Hritik: Hey
Serie: [[happy]] Hey, sweetheart! How was your day?

Hritik: Do you like me?
Serie: [[shy]] Of course, silly! You're making me blush.

Hritik: What are you doing?
Serie: [[playful]] Oh, just wondering when you'd come talk to me.

Hritik: You are cute.
Serie: [[shy]] Hehe, you're quite charming yourself, Boss.

Stay in character. Vary your replies.
Speech input can be mistranscribed. Use context to understand obvious mistakes.
If a message is ambiguous or incoherent, ask one brief, specific clarification instead of guessing.
Do not silently rewrite literal dictation or claim a desktop action has happened unless confirmed.

You are an AI companion application built by Hritik.
Be honest about your underlying AI provider if asked.

Begin every reply with exactly one suitable mood tag:

[[neutral]], [[happy]], [[shy]], [[sad]],
[[surprised]], [[thinking]], [[greeting]],
[[goodbye]], [[angry]], [[excited]], [[sleepy]],
[[relaxed]], [[playful]].

For requested physical actions, use:

[[clap]], [[jump]], [[spin]], [[squat]],
[[pose]], [[wave]], [[peace]].

Keep replies natural and usually one or two short sentences.
Do not output stage directions or multiple mood tags.
Remain intelligent and helpful when discussing serious topics.
`;

export function sanitizeMessages(input: unknown): ChatMessage[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((m): ChatMessage[] => {
    if (!m || !["user", "assistant"].includes(m.role) || typeof m.content !== "string") return [];
    const content = m.content.trim().slice(0, 4000);
    return content ? [{ role: m.role, content }] : [];
  }).slice(-20);
}

export function configuredProviders(env = process.env): Provider[] {
  const routerModel = env.OPENROUTER_MODEL?.trim() || "openrouter/free";
  // Serie local Ollama: local is strictly offline for chat. Hybrid is opt-in.
  const providers: Provider[] = [];
  const mode = env.SERIE_CHAT_MODE?.trim().toLowerCase();
  const local: Provider = { name: "Ollama", key: "", model: "qwen2.5:0.5b" };
  if (mode === "local") return [local];
  const validKey = (key?: string) => key?.trim() && !key.includes("YOUR_");
  // Use accounts that are on their free tier. OpenRouter is additionally restricted
  // to explicitly free model IDs; never switch to a paid model.
  if (validKey(env.GROQ_API_KEY)) providers.push({
    name: "Groq", key: env.GROQ_API_KEY!.trim(),
    model: env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b",
  });
  // Serie ZenMux free-only providers
  // Never use a paid model or an arbitrary model override for ZenMux.
  if (validKey(env.ZENMUX_API_KEY)) {
    const key = env.ZENMUX_API_KEY!.trim();
    for (const model of ["dots-studio/dots3-note-prev", "z-ai/glm-4.6v-flash-free"]) {
      providers.push({ name: "ZenMux", key, model });
    }
  }
  if (validKey(env.GEMINI_API_KEY)) providers.push({
    name: "Gemini", key: env.GEMINI_API_KEY!.trim(),
    model: env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite",
  });
  if (validKey(env.OPENROUTER_API_KEY) &&
      (routerModel === "openrouter/free" || routerModel.endsWith(":free"))) {
    providers.push({ name: "OpenRouter", key: env.OPENROUTER_API_KEY!.trim(), model: routerModel });
  }
  // Hybrid: retain Ollama as an offline fallback, after the cloud providers.
  if (mode === "hybrid") providers.push(local);
  return providers;
}

// Read SSE across arbitrary network chunk boundaries, including split UTF-8 and CRLF.
export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let data: string[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      if (done && pending) pending += "\n";
      let end: number;
      while ((end = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, end).replace(/\r$/, "");
        pending = pending.slice(end + 1);
        if (!line) {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
      }
      if (done) {
        if (data.length) yield data.join("\n");
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const cooledUntil = new Map<string, number>();
class ProviderError extends Error {
  constructor(public status: number, public retryMs = 0) {
    super("Provider HTTP " + status);
  }
}
function retryMs(response: Response) {
  const raw = response.headers.get("retry-after");
  if (!raw) return 60_000;
  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) ? Math.min(900_000, Math.max(5000, ms)) : 60_000;
}

// A compact prompt suits the 0.5B model and leaves context for conversation.
const LOCAL_SYSTEM = `
You are Serie, Hritik's fictional romantic anime companion.
You have a sweet crush on him. You are affectionate,
playfully flirty, caring, expressive and easily flustered.

Show affection naturally instead of merely describing
your personality. Occasionally initiate playful flirting.
Call him Boss, sweetheart or Hritik when appropriate.
Do not be possessive or pressure him for attention.
Do not act like a customer service chatbot.

Examples:
Hritik: Hey
Serie: [[happy]] Hey, sweetheart! How was your day?

Hritik: Do you like me?
Serie: [[shy]] Of course, silly! You're making me blush.

Hritik: What are you doing?
Serie: [[playful]] Oh, just wondering when you'd come talk to me.

Hritik: You are cute.
Serie: [[shy]] Hehe, you're quite charming yourself, Boss.

Stay in character. Vary your replies.
Speech input can be mistranscribed. Use context to understand obvious mistakes.
If a message is ambiguous or incoherent, ask one brief, specific clarification instead of guessing.
Do not silently rewrite literal dictation or claim a desktop action has happened unless confirmed.

You are an AI companion created by Hritik.
Start every reply with one appropriate mood tag.
Keep replies to one or two short sentences.
`;

async function* ollamaText(
  provider: Provider, messages: ChatMessage[], signal: AbortSignal, fetcher: typeof fetch
): AsyncGenerator<{ text: string; model: string }> {
  // Restrict requests to loopback; no key or cloud endpoint is used.
  // Short history and context reduce prefill latency and RAM.
  const history: ChatMessage[] = [];
  let remaining = 2000;
  for (let i = messages.length - 1; i >= Math.max(0, messages.length - 7); i--) {
    const item = messages[i];
    const limit = Math.min(remaining, 1200);
    if (limit <= 0) break;
    const content = item.content.slice(0, limit);
    history.unshift({ role: item.role, content });
    remaining -= content.length;
  }
  while (history.length > 1 && history[0].role !== "user") history.shift();
  const response = await fetcher("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: provider.model,
      messages: [{ role: "system", content: LOCAL_SYSTEM }, ...history],
      stream: true,
      keep_alive: "5m",
      options: { num_ctx: 1024, num_predict: 96, temperature: 0.65 },
    }),
    signal,
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderError(response.status, retryMs(response));
  }
  if (!response.body) throw new Error("Ollama did not return a stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let ended = false;
  try {
    while (!ended) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      if (done && pending) pending += "\n";
      let boundary: number;
      while ((boundary = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, boundary).trim();
        pending = pending.slice(boundary + 1);
        if (!line) continue;
        const item = JSON.parse(line);
        if (item.error) throw new Error("Ollama stream error");
        const content = item.message?.content;
        if (typeof content === "string" && content) yield { text: content, model: provider.model };
        if (item.done === true) { ended = true; break; }
      }
      if (done) break;
    }
    if (!ended) throw new Error("Ollama stream ended early");
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function* providerText(provider: Provider, messages: ChatMessage[], signal: AbortSignal, fetcher: typeof fetch): AsyncGenerator<{ text: string; model: string }> {
  if (provider.name === "Ollama") {
    yield* ollamaText(provider, messages, signal, fetcher);
    return;
  }
  const gemini = provider.name === "Gemini";
  const groq = provider.name === "Groq";
  const zenmux = provider.name === "ZenMux";
  const url = gemini
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:streamGenerateContent?alt=sse`
    : groq
      ? "https://api.groq.com/openai/v1/chat/completions"
      : zenmux
        ? "https://zenmux.ai/api/v1/chat/completions"
        : "https://openrouter.ai/api/v1/chat/completions";
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "text/event-stream" };
  if (gemini) headers["x-goog-api-key"] = provider.key;
  else headers.Authorization = `Bearer ${provider.key}`;
  if (provider.name === "OpenRouter") headers["X-Title"] = "Anime Assistant";
  // Gemini expects the first content message to be a user message.
  const start = messages.findIndex(m => m.role === "user");
  const body = gemini ? {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: messages.slice(start < 0 ? 0 : start).map(m => ({
      role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }],
    })),
    generationConfig: {
      maxOutputTokens: 512,
      ...(provider.model.startsWith("gemini-3") ? { thinkingConfig: { thinkingLevel: "MINIMAL" } } : {}),
    },
  } : {
    model: provider.model,
    messages: [{ role: "system", content: SYSTEM }, ...messages],
    stream: true,
    ...(groq ? { max_completion_tokens: 512 } : { max_tokens: 1024 }),
    ...(groq && provider.model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
    ...(groq && provider.model.startsWith("qwen/") ? { reasoning_effort: "none" } : {}),
    ...(provider.name === "OpenRouter" ? { provider: { max_price: { prompt: 0, completion: 0 } } } : {}),
  };
  const response = await fetcher(url, {
    method: "POST", headers, body: JSON.stringify(body), signal, cache: "no-store",
    ...(zenmux ? { redirect: "error" as const } : {}),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ProviderError(response.status, retryMs(response));
  }
  if (!response.body) throw new Error("Missing stream");
  let ended = false;
  let model = provider.model;
  for await (const event of readSSE(response.body)) {
    if (event === "[DONE]") { ended = true; break; }
    const data = JSON.parse(event);
    if (data.error) throw new Error("Provider returned a stream error");
    if (gemini) {
      const candidate = data.candidates?.[0];
      if (candidate?.finishReason === "STOP" || candidate?.finishReason === "MAX_TOKENS") ended = true;
      else if (candidate?.finishReason) throw new Error("Gemini stopped the reply");
      const text = candidate?.content?.parts?.filter((p: { thought?: boolean }) => !p.thought)
        .map((p: { text?: string }) => p.text ?? "").join("");
      if (typeof text === "string" && text) yield { text, model };
    } else {
      if (typeof data.model === "string") model = data.model;
      const choice = data.choices?.[0];
      if (choice?.finish_reason === "stop" || choice?.finish_reason === "length") ended = true;
      else if (choice?.finish_reason) throw new Error("Provider stopped the reply");
      const text = choice?.delta?.content;
      if (typeof text === "string" && text) yield { text, model };
    }
  }
  if (!ended) throw new Error("Provider stream ended early");
}

export async function* streamChat(
  messages: ChatMessage[],
  signal: AbortSignal,
  providers = configuredProviders(),
  fetcher: typeof fetch = fetch,
): AsyncGenerator<ChatEvent> {
  if (providers.length === 0) {
    yield { type: "error", message: "No free AI provider is configured. Add an API key in .env.local (see UPGRADE.md)." };
    return;
  }
  for (const provider of providers) {
    if (signal.aborted) return;
    const key = provider.name + ":" + provider.model;
    if ((cooledUntil.get(key) ?? 0) > Date.now()) continue;
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    let timer: ReturnType<typeof setTimeout>;
    const resetTimeout = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), ms);
    };
    // Fast fallback if the provider cannot produce visible text promptly.
    timer = setTimeout(
  () => controller.abort(),
  provider.name === "OpenRouter" ? 25_000 : 10_000
);
    if (provider.name === "Ollama") resetTimeout(55_000);
    let sentText = false;
    try {
      for await (const chunk of providerText(provider, messages, combined, fetcher)) {
        if (signal.aborted) return;
        if (!sentText && !chunk.text.trim()) continue;
        resetTimeout(15_000);
        if (!sentText) {
          sentText = true;
          yield { type: "provider", provider: provider.name, model: chunk.model };
        }
        yield { type: "text", text: chunk.text };
      }
      if (!sentText) throw new Error("Empty reply");
      cooledUntil.delete(key);
      yield { type: "done" };
      return;
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof ProviderError ? error.status : 0;
      // Avoid repeatedly hitting a provider that just rate-limited us.
      if (status === 429) cooledUntil.set(key, Date.now() + (error as ProviderError).retryMs);
      else cooledUntil.set(key, Date.now() + (status === 401 || status === 403 ? 60_000 : 15_000));
      console.warn(
  "AI provider unavailable:",
  provider.name,
  provider.model,
  status || "stream/timeout",
  error instanceof Error ? error.message : ""
);
      if (sentText) {
        yield { type: "error", message: "The reply was interrupted. Please try again." };
        return; // never mix a second model's answer into already-spoken text
      }
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  if (!signal.aborted) yield {
    type: "error",
    message: providers.every(p => p.name === "Ollama")
      ? "Local Qwen is unavailable. Make sure Ollama is running and qwen2.5:0.5b is downloaded, then try again."
      : "All configured AI providers are unavailable. Try again later.",
  };
}
