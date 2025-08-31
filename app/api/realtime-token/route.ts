// app/api/transcribe/route.ts
export const runtime = "nodejs";

import OpenAI from "openai";

export async function POST(req: Request) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return new Response("Missing OPENAI_API_KEY", { status: 500 });

    const form = await req.formData();
    const audio = form.get("audio");
    if (!(audio instanceof File)) return new Response("Missing audio file", { status: 400 });

    const openai = new OpenAI({ apiKey });
    const transcription = await openai.audio.transcriptions.create({
      model: "whisper-1",
      file: audio, // Next's File is accepted directly by the SDK
    });

    const text = transcription.text?.trim?.() || "";
    return Response.json({ text });
  } catch (e: any) {
    console.error(e);
    return new Response(e?.message || "Transcription error", { status: 500 });
  }
}
