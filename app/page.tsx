"use client";
import React, { useEffect, useRef, useState } from "react";


// ------ Types ------
type Turn = {
id: string;
userText: string;
assistantText?: string;
assistantAudioSrc?: string; // data: URL for playback
};


export default function MindfulnessVoiceApp() {
const [isRecording, setIsRecording] = useState(false);
const [mediaRecorder, setMediaRecorder] = useState<MediaRecorder | null>(null);
const chunksRef = useRef<BlobPart[]>([]);
const [turns, setTurns] = useState<Turn[]>([]);
const [voice, setVoice] = useState("alloy");
const [loading, setLoading] = useState(false);


// Build chat history for context on every request
const historyForServer = turns.flatMap(t => [
{ role: "user", content: t.userText },
...(t.assistantText ? [{ role: "assistant", content: t.assistantText }] : []),
]);


useEffect(() => {
if (!navigator.mediaDevices) return;
}, []);


const startRecording = async () => {
try {
const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
const mr = new MediaRecorder(stream, { mimeType: "audio/webm;codecs=opus" });
chunksRef.current = [];
mr.ondataavailable = (e) => {
if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
};
mr.onstop = async () => {
// Build the audio blob from chunks
const blob = new Blob(chunksRef.current, { type: "audio/webm" });
const userTurn: Turn = { id: crypto.randomUUID(), userText: "(transcribing…)" };
setTurns(prev => [...prev, userTurn]);
setLoading(true);


try {
const form = new FormData();
form.append("audio", blob, "speech.webm");
form.append("history", JSON.stringify(historyForServer));
form.append("voice", voice);


const res = await fetch("/api/voice", { method: "POST", body: form });
if (!res.ok) {
const errText = await res.text();
throw new Error(errText || `Server error: ${res.status}`);
}
const data = await res.json();
const { userText, assistantText, audioBase64, audioMime } = data;


const assistantAudioSrc = `data:${audioMime || "audio/mpeg"};base64,${audioBase64}`;


setTurns(prev => prev.map(t => (
t.id === userTurn.id
? { ...t, userText, assistantText, assistantAudioSrc }
: t
)));
} catch (e: any) {
setTurns(prev => prev.map(t => (
t.id === userTurn.id
? { ...t, userText: "[Transcription failed]", assistantText: e?.message || "Something went wrong." }
: t
)));
} finally {
setLoading(false);
}
};
mr.start();
setMediaRecorder(mr);
setIsRecording(true);
} catch (err) {
alert("Microphone permission denied or unsupported browser.");
console.error(err);
}
};
