// app/api/transcribe/route.ts
export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return new Response("Missing OPENAI_API_KEY", { status: 500 });

    const form = await req.formData();
    const audio = form.get("audio");
    if (!(audio instanceof File)) return new Response("Missing audio file", { status: 400 });

    const fd = new FormData();
    fd.append("file", audio);
    fd.append("model", "whisper-1");
    fd.append("language", "en"); // ✅ force English
    fd.append(
      "prompt",
      "Transcribe clear English speech in a mindfulness coaching context."
    ); // optional bias to English domain

    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` }, // don't set Content-Type manually
      body: fd,
    });

    if (!r.ok) {
      const err = await r.text();
      return new Response(err, { status: 500 });
    }

    const data = await r.json();
    return Response.json({ text: data.text });
  } catch (e: any) {
    console.error("Transcription error:", e);
    return new Response(e?.message || "Server error", { status: 500 });
  }
}
