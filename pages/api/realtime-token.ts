// pages/api/realtime-token.ts
import type { NextApiRequest, NextApiResponse } from "next";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const { instructions, voice = "alloy", model = "gpt-4o-realtime-preview" } = req.body || {};

    const r = await fetch("https://api.openai.com/v1/realtime/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY!}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        // Pick a current realtime model; you can A/B this from Qualtrics if needed.
        model,
        modalities: ["audio", "text"],
        voice,                  // pick a voice once, log it as a condition
        instructions,           // <-- your mindfulness SYSTEM PROMPT goes here
        // Optional: server voice activity detection for turn-taking
        // turn_detection: { type: "server_vad", threshold: 0.5, prefix_padding_ms: 300, silence_duration_ms: 700 }
      }),
    });

    const data = await r.json();
    if (!r.ok) return res.status(r.status).json(data);
    // Returns { client_secret: { value: "..." }, id: "...", ... }
    res.status(200).json(data);
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Unknown error" });
  }
}
