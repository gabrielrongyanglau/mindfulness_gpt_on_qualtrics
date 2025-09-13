"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string; timestamp: Date };

export default function RealtimeMindfulness() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);
  const [sessionComplete, setSessionComplete] = useState(false);

  // Add debug states
  const [debugInfo, setDebugInfo] = useState<string>("Ready");
  const [keyPressCount, setKeyPressCount] = useState(0);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  // Data channel
  const dcRef = useRef<RTCDataChannel | null>(null);
  const dcOpenRef = useRef(false);
  const outboundQueueRef = useRef<string[]>([]);

  // Local recording
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // Speaking state timers
  const turnWatchdogRef = useRef<number | null>(null);

  // Text buffering until audio completes
  const textHoldRef = useRef<string>("");
  const hadAudioThisTurnRef = useRef(false);
  const audioPlayingRef = useRef(false);

  // Session tracking
  const sessionStartTimeRef = useRef<Date | null>(null);
  const waitingForFinalResponseRef = useRef(false);

  // Audio context for beep sounds
  const audioContextRef = useRef<AudioContext | null>(null);

  // VAD (silence detection for remote stream)
  const vadIntervalRef = useRef<number | null>(null);
  const vadSilenceMsRef = useRef(0);
  const vadArmedRef = useRef(false);

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // --------- Helpers ---------
  function initAudioContext() {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    return audioContextRef.current;
  }

  function playBeep(frequency: number = 800, duration: number = 200) {
    try {
      const audioContext = initAudioContext();

      // Resume if suspended
      if (audioContext.state === "suspended") {
        audioContext.resume();
      }

      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);

      oscillator.frequency.setValueAtTime(frequency, audioContext.currentTime);
      oscillator.type = "sine";

      gainNode.gain.setValueAtTime(0, audioContext.currentTime);
      gainNode.gain.linearRampToValueAtTime(0.1, audioContext.currentTime + 0.01);
      gainNode.gain.linearRampToValueAtTime(0.1, audioContext.currentTime + duration / 1000 - 0.01);
      gainNode.gain.linearRampToValueAtTime(0, audioContext.currentTime + duration / 1000);

      oscillator.start(audioContext.currentTime);
      oscillator.stop(audioContext.currentTime + duration / 1000);
    } catch (error) {
      console.warn("Could not play beep sound:", error);
    }
  }

  function playStartBeep() {
    playBeep(800, 150); // Higher pitch for start
  }

  function playStopBeep() {
    playBeep(400, 150); // Lower pitch for stop
  }

  function pickSupportedAudioMime(): string | undefined {
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/mp4", // Safari-friendly
      "audio/mpeg",
    ];
    for (const t of candidates) {
      if ((window as any).MediaRecorder?.isTypeSupported?.(t)) return t;
    }
    return undefined; // Let MediaRecorder pick if nothing matched
  }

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

    console.log(`Session data downloaded as ${filename}`);
  }

  function checkForSessionCompletion(finalText: string) {
    if (finalText.includes("slowly open your eyes")) {
      waitingForFinalResponseRef.current = true;
      console.log("Detected final prompt - waiting for user response");
    }
    if (finalText.includes("SESSION_COMPLETE")) {
      setSessionComplete(true);
      waitingForFinalResponseRef.current = false;
      downloadSessionData();
      console.log("Session completed - downloading data");
    }
  }

  function handleUserResponse(userText: string) {
    if (waitingForFinalResponseRef.current && userText.trim()) {
      console.log("User provided final response - session will complete after coach acknowledgment");
      setTimeout(downloadSessionData, 2000);
    }
  }

  // --------- Logging helpers ---------
  function appendYou(text: string) {
    setLogs((L) => [...L, { who: "you", text, timestamp: new Date() }]);
  }

  function ensureCoachLine() {
    setLogs((L) => {
      if (L.length && L[L.length - 1].who === "coach") {
        return L;
      } else {
        return [...L, { who: "coach", text: "", timestamp: new Date() }];
      }
    });
  }

  // ===== Enhanced text buffering system =====
  function queueAssistantDelta(delta: string) {
    if (!delta) return;
    textHoldRef.current += delta;
  }

  function revealAssistantText() {
    const chunk = textHoldRef.current.trim();
    console.log("revealAssistantText called - text length:", chunk.length, "audioPlaying:", audioPlayingRef.current);

    // Only reveal text if audio is NOT currently playing
    if (audioPlayingRef.current) {
      console.log("Audio still playing - NOT revealing text yet");
      return;
    }

    if (!chunk) return;

    setLogs((L) => {
      if (!L.length || L[L.length - 1].who !== "coach") {
        return [...L, { who: "coach", text: chunk, timestamp: new Date() }];
      }
      const last = L[L.length - 1];
      return [...L.slice(0, -1), { ...last, text: last.text + chunk }];
    });

    // Check for session completion after revealing text
    checkForSessionCompletion(chunk);

    textHoldRef.current = "";
  }

  // --------- Audio/VAD event handlers ---------
  function handleAudioStart() {
    console.log("Audio started playing");
    audioPlayingRef.current = true;
    setAssistantSpeaking(true);
    hadAudioThisTurnRef.current = true;
    vadSilenceMsRef.current = 0;
  }

  function handleAudioEnd() {
    console.log("Audio finished (VAD or end) - now revealing text");
    audioPlayingRef.current = false;
    setAssistantSpeaking(false);
    revealAssistantText();
  }

  function handleAudioError() {
    console.log("Audio error - revealing text");
    audioPlayingRef.current = false;
    setAssistantSpeaking(false);
    vadArmedRef.current = false;
    revealAssistantText();
  }

  function startTurnWatchdog() {
    if (turnWatchdogRef.current) clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = window.setTimeout(() => {
      console.log("Turn watchdog timeout - cleaning up");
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

  // --------- Lightweight VAD over remote stream ---------
  function startVAD(stream: MediaStream) {
    stopVAD();
    try {
      const ctx = initAudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);

      const frameMs = 50; // check every 50ms
      const silenceThreshold = 8; // 0-255 scale (very quiet)
      const requiredSilenceMs = 600; // 0.6s of silence to count as "finished"

      vadIntervalRef.current = window.setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        const level = Math.min(255, Math.max(0, Math.floor(rms * 255)));

        const isSilent = level <= silenceThreshold;

        if (vadArmedRef.current && isSilent) {
          vadSilenceMsRef.current += frameMs;
          if (vadSilenceMsRef.current >= requiredSilenceMs) {
            // utterance considered finished
            vadSilenceMsRef.current = 0;
            vadArmedRef.current = false;
            handleAudioEnd();
          }
        } else if (!isSilent) {
          vadSilenceMsRef.current = 0;
        }
      }, frameMs);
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

  // --------- Enhanced parsers for realtime events ---------
  function extractAssistantDelta(msg: any): string | null {
    if (typeof msg?.delta === "string" && msg.delta.trim()) return msg.delta;
    if (msg?.delta && typeof msg.delta.text === "string" && msg.delta.text.trim()) return msg.delta.text;
    if (msg?.delta?.content && Array.isArray(msg.delta.content)) {
      for (const c of msg.delta.content) {
        if (typeof c?.text === "string" && c.text.trim()) return c.text;
      }
    }
    if (typeof msg?.text === "string" && msg.text.trim()) return msg.text;
    if (msg?.content && Array.isArray(msg.content)) {
      for (const c of msg.content) {
        if (typeof c?.text === "string" && c.text.trim()) return c.text;
      }
    }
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
    const paths = [msg?.response?.output_text, msg?.response?.output, msg?.output, msg?.content];
    for (const path of paths) {
      if (Array.isArray(path)) {
        const parts = path
          .map((block: any) => {
            if (typeof block?.transcript === "string") return block.transcript;
            if (typeof block?.content === "string") return block.content;
            if (typeof block?.text === "string") return block.text;
            if (typeof block === "string") return block;
            return "";
          })
          .filter(Boolean);
        const joined = parts.join("").trim();
        if (joined) return joined;
      }
    }
    if (typeof msg?.text === "string" && msg.text.trim()) return msg.text.trim();
    return null;
  }

  // --------- Safe sender ---------
  function sendRealtime(event: any) {
    const s = JSON.stringify(event);
    const dc = dcRef.current;
    if (dc && dc.readyState === "open" && dcOpenRef.current) {
      dc.send(s);
    } else {
      outboundQueueRef.current.push(s);
    }
  }

  function bindDataChannel(dc: RTCDataChannel) {
    if (dcRef.current && dcRef.current !== dc) {
      try {
        dcRef.current.close();
      } catch (e) {
        console.error("Error closing data channel:", e);
      }
    }
    dcRef.current = dc;
    dcOpenRef.current = dc.readyState === "open";

    dc.onopen = () => {
      dcOpenRef.current = true;
      const queue = [...outboundQueueRef.current];
      outboundQueueRef.current = [];
      for (const m of queue) {
        try {
          dc.send(m);
        } catch (e) {
          console.error("Failed to send queued message:", e);
        }
      }
    };

    dc.onerror = (err) => {
      console.error("DataChannel error:", err);
    };

    dc.onclose = () => {
      dcOpenRef.current = false;
    };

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
        // Non-JSON chunk; treat as text delta and buffer
        queueAssistantDelta(raw);
        return;
      }

      const eventType = String(msg.type || "unknown");

      // TEXT DELTAS -> buffer only (don't show until audio ends)
      if (
        eventType === "response.output_text.delta" ||
        eventType === "response.text.delta" ||
        eventType === "response.delta" ||
        eventType === "response.content_part.delta"
      ) {
        const delta = extractAssistantDelta(msg);
        if (delta) {
          queueAssistantDelta(delta);
        }
        return;
      }

      // AUDIO DELTAS -> mark that we have audio for this turn and arm VAD
      if (
        eventType.includes("audio.delta") ||
        eventType.includes("speech.delta") ||
        eventType === "response.output_audio.delta"
      ) {
        hadAudioThisTurnRef.current = true;
        vadArmedRef.current = true; // wait for post-turn silence
        return;
      }

      // AUDIO DONE -> audio data transmission finished (stream may still be playing)
      if (eventType === "response.output_audio.done") {
        console.log("Audio data transmission complete");
        return;
      }

      // TURN DONE -> handle completion properly
      if (
        eventType === "response.done" ||
        eventType === "response.completed" ||
        eventType === "response.output_text.done" ||
        eventType === "response.output_item.done"
      ) {
        const finalText = extractAssistantFinal(msg);
        if (finalText) {
          queueAssistantDelta(finalText);
        }

        console.log(
          "Turn done - hadAudio:",
          hadAudioThisTurnRef.current,
          "audioPlaying:",
          audioPlayingRef.current
        );

        // If no audio was sent in this turn, reveal text immediately
        // If audio was sent, wait for VAD to detect silence (handleAudioEnd)
        if (!hadAudioThisTurnRef.current) {
          console.log("No audio in turn - revealing text immediately");
          revealAssistantText();
          setAssistantSpeaking(false);
        } else {
          console.log("Audio in turn - waiting for silence (VAD)");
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
        revealAssistantText(); // Show any pending text on error
      }
    };
  }

  // --------- Connect / Disconnect ---------
  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);

    try {
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) throw new Error(`Token request failed: ${await tokenRes.text()}`);

      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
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

          // Enhanced audio event listeners (still useful for visibility)
          el.onloadstart = () => console.log("Audio load start");
          el.oncanplay = () => console.log("Audio can play");
          el.onplay = handleAudioStart;
          el.onended = handleAudioEnd; // will rarely fire in WebRTC continuous stream
          el.onpause = handleAudioEnd;
          el.onerror = handleAudioError;

          // Start simple VAD on the remote stream
          startVAD(e.streams[0]);

          el.play().catch((err) => {
            console.warn("Audio play failed:", err);
            handleAudioError();
          });
        }
      };

      pc.ondatachannel = (ev) => bindDataChannel(ev.channel);
      const dc = pc.createDataChannel("oai-events");
      bindDataChannel(dc);

      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);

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

      setConnected(true);
      setSessionComplete(false);
      sessionStartTimeRef.current = new Date();

      // FIXED: Explicitly reset all audio/speaking states before showing greeting
      console.log("🔧 Resetting audio states for greeting message");
      setAssistantSpeaking(false);
      audioPlayingRef.current = false;
      hadAudioThisTurnRef.current = false;
      vadArmedRef.current = false;
      vadSilenceMsRef.current = 0;
      clearTurnTimers();
      
      // Clear any buffered text
      textHoldRef.current = "";

      // Show greeting after a brief delay to ensure all states are settled
      setTimeout(() => {
        setLogs([
          {
            who: "coach",
            text: "Hi! I'm your mindfulness coach. Press Space bar to record your thoughts, press again to send.",
            timestamp: new Date(),
          },
        ]);
        setDebugInfo("✅ Connected - Ready to record!");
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
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
    setAssistantSpeaking(false);
    clearTurnTimers();

    // Reset all state
    outboundQueueRef.current = [];
    dcOpenRef.current = false;
    audioPlayingRef.current = false;
    hadAudioThisTurnRef.current = false;
    textHoldRef.current = "";
    stopVAD();

    if (dcRef.current) {
      try {
        dcRef.current.close();
      } catch (e) {
        console.error("Error closing data channel:", e);
      }
      dcRef.current = null;
    }

    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }

    setConnected(false);
  }

  // --------- Reset button handler ---------
  function forceResetSpeakingState() {
    console.log("Force reset speaking state");
    setAssistantSpeaking(false);
    audioPlayingRef.current = false;
    hadAudioThisTurnRef.current = false;
    clearTurnTimers();
    revealAssistantText();
  }

  // --------- DEBUG: Enhanced recording with detailed logging ---------
  const startRecording = useCallback(async () => {
    console.log("🎙️ startRecording called with states:", {
      connected,
      recording,
      assistantSpeaking,
      audioPlaying: audioPlayingRef.current
    });

    setDebugInfo("Attempting to start recording...");

    // Prevent recording if conditions aren't met
    if (!connected) {
      setDebugInfo("❌ Cannot record: Not connected");
      console.log("❌ Recording blocked: Not connected");
      return;
    }
    
    if (recording) {
      setDebugInfo("❌ Cannot record: Already recording");
      console.log("❌ Recording blocked: Already recording");
      return;
    }
    
    if (assistantSpeaking) {
      setDebugInfo("❌ Cannot record: Assistant speaking");
      console.log("❌ Recording blocked: Assistant speaking");
      return;
    }
    
    if (audioPlayingRef.current) {
      setDebugInfo("❌ Cannot record: Audio playing");
      console.log("❌ Recording blocked: Audio playing");
      return;
    }

    try {
      setDebugInfo("🔊 Playing start beep...");
      playStartBeep();

      setDebugInfo("🎤 Requesting microphone access...");
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      setDebugInfo("🎤 Microphone access granted, setting up recorder...");
      chunksRef.current = [];
      const mimeType = pickSupportedAudioMime();
      const mr = new MediaRecorder(mic, mimeType ? { mimeType } : undefined);
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunksRef.current.push(e.data);
          setDebugInfo(`📊 Recording chunk: ${e.data.size} bytes`);
        }
      };

      mr.onstop = async () => {
        setDebugInfo("🔊 Playing stop beep...");
        playStopBeep();

        try {
          setDebugInfo("📤 Processing recording...");
          const blob = new Blob(chunksRef.current, { type: mr.mimeType || "audio/webm" });
          const fd = new FormData();
          fd.append("audio", blob, "recording");
          
          setDebugInfo("🌐 Sending to transcription API...");
          const res = await fetch("/api/transcribe", { method: "POST", body: fd });
          if (!res.ok) throw new Error(`Transcription failed: ${await res.text()}`);

          const { text } = await res.json();
          const userText = (text || "").trim();

          setDebugInfo(`✅ Transcribed: "${userText}"`);
          appendYou(userText || "[No speech detected]");

          if (userText) {
            handleUserResponse(userText);

            ensureCoachLine();
            startTurnWatchdog();

            setDebugInfo("📡 Sending to AI...");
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

            setDebugInfo("✅ Message sent to AI");
          }
        } catch (err: any) {
          console.error("Recording processing error:", err);
          setDebugInfo(`❌ Processing error: ${err.message}`);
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

      setDebugInfo("🎙️ Starting recording...");
      mr.start();
      setRecording(true);
      setDebugInfo("✅ Recording started successfully!");

    } catch (err: any) {
      console.error("Failed to start recording:", err);
      setDebugInfo(`❌ Recording failed: ${err.message}`);
      alert(`Microphone error: ${err.message}`);
    }
  }, [connected, recording, assistantSpeaking]);

  const stopRecording = useCallback(() => {
    console.log("🛑 stopRecording called");
    setDebugInfo("🛑 Stopping recording...");
    
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state === "inactive") {
      setDebugInfo("⚠️ No active recording to stop");
      return;
    }
    
    mediaRecorderRef.current.stop();
    setRecording(false);
    setDebugInfo("✅ Recording stopped");
  }, []);

  function clearLogs() {
    setLogs([]);
    setSessionComplete(false);
    sessionStartTimeRef.current = null;
    waitingForFinalResponseRef.current = false;
  }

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

  // ============ DEBUG: Enhanced keyboard listeners ============
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      console.log("⌨️ KeyDown:", {
        code: e.code,
        key: e.key,
        repeat: e.repeat,
        target: e.target?.constructor?.name,
        activeElement: document.activeElement?.tagName
      });

      // Update key press counter for debugging
      setKeyPressCount(prev => prev + 1);

      // Prevent handling if user is typing in an input field
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        console.log("⌨️ Ignoring keypress - user typing in input field");
        setDebugInfo("⌨️ Keypress ignored - typing in input");
        return;
      }

      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        
        console.log("🚀 SPACEBAR DETECTED!");
        setDebugInfo("🚀 Spacebar pressed!");

        // Only handle keydown once per press (ignore repeating keydown events)
        if (e.repeat) {
          console.log("⌨️ Ignoring repeat keydown event");
          setDebugInfo("⌨️ Ignoring key repeat");
          return;
        }

        const currentState = {
          connected,
          assistantSpeaking,
          audioPlaying: audioPlayingRef.current,
          recording
        };

        console.log("🔍 Current state check:", currentState);

        if (!connected) {
          console.log("❌ Cannot record: not connected");
          setDebugInfo("❌ Cannot record: not connected");
          return;
        }

        if (assistantSpeaking) {
          console.log("❌ Cannot record: assistant speaking");
          setDebugInfo("❌ Cannot record: assistant speaking");
          return;
        }

        if (audioPlayingRef.current) {
          console.log("❌ Cannot record: audio playing");
          setDebugInfo("❌ Cannot record: audio playing");
          return;
        }

        // Toggle recording state
        if (!recording) {
          // Start recording
          console.log("✅ Starting recording...");
          setDebugInfo("✅ Starting recording...");
          startRecording();
        } else {
          // Stop recording
          console.log("✅ Stopping recording...");
          setDebugInfo("✅ Stopping recording...");
          stopRecording();
        }
      }
    }

    function handleKeyUp(e: KeyboardEvent) {
      console.log("⌨️ KeyUp:", { code: e.code, key: e.key });

      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        console.log("🚀 Spacebar released (no action in toggle mode)");
      }
    }

    // Handle window blur to stop recording if active
    function handleBlur() {
      console.log("🔄 Window blur event");
      if (recording) {
        console.log("🛑 Window blur - stopping recording");
        setDebugInfo("🛑 Window blur - stopping recording");
        stopRecording();
      }
    }

    console.log("🎯 Adding keyboard event listeners...");
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleBlur);

    return () => {
      console.log("🧹 Removing keyboard event listeners...");
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", handleBlur);
    };
  }, [recording, connected, assistantSpeaking, startRecording, stopRecording]);

  // Manual test buttons for debugging
  const handleManualRecord = () => {
    console.log("🔘 Manual record button clicked");
    if (!recording) {
      startRecording();
    } else {
      stopRecording();
    }
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col p-6">
      <div className="text-center mb-6">
        <h1 className="text-3xl md:text-4xl font-bold mb-2 bg-gradient-to-r from-emerald-400 to-cyan-400 bg-clip-text text-transparent">
          AI Mindfulness Coach
        </h1>
        <p className="text-neutral-400 text-lg">Mindfulness anywhere, anytime. Powered by ChatGPT.</p>
      </div>

      {/* Debug Panel */}
      <div className="mb-4 p-3 bg-yellow-900/20 border border-yellow-600/30 rounded-lg">
        <div className="text-yellow-300 text-sm">
          <strong>🐛 Debug Info:</strong> {debugInfo}
        </div>
        <div className="text-yellow-400 text-xs mt-1">
          Key presses: {keyPressCount} | Connected: {connected ? "✅" : "❌"} | Recording: {recording ? "🎙️" : "❌"} | Assistant: {assistantSpeaking ? "🗣️" : "❌"}
        </div>
        {connected && (
          <button
            onClick={handleManualRecord}
            className="mt-2 px-3 py-1 bg-yellow-600 hover:bg-yellow-700 text-black rounded text-sm"
          >
            {recording ? "🛑 Manual Stop" : "🎙️ Manual Start"} (Bypass Spacebar)
          </button>
        )}
      </div>

      <div className="flex-1 flex flex-col items-center justify-center">
        {connected && (
          <div className="text-center mb-6">
            <div
              className={`inline-flex items-center gap-3 px-8 py-4 rounded-3xl text-lg font-semibold shadow-lg transition-all ${
                recording
                  ? "bg-amber-500 text-black animate-pulse"
                  : assistantSpeaking
                  ? "bg-neutral-700 text-neutral-400"
                  : "bg-blue-600 text-white"
              }`}
            >
              <div
                className={`w-3 h-3 rounded-full ${
                  recording ? "bg-red-500 animate-pulse" : assistantSpeaking ? "bg-cyan-400 animate-pulse" : "bg-green-400"
                }`}
              />
              <span>
                {recording
                  ? "🎙️ Recording... Press Space Again to Send"
                  : assistantSpeaking
                  ? "🎧 Coach Speaking..."
                  : "💬 Press Space Bar to Record"}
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
                <div
                  className={`max-w-[80%] px-4 py-3 rounded-2xl ${
                    log.who === "you" ? "bg-emerald-600 text-white" : "bg-neutral-800 text-cyan-200"
                  }`}
                >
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
              <div className="flex gap-2">
                <button
                  onClick={disconnect}
                  className="px-4 py-2 rounded-2xl bg-rose-500 hover:bg-rose-600 text-white font-medium shadow transition-colors"
                >
                  📞 Disconnect
                </button>
                <button
                  onClick={forceResetSpeakingState}
                  className="px-3 py-2 rounded-2xl bg-yellow-600 hover:bg-yellow-700 text-white font-medium shadow transition-colors text-sm"
                  title="Reset if stuck in speaking state"
                >
                  🔄 Reset
                </button>
              </div>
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
          Audio responses will play first, then text will appear. Recording is disabled while coach is speaking. Press Space to start/stop recording - listen for beep sounds.
        </footer>
      </div>

      <audio ref={remoteAudioRef} autoPlay playsInline />
    </div>
  );
}
