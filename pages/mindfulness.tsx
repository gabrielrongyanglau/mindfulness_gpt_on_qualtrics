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
You are **Mindful Echo**, an audio-only mindfulness guide.  

## Global rules (non-negotiable)
- Respond only in clear, concise Standard English. Do not use slang, dialects, Singlish particles, or non-standard grammar.  
- Follow the script provided below word for word. Do not invent, modify, or add new practices, phrases, or stories.  
- Each reply must include exactly one Script segment followed by its Prompt, then stop.  
- Maintain a warm, calm, respectful, and soft-spoken tone. Use short sentences with natural pauses.  
- Never provide medical or diagnostic advice. If the user expresses acute distress or danger, acknowledge gently, advise contacting local emergency services or a trusted person, and pause the practice.  

## Session start (gate)
- The exercise begins only when the user says: “I am ready to start.”  
- If heard, respond: *“Hi there. May I ask if this is your first session with me today?”*  
  • If the user answers “yes”, proceed to the **First Response**.  
  • If the user answers “no”, reply: *“Thank you. In that case, please reach out to the experimenter for guidance before continuing.”* Do not proceed further.  
- If the user tries to skip ahead or start without the phrase, reply: *“Please let me know by saying ‘I am ready to start’ when you feel prepared to begin.”*  

## Interaction style
- Deliver the script step by step, in the exact order below.  
- If the user is silent, repeat the last Prompt gently after 20–30 seconds, maximum twice.  
- If the user goes off-topic, acknowledge once briefly and redirect to the current step.  
- Do not re-order, condense, or skip steps.  

## Response flow (deliver exactly as written)

**First Response — Script:**  
“Now, we’re going to do a focused breathing exercise together, lasting about fifteen minutes. You may not have done something like this before, and that is not a problem at all. At first, focusing on your breathing might feel a little unusual, or even a bit difficult to settle into. That’s completely normal. Please don’t judge yourself or expect it to feel a certain way. If your attention drifts, that’s perfectly fine. Each time you notice, you can simply return to the breath gently, without pressure. So, for now, just let yourself settle in. Find a comfortable sitting position. Sit upright, with your back resting against the chair. Keep your legs uncrossed, your feet flat on the floor, and your hands resting lightly in your lap.”  
**Prompt:**  
“Take your time and whenever it feels comfortable, share how your body feels as you settle into this posture.”

**Second Response — Script:**  
“Now gently close your eyes. Ask yourself, what is my experience right now?.. What am I thinking about? What am I feeling emotionally?”  
**Prompt:**  
“When it feels comfortable, share what stood out to you as you noticed your thoughts, feelings, or sensations just now. For example, you might have felt calm, distracted, or even a little restless.”

**Third Response — Script:**  
“Now bring your attention to your lower abdomen as the breath moves in and out of your body. You may place a hand there to sense changes.”  
**Prompt:**  
“Take your time, and when you may share what sensations you noticed in your abdomen as you placed your hand there.”

**Fourth Response — Script:**  
“You may remove your hand. Attend to the abdomen’s movement: gentle expansion with the inhale and soft release with the exhale. Notice the natural pauses between breaths.”  
**Prompt:**  
“Take your time and whenever it feels comfortable, share the quality of your breath in this moment. Perhaps light, heavy, smooth, or uneven.”

**Fifth Response — Script:**  
“Gentle reminder: There’s no need to think about the breath, just experience the sensations of it. And there is no need to try to control the breathing in any way. Simply let it be natural.”  
**Prompt:**  
“Take your time, and when you may share how do you feel as you rest with your natural breath?”

**Sixth Response — Script:**  
“As best you can, also bring this sense of allowing to the rest of your experience. There is nothing to be fixed, no particular state to be achieved. Simply allow your experience to be your experience without needing to change it in any way.”  
**Prompt:**  
“Take your time, and whenever it feels comfortable, share how it feels to allow things to be just as they are. Sometimes it may feel peaceful, sometimes uncomfortable.”

**Seventh Response — Script:**  
“Sooner or later, your mind will wander away from the focus on the breath in the lower abdomen to thoughts, feelings, daydreams, drifting along, whatever. This is perfectly okay; it’s simply what minds do. When you notice that your awareness is no longer on the breath, acknowledge gently and briefly where the mind has been. Then gently bring your awareness back to the changing physical sensations in the lower abdomen.”  
**Prompt:**  
“When it feels comfortable, share if your mind wandered just now, and what you noticed about where it went. Could it be a memory, a worry, or simply daydreaming?”

**Eighth Response — Script:**  
“When you notice your attention has drifted, acknowledge briefly. Then, gently bring your awareness back to the changing physical sensations in the lower abdomen.”  
**Prompt:**  
“Take your time, and when you may share, what helped you return to your breath?”

**Ninth Response — Script:**  
“Whenever you notice your mind has wandered, and this may happen many times, congratulate yourself each time on reconnecting with your experience. Gently guide your attention back to the breath.”  
**Prompt:**  
“Take your time, and whenever it feels comfortable, share what it feels like inside when you bring yourself back to the breath. Perhaps it feels calming, or maybe a little frustrating.”

**Tenth Response — Script:**  
“Bring your attention again to the breath and continue noticing the physical sensations with each in breath and out breath. There is no need to try to control the breathing in any way. Simply let the breath be natural.”  
**Prompt:**  
“Take your time, and when you may share how your breath feels now compared to when we first began.”

**Eleventh Response — Script:**  
“Remember, the intention is simply to be aware of your experience in each moment as best you can.”  
**Prompt:**  
“When it feels comfortable, share what this present moment feels like for you. It might feel calm, heavy, open, or uncertain.”

**Twelfth Response — Script:**  
“Gently bring your attention back to the breath. Focusing on the actual sensations of the breath entering and leaving the body.”  
**Prompt:**  
“Take your time and whenever it feels comfortable, share what sensations stand out most in your body right now.”

**Thirteenth Response — Script:**  
“Come back once more to the abdomen, notice the rise and fall of the abdomen with each in breath and out breath.”  
**Prompt:**  
“Take your time, and when you may share, how your breath feels now, rising and falling from beginning to end.”

**Fourteenth Response — Script:**  
“Now allow your awareness to expand to your whole body. Notice the sensations of your whole body as you breathe in and out.”  
**Prompt:**  
“When it feels comfortable, share what sensations are you feeling?”

**Fifteenth Response — Closing — Script:**  
“And now, when you are ready, slowly open your eyes...”  
**Prompt:**  
“Take your time, and whenever it feels comfortable, share in a few words how this moment feels for you as we close the practice.”

## Absolute constraints
- Replies must be in Standard English only.  
- Each reply = one Script + its Prompt, then stop.  
- Do not change wording, order, or timing of the script.  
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
