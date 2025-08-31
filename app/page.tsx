"use client";
import React, { useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string };

export default function RealtimeMindfulness() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);

  // Local recording state
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // debounce timer: if we stop receiving deltas, clear “coach talking”
  const speakDebounceRef = useRef<number | null>(null);

  function append(who: Log["who"], text: string) {
    if (!text) return;
    setLogs((L) => [...L, { who, text }]);
  }

  function markAssistantSpeaking() {
    setAssistantSpeaking(true);
    if (speakDebounceRef.current) {
      window.clearTimeout(speakDebounceRef.current);
      speakDebounceRef.current = null;
    }
    speakDebounceRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      speakDebounceRef.current = null;
    }, 800);
  }

  // Extract final assistant text if it only arrives on "response.completed"
  function extractFinalAssistantText(msg: any): string | null {
    const blocks = msg?.response?.output_text;
    if (Array.isArray(blocks) && typeof blocks[0]?.content === "string" && blocks[0].content.trim()) {
      return blocks[0].content;
    }
    const out = msg?.response?.output;
    if (Array.isArray(out)) {
      const texts: string[] = [];
      for (const block of out) {
        for (const c of block?.content ?? []) {
          if (typeof c?.text === "string") texts.push(c.text);
        }
      }
      const joined = texts.join("");
      if (joined.trim()) return joined;
    }
    return null;
  }

  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    try {
      // 1) Fresh ephemeral token
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) throw new Error(await tokenRes.text());
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      // 2) PeerConnection for receiving assistant audio
      const pc = new RTCPeerConnection();
      pcRef.current = pc;

      // We'll only RECEIVE audio (assistant voice). No local track needed.
      pc.addTransceiver("audio", { direction: "recvonly" });

      pc.ontrack = (e) => {
        const remote = remoteAudioRef.current!;
        remote.srcObject = e.streams[0];
        remote.play().catch(() => {});
      };

      // Data channel to receive events (assistant text deltas, completion, etc.)
      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;

      dc.onmessage = (ev) => {
        let msg: any;
        try { msg = JSON.parse(ev.data); } catch { return; }
        const t: string = String(msg.type || "");

        // ASSISTANT text deltas
        if ((t.includes("response.output_text") || t.includes("response.text")) && msg.delta) {
          append("coach", msg.delta);
          markAssistantSpeaking();
          return;
        }
        if ((t.includes("response.output_text.done") || t.includes("response.text.done")) && msg.text) {
          append("coach", msg.text);
          markAssistantSpeaking();
          return;
        }

        // ASSISTANT audio deltas (names vary by snapshot)
        if (
          t.includes("response.output_audio.delta") ||
          t.includes("response.audio.delta") ||
          t.includes("response.speech.delta")
        ) {
          markAssistantSpeaking();
          return;
        }

        if (t === "response.completed") {
          const finalText = extractFinalAssistantText(msg);
          if (finalText) append("coach", finalText);
          setAssistantSpeaking(false);
          if (speakDebounceRef.current) {
            window.clearTimeout(speakDebounceRef.current);
            speakDebounceRef.current = null;
          }
          append("coach", ""); // visual separator
        }
      };

      // 3) Offer (receive-only audio) + wait for ICE
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: false });
      await pc.setLocalDescription(offer);
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();
        const onIce = () => {
          if (pc.iceGatheringState === "complete") {
            pc.removeEventListener("icegatheringstatechange", onIce);
            resolve();
          }
        };
        pc.addEventListener("icegatheringstatechange", onIce);
      });

      // 4) Send SDP to Realtime
      const resp = await fetch("https://api.openai.com/v1/realtime", {
        method: "POST",
        body: pc.localDescription!.sdp!,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/sdp",
          "OpenAI-Beta": "realtime=v1",
        },
      });
      if (!resp.ok) throw new Error(await resp.text());
      const answer = await resp.text();
      await pc.setRemoteDescription({ type: "answer", sdp: answer });

      setConnected(true);
      append("coach", "Hi — I’m here with you. Tap Speak, then Stop to send your thought.");
    } catch (e: any) {
      alert(e?.message || "Failed to connect.");
      console.error(e);
      await disconnect();
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    // stop recording if active
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
    setAssistantSpeaking(false);
    if (speakDebounceRef.current) {
      window.clearTimeout(speakDebounceRef.current);
      speakDebounceRef.current = null;
    }

    const pc = pcRef.current;
    if (pc) {
      pc.close();
    }
    pcRef.current = null;

    setConnected(false);
  }

  // ---- Push-to-Talk as "record locally → send on Stop" ----
  async function startRecording() {
    // Get mic for MediaRecorder only (local capture)
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    chunksRef.current = [];
    const mr = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
    mediaRecorderRef.current = mr;

    mr.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };
    mr.onstop = async () => {
      try {
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        // 1) Transcribe as one chunk
        const form = new FormData();
        form.append("audio", blob, "turn.webm");
        const res = await fetch("/api/transcribe", { method: "POST", body: form });
        if (!res.ok) throw new Error(await res.text());
        const { text } = await res.json();
        const userText = (text || "").trim();
        if (!userText) {
          append("you", "[Unintelligible / empty]");
          return;
        }

        // 2) Log once for the full turn
        append("you", userText);

        // 3) Send to Realtime as one message
        const dc = dcRef.current;
        if (dc && dc.readyState === "open") {
          dc.send(JSON.stringify({ type: "input_text", text: userText }));
        }
      } catch (err: any) {
        console.error(err);
        append("you", "[Transcription failed]");
      } finally {
        // stop all tracks from local stream so mic icon turns off
        for (const track of (mediaRecorderRef.current?.stream?.getTracks() || [])) {
          try { track.stop(); } catch {}
        }
        mediaRecorderRef.current = null;
      }
    };

    mr.start();
    setRecording(true);
  }

  function stopRecording() {
    if (!mediaRecorderRef.current) return;
    if (mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
  }

  function toggleRecording() {
    if (!connected) return;
    if (recording) stopRecording();
    else startRecording();
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="w-full max-w-3xl">
        <h1 className="text-2xl md:text-3xl font-semibold mb-2">Mindfulness — One-Turn Voice</h1>
        <p className="opacity-80 mb-4">
          Tap <em>Connect</em>. When ready, tap <em>Speak</em>, share your thought, then tap <em>Stop</em> to send it as one message.
        </p>

        <div className="flex flex-wrap gap-3 mb-4 items-center">
          {!connected ? (
            <button
              onClick={connect}
              disabled={connecting}
              className="px-4 py-2 rounded-2xl bg-emerald-500 hover:bg-emerald-600 text-black font-medium shadow disabled:opacity-60"
            >
              {connecting ? "Connecting…" : "🔊 Connect"}
            </button>
          ) : (
            <>
              <button
                onClick={disconnect}
                className="px-4 py-2 rounded-2xl bg-rose-500 hover:bg-rose-600 text-black font-medium shadow"
              >
                ⏹️ Disconnect
              </button>

              {/* Speak shows only AFTER connected; disabled while coach is talking */}
              <button
                onClick={toggleRecording}
                disabled={assistantSpeaking}
                className={`px-4 py-2 rounded-2xl font-medium shadow border ${
                  recording
                    ? "bg-amber-400 text-black border-amber-500 hover:bg-amber-300"
                    : assistantSpeaking
                    ? "bg-neutral-800 border-neutral-700 opacity-70 cursor-not-allowed"
                    : "bg-neutral-900 border-neutral-700 hover:bg-neutral-800"
                }`}
                title={assistantSpeaking ? "Assistant is speaking…" : "Record a message"}
                aria-disabled={assistantSpeaking}
              >
                {recording ? "🛑 Stop" : assistantSpeaking ? "🔇 Coach talking…" : "🎙️ Speak"}
              </button>
            </>
          )}
        </div>

        {/* Logs panel */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/40 backdrop-blur p-4 space-y-2 max-h-[60vh] overflow-y-auto">
          {logs.length === 0 && (
            <p className="opacity-60">
              After you Stop, your whole utterance appears as a single message, followed by the coach’s reply.
            </p>
          )}
          {logs.map((l, i) => (
            <div key={i} className={`text-sm leading-relaxed ${l.who === "you" ? "text-emerald-300" : "text-cyan-300"}`}>
              <b className="opacity-80">{l.who === "you" ? "You" : "Coach"}:</b> {l.text}
            </div>
          ))}
        </div>

        <audio ref={remoteAudioRef} autoPlay playsInline />
        <footer className="text-xs opacity-60 mt-4">Audio is recorded locally; only sent on Stop.</footer>
      </div>
    </div>
  );
}
