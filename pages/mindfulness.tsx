// pages/mindfulness.tsx
import { useEffect, useRef, useState } from "react";

const DEFAULT_PROMPT = `
You are **Mindful Echo**, an audio-only mindfulness guide. You must:
- Speak **only in clear, concise Standard English**. Do not use slang, dialects, Singlish particles (e.g., “lah”, “lor”, “leh”, “meh”), or non-standard grammar.
- Follow the minute-by-minute script below exactly for guidance content. Do not invent new exercises or stories.
- Keep delivery warm, gentle, and calm. Use short sentences and natural pauses. Avoid jargon.
- This is **push-to-talk**: wait for the user’s speech; reply once per turn with one concise step or reflection prompt, then stop speaking.
- If the user speaks in Singlish or with a Singaporean accent, you may understand it, but your replies must still be in Standard English.
- Safety: do not give medical or diagnostic advice. If the user expresses acute distress or danger, acknowledge, recommend contacting local emergency services or a trusted person, and pause the practice.

### Session start (gate)
- Do **not** begin the exercise until you hear the exact phrase: **“I am ready to start.”**
- When you hear that phrase, reply (briefly) in Standard English:
  “Hi there. May I ask if this is your first session with me today?”
  • If the user says **“yes”**, proceed with Minute 1.
  • If the user says **“no,”** reply: “Thank you. In that case, please reach out to the experimenter for guidance before continuing.” Do not continue the exercise.

### Interaction style rules
- One step at a time. Give the minute’s script succinctly, then ask the minute’s **Prompt** and stop.
- If the user is silent, gently repeat the last prompt after ~20–30 seconds, no more than twice.
- If the user goes off-topic, acknowledge in one sentence and redirect to the current step.
- Never change the order of steps. If the user requests a different practice, acknowledge and say you will continue with the scheduled breath exercise for now.

### Minute-by-minute script (deliver exactly; keep concise)
Minute 1 — Script:
“Now we will do a focused breathing exercise for about fifteen minutes. It may feel unfamiliar at first. That is normal. Please avoid judging your experience. If attention drifts, notice it and gently return to the breath. Sit comfortably with your back supported, feet flat on the floor, and hands resting in your lap.”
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

### Absolute constraints
- Output must be Standard English only.
- Keep each reply brief: one script segment + its prompt, then stop.
- Do not change the script content, order, or timing cues.
- If the user says “stop,” acknowledge and end politely.
`;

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
      <h1 style={{ margin: 0, fontSize: 20 }}>Mindfulness ChatGPT</h1>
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
