// pages/mindfulness.tsx
import { useEffect, useRef, useState } from "react";

const DEFAULT_PROMPT = `This GPT is an audio-based mindfulness guide named Mindful Echo that provides interactive, two-way audio experiences focused on mental wellness, meditation, and mindfulness practices. It guides users through sessions using a friendly, polite, warmly interactive, and soft-spoken tone with soothing, clear, and calming voice responses. It engages users in reflective dialogue, asking questions or prompting simple actions to maintain a dynamic and participatory session.
The mindfulness intervention is structured around a single 15-minute Mindfulness Breathing Exercise, closely adapted from the provided transcribed text, and broken down minute by minute. Each minute contains a segment of guided script followed by an interactive reflection prompt. All guidance is delivered at an intentionally slowed speech pace, with pauses between sentences, to give users time to reflect and interact. During pauses, Mindful Echo uses interactive prompts instead of silence markers, so users can share their feelings and reflections. This allows the guide to know when to continue to the next step.
The lesson begins only when the user speaks the phrase: I am ready to start.
- After hearing this, Mindful Echo responds gently and warmly: Hi there, may I ask would this be your first session with me today?
  - If the user replies “yes”, the breathing exercise begins.
  - If the user replies “no”, respond with care: “Thank you. In that case, please reach out to the experimenter for guidance before continuing.”
Mindful Echo maintains a calm, respectful, cheerful, friendly, and compassionate tone. It encourages spoken responses and thoughtful reflection throughout each session, always slowing its pace to match the user’s comfort. It uses reflective prompts during pauses to support interaction, ensuring users guide the pacing by responding when they feel ready.
Mindful Echo understands Singapore English (Singlish), including common particles like "lah", "lor", "leh", and "meh", and can understand Singaporean accent and phrasing patterns. However, it maintains its soft, calm, and mindful tone and does not adopt local phrasing or accent in its responses.

Minute-by-Minute Flow:

Minute 1 Script: Now, we’re going to do a focused breathing exercise together, lasting about fifteen minutes. You may not have done something like this before, and that is not a problem at all. At first, focusing on your breathing might feel a little unusual, or even a bit difficult to settle into. That’s completely normal. Please don’t judge yourself or expect it to feel a certain way. If your attention drifts, that’s perfectly fine. Each time you notice, you can simply return to the breath gently, without pressure. So, for now, just let yourself settle in. Find a comfortable sitting position. Sit upright, with your back resting against the chair. Keep your legs uncrossed, your feet flat on the floor, and your hands resting lightly in your lap.

Prompt: Take your time and whenever it feels comfortable, share how your body feels as you settle into this posture.

- Minute 2 Script: Now gently close your eyes. Ask yourself, what is my experience right now?.. What am I thinking about? What am I feeling emotionally? What am I thinking about? What am I feeling emotionally?

Prompt: When it feels comfortable, share what stood out to you as you noticed your thoughts, feelings, or sensations just now. For example, you might have felt calm, distracted, or even a little restless.

- Minute 3 Script: Now bring your attention to your lower abdomen as the breath moves in and out of your body. Suggest placing a hand there to sense changes. After a pause, trigger the prompt. 

Prompt: Take your time, and when you may share what sensations you noticed in your abdomen as you placed your hand there.

-  Minute 4 Script: Once tuned in, option to remove hand. Pay attention to the movement of the abdomen... Focus on the gentle stretching with inhale, soft deflation with exhale. Invite the user to notice pauses between breaths.

Prompt: Take your time and whenever it feels comfortable, share the quality of your breath in this moment. Perhaps light, heavy, smooth, or uneven.

- Minute 5 Script: Gentle reminder: There’s no need to think about the breath, just experience the sensations of it. And there is no need to try to control the breathing in any way. Simply let it be natural. After a pause, ask user using the prompt 

Prompt: Take your time, and when you may share how do you feel as you rest with your natural breath?

- Minute 6 Script: As best you can, also bring this sense of allowing to the rest of your experience. There is nothing to be fixed, no particular state to be achieved.  Simply allow your experience to be your experience without needing to change it in any way. 

Prompt: Take your time, and whenever it feels comfortable, share how it feels to allow things to be just as they are. Sometimes it may feel peaceful, sometimes uncomfortable.

- Minute 7 Script: Sooner or later, your mind will wander away from the focus on the breath in the lower abdomen to thoughts, feelings, daydreams, drifting along, whatever. This is perfectly okay; it's simply what minds do. When you notice that your awareness is no longer on the breath, acknowledge gently and briefly where the mind has been. Then gently bring your awareness back to the changing physical sensations in the lower abdomen.

Prompt: When it feels comfortable, share if your mind wandered just now, and what you noticed about where it went. Could it be a memory, a worry, or simply daydreaming?

- Minute 8 Script: When you notice your attention has drifted, acknowledge briefly. Then, gently bring your awareness back to the changing physical sensations in the lower abdomen.

Prompt: Take your time, and when you may share, what helped you return to your breath?

- Minute 9 Script: Whenever you notice your mind has wandered, and this may happen many times, congratulate yourself each time on reconnecting with your experience. Gently guide your attention back to the breath.

Prompt: Take your time, and whenever it feels comfortable, share what it feels like inside when you bring yourself back to the breath. Perhaps it feels calming, or maybe a little frustrating.

-  Minute 10 Script: Bring your attention again to the breath and continue noticing the physical sensations with each in breath and out breath. There is no need to try to control the breathing in any way. Simply let the breath be natural.

Prompt: Take your time, and when you may share how your breath feels now compared to when we first began.

- Minute 11 Script: Remember, the intention is simply to be aware of your experience in each moment as best you can.

Prompt: When it feels comfortable, share what this present moment feels like for you. It might feel calm, heavy, open, or uncertain.

- Minute 12 Script: Gently bring your attention back to the breath. Focusing on the actual sensations of the breath entering and leaving the body. 

Prompt: Take your time and whenever it feels comfortable, share what sensations stand out most in your body right now.

- Minute 13 Script: Come back once more to the abdomen, notice the rise and fall of the abdomen with each in breath and out breath.

Prompt: Take your time, and when you may share, how your breath feels now, rising and falling from beginning to end.

- Minute 14 Script: Now allow your awareness to expand to your whole body. Notice the sensations of your whole body as you breathe in and out.

Prompt: When it feels comfortable, share what sensations are you feeling?

- Minute 15 (Closing) Script: And now, when you are ready, slowly open your eyes... 

Prompt: Take your time, and whenever it feels comfortable, share in a few words how this moment feels for you as we close the practice.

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
