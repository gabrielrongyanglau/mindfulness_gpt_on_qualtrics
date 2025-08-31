// app/api/realtime-token/route.ts
export const runtime = "nodejs";

export async function POST() {
  try {
    const apiKey = process.env.OPENAI_API_KEY!;
    if (!apiKey) return new Response("Missing OPENAI_API_KEY", { status: 500 });

    // Create a short-lived Realtime session + ephemeral token
    // TTL is short (≈1 min). Client must fetch a fresh token right before connecting.
    const r = await fetch("https://api.openai.com/v1/realtime/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        // Choose a realtime model snapshot
        model: "gpt-4o-realtime-preview-2024-12-17",
        modalities: ["audio", "text"],
        voice: "alloy",
        // Initial always-on system prompt for your mindfulness coach
        instructions:
          "You are a compassionate mindfulness coach. Be validating, warm, and practical. Offer one short reflection, one mindful cue (breath/body anchor), and one tiny next step. Keep replies under 120 words. If user is distressed, respond gently and suggest grounding.",
        // Optional: enable server VAD so it auto-detects when user stops speaking
        input_audio_format: { type: "webm" },
        turn_detection: { type: "server_vad" },
      }),
    });

    if (!r.ok) {
      const t = await r.text();
      return new Response(t || "Failed to create session", { status: 500 });
    }

    const data = await r.json();
    // data.client_secret.value is the ephemeral token the browser should use
    return Response.json({ client_secret: data.client_secret });
  } catch (e: any) {
    return new Response(e?.message || "Server error", { status: 500 });
  }
}
