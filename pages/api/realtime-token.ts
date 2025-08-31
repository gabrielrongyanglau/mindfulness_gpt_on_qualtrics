// pages/api/realtime-token.ts
import type { NextApiRequest, NextApiResponse } from "next";

type ReqBody = {
  instructions?: string;   // optional freeform instructions
  preset?: "mindfulness" | "mindwandering"; // optional server presets
  voice?: string;          // e.g., "alloy"
  model?: string;          // e.g., "gpt-4o-realtime-preview"
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  // --- CORS for Qualtrics iframe ---
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    return res.status(204).end();
  }
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: "Missing OPENAI_API_KEY on server" });

  try {
    const {
      instructions,
      preset,
      voice = "alloy",
      model = "gpt-4o-realtime-preview",
    } = (req.body || {}) as ReqBody;

    // Choose instructions priority: preset -> client instructions -> default
    const base =
      (preset && PRESETS[preset]) ||
      instructions ||
      "You are a warm, steady mindfulness guide. Give short, concrete audio cues and wait for the user to speak.";

    // Hard-append enforcement so all replies are Standard English
    const finalInstructions =
      `${base}\n\nIMPORTANT: Reply only in clear, concise Standard English. Do not use slang, dialects, or non-standard grammar.`.trim();

    const resp = await fetch("https://api.openai.com/v1/realtime/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        modalities: ["audio", "text"],
        voice,
        instructions: finalInstructions,
        // Server-side VAD for push-to-talk turn-taking
        turn_detection: {
          type: "server_vad",
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: 700,
        },
      }),
    });

    const data = await resp.json();
    if (!resp.ok) return res.status(resp.status).json(data);

    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(data); // includes client_secret.value
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || "Unknown server error" });
  }
}
