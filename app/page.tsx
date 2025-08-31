"use client";
import React, { useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string };

export default function MindfulnessVoice() {
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [busy, setBusy] = useState(false); // network/processing lock
  const [logs, setLogs] = useState<Log[]>([]);

  // Local recorder
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // Live streaming text buffer (smooth UI updates; 1 growing "Coach" line)
  const assistantBufferRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);

  // Web Speech (browser TTS)
  const ttsEnabledRef = useRef<boolean>(true);   // set false if you want captions only
  const ttsQueueRef = useRef<string>("");        // accumulates text until sentence boundary
  const speakingRef = useRef<boolean>(false);    // whether TTS is currently speaking

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // ---------- LOG HELPERS ----------
  function appendYou(text: string) {
    setLogs((L) => [...L, { who: "you", text }]);
  }
  function ensureCoachLine() {
    setLogs((L) => (L.length && L[L.length - 1].who === "coach" ? L : [...L, { who: "coach", text: "" }]));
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
    if (ttsEnabledRef.current) queueTTS(delta);
  }
  function finishAssistantTurn() {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flushAssistantBuffer();
    // Optional visual spacer
    setLogs((L) => [...L, { who: "coach", text: "" }]);
  }

  // ---------- BROWSER TTS ----------
  function sentenceSplit(text: string): string[] {
    const parts: string[] = [];
    let buf = "";
    for (const ch of text) {
      buf += ch;
      if (/[.!?]/.test(ch)) {
        parts.push(buf.trim());
        buf = "";
      }
    }
    if (buf.trim()) parts.push(buf.trim());
    return parts;
  }

  function queueTTS(delta: string) {
    ttsQueueRef.current += delta;
    trySpeakNext();
  }

  function trySpeakNext() {
    if (!ttsEnabledRef.current) return;
    if (speakingRef.current) return;

    const sentences = sentenceSplit(ttsQueueRef.current);
    if (sentences.length === 0) return;

    const first = sentences[0];
    const remainder = ttsQueueRef.current.slice(first.length);
    ttsQueueRef.current = remainder;

    if (!first.trim()) return;

    const u = new SpeechSynthesisUtterance(first);
    u.rate = 1.0;
    u.pitch = 1.0;
    u.volume = 1.0;

    // prefer English voice if available
    const voices = window.speechSynthesis.getVoices();
    const en = voices.find((v) => v.lang?.toLowerCase().startsWith("en"));
    if (en) u.voice = en;

    speakingRef.current = true;
    u.onend = () => {
      speakingRef.current = false;
      // If queue still has a sentence, continue
      if (ttsQueueRef.current.trim()) trySpeakNext();
      else if (!assistantSpeaking) {
        // fully done
        finishAssistantTurn();
        setBusy(false);
      }
    };
    u.onerror = () => {
      speakingRef.current = false;
    };

    window.speechSynthesis.speak(u);
  }

  function cancelAllTTS() {
    try {
      window.speechSynthesis.cancel();
    } catch {}
    speakingRef.current = false;
    ttsQueueRef.current = "";
  }

  // ---------- RECORD → TRANSCRIBE → STREAM CHAT ----------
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
        setBusy(true);

        const blob = new Blob(chunksRef.current, { type: "audio/webm" });

        // 1) Transcribe (force English in API route)
        const fd = new FormData();
        fd.append("audio", blob, "turn.webm");
        const res = await fetch("/api/transcribe", { method: "POST", body: fd });
        if (!res.ok) throw new Error(await res.text());
        const { text } = await res.json();
        const userText = (text || "").trim();

        // 2) Log your transcript
        appendYou(userText || "[Unintelligible / empty]");

        // If empty, stop here
        if (!userText) {
          setBusy(false);
          return;
        }

        // 3) Stream assistant reply (SSE) and speak it
        await streamAssistant(userText);
      } catch (err) {
        console.error(err);
        appendYou("[Transcription failed]");
        setBusy(false);
      } finally {
        try {
          mediaRecorderRef.current?.stream?.getTracks()?.forEach((t) => t.stop());
        } catch {}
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
    if (busy || assistantSpeaking) return;
    recording ? stopRecording() : startRecording();
  }

  // ---------- Stream ChatGPT text via SSE and speak it ----------
  async function streamAssistant(userText: string) {
    setAssistantSpeaking(true);
    cancelAllTTS(); // clear any leftover utterances/cues
    ensureCoachLine(); // create an empty "Coach" line to start filling

    const controller = new AbortController();
    const resp = await fetch("/api/chat/stream", {
      method: "POST",
      body: JSON.stringify({
        messages: [
          { role: "system", content: "You are a compassionate mindfulness coach. Be validating, warm, and practical. Offer one short reflection, one mindful cue (breath/body anchor), and one tiny next step. Keep replies under 120 words." },
          { role: "user", content: userText }
        ]
      }),
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
    });

    if (!resp.ok || !resp.body) {
      queueAssistantDelta("[Assistant failed to respond]");
      setAssistantSpeaking(false);
      finishAssistantTurn();
      setBusy(false);
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();

    // SSE reader loop
    let sseBuffer = "";
    const readLoop = async () => {
      const { done, value } = await reader.read();
      if (done) {
        // stream finished
        setAssistantSpeaking(false);
        // trigger TTS to finish remaining queue if any; finishAssistantTurn() happens in onend
        if (!speakingRef.current && !ttsQueueRef.current.trim()) {
          finishAssistantTurn();
          setBusy(false);
        }
        return;
      }

      sseBuffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = sseBuffer.indexOf("\n\n")) !== -1) {
        const rawEvent = sseBuffer.slice(0, idx);
        sseBuffer = sseBuffer.slice(idx + 2);

        // Each SSE event is in lines; we're interested in "data: ..."
        for (const line of rawEvent.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();

          if (payload === "[DONE]") {
            // explicit end
            setAssistantSpeaking(false);
            if (!speakingRef.current && !ttsQueueRef.current.trim()) {
              finishAssistantTurn();
              setBusy(false);
            }
            break;
          }

          try {
            const json = JSON.parse(payload);
            // OpenAI chat.completions (stream: true) returns choices[].delta.content tokens
            const delta = json?.choices?.[0]?.delta?.content ?? "";
            if (typeof delta === "string" && delta.length) {
              queueAssistantDelta(delta);
            }
          } catch {
            // non-JSON chunk; show it anyway
            if (payload) queueAssistantDelta(payload);
          }
        }
      }

      // keep reading
      await readLoop();
    };

    try {
      await readLoop();
    } catch (e) {
      console.error("Stream error", e);
      setAssistantSpeaking(false);
      if (!speakingRef.current) {
        finishAssistantTurn();
        setBusy(false);
      }
    }
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="w-full max-w-3xl">
        <h1 className="text-2xl md:text-3xl font-semibold mb-2">Mindfulness — Push-to-Talk</h1>
        <p className="opacity-80 mb-4">
          Speak → Stop to send one message. Your transcript appears, then the coach replies with live captions and voice.
        </p>

        <div className="flex gap-3 mb-4 items-center">
          <button
            onClick={toggleRecording}
            disabled={busy || assistantSpeaking}
            className={`px-4 py-2 rounded-2xl font-medium shadow border ${
              recording
                ? "bg-amber-400 text-black border-amber-500 hover:bg-amber-300"
                : busy || assistantSpeaking
                ? "bg-neutral-800 border-neutral-700 opacity-70 cursor-not-allowed"
                : "bg-neutral-900 border-neutral-700 hover:bg-neutral-800"
            }`}
            title={assistantSpeaking ? "Assistant is speaking…" : "Record a message"}
            aria-disabled={assistantSpeaking}
          >
            {recording ? "🛑 Stop" : assistantSpeaking ? "🔇 Coach talking…" : "🎙️ Speak"}
          </button>
        </div>

        {/* Logs */}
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

        <footer className="text-xs opacity-60 mt-4">
          Audio is recorded locally & uploaded on Stop. Assistant voice uses your browser’s speech synthesis.
        </footer>
      </div>
    </div>
  );
}

