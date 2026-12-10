import type { SpeechLanguage, VoiceSettings } from '../shared/types';

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  ttsEnabled: true,
  continuousMode: false,
  wakeWordEnabled: false,
  language: 'en-US',
  speechRate: 1.0,
  speechVolume: 0.9,
};

const VOICE_STORAGE_KEY = 'openultron_voice_settings_v1';

export function loadVoiceSettings(): VoiceSettings {
  if (typeof window === 'undefined') return DEFAULT_VOICE_SETTINGS;
  try {
    const raw = window.localStorage.getItem(VOICE_STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>;
    return {
      ttsEnabled: typeof parsed.ttsEnabled === 'boolean' ? parsed.ttsEnabled : DEFAULT_VOICE_SETTINGS.ttsEnabled,
      continuousMode:
        typeof parsed.continuousMode === 'boolean'
          ? parsed.continuousMode
          : DEFAULT_VOICE_SETTINGS.continuousMode,
      wakeWordEnabled: false, // Never auto-activate microphone recording on page load without explicit user action
      language: parsed.language === 'ta-IN' ? 'ta-IN' : 'en-US',
      speechRate:
        typeof parsed.speechRate === 'number'
          ? Math.min(1.6, Math.max(0.7, parsed.speechRate))
          : DEFAULT_VOICE_SETTINGS.speechRate,
      speechVolume:
        typeof parsed.speechVolume === 'number'
          ? Math.min(1.0, Math.max(0, parsed.speechVolume))
          : DEFAULT_VOICE_SETTINGS.speechVolume,
    };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

export function saveVoiceSettings(settings: VoiceSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      VOICE_STORAGE_KEY,
      JSON.stringify({
        ...settings,
        wakeWordEnabled: false, // Require explicit user activation per session for mic safety
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export interface WakeWordMatchResult {
  matched: boolean;
  command: string;
}

const WAKE_WORD_REGEX =
  /^(?:ok(?:ay)?\s+|hi\s+|hello\s+|hey\s+)?(?:hey|hi|ok(?:ay)?)\s+(?:ultron|altron|ultra|ultran|electron)(?:[\s,:;.!?-]+(.*))?$/i;

const EMBEDDED_WAKE_WORD_REGEX =
  /\b(?:hey|hi|ok(?:ay)?)\s+(?:ultron|altron|ultra|ultran)(?:[\s,:;.!?-]+(.*))?$/i;

export function extractWakeWordCommand(transcript: string): WakeWordMatchResult {
  const cleaned = transcript.trim();
  if (!cleaned) return { matched: false, command: '' };

  const direct = cleaned.match(WAKE_WORD_REGEX);
  if (direct) {
    return { matched: true, command: (direct[1] ?? '').trim() };
  }

  const embedded = cleaned.match(EMBEDDED_WAKE_WORD_REGEX);
  if (embedded) {
    return { matched: true, command: (embedded[1] ?? '').trim() };
  }

  return { matched: false, command: cleaned };
}

export type LocalVoiceShortcut =
  | { type: 'stop_speaking' }
  | { type: 'repeat_last_response' }
  | { type: 'mute_mic' };

export function matchLocalVoiceShortcut(transcript: string): LocalVoiceShortcut | null {
  const normalized = transcript
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, '');

  if (
    normalized === 'stop speaking' ||
    normalized === 'stop talking' ||
    normalized === 'ultron stop speaking' ||
    normalized === 'ultron stop talking' ||
    normalized === 'be quiet'
  ) {
    return { type: 'stop_speaking' };
  }

  if (
    normalized === 'repeat' ||
    normalized === 'repeat last response' ||
    normalized === 'repeat that' ||
    normalized === 'say that again'
  ) {
    return { type: 'repeat_last_response' };
  }

  if (normalized === 'mute mic' || normalized === 'mute microphone') {
    return { type: 'mute_mic' };
  }

  return null;
}

export function sanitizeSpeechText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[*_~#>]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitIntoSpeechChunks(text: string, maxLen = 190): string[] {
  const cleaned = sanitizeSpeechText(text);
  if (!cleaned) return [];
  const sentences = cleaned.split(/(?<=[.!?।])\s+/);
  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (!sentence) continue;
    if ((current + ' ' + sentence).trim().length <= maxLen) {
      current = (current ? `${current} ` : '') + sentence;
    } else {
      if (current) chunks.push(current);
      if (sentence.length <= maxLen) {
        current = sentence;
      } else {
        const words = sentence.split(/\s+/);
        let sub = '';
        for (const word of words) {
          if ((sub + ' ' + word).trim().length <= maxLen) {
            sub = (sub ? `${sub} ` : '') + word;
          } else {
            if (sub) chunks.push(sub);
            sub = word;
          }
        }
        current = sub;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function playListeningChime(type: 'start' | 'wake' = 'start'): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const now = ctx.currentTime;
    if (type === 'wake') {
      osc.frequency.setValueAtTime(587.33, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
    } else {
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.exponentialRampToValueAtTime(659.25, now + 0.11);
    }
    gain.gain.setValueAtTime(0.05, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
    osc.onended = () => {
      void ctx.close().catch(() => undefined);
    };
  } catch {
    // Ignore audio context autoplay errors
  }
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function isBrowserSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

let activeSpeakSessionId = 0;

export function stopSpeechPlayback(): void {
  activeSpeakSessionId += 1;
  if (isSpeechSynthesisSupported()) {
    window.speechSynthesis.cancel();
  }
}

export function speakText(params: {
  text: string;
  language: SpeechLanguage;
  rate: number;
  volume: number;
  onStart?: () => void;
  onEnd?: () => void;
}): void {
  if (!isSpeechSynthesisSupported()) {
    params.onEnd?.();
    return;
  }

  const containsTamilScript = /[\u0B80-\u0BFF]/.test(params.text);
  const targetLang = containsTamilScript ? 'ta-IN' : params.language;
  const chunks = splitIntoSpeechChunks(params.text);
  if (chunks.length === 0) {
    params.onEnd?.();
    return;
  }

  window.speechSynthesis.cancel();
  const sessionId = ++activeSpeakSessionId;

  const voices = window.speechSynthesis.getVoices();
  const langPrefix = targetLang.split('-')[0].toLowerCase();
  const preferredVoice =
    voices.find((v) => v.lang.toLowerCase() === targetLang.toLowerCase()) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix)) ||
    null;

  params.onStart?.();
  let idx = 0;

  const speakNext = () => {
    if (sessionId !== activeSpeakSessionId) {
      return;
    }
    if (idx >= chunks.length) {
      params.onEnd?.();
      return;
    }

    const utterance = new SpeechSynthesisUtterance(chunks[idx]);
    utterance.lang = targetLang;
    utterance.rate = Math.min(1.6, Math.max(0.7, params.rate));
    utterance.volume = Math.min(1.0, Math.max(0, params.volume));
    if (preferredVoice) {
      utterance.voice = preferredVoice;
    }
    idx += 1;

    utterance.onend = () => {
      speakNext();
    };
    utterance.onerror = () => {
      if (sessionId === activeSpeakSessionId) {
        params.onEnd?.();
      }
    };

    window.speechSynthesis.speak(utterance);
  };

  speakNext();
}

export interface BrowserCaptureController {
  engine: 'web_speech' | 'server_audio';
  stop: () => void;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function startRecordedAudioCapture(options: {
  language: SpeechLanguage;
  onStatus?: (status: string) => void;
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
  onEnd?: () => void;
}): Promise<BrowserCaptureController> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is not available in this browser.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const mimeType =
    typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: BlobPart[] = [];
  let stopped = false;

  // Silence auto-stop detection via Web Audio AnalyserNode
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  let audioCtx: AudioContext | null = null;
  let silenceTimer: number | null = null;
  let hardStopTimer: number | null = null;

  const cleanupAudio = () => {
    if (silenceTimer !== null) window.clearInterval(silenceTimer);
    if (hardStopTimer !== null) window.clearTimeout(hardStopTimer);
    stream.getTracks().forEach((track) => track.stop());
    if (audioCtx) {
      void audioCtx.close().catch(() => undefined);
      audioCtx = null;
    }
  };

  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  recorder.onstop = async () => {
    cleanupAudio();
    const blob = new Blob(chunks, { type: mimeType.split(';')[0] || 'audio/webm' });
    if (blob.size < 600) {
      options.onEnd?.();
      return;
    }
    try {
      options.onStatus?.('Transcribing voice audio...');
      const audioBase64 = await blobToBase64(blob);
      const resp = await fetch('/api/voice/transcribe', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          mimeType: blob.type || 'audio/webm',
          language: options.language,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as { transcript?: string; error?: string };
      if (!resp.ok) {
        throw new Error(data.error || 'Server voice transcription failed');
      }
      if (data.transcript?.trim()) {
        options.onTranscript(data.transcript.trim());
      }
    } catch (err) {
      options.onError(err instanceof Error ? err.message : 'Unable to transcribe audio');
    } finally {
      options.onEnd?.();
    }
  };

  if (AudioCtx) {
    try {
      audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.fftSize);
      let heardSpeech = false;
      let silenceMs = 0;

      silenceTimer = window.setInterval(() => {
        if (stopped) return;
        analyser.getByteTimeDomainData(buffer);
        let sumSq = 0;
        for (let i = 0; i < buffer.length; i += 1) {
          const centered = (buffer[i] - 128) / 128;
          sumSq += centered * centered;
        }
        const rms = Math.sqrt(sumSq / buffer.length);
        if (rms > 0.028) {
          heardSpeech = true;
          silenceMs = 0;
        } else if (heardSpeech) {
          silenceMs += 150;
          if (silenceMs >= 1650) {
            stop();
          }
        }
      }, 150);
    } catch {
      // Proceed with manual stop if AudioContext fails
    }
  }

  hardStopTimer = window.setTimeout(() => {
    stop();
  }, 15000);

  recorder.start(200);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      cleanupAudio();
    }
  };

  return { engine: 'server_audio', stop };
}

export async function startWebSpeechCapture(options: {
  language: SpeechLanguage;
  continuous: boolean;
  onInterim?: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (errorCode: string, message: string) => void;
  onEnd?: () => void;
}): Promise<BrowserCaptureController> {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionInstanceLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstanceLike;
  };
  const RecognitionCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!RecognitionCtor) {
    throw new Error('SpeechRecognition API is not supported in this browser.');
  }

  const recognition = new RecognitionCtor();
  recognition.lang = options.language;
  recognition.continuous = options.continuous;
  recognition.interimResults = true;

  let manualStopped = false;

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const text = result[0]?.transcript ?? '';
      if (result.isFinal) {
        if (text.trim()) {
          options.onFinal(text.trim());
        }
      } else {
        interim += text;
      }
    }
    options.onInterim?.(interim.trim());
  };

  recognition.onerror = (event) => {
    if (manualStopped) return;
    const code = event.error || 'unknown';
    if (code === 'no-speech' && options.continuous) {
      return;
    }
    const readable =
      code === 'not-allowed' || code === 'service-not-allowed'
        ? 'Microphone permission was blocked or speech service unavailable.'
        : code === 'network'
          ? 'Browser speech recognition service failed; switching to audio fallback.'
          : `Speech recognition error (${code})`;
    options.onError(code, readable);
  };

  recognition.onend = () => {
    if (!manualStopped) {
      options.onEnd?.();
    }
  };

  recognition.start();

  return {
    engine: 'web_speech',
    stop: () => {
      manualStopped = true;
      try {
        recognition.stop();
      } catch {
        // Ignore already-stopped recognition
      }
    },
  };
}
