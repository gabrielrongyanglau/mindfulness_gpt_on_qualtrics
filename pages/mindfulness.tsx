// pages/mindfulness.tsx
import { useEffect, useRef, useState } from "react";

const DEFAULT_PROMPT = `You are a warm, steady chatbot that helps users practise mindfulness`;

// --- helper ---
function setBtnState(el: HTMLButtonElement | null, on: boolean) {
  if (!el) return;
  el.textContent = on ? "Release to send" : "Talk";
  el.style.background = on ? "#e8f1ff" : "";
}

export default function MindfulnessWidget() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const talkBtnRef = useRef<HTMLButtonElement | null>(null);

  const [ready, setReady] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);

  useEffect(() => {
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let micStream: MediaStream | null = null;
    let micTrack: MediaStreamTrack | null = null;

    async function start() {
      // 1) Prepare mic once
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      micTrack = micStream.getAudioTracks()[0];

      // 2) Create RTCPeerConnection
      pc = new RTCPeerConnection();

      // 3) Data channel for events
      dc = pc.createDataChannel("oai-events");
      dc.onmessage = (e) => {
        // You can inspect events here if you want captions/logging.
        // Example: mark when assistant is speaking vs not (optional if you want a VU meter).
      };

      // 4) Remote audio → play
      const remoteStream = new MediaStream();
      pc.ontrack = (e) => {
        // When assistant audio arrives, it will play here
        if (audioRef.current) {
          audioRef.current.srcObject = e.streams[0];
          audioRef.current.play().catch(() => {});
        }
      };

      // 5) Add mic track but keep it MUTED initially
      const sender = pc.addTrack(micTrack!, micStream!);
      micTrack!.enabled = false; // <- critical: muted until user talks

      // 6) Server-side turn taking (recommended)
      // (Make sure your /api/realtime-token sets turn_detection: { type: "server_vad", ... })

      // 7) Create the session
      const tokenRes = await fetch("/api/realtime-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instructions: DEFAULT_PROMPT,
          voice: "alloy",
          model: "gpt-4o-realtime-preview"
        })
      });
      const token = await tokenRes.json();

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const sdpResponse = await fetch(
        "https://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token.client_secret.value}`,
            "Content-Type": "application/sdp"
          },
          body: offer.sdp
        }
      );
      const answer = { type: "answer", sdp: await sdpResponse.text() } as RTCSessionDescriptionInit;
      await pc.setRemoteDescription(answer);

      // Notify Qualtrics that the session is running
      window.parent?.postMessage({ event: "mindfulness-started" }, "*");
      setReady(true);

      // 8) Push-to-talk handlers
      const talkOn = () => {
        if (assistantSpeaking) return;        // don't capture while the model is talking
        if (micTrack) micTrack.enabled = true;
        setBtnState(talkBtnRef.current, true);
      };
      const talkOff = () => {
        if (micTrack) micTrack.enabled = false;
        setBtnState(talkBtnRef.current, false);
        // With server VAD, the model will close the user turn and reply.
      };

      // attach to the button
      const btn = talkBtnRef.current!;
      btn.addEventListener("mousedown", talkOn);
      btn.addEventListener("touchstart", talkOn, { passive: true });
      btn.addEventListener("mouseup", talkOff);
      btn.addEventListener("mouseleave", talkOff);
      btn.addEventListener("touchend", talkOff);

      // Optional: if you want to auto-mute when assistant audio is playing,
      // you can watch the audio element's "playing"/"ended" events:
      audioRef.current?.addEventListener("playing", () => {
        setAssistantSpeaking(true);
        if (micTrack) micTrack.enabled = false;
        setBtnState(talkBtnRef.current, false);
      });
      audioRef.current?.addEventListener("ended", () => {
        setAssistantSpeaking(false);
      });

      // Cleanup on unmount
      (window as any).__cleanup = () => {
        try { sender && pc?.removeTrack(sender as any); } catch {}
        try { micTrack && micTrack.stop(); } catch {}
        try { pc?.close(); } catch {}
      };
    }

    (window as any).startMindfulness = start;

    return () => { (window as any).__cleanup?.(); };
  }, []);

  return (
    <main style={{ fontFamily: "system-ui", padding: 16 }}>
      <h1 style={{ margin: 0, fontSize: 20 }}>Mindfulness Coach</h1>
      <p style={{ opacity: .75, marginTop: 6 }}>
        Tap and hold <em>Talk</em> to speak. Release to send. The guide will reply in voice.
      </p>

      {/* Start session (asks for mic, connects) */}
      <button
        onClick={() => (window as any).startMindfulness?.()}
        style={{ padding: "10px 16px", borderRadius: 10, border: "1px solid #ccc", cursor: "pointer", marginRight: 8 }}
      >
        Start
      </button>

      {/* Push-to-talk button */}
      <button
        ref={talkBtnRef}
        disabled={!ready}
        style={{ padding: "12px 18px", borderRadius: 12, border: "1px solid #bbb", cursor: ready ? "pointer" : "not-allowed" }}
      >
        Talk
      </button>

      <audio ref={audioRef} autoPlay playsInline />
    </main>
  );
}
