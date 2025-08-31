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

  // Data channel management
  const dcRef = useRef<RTCDataChannel | null>(null);
  const dcOpenRef = useRef(false);
  const outboundQueueRef = useRef<string[]>([]);

  // Local recording
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // Speaking state timers
  const speakDebounceRef = useRef<number | null>(null); // short inactivity
  const turnWatchdogRef = useRef<number | null>(null);  // hard cap per reply

  // Streaming text plumbing
  const assistantBufferRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // --------- Logging helpers (single growing coach line) ---------
  function appendYou(text: string) {
    setLogs((L) => [...L, { who: "you", text }]);
  }
  function ensureCoachLine() {
    setLogs((L) =>
      L.length && L[L.length - 1].who === "coach" ? L : [...L, { who: "coach", text: "" }]
    );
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
    // optional visual spacer
    setLogs((L) => [...L, { who: "coach", text: "" }]);
  }

  // --------- Speaking state helpers ---------
  function markAssistantSpeaking() {
    setAssistantSpeaking(true);
    if (speakDebounceRef.current) clearTimeout(speakDebounceRef.current);
    speakDebounceRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      speakDebounceRef.current = null;
    }, 1000);
  }
  function startTurnWatchdog() {
    if (turnWatchdogRef.current) clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      finishAssistantTurn();
      turnWatchdogRef.current = null;
    }, 25000);
  }
  function clearTurnTimers() {
    if (speakDebounceRef.current) {
      clearTimeout(speakDebounceRef.current);
      speakDebounceRef.current = null;
    }
    if (turnWatchdogRef.current) {
      clearTimeout(turnWatchdogRef.current);
      turnWatchdogRef.current = null;
    }
  }

  // --------- Robust parsers for realtime events ---------
  function extractAssistantDelta(msg: any): string | null {
    if (typeof msg?.delta === "string") return msg.delta;
    const d = msg?.delta;
    if (d && typeof d.text === "string") return d.text;
    const dc = d?.content;
    if (Array.isArray(dc)) {
      for (const c of dc) if (typeof c?.text === "string") return c.text;
    }
    if (typeof msg?.text === "string") return msg.text;
    return null;
  }
  function extractAssistantFinal(msg: any): string | null {
    const blocks = msg?.response?.output_text;
    if (Array.isArray(blocks)) {
      const full = blocks.map((b: any) => b?.content ?? "").join("");
      if (full.trim()) return full;
    }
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

  // --------- Safe sender (queues until DC open) ---------
  function sendRealtime(event: any) {
    const s = JSON.stringify(event);
    const dc = dcRef.current;
    if (dc && dc.readyState === "open" && dcOpenRef.current) dc.send(s);
    else outboundQueueRef.current.push(s);
  }

  function bindDataChannel(dc: RTCDataChannel) {
    if (dcRef.current && dcRef.current !== dc) {
      try { dc.close(); } catch {}
      return;
    }
    dcRef.current = dc;
    dcOpenRef.current = dc.readyState === "open";

    dc.onopen = () => {
      dcOpenRef.current = true;
      for (const m of outboundQueueRef.current) dc.send(m);
      outboundQueueRef.current = [];
    };

    dc.onmessage = async (ev) => {
      let raw: string;
      if (typeof ev.data === "string") raw = ev.data;
      else if ((ev.data as any)?.text) raw = await (ev.data as Blob).text();
      else return;

      let msg: any;
      try { msg = JSON.parse(raw); } catch {
        queueAssistantDelta(raw);
        return;
      }

      const t = String(msg.type || "");

      // Streaming text deltas
      if (t.includes("response.output_text") || t.includes("response.text") || t === "response.delta") {
        const delta = extractAssistantDelta(msg);
        if (delta) {
          queueAssistantDelta(delta);
          markAssistantSpeaking();
        }
        return;
      }

      // Audio deltas (mark speaking only)
      if (t.includes("response.output_audio.delta") || t.includes("response.audio.delta") || t.includes("response.speech.delta")) {
        markAssistantSpeaking();
        return;
      }

      // Completed turn
      if (t === "response.completed") {
        const finalText = extractAssistantFinal(msg);
        if (finalText) queueAssistantDelta(finalText);
        setAssistantSpeaking(false);
        clearTurnTimers();
        finishAssistantTurn();
        return;
      }

      // console.log("Unhandled", t, msg);
    };
  }

  // --------- Connect / Disconnect ---------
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

      // Receive-only audio
      pc.addTransceiver("audio", { direction: "recvonly" });

      // Remote audio
      pc.ontrack = (e) => {
        const el = remoteAudioRef.current!;
        el.srcObject = e.streams[0];
        el.play().catch(() => {});
        const track = e.track;
        track.onended = () => {
          setAssistantSpeaking(false);
          clearTurnTimers();
        };
        track.onmute = () => markAssistantSpeaking();
        track.onunmute = () => markAssistantSpeaking();
      };

      // Accept server-created DC
      pc.ondatachannel = (ev) => bindDataChannel(ev.channel);

      // Create our DC too
      const dc = pc.createDataChannel("oai-events");
      bindDataChannel(dc);

      // Offer + gather ICE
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

      // SDP to Realtime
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
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
    setAssistantSpeaking(false);
    clearTurnTimers();

    outboundQueueRef.current = [];
    dcOpenRef.current = false;

    const pc = pcRef.current;
    if (pc) pc.close();
    pcRef.current = null;
    setConnected(false);
  }

  // --------- Record → transcribe once → send as conversation item ---------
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

        // Transcribe once (your /api/transcribe can force language to "en")
        const fd = new FormData();
        fd.append("audio", blob, "turn.webm");
        const res = await fetch("/api/transcribe", { method: "POST", body: fd });
        if (!res.ok) throw new Error(await res.text());
        const { text } = await res.json();
        const userText = (text || "").trim();

        // Show user turn
        appendYou(userText || "[Unintelligible / empty]");

        if (userText) {
          // Prime UI to show live captions immediately
          ensureCoachLine();
          setAssistantSpeaking(true);
          startTurnWatchdog();

          // ✅ Realtime expects a conversation item, then response.create
          sendRealtime({
            type: "conversation.item.create",
            item: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: userText }],
            },
          });

          sendRealtime({
            type: "response.create",
            response: { modalities: ["audio", "text"] },
          });
        }
      } catch (err) {
        console.error(err);
        appendYou("[Transcription failed]");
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

        {/* Logs (You + Coach; Coach streams live here) */}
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
