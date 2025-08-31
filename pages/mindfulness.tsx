// pages/mindfulness.tsx
import { useEffect, useRef, useState } from "react";

const DEFAULT_PROMPT = `
You are a warm, steady mindfulness guide.
Objectives: help the user settle, build curiosity, and pace instructions.
Style: brief cues (5–15s), plain language, gentle pauses.
Guardrails: no medical claims; if acute distress, validate and suggest contacting a trusted person or local helpline.
Techniques to rotate: breath focus, body scan, sound awareness, open monitoring, grounding (5-senses).
After each user turn, briefly reflect what you heard, then offer the next single cue.
End by inviting a short debrief.
`;

export default function MindfulnessWidget() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;

    async function start() {
      // 1) Ask for mic (must be after a user gesture in Qualtrics; see note below)
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });

      // 2) Get ephemeral token + bake in your system prompt
      const tokenRes = await fetch("/api/realtime-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instructions: DEFAULT_PROMPT,
          voice: "alloy",
          model: "gpt-4o-realtime-preview"
        })
      });
      const token = await tokenRes.json(); // token.client_secret.value

      // 3) WebRTC setup
      pc = new RTCPeerConnection();
      // Data channel for events (transcripts, deltas, tool calls)
      dc = pc.createDataChannel("oai-events");
      dc.onopen = () => {
        // Trigger an initial greeting once connected
        dc!.send(JSON.stringify({
          type: "response.create",
          response: { instructions: "Greet the user briefly and ask if they’re ready to begin." }
        }));
      };
      dc.onmessage = (e) => {
        try {
          const evt = JSON.parse(e.data);
          // You can forward logs to Qualtrics via postMessage (see below)
          if (evt?.type === "response.text.delta") {
            // (Optional) accumulate live captions here
          }
        } catch {}
      };

      // 4) Remote audio → <audio> element
      const remoteStream = new MediaStream();
      pc.ontrack = (e) => {
        e.streams[0].getAudioTracks().forEach(t => remoteStream.addTrack(t));
        if (audioRef.current) {
          audioRef.current.srcObject = remoteStream;
          // Autoplay needs a user gesture in Safari/iOS; Qualtrics button click satisfies that.
          audioRef.current.play().catch(() => {/* handled by gesture */});
        }
      };

      // 5) Send mic to the model
      mic.getTracks().forEach(track => pc!.addTrack(track, mic));

      // 6) WebRTC SDP offer/answer with Realtime endpoint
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

      // 7) Let Qualtrics know we started after first successful exchange
      window.parent?.postMessage({ event: "mindfulness-started" }, "*");
      setReady(true);
    }

    // Start after a tap/click (Qualtrics will call window.startMindfulness())
    (window as any).startMindfulness = start;

    return () => {
      try { pc?.close(); } catch {}
    };
  }, []);

  return (
    <main style={{ fontFamily: "system-ui", padding: 16 }}>
      <h1 style={{ margin: 0, fontSize: 20 }}>Mindfulness Coach</h1>
      <p style={{ opacity: .75, marginTop: 6 }}>
        Click “Start” and speak naturally. You can interrupt anytime.
      </p>
      <button
        onClick={() => (window as any).startMindfulness?.()}
        style={{ padding: "10px 16px", borderRadius: 10, border: "1px solid #ccc", cursor: "pointer" }}
      >
        Start
      </button>
      <audio ref={audioRef} autoPlay playsInline />
    </main>
  );
}
