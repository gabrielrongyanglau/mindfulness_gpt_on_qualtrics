export const runtime = "nodejs"; // Need Node for Buffer

import OpenAI, { toFile } from "openai";

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const audio = form.get("audio");
    const voice = String(form.get("voice") || "alloy");
    const historyRaw = String(form.get("history") || "[]");

    if (!(audio instanceof File)) {
      return new Response("Missing audio file", { status: 400 });
    }

    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

    // 1) Speech → text (transcribe)
    const transcription = await openai.audio.transcriptions.create({
      model: "whisper-1",
      file: await toFile(audio, "speech.webm"),
      // language: "en", // optionally force language
    });
    const userText = transcription.text?.trim?.() || "";

    // 2) Chat (mindfulness coach)
    const sys =
      "You are a compassionate mindfulness coach. Be validating, warm, and practical. Offer one short reflection, one mindful cue (breath/body anchor), and one tiny next step. Keep replies under 120 words.";
    let messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: sys },
    ];
    try {
      const past = JSON.parse(historyRaw);
      if (Array.isArray(past)) {
        for (const m of past) {
          if (m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string") {
            messages.push(m);
          }
        }
      }
    } catch {}
    messages.push({ role: "user", content: userText });

    const completion = await openai.chat.completions.create({
      model: "gpt-4o-mini",
      temperature: 0.7,
      messages,
    });
    const assistantText = completion.choices?.[0]?.message?.content || "";

    // 3) Text → speech (assistant voice)
    const speech = await openai.audio.speech.create({
      model: "gpt-4o-mini-tts",
      voice,
      input: assistantText,
      // response_format: "mp3", // default is mp3, you can set "wav" if you prefer
    });

    const audioBuffer = Buffer.from(await speech.arrayBuffer());

    return new Response(
      JSON.stringify({
        userText,
        assistantText,
        audioBase64: audioBuffer.toString("base64"),
        audioMime: "audio/mpeg",
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  } catch (err: any) {
    console.error(err);
    return new Response(err?.message || "Server error", { status: 500 });
  }
}
