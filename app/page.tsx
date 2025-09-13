import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Mic, MicOff, Download, Loader2, Heart, Brain } from 'lucide-react';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

const MindfulnessApp = () => {
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [sessionStarted, setSessionStarted] = useState(false);
  
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom when new messages arrive
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Keyboard event handler for spacebar
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Prevent if user is typing in an input field
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        return;
      }
      
      if (event.code === 'Space' && !event.repeat) {
        event.preventDefault();
        if (!isProcessing) {
          if (isRecording) {
            stopRecording();
          } else {
            startRecording();
          }
        }
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        event.preventDefault();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);
    
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
    };
  }, [isRecording, isProcessing]);

  const addMessage = useCallback((role: 'user' | 'assistant', content: string) => {
    const newMessage: Message = {
      id: Date.now().toString(),
      role,
      content,
      timestamp: new Date()
    };
    setMessages(prev => [...prev, newMessage]);
  }, []);

  const startRecording = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      
      audioChunksRef.current = [];
      const mediaRecorder = new MediaRecorder(stream, {
        mimeType: 'audio/webm;codecs=opus'
      });
      
      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };
      
      mediaRecorder.onstop = async () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        await processAudio(audioBlob);
        
        // Clean up
        stream.getTracks().forEach(track => track.stop());
      };
      
      mediaRecorderRef.current = mediaRecorder;
      mediaRecorder.start();
      setIsRecording(true);
      
    } catch (error) {
      console.error('Error accessing microphone:', error);
      alert('Could not access microphone. Please check permissions.');
    }
  }, []);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      setIsProcessing(true);
    }
  }, [isRecording]);

  const processAudio = async (audioBlob: Blob) => {
    try {
      // Step 1: Transcribe audio
      const formData = new FormData();
      formData.append('file', audioBlob, 'audio.webm');
      formData.append('model', 'whisper-1');

      const transcribeResponse = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.REACT_APP_OPENAI_API_KEY || 'your-api-key-here'}`,
        },
        body: formData,
      });

      if (!transcribeResponse.ok) {
        throw new Error('Transcription failed');
      }

      const transcription = await transcribeResponse.json();
      const userText = transcription.text.trim();
      
      if (!userText) {
        addMessage('user', '[No speech detected]');
        setIsProcessing(false);
        return;
      }

      addMessage('user', userText);

      // Step 2: Get ChatGPT response
      const chatResponse = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${process.env.REACT_APP_OPENAI_API_KEY || 'your-api-key-here'}`,
        },
        body: JSON.stringify({
          model: 'gpt-4',
          messages: [
            {
              role: 'system',
              content: `You are a compassionate mindfulness coach. Your responses should be:
              - Warm, gentle, and supportive
              - Focused on mindfulness, meditation, and well-being
              - Brief but meaningful (2-3 sentences max)
              - Encouraging without being overly cheerful
              - Practical and actionable when appropriate
              
              Help users with breathing exercises, mindful awareness, stress relief, and present-moment focus.`
            },
            ...messages.map(msg => ({
              role: msg.role,
              content: msg.content
            })),
            {
              role: 'user',
              content: userText
            }
          ],
          temperature: 0.7,
          max_tokens: 200,
        }),
      });

      if (!chatResponse.ok) {
        throw new Error('Chat completion failed');
      }

      const chatResult = await chatResponse.json();
      const assistantMessage = chatResult.choices[0]?.message?.content || 'I apologize, but I had trouble responding. Please try again.';
      
      addMessage('assistant', assistantMessage);
      
    } catch (error) {
      console.error('Error processing audio:', error);
      addMessage('assistant', 'I apologize, but I encountered an error. Please try speaking again.');
    } finally {
      setIsProcessing(false);
    }
  };

  const startSession = () => {
    setSessionStarted(true);
    addMessage('assistant', 'Hello! I\'m your mindfulness coach. Press and hold the spacebar to record your thoughts, questions, or simply share how you\'re feeling right now. I\'m here to guide you through mindful moments and breathing exercises.');
  };

  const downloadSession = () => {
    if (messages.length === 0) return;
    
    const sessionData = {
      sessionInfo: {
        startTime: messages[0]?.timestamp.toISOString(),
        endTime: new Date().toISOString(),
        totalMessages: messages.length,
      },
      messages: messages.map(msg => ({
        role: msg.role,
        content: msg.content,
        timestamp: msg.timestamp.toISOString(),
      })),
    };

    const blob = new Blob([JSON.stringify(sessionData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mindfulness-session-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const formatTime = (date: Date) => {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-purple-900 to-slate-900 text-white">
      <div className="container mx-auto px-4 py-8 max-w-4xl">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="flex items-center justify-center gap-2 mb-4">
            <Brain className="w-8 h-8 text-purple-400" />
            <h1 className="text-4xl font-bold bg-gradient-to-r from-purple-400 to-pink-400 bg-clip-text text-transparent">
              Mindful Voice
            </h1>
            <Heart className="w-8 h-8 text-pink-400" />
          </div>
          <p className="text-slate-300 text-lg">
            Your AI-powered mindfulness companion
          </p>
        </div>

        {!sessionStarted ? (
          /* Welcome Screen */
          <div className="text-center">
            <div className="bg-slate-800/50 backdrop-blur-sm rounded-2xl p-8 border border-slate-700">
              <h2 className="text-2xl font-semibold mb-4">Welcome to Your Mindful Space</h2>
              <p className="text-slate-300 mb-6 max-w-2xl mx-auto">
                Take a moment to pause and breathe. This is your personal mindfulness coach, 
                ready to guide you through meditation, breathing exercises, and mindful awareness.
              </p>
              <button
                onClick={startSession}
                className="bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-700 hover:to-pink-700 
                         text-white px-8 py-3 rounded-full font-semibold text-lg shadow-lg hover:shadow-xl 
                         transform hover:scale-105 transition-all duration-200"
              >
                Begin Session
              </button>
            </div>
          </div>
        ) : (
          /* Main Chat Interface */
          <>
            {/* Recording Status */}
            <div className="text-center mb-6">
              <div className={`inline-flex items-center gap-3 px-6 py-3 rounded-full transition-all duration-300 ${
                isRecording ? 'bg-red-500/20 border-red-500/50' :
                isProcessing ? 'bg-yellow-500/20 border-yellow-500/50' :
                'bg-slate-700/50 border-slate-600/50'
              } border`}>
                {isProcessing ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin text-yellow-400" />
                    <span className="text-yellow-300">Processing...</span>
                  </>
                ) : isRecording ? (
                  <>
                    <Mic className="w-5 h-5 text-red-400 animate-pulse" />
                    <span className="text-red-300">Recording... Release spacebar to send</span>
                  </>
                ) : (
                  <>
                    <MicOff className="w-5 h-5 text-slate-400" />
                    <span className="text-slate-300">Press spacebar to record</span>
                  </>
                )}
              </div>
            </div>

            {/* Messages */}
            <div className="bg-slate-800/30 backdrop-blur-sm rounded-2xl border border-slate-700 h-96 overflow-y-auto mb-6 p-4">
              {messages.length === 0 ? (
                <div className="flex items-center justify-center h-full text-slate-400">
                  <p>Press spacebar to start your mindful conversation...</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {messages.map((message) => (
                    <div
                      key={message.id}
                      className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      <div className={`max-w-xs lg:max-w-md px-4 py-3 rounded-2xl ${
                        message.role === 'user'
                          ? 'bg-gradient-to-r from-purple-600 to-pink-600 text-white'
                          : 'bg-slate-700/80 text-slate-100 border border-slate-600'
                      }`}>
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-sm font-medium opacity-80">
                            {message.role === 'user' ? 'You' : 'Coach'}
                          </span>
                          <span className="text-xs opacity-60">
                            {formatTime(message.timestamp)}
                          </span>
                        </div>
                        <p className="leading-relaxed">{message.content}</p>
                      </div>
                    </div>
                  ))}
                  <div ref={messagesEndRef} />
                </div>
              )}
            </div>

            {/* Controls */}
            <div className="flex justify-between items-center">
              <div className="text-sm text-slate-400">
                {messages.length > 0 && `${messages.length} messages`}
              </div>
              
              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setMessages([]);
                    setSessionStarted(false);
                  }}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-slate-300 rounded-lg 
                           transition-colors duration-200"
                >
                  New Session
                </button>
                
                {messages.length > 0 && (
                  <button
                    onClick={downloadSession}
                    className="flex items-center gap-2 px-4 py-2 bg-green-600 hover:bg-green-700 
                             text-white rounded-lg transition-colors duration-200"
                  >
                    <Download className="w-4 h-4" />
                    Download
                  </button>
                )}
              </div>
            </div>

            {/* Instructions */}
            <div className="mt-6 text-center">
              <p className="text-slate-400 text-sm">
                Hold <kbd className="px-2 py-1 bg-slate-700 rounded text-xs">Spacebar</kbd> to record your voice
                • Release to send • Take your time and breathe
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default MindfulnessApp;
