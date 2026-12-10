import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  Check,
  Clock,
  Ear,
  Inbox,
  Loader2,
  Mail,
  Mic,
  MicOff,
  Radio,
  RotateCcw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { GoogleSessionSnapshot } from '../lib/googleAuth';
import {
  extractWakeWordCommand,
  isBrowserSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  loadVoiceSettings,
  matchLocalVoiceShortcut,
  playListeningChime,
  saveVoiceSettings,
  speakText,
  startRecordedAudioCapture,
  startWebSpeechCapture,
  stopSpeechPlayback,
  type BrowserCaptureController,
} from '../lib/voiceEngine';
import type {
  AIProviderPublicState,
  AssistantChatMessage,
  BootstrapResponse,
  CalendarEventItem,
  EmailMessageSummary,
  PendingActionPayload,
  SimulationMode,
  SpeechLanguage,
  UIControlAction,
  VoiceSettings,
} from '../shared/types';
import { UltronOrb, type OrbMode } from './UltronOrb';

interface CommandHudProps {
  bootstrap: BootstrapResponse;
  googleSession: GoogleSessionSnapshot;
  onNavigate: (tab: 'hud' | 'providers' | 'accounts' | 'activity') => void;
  onOpenWizard: () => void;
  onRefreshBootstrap: () => Promise<void>;
}

const EXAMPLE_COMMANDS = [
  'Hey Ultron, how are you?',
  'Check my emails.',
  'Open AI providers settings.',
  'Schedule a meeting tomorrow at 10 AM.',
];

type ListeningMode = 'off' | 'command' | 'wake';

export function CommandHud({
  bootstrap,
  googleSession,
  onNavigate,
  onOpenWizard,
  onRefreshBootstrap,
}: CommandHudProps) {
  const [messages, setMessages] = useState<AssistantChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'OpenUltron Core online. Type or use the microphone to talk in English or Tamil, enable "Hey Ultron" wake word, inspect or draft emails and calendar events, or control app settings by voice.',
      timestamp: new Date().toISOString(),
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [simulationMode, setSimulationMode] = useState<SimulationMode>('none');
  const [liveStatus, setLiveStatus] = useState<string | null>(null);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [editedActionBodies, setEditedActionBodies] = useState<Record<string, string>>({});

  // Voice & Wake Word state
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(() => loadVoiceSettings());
  const [micMuted, setMicMuted] = useState(false);
  const [listeningMode, setListeningMode] = useState<ListeningMode>('off');
  const [wakeAwaitingCommand, setWakeAwaitingCommand] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const [recognitionEngine, setRecognitionEngine] = useState<'web_speech' | 'server_audio'>(() =>
    isBrowserSpeechRecognitionSupported() ? 'web_speech' : 'server_audio',
  );

  const [liveEmails, setLiveEmails] = useState<EmailMessageSummary[]>([]);
  const [liveEvents, setLiveEvents] = useState<CalendarEventItem[]>([]);
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);

  const feedEndRef = useRef<HTMLDivElement | null>(null);
  const captureRef = useRef<BrowserCaptureController | null>(null);
  const voiceSettingsRef = useRef(voiceSettings);
  const micMutedRef = useRef(micMuted);
  const sendingRef = useRef(sending);
  const isSpeakingRef = useRef(isSpeaking);
  const listeningModeRef = useRef<ListeningMode>(listeningMode);
  const wakeAwaitingCommandRef = useRef(wakeAwaitingCommand);
  const forceFallbackRef = useRef(false);
  const lastAssistantReplyRef = useRef<string>(messages[0]?.content ?? '');

  useEffect(() => {
    voiceSettingsRef.current = voiceSettings;
    saveVoiceSettings(voiceSettings);
  }, [voiceSettings]);

  useEffect(() => {
    micMutedRef.current = micMuted;
  }, [micMuted]);

  useEffect(() => {
    sendingRef.current = sending;
  }, [sending]);

  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  useEffect(() => {
    listeningModeRef.current = listeningMode;
  }, [listeningMode]);

  useEffect(() => {
    wakeAwaitingCommandRef.current = wakeAwaitingCommand;
  }, [wakeAwaitingCommand]);

  useEffect(() => {
    return () => {
      captureRef.current?.stop();
      stopSpeechPlayback();
    };
  }, []);

  const activeProvider: AIProviderPublicState | undefined = bootstrap.providers.find(
    (p) => p.id === bootstrap.defaultProvider,
  );
  const openRouterProvider: AIProviderPublicState | undefined = bootstrap.providers.find(
    (p) => p.id === 'openrouter',
  );
  const msConnected = bootstrap.microsoftStatus.connected;
  const googleConnected = googleSession.connected || bootstrap.googleStatus.connected;
  const anyAccountConnected = googleConnected || msConnected;

  const hasPendingApproval = messages.some((m) =>
    m.pendingActions?.some((a) => a.status === 'pending'),
  );
  const orbMode: OrbMode = sending
    ? 'thinking'
    : listeningMode !== 'off' && !micMuted
      ? 'listening'
      : isSpeaking
        ? 'speaking'
        : hasPendingApproval
          ? 'awaiting_approval'
          : activeProvider?.hasKey || activeProvider?.id === 'ollama'
            ? 'connected'
            : 'idle';

  const stopActiveCapture = useCallback(() => {
    if (captureRef.current) {
      captureRef.current.stop();
      captureRef.current = null;
    }
    setListeningMode('off');
    setWakeAwaitingCommand(false);
    setInterimTranscript('');
  }, []);

  const stopSpeakingNow = useCallback(() => {
    stopSpeechPlayback();
    setIsSpeaking(false);
  }, []);

  const resumePostReplyListeningRef = useRef<() => void>(() => {});

  const speakResponse = useCallback(
    (text: string, overrideForceSpeak = false) => {
      if (!text.trim()) {
        resumePostReplyListeningRef.current();
        return;
      }
      if (!overrideForceSpeak && !voiceSettingsRef.current.ttsEnabled) {
        resumePostReplyListeningRef.current();
        return;
      }
      if (!isSpeechSynthesisSupported()) {
        resumePostReplyListeningRef.current();
        return;
      }

      // Pause passive microphone capture during TTS playback to prevent acoustic echo loops
      if (captureRef.current) {
        captureRef.current.stop();
        captureRef.current = null;
        setListeningMode('off');
      }

      speakText({
        text,
        language: voiceSettingsRef.current.language,
        rate: voiceSettingsRef.current.speechRate,
        volume: voiceSettingsRef.current.speechVolume,
        onStart: () => {
          setIsSpeaking(true);
        },
        onEnd: () => {
          setIsSpeaking(false);
          resumePostReplyListeningRef.current();
        },
      });
    },
    [],
  );

  const repeatLastResponse = useCallback(() => {
    const text = lastAssistantReplyRef.current?.trim();
    if (!text) {
      setVoiceNotice('No previous Ultron response available to repeat yet.');
      return;
    }
    setVoiceNotice(null);
    speakResponse(text, true);
  }, [speakResponse]);

  const sendCommandRef = useRef<(promptText: string, fromVoice?: boolean) => Promise<void>>(
    async () => {},
  );

  const startVoiceListener = useCallback(
    async (requestedMode: 'command' | 'wake') => {
      if (micMutedRef.current) {
        setVoiceNotice('Microphone is muted. Unmute first to start listening.');
        return;
      }

      stopSpeakingNow();

      if (captureRef.current) {
        captureRef.current.stop();
        captureRef.current = null;
      }

      setVoiceNotice(null);
      setInterimTranscript('');
      setListeningMode(requestedMode);
      if (requestedMode === 'command') {
        playListeningChime('start');
      }

      const handleTranscript = (rawText: string) => {
        const trimmed = rawText.trim();
        if (!trimmed) return;

        // Instant local voice playback shortcuts
        const shortcut = matchLocalVoiceShortcut(trimmed);
        if (shortcut) {
          if (shortcut.type === 'stop_speaking') {
            stopSpeakingNow();
            setVoiceNotice('Stopped speech output.');
            return;
          }
          if (shortcut.type === 'repeat_last_response') {
            repeatLastResponse();
            return;
          }
          if (shortcut.type === 'mute_mic') {
            setMicMuted(true);
            stopActiveCapture();
            setVoiceNotice('Microphone muted.');
            return;
          }
        }

        const currentMode = listeningModeRef.current;
        if (currentMode === 'wake') {
          if (wakeAwaitingCommandRef.current) {
            setWakeAwaitingCommand(false);
            stopActiveCapture();
            void sendCommandRef.current(trimmed, true);
            return;
          }

          const wakeMatch = extractWakeWordCommand(trimmed);
          if (!wakeMatch.matched) {
            return;
          }
          playListeningChime('wake');
          if (wakeMatch.command.length > 0) {
            stopActiveCapture();
            void sendCommandRef.current(wakeMatch.command, true);
          } else {
            setWakeAwaitingCommand(true);
            setVoiceNotice('Wake word "Hey Ultron" detected — listening for your command...');
          }
          return;
        }

        // Single command capture (also strips optional "Hey Ultron" prefix if spoken)
        const wakeMatch = extractWakeWordCommand(trimmed);
        const finalCommand = wakeMatch.matched && wakeMatch.command ? wakeMatch.command : trimmed;
        stopActiveCapture();
        void sendCommandRef.current(finalCommand, true);
      };

      const startAudioFallback = async () => {
        try {
          setRecognitionEngine('server_audio');
          const ctrl = await startRecordedAudioCapture({
            language: voiceSettingsRef.current.language,
            onStatus: (status) => setVoiceNotice(status),
            onTranscript: (text) => {
              setVoiceNotice(null);
              handleTranscript(text);
            },
            onError: (msg) => {
              setVoiceNotice(msg);
              setListeningMode('off');
            },
            onEnd: () => {
              captureRef.current = null;
              if (listeningModeRef.current === 'command' && !sendingRef.current) {
                setListeningMode('off');
              } else if (
                voiceSettingsRef.current.wakeWordEnabled &&
                !micMutedRef.current &&
                !sendingRef.current &&
                !isSpeakingRef.current
              ) {
                void startVoiceListener('wake');
              }
            },
          });
          captureRef.current = ctrl;
        } catch (err) {
          setListeningMode('off');
          setVoiceNotice(
            err instanceof Error
              ? err.message
              : 'Microphone access was denied or unavailable.',
          );
        }
      };

      const canUseWebSpeech =
        isBrowserSpeechRecognitionSupported() && !forceFallbackRef.current;

      if (canUseWebSpeech) {
        try {
          setRecognitionEngine('web_speech');
          const ctrl = await startWebSpeechCapture({
            language: voiceSettingsRef.current.language,
            continuous: requestedMode === 'wake' || voiceSettingsRef.current.continuousMode,
            onInterim: (text) => setInterimTranscript(text),
            onFinal: (text) => {
              setInterimTranscript('');
              handleTranscript(text);
            },
            onError: (code, msg) => {
              if (code === 'not-allowed') {
                setVoiceNotice('Microphone permission denied. Allow mic access in your browser.');
                setListeningMode('off');
                setVoiceSettings((prev) => ({ ...prev, wakeWordEnabled: false }));
                return;
              }
              if (code === 'service-not-allowed' || code === 'network' || code === 'audio-capture') {
                forceFallbackRef.current = true;
                captureRef.current?.stop();
                captureRef.current = null;
                if (requestedMode === 'command') {
                  void startAudioFallback();
                } else {
                  setVoiceNotice(
                    'Browser live speech engine unavailable here; use the Mic button for Gemini audio transcription.',
                  );
                  setListeningMode('off');
                  setVoiceSettings((prev) => ({ ...prev, wakeWordEnabled: false }));
                }
                return;
              }
              if (code !== 'aborted' && code !== 'no-speech') {
                setVoiceNotice(msg);
              }
            },
            onEnd: () => {
              captureRef.current = null;
              setInterimTranscript('');
              if (
                voiceSettingsRef.current.wakeWordEnabled &&
                !micMutedRef.current &&
                !sendingRef.current &&
                !isSpeakingRef.current &&
                listeningModeRef.current === 'wake'
              ) {
                window.setTimeout(() => {
                  if (
                    voiceSettingsRef.current.wakeWordEnabled &&
                    !micMutedRef.current &&
                    !sendingRef.current &&
                    !isSpeakingRef.current
                  ) {
                    void startVoiceListener('wake');
                  }
                }, 250);
              } else if (listeningModeRef.current !== 'off') {
                setListeningMode('off');
              }
            },
          });
          captureRef.current = ctrl;
          return;
        } catch {
          forceFallbackRef.current = true;
        }
      }

      if (requestedMode === 'wake' && !isBrowserSpeechRecognitionSupported()) {
        setListeningMode('off');
        setVoiceSettings((prev) => ({ ...prev, wakeWordEnabled: false }));
        setVoiceNotice(
          'Continuous "Hey Ultron" wake word requires browser SpeechRecognition. Use the Mic button for Gemini English & Tamil voice capture.',
        );
        return;
      }

      await startAudioFallback();
    },
    [repeatLastResponse, stopActiveCapture, stopSpeakingNow],
  );

  useEffect(() => {
    resumePostReplyListeningRef.current = () => {
      if (micMutedRef.current || sendingRef.current) return;
      if (voiceSettingsRef.current.continuousMode) {
        void startVoiceListener('command');
      } else if (voiceSettingsRef.current.wakeWordEnabled) {
        void startVoiceListener('wake');
      }
    };
  }, [startVoiceListener]);

  const applyUiActions = useCallback(
    async (actions?: UIControlAction[]) => {
      if (!actions || actions.length === 0) return;
      for (const act of actions) {
        if (act.type === 'navigate') {
          onNavigate(act.tab);
        } else if (act.type === 'open_wizard') {
          onOpenWizard();
        } else if (act.type === 'switch_provider') {
          await onRefreshBootstrap().catch(() => undefined);
        } else if (act.type === 'stop_speaking') {
          stopSpeakingNow();
        } else if (act.type === 'repeat_last_response') {
          repeatLastResponse();
        }
      }
    },
    [onNavigate, onOpenWizard, onRefreshBootstrap, repeatLastResponse, stopSpeakingNow],
  );

  const loadWorkspacePreview = async () => {
    if (!anyAccountConnected) {
      setLiveEmails([]);
      setLiveEvents([]);
      return;
    }
    setLoadingWorkspace(true);
    try {
      const headers: Record<string, string> = {};
      if (googleSession.accessToken) {
        headers['Authorization'] = `Bearer ${googleSession.accessToken}`;
      }
      const [emailsRes, eventsRes] = await Promise.all([
        fetch('/api/workspace/emails', { headers, credentials: 'include' }),
        fetch('/api/workspace/events', { headers, credentials: 'include' }),
      ]);
      if (emailsRes.ok) {
        const d = (await emailsRes.json()) as { emails?: EmailMessageSummary[] };
        setLiveEmails(d.emails ?? []);
      }
      if (eventsRes.ok) {
        const d = (await eventsRes.json()) as { events?: CalendarEventItem[] };
        setLiveEvents(d.events ?? []);
      }
    } finally {
      setLoadingWorkspace(false);
    }
  };

  useEffect(() => {
    void loadWorkspacePreview();
  }, [googleConnected, msConnected, googleSession.accessToken]);

  const lastMessageContentLength = messages[messages.length - 1]?.content.length ?? 0;

  useEffect(() => {
    feedEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, lastMessageContentLength, liveStatus]);

  const sendCommand = async (promptText: string, fromVoice = false) => {
    const trimmed = promptText.trim();
    if (!trimmed || sending) return;

    // Interrupt any currently playing AI speech when a new command starts
    stopSpeakingNow();

    const now = Date.now();
    const userMsg: AssistantChatMessage = {
      id: `u_${now}`,
      role: 'user',
      content: trimmed,
      timestamp: new Date().toISOString(),
    };
    const assistantMsgId = `a_${now + 1}`;
    const placeholderAssistantMsg: AssistantChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      statusNotes: [],
    };

    const historyForRequest = messages
      .filter((m) => m.id !== 'welcome' && m.content.trim().length > 0)
      .slice(-12)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg, placeholderAssistantMsg]);
    setInput('');
    setSending(true);
    setStreamingMsgId(assistantMsgId);
    setLiveStatus('Connecting to AI provider...');

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 120000);
    let finalAssistantText = '';
    let receivedUiActions: UIControlAction[] = [];

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (googleSession.accessToken) {
        headers['X-Google-Access-Token'] = googleSession.accessToken;
      }

      const resp = await fetch('/api/assistant/command/stream', {
        method: 'POST',
        credentials: 'include',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          message: trimmed,
          history: historyForRequest,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          simulationMode,
        }),
      });

      const contentType = resp.headers.get('content-type') || '';
      if (!resp.ok || !contentType.includes('text/event-stream') || !resp.body) {
        const errData = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || `Assistant request failed (HTTP ${resp.status})`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let streamDone = false;
      let receivedContent = '';

      const processEventBlock = (block: string) => {
        const lines = block.split(/\r?\n/);
        let eventName = 'message';
        const dataLines: string[] = [];

        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }

        if (dataLines.length === 0) return;
        const payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;

        if (eventName === 'status') {
          const statusMsg = typeof payload['message'] === 'string' ? payload['message'] : '';
          const provider = typeof payload['provider'] === 'string' ? payload['provider'] : undefined;
          const model = typeof payload['model'] === 'string' ? payload['model'] : undefined;
          if (statusMsg) {
            setLiveStatus(statusMsg);
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantMsgId) return m;
                const existingNotes = m.statusNotes ?? [];
                const nextNotes = existingNotes.includes(statusMsg)
                  ? existingNotes
                  : [...existingNotes, statusMsg];
                return {
                  ...m,
                  statusNotes: nextNotes,
                  ...(provider ? { providerUsed: provider } : {}),
                  ...(model ? { modelUsed: model } : {}),
                  ...(provider === 'ollama' || provider === 'openrouter' ? { fallbackTriggered: m.fallbackTriggered || statusMsg.includes('Switching') } : {}),
                };
              }),
            );
          }
        } else if (eventName === 'token') {
          const delta = typeof payload['delta'] === 'string' ? payload['delta'] : '';
          const provider = typeof payload['provider'] === 'string' ? payload['provider'] : undefined;
          const model = typeof payload['model'] === 'string' ? payload['model'] : undefined;
          if (delta) {
            receivedContent += delta;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      content: m.content + delta,
                      ...(provider ? { providerUsed: provider } : {}),
                      ...(model ? { modelUsed: model } : {}),
                    }
                  : m,
              ),
            );
          }
        } else if (eventName === 'done') {
          streamDone = true;
          const reply =
            typeof payload['reply'] === 'string' && payload['reply']
              ? payload['reply']
              : receivedContent || 'Done.';
          finalAssistantText = reply;
          lastAssistantReplyRef.current = reply;
          receivedUiActions = Array.isArray(payload['uiActions'])
            ? (payload['uiActions'] as UIControlAction[])
            : [];

          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: reply,
                    providerUsed:
                      typeof payload['providerUsed'] === 'string'
                        ? payload['providerUsed']
                        : m.providerUsed,
                    modelUsed:
                      typeof payload['modelUsed'] === 'string' ? payload['modelUsed'] : m.modelUsed,
                    fallbackTriggered: Boolean(payload['fallbackTriggered']),
                    statusNotes: Array.isArray(payload['statusNotes'])
                      ? (payload['statusNotes'] as string[])
                      : m.statusNotes,
                    emails: payload['emails'] as EmailMessageSummary[] | undefined,
                    events: payload['events'] as CalendarEventItem[] | undefined,
                    draftPreview: payload['draftPreview'] as AssistantChatMessage['draftPreview'],
                    pendingActions: payload['pendingActions'] as PendingActionPayload[] | undefined,
                    toolTrace: payload['toolTrace'] as string[] | undefined,
                    uiActions: receivedUiActions,
                  }
                : m,
            ),
          );
        } else if (eventName === 'error') {
          const errMsg =
            typeof payload['error'] === 'string'
              ? payload['error']
              : 'Assistant failed to process command.';
          throw new Error(errMsg);
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          if (part.trim()) {
            processEventBlock(part);
          }
        }
      }

      if (buffer.trim()) {
        processEventBlock(buffer);
      }

      if (!streamDone && !receivedContent.trim()) {
        throw new Error('Connection closed before receiving a response from the AI provider.');
      }

      await onRefreshBootstrap().catch(() => undefined);
    } catch (err) {
      const errorText =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Request timed out while waiting for AI providers. Check your API key or local Ollama service and try again.'
          : err instanceof Error
            ? err.message
            : 'Unable to execute command.';
      finalAssistantText = errorText;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content: m.content ? `${m.content}\n\n[Error: ${errorText}]` : errorText,
              }
            : m,
        ),
      );
      await onRefreshBootstrap().catch(() => undefined);
    } finally {
      window.clearTimeout(timeoutId);
      setSending(false);
      setStreamingMsgId(null);
      setLiveStatus(null);
    }

    if (receivedUiActions.length > 0) {
      await applyUiActions(receivedUiActions);
    }

    const explicitlyStopped = receivedUiActions.some((a) => a.type === 'stop_speaking');
    const explicitlyRepeated = receivedUiActions.some((a) => a.type === 'repeat_last_response');
    if (explicitlyRepeated) {
      return;
    }

    if (finalAssistantText && !explicitlyStopped) {
      const shouldSpeak =
        voiceSettingsRef.current.ttsEnabled ||
        fromVoice ||
        voiceSettingsRef.current.continuousMode;
      if (shouldSpeak) {
        speakResponse(finalAssistantText, fromVoice || voiceSettingsRef.current.continuousMode);
      } else {
        resumePostReplyListeningRef.current();
      }
    } else {
      resumePostReplyListeningRef.current();
    }
  };

  sendCommandRef.current = sendCommand;

  const handleMicButtonClick = () => {
    if (sending) return;
    if (isSpeaking) {
      stopSpeakingNow();
    }
    if (listeningMode === 'command') {
      stopActiveCapture();
      return;
    }
    if (micMuted) {
      setMicMuted(false);
      micMutedRef.current = false;
    }
    void startVoiceListener('command');
  };

  const handleToggleMute = () => {
    const nextMuted = !micMuted;
    setMicMuted(nextMuted);
    micMutedRef.current = nextMuted;
    if (nextMuted) {
      stopActiveCapture();
      setVoiceNotice('Microphone muted.');
    } else {
      setVoiceNotice(null);
      if (voiceSettingsRef.current.wakeWordEnabled) {
        void startVoiceListener('wake');
      }
    }
  };

  const handleToggleWakeWord = () => {
    const nextWake = !voiceSettings.wakeWordEnabled;
    setVoiceSettings((prev) => ({ ...prev, wakeWordEnabled: nextWake }));
    voiceSettingsRef.current = { ...voiceSettings, wakeWordEnabled: nextWake };

    if (!nextWake) {
      if (listeningMode === 'wake') {
        stopActiveCapture();
      }
      setVoiceNotice(null);
      return;
    }

    if (micMuted) {
      setMicMuted(false);
      micMutedRef.current = false;
    }
    void startVoiceListener('wake');
  };

  const handleLanguageChange = (lang: SpeechLanguage) => {
    setVoiceSettings((prev) => ({ ...prev, language: lang }));
    voiceSettingsRef.current = { ...voiceSettings, language: lang };
    if (listeningMode !== 'off' && !micMuted) {
      void startVoiceListener(listeningMode);
    }
  };

  const handleActionDecision = async (
    action: PendingActionPayload,
    decision: 'approve' | 'reject',
  ) => {
    setBusyActionId(action.id);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (googleSession.accessToken) {
        headers['X-Google-Access-Token'] = googleSession.accessToken;
      }
      const editedBody = editedActionBodies[action.id];
      const payload =
        decision === 'approve' && typeof editedBody === 'string'
          ? { editedDetails: { body: editedBody } }
          : {};

      const resp = await fetch(`/api/assistant/actions/${action.id}/${decision}`, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify(payload),
      });

      const data = (await resp.json()) as { action?: PendingActionPayload; error?: string };
      if (!resp.ok || !data.action) {
        throw new Error(data.error || `Failed to ${decision} action`);
      }

      const updated = data.action;
      setMessages((prev) =>
        prev.map((m) => ({
          ...m,
          pendingActions: m.pendingActions?.map((pa) => (pa.id === updated.id ? updated : pa)),
        })),
      );
      await Promise.all([onRefreshBootstrap(), loadWorkspacePreview()]);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Action failed';
      setMessages((prev) =>
        prev.map((m) => ({
          ...m,
          pendingActions: m.pendingActions?.map((pa) =>
            pa.id === action.id ? { ...pa, status: 'failed', executionResult: errMsg } : pa,
          ),
        })),
      );
    } finally {
      setBusyActionId(null);
    }
  };

  const formatProviderLabel = (providerId?: string) => {
    if (!providerId) return '';
    const match = bootstrap.providers.find((p) => p.id === providerId);
    return match ? match.name : providerId;
  };

  const micActive = listeningMode !== 'off' && !micMuted;

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
      <div className="xl:col-span-8 flex flex-col rounded-2xl border border-zinc-800 bg-[#111115] overflow-hidden min-h-[660px]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-800 bg-zinc-950/60 px-5 py-4">
          <div className="flex items-center gap-4 min-w-0">
            <UltronOrb mode={orbMode} size="sm" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-lg font-semibold text-zinc-50">
                  OpenUltron Command Core
                </h2>
                <span className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                  {activeProvider ? `${activeProvider.name} · ${activeProvider.selectedModel}` : 'Unconfigured'}
                </span>
                {activeProvider?.id === 'gemini' && openRouterProvider?.hasKey && (
                  <span className="rounded border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                    Backup: OpenRouter
                  </span>
                )}
                {micActive && (
                  <span className="inline-flex items-center gap-1.5 rounded border border-cyan-500/45 bg-cyan-500/10 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                    <span className="h-2 w-2 rounded-full bg-cyan-400 animate-pulse" />
                    {listeningMode === 'wake'
                      ? wakeAwaitingCommand
                        ? 'Hey Ultron · Listening'
                        : 'Mic Active · "Hey Ultron"'
                      : 'Mic Active'}
                  </span>
                )}
                {micMuted && (
                  <span className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-400">
                    <MicOff className="h-3 w-3" />
                    Mic Muted
                  </span>
                )}
              </div>
              <p className="text-xs text-zinc-400 truncate">
                {sending
                  ? liveStatus || 'Reasoning & executing context tools...'
                  : isSpeaking
                    ? 'Speaking response aloud — tap Mic or Stop Speaking to interrupt'
                    : micActive
                      ? listeningMode === 'wake' && !wakeAwaitingCommand
                        ? 'Listening for wake phrase "Hey Ultron"...'
                        : 'Listening for voice command...'
                      : hasPendingApproval
                        ? 'Awaiting your explicit approval for an outbound action'
                        : 'Voice & text email, calendar, and app-control assistant ready'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('providers')}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white whitespace-nowrap shrink-0"
            >
              Switch AI
            </button>
            <button
              type="button"
              onClick={() => onNavigate('accounts')}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white whitespace-nowrap shrink-0"
            >
              Accounts
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 ultron-scrollbar max-h-[500px]">
          {messages.map((msg) => {
            const isActiveStream = streamingMsgId === msg.id && sending;
            return (
              <div
                key={msg.id}
                className={`flex flex-col gap-2 ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-xl border px-4 py-3 text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'border-red-500/35 bg-red-950/25 text-zinc-100'
                      : 'border-zinc-800 bg-zinc-950/80 text-zinc-200'
                  }`}
                >
                  {msg.role === 'assistant' &&
                    (msg.providerUsed || msg.fallbackTriggered || isActiveStream) && (
                      <div className="mb-2 flex flex-wrap items-center gap-2 border-b border-zinc-800/70 pb-1.5 font-mono text-[11px] text-zinc-400">
                        {msg.providerUsed && (
                          <span className="text-zinc-200 font-medium">
                            {formatProviderLabel(msg.providerUsed)}
                            {msg.modelUsed ? ` · ${msg.modelUsed}` : ''}
                          </span>
                        )}
                        {msg.fallbackTriggered && (
                          <>
                            {msg.providerUsed && <span aria-hidden="true">·</span>}
                            <span className="text-amber-300">
                              {msg.providerUsed === 'openrouter'
                                ? 'OpenRouter Failover'
                                : msg.providerUsed === 'ollama'
                                  ? 'Local AI Fallback'
                                  : 'Backup AI Fallback'}
                            </span>
                          </>
                        )}
                        {isActiveStream && liveStatus && (
                          <span className="inline-flex items-center gap-1.5 text-zinc-300">
                            {(msg.providerUsed || msg.fallbackTriggered) && (
                              <span aria-hidden="true">·</span>
                            )}
                            <Loader2 className="h-3 w-3 animate-spin text-red-400" />
                            {liveStatus}
                          </span>
                        )}
                      </div>
                    )}

                  {msg.statusNotes &&
                    msg.statusNotes.length > 0 &&
                    msg.fallbackTriggered &&
                    !isActiveStream && (
                      <p className="mb-2 font-mono text-[11px] text-zinc-400">
                        {msg.statusNotes.join(' → ')}
                      </p>
                    )}

                  <div className="whitespace-pre-wrap">
                    {msg.content || (isActiveStream ? 'Waiting for response...' : '')}
                  </div>

                  {msg.toolTrace && msg.toolTrace.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-zinc-800/80 pt-2">
                      <span className="font-mono text-[10px] uppercase text-zinc-500">Tools:</span>
                      {msg.toolTrace.map((t, i) => (
                        <span
                          key={`${t}_${i}`}
                          className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  )}

                  {msg.emails && msg.emails.length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-zinc-800 pt-3">
                      {msg.emails.slice(0, 5).map((email) => (
                        <div
                          key={email.id}
                          className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-zinc-100 truncate">
                              {email.subject}
                            </span>
                            <span className="font-mono text-[10px] uppercase text-zinc-400 shrink-0">
                              {email.provider}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[11px] text-zinc-400 truncate">
                            From: {email.from}
                          </p>
                          <p className="mt-1 text-zinc-300 line-clamp-2">{email.snippet}</p>
                        </div>
                      ))}
                    </div>
                  )}

                  {msg.events && msg.events.length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-zinc-800 pt-3">
                      {msg.events.slice(0, 5).map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-2.5 text-xs flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-zinc-100 truncate">{ev.title}</p>
                            <p className="font-mono text-[11px] text-zinc-400 tabular-nums">
                              {new Date(ev.startIso).toLocaleString()}
                            </p>
                          </div>
                          <span className="font-mono text-[10px] uppercase text-zinc-400 shrink-0">
                            {ev.provider}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {msg.pendingActions?.map((action) => {
                  const isEmail = action.type === 'send_email';
                  const bodyText =
                    editedActionBodies[action.id] ??
                    (typeof action.details['body'] === 'string' ? action.details['body'] : '');

                  return (
                    <div
                      key={action.id}
                      className={`w-full max-w-[92%] rounded-xl border p-4 text-xs ${
                        action.status === 'pending'
                          ? 'border-amber-500/45 bg-amber-950/15'
                          : action.status === 'executed'
                            ? 'border-emerald-500/35 bg-emerald-950/15'
                            : 'border-zinc-800 bg-zinc-950/70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0" />
                          <span className="font-display text-sm font-semibold text-zinc-100">
                            {action.status === 'pending'
                              ? 'Approval Required Before Execution'
                              : action.status === 'executed'
                                ? 'Action Executed'
                                : action.status === 'rejected'
                                  ? 'Action Cancelled'
                                  : 'Execution Failed'}
                          </span>
                        </div>
                        <span className="rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
                          {action.provider}
                        </span>
                      </div>

                      <p className="mt-2 font-medium text-zinc-200">{action.summary}</p>

                      {isEmail && action.status === 'pending' && (
                        <div className="mt-3 space-y-2">
                          <div className="font-mono text-[11px] text-zinc-400">
                            To:{' '}
                            {Array.isArray(action.details['to'])
                              ? (action.details['to'] as string[]).join(', ')
                              : ''}
                          </div>
                          <textarea
                            rows={4}
                            value={bodyText}
                            onChange={(e) =>
                              setEditedActionBodies((prev) => ({
                                ...prev,
                                [action.id]: e.target.value,
                              }))
                            }
                            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 text-xs text-zinc-100 focus:border-amber-500/60 focus:outline-none"
                          />
                        </div>
                      )}

                      {!isEmail && (
                        <div className="mt-2 grid grid-cols-1 gap-1 font-mono text-[11px] text-zinc-400">
                          {typeof action.details['startIso'] === 'string' && (
                            <div>Start: {action.details['startIso']}</div>
                          )}
                          {typeof action.details['endIso'] === 'string' && (
                            <div>End: {action.details['endIso']}</div>
                          )}
                          {typeof action.details['location'] === 'string' &&
                            action.details['location'] && (
                              <div>Location: {action.details['location']}</div>
                            )}
                        </div>
                      )}

                      {action.executionResult && (
                        <p className="mt-2 text-xs text-zinc-300">{action.executionResult}</p>
                      )}

                      {action.status === 'pending' && (
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busyActionId === action.id}
                            onClick={() => handleActionDecision(action, 'approve')}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap"
                          >
                            {busyActionId === action.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            Approve & Execute
                          </button>
                          <button
                            type="button"
                            disabled={busyActionId === action.id}
                            onClick={() => handleActionDecision(action, 'reject')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap"
                          >
                            <X className="h-3.5 w-3.5" />
                            Decline
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
          <div ref={feedEndRef} />
        </div>

        <div className="border-t border-zinc-800 bg-zinc-950/75 p-4 space-y-3">
          {/* Voice Control & Wake Word Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/70 pb-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleWakeWord}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  voiceSettings.wakeWordEnabled
                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                <Ear className="h-3.5 w-3.5" />
                Hey Ultron
              </button>

              <button
                type="button"
                onClick={() =>
                  setVoiceSettings((prev) => ({ ...prev, continuousMode: !prev.continuousMode }))
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  voiceSettings.continuousMode
                    ? 'border-red-500/50 bg-red-500/15 text-red-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                <Radio className="h-3.5 w-3.5" />
                Continuous
              </button>

              <button
                type="button"
                onClick={() => {
                  const nextTts = !voiceSettings.ttsEnabled;
                  if (!nextTts) stopSpeakingNow();
                  setVoiceSettings((prev) => ({ ...prev, ttsEnabled: nextTts }));
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  voiceSettings.ttsEnabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                {voiceSettings.ttsEnabled ? (
                  <Volume2 className="h-3.5 w-3.5" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" />
                )}
                Voice Reply
              </button>

              <select
                aria-label="Speech recognition language"
                value={voiceSettings.language}
                onChange={(e) => handleLanguageChange(e.target.value as SpeechLanguage)}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-xs text-zinc-200 focus:border-red-500/60 focus:outline-none"
              >
                <option value="en-US">English</option>
                <option value="ta-IN">Tamil (தமிழ்)</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={handleToggleMute}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                  micMuted
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                {micMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                {micMuted ? 'Unmute' : 'Mute Mic'}
              </button>

              {isSpeaking && (
                <button
                  type="button"
                  onClick={stopSpeakingNow}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/50 bg-red-500/20 px-2.5 py-1 text-xs font-medium text-red-200 hover:bg-red-500/30 whitespace-nowrap shrink-0"
                >
                  <Square className="h-3 w-3 fill-current" />
                  Stop Speaking
                </button>
              )}

              <button
                type="button"
                onClick={repeatLastResponse}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Repeat
              </button>

              <button
                type="button"
                onClick={() => setShowVoiceSettings((prev) => !prev)}
                aria-expanded={showVoiceSettings}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs whitespace-nowrap shrink-0 ${
                  showVoiceSettings
                    ? 'border-zinc-600 bg-zinc-800 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Voice Audio
              </button>
            </div>
          </div>

          {showVoiceSettings && (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 sm:grid-cols-3 text-xs">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-zinc-300">
                  <span>Voice Speed</span>
                  <span className="font-mono text-zinc-400">{voiceSettings.speechRate.toFixed(1)}x</span>
                </div>
                <input
                  type="range"
                  min="0.7"
                  max="1.5"
                  step="0.1"
                  value={voiceSettings.speechRate}
                  onChange={(e) =>
                    setVoiceSettings((prev) => ({
                      ...prev,
                      speechRate: Number(e.target.value),
                    }))
                  }
                  className="w-full accent-red-500"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-zinc-300">
                  <span>Voice Volume</span>
                  <span className="font-mono text-zinc-400">
                    {Math.round(voiceSettings.speechVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={voiceSettings.speechVolume}
                  onChange={(e) =>
                    setVoiceSettings((prev) => ({
                      ...prev,
                      speechVolume: Number(e.target.value),
                    }))
                  }
                  className="w-full accent-red-500"
                />
              </div>

              <div className="flex flex-col justify-center space-y-0.5 font-mono text-[11px] text-zinc-400">
                <span>
                  STT Engine:{' '}
                  <strong className="text-zinc-200">
                    {recognitionEngine === 'web_speech' ? 'Browser Speech API' : 'Gemini Audio Fallback'}
                  </strong>
                </span>
                <span>Language: {voiceSettings.language === 'ta-IN' ? 'Tamil (ta-IN)' : 'English (en-US)'}</span>
              </div>
            </div>
          )}

          {/* Pipeline Simulation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/70 pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-zinc-400">Pipeline Mode</span>
              <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-zinc-900 p-1">
                {(
                  [
                    { id: 'none', label: 'Live AI' },
                    { id: 'gemini_503_openrouter', label: 'Simulate 503 → OpenRouter' },
                    { id: 'gemini_503_fallback', label: 'Simulate 503 → Ollama' },
                    { id: 'gemini_503_double_fail', label: 'Simulate 503 → Both Fail' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={sending}
                    onClick={() => setSimulationMode(opt.id)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                      simulationMode === opt.id
                        ? opt.id === 'none'
                          ? 'bg-zinc-800 text-zinc-100'
                          : 'bg-amber-500/20 text-amber-200'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {simulationMode !== 'none' && (
              <span className="text-xs text-amber-300/90">
                Non-destructive test active · saved keys untouched
              </span>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {EXAMPLE_COMMANDS.map((cmd) => (
              <button
                key={cmd}
                type="button"
                disabled={sending}
                onClick={() => sendCommand(cmd)}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-[11px] text-zinc-300 hover:border-red-500/40 hover:text-white disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3 text-red-400 shrink-0" />
                <span>{cmd}</span>
              </button>
            ))}
          </div>

          {(interimTranscript || voiceNotice) && (
            <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/20 px-3 py-1.5 text-xs text-cyan-200 flex items-center justify-between gap-2">
              <span className="truncate">
                {interimTranscript ? `Hearing: "${interimTranscript}"` : voiceNotice}
              </span>
              {voiceNotice && !interimTranscript && (
                <button
                  type="button"
                  onClick={() => setVoiceNotice(null)}
                  className="text-zinc-400 hover:text-zinc-200 shrink-0"
                  aria-label="Dismiss voice notice"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendCommand(input);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={
                micActive
                  ? 'Listening... speak in English or Tamil, or type here...'
                  : 'Ask Ultron anything, control settings, check emails, or tap the mic...'
              }
              className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-red-500/60 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleMicButtonClick}
              disabled={sending}
              title={
                listeningMode === 'command'
                  ? 'Stop listening and submit'
                  : 'Speak a voice command (English / Tamil)'
              }
              aria-label={listeningMode === 'command' ? 'Stop microphone' : 'Start microphone'}
              className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-45 ${
                listeningMode === 'command'
                  ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200 shadow-[0_0_16px_rgba(34,211,238,0.3)]'
                  : micMuted
                    ? 'border-zinc-800 bg-zinc-900 text-zinc-500 hover:text-zinc-300'
                    : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-red-500/50 hover:text-white'
              }`}
            >
              {micMuted ? (
                <MicOff className="h-4 w-4" />
              ) : (
                <Mic className={`h-4 w-4 ${listeningMode === 'command' ? 'animate-pulse text-cyan-300' : ''}`} />
              )}
              {listeningMode === 'command' ? 'Listening' : 'Speak'}
            </button>
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-45 whitespace-nowrap shrink-0"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Send
            </button>
          </form>
        </div>
      </div>

      <aside className="xl:col-span-4 space-y-5">
        <section className="rounded-2xl border border-zinc-800 bg-[#111115] p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Inbox className="h-4 w-4 text-red-400" />
              <h3 className="font-display text-sm font-semibold text-zinc-100">Connected Inbox</h3>
            </div>
            {anyAccountConnected && (
              <button
                type="button"
                onClick={loadWorkspacePreview}
                className="text-[11px] text-zinc-400 hover:text-zinc-200"
              >
                {loadingWorkspace ? 'Syncing...' : 'Refresh'}
              </button>
            )}
          </div>

          {!anyAccountConnected ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 text-xs text-zinc-400 space-y-2.5">
              <p>
                {googleSession.needsReconnect
                  ? `Google OAuth session for ${googleSession.email || 'your account'} expired. Reconnect in Connected Accounts to resume reading Gmail.`
                  : 'Connect Gmail or Outlook Mail to view live messages and let Ultron summarize or draft replies.'}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('accounts')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 hover:text-red-300"
              >
                {googleSession.needsReconnect ? 'Reconnect Email Account' : 'Connect Email Account'}{' '}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : liveEmails.length === 0 ? (
            <p className="text-xs text-zinc-500 py-2">
              {loadingWorkspace
                ? 'Loading inbox...'
                : 'No recent messages found or mail scope not granted.'}
            </p>
          ) : (
            <div className="space-y-2">
              {liveEmails.slice(0, 4).map((em) => (
                <div key={em.id} className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-zinc-100 truncate">{em.subject}</span>
                    <Mail className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-400 truncate">{em.from}</p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-zinc-800 bg-[#111115] p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-red-400" />
            <h3 className="font-display text-sm font-semibold text-zinc-100">Upcoming Schedule</h3>
          </div>

          {!anyAccountConnected ? (
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 text-xs text-zinc-400 space-y-2.5">
              <p>
                Connect Google Calendar or Outlook Calendar to view agenda items and schedule
                meetings.
              </p>
              <button
                type="button"
                onClick={() => onNavigate('accounts')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400 hover:text-red-300"
              >
                Connect Calendar <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : liveEvents.length === 0 ? (
            <p className="text-xs text-zinc-500 py-2">
              {loadingWorkspace ? 'Loading agenda...' : 'No upcoming events in the next 7 days.'}
            </p>
          ) : (
            <div className="space-y-2">
              {liveEvents.slice(0, 4).map((ev) => (
                <div key={ev.id} className="rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-3 text-xs">
                  <p className="font-medium text-zinc-100 truncate">{ev.title}</p>
                  <div className="mt-1 flex items-center gap-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                    <Clock className="h-3 w-3 shrink-0" />
                    <span className="truncate">{new Date(ev.startIso).toLocaleString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}
