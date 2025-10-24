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
  const sessionDataDownloadedRef = useRef(false); // Prevent duplicate downloads

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // --------- Spacebar handling ---------
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Only handle spacebar if connected and not already recording
      if (e.code === 'Space' && connected && !recording) {
        e.preventDefault(); // Prevent page scroll
        setSpacePressed(true);
        startRecording();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      // Only handle spacebar if currently recording
      if (e.code === 'Space' && recording) {
        e.preventDefault(); // Prevent page scroll
        setSpacePressed(false);
        stopRecording();
      }
    };

    // Add event listeners
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);

    // Cleanup
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [connected, recording, assistantSpeaking]);

  // --------- Session completion detection and download ---------
  function downloadSessionData() {
    // Prevent duplicate downloads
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

    sessionDataDownloadedRef.current = true; // Mark as downloaded
    console.log(`Session data downloaded as ${filename}`);
  }

  function checkForSessionCompletion(finalText: string) {
    // Don't process if session already complete
    if (sessionComplete) return;
    
    // Check if coach sent the final closing message (Fifteenth Response)
    if (finalText.includes("slowly open your eyes") && !waitingForFinalResponseRef.current) {
      waitingForFinalResponseRef.current = true;
      console.log("Detected final prompt - waiting for user response");
      return; // Don't do anything else yet
    }

    // Check for session completion signal - this should come AFTER the user's final response
    if (waitingForFinalResponseRef.current && 
        (finalText.includes("SESSION_COMPLETE") || 
         finalText.includes("Your mindfulness practice is now complete"))) {
      console.log("Session completion signal detected");
      setSessionComplete(true);
      waitingForFinalResponseRef.current = false;
      
      // Small delay to ensure the final coach message is in logs
      setTimeout(() => {
        downloadSessionData();
        console.log("Session completed - downloading data");
      }, 500);
    }
  }

  function handleUserResponse(userText: string) {
    // Just log that we received the final response, don't download yet
    if (waitingForFinalResponseRef.current && userText.trim()) {
      console.log("User provided final response - waiting for coach's final acknowledgment");
      // Don't download here - wait for coach's SESSION_COMPLETE signal
    }
  }

  // --------- Logging helpers ---------
  function appendYou(text: string) {
    setLogs((L) => [...L, { who: "you", text, timestamp: new Date() }]);
    handleUserResponse(text); // Track user responses for session completion
  }

  function ensureCoachLine() {
    // ... rest of the original ensureCoachLine function
  }

  // ... rest of your original code (I'll include the key parts that interact with session completion)

  // In your message handling, make sure to call checkForSessionCompletion
  // when processing assistant messages. The exact location depends on your 
  // WebRTC data channel message handling code.
