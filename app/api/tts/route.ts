import { NextRequest, NextResponse } from "next/server";



export async function POST(req: NextRequest) {
  try {
    const { text } = await req.json();

    if (!text || typeof text !== "string") {
      return NextResponse.json(
        { error: "Text is required" },
        { status: 400 }
      );
    }

    const apiUrl = process.env.GPT_SOVITS_API_URL?.replace(/\/+$/, "");

    if (!apiUrl) {
      return NextResponse.json(
        { error: "GPT_SOVITS_API_URL is not configured" },
        { status: 500 }
      );
    }

    const response = await fetch(`${apiUrl}/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        refer_wav_path:
          "/content/GPT-SoVITS/kokomi-battle-voice-lines-english-oz1e7n6htm8_o5HjOnFN.mp3",
        prompt_text:
          "we should make the most of these supplies....hmm...so this is the thrilled adventure",
        prompt_language: "英文",
        text,
        text_language: "英文",
        speed: 1.0,
        top_k: 15,
        top_p: 1.0,
        temperature: 1.0,
      }),
      signal: AbortSignal.timeout(110000),
    });

    if (!response.ok) {
      const details = await response.text();
      console.error("GPT-SoVITS error:", response.status, details);

      return NextResponse.json(
        {
          error: `GPT-SoVITS returned HTTP ${response.status}`,
          details: details.slice(0, 1500),
        },
        { status: 502 }
      );
    }

    const audio = await response.arrayBuffer();

    return new Response(audio, {
      status: 200,
      headers: {
        "Content-Type":
          response.headers.get("content-type") || "audio/wav",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("TTS route error:", error);

    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Unknown TTS error",
      },
      { status: 502 }
    );
  }
}