// pages/mindfulness.tsx
import { useEffect, useRef, useState } from "react";

/**
 * SYSTEM PROMPT (frontend-owned)
 * - Standard English only
 * - Hard gate on "I am ready to start"
 * - One step + one prompt per reply
 * - Exact minute-by-minute script
 */
const DEFAULT_PROMPT = `
you are gabriel lau rongyang, a psychologist
`.trim();

// --- UI helpers ---
function setBtnState(el: HTMLButtonElement | null, on: boolean) {
  if (!el) return;
  el.textContent = on ? "Release to send" : "Talk";
  el.style.background = on ? "#e8f1ff" : "";
}

export default function MindfulnessWidget() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const talkBtnRef = useRef<HTMLButtonElement | null>(null);

  const [ready, setReady] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let pc: RTCPeerConnection | null = null;
    let dc: RTCDataChannel | null = null;
    let micStream: MediaStream | null = null;
    let micTrack: MediaStreamTrack | null = null;
    let started = false;

    async function start() {
      if (started) return;
      started = true;
      setError(null);
      setConnecting(true);

      try {
        // 1) Ask for mic (must be triggered by user gesture)
        micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        micTrack = micStream.getAudioTracks()[0];

        // 2) Create RTCPeerConnection
        pc = new RTCPeerConnection();

        // 3) Data channel for events (optional monitoring/logging)
        dc = pc.createDataChannel("oai-events");
        dc.onopen = () => {
          // You could send a greeting event if desired
        };
        dc.onmessage = (e) => {
          // Optionally parse events for captions or state
          // console.debug("dc message:", e.data);
        };

        // 4) Remote audio → play
        pc.ontrack = (e) => {
          if (audioRef.current) {
            audioRef.current.srcObject = e.streams[0];
            audioRef.current
              .play()
              .catch(() => {
                // iOS may require a user gesture even after we think we have one
              });
          }
        };

        // 5) Add mic track but keep MUTED initially (push-to-talk)
        const sender = pc.addTrack(micTrack!, micStream!);
        micTrack!.enabled = false;

        // 6) Fetch ephemeral token with frontend-owned instructions
        const tokenRes = await fetch("/api/realtime-token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            instructions: DEFAULT_PROMPT,
            voice: "alloy",
            model: "gpt-4o-realtime-preview",
          }),
        });

        if (!tokenRes.ok) {
          const tErr = await tokenRes.json().catch(() => ({}));
          throw new Error(tErr?.error || `Token request failed (${tokenRes.status})`);
        }
        const token = await tokenRes.json();
        if (!token?.client_secret?.value) {
          throw new Error("Missing client_secret in token response.");
        }

        // 7) WebRTC offer/answer with Realtime endpoint
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const sdpResponse = await fetch("https://api.openai.com/v1/realtime?model=gpt-4o-realtime-preview", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token.client_secret.value}`,
            "Content-Type": "application/sdp",
          },
          body: offer.sdp,
        });

        if (!sdpResponse.ok) {
          const sErrText = await sdpResponse.text();
          throw new Error(`Realtime SDP failed (${sdpResponse.status}): ${sErrText}`);
        }

        const answer = { type: "answer", sdp: await sdpResponse.text() } as RTCSessionDescriptionInit;
        await pc.setRemoteDescription(answer);

        // 8) Notify Qualtrics only after remote description is set (session is live)
        window.parent?.postMessage({ event: "mindfulness-started" }, "*");
        setReady(true);
        setConnecting(false);

        // 9) Push-to-talk handlers
        const talkOn = () => {
          if (!ready || assistantSpeaking) return;
          if (micTrack) micTrack.enabled = true;
          setBtnState(talkBtnRef.current, true);
        };
        const talkOff = () => {
          if (micTrack) micTrack.enabled = false;
          setBtnState(talkBtnRef.current, false);
          // Server VAD will close user turn and prompt assistant reply
        };

        const btn = talkBtnRef.current!;
        btn.addEventListener("mousedown", talkOn);
        btn.addEventListener("touchstart", talkOn, { passive: true });
        btn.addEventListener("mouseup", talkOff);
        btn.addEventListener("mouseleave", talkOff);
        btn.addEventListener("touchend", talkOff);

        // 10) Auto-mute while assistant is speaking (best effort)
        audioRef.current?.addEventListener("playing", () => {
          setAssistantSpeaking(true);
          if (micTrack) micTrack.enabled = false;
          setBtnState(talkBtnRef.current, false);
        });
        audioRef.current?.addEventListener("ended", () => {
          setAssistantSpeaking(false);
        });

        // 11) Cleanup hook available to parent page
        (window as any).__cleanup = () => {
          try {
            btn.removeEventListener("mousedown", talkOn);
            btn.removeEventListener("touchstart", talkOn);
            btn.removeEventListener("mouseup", talkOff);
            btn.removeEventListener("mouseleave", talkOff);
            btn.removeEventListener("touchend", talkOff);
          } catch {}
          try { sender && pc?.removeTrack(sender as any); } catch {}
          try { micTrack && micTrack.stop(); } catch {}
          try { pc?.close(); } catch {}
        };
      } catch (err: any) {
        console.error(err);
        setError(err?.message || "Failed to start session.");
        setConnecting(false);
      }
    }

    // Expose a start function (Qualtrics or the Start button will call this)
    (window as any).startMindfulness = start;

    // Also end session if the page is hidden/unloaded (defensive)
    const onVisibility = () => {
      if (document.hidden) (window as any).__cleanup?.();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      (window as any).__cleanup?.();
    };
  }, [ready, assistantSpeaking]);

  return (
    <main style={{ fontFamily: "system-ui", padding: 16 }}>
      <h1 style={{ margin: 0, fontSize: 20 }}>Mindfulness Coach</h1>
      <p style={{ opacity: 0.75, marginTop: 6 }}>
        Tap and hold <em>Talk</em> to speak. Release to send. The guide will reply in voice.
      </p>

      {/* Start session (asks for mic, connects) */}
      <button
        onClick={() => (window as any).startMindfulness?.()}
        disabled={connecting || ready}
        aria-busy={connecting}
        style={{
          padding: "10px 16px",
          borderRadius: 10,
          border: "1px solid #ccc",
          cursor: connecting || ready ? "not-allowed" : "pointer",
          marginRight: 8,
          opacity: connecting || ready ? 0.6 : 1,
        }}
      >
        {connecting ? "Connecting…" : ready ? "Connected" : "Start"}
      </button>

      {/* Push-to-talk button */}
      <button
        ref={talkBtnRef}
        disabled={!ready || connecting || assistantSpeaking}
        aria-pressed={false}
        title={!ready ? "Connect first" : assistantSpeaking ? "Wait for reply to finish" : "Hold to talk"}
        style={{
          padding: "12px 18px",
          borderRadius: 12,
          border: "1px solid #bbb",
          cursor: !ready || connecting || assistantSpeaking ? "not-allowed" : "pointer",
        }}
      >
        Talk
      </button>

      <audio ref={audioRef} autoPlay playsInline />

      {error && (
        <div style={{ marginTop: 12, color: "#b00020" }}>
          {String(error)}
        </div>
      )}
    </main>
  );
}
