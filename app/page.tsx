"use client";
import React, { useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string; timestamp: Date };

export default function RealtimeMindfulness() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);
  const [sessionComplete, setSessionComplete] = useState(false);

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
  const speakDebounceRef = useRef<number | null>(null);
  const turnWatchdogRef = useRef<number | null>(null);

  // Streaming text plumbing
  const assistantBufferRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);

  // Session tracking
  const sessionStartTimeRef = useRef<Date | null>(null);
  const waitingForFinalResponseRef = useRef(false);

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // ============ KEYBOARD LISTENERS (SPACE BAR PRESS & HOLD) ============
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.code === "Space" && !recording && connected && !assistantSpeaking) {
        e.preventDefault();
        startRecording();
      }
    }

    function handleKeyUp(e: KeyboardEvent) {
      if (e.code === "Space" && recording) {
        e.preventDefault();
        stopRecording();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [recording, connected, assistantSpeaking]);
  // ====================================================================

  // --------- Session completion detection and download ---------
  function downloadSessionData() {
    if (logs.length === 0) return;

    const sessionData = {
      sessionInfo: {
        startTime: sessionStartTimeRef.current?.toISOString(),
        endTime: new Date().toISOString(),
        duration: sessionStartTimeRef.current 
          ? Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 1000)
          : null,
        totalMessages: logs.length
      },
      conversation: logs.map(log => ({
        speaker: log.who === "you" ? "participant" : "coach",
        message: log.text,
        timestamp: log.timestamp.toISOString(),
        timeFromStart: sessionStartTimeRef.current 
          ? Math.round((log.timestamp.getTime() - sessionStartTimeRef.current.getTime()) / 1000)
          : null
      })),
      metadata: {
        exportedAt: new Date().toISOString(),
        sessionType: "mindfulness_coaching",
        version: "1.0"
      }
    };

    const jsonString = JSON.stringify(sessionData, null, 2);
    const blob = new Blob([jsonString], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `mindfulness-session-${timestamp}.json`;
    
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    
    console.log(`Session data downloaded as ${filename}`);
  }

  // ... [unchanged functions here: checkForSessionCompletion, handleUserResponse, appendYou, etc.] ...

  async function startRecording() {
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { 
          channelCount: 1, 
          echoCancellation: true, 
          noiseSuppression: true, 
          autoGainControl: true 
        },
      });
      
      chunksRef.current = [];
      const mr = new MediaRecorder(mic, { mimeType: "audio/webm;codecs=opus" });
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      mr.onstop = async () => {
        try {
          const blob = new Blob(chunksRef.current, { type: "audio/webm" });

          const fd = new FormData();
          fd.append("audio", blob, "recording.webm");
          const res = await fetch("/api/transcribe", { method: "POST", body: fd });
          
          if (!res.ok) {
            const errorText = await res.text();
            throw new Error(`Transcription failed: ${errorText}`);
          }
          
          const { text } = await res.json();
          const userText = (text || "").trim();

          appendYou(userText || "[No speech detected]");

          if (userText) {
            handleUserResponse(userText);
            
            ensureCoachLine();
            setAssistantSpeaking(true);
            startTurnWatchdog();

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
        } catch (err: any) {
          console.error("Recording processing error:", err);
          appendYou("[Recording processing failed]");
        } finally {
          try { 
            const stream = mediaRecorderRef.current?.stream;
            if (stream) {
              stream.getTracks().forEach((track) => track.stop());
            }
          } catch (e) {
            console.error("Error stopping media tracks:", e);
          }
          mediaRecorderRef.current = null;
        }
      };

      mr.start();
      setRecording(true);
    } catch (err: any) {
      console.error("Failed to start recording:", err);
      alert("Microphone access denied");
    }
  }

  function stopRecording() {
    if (!mediaRecorderRef.current) return;
    if (mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
  }

  // --------- UI ---------
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col p-6">
      <div className="flex-1 flex flex-col items-center justify-center">
        {connected && (
          <div className="flex gap-3 mb-6 items-center justify-center">
            <button
              onClick={() => (recording ? stopRecording() : startRecording())}
              disabled={assistantSpeaking}
              className={`px-6 py-3 rounded-2xl font-semibold shadow-lg transition-all ${
                recording
                  ? "bg-amber-500 hover:bg-amber-600 text-black animate-pulse"
                  : assistantSpeaking
                  ? "bg-neutral-700 text-neutral-400 cursor-not-allowed opacity-50"
                  : "bg-blue-600 hover:bg-blue-700 text-white"
              }`}
              title={assistantSpeaking ? "Please wait for coach to finish speaking" : "Record your message"}
            >
              {recording 
                ? "🛑 Release Space to Stop" 
                : assistantSpeaking 
                ? "🎧 Coach Speaking..." 
                : "🎙️ Hold Space to Speak"}
            </button>
          </div>
        )}
      </div>
      <audio ref={remoteAudioRef} autoPlay playsInline />
    </div>
  );
}

