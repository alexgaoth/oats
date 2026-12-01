import type { TinfoilCatalogModel } from "../models/tinfoilModels";
import type {
  ContextPassage,
  ContextStatus,
  ConversationEvent,
  SuggestionState,
} from "./conversationEvents";
import type {
  LibraryCriteria,
  LibraryOptions,
  LibraryConversation,
  WorkingSet,
  WorkingSetDetail,
  WorkingPassageSource,
  SavedLibraryView,
} from "./conversationLibrary";

export type LocalTranscriptionProvider = "whisper" | "nvidia";

export type InferenceMode = "providers" | "local" | "self-hosted";

export type SelfHostedType = "openai-compatible" | "lan";

export type TranscriptionStatus = "completed" | "failed" | "pending" | "discarded";

/** A person Barley knows by voice (database.js, listRoomPeople), for Settings › People. */
export interface RoomPerson {
  id: number;
  name: string;
  /** Live conversations that hold a voice named as them. */
  conversations: number;
  /** When the newest of those was recorded: a database timestamp (dbTime.mjs). */
  lastHeardAt: string;
}

/** What a change of the saved keys answers (environment.js): the keys after it, or as they still are. */
export interface ApiKeyChange {
  ok: boolean;
  reason?: string;
  list?: unknown;
}

/**
 * Who spoke in a room conversation, after Stop (ipcHandlers.js,
 * runInRoomSpeakerPass): the turns, each person's voice, and who of the people
 * Barley knows each voice is (knownVoices.mjs), all by the pass's own labels.
 */
export interface ConversationSpeakersPayload {
  noteId: number;
  startedAt: number;
  turns: { start: number; end: number; speaker: string }[];
  voices?: Record<string, number[]>;
  known?: Record<string, { id: number; name: string; similarity: number; sure: boolean }>;
}

/**
 * The voices of a room conversation that "Who said this?" may ask about
 * (main's "room-voice-questions"; voiceQuestions.mjs builds the questions):
 * each with the known people most alike to it; how many of its voices were
 * asked about already (answered or skipped); and every name Barley knows.
 */
export interface RoomVoiceQuestionsPayload {
  voices: {
    speaker: string;
    candidates: { id: number; name: string; similarity: number }[];
  }[];
  asked: number;
  names: string[];
}

/** What the sidebar's footer reads from the main process (onDeviceStatus.js). */
export interface OnDeviceStatus {
  /** Requests that left this machine since launch (networkLedger.js). */
  requests: { outbound: number; since: number };
  /** The model the running whisper-server loaded, on the backend it reported. */
  speech: { model: string; backend: string | null } | null;
}

/** What this Mac can run, as main measured it (deviceTier.js). */
export interface DeviceTierSnapshot {
  dictationRecording?: boolean;
  device: {
    platform: string;
    arch: string;
    /** `machdep.cpu.brand_string`, e.g. "Apple M5 Pro". */
    chip: string | null;
    gpuCores: number | null;
    memoryBytes: number | null;
    macosVersion?: string | null;
  } | null;
  /** The speed check's clip with `small.en`, in ms (Apple Silicon only). */
  smallClipMs: number | null;
  /** The same clip with turbo, once it is on disk. */
  turboClipMs: number | null;
  measuredAt: string | null;
  /** The clip is being read now. */
  measuring: boolean;
  turbo: {
    model: string;
    sizeBytes: number | null;
    installed: boolean;
    /** The person cancelled the download or deleted the model. */
    declined: boolean;
    downloading: { receivedBytes: number; totalBytes: number | null } | null;
    /** Its checksum and its own clip time, after the download. */
    checking: boolean;
    /** Why the last download failed, or null. */
    failed: string | null;
  };
  /** This Mac's memory, read at once (the device above waits for the speed check). */
  memoryBytes?: number | null;
  /** The local writing models on disk, and the automatic download (writingModelFetch.js). */
  writing?: WritingModelSnapshot;
}

export interface WritingModelSnapshot {
  /** Local writing models whose files are on disk. */
  installed: string[];
  /** Models the person cancelled or deleted: Oats does not fetch them by itself. */
  declined: string[];
  /**
   * A writing model was deleted: Oats fetches none by itself until the person
   * chooses a model or presses Download.
   */
  autoDeclined?: boolean;
  downloading: { modelId: string; receivedBytes: number; totalBytes: number } | null;
  /** A download Oats started by itself that waits for the recording to end. */
  waiting?: string | null;
  /** The last download that failed, and why. */
  failed: { modelId: string; error: string } | null;
}

export type TranscriptionErrorCode =
  | "TIMEOUT"
  | "NETWORK"
  | "SERVER_ERROR"
  | "OFFLINE"
  | "AUTH_EXPIRED"
  | "AUTH_REQUIRED"
  | "LIMIT_REACHED"
  | "PROVIDER_RATE_LIMITED"
  | "API_KEY_MISSING"
  | "INVALID_KEY"
  | "MODEL_NOT_AVAILABLE"
  | null;

export interface TranscriptionItem {
  id: number;
  text: string;
  raw_text: string | null;
  timestamp: string;
  created_at: string;
  has_audio: number;
  audio_duration_ms: number | null;
  provider: string | null;
  model: string | null;
  status: TranscriptionStatus;
  error_message: string | null;
  error_code: TranscriptionErrorCode;
  route_kind?: string | null;
  client_transcription_id: string;
  cloud_id: string | null;
  sync_status: "synced" | "pending" | "error";
  deleted_at: string | null;
}

export interface NoteItem {
  id: number;
  title: string;
  content: string;
  enhanced_content: string | null;
  enhancement_prompt: string | null;
  enhanced_at_content_hash: string | null;
  note_type: "personal" | "meeting" | "upload";
  source_file: string | null;
  audio_duration_seconds: number | null;
  folder_id: number | null;
  transcript: string | null;
  calendar_event_id: string | null;
  participants: string | null;
  diarization_enabled: number | null;
  expected_speaker_count: number | null;
  // Questions the conversation left open, counted at Finish
  // (helpers/conversationReview.mjs). Absent or null before it was counted.
  open_questions?: number | null;
  // JSON topic snapshot written when a recording stops — the topic graph's
  // source (see database.js: notes.conversation_topics).
  conversation_topics: string | null;
  // Moments marked during the recording (see helpers/conversationMoments.mjs).
  // Optional: notes written before the column existed do not carry it.
  conversation_marks?: string | null;
  // How loud each second was, written at Finish (helpers/conversationLoudness.mjs).
  // Optional: absent for conversations recorded before it was kept.
  conversation_loudness?: string | null;
  // A cloud model's link check, as JSON (helpers/remoteLinks.mjs). Optional:
  // absent unless the writing model is a cloud provider.
  conversation_links?: string | null;
  // Which route and provider wrote the summary ("providers:openai", "local:";
  // helpers/remoteLinks.mjs). Absent for summaries written before it was kept.
  summary_route?: string | null;
  // Which bundled example conversation this is (helpers/sampleConversations.mjs),
  // or null for a conversation somebody recorded.
  sample_id?: string | null;
  // The conversation group it is in (ConversationGroup.id), or null, and who
  // chose: the writing model or a person. A source with no group means it was
  // looked at and left out; no source means nobody has chosen yet.
  group_id?: number | null;
  group_source?: ConversationGroupSource | null;
  cloud_id: string | null;
  created_at: string;
  updated_at: string;
  client_note_id: string;
  sync_status: "synced" | "pending" | "error";
  deleted_at: string | null;
  workspace_id?: string | null;
  team_id?: string | null;
}

/** Who put a conversation in its group: the writing model, or a person. */
export type ConversationGroupSource = "model" | "user";

/**
 * A conversation group: Work, Personal, or one the person made. A seeded
 * group shows its name through i18n by `seed_key` (`oats.groups.seed.<key>`)
 * until it is renamed, which clears the key.
 */
export interface ConversationGroup {
  id: number;
  name: string;
  seed_key: string | null;
  sort_order: number;
  created_at: string;
}

/**
 * Why a group could not be created, renamed, deleted, ordered or used.
 * "chosen": the model's choice was not written because a person chose.
 */
export type ConversationGroupError =
  "name-required" | "name-too-long" | "name-taken" | "not-found" | "invalid" | "chosen";

export type ConversationGroupResult =
  | { success: true; group: ConversationGroup; changed?: boolean }
  | { success: false; error: ConversationGroupError };

/** A note's group after a change to the groups, e.g. its group was deleted. */
export interface NoteGroupPatch {
  id: number;
  group_id: number | null;
  group_source: ConversationGroupSource | null;
}

/** Sent to every window after a group is created, renamed, ordered or deleted. */
export interface ConversationGroupsChange {
  groups: ConversationGroup[];
  notes: NoteGroupPatch[];
}

export interface FolderItem {
  id: number;
  name: string;
  is_default: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
  client_folder_id: string;
  cloud_id: string | null;
  sync_status: "synced" | "pending" | "error";
  deleted_at: string | null;
  workspace_id?: string | null;
  team_id?: string | null;
}

export interface DictionaryEntryItem {
  id: number;
  word: string;
  source: "manual" | "learned";
  created_at: string;
  updated_at: string;
  client_dict_id: string;
  cloud_id: string | null;
  sync_status: "synced" | "pending" | "error";
  deleted_at: string | null;
}

export interface SnippetEntryItem {
  id: number;
  trigger: string;
  replacement: string;
  created_at: string;
  updated_at: string;
  client_snippet_id: string;
  cloud_id: string | null;
  sync_status: "synced" | "pending" | "error";
  deleted_at: string | null;
}

export interface ActionItem {
  id: number;
  name: string;
  description: string;
  prompt: string;
  icon: string;
  is_builtin: number;
  sort_order: number;
  translation_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface GpuDevice {
  index: number;
  uuid: string;
  name: string;
  vramMb: number;
}

export interface GpuInfo {
  hasNvidiaGpu: boolean;
  gpuName?: string;
  driverVersion?: string;
  vramMb?: number;
}

export interface CudaWhisperStatus {
  downloaded: boolean;
  downloading: boolean;
  path: string | null;
  gpuInfo: GpuInfo;
}

export interface VulkanWhisperStatus {
  downloaded: boolean;
  downloading: boolean;
  vulkan: VulkanGpuResult;
  hasNvidiaGpu: boolean;
}

export interface WhisperCheckResult {
  installed: boolean;
  working: boolean;
  error?: string;
}

export interface WhisperModelResult {
  success: boolean;
  model: string;
  downloaded: boolean;
  size_mb?: number;
  error?: string;
  code?: string;
}

export interface WhisperModelDeleteResult {
  success: boolean;
  model: string;
  deleted: boolean;
  freed_mb?: number;
  error?: string;
}

export interface WhisperModelsListResult {
  success: boolean;
  models: Array<{ model: string; downloaded: boolean; size_mb?: number }>;
  cache_dir: string;
}

export interface FFmpegAvailabilityResult {
  available: boolean;
  path?: string;
  error?: string;
}

export interface AudioDiagnosticsResult {
  platform: string;
  arch: string;
  resourcesPath: string | null;
  isPackaged: boolean;
  ffmpeg: { available: boolean; path: string | null; error: string | null };
  whisperBinary: { available: boolean; path: string | null; error: string | null };
  whisperServer: { available: boolean; path: string | null };
  modelsDir: string;
  models: string[];
}

export type SystemAudioMode = "native" | "loopback" | "portal" | "unsupported";
export type SystemAudioStrategy =
  "native" | "loopback" | "pipewire-loopback" | "wasapi-loopback" | "unsupported";

export interface SystemAudioAccessResult {
  granted: boolean;
  status: "granted" | "denied" | "not-determined" | "restricted" | "unknown" | "unsupported";
  mode: SystemAudioMode;
  supportsPersistentGrant?: boolean;
  supportsPersistentPortalGrant?: boolean;
  supportsNativeCapture?: boolean;
  supportsOnboardingGrant?: boolean;
  requiresRuntimeSharePrompt?: boolean;
  strategy?: SystemAudioStrategy;
  restoreTokenAvailable?: boolean;
  portalVersion?: number | null;
  error?: string;
}

export interface UpdateCheckResult {
  updateAvailable: boolean;
  version?: string;
  releaseDate?: string;
  files?: any[];
  releaseNotes?: string;
  message?: string;
}

export interface UpdateStatusResult {
  updateAvailable: boolean;
  updateDownloaded: boolean;
  isDevelopment: boolean;
}

export interface UpdateInfoResult {
  version?: string;
  releaseDate?: string;
  releaseNotes?: string | null;
  files?: any[];
}

export interface UpdateResult {
  success: boolean;
  message: string;
}

export interface AppVersionResult {
  version: string;
}

export interface WhisperDownloadProgressData {
  type: "progress" | "installing" | "complete" | "error";
  model: string;
  percentage?: number;
  downloaded_bytes?: number;
  total_bytes?: number;
  error?: string;
  code?: string;
  result?: any;
}

export interface ParakeetCheckResult {
  installed: boolean;
  working: boolean;
  path?: string;
}

export interface ParakeetModelResult {
  success: boolean;
  model: string;
  downloaded: boolean;
  path?: string;
  size_bytes?: number;
  size_mb?: number;
  error?: string;
  code?: string;
}

export interface ParakeetModelDeleteResult {
  success: boolean;
  model: string;
  deleted: boolean;
  freed_bytes?: number;
  freed_mb?: number;
  error?: string;
}

export interface ParakeetModelsListResult {
  success: boolean;
  models: Array<{ model: string; downloaded: boolean; size_mb?: number }>;
  cache_dir: string;
}

export interface ParakeetDownloadProgressData {
  type: "progress" | "installing" | "complete" | "error";
  model: string;
  percentage?: number;
  downloaded_bytes?: number;
  total_bytes?: number;
  error?: string;
  code?: string;
}

export interface ParakeetTranscriptionResult {
  success: boolean;
  text?: string;
  message?: string;
  error?: string;
}

export interface ParakeetDiagnosticsResult {
  platform: string;
  arch: string;
  resourcesPath: string | null;
  isPackaged: boolean;
  sherpaOnnx: { available: boolean; path: string | null };
  modelsDir: string;
  models: string[];
}

export interface PasteToolsResult {
  platform: "darwin" | "win32" | "linux";
  available: boolean;
  method: string | null;
  requiresPermission: boolean;
  isWayland?: boolean;
  xwaylandAvailable?: boolean;
  terminalAware?: boolean;
  hasNativeBinary?: boolean;
  hasUinput?: boolean;
  tools?: string[];
  recommendedInstall?: string;
}

export type GpuBackend = "vulkan" | "cpu" | "metal" | null;

export interface LlamaServerStatus {
  available: boolean;
  running: boolean;
  port: number | null;
  modelPath: string | null;
  modelName: string | null;
  backend: GpuBackend;
  gpuAccelerated: boolean;
}

export interface VulkanGpuResult {
  available: boolean;
  deviceName?: string;
  reason?: string;
  error?: string;
}

export interface LlamaVulkanStatus {
  supported: boolean;
  downloaded: boolean;
  downloading?: boolean;
  error?: string;
}

export interface LlamaVulkanDownloadProgress {
  downloaded: number;
  total: number;
  percentage: number;
}

export interface ConversationPreview {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
  archived_at?: string | null;
  cloud_id?: string | null;
  client_conversation_id?: string;
  sync_status?: "synced" | "pending" | "error";
  deleted_at?: string | null;
  message_count: number;
  last_message?: string | null;
  last_message_role?: "user" | "assistant" | "system" | null;
}

declare global {
  interface Window {
    electronAPI: {
      // Basic window operations
      pasteText: (
        text: string,
        options?: {
          fromStreaming?: boolean;
          restoreClipboard?: boolean;
          allowClipboardFallback?: boolean;
        }
      ) => Promise<void>;
      hideWindow: () => Promise<void>;
      showDictationPanel: () => Promise<void>;
      // Whether anybody can see this window (minimized, closed to the tray or
      // covered counts as no). The page cannot tell for itself: the window runs
      // with backgroundThrottling off, which pins document.visibilityState.
      onWindowVisibility?: (callback: (visible: boolean) => void) => () => void;
      getWindowVisibility?: () => Promise<boolean>;
      // The sidebar's footer: pulled once on mount, then pushed on every change.
      getOnDeviceStatus?: () => Promise<OnDeviceStatus>;
      onOnDeviceStatus?: (callback: (status: OnDeviceStatus) => void) => () => void;
      // What this Mac can run, and turbo's download (helpers/deviceTier.js):
      // pulled once, then pushed. `startSpeechUpgrade` fetches turbo when the
      // rule in main agrees; `force` is the person asking again in Settings.
      getDeviceTier?: () => Promise<DeviceTierSnapshot | null>;
      setDictationCaptureState?: (active: boolean) => void;
      onDeviceTier?: (callback: (tier: DeviceTierSnapshot) => void) => () => void;
      prepareLocalSetup?: (options: {
        language: string;
        speech: boolean;
        writing: boolean;
      }) => Promise<void>;
      startSpeechUpgrade?: (options: {
        language: string;
        force?: boolean;
      }) => Promise<DeviceTierSnapshot>;
      cancelSpeechUpgrade?: (options?: {
        /** False when speech left this Mac rather than the person pressing Cancel. */
        decline?: boolean;
      }) => Promise<DeviceTierSnapshot>;
      // The writing model on this Mac (writingModelFetch.js): fetched when
      // nothing is ready and the setting follows the default, or when setup
      // chose "On this Mac". `force` is the person asking in Settings.
      startWritingModelDownload?: (options: {
        modelId: string;
        force?: boolean;
      }) => Promise<DeviceTierSnapshot>;
      cancelWritingModelDownload?: (options?: {
        /** False when the person moved on rather than pressing Cancel. */
        decline?: boolean;
        /** A model whose download goes on. */
        keep?: string | null;
      }) => Promise<DeviceTierSnapshot>;
      writingModelChosen?: () => Promise<DeviceTierSnapshot>;
      // The context agent (helpers/contextAgentIpc.js): the user's Claude Code
      // checks a question against GitHub, Linear, Notion and Slack, read-only.
      // `sources` are the services it read, as labels ("Notion"). `busy` means
      // two checks are already running.
      contextAgentStatus?: () => Promise<{
        available: boolean;
        path: string | null;
        version: string | null;
      }>;
      contextAgentCheck?: (request: {
        checkId: string | number;
        question: string;
        reply: string;
        outcome: "uncertain" | "denied";
      }) => Promise<
        | {
            ok: true;
            verdict: {
              verdict: "right" | "wrong" | "answer";
              answer: string;
              source: { title: string; url: string };
              quote: string;
            };
            sources: string[];
          }
        | {
            ok: false;
            reason: "not-installed" | "timeout" | "failed" | "unclear" | "cancelled" | "busy";
          }
      >;
      contextAgentCancel?: (checkId: string | number) => Promise<{ success: boolean }>;
      onContextAgentProgress?: (
        callback: (progress: { checkId: string | number; sources: string[] }) => void
      ) => () => void;
      onToggleDictation: (callback: () => void) => () => void;
      onToggleVoiceAgent?: (callback: () => void) => () => void;
      onToggleConversation?: (callback: () => void) => () => void;
      // Whether a conversation is being recorded, reported by the workspace and
      // listened for by the tray and the floating oat.
      reportConversationState?: (state: { recording: boolean; startedAt: number | null }) => void;
      onConversationState?: (
        callback: (state: { recording: boolean; startedAt: number | null }) => void
      ) => () => void;
      requestMarkMoment?: () => Promise<{ success: boolean }>;
      onMarkMoment?: (callback: () => void) => () => void;
      onConversationSpeakers?: (
        callback: (payload: ConversationSpeakersPayload) => void
      ) => () => void;
      requestToggleConversation?: () => Promise<{ success: boolean }>;
      // Quitting during a conversation: main asks the panel to finish it, and
      // waits for the answer before tearing anything down.
      onFinishConversationForQuit?: (callback: () => void) => () => void;
      reportConversationFinishedForQuit?: () => void;
      onToggleTranslation?: (callback: () => void) => () => void;
      onStartDictation?: (callback: () => void) => () => void;
      onStopDictation?: (callback: () => void) => () => void;

      // STT config
      getSttConfig?: () => Promise<{
        success: boolean;
        dictation: { mode: string };
        notes: { mode: string };
        streamingProvider: string;
      } | null>;

      configureObsidianVault?: (config: {
        vaultPath: string | null;
        enabled: boolean;
      }) => Promise<{ success: boolean }>;
      chooseObsidianVault?: () => Promise<{ success: boolean; path?: string }>;
      exportNoteToVault?: (
        noteId: number
      ) => Promise<{ success: boolean; filePath?: string; error?: string }>;
      // The context check's sources (helpers/contextService.js).
      configureContext?: (config: { folder: string | null }) => Promise<ContextStatus>;
      getContextStatus?: () => Promise<ContextStatus>;
      chooseContextFolder?: () => Promise<{ success: boolean; path?: string }>;
      searchContext?: (query: {
        question: string;
        noteId?: number | null;
      }) => Promise<{ success: boolean; passages: ContextPassage[] }>;
      openContextFile?: (relPath: string) => Promise<{ success: boolean }>;
      getNoteRecordingConfig?: () => Promise<{
        success: boolean;
        providers: Array<{
          id: string;
          name: string;
          models: Array<{ id: string; name: string; default?: boolean }>;
        }>;
      } | null>;

      // Database operations
      saveTranscription: (
        text: string,
        rawText?: string | null,
        options?: {
          status?: TranscriptionStatus;
          errorMessage?: string | null;
          errorCode?: TranscriptionErrorCode;
          clientTranscriptionId?: string;
        }
      ) => Promise<{ id: number; success: boolean; transcription?: TranscriptionItem }>;
      getTranscriptions: (
        limit?: number,
        options?: { includeDiscarded?: boolean }
      ) => Promise<TranscriptionItem[]>;
      clearTranscriptions: () => Promise<{ cleared: number; success: boolean }>;
      deleteTranscription: (id: number) => Promise<{ success: boolean }>;
      getTranscriptionById: (id: number) => Promise<TranscriptionItem | null>;
      insertConversationEvent?: (input: {
        noteId: number;
        kind: "question" | "response" | "search_suggestion";
        parentEventId?: number | null;
        segmentIds: string[];
        text: string;
        metadata: Record<string, unknown>;
        createdAt?: number;
      }) => Promise<ConversationEvent>;
      updateConversationSuggestionState?: (
        id: number,
        state: SuggestionState
      ) => Promise<ConversationEvent | null>;
      updateConversationEventMetadata?: (
        id: number,
        patch: Record<string, unknown>
      ) => Promise<ConversationEvent | null>;
      listConversationEvents?: (noteId: number) => Promise<ConversationEvent[]>;

      // Audio retention operations
      saveTranscriptionAudio: (
        id: number,
        audioBuffer: ArrayBuffer,
        metadata?: { durationMs?: number; provider?: string; model?: string }
      ) => Promise<{ success: boolean; path?: string }>;
      getAudioPath: (id: number) => Promise<string | null>;
      showAudioInFolder: (id: number) => Promise<{ success: boolean }>;
      getAudioBuffer: (id: number) => Promise<ArrayBuffer | null>;
      deleteTranscriptionAudio: (id: number) => Promise<{ success: boolean }>;
      getAudioStorageUsage: () => Promise<{ fileCount: number; totalBytes: number }>;
      deleteAllAudio: () => Promise<{ deleted: number }>;
      retryTranscription: (
        id: number,
        settings?: {
          useLocalWhisper: boolean;
          localTranscriptionProvider: string;
          cloudTranscriptionMode: string;
          cloudTranscriptionProvider: string;
          cloudTranscriptionModel: string;
          cloudTranscriptionBaseUrl?: string;
          parakeetModel: string;
          whisperModel: string;
          preferredLanguage?: string;
          transcriptionMode?: InferenceMode;
          remoteTranscriptionType?: SelfHostedType;
          remoteTranscriptionUrl?: string;
          remoteTranscriptionModel?: string;
        }
      ) => Promise<{
        success: boolean;
        transcription?: TranscriptionItem;
        error?: string;
        code?: TranscriptionErrorCode;
      }>;
      updateTranscriptionText: (
        id: number,
        text: string,
        rawText: string
      ) => Promise<{ success: boolean; transcription?: TranscriptionItem; error?: string }>;

      // Dictionary operations
      getDictionary: () => Promise<string[]>;
      setDictionary: (words: string[]) => Promise<{ success: boolean }>;
      onDictionaryUpdated?: (callback: (words: string[]) => void) => () => void;
      getSnippets?: () => Promise<Array<{ trigger: string; replacement: string }>>;
      setSnippets?: (
        snippets: Array<{ trigger: string; replacement: string }>
      ) => Promise<{ success: boolean }>;
      onSnippetsUpdated?: (
        callback: (snippets: Array<{ trigger: string; replacement: string }>) => void
      ) => () => void;
      setAutoLearnEnabled?: (enabled: boolean) => void;
      onCorrectionsLearned?: (callback: (words: string[]) => void) => () => void;
      undoLearnedCorrections?: (words: string[]) => Promise<{ success: boolean }>;

      // Note operations
      saveNote: (
        title: string,
        content: string,
        noteType?: string,
        sourceFile?: string | null,
        audioDuration?: number | null,
        folderId?: number | null
      ) => Promise<{ success: boolean; note?: NoteItem }>;
      getNote: (id: number) => Promise<NoteItem | null>;
      getNotes: (
        noteType?: string | null,
        limit?: number,
        folderId?: number | null
      ) => Promise<NoteItem[]>;
      listLibraryConversations: (
        options?: LibraryOptions
      ) => Promise<{ items: LibraryConversation[]; cursor: number | null }>;
      getWorkingSets: () => Promise<WorkingSet[]>;
      createWorkingSet: (name: string) => Promise<WorkingSet>;
      renameWorkingSet: (id: number, name: string) => Promise<void>;
      deleteWorkingSet: (id: number) => Promise<void>;
      getWorkingSet: (id: number) => Promise<WorkingSetDetail | null>;
      addWorkingSetPassage: (setId: number, source: WorkingPassageSource) => Promise<void>;
      updateWorkingSetPassage: (
        setId: number,
        passageId: number,
        update: { note?: string; position?: number }
      ) => Promise<void>;
      removeWorkingSetPassage: (setId: number, passageId: number) => Promise<void>;
      listSavedViews: () => Promise<SavedLibraryView[]>;
      saveLibraryView: (view: {
        id?: number;
        name: string;
        criteria: LibraryCriteria;
      }) => Promise<void>;
      deleteLibraryView: (id: number) => Promise<void>;
      onConversationLibraryChanged: (callback: () => void) => () => void;
      updateNote: (
        id: number,
        updates: {
          title?: string;
          content?: string;
          enhanced_content?: string | null;
          enhancement_prompt?: string | null;
          enhanced_at_content_hash?: string | null;
          folder_id?: number | null;
          transcript?: string | null;
          calendar_event_id?: string | null;
          participants?: string | null;
          diarization_enabled?: number | null;
          expected_speaker_count?: number | null;
          open_questions?: number | null;
          conversation_topics?: string | null;
          conversation_marks?: string | null;
          conversation_loudness?: string | null;
          conversation_links?: string | null;
          summary_route?: string | null;
        }
      ) => Promise<{ success: boolean; note?: NoteItem }>;
      deleteNote: (id: number) => Promise<{ success: boolean }>;
      // The bundled example conversation (helpers/exampleConversation.mjs):
      // inserted, or the copy already there (`inserted: false`).
      insertExampleConversation?: () => Promise<
        | { success: true; noteId: number; inserted: boolean; note: NoteItem }
        | { success: false; error?: string }
      >;
      exportNote: (
        noteId: number,
        format: "txt" | "md"
      ) => Promise<{ success: boolean; error?: string }>;
      exportTranscript: (
        noteId: number,
        format: "txt" | "srt" | "json" | "md"
      ) => Promise<{ success: boolean; error?: string }>;
      exportDictionary: (words: string[]) => Promise<{ success: boolean; error?: string }>;
      searchNotes: (query: string, limit?: number) => Promise<NoteItem[]>;
      // Meeting notes whose title, summary, transcript words or mark notes
      // contain `query` (case- and accent-folded), newest first, skipping the
      // ones the caller already holds. Whole rows; at most `limit` (default 50).
      recallNotes: (
        query: string,
        options?: { excludeIds?: number[]; limit?: number }
      ) => Promise<NoteItem[]>;
      semanticSearchNotes: (query: string, limit?: number) => Promise<NoteItem[]>;
      semanticReindexAll: () => Promise<{ success: boolean; indexed?: number; error?: string }>;
      embedTexts?: (
        texts: string[]
      ) => Promise<{ success: boolean; vectors?: number[][]; error?: string }>;
      onSemanticReindexProgress: (
        callback: (data: { done: number; total: number }) => void
      ) => () => void;

      // Folder operations
      getFolders: () => Promise<FolderItem[]>;
      createFolder: (
        name: string
      ) => Promise<{ success: boolean; folder?: FolderItem; error?: string }>;
      deleteFolder: (id: number) => Promise<{ success: boolean; error?: string }>;
      renameFolder: (
        id: number,
        name: string
      ) => Promise<{ success: boolean; folder?: FolderItem; error?: string }>;
      getFolderNoteCounts: () => Promise<Array<{ folder_id: number; count: number }>>;

      // Conversation groups (database.js). Names are trimmed, not empty, at
      // most 40 characters and unique whatever their case.
      getConversationGroups?: () => Promise<ConversationGroup[]>;
      createConversationGroup?: (name: string) => Promise<ConversationGroupResult>;
      // `changed: false` when the name is the one it already shows.
      renameConversationGroup?: (id: number, name: string) => Promise<ConversationGroupResult>;
      // Its conversations are left in no group.
      deleteConversationGroup?: (
        id: number
      ) => Promise<
        | { success: true; id: number; notes: NoteGroupPatch[] }
        | { success: false; error: ConversationGroupError }
      >;
      // Groups not named keep their order, after the ones named.
      reorderConversationGroups?: (
        ids: number[]
      ) => Promise<
        | { success: true; groups: ConversationGroup[] }
        | { success: false; error: ConversationGroupError }
      >;
      // A person's choice (`group_source: "user"`), which the model never
      // changes. null is "No group". Broadcast as `note-updated`.
      setConversationGroup?: (
        noteId: number,
        groupId: number | null
      ) => Promise<
        { success: true; note: NoteItem } | { success: false; error: ConversationGroupError }
      >;
      // The writing model's choice (`group_source: "model"`): written only
      // where no person has chosen ("chosen" otherwise). null is "none".
      setConversationGroupFromModel?: (
        noteId: number,
        groupId: number | null
      ) => Promise<
        { success: true; note: NoteItem } | { success: false; error: ConversationGroupError }
      >;
      // Finished conversations with a summary that nobody has sorted yet,
      // the most recently changed first.
      listUnsortedConversations?: () => Promise<number[]>;
      onConversationGroupsChanged?: (
        callback: (change: ConversationGroupsChange) => void
      ) => () => void;

      // Note files (markdown mirror)
      noteFilesSetEnabled?: (
        enabled: boolean,
        customPath?: string,
        options?: { skipRebuild?: boolean }
      ) => Promise<{ success: boolean; error?: string }>;
      noteFilesSetPath?: (path: string) => Promise<{ success: boolean; error?: string }>;
      noteFilesRebuild?: () => Promise<{ success: boolean; error?: string }>;
      noteFilesGetDefaultPath?: () => Promise<string>;
      noteFilesPickFolder?: () => Promise<{ canceled: boolean; path?: string }>;
      showNoteFile?: (noteId: number) => Promise<{ success: boolean }>;
      showFolderInExplorer?: (folderName: string) => Promise<{ success: boolean }>;

      // Action operations
      getActions: () => Promise<ActionItem[]>;
      getAction: (id: number) => Promise<ActionItem | null>;
      createAction: (
        name: string,
        description: string,
        prompt: string,
        icon?: string
      ) => Promise<{ success: boolean; action?: ActionItem; error?: string }>;
      updateAction: (
        id: number,
        updates: {
          name?: string;
          description?: string;
          prompt?: string;
          icon?: string;
          sort_order?: number;
        }
      ) => Promise<{ success: boolean; action?: ActionItem; error?: string }>;
      deleteAction: (id: number) => Promise<{ success: boolean; id?: number; error?: string }>;
      onActionCreated?: (callback: (action: ActionItem) => void) => () => void;
      onActionUpdated?: (callback: (action: ActionItem) => void) => () => void;
      onActionDeleted?: (callback: (payload: { id: number }) => void) => () => void;

      // Audio file operations
      selectAudioFile: (options?: { multiple?: boolean }) => Promise<{
        canceled: boolean;
        filePath?: string;
        filePaths?: string[];
      }>;
      getFileSize?: (filePath: string) => Promise<number>;
      transcribeAudioFile: (
        filePath: string,
        options?: {
          provider?: "whisper" | "nvidia";
          model?: string;
          language?: string;
          [key: string]: unknown;
        }
      ) => Promise<{ success: boolean; text?: string; error?: string }>;
      getPathForFile: (file: File) => string;

      deleteTempFile: (filePath: string) => Promise<{ success: boolean; error?: string }>;

      // Note event listeners
      onNoteAdded?: (callback: (note: NoteItem) => void) => () => void;
      onNoteUpdated?: (callback: (note: NoteItem) => void) => () => void;
      onNoteDeleted?: (callback: (payload: { id: number }) => void) => () => void;

      // Database event listeners
      onTranscriptionAdded?: (callback: (item: TranscriptionItem) => void) => () => void;
      onTranscriptionUpdated?: (callback: (item: TranscriptionItem) => void) => () => void;
      onTranscriptionDeleted?: (callback: (payload: { id: number }) => void) => () => void;
      onTranscriptionsCleared?: (callback: (payload: { cleared: number }) => void) => () => void;

      // API key management
      getOpenAIKey: () => Promise<string>;
      saveOpenAIKey: (key: string) => Promise<{ success: boolean }>;
      getAnthropicKey: () => Promise<string | null>;
      saveAnthropicKey: (key: string) => Promise<void>;
      // Named keys, more than one per provider for OpenAI and Anthropic
      // (helpers/apiKeys.mjs). Main holds the secrets; these carry the key
      // records (id, provider, name, last four characters), never a secret,
      // except `getApiKeySecret` and `getFeatureApiKey`, which main answers
      // only for the main window and the control panel. A change answers
      // { ok, list }: on a failure nothing changed, and `list` is the keys as
      // they still are. The records are normalized where they arrive.
      listApiKeys?: () => Promise<unknown>;
      addApiKey?: (request: {
        provider: "openai" | "anthropic";
        secret: string;
        name: string;
        number: number;
        status: string | null;
        assign: string[];
      }) => Promise<ApiKeyChange & { id?: string }>;
      replaceApiKey?: (
        id: string,
        request: { secret: string; status: string | null; name?: string; number?: number }
      ) => Promise<ApiKeyChange>;
      renameApiKey?: (id: string, name: string, number: number) => Promise<ApiKeyChange>;
      removeApiKey?: (id: string, features: Record<string, string>) => Promise<ApiKeyChange>;
      setFeatureApiKeys?: (features: Record<string, string>) => Promise<ApiKeyChange>;
      setApiKeyStatus?: (id: string, status: string | null) => Promise<ApiKeyChange>;
      getApiKeySecret?: (id: string) => Promise<string>;
      getFeatureApiKey?: (
        feature: string,
        provider: string
      ) => Promise<{ id: string | null; rev: number; secret: string } | null>;
      onApiKeysChanged?: (callback: (list: unknown) => void) => () => void;
      getUiLanguage: () => Promise<string>;
      saveUiLanguage: (language: string) => Promise<{ success: boolean; language: string }>;
      setUiLanguage: (language: string) => Promise<{ success: boolean; language: string }>;
      saveAllKeysToEnv: () => Promise<{ success: boolean; path: string }>;
      syncStartupPreferences: (prefs: {
        useLocalWhisper: boolean;
        localTranscriptionProvider: LocalTranscriptionProvider;
        model?: string;
        language?: string;
        cleanupProvider: string;
        cleanupModel?: string;
        dictationAgentProvider: string;
        dictationAgentModel?: string;
      }) => Promise<void>;

      // Clipboard operations
      checkAccessibilityPermission: (silent?: boolean) => Promise<boolean>;
      promptAccessibilityPermission: () => Promise<boolean>;
      readClipboard: () => Promise<string>;
      writeClipboard: (text: string) => Promise<{ success: boolean }>;
      checkPasteTools: () => Promise<PasteToolsResult>;

      // Audio
      onNoAudioDetected: (callback: (event: any, data?: any) => void) => () => void;

      // Whisper operations (whisper.cpp)
      transcribeLocalWhisper: (audioBlob: Blob | ArrayBuffer, options?: any) => Promise<any>;
      checkWhisperInstallation: () => Promise<WhisperCheckResult>;
      downloadWhisperModel: (modelName: string) => Promise<WhisperModelResult>;
      onWhisperDownloadProgress: (
        callback: (event: any, data: WhisperDownloadProgressData) => void
      ) => () => void;
      checkModelStatus: (modelName: string) => Promise<WhisperModelResult>;
      listWhisperModels: () => Promise<WhisperModelsListResult>;
      deleteWhisperModel: (modelName: string) => Promise<WhisperModelDeleteResult>;
      deleteAllWhisperModels: () => Promise<{
        success: boolean;
        deleted_count?: number;
        freed_bytes?: number;
        freed_mb?: number;
        error?: string;
      }>;
      cancelWhisperDownload: () => Promise<{
        success: boolean;
        message?: string;
        error?: string;
      }>;

      // CUDA GPU acceleration
      listGpus?: () => Promise<GpuDevice[]>;
      setGpuDeviceIndex?: (
        purpose: "transcription" | "intelligence",
        uuid: string
      ) => Promise<{ success: boolean }>;
      getGpuDeviceIndex?: (purpose: "transcription" | "intelligence") => Promise<string>;
      detectGpu: () => Promise<GpuInfo>;
      getCudaWhisperStatus: () => Promise<CudaWhisperStatus>;
      downloadCudaWhisperBinary: () => Promise<{ success: boolean; error?: string }>;
      cancelCudaWhisperDownload: () => Promise<{ success: boolean }>;
      deleteCudaWhisperBinary: () => Promise<{ success: boolean }>;
      onCudaDownloadProgress: (
        callback: (data: {
          downloadedBytes: number;
          totalBytes: number;
          percentage: number;
        }) => void
      ) => () => void;
      onCudaFallbackNotification: (callback: () => void) => () => void;

      // Vulkan GPU acceleration (whisper on AMD/Intel GPUs)
      getVulkanWhisperStatus: () => Promise<VulkanWhisperStatus>;
      downloadVulkanWhisperBinary: () => Promise<{ success: boolean; error?: string }>;
      cancelVulkanWhisperDownload: () => Promise<{ success: boolean }>;
      deleteVulkanWhisperBinary: () => Promise<{ success: boolean; deletedCount?: number }>;
      onVulkanWhisperDownloadProgress: (
        callback: (data: {
          downloadedBytes: number;
          totalBytes: number;
          percentage: number;
        }) => void
      ) => () => void;
      onGpuFallbackNotification: (callback: () => void) => () => void;

      // Parakeet operations (NVIDIA via sherpa-onnx)
      transcribeLocalParakeet: (
        audioBlob: ArrayBuffer,
        options?: { model?: string }
      ) => Promise<ParakeetTranscriptionResult>;
      checkParakeetInstallation: () => Promise<ParakeetCheckResult>;
      downloadParakeetModel: (modelName: string) => Promise<ParakeetModelResult>;
      onParakeetDownloadProgress: (
        callback: (event: any, data: ParakeetDownloadProgressData) => void
      ) => () => void;
      checkParakeetModelStatus: (modelName: string) => Promise<ParakeetModelResult>;
      listParakeetModels: () => Promise<ParakeetModelsListResult>;
      deleteParakeetModel: (modelName: string) => Promise<ParakeetModelDeleteResult>;
      deleteAllParakeetModels: () => Promise<{
        success: boolean;
        deleted_count?: number;
        freed_bytes?: number;
        freed_mb?: number;
        error?: string;
      }>;
      cancelParakeetDownload: () => Promise<{
        success: boolean;
        message?: string;
        error?: string;
      }>;
      getParakeetDiagnostics: () => Promise<ParakeetDiagnosticsResult>;

      // Local AI model management
      modelGetAll: () => Promise<any[]>;
      modelCheck: (modelId: string) => Promise<boolean>;
      modelDownload: (modelId: string) => Promise<{
        success: boolean;
        path?: string;
        error?: string;
        code?: string;
        details?: string;
      }>;
      modelDelete: (modelId: string) => Promise<{
        success: boolean;
        error?: string;
        code?: string;
        details?: string;
      }>;
      modelDeleteAll: () => Promise<{
        success: boolean;
        error?: string;
        code?: string;
        details?: string;
      }>;
      modelCheckRuntime: () => Promise<{
        available: boolean;
        error?: string;
        code?: string;
        details?: string;
      }>;
      modelCancelDownload: (modelId: string) => Promise<{ success: boolean; error?: string }>;
      onModelDownloadProgress: (callback: (event: any, data: any) => void) => () => void;

      // Local reasoning
      processLocalReasoning: (
        text: string,
        modelId: string,
        agentName: string | null,
        config: any
      ) => Promise<{
        success: boolean;
        text?: string;
        error?: string;
        /** Why a cut answer was cut (helpers/localAnswerLimit.js). */
        code?: "summary-too-long" | "summary-output-limit";
        details?: Record<string, number>;
      }>;
      checkLocalReasoningAvailable: () => Promise<boolean>;

      // Anthropic reasoning
      processAnthropicReasoning: (
        text: string,
        modelId: string,
        agentName: string | null,
        config: any
      ) => Promise<{ success: boolean; text?: string; error?: string }>;
      /**
       * True or false when Anthropic says whether the key can use the model;
       * null when it could not be told. With a feature, that feature's key.
       */
      anthropicModelAvailable?: (
        modelId: string,
        request?: { feature?: string }
      ) => Promise<boolean | null>;
      // A key not saved yet: "ok", "rejected", "no-access" or "unknown".
      anthropicKeyCheck?: (modelId: string, key: string) => Promise<string>;

      // Enterprise reasoning (Bedrock, Azure, Vertex)
      processEnterpriseReasoning: (
        text: string,
        modelId: string,
        agentName: string | null,
        config: any
      ) => Promise<{ success: boolean; text?: string; error?: string; retryable?: boolean }>;
      enterpriseStreamStart?: (payload: {
        streamId: string;
        provider: string;
        modelId: string;
        config: Record<string, string>;
        options: Record<string, unknown>;
      }) => Promise<{ success: boolean; error?: string }>;
      enterpriseStreamCancel?: (streamId: string) => Promise<void>;
      onEnterpriseStreamPart?: (
        callback: (payload: {
          streamId: string;
          part?: unknown;
          done?: boolean;
          error?: string;
        }) => void
      ) => () => void;
      listBedrockModels?: (config: Record<string, string>) => Promise<{
        success: boolean;
        models?: Array<{ value: string; label: string; vendor: string }>;
        error?: string;
      }>;

      // llama.cpp management
      llamaCppCheck: () => Promise<{ isInstalled: boolean; version?: string }>;
      llamaCppInstall: () => Promise<{ success: boolean; error?: string }>;
      llamaCppUninstall: () => Promise<{ success: boolean; error?: string }>;

      // llama-server
      llamaServerStart: (
        modelId: string
      ) => Promise<{ success: boolean; port?: number; error?: string }>;
      llamaServerStop: () => Promise<{ success: boolean; error?: string }>;
      llamaServerStatus: () => Promise<LlamaServerStatus>;
      /** The writing model's own server while a recording runs (helpers/writingServer.js). */
      llamaWritingServer?: (
        mode: "hold" | "idle" | "stop"
      ) => Promise<{ dedicated: boolean; error?: string }>;
      /** Starts the writing model's server as a recording begins (topicNamingRunner). */
      llamaWritingPrewarm?: (
        modelId: string,
        role: "writing" | "default"
      ) => Promise<{ started: boolean; error?: string }>;
      llamaGpuReset: () => Promise<{ success: boolean; error?: string }>;
      detectVulkanGpu?: () => Promise<VulkanGpuResult>;
      getLlamaVulkanStatus?: () => Promise<LlamaVulkanStatus>;
      downloadLlamaVulkanBinary?: () => Promise<{
        success: boolean;
        cancelled?: boolean;
        error?: string;
      }>;
      cancelLlamaVulkanDownload?: () => Promise<{ success: boolean }>;
      deleteLlamaVulkanBinary?: () => Promise<{
        success: boolean;
        deletedCount?: number;
        error?: string;
      }>;
      onLlamaVulkanDownloadProgress?: (
        callback: (data: LlamaVulkanDownloadProgress) => void
      ) => () => void;

      // Window control operations
      windowMinimize: () => Promise<void>;
      windowMaximize: () => Promise<void>;
      windowClose: () => Promise<void>;
      windowIsMaximized: () => Promise<boolean>;
      snapToMeetingMode: () => Promise<void>;
      restoreFromMeetingMode: () => Promise<void>;
      getPlatform: () => string;
      getArch?: () => string;
      startWindowDrag: () => Promise<void>;
      stopWindowDrag: () => Promise<void>;
      setMainWindowInteractivity: (interactive: boolean) => Promise<void>;
      setNotificationInteractivity: (interactive: boolean) => Promise<void>;
      hideFloatingOat?: () => Promise<{ success: boolean }>;
      notifyFloatingOatPositionRestored?: (position: { x: number; y: number }) => void;
      onFloatingOatPositionChanged?: (
        callback: (position: { x: number; y: number }) => void
      ) => () => void;
      openConversationSearch?: (request: {
        eventId: number | null;
        query: string;
        searchBaseUrl: string;
      }) => Promise<{ success: boolean; error?: string }>;
      dismissConversationCard?: (
        suggestionId: number | null
      ) => Promise<{ success: boolean; error?: string }>;

      // App management
      cleanupApp: () => Promise<{ success: boolean; message: string; errors?: string[] }>;

      // Update operations
      checkForUpdates: () => Promise<UpdateCheckResult>;
      downloadUpdate: () => Promise<UpdateResult>;
      installUpdate: () => Promise<UpdateResult>;
      getAppVersion: () => Promise<AppVersionResult>;
      getPostMigrationState: () => Promise<{ justMigrated: boolean }>;
      markBundleMigrated: () => Promise<void>;
      markBundleMigrationDismissed: () => Promise<void>;
      getUpdateStatus: () => Promise<UpdateStatusResult>;
      getUpdateInfo: () => Promise<UpdateInfoResult | null>;

      // Update event listeners
      onUpdateAvailable: (callback: (event: any, info: any) => void) => () => void;
      onUpdateNotAvailable: (callback: (event: any, info: any) => void) => () => void;
      onUpdateDownloaded: (callback: (event: any, info: any) => void) => () => void;
      onUpdateDownloadProgress: (callback: (event: any, progressObj: any) => void) => () => void;
      onUpdateError: (callback: (event: any, error: any) => void) => () => void;

      openExternal: (url: string) => Promise<{ success: boolean; error?: string }>;

      // Hotkey management
      updateHotkey: (key: string) => Promise<{ success: boolean; message: string }>;
      setHotkeyListeningMode?: (enabled: boolean) => Promise<{ success: boolean }>;
      getHotkeyModeInfo?: () => Promise<{
        isUsingGnome: boolean;
        isUsingHyprland: boolean;
        isUsingNativeShortcut: boolean;
        supportsPushToTalk: boolean;
      }>;
      getHyprlandConfigStatus?: () => Promise<{ canWrite: boolean; path: string } | null>;

      // Wayland paste diagnostics
      getYdotoolStatus?: () => Promise<{
        isLinux: boolean;
        isWayland: boolean;
        hasYdotool: boolean;
        hasYdotoold: boolean;
        daemonRunning: boolean;
        hasService: boolean;
        hasUinput: boolean;
        hasUdevRule: boolean;
        hasGroup: boolean;
        isNixOS: boolean;
        allGood: boolean;
      }>;

      // Globe key listener for hotkey capture (macOS only)
      onGlobeKeyPressed?: (callback: () => void) => () => void;
      onGlobeKeyReleased?: (callback: () => void) => () => void;

      // Hotkey registration events
      onHotkeyFallbackUsed?: (
        callback: (data: { original: string; fallback: string }) => void
      ) => () => void;
      onHotkeyRegistrationFailed?: (
        callback: (data: { hotkey: string; error: string; suggestions: string[] }) => void
      ) => () => void;
      onSettingUpdated?: (callback: (data: { key: string; value: unknown }) => void) => () => void;
      onDictationKeyActive?: (callback: (key: string) => void) => () => void;
      onLinuxPttPermissionDenied?: (callback: () => void) => () => void;

      // Settings shortcut (Cmd+, / Ctrl+,)
      onShowSettings?: (callback: () => void) => () => void;

      // Accessibility permission events (macOS)
      checkAccessibilityTrusted?: () => Promise<boolean>;

      // Gemini API key management
      getGeminiKey: () => Promise<string | null>;
      saveGeminiKey: (key: string) => Promise<void>;

      // Groq API key management
      getGroqKey: () => Promise<string | null>;
      saveGroqKey: (key: string) => Promise<void>;
      getOpenrouterKey: () => Promise<string | null>;
      saveOpenrouterKey: (key: string) => Promise<void>;

      // xAI API key management
      getXaiKey?: () => Promise<string | null>;
      saveXaiKey?: (key: string) => Promise<void>;
      proxyXaiTranscription?: (data: {
        audioBuffer: ArrayBuffer;
        language?: string;
        keyterms?: string[];
      }) => Promise<{ text: string }>;

      // Mistral API key management
      getMistralKey: () => Promise<string | null>;
      saveMistralKey: (key: string) => Promise<void>;
      proxyMistralTranscription: (data: {
        audioBuffer: ArrayBuffer;
        model?: string;
        language?: string;
        contextBias?: string[];
      }) => Promise<{ text: string }>;

      getTinfoilKey?: () => Promise<string | null>;

      getDeepgramKey?: () => Promise<string | null>;

      getAssemblyAIKey?: () => Promise<string | null>;

      saveDeepgramKey?: (key: string) => Promise<unknown>;

      saveAssemblyAIKey?: (key: string) => Promise<unknown>;
      saveTinfoilKey?: (key: string) => Promise<void>;
      getTinfoilChatModels?: () => Promise<TinfoilCatalogModel[]>;
      proxyTinfoilTranscription?: (data: {
        audioBuffer: ArrayBuffer;
        language?: string;
        prompt?: string;
      }) => Promise<
        { text: string; model: string } | { error: string; code?: string; messageKey?: string }
      >;

      // Custom endpoint API keys
      getCustomTranscriptionKey?: () => Promise<string | null>;
      saveCustomTranscriptionKey?: (key: string) => Promise<void>;
      getCleanupCustomKey?: () => Promise<string | null>;
      saveCleanupCustomKey?: (key: string) => Promise<void>;

      // Enterprise provider key persistence
      getBedrockRegion?: () => Promise<string | null>;
      saveBedrockRegion?: (value: string) => Promise<void>;
      getBedrockProfile?: () => Promise<string | null>;
      saveBedrockProfile?: (value: string) => Promise<void>;
      getBedrockAccessKeyId?: () => Promise<string | null>;
      saveBedrockAccessKeyId?: (key: string) => Promise<void>;
      getBedrockSecretAccessKey?: () => Promise<string | null>;
      saveBedrockSecretAccessKey?: (key: string) => Promise<void>;
      getBedrockSessionToken?: () => Promise<string | null>;
      saveBedrockSessionToken?: (key: string) => Promise<void>;
      getAzureEndpoint?: () => Promise<string | null>;
      saveAzureEndpoint?: (value: string) => Promise<void>;
      getAzureApiKey?: () => Promise<string | null>;
      saveAzureApiKey?: (key: string) => Promise<void>;
      getAzureDeployment?: () => Promise<string | null>;
      saveAzureDeployment?: (value: string) => Promise<void>;
      getAzureApiVersion?: () => Promise<string | null>;
      saveAzureApiVersion?: (value: string) => Promise<void>;
      getVertexProject?: () => Promise<string | null>;
      saveVertexProject?: (value: string) => Promise<void>;
      getVertexLocation?: () => Promise<string | null>;
      saveVertexLocation?: (value: string) => Promise<void>;
      getVertexApiKey?: () => Promise<string | null>;
      saveVertexApiKey?: (key: string) => Promise<void>;
      testEnterpriseConnection?: (
        provider: string,
        config: Record<string, string>
      ) => Promise<{ success: boolean; error?: string; action?: string; copyCommand?: string }>;

      // Dictation key persistence (file-based for reliable startup)
      getDictationKey?: () => Promise<string | null>;
      getActiveDictationKey?: () => Promise<string>;
      getEffectiveDefaultHotkey?: () => Promise<string>;
      saveDictationKey?: (key: string) => Promise<void>;

      // Activation mode persistence (file-based for reliable startup)
      getActivationMode?: () => Promise<"tap" | "push">;
      saveActivationMode?: (mode: "tap" | "push") => Promise<void>;

      // Dictation on or off (file-based, read before any window exists)
      getDictationEnabled?: () => Promise<boolean>;
      setDictationEnabled?: (enabled: boolean) => Promise<{
        success: boolean;
        enabled: boolean;
        activeDictationKey: string | null;
      }>;

      // Debug logging
      getLogLevel?: () => Promise<string>;
      log?: (entry: {
        level: string;
        message: string;
        meta?: any;
        scope?: string;
        source?: string;
      }) => Promise<void>;
      getDebugState: () => Promise<{
        enabled: boolean;
        logPath: string | null;
        logLevel: string;
      }>;
      setDebugLogging: (enabled: boolean) => Promise<{
        success: boolean;
        enabled?: boolean;
        logPath?: string | null;
        error?: string;
      }>;
      openLogsFolder: () => Promise<{ success: boolean; error?: string }>;

      // FFmpeg availability
      checkFFmpegAvailability: () => Promise<FFmpegAvailabilityResult>;
      getAudioDiagnostics: () => Promise<AudioDiagnosticsResult>;

      // System settings helpers
      requestMicrophoneAccess?: () => Promise<{ granted: boolean }>;
      checkMicrophoneAccess?: () => Promise<{ granted: boolean; status: string }>;
      checkSystemAudioAccess?: () => Promise<SystemAudioAccessResult>;
      requestSystemAudioAccess?: () => Promise<SystemAudioAccessResult>;
      openMicrophoneSettings?: () => Promise<{ success: boolean; error?: string }>;
      openSoundInputSettings?: () => Promise<{ success: boolean; error?: string }>;
      openAccessibilitySettings?: () => Promise<{ success: boolean; error?: string }>;
      openSystemAudioSettings?: () => Promise<{ success: boolean; error?: string }>;
      toggleMediaPlayback?: () => Promise<boolean>;
      pauseMediaPlayback?: () => Promise<boolean>;
      resumeMediaPlayback?: () => Promise<boolean>;
      openWhisperModelsFolder?: () => Promise<{ success: boolean; error?: string }>;

      // Windows Push-to-Talk notifications
      notifyActivationModeChanged?: (mode: "tap" | "push") => void;
      notifyHotkeyChanged?: (hotkey: string) => void;
      registerMeetingHotkey?: (hotkey: string) => Promise<{ success: boolean; message: string }>;
      registerConversationHotkey?: (
        hotkey: string
      ) => Promise<{ success: boolean; message: string }>;
      getConversationKey?: () => Promise<string>;
      notifyFloatingIconAutoHideChanged?: (enabled: boolean) => void;
      onFloatingIconAutoHideChanged?: (callback: (enabled: boolean) => void) => () => void;
      notifyStartMinimizedChanged?: (enabled: boolean) => void;
      notifyPanelStartPositionChanged?: (position: string) => void;

      // Auto-start at login
      getAutoStartEnabled?: () => Promise<boolean>;
      setAutoStartEnabled?: (enabled: boolean) => Promise<{ success: boolean; error?: string }>;

      onUploadTranscriptionProgress?: (
        callback: (data: { stage: string; chunksTotal: number; chunksCompleted: number }) => void
      ) => () => void;

      // BYOK audio file transcription
      transcribeAudioFileByok?: (options: {
        filePath: string;
        apiKey: string;
        baseUrl: string;
        model: string;
        diarize?: boolean;
        provider?: string;
        language?: string;
        environment?: string;
        tenant?: string;
        transcriptionMode?: string;
        remoteTranscriptionUrl?: string;
        remoteTranscriptionModel?: string;
      }) => Promise<{
        success: boolean;
        text?: string;
        error?: string;
        diarized?: boolean;
      }>;

      // Agent Mode
      updateAgentHotkey?: (hotkey: string) => Promise<{ success: boolean; message: string }>;
      updateVoiceAgentHotkey?: (hotkey: string) => Promise<{ success: boolean; message: string }>;
      getVoiceAgentKey?: () => Promise<string>;
      updateSearchHotkey?: (hotkey: string) => Promise<{ success: boolean; message: string }>;
      getSearchKey?: () => Promise<string>;
      onFocusConversationSearch?: (callback: () => void) => () => void;
      consumePendingFocusSearch?: () => Promise<boolean>;
      updateDictationHotkey?: (hotkey: string) => Promise<{ success: boolean; message: string }>;
      updateTranslationHotkey?: (hotkey: string) => Promise<{ success: boolean; message: string }>;
      getTranslationKey?: () => Promise<string>;
      getAgentKey?: () => Promise<string>;
      saveAgentKey?: (key: string) => Promise<void>;
      createAgentConversation?: (
        title: string,
        noteId?: number
      ) => Promise<{
        id: number;
        title: string;
        note_id?: number | null;
        created_at: string;
        updated_at: string;
      }>;
      getConversationsForNote?: (
        noteId: number,
        limit?: number
      ) => Promise<
        Array<{
          id: number;
          title: string;
          created_at: string;
          updated_at: string;
          message_count: number;
        }>
      >;
      getAgentConversations?: (limit?: number) => Promise<
        Array<{
          id: number;
          title: string;
          archived_at?: string;
          cloud_id?: string;
          client_conversation_id?: string;
          created_at: string;
          updated_at: string;
        }>
      >;
      getAgentConversation?: (id: number) => Promise<{
        id: number;
        title: string;
        archived_at?: string;
        cloud_id?: string;
        created_at: string;
        updated_at: string;
        messages: Array<{
          id: number;
          conversation_id: number;
          role: "user" | "assistant" | "system";
          content: string;
          metadata?: string;
          created_at: string;
        }>;
      } | null>;
      deleteAgentConversation?: (id: number) => Promise<{ success: boolean }>;
      updateAgentConversationTitle?: (id: number, title: string) => Promise<{ success: boolean }>;
      addAgentMessage?: (
        conversationId: number,
        role: "user" | "assistant" | "system",
        content: string,
        metadata?: Record<string, unknown>
      ) => Promise<{
        id: number;
        conversation_id: number;
        role: string;
        content: string;
        metadata?: string;
        created_at: string;
      }>;
      getAgentMessages?: (conversationId: number) => Promise<
        Array<{
          id: number;
          conversation_id: number;
          role: "user" | "assistant" | "system";
          content: string;
          metadata?: string;
          created_at: string;
        }>
      >;
      getAgentConversationsWithPreview?: (
        limit?: number,
        offset?: number,
        includeArchived?: boolean
      ) => Promise<ConversationPreview[]>;
      searchAgentConversations?: (query: string, limit?: number) => Promise<ConversationPreview[]>;
      archiveAgentConversation?: (id: number) => Promise<{ success: boolean }>;
      unarchiveAgentConversation?: (id: number) => Promise<{ success: boolean }>;
      semanticSearchConversations?: (
        query: string,
        limit?: number
      ) => Promise<ConversationPreview[]>;

      // Agent overlay
      resizeAgentWindow?: (width: number, height: number) => Promise<void>;
      getAgentWindowBounds?: () => Promise<{
        x: number;
        y: number;
        width: number;
        height: number;
      } | null>;
      setAgentWindowBounds?: (x: number, y: number, width: number, height: number) => Promise<void>;
      hideAgentOverlay?: () => Promise<void>;
      onAgentStartRecording?: (callback: () => void) => () => void;
      onAgentStopRecording?: (callback: () => void) => () => void;
      onAgentToggleRecording?: (callback: () => void) => () => void;

      agentOpenNote?: (noteId: number) => Promise<{ success: boolean; error?: string }>;

      // Google Calendar
      gcalStartOAuth?: () => Promise<{ success: boolean; email?: string; error?: string }>;
      gcalDisconnect?: (email?: string) => Promise<{ success: boolean; error?: string }>;
      gcalGetConnectionStatus?: () => Promise<{
        connected: boolean;
        accounts: Array<{ email: string }>;
        email: string | null;
      }>;
      gcalGetCalendars?: () => Promise<{ success: boolean; calendars: any[] }>;
      gcalSetCalendarSelection?: (
        calendarId: string,
        isSelected: boolean
      ) => Promise<{ success: boolean; error?: string }>;
      gcalSetPrimaryOnly?: (value: boolean) => Promise<{ success: boolean; error?: string }>;
      gcalSyncEvents?: () => Promise<{ success: boolean; error?: string }>;
      gcalGetUpcomingEvents?: (
        windowMinutes?: number
      ) => Promise<{ success: boolean; events: any[] }>;
      gcalGetEvent?: (eventId: string) => Promise<{
        success: boolean;
        event: {
          id: string;
          summary: string | null;
          start_time: string;
          end_time: string;
          attendees_count: number;
          attendees: string | null;
        } | null;
      }>;

      // Contacts
      searchContacts: (query: string) => Promise<{
        success: boolean;
        contacts: Array<{ email: string; display_name: string | null }>;
      }>;
      upsertContact: (contact: {
        email: string;
        displayName?: string | null;
      }) => Promise<{ success: boolean }>;
      getMD5Hash: (text: string) => Promise<string>;

      // Meeting transcription (streaming, dual-channel)
      meetingTranscriptionPrepare?: (options: {
        provider?: string;
        model?: string;
        language?: string;
      }) => Promise<{ success: boolean; alreadyPrepared?: boolean; error?: string }>;
      meetingTranscriptionStart?: (options: {
        provider?: string;
        model?: string;
        language?: string;
        noteId?: number | null;
        recordingMode?: "online" | "in_room";
      }) => Promise<{
        success: boolean;
        error?: string;
        systemAudioMode?: SystemAudioMode;
        systemAudioStrategy?: SystemAudioStrategy;
        oneOnOneAttendee?: { displayName: string; email: string | null } | null;
        /** A room recorded locally: its session number, which its events carry. */
        inRoomSession?: number | null;
      }>;
      meetingTranscriptionSend?: (buffer: ArrayBuffer, source: "mic" | "system") => void;
      meetingTranscriptionStop?: () => Promise<{
        success: boolean;
        transcript?: string;
        diarizationSessionId?: string;
        error?: string;
        /** A room's segments whose words could not be read. */
        inRoomFailedSegments?: number;
      }>;
      meetingTranscriptionCancel?: () => Promise<{
        success: boolean;
        reason?: "recording-active";
      }>;
      onMeetingTranscriptionSegment?: (
        callback: (data: {
          text: string;
          source: "mic" | "system";
          type: "partial" | "final" | "retract";
          timestamp?: number;
          /** Where the text's audio ended, as the wall-clock moment it was heard. */
          audioEndedAt?: number;
          /** A room's final: the session it was read for. */
          session?: number;
        }) => void
      ) => () => void;
      /** Speech started or stopped, or main stopped measuring (`off`). */
      onMeetingTranscriptionSpeech?: (
        callback: (data: {
          speaking?: boolean;
          at?: number | null;
          dropped?: boolean;
          off?: boolean;
        }) => void
      ) => () => void;
      /** A room's segment opened, closed, was dropped or settled; or its session ended. */
      onMeetingTranscriptionActivity?: (
        callback: (data: {
          session: number;
          segment?: number;
          state: "open" | "closed" | "dropped" | "settled" | "ended";
          outcome?: "final" | "empty" | "failed";
          reason?: "stop" | "cancelled" | "replaced";
        }) => void
      ) => () => void;
      onMeetingSpeakerIdentified?: (
        callback: (data: {
          speakerId: string;
          displayName?: string | null;
          startTime: number;
          endTime: number;
        }) => void
      ) => () => void;
      onMeetingSpeakersMerged?: (
        callback: (
          merges: Array<{
            keep: string;
            remove: string;
            displayName?: string | null;
            similarity: number;
          }>
        ) => void
      ) => () => void;
      onMeetingTranscriptionError?: (callback: (error: string) => void) => () => void;
      onMeetingTranscriptionFallback?: (callback: () => void) => () => void;

      // Speaker diarization
      downloadDiarizationModels?: () => Promise<{ success: boolean; error?: string }>;
      getDiarizationModelStatus?: () => Promise<{
        available: boolean;
        modelsDownloaded: boolean;
      }>;
      deleteDiarizationModels?: () => Promise<{ success: boolean }>;
      cancelDiarizationDownload?: () => Promise<{
        success: boolean;
        message?: string;
        error?: string;
      }>;
      mergeSpeakerText?: (
        segments: Array<{ start: number; end: number; speaker: string }>,
        text: string,
        duration: number
      ) => Promise<{ success: boolean; text?: string; error?: string }>;
      diarizeAudioFile?: (
        filePath: string,
        options?: { numSpeakers?: number; threshold?: number }
      ) => Promise<{
        success: boolean;
        segments?: Array<{ start: number; end: number; speaker: string }>;
        error?: string;
      }>;
      onDiarizationDownloadProgress?: (callback: (data: any) => void) => () => void;
      onMeetingDiarizationComplete?: (
        callback: (data: {
          sessionId?: string;
          segments: Array<{
            id: string;
            text: string;
            source: "mic" | "system";
            timestamp?: number;
            speaker?: string;
            speakerName?: string;
            speakerIsPlaceholder?: boolean;
            suggestedName?: string;
            suggestedProfileId?: number;
            speakerStatus?: "provisional" | "confirmed" | "suggested" | "locked";
            speakerLocked?: boolean;
            speakerLockSource?: "user" | "diarization" | "suggestion";
          }>;
          speakerEmbeddings?: Record<string, number[]> | null;
        }) => void
      ) => () => void;

      // Speaker name mapping
      getSpeakerMappings?: (noteId: number) => Promise<
        Array<{
          note_id: number;
          speaker_id: string;
          profile_id: number | null;
          display_name: string;
        }>
      >;
      setSpeakerMapping?: (
        noteId: number,
        speakerId: string,
        displayName: string,
        email?: string | null,
        profileId?: number | null
      ) => Promise<{ success: boolean; profileId: number | null }>;
      removeSpeakerMapping?: (noteId: number, speakerId: string) => Promise<{ success: boolean }>;
      /** Settings › People: who Barley knows by voice (`lastHeardAt` is a database timestamp). */
      listRoomPeople?: () => Promise<{
        success: boolean;
        error?: string;
        people: RoomPerson[];
      }>;
      /** Deletes the person and every voice named as them; `forgotten` is false when nobody was there. */
      forgetRoomPerson?: (
        personId: number
      ) => Promise<{ success: boolean; forgotten?: boolean; error?: string }>;
      /** Deletes every named voice and every person; `forgotten` is how many people. */
      forgetAllRoomPeople?: () => Promise<{ success: boolean; forgotten?: number; error?: string }>;
      /** A room conversation's voices, by the speaker numbers the reader sees. */
      saveRoomVoices?: (
        noteId: number,
        voices: Record<string, number[]>
      ) => Promise<{ success: boolean; error?: string }>;
      /** A reader named a voice (an empty name takes it back); `kept` is false when no voice was kept for it. */
      nameRoomVoice?: (
        noteId: number,
        speakerId: string,
        name: string
      ) => Promise<{ success: boolean; kept: boolean }>;
      /** The voices "Who said this?" may ask about in a room conversation. */
      getRoomVoiceQuestions?: (noteId: number) => Promise<RoomVoiceQuestionsPayload>;
      /** The reader answered or skipped the question about a voice. */
      markRoomVoiceAsked?: (noteId: number, speakerId: string) => Promise<{ success: boolean }>;
      getSpeakerProfiles?: () => Promise<
        Array<{
          id: number;
          display_name: string;
          email: string | null;
          sample_count: number;
          created_at: string;
          updated_at: string;
        }>
      >;
      attachSpeakerEmail?: (
        profileId: number,
        email: string | null
      ) => Promise<{
        success: boolean;
        error?: string;
        profile?: {
          id: number;
          display_name: string;
          email: string | null;
          sample_count: number;
        };
      }>;
      saveNoteSpeakerEmbeddings?: (
        noteId: number,
        embeddings: Record<string, number[]>
      ) => Promise<{ success: boolean }>;

      // Dictation realtime streaming
      dictationRealtimeWarmup?: (options: {
        model?: string;
        mode?: "byok" | "legacy";
      }) => Promise<{ success: boolean; error?: string }>;
      dictationRealtimeStart?: (options: {
        model?: string;
        mode?: "byok" | "legacy";
      }) => Promise<{ success: boolean; error?: string }>;
      dictationRealtimeSend?: (buffer: ArrayBuffer) => void;
      dictationRealtimeStop?: () => Promise<{ success: boolean; text: string }>;
      onDictationRealtimePartial?: (callback: (text: string) => void) => () => void;
      onDictationRealtimeFinal?: (callback: (text: string) => void) => () => void;
      onDictationRealtimeError?: (callback: (error: string) => void) => () => void;
      onDictationRealtimeSessionEnd?: (callback: (data: { text: string }) => void) => () => void;

      // Google Calendar event listeners
      onGcalConnectionChanged?: (callback: (data: any) => void) => () => void;
      onGcalEventsSynced?: (callback: (data: any) => void) => () => void;

      meetingDetectionGetPreferences?: () => Promise<{ success: boolean; preferences?: any }>;
      meetingDetectionSetPreferences?: (
        prefs: Record<string, boolean>
      ) => Promise<{ success: boolean }>;
      syncNotificationPreferences?: (
        prefs: Record<string, boolean>
      ) => Promise<{ success: boolean }>;
      setSpeakerDiarizationEnabled?: (
        enabled: boolean
      ) => Promise<{ success: boolean; error?: string }>;
      setMeetingSessionSpeakerConfig?: (config: {
        enabled: boolean;
        expectedCount: number;
      }) => Promise<{ success: boolean; error?: string }>;
      getWhisperVadConfig?: () => Promise<{
        success: boolean;
        config?: {
          dictationSileroEnabled: boolean;
          noteRecordingSileroEnabled: boolean;
          meetingSileroEnabled: boolean;
          threshold: number;
          minSpeechDurationMs: number;
          minSilenceDurationMs: number;
          maxSpeechDurationS: number;
          speechPadMs: number;
          samplesOverlap: number;
        };
        error?: string;
      }>;
      setWhisperVadConfig?: (config: {
        dictationSileroEnabled?: boolean;
        noteRecordingSileroEnabled?: boolean;
        meetingSileroEnabled?: boolean;
        threshold?: number;
        minSpeechDurationMs?: number;
        minSilenceDurationMs?: number;
        maxSpeechDurationS?: number;
        speechPadMs?: number;
        samplesOverlap?: number;
      }) => Promise<{ success: boolean; config?: Record<string, unknown>; error?: string }>;
      onMeetingNotificationData?: (callback: (data: any) => void) => () => void;
      getMeetingNotificationData?: () => Promise<any>;
      meetingNotificationReady?: () => Promise<void>;
      meetingNotificationRespond?: (
        detectionId: string,
        action: string
      ) => Promise<{ success: boolean }>;
      joinCalendarMeeting?: (eventId: string) => Promise<{ success: boolean }>;
      onNavigateToNote?: (
        callback: (data: { noteId: number; folderId: number | null }) => void
      ) => () => void;
      onUpdateNotificationData?: (
        callback: (data: { version: string; releaseDate?: string }) => void
      ) => () => void;
      getUpdateNotificationData?: () => Promise<{
        version: string;
        releaseDate?: string;
      } | null>;
      updateNotificationReady?: () => Promise<void>;
      updateNotificationRespond?: (action: string) => Promise<{ success: boolean }>;
      onPreviewText?: (callback: (text: string) => void) => () => void;
      onPreviewAppend?: (callback: (text: string) => void) => () => void;
      onPreviewHold?: (callback: (payload: { showCleanup: boolean }) => void) => () => void;
      onPreviewResult?: (callback: (payload: { text: string }) => void) => () => void;
      onPreviewHide?: (callback: () => void) => () => void;
      startDictationPreview?: (opts: {
        provider: string;
        model: string;
        language?: string;
        display?: boolean;
      }) => Promise<{ success: boolean }>;
      stopDictationPreview?: (opts?: {
        showCleanup?: boolean;
      }) => Promise<{ success: boolean; streamed?: boolean; text?: string }>;
      dismissDictationPreview?: () => Promise<{ success: boolean }>;
      completeDictationPreview?: (payload: { text?: string }) => Promise<{ success: boolean }>;
      hideDictationPreview?: () => Promise<{ success: boolean }>;
      resizeTranscriptionPreviewWindow?: (
        width: number,
        height: number
      ) => Promise<{
        success: boolean;
        bounds?: { x: number; y: number; width: number; height: number };
      }>;
      sendDictationPreviewAudio?: (data: ArrayBuffer) => void;

      broadcastDictionaryUpdated?: () => Promise<{ success: boolean }>;
      broadcastSnippetsUpdated?: () => Promise<{ success: boolean }>;
    };

    api?: {
      sendDebugLog: (message: string) => void;
    };
  }
}
