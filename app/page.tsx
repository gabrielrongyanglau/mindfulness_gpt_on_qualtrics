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
  const [spacePressed, setSpacePressed] = useState(false);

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
  const speakDebounceRef = useRef<NodeJS.Timeout | null>(null);
  const turnWatchdogRef = useRef<NodeJS.Timeout | null>(null);

  // Streaming text plumbing
  const assistantBufferRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);

  // Session tracking
  const sessionStartTimeRef = useRef<Date | null>(null);
  const waitingForFinalResponseRef = useRef(false);
  const sessionDataDownloadedRef = useRef(false);
  
  // CRITICAL: Track current prompt number explicitly
  const currentPromptNumberRef = useRef(0);
  const sessionStartedRef = useRef(false);

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // --------- Spacebar handling ---------
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && connected && !recording) {
        e.preventDefault();
        setSpacePressed(true);
        startRecording();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && recording) {
        e.preventDefault();
        setSpacePressed(false);
        stopRecording();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [connected, recording, assistantSpeaking]);

  // --------- Session completion detection and download ---------
  function downloadSessionData() {
    if (sessionDataDownloadedRef.current) {
      console.log("Session data already downloaded, skipping");
      return;
    }
    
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

    sessionDataDownloadedRef.current = true;
    console.log(`Session data downloaded as ${filename}`);
  }

  function checkForSessionCompletion(finalText: string) {
    if (sessionComplete) return;
    
    // Track which prompt we're on by detecting key phrases
    if (!sessionStartedRef.current && finalText.includes("focused breathing exercise")) {
      sessionStartedRef.current = true;
      currentPromptNumberRef.current = 1;
      console.log("Session started - Prompt 1");
    }
    
    // Check for 15th prompt specifically
    if (finalText.includes("slowly open your eyes")) {
      waitingForFinalResponseRef.current = true;
      console.log("Detected 15th (final) prompt - waiting for user response");
      return;
    }

    // Check for session completion signal
    if (waitingForFinalResponseRef.current && 
        (finalText.includes("SESSION_COMPLETE") || 
         finalText.includes("Your mindfulness practice is now complete"))) {
      console.log("Session completion signal detected");
      setSessionComplete(true);
      waitingForFinalResponseRef.current = false;
      
      setTimeout(() => {
        downloadSessionData();
        console.log("Session completed - downloading data");
      }, 500);
    }
  }

  function handleUserResponse(userText: string) {
    if (!sessionStartedRef.current) return;
    
    // Increment prompt number after each user response
    if (userText.trim() && currentPromptNumberRef.current > 0) {
      currentPromptNumberRef.current++;
      console.log(`User responded to prompt ${currentPromptNumberRef.current - 1}, moving to prompt ${currentPromptNumberRef.current}`);
      
      // Send context hint to AI about which prompt is next
      if (currentPromptNumberRef.current <= 15) {
        sendContextHint(currentPromptNumberRef.current);
      }
    }
    
    // Check if this was the final response
    if (waitingForFinalResponseRef.current && currentPromptNumberRef.current > 15) {
      console.log("User provided final response - waiting for coach's final acknowledgment");
    }
  }

  // Send a context hint to help AI track position
  function sendContextHint(promptNumber: number) {
    if (!dcOpenRef.current || !dcRef.current) return;
    
    const hint = {
      type: "response.create",
      response: {
        modalities: ["text"],
        instructions: `[SYSTEM: You are now at Response ${promptNumber} of 15. Continue with the ${getOrdinal(promptNumber)} Response and Prompt as specified in your instructions. Do not repeat previous responses.]`
      }
    };
    
    try {
      dcRef.current.send(JSON.stringify(hint));
      console.log(`Sent context hint for prompt ${promptNumber}`);
    } catch (e) {
      console.error("Failed to send context hint:", e);
    }
  }

  function getOrdinal(n: number): string {
    const ordinals = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", 
                      "Eighth", "Ninth", "Tenth", "Eleventh", "Twelfth", "Thirteenth", 
                      "Fourteenth", "Fifteenth"];
    return ordinals[n - 1] || `${n}th`;
  }

  // --------- Logging helpers ---------
  function appendYou(text: string) {
    setLogs((L) => [...L, { who: "you", text, timestamp: new Date() }]);
    handleUserResponse(text);
  }

  function ensureCoachLine() {
    setLogs((prevLogs) => {
      const lastLog = prevLogs[prevLogs.length - 1];
      if (lastLog?.who === "coach") {
        return prevLogs;
      }
      return [...prevLogs, { who: "coach", text: "", timestamp: new Date() }];
    });
  }

  function appendCoach(text: string) {
    setLogs((prevLogs) => {
      const updatedLogs = [...prevLogs];
      const lastLog = updatedLogs[updatedLogs.length - 1];
      if (lastLog?.who === "coach") {
        lastLog.text = text;
      } else {
        updatedLogs.push({ who: "coach", text, timestamp: new Date() });
      }
      return updatedLogs;
    });
    checkForSessionCompletion(text);
  }

  // --------- Connection management ---------
  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    
    try {
      sessionStartTimeRef.current = new Date();
      
      // Get ephemeral token
      const tokenResponse = await fetch("/api/realtime-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      });
      
      if (!tokenResponse.ok) {
        throw new Error(`Failed to get token: ${tokenResponse.status}`);
      }
      
      const { client_secret } = await tokenResponse.json();
      
      // Setup WebRTC
      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
      });
      pcRef.current = pc;

      // Setup audio element
      const audioEl = document.createElement("audio");
      audioEl.autoplay = true;
      remoteAudioRef.current = audioEl;
      
      pc.ontrack = (e) => {
        audioEl.srcObject = e.streams[0];
      };

      // Add local audio track (silent)
      const ms = await navigator.mediaDevices.getUserMedia({ audio: true });
      pc.addTrack(ms.getTracks()[0], ms);

      // Setup data channel
      const dc = pc.createDataChannel("oai-events", { ordered: true });
      dcRef.current = dc;
      
      dc.onopen = () => {
        console.log("Data channel opened");
        dcOpenRef.current = true;
        setConnected(true);
        setConnecting(false);
        
        // Process any queued messages
        while (outboundQueueRef.current.length > 0) {
          const msg = outboundQueueRef.current.shift();
          if (msg) dc.send(msg);
        }
      };
      
      dc.onclose = () => {
        console.log("Data channel closed");
        dcOpenRef.current = false;
        setConnected(false);
      };
      
      dc.onerror = (e) => {
        console.error("Data channel error:", e);
      };
      
      dc.onmessage = handleRealtimeMessage;

      // Create and set offer
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      // Connect to OpenAI Realtime
      const sdpResponse = await fetch(
        "https://api.openai.com/v1/realtime/sessions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${client_secret}`,
            "Content-Type": "application/sdp"
          },
          body: offer.sdp
        }
      );

      if (!sdpResponse.ok) {
        throw new Error(`SDP exchange failed: ${sdpResponse.status}`);
      }

      const answer = {
        type: "answer" as RTCSdpType,
        sdp: await sdpResponse.text()
      };
      await pc.setRemoteDescription(answer);

    } catch (err) {
      console.error("Connection failed:", err);
      setConnecting(false);
      setConnected(false);
    }
  }

  function disconnect() {
    if (mediaRecorderRef.current?.state !== "inactive") {
      mediaRecorderRef.current?.stop();
    }
    
    if (dcRef.current) {
      dcRef.current.close();
      dcRef.current = null;
    }
    
    if (pcRef.current) {
      pcRef.current.close();
      pcRef.current = null;
    }
    
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
      remoteAudioRef.current = null;
    }
    
    dcOpenRef.current = false;
    setConnected(false);
    setRecording(false);
    setAssistantSpeaking(false);
    
    // Download session data if not already done
    if (!sessionDataDownloadedRef.current && logs.length > 0) {
      downloadSessionData();
    }
  }

  // --------- Recording management ---------
  async function startRecording() {
    if (!connected || recording) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          sampleRate: 16000
        } 
      });

      const recorder = new MediaRecorder(stream, {
        mimeType: "audio/webm;codecs=opus"
      });

      chunksRef.current = [];
      
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) {
          chunksRef.current.push(e.data);
        }
      };

      recorder.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
        await transcribeAndSend(blob);
        chunksRef.current = [];
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      
      console.log("Recording started");
    } catch (err) {
      console.error("Failed to start recording:", err);
    }
  }

  function stopRecording() {
    if (!recording || !mediaRecorderRef.current) return;
    
    if (mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream.getTracks().forEach(t => t.stop());
    }
    
    setRecording(false);
    console.log("Recording stopped");
  }

  async function transcribeAndSend(blob: Blob) {
    try {
      const formData = new FormData();
      formData.append("audio", blob, "audio.webm");

      const response = await fetch("/api/transcribe", {
        method: "POST",
        body: formData
      });

      if (!response.ok) {
        throw new Error(`Transcription failed: ${response.status}`);
      }

      const { text } = await response.json();
      
      if (text && text.trim()) {
        appendYou(text);
        sendUserMessage(text);
      }
    } catch (err) {
      console.error("Transcription error:", err);
    }
  }

  function sendUserMessage(text: string) {
    if (!dcOpenRef.current || !dcRef.current) {
      console.warn("Data channel not open, queuing message");
      outboundQueueRef.current.push(JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text }]
        }
      }));
      return;
    }

    try {
      dcRef.current.send(JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text }]
        }
      }));
      
      dcRef.current.send(JSON.stringify({
        type: "response.create"
      }));
    } catch (err) {
      console.error("Failed to send message:", err);
    }
  }

  // --------- Message handling ---------
  function handleRealtimeMessage(e: MessageEvent) {
    try {
      const msg = JSON.parse(e.data);
      
      switch (msg.type) {
        case "response.audio_transcript.delta":
          if (msg.delta) {
            assistantBufferRef.current += msg.delta;
            if (!rafRef.current) {
              rafRef.current = requestAnimationFrame(() => {
                ensureCoachLine();
                appendCoach(assistantBufferRef.current);
                rafRef.current = null;
              });
            }
          }
          break;
          
        case "response.audio_transcript.done":
          if (assistantBufferRef.current) {
            ensureCoachLine();
            appendCoach(assistantBufferRef.current);
            checkForSessionCompletion(assistantBufferRef.current);
            assistantBufferRef.current = "";
          }
          break;
          
        case "response.audio.delta":
          setAssistantSpeaking(true);
          if (speakDebounceRef.current) {
            clearTimeout(speakDebounceRef.current);
          }
          speakDebounceRef.current = setTimeout(() => {
            setAssistantSpeaking(false);
          }, 500);
          break;
          
        case "response.audio.done":
          setTimeout(() => setAssistantSpeaking(false), 500);
          break;
          
        case "error":
          console.error("Realtime error:", msg.error);
          break;
      }
    } catch (err) {
      console.error("Failed to handle message:", err);
    }
  }

  // --------- Cleanup ---------
  useEffect(() => {
    return () => {
      disconnect();
    };
  }, []);

  // --------- UI ---------
  return (
    <div className="min-h-screen bg-gradient-to-b from-blue-50 to-white p-4">
      <div className="max-w-4xl mx-auto">
        <div className="bg-white rounded-lg shadow-lg p-6 mb-6">
          <h1 className="text-3xl font-bold text-gray-800 mb-2">
            Mindfulness Breathing Exercise
          </h1>
          <p className="text-gray-600">
            A 15-minute guided breathing practice
          </p>
        </div>

        {!connected ? (
          <div className="bg-white rounded-lg shadow-lg p-8 text-center">
            <h2 className="text-xl font-semibold mb-4">Welcome</h2>
            <p className="text-gray-600 mb-6">
              When you're ready to begin your mindfulness practice, click Connect and say "let's go".
            </p>
            <button
              onClick={connect}
              disabled={connecting}
              className="px-6 py-3 bg-blue-500 text-white rounded-lg hover:bg-blue-600 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors"
            >
              {connecting ? "Connecting..." : "Connect"}
            </button>
          </div>
        ) : (
          <>
            <div className="bg-white rounded-lg shadow-lg p-4 mb-4">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center space-x-4">
                  <div className={`w-3 h-3 rounded-full ${connected ? "bg-green-500" : "bg-red-500"}`} />
                  <span className="text-sm font-medium">
                    {connected ? "Connected" : "Disconnected"}
                  </span>
                  {assistantSpeaking && (
                    <span className="text-sm text-blue-500">Coach is speaking...</span>
                  )}
                  {recording && (
                    <span className="text-sm text-red-500">Recording...</span>
                  )}
                </div>
                <button
                  onClick={disconnect}
                  className="px-4 py-2 bg-red-500 text-white rounded hover:bg-red-600 transition-colors"
                >
                  Disconnect
                </button>
              </div>

              <div className="text-center p-4 bg-gray-50 rounded-lg">
                {!sessionComplete ? (
                  <>
                    <p className="text-lg font-medium mb-2">
                      Hold SPACE to speak
                    </p>
                    <div 
                      className={`inline-block px-6 py-3 rounded-lg transition-all ${
                        spacePressed 
                          ? "bg-red-500 text-white scale-110" 
                          : "bg-gray-200 text-gray-600"
                      }`}
                    >
                      {spacePressed ? "🎤 Recording..." : "Press and hold SPACE"}
                    </div>
                    {sessionStartedRef.current && (
                      <p className="text-sm text-gray-500 mt-2">
                        Progress: Step {Math.min(currentPromptNumberRef.current, 15)} of 15
                      </p>
                    )}
                  </>
                ) : (
                  <div className="text-green-600">
                    <p className="text-lg font-medium">Session Complete</p>
                    <p className="text-sm mt-2">Your practice data has been downloaded</p>
                  </div>
                )}
              </div>
            </div>

            <div className="bg-white rounded-lg shadow-lg p-4">
              <h3 className="text-lg font-semibold mb-3">Conversation</h3>
              <div className="h-96 overflow-y-auto border border-gray-200 rounded p-4">
                {logs.map((log, i) => (
                  <div
                    key={i}
                    className={`mb-3 ${
                      log.who === "you" ? "text-right" : "text-left"
                    }`}
                  >
                    <div
                      className={`inline-block px-4 py-2 rounded-lg max-w-[80%] ${
                        log.who === "you"
                          ? "bg-blue-500 text-white"
                          : "bg-gray-200 text-gray-800"
                      }`}
                    >
                      <div className="text-xs opacity-70 mb-1">
                        {log.who === "you" ? "You" : "Coach"}
                      </div>
                      <div>{log.text}</div>
                    </div>
                  </div>
                ))}
                <div ref={logEndRef} />
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
