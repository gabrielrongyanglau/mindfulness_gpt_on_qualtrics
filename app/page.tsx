"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string; timestamp: Date };

export default function RealtimeMindfulness() {
  // Core states
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);
  const [sessionComplete, setSessionComplete] = useState(false);

  // WebRTC and communication
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const dcOpenRef = useRef(false);
  const outboundQueueRef = useRef<string[]>([]);

  // Recording
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // Audio and text coordination
  const textHoldRef = useRef<string>("");
  const hadAudioThisTurnRef = useRef(false);
  const audioPlayingRef = useRef(false);
  const turnWatchdogRef = useRef<number | null>(null);

  // Session tracking
  const sessionStartTimeRef = useRef<Date | null>(null);
  const waitingForFinalResponseRef = useRef(false);

  // VAD (Voice Activity Detection)
  const audioContextRef = useRef<AudioContext | null>(null);
  const vadIntervalRef = useRef<number | null>(null);
  const vadSilenceMsRef = useRef(0);
  const vadArmedRef = useRef(false);

  // Auto-scroll to latest message
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // ========== Audio Utilities ==========
  function initAudioContext() {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    return audioContextRef.current;
  }

  function playBeep(frequency = 800, duration = 200) {
    try {
      const audioContext = initAudioContext();
      if (audioContext.state === "suspended") audioContext.resume();

      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);
      oscillator.frequency.setValueAtTime(frequency, audioContext.currentTime);
      oscillator.type = "sine";

      const now = audioContext.currentTime;
      gainNode.gain.setValueAtTime(0, now);
      gainNode.gain.linearRampToValueAtTime(0.1, now + 0.01);
      gainNode.gain.linearRampToValueAtTime(0.1, now + duration / 1000 - 0.01);
      gainNode.gain.linearRampToValueAtTime(0, now + duration / 1000);

      oscillator.start(now);
      oscillator.stop(now + duration / 1000);
    } catch (error) {
      console.warn("Could not play beep sound:", error);
    }
  }

  function pickSupportedAudioMime() {
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/mpeg"];
    return candidates.find(type => (window as any).MediaRecorder?.isTypeSupported?.(type));
  }

  // ========== Session Management ==========
  function downloadSessionData() {
    if (logs.length === 0) return;

    const sessionData = {
      sessionInfo: {
        startTime: sessionStartTimeRef.current?.toISOString(),
        endTime: new Date().toISOString(),
        duration: sessionStartTimeRef.current
          ? Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 1000)
          : null,
        totalMessages: logs.length,
      },
      conversation: logs.map((log) => ({
        speaker: log.who === "you" ? "participant" : "coach",
        message: log.text,
        timestamp: log.timestamp.toISOString(),
        timeFromStart: sessionStartTimeRef.current
          ? Math.round((log.timestamp.getTime() - sessionStartTimeRef.current.getTime()) / 1000)
          : null,
      })),
      metadata: {
        exportedAt: new Date().toISOString(),
        sessionType: "mindfulness_coaching",
        version: "1.0",
      },
    };

    const jsonString = JSON.stringify(sessionData, null, 2);
    const blob = new Blob([jsonString], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `mindfulness-session-${timestamp}.json`;

    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function checkForSessionCompletion(finalText: string) {
    if (finalText.includes("slowly open your eyes")) {
      waitingForFinalResponseRef.current = true;
    }
    if (finalText.includes("SESSION_COMPLETE")) {
      setSessionComplete(true);
      waitingForFinalResponseRef.current = false;
      downloadSessionData();
    }
  }

  function handleUserResponse(userText: string) {
    if (waitingForFinalResponseRef.current && userText.trim()) {
      setTimeout(downloadSessionData, 2000);
    }
  }

  // ========== Message Logging ==========
  function appendYou(text: string) {
    setLogs(prev => [...prev, { who: "you", text, timestamp: new Date() }]);
  }

  function ensureCoachLine() {
    setLogs(prev => {
      if (prev.length && prev[prev.length - 1].who === "coach") return prev;
      return [...prev, { who: "coach", text: "", timestamp: new Date() }];
    });
  }

  // ========== Text Buffering System ==========
  function queueAssistantDelta(delta: string) {
    if (delta) textHoldRef.current += delta;
  }

  function revealAssistantText() {
    const chunk = textHoldRef.current.trim();
    if (audioPlayingRef.current || !chunk) return;

    setLogs(prev => {
      if (!prev.length || prev[prev.length - 1].who !== "coach") {
        return [...prev, { who: "coach", text: chunk, timestamp: new Date() }];
      }
      const last = prev[prev.length - 1];
      return [...prev.slice(0, -1), { ...last, text: last.text + chunk }];
    });

    checkForSessionCompletion(chunk);
    textHoldRef.current = "";
  }

  // ========== Audio Event Handlers ==========
  function handleAudioStart() {
    audioPlayingRef.current = true;
    setAssistantSpeaking(true);
    hadAudioThisTurnRef.current = true;
    vadSilenceMsRef.current = 0;
  }

  function handleAudioEnd() {
    audioPlayingRef.current = false;
    setAssistantSpeaking(false);
    revealAssistantText();
  }

  function handleAudioError() {
    audioPlayingRef.current = false;
    setAssistantSpeaking(false);
    vadArmedRef.current = false;
    revealAssistantText();
  }

  function startTurnWatchdog() {
    if (turnWatchdogRef.current) clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      audioPlayingRef.current = false;
      revealAssistantText();
      turnWatchdogRef.current = null;
    }, 30000);
  }

  function clearTurnTimers() {
    if (turnWatchdogRef.current) {
      clearTimeout(turnWatchdogRef.current);
      turnWatchdogRef.current = null;
    }
  }

  // ========== Voice Activity Detection ==========
  function startVAD(stream: MediaStream) {
    stopVAD();
    try {
      const ctx = initAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);

      vadIntervalRef.current = window.setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        const level = Math.floor(rms * 255);
        const isSilent = level <= 8;

        if (vadArmedRef.current && isSilent) {
          vadSilenceMsRef.current += 50;
          if (vadSilenceMsRef.current >= 600) {
            vadSilenceMsRef.current = 0;
            vadArmedRef.current = false;
            handleAudioEnd();
          }
        } else if (!isSilent) {
          vadSilenceMsRef.current = 0;
        }
      }, 50);
    } catch (e) {
      console.warn("VAD init failed; falling back to watchdog only.", e);
    }
  }

  function stopVAD() {
    if (vadIntervalRef.current) {
      clearInterval(vadIntervalRef.current);
      vadIntervalRef.current = null;
    }
    vadSilenceMsRef.current = 0;
    vadArmedRef.current = false;
  }

  // ========== Message Parsing ==========
  function extractAssistantDelta(msg: any): string | null {
    if (typeof msg?.delta === "string" && msg.delta.trim()) return msg.delta;
    if (msg?.delta?.text && typeof msg.delta.text === "string") return msg.delta.text;
    if (msg?.delta?.content && Array.isArray(msg.delta.content)) {
      for (const c of msg.delta.content) {
        if (typeof c?.text === "string" && c.text.trim()) return c.text;
      }
    }
    if (typeof msg?.text === "string" && msg.text.trim()) return msg.text;
    return null;
  }

  function extractAssistantFinal(msg: any): string | null {
    if (msg?.item?.content && Array.isArray(msg.item.content)) {
      for (const contentItem of msg.item.content) {
        if (typeof contentItem?.transcript === "string" && contentItem.transcript.trim()) {
          return contentItem.transcript.trim();
        }
      }
    }
    if (typeof msg?.text === "string" && msg.text.trim()) return msg.text.trim();
    return null;
  }

  // ========== WebRTC Communication ==========
  function sendRealtime(event: any) {
    const message = JSON.stringify(event);
    const dc = dcRef.current;
    if (dc?.readyState === "open" && dcOpenRef.current) {
      dc.send(message);
    } else {
      outboundQueueRef.current.push(message);
    }
  }

  function bindDataChannel(dc: RTCDataChannel) {
    if (dcRef.current && dcRef.current !== dc) {
      try { dcRef.current.close(); } catch (e) { console.error("Error closing data channel:", e); }
    }
    dcRef.current = dc;
    dcOpenRef.current = dc.readyState === "open";

    dc.onopen = () => {
      dcOpenRef.current = true;
      const queue = [...outboundQueueRef.current];
      outboundQueueRef.current = [];
      queue.forEach(m => {
        try { dc.send(m); } catch (e) { console.error("Failed to send queued message:", e); }
      });
    };

    dc.onerror = err => console.error("DataChannel error:", err);
    dc.onclose = () => dcOpenRef.current = false;

    dc.onmessage = async (ev) => {
      let raw: string;
      if (typeof ev.data === "string") {
        raw = ev.data;
      } else if (ev.data instanceof Blob) {
        raw = await ev.data.text();
      } else {
        return;
      }

      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        queueAssistantDelta(raw);
        return;
      }

      const eventType = String(msg.type || "unknown");

      // Text deltas - buffer until audio completes
      if (eventType.includes("text.delta") || eventType.includes("content_part.delta")) {
        const delta = extractAssistantDelta(msg);
        if (delta) queueAssistantDelta(delta);
        return;
      }

      // Audio deltas - mark that audio is present
      if (eventType.includes("audio.delta")) {
        hadAudioThisTurnRef.current = true;
        vadArmedRef.current = true;
        return;
      }

      // Turn completion
      if (eventType.includes("done") || eventType.includes("completed")) {
        const finalText = extractAssistantFinal(msg);
        if (finalText) queueAssistantDelta(finalText);

        if (!hadAudioThisTurnRef.current) {
          revealAssistantText();
          setAssistantSpeaking(false);
        }

        hadAudioThisTurnRef.current = false;
        clearTurnTimers();
        return;
      }

      if (eventType === "error") {
        console.error("API Error:", msg.error);
        setAssistantSpeaking(false);
        audioPlayingRef.current = false;
        clearTurnTimers();
        revealAssistantText();
      }
    };
  }

  // ========== Connection Management ==========
  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);

    try {
      // Get token
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) throw new Error(`Token request failed: ${await tokenRes.text()}`);
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      // Setup WebRTC
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      pcRef.current = pc;

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          disconnect();
        }
      };

      pc.addTransceiver("audio", { direction: "recvonly" });
      pc.ontrack = (e) => {
        const el = remoteAudioRef.current;
        if (el) {
          el.srcObject = e.streams[0];
          el.onplay = handleAudioStart;
          el.onended = handleAudioEnd;
          el.onpause = handleAudioEnd;
          el.onerror = handleAudioError;
          startVAD(e.streams[0]);
          el.play().catch(handleAudioError);
        }
      };

      pc.ondatachannel = (ev) => bindDataChannel(ev.channel);
      const dc = pc.createDataChannel("oai-events");
      bindDataChannel(dc);

      // Create and send offer
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);

      // Wait for ICE gathering
      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();
        const onIce = () => {
          if (pc.iceGatheringState === "complete") {
            pc.removeEventListener("icegatheringstatechange", onIce);
            resolve();
          }
        };
        pc.addEventListener("icegatheringstatechange", onIce);
      });

      // Connect to OpenAI
      const resp = await fetch("https://api.openai.com/v1/realtime", {
        method: "POST",
        body: pc.localDescription?.sdp || "",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/sdp",
          "OpenAI-Beta": "realtime=v1",
        },
      });
      if (!resp.ok) throw new Error(`Realtime connection failed: ${await resp.text()}`);

      const answer = await resp.text();
      await pc.setRemoteDescription({ type: "answer", sdp: answer });

      // Connection successful
      setConnected(true);
      setSessionComplete(false);
      sessionStartTimeRef.current = new Date();

      // Reset all audio states and show greeting
      resetAudioStates();
      setTimeout(() => {
        setLogs([{
          who: "coach",
          text: "Hi! I'm your mindfulness coach. Press Space bar to record your thoughts, press again to send.",
          timestamp: new Date(),
        }]);
      }, 100);

    } catch (e: any) {
      console.error("Connection error:", e);
      alert(e?.message || "Failed to connect");
      await disconnect();
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    if (mediaRecorderRef.current?.state !== "inactive") {
      mediaRecorderRef.current?.stop();
    }

    // Reset all states
    setRecording(false);
    resetAudioStates();
    clearTurnTimers();
    stopVAD();

    // Close connections
    try {
      dcRef.current?.close();
      pcRef.current?.close();
    } catch (e) {
      console.error("Error closing connections:", e);
    }

    dcRef.current = null;
    pcRef.current = null;
    setConnected(false);
  }

  function resetAudioStates() {
    setAssistantSpeaking(false);
    audioPlayingRef.current = false;
    hadAudioThisTurnRef.current = false;
    vadArmedRef.current = false;
    vadSilenceMsRef.current = 0;
    textHoldRef.current = "";
    outboundQueueRef.current = [];
    dcOpenRef.current = false;
  }

  // ========== Recording ==========
  const startRecording = useCallback(async () => {
    if (!connected || recording || assistantSpeaking || audioPlayingRef.current) return;

    try {
      playBeep(800, 150);

      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });

      chunksRef.current = [];
      const mimeType = pickSupportedAudioMime();
      const mr = new MediaRecorder(mic, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (e) => {
        if (e.data?.size > 0) chunksRef.current.push(e.data);
      };

      mr.onstop = async () => {
        playBeep(400, 150);

        try {
          const blob = new Blob(chunksRef.current, { type: mr.mimeType || "audio/webm" });
          const fd = new FormData();
          fd.append("audio", blob, "recording");

          const res = await fetch("/api/transcribe", { method: "POST", body: fd });
          if (!res.ok) throw new Error(`Transcription failed: ${await res.text()}`);

          const { text } = await res.json();
          const userText = (text || "").trim();
          appendYou(userText || "[No speech detected]");

          if (userText) {
            handleUserResponse(userText);
            ensureCoachLine();
            startTurnWatchdog();

            sendRealtime({
              type: "conversation.item.create",
              item: { type: "message", role: "user", content: [{ type: "input_text", text: userText }] },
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
          const stream = mediaRecorderRef.current?.stream;
          stream?.getTracks().forEach(track => track.stop());
          mediaRecorderRef.current = null;
        }
      };

      mr.start();
      setRecording(true);
    } catch (err: any) {
      console.error("Failed to start recording:", err);
      alert(`Microphone error: ${err.message}`);
    }
  }, [connected, recording, assistantSpeaking]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current?.state !== "inactive") {
      mediaRecorderRef.current?.stop();
      setRecording(false);
    }
  }, []);

  // ========== Keyboard Controls ==========
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if ((e.code === "Space" || e.key === " ") && !e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        if (!connected || assistantSpeaking || audioPlayingRef.current) return;
        recording ? stopRecording() : startRecording();
      }
    }

    function handleKeyUp(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
      }
    }

    function handleBlur() {
      if (recording) stopRecording();
    }

    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleBlur);

    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleBlur);
    };
  }, [recording, connected, assistantSpeaking, startRecording, stopRecording]);

  // ========== Utility Functions ==========
  function formatTime(date: Date) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function handleManualDownload() {
    if (logs.length === 0) {
      alert("No conversation data to download yet.");
      return;
    }
    downloadSessionData();
  }

  // ========== Render ==========
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col p-6">
      <div className="text-center mb-6">
        <h1 className="text-3xl md:text-4xl font-bold mb-2 bg-gradient-to-r from-emerald-400 to-cyan-400 bg-clip-text text-transparent">
          AI Mindfulness Coach
        </h1>
        <p className="text-neutral-400 text-lg">Mindfulness anywhere, anytime. Powered by ChatGPT.</p>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center">
        {connected && (
          <div className="text-center mb-6">
            <div className={`inline-flex items-center gap-3 px-8 py-4 rounded-3xl text-lg font-semibold shadow-lg transition-all ${
              recording ? "bg-amber-500 text-black animate-pulse" :
              assistantSpeaking ? "bg-neutral-700 text-neutral-400" :
              "bg-blue-600 text-white"
            }`}>
              <div className={`w-3 h-3 rounded-full ${
                recording ? "bg-red-500 animate-pulse" :
                assistantSpeaking ? "bg-cyan-400 animate-pulse" :
                "bg-green-400"
              }`} />
              <span>
                {recording ? "🎙️ Recording... Press Space Again to Send" :
                 assistantSpeaking ? "🎧 Coach Speaking..." :
                 "💬 Press Space Bar to Record"}
              </span>
            </div>
            {!recording && !assistantSpeaking && (
              <p className="text-neutral-500 text-sm mt-2">Press Space bar to start recording, press again to send</p>
            )}
            {assistantSpeaking && (
              <p className="text-neutral-500 text-sm mt-2">Please wait for the coach to finish speaking before recording</p>
            )}
          </div>
        )}

        {sessionComplete && (
          <div className="text-center mb-4">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-green-500/10 border border-green-500/20">
              <div className="w-2 h-2 bg-green-400 rounded-full" />
              <span className="text-green-300 text-sm font-medium">Session completed! Data has been downloaded.</span>
            </div>
          </div>
        )}

        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 backdrop-blur-sm shadow-2xl w-full max-w-4xl">
          <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
            {logs.length === 0 && (
              <div className="text-center py-8">
                <p className="text-neutral-500 text-lg">
                  {connected ? "Ready to chat! Press Space bar to start your message." : "Connect to begin your mindfulness session."}
                </p>
              </div>
            )}

            {logs.map((log, i) => (
              <div key={i} className={`flex flex-col space-y-2 ${log.who === "you" ? "items-end" : "items-start"}`}>
                <div className={`max-w-[80%] px-4 py-3 rounded-2xl ${
                  log.who === "you" ? "bg-emerald-600 text-white" : "bg-neutral-800 text-cyan-200"
                }`}>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-sm">{log.who === "you" ? "You" : "🧘 Coach"}</span>
                    <span className="text-xs opacity-70">{formatTime(log.timestamp)}</span>
                  </div>
                  <p className="leading-relaxed">{log.text || <span className="italic opacity-70">...</span>}</p>
                </div>
              </div>
            ))}
            <div ref={logEndRef} />
          </div>
        </div>
      </div>

      <div className="mt-6 flex flex-col items-center gap-4">
        <div className="w-full max-w-4xl flex justify-between items-center">
          <div>
            {!connected ? (
              <button
                onClick={connect}
                disabled={connecting}
                className="px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 disabled:bg-emerald-500/50 text-black font-semibold shadow-lg transition-colors"
              >
                {connecting ? "Connecting..." : "🎙️ Connect & Start"}
              </button>
            ) : (
              <button
                onClick={disconnect}
                className="px-4 py-2 rounded-2xl bg-rose-500 hover:bg-rose-600 text-white font-medium shadow transition-colors"
              >
                📞 Disconnect
              </button>
            )}
          </div>

          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-neutral-800 text-sm">
            <div className={`w-2 h-2 rounded-full ${connected ? "bg-green-400" : "bg-red-400"}`} />
            <span className="text-neutral-400">{connected ? "Connected" : "Disconnected"}</span>
            {sessionStartTimeRef.current && connected && (
              <span className="text-neutral-500 ml-2">
                | Session: {Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 60000)}m
              </span>
            )}
          </div>

          <div>
            {logs.length > 0 ? (
              <button
                onClick={handleManualDownload}
                className="px-4 py-2 rounded-2xl bg-purple-600 hover:bg-purple-700 text-white font-medium shadow transition-colors"
                title="Download session data as JSON"
              >
                💾 Download Session
              </button>
            ) : (
              <div className="w-[156px]"></div>
            )}
          </div>
        </div>

        <footer className="text-xs text-neutral-500 text-center">
          Audio responses will play first, then text will appear. Recording is disabled while coach is speaking. 
          Press Space to start/stop recording - listen for beep sounds.
        </footer>
      </div>

      <audio ref={remoteAudioRef} autoPlay playsInline />
    </div>
  );
}
