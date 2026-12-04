import React, { useState, useEffect, useRef } from 'react';
import { Mic, MicOff, Volume2, VolumeX, Phone, PhoneOff, AlertCircle } from 'lucide-react';
import {
  startCall,
  sendCallMessage,
  sendCallAudio,
  synthesizeSpeech,
  synthesizeSpeechStream,
  endCall,
} from '../services/api';

const COMPLETE_SILENCE_TIMEOUT_MS = 650;
const INCOMPLETE_SILENCE_TIMEOUT_MS = 3200;

const INCOMPLETE_TRAILING_WORDS = new Set([
  'for', 'in', 'around', 'at', 'with', 'and', 'or', 'to', 'of', 'under', 'near',
  'about', 'is', 'am', 'are', 'my', 'the', 'a', 'an', 'that', 'which', 'because',
  'so', 'but', 'if', 'when', 'where', 'like', 'than', 'into', 'by', 'as',
  'mein', 'me', 'par', 'ka', 'ki', 'ke', 'aur', 'ya', 'lekin', 'jo', 'ko', 'se', 'hai', 'chahiye',
  'lo', 'nunchi', 'mariyu', 'leka', 'daggara', 'kuda', 'kani', 'gurinchi', 'kosam',
  'alli', 'inda', 'mattu', 'athava', 'hatthira', 'bagge', 'adare',
  'il', 'la', 'mattum', 'alladhu', 'patri',
]);

function isSentenceComplete(text) {
  if (!text || !text.trim()) return false;
  const clean = text.trim();
  const lower = clean.toLowerCase();
  if (/[.!?।]$/.test(clean)) return true;
  const words = lower.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  const lastWord = words[words.length - 1].replace(/[.,!?;:()]/g, '');
  if (INCOMPLETE_TRAILING_WORDS.has(lastWord)) return false;
  if (words.length <= 2) return true;
  if (/\b\d\s*bhk\b|\b(cr|crore|lakh|lakhs)\b|\b\d{10}\b/i.test(lower)) return true;
  return words.length >= 3;
}

function cleanSpeechText(text) {
  if (!text) return '';
  return text.replace(/[*#_`~]/g, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
}

function getLangCode(lang) {
  const lower = (lang || '').toLowerCase();
  if (lower.includes('telugu')) return 'te-IN';
  if (lower.includes('kannada')) return 'kn-IN';
  if (lower.includes('hindi')) return 'hi-IN';
  if (lower.includes('tamil')) return 'ta-IN';
  return 'en-IN';
}

export default function CustomerVoice() {
  const [callActive, setCallActive] = useState(false);
  const [voiceState, setVoiceState] = useState('Ready'); // Ready | Connecting | Listening | Thinking | Speaking
  const [micMuted, setMicMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const callActiveRef = useRef(false);
  const micMutedRef = useRef(false);
  const speakerMutedRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const sessionIdRef = useRef(null);
  const languageRef = useRef('English');

  const recognitionRef = useRef(null);
  const speechFragmentsRef = useRef([]);
  const silenceTimerRef = useRef(null);
  const isSubmittingRef = useRef(false);
  const lastSubmittedRef = useRef({ text: '', time: 0 });
  const endingCallRef = useRef(false);

  const currentAudioRef = useRef(null);
  const speakRequestIdRef = useRef(0);
  const ttsAbortRef = useRef(null);

  const canvasRef = useRef(null);
  const audioCtxRef = useRef(null);
  const analyserRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const animFrameRef = useRef(null);
  const voiceStateRef = useRef('Ready');

  useEffect(() => {
    voiceStateRef.current = voiceState;
  }, [voiceState]);

  useEffect(() => {
    micMutedRef.current = micMuted;
    if (micMuted && recognitionRef.current) {
      clearSilenceTimer();
      try { recognitionRef.current.stop(); } catch {}
    } else if (!micMuted && callActiveRef.current && !isSpeakingRef.current) {
      startListening();
    }
  }, [micMuted]);

  useEffect(() => {
    speakerMutedRef.current = speakerMuted;
    if (currentAudioRef.current) {
      currentAudioRef.current.muted = speakerMuted;
    }
  }, [speakerMuted]);

  useEffect(() => {
    startWaveformLoop();
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      cleanupMediaAndRecognition();
    };
  }, []);

  function clearSilenceTimer() {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }

  function cleanupMediaAndRecognition() {
    clearSilenceTimer();
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch {}
      recognitionRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      try { audioCtxRef.current.close(); } catch {}
      audioCtxRef.current = null;
    }
    analyserRef.current = null;
  }

  function startWaveformLoop() {
    const draw = () => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);

        const bars = 36;
        const barWidth = 4;
        const gap = (w - bars * barWidth) / (bars - 1);
        const state = voiceStateRef.current;
        const now = performance.now() * 0.004;

        let freqData = null;
        if (state === 'Listening' && analyserRef.current && !micMutedRef.current) {
          freqData = new Uint8Array(analyserRef.current.frequencyBinCount);
          analyserRef.current.getByteFrequencyData(freqData);
        }

        for (let i = 0; i < bars; i++) {
          let amp = 0.08;
          if (state === 'Listening' && freqData) {
            const idx = Math.min(freqData.length - 1, Math.floor((i / bars) * (freqData.length * 0.6)));
            amp = Math.max(0.1, freqData[idx] / 255);
          } else if (state === 'Speaking' && !speakerMutedRef.current) {
            amp = 0.25 + 0.55 * Math.abs(Math.sin(now * 2.2 + i * 0.45) * Math.cos(now * 1.1 - i * 0.2));
          } else if (state === 'Thinking' || state === 'Connecting') {
            amp = 0.14 + 0.16 * Math.sin(now * 1.8 + i * 0.35);
          } else {
            amp = 0.06 + 0.03 * Math.sin(now + i * 0.3);
          }

          const barH = Math.max(4, amp * (h * 0.85));
          const x = i * (barWidth + gap);
          const y = (h - barH) / 2;

          const grad = ctx.createLinearGradient(0, y, 0, y + barH);
          grad.addColorStop(0, '#60A5FA');
          grad.addColorStop(1, '#A78BFA');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.roundRect(x, y, barWidth, barH, 3);
          ctx.fill();
        }
      }
      animFrameRef.current = requestAnimationFrame(draw);
    };
    animFrameRef.current = requestAnimationFrame(draw);
  }

  function stopSpeaking() {
    speakRequestIdRef.current += 1;
    if (ttsAbortRef.current) {
      try { ttsAbortRef.current.abort(); } catch {}
      ttsAbortRef.current = null;
    }
    if (currentAudioRef.current) {
      try {
        currentAudioRef.current.pause();
        currentAudioRef.current.onended = null;
        currentAudioRef.current.onerror = null;
      } catch {}
    }
    isSpeakingRef.current = false;
  }

  async function speakResponse(text, onEndCallback) {
    const cleaned = cleanSpeechText(text);
    if (!cleaned) {
      if (onEndCallback) onEndCallback();
      return;
    }

    clearSilenceTimer();
    if (ttsAbortRef.current) {
      try { ttsAbortRef.current.abort(); } catch {}
    }
    const abortCtrl = new AbortController();
    ttsAbortRef.current = abortCtrl;
    const reqId = ++speakRequestIdRef.current;

    isSpeakingRef.current = true;
    setVoiceState('Speaking');
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch {}
    }

    if (!currentAudioRef.current) {
      currentAudioRef.current = new Audio();
    } else {
      try {
        currentAudioRef.current.pause();
        currentAudioRef.current.onended = null;
        currentAudioRef.current.onerror = null;
      } catch {}
    }
    currentAudioRef.current.muted = speakerMutedRef.current;

    const cleanupAndResume = () => {
      if (speakRequestIdRef.current !== reqId) return;
      isSpeakingRef.current = false;
      if (onEndCallback) {
        onEndCallback();
        return;
      }
      if (callActiveRef.current && !micMutedRef.current) {
        setVoiceState('Listening');
        setTimeout(() => {
          if (callActiveRef.current && !micMutedRef.current && !isSpeakingRef.current) {
            startListening();
          }
        }, 180);
      } else if (callActiveRef.current) {
        setVoiceState('Listening');
      } else {
        setVoiceState('Ready');
      }
    };

    try {
      const canStreamMSE = typeof window !== 'undefined' && 'MediaSource' in window && MediaSource.isTypeSupported('audio/mpeg');
      if (canStreamMSE) {
        const res = await synthesizeSpeechStream(cleaned, languageRef.current, abortCtrl.signal);
        if (speakRequestIdRef.current !== reqId || (!callActiveRef.current && !onEndCallback)) {
          cleanupAndResume();
          return;
        }
        if (res.body && typeof res.body.getReader === 'function') {
          const mediaSource = new MediaSource();
          const audioUrl = URL.createObjectURL(mediaSource);
          const audio = currentAudioRef.current;
          audio.src = audioUrl;

          audio.onended = () => { URL.revokeObjectURL(audioUrl); cleanupAndResume(); };
          audio.onerror = () => { URL.revokeObjectURL(audioUrl); cleanupAndResume(); };

          await new Promise((resolve) => {
            mediaSource.addEventListener('sourceopen', async () => {
              let sb;
              try {
                sb = mediaSource.addSourceBuffer('audio/mpeg');
              } catch {
                resolve();
                return;
              }
              const reader = res.body.getReader();
              const queue = [];
              let doneReading = false;
              let started = false;

              const pump = () => {
                if (speakRequestIdRef.current !== reqId || sb.updating) return;
                if (queue.length > 0) {
                  try { sb.appendBuffer(queue.shift()); } catch {}
                } else if (doneReading && mediaSource.readyState === 'open') {
                  try { mediaSource.endOfStream(); } catch {}
                  resolve();
                }
              };
              sb.addEventListener('updateend', pump);

              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (speakRequestIdRef.current !== reqId) {
                    reader.cancel().catch(() => {});
                    break;
                  }
                  if (done) {
                    doneReading = true;
                    pump();
                    break;
                  }
                  if (value && value.byteLength > 0) {
                    queue.push(value);
                    pump();
                    if (!started) {
                      started = true;
                      audio.play().catch(() => {});
                    }
                  }
                }
              } catch {
                resolve();
              }
            }, { once: true });
          });
          return;
        }
      }

      const blob = await synthesizeSpeech(cleaned, languageRef.current, abortCtrl.signal);
      if (speakRequestIdRef.current !== reqId || (!callActiveRef.current && !onEndCallback)) {
        cleanupAndResume();
        return;
      }
      const audioUrl = URL.createObjectURL(blob);
      const audio = currentAudioRef.current;
      audio.src = audioUrl;
      audio.onended = () => { URL.revokeObjectURL(audioUrl); cleanupAndResume(); };
      audio.onerror = () => { URL.revokeObjectURL(audioUrl); cleanupAndResume(); };
      await audio.play();
    } catch {
      cleanupAndResume();
    }
  }

  function startListening() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setErrorMsg('Voice recognition requires Chrome or Edge.');
      return;
    }
    if (micMutedRef.current || !callActiveRef.current || isSpeakingRef.current) return;

    try {
      if (recognitionRef.current) {
        try { recognitionRef.current.stop(); } catch {}
      }
      const recognition = new SpeechRecognition();
      recognition.lang = getLangCode(languageRef.current);
      recognition.continuous = true;
      recognition.interimResults = true;

      recognition.onstart = () => {
        if (!isSpeakingRef.current) setVoiceState('Listening');
        isSubmittingRef.current = false;
      };

      recognition.onresult = (event) => {
        if (isSpeakingRef.current) return;
        let finalSeg = '';
        let interimSeg = '';
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const t = event.results[i][0].transcript;
          if (event.results[i].isFinal) finalSeg += ' ' + t;
          else interimSeg += ' ' + t;
        }
        const fragment = (finalSeg + ' ' + interimSeg).trim();
        if (fragment) {
          if (finalSeg.trim()) speechFragmentsRef.current.push(finalSeg.trim());
          const combined = [...speechFragmentsRef.current, interimSeg.trim()].filter(Boolean).join(' ').trim();
          clearSilenceTimer();
          const timeoutMs = isSentenceComplete(combined) ? COMPLETE_SILENCE_TIMEOUT_MS : INCOMPLETE_SILENCE_TIMEOUT_MS;
          silenceTimerRef.current = setTimeout(() => {
            submitSpeech();
          }, timeoutMs);
        }
      };

      recognition.onerror = (ev) => {
        if (ev.error === 'not-allowed') {
          setErrorMsg('Microphone permission denied. Please allow microphone access to speak.');
        }
      };

      recognition.onend = () => {
        if (callActiveRef.current && !micMutedRef.current && !isSpeakingRef.current) {
          setTimeout(() => {
            if (callActiveRef.current && !micMutedRef.current && !isSpeakingRef.current) {
              startListening();
            }
          }, 80);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      setErrorMsg('Unable to start microphone.');
    }
  }

  function submitSpeech() {
    clearSilenceTimer();
    if (isSubmittingRef.current || isSpeakingRef.current) return;
    const msg = speechFragmentsRef.current.join(' ').replace(/\s+/g, ' ').trim();
    speechFragmentsRef.current = [];
    if (!msg) return;

    const nowMs = Date.now();
    if (lastSubmittedRef.current.text === msg && nowMs - lastSubmittedRef.current.time < 1500) return;
    lastSubmittedRef.current = { text: msg, time: nowMs };

    isSubmittingRef.current = true;
    handleUserTurn(msg);
  }

  async function handleUserTurn(text) {
    stopSpeaking();
    setVoiceState('Thinking');
    try {
      const sid = sessionIdRef.current;
      if (!sid) return;
      const res = await sendCallMessage(sid, text);
      if (res.detected_language && res.detected_language !== languageRef.current) {
        languageRef.current = res.detected_language;
      }
      if (res.call_ended) {
        speakResponse(res.reply, () => {
          handleEndCall();
        });
      } else {
        speakResponse(res.reply);
      }
    } catch {
      setErrorMsg('Connection delay. Please try speaking again.');
      if (callActiveRef.current && !micMutedRef.current) {
        setVoiceState('Listening');
        startListening();
      }
    } finally {
      isSubmittingRef.current = false;
    }
  }

  async function handleStartCall() {
    setErrorMsg('');
    endingCallRef.current = false;
    setVoiceState('Connecting');

    if (!currentAudioRef.current) currentAudioRef.current = new Audio();
    try {
      currentAudioRef.current.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
      currentAudioRef.current.play().catch(() => {});
    } catch {}

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const actx = new AudioCtx();
        const src = actx.createMediaStreamSource(stream);
        const analyser = actx.createAnalyser();
        analyser.fftSize = 128;
        src.connect(analyser);
        audioCtxRef.current = actx;
        analyserRef.current = analyser;
      }
    } catch {
      setErrorMsg('Microphone access is required for voice conversation.');
      setVoiceState('Ready');
      return;
    }

    try {
      const res = await startCall({ language: 'English' });
      sessionIdRef.current = res.session_id;
      callActiveRef.current = true;
      setCallActive(true);
      speakResponse(res.greeting);
    } catch {
      cleanupMediaAndRecognition();
      setErrorMsg('Unable to connect to DreamSpace voice service.');
      setVoiceState('Ready');
    }
  }

  async function handleEndCall() {
    if (endingCallRef.current) return;
    endingCallRef.current = true;
    callActiveRef.current = false;
    setCallActive(false);
    setVoiceState('Ready');
    stopSpeaking();
    cleanupMediaAndRecognition();

    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid) {
      try {
        await endCall(sid);
      } catch {}
    }
  }

  const orbScale =
    voiceState === 'Speaking'
      ? 'scale-110 shadow-[0_0_95px_rgba(99,102,241,0.65)]'
      : voiceState === 'Listening'
      ? 'scale-105 shadow-[0_0_75px_rgba(59,130,246,0.5)]'
      : voiceState === 'Thinking' || voiceState === 'Connecting'
      ? 'scale-95 animate-pulse shadow-[0_0_60px_rgba(139,92,246,0.45)]'
      : 'scale-100 shadow-[0_0_45px_rgba(59,130,246,0.28)]';

  return (
    <div className="min-h-screen w-full bg-[#05070D] text-white flex flex-col items-center justify-between px-6 py-8 select-none overflow-hidden relative">
      {/* Subtle Ambient Background Glow */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(59,130,246,0.12)_0%,rgba(139,92,246,0.06)_35%,transparent_70%)]" />

      {/* Minimal Branding Header */}
      <header className="relative z-10 text-center pt-2">
        <div className="text-xs font-medium tracking-[0.25em] uppercase text-blue-300/80">
          DreamSpace Properties
        </div>
        <h1 className="text-lg sm:text-xl font-light tracking-wide text-white/95 mt-1">
          EstateVoice AI
        </h1>
      </header>

      {/* Center Animated Voice Orb + Real-Time Waveform */}
      <main className="relative z-10 flex flex-col items-center justify-center flex-1 w-full max-w-md">
        <div
          onClick={() => {
            if (callActive && voiceState === 'Speaking') {
              stopSpeaking();
              if (!micMutedRef.current) {
                setVoiceState('Listening');
                startListening();
              }
            }
          }}
          title={voiceState === 'Speaking' ? 'Tap to interrupt' : undefined}
          className={`relative w-48 h-48 sm:w-64 sm:h-64 rounded-full transition-all duration-500 ease-out flex items-center justify-center ${
            voiceState === 'Speaking' ? 'cursor-pointer' : ''
          } ${orbScale}`}
          style={{
            background:
              'radial-gradient(circle at 35% 30%, #93C5FD 0%, #3B82F6 32%, #6366F1 62%, #4C1D95 100%)',
          }}
        >
          <div className="absolute inset-2 rounded-full bg-gradient-to-tr from-blue-400/20 via-transparent to-purple-300/30 blur-md animate-spin" style={{ animationDuration: '12s' }} />
          <div className="absolute inset-0 rounded-full ring-1 ring-white/20" />
        </div>

        {/* Status Indicator */}
        <div className="mt-8 text-sm font-medium tracking-widest uppercase text-slate-300/90">
          {voiceState}
        </div>

        {/* Real-Time Audio Waveform */}
        <canvas
          ref={canvasRef}
          width={280}
          height={44}
          className="mt-4 w-70 h-11 opacity-90"
        />

        {/* Minimal Error Message */}
        {errorMsg && (
          <div className="mt-5 px-4 py-2.5 rounded-full bg-red-500/10 border border-red-400/25 text-red-200 text-xs flex items-center gap-2 max-w-sm text-center">
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-red-300" />
            <span>{errorMsg}</span>
          </div>
        )}
      </main>

      {/* Voice Controls */}
      <footer className="relative z-10 pb-4 flex items-center justify-center gap-5">
        {!callActive ? (
          <button
            onClick={handleStartCall}
            disabled={voiceState === 'Connecting'}
            className="px-8 py-4 rounded-full bg-gradient-to-r from-blue-500 to-purple-600 hover:from-blue-400 hover:to-purple-500 text-white font-medium text-sm tracking-wide shadow-[0_0_35px_rgba(59,130,246,0.4)] transition-all duration-300 flex items-center gap-3 disabled:opacity-60"
          >
            <Phone className="w-4 h-4" />
            <span>{voiceState === 'Connecting' ? 'Connecting...' : 'Start Conversation'}</span>
          </button>
        ) : (
          <>
            <button
              onClick={() => setMicMuted((m) => !m)}
              aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
              title={micMuted ? 'Unmute microphone' : 'Mute microphone'}
              className={`w-14 h-14 rounded-full flex items-center justify-center border transition-all ${
                micMuted
                  ? 'bg-red-500/20 border-red-400/40 text-red-200'
                  : 'bg-white/10 hover:bg-white/15 border-white/15 text-white'
              }`}
            >
              {micMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>

            <button
              onClick={() => setSpeakerMuted((s) => !s)}
              aria-label={speakerMuted ? 'Unmute speaker' : 'Mute speaker'}
              title={speakerMuted ? 'Unmute speaker' : 'Mute speaker'}
              className={`w-14 h-14 rounded-full flex items-center justify-center border transition-all ${
                speakerMuted
                  ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                  : 'bg-white/10 hover:bg-white/15 border-white/15 text-white'
              }`}
            >
              {speakerMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </button>

            <button
              onClick={handleEndCall}
              aria-label="End call"
              title="End call"
              className="w-14 h-14 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center shadow-[0_0_25px_rgba(220,38,38,0.45)] transition-all"
            >
              <PhoneOff className="w-5 h-5" />
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
