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

  // Speaking state timers - Fixed type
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
    } else if (finalText.includes("Take your time")) {
      // This phrase appears in all prompts, so we can use it to detect when a prompt is delivered
      console.log(`Prompt ${currentPromptNumberRef.current} delivered`);
    }
    
    // Check for 15th prompt specifically
    if (currentPromptNumberRef.current === 15 && finalText.includes("slowly open your eyes")) {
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
    // This function sends a hidden message to help the AI understand which prompt to deliver next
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
    // Implementation continues...
  }

  // ... rest of your WebRTC and recording implementation
  
  // Additional helper to detect and prevent repetitions
  function detectRepetition(newText: string): boolean {
    // Check last 3 coach messages for repetition
    const recentCoachLogs = logs
      .filter(log => log.who === "coach")
      .slice(-3)
      .map(log => log.text.toLowerCase());
    
    const newTextLower = newText.toLowerCase();
    
    // Check if this exact text was recently said
    for (const recent of recentCoachLogs) {
      if (recent.includes(newTextLower) || newTextLower.includes(recent)) {
        console.warn("Detected potential repetition, may need to reset context");
        return true;
      }
    }
    
    return false;
  }

  // When processing assistant messages, check for repetition
  function processAssistantMessage(text: string) {
    if (detectRepetition(text)) {
      console.warn("Repetition detected - sending stronger context hint");
      sendContextHint(currentPromptNumberRef.current);
      return; // Don't log the repeated message
    }
    
    // Normal processing
    checkForSessionCompletion(text);
    // ... rest of your message processing
  }

  // ... rest of your component implementation
}
