const { ipcMain, app, shell, BrowserWindow, systemPreferences, net } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const debugLogger = require("./debugLogger");
const { BYOK_API_KEYS } = require("../config/secretKeys");
const { mayReadKeySecrets, mayReadFeatureKey } = require("./keySecretAccess");
const { staleWarmStreams } = require("./warmStreams");
const { classifyAndLog } = require("./networkErrors");
const { limitFailure } = require("./localAnswerLimit");
const GnomeShortcutManager = require("./gnomeShortcut");
const HyprlandShortcutManager = require("./hyprlandShortcut");
const AssemblyAiStreaming = require("./assemblyAiStreaming");
const { i18nMain, changeLanguage } = require("./i18nMain");
const DeepgramStreaming = require("./deepgramStreaming");
const OpenAIRealtimeStreaming = require("./openaiRealtimeStreaming");
const { createTinfoilRealtimeSocket } = require("./tinfoilSecureClient");
const { getTinfoilChatModels } = require("./tinfoilCatalog");
const { transcribeWithTinfoil } = require("./tinfoilTranscription");
const AudioStorageManager = require("./audioStorage");
const { getNetworkLedger } = require("./networkLedger");
const { createOnDeviceStatus } = require("./onDeviceStatus");
const { initDeviceTier } = require("./deviceTier");

/** The page that holds the writing server (writingServer.js createHoldOwner), made on first use. */
let writingHoldOwner = null;

// Tinfoil's only realtime STT model — fallback when the renderer omits one.
const TINFOIL_REALTIME_MODEL = "voxtral-mini-4b-realtime";
// Question-card outcomes (DESIGN.md §4). Anything else the renderer sends is
// coerced to `asked` rather than trusted into the always-on-top rail.
const liveSpeakerIdentifier = require("./liveSpeakerIdentifier");
const roomVoiceEmbeddings = require("./roomVoiceEmbeddings");
const MeetingEchoLeakDetector = require("./meetingEchoLeakDetector");
const { partitionPendingMicFinals, isWithinRetractWindow } = require("./meetingMicHoldback");
const { applySmartSpacing } = require("./smartSpacing");
const { applyAutoLearnSetting } = require("./autoLearnSetting");
const {
  buildAnthropicRequest,
  anthropicHeaders,
  anthropicAnswerText,
} = require("./anthropicMessages");
const { isWindowSeen } = require("./windowVisibility");
const {
  transcriptsOverlap,
  transcriptsLooselyOverlap,
  buildMergedCandidates,
} = require("./transcriptText");
const {
  applyConfirmedSpeaker,
  applySuggestedSpeaker,
  canAutoRelabelSpeaker,
  isSpeakerLocked,
} = require("./speakerAssignmentPolicy");
const { downsample24kTo16k, pcm16ToWav } = require("../utils/audioUtils");
const postMigrationDetector = require("./postMigrationDetector");
const {
  DEFAULT_EXPECTED_SPEAKER_COUNT,
  MAX_SPEAKER_COUNT,
} = require("../constants/speakerDetection.json");
const {
  DEFAULT_WHISPER_VAD_CONFIG,
  sanitizeWhisperVadConfig,
  resolveContextSileroEnabled,
} = require("./whisperVadConfig");

const STREAMING_CLIENT_BY_PROVIDER = {
  "openai-realtime": OpenAIRealtimeStreaming,
  "assemblyai-realtime": AssemblyAiStreaming,
  "deepgram-realtime": DeepgramStreaming,
};
const ALLOWED_MEETING_PROVIDERS = new Set([
  "local",
  "openai-realtime",
  "assemblyai-realtime",
  "deepgram-realtime",
]);

/**
 * The realtime transcription providers, as the renderer's provider picker needs
 * them. `streamingProvidersStore.fetchProviders()` has always asked for this
 * over `get-note-recording-config`, and nothing ever answered — the channel was
 * declared in `types/electron.ts` and implemented nowhere, so the catalog was
 * permanently null and every cloud recording fell through to a hardcoded
 * `openai-realtime`. That is why the visible Settings could only ever be one
 * OpenAI key box.
 *
 * Ids are bare (`openai`), not suffixed: the store appends `-realtime`.
 */
const REALTIME_PROVIDER_CATALOG = [
  {
    id: "openai",
    name: "OpenAI",
    keySetting: "openaiApiKey",
    models: [
      { id: "gpt-transcribe", name: "GPT Transcribe", default: true },
      { id: "gpt-4o-mini-transcribe", name: "GPT-4o mini Transcribe" },
      { id: "gpt-4o-transcribe", name: "GPT-4o Transcribe" },
    ],
  },
  {
    id: "deepgram",
    name: "Deepgram",
    keySetting: "deepgramApiKey",
    models: [
      { id: "nova-3", name: "Nova 3", default: true },
      { id: "nova-2", name: "Nova 2" },
    ],
  },
  {
    id: "assemblyai",
    name: "AssemblyAI",
    keySetting: "assemblyaiApiKey",
    models: [{ id: "universal-streaming", name: "Universal Streaming", default: true }],
  },
];

// Meeting capture runs at 24 kHz (see meetingRecordingStore AudioContext); cloud
// streaming providers must be told the true PCM rate or they misread the audio.
const MEETING_STREAM_SAMPLE_RATE = 24000;
/** A Neural Engine read hears 8 s before its segment, at 16 kHz. */
/** What a room keeps in memory: that, the longest segment, and a backlog of reads. */
const ROOM_RECENT_SECONDS = 60;

function parseAttendees(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const MISTRAL_TRANSCRIPTION_URL = "https://api.mistral.ai/v1/audio/transcriptions";

const XAI_STT_URL = "https://api.x.ai/v1/stt";

// xAI STT supports 25 languages; language must be in this set to enable ITN via format=true
const XAI_STT_LANGUAGES = new Set([
  "ar",
  "cs",
  "da",
  "de",
  "en",
  "es",
  "fa",
  "fil",
  "fr",
  "hi",
  "id",
  "it",
  "ja",
  "ko",
  "mk",
  "ms",
  "nl",
  "pl",
  "pt",
  "ro",
  "ru",
  "sv",
  "th",
  "tr",
  "vi",
]);

// Debounce delay: wait for user to stop typing before processing corrections
const AUTO_LEARN_DEBOUNCE_MS = 1500;

const AUDIO_MIME_TYPES = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  webm: "audio/webm",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  opus: "audio/ogg",
};

const {
  formatTimestamp: formatDiarTime,
  mergeSpeakersWithText,
  formatSpeakerTranscript,
} = require("./speakerMerge");

// Canonicalize allowed dirs so realpath'd inputs match on macOS (/var -> /private/var).
// Deliberately narrow: user-picked paths anywhere else are approved individually via
// approvedAudioPaths, so a compromised renderer can't read arbitrary files.
function getCanonicalAllowedAudioDirs() {
  const os = require("os");
  const { getSafeTempDir } = require("./safeTempDir");
  const dirs = [os.tmpdir(), getSafeTempDir(), app.getPath("userData")];
  return dirs.map((d) => {
    try {
      return fs.realpathSync(d);
    } catch {
      return d;
    }
  });
}

// User-picked paths (OS file dialog, real drag-dropped files) may live outside the
// static dirs (external volumes, /mnt, D:\) and are approved individually.
const approvedAudioPaths = new Set();

function approveAudioPath(filePath) {
  if (typeof filePath !== "string" || !filePath) return;
  try {
    approvedAudioPaths.add(fs.realpathSync(path.resolve(filePath)));
  } catch {
    // File vanished or unreadable; nothing to approve.
  }
}

// Returns the realpath'd file path if it lives under an allowed dir, else null.
function resolveAllowedAudioPath(filePath) {
  const real = fs.realpathSync(path.resolve(filePath));
  if (approvedAudioPaths.has(real)) {
    return real;
  }
  const allowed = getCanonicalAllowedAudioDirs();
  if (allowed.some((dir) => real === dir || real.startsWith(dir + path.sep))) {
    return real;
  }
  return null;
}

function buildMultipartBody(fileBuffer, fileName, contentType, fields = {}) {
  const boundary = `----Oats${Date.now()}`;
  const parts = [];

  parts.push(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`
  );
  parts.push(fileBuffer);
  parts.push("\r\n");

  for (const [name, value] of Object.entries(fields)) {
    if (value != null) {
      parts.push(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
          `${value}\r\n`
      );
    }
  }

  parts.push(`--${boundary}--\r\n`);

  const bodyParts = parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p));
  return { body: Buffer.concat(bodyParts), boundary };
}

async function postMultipart(url, body, boundary, headers = {}) {
  const response = await net.fetch(url.toString(), {
    method: "POST",
    headers: {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      ...headers,
    },
    body,
    useSessionCookies: false,
  });
  const text = await response.text();
  try {
    return { statusCode: response.status, data: JSON.parse(text) };
  } catch {
    // Vercel platform errors (413 payload cap, 504 timeout) return non-JSON bodies.
    throw Object.assign(new Error(`Server error ${response.status}: ${text.slice(0, 120)}`), {
      code: "SERVER_ERROR",
      statusCode: response.status,
    });
  }
}

class IPCHandlers {
  constructor(managers) {
    this.environmentManager = managers.environmentManager;
    this.databaseManager = managers.databaseManager;
    this.clipboardManager = managers.clipboardManager;
    this.whisperManager = managers.whisperManager;
    this.parakeetManager = managers.parakeetManager;
    this.diarizationManager = managers.diarizationManager;
    this.windowManager = managers.windowManager;
    this.updateManager = managers.updateManager;
    this.windowsKeyManager = managers.windowsKeyManager;
    this.linuxKeyManager = managers.linuxKeyManager;
    this.textEditMonitor = managers.textEditMonitor;
    this.getTrayManager = managers.getTrayManager;
    this.whisperCudaManager = managers.whisperCudaManager;
    this.whisperVulkanManager = managers.whisperVulkanManager;
    this.meetingDetectionEngine = managers.meetingDetectionEngine;
    this.audioTapManager = managers.audioTapManager;
    this.linuxPortalAudioManager = managers.linuxPortalAudioManager;
    this.windowsLoopbackAudioManager = managers.windowsLoopbackAudioManager;
    this.meetingAecManager = managers.meetingAecManager;
    this.sessionId = crypto.randomUUID();
    this._dictationStreaming = null;
    this._dictationConnectPromise = null;
    this._dictationIdleTimer = null;
    this._dictationPreviewEnabled = false;
    this._meetingMicStreaming = null;
    this._meetingSystemStreaming = null;
    this._hotkeyCaptureMode = false;
    this._autoLearnEnabled = true; // Default on, synced from renderer
    this._autoLearnDebounceTimer = null;
    this._autoLearnLatestData = null;
    this._textEditHandler = null;
    this._activeRecordingPipeline = null;
    this._contextServiceInstance = null;
    this.audioStorageManager = new AudioStorageManager();
    this._audioCleanupInterval = null;
    this._noteFilesEnabled = false;
    // The latest recall query per window, so a newer one ends the scan an
    // older one started (`db-recall-notes`). Tickets only ever increase, so a
    // stale scan can never mistake a later query for its own.
    this._recallTicket = 0;
    this._recallLatest = new Map();
    this.speakerDiarizationEnabled = true;
    this.activeMeetingSpeakerConfig = null;
    this.whisperVadSettings = {
      dictationSileroEnabled: true,
      noteRecordingSileroEnabled: true,
      meetingSileroEnabled: true,
      ...DEFAULT_WHISPER_VAD_CONFIG,
    };
    liveSpeakerIdentifier.setDiarizationManager(this.diarizationManager);
    this._setupTextEditMonitor();
    this._setupAudioCleanup();
    this._logDetectedGpus();
    // The sidebar's footer: requests that left this machine since launch, and
    // the speech model the running whisper-server loaded (onDeviceStatus.js).
    this._onDeviceStatus = createOnDeviceStatus({
      ledger: getNetworkLedger(),
      speechServer: this.whisperManager?.serverManager,
      publish: (status) => this.broadcastToWindows("on-device-status", status),
    });
    this.dictationCaptures = new Set();
    // Automatic downloads wait for capture on any window.
    this.deviceTier = initDeviceTier({
      whisperManager: this.whisperManager,
      storePath: path.join(app.getPath("userData"), "device-tier.json"),
      appVersion: app.getVersion(),
      isBusy: () => this.isMeetingActive?.() === true || this.dictationCaptures.size > 0,
      publish: (snapshot) =>
        this.broadcastToWindows("device-tier", this.captureAwareTier(snapshot)),
      // The writing model's automatic download goes the way every local
      // writing model does (writingModelFetch.js).
      modelManager: require("./modelManagerBridge").default,
    });
    this.setupHandlers();

    if (this.whisperManager?.serverManager) {
      this.whisperManager.serverManager.on("cuda-fallback", () => {
        this.broadcastToWindows("cuda-fallback-notification", {});
      });
      this.whisperManager.serverManager.on("gpu-fallback", () => {
        this.broadcastToWindows("gpu-fallback-notification", {});
      });
    }
  }

  captureAwareTier(snapshot) {
    return { ...snapshot, dictationRecording: this.dictationCaptures.size > 0 };
  }

  /** The context check's index (contextService.js), created on first use. */
  _contextService() {
    if (!this._contextServiceInstance) {
      const { ContextService } = require("./contextService");
      this._contextServiceInstance = new ContextService({ databaseManager: this.databaseManager });
    }
    return this._contextServiceInstance;
  }

  _getWhisperVadSettings() {
    const current = this.whisperVadSettings || {};
    return {
      dictationSileroEnabled: current.dictationSileroEnabled !== false,
      noteRecordingSileroEnabled: current.noteRecordingSileroEnabled !== false,
      meetingSileroEnabled: current.meetingSileroEnabled !== false,
      ...sanitizeWhisperVadConfig(current),
    };
  }

  _setWhisperVadSettings(update = {}) {
    const ALLOWED_KEYS = new Set([
      "dictationSileroEnabled",
      "noteRecordingSileroEnabled",
      "meetingSileroEnabled",
      ...Object.keys(require("../constants/whisperVad.json").DEFAULTS),
    ]);
    const filtered = {};
    for (const [k, v] of Object.entries(update)) {
      if (ALLOWED_KEYS.has(k)) filtered[k] = v;
    }
    this.whisperVadSettings = { ...this._getWhisperVadSettings(), ...filtered };
    return this._getWhisperVadSettings();
  }

  _resolveWhisperVadOptions(context) {
    const settings = this._getWhisperVadSettings();
    const {
      dictationSileroEnabled,
      noteRecordingSileroEnabled,
      meetingSileroEnabled,
      ...vadConfig
    } = settings;
    return {
      vadEnabled: resolveContextSileroEnabled(settings, context),
      vadConfig,
    };
  }

  /**
   * Tell everything that keeps a copy of the notes about a new one: every
   * window (`note-added`), the vector index and the note files. A saved note
   * and the inserted example conversation take this same path.
   */
  _announceNoteAdded(note) {
    setImmediate(() => this.broadcastToWindows("note-added", note));
    this._asyncVectorUpsert(note);
    this._asyncMirrorWrite(note);
  }

  _asyncVectorUpsert(note) {
    setImmediate(() => {
      const vectorIndex = require("./vectorIndex");
      if (!vectorIndex.isReady()) return;
      const { LocalEmbeddings } = require("./localEmbeddings");
      const text = LocalEmbeddings.noteEmbedText(note.title, note.content, note.enhanced_content);
      vectorIndex.upsertNote(note.id, text).catch(() => {});
    });
  }

  _asyncVectorDelete(noteId) {
    setImmediate(() => {
      const vectorIndex = require("./vectorIndex");
      if (!vectorIndex.isReady()) return;
      vectorIndex.deleteNote(noteId).catch(() => {});
    });
  }

  _asyncMirrorWrite(note) {
    if (!this._noteFilesEnabled) {
      debugLogger.debug(
        "Mirror write skipped: note files disabled",
        { noteId: note.id },
        "note-files"
      );
      return;
    }
    setImmediate(() => {
      const markdownMirror = require("./markdownMirror");
      const folderName = this._getFolderName(note.folder_id);
      markdownMirror.writeNote(note, folderName);
      if (note.transcript) {
        markdownMirror.writeTranscript(note, folderName);
      }
    });
  }

  /**
   * This conversation as a vault note, or null if it is not one to write.
   *
   * Shared by the automatic mirror and the manual action, which is the whole
   * difference between them: the mirror is a background write that must decline
   * a conversation not ready for one, and the action is a person pointing at
   * this conversation and asking, which is never declined for being untitled.
   */
  async _vaultPayload(noteId, { requireTitle }) {
    const { buildVaultNote, shouldMirrorNote } = await import("./obsidianNote.mjs");
    const note = this.databaseManager.getNote(noteId);
    if (!note) return null;
    if (requireTitle && !shouldMirrorNote(note, i18nMain.t("oats.untitled"))) return null;
    let snapshot = null;
    try {
      snapshot = note.conversation_topics ? JSON.parse(note.conversation_topics) : null;
    } catch {
      snapshot = null;
    }
    let segments = [];
    try {
      const parsed = note.transcript ? JSON.parse(note.transcript) : [];
      if (Array.isArray(parsed)) segments = parsed;
    } catch {
      segments = [];
    }
    let events = [];
    try {
      events = this.databaseManager.listConversationEvents(note.id) || [];
    } catch {
      events = [];
    }
    return buildVaultNote({
      note,
      snapshot,
      events,
      segments,
      strings: {
        untitled: i18nMain.t("oats.vault.untitled"),
        summary: i18nMain.t("oats.vault.summary"),
        openQuestions: i18nMain.t("oats.vault.openQuestions"),
        marked: i18nMain.t("oats.vault.marked"),
        topics: i18nMain.t("oats.vault.topics"),
        transcript: i18nMain.t("oats.vault.transcript"),
        you: i18nMain.t("oats.vault.you"),
        room: i18nMain.t("oats.vault.room"),
        speaker: (n) => i18nMain.t("oats.vault.speaker", { n }),
      },
    });
  }

  /**
   * Mirror a conversation into the Obsidian vault, if one is configured.
   *
   * Deliberately hung off `db-update-note` rather than off the end of a
   * recording: the title and the summary generate *after* the recording stops,
   * so a write triggered by "stop" would never see either. Every update
   * re-renders the note, debounced, so whatever the reader opens in Obsidian is
   * what Oats currently knows.
   *
   * `db-update-note` is also how a recording checkpoints itself, though, and
   * the note is created with a placeholder title before the recording starts —
   * so whether this note is ready to be mirrored is decided against a *freshly
   * read* note inside the debounce. By the time that runs, the title has
   * usually landed.
   */
  _asyncVaultWrite(note) {
    const vault = require("./obsidianVault");
    if (!vault.isEnabled() || !note?.id) return;
    // Cheap gate first: every dictation is a note too, and scheduling a timer
    // for each keystroke in one is pure waste.
    if (note.note_type !== "meeting") return;
    vault.schedule(note.id, () => this._vaultPayload(note.id, { requireTitle: true }));
  }

  _asyncMirrorDelete(noteId) {
    if (!this._noteFilesEnabled) {
      debugLogger.debug("Mirror delete skipped: note files disabled", { noteId }, "note-files");
      return;
    }
    setImmediate(() => {
      const markdownMirror = require("./markdownMirror");
      markdownMirror.deleteNote(noteId);
    });
  }

  /** How each seeded conversation group is named in the current language, by seed key. */
  _conversationGroupSeedNames() {
    const names = {};
    for (const group of this.databaseManager.getConversationGroups()) {
      if (!group.seed_key) continue;
      names[group.seed_key] = i18nMain.t(`oats.groups.seed.${group.seed_key}`, {
        defaultValue: group.name,
      });
    }
    return names;
  }

  /**
   * Tell every window the groups changed: the whole list, and the notes whose
   * group changed with them (a deleted group's conversations).
   */
  _announceConversationGroups(notes = []) {
    const change = { groups: this.databaseManager.getConversationGroups(), notes };
    setImmediate(() => this.broadcastToWindows("conversation-groups-changed", change));
  }

  _buildFolderMap() {
    const folders = this.databaseManager.getFolders();
    const map = {};
    for (const f of folders) {
      map[f.id] = f.name;
    }
    return map;
  }

  _parseNonSelfParticipants(participantsJson) {
    if (!participantsJson) return [];
    let participants;
    try {
      participants = JSON.parse(participantsJson);
    } catch (_) {
      return [];
    }
    if (!Array.isArray(participants) || participants.length === 0) return [];
    const googleEmails = new Set(
      this.databaseManager.getGoogleAccounts().map((a) => a.email.toLowerCase())
    );
    return participants.filter(
      (p) => p && p.self !== true && !googleEmails.has((p.email || "").toLowerCase())
    );
  }

  _getNoteNonSelfParticipants(noteId) {
    if (!noteId) return [];
    try {
      const note = this.databaseManager.getNote(noteId);
      return this._parseNonSelfParticipants(note?.participants);
    } catch (_) {
      return [];
    }
  }

  _resolveOneOnOneOtherParticipant(participantsJson) {
    const others = this._parseNonSelfParticipants(participantsJson);
    if (others.length !== 1) return null;
    const displayName = others[0].displayName || others[0].email;
    if (!displayName) return null;
    const email = (others[0].email || "").toLowerCase().trim() || null;
    return { displayName, email };
  }

  _resolveNoteExpectedSpeakerCount(note) {
    const stored = Number(note?.expected_speaker_count);
    if (Number.isFinite(stored) && stored > 0) {
      return Math.min(stored, MAX_SPEAKER_COUNT);
    }
    const others = this._parseNonSelfParticipants(note?.participants).length;
    if (others > 0) {
      return Math.min(others + 1, MAX_SPEAKER_COUNT);
    }
    return DEFAULT_EXPECTED_SPEAKER_COUNT;
  }

  _resolveInitialMeetingSpeakerConfig(noteId) {
    let note = null;
    if (noteId != null) {
      try {
        note = this.databaseManager.getNote(noteId);
      } catch (_) {
        note = null;
      }
    }
    const enabled =
      (note?.diarization_enabled == null
        ? this.speakerDiarizationEnabled
        : note.diarization_enabled !== 0) !== false;
    return { enabled, expectedCount: this._resolveNoteExpectedSpeakerCount(note) };
  }

  _rebuildMirror(basePath) {
    const markdownMirror = require("./markdownMirror");
    if (basePath) markdownMirror.init(basePath);
    const notes = this.databaseManager.getNotes(null, 99999);
    markdownMirror.rebuildAll(notes, this._buildFolderMap());
  }

  _getFolderName(folderId) {
    if (!folderId) return "Personal";
    const folder = this.databaseManager.db
      .prepare("SELECT name FROM folders WHERE id = ?")
      .get(folderId);
    return folder?.name || "Personal";
  }

  _getDictionarySafe() {
    try {
      return this.databaseManager.getDictionary();
    } catch {
      return [];
    }
  }

  _resolveByokModel(provider, configuredModel) {
    const trimmed = (configuredModel || "").trim();
    if (provider === "custom") return trimmed || "whisper-1";
    if (trimmed) {
      const isGroq = trimmed.startsWith("whisper-large-v3");
      const isOpenAI =
        trimmed.startsWith("gpt-4o") || trimmed === "gpt-transcribe" || trimmed === "whisper-1";
      const isMistral = trimmed.startsWith("voxtral-");
      if (provider === "groq" && isGroq) return trimmed;
      if (provider === "openai" && isOpenAI) return trimmed;
      if (provider === "mistral" && isMistral) return trimmed;
    }
    if (provider === "groq") return "whisper-large-v3-turbo";
    if (provider === "xai") return "grok-stt";
    if (provider === "mistral") return "voxtral-mini-latest";
    return "gpt-transcribe";
  }

  _cleanupTextEditMonitor() {
    if (this._autoLearnDebounceTimer) {
      clearTimeout(this._autoLearnDebounceTimer);
      this._autoLearnDebounceTimer = null;
    }
    this._autoLearnLatestData = null;
    if (this.textEditMonitor && this._textEditHandler) {
      this.textEditMonitor.removeListener("text-edited", this._textEditHandler);
      this._textEditHandler = null;
    }
  }

  async _logDetectedGpus() {
    const { listNvidiaGpus } = require("../utils/gpuDetection");
    const gpus = await listNvidiaGpus();
    if (gpus.length > 0) {
      debugLogger.info(
        "NVIDIA GPUs detected",
        {
          count: gpus.length,
          devices: gpus.map((g) => `[${g.index}] ${g.name} (${g.vramMb}MB) ${g.uuid}`),
        },
        "gpu"
      );
    } else {
      debugLogger.debug("No NVIDIA GPUs detected", {}, "gpu");
    }
  }

  _setupAudioCleanup() {
    const DEFAULT_RETENTION_DAYS = 30;
    const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

    // Run initial cleanup with default retention
    try {
      this.audioStorageManager.cleanupExpiredAudio(DEFAULT_RETENTION_DAYS, this.databaseManager);
    } catch (error) {
      debugLogger.error("Initial audio cleanup failed", { error: error.message }, "audio-storage");
    }

    // Set up periodic cleanup every 6 hours
    this._audioCleanupInterval = setInterval(() => {
      try {
        this.audioStorageManager.cleanupExpiredAudio(DEFAULT_RETENTION_DAYS, this.databaseManager);
      } catch (error) {
        debugLogger.error(
          "Periodic audio cleanup failed",
          { error: error.message },
          "audio-storage"
        );
      }
    }, SIX_HOURS_MS);
  }

  _setupTextEditMonitor() {
    if (!this.textEditMonitor) return;

    this._textEditHandler = (data) => {
      if (
        !data ||
        typeof data.originalText !== "string" ||
        typeof data.newFieldValue !== "string"
      ) {
        debugLogger.debug("[AutoLearn] Invalid event payload, skipping");
        return;
      }

      const { originalText, newFieldValue } = data;

      debugLogger.debug("[AutoLearn] text-edited event", {
        originalPreview: originalText.substring(0, 80),
        newValuePreview: newFieldValue.substring(0, 80),
      });

      this._autoLearnLatestData = { originalText, newFieldValue };

      if (this._autoLearnDebounceTimer) {
        clearTimeout(this._autoLearnDebounceTimer);
      }

      this._autoLearnDebounceTimer = setTimeout(() => {
        this._processCorrections();
      }, AUTO_LEARN_DEBOUNCE_MS);
    };

    this.textEditMonitor.on("text-edited", this._textEditHandler);
  }

  _processCorrections() {
    this._autoLearnDebounceTimer = null;
    if (!this._autoLearnLatestData) return;
    if (!this._autoLearnEnabled) {
      debugLogger.debug("[AutoLearn] Disabled, skipping correction processing");
      this._autoLearnLatestData = null;
      return;
    }

    const { originalText, newFieldValue } = this._autoLearnLatestData;
    this._autoLearnLatestData = null;

    try {
      const { extractCorrections } = require("../utils/correctionLearner");
      const currentDict = this._getDictionarySafe();
      const corrections = extractCorrections(originalText, newFieldValue, currentDict);
      debugLogger.debug("[AutoLearn] Corrections result", {
        corrections,
        dictSize: currentDict.length,
      });

      if (corrections.length > 0) {
        const updatedDict = [...currentDict, ...corrections];
        const saveResult = this.databaseManager.setDictionary(updatedDict, "learned");

        if (saveResult?.success === false) {
          debugLogger.debug("[AutoLearn] Failed to save dictionary", { error: saveResult.error });
          return;
        }

        // Broadcast the post-save normalized list, not the raw input (which
        // still has case-variant dupes), so renderers don't flash ghost rows.
        this.broadcastToWindows("dictionary-updated", this.databaseManager.getDictionary());

        // Show the overlay so the toast is visible (it may have been hidden after dictation)
        this.windowManager.showDictationPanel();
        this.broadcastToWindows("corrections-learned", corrections);
        debugLogger.debug("[AutoLearn] Saved corrections", { corrections });
      }
    } catch (error) {
      debugLogger.debug("[AutoLearn] Error processing corrections", { error: error.message });
    }
  }

  _syncStartupEnv(setVars, clearVars = []) {
    let changed = false;
    for (const [key, value] of Object.entries(setVars)) {
      if (process.env[key] !== value) {
        process.env[key] = value;
        changed = true;
      }
    }
    for (const key of clearVars) {
      if (process.env[key]) {
        delete process.env[key];
        changed = true;
      }
    }
    if (changed) {
      debugLogger.debug("Synced startup env vars", {
        set: Object.keys(setVars),
        cleared: clearVars.filter((k) => !process.env[k]),
      });
      this.environmentManager.saveAllKeysToEnvFile().catch(() => {});
    }
  }

  setupHandlers() {
    ipcMain.handle("window-minimize", () => {
      if (this.windowManager.controlPanelWindow) {
        this.windowManager.controlPanelWindow.minimize();
      }
    });

    ipcMain.handle("window-maximize", () => {
      if (this.windowManager.controlPanelWindow) {
        if (this.windowManager.controlPanelWindow.isMaximized()) {
          this.windowManager.controlPanelWindow.unmaximize();
        } else {
          this.windowManager.controlPanelWindow.maximize();
        }
      }
    });

    ipcMain.handle("window-close", () => {
      if (this.windowManager.controlPanelWindow) {
        this.windowManager.controlPanelWindow.close();
      }
    });

    ipcMain.handle("window-is-maximized", () => {
      if (this.windowManager.controlPanelWindow) {
        return this.windowManager.controlPanelWindow.isMaximized();
      }
      return false;
    });

    ipcMain.handle("snap-to-meeting-mode", () => {
      this.windowManager.snapControlPanelToMeetingMode();
    });

    ipcMain.handle("restore-from-meeting-mode", () => {
      this.windowManager.restoreControlPanelFromMeetingMode();
      this.meetingDetectionEngine?.setMeetingModeActive(false);
    });

    ipcMain.handle("hide-window", () => {
      this.windowManager.hideDictationPanel();
    });

    ipcMain.handle("show-dictation-panel", () => {
      this.windowManager.showDictationPanel();
    });

    // The page's first look at whether anybody can see its window; changes
    // arrive as "window-visibility" pushes (windowVisibility.js).
    ipcMain.handle("get-window-visibility", (event) =>
      isWindowSeen(BrowserWindow.fromWebContents(event.sender))
    );

    ipcMain.handle("force-stop-dictation", () => {
      if (this.windowManager?.forceStopMacCompoundPush) {
        this.windowManager.forceStopMacCompoundPush("manual");
      }
      return { success: true };
    });

    // Hiding the oat from the oat itself. It comes back from the tray menu or the
    // dictation hotkey, both of which already exist — so this is a one-way door
    // the user can always reopen, not a setting they have to go hunting for.
    ipcMain.handle("hide-floating-oat", () => {
      this.windowManager.hideDictationPanel();
      return { success: true };
    });

    // The workspace is the only place that knows a conversation is running, and
    // it is the one window a user may never open. Fire-and-forget: a dropped
    // update is corrected by the next one, and nothing should wait on it.
    ipcMain.on("conversation-state", (_event, state) => {
      const next = {
        recording: Boolean(state?.recording),
        startedAt: Number(state?.startedAt) || null,
      };
      this.windowManager?.setConversationState?.(next);
      this.getTrayManager?.()?.setConversationState?.(next);
    });

    // The panel's answer to "finish before quitting": the transcript is written,
    // or there was nothing to write. Main is holding the quit until it arrives.
    ipcMain.on("conversation-finished-for-quit", () => {
      this.windowManager?.conversationFinishedForQuit?.();
    });

    // Stopping from the oat or the tray goes through the same path as the global
    // shortcut, so there is exactly one implementation of "toggle a conversation"
    // and the three entry points cannot drift.
    ipcMain.handle("toggle-conversation-request", () => {
      void this.windowManager?.sendToggleConversation?.();
      return { success: true };
    });

    // Marking from the oat: the same forward, to the window that owns the
    // recording. A mark when nothing is recording is dropped there.
    ipcMain.handle("mark-moment-request", () => {
      this.windowManager?.sendMarkMoment?.();
      return { success: true };
    });

    ipcMain.handle("set-main-window-interactivity", (event, shouldCapture) => {
      this.windowManager.setMainWindowInteractivity(Boolean(shouldCapture));
      return { success: true };
    });

    ipcMain.handle("set-notification-interactivity", (event, interactive) => {
      this.windowManager.setNotificationInteractivity(Boolean(interactive));
      return { success: true };
    });

    // Opens a search URL in its own browser window when we can work out which
    // browser that is, falling back to the desktop's default handler. See
    // browserWindowOpen.mjs for why a window beats a tab here.
    const openSearchUrl = async (url) => {
      if (process.platform === "linux") {
        try {
          const { newWindowCommand } = await import("./browserWindowOpen.mjs");
          const probe = spawnSync("xdg-settings", ["get", "default-web-browser"], {
            encoding: "utf8",
            timeout: 500,
          });
          const entry = probe.status === 0 ? probe.stdout.trim() : "";
          const resolved = newWindowCommand(entry, url);
          if (resolved) {
            const child = spawn(resolved.command, resolved.args, {
              detached: true,
              stdio: "ignore",
            });
            child.unref();
            // The browser makes this request, not Oats, so no hook sees it;
            // shell.openExternal below is counted by networkLedger.js itself.
            getNetworkLedger().recordUrl("browser", url);
            return;
          }
        } catch (error) {
          debugLogger.warn("New-window browser launch failed", { error: error.message }, "search");
        }
      }
      // `activate: false` keeps the browser in the background on macOS so an
      // automatic search never pulls focus out of a live conversation.
      await shell.openExternal(url, { activate: false });
    };

    // The single outbound path for a question search — used by both the automatic
    // open and any manual re-search. Every caller goes through the same host
    // validation, so there is exactly one place the product can reach the network
    // during a conversation.
    ipcMain.handle("conversation-search-open", async (_event, request) => {
      if (!request || typeof request.query !== "string" || !request.query.trim()) {
        return { success: false, error: "Invalid search request" };
      }
      try {
        const { buildSearchUrl, validateSearchUrl } = await import("./conversationAide.mjs");
        const url = buildSearchUrl(request.query, request.searchBaseUrl);
        if (!validateSearchUrl(url, request.searchBaseUrl)) throw new Error("Unsafe search URL");
        // `activate: false` keeps the browser in the background on macOS so an
        // automatic search never pulls focus out of a live conversation. Other
        // platforms ignore the option and will raise the browser window.
        await openSearchUrl(url);
        if (Number.isInteger(request.eventId)) {
          this.databaseManager.updateConversationSuggestionState(request.eventId, "opened");
        }
        return { success: true };
      } catch (error) {
        debugLogger.error("Conversation search failed", { error: error.message });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("conversation-card-dismiss", (_event, suggestionId) => {
      if (!Number.isInteger(suggestionId)) return { success: true };
      try {
        this.databaseManager.updateConversationSuggestionState(suggestionId, "dismissed");
        return { success: true };
      } catch (error) {
        debugLogger.error("Conversation card dismiss failed", { error: error.message });
        return { success: false, error: error.message };
      }
    });
    require("./contextAgentIpc").registerContextAgentIpc(ipcMain);

    ipcMain.handle("resize-main-window", (event, sizeKey) => {
      return this.windowManager.resizeMainWindow(sizeKey);
    });

    for (const k of BYOK_API_KEYS) {
      ipcMain.handle(`get-${k.base}-key`, () => this.environmentManager[k.get]());
      ipcMain.handle(`save-${k.base}-key`, (event, key) => this.environmentManager[k.save](key));
    }

    // Named OpenAI and Anthropic keys (helpers/apiKeys.mjs, environment.js).
    // Every window gets the records, which hold no secret, on every change; a
    // secret goes only to a window that calls the provider itself
    // (ReasoningService.ts, audioManager.js), and to the agent overlay only
    // Dictation's key, which main resolves (keySecretAccess.js).
    const keys = this.environmentManager;
    keys.onApiKeysChanged = (list) => {
      this.broadcastToWindows("api-keys-changed", list);
      // A warm stream opened with a key that changed is closed (I, below).
      this._dropStaleWarmStreams?.();
    };
    const secretReaders = () => [
      this.windowManager?.mainWindow,
      this.windowManager?.controlPanelWindow,
    ];
    // The agent overlay's voice input uses Dictation's key (keySecretAccess.js).
    const dictationReaders = () => [this.windowManager?.agentWindow];
    const refused = () => {
      debugLogger.warn("A window that may not read keys asked for one", {}, "environment");
      return false;
    };
    const mayRead = (event) => mayReadKeySecrets(event, secretReaders()) || refused();
    const mayReadFor = (event, feature, provider) =>
      mayReadFeatureKey(event, feature, provider, secretReaders(), dictationReaders()) || refused();
    ipcMain.handle("api-keys-list", () => keys.listApiKeys());
    ipcMain.handle("api-keys-add", (event, request) => keys.addApiKey(request));
    ipcMain.handle("api-keys-replace", (event, id, request) => keys.replaceApiKey(id, request));
    ipcMain.handle("api-keys-rename", (event, id, name, number) =>
      keys.renameApiKey(id, name, number)
    );
    ipcMain.handle("api-keys-remove", (event, id, features) => keys.removeApiKey(id, features));
    ipcMain.handle("api-keys-set-features", (event, features) => keys.setFeatureApiKeys(features));
    ipcMain.handle("api-keys-set-status", (event, id, status) => keys.setApiKeyStatus(id, status));
    ipcMain.handle("api-key-secret", (event, id) =>
      mayRead(event) ? keys.getApiKeySecret(id) : ""
    );
    // The key a feature's call uses, as main resolves it: a window asks before
    // its own copy of the records has arrived.
    ipcMain.handle("api-key-for-feature", (event, feature, provider) =>
      mayReadFor(event, feature, provider) ? keys.getFeatureKeyRecord(feature, provider) : null
    );

    ipcMain.handle("db-save-transcription", async (event, text, rawText, options) => {
      const result = this.databaseManager.saveTranscription(text, rawText, options);
      if (result?.success && result?.transcription) {
        setImmediate(() => {
          this.broadcastToWindows("transcription-added", result.transcription);
        });
      }
      return result;
    });

    ipcMain.handle("db-get-transcriptions", async (event, limit = 50, options = {}) => {
      return this.databaseManager.getTranscriptions(limit, options);
    });

    ipcMain.handle("db-insert-conversation-event", (_event, input) => {
      return this.databaseManager.insertConversationEvent(input);
    });

    ipcMain.handle("db-update-conversation-suggestion-state", (_event, id, state) => {
      return this.databaseManager.updateConversationSuggestionState(id, state);
    });

    ipcMain.handle("db-update-conversation-event-metadata", (_event, id, patch) => {
      return this.databaseManager.updateConversationEventMetadata(id, patch);
    });

    ipcMain.handle("db-list-conversation-events", (_event, noteId) => {
      return this.databaseManager.listConversationEvents(noteId);
    });

    ipcMain.handle("db-clear-transcriptions", async (event) => {
      this.audioStorageManager.deleteAllAudio();
      const result = this.databaseManager.clearTranscriptions();
      if (result?.success) {
        setImmediate(() => {
          this.broadcastToWindows("transcriptions-cleared", {
            cleared: result.cleared,
          });
        });
      }
      return result;
    });

    ipcMain.handle("db-delete-transcription", async (event, id) => {
      return this.deleteTranscriptionInternal(id);
    });

    // Audio storage handlers
    ipcMain.handle("save-transcription-audio", async (event, id, audioBuffer, metadata) => {
      const transcription = this.databaseManager.getTranscriptionById(id);
      const timestamp = transcription?.timestamp || null;
      const result = this.audioStorageManager.saveAudio(id, Buffer.from(audioBuffer), timestamp);
      if (result.success) {
        this.databaseManager.updateTranscriptionAudio(id, {
          hasAudio: 1,
          audioDurationMs: metadata?.durationMs || null,
          provider: metadata?.provider || null,
          model: metadata?.model || null,
        });
        const updated = this.databaseManager.getTranscriptionById(id);
        if (updated) this.broadcastToWindows("transcription-updated", updated);
      }
      return result;
    });

    ipcMain.handle("configure-obsidian-vault", async (event, config) => {
      require("./obsidianVault").configure(config || {});
      return { success: true };
    });

    ipcMain.handle("choose-obsidian-vault", async () => {
      const { dialog } = require("electron");
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || !result.filePaths?.[0]) return { success: false };
      return { success: true, path: result.filePaths[0] };
    });

    // The team's context for the context check (contextService.js): a folder
    // the renderer's settings name, indexed here on this Mac, plus the
    // conversations in the database. Configured like the vault: the renderer
    // tells main on boot and on every change.
    ipcMain.handle("context-configure", async (event, config) =>
      this._contextService().configure({ folder: config?.folder || null })
    );

    ipcMain.handle("context-status", async () => this._contextService().status());

    ipcMain.handle("context-choose-folder", async () => {
      const { dialog } = require("electron");
      const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
      if (result.canceled || !result.filePaths?.[0]) return { success: false };
      return { success: true, path: result.filePaths[0] };
    });

    ipcMain.handle("context-search", async (event, query) => {
      try {
        const passages = await this._contextService().search({
          question: String(query?.question || ""),
          noteId: Number.isInteger(query?.noteId) ? query.noteId : null,
        });
        return { success: true, passages };
      } catch (error) {
        debugLogger.debug("Context search failed", { error: error.message }, "context");
        return { success: false, passages: [] };
      }
    });

    // Opens a source file in the app that owns it. Only a file inside the
    // context folder: the path comes from the renderer, and the renderer only
    // ever holds paths this service gave it.
    ipcMain.handle("context-open-file", async (event, relPath) => {
      const target = this._contextService().resolveInside(relPath);
      if (!target) return { success: false };
      const error = await shell.openPath(target);
      return { success: !error };
    });

    // The manual counterpart: writes this conversation now rather than on the
    // debounce, so one recorded before the vault was chosen can still be filed.
    ipcMain.handle("export-note-to-vault", async (event, noteId) => {
      const vault = require("./obsidianVault");
      if (!vault.getVaultPath()) return { success: false, error: "No vault folder configured" };
      const built = await this._vaultPayload(noteId, { requireTitle: false });
      if (!built) return { success: false, error: "Note not found" };
      return vault.write(noteId, built.filename, built.markdown);
    });

    ipcMain.handle("get-note-recording-config", async () => {
      return { success: true, providers: REALTIME_PROVIDER_CATALOG };
    });

    ipcMain.handle("get-audio-path", async (event, id) => {
      return this.audioStorageManager.getAudioPath(id);
    });

    ipcMain.handle("show-audio-in-folder", async (event, id) => {
      const filePath = this.audioStorageManager.getAudioPath(id);
      if (!filePath) return { success: false };
      shell.showItemInFolder(filePath);
      return { success: true };
    });

    ipcMain.handle("get-audio-buffer", async (event, id) => {
      const buffer = this.audioStorageManager.getAudioBuffer(id);
      return buffer ? buffer.buffer : null;
    });

    ipcMain.handle("delete-transcription-audio", async (event, id) => {
      const result = this.audioStorageManager.deleteAudio(id);
      if (result.success) {
        this.databaseManager.updateTranscriptionAudio(id, {
          hasAudio: 0,
          audioDurationMs: null,
          provider: null,
          model: null,
        });
      }
      return result;
    });

    ipcMain.handle("get-audio-storage-usage", async () => {
      return this.audioStorageManager.getStorageUsage();
    });

    ipcMain.handle("delete-all-audio", async () => {
      const result = this.audioStorageManager.deleteAllAudio();
      try {
        const rows = this.databaseManager.db
          .prepare("SELECT id FROM transcriptions WHERE has_audio = 1")
          .all();
        if (rows.length > 0) {
          this.databaseManager.clearAudioFlags(rows.map((r) => r.id));
        }
      } catch (error) {
        debugLogger.error(
          "Failed to clear audio flags after delete-all",
          { error: error.message },
          "audio-storage"
        );
      }
      return result;
    });

    ipcMain.handle("get-transcription-by-id", async (event, id) => {
      return this.databaseManager.getTranscriptionById(id);
    });

    // Dictionary handlers
    ipcMain.on("auto-learn-changed", (_event, enabled) => {
      // Both renderer windows re-sync this on mount — ignore same-value updates (#1080).
      const { changed, enabled: next } = applyAutoLearnSetting(this._autoLearnEnabled, enabled);
      if (!changed) return;
      this._autoLearnEnabled = next;
      if (!this._autoLearnEnabled) {
        if (this._autoLearnDebounceTimer) {
          clearTimeout(this._autoLearnDebounceTimer);
          this._autoLearnDebounceTimer = null;
        }
        this._autoLearnLatestData = null;
      }
      debugLogger.debug("[AutoLearn] Setting changed", { enabled: this._autoLearnEnabled });
    });

    ipcMain.handle("db-get-dictionary", async () => {
      return this.databaseManager.getDictionary();
    });

    ipcMain.handle("db-set-dictionary", async (event, words) => {
      if (!Array.isArray(words)) {
        throw new Error("words must be an array");
      }
      return this.databaseManager.setDictionary(words);
    });

    ipcMain.handle("db-broadcast-dictionary-updated", async () => {
      // Emit the normalized list straight from SQLite so renderers see the
      // post-dedupe truth, never a caller-supplied payload.
      const words = this.databaseManager.getDictionary();
      this.broadcastToWindows("dictionary-updated", words);
      return { success: true };
    });

    ipcMain.handle("db-get-snippets", async () => {
      return this.databaseManager.getSnippets();
    });

    ipcMain.handle("db-set-snippets", async (_event, snippets) => {
      if (!Array.isArray(snippets)) {
        throw new Error("snippets must be an array");
      }
      return this.databaseManager.setSnippets(snippets);
    });

    ipcMain.handle("db-broadcast-snippets-updated", async () => {
      const snippets = this.databaseManager.getSnippets();
      this.broadcastToWindows("snippets-updated", snippets);
      return { success: true };
    });

    ipcMain.handle("undo-learned-corrections", async (_event, words) => {
      try {
        if (!Array.isArray(words) || words.length === 0) {
          return { success: false };
        }
        const validWords = words.filter((w) => typeof w === "string" && w.trim().length > 0);
        if (validWords.length === 0) {
          return { success: false };
        }
        const currentDict = this._getDictionarySafe();
        const removeSet = new Set(validWords.map((w) => w.toLowerCase()));
        const updatedDict = currentDict.filter((w) => !removeSet.has(w.toLowerCase()));
        const saveResult = this.databaseManager.setDictionary(updatedDict);
        if (saveResult?.success === false) {
          debugLogger.debug("[AutoLearn] Undo failed to save dictionary", {
            error: saveResult.error,
          });
          return { success: false };
        }
        this.broadcastToWindows("dictionary-updated", this.databaseManager.getDictionary());
        debugLogger.debug("[AutoLearn] Undo: removed words", { words: validWords });
        return { success: true };
      } catch (err) {
        debugLogger.debug("[AutoLearn] Undo failed", { error: err.message });
        return { success: false };
      }
    });

    ipcMain.handle(
      "db-save-note",
      async (event, title, content, noteType, sourceFile, audioDuration, folderId) => {
        const result = this.databaseManager.saveNote(
          title,
          content,
          noteType,
          sourceFile,
          audioDuration,
          folderId
        );
        if (result?.success && result?.note) this._announceNoteAdded(result.note);
        return result;
      }
    );

    // The bundled example conversation (helpers/exampleConversation.mjs), from
    // Home or the empty Conversations page. A new copy is announced as a saved
    // note is; while a copy is there, that copy is the answer and nothing is
    // added.
    ipcMain.handle("db-insert-example-conversation", async () => {
      try {
        const { insertExampleConversation } = await import("./exampleConversation.mjs");
        const fixture = require("./sampleConversations/launch-readiness-review.json");
        const example = insertExampleConversation(this.databaseManager, fixture, {
          now: Date.now(),
          announce: (note) => this._announceNoteAdded(note),
        });
        return { success: true, ...example };
      } catch (error) {
        debugLogger.error("Example conversation failed", { error: error.message }, "notes");
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("db-get-note", async (event, id) => {
      return this.databaseManager.getNote(id);
    });

    ipcMain.handle("db-get-notes", async (event, noteType, limit, folderId) => {
      return this.databaseManager.getNotes(noteType, limit, folderId);
    });

    // Mutations resolve only after their transaction commits. A rejected write
    // never announces a change; no-op/repeated actions may safely invalidate.
    const libraryMethods = [
      ["db-list-library-conversations", "listLibraryConversations", false],
      ["db-get-working-sets", "getWorkingSets", false],
      ["db-create-working-set", "createWorkingSet", true],
      ["db-rename-working-set", "renameWorkingSet", true],
      ["db-delete-working-set", "deleteWorkingSet", true],
      ["db-get-working-set", "getWorkingSet", false],
      ["db-add-working-set-passage", "addWorkingSetPassage", true],
      ["db-update-working-set-passage", "updateWorkingSetPassage", true],
      ["db-remove-working-set-passage", "removeWorkingSetPassage", true],
      ["db-list-saved-library-views", "listSavedViews", false],
      ["db-save-library-view", "saveLibraryView", true],
      ["db-delete-library-view", "deleteLibraryView", true],
    ];
    for (const [channel, method, changes] of libraryMethods) {
      ipcMain.handle(channel, async (_event, ...args) => {
        const result = await this.databaseManager[method](...args);
        if (changes) this.broadcastToWindows("conversation-library-changed");
        return result;
      });
    }

    ipcMain.handle("db-update-note", async (event, id, updates) => {
      const result = this.databaseManager.updateNote(id, updates);
      if (result?.success && result?.note) {
        setImmediate(() => this.broadcastToWindows("note-updated", result.note));
        this._asyncVectorUpsert(result.note);
        this._asyncMirrorWrite(result.note);
        this._asyncVaultWrite(result.note);
        if (updates.participants) this._tryAutoLabelOneOnOne(id);
      }
      return result;
    });

    ipcMain.handle("db-delete-note", async (event, id) => {
      return this.deleteNoteInternal(id);
    });

    ipcMain.handle("db-search-notes", async (event, query, limit) => {
      return this.databaseManager.searchNotes(query, limit);
    });

    // Literal recall over the conversations the renderer does not hold — it
    // keeps the newest hundred in memory, and nothing older was findable.
    ipcMain.handle("db-recall-notes", async (event, query, options) => {
      const sender = event.sender.id;
      const ticket = ++this._recallTicket;
      this._recallLatest.set(sender, ticket);
      try {
        return await this.databaseManager.recallNotes(query, {
          excludeIds: options?.excludeIds,
          limit: options?.limit,
          shouldStop: () => this._recallLatest.get(sender) !== ticket,
        });
      } finally {
        if (this._recallLatest.get(sender) === ticket) this._recallLatest.delete(sender);
      }
    });

    ipcMain.handle("db-semantic-search-notes", async (event, query, limit = 5) => {
      const vectorIndex = require("./vectorIndex");
      if (!vectorIndex.isReady()) {
        return this.databaseManager.searchNotes(query, limit);
      }

      try {
        const [ftsResults, vectorResults] = await Promise.all([
          this.databaseManager.searchNotes(query, limit * 2),
          vectorIndex.search(query, limit * 2),
        ]);

        // Filter low-confidence semantic matches before RRF
        const filteredVectorResults = vectorResults.filter(({ score }) => score > 0.3);

        // Reciprocal Rank Fusion (K=60, matching cloud implementation)
        const scores = new Map();
        ftsResults.forEach((note, i) => {
          scores.set(note.id, (scores.get(note.id) || 0) + 1 / (60 + i));
        });
        filteredVectorResults.forEach(({ noteId }, i) => {
          scores.set(noteId, (scores.get(noteId) || 0) + 1 / (60 + i));
        });

        const rankedIds = [...scores.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, limit)
          .map(([id]) => id);

        const noteMap = new Map();
        ftsResults.forEach((n) => noteMap.set(n.id, n));
        for (const id of rankedIds) {
          if (!noteMap.has(id)) {
            const note = this.databaseManager.getNote(id);
            if (note) noteMap.set(id, note);
          }
        }

        return rankedIds.map((id) => noteMap.get(id)).filter(Boolean);
      } catch (error) {
        debugLogger.error("Semantic search failed, falling back to FTS5", { error: error.message });
        return this.databaseManager.searchNotes(query, limit);
      }
    });

    // Sentence vectors for the topic tracker's names (conversationTopics.mjs,
    // `addVectors`): the turns of a recording and the phrases that could name
    // its topics, embedded by the bundled all-MiniLM-L6-v2 in the ONNX worker.
    // Local only. No model on disk answers `success: false`, and the names
    // stay as the tracker made them.
    ipcMain.handle("embed-texts", async (_event, texts) => {
      const list = (Array.isArray(texts) ? texts : [])
        .filter((text) => typeof text === "string")
        .slice(0, 64)
        .map((text) => text.slice(0, 2000));
      if (!list.length) return { success: true, vectors: [] };
      const localEmbeddings = require("./localEmbeddings");
      if (!localEmbeddings.isAvailable()) {
        return { success: false, error: "Embedding model not available" };
      }
      try {
        const vectors = await localEmbeddings.embedTexts(list);
        return { success: true, vectors: vectors.map((vector) => Array.from(vector)) };
      } catch (error) {
        debugLogger.debug("embed-texts failed", { error: error.message }, "topics");
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("db-semantic-reindex-all", async () => {
      const vectorIndex = require("./vectorIndex");
      if (!vectorIndex.isReady()) return { success: false, error: "Vector index not ready" };

      const notes = this.databaseManager.getNotes(null, 100000);
      let done = 0;
      await vectorIndex.reindexAll(notes, (completed, total) => {
        done = completed;
        this.broadcastToWindows("semantic-reindex-progress", { done: completed, total });
      });
      return { success: true, indexed: done };
    });

    ipcMain.handle("db-get-folders", async () => {
      return this.databaseManager.getFolders();
    });

    ipcMain.handle("db-create-folder", async (event, name) => {
      const result = this.databaseManager.createFolder(name);
      if (result?.success && result?.folder) {
        setImmediate(() => {
          this.broadcastToWindows("folder-created", result.folder);
          if (this._noteFilesEnabled) {
            const markdownMirror = require("./markdownMirror");
            markdownMirror.ensureFolder(result.folder.name);
          }
        });
      }
      return result;
    });

    ipcMain.handle("db-delete-folder", async (event, id) => {
      const folderName = this._noteFilesEnabled ? this._getFolderName(id) : null;
      const result = this.databaseManager.deleteFolder(id);
      if (result?.success) {
        for (const noteId of result.noteIds ?? []) {
          this._asyncVectorDelete(noteId);
        }
        setImmediate(() => {
          this.broadcastToWindows("folder-deleted", { id });
          if (this._noteFilesEnabled && folderName) {
            const markdownMirror = require("./markdownMirror");
            markdownMirror.deleteFolder(folderName);
          }
        });
      }
      return result;
    });

    ipcMain.handle("db-rename-folder", async (event, id, name) => {
      const oldName = this._noteFilesEnabled ? this._getFolderName(id) : null;
      const result = this.databaseManager.renameFolder(id, name);
      if (result?.success && result?.folder) {
        setImmediate(() => {
          this.broadcastToWindows("folder-renamed", result.folder);
          if (this._noteFilesEnabled && oldName) {
            const markdownMirror = require("./markdownMirror");
            markdownMirror.renameFolder(oldName, name);
          }
        });
      }
      return result;
    });

    ipcMain.handle("db-get-folder-note-counts", async () => {
      return this.databaseManager.getFolderNoteCounts();
    });

    // Conversation groups (database.js). Every change to the groups is
    // broadcast whole as `conversation-groups-changed`, with the notes whose
    // group changed with it; moving one conversation is a `note-updated`.
    ipcMain.handle("db-get-conversation-groups", async () => {
      return this.databaseManager.getConversationGroups();
    });

    ipcMain.handle("db-create-conversation-group", async (event, name) => {
      const result = this.databaseManager.createConversationGroup(name, {
        seedNames: this._conversationGroupSeedNames(),
      });
      if (result?.success) this._announceConversationGroups();
      return result;
    });

    ipcMain.handle("db-rename-conversation-group", async (event, id, name) => {
      const result = this.databaseManager.renameConversationGroup(id, name, {
        seedNames: this._conversationGroupSeedNames(),
      });
      if (result?.success && result.changed) this._announceConversationGroups();
      return result;
    });

    ipcMain.handle("db-delete-conversation-group", async (event, id) => {
      const result = this.databaseManager.deleteConversationGroup(id);
      if (result?.success) this._announceConversationGroups(result.notes);
      return result;
    });

    ipcMain.handle("db-reorder-conversation-groups", async (event, ids) => {
      const result = this.databaseManager.reorderConversationGroups(ids);
      if (result?.success) this._announceConversationGroups();
      return result;
    });

    // A person's choice: from then on the writing model leaves it alone.
    ipcMain.handle("db-set-conversation-group", async (event, noteId, groupId) => {
      const result = this.databaseManager.setConversationGroup(noteId, groupId ?? null);
      if (result?.success && result.note) {
        setImmediate(() => this.broadcastToWindows("note-updated", result.note));
      }
      return result;
    });

    // The writing model's choice (stores/conversationGroupSortStore.ts). The
    // model ran in the renderer, through the summary's own route; this only
    // writes what it chose, and never over a person's choice.
    ipcMain.handle("db-set-conversation-group-from-model", async (event, noteId, groupId) => {
      const result = this.databaseManager.setConversationGroupFromModel(noteId, groupId ?? null);
      if (result?.success && result.note) {
        setImmediate(() => this.broadcastToWindows("note-updated", result.note));
      }
      return result;
    });

    ipcMain.handle("db-list-unsorted-conversations", async () => {
      return this.databaseManager.listUnsortedConversations();
    });

    ipcMain.handle("db-get-actions", async () => {
      return this.databaseManager.getActions();
    });

    ipcMain.handle("db-get-action", async (event, id) => {
      return this.databaseManager.getAction(id);
    });

    ipcMain.handle("db-create-action", async (event, name, description, prompt, icon) => {
      const result = this.databaseManager.createAction(name, description, prompt, icon);
      if (result?.success && result?.action) {
        setImmediate(() => {
          this.broadcastToWindows("action-created", result.action);
        });
      }
      return result;
    });

    ipcMain.handle("db-update-action", async (event, id, updates) => {
      const result = this.databaseManager.updateAction(id, updates);
      if (result?.success && result?.action) {
        setImmediate(() => {
          this.broadcastToWindows("action-updated", result.action);
        });
      }
      return result;
    });

    ipcMain.handle("db-delete-action", async (event, id) => {
      const result = this.databaseManager.deleteAction(id);
      if (result?.success) {
        setImmediate(() => {
          this.broadcastToWindows("action-deleted", { id });
        });
      }
      return result;
    });

    // Agent conversation handlers
    ipcMain.handle("db-create-agent-conversation", async (event, title, noteId) => {
      return this.databaseManager.createAgentConversation(title, noteId);
    });

    ipcMain.handle("db-get-conversations-for-note", async (event, noteId, limit) => {
      return this.databaseManager.getConversationsForNote(noteId, limit);
    });

    ipcMain.handle("db-get-agent-conversations", async (event, limit) => {
      return this.databaseManager.getAgentConversations(limit);
    });

    ipcMain.handle("db-get-agent-conversation", async (event, id) => {
      return this.databaseManager.getAgentConversation(id);
    });

    ipcMain.handle("db-delete-agent-conversation", async (event, id) => {
      const result = this.databaseManager.deleteAgentConversation(id);
      if (this.vectorIndex?.isReady?.()) {
        this.vectorIndex.deleteConversationChunks(id).catch(() => {});
      }
      return result;
    });

    ipcMain.handle("db-update-agent-conversation-title", async (event, id, title) => {
      return this.databaseManager.updateAgentConversationTitle(id, title);
    });

    ipcMain.handle(
      "db-add-agent-message",
      async (event, conversationId, role, content, metadata) => {
        const result = this.databaseManager.addAgentMessage(
          conversationId,
          role,
          content,
          metadata
        );
        if (this.vectorIndex?.isReady?.()) {
          const conv = this.databaseManager.getAgentConversation(conversationId);
          if (conv && conv.messages?.length % 3 === 0) {
            this.vectorIndex
              .upsertConversationChunks(conversationId, conv.title, conv.messages)
              .catch(() => {});
          }
        }
        return result;
      }
    );

    ipcMain.handle("db-get-agent-messages", async (event, conversationId) => {
      return this.databaseManager.getAgentMessages(conversationId);
    });

    ipcMain.handle(
      "db-get-agent-conversations-with-preview",
      async (event, limit, offset, includeArchived) => {
        return this.databaseManager.getAgentConversationsWithPreview(
          limit,
          offset,
          includeArchived
        );
      }
    );

    ipcMain.handle("db-search-agent-conversations", async (event, query, limit) => {
      return this.databaseManager.searchAgentConversations(query, limit);
    });

    ipcMain.handle("db-archive-agent-conversation", async (event, id) => {
      return this.databaseManager.archiveAgentConversation(id);
    });

    ipcMain.handle("db-unarchive-agent-conversation", async (event, id) => {
      return this.databaseManager.unarchiveAgentConversation(id);
    });

    ipcMain.handle("db-semantic-search-conversations", async (event, query, limit) => {
      if (this.vectorIndex?.isReady?.()) {
        try {
          const vectorResults = await this.vectorIndex.searchConversations(query, limit);
          if (vectorResults?.length > 0) {
            const ids = vectorResults.map((r) => r.conversationId);
            const previews = ids
              .map((id) => this.databaseManager.getAgentConversation(id))
              .filter(Boolean)
              .map((c) => ({
                ...c,
                message_count: c.messages?.length ?? 0,
                last_message: c.messages?.[c.messages.length - 1]?.content,
              }));
            if (previews.length > 0) return previews;
          }
        } catch {
          // fall through to keyword search
        }
      }
      return this.databaseManager.searchAgentConversations(query, limit);
    });

    ipcMain.handle("export-note", async (event, noteId, format) => {
      try {
        const note = this.databaseManager.getNote(noteId);
        if (!note) return { success: false, error: "Note not found" };

        const { dialog } = require("electron");
        const fs = require("fs");
        const ext = format === "txt" ? "txt" : "md";
        const safeName = (note.title || "Untitled").replace(/[/\\?%*:|"<>]/g, "-");

        const result = await dialog.showSaveDialog({
          defaultPath: `${safeName}.${ext}`,
          filters: [
            { name: "Markdown", extensions: ["md"] },
            { name: "Text", extensions: ["txt"] },
          ],
        });

        if (result.canceled || !result.filePath) return { success: false };

        let exportContent;
        if (format === "txt") {
          exportContent = (note.content || "")
            .replace(/#{1,6}\s+/g, "")
            .replace(/[*_~`]+/g, "")
            .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
            .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
            .replace(/^>\s+/gm, "")
            .trim();
        } else {
          // What the summary tab shows, in its order: the title, the moments
          // the reader marked, what was left open, then the summary — so the
          // certain parts of the record leave with the inferred one. Copy on
          // that tab builds the same text through the same function.
          const { readingExport } = await import("./obsidianNote.mjs");
          let events = [];
          try {
            events = this.databaseManager.listConversationEvents(note.id) || [];
          } catch {
            events = [];
          }
          exportContent = readingExport({ note, events, t: (key) => i18nMain.t(key) });
        }

        fs.writeFileSync(result.filePath, exportContent, "utf-8");
        return { success: true };
      } catch (error) {
        debugLogger.error("Error exporting note", { error: error.message }, "notes");
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("export-transcript", async (event, noteId, format) => {
      try {
        const note = this.databaseManager.getNote(noteId);
        if (!note) return { success: false, error: "Note not found" };

        const segments = JSON.parse(note.transcript || "[]");
        if (!segments.length) return { success: false, error: "No transcript available" };

        const { dialog } = require("electron");
        const fs = require("fs");
        const { formatTranscript, saveFormat } = require("./transcriptFormatter");
        // One format in the panel: the one that is written (see `saveFormat`).
        const { ext, filters } = saveFormat(format);
        const safeName = (note.title || "Untitled").replace(/[/\\?%*:|"<>]/g, "-");

        const result = await dialog.showSaveDialog({
          defaultPath: `${safeName}.${ext}`,
          filters,
        });

        if (result.canceled || !result.filePath) return { success: false };

        fs.writeFileSync(result.filePath, formatTranscript(ext, note, segments), "utf-8");
        return { success: true };
      } catch (error) {
        debugLogger.error("Error exporting transcript", { error: error.message }, "notes");
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("export-dictionary", async (event, words) => {
      try {
        const { dialog } = require("electron");
        const fs = require("fs");

        const result = await dialog.showSaveDialog({
          defaultPath: "dictionary.txt",
          filters: [{ name: "Text", extensions: ["txt"] }],
        });

        if (result.canceled || !result.filePath) return { success: false };

        fs.writeFileSync(result.filePath, words.join("\n"), "utf-8");
        return { success: true };
      } catch (error) {
        debugLogger.error("Error exporting dictionary", { error: error.message }, "dictionary");
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("select-audio-file", async (event, options = {}) => {
      const { dialog } = require("electron");
      const properties = ["openFile"];
      if (options.multiple === true) properties.push("multiSelections");
      const result = await dialog.showOpenDialog({
        properties,
        filters: [
          {
            name: "Audio Files",
            extensions: ["mp3", "wav", "m4a", "webm", "ogg", "oga", "flac", "aac", "opus"],
          },
        ],
      });
      if (result.canceled || !result.filePaths.length) {
        return { canceled: true };
      }
      result.filePaths.forEach(approveAudioPath);
      if (options.multiple === true) {
        return { canceled: false, filePaths: result.filePaths };
      }
      return { canceled: false, filePath: result.filePaths[0] };
    });

    // Fired by the preload's getPathForFile for real drag-dropped files; a
    // renderer-constructed File yields "" there, so this can't be forged.
    ipcMain.on("approve-audio-path", (_event, filePath) => {
      approveAudioPath(filePath);
    });

    ipcMain.handle("get-file-size", async (_event, filePath) => {
      const fs = require("fs");
      try {
        if (typeof filePath !== "string") return 0;
        const real = resolveAllowedAudioPath(filePath);
        if (!real) return 0;
        const stats = fs.statSync(real);
        return stats.size;
      } catch {
        return 0;
      }
    });

    ipcMain.handle("delete-temp-file", async (event, filePath) => {
      try {
        if (typeof filePath !== "string") {
          return { success: false, error: "Invalid file path" };
        }
        const { getSafeTempDir } = require("./safeTempDir");
        const resolved = path.resolve(filePath);
        const basename = path.basename(resolved);
        if (!basename.startsWith("ow-url-") && !basename.startsWith("ow-diarize-")) {
          return { success: false, error: "Not an Oats temp file" };
        }
        const real = fs.realpathSync(resolved);
        let tempDir = getSafeTempDir();
        try {
          tempDir = fs.realpathSync(tempDir);
        } catch {}
        const rel = path.relative(tempDir, real);
        if (rel.startsWith("..") || path.isAbsolute(rel)) {
          return { success: false, error: "Not an Oats temp file" };
        }
        fs.unlinkSync(real);
        return { success: true };
      } catch (error) {
        debugLogger.warn("Failed to delete temp file", { error: error.message });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("transcribe-audio-file", async (event, filePath, options = {}) => {
      const fs = require("fs");
      try {
        if (typeof filePath !== "string") {
          return { success: false, error: "Invalid file path" };
        }
        const real = resolveAllowedAudioPath(filePath);
        if (!real) return { success: false, error: "File path not allowed" };
        const audioBuffer = fs.readFileSync(real);
        if (options.provider === "nvidia") {
          const result = await this.parakeetManager.transcribeLocalParakeet(audioBuffer, options);
          return result;
        }
        const vadOptions = this._resolveWhisperVadOptions("noteRecording");
        const result = await this.whisperManager.transcribeLocalWhisper(audioBuffer, {
          ...options,
          ...vadOptions,
        });
        return result;
      } catch (error) {
        debugLogger.error("Audio file transcription error", { error: error.message });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("paste-text", async (event, text, options) => {
      const mainWindow = this.windowManager?.mainWindow;
      const targetPid = this.textEditMonitor?.lastTargetPid || null;

      // Activating the target by PID is more reliable than hide()'s implicit
      // focus hand-off for Chromium apps like Claude desktop and Brave (#668).
      let activated = false;
      if (process.platform === "darwin" && this.textEditMonitor) {
        activated = await this.textEditMonitor.activateTargetPid();
      }

      if (!activated && mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) {
        if (process.platform === "darwin") {
          mainWindow.hide();
          await new Promise((resolve) => setTimeout(resolve, 120));
          mainWindow.showInactive();
        } else {
          mainWindow.blur();
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
      }

      // Smart spacing (#856): append a trailing space so the next paste's leading
      // space self-corrects the gap. macOS prepend-mode (getPrecedingChar) is
      // intentionally skipped here — its Accessibility read costs hundreds of ms,
      // too slow for the paste hot path.
      const textToPaste = applySmartSpacing({ text, mode: "append" });

      const result = await this.clipboardManager.pasteText(textToPaste, {
        ...options,
        webContents: event.sender,
      });
      debugLogger.debug("[AutoLearn] Paste completed", {
        autoLearnEnabled: this._autoLearnEnabled,
        hasMonitor: !!this.textEditMonitor,
        targetPid,
      });
      if (this.textEditMonitor && this._autoLearnEnabled) {
        setTimeout(() => {
          try {
            debugLogger.debug("[AutoLearn] Starting monitoring", {
              textPreview: text.substring(0, 80),
            });
            this.textEditMonitor.startMonitoring(text, 30000, { targetPid });
          } catch (err) {
            debugLogger.debug("[AutoLearn] Failed to start monitoring", { error: err.message });
          }
        }, 500);
      }
      return result;
    });

    ipcMain.handle("check-accessibility-permission", async (_event, silent = false) => {
      return this.clipboardManager.checkAccessibilityPermissions(silent);
    });

    // Passes `true` to isTrustedAccessibilityClient to trigger the macOS system prompt
    ipcMain.handle("prompt-accessibility-permission", async () => {
      if (process.platform !== "darwin") return true;
      return systemPreferences.isTrustedAccessibilityClient(true);
    });

    ipcMain.handle("read-clipboard", async (event) => {
      return this.clipboardManager.readClipboard();
    });

    ipcMain.handle("write-clipboard", async (event, text) => {
      return this.clipboardManager.writeClipboard(text, event.sender);
    });

    ipcMain.handle("check-paste-tools", async () => {
      return this.clipboardManager.checkPasteTools();
    });

    ipcMain.handle("transcribe-local-whisper", async (event, audioBlob, options = {}) => {
      debugLogger.log("transcribe-local-whisper called", {
        audioBlobType: typeof audioBlob,
        audioBlobSize: audioBlob?.byteLength || audioBlob?.length || 0,
        options,
      });

      try {
        const vadOptions = this._resolveWhisperVadOptions("dictation");
        const result = await this.whisperManager.transcribeLocalWhisper(audioBlob, {
          ...options,
          ...vadOptions,
        });

        debugLogger.log("Whisper result", {
          success: result.success,
          hasText: !!result.text,
          message: result.message,
          error: result.error,
        });

        // Check if no audio was detected and send appropriate event
        if (!result.success && result.message === "No audio detected") {
          debugLogger.log("Sending no-audio-detected event to renderer");
          event.sender.send("no-audio-detected");
        }

        return result;
      } catch (error) {
        debugLogger.error("Local Whisper transcription error", error);
        const errorMessage = error.message || "Unknown error";

        // Return specific error types for better user feedback
        if (errorMessage.includes("FFmpeg not found")) {
          return {
            success: false,
            error: "ffmpeg_not_found",
            message: "FFmpeg is missing. Please reinstall the app or install FFmpeg manually.",
          };
        }
        if (
          errorMessage.includes("FFmpeg conversion failed") ||
          errorMessage.includes("FFmpeg process error")
        ) {
          return {
            success: false,
            error: "ffmpeg_error",
            message: "Audio conversion failed. The recording may be corrupted.",
          };
        }
        if (
          errorMessage.includes("whisper.cpp not found") ||
          errorMessage.includes("whisper-cpp")
        ) {
          return {
            success: false,
            error: "whisper_not_found",
            message: "Whisper binary is missing. Please reinstall the app.",
          };
        }
        if (
          errorMessage.includes("Audio buffer is empty") ||
          errorMessage.includes("Audio data too small")
        ) {
          return {
            success: false,
            error: "no_audio_data",
            message: "No audio detected",
          };
        }
        if (errorMessage.includes("model") && errorMessage.includes("not downloaded")) {
          return {
            success: false,
            error: "model_not_found",
            message: errorMessage,
          };
        }

        throw error;
      }
    });

    ipcMain.handle("check-whisper-installation", async (event) => {
      return this.whisperManager.checkWhisperInstallation();
    });

    ipcMain.handle("get-audio-diagnostics", async () => {
      return this.whisperManager.getDiagnostics();
    });

    ipcMain.handle("download-whisper-model", async (event, modelName) => {
      try {
        const result = await this.whisperManager.downloadWhisperModel(modelName, (progressData) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("whisper-download-progress", progressData);
          }
        });
        if (result?.success) this.deviceTier.modelDownloaded(modelName);
        return result;
      } catch (error) {
        if (!event.sender.isDestroyed()) {
          event.sender.send("whisper-download-progress", {
            type: "error",
            model: modelName,
            error: error.message,
            code: error.code || "DOWNLOAD_FAILED",
          });
        }
        return {
          success: false,
          error: error.message,
          code: error.code || "DOWNLOAD_FAILED",
        };
      }
    });

    ipcMain.handle("check-model-status", async (event, modelName) => {
      return this.whisperManager.checkModelStatus(modelName);
    });

    ipcMain.handle("list-whisper-models", async (event) => {
      return this.whisperManager.listWhisperModels();
    });

    ipcMain.handle("delete-whisper-model", async (event, modelName) => {
      const result = await this.whisperManager.deleteWhisperModel(modelName);
      if (result?.deleted) this.deviceTier.modelDeleted(modelName);
      return result;
    });

    // This Mac's tier and turbo's download (deviceTier.js, speechTier.mjs).
    // Pulled once by each window, then pushed as `device-tier`.
    ipcMain.handle("get-device-tier", () => this.captureAwareTier(this.deviceTier.snapshot()));
    const observedCaptures = new WeakSet();
    ipcMain.on("dictation-capture-state", ({ sender }, active) => {
      const clear = () => {
        if (this.dictationCaptures.delete(sender)) this.deviceTier.publish();
      };
      if (active !== true) {
        clear();
        return;
      }
      if (!observedCaptures.has(sender)) {
        observedCaptures.add(sender);
        sender.once("destroyed", clear);
        sender.on("render-process-gone", clear);
        sender.on("did-start-navigation", (_event, _url, sameDocument, mainFrame) => {
          if (mainFrame && !sameDocument) clear();
        });
      }
      if (this.dictationCaptures.has(sender)) return;
      this.dictationCaptures.add(sender);
      this.deviceTier.publish();
    });

    // A setup choice resets old declines. The workspace still starts downloads.
    ipcMain.handle("local-setup-prepare", (_event, options = {}) =>
      this.deviceTier.prepareLocalSetup({
        language: typeof options?.language === "string" ? options.language : "en",
        speech: options?.speech === true,
        writing: options?.writing === true,
      })
    );

    // The renderer asks after setup, while the speech setting follows the
    // default; main checks the rule again before it fetches anything.
    ipcMain.handle("speech-upgrade-start", (_event, options = {}) =>
      this.deviceTier.startUpgrade({
        language: typeof options?.language === "string" ? options.language : "en",
        force: options?.force === true,
      })
    );

    // `decline: false` when speech left this Mac: the download stops, and
    // nothing is remembered as a no.
    ipcMain.handle("speech-upgrade-cancel", (_event, options = {}) =>
      this.deviceTier.cancelUpgrade({ decline: options?.decline !== false })
    );

    // The writing model on this Mac (writingTier.mjs, writingModelFetch.js).
    // The renderer asks after setup, or when setup chose "On this Mac", while
    // the writing setting follows the default; main checks again here.
    ipcMain.handle("writing-model-start", (_event, options = {}) => {
      this.deviceTier.writing.start({
        modelId: typeof options?.modelId === "string" ? options.modelId : "",
        force: options?.force === true,
      });
      return this.deviceTier.snapshot();
    });

    // `decline: false` when the person moved to another model or to the
    // providers: the download stops, and nothing is remembered as a no.
    ipcMain.handle("writing-model-cancel", (_event, options = {}) => {
      this.deviceTier.writing.cancel({
        decline: options?.decline !== false,
        keep: typeof options?.keep === "string" ? options.keep : null,
      });
      return this.deviceTier.snapshot();
    });

    // The person chose a writing model in Settings: after a deleted model,
    // Oats may fetch the default by itself again.
    ipcMain.handle("writing-model-chosen", () => {
      this.deviceTier.writing.chosen();
      return this.deviceTier.snapshot();
    });

    ipcMain.handle("delete-all-whisper-models", async () => {
      // Removing every model removes turbo too, and that is a no to it as well:
      // otherwise the workspace would fetch its 574 MB again at once.
      const hadTurbo = this.deviceTier.turboInstalled();
      const result = await this.whisperManager.deleteAllWhisperModels();
      if (result?.success && hadTurbo) this.deviceTier.modelDeleted("turbo-q5");
      return result;
    });

    ipcMain.handle("cancel-whisper-download", async (event) => {
      return this.whisperManager.cancelDownload();
    });

    ipcMain.handle("whisper-server-start", async (event, modelName) => {
      const useCuda =
        process.env.WHISPER_CUDA_ENABLED === "true" && this.whisperCudaManager?.isDownloaded();
      const useVulkan =
        !useCuda &&
        process.env.WHISPER_VULKAN_ENABLED === "true" &&
        this.whisperVulkanManager?.isDownloaded();
      return this.whisperManager.startServer(modelName, { useCuda, useVulkan });
    });

    ipcMain.handle("whisper-server-stop", async () => {
      return this.whisperManager.stopServer();
    });

    ipcMain.handle("whisper-server-status", async () => {
      return this.whisperManager.getServerStatus();
    });

    // Pulled once by the sidebar's footer on mount; changes are pushed as
    // `on-device-status`.
    ipcMain.handle("get-on-device-status", () => this._onDeviceStatus.snapshot());

    ipcMain.handle("detect-gpu", async () => {
      const { detectNvidiaGpu } = require("../utils/gpuDetection");
      return detectNvidiaGpu();
    });

    ipcMain.handle("list-gpus", async () => {
      const { listNvidiaGpus } = require("../utils/gpuDetection");
      return listNvidiaGpus();
    });

    ipcMain.handle("set-gpu-device-index", async (_event, purpose, uuid) => {
      if (purpose !== "transcription" && purpose !== "intelligence") {
        return { success: false };
      }
      // Empty string clears the pinned GPU; otherwise require an nvidia-smi UUID. See #531.
      if (typeof uuid !== "string" || (uuid !== "" && !uuid.startsWith("GPU-"))) {
        return { success: false };
      }
      const key = purpose === "intelligence" ? "INTELLIGENCE_GPU_UUID" : "TRANSCRIPTION_GPU_UUID";
      const oldUuid = process.env[key] || "";
      process.env[key] = uuid;
      this.environmentManager.saveAllKeysToEnvFile().catch((err) => {
        debugLogger.error("Failed to persist GPU UUID", { error: err.message }, "gpu");
      });

      if (oldUuid !== uuid) {
        try {
          if (purpose === "transcription" && this.whisperManager?.serverManager?.process) {
            debugLogger.info(
              "Restarting whisper-server for GPU change",
              { from: oldUuid, to: uuid },
              "gpu"
            );
            const modelName = this.whisperManager.currentServerModel;
            await this.whisperManager.stopServer();
            if (modelName) {
              await this.whisperManager.startServer(modelName, {
                useCuda: !!process.env.WHISPER_CUDA_ENABLED,
              });
            }
          }
          if (purpose === "intelligence") {
            const modelManager = require("./modelManagerBridge").default;
            if (modelManager.serverManager?.process) {
              debugLogger.info(
                "Restarting llama-server for GPU change",
                { from: oldUuid, to: uuid },
                "gpu"
              );
              const modelId = modelManager.currentServerModelId;
              await modelManager.serverManager.stop();
              if (modelId) {
                await modelManager.prewarmServer(modelId);
              }
            }
          }
        } catch (err) {
          debugLogger.error(
            "Failed to restart server after GPU change",
            { error: err.message, purpose },
            "gpu"
          );
        }
      }

      return { success: true };
    });

    ipcMain.handle("get-gpu-device-index", async (_event, purpose) => {
      if (purpose !== "transcription" && purpose !== "intelligence") {
        return "";
      }
      const key = purpose === "intelligence" ? "INTELLIGENCE_GPU_UUID" : "TRANSCRIPTION_GPU_UUID";
      return process.env[key] || "";
    });

    ipcMain.handle("get-cuda-whisper-status", async () => {
      const { detectNvidiaGpu } = require("../utils/gpuDetection");
      const gpuInfo = await detectNvidiaGpu();
      if (!this.whisperCudaManager) {
        return { downloaded: false, downloading: false, path: null, gpuInfo };
      }
      return {
        downloaded: this.whisperCudaManager.isDownloaded(),
        downloading: this.whisperCudaManager.isDownloading(),
        path: this.whisperCudaManager.getCudaBinaryPath(),
        gpuInfo,
      };
    });

    ipcMain.handle("download-cuda-whisper-binary", async (event) => {
      if (!this.whisperCudaManager) {
        return { success: false, error: "CUDA not supported on this platform" };
      }
      try {
        await this.whisperCudaManager.download((downloaded, total) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("cuda-download-progress", {
              downloadedBytes: downloaded,
              totalBytes: total,
              percentage: total > 0 ? Math.round((downloaded / total) * 100) : 0,
            });
          }
        });
        this._syncStartupEnv({ WHISPER_CUDA_ENABLED: "true" });
        // Restart whisper-server so it picks up the CUDA binary
        await this.whisperManager.stopServer().catch(() => {});
        return { success: true };
      } catch (error) {
        debugLogger.error("CUDA binary download failed", {
          error: error.message,
          stack: error.stack,
        });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("cancel-cuda-whisper-download", async () => {
      if (!this.whisperCudaManager) return { success: false };
      return this.whisperCudaManager.cancelDownload();
    });

    ipcMain.handle("delete-cuda-whisper-binary", async () => {
      if (!this.whisperCudaManager) return { success: false };
      // Stop the server first so the running binary can be deleted on Windows
      await this.whisperManager.stopServer().catch(() => {});
      const result = await this.whisperCudaManager.delete();
      if (result.success) {
        this._syncStartupEnv({}, ["WHISPER_CUDA_ENABLED"]);
      }
      return result;
    });

    ipcMain.handle("get-vulkan-whisper-status", async () => {
      const { detectVulkanGpu } = require("../utils/vulkanDetection");
      const { detectNvidiaGpu } = require("../utils/gpuDetection");
      const [vulkan, gpuInfo] = await Promise.all([detectVulkanGpu(), detectNvidiaGpu()]);
      return {
        downloaded: this.whisperVulkanManager?.isDownloaded() ?? false,
        downloading: this.whisperVulkanManager?.isDownloading() ?? false,
        vulkan,
        hasNvidiaGpu: gpuInfo.hasNvidiaGpu,
      };
    });

    ipcMain.handle("download-vulkan-whisper-binary", async (event) => {
      if (!this.whisperVulkanManager) {
        return { success: false, error: "Vulkan not supported on this platform" };
      }
      try {
        // Stop the server first: overwriting a running binary EBUSYs on Windows
        await this.whisperManager.stopServer().catch(() => {});
        await this.whisperVulkanManager.download((downloaded, total) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("vulkan-whisper-download-progress", {
              downloadedBytes: downloaded,
              totalBytes: total,
              percentage: total > 0 ? Math.round((downloaded / total) * 100) : 0,
            });
          }
        });
        this._syncStartupEnv({ WHISPER_VULKAN_ENABLED: "true" });
        return { success: true };
      } catch (error) {
        debugLogger.error("Vulkan whisper binary download failed", {
          error: error.message,
          stack: error.stack,
        });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("cancel-vulkan-whisper-download", async () => {
      if (!this.whisperVulkanManager) return { success: false };
      return { success: this.whisperVulkanManager.cancelDownload() };
    });

    ipcMain.handle("delete-vulkan-whisper-binary", async () => {
      if (!this.whisperVulkanManager) return { success: false };
      // Stop the server first so the running binary can be deleted on Windows
      await this.whisperManager.stopServer().catch(() => {});
      const { deletedCount } = await this.whisperVulkanManager.delete();
      this._syncStartupEnv({}, ["WHISPER_VULKAN_ENABLED"]);
      return { success: true, deletedCount };
    });

    ipcMain.handle("check-ffmpeg-availability", async (event) => {
      return this.whisperManager.checkFFmpegAvailability();
    });

    ipcMain.handle("transcribe-local-parakeet", async (event, audioBlob, options = {}) => {
      debugLogger.log("transcribe-local-parakeet called", {
        audioBlobType: typeof audioBlob,
        audioBlobSize: audioBlob?.byteLength || audioBlob?.length || 0,
        options,
      });

      try {
        const result = await this.parakeetManager.transcribeLocalParakeet(audioBlob, options);

        debugLogger.log("Parakeet result", {
          success: result.success,
          hasText: !!result.text,
          message: result.message,
          error: result.error,
        });

        if (!result.success && result.message === "No audio detected") {
          debugLogger.log("Sending no-audio-detected event to renderer");
          event.sender.send("no-audio-detected");
        }

        return result;
      } catch (error) {
        debugLogger.error("Local Parakeet transcription error", error);
        const errorMessage = error.message || "Unknown error";

        if (errorMessage.includes("sherpa-onnx") && errorMessage.includes("not found")) {
          return {
            success: false,
            error: "parakeet_not_found",
            message: "Parakeet binary is missing. Please reinstall the app.",
          };
        }
        if (errorMessage.includes("model") && errorMessage.includes("not downloaded")) {
          return {
            success: false,
            error: "model_not_found",
            message: errorMessage,
          };
        }

        throw error;
      }
    });

    ipcMain.handle("check-parakeet-installation", async () => {
      return this.parakeetManager.checkInstallation();
    });

    ipcMain.handle("download-parakeet-model", async (event, modelName) => {
      const recording = () => Boolean(this.isMeetingActive?.() || this.dictationCaptures.size > 0);
      if (modelName === "parakeet-ultra-ane" && recording()) {
        return { success: false, code: "RECORDING_ACTIVE" };
      }
      try {
        const result = await this.parakeetManager.downloadParakeetModel(
          modelName,
          (progressData) => {
            if (!event.sender.isDestroyed()) {
              event.sender.send("parakeet-download-progress", progressData);
            }
          }
        );
        // The Neural Engine model's first load compiles it for this Mac. Do it
        // now, while idle, rather than at the first recording.
        if (result?.success && result.downloaded) {
          void this.parakeetManager.warmAneModel(modelName, { busy: recording }).catch(() => {});
        }
        return result;
      } catch (error) {
        if (!event.sender.isDestroyed()) {
          event.sender.send("parakeet-download-progress", {
            type: "error",
            model: modelName,
            error: error.message,
            code: error.code || "DOWNLOAD_FAILED",
          });
        }
        return {
          success: false,
          error: error.message,
          code: error.code || "DOWNLOAD_FAILED",
        };
      }
    });

    ipcMain.handle("check-parakeet-model-status", async (_event, modelName) => {
      return this.parakeetManager.checkModelStatus(modelName);
    });

    ipcMain.handle("list-parakeet-models", async () => {
      return this.parakeetManager.listParakeetModels();
    });

    ipcMain.handle("delete-parakeet-model", async (_event, modelName) => {
      return this.parakeetManager.deleteParakeetModel(modelName);
    });

    ipcMain.handle("delete-all-parakeet-models", async () => {
      return this.parakeetManager.deleteAllParakeetModels();
    });

    ipcMain.handle("cancel-parakeet-download", async () => {
      return this.parakeetManager.cancelDownload();
    });

    ipcMain.handle("get-parakeet-diagnostics", async () => {
      return this.parakeetManager.getDiagnostics();
    });

    ipcMain.handle("parakeet-server-start", async (event, modelName) => {
      const result = await this.parakeetManager.startServer(modelName);
      // Persisting a provider that failed to start would wedge every launch
      // into a failing pre-warm.
      if (result.success) {
        process.env.LOCAL_TRANSCRIPTION_PROVIDER = "nvidia";
        process.env.PARAKEET_MODEL = modelName;
        await this.environmentManager.saveAllKeysToEnvFile();
      }
      return result;
    });

    ipcMain.handle("parakeet-server-stop", async () => {
      const result = await this.parakeetManager.stopServer();
      delete process.env.LOCAL_TRANSCRIPTION_PROVIDER;
      delete process.env.PARAKEET_MODEL;
      await this.environmentManager.saveAllKeysToEnvFile();
      return result;
    });

    ipcMain.handle("parakeet-server-status", async () => {
      return this.parakeetManager.getServerStatus();
    });

    // Diarization model management
    ipcMain.handle("download-diarization-models", async (event) => {
      try {
        const result = await this.diarizationManager.downloadModels((progressData) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("diarization-download-progress", progressData);
          }
        });
        return result;
      } catch (error) {
        if (!event.sender.isDestroyed()) {
          event.sender.send("diarization-download-progress", {
            type: "error",
            error: error.message,
            code: error.code || "DOWNLOAD_FAILED",
          });
        }
        return {
          success: false,
          error: error.message,
          code: error.code || "DOWNLOAD_FAILED",
        };
      }
    });

    ipcMain.handle("get-diarization-model-status", async () => {
      return {
        available: this.diarizationManager?.isAvailable() ?? false,
        modelsDownloaded:
          (this.diarizationManager?.isModelDownloaded() ?? false) &&
          (this.diarizationManager?.isVadModelDownloaded() ?? false),
      };
    });

    ipcMain.handle("delete-diarization-models", async () => {
      try {
        await this.diarizationManager.deleteModels();
        return { success: true };
      } catch (error) {
        debugLogger.error("Failed to delete diarization models", { error: error.message });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("diarize-audio-file", async (event, filePath, options = {}) => {
      try {
        if (!this.diarizationManager) {
          return { success: false, error: "Diarization not available" };
        }
        if (!this.diarizationManager.isModelDownloaded()) {
          return { success: false, error: "Diarization models not downloaded" };
        }

        if (typeof filePath !== "string") {
          return { success: false, error: "Invalid file path" };
        }
        const realPath = resolveAllowedAudioPath(filePath);
        if (!realPath) return { success: false, error: "File path not allowed" };
        filePath = realPath;

        const diarOpts = {
          numSpeakers: Math.min(
            MAX_SPEAKER_COUNT,
            Math.max(-1, Math.round(Number(options.numSpeakers) || -1))
          ),
          threshold: Math.min(1, Math.max(0, Number(options.threshold) || 0.55)),
        };

        const { convertToWav } = require("./ffmpegUtils");
        const { getSafeTempDir } = require("./safeTempDir");
        const wavPath = path.join(getSafeTempDir(), `ow-diarize-${Date.now()}.wav`);

        try {
          await convertToWav(filePath, wavPath, { sampleRate: 16000, channels: 1 });
          const segments = await this.diarizationManager.diarize(wavPath, diarOpts);
          return { success: true, segments };
        } finally {
          try {
            fs.unlinkSync(wavPath);
          } catch {}
        }
      } catch (error) {
        debugLogger.error("Diarization error", { error: error.message });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("merge-speaker-text", async (event, { segments, text, duration }) => {
      try {
        if (
          !Array.isArray(segments) ||
          typeof text !== "string" ||
          typeof duration !== "number" ||
          !isFinite(duration)
        ) {
          return { success: false, error: "Invalid arguments" };
        }
        if (segments.length > 10000 || text.length > 1_000_000) {
          return { success: false, error: "Input too large" };
        }
        const sanitizedSegments = segments.map((s) => ({
          speaker: typeof s.speaker === "string" ? s.speaker.slice(0, 100) : "unknown",
          start: typeof s.start === "number" && isFinite(s.start) ? s.start : 0,
          end: typeof s.end === "number" && isFinite(s.end) ? s.end : 0,
        }));
        const merged = mergeSpeakersWithText(sanitizedSegments, text, duration);
        return { success: true, text: formatSpeakerTranscript(merged) };
      } catch (error) {
        debugLogger.error("Speaker merge error", { error: error.message });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("cancel-diarization-download", async () => {
      return this.diarizationManager.cancelDownload();
    });

    ipcMain.handle("cleanup-app", async (event) => {
      const fs = require("fs");
      const os = require("os");
      const errors = [];
      const mainWindow = this.windowManager.mainWindow;

      // Stop services before deleting files they hold open
      try {
        await this.parakeetManager?.stopServer();
      } catch (e) {
        errors.push(`Parakeet stop: ${e.message}`);
      }
      try {
        this.whisperManager?.stopServer();
      } catch (e) {
        errors.push(`Whisper stop: ${e.message}`);
      }

      // Close DB connection before deleting the file
      try {
        this.databaseManager?.db?.close();
      } catch (e) {
        errors.push(`DB close: ${e.message}`);
      }

      // Delete audio files
      try {
        this.audioStorageManager.deleteAllAudio();
      } catch (e) {
        errors.push(`Audio delete: ${e.message}`);
      }

      // Delete downloaded models
      try {
        const whisperDir = path.join(os.homedir(), ".cache", "oats", "whisper-models");
        if (fs.existsSync(whisperDir)) fs.rmSync(whisperDir, { recursive: true, force: true });
      } catch (e) {
        errors.push(`Whisper models: ${e.message}`);
      }
      try {
        await this.parakeetManager?.deleteAllParakeetModels();
      } catch (e) {
        errors.push(`Parakeet models: ${e.message}`);
      }
      try {
        const modelManager = require("./modelManagerBridge").default;
        await modelManager.deleteAllModels();
      } catch (e) {
        errors.push(`LLM models: ${e.message}`);
      }

      // Delete database file + WAL/SHM
      try {
        const dbPath = path.join(
          app.getPath("userData"),
          process.env.NODE_ENV === "development" ? "transcriptions-dev.db" : "transcriptions.db"
        );
        if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
        if (fs.existsSync(dbPath + "-wal")) fs.unlinkSync(dbPath + "-wal");
        if (fs.existsSync(dbPath + "-shm")) fs.unlinkSync(dbPath + "-shm");
      } catch (e) {
        errors.push(`DB file: ${e.message}`);
      }

      // Delete .env file
      try {
        const envPath = path.join(app.getPath("userData"), ".env");
        if (fs.existsSync(envPath)) fs.unlinkSync(envPath);
      } catch (e) {
        errors.push(`Env file: ${e.message}`);
      }

      // Clear session cookies
      try {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (win) await win.webContents.session.clearStorageData({ storages: ["cookies"] });
      } catch (e) {
        errors.push(`Cookies: ${e.message}`);
      }

      // Clear localStorage
      if (mainWindow?.webContents) {
        try {
          await mainWindow.webContents.executeJavaScript("localStorage.clear()");
        } catch (e) {
          errors.push(`localStorage: ${e.message}`);
        }
      }

      if (errors.length > 0) {
        debugLogger.warn("Cleanup completed with errors", { errors }, "cleanup");
      }

      return { success: errors.length === 0, message: "Cleanup completed", errors };
    });

    ipcMain.handle("update-hotkey", async (event, hotkey) => {
      return await this.windowManager.updateHotkey(hotkey);
    });

    ipcMain.handle("set-hotkey-listening-mode", async (event, enabled) => {
      if (this._hotkeyCaptureMode === enabled) return { success: true, skipped: true };
      this._hotkeyCaptureMode = enabled;
      this.windowManager.setHotkeyListeningMode(enabled);
      ipcMain.emit("hotkey-listening-mode-changed", null, enabled);
      const hotkeyManager = this.windowManager.hotkeyManager;

      // Restore from slot state only. A freshly captured hotkey is registered by
      // its own update IPC (invoked before this one); re-binding it here would
      // overwrite the primary on DE backends or leak untracked registrations.
      const effectiveHotkey = hotkeyManager.getCurrentHotkey();

      const {
        isGlobeLikeHotkey,
        isModifierOnlyHotkey,
        isRightSideModifier,
        isMouseButtonHotkey,
      } = require("./hotkeyManager");
      const usesNativeListener = (hotkey) =>
        !hotkey ||
        isGlobeLikeHotkey(hotkey) ||
        isMouseButtonHotkey(hotkey) ||
        isModifierOnlyHotkey(hotkey) ||
        isRightSideModifier(hotkey);

      if (enabled) {
        // Entering capture mode — unregister ALL slots so none intercept keypresses.
        // Dictation is always active; meeting and agent may or may not be set.
        const allSlots = hotkeyManager.slots;
        for (const [slot, info] of allSlots) {
          // Native-listener entries (null accelerator) are handled by stopping
          // the key listeners below.
          for (const accel of info?.accelerators || []) {
            if (!accel) continue;
            debugLogger.log(
              `[IPC] Unregistering globalShortcut "${accel}" (slot "${slot}") for capture mode`
            );
            const { globalShortcut } = require("electron");
            try {
              globalShortcut.unregister(accel);
            } catch {}
          }
        }

        // On Windows, stop the Windows key listener
        if (process.platform === "win32" && this.windowsKeyManager) {
          debugLogger.log("[IPC] Stopping Windows key listener for hotkey capture mode");
          this.windowsKeyManager.stop();
        }

        // On Linux, stop the Linux key listener
        if (process.platform === "linux" && this.linuxKeyManager) {
          debugLogger.log("[IPC] Stopping Linux key listener for hotkey capture mode");
          this.linuxKeyManager.stop();
        }

        // On GNOME, unregister all native keybindings during capture
        if (hotkeyManager.isUsingGnome() && hotkeyManager.gnomeManager) {
          for (const slot of [...hotkeyManager.gnomeManager.registeredSlots]) {
            debugLogger.log(
              `[IPC] Unregistering GNOME keybinding (slot "${slot}") for capture mode`
            );
            await hotkeyManager.gnomeManager.unregisterKeybinding(slot).catch((err) => {
              debugLogger.warn(`[IPC] Failed to unregister GNOME slot "${slot}":`, err.message);
            });
          }
        }

        // On Hyprland Wayland, unregister the keybinding during capture
        if (hotkeyManager.isUsingHyprland() && hotkeyManager.hyprlandManager) {
          debugLogger.log("[IPC] Unregistering Hyprland keybinding for hotkey capture mode");
          await hotkeyManager.hyprlandManager.unregisterKeybinding().catch((err) => {
            debugLogger.warn("[IPC] Failed to unregister Hyprland keybinding:", err.message);
          });
        }
      } else {
        // Exiting capture mode - re-register globalShortcut if not already registered
        // Skip for KDE/GNOME/Hyprland — updateHotkey handles re-registration via native path
        const usesNativePath =
          hotkeyManager.isUsingKDE() ||
          hotkeyManager.isUsingGnome() ||
          hotkeyManager.isUsingHyprland();
        if (!usesNativePath) {
          const { globalShortcut } = require("electron");
          // Re-register every globalShortcut-backed dictation hotkey (the slot
          // may hold several).
          for (const hk of hotkeyManager.getSlotHotkeys("dictation")) {
            if (!hk || usesNativeListener(hk)) continue;
            const accelerator = hk.startsWith("Fn+") ? hk.slice(3) : hk;
            if (!globalShortcut.isRegistered(accelerator)) {
              debugLogger.log(
                `[IPC] Re-registering globalShortcut "${accelerator}" after capture mode`
              );
              const callback = this.windowManager.createHotkeyCallback();
              const registered = globalShortcut.register(accelerator, () => callback(hk));
              if (!registered) {
                debugLogger.warn(
                  `[IPC] Failed to re-register globalShortcut "${accelerator}" after capture mode`
                );
              }
            }
          }
        }

        // Re-sync native key listeners (Windows/Linux) across all hotkey slots now
        // that capture is done. Idempotent — reads the current slot hotkeys.
        this.windowManager.reconcileNativeKeyListeners();

        // On GNOME, re-register the keybinding with the effective hotkey
        if (hotkeyManager.isUsingGnome() && hotkeyManager.gnomeManager && effectiveHotkey) {
          const gnomeHotkey = GnomeShortcutManager.convertToGnomeFormat(effectiveHotkey);
          debugLogger.log(
            `[IPC] Re-registering GNOME keybinding "${gnomeHotkey}" after capture mode`
          );
          await hotkeyManager.gnomeManager.registerKeybinding(gnomeHotkey);
        }

        // On Hyprland Wayland, re-register the keybinding with the effective hotkey
        if (hotkeyManager.isUsingHyprland() && hotkeyManager.hyprlandManager && effectiveHotkey) {
          debugLogger.log(
            `[IPC] Re-registering Hyprland keybinding "${effectiveHotkey}" after capture mode`
          );
          await hotkeyManager.hyprlandManager.registerKeybinding(effectiveHotkey);
        }

        // On KDE (X11 or Wayland), re-register the keybinding with the effective hotkey
        if (hotkeyManager.isUsingKDE() && hotkeyManager.kdeManager && effectiveHotkey) {
          debugLogger.log(
            `[IPC] Re-registering KDE keybinding "${effectiveHotkey}" after capture mode`
          );
          const callback = this.windowManager.createHotkeyCallback();
          const result = await hotkeyManager.kdeManager.registerKeybinding(
            effectiveHotkey,
            "dictation",
            callback
          );
          if (result !== true) {
            debugLogger.warn(
              `[IPC] Failed to re-register KDE keybinding "${effectiveHotkey}" after capture mode`,
              { result }
            );
          }
        }

        // Re-register non-dictation slots (meeting, agent) that were unregistered on capture enter
        for (const [slot, info] of hotkeyManager.slots) {
          const hotkeys = info?.hotkeys || [];
          if (slot === "dictation" || slot === "cancel" || hotkeys.length === 0 || !info?.callback)
            continue;
          debugLogger.log(
            `[IPC] Re-registering slot "${slot}" ("${hotkeys.join(", ")}") after capture mode`
          );
          await hotkeyManager.registerSlot(slot, hotkeys, info.callback).catch((err) => {
            debugLogger.warn(`[IPC] Failed to re-register slot "${slot}":`, err.message);
          });
        }
      }

      return { success: true };
    });

    ipcMain.handle("get-hotkey-mode-info", async () => {
      const isUsingNativeShortcut = this.windowManager.isUsingNativeShortcutHotkeys();
      const supportsPushToTalk =
        process.platform === "linux"
          ? this.linuxKeyManager?.isAvailable?.() === true
          : !isUsingNativeShortcut;

      return {
        isUsingGnome: this.windowManager.isUsingGnomeHotkeys(),
        isUsingHyprland: this.windowManager.isUsingHyprlandHotkeys(),
        isUsingKDE: this.windowManager.isUsingKDEHotkeys(),
        isUsingNativeShortcut,
        supportsPushToTalk,
      };
    });

    ipcMain.handle("get-hyprland-config-status", async () => {
      if (!this.windowManager.isUsingHyprlandHotkeys()) return null;
      return this.windowManager.getHyprlandConfigStatus();
    });

    ipcMain.handle("register-cancel-hotkey", async (event, key) => {
      const hotkeyManager = this.windowManager.hotkeyManager;
      const mainWindow = this.windowManager.mainWindow;
      return hotkeyManager.registerSlot("cancel", key, () => {
        mainWindow?.webContents?.send("cancel-hotkey-pressed");
      });
    });

    ipcMain.handle("unregister-cancel-hotkey", async () => {
      this.windowManager.hotkeyManager.unregisterSlot("cancel");
      return { success: true };
    });

    ipcMain.handle("start-window-drag", async (event) => {
      return await this.windowManager.startWindowDrag();
    });

    ipcMain.handle("stop-window-drag", async (event) => {
      return await this.windowManager.stopWindowDrag();
    });

    ipcMain.handle("open-external", async (event, url) => {
      try {
        const { protocol } = new URL(url);
        if (!["http:", "https:", "mailto:"].includes(protocol)) {
          return { success: false, error: `Blocked URL scheme: ${protocol}` };
        }
        await shell.openExternal(url);
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("get-auto-start-enabled", async () => {
      try {
        const loginSettings = app.getLoginItemSettings();
        return loginSettings.openAtLogin;
      } catch (error) {
        debugLogger.error("Error getting auto-start status:", error);
        return false;
      }
    });

    ipcMain.handle("set-auto-start-enabled", async (event, enabled) => {
      try {
        app.setLoginItemSettings({
          openAtLogin: enabled,
          openAsHidden: true, // Start minimized to tray
        });
        debugLogger.debug("Auto-start setting updated", { enabled });
        return { success: true };
      } catch (error) {
        debugLogger.error("Error setting auto-start:", error);
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("model-get-all", async () => {
      try {
        debugLogger.debug("model-get-all called", undefined, "ipc");
        const modelManager = require("./modelManagerBridge").default;
        const models = await modelManager.getModelsWithStatus();
        debugLogger.debug("Returning models", { count: models.length }, "ipc");
        return models;
      } catch (error) {
        debugLogger.error("Error in model-get-all:", error);
        throw error;
      }
    });

    ipcMain.handle("model-check", async (_, modelId) => {
      const modelManager = require("./modelManagerBridge").default;
      return modelManager.isModelDownloaded(modelId);
    });

    ipcMain.handle("model-download", async (event, modelId) => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        const result = await modelManager.downloadModel(
          modelId,
          (progress, downloadedSize, totalSize) => {
            if (!event.sender.isDestroyed()) {
              event.sender.send("model-download-progress", {
                modelId,
                progress,
                downloadedSize,
                totalSize,
              });
            }
          }
        );
        // Settings' own Download undoes an earlier no to this model.
        this.deviceTier.writing.downloaded(modelId);
        return { success: true, path: result };
      } catch (error) {
        return {
          success: false,
          error: error.message,
          code: error.code,
          details: error.details,
        };
      }
    });

    ipcMain.handle("model-delete", async (event, modelId) => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        await modelManager.deleteModel(modelId);
        // Deleting the writing model is a no to it: Oats does not fetch it again by itself.
        this.deviceTier.writing.deleted([modelId]);
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error.message,
          code: error.code,
          details: error.details,
        };
      }
    });

    ipcMain.handle("model-delete-all", async () => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        // Removing every model is a no to each one that was there and to the
        // one downloading, which stops first, or the workspace would fetch the
        // writing model again at once, or at the next launch.
        this.deviceTier.writing.removedAll(this.deviceTier.writing.installed());
        await modelManager.deleteAllModels();
        return { success: true };
      } catch (error) {
        return {
          success: false,
          error: error.message,
          code: error.code,
          details: error.details,
        };
      }
    });

    ipcMain.handle("model-cancel-download", async (event, modelId) => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        const cancelled = modelManager.cancelDownload(modelId);
        return { success: cancelled };
      } catch (error) {
        return {
          success: false,
          error: error.message,
        };
      }
    });

    ipcMain.handle("model-check-runtime", async (event) => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        await modelManager.ensureLlamaCpp();
        return { available: true };
      } catch (error) {
        return {
          available: false,
          error: error.message,
          code: error.code,
          details: error.details,
        };
      }
    });

    ipcMain.handle(
      "proxy-xai-transcription",
      async (event, { audioBuffer, language, keyterms }) => {
        const apiKey = this.environmentManager.getXaiKey();
        if (!apiKey) {
          throw new Error("xAI API key not configured");
        }

        const formData = new FormData();
        const audioBlob = new Blob([Buffer.from(audioBuffer)], { type: "audio/webm" });
        formData.append("file", audioBlob, "audio.webm");
        if (language && language !== "auto" && XAI_STT_LANGUAGES.has(language)) {
          formData.append("language", language);
          formData.append("format", "true");
        }
        if (keyterms && keyterms.length > 0) {
          for (const term of keyterms) {
            formData.append("keyterm", term);
          }
        }

        const response = await proxyFetch(XAI_STT_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: formData,
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`xAI API Error: ${response.status} ${errorText}`);
        }

        return await response.json();
      }
    );

    ipcMain.handle(
      "proxy-mistral-transcription",
      async (event, { audioBuffer, model, language, contextBias }) => {
        const apiKey = this.environmentManager.getMistralKey();
        if (!apiKey) {
          throw new Error("Mistral API key not configured");
        }

        const formData = new FormData();
        const audioBlob = new Blob([Buffer.from(audioBuffer)], { type: "audio/webm" });
        formData.append("file", audioBlob, "audio.webm");
        formData.append("model", model || "voxtral-mini-latest");
        if (language && language !== "auto") {
          formData.append("language", language);
        }
        if (contextBias && contextBias.length > 0) {
          for (const token of contextBias) {
            formData.append("context_bias", token);
          }
        }

        const response = await proxyFetch(MISTRAL_TRANSCRIPTION_URL, {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
          },
          body: formData,
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`Mistral API Error: ${response.status} ${errorText}`);
        }

        return await response.json();
      }
    );

    ipcMain.handle("get-tinfoil-chat-models", async () => {
      return getTinfoilChatModels();
    });

    // Enclave attestation is Node-only, so batch transcription is proxied through main.
    ipcMain.handle(
      "proxy-tinfoil-transcription",
      async (event, { audioBuffer, language, prompt }) => {
        try {
          return await transcribeWithTinfoil({
            audioBuffer: Buffer.from(audioBuffer),
            fileName: "audio.webm",
            contentType: "audio/webm",
            language,
            prompt,
            apiKey: this.environmentManager.getTinfoilKey(),
          });
        } catch (error) {
          // ipcMain.handle keeps only the message when a promise rejects, dropping
          // custom props — return the code so the renderer can rebuild the error.
          return { error: error.message, code: error.code, messageKey: error.messageKey };
        }
      }
    );

    ipcMain.handle("get-custom-transcription-key", async () => {
      return this.environmentManager.getCustomTranscriptionKey();
    });

    ipcMain.handle("save-custom-transcription-key", async (event, key) => {
      return this.environmentManager.saveCustomTranscriptionKey(key);
    });

    ipcMain.handle("get-cleanup-custom-key", async () => {
      return this.environmentManager.getCleanupCustomKey();
    });

    ipcMain.handle("save-cleanup-custom-key", async (event, key) => {
      return this.environmentManager.saveCleanupCustomKey(key);
    });

    // Enterprise provider key handlers
    ipcMain.handle("get-bedrock-region", async () => {
      return this.environmentManager.getBedrockRegion();
    });
    ipcMain.handle("save-bedrock-region", async (event, value) => {
      return this.environmentManager.saveBedrockRegion(value);
    });
    ipcMain.handle("get-bedrock-profile", async () => {
      return this.environmentManager.getBedrockProfile();
    });
    ipcMain.handle("save-bedrock-profile", async (event, value) => {
      return this.environmentManager.saveBedrockProfile(value);
    });
    ipcMain.handle("get-bedrock-access-key-id", async () => {
      return this.environmentManager.getBedrockAccessKeyId();
    });
    ipcMain.handle("save-bedrock-access-key-id", async (event, key) => {
      return this.environmentManager.saveBedrockAccessKeyId(key);
    });
    ipcMain.handle("get-bedrock-secret-access-key", async () => {
      return this.environmentManager.getBedrockSecretAccessKey();
    });
    ipcMain.handle("save-bedrock-secret-access-key", async (event, key) => {
      return this.environmentManager.saveBedrockSecretAccessKey(key);
    });
    ipcMain.handle("get-bedrock-session-token", async () => {
      return this.environmentManager.getBedrockSessionToken();
    });
    ipcMain.handle("save-bedrock-session-token", async (event, key) => {
      return this.environmentManager.saveBedrockSessionToken(key);
    });
    ipcMain.handle("get-azure-endpoint", async () => {
      return this.environmentManager.getAzureEndpoint();
    });
    ipcMain.handle("save-azure-endpoint", async (event, value) => {
      return this.environmentManager.saveAzureEndpoint(value);
    });
    ipcMain.handle("get-azure-api-key", async () => {
      return this.environmentManager.getAzureApiKey();
    });
    ipcMain.handle("save-azure-api-key", async (event, key) => {
      return this.environmentManager.saveAzureApiKey(key);
    });
    ipcMain.handle("get-azure-deployment", async () => {
      return this.environmentManager.getAzureDeployment();
    });
    ipcMain.handle("save-azure-deployment", async (event, value) => {
      return this.environmentManager.saveAzureDeployment(value);
    });
    ipcMain.handle("get-azure-api-version", async () => {
      return this.environmentManager.getAzureApiVersion();
    });
    ipcMain.handle("save-azure-api-version", async (event, value) => {
      return this.environmentManager.saveAzureApiVersion(value);
    });
    ipcMain.handle("get-vertex-project", async () => {
      return this.environmentManager.getVertexProject();
    });
    ipcMain.handle("save-vertex-project", async (event, value) => {
      return this.environmentManager.saveVertexProject(value);
    });
    ipcMain.handle("get-vertex-location", async () => {
      return this.environmentManager.getVertexLocation();
    });
    ipcMain.handle("save-vertex-location", async (event, value) => {
      return this.environmentManager.saveVertexLocation(value);
    });
    ipcMain.handle("get-vertex-api-key", async () => {
      return this.environmentManager.getVertexApiKey();
    });
    ipcMain.handle("save-vertex-api-key", async (event, key) => {
      return this.environmentManager.saveVertexApiKey(key);
    });

    // Enterprise provider test connection
    ipcMain.handle("test-enterprise-connection", async (event, provider, config) => {
      const {
        mapEnterpriseError,
        pickEnterpriseConfig,
        validateEnterpriseEndpoint,
      } = require("./enterpriseProviderErrors");
      try {
        validateEnterpriseEndpoint(config.azureEndpoint);

        const { generateText } = require("ai");
        const { getEnterpriseAIModel } = require("./enterpriseAiProviders");

        const model = getEnterpriseAIModel(
          provider,
          config.model || "test",
          config.apiKey || "",
          pickEnterpriseConfig(config)
        );

        await generateText({
          model,
          prompt: "Say hello in one word.",
          maxOutputTokens: 10,
        });

        return { success: true };
      } catch (err) {
        const mapped = mapEnterpriseError(provider, err, config);
        return {
          success: false,
          error: mapped.message,
          action: mapped.action,
          copyCommand: mapped.copyCommand,
          retryable: mapped.retryable,
        };
      }
    });

    ipcMain.handle(
      "process-enterprise-reasoning",
      async (event, text, modelId, _agentName, config) => {
        const {
          isEnterpriseProvider,
          mapEnterpriseError,
          pickEnterpriseConfig,
          validateEnterpriseEndpoint,
        } = require("./enterpriseProviderErrors");
        const provider = config?.provider;
        try {
          if (!isEnterpriseProvider(provider)) {
            throw new Error(`Unsupported enterprise provider: ${provider}`);
          }
          if (!modelId) {
            throw new Error("No model specified for enterprise reasoning");
          }

          validateEnterpriseEndpoint(config?.azureEndpoint);

          const { generateText } = require("ai");
          const { getEnterpriseAIModel } = require("./enterpriseAiProviders");

          const model = getEnterpriseAIModel(
            provider,
            modelId,
            config.apiKey || "",
            pickEnterpriseConfig(config)
          );

          const timeoutMs = config?.timeoutMs || 60000;
          // Opus 4.7 / GPT-5 / o-series dropped `temperature`; renderer
          // derives support from the model registry and we honor that here.
          const useTemperature = config?.supportsTemperature !== false;
          const { text: generated } = await generateText({
            model,
            system: config?.systemPrompt || "",
            prompt: text,
            maxOutputTokens: config?.maxTokens || 4096,
            ...(useTemperature ? { temperature: config?.temperature ?? 0.3 } : {}),
            abortSignal: AbortSignal.timeout(timeoutMs),
          });

          return { success: true, text: (generated || "").trim() };
        } catch (err) {
          debugLogger.error("Enterprise reasoning error:", err);
          const mapped = mapEnterpriseError(provider, err, config || {});
          return { success: false, error: mapped.message, retryable: mapped.retryable };
        }
      }
    );

    // Runs doStream for the renderer's enterprise chat model shim; parts are
    // relayed verbatim over enterprise-stream-part, ending with {done}/{error}.
    this.enterpriseStreamAborts = new Map();
    ipcMain.handle("enterprise-stream-start", async (event, payload) => {
      const {
        isEnterpriseProvider,
        mapEnterpriseError,
        pickEnterpriseConfig,
        validateEnterpriseEndpoint,
      } = require("./enterpriseProviderErrors");
      const { streamId, provider, modelId, config, options } = payload || {};
      const send = (message) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send("enterprise-stream-part", { streamId, ...message });
        }
      };
      const abortController = new AbortController();
      this.enterpriseStreamAborts.set(streamId, abortController);
      // isDestroyed() stays false across reload/navigation, which wipes the
      // renderer listeners — abort so the provider request isn't billed for
      // a generation nobody receives.
      const abortOnGone = (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) abortController.abort();
      };
      const abortOnDestroyed = () => abortController.abort();
      event.sender.on("did-start-navigation", abortOnGone);
      event.sender.once("destroyed", abortOnDestroyed);
      try {
        if (!streamId || !isEnterpriseProvider(provider)) {
          throw new Error(`Unsupported enterprise provider: ${provider}`);
        }
        if (!modelId) {
          throw new Error("No model specified for enterprise streaming");
        }
        validateEnterpriseEndpoint(config?.azureEndpoint);

        const { getEnterpriseAIModel } = require("./enterpriseAiProviders");
        const model = getEnterpriseAIModel(
          provider,
          modelId,
          config?.apiKey || "",
          pickEnterpriseConfig(config || {})
        );

        const { stream } = await model.doStream({
          ...options,
          abortSignal: abortController.signal,
        });
        const reader = stream.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (event.sender.isDestroyed()) {
              abortController.abort();
              break;
            }
            send({ part: value });
          }
        } finally {
          reader.releaseLock();
        }
        send({ done: true });
        return { success: true };
      } catch (err) {
        debugLogger.error("Enterprise stream error:", err);
        const mapped = mapEnterpriseError(provider, err, config || {});
        send({ error: mapped.message });
        return { success: false, error: mapped.message };
      } finally {
        this.enterpriseStreamAborts.delete(streamId);
        if (!event.sender.isDestroyed()) {
          event.sender.removeListener("did-start-navigation", abortOnGone);
          event.sender.removeListener("destroyed", abortOnDestroyed);
        }
      }
    });

    ipcMain.handle("enterprise-stream-cancel", async (event, streamId) => {
      this.enterpriseStreamAborts.get(streamId)?.abort();
      this.enterpriseStreamAborts.delete(streamId);
    });

    // Lists the text models the account serves in the selected region,
    // resolved to invocable IDs (bare on-demand or geo-scoped profile IDs).
    ipcMain.handle("bedrock-list-models", async (event, config) => {
      const { mapEnterpriseError } = require("./enterpriseProviderErrors");
      try {
        const {
          BedrockClient,
          ListFoundationModelsCommand,
          paginateListInferenceProfiles,
        } = require("@aws-sdk/client-bedrock");
        const { normalizeBedrockCatalog } = require("./bedrockCatalog");

        const region = config?.bedrockRegion || "us-east-1";
        let credentials;
        if (config?.bedrockProfile) {
          const { fromNodeProviderChain } = require("@aws-sdk/credential-providers");
          credentials = fromNodeProviderChain({ profile: config.bedrockProfile });
        } else if (config?.bedrockAccessKeyId && config?.bedrockSecretAccessKey) {
          credentials = {
            accessKeyId: config.bedrockAccessKeyId,
            secretAccessKey: config.bedrockSecretAccessKey,
            sessionToken: config.bedrockSessionToken || undefined,
          };
        }
        const client = new BedrockClient({ region, ...(credentials ? { credentials } : {}) });

        const [foundationModels, profileSummaries] = await Promise.all([
          client.send(new ListFoundationModelsCommand({ byOutputModality: "TEXT" })),
          (async () => {
            const summaries = [];
            const paginator = paginateListInferenceProfiles(
              { client },
              { typeEquals: "SYSTEM_DEFINED" }
            );
            for await (const page of paginator) {
              summaries.push(...(page.inferenceProfileSummaries || []));
            }
            return summaries;
          })(),
        ]);

        return {
          success: true,
          models: normalizeBedrockCatalog(foundationModels.modelSummaries, profileSummaries),
        };
      } catch (err) {
        debugLogger.error("Bedrock model listing error:", err);
        const mapped = mapEnterpriseError("bedrock", err, config || {});
        return { success: false, error: mapped.message };
      }
    });

    ipcMain.handle("get-dictation-key", async () => {
      return this.environmentManager.getDictationKey();
    });

    ipcMain.handle("save-dictation-key", async (event, key) => {
      return this.environmentManager.saveDictationKey(key);
    });

    ipcMain.handle("get-active-dictation-key", async () => {
      const hotkeys = this.windowManager?.hotkeyManager?.getSlotHotkeys?.("dictation") ?? [];
      return hotkeys.length > 0 ? hotkeys.join(",") : null;
    });

    ipcMain.handle("get-effective-default-hotkey", async () => {
      return this.windowManager?.hotkeyManager?.getEffectiveDefaultHotkey() ?? null;
    });

    ipcMain.handle("get-activation-mode", async () => {
      return this.environmentManager.getActivationMode();
    });

    ipcMain.handle("save-activation-mode", async (event, mode) => {
      return this.environmentManager.saveActivationMode(mode);
    });

    // Dictation on or off (Settings › General › Advanced). main.js reads .env at
    // startup, before any window exists, to decide whether the oat is shown and
    // the dictation keys are bound, so .env is the source of truth and the
    // renderer follows it (initializeSettings).
    ipcMain.handle("get-dictation-enabled", async () => {
      return this.environmentManager.getDictationEnabled();
    });

    // Applied at once, with no restart: the oat and every dictation key follow
    // the switch, and the conversation and search keys stay as they are.
    ipcMain.handle("set-dictation-enabled", async (_event, enabled) => {
      const next = enabled === true;
      await this.environmentManager.saveDictationEnabled(next);
      await this.windowManager.setDictationEnabled(next);
      // The reset a changed dictation key gets in main.js: push-to-talk state,
      // the native key listeners and, on macOS, the suppressed mouse buttons.
      ipcMain.emit("hotkey-changed", null, "");
      this.getTrayManager?.()?.updateTrayMenu?.();
      const bound = this.windowManager.hotkeyManager?.getSlotHotkeys?.("dictation") ?? [];
      return {
        success: true,
        enabled: next,
        activeDictationKey: bound.length > 0 ? bound.join(",") : null,
      };
    });

    ipcMain.handle("get-ui-language", async () => {
      return this.environmentManager.getUiLanguage();
    });

    ipcMain.handle("save-ui-language", async (event, language) => {
      return this.environmentManager.saveUiLanguage(language);
    });

    ipcMain.handle("set-ui-language", async (event, language) => {
      const result = this.environmentManager.saveUiLanguage(language);
      process.env.UI_LANGUAGE = result.language;
      changeLanguage(result.language);
      this.windowManager?.refreshLocalizedUi?.();
      this.getTrayManager?.()?.updateTrayMenu?.();
      return { success: true, language: result.language };
    });

    ipcMain.handle("save-all-keys-to-env", async () => {
      return this.environmentManager.saveAllKeysToEnvFile();
    });

    ipcMain.handle("sync-startup-preferences", async (event, prefs) => {
      const setVars = {};
      const clearVars = [];

      if (prefs.useLocalWhisper && prefs.model) {
        // Local mode with model selected - set provider and model for pre-warming
        setVars.LOCAL_TRANSCRIPTION_PROVIDER = prefs.localTranscriptionProvider;
        if (prefs.localTranscriptionProvider === "nvidia") {
          setVars.PARAKEET_MODEL = prefs.model;
          clearVars.push("LOCAL_WHISPER_MODEL", "LOCAL_WHISPER_LANGUAGE");
          this.whisperManager.stopServer().catch((err) => {
            debugLogger.error("Failed to stop whisper-server on provider switch", {
              error: err.message,
            });
          });
        } else {
          setVars.LOCAL_WHISPER_MODEL = prefs.model;
          clearVars.push("PARAKEET_MODEL");
          // The pre-warm needs the language to warm the English model when
          // requests will ask for it. Detection arrives as "auto" and is kept
          // as "auto": unset means the default, English (getSpeechLanguage).
          if (prefs.language) {
            setVars.LOCAL_WHISPER_LANGUAGE = prefs.language;
          } else {
            clearVars.push("LOCAL_WHISPER_LANGUAGE");
          }
          this.parakeetManager.stopServer().catch((err) => {
            debugLogger.error("Failed to stop parakeet-server on provider switch", {
              error: err.message,
            });
          });
        }
      } else if (prefs.useLocalWhisper) {
        // Local mode enabled but no model selected - clear pre-warming vars
        clearVars.push(
          "LOCAL_TRANSCRIPTION_PROVIDER",
          "PARAKEET_MODEL",
          "LOCAL_WHISPER_MODEL",
          "LOCAL_WHISPER_LANGUAGE"
        );
      } else {
        // Cloud mode - stop local servers to free RAM
        clearVars.push(
          "LOCAL_TRANSCRIPTION_PROVIDER",
          "PARAKEET_MODEL",
          "LOCAL_WHISPER_MODEL",
          "LOCAL_WHISPER_LANGUAGE"
        );
        this.whisperManager.stopServer().catch((err) => {
          debugLogger.error("Failed to stop whisper-server on cloud switch", {
            error: err.message,
          });
        });
        this.parakeetManager.stopServer().catch((err) => {
          debugLogger.error("Failed to stop parakeet-server on cloud switch", {
            error: err.message,
          });
        });
      }

      // TODO: drop legacy REASONING_PROVIDER / LOCAL_REASONING_MODEL clears once
      // the read fallback is removed (~2 releases after this lands).
      if (prefs.cleanupProvider === "local" && prefs.cleanupModel) {
        setVars.CLEANUP_PROVIDER = "local";
        setVars.LOCAL_CLEANUP_MODEL = prefs.cleanupModel;
        clearVars.push("REASONING_PROVIDER", "LOCAL_REASONING_MODEL");
      } else if (prefs.cleanupProvider && prefs.cleanupProvider !== "local") {
        clearVars.push(
          "CLEANUP_PROVIDER",
          "LOCAL_CLEANUP_MODEL",
          "REASONING_PROVIDER",
          "LOCAL_REASONING_MODEL"
        );
      }

      const dictationAgentLocal =
        prefs.dictationAgentProvider === "local" && prefs.dictationAgentModel;
      if (dictationAgentLocal) {
        setVars.DICTATION_AGENT_PROVIDER = "local";
        setVars.LOCAL_DICTATION_AGENT_MODEL = prefs.dictationAgentModel;
      } else if (prefs.dictationAgentProvider && prefs.dictationAgentProvider !== "local") {
        clearVars.push("DICTATION_AGENT_PROVIDER", "LOCAL_DICTATION_AGENT_MODEL");
      }

      // Stop the local llama-server only when neither cleanup nor dictation-agent
      // still need a local model. Otherwise the still-active scope would lose
      // its server on the next provider switch of the other scope.
      const cleanupNeedsLocal = setVars.CLEANUP_PROVIDER === "local";
      const dictationAgentNeedsLocal = setVars.DICTATION_AGENT_PROVIDER === "local";
      if (
        prefs.cleanupProvider &&
        prefs.cleanupProvider !== "local" &&
        !cleanupNeedsLocal &&
        !dictationAgentNeedsLocal
      ) {
        const modelManager = require("./modelManagerBridge").default;
        modelManager.stopServer().catch((err) => {
          debugLogger.error("Failed to stop llama-server on provider switch", {
            error: err.message,
          });
        });
      }

      this._syncStartupEnv(setVars, clearVars);
    });

    ipcMain.handle("process-local-reasoning", async (event, text, modelId, _agentName, config) => {
      try {
        const LocalReasoningService = require("../services/localReasoningBridge").default;
        const result = await LocalReasoningService.processText(text, modelId, config);
        return { success: true, text: result };
      } catch (error) {
        return { success: false, error: error.message, ...limitFailure(error) };
      }
    });

    ipcMain.handle(
      "process-anthropic-reasoning",
      async (event, text, modelId, _agentName, config) => {
        try {
          // A Writing request names its feature (`keyFeature`), and goes out on
          // the key chosen for Writing; any other request on the slot's key.
          const apiKey = this.environmentManager.getProviderKey("anthropic", config?.keyFeature);

          if (!apiKey) {
            throw new Error("Anthropic API key not configured");
          }

          if (!modelId) {
            throw new Error("No model specified for Anthropic API call");
          }

          // No temperature for Claude 4.7 and later, their thinking off where
          // they allow it, the refusal fallback where the model has one, and
          // effort and a JSON schema when the caller asks (anthropicMessages.js).
          const requestBody = buildAnthropicRequest({ modelId, text, config: config || {} });

          const response = await proxyFetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-API-Key": apiKey,
              // Stays on 2023-06-01. On 2026-10-21 every model refuses
              // `temperature`, Sonnet 4.6 and Haiku 4.5 too: moving there means
              // dropping temperature from every request (anthropicMessages.js).
              "anthropic-version": "2023-06-01",
              ...anthropicHeaders(requestBody),
            },
            body: JSON.stringify(requestBody),
          });

          if (!response.ok) {
            const errorText = await response.text();
            let errorData = { error: response.statusText };
            try {
              errorData = JSON.parse(errorText);
            } catch {
              errorData = { error: errorText || response.statusText };
            }
            throw new Error(
              errorData.error?.message ||
                errorData.error ||
                `Anthropic API error: ${response.status}`
            );
          }

          // The text blocks, after any thinking block.
          return { success: true, text: anthropicAnswerText(await response.json()) };
        } catch (error) {
          debugLogger.error("Anthropic reasoning error:", error);
          return { success: false, error: error.message };
        }
      }
    );

    // Anthropic's answer to `GET /v1/models/{id}` for a key: one request with
    // no tokens and no conversation text, to Anthropic's own host. Null when
    // nothing came back. helpers/keyStatus.mjs reads it.
    const anthropicModelResponse = async (modelId, apiKey) => {
      if (!apiKey || !modelId) return null;
      try {
        const response = await proxyFetch(
          `https://api.anthropic.com/v1/models/${encodeURIComponent(String(modelId))}`,
          {
            headers: { "X-API-Key": apiKey, "anthropic-version": "2023-06-01" },
            signal: AbortSignal.timeout(5_000),
          }
        );
        return response.status;
      } catch {
        return null;
      }
    };
    let keyStatusModule = null;
    const loadKeyStatus = () => (keyStatusModule ??= import("./keyStatus.mjs"));

    // Whether the stored key can use a model, asked once a session for the
    // topic models (topicNamingRunner.ts). True or false when Anthropic says
    // so of the model; null when it could not be told, and for a rejected key,
    // which may be fixed. With a feature, the key chosen for that feature.
    ipcMain.handle("anthropic-model-available", async (event, modelId, request = {}) => {
      const status = await anthropicModelResponse(
        modelId,
        this.environmentManager.getProviderKey("anthropic", request?.feature)
      );
      if (status === null) return null;
      return (await loadKeyStatus()).modelAvailability(status);
    });

    // A key the person is adding, checked before it is saved (Settings and
    // setup): "ok", "rejected", "limited", "no-access" or "unknown".
    ipcMain.handle("anthropic-key-check", async (event, request = {}) => {
      const status = await anthropicModelResponse(
        typeof request?.modelId === "string" ? request.modelId : "",
        typeof request?.key === "string" ? request.key.trim() : ""
      );
      if (status === null) return "unknown";
      return (await loadKeyStatus()).anthropicKeyStatus(status);
    });

    ipcMain.handle("check-local-reasoning-available", async () => {
      try {
        const LocalReasoningService = require("../services/localReasoningBridge").default;
        return await LocalReasoningService.isAvailable();
      } catch (error) {
        return false;
      }
    });

    ipcMain.handle("llama-cpp-check", async () => {
      try {
        const llamaCppInstaller = require("./llamaCppInstaller").default;
        const isInstalled = await llamaCppInstaller.isInstalled();
        const version = isInstalled ? await llamaCppInstaller.getVersion() : null;
        return { isInstalled, version };
      } catch (error) {
        return { isInstalled: false, error: error.message };
      }
    });

    ipcMain.handle("llama-cpp-install", async () => {
      try {
        const llamaCppInstaller = require("./llamaCppInstaller").default;
        const result = await llamaCppInstaller.install();
        return result;
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("llama-cpp-uninstall", async () => {
      try {
        const llamaCppInstaller = require("./llamaCppInstaller").default;
        const result = await llamaCppInstaller.uninstall();
        return result;
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("llama-server-start", async (event, modelId) => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        modelManager.ensureInitialized();
        const modelInfo = modelManager.findModelById(modelId);
        if (!modelInfo) {
          return { success: false, error: `Model "${modelId}" not found` };
        }

        const modelPath = require("path").join(modelManager.modelsDir, modelInfo.model.fileName);

        await modelManager.serverManager.start(modelPath, modelManager.serverOptions(modelInfo));
        modelManager.currentServerModelId = modelId;

        this.environmentManager.saveAllKeysToEnvFile().catch(() => {});
        return { success: true, port: modelManager.serverManager.port };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("llama-server-stop", async () => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        await modelManager.stopServer();
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    // The writing model's own server while a recording runs (writingServer.js).
    ipcMain.handle("llama-writing-server", async (event, mode) => {
      try {
        if (!["hold", "idle", "stop"].includes(mode)) return { dedicated: false };
        const modelManager = require("./modelManagerBridge").default;
        writingHoldOwner ??= require("./writingServer").createHoldOwner(() => {
          modelManager.setWritingServer("idle").catch(() => {});
        });
        if (mode === "hold") writingHoldOwner.held(event.sender);
        else writingHoldOwner.letGo();
        return await modelManager.setWritingServer(mode);
      } catch (error) {
        return { dedicated: false, error: error.message };
      }
    });

    // Starts the writing model's server as a recording begins, so the first
    // topic name does not wait for the model to load (topicNamingRunner).
    ipcMain.handle("llama-writing-prewarm", async (_event, modelId, role) => {
      try {
        if (typeof modelId !== "string" || !modelId) return { started: false };
        if (!["writing", "default"].includes(role)) return { started: false };
        const modelManager = require("./modelManagerBridge").default;
        return { started: await modelManager.prewarmWritingModel(modelId, role) };
      } catch (error) {
        return { started: false, error: error.message };
      }
    });

    ipcMain.handle("llama-server-status", async () => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        return modelManager.getServerStatus();
      } catch (error) {
        return { available: false, running: false, error: error.message };
      }
    });

    ipcMain.handle("llama-gpu-reset", async () => {
      try {
        const modelManager = require("./modelManagerBridge").default;
        const previousModelId = modelManager.currentServerModelId;
        modelManager.serverManager.resetGpuDetection();
        await modelManager.stopServer();

        // Restart server with previous model so Vulkan binary is picked up
        if (previousModelId) {
          modelManager.prewarmServer(previousModelId).catch(() => {});
        }

        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("detect-vulkan-gpu", async () => {
      try {
        const { detectVulkanGpu } = require("../utils/vulkanDetection");
        return await detectVulkanGpu();
      } catch (error) {
        return { available: false, error: error.message };
      }
    });

    ipcMain.handle("get-llama-vulkan-status", async () => {
      try {
        if (!this._llamaVulkanManager) {
          const LlamaVulkanManager = require("./llamaVulkanManager");
          this._llamaVulkanManager = new LlamaVulkanManager();
        }
        return this._llamaVulkanManager.getStatus();
      } catch (error) {
        return { supported: false, downloaded: false, error: error.message };
      }
    });

    ipcMain.handle("download-llama-vulkan-binary", async (event) => {
      try {
        if (!this._llamaVulkanManager) {
          const LlamaVulkanManager = require("./llamaVulkanManager");
          this._llamaVulkanManager = new LlamaVulkanManager();
        }

        // Stop Vulkan server before downloading to release file locks on DLLs (Windows EBUSY)
        const modelManager = require("./modelManagerBridge").default;
        if (modelManager.serverManager.activeBackend === "vulkan") {
          await modelManager.stopServer().catch((err) => {
            debugLogger.warn("Failed to stop Vulkan server before download", {
              error: err.message,
            });
          });
        }

        const result = await this._llamaVulkanManager.download((downloaded, total) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send("llama-vulkan-download-progress", {
              downloaded,
              total,
              percentage: total > 0 ? Math.round((downloaded / total) * 100) : 0,
            });
          }
        });

        if (result.success) {
          process.env.LLAMA_VULKAN_ENABLED = "true";
          delete process.env.LLAMA_GPU_BACKEND;
          modelManager.serverManager.cachedServerBinaryPaths = null;
          await this.environmentManager.saveAllKeysToEnvFile().catch(() => {});
          // Stop server so next inference picks up the new Vulkan binary
          await modelManager.stopServer().catch(() => {});
        }

        return result;
      } catch (error) {
        debugLogger.error("Vulkan binary download failed", {
          error: error.message,
          stack: error.stack,
        });
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("cancel-llama-vulkan-download", async () => {
      if (this._llamaVulkanManager) {
        return { success: this._llamaVulkanManager.cancelDownload() };
      }
      return { success: false };
    });

    ipcMain.handle("delete-llama-vulkan-binary", async () => {
      try {
        if (!this._llamaVulkanManager) {
          const LlamaVulkanManager = require("./llamaVulkanManager");
          this._llamaVulkanManager = new LlamaVulkanManager();
        }

        const modelManager = require("./modelManagerBridge").default;
        if (modelManager.serverManager.activeBackend === "vulkan") {
          await modelManager.stopServer();
        }

        const result = await this._llamaVulkanManager.deleteBinary();

        delete process.env.LLAMA_VULKAN_ENABLED;
        delete process.env.LLAMA_GPU_BACKEND;
        modelManager.serverManager.cachedServerBinaryPaths = null;
        this.environmentManager.saveAllKeysToEnvFile().catch(() => {});

        return result;
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("get-log-level", async () => {
      return debugLogger.getLevel();
    });

    ipcMain.handle("app-log", async (event, entry) => {
      debugLogger.logEntry(entry);
      return { success: true };
    });

    const SYSTEM_SETTINGS_URLS = {
      darwin: {
        microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        sound: "x-apple.systempreferences:com.apple.preference.sound?input",
        accessibility:
          "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
        systemAudio:
          "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      },
      win32: {
        microphone: "ms-settings:privacy-microphone",
        sound: "ms-settings:sound",
      },
    };

    const openSystemSettings = async (settingType) => {
      const platform = process.platform;
      const urls = SYSTEM_SETTINGS_URLS[platform];
      const url = urls?.[settingType];

      if (!url) {
        // Platform doesn't support this settings URL
        const messages = {
          microphone: i18nMain.t("systemSettings.microphone"),
          sound: i18nMain.t("systemSettings.sound"),
          accessibility: i18nMain.t("systemSettings.accessibility"),
          systemAudio: i18nMain.t("systemSettings.systemAudio"),
        };
        return {
          success: false,
          error:
            messages[settingType] || `${settingType} settings are not available on this platform.`,
        };
      }

      try {
        await shell.openExternal(url);
        return { success: true };
      } catch (error) {
        debugLogger.error(`Failed to open ${settingType} settings:`, error);
        return { success: false, error: error.message };
      }
    };

    ipcMain.handle("open-microphone-settings", () => openSystemSettings("microphone"));
    ipcMain.handle("open-sound-input-settings", () => openSystemSettings("sound"));
    ipcMain.handle("open-accessibility-settings", () => openSystemSettings("accessibility"));
    ipcMain.handle("open-system-audio-settings", () => openSystemSettings("systemAudio"));

    ipcMain.handle("toggle-media-playback", () => {
      const mediaPlayer = require("./mediaPlayer");
      return mediaPlayer.toggleMedia();
    });

    ipcMain.handle("pause-media-playback", () => {
      const mediaPlayer = require("./mediaPlayer");
      return mediaPlayer.pauseMedia();
    });

    ipcMain.handle("resume-media-playback", () => {
      const mediaPlayer = require("./mediaPlayer");
      return mediaPlayer.resumeMedia();
    });

    ipcMain.handle("request-microphone-access", async () => {
      if (process.platform !== "darwin") {
        return { granted: true, status: "granted" };
      }
      const granted = await systemPreferences.askForMediaAccess("microphone");
      return { granted };
    });

    ipcMain.handle("check-microphone-access", () => {
      if (process.platform !== "darwin") {
        return { granted: true, status: "granted" };
      }
      const status = systemPreferences.getMediaAccessStatus("microphone");
      return { granted: status === "granted", status };
    });

    const buildSystemAudioAccess = (partial = {}) => ({
      granted: false,
      status: "unsupported",
      mode: "unsupported",
      supportsPersistentGrant: false,
      supportsPersistentPortalGrant: false,
      supportsNativeCapture: false,
      supportsOnboardingGrant: false,
      requiresRuntimeSharePrompt: false,
      strategy: "unsupported",
      restoreTokenAvailable: false,
      portalVersion: null,
      ...partial,
    });

    const getLinuxSystemAudioAccess = async () => {
      const capability = await this.linuxPortalAudioManager?.getCapability().catch((error) => ({
        available: false,
        supportsPersistentGrant: false,
        supportsPersistentPortalGrant: false,
        supportsSystemAudio: false,
        supportsNativeCapture: false,
        portalVersion: null,
        error: error.message,
      }));
      const available = !!capability?.available;
      const supportsSystemAudio = !!capability?.supportsSystemAudio;
      const supportsNativeCapture = !!capability?.supportsNativeCapture;
      const granted = available && supportsSystemAudio && supportsNativeCapture;
      const helperError =
        typeof capability?.error === "string" &&
        !capability.error.includes("helper binary not found")
          ? capability.error
          : undefined;

      return buildSystemAudioAccess({
        granted,
        status: granted ? "granted" : "unknown",
        mode: granted ? "loopback" : "unsupported",
        supportsNativeCapture,
        strategy: granted ? "pipewire-loopback" : "unsupported",
        portalVersion: capability?.portalVersion ?? null,
        error: helperError,
      });
    };

    // System audio is always capturable on Windows: via the native WASAPI
    // process-loopback helper when available (hears every output device),
    // otherwise via Chromium's default-device loopback in the renderer.
    const getWindowsSystemAudioAccess = async () => {
      const capability = await this.windowsLoopbackAudioManager?.getCapability().catch(() => ({
        available: false,
      }));
      const helperAvailable = !!capability?.available;

      return buildSystemAudioAccess({
        granted: true,
        status: "granted",
        mode: "loopback",
        supportsNativeCapture: helperAvailable,
        strategy: helperAvailable ? "wasapi-loopback" : "loopback",
      });
    };

    const getSystemAudioAccess = async () => {
      if (process.platform === "win32") {
        return getWindowsSystemAudioAccess();
      }

      if (process.platform === "linux") {
        return getLinuxSystemAudioAccess();
      }

      if (!this.audioTapManager?.isSupported()) {
        return buildSystemAudioAccess();
      }

      const result = this.audioTapManager.checkAccess();
      return buildSystemAudioAccess({
        granted: result.granted,
        status: result.status,
        mode: "native",
        strategy: "native",
      });
    };

    ipcMain.handle("check-system-audio-access", () => getSystemAudioAccess());

    ipcMain.handle("request-system-audio-access", async () => {
      if (process.platform === "win32") {
        return getWindowsSystemAudioAccess();
      }

      if (process.platform === "linux") {
        return getLinuxSystemAudioAccess();
      }

      if (!this.audioTapManager?.isSupported()) {
        return buildSystemAudioAccess();
      }

      try {
        const result = await this.audioTapManager.requestAccess();
        if (result.granted) {
          return buildSystemAudioAccess({
            granted: true,
            status: "granted",
            mode: "native",
            strategy: "native",
          });
        }
      } catch {
        // Falls through to opening System Settings
      }

      await openSystemSettings("systemAudio");
      const status = this.audioTapManager.getPermissionStatus();
      return buildSystemAudioAccess({
        granted: false,
        status,
        mode: "native",
        strategy: "native",
      });
    });

    // Honors system proxy via Electron's net stack. useSessionCookies:false so
    // Electron doesn't auto-attach jar cookies on top of our explicit headers.
    const proxyFetch = (url, init = {}) => net.fetch(url, { ...init, useSessionCookies: false });

    ipcMain.handle("retry-transcription", async (event, id, settings) => {
      const buffer = this.audioStorageManager.getAudioBuffer(id);
      if (!buffer) return { success: false, error: "Audio file not found" };
      try {
        let result;
        // A missing language is the default, English; only "auto" leaves it
        // to the provider to detect.
        const preferredLanguage = settings?.preferredLanguage || "en";
        const language = preferredLanguage !== "auto" ? preferredLanguage.split("-")[0] : undefined;
        const { resolveSelfHostedRetryRoute } = await import("./retryTranscriptionRouting.js");
        const selfHostedRoute = resolveSelfHostedRetryRoute(settings);

        if (selfHostedRoute?.kind === "configuration-error") {
          throw new Error(selfHostedRoute.error);
        }

        if (selfHostedRoute?.kind === "self-hosted") {
          const formData = new FormData();
          formData.append("file", new Blob([buffer], { type: "audio/webm" }), "audio.webm");
          if (selfHostedRoute.model) {
            formData.append("model", selfHostedRoute.model);
          }
          if (language) {
            formData.append("language", language);
          }

          const response = await proxyFetch(selfHostedRoute.endpoint, {
            method: "POST",
            body: formData,
          });
          if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`Self-hosted API Error: ${response.status} ${errorText}`);
          }
          const data = await response.json();
          if (data?.text) {
            result = {
              text: data.text,
              source: "self-hosted",
              model: selfHostedRoute.model,
            };
          }
        } else if (settings?.useLocalWhisper) {
          if (settings.localTranscriptionProvider === "nvidia") {
            const model =
              settings.parakeetModel || process.env.PARAKEET_MODEL || "parakeet-tdt-0.6b-v3";
            result = await this.parakeetManager.transcribeLocalParakeet(buffer, { model });
          } else if (this.whisperManager?.serverManager?.isAvailable?.()) {
            const vadOptions = this._resolveWhisperVadOptions("noteRecording");
            result = await this.whisperManager.transcribeLocalWhisper(buffer, {
              model: settings.whisperModel,
              language,
              ...vadOptions,
            });
          }
        } else if (settings?.cloudTranscriptionProvider === "tinfoil") {
          // Attested transport, so this can't reuse the generic fetch below.
          const { text, model } = await transcribeWithTinfoil({
            audioBuffer: buffer,
            fileName: "audio.webm",
            contentType: "audio/webm",
            language,
            apiKey: this.environmentManager.getTinfoilKey(),
          });
          if (text) result = { text, source: "tinfoil", model };
        } else {
          const provider = settings?.cloudTranscriptionProvider || "openai";
          const model = this._resolveByokModel(provider, settings?.cloudTranscriptionModel);

          let apiKey, endpoint;
          if (provider === "groq") {
            apiKey = this.environmentManager.getGroqKey();
            endpoint = "https://api.groq.com/openai/v1/audio/transcriptions";
          } else if (provider === "xai") {
            apiKey = this.environmentManager.getXaiKey();
            endpoint = XAI_STT_URL;
          } else if (provider === "mistral") {
            apiKey = this.environmentManager.getMistralKey();
            endpoint = MISTRAL_TRANSCRIPTION_URL;
          } else if (provider === "custom") {
            apiKey = this.environmentManager.getCustomTranscriptionKey();
            const base = (settings?.cloudTranscriptionBaseUrl || "").trim();
            endpoint = base
              ? /\/audio\/(transcriptions|translations)$/i.test(base)
                ? base
                : `${base}/audio/transcriptions`
              : "https://api.openai.com/v1/audio/transcriptions";
          } else {
            // A dictation transcribed again: the key chosen for Dictation.
            apiKey = this.environmentManager.getFeatureKey("dictation", "openai");
            endpoint = "https://api.openai.com/v1/audio/transcriptions";
          }
          if (!apiKey && provider !== "custom") {
            throw new Error(`${provider} API key not configured`);
          }

          const formData = new FormData();
          formData.append("file", new Blob([buffer], { type: "audio/webm" }), "audio.webm");
          if (provider === "xai") {
            // xAI STT does not accept a model field; language only when in supported set
            if (language && XAI_STT_LANGUAGES.has(language)) {
              formData.append("language", language);
              formData.append("format", "true");
            }
          } else {
            formData.append("model", model);
            if (language) formData.append("language", language);
          }
          const headers = {};
          if (provider === "mistral") {
            headers["x-api-key"] = apiKey;
          } else if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }

          const response = await proxyFetch(endpoint, { method: "POST", headers, body: formData });
          if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`${provider} API Error: ${response.status} ${errorText}`);
          }
          const data = await response.json();
          if (data?.text) {
            result = { text: data.text, source: provider, model };
          }
        }

        if (!result?.text) {
          return { success: false, error: "No transcription engine available" };
        }

        this.databaseManager.updateTranscriptionText(id, result.text, result.text);
        this.databaseManager.updateTranscriptionStatus(id, "completed");
        const providerName = result.source || "local";
        const modelName = result.model || null;
        const existingRow = this.databaseManager.getTranscriptionById(id);
        this.databaseManager.updateTranscriptionAudio(id, {
          hasAudio: 1,
          audioDurationMs: existingRow?.audio_duration_ms ?? null,
          provider: providerName,
          model: modelName,
        });
        const updated = this.databaseManager.getTranscriptionById(id);
        if (updated) {
          setImmediate(() => {
            this.broadcastToWindows("transcription-updated", updated);
          });
        }
        return { success: true, transcription: updated };
      } catch (error) {
        debugLogger.error(
          "Retry transcription failed",
          { id, error: error.message, code: error.code },
          "audio-storage"
        );
        if (error.code) {
          return { success: false, error: error.message, code: error.code, ...error };
        }
        return { success: false, error: error.message };
      }
    });

    let meetingTranscriptionStartInProgress = false;
    // A Stop still landing its last finals. A start waits for it, so a new
    // recording never takes over a session whose finals are still being read.
    let meetingStopInFlight = null;
    let meetingTranscriptionPrepareInProgress = false;
    // Meeting streams a prepare opened that no start has claimed yet: warm,
    // and closed when the Conversations key changes (dropStaleWarmStreams).
    let meetingStreamsWarm = false;
    let meetingTranscriptionPreparePromise = null;

    const DUPLICATE_TRANSCRIPT_WINDOW_MS = 6000;
    const DUPLICATE_TRANSCRIPT_MERGE_LIMIT = 3;
    const STREAMING_RISKY_MIC_SEGMENT_HOLDBACK_MS = 3000;
    const LOCAL_MEETING_CHUNK_INTERVAL_MS = 5000;
    // Must outlast one local transcription cycle so a straddling remote
    // utterance's next-cycle system transcript can confirm buffered echo.
    const LOCAL_RISKY_MIC_SEGMENT_HOLDBACK_MS = LOCAL_MEETING_CHUNK_INTERVAL_MS + 1000;
    const RACING_MIC_RETRACT_WINDOW_MS = 4000;

    const buildNearbyTranscriptCandidates = (
      targetSource,
      timestamp,
      { extraSegment = null } = {}
    ) => {
      const relevant = meetingDiarizationSegments.filter(
        (candidate) =>
          candidate.source === targetSource && candidate.timestamp != null && candidate.text
      );

      return buildMergedCandidates({
        segments: relevant,
        timestamp,
        windowMs: DUPLICATE_TRANSCRIPT_WINDOW_MS,
        mergeLimit: DUPLICATE_TRANSCRIPT_MERGE_LIMIT,
        extraSegment,
      });
    };

    const hasNearbyTranscriptMatch = (targetSource, text, timestamp, options = {}) => {
      if (!text) return false;

      const matcher = options.relaxed ? transcriptsLooselyOverlap : transcriptsOverlap;
      const candidates = buildNearbyTranscriptCandidates(targetSource, timestamp, options);
      for (const candidateText of candidates) {
        if (matcher(text, candidateText)) {
          return true;
        }
      }

      return false;
    };

    const shouldSkipDuplicateMicSegment = (text, timestamp, suppression = null) => {
      if (suppression?.likelyRenderBleed || suppression?.hasBleedEvidence) {
        if (hasNearbyTranscriptMatch("system", text, timestamp)) {
          return true;
        }
      }

      if (suppression?.reason === "double_talk") {
        return hasNearbyTranscriptMatch("system", text, timestamp, { relaxed: true });
      }

      return false;
    };

    const isWithinMeetingStartupWarmup = () =>
      meetingStartedAt != null && Date.now() - meetingStartedAt < MEETING_STARTUP_WARMUP_MS;

    const hasRiskyMicDuplicateProfile = (suppression = null) => {
      if (isWithinMeetingStartupWarmup()) {
        return true;
      }
      if (suppression?.systemSpeaking) {
        return true;
      }
      return (
        !!suppression &&
        (suppression.reason === "double_talk" ||
          suppression.hasBleedEvidence ||
          suppression.likelyRenderBleed)
      );
    };

    const removeRacingMicEntriesFor = (systemText, systemTimestamp) => {
      const removed = [];
      for (let i = meetingDiarizationSegments.length - 1; i >= 0; i -= 1) {
        const candidate = meetingDiarizationSegments[i];
        if (candidate.source !== "mic" || candidate.timestamp == null) continue;
        if (systemTimestamp != null) {
          const windowMs =
            candidate.hasBleedEvidence || candidate.likelyRenderBleed
              ? DUPLICATE_TRANSCRIPT_WINDOW_MS
              : RACING_MIC_RETRACT_WINDOW_MS;
          if (!isWithinRetractWindow({ candidate, systemTimestamp, windowMs })) {
            if (candidate.timestamp < systemTimestamp - DUPLICATE_TRANSCRIPT_WINDOW_MS) break;
            continue;
          }
        }
        const hasMicDuplicateRisk =
          candidate.likelyRenderBleed ||
          candidate.hasBleedEvidence ||
          candidate.suppressionReason === "double_talk";
        const overlapsSystem = hasNearbyTranscriptMatch(
          "system",
          candidate.text,
          candidate.timestamp,
          {
            extraSegment: {
              text: systemText,
              timestamp: systemTimestamp,
            },
            relaxed: candidate.suppressionReason === "double_talk",
          }
        );
        if (hasMicDuplicateRisk && overlapsSystem) {
          meetingDiarizationSegments.splice(i, 1);
          removed.push(candidate);
        }
      }
      return removed;
    };

    const appendMeetingLocalTranscript = (text) => {
      if (!text) return;
      meetingLocalTranscript += `${meetingLocalTranscript ? " " : ""}${text}`;
    };

    // Held-back mic segments are appended at release time, so insertion order
    // is not spoken order.
    const buildOrderedTranscriptText = (segments) =>
      segments
        .slice()
        .sort((left, right) => (left.timestamp ?? 0) - (right.timestamp ?? 0))
        .map((segment) => segment.text)
        .join(" ")
        .trim();

    const storeMeetingDiarizationSegment = (text, source, timestamp, micSuppression = null) => {
      meetingDiarizationSegments.push({
        text,
        source,
        timestamp,
        committedAt: Date.now(),
        suppressionReason: source === "mic" ? micSuppression?.reason || null : null,
        hasBleedEvidence: source === "mic" ? !!micSuppression?.hasBleedEvidence : false,
        likelyRenderBleed: source === "mic" ? !!micSuppression?.likelyRenderBleed : false,
      });
    };

    const sendMeetingFinalSegment = ({
      text,
      source,
      timestamp,
      timing = null,
      micSuppression = null,
      send = null,
      includeInLocalTranscript = false,
    }) => {
      if (includeInLocalTranscript) {
        appendMeetingLocalTranscript(text);
      }

      storeMeetingDiarizationSegment(text, source, timestamp, micSuppression);

      if (send) {
        send("meeting-transcription-segment", {
          text,
          source,
          type: "final",
          timestamp,
          // Its place in a room's recording, for the speaker pass.
          ...(timing ? { startMs: timing.startMs, endMs: timing.endMs } : {}),
        });
      }
    };

    function flushPendingMicFinals(force = false) {
      if (meetingPendingMicFinals.length === 0) {
        if (meetingPendingMicFinalTimer) {
          clearTimeout(meetingPendingMicFinalTimer);
          meetingPendingMicFinalTimer = null;
        }
        return;
      }

      const { deferred, duplicates, releases } = partitionPendingMicFinals({
        pending: meetingPendingMicFinals,
        now: Date.now(),
        force,
        isDuplicate: (entry) =>
          shouldSkipDuplicateMicSegment(entry.text, entry.timestamp, entry.micSuppression),
      });

      meetingPendingMicFinals = deferred;
      schedulePendingMicFinalFlush();

      for (const pending of duplicates) {
        debugLogger.debug(
          "Dropping buffered mic segment after system context confirmed duplicate",
          {
            text: pending.text.slice(0, 80),
            averageCorrelation: pending.micSuppression?.averageCorrelation?.toFixed(3),
            averageResidual: pending.micSuppression?.averageResidual?.toFixed(3),
          }
        );
      }

      for (const pending of releases) {
        debugLogger.debug(
          pending.micSuppression?.hasBleedEvidence
            ? "Releasing bleed-flagged mic segment after holdback (no transcript match)"
            : "Releasing buffered mic segment after duplicate holdback",
          {
            text: pending.text.slice(0, 80),
            holdbackMs: pending.holdbackMs,
            reason: pending.micSuppression?.reason,
            averageCorrelation: pending.micSuppression?.averageCorrelation?.toFixed(3),
            averageResidual: pending.micSuppression?.averageResidual?.toFixed(3),
          }
        );
        pending.emit();
      }
    }

    const schedulePendingMicFinalFlush = () => {
      if (meetingPendingMicFinalTimer) {
        clearTimeout(meetingPendingMicFinalTimer);
        meetingPendingMicFinalTimer = null;
      }

      if (meetingPendingMicFinals.length === 0) {
        return;
      }

      const nextDelay = Math.max(0, meetingPendingMicFinals[0].releaseAt - Date.now());
      meetingPendingMicFinalTimer = setTimeout(() => {
        meetingPendingMicFinalTimer = null;
        flushPendingMicFinals();
      }, nextDelay);
    };

    const resetPendingMicFinals = () => {
      meetingPendingMicFinals = [];
      if (meetingPendingMicFinalTimer) {
        clearTimeout(meetingPendingMicFinalTimer);
        meetingPendingMicFinalTimer = null;
      }
    };

    const removePendingMicFinalsFor = (systemText, systemTimestamp) => {
      const removed = [];
      meetingPendingMicFinals = meetingPendingMicFinals.filter((candidate) => {
        const overlapsSystem = hasNearbyTranscriptMatch(
          "system",
          candidate.text,
          candidate.timestamp,
          {
            extraSegment: {
              text: systemText,
              timestamp: systemTimestamp,
            },
            relaxed: candidate.micSuppression?.reason === "double_talk",
          }
        );
        if (!overlapsSystem) {
          return true;
        }
        removed.push(candidate);
        return false;
      });
      schedulePendingMicFinalFlush();
      return removed;
    };

    const queuePendingMicFinal = ({ text, timestamp, micSuppression, holdbackMs, emit }) => {
      meetingPendingMicFinals.push({
        text,
        timestamp,
        micSuppression,
        holdbackMs,
        releaseAt: Date.now() + holdbackMs,
        emit,
      });
      meetingPendingMicFinals.sort((left, right) => left.releaseAt - right.releaseAt);
      schedulePendingMicFinalFlush();
    };

    const captureMeetingDiarizationState = async () => {
      const diarizationPcmPath = meetingDiarizationPath;
      const diarizationSegments = meetingDiarizationSegments;
      const diarizationStartedAt = meetingDiarizationStartedAt;
      if (meetingDiarizationStream) {
        await new Promise((resolve) => meetingDiarizationStream.end(resolve));
        meetingDiarizationStream = null;
      }
      meetingDiarizationPath = null;
      meetingDiarizationStartedAt = null;
      meetingDiarizationSegments = [];
      return { diarizationPcmPath, diarizationSegments, diarizationStartedAt };
    };

    const attachMeetingStreamingHandlers = (streaming, win, source) => {
      const send = (channel, data) => {
        if (!win || win.isDestroyed()) {
          debugLogger.error("Meeting segment send failed: window unavailable", {
            channel,
            source,
            winExists: !!win,
          });
          return;
        }
        win.webContents.send(channel, data);
      };

      streaming.onPartialTranscript = (text) => {
        if (source === "mic" && meetingEchoLeakDetector.isMicProbablyRenderBleed()) {
          send("meeting-transcription-segment", { text: "", source, type: "partial" });
          return;
        }

        send("meeting-transcription-segment", { text, source, type: "partial" });
      };
      if (source === "mic") {
        // Where each turn sits in a room's recording, for its speaker pass.
        streaming.recordingNowMs = () => meetingRoomCloud?.recordedMs ?? null;
      }
      streaming.onFinalTranscript = (text, timestamp, timing = null) => {
        const segments = streaming.completedSegments;
        const latestSegment = segments.length > 0 ? segments[segments.length - 1] : text;
        let micSuppression = null;
        if (source === "mic") {
          micSuppression = shouldSuppressMicTranscriptSegment(timestamp, Date.now());
          if (micSuppression.suppress) {
            debugLogger.debug("Suppressing contaminated mic segment", {
              reason: micSuppression.reason,
              averageCorrelation: micSuppression.averageCorrelation?.toFixed(3),
              averageResidual: micSuppression.averageResidual?.toFixed(3),
              text: latestSegment.slice(0, 80),
            });
            send("meeting-transcription-segment", { text: "", source, type: "partial" });
            return;
          }

          if (shouldSkipDuplicateMicSegment(latestSegment, timestamp, micSuppression)) {
            debugLogger.debug("Skipping duplicate mic segment that matches recent system audio", {
              text: latestSegment.slice(0, 80),
              averageCorrelation: micSuppression.averageCorrelation?.toFixed(3),
              averageResidual: micSuppression.averageResidual?.toFixed(3),
            });
            send("meeting-transcription-segment", { text: "", source, type: "partial" });
            return;
          }
        }

        if (source === "system") {
          const pending = removePendingMicFinalsFor(latestSegment, timestamp);
          if (pending.length > 0) {
            debugLogger.debug("Dropping buffered mic segments after system transcript arrived", {
              count: pending.length,
              text: latestSegment.slice(0, 80),
            });
          }

          const retracted = removeRacingMicEntriesFor(latestSegment, timestamp);
          for (const stale of retracted) {
            send("meeting-transcription-segment", {
              text: stale.text,
              source: "mic",
              type: "retract",
              timestamp: stale.timestamp,
            });
          }
        }

        debugLogger.debug("Meeting segment sending to renderer", {
          source,
          text: latestSegment.slice(0, 80),
          segmentCount: segments.length,
          micCorrelation: micSuppression?.averageCorrelation?.toFixed(3),
          micSuppressionReason: micSuppression?.reason,
          micHasBleedEvidence: micSuppression?.hasBleedEvidence,
          micLikelyRenderBleed: micSuppression?.likelyRenderBleed,
          systemSpeaking: micSuppression?.systemSpeaking,
        });
        if (source === "mic" && hasRiskyMicDuplicateProfile(micSuppression)) {
          debugLogger.debug("Buffering risky mic segment before renderer commit", {
            text: latestSegment.slice(0, 80),
            holdbackMs: STREAMING_RISKY_MIC_SEGMENT_HOLDBACK_MS,
            reason: micSuppression?.reason,
            hasBleedEvidence: micSuppression?.hasBleedEvidence,
          });
          send("meeting-transcription-segment", { text: "", source, type: "partial" });
          queuePendingMicFinal({
            text: latestSegment,
            timestamp,
            micSuppression,
            holdbackMs: STREAMING_RISKY_MIC_SEGMENT_HOLDBACK_MS,
            emit: () =>
              sendMeetingFinalSegment({
                text: latestSegment,
                source,
                timestamp,
                timing,
                micSuppression,
                send,
              }),
          });
          return;
        }

        sendMeetingFinalSegment({
          text: latestSegment,
          source,
          timestamp,
          timing,
          micSuppression,
          send,
        });
      };
      streaming.onError = (error) => {
        send("meeting-transcription-error", error.message);
      };
      streaming.onSessionExpired = () => reconnectMeetingStreams();
      if (streaming instanceof OpenAIRealtimeStreaming) {
        streaming.shouldRecover = () =>
          !!meetingConnectionOptions &&
          meetingStartedAt !== null &&
          !meetingStopInFlight &&
          !meetingReconnecting &&
          (source === "mic" ? this._meetingMicStreaming : this._meetingSystemStreaming) ===
            streaming;
      }
    };

    const reconnectMeetingStreams = async () => {
      if (meetingReconnecting || meetingLocalMode) return;

      const options = meetingConnectionOptions;
      const win = meetingConnectionWin;
      if (!options || !win || win.isDestroyed()) {
        debugLogger.error("Cannot reconnect meeting streams: missing connection context");
        return;
      }

      if (meetingReconnectCount >= MAX_MEETING_RECONNECTS) {
        debugLogger.error("Meeting reconnect limit reached", { count: meetingReconnectCount });
        win.webContents.send(
          "meeting-transcription-error",
          "Session reconnect limit reached. Please stop and restart the recording."
        );
        return;
      }

      meetingReconnecting = true;
      meetingReconnectCount++;

      const StreamingClass =
        STREAMING_CLIENT_BY_PROVIDER[options.provider] ?? OpenAIRealtimeStreaming;

      const oldMic = this._meetingMicStreaming;
      const oldSystem = this._meetingSystemStreaming;

      // Swap fresh instances in before the token fetch so audio arriving during
      // the swap lands in their pre-connect buffers instead of a dead socket.
      const newMic = new StreamingClass();
      newMic.beginConnecting?.();
      attachMeetingStreamingHandlers(newMic, win, "mic");
      this._meetingMicStreaming = newMic;
      let newSystem = null;
      if (oldSystem) {
        newSystem = new StreamingClass();
        newSystem.beginConnecting?.();
        attachMeetingStreamingHandlers(newSystem, win, "system");
        this._meetingSystemStreaming = newSystem;
      }

      debugLogger.info("Reconnecting meeting streams", {
        attempt: meetingReconnectCount,
        maxAttempts: MAX_MEETING_RECONNECTS,
      });

      const tokenEvent = { sender: win.webContents };
      try {
        const connectOpts = {
          model: options.model,
          language: options.language,
          preconfigured: options.mode !== "byok",
          environment: options.environment,
          tenant: options.tenant,
          keyterms: options.keyterms,
          sampleRate: MEETING_STREAM_SAMPLE_RATE,
        };

        let pairs;
        if (newSystem) {
          const secrets = await fetchRealtimeToken(tokenEvent, options, {
            streams: 2,
            feature: "conversations",
          });
          pairs = [
            { streaming: newMic, secret: secrets[0] },
            { streaming: newSystem, secret: secrets[1] },
          ];
        } else {
          pairs = [
            {
              streaming: newMic,
              secret: await fetchRealtimeToken(tokenEvent, options, { feature: "conversations" }),
            },
          ];
        }

        await Promise.all(
          pairs.map(({ streaming, secret }) =>
            streaming.connect({ apiKey: secret, token: secret, ...connectOpts })
          )
        );

        if (meetingConnectionOptions !== options) {
          // Recording stopped while the reconnect was in flight.
          for (const { streaming } of pairs) streaming.disconnect().catch(() => {});
          oldMic?.disconnect().catch(() => {});
          oldSystem?.disconnect().catch(() => {});
          return;
        }

        oldMic?.disconnect().catch(() => {});
        oldSystem?.disconnect().catch(() => {});

        debugLogger.info("Meeting streams reconnected", { attempt: meetingReconnectCount });
      } catch (error) {
        debugLogger.error("Meeting stream reconnect failed", {
          error: error.message,
          attempt: meetingReconnectCount,
        });
        newMic.disconnect().catch(() => {});
        newSystem?.disconnect().catch(() => {});
        if (meetingConnectionOptions === options) {
          // A proactive reconnect leaves the old connections open; restore them
          // so transcription continues until the hard limit retries this path.
          this._meetingMicStreaming = oldMic;
          this._meetingSystemStreaming = oldSystem;
          if (!win.isDestroyed()) {
            win.webContents.send("meeting-transcription-error", error.message);
          }
        } else {
          oldMic?.disconnect().catch(() => {});
          oldSystem?.disconnect().catch(() => {});
        }
      } finally {
        meetingReconnecting = false;
      }
    };

    // `feature` is whose OpenAI key pays for the stream: a conversation's or a
    // dictation's, each the key chosen for it (helpers/apiKeys.mjs).
    const fetchRealtimeToken = async (event, options, { streams, feature = null } = {}) => {
      const dual = (factory) => (streams === 2 ? Promise.all([factory(), factory()]) : factory());

      if (options.provider === "assemblyai-realtime") {
        if (options.mode === "byok") {
          const apiKey = this.environmentManager.getAssemblyAIKey();
          if (!apiKey) {
            throw new Error("No AssemblyAI API key configured. Add your key in Settings.");
          }
          return dual(async () => {
            const response = await proxyFetch(
              "https://streaming.assemblyai.com/v3/token?expires_in_seconds=60",
              { headers: { Authorization: apiKey } }
            );
            if (!response.ok) {
              const err = await response.json().catch(() => ({}));
              throw new Error(err.error || `AssemblyAI token request failed: ${response.status}`);
            }
            const data = await response.json();
            if (!data.token) throw new Error("No AssemblyAI token received");
            return data.token;
          });
        }
        throw new Error("AssemblyAI realtime requires a bring-your-own-key API key.");
      }

      if (options.provider === "deepgram-realtime") {
        if (options.mode === "byok") {
          const apiKey = this.environmentManager.getDeepgramKey();
          if (!apiKey) {
            throw new Error("No Deepgram API key configured. Add your key in Settings.");
          }
          return streams === 2 ? [apiKey, apiKey] : apiKey;
        }
        throw new Error("Deepgram realtime requires a bring-your-own-key API key.");
      }

      if (options.provider === "tinfoil-realtime") {
        const apiKey = this.environmentManager.getTinfoilKey();
        if (!apiKey) {
          const err = new Error("No Tinfoil API key configured. Add your key in Settings.");
          err.code = "NO_API";
          throw err;
        }
        return streams === 2 ? [apiKey, apiKey] : apiKey;
      }

      if (options.mode === "byok") {
        const apiKey = this.environmentManager.getProviderKey("openai", feature);
        if (!apiKey) throw new Error("No OpenAI API key configured. Add your key in Settings.");
        return streams === 2 ? [apiKey, apiKey] : apiKey;
      }

      throw new Error("OpenAI realtime requires a bring-your-own-key API key.");
    };

    const getMeetingSystemAudioCapabilityMode = () => {
      if (this.audioTapManager?.isSupported()) return "native";
      if (process.platform === "win32") return "loopback";
      if (process.platform === "linux") return "loopback";
      return "unsupported";
    };

    const getMeetingSystemAudioMode = () => getMeetingSystemAudioCapabilityMode();

    const getMeetingSystemAudioPlan = async () => {
      const mode = getMeetingSystemAudioMode();
      if (mode === "unsupported") {
        return { mode, strategy: "unsupported" };
      }

      if (mode === "native") {
        return { mode, strategy: "native" };
      }

      if (process.platform === "linux") {
        const linuxAccess = await getLinuxSystemAudioAccess();
        return {
          mode: linuxAccess.mode,
          strategy: linuxAccess.strategy || "unsupported",
        };
      }

      if (process.platform === "win32") {
        const windowsAccess = await getWindowsSystemAudioAccess();
        return { mode: windowsAccess.mode, strategy: windowsAccess.strategy };
      }

      // Unreachable today (loopback implies win32 or linux, both handled
      // above), but callers destructure the result, so never return undefined.
      return { mode, strategy: "unsupported" };
    };

    const isMeetingStreamingConnected = (systemAudioMode = getMeetingSystemAudioCapabilityMode()) =>
      !!this._meetingMicStreaming?.isConnected &&
      (systemAudioMode === "unsupported" || !!this._meetingSystemStreaming?.isConnected);

    const connectRealtimeStreaming = async (event, options) => {
      if (this._meetingMicStreaming?.isConnected) {
        await this._meetingMicStreaming.disconnect();
      }
      if (this._meetingSystemStreaming?.isConnected) {
        await this._meetingSystemStreaming.disconnect();
      }
      this._meetingMicStreaming = null;
      this._meetingSystemStreaming = null;
      const win = BrowserWindow.fromWebContents(event.sender);

      const connectOpts = {
        model: options.model,
        language: options.language,
        preconfigured: options.mode !== "byok",
        environment: options.environment,
        tenant: options.tenant,
        keyterms: options.keyterms,
        sampleRate: MEETING_STREAM_SAMPLE_RATE,
      };
      const { mode: systemAudioMode } = await getMeetingSystemAudioPlan();
      let pairs;
      if (systemAudioMode !== "unsupported") {
        const secrets = await fetchRealtimeToken(event, options, {
          streams: 2,
          feature: "conversations",
        });
        pairs = [
          { ref: "_meetingMicStreaming", secret: secrets[0], source: "mic" },
          { ref: "_meetingSystemStreaming", secret: secrets[1], source: "system" },
        ];
      } else {
        pairs = [
          {
            ref: "_meetingMicStreaming",
            secret: await fetchRealtimeToken(event, options, { feature: "conversations" }),
            source: "mic",
          },
        ];
      }
      // The Conversations key these streams hold, to close them warm when it changes.
      this._meetingStreamsKey =
        options.mode === "byok" && options.provider === "openai-realtime"
          ? pairs[0].secret
          : undefined;

      const StreamingClass =
        STREAMING_CLIENT_BY_PROVIDER[options.provider] ?? OpenAIRealtimeStreaming;
      for (const { ref, source } of pairs) {
        this[ref] = new StreamingClass();
        attachMeetingStreamingHandlers(this[ref], win, source);
      }

      await Promise.all(
        pairs.map(({ ref, secret }) =>
          this[ref].connect({ apiKey: secret, token: secret, ...connectOpts })
        )
      );

      return win;
    };

    const MEETING_MIC_REFERENCE_ALIGNMENT_MS = 320;
    const MEETING_STARTUP_WARMUP_MS = 1500;
    const MEETING_MIC_BLEED_RMS_CEILING = 0.018;
    const MEETING_MIC_BLEED_PEAK_CEILING = 0.07;
    const MEETING_MIC_BLEED_LOOKBACK_MS = 500;
    const MEETING_MIC_STATS_LOG_LIMIT = 200;
    let meetingMicStatsLogCount = 0;
    let meetingStartedAt = null;
    // A conversation is being recorded: the speed check waits for its end.
    this.isMeetingActive = () => meetingStartedAt !== null;
    let meetingSendCounts = { mic: 0, system: 0 };
    const meetingEchoLeakDetector = new MeetingEchoLeakDetector();
    let meetingReconnecting = false;
    let meetingReconnectCount = 0;
    const MAX_MEETING_RECONNECTS = 5;
    let meetingConnectionOptions = null;
    let meetingConnectionWin = null;

    const fs = require("fs");
    let meetingDiarizationStream = null;
    let meetingDiarizationPath = null;
    let meetingDiarizationStartedAt = null;
    let meetingDiarizationSegments = [];
    let meetingLiveSpeakerActive = false;
    let meetingLiveSpeakerState = null;
    let meetingLiveSpeakerStartedAt = null;
    let meetingReclusterTimer = null;
    let meetingSpeakerRemapper = (id) => id;

    const createSpeakerRemapper = (maxSpeakers) => {
      const cap = Math.max(1, Math.floor(maxSpeakers) || 1);
      const map = new Map();
      return (internalId) => {
        if (!internalId) return internalId;
        const existing = map.get(internalId);
        if (existing !== undefined) return existing;
        const index = map.size < cap ? map.size : cap - 1;
        const label = `speaker_${index}`;
        map.set(internalId, label);
        return label;
      };
    };

    let meetingLocalMode = false;
    let meetingLocalBuffers = { mic: [], system: [] };
    let meetingLocalTimer = null;
    let meetingLocalWin = null;
    let meetingLocalTranscript = "";
    let meetingLocalProvider = null;
    let meetingLocalModel = null;
    let meetingLocalLanguage = null;
    let meetingLocalTranscribing = false;
    // An in-person conversation recorded locally: its audio cut where people
    // pause rather than every 5 s, and kept on disk for the speaker pass after
    // Stop. Null for every other kind of recording.
    let meetingInRoom = null;
    // A room on the cloud route: its own lines and voices for the speaker
    // pass, and the recording's clock the cloud's turns are placed on
    // (roomCloudVoices.mjs). The local route's session does this itself.
    let meetingRoomCloud = null;
    /** Numbers each in-room session, so a late event of an old one is told apart. */
    let meetingInRoomSessions = 0;
    let meetingPendingMicChunks = [];
    // True only while this recording captures native system audio. The mic
    // then waits MEETING_MIC_REFERENCE_ALIGNMENT_MS so the echo check can see
    // the matching system audio. A room recording has no system audio, so a
    // wait there only delays the transcript.
    let meetingMicWaitsForSystem = false;
    let meetingPendingMicFinals = [];
    let meetingPendingMicFinalTimer = null;
    let meetingAecEnabled = false;
    let meetingOneOnOneAttendee = null;
    let meetingOneOnOneProfileBound = false;
    let meetingNoteId = null;

    const getLiveSpeakerProfiles = () => {
      const attendees = this._getNoteNonSelfParticipants(meetingNoteId);
      const attendeeEmails = new Set();
      for (const p of attendees) {
        const email = (p.email || "").toLowerCase().trim();
        if (email) attendeeEmails.add(email);
      }
      if (attendeeEmails.size === 0) return [];
      return this.databaseManager
        .getSpeakerProfiles(true)
        .filter((p) => p.email && attendeeEmails.has(p.email.toLowerCase()));
    };
    const shouldSuppressMicTranscriptSegment = (startedAt, endedAt = Date.now()) =>
      meetingEchoLeakDetector.shouldSuppressMicSegment(startedAt, endedAt);

    const resolveOneOnOneAttendeeForNote = (noteId) => {
      if (!noteId) return null;
      try {
        const note = this.databaseManager.getNote(noteId);
        return this._resolveOneOnOneOtherParticipant(note?.participants);
      } catch (_) {
        return null;
      }
    };

    const resolveDiarizationEnabled = () =>
      (this.activeMeetingSpeakerConfig?.enabled ?? this.speakerDiarizationEnabled) !== false;

    const resolveSessionMaxSpeakers = () => {
      const count = this.activeMeetingSpeakerConfig?.expectedCount;
      const total = count ? Math.min(count, MAX_SPEAKER_COUNT) : DEFAULT_EXPECTED_SPEAKER_COUNT;
      return Math.max(1, total - 1);
    };

    const bindOneOnOneAttendeeToSpeaker = (speakerId) => {
      if (!meetingOneOnOneAttendee || meetingOneOnOneProfileBound || !speakerId) return;
      if (!resolveDiarizationEnabled()) return;
      const embedding = liveSpeakerIdentifier.getSpeakerEmbedding(speakerId);
      if (!embedding) return;
      try {
        const buffer = Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength);
        const profile = this.databaseManager.upsertSpeakerProfile(
          meetingOneOnOneAttendee.displayName,
          meetingOneOnOneAttendee.email,
          buffer
        );
        liveSpeakerIdentifier.mapSpeaker(
          speakerId,
          profile.id,
          meetingOneOnOneAttendee.displayName,
          null
        );
        meetingOneOnOneProfileBound = true;
      } catch (error) {
        debugLogger.warn(
          "1-on-1 attendee profile binding failed",
          { error: error.message },
          "speaker"
        );
      }
    };

    const dispatchMeetingAudioBuffer = (buffer, source) => {
      if (meetingLocalMode) {
        if (meetingInRoom && source === "mic") {
          feedInRoomAudio(buffer);
          return;
        }
        meetingLocalBuffers[source].push(buffer);
        return;
      }

      const streaming = source === "mic" ? this._meetingMicStreaming : this._meetingSystemStreaming;
      if (!streaming) {
        if (meetingSendCounts[source] === 0) {
          debugLogger.error("Meeting audio send: no streaming instance", { source });
        }
        return;
      }

      let outbound = buffer;
      if (source === "mic" && buffer.length >= 2) {
        const samples = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length >> 1);
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < samples.length; i++) {
          const n = samples[i] / 0x7fff;
          sumSq += n * n;
          const abs = n < 0 ? -n : n;
          if (abs > peak) peak = abs;
        }
        const rms = Math.sqrt(sumSq / samples.length);
        const systemSpeaking = meetingEchoLeakDetector.isSystemSpeaking(
          Date.now() - MEETING_MIC_BLEED_LOOKBACK_MS
        );
        if (rms < 0.0015 && peak < 0.05) {
          outbound = Buffer.alloc(buffer.length);
        } else if (
          rms < MEETING_MIC_BLEED_RMS_CEILING &&
          peak < MEETING_MIC_BLEED_PEAK_CEILING &&
          systemSpeaking
        ) {
          outbound = Buffer.alloc(buffer.length);
        }
        if (
          meetingMicStatsLogCount < MEETING_MIC_STATS_LOG_LIMIT &&
          (systemSpeaking || rms > 0.02)
        ) {
          meetingMicStatsLogCount += 1;
          debugLogger.debug("Meeting mic audio stats", {
            rms: rms.toFixed(4),
            peak: peak.toFixed(4),
            systemSpeaking,
            zeroed: outbound !== buffer,
          });
        }
      }

      const sent = streaming.sendAudio(outbound);
      meetingSendCounts[source]++;
      if (meetingSendCounts[source] <= 5 || meetingSendCounts[source] % 100 === 0) {
        debugLogger.debug("Meeting audio send", {
          source,
          bytes: buffer.length,
          sent,
          wsReady: streaming.ws?.readyState,
          totalSent: streaming.audioBytesSent,
          count: meetingSendCounts[source],
        });
      }
    };

    const stopMeetingAec = async () => {
      meetingAecEnabled = false;
      if (this.meetingAecManager) {
        await this.meetingAecManager.stop().catch(() => {});
      }
    };

    const startMeetingAec = async (systemAudioMode) => {
      meetingAecEnabled = false;
      if (systemAudioMode === "unsupported" || !this.meetingAecManager?.isAvailable()) {
        return false;
      }

      const started = await this.meetingAecManager
        .start({
          onMicChunk: (chunk) => {
            dispatchMeetingAudioBuffer(chunk, "mic");
          },
          onError: (error) => {
            debugLogger.warn("Meeting AEC helper disabled", { error: error.message }, "meeting");
            meetingAecEnabled = false;
            void this.meetingAecManager.stop().catch(() => {});
          },
          onWarning: (warning) => {
            debugLogger.debug("Meeting AEC helper warning", warning, "meeting");
          },
        })
        .catch((error) => {
          debugLogger.warn("Meeting AEC helper start failed", { error: error.message }, "meeting");
          return false;
        });

      meetingAecEnabled = !!started;
      if (meetingAecEnabled) {
        debugLogger.info("Meeting AEC helper started", { systemAudioMode }, "meeting");
      }
      return meetingAecEnabled;
    };

    const flushPendingMeetingMicChunks = (force = false) => {
      if (!meetingPendingMicChunks.length) {
        return;
      }

      const now = Date.now();
      while (meetingPendingMicChunks.length > 0) {
        const next = meetingPendingMicChunks[0];
        if (!force && now - next.queuedAt < MEETING_MIC_REFERENCE_ALIGNMENT_MS) {
          break;
        }

        meetingPendingMicChunks.shift();
        const analysis = meetingEchoLeakDetector.analyzeMicChunk(next.buffer);
        if (next.analysisOnly) {
          continue;
        }
        if (analysis?.shouldMute && !meetingAecEnabled) {
          if (!meetingLocalMode) {
            dispatchMeetingAudioBuffer(Buffer.alloc(next.buffer.length), "mic");
          }
          continue;
        }

        dispatchMeetingAudioBuffer(next.buffer, "mic");
      }
    };

    const setMeetingMicWaitsForSystem = (systemAudioMode) => {
      meetingMicWaitsForSystem = systemAudioMode === "native";
      if (!meetingMicWaitsForSystem) {
        // Release anything still held, so it goes out before newer chunks.
        flushPendingMeetingMicChunks(true);
      }
    };

    const processMeetingMicWithAec = (buffer) => {
      if (!meetingAecEnabled) {
        return false;
      }

      const sent = this.meetingAecManager?.processMicBuffer(buffer);
      if (sent) {
        meetingPendingMicChunks.push({
          buffer,
          queuedAt: Date.now(),
          analysisOnly: true,
        });
        flushPendingMeetingMicChunks();
        return true;
      }

      meetingAecEnabled = false;
      return false;
    };

    const stopLiveSpeakerIdentification = async () => {
      if (!meetingLiveSpeakerActive) {
        return null;
      }

      if (meetingReclusterTimer) {
        clearInterval(meetingReclusterTimer);
        meetingReclusterTimer = null;
      }

      meetingLiveSpeakerActive = false;
      meetingLiveSpeakerState = await liveSpeakerIdentifier.stop();
      return meetingLiveSpeakerState;
    };

    const startLiveSpeakerIdentification = async (win, systemAudioMode) => {
      await stopLiveSpeakerIdentification();

      if (systemAudioMode !== "native" || !liveSpeakerIdentifier.isAvailable()) {
        return false;
      }

      const diarizationEnabled = resolveDiarizationEnabled();
      if (!diarizationEnabled) {
        return false;
      }

      meetingLiveSpeakerState = null;
      meetingLiveSpeakerStartedAt = Date.now();
      meetingSpeakerRemapper = createSpeakerRemapper(resolveSessionMaxSpeakers());
      const started = await liveSpeakerIdentifier.start(
        (identification) => {
          if (!win || win.isDestroyed()) {
            return;
          }

          const publicSpeakerId = meetingSpeakerRemapper(identification.speakerId);
          bindOneOnOneAttendeeToSpeaker(publicSpeakerId);

          const displayName = meetingOneOnOneAttendee
            ? meetingOneOnOneAttendee.displayName
            : identification.displayName;

          const startTime = Math.max(
            meetingLiveSpeakerStartedAt || 0,
            (meetingLiveSpeakerStartedAt || 0) + identification.startTime * 1000
          );
          const endTime = Math.max(
            startTime,
            (meetingLiveSpeakerStartedAt || 0) + identification.endTime * 1000
          );
          const enrichedIdentification = {
            ...identification,
            speakerId: publicSpeakerId,
            displayName,
            startTime,
            endTime,
          };

          win.webContents.send("meeting-speaker-identified", enrichedIdentification);

          for (const seg of meetingDiarizationSegments) {
            if (
              seg.source === "system" &&
              seg.timestamp != null &&
              seg.timestamp >= startTime &&
              seg.timestamp <= endTime &&
              (!seg.speaker || seg.speakerIsPlaceholder)
            ) {
              applyConfirmedSpeaker(seg, {
                speaker: publicSpeakerId,
                speakerName: displayName || seg.speakerName,
                speakerIsPlaceholder: false,
              });
            }
          }
        },
        {
          getSpeakerProfiles: getLiveSpeakerProfiles,
          maxSpeakers: resolveSessionMaxSpeakers(),
          enabled: true,
        }
      );

      if (started) {
        meetingLiveSpeakerActive = true;
        meetingReclusterTimer = setInterval(async () => {
          if (!meetingLiveSpeakerActive || !win || win.isDestroyed()) return;

          const merges = await liveSpeakerIdentifier.recluster();
          if (!merges.length) return;

          const publicMerges = merges.map(({ keep, remove, displayName, similarity }) => ({
            keep: meetingSpeakerRemapper(keep),
            remove: meetingSpeakerRemapper(remove),
            displayName,
            similarity,
          }));
          for (const { keep, remove, displayName } of publicMerges) {
            if (keep === remove) continue;
            for (const seg of meetingDiarizationSegments) {
              if (seg.speaker === remove) {
                seg.speaker = keep;
                if (displayName) seg.speakerName = displayName;
              }
            }
          }

          win.webContents.send("meeting-speakers-merged", publicMerges);
        }, 30_000);
      } else {
        meetingLiveSpeakerStartedAt = null;
      }

      return started;
    };

    const transcribeLocalMeetingChunk = async (source) => {
      const chunks = meetingLocalBuffers[source];
      if (!chunks.length) return;

      const pcm24k = Buffer.concat(chunks);
      meetingLocalBuffers[source] = [];

      const pcm16k = downsample24kTo16k(pcm24k);

      const samples = new Int16Array(pcm16k.buffer, pcm16k.byteOffset, pcm16k.length / 2);
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < samples.length; i++) {
        const n = samples[i] / 0x7fff;
        sumSq += n * n;
        const abs = n < 0 ? -n : n;
        if (abs > peak) peak = abs;
      }
      const rms = Math.sqrt(sumSq / samples.length);
      if (rms < 0.0015 && peak < 0.05) {
        debugLogger.debug("Skipping silent meeting chunk", {
          source,
          rms: rms.toFixed(4),
          peak: peak.toFixed(4),
        });
        return;
      }

      if (
        source === "mic" &&
        rms < MEETING_MIC_BLEED_RMS_CEILING &&
        peak < MEETING_MIC_BLEED_PEAK_CEILING &&
        meetingEchoLeakDetector.isSystemSpeaking(Date.now() - LOCAL_MEETING_CHUNK_INTERVAL_MS)
      ) {
        debugLogger.debug("Skipping system-dominant mic chunk", {
          source,
          rms: rms.toFixed(4),
          peak: peak.toFixed(4),
        });
        return;
      }

      const wav = pcm16ToWav(pcm16k);

      try {
        let result;
        if (meetingLocalProvider === "nvidia") {
          result = await this.parakeetManager.transcribeLocalParakeet(wav, {
            model: meetingLocalModel,
          });
        } else {
          const vadOptions = this._resolveWhisperVadOptions("meeting");
          result = await this.whisperManager.transcribeLocalWhisper(wav, {
            model: meetingLocalModel,
            language: meetingLocalLanguage,
            ...vadOptions,
          });
        }

        if (result?.success && result.text?.trim()) {
          const text = result.text.trim();
          const segTimestamp = Date.now();
          let micSuppression = null;
          if (source === "mic") {
            const chunkDurationMs = (pcm24k.length / 2 / 24000) * 1000;
            micSuppression = shouldSuppressMicTranscriptSegment(
              segTimestamp - chunkDurationMs,
              segTimestamp
            );
            debugLogger.debug("Local meeting transcription candidate", {
              source,
              text: text.slice(0, 80),
              suppress: micSuppression.suppress,
              reason: micSuppression.reason,
              hasBleedEvidence: micSuppression.hasBleedEvidence,
              likelyRenderBleed: micSuppression.likelyRenderBleed,
              averageCorrelation: micSuppression.averageCorrelation?.toFixed(3),
              averageResidual: micSuppression.averageResidual?.toFixed(3),
            });
            if (micSuppression.suppress) {
              debugLogger.debug("Suppressing contaminated local mic segment", {
                reason: micSuppression.reason,
                averageCorrelation: micSuppression.averageCorrelation?.toFixed(3),
                averageResidual: micSuppression.averageResidual?.toFixed(3),
                text: text.slice(0, 80),
              });
              return;
            }

            if (shouldSkipDuplicateMicSegment(text, segTimestamp, micSuppression)) {
              debugLogger.debug("Skipping duplicate local mic segment that matches system audio", {
                text: text.slice(0, 80),
                averageCorrelation: micSuppression.averageCorrelation?.toFixed(3),
                averageResidual: micSuppression.averageResidual?.toFixed(3),
              });
              return;
            }
          } else {
            debugLogger.debug("Local meeting transcription candidate", {
              source,
              text: text.slice(0, 80),
            });
          }

          if (source === "system") {
            const pending = removePendingMicFinalsFor(text, segTimestamp);
            if (pending.length > 0) {
              debugLogger.debug(
                "Dropping buffered local mic segments after system transcript arrived",
                {
                  count: pending.length,
                  text: text.slice(0, 80),
                }
              );
            }

            const retracted = removeRacingMicEntriesFor(text, segTimestamp);
            for (const stale of retracted) {
              if (meetingLocalWin && !meetingLocalWin.isDestroyed()) {
                meetingLocalWin.webContents.send("meeting-transcription-segment", {
                  text: stale.text,
                  source: "mic",
                  type: "retract",
                  timestamp: stale.timestamp,
                });
              }
            }
          }

          const sendLocalSegment = (channel, payload) => {
            if (channel !== "meeting-transcription-segment") {
              return;
            }

            if (meetingLocalWin && !meetingLocalWin.isDestroyed()) {
              meetingLocalWin.webContents.send(channel, payload);
            }
          };

          if (source === "mic" && hasRiskyMicDuplicateProfile(micSuppression)) {
            debugLogger.debug("Buffering risky local mic segment before renderer commit", {
              text: text.slice(0, 80),
              holdbackMs: LOCAL_RISKY_MIC_SEGMENT_HOLDBACK_MS,
              reason: micSuppression?.reason,
              hasBleedEvidence: micSuppression?.hasBleedEvidence,
            });
            queuePendingMicFinal({
              text,
              timestamp: segTimestamp,
              micSuppression,
              holdbackMs: LOCAL_RISKY_MIC_SEGMENT_HOLDBACK_MS,
              emit: () =>
                sendMeetingFinalSegment({
                  text,
                  source,
                  timestamp: segTimestamp,
                  micSuppression,
                  send: sendLocalSegment,
                  includeInLocalTranscript: true,
                }),
            });
            return;
          }

          sendMeetingFinalSegment({
            text,
            source,
            timestamp: segTimestamp,
            micSuppression,
            send: sendLocalSegment,
            includeInLocalTranscript: true,
          });
        }
      } catch (error) {
        debugLogger.error("Local meeting transcription chunk failed", {
          source,
          error: error.message,
        });
        if (meetingLocalWin && !meetingLocalWin.isDestroyed()) {
          meetingLocalWin.webContents.send("meeting-transcription-error", error.message);
        }
      }
    };

    /**
     * An in-person conversation, transcribed where people pause.
     *
     * The 5 s timer cut the room mid-word: measured over nine LibriSpeech
     * conversations with the same `base` model, fixed 5 s windows 15.15% WER,
     * segments cut at pauses 6.17% (docs/dictation-accuracy.md). Each segment
     * goes out with its exact place in the recording (`startMs`/`endMs`), and
     * each closed segment's voice is computed at once, so the speakers can be
     * told apart over the whole conversation once it stops
     * (roomVoiceTracker.mjs). No audio of the room is written anywhere.
     *
     * While a segment is still open, its words so far go out as `partial`s
     * between the finals, never in their way (partialScheduler.mjs).
     *
     * Every partial and final also says where its audio ended, as the moment
     * that audio was heard (`audioEndedAt`), and main says when speech starts
     * and stops, so the renderer can show how far behind the text is
     * (transcriptLag.mjs). Only with partials: finals alone trail a whole turn
     * by design.
     */
    const startInRoomSegmenting = async () => {
      const { SpeechSegmenter, SAMPLE_RATE } = await import("./speechSegmenter.mjs");
      const { PartialScheduler } = await import("./partialScheduler.mjs");
      const { AudioClock, speechChanges } = await import("./transcriptLag.mjs");
      const { RoomAudioWindow } = await import("./roomAudioWindow.mjs");
      const { roomParakeetAudio } = await import("./roomParakeetAudio.mjs");
      const { RoomTranscriptionFallback } = await import("./roomTranscriptionFallback.mjs");
      const { SegmentActivityReporter, withLateRoomFinal } = await import("./segmentActivity.mjs");
      const { RoomVoiceTracker } = await import("./roomVoiceTracker.mjs");
      // A session still here was never stopped: it ends now, and nothing it
      // still reads reaches this one.
      if (meetingInRoom) abandonInRoomSession("replaced");
      const id = ++meetingInRoomSessions;
      const session = {
        id,
        model: meetingLocalModel,
        language: meetingLocalLanguage,
        parakeet: null,
        roomParakeetAudio,
        preview: null,
        previewReady: false,
        segmenter: new SpeechSegmenter(),
        partials: new PartialScheduler(),
        startedAt: Date.now(),
        queue: [],
        draining: null,
        // Each line's voice, for the speaker pass at Stop. Nothing is gathered
        // without the voice model.
        voices: new RoomVoiceTracker({
          extract: roomVoiceEmbeddings.isAvailable()
            ? (samples) => roomVoiceEmbeddings.extract(samples)
            : null,
        }),
        recent: new RoomAudioWindow(ROOM_RECENT_SECONDS * SAMPLE_RATE),
        /** The last word of the last final, for Parakeet's read of the next segment. */
        lastWord: "",
        clock: new AudioClock(SAMPLE_RATE),
        speechChanges,
        speechOpen: null,
        activity: new SegmentActivityReporter(id),
        failedSegments: 0,
        abandoned: false,
        endReason: null,
        // The conversation this recording writes into, for a final that lands
        // after the recording was replaced (saveLateRoomFinal).
        noteId: meetingNoteId,
        withLateRoomFinal,
      };
      if (meetingLocalProvider === "nvidia") {
        session.parakeet = new RoomTranscriptionFallback({
          prepare: async () => {
            const result = await this.parakeetManager.startServer(
              session.model || "parakeet-tdt-0.6b-v3"
            );
            if (!result?.success) throw new Error(result?.reason || "Parakeet start failed");
          },
          read: (pcm, _floor, startSample) => transcribeInRoomParakeet(pcm, session, startSample),
          // Request small, not the configured Parakeet model ID. Whisper resolves
          // it to small.en for English on Apple Silicon, or the bundled fallback.
          backup: (pcm, floor) => transcribeInRoomWhisper(pcm, floor, session, "small"),
          onFallback: (error) => {
            debugLogger.warn("In-room Parakeet used Whisper as backup", {
              session: id,
              error: error.message,
            });
            const win = meetingLocalWin;
            if (meetingInRoom === session && win && !win.isDestroyed()) {
              win.webContents.send("meeting-transcription-fallback");
            }
          },
        });
      }
      meetingInRoom = session;
      session.lag = !session.parakeet;
    };

    /**
     * A segment opened, closed, was dropped or settled (segmentActivity.mjs). For
     * every engine and with or without the lag: the question cards wait on it.
     */
    const sendInRoomActivity = (session, events) => {
      const win = meetingLocalWin;
      if (!events.length || session.abandoned || !win || win.isDestroyed()) return;
      for (const event of events) win.webContents.send("meeting-transcription-activity", event);
    };

    /**
     * A session that will not be stopped. `cancelled`: its start failed and was
     * rolled back, before any audio was sent, so it holds no finals; or a Stop
     * already took everything from it. `replaced`: a new recording started over
     * a session nobody stopped (its window reloaded or crashed mid-recording).
     * Nobody listens for that one's finals any more, so the segments it already
     * closed are still read and saved into its own conversation.
     */
    const abandonInRoomSession = (reason) => {
      const abandoned = meetingInRoom;
      if (!abandoned) return;
      sendInRoomActivity(abandoned, abandoned.activity.end(reason));
      abandoned.abandoned = true;
      stopParakeetPreview(abandoned);
      abandoned.endReason = reason;
      meetingInRoom = null;
      const keep = reason === "replaced" && abandoned.noteId != null;
      if (abandoned.queue.length || abandoned.draining) {
        debugLogger.warn("In-room session ended with finals still to read", {
          session: abandoned.id,
          reason,
          queued: abandoned.queue.length + (abandoned.draining ? 1 : 0),
          savedToNote: keep ? abandoned.noteId : null,
        });
      }
      if (!keep) abandoned.queue.length = 0;
      abandoned.voices.drop();
    };

    /** A replaced session's final, into its own conversation (see above). */
    const saveLateRoomFinal = (session, segment, text) => {
      try {
        const note = this.databaseManager.getNote(session.noteId);
        if (!note) throw new Error("its conversation is gone");
        const transcript = session.withLateRoomFinal(note.transcript, {
          session: session.id,
          segment: segment.activitySegment,
          text,
          timestamp: session.startedAt + segment.startMs,
          startMs: segment.startMs,
          endMs: segment.endMs,
        });
        if (transcript === null) throw new Error("its transcript is not a list of segments");
        if (transcript === note.transcript) return true;
        this.databaseManager.updateNote(session.noteId, { transcript });
        const updated = this.databaseManager.getNote(session.noteId);
        if (updated) this.broadcastToWindows("note-updated", updated);
        debugLogger.info("A final of a replaced in-room session was saved to its conversation", {
          session: session.id,
          noteId: session.noteId,
          startMs: segment.startMs,
        });
        return true;
      } catch (error) {
        debugLogger.warn("A final of a replaced in-room session could not be saved", {
          session: session.id,
          noteId: session.noteId,
          error: error.message,
        });
        return false;
      }
    };

    const feedInRoomAudio = (buffer24k) => {
      const session = meetingInRoom;
      // Start on the first chunk, after the renderer is listening. A cold
      // Neural Engine compile must not block the microphone from recording.
      if (session.parakeet && !session.parakeet.starting) {
        void session.parakeet.start().then(() => {
          if (meetingInRoom === session && !session.ending && !session.parakeet.usingBackup) {
            startParakeetPreview(session);
          }
        });
      }
      const pcm16k = downsample24kTo16k(buffer24k);
      const samples = new Int16Array(pcm16k.buffer, pcm16k.byteOffset, pcm16k.length >> 1);
      session.recent.push(samples);
      const closed = session.segmenter.push(samples);
      // When this audio reached main: what every moment sent below is counted
      // back from, so a moment can come out late but never early.
      session.clock.arrived(samples.length, Date.now());
      // Before the finals are queued, so each closed segment carries its number.
      const activity = session.activity.take(closed, session.segmenter.open);
      for (const segment of closed) enqueueInRoomSegment(session, segment);
      sendInRoomActivity(session, activity);
      reportInRoomSpeech(session, closed);
      try {
        startInRoomPartial(session);
      } catch (error) {
        // A preview must never break the audio path: partials stop for this
        // recording, and the finals carry on. So does the lag, which without
        // partials would only measure the length of each turn.
        session.partials = null;
        stopInRoomLag(session);
        debugLogger.warn("In-room partials stopped", { error: error.message });
      }
    };

    const sendInRoomSpeech = (session, change) => {
      const win = meetingLocalWin;
      if (meetingInRoom !== session || !win || win.isDestroyed()) return;
      win.webContents.send("meeting-transcription-speech", change);
    };

    /** Speech started or stopped in what the segmenter just took (transcriptLag.mjs). */
    const reportInRoomSpeech = (session, closed) => {
      const open = session.segmenter.open;
      if (session.lag) {
        for (const change of session.speechChanges(session.speechOpen, closed, open)) {
          sendInRoomSpeech(session, {
            speaking: change.speaking,
            at: session.clock.wallAt(change.sample),
            ...(change.dropped ? { dropped: true } : {}),
          });
        }
      }
      session.speechOpen = open ? open.startSample : null;
    };

    const stopInRoomLag = (session) => {
      if (!session.lag) return;
      session.lag = false;
      sendInRoomSpeech(session, { off: true });
    };

    const stopParakeetPreview = (session) => {
      const preview = session.preview;
      session.preview = null;
      session.previewReady = false;
      preview?.stop().catch((error) => {
        debugLogger.warn("Parakeet preview worker did not stop", { error: error.message });
      });
    };

    const startParakeetPreview = (session) => {
      const preview = this.parakeetManager.createRoomPreview(session.model);
      session.preview = preview;
      preview.started
        .then((ready) => {
          if (session.preview !== preview) return;
          if (!ready) {
            stopParakeetPreview(session);
            return;
          }
          session.previewReady = true;
          session.lag = true;
          // Speech might already be open. Start the lag clock at its actual
          // opening, not at the moment the preview worker became ready.
          session.speechOpen = null;
          reportInRoomSpeech(session, []);
        })
        .catch((error) => {
          if (session.preview === preview) stopParakeetPreview(session);
          debugLogger.debug("Parakeet preview worker did not start", { error: error.message });
        });
    };

    // Finals and partials both go through this, so a partial is read with
    // exactly the model and options its final will be. Async, so whatever
    // goes wrong arrives as a rejection, never as a throw into the audio path.
    //
    // A segment that comes back as only a sound label ("[inaudible]",
    // "(door closes)") comes back empty: nobody said it (soundLabels.mjs).
    //
    // Whisper hears a quiet segment raised (roomSegmentLevel.mjs): a laptop
    // across the table hands it speech near -50 dBFS, and capture has no gain.
    //
    // In a room with steady sound (the segmenter's steady floor at -41 dBFS
    // or over) its FFmpeg conversion also takes that sound out, with afftdn at
    // the segment's own floor, for `base` and `small` (roomSegmentAudio.mjs):
    // the model the request will run, after a missing download falls back.
    const transcribeInRoomWhisper = async (
      pcm,
      steadyFloor,
      session,
      requested = session.model
    ) => {
      const { raiseQuietSegment } = await import("./roomSegmentLevel.mjs");
      const { roomDenoiseFilter } = await import("./roomSegmentAudio.mjs");
      const raised = raiseQuietSegment(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1));
      const model = await this.whisperManager.resolveRequestModel(requested, session.language);
      return this.whisperManager.transcribeLocalWhisper(
        pcm16ToWav(Buffer.from(raised.buffer, raised.byteOffset, raised.byteLength)),
        {
          model: requested,
          language: session.language,
          allowEmpty: true,
          ...this._resolveWhisperVadOptions("meeting"),
          audioFilter: roomDenoiseFilter(raised, steadyFloor, model),
        }
      );
    };
    // Parakeet on the Neural Engine, as it was measured (docs/speech-round-2.md): it
    // hears the seconds before a segment, and all of it raised as one. Those seconds
    // are worth 3 points of content in a quiet room and 8 with steady sound, and
    // cost no time: the model reads a fixed window anyway.
    const transcribeInRoomParakeet = async (pcm, session, startSample, preview = null) => {
      const { wav, ...context } = session.roomParakeetAudio(
        pcm,
        this.parakeetManager.usesNeuralEngine(session.model),
        session.recent,
        startSample,
        session.lastWord
      );
      return preview
        ? preview.read(wav, context)
        : this.parakeetManager.transcribeLocalParakeet(wav, {
            ...context,
            model: session.model,
            allowEmpty: true,
          });
    };
    const transcribeInRoomAudio = async (
      pcm,
      steadyFloor,
      session,
      startSample,
      preview = null
    ) => {
      const result = await (preview
        ? transcribeInRoomParakeet(pcm, session, startSample, preview)
        : session.parakeet
          ? session.parakeet.final(pcm, steadyFloor, startSample)
          : transcribeInRoomWhisper(pcm, steadyFloor, session));
      const { isOnlySoundLabels } = await import("./soundLabels.mjs");
      return result?.success && isOnlySoundLabels(result.text) ? { ...result, text: "" } : result;
    };

    const sendInRoomPartial = (session, text, audioEndedAt = null) => {
      const win = meetingLocalWin;
      if (meetingInRoom !== session || !win || win.isDestroyed()) return;
      win.webContents.send("meeting-transcription-segment", {
        text,
        source: "mic",
        type: "partial",
        ...(session.lag && Number.isFinite(audioEndedAt) ? { audioEndedAt } : {}),
      });
    };

    /**
     * The open segment's words so far. Asked on every chunk of audio; the
     * scheduler decides, from the finals and the server, whether now is a
     * moment a partial may take.
     */
    const startInRoomPartial = (session) => {
      const scheduler = session.partials;
      if (!scheduler) return;
      const preview = session.preview;
      if (session.parakeet && !session.previewReady) return;
      const decision = scheduler.tick({
        now: performance.now(),
        open: session.segmenter.open,
        finalsPending: session.queue.length + (session.draining ? 1 : 0),
        serverBusy: !preview && !this.whisperManager.serverManager.isIdle(),
      });
      if (!decision.start) return;
      const samples = session.segmenter.openSamples();
      const openAt = session.segmenter.open?.startSample ?? null;
      // Where this partial's audio ends, as the moment it was heard.
      const audioEndedAt = session.clock.wallAt((openAt ?? 0) + samples.length);
      let read = false;
      transcribeInRoomAudio(
        Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength),
        session.segmenter.steadyFloor,
        session,
        openAt ?? 0,
        preview
      )
        .then((result) => {
          read = Boolean(result?.success);
          return read ? result.text : "";
        })
        .catch((error) => {
          // A partial is only a preview; its final reports any real failure.
          debugLogger.debug("In-room partial transcription failed", { error: error.message });
          if (preview && session.preview === preview) {
            stopParakeetPreview(session);
            stopInRoomLag(session);
          }
          return "";
        })
        .then((text) => {
          const open = preview && session.preview !== preview ? null : session.segmenter.open;
          const words = scheduler.settle(decision.id, text, open);
          if (words !== null) {
            sendInRoomPartial(session, words, audioEndedAt);
          } else if (read && session.lag && open?.startSample === openAt) {
            // Read, and nothing new in it (a breath, the same words): the line
            // on screen is current up to here, so the lag must not wait on it.
            sendInRoomPartial(session, scheduler.shown, audioEndedAt);
          }
        });
    };

    const enqueueInRoomSegment = (session, segment) => {
      // Its voice, for the speaker pass at Stop, computed while the
      // conversation goes on.
      session.voices.add(segment);
      // Where its audio ended, as the moment it was heard, fixed now: the
      // segment closes as its last audio arrives.
      segment.audioEndedAt = session.clock.wallAt(segment.endSample);
      session.queue.push(segment);
      if (session.draining) return;
      session.draining = (async () => {
        while (session.queue.length) await transcribeInRoomSegment(session, session.queue.shift());
      })().finally(() => {
        session.draining = null;
      });
    };

    const transcribeInRoomSegment = async (session, segment) => {
      const pcm = Buffer.from(
        segment.samples.buffer,
        segment.samples.byteOffset,
        segment.samples.byteLength
      );
      let sent = false;
      let outcome = "empty";
      try {
        const result = await transcribeInRoomAudio(
          pcm,
          segment.steadyFloor,
          session,
          segment.startSample
        );
        if (!result?.success) {
          outcome = "failed";
          session.failedSegments += 1;
        }
        if (session.parakeet?.usingBackup && session.preview) {
          stopParakeetPreview(session);
          stopInRoomLag(session);
        }
        const text = result?.success ? result.text?.trim() : "";
        if (!text) return;
        session.lastWord = text.split(/\s+/).pop();
        // Its recording was cancelled or replaced while this was read: the
        // words belong to neither the new recording nor its transcript. A
        // replaced one's words go into its own conversation.
        if (session.abandoned) {
          if (session.endReason === "replaced" && session.noteId != null) {
            outcome = saveLateRoomFinal(session, segment, text) ? "final" : "failed";
            return;
          }
          outcome = "failed";
          debugLogger.warn("A final from an ended in-room session was not delivered", {
            session: session.id,
            startMs: segment.startMs,
          });
          return;
        }
        meetingLocalTranscript = meetingLocalTranscript
          ? `${meetingLocalTranscript} ${text}`
          : text;
        const win = meetingLocalWin;
        if (win && !win.isDestroyed()) {
          win.webContents.send("meeting-transcription-segment", {
            text,
            source: "mic",
            type: "final",
            session: session.id,
            // When it was *said*, not when transcription finished.
            timestamp: session.startedAt + segment.startMs,
            startMs: segment.startMs,
            endMs: segment.endMs,
            ...(session.lag && Number.isFinite(segment.audioEndedAt)
              ? { audioEndedAt: segment.audioEndedAt }
              : {}),
          });
          sent = true;
          outcome = "final";
        }
      } catch (error) {
        outcome = "failed";
        session.failedSegments += 1;
        debugLogger.error("In-room segment transcription failed", { error: error.message });
        if (meetingLocalWin && !meetingLocalWin.isDestroyed()) {
          meetingLocalWin.webContents.send("meeting-transcription-error", error.message);
        }
      } finally {
        // The renderer empties the live line on a final with words. One with
        // none, or one that failed, would leave this segment's partial there.
        // Either way its audio is settled: nothing more will be shown for it,
        // so the lag must not wait on it.
        const stranded = session.partials?.finalSettled(sent);
        if (stranded || (!sent && session.lag)) {
          sendInRoomPartial(session, "", segment.audioEndedAt);
        }
        sendInRoomActivity(session, session.activity.settled(segment, outcome));
      }
    };

    /**
     * Stop: the last thing said is transcribed before Stop returns, and the
     * voices of its lines are handed back for the speaker pass.
     */
    const finishInRoomSegmenting = async () => {
      const session = meetingInRoom;
      if (!session) return null;
      session.ending = true;
      stopParakeetPreview(session);
      const flushed = session.segmenter.flush();
      const activity = session.activity.take(flushed, null);
      for (const segment of flushed) enqueueInRoomSegment(session, segment);
      sendInRoomActivity(session, activity);
      reportInRoomSpeech(session, flushed);
      while (session.draining) await session.draining;
      // After the last final: the renderer stops waiting on this session.
      sendInRoomActivity(session, session.activity.end("stop"));
      if (meetingInRoom === session) meetingInRoom = null;
      if (session.failedSegments) {
        debugLogger.warn("In-room session stopped with segments that were not read", {
          session: session.id,
          failedSegments: session.failedSegments,
        });
      }
      return {
        startedAt: session.startedAt,
        voices: session.voices,
        failedSegments: session.failedSegments,
      };
    };

    /**
     * Who spoke, over the whole conversation, after it stops: the voice of
     * each line, computed while it was recorded, grouped into people
     * (roomVoiceTracker.mjs, roomVoices.mjs; docs/room-speakers.md). Runs in
     * the background — a title and a summary do not wait for it — and the
     * lines' voices are dropped when it is done, whatever happened. Each
     * person's voice, the centre of their lines, goes to the renderer with
     * the turns, with who they are when Barley knows them (knownVoices.mjs);
     * the renderer keeps it under the number the reader sees.
     */
    const runInRoomSpeakerPass = async (finished, noteId, win) => {
      if (!finished?.voices) return;
      try {
        if (!noteId || !finished.voices.enabled) return;
        const lines = await finished.voices.collect();
        const { turns, centres } = await roomVoiceEmbeddings.groupWithVoices(lines);
        if (turns.length && win && !win.isDestroyed()) {
          let known = {};
          try {
            const { knownVoices } = await import("./knownVoices.mjs");
            known = knownVoices(
              centres,
              this.databaseManager.getKnownRoomPeople(roomVoiceEmbeddings.MODEL_FILE)
            );
          } catch (error) {
            debugLogger.warn("Known voices not matched", { error: error.message });
          }
          win.webContents.send("conversation-speakers", {
            noteId,
            startedAt: finished.startedAt,
            turns,
            voices: centres,
            known,
          });
        }
      } catch (error) {
        debugLogger.warn("In-room speaker pass failed", { error: error.message });
      } finally {
        finished.voices.drop();
      }
    };

    const transcribeAllLocalBuffers = async () => {
      if (meetingLocalTranscribing) return;
      meetingLocalTranscribing = true;
      try {
        await transcribeLocalMeetingChunk("system");
        await transcribeLocalMeetingChunk("mic");
      } finally {
        meetingLocalTranscribing = false;
      }
    };

    const resetMeetingLocalState = () => {
      if (meetingLocalTimer) {
        clearInterval(meetingLocalTimer);
        meetingLocalTimer = null;
      }
      if (meetingReclusterTimer) {
        clearInterval(meetingReclusterTimer);
        meetingReclusterTimer = null;
      }
      void stopLiveSpeakerIdentification();
      meetingLiveSpeakerState = null;
      meetingLiveSpeakerStartedAt = null;
      meetingOneOnOneAttendee = null;
      meetingOneOnOneProfileBound = false;
      meetingNoteId = null;
      meetingLocalMode = false;
      meetingLocalBuffers = { mic: [], system: [] };
      // A recording that ended without Stop still deletes its audio.
      abandonInRoomSession("cancelled");
      if (meetingDiarizationStream) {
        meetingDiarizationStream.end();
        meetingDiarizationStream = null;
      }
      if (meetingDiarizationPath) {
        fs.unlink(meetingDiarizationPath, () => {});
        meetingDiarizationPath = null;
      }
      meetingDiarizationStartedAt = null;
      meetingDiarizationSegments = [];
      meetingLocalWin = null;
      meetingLocalTranscript = "";
      meetingLocalProvider = null;
      meetingLocalModel = null;
      meetingLocalLanguage = null;
      meetingLocalTranscribing = false;
      meetingPendingMicChunks = [];
      meetingMicWaitsForSystem = false;
      resetPendingMicFinals();
      meetingAecEnabled = false;
      meetingStartedAt = null;
      meetingEchoLeakDetector.reset();
    };

    let dictationPreviewMode = false;
    let dictationPreviewBuffer = [];
    let dictationPreviewTimer = null;
    let dictationPreviewTranscribing = false;
    let dictationPreviewProvider = null;
    let dictationPreviewModel = null;
    let dictationPreviewLanguage = null;
    let dictationPreviewSessionActive = false;
    let dictationPreviewChunkCount = 0;
    // Online-runtime models stream here instead of the 1.5s chunked path.
    let dictationPreviewStream = null;
    // false = headless streaming session (commit-only, no preview window).
    let dictationPreviewDisplay = true;
    // Bumped on every reset so async preview work can detect a stale session.
    let dictationPreviewGen = 0;

    const resetDictationPreviewState = ({ preserveSession = false } = {}) => {
      dictationPreviewGen++;
      if (dictationPreviewTimer) {
        clearInterval(dictationPreviewTimer);
        dictationPreviewTimer = null;
      }
      if (dictationPreviewStream) {
        dictationPreviewStream.abort();
        dictationPreviewStream = null;
      }
      dictationPreviewMode = false;
      if (!preserveSession) {
        dictationPreviewSessionActive = false;
      }
      dictationPreviewBuffer = [];
      dictationPreviewTranscribing = false;
      dictationPreviewProvider = null;
      dictationPreviewModel = null;
      dictationPreviewLanguage = null;
      dictationPreviewDisplay = true;
    };

    const startDictationPreviewTimer = () => {
      if (!dictationPreviewTimer) {
        dictationPreviewTimer = setInterval(() => transcribeDictationPreviewChunk(), 1500);
      }
    };

    const transcribeDictationPreviewChunk = async () => {
      // The chunked path only feeds the preview window.
      if (!dictationPreviewDisplay) return;
      if (dictationPreviewTranscribing) return;
      if (!dictationPreviewBuffer.length) return;

      dictationPreviewTranscribing = true;
      try {
        const pcm = Buffer.concat(dictationPreviewBuffer);
        dictationPreviewBuffer = [];

        const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
        let sumSq = 0;
        for (let i = 0; i < samples.length; i++) {
          const n = samples[i] / 0x7fff;
          sumSq += n * n;
        }
        const rms = Math.sqrt(sumSq / samples.length);
        debugLogger.debug("Dictation preview chunk", {
          pcmBytes: pcm.length,
          rms: rms.toFixed(6),
          samples: samples.length,
        });
        if (rms < 0.002) return;

        const wav = pcm16ToWav(pcm);

        let result;
        if (dictationPreviewProvider === "nvidia") {
          result = await this.parakeetManager.transcribeLocalParakeet(wav, {
            model: dictationPreviewModel,
          });
        } else {
          const vadOptions = this._resolveWhisperVadOptions("dictation");
          result = await this.whisperManager.transcribeLocalWhisper(wav, {
            model: dictationPreviewModel,
            language: dictationPreviewLanguage,
            ...vadOptions,
          });
        }

        if (result?.success && result.text?.trim()) {
          this.windowManager.appendTranscriptionPreview(result.text.trim());
        } else if (result && !result.success) {
          debugLogger.warn("Dictation preview chunk returned failure", {
            error: result.error || result.message,
            provider: dictationPreviewProvider,
          });
        }
      } catch (error) {
        debugLogger.error("Dictation preview transcription chunk failed", {
          error: error.message,
          provider: dictationPreviewProvider,
        });
      } finally {
        dictationPreviewTranscribing = false;
      }
    };

    const resetMeetingStreamingState = () => {
      this._meetingMicStreaming = null;
      this._meetingSystemStreaming = null;
      meetingStreamsWarm = false;
      this._meetingStreamsKey = undefined;
      meetingSendCounts = { mic: 0, system: 0 };
      meetingLiveSpeakerStartedAt = null;
      meetingPendingMicChunks = [];
      meetingMicWaitsForSystem = false;
      resetPendingMicFinals();
      meetingAecEnabled = false;
      meetingEchoLeakDetector.reset();
      meetingReconnecting = false;
      meetingReconnectCount = 0;
      meetingConnectionOptions = null;
      meetingConnectionWin = null;
    };

    const disconnectMeetingStreaming = async ({ flushPending = false } = {}) => {
      const results = await Promise.all([
        this._meetingMicStreaming
          ? this._meetingMicStreaming.disconnect().catch(() => ({ text: "" }))
          : Promise.resolve({ text: "" }),
        this._meetingSystemStreaming
          ? this._meetingSystemStreaming.disconnect().catch(() => ({ text: "" }))
          : Promise.resolve({ text: "" }),
      ]);

      if (flushPending) {
        flushPendingMicFinals(true);
      }

      resetMeetingStreamingState();
      return results;
    };

    const rollbackMeetingTranscriptionStart = async () => {
      if (this.audioTapManager) {
        await this.audioTapManager.stop().catch(() => {});
      }
      if (this.linuxPortalAudioManager) {
        await this.linuxPortalAudioManager.stop().catch(() => {});
      }
      if (this.windowsLoopbackAudioManager) {
        await this.windowsLoopbackAudioManager.stop().catch(() => {});
      }
      await stopMeetingAec();
      await stopLiveSpeakerIdentification().catch(() => {});
      resetMeetingLocalState();
      meetingRoomCloud?.drop();
      meetingRoomCloud = null;
      await disconnectMeetingStreaming().catch(() => {});
      this.activeMeetingSpeakerConfig = null;
    };

    const setupDictationCallbacks = (streaming, event) => {
      streaming.onPartialTranscript = (text) => {
        event.sender.send("dictation-realtime-partial", text);
        if (this._dictationPreviewEnabled && text) {
          this.windowManager.showTranscriptionPreview(text);
        }
      };
      streaming.onFinalTranscript = (text) => event.sender.send("dictation-realtime-final", text);
      streaming.onError = (err) => {
        event.sender.send("dictation-realtime-error", err.message);
        if (this._dictationPreviewEnabled) this.windowManager.hideTranscriptionPreview();
      };
      streaming.onSessionEnd = (data) => {
        event.sender.send("dictation-realtime-session-end", data || {});
        if (this._dictationPreviewEnabled) this.windowManager.hideTranscriptionPreview();
      };
    };

    const DICTATION_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

    const clearDictationIdleTimer = () => {
      if (this._dictationIdleTimer) {
        clearTimeout(this._dictationIdleTimer);
        this._dictationIdleTimer = null;
      }
    };

    const startDictationIdleTimer = () => {
      clearDictationIdleTimer();
      this._dictationIdleTimer = setTimeout(() => {
        if (this._dictationStreaming) {
          debugLogger.debug("Closing idle dictation warmup connection");
          this._dictationStreaming.disconnect().catch(() => {});
          this._dictationStreaming = null;
        }
      }, DICTATION_IDLE_TIMEOUT_MS);
    };

    const connectDictationStreaming = async (event, options) => {
      if (this._dictationConnectPromise) {
        await this._dictationConnectPromise.catch(() => {});
      }

      clearDictationIdleTimer();
      this._dictationPreviewEnabled = !!options.preview;

      if (this._dictationStreaming) {
        await this._dictationStreaming.disconnect().catch(() => {});
        this._dictationStreaming = null;
      }

      const connectInner = async () => {
        const isCloud = options.mode !== "byok";
        const streaming = new OpenAIRealtimeStreaming();
        setupDictationCallbacks(streaming, event);
        // Assign before the token fetch (a real network round trip) so
        // dictation-realtime-send has a live instance to buffer into instead
        // of silently dropping the start of the recording.
        streaming.beginConnecting();
        this._dictationStreaming = streaming;
        try {
          const apiKey = await fetchRealtimeToken(
            event,
            { mode: options.mode, provider: options.provider },
            { feature: "dictation" }
          );
          // The Dictation key this stream holds, to close it warm when it changes.
          this._dictationStreamingKey =
            options.mode === "byok" && options.provider !== "tinfoil-realtime" ? apiKey : undefined;
          if (options.provider === "tinfoil-realtime") {
            const model = options.model || TINFOIL_REALTIME_MODEL;
            await streaming.connect({
              apiKey,
              model,
              // The capture worklet emits 16kHz PCM; declare the true rate.
              inputRate: 16000,
              createSocket: () => createTinfoilRealtimeSocket({ model, apiKey }),
            });
          } else {
            await streaming.connect({
              apiKey,
              model: options.model || "gpt-transcribe",
              // OpenAI rejects rates below 24kHz; the 16kHz capture is upsampled instead.
              captureRate: 16000,
              preconfigured: isCloud,
            });
          }
        } catch (err) {
          if (this._dictationStreaming === streaming) this._dictationStreaming = null;
          throw err;
        }
      };

      this._dictationConnectPromise = connectInner();
      try {
        await this._dictationConnectPromise;
      } finally {
        this._dictationConnectPromise = null;
      }
    };

    // A warm stream holds the key it was opened with. When its feature's key
    // changes (replaced, removed, another chosen), a warm stream that nothing
    // uses yet is closed, so the next start opens one on the key now chosen.
    // A stream in use (a dictation or a recording under way) keeps going.
    this._dropStaleWarmStreams = () => {
      const stale = staleWarmStreams(
        [
          {
            name: "dictation",
            warm: Boolean(this._dictationStreaming && this._dictationIdleTimer),
            feature: "dictation",
            key: this._dictationStreamingKey,
          },
          {
            name: "meeting",
            warm: meetingStreamsWarm,
            feature: "conversations",
            key: this._meetingStreamsKey,
          },
        ],
        (feature) => this.environmentManager.getProviderKey("openai", feature)
      );
      if (stale.includes("dictation")) {
        clearDictationIdleTimer();
        this._dictationStreaming.disconnect().catch(() => {});
        this._dictationStreaming = null;
        this._dictationStreamingKey = undefined;
        debugLogger.debug("Closed a warm dictation stream: its key changed");
      }
      if (stale.includes("meeting")) {
        this._meetingMicStreaming?.disconnect().catch(() => {});
        this._meetingSystemStreaming?.disconnect().catch(() => {});
        this._meetingMicStreaming = null;
        this._meetingSystemStreaming = null;
        meetingStreamsWarm = false;
        this._meetingStreamsKey = undefined;
        debugLogger.debug("Closed warm meeting streams: their key changed");
      }
    };

    // Pre-warm: fetch tokens + connect WebSockets before user hits record
    ipcMain.handle("meeting-transcription-prepare", async (event, options = {}) => {
      if (meetingTranscriptionPrepareInProgress || meetingTranscriptionStartInProgress) {
        debugLogger.debug("Meeting transcription prepare already in progress, ignoring");
        return { success: false, error: "Operation in progress" };
      }

      if (!ALLOWED_MEETING_PROVIDERS.has(options.provider)) {
        return { success: false, error: `Unsupported provider: ${options.provider}` };
      }

      if (options.provider === "local") {
        return { success: true };
      }

      const { mode: systemAudioMode } = await getMeetingSystemAudioPlan();

      if (isMeetingStreamingConnected(systemAudioMode)) {
        debugLogger.debug("Meeting transcription already prepared (warm connections)");
        return { success: true, alreadyPrepared: true };
      }

      meetingTranscriptionPrepareInProgress = true;
      meetingTranscriptionPreparePromise = (async () => {
        let timeoutHandle;
        try {
          await Promise.race([
            connectRealtimeStreaming(event, options),
            new Promise((_, reject) => {
              timeoutHandle = setTimeout(() => reject(new Error("Prepare timed out")), 15000);
            }),
          ]);
          debugLogger.debug("Meeting transcription prepared (meeting streams warm)");
          meetingStreamsWarm = true;
          return { success: true };
        } catch (error) {
          debugLogger.error("Meeting transcription prepare error", { error: error.message });
          return { success: false, error: error.message };
        } finally {
          if (timeoutHandle) clearTimeout(timeoutHandle);
          meetingTranscriptionPrepareInProgress = false;
          meetingTranscriptionPreparePromise = null;
        }
      })();

      return meetingTranscriptionPreparePromise;
    });

    ipcMain.handle("meeting-transcription-cancel", async () => {
      if (isMeetingStreamingConnected() || meetingLocalTimer) {
        return { success: false, reason: "recording-active" };
      }
      meetingTranscriptionPrepareInProgress = false;
      meetingTranscriptionStartInProgress = false;
      meetingTranscriptionPreparePromise = null;
      return { success: true };
    });

    ipcMain.handle("meeting-transcription-start", async (event, options = {}) => {
      // A start claims the warm streams: from here they are the recording's.
      meetingStreamsWarm = false;
      // The renderer waits for its Stop too (startRecording); this holds for
      // any caller. A Stop resolves after its last final was delivered.
      if (meetingStopInFlight) {
        debugLogger.debug("Meeting transcription start: waiting for an in-flight stop");
        await meetingStopInFlight;
      }
      // Wait for any in-flight prepare to finish before starting
      if (meetingTranscriptionPreparePromise) {
        debugLogger.debug("Meeting transcription start: waiting for in-flight prepare");
        await meetingTranscriptionPreparePromise;
      }

      if (meetingTranscriptionStartInProgress) {
        debugLogger.debug("Meeting transcription start already in progress, ignoring");
        return { success: false, error: "Operation in progress" };
      }

      meetingTranscriptionStartInProgress = true;
      meetingStartedAt = Date.now();
      meetingConnectionOptions = options;
      meetingConnectionWin = BrowserWindow.fromWebContents(event.sender);
      meetingReconnectCount = 0;
      this.meetingDetectionEngine?.setUserRecording(true);
      try {
        const isInRoom = options.recordingMode === "in_room";
        const systemAudioPlan = isInRoom
          ? { mode: "unsupported", strategy: "unsupported" }
          : await getMeetingSystemAudioPlan();
        let { mode: systemAudioMode, strategy: systemAudioStrategy } = systemAudioPlan;
        setMeetingMicWaitsForSystem(systemAudioMode);
        meetingEchoLeakDetector.reset();
        meetingOneOnOneAttendee = isInRoom ? null : resolveOneOnOneAttendeeForNote(options.noteId);
        meetingOneOnOneProfileBound = false;
        meetingNoteId = options.noteId ?? null;
        meetingRoomCloud?.drop();
        meetingRoomCloud = null;
        if (isInRoom && options.provider !== "local") {
          const { RoomCloudVoices } = await import("./roomCloudVoices.mjs");
          meetingRoomCloud = new RoomCloudVoices({
            extract: roomVoiceEmbeddings.isAvailable()
              ? (samples) => roomVoiceEmbeddings.extract(samples)
              : null,
          });
        }

        // Seed the speaker cap from the note/calendar participants up front so live
        // identification isn't stuck at the default if the renderer never pushes a config.
        if (isInRoom) {
          this.activeMeetingSpeakerConfig = {
            enabled: false,
            expectedCount: DEFAULT_EXPECTED_SPEAKER_COUNT,
          };
        } else if (!this.activeMeetingSpeakerConfig) {
          this.activeMeetingSpeakerConfig = this._resolveInitialMeetingSpeakerConfig(meetingNoteId);
        }

        if (systemAudioMode === "unsupported" && this._meetingSystemStreaming?.isConnected) {
          await this._meetingSystemStreaming.disconnect().catch(() => ({ text: "" }));
          this._meetingSystemStreaming = null;
        }

        // If already prepared (warm connections from prepare), just re-attach handlers
        if (!meetingLocalMode && isMeetingStreamingConnected(systemAudioMode)) {
          debugLogger.debug("Meeting transcription start: reusing warm connections");
          const win = BrowserWindow.fromWebContents(event.sender);
          attachMeetingStreamingHandlers(this._meetingMicStreaming, win, "mic");
          if (systemAudioMode !== "unsupported") {
            attachMeetingStreamingHandlers(this._meetingSystemStreaming, win, "system");
          }
          if (!isInRoom) {
            await startMeetingAec(systemAudioMode);
            await startLiveSpeakerIdentification(win, systemAudioMode);
          }
          ({ systemAudioMode, systemAudioStrategy } = await startMeetingSystemAudio(
            event,
            systemAudioMode,
            systemAudioStrategy,
            "during warm-start reuse"
          ));
          return {
            success: true,
            systemAudioMode,
            systemAudioStrategy,
            oneOnOneAttendee: meetingOneOnOneAttendee,
          };
        }

        if (options.provider === "local") {
          meetingLocalMode = true;
          meetingLocalProvider = options.localProvider || "whisper";
          meetingLocalModel = options.localModel || null;
          meetingLocalLanguage = options.language || null;
          meetingLocalWin = BrowserWindow.fromWebContents(event.sender);
          meetingLocalBuffers = { mic: [], system: [] };
          meetingLocalTranscript = "";

          if (!isInRoom) {
            await startLiveSpeakerIdentification(meetingLocalWin, systemAudioMode);
            await startMeetingAec(systemAudioMode);
          }

          if (isInRoom) {
            await startInRoomSegmenting();
          } else {
            meetingLocalTimer = setInterval(() => {
              transcribeAllLocalBuffers();
            }, LOCAL_MEETING_CHUNK_INTERVAL_MS);
          }

          ({ systemAudioMode, systemAudioStrategy } = await startMeetingSystemAudio(
            event,
            systemAudioMode,
            systemAudioStrategy,
            "in local meeting mode"
          ));

          debugLogger.debug("Meeting transcription started in local mode", {
            provider: meetingLocalProvider,
            systemAudioMode,
            systemAudioStrategy,
          });

          return {
            success: true,
            systemAudioMode,
            systemAudioStrategy,
            oneOnOneAttendee: meetingOneOnOneAttendee,
            inRoomSession: meetingInRoom?.id ?? null,
          };
        }

        if (!ALLOWED_MEETING_PROVIDERS.has(options.provider)) {
          return { success: false, error: `Unsupported provider: ${options.provider}` };
        }

        await connectRealtimeStreaming(event, options);
        const realtimeWin = BrowserWindow.fromWebContents(event.sender);
        if (!isInRoom) {
          await startLiveSpeakerIdentification(realtimeWin, systemAudioMode);
          await startMeetingAec(systemAudioMode);
        }
        ({ systemAudioMode, systemAudioStrategy } = await startMeetingSystemAudio(
          event,
          systemAudioMode,
          systemAudioStrategy,
          "in realtime mode"
        ));
        return {
          success: true,
          systemAudioMode,
          systemAudioStrategy,
          oneOnOneAttendee: meetingOneOnOneAttendee,
        };
      } catch (error) {
        await rollbackMeetingTranscriptionStart();
        this.meetingDetectionEngine?.setUserRecording(false);
        debugLogger.error("Meeting transcription start error", { error: error.message });
        return { success: false, error: error.message };
      } finally {
        meetingTranscriptionStartInProgress = false;
      }
    });

    const sendMeetingAudio = (audioBuffer, source) => {
      const outboundBuffer = Buffer.isBuffer(audioBuffer) ? audioBuffer : Buffer.from(audioBuffer);

      if (source === "system") {
        const receivedAt = Date.now();
        meetingEchoLeakDetector.recordSystemChunk(outboundBuffer, receivedAt);
        if (meetingAecEnabled && !this.meetingAecManager?.processSystemBuffer(outboundBuffer)) {
          meetingAecEnabled = false;
        }
        flushPendingMeetingMicChunks();

        if (meetingLiveSpeakerActive) {
          void liveSpeakerIdentifier.feedAudio(outboundBuffer);
        }

        if (!meetingDiarizationStream) {
          const os = require("os");
          meetingDiarizationPath = path.join(os.tmpdir(), `ow-diarize-raw-${Date.now()}.pcm`);
          meetingDiarizationStream = fs.createWriteStream(meetingDiarizationPath);
          meetingDiarizationStartedAt = receivedAt;
        }
        meetingDiarizationStream.write(outboundBuffer);
        dispatchMeetingAudioBuffer(outboundBuffer, "system");
        return;
      }

      if (source === "mic") {
        // Every chunk, before anything mutes or holds it: the room's clock.
        if (meetingRoomCloud) {
          const pcm16k = downsample24kTo16k(outboundBuffer);
          meetingRoomCloud.push(
            new Int16Array(pcm16k.buffer, pcm16k.byteOffset, pcm16k.length >> 1)
          );
        }
        if (processMeetingMicWithAec(outboundBuffer)) {
          return;
        }

        if (!meetingMicWaitsForSystem) {
          const analysis = meetingEchoLeakDetector.analyzeMicChunk(outboundBuffer);
          if (analysis?.shouldMute && !meetingAecEnabled) {
            if (!meetingLocalMode) {
              dispatchMeetingAudioBuffer(Buffer.alloc(outboundBuffer.length), "mic");
            }
            return;
          }

          dispatchMeetingAudioBuffer(outboundBuffer, "mic");
          return;
        }

        meetingPendingMicChunks.push({
          buffer: outboundBuffer,
          queuedAt: Date.now(),
        });
        flushPendingMeetingMicChunks();
        return;
      }
    };

    const startManagedMeetingSystemAudio = (event, manager, warningLabel) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      return manager.start({
        onChunk: (chunk) => {
          sendMeetingAudio(chunk, "system");
        },
        onError: (error) => {
          if (win && !win.isDestroyed()) {
            win.webContents.send("meeting-transcription-error", error.message);
          }
        },
        onWarning: (warning) => {
          debugLogger.warn(
            warningLabel,
            { code: warning.code, message: warning.message },
            "meeting"
          );
        },
      });
    };

    const fallBackToMicOnly = async (context) => {
      if (this._meetingSystemStreaming?.isConnected) {
        await this._meetingSystemStreaming.disconnect().catch((disconnectError) => {
          debugLogger.debug(
            `System streaming disconnect during ${context} fallback failed`,
            { error: disconnectError.message },
            "meeting"
          );
        });
      }
      this._meetingSystemStreaming = null;
      await stopLiveSpeakerIdentification().catch(() => {});
    };

    const startMeetingSystemAudio = async (
      event,
      systemAudioMode,
      systemAudioStrategy,
      context
    ) => {
      if (systemAudioMode === "native") {
        try {
          await startManagedMeetingSystemAudio(
            event,
            this.audioTapManager,
            "macOS system audio tap warning"
          );
          return { systemAudioMode, systemAudioStrategy };
        } catch (error) {
          debugLogger.warn(
            `Native system audio tap failed ${context}, falling back to mic-only`,
            { error: error.message },
            "meeting"
          );
          await fallBackToMicOnly("native");
          setMeetingMicWaitsForSystem("unsupported");
          return { systemAudioMode: "unsupported", systemAudioStrategy: "unsupported" };
        }
      }

      if (systemAudioStrategy === "wasapi-loopback") {
        try {
          await startManagedMeetingSystemAudio(
            event,
            this.windowsLoopbackAudioManager,
            "Windows system audio warning"
          );
          return { systemAudioMode, systemAudioStrategy };
        } catch (error) {
          debugLogger.warn(
            `Windows system audio helper failed ${context}, falling back to renderer loopback`,
            { error: error.message },
            "meeting"
          );
          // The renderer captures via Chromium's display-media loopback when
          // it sees the downgraded strategy in the start result.
          return { systemAudioMode, systemAudioStrategy: "loopback" };
        }
      }

      if (systemAudioStrategy !== "pipewire-loopback") {
        return { systemAudioMode, systemAudioStrategy };
      }

      try {
        await startManagedMeetingSystemAudio(
          event,
          this.linuxPortalAudioManager,
          "Linux PipeWire system audio warning"
        );
        return { systemAudioMode, systemAudioStrategy };
      } catch (error) {
        debugLogger.warn(
          `Linux PipeWire helper failed ${context}, falling back to mic-only`,
          { error: error.message },
          "meeting"
        );
        await fallBackToMicOnly("PipeWire");
        return { systemAudioMode: "unsupported", systemAudioStrategy: "unsupported" };
      }
    };

    ipcMain.on("meeting-transcription-send", (_event, audioBuffer, source) => {
      sendMeetingAudio(audioBuffer, source);
    });

    ipcMain.handle("meeting-transcription-stop", async () => {
      this.meetingDetectionEngine?.setUserRecording(false);
      let stopped;
      const inFlight = new Promise((resolve) => (stopped = resolve));
      meetingStopInFlight = inFlight;
      try {
        if (this.audioTapManager) {
          await this.audioTapManager.stop();
        }
        if (this.linuxPortalAudioManager) {
          await this.linuxPortalAudioManager.stop().catch(() => {});
        }
        if (this.windowsLoopbackAudioManager) {
          await this.windowsLoopbackAudioManager.stop().catch(() => {});
        }

        setMeetingMicWaitsForSystem("unsupported");
        await stopMeetingAec();

        const liveSpeakerState = await stopLiveSpeakerIdentification().catch(() => null);

        const diarizationSessionId = `diar-${Date.now()}`;
        const diarizationWin = meetingLocalWin || this.windowManager.controlPanelWindow;

        if (meetingLocalMode) {
          if (meetingLocalTimer) {
            clearInterval(meetingLocalTimer);
            meetingLocalTimer = null;
          }
          let inRoomFinished = null;
          try {
            inRoomFinished = await finishInRoomSegmenting();
          } catch (err) {
            debugLogger.error("In-room final transcription failed", { error: err.message });
          }
          void runInRoomSpeakerPass(inRoomFinished, meetingNoteId, diarizationWin);
          try {
            await transcribeAllLocalBuffers();
          } catch (err) {
            debugLogger.error("Local meeting final transcription failed", { error: err.message });
          }
          flushPendingMicFinals(true);
          const { diarizationPcmPath, diarizationSegments, diarizationStartedAt } =
            await captureMeetingDiarizationState();
          const transcript =
            buildOrderedTranscriptText(diarizationSegments) || meetingLocalTranscript;
          const sessionSpeakerConfigSnapshot = this.activeMeetingSpeakerConfig;
          const noteIdSnapshot = meetingNoteId;
          this.activeMeetingSpeakerConfig = null;
          resetMeetingLocalState();

          // Fire-and-forget background diarization (or notify skip)
          this._startOrSkipDiarization(
            diarizationSessionId,
            diarizationPcmPath,
            diarizationStartedAt,
            diarizationSegments,
            diarizationWin,
            liveSpeakerState,
            sessionSpeakerConfigSnapshot,
            noteIdSnapshot
          );

          return {
            success: true,
            transcript,
            diarizationSessionId,
            // Segments whose words were not read: the transcript is short by them.
            inRoomFailedSegments: inRoomFinished?.failedSegments ?? 0,
          };
        }

        // The disconnect below forgets the note (resetMeetingLocalState); a
        // room's lines keep their clock until its last turns are placed.
        const roomNoteId = meetingNoteId;
        const results = await disconnectMeetingStreaming({ flushPending: true });
        if (meetingRoomCloud) {
          const roomCloud = meetingRoomCloud;
          meetingRoomCloud = null;
          void runInRoomSpeakerPass(roomCloud.finish(), roomNoteId, diarizationWin);
        }
        const { diarizationPcmPath, diarizationSegments, diarizationStartedAt } =
          await captureMeetingDiarizationState();
        const transcript =
          buildOrderedTranscriptText(diarizationSegments) ||
          [results[0]?.text, results[1]?.text].filter(Boolean).join(" ");

        const sessionSpeakerConfigSnapshot = this.activeMeetingSpeakerConfig;
        const noteIdSnapshot = meetingNoteId;
        this.activeMeetingSpeakerConfig = null;

        // Fire-and-forget background diarization (or notify skip)
        this._startOrSkipDiarization(
          diarizationSessionId,
          diarizationPcmPath,
          diarizationStartedAt,
          diarizationSegments,
          diarizationWin,
          liveSpeakerState,
          sessionSpeakerConfigSnapshot,
          noteIdSnapshot
        );

        return { success: true, transcript, diarizationSessionId };
      } catch (error) {
        debugLogger.error("Meeting transcription stop error", { error: error.message });
        return { success: false, error: error.message };
      } finally {
        if (meetingStopInFlight === inFlight) meetingStopInFlight = null;
        stopped();
      }
    });

    const streamingStartFailure = (err) => {
      const result = { success: false, error: err.message };
      if (err.code) result.code = err.code;
      if (err.messageKey) result.messageKey = err.messageKey;
      if (err.networkCode) result.networkCode = err.networkCode;
      return result;
    };

    ipcMain.handle("dictation-realtime-warmup", async (event, options = {}) => {
      try {
        await connectDictationStreaming(event, options);
        startDictationIdleTimer();
        return { success: true };
      } catch (err) {
        return streamingStartFailure(err);
      }
    });

    ipcMain.handle("dictation-realtime-start", async (event, options = {}) => {
      try {
        clearDictationIdleTimer();
        this._dictationPreviewEnabled = !!options.preview;
        if (!this._dictationStreaming?.isConnected) await connectDictationStreaming(event, options);
        return { success: true };
      } catch (err) {
        return streamingStartFailure(err);
      }
    });

    ipcMain.on("dictation-realtime-send", (_event, buffer) => {
      this._dictationStreaming?.sendAudio(Buffer.from(buffer));
    });

    ipcMain.handle("dictation-realtime-stop", async () => {
      clearDictationIdleTimer();
      if (!this._dictationStreaming) {
        return { success: true, text: "" };
      }
      const result = await this._dictationStreaming.disconnect().catch(() => ({ text: "" }));
      this._dictationStreaming = null;
      if (this._dictationPreviewEnabled) {
        this.windowManager.hideTranscriptionPreview();
        this._dictationPreviewEnabled = false;
      }
      return { success: true, text: result.text || "" };
    });

    ipcMain.handle(
      "start-dictation-preview",
      async (_event, { provider, model, language, display = true }) => {
        resetDictationPreviewState();
        const gen = dictationPreviewGen;
        dictationPreviewMode = true;
        dictationPreviewSessionActive = true;
        dictationPreviewProvider = provider;
        dictationPreviewModel = model;
        dictationPreviewLanguage = language || null;
        dictationPreviewDisplay = display;
        dictationPreviewChunkCount = 0;
        if (display) this.windowManager.showTranscriptionPreview("");

        if (provider === "nvidia" && this.parakeetManager.supportsOnlineStreaming(model)) {
          try {
            const stream = await this.parakeetManager.createOnlineStream(model, {
              onUpdate: (text) => {
                if (gen === dictationPreviewGen && text && dictationPreviewDisplay) {
                  this.windowManager.showTranscriptionPreview(text);
                }
              },
              onError: (error) => {
                if (gen !== dictationPreviewGen || dictationPreviewStream !== stream) return;
                // Keep the preview alive on the chunked path; the final
                // transcript falls back to decoding the full recording.
                debugLogger.warn("Online preview stream failed mid-session, falling back", {
                  model,
                  error: error.message,
                });
                dictationPreviewStream = null;
                if (dictationPreviewDisplay) startDictationPreviewTimer();
              },
            });
            if (gen !== dictationPreviewGen) {
              stream.abort();
              return { success: true };
            }
            dictationPreviewStream = stream;
            for (const chunk of dictationPreviewBuffer) {
              stream.sendPcm16(chunk);
            }
            dictationPreviewBuffer = [];
            return { success: true };
          } catch (error) {
            debugLogger.warn("Online preview stream unavailable, falling back to chunked preview", {
              model,
              error: error.message,
            });
          }
        }

        if (gen !== dictationPreviewGen) return { success: true };
        if (!display) {
          // A headless session exists only to feed the online stream; without
          // one, buffered PCM would just accumulate with no consumer.
          resetDictationPreviewState();
          return { success: true };
        }
        startDictationPreviewTimer();
        return { success: true };
      }
    );

    ipcMain.on("dictation-preview-audio", (_event, audioBuffer) => {
      if (!dictationPreviewMode) return;
      dictationPreviewChunkCount++;
      if (dictationPreviewChunkCount <= 3 || dictationPreviewChunkCount % 50 === 0) {
        debugLogger.debug("Dictation preview audio received", {
          bytes: audioBuffer?.byteLength || audioBuffer?.length,
          count: dictationPreviewChunkCount,
          bufferSize: dictationPreviewBuffer.length,
        });
      }
      const pcm = Buffer.isBuffer(audioBuffer) ? audioBuffer : Buffer.from(audioBuffer);
      if (dictationPreviewStream) {
        dictationPreviewStream.sendPcm16(pcm);
        return;
      }
      dictationPreviewBuffer.push(pcm);
    });

    ipcMain.handle("dismiss-dictation-preview", async () => {
      resetDictationPreviewState();
      this.windowManager.hideTranscriptionPreview();
      return { success: true };
    });

    ipcMain.handle("complete-dictation-preview", async (_event, { text } = {}) => {
      if (!dictationPreviewSessionActive) {
        return { success: true };
      }
      if (typeof text === "string" && text.trim()) {
        this.windowManager.completeTranscriptionPreview(text);
      } else {
        resetDictationPreviewState();
        this.windowManager.hideTranscriptionPreview();
      }
      return { success: true };
    });

    ipcMain.handle("hide-dictation-preview", async () => {
      resetDictationPreviewState();
      this.windowManager.hideTranscriptionPreview();
      return { success: true };
    });

    ipcMain.handle("resize-transcription-preview-window", async (_event, width, height) => {
      if (!dictationPreviewSessionActive) {
        return { success: false, error: "Preview session not active" };
      }
      return this.windowManager.resizeTranscriptionPreview(width, height);
    });

    ipcMain.handle("stop-dictation-preview", async (_event, options = {}) => {
      if (!dictationPreviewMode && !dictationPreviewSessionActive) {
        return { success: true, streamed: false, text: "" };
      }
      clearInterval(dictationPreviewTimer);
      dictationPreviewTimer = null;
      const display = dictationPreviewDisplay;
      let streamed = false;
      let streamedText = "";
      if (dictationPreviewStream) {
        const stream = dictationPreviewStream;
        dictationPreviewStream = null;
        const gen = dictationPreviewGen;
        const result = await stream.finish().catch(() => null);
        if (gen !== dictationPreviewGen) {
          return { success: true, streamed: false, text: "" };
        }
        if (result) {
          streamedText = result.text || "";
          // Only a clean flush is trustworthy as the final transcript.
          streamed = !result.truncated;
        }
        if (streamedText && display && dictationPreviewSessionActive) {
          this.windowManager.showTranscriptionPreview(streamedText);
        }
      } else {
        await transcribeDictationPreviewChunk();
      }
      resetDictationPreviewState({ preserveSession: display });
      if (!display || !dictationPreviewSessionActive) {
        return { success: true, streamed, text: streamedText };
      }
      this.windowManager.holdTranscriptionPreview(options);
      return { success: true, streamed, text: streamedText };
    });

    ipcMain.handle("update-transcription-text", async (_event, id, text, rawText) => {
      try {
        this.databaseManager.updateTranscriptionText(id, text, rawText);
        const updated = this.databaseManager.getTranscriptionById(id);
        return { success: true, transcription: updated };
      } catch (error) {
        debugLogger.error(
          "Failed to update transcription text",
          { id, error: error.message },
          "audio-storage"
        );
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("agent-open-note", async (_event, noteId) => {
      try {
        const note = this.databaseManager.getNote(noteId);
        await this.windowManager.createControlPanelWindow();
        this.windowManager.sendToControlPanel("navigate-to-note", {
          noteId,
          folderId: note?.folder_id ?? null,
        });
        return { success: true };
      } catch (error) {
        debugLogger.error("Failed to open note from agent:", error);
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle(
      "transcribe-audio-file-byok",
      async (
        event,
        {
          filePath,
          apiKey,
          baseUrl,
          model,
          diarize,
          provider,
          language,
          environment,
          tenant,
          transcriptionMode,
          remoteTranscriptionUrl,
          remoteTranscriptionModel,
        }
      ) => {
        const fs = require("fs");
        const BYOK_FILE_SIZE_LIMIT = 25 * 1024 * 1024; // 25 MB
        try {
          if (typeof filePath !== "string") {
            return { success: false, error: "Invalid file path" };
          }
          const realByok = resolveAllowedAudioPath(filePath);
          if (!realByok) return { success: false, error: "File path not allowed" };

          const { resolveSelfHostedRetryRoute } = await import("./retryTranscriptionRouting.js");
          const selfHostedRoute = resolveSelfHostedRetryRoute({
            transcriptionMode,
            remoteTranscriptionUrl,
            remoteTranscriptionModel,
          });

          // Fail closed: a misconfigured self-hosted setup must never fall through to BYOK.
          if (selfHostedRoute?.kind === "configuration-error") {
            return { success: false, error: selfHostedRoute.error };
          }

          if (selfHostedRoute?.kind === "self-hosted") {
            // User's own server, so the 25 MB third-party cap does not apply.
            const ext = path.extname(realByok).toLowerCase().replace(".", "");
            const { body, boundary } = buildMultipartBody(
              fs.readFileSync(realByok),
              path.basename(realByok),
              AUDIO_MIME_TYPES[ext] || "audio/mpeg",
              { model: selfHostedRoute.model, language }
            );
            const data = await postMultipart(new URL(selfHostedRoute.endpoint), body, boundary);
            if (data.statusCode !== 200) {
              throw new Error(
                data.data?.error?.message ||
                  data.data?.error ||
                  `Self-hosted API Error: ${data.statusCode}`
              );
            }
            return { success: true, text: data.data.text };
          }

          const fileSize = fs.statSync(realByok).size;
          if (fileSize > BYOK_FILE_SIZE_LIMIT) {
            return {
              success: false,
              error: "File too large. Maximum size for bring-your-own-key is 25 MB.",
            };
          }

          if (provider === "tinfoil") {
            const ext = path.extname(realByok).toLowerCase().replace(".", "");
            const { text } = await transcribeWithTinfoil({
              audioBuffer: fs.readFileSync(realByok),
              fileName: path.basename(realByok),
              contentType: AUDIO_MIME_TYPES[ext] || "audio/mpeg",
              language,
              apiKey: this.environmentManager.getTinfoilKey(),
            });
            return { success: true, text };
          }

          if (!apiKey) throw new Error("No API key configured. Add your key in Settings.");
          if (!baseUrl && provider !== "xai") {
            throw new Error("No transcription endpoint configured.");
          }

          const audioBuffer = fs.readFileSync(realByok);
          const ext = path.extname(realByok).toLowerCase().replace(".", "");
          const contentType = AUDIO_MIME_TYPES[ext] || "audio/mpeg";
          const fileName = path.basename(realByok);

          let transcriptionUrl;
          const multipartFields = {};
          if (provider === "xai") {
            // xAI STT has a fixed endpoint and accepts no model field. See #910.
            transcriptionUrl = XAI_STT_URL;
            if (language && XAI_STT_LANGUAGES.has(language)) {
              multipartFields.language = language;
              multipartFields.format = "true";
            }
          } else {
            transcriptionUrl = baseUrl.replace(/\/+$/, "");
            if (!transcriptionUrl.endsWith("/audio/transcriptions")) {
              transcriptionUrl += "/audio/transcriptions";
            }
            multipartFields.model = model || "whisper-1";
          }

          if (diarize) {
            let isMistral = false;
            let isOpenAi = false;
            try {
              const h = new URL(baseUrl).hostname;
              isMistral = h.endsWith(".mistral.ai") || h === "mistral.ai";
              isOpenAi = h.endsWith(".openai.com") || h === "openai.com";
            } catch {}
            if (isMistral) {
              multipartFields.model = model || "voxtral-mini-latest";
              multipartFields.diarize = "true";
              multipartFields.timestamp_granularities = "segment";
            } else if (isOpenAi) {
              multipartFields.model = "gpt-4o-transcribe-diarize";
              // Speaker annotations require diarized_json; verbose_json is not supported by this model.
              multipartFields.response_format = "diarized_json";
              multipartFields.chunking_strategy = "auto";
            } else {
              // The renderer gates on provider name; this re-check is by hostname.
              // A non-canonical base URL (Azure/OpenAI-compatible gateway) can
              // disagree — degrade to a plain transcript, never fail the upload.
              debugLogger.warn(
                "BYOK diarization requested but base URL is not OpenAI/Mistral; transcribing without speakers",
                { baseUrl }
              );
            }
          }

          const { body, boundary } = buildMultipartBody(
            audioBuffer,
            fileName,
            contentType,
            multipartFields
          );

          const url = new URL(transcriptionUrl);
          const data = await postMultipart(url, body, boundary, {
            Authorization: `Bearer ${apiKey}`,
          });

          if (data.statusCode === 401) {
            return { success: false, error: "Invalid API key. Check your key in Settings." };
          }
          if (data.statusCode === 429) {
            return { success: false, error: "Rate limit exceeded. Please try again later." };
          }
          if (data.statusCode !== 200) {
            throw new Error(
              data.data?.error?.message || data.data?.error || `API error: ${data.statusCode}`
            );
          }

          if (diarize && data.data?.speakers) {
            const segments = (data.data.speakers || []).map((s) => ({
              speaker: s.id || `Speaker ${s.speaker || "?"}`,
              text: s.text || "",
              start: s.start || 0,
              end: s.end || 0,
            }));
            const formatted = segments
              .map(
                (s) =>
                  `[${s.speaker}] ${formatDiarTime(s.start)} - ${formatDiarTime(s.end)}\n${s.text}`
              )
              .join("\n\n");
            return { success: true, text: formatted, diarized: true };
          }

          if (diarize && data.data?.segments) {
            const segments = data.data.segments || [];
            const formatted = segments
              .map((s) => {
                const speaker = s.speaker || "Speaker ?";
                const start = formatDiarTime(s.start || 0);
                const end = formatDiarTime(s.end || 0);
                return `[${speaker}] ${start} - ${end}\n${s.text || ""}`;
              })
              .join("\n\n");
            return { success: true, text: formatted, diarized: true };
          }

          if (diarize) {
            debugLogger.warn("BYOK diarization requested but provider returned no speaker data");
          }
          return { success: true, text: data.data.text };
        } catch (error) {
          debugLogger.error("BYOK audio file transcription error", { error: error.message });
          return { success: false, error: error.message };
        }
      }
    );

    ipcMain.handle("open-whisper-models-folder", async () => {
      try {
        const { getCacheRoot } = require("./modelDirUtils");
        const cacheRoot = getCacheRoot();
        await fs.promises.mkdir(cacheRoot, { recursive: true });
        const errMsg = await shell.openPath(cacheRoot);
        if (errMsg) return { success: false, error: errMsg };
        return { success: true };
      } catch (error) {
        debugLogger.error("Failed to open model cache folder:", error);
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("get-ydotool-status", async () => {
      const { getYdotoolStatus } = require("./ensureYdotool");
      const { execFile } = require("child_process");
      const { promisify } = require("util");
      const execFileAsync = promisify(execFile);
      const status = await getYdotoolStatus();
      const isKde = (process.env.XDG_CURRENT_DESKTOP || "").toLowerCase().includes("kde");
      let hasXclip = false;
      let hasXsel = false;
      if (isKde) {
        try {
          await execFileAsync("which", ["xclip"], { timeout: 750 });
          hasXclip = true;
        } catch {}
        try {
          await execFileAsync("which", ["xsel"], { timeout: 750 });
          hasXsel = true;
        } catch {}
      }
      return { ...status, isKde, hasXclip, hasXsel };
    });

    ipcMain.handle("get-debug-state", async () => {
      try {
        return {
          enabled: debugLogger.isEnabled(),
          logPath: debugLogger.getLogPath(),
          logLevel: debugLogger.getLevel(),
        };
      } catch (error) {
        debugLogger.error("Failed to get debug state:", error);
        return { enabled: false, logPath: null, logLevel: "info" };
      }
    });

    ipcMain.handle("set-debug-logging", async (event, enabled) => {
      try {
        const path = require("path");
        const fs = require("fs");
        const envPath = path.join(app.getPath("userData"), ".env");

        // Read current .env content
        let envContent = "";
        if (fs.existsSync(envPath)) {
          envContent = fs.readFileSync(envPath, "utf8");
        }

        // Parse lines
        const lines = envContent.split("\n");
        const logLevelIndex = lines.findIndex((line) => line.trim().startsWith("OATS_LOG_LEVEL="));

        if (enabled) {
          // Set to debug
          if (logLevelIndex !== -1) {
            lines[logLevelIndex] = "OATS_LOG_LEVEL=debug";
          } else {
            // Add new line
            if (lines.length > 0 && lines[lines.length - 1] !== "") {
              lines.push("");
            }
            lines.push("# Debug logging setting");
            lines.push("OATS_LOG_LEVEL=debug");
          }
        } else {
          // Remove or set to info
          if (logLevelIndex !== -1) {
            lines[logLevelIndex] = "OATS_LOG_LEVEL=info";
          }
        }

        // Write back
        fs.writeFileSync(envPath, lines.join("\n"), "utf8");

        // Update environment variable
        process.env.OATS_LOG_LEVEL = enabled ? "debug" : "info";

        // Refresh logger state
        debugLogger.refreshLogLevel();

        return {
          success: true,
          enabled: debugLogger.isEnabled(),
          logPath: debugLogger.getLogPath(),
        };
      } catch (error) {
        debugLogger.error("Failed to set debug logging:", error);
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("open-logs-folder", async () => {
      try {
        const logsDir = path.join(app.getPath("userData"), "logs");
        await shell.openPath(logsDir);
        return { success: true };
      } catch (error) {
        debugLogger.error("Failed to open logs folder:", error);
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("check-for-updates", async () => {
      return this.updateManager.checkForUpdates();
    });

    ipcMain.handle("download-update", async () => {
      return this.updateManager.downloadUpdate();
    });

    ipcMain.handle("install-update", async () => {
      return this.updateManager.installUpdate();
    });

    ipcMain.handle("get-app-version", async () => {
      return this.updateManager.getAppVersion();
    });

    ipcMain.handle("get-post-migration-state", () => ({
      justMigrated: postMigrationDetector.isReturningFromOldBundle(),
    }));

    ipcMain.handle("mark-bundle-migrated", () => {
      postMigrationDetector.markBundleMigrated();
    });

    ipcMain.handle("mark-bundle-migration-dismissed", () => {
      postMigrationDetector.markBundleMigrationDismissed();
    });

    ipcMain.handle("get-update-status", async () => {
      return this.updateManager.getUpdateStatus();
    });

    ipcMain.handle("get-update-info", async () => {
      return this.updateManager.getUpdateInfo();
    });

    // Agent mode handlers
    ipcMain.handle("update-agent-hotkey", async (_event, hotkey) => {
      const hotkeyManager = this.windowManager.hotkeyManager;
      const agentCallback = this.windowManager._agentHotkeyCallback;
      if (!agentCallback) {
        return { success: false, message: "Agent hotkey callback not initialized" };
      }

      if (!hotkey) {
        hotkeyManager.unregisterSlot("agent");
        this.environmentManager.saveAgentKey?.("");
        this.windowManager.reconcileNativeKeyListeners();
        return { success: true, message: "Agent hotkey cleared" };
      }

      const result = await hotkeyManager.registerSlot("agent", hotkey, agentCallback, {
        atomic: true,
      });
      this.windowManager.reconcileNativeKeyListeners();
      if (result.success) {
        this.environmentManager.saveAgentKey?.(hotkey);
        return { success: true, message: `Agent hotkey updated to: ${hotkey}` };
      }

      return {
        success: false,
        message: result.error || `Failed to update agent hotkey to: ${hotkey}`,
      };
    });

    // Re-registers the dictation shortcut live.
    //
    // Before this existed there was no such handler at all: changing the key
    // wrote localStorage and .env and sent `hotkey-changed`, which only resets
    // push-to-talk state (main.js). The global shortcut itself was bound once at
    // startup, so the setting appeared to change, silently did nothing, and only
    // took effect after a restart — if the key could be registered at all.
    ipcMain.handle("update-dictation-hotkey", async (_event, hotkey) => {
      const hotkeyManager = this.windowManager.hotkeyManager;
      const dictationCallback = hotkeyManager.hotkeyCallback;
      if (!dictationCallback) {
        return { success: false, message: "Dictation hotkey callback not initialized" };
      }

      if (!hotkey) {
        hotkeyManager.unregisterSlot("dictation");
        this.environmentManager.saveDictationKey?.("");
        this.windowManager.reconcileNativeKeyListeners();
        return { success: true, message: "Dictation hotkey cleared" };
      }

      const result = await hotkeyManager.registerSlot("dictation", hotkey, dictationCallback, {
        atomic: true,
      });
      this.windowManager.reconcileNativeKeyListeners();
      if (result.success) {
        this.environmentManager.saveDictationKey?.(hotkey);
        return { success: true, message: `Dictation hotkey updated to: ${hotkey}` };
      }

      return {
        success: false,
        message: result.error || `Failed to update dictation hotkey to: ${hotkey}`,
      };
    });

    ipcMain.handle("update-voice-agent-hotkey", async (_event, hotkey) => {
      const hotkeyManager = this.windowManager.hotkeyManager;
      const voiceAgentCallback = this.windowManager._voiceAgentHotkeyCallback;
      if (!voiceAgentCallback) {
        return { success: false, message: "Voice agent hotkey callback not initialized" };
      }

      if (!hotkey) {
        hotkeyManager.unregisterSlot("voiceAgent");
        this.environmentManager.saveVoiceAgentKey?.("");
        this.windowManager.reconcileNativeKeyListeners();
        return { success: true, message: "Voice agent hotkey cleared" };
      }

      const result = await hotkeyManager.registerSlot("voiceAgent", hotkey, voiceAgentCallback, {
        atomic: true,
      });
      this.windowManager.reconcileNativeKeyListeners();
      if (result.success) {
        this.environmentManager.saveVoiceAgentKey?.(hotkey);
        return { success: true, message: `Voice agent hotkey updated to: ${hotkey}` };
      }

      return {
        success: false,
        message: result.error || `Failed to update voice agent hotkey to: ${hotkey}`,
      };
    });

    ipcMain.handle("get-voice-agent-key", async () => {
      return this.environmentManager.getVoiceAgentKey?.() || "";
    });

    ipcMain.handle("update-search-hotkey", async (_event, hotkey) => {
      const hotkeyManager = this.windowManager.hotkeyManager;
      const searchCallback = this.windowManager._searchHotkeyCallback;
      if (!searchCallback) {
        return { success: false, message: "Search hotkey callback not initialized" };
      }

      if (!hotkey) {
        hotkeyManager.unregisterSlot("search");
        this.environmentManager.saveSearchKey?.("");
        this.windowManager.reconcileNativeKeyListeners();
        return { success: true, message: "Search hotkey cleared" };
      }

      const result = await hotkeyManager.registerSlot("search", hotkey, searchCallback, {
        atomic: true,
      });
      this.windowManager.reconcileNativeKeyListeners();
      if (result.success) {
        this.environmentManager.saveSearchKey?.(hotkey);
        return { success: true, message: `Search hotkey updated to: ${hotkey}` };
      }

      return {
        success: false,
        message: result.error || `Failed to update search hotkey to: ${hotkey}`,
      };
    });

    ipcMain.handle("get-search-key", async () => {
      return this.environmentManager.getSearchKey?.() || "";
    });

    ipcMain.handle("consume-pending-focus-search", () => {
      return this.windowManager.consumePendingFocusSearch?.() ?? false;
    });

    ipcMain.handle("update-translation-hotkey", async (_event, hotkey) => {
      const hotkeyManager = this.windowManager.hotkeyManager;
      const translationCallback = this.windowManager._translationHotkeyCallback;
      if (!translationCallback) {
        return { success: false, message: "Translation hotkey callback not initialized" };
      }

      if (!hotkey) {
        hotkeyManager.unregisterSlot("translation");
        this.environmentManager.saveTranslationKey?.("");
        this.windowManager.reconcileNativeKeyListeners();
        return { success: true, message: "Translation hotkey cleared" };
      }

      const result = await hotkeyManager.registerSlot("translation", hotkey, translationCallback, {
        atomic: true,
      });
      this.windowManager.reconcileNativeKeyListeners();
      if (result.success) {
        this.environmentManager.saveTranslationKey?.(hotkey);
        return { success: true, message: `Translation hotkey updated to: ${hotkey}` };
      }

      return {
        success: false,
        message: result.error || `Failed to update translation hotkey to: ${hotkey}`,
      };
    });

    ipcMain.handle("get-translation-key", async () => {
      return this.environmentManager.getTranslationKey?.() || "";
    });

    ipcMain.handle("get-agent-key", async () => {
      return this.environmentManager.getAgentKey?.() || "";
    });

    ipcMain.handle("save-agent-key", async (_event, key) => {
      return this.environmentManager.saveAgentKey?.(key) || { success: true };
    });

    ipcMain.handle("toggle-agent-overlay", async () => {
      void this.windowManager.toggleAgentOverlay();
      return { success: true };
    });

    ipcMain.handle("hide-agent-overlay", async () => {
      this.windowManager.hideAgentOverlay();
      return { success: true };
    });

    ipcMain.handle("resize-agent-window", async (_event, width, height) => {
      this.windowManager.resizeAgentWindow(width, height);
      return { success: true };
    });

    ipcMain.handle("get-agent-window-bounds", async () => {
      return this.windowManager.getAgentWindowBounds();
    });

    ipcMain.handle("set-agent-window-bounds", async (_event, x, y, width, height) => {
      this.windowManager.setAgentWindowBounds(x, y, width, height);
      return { success: true };
    });

    ipcMain.handle("acquire-recording-lock", async (_event, pipeline) => {
      if (this._activeRecordingPipeline && this._activeRecordingPipeline !== pipeline) {
        return { success: false, holder: this._activeRecordingPipeline };
      }
      this._activeRecordingPipeline = pipeline;
      return { success: true };
    });

    ipcMain.handle("release-recording-lock", async (_event, pipeline) => {
      if (this._activeRecordingPipeline === pipeline) {
        this._activeRecordingPipeline = null;
      }
      return { success: true };
    });

    ipcMain.handle("search-contacts", async (_event, query) => {
      try {
        const contacts = this.databaseManager.searchContacts(query);
        return { success: true, contacts };
      } catch (error) {
        return { success: false, contacts: [] };
      }
    });

    ipcMain.handle("upsert-contact", async (_event, contact) => {
      try {
        this.databaseManager.upsertContacts([contact]);
        return { success: true };
      } catch (error) {
        return { success: false };
      }
    });

    ipcMain.handle("get-md5-hash", (_event, text) => {
      return crypto.createHash("md5").update(text.toLowerCase().trim()).digest("hex");
    });

    ipcMain.handle("meeting-detection-get-preferences", async () => {
      try {
        return { success: true, preferences: this.meetingDetectionEngine.getPreferences() };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("meeting-detection-set-preferences", async (_event, prefs) => {
      try {
        this.meetingDetectionEngine.setPreferences(prefs);
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    const NOTIFICATION_PREF_KEYS = new Set([
      "notificationsEnabled",
      "notifyMeetingDetection",
      "notifyCalendarReminders",
      "notifyUpdates",
    ]);

    ipcMain.handle("sync-notification-preferences", async (_event, prefs) => {
      try {
        if (!prefs || typeof prefs !== "object") {
          return { success: false, error: "Invalid preferences" };
        }
        for (const [k, v] of Object.entries(prefs)) {
          if (NOTIFICATION_PREF_KEYS.has(k)) {
            this.windowManager.notificationPrefs[k] = !!v;
          }
        }
        // Detection only serves the notification, so the toggle also gates the detector.
        const { notificationsEnabled, notifyMeetingDetection } =
          this.windowManager.notificationPrefs;
        this.meetingDetectionEngine?.setPreferences({
          audioDetection: notificationsEnabled && notifyMeetingDetection,
        });
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("meeting-set-speaker-diarization-enabled", async (_event, payload) => {
      try {
        this.speakerDiarizationEnabled = payload?.enabled !== false;
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("whisper-vad-get-config", async () => {
      try {
        return { success: true, config: this._getWhisperVadSettings() };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("whisper-vad-set-config", async (_event, payload) => {
      try {
        const config = this._setWhisperVadSettings(payload || {});
        return { success: true, config };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("meeting-set-session-speaker-config", async (_event, payload) => {
      try {
        const enabled = payload?.enabled !== false;
        const expectedCount = Math.max(
          1,
          Math.min(
            MAX_SPEAKER_COUNT,
            Number(payload?.expectedCount) || DEFAULT_EXPECTED_SPEAKER_COUNT
          )
        );
        // `countKnown: false`: the count is a ceiling, not a fact (Barley has
        // no invite to read it from), so the pass after Finish counts.
        const countKnown = payload?.countKnown !== false;
        this.activeMeetingSpeakerConfig = { enabled, expectedCount, countKnown };
        liveSpeakerIdentifier.setEnabled(enabled);
        // Live identification only labels other speakers (the mic track is "you"),
        // so cap at expectedCount - 1 to match resolveSessionMaxSpeakers().
        liveSpeakerIdentifier.setMaxSpeakers(Math.max(1, expectedCount - 1));
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("meeting-notification-respond", async (_event, detectionId, action) => {
      try {
        await this.meetingDetectionEngine.handleNotificationResponse(detectionId, action);
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("get-meeting-notification-data", async () => {
      return this.windowManager?._pendingNotificationData ?? null;
    });

    ipcMain.handle("meeting-notification-ready", async () => {
      this.windowManager?.showNotificationWindow();
    });

    ipcMain.handle("get-update-notification-data", async () => {
      return this.windowManager?._pendingUpdateNotificationData ?? null;
    });

    ipcMain.handle("update-notification-ready", async () => {
      this.windowManager?.showUpdateNotificationWindow();
    });

    ipcMain.handle("update-notification-respond", async (_event, action) => {
      this.windowManager?.dismissUpdateNotification();
      if (action === "update") {
        try {
          await this.updateManager?.downloadUpdate();
        } catch (error) {
          console.error("Failed to start update download from notification:", error);
        }
      }
      return { success: true };
    });

    // Note files (markdown mirror) handlers
    ipcMain.handle("note-files-set-enabled", async (_event, enabled, customPath, options) => {
      try {
        this._noteFilesEnabled = !!enabled;
        if (!enabled) return { success: true };
        const basePath = customPath || path.join(app.getPath("userData"), "notes");
        if (options?.skipRebuild) {
          require("./markdownMirror").init(basePath);
        } else {
          this._rebuildMirror(basePath);
        }
        return { success: true };
      } catch (error) {
        debugLogger.error(
          "Failed to set note-files enabled",
          { error: error.message },
          "note-files"
        );
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("note-files-set-path", async (_event, newPath) => {
      try {
        if (!this._noteFilesEnabled) return { success: false, error: "Note files not enabled" };
        this._rebuildMirror(newPath);
        return { success: true };
      } catch (error) {
        debugLogger.error("Failed to set note-files path", { error: error.message }, "note-files");
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("note-files-rebuild", async () => {
      try {
        if (!this._noteFilesEnabled) return { success: false, error: "Note files not enabled" };
        this._rebuildMirror();
        return { success: true };
      } catch (error) {
        debugLogger.error("Failed to rebuild note files", { error: error.message }, "note-files");
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("note-files-get-default-path", async () => {
      return path.join(app.getPath("userData"), "notes");
    });

    ipcMain.handle("show-note-file", async (_event, noteId) => {
      try {
        const markdownMirror = require("./markdownMirror");
        const filePath = markdownMirror.getNotePath(noteId);
        if (!filePath) return { success: false };
        shell.showItemInFolder(filePath);
        return { success: true };
      } catch (error) {
        debugLogger.error(
          "Failed to show note file",
          { noteId, error: error.message },
          "note-files"
        );
        return { success: false };
      }
    });

    ipcMain.handle("show-folder-in-explorer", async (_event, folderName) => {
      try {
        const markdownMirror = require("./markdownMirror");
        const dirPath = markdownMirror.getFolderPath(folderName);
        if (!dirPath) return { success: false };
        await shell.openPath(dirPath);
        return { success: true };
      } catch (error) {
        debugLogger.error(
          "Failed to show folder",
          { folderName, error: error.message },
          "note-files"
        );
        return { success: false };
      }
    });

    ipcMain.handle("note-files-pick-folder", async () => {
      try {
        const { dialog } = require("electron");
        const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
        if (result.canceled || !result.filePaths.length) {
          return { canceled: true };
        }
        return { canceled: false, path: result.filePaths[0] };
      } catch (error) {
        debugLogger.error("Failed to pick folder", { error: error.message }, "note-files");
        return { canceled: true };
      }
    });

    ipcMain.handle("get-speaker-mappings", async (_event, noteId) => {
      return this.databaseManager.getSpeakerMappings(noteId);
    });

    ipcMain.handle(
      "set-speaker-mapping",
      async (_event, noteId, speakerId, displayName, email, profileId) => {
        const embeddings = this.databaseManager.getNoteSpeakerEmbeddings(noteId);
        const noteSpeakerEmbedding = embeddings.find((e) => e.speaker_id === speakerId);
        const liveSpeakerEmbedding = liveSpeakerIdentifier.getSpeakerEmbedding(speakerId);
        const speakerEmbeddingBuffer =
          noteSpeakerEmbedding?.embedding ||
          (liveSpeakerEmbedding ? Buffer.from(liveSpeakerEmbedding.buffer) : null);

        let resolvedProfileId = profileId ?? null;
        if (speakerEmbeddingBuffer) {
          const profile = this.databaseManager.upsertSpeakerProfile(
            displayName,
            email || null,
            speakerEmbeddingBuffer,
            resolvedProfileId
          );
          resolvedProfileId = profile.id;
          this._retroactiveMapping(profile);
        }

        this.databaseManager.setSpeakerMapping(noteId, speakerId, resolvedProfileId, displayName);
        liveSpeakerIdentifier.mapSpeaker(speakerId, resolvedProfileId, displayName, noteId);
        return { success: true, profileId: resolvedProfileId };
      }
    );

    // A room conversation's voices, under the numbers the reader sees
    // (applyConversationSpeakers), kept so that naming one teaches Barley.
    ipcMain.handle("save-room-voices", async (_event, noteId, voices) => {
      try {
        this.databaseManager.saveRoomVoices(noteId, roomVoiceEmbeddings.MODEL_FILE, voices);
        return { success: true };
      } catch (error) {
        return { success: false, error: error.message };
      }
    });

    // A reader named a voice of a room conversation (or took the name back):
    // from now on Barley knows that voice as that person (knownVoices.mjs).
    ipcMain.handle("name-room-voice", async (_event, noteId, speakerId, name) => {
      return { success: true, kept: this.databaseManager.nameRoomVoice(noteId, speakerId, name) };
    });

    // "Who said this?" (voiceQuestions.mjs): the voices of a room conversation
    // that may be asked about, each with the people Barley knows that are ASK
    // alike or more (at most three, the most alike first); how many of its
    // voices were asked about already; and the names Barley knows, for the
    // name field. A conversation is never compared with its own voices.
    ipcMain.handle("room-voice-questions", async (_event, noteId) => {
      const none = { voices: [], asked: 0, names: [] };
      try {
        const model = roomVoiceEmbeddings.MODEL_FILE;
        const voices = this.databaseManager.getRoomVoicesToAsk(noteId, model);
        if (!Object.keys(voices).length) return none;
        const people = this.databaseManager.getKnownRoomPeople(model, 20, noteId);
        const { rankPeople, KNOWN_VOICES } = await import("./knownVoices.mjs");
        return {
          voices: Object.entries(voices).map(([speaker, voice]) => ({
            speaker,
            candidates: rankPeople(voice, people)
              .filter((candidate) => candidate.similarity >= KNOWN_VOICES.ASK)
              .slice(0, 3),
          })),
          asked: this.databaseManager.countAskedRoomVoices(noteId),
          names: people.map((person) => person.name),
        };
      } catch (error) {
        debugLogger.warn("Voice questions not read", { error: error.message });
        return none;
      }
    });

    // The reader answered or skipped the question about a voice: it is not
    // asked about again.
    ipcMain.handle("room-voice-asked", async (_event, noteId, speakerId) => {
      return { success: this.databaseManager.markRoomVoiceAsked(noteId, speakerId) };
    });

    ipcMain.handle("remove-speaker-mapping", async (_event, noteId, speakerId) => {
      this.databaseManager.removeSpeakerMapping(noteId, speakerId);
      return { success: true };
    });

    ipcMain.handle("get-speaker-profiles", async () => {
      return this.databaseManager.getSpeakerProfiles();
    });

    ipcMain.handle("attach-speaker-email", async (_event, profileId, email) => {
      try {
        const profile = this.databaseManager.attachEmailToProfile(profileId, email);
        this._retroactiveMapping(profile);
        return {
          success: true,
          profile: {
            id: profile.id,
            display_name: profile.display_name,
            email: profile.email,
            sample_count: profile.sample_count,
          },
        };
      } catch (error) {
        debugLogger.error(
          "Failed to attach email to speaker profile",
          { error: error.message },
          "speaker"
        );
        return { success: false, error: error.message };
      }
    });

    ipcMain.handle("save-note-speaker-embeddings", async (_event, noteId, embeddingsObj) => {
      const buffers = {};
      for (const [speakerId, arr] of Object.entries(embeddingsObj)) {
        buffers[speakerId] = Buffer.from(new Float32Array(arr).buffer);
      }
      this.databaseManager.saveNoteSpeakerEmbeddings(noteId, buffers);
      this._tryAutoLabelOneOnOne(noteId);
      return { success: true };
    });
  }

  _retroactiveMapping(profile) {
    setImmediate(async () => {
      try {
        const speakerEmbeddings = require("./speakerEmbeddings");
        const noteIds = this.databaseManager.getNotesWithUnmappedSpeakers();

        const profileEmb = new Float32Array(
          profile.embedding.buffer,
          profile.embedding.byteOffset,
          profile.embedding.byteLength / 4
        );

        for (const noteId of noteIds) {
          const embeddings = this.databaseManager.getNoteSpeakerEmbeddings(noteId);
          const existing = this.databaseManager.getSpeakerMappings(noteId);
          const mappedSpeakers = new Set(existing.map((m) => m.speaker_id));
          for (const emb of embeddings) {
            if (mappedSpeakers.has(emb.speaker_id)) continue;

            const speakerEmb = new Float32Array(
              emb.embedding.buffer,
              emb.embedding.byteOffset,
              emb.embedding.byteLength / 4
            );
            const similarity = speakerEmbeddings.cosineSimilarity(profileEmb, speakerEmb);

            if (similarity > 0.6) {
              this.databaseManager.setSpeakerMapping(
                noteId,
                emb.speaker_id,
                profile.id,
                profile.display_name
              );

              const note = this.databaseManager.getNote(noteId);
              if (note?.transcript) {
                try {
                  const segments = JSON.parse(note.transcript);
                  let changed = false;
                  for (const seg of segments) {
                    if (seg.speaker === emb.speaker_id && !seg.speakerName) {
                      if (canAutoRelabelSpeaker(seg)) {
                        applyConfirmedSpeaker(seg, {
                          speakerName: profile.display_name,
                          speakerIsPlaceholder: false,
                        });
                      } else {
                        seg.speakerName = profile.display_name;
                        seg.speakerIsPlaceholder = false;
                      }
                      changed = true;
                    }
                  }
                  if (changed) {
                    this.databaseManager.updateNote(noteId, {
                      transcript: JSON.stringify(segments),
                    });
                  }
                } catch (_) {}
              }
            }
          }
        }
      } catch (err) {
        debugLogger.warn("Retroactive speaker mapping failed", { error: err.message });
      }
    });
  }

  _tryAutoLabelOneOnOne(noteId) {
    setImmediate(async () => {
      try {
        const note = this.databaseManager.getNote(noteId);
        const other = this._resolveOneOnOneOtherParticipant(note?.participants);
        if (!other) return;
        const { displayName, email } = other;

        const embeddings = this.databaseManager.getNoteSpeakerEmbeddings(noteId);
        if (!embeddings.length) return;

        const existingMappings = this.databaseManager.getSpeakerMappings(noteId);
        const mappedSpeakers = new Set(existingMappings.map((m) => m.speaker_id));

        const transcript = note.transcript ? JSON.parse(note.transcript) : [];
        const systemSpeakers = new Set(
          transcript.filter((s) => s.source !== "mic" && s.speaker).map((s) => s.speaker)
        );

        const unmapped = embeddings.filter(
          (e) => !mappedSpeakers.has(e.speaker_id) && systemSpeakers.has(e.speaker_id)
        );
        if (!unmapped.length) return;

        let profile = null;
        for (const emb of unmapped) {
          profile = this.databaseManager.upsertSpeakerProfile(
            displayName,
            email,
            emb.embedding,
            profile?.id ?? null
          );
          this.databaseManager.setSpeakerMapping(noteId, emb.speaker_id, profile.id, displayName);
          liveSpeakerIdentifier.mapSpeaker(emb.speaker_id, profile.id, displayName, noteId);
        }

        const unmappedSystemSpeakers = new Set(unmapped.map((e) => e.speaker_id));
        let changed = false;
        for (const seg of transcript) {
          if (!unmappedSystemSpeakers.has(seg.speaker)) continue;
          if (seg.speakerName && !seg.speakerIsPlaceholder) continue;
          if (canAutoRelabelSpeaker(seg)) {
            applyConfirmedSpeaker(seg, { speakerName: displayName, speakerIsPlaceholder: false });
          } else {
            seg.speakerName = displayName;
            seg.speakerIsPlaceholder = false;
          }
          changed = true;
        }

        if (changed) {
          this.databaseManager.updateNote(noteId, { transcript: JSON.stringify(transcript) });
          const updated = this.databaseManager.getNote(noteId);
          if (updated) this.broadcastToWindows("note-updated", updated);
        }

        if (profile) this._retroactiveMapping(profile);

        debugLogger.info(
          "Auto-labeled 1-on-1 meeting speakers",
          { noteId, displayName, speakerCount: unmapped.length },
          "speaker"
        );
      } catch (err) {
        debugLogger.warn("Auto-label 1-on-1 failed", { noteId, error: err.message }, "speaker");
      }
    });
  }

  _applySpeakerName(segments, speakerId, displayName) {
    if (!displayName) {
      return;
    }

    for (const segment of segments) {
      if (segment.speaker !== speakerId) {
        continue;
      }

      applyConfirmedSpeaker(segment, {
        speakerName: displayName,
        speakerIsPlaceholder: false,
        suggestedName: undefined,
        suggestedProfileId: undefined,
      });
    }
  }

  _reconcileLiveSpeakerState(liveSpeakerState, speakerEmbeddingsMap, enrichedSegments) {
    if (!liveSpeakerState || !speakerEmbeddingsMap) {
      return new Set();
    }

    const speakerEmbeddings = require("./speakerEmbeddings");
    const reconciledSpeakers = new Set();
    const usedLiveSpeakers = new Set();
    const noteMappings = new Map();

    const liveEntries = Object.entries(liveSpeakerState)
      .map(([speakerId, data]) => ({
        speakerId,
        displayName: data?.displayName || null,
        profileId: data?.profileId ?? null,
        noteId: data?.noteId ?? null,
        embedding: Array.isArray(data?.embedding) ? new Float32Array(data.embedding) : null,
      }))
      .filter((entry) => entry.embedding);

    const getMappingsForNote = (noteId) => {
      if (!noteMappings.has(noteId)) {
        noteMappings.set(noteId, this.databaseManager.getSpeakerMappings(noteId));
      }
      return noteMappings.get(noteId);
    };

    for (const [mappedId, embeddingArray] of Object.entries(speakerEmbeddingsMap)) {
      let bestEntry = null;
      let bestSimilarity = 0;

      for (const entry of liveEntries) {
        if (usedLiveSpeakers.has(entry.speakerId)) {
          continue;
        }

        const similarity = speakerEmbeddings.cosineSimilarity(
          new Float32Array(embeddingArray),
          entry.embedding
        );
        if (similarity > bestSimilarity) {
          bestSimilarity = similarity;
          bestEntry = entry;
        }
      }

      if (!bestEntry || bestSimilarity <= 0.6) {
        continue;
      }

      usedLiveSpeakers.add(bestEntry.speakerId);
      reconciledSpeakers.add(mappedId);

      let displayName = bestEntry.displayName;
      let profileId = bestEntry.profileId;

      if (bestEntry.noteId) {
        const liveMapping = getMappingsForNote(bestEntry.noteId).find(
          (mapping) => mapping.speaker_id === bestEntry.speakerId
        );
        if (liveMapping) {
          displayName = liveMapping.display_name || displayName;
          profileId = liveMapping.profile_id ?? profileId;
          this.databaseManager.setSpeakerMapping(
            bestEntry.noteId,
            mappedId,
            profileId,
            displayName
          );
          this.databaseManager.removeSpeakerMapping(bestEntry.noteId, bestEntry.speakerId);
        } else if (displayName) {
          this.databaseManager.setSpeakerMapping(
            bestEntry.noteId,
            mappedId,
            profileId,
            displayName
          );
        }
      }

      this._applySpeakerName(enrichedSegments, mappedId, displayName);
    }

    return reconciledSpeakers;
  }

  _resolveSpeakerExpectation({ sessionConfig, noteId, observedSpeakerIds }) {
    // Nobody said how many: the whole call is clustered by its own threshold,
    // up to the most Barley follows. Passing the ceiling as the count forced
    // seven people onto a call of two.
    if (sessionConfig?.countKnown === false) {
      return { numSpeakers: -1, cap: Math.max(1, MAX_SPEAKER_COUNT - 1) };
    }
    if (sessionConfig?.expectedCount) {
      const total = Math.min(sessionConfig.expectedCount, MAX_SPEAKER_COUNT);
      const numSpeakers = Math.max(1, total - 1);
      return { numSpeakers, cap: numSpeakers };
    }

    let attendees = [];
    if (noteId) {
      try {
        const note = this.databaseManager.getNote(noteId);
        attendees = parseAttendees(note?.participants);
      } catch (_) {
        attendees = [];
      }
    }
    if (attendees.length >= 2) {
      const numSpeakers = Math.min(attendees.length, MAX_SPEAKER_COUNT);
      return { numSpeakers, cap: numSpeakers };
    }

    if (observedSpeakerIds.size >= 2) {
      const numSpeakers = Math.min(observedSpeakerIds.size, MAX_SPEAKER_COUNT);
      return { numSpeakers, cap: numSpeakers };
    }

    return { numSpeakers: -1, cap: DEFAULT_EXPECTED_SPEAKER_COUNT };
  }

  _startOrSkipDiarization(
    sessionId,
    rawPcmPath,
    audioStartedAt,
    transcriptSegments,
    win,
    liveSpeakerState = null,
    sessionConfig = null,
    noteId = null
  ) {
    const send = (payload) => {
      if (win && !win.isDestroyed()) {
        win.webContents.send("meeting-diarization-complete", { sessionId, ...payload });
      }
    };

    const diarizationEnabled = (sessionConfig?.enabled ?? this.speakerDiarizationEnabled) !== false;

    if (!diarizationEnabled || !this.diarizationManager?.isAvailable() || !rawPcmPath) {
      send({
        segments: transcriptSegments.map((segment, index) => ({
          ...segment,
          id: segment.id || `segment-${index}`,
        })),
      });
      return;
    }

    const fs = require("fs");

    (async () => {
      let tmpWav = null;
      try {
        tmpWav = await this.diarizationManager.convertRawPcmToWav(rawPcmPath, 24000);
        const observedSpeakerIds = new Set(
          transcriptSegments
            .filter((segment) => segment.source === "system" && segment.speaker)
            .map((segment) => segment.speaker)
        );
        for (const speakerId of Object.keys(liveSpeakerState || {})) {
          observedSpeakerIds.add(speakerId);
        }

        if (observedSpeakerIds.size > 10) {
          debugLogger.warn("Excessive speaker count from live identification", {
            observedSpeakers: observedSpeakerIds.size,
          });
        }

        const { numSpeakers, cap } = this._resolveSpeakerExpectation({
          sessionConfig,
          noteId,
          observedSpeakerIds,
        });
        let diarizationSegments = await this.diarizationManager.diarize(
          tmpWav,
          numSpeakers > 0 ? { numSpeakers } : {}
        );
        if (cap != null) {
          diarizationSegments = this.diarizationManager.capSpeakerClusters(
            diarizationSegments,
            cap
          );
        }

        const startMs =
          (Number.isFinite(audioStartedAt) && audioStartedAt) ||
          transcriptSegments.find((segment) => segment.source === "system")?.timestamp ||
          transcriptSegments[0]?.timestamp ||
          0;
        const isEpochMs = startMs > 1e9;
        const normalized = transcriptSegments.map((seg) => ({
          ...seg,
          // The line's own time, so the renderer can find it again.
          at: seg.timestamp,
          timestamp:
            seg.timestamp != null
              ? isEpochMs
                ? (seg.timestamp - startMs) / 1000
                : seg.timestamp
              : undefined,
        }));

        const enrichedSegments = this.diarizationManager.mergeWithTranscript(
          normalized,
          diarizationSegments
        );

        const speakerSet = new Set(diarizationSegments.map((d) => d.speaker));
        const speakerRenumber = new Map();
        let sIdx = 0;
        for (const sp of speakerSet) {
          speakerRenumber.set(sp, `speaker_${sIdx}`);
          sIdx++;
        }

        let speakerEmbeddingsMap = null;
        const speakerEmb = require("./speakerEmbeddings");
        try {
          if (speakerEmb.isAvailable() && tmpWav) {
            const speakerIds = [...new Set(diarizationSegments.map((s) => s.speaker))];
            speakerEmbeddingsMap = {};

            for (const spk of speakerIds) {
              const segs = diarizationSegments.filter((s) => s.speaker === spk);
              const sorted = segs.sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 3);
              const embeddings = [];
              for (const seg of sorted) {
                if (seg.end - seg.start < 1.5) continue;
                const emb = await speakerEmb.extractEmbedding(tmpWav, seg.start, seg.end);
                if (emb) embeddings.push(emb);
              }
              if (embeddings.length > 0) {
                const centroid = speakerEmb.computeCentroid(embeddings);
                const mappedId = speakerRenumber.get(spk) || spk;
                speakerEmbeddingsMap[mappedId] = Array.from(centroid);
              }
            }
          }
        } catch (err) {
          debugLogger.debug("Speaker embedding extraction skipped", { error: err.message });
        }

        const reconciledSpeakers = this._reconcileLiveSpeakerState(
          liveSpeakerState,
          speakerEmbeddingsMap,
          enrichedSegments
        );

        if (speakerEmbeddingsMap) {
          try {
            const profiles = this.databaseManager.getSpeakerProfiles(true);

            if (profiles.length > 0) {
              for (const [mappedId, embArr] of Object.entries(speakerEmbeddingsMap)) {
                const alreadyMapped = enrichedSegments.some(
                  (segment) => segment.speaker === mappedId && segment.speakerName
                );
                if (reconciledSpeakers.has(mappedId) || alreadyMapped) {
                  continue;
                }

                const emb = new Float32Array(embArr);
                let bestProfile = null;
                let bestSim = 0;

                for (const profile of profiles) {
                  const profileEmb = new Float32Array(
                    profile.embedding.buffer,
                    profile.embedding.byteOffset,
                    profile.embedding.byteLength / 4
                  );
                  const sim = speakerEmb.cosineSimilarity(emb, profileEmb);
                  if (sim > bestSim) {
                    bestSim = sim;
                    bestProfile = profile;
                  }
                }

                if (bestProfile && bestSim > 0.6) {
                  for (const seg of enrichedSegments) {
                    if (seg.speaker === mappedId) {
                      applyConfirmedSpeaker(seg, {
                        speakerName: bestProfile.display_name,
                        speakerIsPlaceholder: false,
                        suggestedName: undefined,
                        suggestedProfileId: undefined,
                      });
                    }
                  }
                } else if (bestProfile && bestSim > 0.5) {
                  for (const seg of enrichedSegments) {
                    if (seg.speaker === mappedId) {
                      if (isSpeakerLocked(seg)) {
                        continue;
                      }
                      applySuggestedSpeaker(seg, {
                        suggestedName: bestProfile.display_name,
                        suggestedProfileId: bestProfile.id,
                      });
                    }
                  }
                }
              }
            }
          } catch (err) {
            debugLogger.debug("Auto speaker recognition skipped", { error: err.message });
          }
        }

        // Each line from this computer's audio, with the voice the whole call
        // puts it on: the renderer replaces the live guesses with it
        // (applyCallRecount, helpers/callSpeakers.mjs).
        const recount = enrichedSegments
          .filter((seg) => seg.source === "system" && seg.speaker && Number.isFinite(seg.at))
          .map((seg) => ({ timestamp: seg.at, text: seg.text, speaker: seg.speaker }));
        send({
          noteId,
          recount,
          segments: enrichedSegments,
          speakerEmbeddings: speakerEmbeddingsMap,
        });
      } catch (err) {
        debugLogger.warn("Background diarization failed", { error: err.message });
        send({ segments: [] });
      } finally {
        try {
          fs.unlinkSync(rawPcmPath);
        } catch (_) {}
        if (tmpWav) {
          try {
            fs.unlinkSync(tmpWav);
          } catch (_) {}
        }
      }
    })();
  }

  deleteTranscriptionInternal(id) {
    this.audioStorageManager.deleteAudio(id);
    const result = this.databaseManager.deleteTranscription(id);
    if (result?.success) {
      setImmediate(() => {
        this.broadcastToWindows("transcription-deleted", { id });
      });
    }
    return result;
  }

  deleteNoteInternal(id) {
    const result = this.databaseManager.deleteNote(id);
    if (result?.success) {
      setImmediate(() => this.broadcastToWindows("note-deleted", { id }));
      this._asyncVectorDelete(id);
      this._asyncMirrorDelete(id);
    }
    return result;
  }

  broadcastToWindows(channel, payload) {
    const libraryChanged = [
      "note-added",
      "note-updated",
      "note-deleted",
      "conversation-groups-changed",
    ].includes(channel);
    const windows = BrowserWindow.getAllWindows();
    windows.forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
        if (libraryChanged) win.webContents.send("conversation-library-changed");
      }
    });
  }
}

module.exports = IPCHandlers;
