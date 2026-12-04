import React, { useState, useEffect, useRef } from 'react';
import {
  Building2,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Phone,
  PhoneOff,
  AlertCircle,
  RefreshCw,
  Sun,
  Moon
} from 'lucide-react';
import {
  startCall,
  sendCallMessage,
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

export default function CustomerVoice({ darkMode, setDarkMode }) {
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
  const speakSafetyTimerRef = useRef(null);

  const canvasRef = useRef(null);
  const audioCtxRef = useRef(null);
  const analyserRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const animFrameRef = useRef(null);
  const voiceStateRef = useRef('Ready');
  const darkModeRef = useRef(darkMode);

  useEffect(() => {
    voiceStateRef.current = voiceState;
  }, [voiceState]);

  useEffect(() => {
    darkModeRef.current = darkMode;
  }, [darkMode]);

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
      stopSpeaking();
      cleanupMediaAndRecognition();
    };
  }, []);

  function clearSilenceTimer() {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }

  function clearSpeakSafetyTimer() {
    if (speakSafetyTimerRef.current) {
      clearTimeout(speakSafetyTimerRef.current);
      speakSafetyTimerRef.current = null;
    }
  }

  function cleanupMediaAndRecognition() {
    clearSilenceTimer();
    clearSpeakSafetyTimer();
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

        const bars = 28;
        const barWidth = 6;
        const gap = (w - bars * barWidth) / (bars - 1);
        const state = voiceStateRef.current;
        const now = performance.now() * 0.004;
        const isDark = darkModeRef.current;

        let freqData = null;
        if (state === 'Listening' && analyserRef.current && !micMutedRef.current) {
          freqData = new Uint8Array(analyserRef.current.frequencyBinCount);
          analyserRef.current.getByteFrequencyData(freqData);
        }

        const barColor =
          state === 'Speaking'
            ? '#B4A7FF'
            : state === 'Listening'
            ? '#B8F4B8'
            : state === 'Thinking' || state === 'Connecting'
            ? '#FFDE59'
            : isDark
            ? '#E5E5E5'
            : '#111111';

        for (let i = 0; i < bars; i++) {
          let amp = 0.1;
          if (state === 'Listening' && freqData) {
            const idx = Math.min(freqData.length - 1, Math.floor((i / bars) * (freqData.length * 0.6)));
            amp = Math.max(0.12, freqData[idx] / 255);
          } else if (state === 'Speaking' && !speakerMutedRef.current) {
            amp = 0.28 + 0.58 * Math.abs(Math.sin(now * 2.3 + i * 0.48) * Math.cos(now * 1.15 - i * 0.2));
          } else if (state === 'Thinking' || state === 'Connecting') {
            amp = 0.18 + 0.2 * Math.sin(now * 2.0 + i * 0.4);
          } else {
            amp = 0.08 + 0.04 * Math.sin(now + i * 0.35);
          }

          const barH = Math.max(6, amp * (h * 0.85));
          const x = i * (barWidth + gap);
          const y = (h - barH) / 2;

          ctx.fillStyle = barColor;
          ctx.strokeStyle = isDark ? '#E5E5E5' : '#111111';
          ctx.lineWidth = 1.5;
          ctx.fillRect(x, y, barWidth, barH);
          ctx.strokeRect(x, y, barWidth, barH);
        }
      }
      animFrameRef.current = requestAnimationFrame(draw);
    };
    animFrameRef.current = requestAnimationFrame(draw);
  }

  function stopSpeaking() {
    speakRequestIdRef.current += 1;
    clearSpeakSafetyTimer();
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
    clearSpeakSafetyTimer();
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

    let finished = false;
    const cleanupAndResume = () => {
      if (finished || speakRequestIdRef.current !== reqId) return;
      finished = true;
      clearSpeakSafetyTimer();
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

    // Guarantee UI never freezes in Speaking state even if browser blocks autoplay or stream stalls
    speakSafetyTimerRef.current = setTimeout(() => {
      cleanupAndResume();
    }, 22000);

    try {
      const canStreamMSE =
        typeof window !== 'undefined' &&
        'MediaSource' in window &&
        MediaSource.isTypeSupported('audio/mpeg');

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

          const streamResult = await new Promise((resolve) => {
            mediaSource.addEventListener('sourceopen', async () => {
              let sb;
              try {
                sb = mediaSource.addSourceBuffer('audio/mpeg');
              } catch {
                resolve({ ok: false, bytes: 0 });
                return;
              }
              const reader = res.body.getReader();
              const queue = [];
              let doneReading = false;
              let started = false;
              let totalBytes = 0;

              const pump = () => {
                if (speakRequestIdRef.current !== reqId || sb.updating) return;
                if (queue.length > 0) {
                  try { sb.appendBuffer(queue.shift()); } catch {}
                } else if (doneReading && mediaSource.readyState === 'open') {
                  try { mediaSource.endOfStream(); } catch {}
                  resolve({ ok: totalBytes > 0 && started, bytes: totalBytes });
                }
              };
              sb.addEventListener('updateend', pump);

              try {
                while (true) {
                  const { done, value } = await reader.read();
                  if (speakRequestIdRef.current !== reqId) {
                    reader.cancel().catch(() => {});
                    resolve({ ok: false, bytes: totalBytes });
                    break;
                  }
                  if (done) {
                    doneReading = true;
                    pump();
                    break;
                  }
                  if (value && value.byteLength > 0) {
                    totalBytes += value.byteLength;
                    queue.push(value);
                    pump();
                    if (!started) {
                      started = true;
                      try {
                        await audio.play();
                      } catch {
                        started = false;
                      }
                    }
                  }
                }
              } catch {
                resolve({ ok: false, bytes: totalBytes });
              }
            }, { once: true });
          });

          if (streamResult.ok) return;
          URL.revokeObjectURL(audioUrl);
          if (streamResult.bytes === 0) {
            // Try non-streaming fallback if stream yielded 0 bytes
            const blob = await synthesizeSpeech(cleaned, languageRef.current, abortCtrl.signal);
            if (!blob || blob.size === 0 || speakRequestIdRef.current !== reqId) {
              cleanupAndResume();
              return;
            }
            const blobUrl = URL.createObjectURL(blob);
            audio.src = blobUrl;
            audio.onended = () => { URL.revokeObjectURL(blobUrl); cleanupAndResume(); };
            audio.onerror = () => { URL.revokeObjectURL(blobUrl); cleanupAndResume(); };
            await audio.play();
            return;
          }
          cleanupAndResume();
          return;
        }
      }

      const blob = await synthesizeSpeech(cleaned, languageRef.current, abortCtrl.signal);
      if (!blob || blob.size === 0 || speakRequestIdRef.current !== reqId || (!callActiveRef.current && !onEndCallback)) {
        cleanupAndResume();
        return;
      }
      const audioUrl = URL.createObjectURL(blob);
      const audio = currentAudioRef.current;
      audio.src = audioUrl;
      audio.onended = () => { URL.revokeObjectURL(audioUrl); cleanupAndResume(); };
      audio.onerror = () => { URL.revokeObjectURL(audioUrl); cleanupAndResume(); };
      await audio.play();
    } catch (err) {
      if (err?.name !== 'AbortError') {
        console.warn('Voice TTS fallback/error:', err);
      }
      cleanupAndResume();
    }
  }

  function startListening() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setErrorMsg('Browser speech recognition requires Chrome or Edge.');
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
        if (!isSpeakingRef.current && callActiveRef.current) {
          setVoiceState('Listening');
        }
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
          setErrorMsg('Microphone permission denied. Please allow microphone access.');
        } else if (ev.error === 'audio-capture') {
          setErrorMsg('No active microphone detected.');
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
      setErrorMsg('Unable to initialize microphone recognition.');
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
    setErrorMsg('');
    setVoiceState('Thinking');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const sid = sessionIdRef.current;
      if (!sid) throw new Error('No active session');
      const res = await sendCallMessage(sid, text, controller.signal);
      clearTimeout(timeout);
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
      clearTimeout(timeout);
      setErrorMsg('Connection delay. Please speak again or retry.');
      if (callActiveRef.current && !micMutedRef.current) {
        setVoiceState('Listening');
        startListening();
      } else {
        setVoiceState('Ready');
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
      await currentAudioRef.current.play().catch(() => {});
    } catch {}

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const actx = new AudioCtx();
        if (actx.state === 'suspended') {
          await actx.resume().catch(() => {});
        }
        const src = actx.createMediaStreamSource(stream);
        const analyser = actx.createAnalyser();
        analyser.fftSize = 128;
        src.connect(analyser);
        audioCtxRef.current = actx;
        analyserRef.current = analyser;
      }
    } catch {
      setErrorMsg('Microphone permission is required to start the voice conversation.');
      setVoiceState('Ready');
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await startCall({ language: 'English' }, controller.signal);
      clearTimeout(timeout);
      sessionIdRef.current = res.session_id;
      callActiveRef.current = true;
      setCallActive(true);
      speakResponse(res.greeting);
    } catch {
      clearTimeout(timeout);
      cleanupMediaAndRecognition();
      setErrorMsg('Unable to connect to DreamSpace voice backend.');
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

  const orbBg =
    voiceState === 'Speaking'
      ? 'bg-[#B4A7FF] scale-105'
      : voiceState === 'Listening'
      ? 'bg-[#B8F4B8] scale-105'
      : voiceState === 'Thinking' || voiceState === 'Connecting'
      ? 'bg-[#FFDE59] animate-pulse'
      : 'bg-[#FFFFFF] dark:bg-[#1E1E1E]';

  const statusBadgeBg =
    voiceState === 'Speaking'
      ? 'bg-[#B4A7FF] text-[#111111]'
      : voiceState === 'Listening'
      ? 'bg-[#B8F4B8] text-[#111111]'
      : voiceState === 'Thinking' || voiceState === 'Connecting'
      ? 'bg-[#FFDE59] text-[#111111]'
      : 'bg-white dark:bg-[#1E1E1E] text-[#111111] dark:text-[#F5F5F5]';

  return (
    <div className={`min-h-screen w-full bg-neo-grid bg-[#FFFDF5] dark:bg-[#121212] text-[#111111] dark:text-[#F5F5F5] font-sans flex flex-col justify-between px-6 py-6 select-none ${darkMode ? 'dark' : ''}`}>
      {/* Minimal Branding + Theme Toggle */}
      <header className="w-full max-w-4xl mx-auto flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-md bg-[#FFDE59] flex items-center justify-center border-2 border-[#111111] dark:border-[#E5E5E5] shadow-[2px_2px_0px_#111111] dark:shadow-[2px_2px_0px_#E5E5E5]">
            <Building2 className="w-5 h-5 text-[#111111]" />
          </div>
          <div>
            <div className="font-heading font-black text-base sm:text-lg tracking-tight flex items-center gap-1.5">
              DreamSpace Properties
              <span className="neo-badge bg-[#B4A7FF] text-[#111111]">AI</span>
            </div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[#111111]/70 dark:text-[#B3B3B3] font-bold">
              EstateVoice Assistant
            </div>
          </div>
        </div>

        {setDarkMode && (
          <button
            onClick={() => setDarkMode(!darkMode)}
            className="neo-btn bg-white dark:bg-[#1E1E1E] text-[#111111] dark:text-[#F5F5F5] p-2.5"
            aria-label="Toggle theme"
            title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            {darkMode ? <Sun className="w-4 h-4 text-[#FFDE59]" /> : <Moon className="w-4 h-4" />}
          </button>
        )}
      </header>

      {/* Center Animated Voice Orb + Real-Time Waveform */}
      <main className="flex-1 flex flex-col items-center justify-center w-full max-w-md mx-auto py-8">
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
          className={`w-44 h-44 sm:w-56 sm:h-56 rounded-full border-2 border-[#111111] dark:border-[#E5E5E5] shadow-[6px_6px_0px_#111111] dark:shadow-[6px_6px_0px_#E5E5E5] transition-all duration-300 flex items-center justify-center ${
            voiceState === 'Speaking' ? 'cursor-pointer' : ''
          } ${orbBg}`}
        >
          <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-white/80 dark:bg-[#121212]/80 border-2 border-[#111111] dark:border-[#E5E5E5] flex items-center justify-center">
            <Mic className="w-8 h-8 sm:w-10 sm:h-10 text-[#111111] dark:text-[#F5F5F5]" />
          </div>
        </div>

        <div className={`mt-7 neo-badge text-xs px-4 py-1.5 ${statusBadgeBg}`}>
          {voiceState}
        </div>

        <canvas
          ref={canvasRef}
          width={280}
          height={44}
          className="mt-5 w-[280px] h-11"
        />

        {errorMsg && (
          <div className="mt-5 neo-card bg-[#FF8A80]/25 dark:bg-[#FF8A80]/15 px-4 py-2.5 flex items-center gap-3 text-xs font-mono font-bold max-w-sm">
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-[#111111] dark:text-[#FF8A80]" />
            <span className="flex-1">{errorMsg}</span>
            {!callActive && (
              <button
                onClick={handleStartCall}
                className="neo-btn neo-btn-yellow px-2.5 py-1 text-[10px] uppercase flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                Retry
              </button>
            )}
          </div>
        )}
      </main>

      {/* Voice Controls */}
      <footer className="pb-4 flex items-center justify-center gap-4">
        {!callActive ? (
          <button
            onClick={handleStartCall}
            disabled={voiceState === 'Connecting'}
            className="neo-btn neo-btn-yellow px-7 py-3.5 text-sm uppercase tracking-wide flex items-center gap-2.5 disabled:opacity-60"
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
              className={`neo-btn p-4 ${
                micMuted ? 'bg-[#FF8A80] text-[#111111]' : 'neo-btn-white'
              }`}
            >
              {micMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>

            <button
              onClick={() => setSpeakerMuted((s) => !s)}
              aria-label={speakerMuted ? 'Unmute speaker' : 'Mute speaker'}
              title={speakerMuted ? 'Unmute speaker' : 'Mute speaker'}
              className={`neo-btn p-4 ${
                speakerMuted ? 'bg-[#FFDE59] text-[#111111]' : 'neo-btn-white'
              }`}
            >
              {speakerMuted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </button>

            <button
              onClick={handleEndCall}
              aria-label="End call"
              title="End call"
              className="neo-btn bg-[#FF8A80] hover:bg-[#ff7066] text-[#111111] px-6 py-4 text-xs uppercase tracking-wider flex items-center gap-2"
            >
              <PhoneOff className="w-4 h-4" />
              <span>End Call</span>
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
