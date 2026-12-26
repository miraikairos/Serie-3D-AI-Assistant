// Serie native TTS cancellation v1
export async function POST(request: Request) {
  const startedAt = performance.now();
  // This is a safety deadline, not an added delay. Client cancellation
  // still takes effect immediately and includes the response-body download.
  const timeout = AbortSignal.timeout(30_000);
  try {
    const data = await request.json();
    const text = data?.text;

    if (typeof text !== "string" || !text.trim() || text.length > 2000) {
      return Response.json({ error: "Invalid text" }, { status: 400 });
    }

    const response = await fetch("http://127.0.0.1:5000", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([request.signal, timeout]),
    });

    if (!response.ok) {
      console.warn("Native TTS: backend HTTP", response.status);
      await response.body?.cancel().catch(() => {});
      return Response.json({ error: "Native Kokoro failed" }, { status: 502 });
    }

    const audio = await response.arrayBuffer();
    console.info("Native TTS delivered:", Math.round(performance.now()-startedAt), "ms");
    return new Response(audio, {
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const elapsed = Math.round(performance.now()-startedAt);
    if (request.signal.aborted) {
      console.info("Native TTS: client cancelled after", elapsed, "ms");
      return Response.json({ error: "Voice request cancelled" }, { status: 499 });
    }
    if (timeout.aborted) {
      console.warn("Native TTS: timeout after", elapsed, "ms");
      return Response.json({ error: "Kokoro timed out" }, { status: 504 });
    }
    console.warn("Native TTS: backend unavailable after", elapsed, "ms",
      error instanceof Error ? error.name : "Error");
    return Response.json({ error: "Native Kokoro unavailable" }, { status: 503 });
  }
}
