// app/api/transcribe/route.ts
export const runtime = "nodejs";

// Whisper's own defaults for deciding a segment is silence rather than speech.
const NO_SPEECH_PROB_THRESHOLD = 0.6;
const AVG_LOGPROB_THRESHOLD = -1.0;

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
    fd.append("language", "en"); // force English
    // No "prompt": on silent or very short clips Whisper tends to return the prompt
    // text itself, which was being sent to the coach as if the participant said it.
    fd.append("response_format", "verbose_json"); // gives per-segment silence scores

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
    const text = typeof data.text === "string" ? data.text.trim() : "";
    const segments: any[] = Array.isArray(data.segments) ? data.segments : [];

    // Treat the clip as silence if every segment looks like non-speech.
    const likelySilence =
      segments.length > 0 &&
      segments.every(
        (s) =>
          typeof s?.no_speech_prob === "number" &&
          s.no_speech_prob > NO_SPEECH_PROB_THRESHOLD &&
          typeof s?.avg_logprob === "number" &&
          s.avg_logprob < AVG_LOGPROB_THRESHOLD
      );

    return Response.json({ text: likelySilence ? "" : text });
  } catch (e: any) {
    console.error("Transcription error:", e);
    return new Response(e?.message || "Server error", { status: 500 });
  }
}
