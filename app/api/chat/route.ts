import { sanitizeMessages, streamChat } from "@/lib/chat-router";


export async function POST(request: Request) {
  let body: { messages?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const messages = sanitizeMessages(body?.messages);
  if (!messages.length || messages.at(-1)?.role !== "user") {
    return Response.json({ error: "Please provide a user message." }, { status: 400 });
  }
  const abort = new AbortController();
  const signal = AbortSignal.any([abort.signal, request.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of streamChat(messages, signal)) {
          if (signal.aborted) break;
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        }
      } catch {
        if (!signal.aborted) controller.enqueue(encoder.encode(JSON.stringify({
          type: "error", message: "Chat temporarily unavailable.",
        }) + "\n"));
      } finally {
        if (!abort.signal.aborted) controller.close();
      }
    },
    cancel() { abort.abort(); },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
