"use client";
import React, { useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string };

export default function RealtimeMindfulness() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);
  const [voice, setVoice] = useState("alloy");

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);

  function append(who: Log["who"], text: string) {
    setLogs((L) => [...L, { who, text }]);
  }

  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    try {
      // 1) Ask our server for a fresh ephemeral token/session
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) throw new Error(await tokenRes.text());
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      // 2) Get microphone
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = mic;

      // 3) Build PeerConnection
      const pc = new RTCPeerConnection();
      pcRef.current = pc;

      // When the model sends audio back, play it
      pc.ontrack = (e) => {
        const remote = remoteAudioRef.current!;
        remote.srcObject = e.streams[0];
        remote.play().catch(() => {
          // user gesture required – they'll press the connect button which counts
        });
      };

      // Send mic to the model
      for (const track of mic.getTracks()) pc.addTrack(track, mic);

      // Bidirectional data channel to receive events (e.g., transcripts)
      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;

      dc.onmessage = (ev) => {
        // Realtime API sends JSON events on the data channel
        // We handle a couple of common ones for logging:
        try {
          const msg = JSON.parse(ev.data);
          // Examples (names may evolve; keep generic/defensive):
          // - user transcript chunks (asr): "input_audio_buffer.speech_transcript.delta"
          // - assistant text chunks: "response.output_text.delta"
          // - finalization: "response.completed"
          if (msg.type?.includes("speech_transcript.delta") && msg.delta) {
            append("you", msg.delta);
          } else if (msg.type?.includes("response.output_text.delta") && msg.delta) {
            append("coach", msg.delta);
          } else if (msg.type === "response.completed") {
            append("coach", ""); // newline separation if you want
          }
        } catch {
          // Not JSON? Some implementations send plain strings; you could append raw
        }
      };

      // 4) Create SDP offer and send to OpenAI
      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: false,
      });
      await pc.setLocalDescription(offer);

      const resp = await fetch("https://api.openai.com/v1/realtime", {
        method: "POST",
        body: offer.sdp!,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/sdp",
          // Optional: pin a voice (can also be set in session on your server)
          "OpenAI-Beta-Voice": voice,
        },
      });
      const answer = await resp.text();
      await pc.setRemoteDescription({ type: "answer", sdp: answer });

      setConnected(true);
      append("coach", "Hi — I’m here with you. What’s on your mind?");
    } catch (e: any) {
      alert(e?.message || "Failed to connect.");
      console.error(e);
      await disconnect();
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    setConnected(false);
    const pc = pcRef.current;
    if (pc) {
      pc.getSenders().forEach((s) => s.track?.stop());
      pc.close();
    }
    pcRef.current = null;
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
  }

  // Optional: allow pressing Enter to send a text interjection that interrupts speech
  async function sendText(text: string) {
    const dc = dcRef.current;
    if (!dc || dc.readyState !== "open") return;
    // A minimal event for “new user text” — most apps use the structured “input_text” event
    dc.send(JSON.stringify({ type: "input_text", text }));
    append("you", text);
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="w-full max-w-3xl">
        <h1 className="text-2xl md:text-3xl font-semibold mb-2">Mindfulness — Realtime Voice</h1>
        <p className="opacity-80 mb-4">
          Live, low-latency conversation with a compassionate coach. Click connect and speak
          naturally; you can interrupt each other mid-sentence.
        </p>

        <div className="flex gap-3 mb-4 items-center">
          {!connected ? (
            <button
              onClick={connect}
              disabled={connecting}
              className="px-4 py-2 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-black font-medium shadow disabled:opacity-60"
            >
              {connecting ? "Connecting…" : "🔊 Connect & Start"}
            </button>
          ) : (
            <button
              onClick={disconnect}
              className="px-4 py-2 rounded-2xl bg-rose-500 hover:bg-rose-600 text-black font-medium shadow"
            >
              ⏹️ Disconnect
            </button>
          )}

          <label className="text-sm opacity-80 flex items-center gap-2">
            Voice:
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              className="bg-neutral-900 border border-neutral-700 rounded px-2 py-1"
            >
              <option value="alloy">Alloy</option>
              <option value="amber">Amber</option>
              <option value="coral">Coral</option>
              <option value="echo">Echo</option>
              <option value="verse">Verse</option>
            </select>
          </label>
        </div>

        {/* Logs panel */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/40 backdrop-blur p-4 space-y-2 max-h-[60vh] overflow-y-auto">
          {logs.length === 0 && (
            <p className="opacity-60">Logs will appear here — both your transcript and the coach’s text as it speaks.</p>
          )}
          {logs.map((l, i) => (
            <div key={i} className={`text-sm leading-relaxed ${l.who === "you" ? "text-emerald-300" : "text-cyan-300"}`}>
              <b className="opacity-80">{l.who === "you" ? "You" : "Coach"}:</b> {l.text}
            </div>
          ))}
        </div>

        {/* Optional text box to send messages that interrupt the model mid-utterance */}
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const fd = new FormData(e.currentTarget as HTMLFormElement);
            const t = String(fd.get("t") || "");
            if (t.trim()) sendText(t.trim());
            (e.currentTarget as HTMLFormElement).reset();
          }}
        >
          <input
            name="t"
            placeholder="(Optional) Type to interrupt with text…"
            className="flex-1 bg-neutral-900 border border-neutral-700 rounded px-3 py-2 text-sm"
            autoComplete="off"
          />
          <button className="px-3 py-2 rounded-lg bg-neutral-800 border border-neutral-700">Send</button>
        </form>

        <audio ref={remoteAudioRef} autoPlay playsInline />
        <footer className="text-xs opacity-60 mt-4">
          Built on OpenAI Realtime WebRTC. No permanent storage; audio is streamed only.
        </footer>
      </div>
    </div>
  );
}
