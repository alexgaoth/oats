import { create } from "zustand";
import {
  DEFAULT_WHISPER_MODEL,
  getSettings,
  roomSpeechPlan,
  selectFeatureRoute,
  selectResolvedMeetingTranscription,
} from "./settingsStore";
import { useDeviceTierStore } from "./deviceTierStore";
import { useStreamingProvidersStore } from "./streamingProvidersStore";
import { isBuiltInMicrophone } from "../utils/audioDeviceUtils";
import { reconcileSavedMicSelection } from "../helpers/micSelectionRecovery";
import { getBaseLanguageCode } from "../utils/languageSupport";
import type {
  ConversationSpeakersPayload,
  SystemAudioAccessResult,
  SystemAudioStrategy,
} from "../types/electron";
import {
  DEFAULT_SYSTEM_AUDIO_ACCESS,
  getDisplayCaptureModeForStrategy,
  getFallbackSystemAudioAccess,
  isRendererSystemAudioStrategy,
} from "../utils/systemAudioAccess";
import {
  DEFAULT_EXPECTED_SPEAKER_COUNT,
  MAX_SPEAKER_COUNT,
} from "../constants/speakerDetection.json";
import logger from "../utils/logger";
import {
  lockTranscriptSpeaker,
  normalizeTranscriptSegment,
  serializeTranscriptSegments,
  type TranscriptSpeakerLockSource,
  type TranscriptSpeakerStatus,
} from "../utils/transcriptSpeakerState";
import { ConversationAideSession } from "../helpers/conversationAide";
import { runContextCheck, type ContextCheckInput } from "./contextCheckRunner";
import {
  askTopicProposal,
  liveTopicSnapshot,
  namedTopicSnapshot,
  observeTopics,
  observeUtterance,
  recordTopicStarts,
  resolveLiveTopic,
  startTopicNaming,
  stopLiveTopics,
} from "./topicNamingRunner";
import { AGENT_RUNS_PER_RECORDING } from "../helpers/contextCheck.mjs";
import { ConversationTopicTracker } from "../helpers/conversationTopics";
import { LONG_TOPIC_SPLIT } from "../helpers/topicChange.mjs";
import { TopicVectorFeeder } from "../helpers/topicVectors.mjs";
import { buildSuggestions } from "../helpers/conversationSuggestions";
import { addMoment, parseMoments } from "../helpers/conversationMoments.mjs";
import { assignSpeakers, speakerNumber } from "../helpers/speakerTurns.mjs";
import { applyCallRecount } from "../helpers/callSpeakers.mjs";
import { TranscriptLag } from "../helpers/transcriptLag.mjs";
import { SegmentActivityState } from "../helpers/segmentActivity.mjs";
import { makeSentenceRecords } from "../helpers/sentenceSplit.mjs";
import { addLevelSample, encodeLoudness } from "../helpers/conversationLoudness.mjs";
import type {
  ContextCheck,
  ConversationSuggestion,
  ConversationTopicSnapshot,
  LiveConversationCard,
  OpenThread,
  QuestionOutcome,
} from "../types/conversationEvents";

export type ConversationRecordingMode = "online" | "in_room";

export interface SentenceRecord {
  id: string;
  segmentId: string;
  start: number;
  end: number;
  text: string;
  startMs: number;
  endMs: number;
  source: "mic" | "system";
  question: { quote: string } | null;
  answered: Exclude<QuestionOutcome, "asked"> | null;
  topic: unknown;
  link: unknown;
}

export interface TranscriptSegment {
  id: string;
  text: string;
  source: "mic" | "system";
  timestamp?: number;
  /**
   * Where in the recording this was said, in ms from its start — from the
   * speech segmenter, so exact rather than the time transcription finished.
   * What lets a speaker found over the whole recording be put on these words.
   */
  startMs?: number;
  endMs?: number;
  /** Live records for this final, not part of the stored transcript format. */
  sentences?: readonly SentenceRecord[];
  speaker?: string;
  speakerName?: string;
  speakerIsPlaceholder?: boolean;
  suggestedName?: string;
  suggestedProfileId?: number;
  speakerStatus?: TranscriptSpeakerStatus;
  speakerLocked?: boolean;
  speakerLockSource?: TranscriptSpeakerLockSource;
}

export const SIDE_PANEL_BREAKPOINT_PX = 1024;

interface SpeakerIdentification {
  speakerId: string;
  displayName?: string | null;
  startTime: number;
  endTime: number;
}

interface RecentSystemSpeaker {
  speakerId: string;
  speakerName: string | null;
  speakerIsPlaceholder: boolean;
  updatedAt: number;
}

interface MeetingRecordingState {
  isRecording: boolean;
  isTranscribing: boolean;
  recordingNoteId: number | null;
  recordingNoteTitle: string | null;
  recordingFolderId: number | null;
  segments: TranscriptSegment[];
  transcript: string;
  micPartial: string;
  systemPartial: string;
  systemPartialSpeakerId: string | null;
  systemPartialSpeakerName: string | null;
  diarizationSessionId: string | null;
  sessionDiarizationEnabled: boolean;
  sessionExpectedCount: number;
  userTouchedStepper: boolean;
  error: string | null;
  currentMicLevel: number;
  windowWidth: number;
  recordingMode: ConversationRecordingMode;
  // Unfinished threads, most recently dropped first. The open-thread stack that
  // drew it was replaced by the conversation flow card, which reads
  // `topicSnapshot` instead; nothing on screen reads this list now.
  openThreads: OpenThread[];
  /** The live topic graph, republished on every finalized utterance and when a
   *  question's answer resolves a topic. The conversation flow card draws it. */
  topicSnapshot: ConversationTopicSnapshot | null;
  // What else is worth raising (DESIGN.md §9.6). Recomputed as the conversation
  // moves. The flow card shows the `adjacent` ones — subjects from earlier
  // conversations — in its footer.
  suggestions: ConversationSuggestion[];
  // Set when the microphone has produced nothing but silence for long enough that
  // it is more likely broken or muted than the room being quiet.
  micSilentSince: number | null;
  /** When checkpoint writes began failing, or null while they are landing. */
  /** When the microphone last read above the silence floor. */
  lastSoundAt: number | null;
  /** When a turn was last finalized — not the same as when sound arrived. */
  lastSegmentAt: number | null;
  /** When the other side of a call (system audio) last gave a line. While it
   *  talks, a quiet microphone is somebody listening, not a dead microphone. */
  lastCallSpeechAt: number | null;
  /**
   * In a room recorded locally: a segment is open, so somebody is saying
   * something not yet read (`helpers/segmentActivity.mjs`). From the
   * segmenter, for every engine; never from a partial's words.
   */
  segmentOpen: boolean;
  /** Segments closed whose finals have not landed yet. */
  segmentsPending: number;
  checkpointFailedSince: number | null;
  /** How many finalized turns are known to be on disk. */
  checkpointedSegments: number;
  lastCheckpointAt: number | null;
  /**
   * The question cards for the running conversation, oldest first.
   *
   * They live in the store because the rail that draws them lives in the
   * Conversation surface. Until 2026-08-20 they were pushed over IPC to a
   * separate always-on-top window, which is why this list used to be somewhere
   * else entirely.
   */
  questionCards: LiveConversationCard[];
  /**
   * When this sitting began — the moment record was pressed, not the timestamp
   * of the first utterance.
   *
   * It lives here rather than in the surface because it belongs to the
   * recording: a component that owns it restarts the clock if it ever
   * remounts, and the contour and the clock have to agree about what "this
   * conversation" is. Continuing a recent conversation seeds up to half an hour
   * of the previous sitting's segments, so the transcript's own extent is not
   * the answer.
   */
  recordingStartedAt: number | null;
  /**
   * The instants "Mark" was pressed during this conversation, oldest first
   * (`helpers/conversationMoments.mjs`). Written to the note on every press, so
   * a crash keeps them — a mark is the one thing in the record nobody can
   * reconstruct.
   */
  moments: ConversationMoment[];
}

export interface ConversationMoment {
  id: string;
  at: number;
  note: string;
}

const MEETING_AUDIO_BUFFER_SIZE = 800;
const MEETING_STOP_FLUSH_TIMEOUT_MS = 50;
const MEETING_MIC_PRIMARY_AUDIO_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
} as const;

const SPEAKER_IDENTIFICATION_RETENTION_MS = 30_000;
const SYSTEM_SPEAKER_CARRY_FORWARD_MS = 8_000;

const buildTranscriptText = (segments: TranscriptSegment[]) =>
  segments
    .map((segment) => segment.text)
    .join(" ")
    .trim();

const getSpeakerNumericIndex = (speakerId?: string): number | null => {
  if (!speakerId) return null;
  const match = speakerId.match(/speaker_(\d+)/);
  return match ? Number(match[1]) : null;
};

const isSegmentWithinIdentificationWindow = (
  segment: TranscriptSegment,
  identification: SpeakerIdentification
) => {
  if (segment.source !== "system" || segment.timestamp == null) return false;
  return (
    segment.timestamp >= identification.startTime && segment.timestamp <= identification.endTime
  );
};

const getMeetingTranscriptionOptions = () => {
  const state = getSettings();
  const resolved = selectResolvedMeetingTranscription(state);
  const language = getBaseLanguageCode(state.preferredLanguage);

  if (resolved.useLocalWhisper) {
    return {
      provider: "local" as const,
      localProvider: resolved.localTranscriptionProvider,
      localModel:
        resolved.localTranscriptionProvider === "nvidia"
          ? resolved.parakeetModel || "parakeet-tdt-0.6b-v3"
          : resolved.whisperModel || DEFAULT_WHISPER_MODEL,
      language,
    };
  }

  const catalog = useStreamingProvidersStore.getState().providers;
  const provider = catalog?.find((p) => p.id === resolved.cloudTranscriptionProvider);
  const mode = "byok" as const;
  if (!provider) {
    logger.debug(
      "Streaming providers catalog not loaded, falling back to OpenAI default",
      {},
      "meeting"
    );
    return { provider: "openai-realtime" as const, model: "gpt-transcribe", mode };
  }
  const model =
    provider.models.find((m) => m.id === resolved.cloudTranscriptionModel)?.id ??
    provider.models.find((m) => m.default)?.id ??
    provider.models[0]?.id;
  return { provider: `${provider.id}-realtime` as const, model, mode };
};

async function getRoomTranscriptionOptions() {
  const shared = getMeetingTranscriptionOptions();
  const state = getSettings();
  const tier = useDeviceTierStore.getState().tier;
  const planned = roomSpeechPlan(state, tier);
  if (!planned) return shared;
  // Read the file again for each new room. An incomplete download or a model
  // removed after Settings last opened must not delay the first recording.
  const status = await window.electronAPI
    ?.checkParakeetModelStatus?.(planned.speech.model)
    .catch(() => null);
  // With an API key, a room moves to this Mac only with Parakeet Ultra on
  // disk (rooms on this Mac): until then it streams with the key, as before.
  if (!status?.downloaded && selectFeatureRoute(state, "conversations").effective !== "local") {
    return shared;
  }
  const { readySpeech } = (status?.downloaded && roomSpeechPlan(state, tier, true)) || planned;
  return {
    provider: "local" as const,
    localProvider: readySpeech.engine === "parakeet" ? ("nvidia" as const) : ("whisper" as const),
    localModel: readySpeech.model,
    language: getBaseLanguageCode(state.preferredLanguage),
  };
}

const stopMediaStream = (stream: MediaStream | null) => {
  try {
    stream?.getTracks().forEach((track) => track.stop());
  } catch {}
};

const getDisplayCaptureOptions = (mode: "loopback" | "portal") => {
  if (mode === "loopback") {
    return { video: true, audio: true };
  }

  return {
    video: true,
    audio: true,
    systemAudio: "include",
    windowAudio: "system",
    selfBrowserSurface: "exclude",
  } as DisplayMediaStreamOptions & {
    systemAudio?: "include";
    windowAudio?: "system";
    selfBrowserSurface?: "exclude";
  };
};

const requestSystemAudioDisplayStream = async (mode: "loopback" | "portal") => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia(getDisplayCaptureOptions(mode));
    const audioTrack = stream.getAudioTracks()[0];

    if (!audioTrack) {
      stopMediaStream(stream);
      return { stream: null, error: new Error("No system-audio track was returned.") };
    }

    stream.getVideoTracks().forEach((track) => track.stop());
    return { stream, error: null };
  } catch (error) {
    return { stream: null, error: error as Error };
  }
};

const prepareMeetingSystemAudioCapture = (
  initialSystemAudioAccess: SystemAudioAccessResult,
  recordingMode: ConversationRecordingMode = "online"
) => {
  // An in-person conversation is microphone-only by definition. Screen capture is
  // how system audio is obtained on Linux and Windows, so calling into it here
  // would pop the compositor's "share your screen" consent dialog at the exact
  // moment somebody sat down to talk to you. Refuse structurally rather than
  // relying on the access probe happening to report "unsupported".
  if (recordingMode === "in_room") {
    return {
      initialSystemAudioStrategy: "unsupported" as SystemAudioStrategy,
      initialDisplayCaptureStrategy: null,
      systemCapturePromise: Promise.resolve({ stream: null, error: null }),
    };
  }
  const initialSystemAudioStrategy = initialSystemAudioAccess.strategy ?? "unsupported";
  const initialDisplayCaptureStrategy = isRendererSystemAudioStrategy(initialSystemAudioStrategy)
    ? initialSystemAudioStrategy
    : null;
  const systemCapturePromise = initialDisplayCaptureStrategy
    ? requestSystemAudioDisplayStream(
        getDisplayCaptureModeForStrategy(initialDisplayCaptureStrategy)
      )
    : Promise.resolve({ stream: null, error: null });

  return {
    initialSystemAudioStrategy,
    initialDisplayCaptureStrategy,
    systemCapturePromise,
  };
};

const ensureRendererSystemAudioCapture = async ({
  initialDisplayCaptureStrategy,
  systemAudioStrategy,
  systemCaptureResult,
}: {
  initialDisplayCaptureStrategy: "loopback" | null;
  systemAudioStrategy: SystemAudioStrategy;
  systemCaptureResult: { stream: MediaStream | null; error: Error | null };
}) => {
  if (
    systemCaptureResult.stream ||
    systemCaptureResult.error ||
    !isRendererSystemAudioStrategy(systemAudioStrategy) ||
    initialDisplayCaptureStrategy
  ) {
    return systemCaptureResult;
  }

  return requestSystemAudioDisplayStream(getDisplayCaptureModeForStrategy(systemAudioStrategy));
};

const getMeetingWorkletBlobUrl = (() => {
  let blobUrl: string | null = null;

  return () => {
    if (blobUrl) return blobUrl;

    const code = `
const BUFFER_SIZE = ${MEETING_AUDIO_BUFFER_SIZE};
class MeetingPCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Int16Array(BUFFER_SIZE);
    this._offset = 0;
    this._stopped = false;
    this.port.onmessage = (event) => {
      if (event.data === "stop") {
        if (this._offset > 0) {
          const partial = this._buffer.slice(0, this._offset);
          this.port.postMessage(partial.buffer, [partial.buffer]);
          this._buffer = new Int16Array(BUFFER_SIZE);
          this._offset = 0;
        }
        this._stopped = true;
      }
    };
  }
  process(inputs) {
    if (this._stopped) return false;
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      this._buffer[this._offset++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this._offset >= BUFFER_SIZE) {
        this.port.postMessage(this._buffer.buffer, [this._buffer.buffer]);
        this._buffer = new Int16Array(BUFFER_SIZE);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("meeting-pcm-processor", MeetingPCMProcessor);
`;

    blobUrl = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
    return blobUrl;
  };
})();

export const primeMeetingWorklet = () => {
  getMeetingWorkletBlobUrl();
};

const getMeetingMicConstraints = async (): Promise<MediaStreamConstraints> => {
  const { preferBuiltInMic, selectedMicDeviceId, selectedMicDeviceLabel } = getSettings();

  if (preferBuiltInMic) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const builtInMic = devices.find(
        (device) => device.kind === "audioinput" && isBuiltInMicrophone(device.label)
      );

      if (builtInMic?.deviceId) {
        return {
          audio: {
            deviceId: { exact: builtInMic.deviceId },
            ...MEETING_MIC_PRIMARY_AUDIO_CONSTRAINTS,
          },
        };
      }
    } catch (err) {
      logger.debug(
        "Failed to enumerate microphones for meeting transcription",
        { error: (err as Error).message },
        "meeting"
      );
    }
  }

  if (selectedMicDeviceId && selectedMicDeviceId !== "default") {
    let resolvedDeviceId = selectedMicDeviceId;

    try {
      const reconciled = await reconcileSavedMicSelection(
        selectedMicDeviceId,
        selectedMicDeviceLabel,
        "meeting"
      );
      resolvedDeviceId = reconciled.deviceId;
    } catch (err) {
      logger.debug(
        "Failed to reconcile selected microphone for meeting transcription",
        { error: (err as Error).message },
        "meeting"
      );
    }

    return {
      audio: {
        deviceId: { exact: resolvedDeviceId },
        ...MEETING_MIC_PRIMARY_AUDIO_CONSTRAINTS,
      },
    };
  }

  return { audio: MEETING_MIC_PRIMARY_AUDIO_CONSTRAINTS };
};

const createAudioPipeline = async ({
  stream,
  context,
  onChunk,
}: {
  stream: MediaStream;
  context: AudioContext;
  onChunk: (chunk: ArrayBuffer) => void;
}) => {
  if (context.state === "suspended") {
    await context.resume();
  }

  await context.audioWorklet.addModule(getMeetingWorkletBlobUrl());

  const source = context.createMediaStreamSource(stream);
  const processor = new AudioWorkletNode(context, "meeting-pcm-processor");
  const silentGain = context.createGain();
  silentGain.gain.value = 0;

  processor.port.onmessage = (event) => {
    const chunk = event.data;
    if (!(chunk instanceof ArrayBuffer)) return;
    onChunk(chunk);
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(context.destination);

  return { source, processor };
};

// Detach the AudioContext from hardware output — when BT headphones switch to
// HFP, the default-output context can stall on the sample-rate mismatch.
const detachFromOutputDevice = async (ctx: AudioContext) => {
  if ("setSinkId" in ctx) {
    try {
      await (ctx as unknown as { setSinkId: (cfg: { type: string }) => Promise<void> }).setSinkId({
        type: "none",
      });
    } catch {}
  }
};

const flushAndDisconnectProcessor = async (processor: AudioWorkletNode | null) => {
  if (!processor) return;

  try {
    processor.port.postMessage("stop");
    await new Promise((resolve) => {
      window.setTimeout(resolve, MEETING_STOP_FLUSH_TIMEOUT_MS);
    });
  } catch {}

  processor.port.onmessage = null;
  processor.disconnect();
};

let segmentCounter = 0;
// Segment ids are saved with the transcript, and question events point at them,
// so they must not repeat across launches: the counter alone restarts at 1, and
// a conversation resumed after a restart would mint ids it already holds.
const segmentIdPrefix = `seg-${Date.now().toString(36)}`;

// Pipeline lives in module scope — not on React refs — so it survives
// view changes and re-mounts of the consumer view.
let micContext: AudioContext | null = null;
let micSource: MediaStreamAudioSourceNode | null = null;
let micProcessor: AudioWorkletNode | null = null;
let micStream: MediaStream | null = null;
let micAnalyser: AnalyserNode | null = null;
let systemContext: AudioContext | null = null;
let systemSource: MediaStreamAudioSourceNode | null = null;
let systemProcessor: AudioWorkletNode | null = null;
let systemStream: MediaStream | null = null;
let isRecordingFlag = false;
let isStartingFlag = false;
let isPrepared = false;
let segmentsRefValue: TranscriptSegment[] = [];
let preparePromise: Promise<void> | null = null;
let ipcCleanups: Array<() => void> = [];
let speakerIdentifications: SpeakerIdentification[] = [];
let nextPlaceholderSpeakerIndex = 0;
let systemPartialSpeakerIdValue: string | null = null;
let recentSystemSpeaker: RecentSystemSpeaker | null = null;
let speakerLocks: Map<string, string> = new Map();
let pushConfigTimeout: ReturnType<typeof setTimeout> | null = null;
let conversationAideSession: InstanceType<typeof ConversationAideSession> | null = null;
let conversationTopicTracker: InstanceType<typeof ConversationTopicTracker> | null = null;
// Sentence vectors for the tracker's names, from the local embedding model
// (topicVectors.mjs). Off when there is no model; the names stay lexical.
let topicVectors: TopicVectorFeeder | null = null;
const conversationCards = new Map<string, LiveConversationCard>();

export const useMeetingRecordingStore = create<MeetingRecordingState>()(() => ({
  isRecording: false,
  recordingStartedAt: null,
  isTranscribing: false,
  recordingNoteId: null,
  recordingNoteTitle: null,
  recordingFolderId: null,
  segments: [],
  transcript: "",
  micPartial: "",
  systemPartial: "",
  systemPartialSpeakerId: null,
  systemPartialSpeakerName: null,
  diarizationSessionId: null,
  sessionDiarizationEnabled:
    (getSettings() as { speakerDiarizationEnabled?: boolean }).speakerDiarizationEnabled ?? true,
  sessionExpectedCount: DEFAULT_EXPECTED_SPEAKER_COUNT,
  userTouchedStepper: false,
  error: null,
  currentMicLevel: 0,
  windowWidth: typeof window !== "undefined" ? window.innerWidth : SIDE_PANEL_BREAKPOINT_PX,
  recordingMode: "online",
  openThreads: [],
  topicSnapshot: null,
  suggestions: [],
  micSilentSince: null,
  lastSoundAt: null,
  lastSegmentAt: null,
  lastCallSpeechAt: null,
  segmentOpen: false,
  segmentsPending: 0,
  checkpointFailedSince: null,
  checkpointedSegments: 0,
  lastCheckpointAt: null,
  questionCards: [],
  moments: [],
}));

function startConversationAide(noteId: number | null, mode: ConversationRecordingMode) {
  const settings = getSettings();
  const enabledForMode =
    mode === "online"
      ? settings.conversationAideOnlineEnabled
      : settings.conversationAideInRoomEnabled;
  // The classifier is deliberately NOT in this condition.
  //
  // It used to be, and that made a downloaded 1.5B model the price of admission
  // to the question card — which contradicts the two rules the card is built on:
  // detection is local pattern matching with no model round-trip, and the local
  // reading of the reply is the primary verdict that the model may only refine
  // (CLAUDE.md, first and fourth question rules). It also failed the pencil test
  // outright: the surface DESIGN.md calls "the thing the product is judged on"
  // did nothing on a machine with no model, no network and no account.
  //
  // With no model the session runs on local detection alone: every question
  // still gets a card, denials still open a search, and `_evaluate` goes
  // straight to `_resolveLocally`.
  if (!noteId || !settings.conversationAideEnabled || !enabledForMode) {
    logger.info(
      "Conversation aide not started",
      {
        mode,
        reason: !noteId
          ? "no note id (start recording from inside a saved note)"
          : !settings.conversationAideEnabled
            ? "master switch off (Settings → Conversation aide)"
            : `disabled for ${mode} conversations`,
      },
      "conversation-aide"
    );
    conversationAideSession = null;
    return;
  }
  logger.info(
    "Conversation aide started",
    { noteId, mode, model: settings.conversationAideModel },
    "conversation-aide"
  );
  conversationCards.clear();
  useMeetingRecordingStore.setState({ questionCards: [] });
  const agentBudget = settings.contextAgentEnabled ? { left: AGENT_RUNS_PER_RECORDING } : null;
  conversationAideSession = new ConversationAideSession({
    noteId,
    language: getBaseLanguageCode(settings.preferredLanguage),
    confidenceThreshold: settings.conversationAideConfidence,
    silenceDelayMs: settings.conversationAideSilenceSeconds * 1000,
    // A partial on screen means somebody is still speaking: not silence. On a
    // call the reply is the other side's. A final with no words clears its partial
    // too (`finalSettled`), so an empty segment does not hold the verdict.
    // In a room the segmenter says so first, with or without partials: a segment
    // open, or one closed whose final is still being read. Parakeet sends no
    // partials, and a Whisper partial can be seconds apart.
    isSpeaking: () => {
      const { micPartial, systemPartial } = useMeetingRecordingStore.getState();
      return !!(micPartial || systemPartial) || segmentActivity.isBusy(Date.now());
    },
    autoSearch: settings.conversationAutoSearchEnabled,
    // Null when no classifier is configured, which the session reads as "resolve
    // locally" rather than as a failure. Refinement is the model's whole job; it
    // is not required for the card to exist or for a denial to open a search.
    classify: !settings.conversationAideModel
      ? null
      : async ({ prompt }: { prompt: string }) => {
          const inference = window.electronAPI?.processLocalReasoning?.(
            prompt,
            settings.conversationAideModel,
            "Oats",
            {
              temperature: 0,
              topK: 1,
              topP: 1,
              maxTokens: 220,
              disableThinking: true,
              systemPrompt:
                "You are a local conversation question classifier. Follow the JSON contract exactly.",
            }
          );
          if (!inference) throw new Error("Local classifier is unavailable");
          const timeout = new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error("Local classifier timed out")), 12000)
          );
          const result = await Promise.race([inference, timeout]);
          if (!result?.success || !result.text)
            throw new Error(result?.error || "Classifier failed");
          return result.text;
        },
    insertEvent: (event: any) => window.electronAPI.insertConversationEvent?.(event),
    updateEvent: (id: number, patch: Record<string, unknown>) =>
      window.electronAPI.updateConversationEventMetadata?.(id, patch),
    onCard: (card: LiveConversationCard) => {
      conversationCards.set(card.id, card);
      pushConversationCards();
      // An answered question closes the thread it was asked in. Keyed by the
      // question's own utterance, because by the time the verdict lands the
      // conversation has usually moved on to something else.
      if (card.state === "answered") {
        conversationTopicTracker?.resolveTopicForUtterance(card.id);
        resolveLiveTopic(card.id);
        useMeetingRecordingStore.setState({
          openThreads: (conversationTopicTracker?.openThreads(Date.now()) ?? []) as OpenThread[],
          // Republished so the flow card shows the topic resolved now, not at
          // the next utterance, which may be a long pause away.
          ...(conversationTopicTracker
            ? {
                topicSnapshot: liveTopicSnapshot(
                  conversationTopicTracker.snapshot(Date.now()) as ConversationTopicSnapshot
                ),
              }
            : {}),
        });
      }
    },
    onCardRemoved: (cardId: string) => {
      if (!conversationCards.delete(cardId)) return;
      pushConversationCards();
    },
    // A reply somebody was not sure of, put to the team's context. Off unless
    // chosen in Settings; with no strong match or no writing model it says
    // nothing (contextCheckRunner.ts). The agent, when on, has a budget of
    // runs per recording: each one is a Claude Code session.
    checkContext: settings.contextCheckEnabled
      ? (input: ContextCheckInput, onProgress: (check: ContextCheck) => void) =>
          runContextCheck(input, onProgress, { agent: agentBudget })
      : null,
    // Where a conversation reaches the search host. Routed through the main
    // process so the host validation and the URL construction stay in a single
    // audited path (see docs/network-allowlist.md). The context check above is
    // the only other way out: with a cloud writing model, its judge sends the
    // question, the reply and the passages it read to that provider.
    openSearch: async (suggestion: { eventId: number | null; query: string }) => {
      const result = await window.electronAPI.openConversationSearch?.({
        eventId: suggestion.eventId,
        query: suggestion.query,
        searchBaseUrl: settings.conversationAideSearchBaseUrl,
      });
      if (!result?.success) {
        logger.info(
          "Conversation search did not open",
          { error: result?.error },
          "conversation-aide"
        );
        return false;
      }
      return true;
    },
    onDiagnostic: (code: string, error?: Error) =>
      logger.info(
        "Conversation aide diagnostic",
        { code, error: error?.message },
        "conversation-aide"
      ),
  });
}

// The rail always gets the complete card list, oldest first. The working set is
// the Map above; this publishes a sorted copy so the rail never has to reconcile
// a partial update against cards it has already drawn.
//
// `searchBaseUrl` is stamped on at publish time so a card records where its
// question would go *now*; once it has actually been searched the card carries
// its own host and that one wins, because changing the engine later must not
// rewrite the history of a question that already left.
function pushConversationCards() {
  const searchBaseUrl = getSettings().conversationAideSearchBaseUrl;
  useMeetingRecordingStore.setState({
    questionCards: [...conversationCards.values()]
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((card) => ({ ...card, searchBaseUrl })),
  });
}

// The local tracker runs on every finalized utterance. It feeds the live
// conversation flow and saves a snapshot when recording stops.
function trackConversationTopic(segment: TranscriptSegment) {
  // `segment.sentences` is the sentence input for the topic checks. The
  // existing tracker, vectors and namers still use the original text and ID.
  if (!conversationTopicTracker) return;
  const at = segment.timestamp ?? Date.now();
  conversationTopicTracker.onUtterance({
    id: segment.id,
    text: segment.text,
    at,
    // A room's segment knows its place in the recording, and `timestamp` is when
    // it started: seconds on one clock, across sittings.
    ...(Number.isFinite(segment.startMs) && Number.isFinite(segment.endMs)
      ? {
          start: at / 1000,
          end: (at + (segment.endMs as number) - (segment.startMs as number)) / 1000,
        }
      : {}),
  });
  topicVectors?.observe(segment);
  // With OpenAI or Anthropic as the writing model, that provider's check model
  // checks the changes of subject as they happen (topicNamingRunner.ts,
  // helpers/topicLoop.mjs, helpers/topicModels.mjs).
  observeUtterance(segment);
  // The tracker is dependency-free ESM (so node:test can import it without a
  // TypeScript build), which is why its output is asserted at this boundary.
  const tracked = conversationTopicTracker.snapshot(Date.now()) as ConversationTopicSnapshot;
  // The writing model names topics as they grow, when there is one
  // (topicNamingRunner.ts); what is published carries its names, or the live
  // topic check's topics when it runs.
  observeTopics(tracked, useMeetingRecordingStore.getState().segments, {
    detectorCuts: conversationTopicTracker.detectorActive,
  });
  const snapshot = liveTopicSnapshot(tracked);
  useMeetingRecordingStore.setState({
    // Already computed on the line above for the suggestions; publishing it
    // costs nothing and is what the flow card draws.
    topicSnapshot: snapshot,
    openThreads: conversationTopicTracker.openThreads(Date.now()) as OpenThread[],
    suggestions: buildSuggestions({
      snapshot,
      history: conversationHistory,
    }) as ConversationSuggestion[],
  });
}

// A topic's name from the writing model arrived, or the live topic check drew
// a change: the flow card shows it now, not at the next turn, which may be a
// long pause away.
function publishTopicNames({ trackerChanged = false } = {}) {
  const { isRecording, segments } = useMeetingRecordingStore.getState();
  if (!conversationTopicTracker || !isRecording) return;
  const tracked = conversationTopicTracker.snapshot(Date.now()) as ConversationTopicSnapshot;
  if (trackerChanged) {
    observeTopics(tracked, segments, {
      detectorOnly: true,
      detectorCuts: conversationTopicTracker.detectorActive,
    });
  }
  useMeetingRecordingStore.setState({ topicSnapshot: liveTopicSnapshot(tracked) });
}

// Vectors can draw a cut after the final that triggered it. Let the local
// namer see that cut now, even if no more speech arrives.
function publishTrackedTopics() {
  publishTopicNames({ trackerChanged: true });
}

// The tracker outlives Stop to save the final topics. Its live clock does not.
function startTopicProposalClock(tracker: ConversationTopicTracker, startedAt: number) {
  const tickMs = 15_000;
  let timer: ReturnType<typeof setTimeout>;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    if (tracker.tickProposals(Date.now())) publishTrackedTopics();
  };
  const tick = () => {
    const now = Date.now();
    timer = setTimeout(tick, tickMs - ((now - startedAt) % tickMs));
    update();
  };
  timer = setTimeout(tick, tickMs - ((Date.now() - startedAt) % tickMs));
  const unsubscribe = useMeetingRecordingStore.subscribe((state) => {
    if (state.isRecording && state.recordingStartedAt === startedAt) return;
    clearTimeout(timer);
    clearTimeout(expiry);
    unsubscribe();
  });
  return (deadline: number | null) => {
    clearTimeout(expiry);
    expiry =
      deadline !== null && useMeetingRecordingStore.getState().isRecording
        ? setTimeout(update, Math.max(0, Math.ceil(deadline) - Date.now()))
        : undefined;
  };
}

// Topic snapshots of past conversations, loaded once when a recording starts.
// Suggestions of the `adjacent` kind are the only thing that reads them, and they
// are read from what is already stored on each note — no extra pass over audio,
// no model call.
let conversationHistory: ConversationTopicSnapshot[] = [];

async function loadConversationHistory(currentNoteId: number | null) {
  conversationHistory = [];
  try {
    const notes = await window.electronAPI?.getNotes?.("meeting", 60);
    if (!Array.isArray(notes)) return;
    conversationHistory = notes
      .filter((note) => note.id !== currentNoteId && note.conversation_topics)
      .map((note) => {
        try {
          const parsed = JSON.parse(note.conversation_topics as string);
          return parsed && Array.isArray(parsed.nodes) ? parsed : null;
        } catch {
          return null;
        }
      })
      .filter(Boolean) as ConversationTopicSnapshot[];
  } catch (error) {
    logger.info(
      "Could not load conversation history for suggestions",
      { error: (error as Error)?.message },
      "conversation-aide"
    );
  }
}

// Writes the transcript to the note mid-recording.
//
// Until this existed the transcript lived only in renderer memory until stop, so
// a crash, an OOM kill, or a closed laptop lost the entire conversation — the one
// failure in this product that cannot be retried, because the room has gone home.
// How loud each second of this sitting was: the per-second RMS of the
// microphone level the live line draws from (`useLevelHistory` keeps its last
// ten minutes; this keeps the whole sitting). Written to the note at Finish, so
// the finished contour keeps the shape the live line had
// (`conversationLoudness.mjs`). `sittingLoudnessSeed` is what a resumed
// conversation already held, kept ahead of this sitting.
let sittingLevels: { at: number; level: number; sumSq: number; n: number }[] = [];
let sittingLoudnessSeed: string | null = null;

useMeetingRecordingStore.subscribe((state, previous) => {
  if (!state.isRecording || state.currentMicLevel === previous.currentMicLevel) return;
  addLevelSample(sittingLevels, Date.now(), state.currentMicLevel);
});

/**
 * This conversation's loudness in its stored form, for the Finish write: the
 * sittings it already held and this one. Null when nothing was measured.
 */
export function sittingLoudness(): string | null {
  return encodeLoudness(sittingLoudnessSeed, sittingLevels);
}

// Checkpoints are cheap (one UPDATE of text already in hand) and idempotent.
//
// This used to run on a blind 20-second interval, which meant a crash could take
// twenty seconds of speech with it and, worse, that a conversation ending in a
// long pause could lose its last utterance entirely. It is now driven by the
// transcript itself: every finalized utterance schedules a write. The short
// debounce keeps a fast back-and-forth from issuing one UPDATE per sentence
// while still bounding the loss to a couple of seconds.
const CHECKPOINT_DEBOUNCE_MS = 2_000;
let checkpointTimer: ReturnType<typeof setTimeout> | null = null;
let checkpointNoteId: number | null = null;
let checkpointLastWritten = "";

function startTranscriptCheckpoints(noteId: number | null) {
  stopTranscriptCheckpoints();
  checkpointNoteId = noteId;
  checkpointLastWritten = "";
  // A new recording starts healthy. Carrying the previous conversation's
  // failure forward would warn about speech that is not at risk.
  useMeetingRecordingStore.setState({
    checkpointFailedSince: null,
    checkpointedSegments: 0,
    lastCheckpointAt: null,
    lastSegmentAt: null,
    lastCallSpeechAt: null,
    lastSoundAt: null,
  });
}

/** Write now, skipping the debounce. Used when recording stops. */
function flushTranscriptCheckpoint() {
  if (checkpointTimer) {
    clearTimeout(checkpointTimer);
    checkpointTimer = null;
  }
  const noteId = checkpointNoteId;
  if (!noteId) return;
  const state = useMeetingRecordingStore.getState();
  if (!state.segments.length) return;
  const serialized = serializeTranscriptSegments(state.segments);
  if (serialized === checkpointLastWritten) return;
  const attemptedCount = state.segments.length;
  const topics = conversationTopicTracker
    ? namedTopicSnapshot(conversationTopicTracker.snapshot(Date.now()) as ConversationTopicSnapshot)
    : undefined;
  // With the words, so a crash keeps the loudness up to the last turn written.
  const loudness = sittingLoudness();
  // The result is read now instead of thrown away with `void`.
  //
  // Checkpointing already bounded what a crash could take. The other failure —
  // the database refusing, the disk full, the file locked — was completely
  // silent: you would record for an hour, press stop, and find out then. That
  // is precisely the "fails quietly at the end" the product's own standard
  // forbids, and it was the one case nothing watched.
  //
  // `checkpointLastWritten` is only advanced on success, so a failed write is
  // retried by the next utterance rather than being assumed done.
  void Promise.resolve(
    window.electronAPI?.updateNote?.(noteId, {
      transcript: serialized,
      ...(topics ? { conversation_topics: JSON.stringify(topics) } : {}),
      ...(loudness ? { conversation_loudness: loudness } : {}),
    })
  )
    .then((result) => {
      if (result && result.success === false) throw new Error("checkpoint refused");
      checkpointLastWritten = serialized;
      useMeetingRecordingStore.setState({
        checkpointFailedSince: null,
        checkpointedSegments: attemptedCount,
        lastCheckpointAt: Date.now(),
      });
    })
    .catch(() => {
      const current = useMeetingRecordingStore.getState().checkpointFailedSince;
      if (current === null) {
        useMeetingRecordingStore.setState({ checkpointFailedSince: Date.now() });
      }
    });
}

/** Called for each finalized utterance. */
function scheduleTranscriptCheckpoint() {
  if (!checkpointNoteId || checkpointTimer) return;
  checkpointTimer = setTimeout(() => {
    checkpointTimer = null;
    flushTranscriptCheckpoint();
  }, CHECKPOINT_DEBOUNCE_MS);
}

function stopTranscriptCheckpoints() {
  if (checkpointTimer) clearTimeout(checkpointTimer);
  checkpointTimer = null;
  checkpointNoteId = null;
  checkpointLastWritten = "";
}

/**
 * The topics as the record keeps them, for saving onto the note when a
 * recording finishes. It commits the tracker's held turn, so it is for the end
 * of a conversation only; anything drawn live reads `topicSnapshot` instead.
 */
export function getConversationTopicSnapshot(): ConversationTopicSnapshot | null {
  if (!conversationTopicTracker) return null;
  return namedTopicSnapshot(
    conversationTopicTracker.snapshot(Date.now(), {
      final: true,
    }) as ConversationTopicSnapshot
  );
}

// Rollback: allow the writing model to replace the tracker's final cuts.
const ENABLE_MODEL_RECORD_CUT = false;

/**
 * With the rollback enabled, cut the record where the writing model says
 * each topic starts (topicNamingRunner.ts `recordTopicStarts`),
 * stored onto the note with this recording's names on them. Resolves to what
 * was stored, or null: no writing model ready, no usable answer, a new
 * recording started meanwhile, or the note is gone. The record then keeps the
 * topics it was saved with. `naming` is the recording's
 * (`topicNamingGeneration`), read at Finish. Never throws: the names and the
 * summary come after it at Finish.
 */
export async function cutRecordTopics(
  noteId: number,
  segments: TranscriptSegment[],
  naming?: number
): Promise<ConversationTopicSnapshot | null> {
  if (!ENABLE_MODEL_RECORD_CUT) return null;
  const tracker = conversationTopicTracker;
  if (!tracker) return null;
  try {
    // The turns the tracker holds, at its times: a cut it does not know would be lost.
    const at = new Map<string, number>(
      tracker.utterances.map((utterance: { id: string; at: number }) => [
        utterance.id,
        utterance.at,
      ])
    );
    const utterances = segments.flatMap((segment) => {
      const id = String(segment.id);
      const when = at.get(id);
      return when === undefined ? [] : [{ id, text: segment.text, at: when }];
    });
    const starts = await recordTopicStarts(utterances, naming);
    if (!starts || tracker !== conversationTopicTracker) return null;
    if (useMeetingRecordingStore.getState().isRecording) return null;
    if (!tracker.setRecordCuts(starts)) return null;
    const snapshot = getConversationTopicSnapshot();
    if (!snapshot) return null;
    const api = window.electronAPI;
    const note = await api?.getNote?.(noteId);
    if (!note || note.deleted_at) return null;
    const result = await api.updateNote(noteId, { conversation_topics: JSON.stringify(snapshot) });
    return result?.success ? snapshot : null;
  } catch (error) {
    logger.debug(
      "Topic record cut failed",
      { error: error instanceof Error ? error.message : String(error) },
      "topics"
    );
    return null;
  }
}

async function stopConversationAide() {
  // The live topic check asks nothing more once the recording stopped.
  stopLiveTopics();
  // Write whatever is pending before dropping the note id, so a conversation
  // that ends mid-debounce still lands its last utterance.
  flushTranscriptCheckpoint();
  stopTranscriptCheckpoints();
  const aide = conversationAideSession;
  conversationAideSession = null;
  await aide?.shutdown();
  conversationCards.clear();
  useMeetingRecordingStore.setState({ questionCards: [] });
}

export const getMicAnalyser = (): AnalyserNode | null => micAnalyser;

/**
 * How far behind the conversation the transcript is (`helpers/transcriptLag.mjs`).
 * Fed by main's speech changes and by the audio position on each partial and
 * final; read once a second by the badge beside the clock, which moves its
 * smoothing on. Outside React state: it changes with every partial.
 */
const transcriptLag = new TranscriptLag();

/**
 * A room's segments as main reports them (`helpers/segmentActivity.mjs`): one
 * recording's session, what is open and which finals are still to come. Read
 * by the aide's wait on a reply, and published as `segmentOpen` and
 * `segmentsPending`, which age out by themselves if main goes quiet.
 */
const segmentActivity = new SegmentActivityState();
let segmentActivityTimer: ReturnType<typeof setTimeout> | null = null;

function publishSegmentActivity() {
  if (segmentActivityTimer) clearTimeout(segmentActivityTimer);
  segmentActivityTimer = null;
  const now = Date.now();
  const segmentOpen = segmentActivity.isOpen(now);
  const segmentsPending = segmentActivity.pendingCount(now);
  const state = useMeetingRecordingStore.getState();
  if (state.segmentOpen !== segmentOpen || state.segmentsPending !== segmentsPending) {
    useMeetingRecordingStore.setState({ segmentOpen, segmentsPending });
  }
  const next = segmentActivity.nextExpiry(now);
  if (next !== null) segmentActivityTimer = setTimeout(publishSegmentActivity, next - now);
}

function resetSegmentActivity(session: number | null = null) {
  segmentActivity.reset(session);
  publishSegmentActivity();
}

export function readTranscriptLag(now: number): {
  visible: boolean;
  behindMs: number;
  warning: boolean;
} {
  return transcriptLag.read(now);
}

function pushConfig(enabled: boolean, expectedCount: number) {
  if (pushConfigTimeout) clearTimeout(pushConfigTimeout);
  pushConfigTimeout = setTimeout(() => {
    (
      window.electronAPI as unknown as {
        setMeetingSessionSpeakerConfig?: (config: {
          enabled: boolean;
          expectedCount: number;
        }) => void;
      }
    )?.setMeetingSessionSpeakerConfig?.({ enabled, expectedCount });
  }, 150);
}

export function setSessionDiarizationEnabled(enabled: boolean): void {
  useMeetingRecordingStore.setState({ sessionDiarizationEnabled: enabled });
  pushConfig(enabled, useMeetingRecordingStore.getState().sessionExpectedCount);
  const noteId = useMeetingRecordingStore.getState().recordingNoteId;
  if (noteId != null) {
    window.electronAPI?.updateNote?.(noteId, { diarization_enabled: enabled ? 1 : 0 });
  }
}

export function setSessionExpectedCount(count: number): void {
  const clamped = Math.max(1, Math.min(MAX_SPEAKER_COUNT, count));
  useMeetingRecordingStore.setState({
    sessionExpectedCount: clamped,
    userTouchedStepper: true,
  });
  pushConfig(useMeetingRecordingStore.getState().sessionDiarizationEnabled, clamped);
  const noteId = useMeetingRecordingStore.getState().recordingNoteId;
  if (noteId != null) {
    window.electronAPI?.updateNote?.(noteId, { expected_speaker_count: clamped });
  }
}

function setSystemPartialSpeakerIdentity(speakerId: string | null, speakerName: string | null) {
  systemPartialSpeakerIdValue = speakerId;
  useMeetingRecordingStore.setState({
    systemPartialSpeakerId: speakerId,
    systemPartialSpeakerName: speakerName,
  });
}

function applySpeakerIdentification(
  segment: TranscriptSegment,
  identification: SpeakerIdentification
): TranscriptSegment {
  if (
    segment.source !== "system" ||
    !isSegmentWithinIdentificationWindow(segment, identification) ||
    (segment.speaker && !segment.speakerIsPlaceholder && segment.speakerStatus !== "provisional") ||
    segment.speakerLocked
  ) {
    return segment;
  }

  return normalizeTranscriptSegment({
    ...segment,
    speaker: identification.speakerId,
    speakerName: identification.displayName ?? segment.speakerName,
    speakerIsPlaceholder: false,
    speakerStatus: "confirmed",
  });
}

function rememberSystemSpeaker(
  speakerId: string | null,
  speakerName: string | null,
  speakerIsPlaceholder: boolean,
  updatedAt = Date.now()
) {
  recentSystemSpeaker = speakerId
    ? {
        speakerId,
        speakerName,
        speakerIsPlaceholder,
        updatedAt,
      }
    : null;
}

function getRecentSystemSpeaker(nowMs: number) {
  if (!recentSystemSpeaker) return null;
  return nowMs - recentSystemSpeaker.updatedAt <= SYSTEM_SPEAKER_CARRY_FORWARD_MS
    ? recentSystemSpeaker
    : null;
}

function reserveSpeakerIndex(speakerId?: string) {
  const idx = getSpeakerNumericIndex(speakerId);
  if (idx == null) return;
  nextPlaceholderSpeakerIndex = Math.max(nextPlaceholderSpeakerIndex, idx + 1);
}

// Other-speaker cap is expectedCount - 1 (the mic track is "you"); mirrors the
// backend cap so live labels can't climb past the count the user expects.
function mintPlaceholderSpeakerId(): string {
  const expected = useMeetingRecordingStore.getState().sessionExpectedCount;
  const cap = Math.max(1, expected - 1);
  const index = Math.min(nextPlaceholderSpeakerIndex, cap - 1);
  nextPlaceholderSpeakerIndex = Math.max(nextPlaceholderSpeakerIndex, index + 1);
  return `speaker_${index}`;
}

function assignProvisionalSpeaker(segment: TranscriptSegment): TranscriptSegment {
  if (segment.source !== "system" || segment.speaker) return segment;

  const nowMs = segment.timestamp ?? Date.now();
  if (systemPartialSpeakerIdValue) {
    reserveSpeakerIndex(systemPartialSpeakerIdValue);
    return normalizeTranscriptSegment({
      ...segment,
      speaker: systemPartialSpeakerIdValue,
      speakerIsPlaceholder: true,
      speakerStatus: "provisional",
    });
  }

  const recent = getRecentSystemSpeaker(nowMs);
  if (recent?.speakerId) {
    reserveSpeakerIndex(recent.speakerId);
    return normalizeTranscriptSegment({
      ...segment,
      speaker: recent.speakerId,
      speakerName: recent.speakerName ?? undefined,
      speakerIsPlaceholder: recent.speakerIsPlaceholder,
      speakerStatus: "provisional",
    });
  }

  const previousSystemSegment = [...segmentsRefValue]
    .reverse()
    .find(
      (candidate) =>
        candidate.source === "system" &&
        candidate.speaker &&
        candidate.timestamp != null &&
        nowMs - candidate.timestamp <= SYSTEM_SPEAKER_CARRY_FORWARD_MS
    );

  if (previousSystemSegment?.speaker) {
    reserveSpeakerIndex(previousSystemSegment.speaker);
    return normalizeTranscriptSegment({
      ...segment,
      speaker: previousSystemSegment.speaker,
      speakerName: previousSystemSegment.speakerName,
      speakerIsPlaceholder: true,
      speakerStatus: "provisional",
    });
  }

  // Somebody new is the live identifier's call, made from a whole turn of
  // their voice (liveSpeakerIdentifier.js). A line it said nothing about is
  // most often a short reply ("Right, right.") after a pause, so it stays
  // with the last voice heard on the call; minting here gave a two-person
  // call a seventh speaker. The identifier can still move it.
  const lastSystemSpeaker = [...segmentsRefValue]
    .reverse()
    .find((candidate) => candidate.source === "system" && candidate.speaker);
  if (lastSystemSpeaker?.speaker) {
    return normalizeTranscriptSegment({
      ...segment,
      speaker: lastSystemSpeaker.speaker,
      speakerName: lastSystemSpeaker.speakerName,
      speakerIsPlaceholder: lastSystemSpeaker.speakerIsPlaceholder ?? true,
      speakerStatus: "provisional",
    });
  }

  const speakerId = mintPlaceholderSpeakerId();

  return normalizeTranscriptSegment({
    ...segment,
    speaker: speakerId,
    speakerIsPlaceholder: true,
    speakerStatus: "provisional",
  });
}

/** Stop capturing. The IPC listeners stay: see `stopRecording`. */
async function releaseCapture(): Promise<void> {
  await flushAndDisconnectProcessor(micProcessor);
  micProcessor = null;

  micSource?.disconnect();
  micSource = null;

  micAnalyser?.disconnect();
  micAnalyser = null;

  try {
    micStream?.getTracks().forEach((t) => t.stop());
  } catch {}
  micStream = null;

  try {
    await micContext?.close();
  } catch {}
  micContext = null;

  await flushAndDisconnectProcessor(systemProcessor);
  systemProcessor = null;

  systemSource?.disconnect();
  systemSource = null;

  stopMediaStream(systemStream);
  systemStream = null;

  try {
    await systemContext?.close();
  } catch {}
  systemContext = null;
}

async function cleanup(): Promise<void> {
  await releaseCapture();
  ipcCleanups.forEach((fn) => fn());
  ipcCleanups = [];
  resetSegmentActivity();
  isPrepared = false;
  isRecordingFlag = false;
  isStartingFlag = false;
}

export async function prepareTranscription(): Promise<void> {
  if (isPrepared || isRecordingFlag || isStartingFlag) return;
  if (preparePromise) return preparePromise;

  logger.info("Meeting transcription preparing (pre-warming WebSockets)...", {}, "meeting");

  const promise = (async () => {
    try {
      const result = await window.electronAPI?.meetingTranscriptionPrepare?.(
        getMeetingTranscriptionOptions()
      );

      if (result?.success) {
        isPrepared = true;
        logger.info(
          "Meeting transcription prepared",
          { alreadyPrepared: result.alreadyPrepared },
          "meeting"
        );
      } else {
        logger.error("Meeting transcription prepare failed", { error: result?.error }, "meeting");
      }
    } catch (err) {
      logger.error(
        "Meeting transcription prepare error",
        { error: (err as Error).message },
        "meeting"
      );
    } finally {
      preparePromise = null;
    }
  })();

  preparePromise = promise;
  await promise;
}

export interface StartRecordingArgs {
  noteId: number | null;
  noteTitle: string | null;
  folderId: number | null;
  seedSegments?: TranscriptSegment[];
  /** The marks a continued conversation already carries, stored form. */
  seedMoments?: unknown;
  /** The loudness a continued conversation already carries, stored form. */
  seedLoudness?: string | null;
  diarizationEnabled?: boolean | null;
  expectedCount?: number | null;
  /** False when nobody said how many are on the call: `expectedCount` is then
   *  only a ceiling, and after Finish the voices are counted, not forced. */
  speakerCountKnown?: boolean;
  mode?: ConversationRecordingMode;
}

/**
 * Mark this moment of the running conversation.
 *
 * Saved to the note immediately rather than at stop: the mark is pressed
 * because the moment matters, and a crash before stop would take exactly the
 * moments somebody thought most worth keeping. A refused write is not retried
 * here — every later mark rewrites the whole list, and stop writes it again.
 *
 * @returns the moment, or null when nothing is recording or it was a repeat
 *   press inside the same second.
 */
export async function markMoment(at: number = Date.now()): Promise<ConversationMoment | null> {
  const state = useMeetingRecordingStore.getState();
  if (!state.isRecording) return null;
  const { moments, added } = addMoment(state.moments, at);
  if (!added) return null;
  const next = moments as ConversationMoment[];
  useMeetingRecordingStore.setState({ moments: next });
  if (state.recordingNoteId != null) {
    await window.electronAPI?.updateNote?.(state.recordingNoteId, {
      conversation_marks: JSON.stringify(next),
    });
  }
  return next.find((moment) => moment.at === at) ?? null;
}

/**
 * Put the speakers found after Stop onto the words they said.
 *
 * Only this sitting's words: a conversation resumed within half an hour holds
 * an earlier sitting whose offsets count from a different start, so its words
 * are matched by when they were said (`timestamp` from `startedAt` on) and the
 * new voices are numbered after the ones already there — two sittings' "Speaker
 * 1" may be two different people, and the labels must not claim otherwise.
 *
 * If that conversation is being recorded again right now, the live segments are
 * updated instead of the note, so the next checkpoint keeps the speakers rather
 * than writing over them.
 */
export async function applyConversationSpeakers(
  payload: ConversationSpeakersPayload
): Promise<void> {
  const { noteId, startedAt, turns } = payload ?? ({} as ConversationSpeakersPayload);
  if (!noteId || !Array.isArray(turns) || !turns.length) return;
  const state = useMeetingRecordingStore.getState();
  // The store's segments while they are still this note's — recording again
  // after a resume, or just stopped and not yet saved. Reading the database
  // then could miss the tail, and the save after it would erase the speakers.
  const live = state.recordingNoteId === noteId && state.segments.length > 0;
  let segments: TranscriptSegment[] = live ? state.segments : [];
  if (!live) {
    const note = await window.electronAPI?.getNote?.(noteId);
    try {
      const parsed = note?.transcript ? JSON.parse(note.transcript) : [];
      segments = Array.isArray(parsed) ? parsed : [];
    } catch {
      segments = [];
    }
  }
  const sitting = segments.filter(
    (segment) =>
      Number.isFinite(segment.timestamp) &&
      (segment.timestamp as number) >= startedAt - 1000 &&
      Number.isFinite(segment.startMs)
  );
  const { assignments, speakers, renamed } = assignSpeakers(sitting, turns);
  if (!speakers.length) return;
  const before = segments
    .filter((segment) => !assignments.has(String(segment.id)))
    .reduce((most, segment) => Math.max(most, speakerNumber(segment.speaker) ?? 0), 0);
  const numbered = (found: string) => `speaker_${(speakerNumber(found) ?? 0) + before}`;
  // Each person's voice, kept under the number the reader sees, so that
  // naming it later teaches Barley; and the name of each voice Barley is sure
  // it knows (knownVoices.mjs). A name Barley gives is not kept as a voice:
  // only a reader's own answer teaches.
  const voices: Record<string, number[]> = {};
  const names = new Map<string, string>();
  for (const [label, found] of renamed) {
    const voice = payload.voices?.[label];
    if (voice?.length) voices[numbered(found)] = voice;
    const known = payload.known?.[label];
    if (known?.sure && known.name) names.set(numbered(found), known.name);
  }
  const next = segments.map((segment) => {
    const found = assignments.get(String(segment.id));
    if (!found) return segment;
    const speaker = numbered(found);
    const name = names.get(speaker);
    return {
      ...segment,
      speaker,
      speakerName: name,
      speakerIsPlaceholder: !name,
      speakerStatus: "provisional" as const,
    };
  });
  if (Object.keys(voices).length) {
    void window.electronAPI?.saveRoomVoices?.(noteId, voices);
  }
  if (live) {
    segmentsRefValue = next;
    useMeetingRecordingStore.setState({ segments: next });
    // Recording again: the checkpoint will write it. Stopped: nothing else will.
    if (state.isRecording) return;
  }
  await window.electronAPI?.updateNote?.(noteId, {
    transcript: serializeTranscriptSegments(next),
  });
}

/** What main sends once a call's audio has been heard whole. */
export interface CallRecountPayload {
  sessionId?: string;
  noteId?: number | null;
  recount?: Array<{ timestamp: number; text: string; speaker: string }>;
}

/**
 * Put the call's recount onto its transcript: every line from this computer's
 * audio on the voice the whole call puts it on, not the guess made live from
 * a clip (helpers/callSpeakers.mjs). Applied as `applyConversationSpeakers`
 * applies a room's: to the live segments while they are still this note's,
 * otherwise to the stored note.
 */
export async function applyCallSpeakers(payload: CallRecountPayload): Promise<void> {
  const { noteId, recount } = payload ?? {};
  if (!noteId || !Array.isArray(recount) || !recount.length) return;
  const state = useMeetingRecordingStore.getState();
  const live = state.recordingNoteId === noteId && state.segments.length > 0;
  let segments: TranscriptSegment[] = live ? state.segments : [];
  if (!live) {
    const note = await window.electronAPI?.getNote?.(noteId);
    try {
      const parsed = note?.transcript ? JSON.parse(note.transcript) : [];
      segments = Array.isArray(parsed) ? parsed : [];
    } catch {
      segments = [];
    }
  }
  const { segments: next, changed } = applyCallRecount(segments, recount) as {
    segments: TranscriptSegment[];
    changed: number;
  };
  logger.info("Call recount applied", { noteId, lines: recount.length, changed }, "meeting");
  if (next === segments) return;
  if (live) {
    segmentsRefValue = next;
    useMeetingRecordingStore.setState({ segments: next });
    if (state.isRecording) return;
  }
  await window.electronAPI?.updateNote?.(noteId, {
    transcript: serializeTranscriptSegments(next),
  });
}

export async function startRecording(args: StartRecordingArgs): Promise<void> {
  // Record pressed straight after Finish: the stop's cleanup would otherwise
  // tear down this recording's capture and listeners when it lands.
  if (stopping) await stopping;
  if (isRecordingFlag || isStartingFlag) return;
  isStartingFlag = true;

  const recordingMode = args.mode ?? "online";
  const initialEnabled =
    recordingMode === "in_room"
      ? false
      : (args.diarizationEnabled ??
        (getSettings() as { speakerDiarizationEnabled?: boolean }).speakerDiarizationEnabled ??
        true);
  const initialCount = Math.max(
    1,
    Math.min(MAX_SPEAKER_COUNT, args.expectedCount ?? DEFAULT_EXPECTED_SPEAKER_COUNT)
  );

  const systemAudioAccessPromise =
    recordingMode === "in_room"
      ? Promise.resolve(DEFAULT_SYSTEM_AUDIO_ACCESS)
      : (window.electronAPI?.checkSystemAudioAccess?.() ??
        Promise.resolve(DEFAULT_SYSTEM_AUDIO_ACCESS));

  logger.info("Meeting transcription starting...", {}, "meeting");
  const seed = args.seedSegments ?? [];
  const locks = new Map<string, string>();
  let maxSpeakerIndex = -1;
  for (const s of seed) {
    const idx = getSpeakerNumericIndex(s.speaker);
    if (idx != null && idx > maxSpeakerIndex) maxSpeakerIndex = idx;
    if (s.speakerLocked && s.speaker && s.speakerName) {
      locks.set(s.speaker, s.speakerName);
    }
  }

  segmentsRefValue = seed;
  transcriptLag.reset();
  resetSegmentActivity();
  sittingLevels = [];
  sittingLoudnessSeed = args.seedLoudness ?? null;
  speakerIdentifications = [];
  nextPlaceholderSpeakerIndex = maxSpeakerIndex + 1;
  recentSystemSpeaker = null;
  speakerLocks = locks;
  systemPartialSpeakerIdValue = null;

  const recordingStartedAt = Date.now();
  useMeetingRecordingStore.setState({
    isRecording: true,
    recordingStartedAt,
    isTranscribing: true,
    recordingNoteId: args.noteId,
    recordingNoteTitle: args.noteTitle,
    recordingFolderId: args.folderId,
    sessionDiarizationEnabled: initialEnabled,
    sessionExpectedCount: initialCount,
    userTouchedStepper: args.expectedCount != null,
    segments: seed,
    transcript: buildTranscriptText(seed),
    moments: parseMoments(args.seedMoments) as ConversationMoment[],
    micPartial: "",
    systemPartial: "",
    systemPartialSpeakerId: null,
    systemPartialSpeakerName: null,
    diarizationSessionId: null,
    error: null,
    recordingMode,
  });

  startConversationAide(args.noteId, recordingMode);
  // Topic tracking is not part of the aide and is not gated by its settings: the
  // open-thread stack and the topic graph are core surfaces, and they cost one
  // set intersection per utterance. The tracker deliberately outlives the stop so
  // the final snapshot can still be read and saved onto the note.
  // In a room, in English, the change detector cuts the topics (topicChange.mjs):
  // it learned from people talking in rooms, in English. Everything else keeps
  // the tracker's own cuts. From 8 minutes into a topic it also cuts at a weaker
  // change of subject, so one narrow subject does not fill the whole lane.
  const roomInEnglish =
    recordingMode === "in_room" && getBaseLanguageCode(getSettings().preferredLanguage) === "en";
  const proposalGreyEnabled = roomInEnglish && getSettings().topicProposalGreyEnabled;
  let scheduleProposalExpiry: ((deadline: number | null) => void) | undefined;
  const tracker: ConversationTopicTracker = new ConversationTopicTracker({
    detector: roomInEnglish ? { split: LONG_TOPIC_SPLIT } : false,
    proposalStartedAt: recordingStartedAt,
    proposalGreyEnabled,
    proposalJudge: proposalGreyEnabled
      ? {
          ask: askTopicProposal,
          text: (id: string) =>
            useMeetingRecordingStore.getState().segments.find((segment) => segment.id === id)
              ?.text ?? "",
          active: () =>
            conversationTopicTracker === tracker &&
            useMeetingRecordingStore.getState().isRecording &&
            getSettings().topicProposalJudgeEnabled,
          now: () => Date.now() / 1000,
        }
      : undefined,
    onProposalCut: publishTrackedTopics,
    onProposalDeadline: (deadline: number | null) => scheduleProposalExpiry?.(deadline),
  });
  conversationTopicTracker = tracker;
  if (proposalGreyEnabled) {
    scheduleProposalExpiry = startTopicProposalClock(tracker, recordingStartedAt);
  }
  // Each turn and each candidate name is embedded on this computer, so the
  // tracker can cut and name a topic by meaning; a name that arrives is drawn
  // at once.
  topicVectors?.stop();
  topicVectors = new TopicVectorFeeder({
    tracker: conversationTopicTracker,
    embed: async (texts: string[]) => (await window.electronAPI?.embedTexts?.(texts)) ?? null,
    onChange: publishTrackedTopics,
  });
  // Names from the writing model, when one is chosen; none is sent otherwise.
  void startTopicNaming(publishTopicNames, publishTrackedTopics);
  // The snapshot too: it is published only when an utterance lands, so until
  // the first one the flow card on the recording screen would otherwise draw
  // the previous conversation's topics as if they were this one's.
  useMeetingRecordingStore.setState({ openThreads: [], suggestions: [], topicSnapshot: null });
  void loadConversationHistory(args.noteId);
  startTranscriptCheckpoints(args.noteId);

  isRecordingFlag = true;

  if (preparePromise) {
    logger.debug("Waiting for in-flight prepare to finish...", {}, "meeting");
    await preparePromise;
  }

  try {
    const startTime = performance.now();
    // A count the caller chose reaches main before the start, not after it:
    // main fixes the call route's speaker cap when the recording starts, and
    // without a count it assumes a one-on-one, so every other voice on a call
    // became one speaker. (The stepper's debounced push only covers changes
    // made while recording.)
    if (recordingMode === "online" && args.expectedCount != null) {
      await (
        window.electronAPI as unknown as {
          setMeetingSessionSpeakerConfig?: (config: {
            enabled: boolean;
            expectedCount: number;
            countKnown: boolean;
          }) => Promise<unknown>;
        }
      )?.setMeetingSessionSpeakerConfig?.({
        enabled: initialEnabled,
        expectedCount: initialCount,
        countKnown: args.speakerCountKnown !== false,
      });
    }
    const initialSystemAudioAccess =
      (await systemAudioAccessPromise) ?? getFallbackSystemAudioAccess();
    const { initialSystemAudioStrategy, initialDisplayCaptureStrategy, systemCapturePromise } =
      prepareMeetingSystemAudioCapture(initialSystemAudioAccess, recordingMode);

    const [startResult, micResult, initialSystemCaptureResult] = await Promise.all([
      (recordingMode === "in_room"
        ? getRoomTranscriptionOptions()
        : Promise.resolve(getMeetingTranscriptionOptions())
      ).then((options) =>
        window.electronAPI?.meetingTranscriptionStart?.({
          ...options,
          noteId: args.noteId ?? null,
          recordingMode,
        })
      ),
      getMeetingMicConstraints().then(async (constraints) => {
        try {
          return await navigator.mediaDevices.getUserMedia(constraints);
        } catch (err) {
          const hasExactDevice =
            typeof constraints.audio === "object" &&
            constraints.audio !== null &&
            "deviceId" in constraints.audio;
          if (hasExactDevice) {
            try {
              const fallbackStream = await navigator.mediaDevices.getUserMedia({
                audio: MEETING_MIC_PRIMARY_AUDIO_CONSTRAINTS,
              });
              logger.info(
                "Meeting mic capture recovered using default device",
                { error: (err as Error).message },
                "meeting"
              );
              return fallbackStream;
            } catch (fallbackErr) {
              logger.error(
                "Meeting mic capture failed, continuing with system audio only",
                { error: (fallbackErr as Error).message },
                "meeting"
              );
              return null;
            }
          }
          logger.error(
            "Meeting mic capture failed, continuing with system audio only",
            { error: (err as Error).message, constraints },
            "meeting"
          );
          return null;
        }
      }),
      systemCapturePromise,
    ]);
    let systemCaptureResult = initialSystemCaptureResult;

    const streamsMs = performance.now() - startTime;
    if (!isRecordingFlag) {
      logger.info("Meeting transcription aborted during setup (stop called)", {}, "meeting");
      stopMediaStream(micResult);
      stopMediaStream(systemCaptureResult.stream);
      isStartingFlag = false;
      return;
    }

    if (!startResult?.success) {
      logger.error(
        "Meeting transcription IPC start failed",
        { error: startResult?.error },
        "meeting"
      );
      useMeetingRecordingStore.setState({
        error: startResult?.error || "Failed to start meeting transcription",
        isRecording: false,
        recordingStartedAt: null,
        isTranscribing: false,
      });
      stopMediaStream(micResult);
      stopMediaStream(systemCaptureResult.stream);
      isRecordingFlag = false;
      isStartingFlag = false;
      await stopConversationAide();
      return;
    }

    // Before any listener: events of another session change nothing here.
    if (startResult.inRoomSession != null) resetSegmentActivity(startResult.inRoomSession);

    const systemAudioMode = startResult.systemAudioMode || initialSystemAudioAccess.mode;
    const systemAudioStrategy = startResult.systemAudioStrategy || initialSystemAudioStrategy;
    systemCaptureResult = await ensureRendererSystemAudioCapture({
      initialDisplayCaptureStrategy,
      systemAudioStrategy,
      systemCaptureResult,
    });
    const systemAudioHandledInMain =
      systemAudioMode !== "unsupported" && !isRendererSystemAudioStrategy(systemAudioStrategy);
    if (systemAudioHandledInMain && systemCaptureResult.stream) {
      stopMediaStream(systemCaptureResult.stream);
      systemCaptureResult = { stream: null, error: null };
    }
    const systemCaptureError = systemAudioHandledInMain ? null : systemCaptureResult.error;

    if (!micResult && (systemAudioHandledInMain || systemCaptureResult.stream)) {
      useMeetingRecordingStore.setState({
        error: "Microphone capture failed. Continuing with system audio only.",
      });
    }

    if (!micResult && !systemCaptureResult.stream && !systemAudioHandledInMain) {
      logger.error("Meeting transcription has no available audio source", {}, "meeting");
      useMeetingRecordingStore.setState({
        error:
          systemAudioMode === "unsupported"
            ? "No microphone is available and system audio capture is unsupported on this device."
            : systemCaptureError?.message ||
              "No microphone is available and system audio capture could not be started.",
        isRecording: false,
        recordingStartedAt: null,
        isTranscribing: false,
      });
      await window.electronAPI?.meetingTranscriptionStop?.();
      isRecordingFlag = false;
      isStartingFlag = false;
      await stopConversationAide();
      return;
    }

    const segmentCleanup = window.electronAPI?.onMeetingTranscriptionSegment?.(
      (data: {
        text: string;
        source: "mic" | "system";
        type: "partial" | "final" | "retract";
        timestamp?: number;
        startMs?: number;
        endMs?: number;
        audioEndedAt?: number;
        session?: number;
      }) => {
        // A final read for a room recording that has since ended: not this one's.
        if (
          data.session != null &&
          segmentActivity.session !== null &&
          data.session !== segmentActivity.session
        ) {
          logger.warn(
            "Final from another in-room session ignored",
            { session: data.session, current: segmentActivity.session },
            "meeting"
          );
          return;
        }
        // Text for the audio up to here is on screen now (a final with no
        // words included: its audio is settled all the same).
        if (data.type !== "retract") transcriptLag.text({ audioEndedAt: data.audioEndedAt });
        if (data.type === "retract") {
          const current = useMeetingRecordingStore.getState().segments;
          const removed = current.filter(
            (seg) =>
              seg.source === data.source &&
              seg.timestamp === data.timestamp &&
              seg.text === data.text
          );
          const next = current.filter(
            (seg) =>
              !(
                seg.source === data.source &&
                seg.timestamp === data.timestamp &&
                seg.text === data.text
              )
          );
          removed.forEach((seg) => conversationAideSession?.onRetracted(seg.id));
          segmentsRefValue = next;
          useMeetingRecordingStore.setState({
            segments: next,
            transcript: buildTranscriptText(next),
          });
          return;
        }

        if (data.type === "partial") {
          if (data.source === "mic") {
            useMeetingRecordingStore.setState({ micPartial: data.text });
          } else {
            useMeetingRecordingStore.setState({ systemPartial: data.text });
            if (!systemPartialSpeakerIdValue) {
              // Reuse the recent system speaker before minting — the partial id is
              // cleared after every final, so always minting spawned one per utterance.
              const carried = getRecentSystemSpeaker(Date.now());
              setSystemPartialSpeakerIdentity(
                carried?.speakerId ?? mintPlaceholderSpeakerId(),
                carried?.speakerName ?? null
              );
            }
          }
          return;
        }

        let rawSegment: TranscriptSegment = normalizeTranscriptSegment({
          id: `${segmentIdPrefix}-${++segmentCounter}`,
          text: data.text,
          source: data.source,
          timestamp: data.timestamp,
          ...(Number.isFinite(data.startMs) && Number.isFinite(data.endMs)
            ? { startMs: data.startMs, endMs: data.endMs }
            : {}),
          ...(recordingMode === "in_room"
            ? {
                speaker: "room",
                speakerName: "Conversation",
                speakerIsPlaceholder: true,
                speakerStatus: "confirmed" as const,
              }
            : {}),
        });

        for (let i = speakerIdentifications.length - 1; i >= 0; i -= 1) {
          rawSegment = applySpeakerIdentification(rawSegment, speakerIdentifications[i]);
        }

        const provisional = assignProvisionalSpeaker(rawSegment);
        reserveSpeakerIndex(provisional.speaker);
        const lockedName = provisional.speaker ? speakerLocks.get(provisional.speaker) : undefined;
        const seg = lockedName
          ? lockTranscriptSpeaker(provisional, {
              speakerName: lockedName,
              speakerIsPlaceholder: false,
              suggestedName: undefined,
              suggestedProfileId: undefined,
            })
          : provisional;

        const { segments: prev, recordingStartedAt } = useMeetingRecordingStore.getState();
        seg.sentences = makeSentenceRecords(
          seg,
          Math.max(0, Date.now() - (recordingStartedAt ?? Date.now()))
        );
        const ts = seg.timestamp ?? Infinity;
        let i = prev.length;
        while (i > 0 && (prev[i - 1].timestamp ?? 0) > ts) i--;
        const next =
          i === prev.length ? [...prev, seg] : [...prev.slice(0, i), seg, ...prev.slice(i)];
        segmentsRefValue = next;

        const partialPatch = data.source === "mic" ? { micPartial: "" } : { systemPartial: "" };
        useMeetingRecordingStore.setState({
          segments: next,
          transcript: buildTranscriptText(next),
          ...partialPatch,
        });
        conversationAideSession?.onFinalizedSentences(seg, seg.sentences);
        trackConversationTopic(seg);
        // When a turn last landed, which is what tells a stalled backend apart
        // from a quiet room: the microphone level cannot distinguish them.
        useMeetingRecordingStore.setState({
          lastSegmentAt: Date.now(),
          ...(data.source === "system" ? { lastCallSpeechAt: Date.now() } : {}),
        });
        // The transcript just grew, so persist it. This is what bounds how much
        // of a conversation a crash can take with it.
        scheduleTranscriptCheckpoint();
        if (data.source === "system" && seg.speaker) {
          rememberSystemSpeaker(
            seg.speaker,
            seg.speakerName ?? null,
            !!seg.speakerIsPlaceholder,
            seg.timestamp ?? Date.now()
          );
        }
        if (data.source === "system") {
          setSystemPartialSpeakerIdentity(null, null);
        }
      }
    );
    if (segmentCleanup) ipcCleanups.push(segmentCleanup);

    const speechCleanup = window.electronAPI?.onMeetingTranscriptionSpeech?.((data) => {
      if (data.off) transcriptLag.off();
      else
        transcriptLag.speech({
          speaking: Boolean(data.speaking),
          at: data.at,
          dropped: data.dropped,
        });
    });
    if (speechCleanup) ipcCleanups.push(speechCleanup);

    const activityCleanup = window.electronAPI?.onMeetingTranscriptionActivity?.((data) => {
      if (segmentActivity.apply(data, Date.now())) publishSegmentActivity();
    });
    if (activityCleanup) ipcCleanups.push(activityCleanup);

    const speakerCleanup = window.electronAPI?.onMeetingSpeakerIdentified?.((data) => {
      reserveSpeakerIndex(data.speakerId);
      setSystemPartialSpeakerIdentity(data.speakerId, data.displayName ?? null);
      rememberSystemSpeaker(data.speakerId, data.displayName ?? null, false, data.endTime);
      speakerIdentifications = [
        ...speakerIdentifications.filter(
          (id) => id.endTime >= data.endTime - SPEAKER_IDENTIFICATION_RETENTION_MS
        ),
        data,
      ];
      const next = useMeetingRecordingStore
        .getState()
        .segments.map((segment) => applySpeakerIdentification(segment, data));
      segmentsRefValue = next;
      useMeetingRecordingStore.setState({ segments: next });
    });
    if (speakerCleanup) ipcCleanups.push(speakerCleanup);

    const mergeCleanup = window.electronAPI?.onMeetingSpeakersMerged?.((merges) => {
      let next = useMeetingRecordingStore.getState().segments;
      for (const { keep, remove, displayName } of merges) {
        next = next.map((seg) => {
          if (seg.speaker !== remove || seg.speakerLocked) return seg;
          return normalizeTranscriptSegment({
            ...seg,
            speaker: keep,
            speakerName: displayName ?? seg.speakerName,
          });
        });
      }
      segmentsRefValue = next;
      useMeetingRecordingStore.setState({ segments: next });

      for (const { keep, remove, displayName } of merges) {
        if (recentSystemSpeaker?.speakerId === remove) {
          recentSystemSpeaker.speakerId = keep;
          if (displayName) recentSystemSpeaker.speakerName = displayName;
        }

        for (const id of speakerIdentifications) {
          if (id.speakerId === remove) id.speakerId = keep;
        }

        const lockedName = speakerLocks.get(remove);
        if (lockedName) {
          speakerLocks.set(keep, lockedName);
          speakerLocks.delete(remove);
        }
      }
    });
    if (mergeCleanup) ipcCleanups.push(mergeCleanup);

    let reportedSpeechFailure = false;
    const errorCleanup = window.electronAPI?.onMeetingTranscriptionError?.((err) => {
      if (reportedSpeechFailure) return;
      reportedSpeechFailure = true;
      useMeetingRecordingStore.setState({ error: err });
      logger.error("Meeting transcription stream error", { error: err }, "meeting");
    });
    if (errorCleanup) ipcCleanups.push(errorCleanup);

    if (startResult.oneOnOneAttendee) {
      const synthetic: SpeakerIdentification = {
        speakerId: "speaker_0",
        displayName: startResult.oneOnOneAttendee.displayName,
        startTime: 0,
        endTime: Number.MAX_SAFE_INTEGER,
      };
      reserveSpeakerIndex(synthetic.speakerId);
      setSystemPartialSpeakerIdentity(synthetic.speakerId, synthetic.displayName);
      rememberSystemSpeaker(synthetic.speakerId, synthetic.displayName, false, Date.now());
      speakerIdentifications.push(synthetic);
    }

    const pendingMicChunks: ArrayBuffer[] = [];
    const pendingSystemChunks: ArrayBuffer[] = [];
    let socketReady = false;

    let micPipelinePromise: Promise<void> | null = null;
    if (micResult) {
      micStream = micResult;
      const ctx = new AudioContext({ sampleRate: 24000 });
      await detachFromOutputDevice(ctx);
      micContext = ctx;

      micPipelinePromise = createAudioPipeline({
        stream: micResult,
        context: ctx,
        onChunk: (chunk) => {
          if (!isRecordingFlag) return;
          if (socketReady) {
            window.electronAPI?.meetingTranscriptionSend?.(chunk, "mic");
            return;
          }
          pendingMicChunks.push(chunk.slice(0));
        },
      }).then(({ source, processor }) => {
        micSource = source;
        micProcessor = processor;

        // AnalyserNode must reach the destination for Chrome's pull-based
        // renderer to update its internal buffer; route through a muted gain.
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.4;
        const analyserSink = ctx.createGain();
        analyserSink.gain.value = 0;
        source.connect(analyser);
        analyser.connect(analyserSink);
        analyserSink.connect(ctx.destination);
        micAnalyser = analyser;

        const micTrack = micResult.getAudioTracks()[0];
        logger.info(
          "Mic capture started for meeting transcription",
          {
            label: micTrack?.label,
            settings: micTrack?.getSettings(),
          },
          "meeting"
        );
      });
    }

    if (micPipelinePromise) {
      await micPipelinePromise;
    }

    if (systemCaptureResult.stream) {
      const stream = systemCaptureResult.stream;
      systemStream = stream;

      const ctx = new AudioContext({ sampleRate: 24000 });
      await detachFromOutputDevice(ctx);
      systemContext = ctx;

      await createAudioPipeline({
        stream,
        context: ctx,
        onChunk: (chunk) => {
          if (!isRecordingFlag) return;
          if (socketReady) {
            window.electronAPI?.meetingTranscriptionSend?.(chunk, "system");
            return;
          }
          pendingSystemChunks.push(chunk.slice(0));
        },
      }).then(({ source, processor }) => {
        systemSource = source;
        systemProcessor = processor;
      });
    } else if (systemCaptureError) {
      if (systemAudioStrategy === "loopback") {
        logger.warn(
          "System audio loopback failed, continuing with mic only",
          { error: systemCaptureError.message },
          "meeting"
        );
        if (micResult) {
          useMeetingRecordingStore.setState({
            error: "System audio capture failed. Continuing with microphone only.",
          });
        }
      }
    }

    if (!isRecordingFlag) {
      logger.info(
        "Meeting transcription aborted during pipeline setup (stop called)",
        {},
        "meeting"
      );
      isStartingFlag = false;
      await cleanup();
      return;
    }

    isStartingFlag = false;
    socketReady = true;

    for (const chunk of pendingMicChunks) {
      window.electronAPI?.meetingTranscriptionSend?.(chunk, "mic");
    }
    for (const chunk of pendingSystemChunks) {
      window.electronAPI?.meetingTranscriptionSend?.(chunk, "system");
    }

    const totalMs = performance.now() - startTime;
    logger.info(
      "Meeting transcription started successfully",
      {
        systemAudioMode,
        systemAudioStrategy,
        bufferedChunks: pendingMicChunks.length,
        bufferedSystemChunks: pendingSystemChunks.length,
        streamsMs: Math.round(streamsMs),
        totalMs: Math.round(totalMs),
        wasPrepared: isPrepared,
      },
      "meeting"
    );
  } catch (err) {
    logger.error(
      "Meeting transcription setup failed",
      { error: (err as Error).message },
      "meeting"
    );
    useMeetingRecordingStore.setState({
      error: (err as Error).message,
      isRecording: false,
      recordingStartedAt: null,
      isTranscribing: false,
    });
    isRecordingFlag = false;
    isStartingFlag = false;
    await stopConversationAide();
    await cleanup();
  }
}

export interface StopRecordingResult {
  diarizationSessionId: string | null;
}

// A Finish still landing its last words, which owns the IPC listeners and
// main's session until it resolves.
let stopping: Promise<StopRecordingResult> | null = null;

export function stopRecording(): Promise<StopRecordingResult> {
  if (!isRecordingFlag) {
    return stopping ?? Promise.resolve({ diarizationSessionId: null });
  }
  stopping = finishRecording().finally(() => {
    stopping = null;
  });
  return stopping;
}

async function finishRecording(): Promise<StopRecordingResult> {
  isRecordingFlag = false;
  isStartingFlag = false;
  // Recording ends at the press; transcription does not. Main still holds the
  // speech since the last pause — up to twenty seconds in a room, more when
  // transcription is behind — and `isTranscribing` stays true until what it
  // makes of that has landed, because the post-conversation save waits on it.
  useMeetingRecordingStore.setState({
    isRecording: false,
    recordingStartedAt: null,
  });

  // Capture first, listeners last. Removing the listeners before asking main
  // to stop threw away every word main transcribed while stopping: measured,
  // the last 34 seconds of a 72-second conversation.
  await releaseCapture();

  let diarizationSessionId: string | null = null;
  try {
    const result = await window.electronAPI?.meetingTranscriptionStop?.();
    if (result?.diarizationSessionId) {
      diarizationSessionId = result.diarizationSessionId;
      useMeetingRecordingStore.setState({ diarizationSessionId });
    }
    if (result?.inRoomFailedSegments) {
      logger.warn(
        "Recording stopped with segments that were not read",
        { failedSegments: result.inRoomFailedSegments },
        "meeting"
      );
    }
    if (result?.success && result.transcript) {
      useMeetingRecordingStore.setState({ transcript: result.transcript });
    } else if (result?.error) {
      useMeetingRecordingStore.setState({ error: result.error });
    }
  } catch (err) {
    useMeetingRecordingStore.setState({ error: (err as Error).message });
    logger.error("Meeting transcription stop failed", { error: (err as Error).message }, "meeting");
  }

  // After the tail, so the aide's last checkpoint write carries it too.
  await stopConversationAide();
  await cleanup();

  useMeetingRecordingStore.setState({
    isTranscribing: false,
    micPartial: "",
    systemPartial: "",
    systemPartialSpeakerId: null,
    systemPartialSpeakerName: null,
    currentMicLevel: 0,
  });

  logger.info("Meeting transcription stopped", {}, "meeting");
  return { diarizationSessionId };
}

export function lockSpeaker(speakerId: string, displayName: string): void {
  if (!speakerId || !displayName) return;
  speakerLocks.set(speakerId, displayName);
  const next = useMeetingRecordingStore.getState().segments.map((s) =>
    s.speaker === speakerId
      ? lockTranscriptSpeaker(s, {
          speakerName: displayName,
          speakerIsPlaceholder: false,
          suggestedName: undefined,
          suggestedProfileId: undefined,
        })
      : s
  );
  segmentsRefValue = next;
  useMeetingRecordingStore.setState({ segments: next });
  if (recentSystemSpeaker?.speakerId === speakerId) {
    recentSystemSpeaker = {
      ...recentSystemSpeaker,
      speakerName: displayName,
      speakerIsPlaceholder: false,
    };
  }
  if (systemPartialSpeakerIdValue === speakerId) {
    setSystemPartialSpeakerIdentity(speakerId, displayName);
  }
}

export function cancelPreparedTranscription(): void {
  window.electronAPI?.meetingTranscriptionCancel?.();
}

// Throttled resize listener — keeps layout reflows during drag from thrashing
// React. Registered once at module load; the store outlives any view.
if (typeof window !== "undefined") {
  let resizeTimeout: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimeout) return;
    resizeTimeout = setTimeout(() => {
      resizeTimeout = null;
      useMeetingRecordingStore.setState({ windowWidth: window.innerWidth });
    }, 60);
  });
}

export function useIsNarrowWindow(): boolean {
  const windowWidth = useMeetingRecordingStore((s) => s.windowWidth);
  return windowWidth < SIDE_PANEL_BREAKPOINT_PX;
}

export function useIsMeetingMode(): boolean {
  const isRecording = useMeetingRecordingStore((s) => s.isRecording);
  const isNarrow = useIsNarrowWindow();
  return isRecording && isNarrow;
}
