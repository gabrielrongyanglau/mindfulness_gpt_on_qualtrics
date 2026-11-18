"use client";
import React, { useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string; timestamp: Date };

// The coach's scripted closing line marks the end of the session, so nothing
// needs to be spoken aloud as a code word. SESSION_COMPLETE is kept as a fallback.
const END_PATTERNS = [/this completes our session/i, /\bSESSION_COMPLETE\b/i];
function textHasEndToken(t?: string | null) {
  return typeof t === "string" && END_PATTERNS.some((p) => p.test(t));
}

// Recordings shorter than this are treated as accidental taps and not sent.
const MIN_RECORDING_MS = 600;
// How long a "disconnected" connection may try to recover before we give up.
const DISCONNECT_GRACE_MS = 8000;
// If a reply finishes but its audio never reports starting, unlock after this.
const AUDIO_START_GRACE_MS = 3000;
// Safety net in case the server never reports that the coach stopped speaking.
const SPEAKING_WATCHDOG_MS = 4 * 60 * 1000;

// Safari cannot record webm, so pick the first format this browser supports.
function pickRecorderFormat(): { mimeType?: string; ext: string } {
  if (typeof MediaRecorder === "undefined") return { ext: "webm" };
  const candidates = [
    { mimeType: "audio/webm;codecs=opus", ext: "webm" },
    { mimeType: "audio/webm", ext: "webm" },
    { mimeType: "audio/mp4", ext: "mp4" },
    { mimeType: "audio/ogg;codecs=opus", ext: "ogg" },
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    } catch {
      // ignore
    }
  }
  return { ext: "webm" };
}

function isTypingTarget(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export default function RealtimeMindfulness() {
  // ----- UI / session state -----
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);
  const [sessionComplete, setSessionComplete] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [savingSession, setSavingSession] = useState(false);
  const [saveStatus, setSaveStatus] = useState<{ success?: boolean; message?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Mirrors of state for event handlers (avoid stale closures)
  const connectedRef = useRef(false);
  const recordingRef = useRef(false);
  const processingRef = useRef(false);
  const speakingRef = useRef(false);
  const spaceHeldRef = useRef(false);

  // ----- WebRTC / data channel -----
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const dcRef = useRef<RTCDataChannel | null>(null);
  const dcOpenRef = useRef(false);
  const outboundQueueRef = useRef<string[]>([]);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ----- Microphone (opened once per session, so there is no delay or prompt per press) -----
  const micStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const recordStartRef = useRef<number>(0);
  const recorderFormatRef = useRef<{ mimeType?: string; ext: string }>({ ext: "webm" });

  // ----- Coach speaking state -----
  // The coach counts as speaking from the moment we ask for a reply until the
  // server says the audio has finished PLAYING (not just finished generating).
  const requestPendingRef = useRef(false); // response.create sent, not yet acknowledged
  const responseActiveRef = useRef(false); // server is generating a reply
  const audioPlayingRef = useRef(false); // reply audio is playing
  const awaitingAudioRef = useRef(false); // reply generated but audio not reported yet
  const audioStartedThisTurnRef = useRef(false);
  const pendingResponseRef = useRef(false); // a reply was requested while another was active
  const audioStartGraceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakingWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ----- Coach transcript plumbing -----
  const assistantBufferRef = useRef<string>(""); // text not yet flushed to logs
  const turnTextRef = useRef<string>(""); // full text of the current coach reply
  const turnHadTextRef = useRef(false); // whether streamed text arrived for this reply
  const newCoachLineRef = useRef(false); // next coach text starts a new log line
  const rafRef = useRef<number | null>(null);

  // ----- Session tracking -----
  const sessionStartTimeRef = useRef<Date | null>(null);
  const sessionIdRef = useRef<string | null>(null); // stable blob key, so re-saves overwrite
  const lastSaveAtRef = useRef<number>(0); // debounce multiple triggers close together
  const endSaveTriggeredRef = useRef(false);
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

  function setConnectedBoth(v: boolean) {
    connectedRef.current = v;
    setConnected(v);
  }
  function setRecordingBoth(v: boolean) {
    recordingRef.current = v;
    setRecording(v);
  }
  function setProcessingBoth(v: boolean) {
    processingRef.current = v;
    setProcessing(v);
  }

  // --------- Spacebar handling ---------
  // Bound once and driven by refs. While connected, the spacebar never performs its
  // default action, so it cannot "click" a focused button such as Disconnect.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !connectedRef.current || isTypingTarget(e.target)) return;
      e.preventDefault();
      if (e.repeat || spaceHeldRef.current) return;
      if (recordingRef.current || processingRef.current || speakingRef.current) return;
      spaceHeldRef.current = true;
      setSpacePressed(true);
      startRecording();
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !connectedRef.current || isTypingTarget(e.target)) return;
      e.preventDefault();
      if (!spaceHeldRef.current) return;
      spaceHeldRef.current = false;
      setSpacePressed(false);
      stopRecording();
    };

    // If the window loses focus mid-press, the keyup never arrives: stop anyway.
    const handleBlur = () => {
      if (!spaceHeldRef.current) return;
      spaceHeldRef.current = false;
      setSpacePressed(false);
      stopRecording();
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --------- Transcript snapshot (merge pending coach buffer) -----------
  function getTranscriptSnapshot(): Log[] {
    const merged: Log[] = logsRef.current.map((l) => ({ ...l }));
    const pending = assistantBufferRef.current;
    if (pending && pending.length) {
      if (newCoachLineRef.current || !merged.length || merged[merged.length - 1].who !== "coach") {
        merged.push({ who: "coach", text: pending, timestamp: new Date() });
      } else {
        merged[merged.length - 1] = {
          ...merged[merged.length - 1],
          text: merged[merged.length - 1].text + pending,
        };
      }
    }
    return merged.filter((l) => l.text.trim().length > 0);
  }

  function buildSessionData(mergedLogs: Log[], pathname?: string) {
    return {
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
      ...(pathname ? { blobPathname: pathname } : {}),
    };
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
    }

    // simple debounce to avoid thrash
    const now = Date.now();
    if (now - lastSaveAtRef.current < 1200) return false;
    lastSaveAtRef.current = now;

    setSavingSession(true);
    setSaveStatus(null);

    const sessionKey = sessionIdRef.current ?? crypto.randomUUID();
    sessionIdRef.current = sessionKey;
    const pathname = `sessions/${sessionKey}.json`;
    const sessionData = buildSessionData(mergedLogs, pathname);

    try {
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

      if (!response.ok || !result?.success) {
        throw new Error(result?.error || text || `HTTP ${response.status}`);
      }

      setSaveStatus({
        success: true,
        message: `Saved. ${result.blobPath ? "Blob ok." : ""} ${
          result.emailed?.length ? "Email sent." : ""
        } ${result.overwritten ? "(overwrote)" : ""}`.trim(),
      });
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

    console.warn("[autosave] first attempt failed, retrying in 1.5s");
    setTimeout(async () => {
      const ok2 = await saveSessionToCloud();
      if (!ok2) {
        console.warn("[autosave] second attempt failed, sending beacon");
        const sessionKey = sessionIdRef.current ?? crypto.randomUUID();
        beaconSave(buildSessionData(getTranscriptSnapshot(), `sessions/${sessionKey}.json`));
      }
    }, 1500);
  }

  function triggerEndOfSessionSave() {
    if (endSaveTriggeredRef.current) return;
    endSaveTriggeredRef.current = true;
    setSessionComplete(true);

    // allow the final text to flush into the logs first
    setTimeout(() => {
      void saveSessionToCloudWithRetry();
    }, 150);

    // one delayed re-save (overwrites) in case anything arrived late
    if (!endRetryRef.current) {
      endRetryRef.current = setTimeout(() => {
        endRetryRef.current = null;
        void saveSessionToCloud();
      }, 4000);
    }
  }

  // --------- Manual Save button ----------
  function handleManualSaveClick() {
    void saveSessionToCloudWithRetry();
  }

  // Local download as backup
  function downloadSessionDataLocally() {
    const mergedLogs = getTranscriptSnapshot();
    if (mergedLogs.length === 0) return;

    const jsonString = JSON.stringify(buildSessionData(mergedLogs), null, 2);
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

  // --------- Logging helpers ---------
  function appendYou(text: string) {
    setLogs((L) => [...L, { who: "you", text, timestamp: new Date() }]);
  }

  function flushAssistantBuffer() {
    rafRef.current = null;
    const chunk = assistantBufferRef.current;
    if (!chunk) return;
    assistantBufferRef.current = "";
    const startNew = newCoachLineRef.current;
    newCoachLineRef.current = false;

    setLogs((L) => {
      if (startNew || !L.length || L[L.length - 1].who !== "coach") {
        return [...L, { who: "coach", text: chunk, timestamp: new Date() }];
      }
      const last = L[L.length - 1];
      return [...L.slice(0, -1), { ...last, text: last.text + chunk }];
    });
  }

  function appendCoachText(text: string) {
    if (!text) return;
    turnTextRef.current += text;
    turnHadTextRef.current = true;
    assistantBufferRef.current += text;
    if (rafRef.current == null) {
      rafRef.current = window.requestAnimationFrame(flushAssistantBuffer);
    }
  }

  function finishCoachText() {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flushAssistantBuffer();
  }

  // --------- Speaking state ---------
  function clearSpeakingTimers() {
    if (audioStartGraceRef.current) {
      clearTimeout(audioStartGraceRef.current);
      audioStartGraceRef.current = null;
    }
    if (speakingWatchdogRef.current) {
      clearTimeout(speakingWatchdogRef.current);
      speakingWatchdogRef.current = null;
    }
  }

  function resetSpeakingFlags() {
    requestPendingRef.current = false;
    responseActiveRef.current = false;
    audioPlayingRef.current = false;
    awaitingAudioRef.current = false;
    pendingResponseRef.current = false;
    clearSpeakingTimers();
  }

  function updateSpeaking() {
    const speaking =
      requestPendingRef.current ||
      responseActiveRef.current ||
      audioPlayingRef.current ||
      awaitingAudioRef.current;
    speakingRef.current = speaking;
    setAssistantSpeaking(speaking);

    if (speaking && !speakingWatchdogRef.current) {
      speakingWatchdogRef.current = setTimeout(() => {
        speakingWatchdogRef.current = null;
        console.warn("[speaking] watchdog fired; unlocking");
        resetSpeakingFlags();
        updateSpeaking();
      }, SPEAKING_WATCHDOG_MS);
    } else if (!speaking && speakingWatchdogRef.current) {
      clearTimeout(speakingWatchdogRef.current);
      speakingWatchdogRef.current = null;
    }
  }

  // --------- Realtime event helpers ---------
  function extractTranscriptFromResponse(response: any): string {
    const output = Array.isArray(response?.output) ? response.output : [];
    const parts: string[] = [];
    for (const item of output) {
      const content = Array.isArray(item?.content) ? item.content : [];
      for (const c of content) {
        if (typeof c?.transcript === "string") parts.push(c.transcript);
        else if (typeof c?.text === "string") parts.push(c.text);
      }
    }
    return parts.join("").trim();
  }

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
    // Never ask for a new reply while one is still in progress.
    if (requestPendingRef.current || responseActiveRef.current) {
      pendingResponseRef.current = true;
      return;
    }
    requestPendingRef.current = true;
    updateSpeaking();
    sendRealtime({
      type: "response.create",
      response: { output_modalities: ["audio"] },
    });
  }

  function handleRealtimeEvent(msg: any) {
    const eventType = String(msg?.type || "unknown");

    switch (eventType) {
      case "response.created": {
        requestPendingRef.current = false;
        responseActiveRef.current = true;
        awaitingAudioRef.current = false;
        audioStartedThisTurnRef.current = false;
        turnTextRef.current = "";
        turnHadTextRef.current = false;
        newCoachLineRef.current = true;
        if (audioStartGraceRef.current) {
          clearTimeout(audioStartGraceRef.current);
          audioStartGraceRef.current = null;
        }
        updateSpeaking();
        return;
      }

      // Streaming transcript of what the coach is saying
      case "response.output_audio_transcript.delta":
      case "response.audio_transcript.delta":
      case "response.output_text.delta":
      case "response.text.delta": {
        if (typeof msg.delta === "string") appendCoachText(msg.delta);
        return;
      }

      // Final transcript: only used if nothing was streamed (prevents duplicates)
      case "response.output_audio_transcript.done":
      case "response.audio_transcript.done":
      case "response.output_text.done":
      case "response.text.done": {
        const finalText = typeof msg.transcript === "string" ? msg.transcript : msg.text;
        if (!turnHadTextRef.current && typeof finalText === "string") appendCoachText(finalText);
        return;
      }

      // WebRTC playback events: the reliable signal for when the coach is audible
      case "output_audio_buffer.started": {
        audioPlayingRef.current = true;
        audioStartedThisTurnRef.current = true;
        awaitingAudioRef.current = false;
        if (audioStartGraceRef.current) {
          clearTimeout(audioStartGraceRef.current);
          audioStartGraceRef.current = null;
        }
        updateSpeaking();
        return;
      }
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared": {
        audioPlayingRef.current = false;
        awaitingAudioRef.current = false;
        updateSpeaking();
        return;
      }

      case "response.done": {
        if (!turnHadTextRef.current) {
          appendCoachText(extractTranscriptFromResponse(msg.response));
        }
        finishCoachText();

        const status = msg.response?.status;
        if (status && status !== "completed") {
          console.warn("[realtime] response ended with status", status, msg.response?.status_details);
        }

        requestPendingRef.current = false;
        responseActiveRef.current = false;

        // Audio usually reports "started" before generation finishes; if it has not,
        // keep the lock briefly so participants cannot talk over the coach.
        if (!audioStartedThisTurnRef.current && !audioPlayingRef.current) {
          awaitingAudioRef.current = true;
          audioStartGraceRef.current = setTimeout(() => {
            audioStartGraceRef.current = null;
            awaitingAudioRef.current = false;
            updateSpeaking();
          }, AUDIO_START_GRACE_MS);
        }
        updateSpeaking();

        if (textHasEndToken(turnTextRef.current)) {
          triggerEndOfSessionSave();
        }

        if (pendingResponseRef.current) {
          pendingResponseRef.current = false;
          requestAssistantResponse();
        }
        return;
      }

      case "error": {
        console.error("API Error:", msg.error);
        // A failed request will never get a response.created, so release it.
        if (requestPendingRef.current && !responseActiveRef.current) {
          requestPendingRef.current = false;
          updateSpeaking();
        }
        return;
      }

      default:
        return;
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
        return; // ignore non-JSON frames rather than treating them as coach speech
      }
      handleRealtimeEvent(msg);
    };
  }

  // --------- Connect / Disconnect ---------
  function handleConnectionLost() {
    setNotice(
      "The connection was lost. Please click Connect & Start to continue. You may need to start the exercise again."
    );
    void disconnect();
  }

  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    setNotice(null);

    try {
      // Ask for the microphone once, up front, so pressing the spacebar records instantly.
      try {
        micStreamRef.current = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        micStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = false));
        recorderFormatRef.current = pickRecorderFormat();
      } catch (err) {
        console.error("Microphone error:", err);
        throw new Error(
          "Microphone access is needed for this session. Please allow microphone access in your browser and try again."
        );
      }

      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) {
        const errorText = await tokenRes.text();
        throw new Error(`Token request failed: ${errorText}`);
      }
      const tokenData = await tokenRes.json();
      const token: string =
        tokenData?.value ?? tokenData?.client_secret?.value ?? tokenData?.client_secret;
      if (!token) throw new Error("Missing ephemeral token");

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      pcRef.current = pc;

      pc.onconnectionstatechange = () => {
        if (pcRef.current !== pc) return;
        const state = pc.connectionState;
        if (state === "connected") {
          if (disconnectTimerRef.current) {
            clearTimeout(disconnectTimerRef.current);
            disconnectTimerRef.current = null;
          }
        } else if (state === "disconnected") {
          // Often a brief network blip that recovers by itself: give it time.
          if (!disconnectTimerRef.current) {
            disconnectTimerRef.current = setTimeout(() => {
              disconnectTimerRef.current = null;
              if (pcRef.current === pc && pc.connectionState !== "connected") handleConnectionLost();
            }, DISCONNECT_GRACE_MS);
          }
        } else if (state === "failed") {
          handleConnectionLost();
        }
      };

      pc.addTransceiver("audio", { direction: "recvonly" });

      pc.ontrack = (e) => {
        const el = remoteAudioRef.current;
        if (el) {
          el.srcObject = e.streams[0];
          el.play().catch((err) => console.warn("Audio play failed:", err));
        }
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
      endSaveTriggeredRef.current = false;
      setSessionComplete(false);
      setSaveStatus(null);
      sessionStartTimeRef.current = new Date();
      setConnectedBoth(true);

      // Take focus off the Connect button so the spacebar cannot activate it.
      (document.activeElement as HTMLElement | null)?.blur?.();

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

    if (disconnectTimerRef.current) {
      clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }

    // stop the recorder without sending anything
    const mr = mediaRecorderRef.current;
    if (mr) {
      mr.ondataavailable = null;
      mr.onstop = null;
      try {
        if (mr.state !== "inactive") mr.stop();
      } catch {
        // ignore
      }
      mediaRecorderRef.current = null;
    }
    spaceHeldRef.current = false;
    setSpacePressed(false);
    setRecordingBoth(false);
    setProcessingBoth(false);

    // release the microphone
    try {
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    micStreamRef.current = null;

    finishCoachText();
    resetSpeakingFlags();
    updateSpeaking();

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
      const pc = pcRef.current;
      pcRef.current = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
    }

    setConnectedBoth(false);
  }

  // --------- Recording ---------
  // Synchronous: the microphone is already open, so there is no gap in which a quick
  // release of the spacebar could be missed and leave recording stuck on.
  function startRecording() {
    if (!connectedRef.current || recordingRef.current || processingRef.current || speakingRef.current) return;
    const stream = micStreamRef.current;
    if (!stream) {
      setNotice("Microphone is not available. Please disconnect and connect again.");
      return;
    }

    try {
      stream.getAudioTracks().forEach((t) => (t.enabled = true));
      chunksRef.current = [];
      const { mimeType } = recorderFormatRef.current;
      const mr = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = mr;

      mr.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      mr.onstop = () => {
        void handleRecordingStopped(mr);
      };

      recordStartRef.current = Date.now();
      mr.start();
      setNotice(null);
      setRecordingBoth(true);
    } catch (err) {
      console.error("Failed to start recording:", err);
      stream.getAudioTracks().forEach((t) => (t.enabled = false));
      mediaRecorderRef.current = null;
      setRecordingBoth(false);
      setNotice("Recording could not start. Please try again.");
    }
  }

  function stopRecording() {
    const mr = mediaRecorderRef.current;
    if (!mr || mr.state === "inactive") {
      setRecordingBoth(false);
      return;
    }
    // Lock immediately so a new press cannot start before this clip is processed.
    setProcessingBoth(true);
    setRecordingBoth(false);
    try {
      mr.stop(); // handleRecordingStopped runs from onstop
    } catch (e) {
      console.warn("mr.stop() threw:", e);
      mediaRecorderRef.current = null;
      micStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = false));
      setProcessingBoth(false);
    }
  }

  async function handleRecordingStopped(mr: MediaRecorder) {
    micStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = false));
    if (mediaRecorderRef.current === mr) mediaRecorderRef.current = null;

    const durationMs = Date.now() - recordStartRef.current;
    const chunks = chunksRef.current;
    chunksRef.current = [];

    try {
      if (durationMs < MIN_RECORDING_MS || chunks.length === 0) {
        setNotice("That was too short. Hold the spacebar down while you speak, then release it.");
        return;
      }

      const { mimeType, ext } = recorderFormatRef.current;
      const blob = new Blob(chunks, { type: (mimeType || "audio/webm").split(";")[0] });

      const fd = new FormData();
      fd.append("audio", blob, `recording.${ext}`);
      const res = await fetch("/api/transcribe", { method: "POST", body: fd });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(`Transcription failed: ${errorText}`);
      }

      const { text } = await res.json();
      const userText = (text || "").trim();

      if (!connectedRef.current) return;

      if (!userText) {
        appendYou("[No speech detected]");
        setNotice("Sorry, I could not hear that. Please hold the spacebar and try again.");
        return;
      }

      appendYou(userText);
      sendRealtime({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: userText }],
        },
      });
      requestAssistantResponse();
    } catch (err: any) {
      console.error("Recording processing error:", err);
      appendYou("[Recording processing failed]");
      setNotice("Something went wrong processing your recording. Please try again.");
    } finally {
      setProcessingBoth(false);
    }
  }

  function toggleRecording() {
    if (!connected || assistantSpeaking || processing) return;
    if (recording) stopRecording();
    else startRecording();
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
                spacePressed || recording
                  ? "bg-amber-500 text-black animate-pulse scale-105"
                  : assistantSpeaking || processing
                  ? "bg-neutral-700 text-neutral-400 opacity-50"
                  : "bg-blue-600 text-white"
              }`}
            >
              <div className="flex items-center gap-2">
                <kbd className="px-3 py-1 bg-black/20 rounded text-sm font-mono">SPACE</kbd>
                <span>
                  {recording
                    ? "🛑 Recording... (Release to send)"
                    : processing
                    ? "⏳ Processing..."
                    : assistantSpeaking
                    ? "🎧 Coach Speaking..."
                    : "Hold to Speak"}
                </span>
              </div>
            </div>

            {/* Alternative button for mobile/touch devices */}
            <button
              type="button"
              onClick={toggleRecording}
              disabled={assistantSpeaking || processing}
              className={`px-4 py-2 rounded-xl text-sm font-medium transition-all md:hidden ${
                recording ? "bg-amber-500/80 text-black" : "bg-blue-600/80 text-white"
              }`}
              title="For touch devices"
            >
              {recording ? "Tap to Stop" : "Tap to Record"}
            </button>
          </div>
        )}

        {notice && (
          <div className="text-center mb-4">
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-500/10 border border-amber-500/20">
              <span className="text-amber-300 text-sm font-medium">{notice}</span>
            </div>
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
                key="connect"
                type="button"
                onClick={connect}
                disabled={connecting}
                className="px-6 py-3 rounded-2xl bg-emerald-500 hover:bg-emerald-600 disabled:bg-emerald-500/50 text-black font-semibold shadow-lg transition-colors"
              >
                {connecting ? "Connecting..." : "🎙️ Connect & Start"}
              </button>
            ) : (
              <button
                key="disconnect"
                type="button"
                onClick={() => void disconnect()}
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
