// Serie smart tasks v1 — server-side only. Never expose provider keys.
const MODELS = ["z-ai/glm-4.6v-flash-free", "dots-studio/dots3-note-prev"];
const APPS = ["Notepad", "Calculator", "File Explorer", "Settings", "VS Code", "Chrome", "Brave", "Edge", "Paint", "Task Manager", "Control Panel", "Snipping Tool", "Microsoft Store", "Display Settings", "Sound Settings", "Wi-Fi Settings", "Bluetooth Settings", "Storage Settings", "Windows Update"];
const ACTIONS = ["open_folder", "open_file", "list_folder", "create_folder", "reveal_file", "copy_path", "open_url", "search_web", "search_youtube", "search_wikipedia", "open_app"];
const cooldown = new Map<string, number>();
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

function parseIntent(text: string, kind: string) {
  // Accept only JSON, never an arbitrary command, executable path or shell script.
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const obj = JSON.parse(cleaned);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  if (kind === "plan") {
    if (!Array.isArray(obj.actions) || obj.actions.length < 1 || obj.actions.length > 3) return null;
    if (obj.actions.some((a: any) => !a || !ACTIONS.includes(a.type) || typeof a.target !== "string" || !a.target.trim() || a.target.length > 300)) return null;
    return { actions: obj.actions.map((a: any) => ({ type: a.type, target: a.target.trim() })) };
  }
  const app = APPS.find(a => a.toLowerCase() === String(obj.app ?? "").trim().toLowerCase());
  if (!app) return null;
  if (kind === "app") return { app };
  if (obj.action !== "open" && obj.action !== "close") return null;
  return { app, action: obj.action };
}

export async function POST(request: Request) {
  // This private local API is only used by the desktop main process.
  // Local mode and the default cloud-chat-only mode do not enable cloud tasks.
  const mode = process.env.SERIE_CHAT_MODE?.trim().toLowerCase();
  const key = process.env.ZENMUX_API_KEY?.trim();
  if (mode !== "hybrid" || !key || key.includes("YOUR_")) return reply({ unavailable: true }, 503);
  const host = new URL(request.url).hostname;
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]") return reply({ error: "Local requests only" }, 403);
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).hostname !== host) return reply({ error: "Local requests only" }, 403);
    } catch { return reply({ error: "Invalid origin" }, 403); }
  }
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) return reply({ error: "JSON required" }, 415);
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 8192) return reply({ error: "Request too large" }, 413);
  let input;
  try {
    const raw = await request.text();
    if (raw.length > 8192) return reply({ error: "Request too large" }, 413);
    input = JSON.parse(raw);
  } catch { return reply({ error: "Invalid JSON" }, 400); }
  const kind = input?.kind;
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (!["app", "intent", "draft", "plan"].includes(kind) || !text || text.length > (kind === "draft" ? 1000 : 140))
    return reply({ error: "Invalid task request" }, 400);
  const system = kind === "plan"
    ? 'Interpret a possibly misheard desktop request into a tiny allowlisted plan. Return exactly JSON {"actions":[{"type":"open_folder","target":"@downloads"}]}. Up to three actions. Supported types: '+ACTIONS.join(", ")+'. Folder targets may be exact explicitly described drive paths, or @downloads, @desktop, @documents, @pictures, @music, @videos, @home. Website targets must be an explicitly requested site name or HTTP(S) URL. For open_app, allowed names: '+APPS.join(", ")+'. Never invent paths, sites, commands or actions. Never interpret a general chat or a request to delete files, access credentials, change security settings, or run scripts. If uncertain, return {"actions":[]}. The app will require user confirmation.'
    : kind === "draft"
    ? "Write the explicitly requested original document in plain text. For essays and reports, include a title, clear introduction, useful body, and conclusion. Follow the requested language and length; default to 150-230 words. No mood tags, fake citations, chatbot preface, or instructions to execute computer commands. Output only the document. If the request starts CONTINUE_DOCUMENT, output only additional substantive sections and paragraphs; do not repeat the title, introduction, or conclusion. If the request starts CODE_DOCUMENT, return only complete source code in the specified programming language, not an essay, Markdown fence, or explanation. Use class Main and no package for Java."
    : "You are a cautious Windows app-name and intent resolver. The user text may be a mistaken speech transcription. Allowed app names: " + APPS.join(", ") + ". Never invent app names, commands, paths, or tools. " +
      (kind === "app"
        ? 'Return exactly JSON {"app":"allowed name"} or {"app":""} if uncertain. Only resolve the app-name fragment, not a task.'
        : 'Return exactly JSON {"action":"open","app":"allowed name"} or {"action":"close","app":"allowed name"} only for an explicit request to open or close a listed Windows app. If unclear, conversational, about an avatar, or not an app request, return {"action":"","app":""}.');
  const budget = AbortSignal.any([request.signal, AbortSignal.timeout(kind === "draft" ? 35000 : 10000)]);
  for (const model of MODELS) {
    if (budget.aborted) break;
    if ((cooldown.get(model) ?? 0) > Date.now()) continue;
    try {
      const response = await fetch("https://zenmux.ai/api/v1/chat/completions", {
        method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: text }],
          stream: false, max_tokens: kind === "draft" ? 1000 : kind === "plan" ? 320 : 192 }),
        signal: AbortSignal.any([budget, AbortSignal.timeout(kind === "draft" ? 24000 : 7500)]),
        cache: "no-store", redirect: "error",
      });
      if (!response.ok) {
        cooldown.set(model, Date.now() + (response.status === 429 ? 60000 : 15000));
        await response.body?.cancel().catch(() => {});
        continue;
      }
      const data = await response.json();
      const content = typeof data?.choices?.[0]?.message?.content === "string" ? data.choices[0].message.content.trim() : "";
      if (!content || data.error) continue;
      if (kind === "draft") return reply({ text: content.slice(0, 10000), truncated: data.choices[0].finish_reason === "length" || content.length > 10000, model });
      const intent = parseIntent(content, kind);
      if (intent) return reply({ ...intent, model });
      return reply({ unavailable: true });
    } catch {
      if (budget.aborted) break;
      cooldown.set(model, Date.now() + 15000);
    }
  }
  return reply({ unavailable: true }, 503);
}
