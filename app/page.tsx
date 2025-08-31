"use client";
import React, { useRef, useState, useEffect } from "react";

type Log = { who: "you" | "coach"; text: string };

export default function RealtimeMindfulness() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [speaking, setSpeaking] = useState(false); // you are sending audio
  const [assistantSpeaking, setAssistantSpeaking] = useState(false); // ← NEW
  const [logs, setLogs] = useState<Log[]>([]);
  const [voice, setVoice] = useState("alloy");

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micTrackRef = useRef<MediaStreamTrack | null>(null);
  const audioSenderRef = useRef<RTCRtpSender | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);

  function append(who: Log["who"], text: string) {
    if (!text) return;
    setLogs((L) => [...L, { who, text }]);
  }

  // Attach listeners to remote audio element to know when assistant is speaking
  useEffect(() => {
    const el = remoteAudioRef.current;
    if (!el) return;

    const onPlaying = () => setAssistantSpeaking(true);
    const onEnded = () => setAssistantSpeaking(false);
    const onPause = () => {
      // Some browsers fire pause between chunks; debounce a bit
      setTimeout(() => {
        if (el.paused) setAssistantSpeaking(false);
      }, 50);
    };

    el.addEventListener("playing", onPlaying);
    el.addEventListener("ended", onEnded);
    el.addEventListener("pause", onPause);
    return () => {
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("pause", onPause);
    };
  }, []);

  // Helper: extract final assistant text if it only arrives on "response.completed"
  function extractFinalAssistantText(msg: any): string | null {
    const blocks = msg?.response?.output_text;
    if (Array.isArray(blocks) && blocks.length) {
      const first = blocks[0];
      if (typeof first?.content === "string" && first.content.trim()) {
        return first.content;
      }
    }
    const out = msg?.response?.output;
    if (Array.isArray(out)) {
      const texts: string[] = [];
      for (const block of out) {
        const content = block?.content;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (c?.type?.includes("text") && typeof c?.text === "string") {
              texts.push(c.text);
            } else if (c?.type?.includes("output_text") && typeof c?.text === "string") {
              texts.push(c.text);
            }
          }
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

      // 2) Prepare mic (but do not send yet)
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      micStreamRef.current = mic;
      micTrackRef.current = mic.getAudioTracks()[0] || null;
      if (micTrackRef.current) {
        micTrackRef.current.enabled = false; // start muted
      }

      // 3) PeerConnection
      const pc = new RTCPeerConnection();
      pcRef.current = pc;

      // Remote audio
      pc.ontrack = (e) => {
        const remote = remoteAudioRef.current!;
        remote.srcObject = e.streams[0];
        // 'playing' event will set assistantSpeaking=true
        remote.play().catch(() => {});
      };

      // Ensure an audio m-line exists
      pc.addTransceiver("audio", { direction: "sendrecv" });

      // Attach track (disabled initially)
      if (micTrackRef.current) {
        audioSenderRef.current = pc.addTrack(micTrackRef.current, mic);
      }

      // Data channel for events
      const dc = pc.createDataChannel("oai-events");
      dcRef.current = dc;

      dc.onmessage = (ev) => {
        let msg: any;
        try { msg = JSON.parse(ev.data); } catch { return; }
        const t: string = String(msg.type || "");

        // USER transcript (your speech)
        if (
          (t.includes("input_audio_transcription") || t.includes("speech_transcript")) &&
          (msg.delta || msg.text)
        ) {
          append("you", msg.delta ?? msg.text);
          return;
        }

        // ASSISTANT text (streaming)
        if ((t.includes("response.output_text") || t.includes("response.text")) && msg.delta) {
          append("coach", msg.delta);
          return;
        }
        if ((t.includes("response.output_text.done") || t.includes("response.text.done")) && msg.text) {
          append("coach", msg.text);
          return;
        }

        // Completion (turn end); some snapshots only provide final text here
        if (t === "response.completed") {
          const finalText = extractFinalAssistantText(msg);
          if (finalText) append("coach", finalText);
          // Safety: ensure we re-enable Speak after model is done (in case audio events are missed)
          setAssistantSpeaking(false);
          append("coach", "");
        }
      };

      // Offer
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: false });
      await pc.setLocalDescription(offer);

      // Wait for ICE gathering complete (no-trickle)
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();
        function check() {
          if (pc.iceGatheringState === "complete") {
            pc.removeEventListener("icegatheringstatechange", check);
            resolve();
          }
        }
        pc.addEventListener("icegatheringstatechange", check);
      });

      // Send the SDP to Realtime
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

      // Remote answer
      const answer = await resp.text();
      await pc.setRemoteDescription({ type: "answer", sdp: answer });

      setConnected(true);
      append("coach", "Hi — I’m here with you. Tap Speak when you’re ready.");
    } catch (e: any) {
      alert(e?.message || "Failed to connect.");
      console.error(e);
      await disconnect();
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    if (micTrackRef.current) micTrackRef.current.enabled = false;
    setSpeaking(false);
    setAssistantSpeaking(false);

    const pc = pcRef.current;
    if (pc) {
      pc.getSenders().forEach((s) => s.track?.stop());
      pc.close();
    }
    pcRef.current = null;

    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    micTrackRef.current = null;
    audioSenderRef.current = null;

    setConnected(false);
  }

  // ---- Push-to-Talk controls ----
  function startSpeaking() {
    if (!micTrackRef.current) return;
    micTrackRef.current.enabled = true;
    setSpeaking(true);
  }
  function stopSpeaking() {
    if (!micTrackRef.current) return;
    micTrackRef.current.enabled = false;
    setSpeaking(false);
  }
  function toggleSpeaking() {
    if (!connected) return;
    if (speaking) stopSpeaking();
    else startSpeaking();
  }

  // Optional: typed barge-in (left enabled; remove if you want zero interruption)
  async function sendText(text: string) {
    const dc = dcRef.current;
    if (!dc || dc.readyState !== "open") return;
    dc.send(JSON.stringify({ type: "input_text", text }));
    append("you", text);
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="w-full max-w-3xl">
        <h1 className="text-2xl md:text-3xl font-semibold mb-2">Mindfulness — Realtime Voice</h1>
        <p className="opacity-80 mb-4">
          Tap <em>Connect</em>, then use <em>Speak/Stop</em> for push-to-talk. The Speak button is disabled while the coach is talking.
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
            <button
              onClick={disconnect}
              className="px-4 py-2 rounded-2xl bg-rose-500 hover:bg-rose-600 text-black font-medium shadow"
            >
              ⏹️ Disconnect
            </button>
          )}

          <button
            onClick={toggleSpeaking}
            disabled={!connected || !micTrackRef.current || assistantSpeaking}  // ← disable when assistant speaking
            className={`px-4 py-2 rounded-2xl font-medium shadow border ${
              speaking
                ? "bg-amber-400 text-black border-amber-500 hover:bg-amber-300"
                : assistantSpeaking
                ? "bg-neutral-800 border-neutral-700 opacity-70 cursor-not-allowed"
                : "bg-neutral-900 border-neutral-700 hover:bg-neutral-800"
            }`}
            title={assistantSpeaking ? "Assistant is speaking…" : "Push-to-Talk"}
            aria-disabled={assistantSpeaking}
          >
            {speaking ? "🛑 Stop" : assistantSpeaking ? "🔇 Coach talking…" : "🎙️ Speak"}
          </button>
        </div>

        {/* Logs panel */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/40 backdrop-blur p-4 space-y-2 max-h-[60vh] overflow-y-auto">
          {logs.length === 0 && (
            <p className="opacity-60">
              Logs will appear here — your transcript and the coach’s text. If nothing shows, confirm the token route enables
              <code className="mx-1">input_audio_transcription</code>.
            </p>
          )}
          {logs.map((l, i) => (
            <div key={i} className={`text-sm leading-relaxed ${l.who === "you" ? "text-emerald-300" : "text-cyan-300"}`}>
              <b className="opacity-80">{l.who === "you" ? "You" : "Coach"}:</b> {l.text}
            </div>
          ))}
        </div>

    

        <audio ref={remoteAudioRef} autoPlay playsInline />
        <footer className="text-xs opacity-60 mt-4">Built for research; audio is streamed only.</footer>
      </div>
    </div>
  );
}
