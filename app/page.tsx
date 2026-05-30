"use client";
import React, { useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string; timestamp: Date };

// Detect session completion via explicit token only
const END_TOKEN = /\bSESSION_COMPLETE\b/i;
function textHasEndToken(t?: string | null) {
  return typeof t === "string" && END_TOKEN.test(t);
}

export default function RealtimeMindfulness() {
  // ----- UI / session state -----
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);
  const [sessionComplete, setSessionComplete] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [savingSession, setSavingSession] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ success?: boolean; message?: string } | null>(null);

  // ----- Refs (webrtc, data channel, audio, etc.) -----
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const dcRef = useRef<RTCDataChannel | null>(null);
  const dcOpenRef = useRef(false);
  const outboundQueueRef = useRef<string[]>([]);

  // Local recording
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  // Timers
  const speakDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turnWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Streaming text plumbing
  const assistantBufferRef = useRef<string>("");
  const assistantTurnTextRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);

  // Session tracking
  const sessionStartTimeRef = useRef<Date | null>(null);
  const waitingForFinalResponseRef = useRef(false);

  // Overwrite behavior: stable session id (blob key) + debounce
  const sessionIdRef = useRef<string | null>(null);
  const lastSaveAtRef = useRef<number>(0); // debounce multiple triggers close together

  // Robust stop handling
  const stoppingRef = useRef(false); // true while stopping MediaRecorder
  const stopResolveRef = useRef<null | (() => void)>(null); // resolves when onstop cleanup finishes

  // Fallback retry timer
  const endRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Mirror logs into a ref (so we can snapshot synchronously)
  const logsRef = useRef<Log[]>([]);
  useEffect(() => {
    logsRef.current = logs;
  }, [logs]);

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // --------- Spacebar handling (guard auto-repeat) ---------
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (e.repeat) return; // ignore key auto-repeat
      if (connected && !recording && !assistantSpeaking && !stoppingRef.current) {
        e.preventDefault();
        setSpacePressed(true);
        startRecording();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space") return;
      if (!spacePressed) return;
      e.preventDefault();
      setSpacePressed(false);
      void stopRecording(); // do not await directly in event handler
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [connected, recording, assistantSpeaking, spacePressed]);

  // --------- Transcript snapshot (merge pending assistant buffer) -----------
  function getTranscriptSnapshot(): Log[] {
    const merged: Log[] = logsRef.current.map((l) => ({ ...l }));
    const pending = assistantBufferRef.current;
    if (pending && pending.length) {
      if (!merged.length || merged[merged.length - 1].who !== "coach") {
        merged.push({ who: "coach", text: pending, timestamp: new Date() });
      } else {
        merged[merged.length - 1] = {
          ...merged[merged.length - 1],
          text: merged[merged.length - 1].text + pending,
        };
      }
    }
    return merged;
  }

  // --------- Beacon fallback -----------
  function beaconSave(payload: any) {
    try {
      const ok = navigator.sendBeacon(
        "/api/save-session?beacon=1",
        new Blob([JSON.stringify(payload)], { type: "application/json" })
      );
      console.log("[autosave] beacon sent:", ok);
    } catch (e) {
      console.warn("[autosave] beacon failed:", e);
    }
  }

  // --------- Save to cloud & email (OVERWRITE same file if called twice) ---------
  async function saveSessionToCloud(): Promise<boolean> {
    const mergedLogs = getTranscriptSnapshot();
    if (mergedLogs.length === 0) {
      console.warn("[saveSessionToCloud] Snapshot empty at save time.");
      // we still save metadata, but you can early-return if preferred
    }

    // simple debounce to avoid thrash
    const now = Date.now();
    if (now - lastSaveAtRef.current < 1200) return false;
    lastSaveAtRef.current = now;

    setSavingSession(true);
    setSaveStatus(null);

    // stable per-session pathname to overwrite if re-saved
    const sessionKey = sessionIdRef.current ?? crypto.randomUUID();
    sessionIdRef.current = sessionKey; // ensure it's set
    const pathname = `sessions/${sessionKey}.json`;

    const sessionData = {
      sessionInfo: {
        startTime: sessionStartTimeRef.current?.toISOString(),
        endTime: new Date().toISOString(),
        duration: sessionStartTimeRef.current
          ? Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 1000)
          : null,
        totalMessages: mergedLogs.length,
      },
      conversation: mergedLogs.map((log, idx) => ({
        index: idx,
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
      blobPathname: pathname, // <-- tell server the key to overwrite
    };

    try {
      console.log("[saveSessionToCloud] POST /api/save-session", {
        pathname,
        bytes: JSON.stringify(sessionData).length,
      });

      const response = await fetch("/api/save-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sessionData),
        keepalive: true, // ensure request completes during teardown
      });

      const text = await response.text();
      let result: any = {};
      try {
        result = JSON.parse(text);
      } catch {
        // keep raw text
      }

      console.log("[saveSessionToCloud] status", response.status, "body:", result || text);

      if (!response.ok || !result?.success) {
        throw new Error(result?.error || text || `HTTP ${response.status}`);
      }

      setSaveStatus({
        success: true,
        message: `Saved. ${result.blobPath ? "Blob ok." : ""} ${
          result.emailed?.length ? "Email sent." : ""
        } ${result.overwritten ? "(overwrote)" : ""}`.trim(),
      });

      // we included the pending buffer in the snapshot, safe to clear it
      assistantBufferRef.current = "";
      return true;
    } catch (error: any) {
      console.error("[saveSessionToCloud] FAILED:", error);
      setSaveStatus({ success: false, message: `Save failed: ${error?.message || String(error)}` });
      return false;
    } finally {
      setSavingSession(false);
    }
  }

  async function saveSessionToCloudWithRetry() {
    const ok = await saveSessionToCloud();
    if (ok) return;

    console.warn("[autosave] first attempt failed, retrying in 1s");
    setTimeout(async () => {
      const ok2 = await saveSessionToCloud();
      if (!ok2) {
        // final fallback: beacon (no response, best-effort)
        console.warn("[autosave] second attempt failed, sending beacon");
        const sessionKey = sessionIdRef.current ?? crypto.randomUUID();
        const pathname = `sessions/${sessionKey}.json`;
        const mergedLogs = getTranscriptSnapshot();
        beaconSave({
          sessionInfo: {
            startTime: sessionStartTimeRef.current?.toISOString(),
            endTime: new Date().toISOString(),
            duration: sessionStartTimeRef.current
              ? Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 1000)
              : null,
            totalMessages: mergedLogs.length,
          },
          conversation: mergedLogs.map((log, idx) => ({
            index: idx,
            speaker: log.who === "you" ? "participant" : "coach",
            message: log.text,
            timestamp: log.timestamp.toISOString(),
          })),
          metadata: { exportedAt: new Date().toISOString(), sessionType: "mindfulness_coaching", version: "1.0" },
          blobPathname: pathname,
        });
      }
    }, 1000);
  }

  function triggerSaveOnceWithRetry() {
    if (!sessionComplete) setSessionComplete(true);
    waitingForFinalResponseRef.current = false;

    // allow final buffer to flush
    setTimeout(() => {
      void saveSessionToCloudWithRetry();
    }, 75);

    // optional one-time delayed retry
    if (!endRetryRef.current) {
      endRetryRef.current = setTimeout(() => {
        endRetryRef.current = null;
        void saveSessionToCloud();
      }, 2000);
    }
  }

  // --------- Manual Save button ----------
  function handleManualSaveClick() {
    void saveSessionToCloudWithRetry();
  }

  // Optional: Keep local download as backup (now also uses snapshot)
  function downloadSessionDataLocally() {
    const mergedLogs = getTranscriptSnapshot();
    if (mergedLogs.length === 0) return;

    const sessionData = {
      sessionInfo: {
        startTime: sessionStartTimeRef.current?.toISOString(),
        endTime: new Date().toISOString(),
        duration: sessionStartTimeRef.current
          ? Math.round((Date.now() - sessionStartTimeRef.current.getTime()) / 1000)
          : null,
        totalMessages: mergedLogs.length,
      },
      conversation: mergedLogs.map((log, idx) => ({
        index: idx,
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

    console.log(`Session data downloaded locally as ${filename}`);
  }

  // --------- Session completion detection (deltas + final) ---------
  function checkForSessionCompletion(finalText: string) {
    const hit = textHasEndToken(finalText);
    console.log("[checkForSessionCompletion] hit:", hit, { finalText });
    if (!hit) return;
    triggerSaveOnceWithRetry();
    console.log("Detected SESSION_COMPLETE → saving to cloud (overwrite if exists)");
  }

  function handleUserResponse(userText: string) {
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
      if (L.length && L[L.length - 1].who === "coach") return L;
      return [...L, { who: "coach", text: "", timestamp: new Date() }];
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
    assistantTurnTextRef.current += delta;

    // Detect completion during streaming
    if (textHasEndToken(delta) || textHasEndToken(assistantBufferRef.current)) {
      triggerSaveOnceWithRetry();
    }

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
    assistantTurnTextRef.current = "";
  }

  // --------- Speaking state helpers ---------
  function markAssistantSpeaking() {
    setAssistantSpeaking(true);
    if (speakDebounceRef.current) clearTimeout(speakDebounceRef.current);
    speakDebounceRef.current = setTimeout(() => {
      setAssistantSpeaking(false);
      speakDebounceRef.current = null;
    }, 2000);
  }

  function startTurnWatchdog() {
    if (turnWatchdogRef.current) clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = setTimeout(() => {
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
    if (typeof msg?.delta === "string" && msg.delta.trim()) return msg.delta;
    if (typeof msg?.transcript === "string" && msg.transcript.trim()) return msg.transcript;
    if (msg?.delta && typeof msg.delta.text === "string" && msg.delta.text.trim()) return msg.delta.text;
    if (msg?.delta?.content && Array.isArray(msg.delta.content)) {
      for (const c of msg.delta.content) if (typeof c?.text === "string" && c.text.trim()) return c.text;
    }
    if (typeof msg?.text === "string" && msg.text.trim()) return msg.text;
    if (msg?.content && Array.isArray(msg.content)) {
      for (const c of msg.content) if (typeof c?.text === "string" && c.text.trim()) return c.text;
    }
    return null;
  }

  function extractAssistantFinal(msg: any): string | null {
    if (typeof msg?.transcript === "string" && msg.transcript.trim()) return msg.transcript.trim();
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

  function requestAssistantResponse() {
    sendRealtime({
      type: "response.create",
      response: { output_modalities: ["audio"] },
    });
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

    dc.onerror = (err) => console.error("DataChannel error:", err);
    dc.onclose = () => (dcOpenRef.current = false);

    dc.onmessage = async (ev) => {
      let raw: string;
      if (typeof ev.data === "string") raw = ev.data;
      else if (ev.data instanceof Blob) raw = await ev.data.text();
      else return;

      let msg: any;
      try {
        msg = JSON.parse(raw);
      } catch {
        queueAssistantDelta(raw);
        return;
      }

      const eventType = String(msg.type || "unknown");

      if (
        eventType === "response.output_text.delta" ||
        eventType === "response.output_audio_transcript.delta" ||
        eventType === "response.audio_transcript.delta" ||
        eventType === "response.text.delta" ||
        eventType === "response.delta" ||
        eventType === "response.content_part.delta"
      ) {
        const delta = extractAssistantDelta(msg);
        if (delta) {
          queueAssistantDelta(delta);
          markAssistantSpeaking();
        }
        return;
      }

      if (
        eventType.includes("audio.delta") ||
        eventType.includes("speech.delta") ||
        eventType === "response.output_audio.delta"
      ) {
        markAssistantSpeaking();
        return;
      }

      if (
        eventType === "response.done" ||
        eventType === "response.completed" ||
        eventType === "response.output_text.done" ||
        eventType === "response.output_audio_transcript.done" ||
        eventType === "response.audio_transcript.done" ||
        eventType === "response.output_item.done"
      ) {
        const finalText = extractAssistantFinal(msg);
        const currentTurnText = assistantTurnTextRef.current;
        if (finalText && !currentTurnText.includes(finalText)) {
          queueAssistantDelta(finalText);
        }
        checkForSessionCompletion(finalText || currentTurnText);
        setAssistantSpeaking(false);
        clearTurnTimers();
        finishAssistantTurn();
        return;
      }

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
      const tokenData = await tokenRes.json();
      const token: string =
        tokenData?.value ??
        tokenData?.client_secret?.value ??
        tokenData?.client_secret;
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
          el.play().catch((err) => console.warn("Audio play failed:", err));
        }
        e.track.onended = () => setAssistantSpeaking(false);
      };

      pc.ondatachannel = (ev) => bindDataChannel(ev.channel);
      const dc = pc.createDataChannel("oai-events");
      bindDataChannel(dc);

      const offer = await pc.createOffer({ offerToReceiveAudio: true });
      await pc.setLocalDescription(offer);

      await new Promise<void>((resolve) => {
        if (pc.iceGatheringState === "complete") return resolve();

        const timeout = setTimeout(() => {
          pc.removeEventListener("icegatheringstatechange", onIce);
          resolve();
        }, 1200);

        const onIce = () => {
          if (pc.iceGatheringState === "complete") {
            clearTimeout(timeout);
            pc.removeEventListener("icegatheringstatechange", onIce);
            resolve();
          }
        };

        pc.addEventListener("icegatheringstatechange", onIce);
      });

      const resp = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST",
        body: pc.localDescription?.sdp || "",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/sdp",
        },
      });

      if (!resp.ok) {
        const errorText = await resp.text();
        throw new Error(`Realtime connection failed: ${errorText}`);
      }

      const answer = await resp.text();
      await pc.setRemoteDescription({ type: "answer", sdp: answer });

      // new session id for this connection (stable for overwrites)
      sessionIdRef.current = crypto.randomUUID();

      setConnected(true);
      setSessionComplete(false);
      sessionStartTimeRef.current = new Date();

      ensureCoachLine();
      setAssistantSpeaking(true);
      startTurnWatchdog();
      requestAssistantResponse();
    } catch (e: any) {
      console.error("Connection error:", e);
      alert(e?.message || "Failed to connect");
      await disconnect();
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    // (No auto-save on disconnect by request)

    // stop local recorder safely
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        await stopRecording();
      }
    } catch {
      // ignore
    }

    setRecording(false);
    setAssistantSpeaking(false);
    clearTurnTimers();

    outboundQueueRef.current = [];
    dcOpenRef.current = false;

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

  // --------- Recording (hardened) ---------
  async function startRecording() {
    if (recording || stoppingRef.current) return;
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });

      chunksRef.current = [];
      const mr = new MediaRecorder(mic, { mimeType: "audio/webm;codecs=opus" });
      mediaRecorderRef.current = mr;

      // Promise that resolves when onstop finishes (optional)
      // eslint-disable-next-line @typescript-eslint/no-empty-function
      const stopPromise = new Promise<void>((resolve) => {
        stopResolveRef.current = resolve;
      });

      mr.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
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

            requestAssistantResponse();
          }
        } catch (err: any) {
          console.error("Recording processing error:", err);
          appendYou("[Recording processing failed]");
        } finally {
          try {
            const stream = mediaRecorderRef.current?.stream;
            if (stream) stream.getTracks().forEach((track) => track.stop());
          } catch (e) {
            console.error("Error stopping media tracks:", e);
          }
          mediaRecorderRef.current = null;
          stoppingRef.current = false;
          setRecording(false); // <- only here, after cleanup
          stopResolveRef.current?.();
          stopResolveRef.current = null;
        }
      };

      mr.start();
      setRecording(true);
      void stopPromise; // keep reference (optional)
    } catch (err: any) {
      console.error("Failed to start recording:", err);
      alert("Microphone access denied");
    }
  }

  async function stopRecording() {
    const mr = mediaRecorderRef.current;
    if (!mr) {
      setRecording(false);
      return;
    }
    if (stoppingRef.current) return;

    stoppingRef.current = true;

    if (mr.state === "inactive") {
      stoppingRef.current = false;
      setRecording(false);
      return;
    }

    try {
      mr.stop(); // onstop will do cleanup & setRecording(false)
    } catch (e) {
      console.warn("mr.stop() threw:", e);
      stoppingRef.current = false;
      setRecording(false);
      return;
    }

    // Wait for onstop to finish (or watchdog)
    await new Promise<void>((resolve) => {
      if (stopResolveRef.current) {
        const watchdog = setTimeout(() => {
          console.warn("onstop watchdog fired; forcing cleanup");
          stoppingRef.current = false;
          setRecording(false);
          resolve();
        }, 5000);
        const prev = stopResolveRef.current;
        stopResolveRef.current = () => {
          clearTimeout(watchdog);
          prev?.();
          resolve();
        };
      } else {
        resolve();
      }
    });
  }

  function toggleRecording() {
    if (!connected || assistantSpeaking) return;
    if (stoppingRef.current) return;
    recording ? void stopRecording() : void startRecording();
  }

  function formatTime(date: Date) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  // --------- UI ---------
  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col p-6">
      <div className="text-center mb-6">
        <h1 className="text-3xl md:text-4xl font-bold mb-2 bg-gradient-to-r from-emerald-400 to-cyan-400 bg-clip-text text-transparent">
          Interactive Mindfulness Chatbot Powered by GPT
        </h1>
        <p className="text-neutral-400 text-lg">Mindfulness anywhere, anytime.</p>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center">
        {connected && (
          <div className="flex flex-col gap-3 mb-6 items-center justify-center">
            <div
              className={`px-8 py-4 rounded-2xl font-semibold shadow-lg transition-all flex items-center gap-3 ${
                spacePressed
                  ? "bg-amber-500 text-black animate-pulse scale-105"
                  : assistantSpeaking
                  ? "bg-neutral-700 text-neutral-400 opacity-50"
                  : "bg-blue-600 text-white"
              }`}
            >
              <div className="flex items-center gap-2">
                <kbd className="px-3 py-1 bg-black/20 rounded text-sm font-mono">SPACE</kbd>
                <span>
                  {spacePressed ? "🛑 Recording... (Release to send)" : assistantSpeaking ? "🎧 Coach Speaking..." : "Hold to Speak"}
                </span>
              </div>
            </div>

            {/* Alternative button for mobile/touch devices */}
            <button
              onClick={toggleRecording}
              disabled={assistantSpeaking || stoppingRef.current}
              className={`px-4 py-2 rounded-xl text-sm font-medium transition-all md:hidden ${
                recording ? "bg-amber-500/80 text-black" : "bg-blue-600/80 text-white"
              }`}
              title="For touch devices"
            >
              {recording ? "Tap to Stop" : "Tap to Record"}
            </button>
          </div>
        )}

        {/* Save Status Display */}
        {(sessionComplete || savingSession || saveStatus) && (
          <div className="text-center mb-4">
            <div
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-full border ${
                savingSession
                  ? "bg-blue-500/10 border-blue-500/20"
                  : saveStatus?.success
                  ? "bg-green-500/10 border-green-500/20"
                  : saveStatus
                  ? "bg-red-500/10 border-red-500/20"
                  : "bg-green-500/10 border-green-500/20"
              }`}
            >
              <div
                className={`w-2 h-2 rounded-full ${
                  savingSession ? "bg-blue-400 animate-pulse" : saveStatus?.success ? "bg-green-400" : saveStatus ? "bg-red-400" : "bg-green-400"
                }`}
              />
              <span
                className={`text-sm font-medium ${
                  savingSession ? "text-blue-300" : saveStatus?.success ? "text-green-300" : saveStatus ? "text-red-300" : "text-green-300"
                }`}
              >
                {savingSession
                  ? "Saving session to cloud..."
                  : saveStatus?.message || (sessionComplete && "Session completed! Saving automatically...")}
              </span>
            </div>
          </div>
        )}

        {assistantSpeaking && (
          <div className="text-center mb-4">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-cyan-500/10 border border-cyan-500/20">
              <div className="w-2 h-2 bg-cyan-400 rounded-full animate-pulse" />
              <span className="text-cyan-300 text-sm font-medium">Coach is speaking...</span>
            </div>
          </div>
        )}

        {/* Conversation log (hidden by default like your original) */}
        <div className="rounded-2xl border border-neutral-800 bg-neutral-900/60 backdrop-blur-sm shadow-2xl w-full max-w-4xl hidden">
          <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto">
            {logs.length === 0 && (
              <div className="text-center py-8">
                <p className="text-neutral-500 text-lg">
                  {connected ? "Ready to chat! Hold the spacebar to start speaking." : "Connect to begin your mindfulness session."}
                </p>
              </div>
            )}

            {logs.map((log, i) => (
              <div key={i} className={`flex flex-col space-y-2 ${log.who === "you" ? "items-end" : "items-start"}`}>
                <div
                  className={`max-w-[80%] px-4 py-3 rounded-2xl ${log.who === "you" ? "bg-emerald-600 text-white" : "bg-neutral-800 text-cyan-200"}`}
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

          <div className="flex gap-2">
            {logs.length > 0 ? (
              <>
                <button
                  onClick={handleManualSaveClick}
                  disabled={savingSession}
                  className="px-4 py-2 rounded-2xl bg-purple-600 hover:bg-purple-700 disabled:bg-purple-600/50 text-white font-medium shadow transition-colors"
                  title="Save session JSON to cloud (and email if configured)"
                >
                  ☁️ {savingSession ? "Saving..." : "Save to Cloud"}
                </button>

                <button
                  onClick={downloadSessionDataLocally}
                  className="px-4 py-2 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-medium shadow transition-colors"
                  title="Download session data locally"
                >
                  💾 Download
                </button>
              </>
            ) : (
              <div className="w-[220px]" />
            )}
          </div>
        </div>

        <footer className="text-xs text-neutral-500 text-center">
          Hold spacebar to start voice recording, release to send. Wait for the chatbot to finish speaking before pressing the spacebar again. This session is recorded for research purposes.
        </footer>
      </div>

      <audio ref={remoteAudioRef} autoPlay playsInline />
    </div>
  );
}
