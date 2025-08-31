"use client";
import React, { useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string; timestamp: Date };

export default function RealtimeMindfulness() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);
  const [debugLogs, setDebugLogs] = useState<string[]>([]); // Debug logs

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

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // Debug logging helper
  const addDebugLog = (message: string) => {
    console.log("[DEBUG]", message);
    setDebugLogs(prev => [...prev.slice(-9), `${new Date().toLocaleTimeString()}: ${message}`]);
  };

  // --------- Logging helpers ---------
  function appendYou(text: string) {
    addDebugLog(`Adding user message: "${text}"`);
    setLogs((L) => [...L, { who: "you", text, timestamp: new Date() }]);
  }

  function ensureCoachLine() {
    setLogs((L) => {
      if (L.length && L[L.length - 1].who === "coach") {
        addDebugLog("Coach line already exists");
        return L;
      } else {
        addDebugLog("Creating new coach line");
        return [...L, { who: "coach", text: "", timestamp: new Date() }];
      }
    });
  }

  function flushAssistantBuffer() {
    const chunk = assistantBufferRef.current;
    if (!chunk) return;
    
    addDebugLog(`Flushing assistant buffer: "${chunk}"`);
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
    addDebugLog(`Queueing assistant delta: "${delta}"`);
    ensureCoachLine();
    assistantBufferRef.current += delta;
    if (rafRef.current == null) {
      rafRef.current = window.requestAnimationFrame(flushAssistantBuffer);
    }
  }

  function finishAssistantTurn() {
    addDebugLog("Finishing assistant turn");
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flushAssistantBuffer();
  }

  // --------- Speaking state helpers ---------
  function markAssistantSpeaking() {
    addDebugLog("Assistant is speaking");
    setAssistantSpeaking(true);
    if (speakDebounceRef.current) clearTimeout(speakDebounceRef.current);
    speakDebounceRef.current = window.setTimeout(() => {
      addDebugLog("Assistant stopped speaking (timeout)");
      setAssistantSpeaking(false);
      speakDebounceRef.current = null;
    }, 2000);
  }

  function startTurnWatchdog() {
    if (turnWatchdogRef.current) clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = window.setTimeout(() => {
      addDebugLog("Turn watchdog timeout");
      setAssistantSpeaking(false);
      finishAssistantTurn();
      turnWatchdogRef.current = null;
    }, 30000);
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
    addDebugLog(`Sending: ${event.type}`);
    const dc = dcRef.current;
    if (dc && dc.readyState === "open" && dcOpenRef.current) {
      dc.send(s);
    } else {
      addDebugLog("Queueing message (DC not ready)");
      outboundQueueRef.current.push(s);
    }
  }

  function bindDataChannel(dc: RTCDataChannel) {
    addDebugLog(`Binding data channel: ${dc.label}`);
    if (dcRef.current && dcRef.current !== dc) {
      try { dcRef.current.close(); } catch {}
    }
    dcRef.current = dc;
    dcOpenRef.current = dc.readyState === "open";

    dc.onopen = () => {
      addDebugLog("Data channel opened");
      dcOpenRef.current = true;
      // Send queued messages
      const queue = [...outboundQueueRef.current];
      outboundQueueRef.current = [];
      for (const m of queue) {
        try {
          dc.send(m);
          addDebugLog("Sent queued message");
        } catch (e) {
          addDebugLog(`Failed to send queued message: ${e}`);
        }
      }
    };

    dc.onerror = (err) => {
      addDebugLog(`DataChannel error: ${err}`);
    };

    dc.onclose = () => {
      addDebugLog("Data channel closed");
      dcOpenRef.current = false;
    };

    dc.onmessage = async (ev) => {
      let raw: string;
      if (typeof ev.data === "string") {
        raw = ev.data;
      } else if (ev.data instanceof Blob) {
        raw = await ev.data.text();
      } else {
        addDebugLog("Unknown message format");
        return;
      }

      let msg: any;
      try { 
        msg = JSON.parse(raw); 
      } catch {
        addDebugLog(`Raw text received: "${raw}"`);
        queueAssistantDelta(raw);
        return;
      }

      const eventType = String(msg.type || "unknown");
      addDebugLog(`Received event: ${eventType}`);

      // Log the full message for debugging
      if (eventType.includes("response") || eventType.includes("delta")) {
        addDebugLog(`Full message: ${JSON.stringify(msg, null, 2)}`);
      }

      // Handle different event types more comprehensively
      if (eventType === "response.output_text.delta" || 
          eventType === "response.text.delta" ||
          eventType === "response.delta") {
        const delta = extractAssistantDelta(msg);
        addDebugLog(`Extracted delta: "${delta}"`);
        if (delta) {
          queueAssistantDelta(delta);
          markAssistantSpeaking();
        }
        return;
      }

      // Handle content deltas
      if (eventType === "response.content_part.delta") {
        const delta = extractAssistantDelta(msg);
        addDebugLog(`Content part delta: "${delta}"`);
        if (delta) {
          queueAssistantDelta(delta);
          markAssistantSpeaking();
        }
        return;
      }

      // Handle audio deltas
      if (eventType.includes("audio.delta") || 
          eventType.includes("speech.delta")) {
        markAssistantSpeaking();
        return;
      }

      // Handle completion - now handle response.output_item.done
      if (eventType === "response.done" || 
          eventType === "response.completed" ||
          eventType === "response.output_text.done" ||
          eventType === "response.output_item.done") {
        addDebugLog("Response completed");
        const finalText = extractAssistantFinal(msg);
        if (finalText) {
          addDebugLog(`Final text: "${finalText}"`);
          queueAssistantDelta(finalText);
        }
        setAssistantSpeaking(false);
        clearTurnTimers();
        finishAssistantTurn();
        return;
      }

      // Handle errors
      if (eventType === "error") {
        addDebugLog(`API Error: ${JSON.stringify(msg.error)}`);
      }

      // Handle session updates
      if (eventType === "session.updated") {
        addDebugLog("Session updated");
        return;
      }

      // Log unhandled events
      addDebugLog(`Unhandled event: ${eventType}`);
    };
  }

  // --------- Connect / Disconnect ---------
  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    addDebugLog("Starting connection...");

    try {
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) {
        const errorText = await tokenRes.text();
        throw new Error(`Token request failed: ${errorText}`);
      }
      
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      addDebugLog("Got token, creating peer connection...");

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
      });
      pcRef.current = pc;

      pc.onconnectionstatechange = () => {
        addDebugLog(`Connection state: ${pc.connectionState}`);
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          disconnect();
        }
      };

      // Receive-only audio
      pc.addTransceiver("audio", { direction: "recvonly" });

      // Handle remote audio
      pc.ontrack = (e) => {
        addDebugLog("Received remote audio track");
        const el = remoteAudioRef.current!;
        el.srcObject = e.streams[0];
        el.play().catch((err) => addDebugLog(`Audio play failed: ${err}`));
      };

      // Handle data channels
      pc.ondatachannel = (ev) => {
        addDebugLog(`Received data channel: ${ev.channel.label}`);
        bindDataChannel(ev.channel);
      };
      
      const dc = pc.createDataChannel("oai-events");
      bindDataChannel(dc);

      // Create offer
      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);
      addDebugLog("Created offer, waiting for ICE...");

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

      addDebugLog("ICE gathering complete, sending to OpenAI...");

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
      addDebugLog("Connected successfully!");
      
      // Add welcome message
      queueAssistantDelta("Hi! I'm your mindfulness coach. Tap 'Speak' to share your thoughts, then 'Stop' to send your message.");
      finishAssistantTurn();

    } catch (e: any) {
      const errorMsg = e?.message || "Failed to connect";
      addDebugLog(`Connection failed: ${errorMsg}`);
      await disconnect();
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    addDebugLog("Disconnecting...");
    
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
    addDebugLog("Disconnected");
  }

  // --------- Recording ---------
  async function startRecording() {
    try {
      addDebugLog("Starting recording...");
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
          addDebugLog("Processing recording...");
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
          addDebugLog(`Transcribed: "${userText}"`);

          appendYou(userText || "[No speech detected]");

          if (userText) {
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
          addDebugLog(`Recording processing error: ${err.message}`);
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
      addDebugLog("Recording started");
    } catch (err: any) {
      addDebugLog(`Failed to start recording: ${err.message}`);
    }
  }

  function stopRecording() {
    if (!mediaRecorderRef.current) return;
    addDebugLog("Stopping recording...");
    if (mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
    setRecording(false);
  }

  function toggleRecording() {
    if (!connected) return;
    recording ? stopRecording() : startRecording();
  }

  function clearLogs() {
    setLogs([]);
    setDebugLogs([]);
  }

  function formatTime(date: Date) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // ---------- UI ----------
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex items-center justify-center p-6">
      <div className="w-full max-w-6xl">
        <div className="text-center mb-6">
          <h1 className="text-3xl md:text-4xl font-bold mb-2 bg-gradient-to-r from-emerald-400 to-cyan-400 bg-clip-text text-transparent">
            AI Mindfulness Coach (Debug Mode)
          </h1>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap gap-3 mb-6 items-center justify-center">
          {!connected ? (
            <button
              onClick={connect}
              disabled={connecting}
              className="px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 disabled:bg-emerald-500/50 text-black font-semibold"
            >
              {connecting ? "Connecting..." : "🎙️ Connect"}
            </button>
          ) : (
            <>
              <button onClick={disconnect} className="px-4 py-2 rounded-2xl bg-rose-500 hover:bg-rose-600 text-white">
                📞 Disconnect
              </button>
              <button
                onClick={toggleRecording}
                disabled={assistantSpeaking}
                className={`px-6 py-3 rounded-2xl font-semibold ${
                  recording
                    ? "bg-amber-500 text-black animate-pulse"
                    : assistantSpeaking
                    ? "bg-neutral-700 text-neutral-400 cursor-not-allowed"
                    : "bg-blue-600 text-white"
                }`}
              >
                {recording ? "🛑 Stop" : assistantSpeaking ? "🎧 Coach Speaking..." : "🎙️ Speak"}
              </button>
              {logs.length > 0 && (
                <button onClick={clearLogs} className="px-4 py-2 rounded-2xl bg-neutral-700 text-neutral-300">
                  🗑️ Clear
                </button>
              )}
            </>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Conversation Log */}
          <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 backdrop-blur-sm">
            <div className="p-4 border-b border-neutral-800">
              <h2 className="font-semibold text-lg">Conversation</h2>
            </div>
            <div className="p-4 space-y-4 max-h-[50vh] overflow-y-auto">
              {logs.length === 0 && (
                <p className="text-neutral-500 text-center py-8">
                  {connected ? "Ready to chat!" : "Connect to begin"}
                </p>
              )}
              {logs.map((log, i) => (
                <div key={i} className={`flex flex-col space-y-2 ${log.who === "you" ? "items-end" : "items-start"}`}>
                  <div className={`max-w-[80%] px-4 py-3 rounded-2xl ${
                    log.who === "you" ? "bg-emerald-600 text-white" : "bg-neutral-800 text-cyan-200"
                  }`}>
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-semibold text-sm">
                        {log.who === "you" ? "You" : "🧘 Coach"}
                      </span>
                      <span className="text-xs opacity-70">{formatTime(log.timestamp)}</span>
                    </div>
                    <p className="leading-relaxed">{log.text || <span className="italic opacity-70">...</span>}</p>
                  </div>
                </div>
              ))}
              <div ref={logEndRef} />
            </div>
          </div>

          {/* Debug Log */}
          <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 backdrop-blur-sm">
            <div className="p-4 border-b border-neutral-800">
              <h2 className="font-semibold text-lg">Debug Log</h2>
            </div>
            <div className="p-4 max-h-[50vh] overflow-y-auto">
              {debugLogs.length === 0 && (
                <p className="text-neutral-500">Debug messages will appear here...</p>
              )}
              {debugLogs.map((log, i) => (
                <div key={i} className="text-xs text-neutral-400 font-mono mb-1">
                  {log}
                </div>
              ))}
            </div>
          </div>
        </div>

        <audio ref={remoteAudioRef} autoPlay playsInline />
      </div>
    </div>
  );
}
