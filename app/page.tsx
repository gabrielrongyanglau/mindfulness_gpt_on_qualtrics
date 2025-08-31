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

  // --- NEW: queue messages until data channel is open ---
  const dcOpenRef = useRef(false);
  const outboundQueueRef = useRef<string[]>([]);

  // Local recording
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const speakDebounceRef = useRef<number | null>(null);

  function append(who: Log["who"], text: string) {
    if (!text) return;
    setLogs(l => [...l, { who, text }]);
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

  function clearSpeakingDebounce() {
    if (speakDebounceRef.current) {
      window.clearTimeout(speakDebounceRef.current);
      speakDebounceRef.current = null;
    }
  }

  // --- NEW: safe sender that queues until DC is open ---
  function sendRealtime(event: any) {
    const s = JSON.stringify(event);
    const dc = dcRef.current;
    if (dc && dc.readyState === "open" && dcOpenRef.current) {
      dc.send(s);
    } else {
      outboundQueueRef.current.push(s);
    }
  }

  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    try {
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) throw new Error(await tokenRes.text());
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      pc.addTransceiver("audio", { direction: "recvonly" });

      pc.ontrack = (e) => {
        const remote = remoteAudioRef.current!;
        remote.srcObject = e.streams[0];
        remote.play().catch(() => {});
      };

      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;
      dcOpenRef.current = false;

      dc.onopen = () => {
        dcOpenRef.current = true;
        // flush queued messages
        for (const m of outboundQueueRef.current) dc.send(m);
        outboundQueueRef.current = [];
      };

      dc.onmessage = (ev) => {
        // Some servers may send plain strings
        if (typeof ev.data === "string") {
          try {
            const msg = JSON.parse(ev.data);
            handleRealtimeEvent(msg);
          } catch {
            // Fallback: append raw string
            append("coach", ev.data);
          }
        } else {
          // If it's a Blob/ArrayBuffer, try to read as text
          if (ev.data?.text) {
            (ev.data as Blob).text().then(t => {
              try { handleRealtimeEvent(JSON.parse(t)); }
              catch { append("coach", t); }
            }).catch(() => {});
          }
        }
      };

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
      append("coach", "Hi — I’m here. Tap Speak, share your thought, then Stop to send it.");
    } catch (e: any) {
      alert(e?.message || "Failed to connect.");
      console.error(e);
      await disconnect();
    } finally {
      setConnecting(false);
    }
  }

  function handleRealtimeEvent(msg: any) {
    const t: string = String(msg.type || "");

    // Streaming text
    if ((t.includes("response.output_text") || t.includes("response.text")) && msg.delta) {
      append("coach", msg.delta);
      markAssistantSpeaking();
      return;
    }

    // Final text chunk (done)
    if ((t.includes("response.output_text.done") || t.includes("response.text.done")) && msg.text) {
      append("coach", msg.text);
      markAssistantSpeaking();
      return;
    }

    // Audio deltas → mark speaking
    if (
      t.includes("response.output_audio.delta") ||
      t.includes("response.audio.delta") ||
      t.includes("response.speech.delta")
    ) {
      markAssistantSpeaking();
      return;
    }

    // Completed → compile final text if present
    if (t === "response.completed") {
      const blocks = msg?.response?.output_text;
      if (Array.isArray(blocks)) {
        const finalFull = blocks.map((b: any) => b?.content || "").join("").trim();
        if (finalFull) append("coach", finalFull);
      }
      setAssistantSpeaking(false);
      clearSpeakingDebounce();
      append("coach", ""); // optional separator
    }
  }

  async function disconnect() {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
    setAssistantSpeaking(false);
    if (speakDebounceRef.current) {
      window.clearTimeout(speakDebounceRef.current);
      speakDebounceRef.current = null;
    }
    outboundQueueRef.current = [];
    dcOpenRef.current = false;

    const pc = pcRef.current;
    if (pc) pc.close();
    pcRef.current = null;
    setConnected(false);
  }

  // --- Record locally → transcribe → send once ---
  async function startRecording() {
    const mic = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    chunksRef.current = [];
    const mr = new MediaRecorder(mic, { mimeType: "audio/webm;codecs=opus" });
    mediaRecorderRef.current = mr;

    mr.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };

    mr.onstop = async () => {
      try {
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });

        // Transcribe once (force English if needed on server)
        const fd = new FormData();
        fd.append("audio", blob, "turn.webm");
        const res = await fetch("/api/transcribe", { method: "POST", body: fd });
        if (!res.ok) throw new Error(await res.text());
        const { text } = await res.json();
        const userText = (text || "").trim();

        // Log the whole turn
        append("you", userText || "[Unintelligible / empty]");

        // Send to Realtime: ensure DC is open (queue if not yet open)
        if (userText) {
          sendRealtime({ type: "input_text", text: userText });
          sendRealtime({ type: "response.create", response: { modalities: ["audio", "text"] } });
        }
      } catch (err) {
        console.error(err);
        append("you", "[Transcription failed]");
      } finally {
        try { mediaRecorderRef.current?.stream?.getTracks()?.forEach(t => t.stop()); } catch {}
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
    recording ? stopRecording() : startRecording();
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="w-full max-w-3xl">
        <h1 className="text-2xl md:text-3xl font-semibold mb-2">Mindfulness — One-Turn Voice</h1>
        <p className="opacity-80 mb-4">
          Connect, then Speak → Stop to send each thought as a single message. The coach replies with voice and text.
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

        {/* Logs */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/40 backdrop-blur p-4 space-y-2 max-h-[60vh] overflow-y-auto">
          {logs.length === 0 && (
            <p className="opacity-60">After Stop, your whole utterance shows as one line, then the coach’s reply appears.</p>
          )}
          {logs.map((l, i) => (
            <div key={i} className={`text-sm leading-relaxed ${l.who === "you" ? "text-emerald-300" : "text-cyan-300"}`}>
              <b className="opacity-80">{l.who === "you" ? "You" : "Coach"}:</b> {l.text}
            </div>
          ))}
        </div>

        <audio ref={remoteAudioRef} autoPlay playsInline />
        <footer className="text-xs opacity-60 mt-4">Audio is recorded locally; only uploaded on Stop.</footer>
      </div>
    </div>
  );
}
