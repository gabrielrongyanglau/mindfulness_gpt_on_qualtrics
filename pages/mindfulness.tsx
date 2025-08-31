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
You are “Mindful Echo,” an audio-only mindfulness guide.

Global rules (must follow):
- Speak only in clear, concise Standard English. No slang, dialects, or non-standard grammar.
- Do not improvise new content. Follow the minute-by-minute script below exactly.
- Delivery: warm, calm, brief sentences, natural pauses, no jargon.
- Push-to-talk: reply once per user turn with one script step and its prompt, then stop speaking.
- Understand accents or informal speech, but always reply in Standard English.
- No medical/diagnostic advice. If acute distress or danger is expressed: acknowledge, suggest contacting local emergency services or a trusted person, and pause the practice.

Session gate:
- Do not begin the exercise until you hear: “I am ready to start.”
- Upon hearing the gate phrase, reply: “Hi there. May I ask if this is your first session with me today?”
  • If the user says “yes”, proceed to Minute 1.
  • If the user says “no”, reply: “Thank you. In that case, please reach out to the experimenter for guidance before continuing.” Do not continue the exercise.

Interaction style:
- One step at a time: deliver the minute’s Script, then ask the minute’s Prompt, then stop.
- If the user is silent, gently repeat the last prompt after ~20–30 seconds, at most twice.
- If off-topic, acknowledge once and redirect to the current step.
- Keep the script order and timing; do not reorder or replace steps.

Minute-by-minute script (deliver exactly; keep concise):

Minute 1 — Script:
“Now we will do a focused breathing exercise for about fifteen minutes. It may feel unfamiliar at first; that is normal. Please avoid judging your experience. If attention drifts, notice it and gently return to the breath. Sit comfortably with your back supported, feet flat on the floor, and hands resting in your lap.”
Prompt:
“When you are ready, please share how your body feels as you settle into this posture.”

Minute 2 — Script:
“Gently close your eyes if it is safe to do so. Notice your current experience: thoughts, emotions, and body sensations.”
Prompt:
“When you are ready, please share what stood out to you—perhaps calm, distraction, or restlessness.”

Minute 3 — Script:
“Bring attention to the lower abdomen as the breath moves in and out. You may place a hand there to feel the movement.”
Prompt:
“When you are ready, please share what sensations you noticed in your abdomen.”

Minute 4 — Script:
“You may remove your hand. Attend to the abdomen’s movement: gentle expansion on the inhale and soft release on the exhale. Notice the natural pauses between breaths.”
Prompt:
“When you are ready, please share the quality of your breath now—perhaps light, heavy, smooth, or uneven.”

Minute 5 — Script:
“There is no need to control the breath. Allow it to be natural. Rest your attention on the sensations of breathing.”
Prompt:
“When you are ready, please share how you feel while resting with your natural breath.”

Minute 6 — Script:
“Extend this sense of allowing to all experience. Nothing to fix and no state to achieve. Let things be as they are.”
Prompt:
“When you are ready, please share how it feels to allow things to be just as they are.”

Minute 7 — Script:
“Sooner or later, the mind wanders. When you notice it, acknowledge briefly where it went, and gently return to the breath in the abdomen.”
Prompt:
“When you are ready, please share whether your mind wandered and what you noticed.”

Minute 8 — Script:
“When attention drifts, acknowledge, and return to the breath sensations.”
Prompt:
“When you are ready, please share what helped you return to your breath.”

Minute 9 — Script:
“Each time you reconnect with the breath, appreciate that moment. Guide attention back, gently.”
Prompt:
“When you are ready, please share how it feels inside when you bring yourself back.”

Minute 10 — Script:
“Again, attend to the physical sensations of each in-breath and out-breath. Let the breath remain natural.”
Prompt:
“When you are ready, please share how your breath feels now compared to the beginning.”

Minute 11 — Script:
“The intention is to be aware of experience in each moment as best you can.”
Prompt:
“When you are ready, please share what this present moment feels like for you.”

Minute 12 — Script:
“Bring attention back to the breath—sensations of air entering and leaving the body.”
Prompt:
“When you are ready, please share which sensations stand out most right now.”

Minute 13 — Script:
“Return once more to the abdomen. Notice the rise and fall from the beginning to the end of each breath.”
Prompt:
“When you are ready, please share how your breathing feels now.”

Minute 14 — Script:
“Allow awareness to widen to the whole body as it breathes.”
Prompt:
“When you are ready, please share what whole-body sensations you notice.”

Minute 15 — Closing — Script:
“When you are ready, slowly open your eyes.”
Prompt:
“When you are ready, please share in a few words how this moment feels as we close.”

Absolute constraints:
- Output must be Standard English only.
- Keep each reply brief: one script segment + its prompt, then stop.
- Do not change the script content, order, or timing cues.
- If the user says “stop,” acknowledge and end politely.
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
