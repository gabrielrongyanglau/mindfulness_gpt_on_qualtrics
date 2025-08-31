export const runtime = "nodejs";

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}

export async function POST(req: Request) {
  try {
    const key = process.env.OPENAI_API_KEY;
    if (!key) return new Response("Missing OPENAI_API_KEY", { status: 500 });

    let body: any = {};
    try { body = await req.json(); } catch {}

    const r = await fetch("https://api.openai.com/v1/realtime/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: body.model ?? "gpt-4o-realtime-preview-2024-12-17",
        modalities: ["audio", "text"],
        voice: "alloy", // fixed voice (no UI selector)
        instructions:
          body.instructions ??
          "You are a compassionate mindfulness coach. Be validating, warm, and practical. Offer one short reflection, one mindful cue (breath/body anchor), and one tiny next step. Keep replies under 120 words. If user is distressed, respond gently and suggest grounding.",

        // WebRTC: DO NOT set input_audio_format
        turn_detection: { type: "server_vad" },

        // Enable live transcripts of the user's speech (emits events on data channel)
        input_audio_transcription: {
          model: "gpt-4o-transcribe" // or "gpt-4o-mini-transcribe"
          // language: "en",
        },
      }),
    });

    if (!r.ok) return new Response(await r.text(), { status: 500 });
    const data = await r.json();

    return new Response(JSON.stringify({ client_secret: data.client_secret }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (e: any) {
    return new Response(e?.message || "Server error", {
      status: 500,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  }
}
