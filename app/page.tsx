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

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // Session completion tracking
  const waitingForFinalResponseRef = useRef(false);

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

  function checkForSessionCompletion(finalText: string) {
    // Check if coach sent the final closing message
    if (finalText.includes("slowly open your eyes")) {
      waitingForFinalResponseRef.current = true;
      console.log("Detected final prompt - waiting for user response");
    }
    
    // Check for session completion signal after final response
    if (finalText.includes("SESSION_COMPLETE")) {
      setSessionComplete(true);
      waitingForFinalResponseRef.current = false;
      // Trigger download after ensuring the message is logged
      setTimeout(() => {
        downloadSessionData();
      }, 1500);
      console.log("Session completed - downloading data");
    }
  }

  function handleUserResponse(userText: string) {
    // If we're waiting for final response and user responds
    if (waitingForFinalResponseRef.current && userText.trim()) {
      console.log("User provided final response - session will complete after coach acknowledgment");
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

  function flushAssistantBuffer() {
    const chunk = assistantBufferRef.current;
    if (!chunk) return;
    
    assistantBufferRef.current = "";
    
    setLogs((L) => {
      if (!L.length || L[L.length - 1].who !== "coach") {
        return [...L, { who: "coach", text: chunk, timestamp: new Date() }];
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
  }

  function finishAssistantTurn() {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flushAssistantBuffer();
  }

  // --------- Speaking state helpers ---------
  function markAssistantSpeaking() {
    setAssistantSpeaking(true);
    if (speakDebounceRef.current) clearTimeout(speakDebounceRef.current);
    speakDebounceRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      speakDebounceRef.current = null;
    }, 2000); // 2 second silence timeout
  }

  function startTurnWatchdog() {
    if (turnWatchdogRef.current) clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      finishAssistantTurn();
      turnWatchdogRef.current = null;
    }, 30000); // 30 second maximum turn length
  }

  function clearTurnTimers() {
    if (speakDebounceRef.current) {
      clearTimeout(speakDebounceRef.current);
      speakDebounceRef.current = null;
    }
    if (turnWatchdogRef.current) {
      clearTimeout(turnWatchdogRef.current);
      turnWatchdogRef.current = null;
    }
  }

  // --------- Enhanced parsers for realtime events ---------
  function extractAssistantDelta(msg: any): string | null {
    // Check for direct delta text
    if (typeof msg?.delta === "string" && msg.delta.trim()) {
      return msg.delta;
    }
    
    // Check delta object with text
    if (msg?.delta && typeof msg.delta.text === "string" && msg.delta.text.trim()) {
      return msg.delta.text;
    }
    
    // Check delta content array
    if (msg?.delta?.content && Array.isArray(msg.delta.content)) {
      for (const c of msg.delta.content) {
        if (typeof c?.text === "string" && c.text.trim()) return c.text;
      }
    }

    // Check for direct text field
    if (typeof msg?.text === "string" && msg.text.trim()) {
      return msg.text;
    }

    // Check content array at root level
    if (msg?.content && Array.isArray(msg.content)) {
      for (const c of msg.content) {
        if (typeof c?.text === "string" && c.text.trim()) return c.text;
      }
    }

    return null;
  }

  function extractAssistantFinal(msg: any): string | null {
    // Check for transcript in item.content array (for response.output_item.done)
    if (msg?.item?.content && Array.isArray(msg.item.content)) {
      for (const contentItem of msg.item.content) {
        if (typeof contentItem?.transcript === "string" && contentItem.transcript.trim()) {
          return contentItem.transcript.trim();
        }
      }
    }

    // Try various response formats
    const paths = [
      msg?.response?.output_text,
      msg?.response?.output,
      msg?.output,
      msg?.content
    ];

    for (const path of paths) {
      if (Array.isArray(path)) {
        const parts = path.map((block: any) => {
          if (typeof block?.transcript === "string") return block.transcript;
          if (typeof block?.content === "string") return block.content;
          if (typeof block?.text === "string") return block.text;
          if (typeof block === "string") return block;
          return "";
        }).filter(Boolean);
        
        const joined = parts.join("").trim();
        if (joined) return joined;
      }
    }

    if (typeof msg?.text === "string" && msg.text.trim()) {
      return msg.text.trim();
    }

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
      try { dcRef.current.close(); } catch {}
    }
    dcRef.current = dc;
    dcOpenRef.current = dc.readyState === "open";

    dc.onopen = () => {
      dcOpenRef.current = true;
      // Send queued messages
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
        queueAssistantDelta(raw);
        return;
      }

      const eventType = String(msg.type || "unknown");

      // Handle different event types
      if (eventType === "response.output_text.delta" || 
          eventType === "response.text.delta" ||
          eventType === "response.delta") {
        const delta = extractAssistantDelta(msg);
        if (delta) {
          queueAssistantDelta(delta);
          markAssistantSpeaking();
        }
        return;
      }

      // Handle content deltas
      if (eventType === "response.content_part.delta") {
        const delta = extractAssistantDelta(msg);
        if (delta) {
          queueAssistantDelta(delta);
          markAssistantSpeaking();
        }
        return;
      }

      // Handle audio deltas - mark as speaking
      if (eventType.includes("audio.delta") || 
          eventType.includes("speech.delta") ||
          eventType === "response.output_audio.delta") {
        markAssistantSpeaking();
        return;
      }

      // Handle completion - now handle response.output_item.done
      if (eventType === "response.done" || 
          eventType === "response.completed" ||
          eventType === "response.output_text.done" ||
          eventType === "response.output_item.done") {
        const finalText = extractAssistantFinal(msg);
        if (finalText) {
          queueAssistantDelta(finalText);
          checkForSessionCompletion(finalText);
        }
        setAssistantSpeaking(false);
        clearTurnTimers();
        finishAssistantTurn();
        return;
      }

      // Handle errors
      if (eventType === "error") {
        console.error("API Error:", msg.error);
        setAssistantSpeaking(false);
        clearTurnTimers();
      }
    };
  }

  // --------- Connect / Disconnect ---------
  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);

    try {
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) {
        const errorText = await tokenRes.text();
        throw new Error(`Token request failed: ${errorText}`);
      }
      
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
      });
      pcRef.current = pc;

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          disconnect();
        }
      };

      // Receive-only audio
      pc.addTransceiver("audio", { direction: "recvonly" });

      // Handle remote audio
      pc.ontrack = (e) => {
        const el = remoteAudioRef.current!;
        el.srcObject = e.streams[0];
        el.play().catch((err) => console.warn("Audio play failed:", err));
        
        // Track audio events to update speaking state
        const track = e.track;
        track.onended = () => setAssistantSpeaking(false);
      };

      // Handle data channels
      pc.ondatachannel = (ev) => bindDataChannel(ev.channel);
      const dc = pc.createDataChannel("oai-events");
      bindDataChannel(dc);

      // Create offer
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

      // Send to OpenAI
      const resp = await fetch("https://api.openai.com/v1/realtime", {
        method: "POST",
        body: pc.localDescription!.sdp!,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/sdp",
          "OpenAI-Beta": "realtime=v1",
        },
      });

      if (!resp.ok) {
        const errorText = await resp.text();
        throw new Error(`Realtime connection failed: ${errorText}`);
      }

      const answer = await resp.text();
      await pc.setRemoteDescription({ type: "answer", sdp: answer });

      setConnected(true);
      setSessionComplete(false);
      
      // Set session start time
      sessionStartTimeRef.current = new Date();
      
      // Add welcome message
      queueAssistantDelta("Hi! I'm your mindfulness coach. Tap 'Speak' to share your thoughts, then 'Stop' to send your message.");
      finishAssistantTurn();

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
    
    outboundQueueRef.current = [];
    dcOpenRef.current = false;
    
    if (dcRef.current) {
      try { dcRef.current.close(); } catch {}
      dcRef.current = null;
    }
    
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    
    setConnected(false);
  }

  // --------- Recording ---------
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

            // Send conversation item
            sendRealtime({
              type: "conversation.item.create",
              item: {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: userText }],
              },
            });

            // Request response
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
            mediaRecorderRef.current?.stream?.getTracks()?.forEach((t) => t.stop()); 
          } catch {}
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

  function toggleRecording() {
    if (!connected || assistantSpeaking) return; // Prevent recording when assistant is speaking
    recording ? stopRecording() : startRecording();
  }

  function clearLogs() {
    setLogs([]);
    setSessionComplete(false);
    sessionStartTimeRef.current = null;
    waitingForFinalResponseRef.current = false;
  }

  function formatTime(date: Date) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // Manual download function for user
  function handleManualDownload() {
    if (logs.length === 0) {
      alert("No conversation data to download yet.");
      return;
    }
    downloadSessionData();
  }

  // ---------- UI ----------
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col p-6">
      {/* Header with Connect Button */}
      <div className="flex justify-between items-start mb-6">
        <div className="flex-1" />
        <div className="text-center flex-1">
          <h1 className="text-3xl md:text-4xl font-bold mb-2 bg-gradient-to-r from-emerald-400 to-cyan-400 bg-clip-text text-transparent">
            AI Mindfulness Coach
          </h1>
          <p className="text-neutral-400 text-lg">
            Mindfulness anywhere, anytime. Powered by ChatGPT.
          </p>
        </div>
        <div className="flex-1 flex justify-end">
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
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col items-center justify-center">
        {/* Recording Controls */}
        {connected && (
          <div className="flex gap-3 mb-6 items-center justify-center">
            <button
              onClick={toggleRecording}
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
                ? "🛑 Stop Recording" 
                : assistantSpeaking 
                ? "🎧 Coach Speaking..." 
                : "🎙️ Speak"
              }
            </button>
          </div>
        )}

        {/* Session completion indicator */}
        {sessionComplete && (
          <div className="text-center mb-4">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-green-500/10 border border-green-500/20">
              <div className="w-2 h-2 bg-green-400 rounded-full" />
              <span className="text-green-300 text-sm font-medium">Session completed! Data has been downloaded.</span>
            </div>
          </div>
        )}

        {/* Speaking indicator */}
        {assistantSpeaking && (
          <div className="text-center mb-4">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-cyan-500/10 border border-cyan-500/20">
              <div className="w-2 h-2 bg-cyan-400 rounded-full animate-pulse" />
              <span className="text-cyan-300 text-sm font-medium">Coach is speaking...</span>
            </div>
          </div>
        )}

        {/* Conversation Log */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 backdrop-blur-sm shadow-2xl w-full max-w-4xl">
          <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
            {logs.length === 0 && (
              <div className="text-center py-8">
                <p className="text-neutral-500 text-lg">
                  {connected 
                    ? "Ready to chat! Click 'Speak' to start your conversation."
                    : "Connect to begin your mindfulness session."
                  }
                </p>
              </div>
            )}
            
            {logs.map((log, i) => (
              <div
                key={i}
                className={`flex flex-col space-y-2 ${
                  log.who === "you" ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`max-w-[80%] px-4 py-3 rounded-2xl ${
                    log.who === "you"
                      ? "bg-emerald-600 text-white"
                      : "bg-neutral-800 text-cyan-200"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-sm">
                      {log.who === "you" ? "You" : "🧘 Coach"}
                    </span>
                    <span className="text-xs opacity-70">
                      {formatTime(log.timestamp)}
                    </span>
                  </div>
                  <p className="leading-relaxed">
                    {log.text || <span className="italic opacity-70">...</span>}
                  </p>
                </div>
              </div>
            ))}
            <div ref={logEndRef} />
          </div>
        </div>
      </div>

      {/* Footer with Connection Status and Download Button */}
      <div className="mt-6 flex flex-col items-center gap-4">
        <div className="flex items-center gap-4">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-neutral-800 text-sm">
            <div className={`w-2 h-2 rounded-full ${connected ? 'bg-green-400' : 'bg-red-400'}`} />
            <span className="text-neutral-400">
              {connected ? 'Connected' : 'Disconnected'}
            </span>
            {sessionStartTimeRef.current && connected && (
              <span className="text-neutral-500 ml-2">
                | Session: {Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 60000)}m
              </span>
            )}
          </div>
          
          {logs.length > 0 && (
            <button
              onClick={handleManualDownload}
              className="px-4 py-2 rounded-2xl bg-purple-600 hover:bg-purple-700 text-white font-medium shadow transition-colors"
              title="Download session data as JSON"
            >
              💾 Download Session
            </button>
          )}
        </div>
        
        <footer className="text-xs text-neutral-500 text-center">
          Audio is processed locally and only sent when you stop recording. Session data will be downloaded automatically when the session completes.
        </footer>
      </div>

      {/* Hidden audio element */}
      <audio ref={remoteAudioRef} autoPlay playsInline />
    </div>
  );stantSpeaking
                    ? "bg-neutral-700 text-neutral-400 cursor-not-allowed opacity-50"
                    : "bg-blue-600 hover:bg-blue-700 text-white"
                }`}
                title={assistantSpeaking ? "Please wait for coach to finish speaking" : "Record your message"}
              >
                {recording 
                  ? "🛑 Stop Recording" 
                  : assistantSpeaking 
                  ? "🎧 Coach Speaking..." 
                  : "🎙️ Speak"
                }
              </button>

              {logs.length > 0 && (
                <button
                  onClick={handleManualDownload}
                  className="px-4 py-2 rounded-2xl bg-purple-600 hover:bg-purple-700 text-white font-medium shadow transition-colors"
                  title="Download session data as JSON"
                >
                  💾 Download Session
                </button>
              )}
            </>
          )}
        </div>

        {/* Session completion indicator */}
        {sessionComplete && (
          <div className="text-center mb-4">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-green-500/10 border border-green-500/20">
              <div className="w-2 h-2 bg-green-400 rounded-full" />
              <span className="text-green-300 text-sm font-medium">Session completed! Data has been downloaded.</span>
            </div>
          </div>
        )}

        {/* Speaking indicator */}
        {assistantSpeaking && (
          <div className="text-center mb-4">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-cyan-500/10 border border-cyan-500/20">
              <div className="w-2 h-2 bg-cyan-400 rounded-full animate-pulse" />
              <span className="text-cyan-300 text-sm font-medium">Coach is speaking...</span>
            </div>
          </div>
        )}

        {/* Conversation Log */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 backdrop-blur-sm shadow-2xl">
          <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
            {logs.length === 0 && (
              <div className="text-center py-8">
                <p className="text-neutral-500 text-lg">
                  {connected 
                    ? "Ready to chat! Click 'Speak' to start your conversation."
                    : "Connect to begin your mindfulness session."
                  }
                </p>
              </div>
            )}
            
            {logs.map((log, i) => (
              <div
                key={i}
                className={`flex flex-col space-y-2 ${
                  log.who === "you" ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`max-w-[80%] px-4 py-3 rounded-2xl ${
                    log.who === "you"
                      ? "bg-emerald-600 text-white"
                      : "bg-neutral-800 text-cyan-200"
                  }`}
                >
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-sm">
                      {log.who === "you" ? "You" : "🧘 Coach"}
                    </span>
                    <span className="text-xs opacity-70">
                      {formatTime(log.timestamp)}
                    </span>
                  </div>
                  <p className="leading-relaxed">
                    {log.text || <span className="italic opacity-70">...</span>}
                  </p>
                </div>
              </div>
            ))}
            <div ref={logEndRef} />
          </div>
        </div>

        {/* Connection Status Indicator */}
        <div className="mt-4 text-center">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-neutral-800 text-sm">
            <div className={`w-2 h-2 rounded-full ${connected ? 'bg-green-400' : 'bg-red-400'}`} />
            <span className="text-neutral-400">
              {connected ? 'Connected' : 'Disconnected'}
            </span>
            {sessionStartTimeRef.current && connected && (
              <span className="text-neutral-500 ml-2">
                | Session: {Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 60000)}m
              </span>
            )}
          </div>
        </div>

        {/* Hidden audio element */}
        <audio ref={remoteAudioRef} autoPlay playsInline />
        
        <footer className="text-xs text-neutral-500 text-center mt-6">
          Audio is processed locally and only sent when you stop recording. Session data will be downloaded automatically when the session completes.
        </footer>
      </div>
    </div>
  );
}
