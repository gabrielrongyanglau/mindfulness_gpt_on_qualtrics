"use client";
import React, { useEffect, useRef, useState } from "react";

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

  // Data channel open + queuing
  const dcOpenRef = useRef(false);
  const outboundQueueRef = useRef<string[]>([]);

  // Local recording
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // Speaking debounce (clears when no deltas for a bit)
  const speakDebounceRef = useRef<number | null>(null);

  // Live streaming text plumbing (smooth single-line updates)
  const assistantBufferRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);

  // Autoscroll anchor
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // ---------- Logging helpers ----------
  function appendYouOnce(text: string) {
    setLogs((L) => [...L, { who: "you", text }]);
  }
  function ensureCoachLine() {
    setLogs((L) => {
      if (L.length && L[L.length - 1].who === "coach") return L;
      return [...L, { who: "coach", text: "" }];
    });
  }
  function flushAssistantBuffer() {
    const chunk = assistantBufferRef.current;
    if (!chunk) return;
    assistantBufferRef.current = "";
    setLogs((L) => {
      if (!L.length || L[L.length - 1].who !== "coach") {
        return [...L, { who: "coach", text: chunk }];
      }
      const last = L[L.length - 1];
      return [...L.slice(0, -1), { ...last, text: last.text + chunk }];
    });
    rafRef.current = null;
  }
  function queueAssistantDelta(delta: string) {
    if (!delta) return;
    ensureCoachLine();
    assistantBufferRef.current += delta;
    if (rafRef.current == null) {
      rafRef.current = window.requestAnimationFrame(flushAssistantBuffer);
    }
  }
  function finishAssistantTurn() {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flushAssistantBuffer();
    // Optional: visual spacer after the coach finishes
    setLogs((L) => [...L, { who: "coach", text: "" }]);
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

  // ---------- Robust realtime event parsers ----------
  function extractAssistantDelta(msg: any): string | null {
    // flat delta
    if (typeof msg?.delta === "string") return msg.delta;
    // { delta: { text: "..." } }
    const d = msg?.delta;
    if (d && typeof d.text === "string") return d.text;
    // { delta: { content: [{ text: "..." }] } }
    const dc = d?.content;
    if (Array.isArray(dc)) {
      for (const c of dc) if (typeof c?.text === "string") return c.text;
    }
    // Some older snapshots: { text: "..." }
    if (typeof msg?.text === "string") return msg.text;
    return null;
  }
  function extractAssistantFinal(msg: any): string | null {
    // Preferred: response.output_text = [{ content: "..." }, ...]
    const blocks = msg?.response?.output_text;
    if (Array.isArray(blocks)) {
      const full = blocks.map((b: any) => b?.content ?? "").join("");
      if (full.trim()) return full;
    }
    // Newer nested: response.output[].content[].text or .content
    const out = msg?.response?.output;
    if (Array.isArray(out)) {
      const parts: string[] = [];
      for (const block of out) {
        const content = block?.content;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (typeof c?.text === "string") parts.push(c.text);
            else if (typeof c?.content === "string") parts.push(c.content);
          }
        }
      }
      const joined = parts.join("");
      if (joined.trim()) return joined;
    }
    if (typeof msg?.text === "string" && msg.text.trim()) return msg.text.trim();
    return null;
  }

  // ---------- Safe sender (queues until DC really open) ----------
  function sendRealtime(event: any) {
    const s = JSON.stringify(event);
    const dc = dcRef.current;
    if (dc && dc.readyState === "open" && dcOpenRef.current) {
      dc.send(s);
    } else {
      outboundQueueRef.current.push(s);
    }
  }

  // ---------- Connect / Disconnect ----------
  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    try {
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) throw new Error(await tokenRes.text());
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      // WebRTC (receive-only audio)
      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      pc.addTransceiver("audio", { direction: "recvonly" });

      pc.ontrack = (e) => {
        const remote = remoteAudioRef.current!;
        remote.srcObject = e.streams[0];
        remote.play().catch(() => {});
      };

      // Data channel for events
      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;
      dcOpenRef.current = false;
      outboundQueueRef.current = [];

      dc.onopen = () => {
        dcOpenRef.current = true;
        // Flush any queued messages
        for (const m of outboundQueueRef.current) dc.send(m);
        outboundQueueRef.current = [];
      };

      dc.onmessage = async (ev) => {
        // Normalize payload to string
        let raw: string;
        if (typeof ev.data === "string") raw = ev.data;
        else if (ev.data?.text) raw = await (ev.data as Blob).text();
        else return;

        let msg: any;
        try { msg = JSON.parse(raw); } catch {
          // Unknown non-JSON string; show it anyway
          queueAssistantDelta(raw);
          return;
        }

        const t: string = String(msg.type || "");

        // STREAMING TEXT (deltas)
        if (
          t.includes("response.output_text") ||
          t.includes("response.text") ||
          t === "response.delta"
        ) {
          const delta = extractAssistantDelta(msg);
          if (delta) {
            queueAssistantDelta(delta);  // live, same coach line
            markAssistantSpeaking();
          }
          return;
        }

        // AUDIO deltas → just mark speaking
        if (
          t.includes("response.output_audio.delta") ||
          t.includes("response.audio.delta") ||
          t.includes("response.speech.delta")
        ) {
          markAssistantSpeaking();
          return;
        }

        // COMPLETED → flush + ensure final compiled text shows
        if (t === "response.completed") {
          const finalText = extractAssistantFinal(msg);
          if (finalText) queueAssistantDelta(finalText);
          setAssistantSpeaking(false);
          clearSpeakingDebounce();
          finishAssistantTurn();
          return;
        }

        // Uncomment to debug unknown events:
        // console.log("Unhandled", t, msg);
      };

      // Offer (recv-only) + wait for ICE complete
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

      // Send SDP to OpenAI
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
      queueAssistantDelta("Hi — I’m here. Tap Speak, share your thought, then Stop to send it.");
      finishAssistantTurn();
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
    clearSpeakingDebounce();

    outboundQueueRef.current = [];
    dcOpenRef.current = false;

    const pc = pcRef.current;
    if (pc) pc.close();
    pcRef.current = null;
    setConnected(false);
  }

  // ---------- One-turn recording: record → transcribe → send ----------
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

        // Transcribe whole utterance (your /api/transcribe can force English via language="en")
        const fd = new FormData();
        fd.append("audio", blob, "turn.webm");
        const res = await fetch("/api/transcribe", { method: "POST", body: fd });
        if (!res.ok) throw new Error(await res.text());
        const { text } = await res.json();
        const userText = (text || "").trim();

        // Show user's message as one line
        appendYouOnce(userText || "[Unintelligible / empty]");

        // Ask the model to answer (queue if DC not open yet)
        if (userText) {
          // Show an empty coach line immediately for live captions
          ensureCoachLine();
          setAssistantSpeaking(true);

          // Send the user text, then instruct it to respond (audio+text)
          sendRealtime({ type: "input_text", text: userText });
          sendRealtime({ type: "response.create", response: { modalities: ["audio", "text"] } });
        }
      } catch (err) {
        console.error(err);
        appendYouOnce("[Transcription failed]");
      } finally {
        try { mediaRecorderRef.current?.stream?.getTracks()?.forEach((t) => t.stop()); } catch {}
        mediaRecorderRef.current = null;
      }
    };

    mr.start();
    setRecording(true);
  }

  function stopRecording() {
    if (!mediaRecorderRef.current) return;
    if (mediaRecorderRef.current.state !== "inactive") mediaRecorderRef.current.stop();
    setRecording(false);
  }

  function toggleRecording() {
    if (!connected) return;
    recording ? stopRecording() : startRecording();
  }

  // ---------- UI ----------
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="w-full max-w-3xl">
        <h1 className="text-2xl md:text-3xl font-semibold mb-2">Mindfulness — One-Turn Voice</h1>
        <p className="opacity-80 mb-4">
          Connect, then Speak → Stop to send each thought as a single message. The coach replies with voice and live captions.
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

        {/* Logs (both You + Coach appear here; coach streams live) */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/40 backdrop-blur p-4 space-y-2 max-h-[60vh] overflow-y-auto">
          {logs.length === 0 && (
            <p className="opacity-60">
              After Stop, your whole utterance shows as one line. The coach’s reply streams here live as it speaks.
            </p>
          )}
          {logs.map((l, i) => (
            <div key={i} className={`text-sm leading-relaxed ${l.who === "you" ? "text-emerald-300" : "text-cyan-300"}`}>
              <b className="opacity-80">{l.who === "you" ? "You" : "Coach"}:</b> {l.text}
            </div>
          ))}
          <div ref={logEndRef} />
        </div>

        <audio ref={remoteAudioRef} autoPlay playsInline />
        <footer className="text-xs opacity-60 mt-4">Audio is recorded locally; only uploaded on Stop.</footer>
      </div>
    </div>
  );
}

