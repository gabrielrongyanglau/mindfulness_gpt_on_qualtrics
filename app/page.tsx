"use client";
import React, { useEffect, useRef, useState } from "react";

type Log = { who: "you" | "coach"; text: string };

export default function RealtimeMindfulness() {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [assistantSpeaking, setAssistantSpeaking] = useState(false);
  const [logs, setLogs] = useState<Log[]>([]);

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
  const speakDebounceRef = useRef<number | null>(null);     // short inactivity (e.g., 800ms)
  const turnWatchdogRef = useRef<number | null>(null);      // hard cap per assistant reply (e.g., 25s)

  // Streaming text plumbing
  const assistantBufferRef = useRef<string>("");
  const rafRef = useRef<number | null>(null);

  // Autoscroll
  const logEndRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  // --------- Logging helpers (single growing coach line) ---------
  function appendYou(text: string) {
    setLogs((L) => [...L, { who: "you", text }]);
  }
  function ensureCoachLine() {
    setLogs((L) => (L.length && L[L.length - 1].who === "coach" ? L : [...L, { who: "coach", text: "" }]));
  }
  function flushAssistantBuffer() {
    const chunk = assistantBufferRef.current;
    if (!chunk) return;
    assistantBufferRef.current = "";
    setLogs((L) => {
      if (!L.length || L[L.length - 1].who !== "coach") {
        return [...L, { who: "coach", text: chunk }];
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
    // optional visual spacer
    setLogs((L) => [...L, { who: "coach", text: "" }]);
  }

  // --------- Speaking state helpers ---------
  function markAssistantSpeaking() {
    setAssistantSpeaking(true);
    // short inactivity timer clears speaking if no deltas come in
    if (speakDebounceRef.current) clearTimeout(speakDebounceRef.current);
    speakDebounceRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      speakDebounceRef.current = null;
    }, 1000);
  }
  function startTurnWatchdog() {
    // Force-clear after 25s even if we miss completed
    if (turnWatchdogRef.current) clearTimeout(turnWatchdogRef.current);
    turnWatchdogRef.current = window.setTimeout(() => {
      setAssistantSpeaking(false);
      finishAssistantTurn();
      turnWatchdogRef.current = null;
    }, 25000);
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

  // --------- Robust parsers for realtime events ---------
  function extractAssistantDelta(msg: any): string | null {
    if (typeof msg?.delta === "string") return msg.delta;
    const d = msg?.delta;
    if (d && typeof d.text === "string") return d.text;
    const dc = d?.content;
    if (Array.isArray(dc)) {
      for (const c of dc) if (typeof c?.text === "string") return c.text;
    }
    if (typeof msg?.text === "string") return msg.text;
    return null;
  }
  function extractAssistantFinal(msg: any): string | null {
    const blocks = msg?.response?.output_text;
    if (Array.isArray(blocks)) {
      const full = blocks.map((b: any) => b?.content ?? "").join("");
      if (full.trim()) return full;
    }
    const out = msg?.response?.output;
    if (Array.isArray(out)) {
      const parts: string[] = [];
      for (const block of out) {
        const content = block?.content;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (typeof c?.text === "string") parts.push(c.text);
            else if (typeof c?.content === "string") parts.push(c.content);
          }
        }
      }
      const joined = parts.join("");
      if (joined.trim()) return joined;
    }
    if (typeof msg?.text === "string" && msg.text.trim()) return msg.text.trim();
    return null;
  }

  // --------- Safe sender (queues until DC open) ---------
  function sendRealtime(event: any) {
    const s = JSON.stringify(event);
    const dc = dcRef.current;
    if (dc && dc.readyState === "open" && dcOpenRef.current) dc.send(s);
    else outboundQueueRef.current.push(s);
  }

  function bindDataChannel(dc: RTCDataChannel) {
    // Bind only once to whichever dc we accept first
    if (dcRef.current && dcRef.current !== dc) {
      try { dc.close(); } catch {}
      return;
    }
    dcRef.current = dc;
    dcOpenRef.current = dc.readyState === "open";

    dc.onopen = () => {
      dcOpenRef.current = true;
      // flush queued messages
      for (const m of outboundQueueRef.current) dc.send(m);
      outboundQueueRef.current = [];
    };

    dc.onmessage = async (ev) => {
      let raw: string;
      if (typeof ev.data === "string") raw = ev.data;
      else if ((ev.data as any)?.text) raw = await (ev.data as Blob).text();
      else return;

      let msg: any;
      try { msg = JSON.parse(raw); } catch {
        // non-json string, show it anyway
        queueAssistantDelta(raw);
        return;
      }

      const t = String(msg.type || "");

      // Streaming text deltas
      if (t.includes("response.output_text") || t.includes("response.text") || t === "response.delta") {
        const delta = extractAssistantDelta(msg);
        if (delta) {
          queueAssistantDelta(delta);
          markAssistantSpeaking();
        }
        return;
      }

      // Audio deltas (mark speaking)
      if (t.includes("response.output_audio.delta") || t.includes("response.audio.delta") || t.includes("response.speech.delta")) {
        markAssistantSpeaking();
        return;
      }

      // Completed
      if (t === "response.completed") {
        const finalText = extractAssistantFinal(msg);
        if (finalText) queueAssistantDelta(finalText);
        setAssistantSpeaking(false);
        clearTurnTimers();
        finishAssistantTurn();
        return;
      }

      // Uncomment for debugging unknown events:
      // console.log("Unhandled", t, msg);
    };
  }

  // --------- Connect / Disconnect ---------
  async function connect() {
    if (connecting || connected) return;
    setConnecting(true);
    try {
      const tokenRes = await fetch("/api/realtime-token", { method: "POST" });
      if (!tokenRes.ok) throw new Error(await tokenRes.text());
      const { client_secret } = await tokenRes.json();
      const token: string = client_secret?.value;
      if (!token) throw new Error("Missing ephemeral token");

      const pc = new RTCPeerConnection();
      pcRef.current = pc;

      // Receive-only audio
      pc.addTransceiver("audio", { direction: "recvonly" });

      // Remote audio
      pc.ontrack = (e) => {
        const el = remoteAudioRef.current!;
        el.srcObject = e.streams[0];
        el.play().catch(() => {});
        // Fallback: when track ends, clear speaking
        const track = e.track;
        track.onended = () => {
          setAssistantSpeaking(false);
          clearTurnTimers();
        };
        track.onmute = () => markAssistantSpeaking(); // brief mutes still count as speaking activity
        track.onunmute = () => markAssistantSpeaking();
      };

      // ✅ Accept server-created channel too
      pc.ondatachannel = (ev) => {
        if (ev.channel?.label === "oai-events") bindDataChannel(ev.channel);
      };

      // ✅ Also create the channel ourselves (some snapshots expect client-created channel)
      const dc = pc.createDataChannel("oai-events");
      bindDataChannel(dc);

      // Offer + gather ICE
      const offer = await pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: false });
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

      // Send SDP to OpenAI
      const resp = await fetch("https://api.openai.com/v1/realtime", {
       

