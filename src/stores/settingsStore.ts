import { create } from "zustand";
import { API_ENDPOINTS } from "../config/constants";
import i18n, { normalizeUiLanguage } from "../i18n";
import { ensureAgentNameInDictionary } from "../utils/agentName";
import logger from "../utils/logger";
import whisperVadConstants from "../constants/whisperVad.json";
import type { LocalTranscriptionProvider, InferenceMode, SelfHostedType } from "../types/electron";
import type { GoogleCalendarAccount } from "../types/calendar";
import { PROMPT_KIND_LIST, type PromptKind } from "../config/prompts/registry";
import { deriveReasoningMode, buildReasoningScopePatches } from "../helpers/reasoningRouting";
import {
  INFERENCE_SCOPES,
  type InferenceScope,
  type InferenceScopeDefinition,
  type InferenceScopeStoreKeys,
} from "../config/inferenceScopes";
import type {
  TranscriptionSettings,
  CleanupSettings,
  HotkeySettings,
  OnboardingSettings,
  MicrophoneSettings,
  ApiKeySettings,
  PrivacySettings,
  ThemeSettings,
  ChatAgentSettings,
} from "../hooks/useSettings";
import type { Snippet } from "../utils/snippets";
import { resolveConversationDetail } from "../helpers/conversationDetail.mjs";
import { resolveUiMode } from "../helpers/uiMode.mjs";
import { resolveFlowView } from "../helpers/conversationFlow.mjs";
import { resolveDictationEnabled } from "../helpers/dictationSetting.mjs";
import {
  defaultWhisperModel,
  migrateStoredWhisperModel,
} from "../helpers/bundledWhisperModels.mjs";
import { followsDefaultModel, settingWhisperModel, TURBO_MODEL } from "../helpers/speechTier.mjs";
import { PARAKEET_ROOM_MODEL, planLocalSetup } from "../helpers/localSetup.mjs";
import {
  FEATURE_ROUTES_KEY,
  changeFeatureRoute,
  isWritingProvider,
  migrateFeaturePreferences,
  pinWritingProvider,
  availableWritingProvider,
  isUsableFeatureKey,
  processingChoice,
  readFeaturePreferences,
  resolveFeatureRoute,
  roomsOnThisMac,
  setRoomsOnThisMac,
  type Feature,
  type FeaturePreferences,
  type Provider,
  type Route,
  type RouteKeyStatus,
} from "../helpers/featureRoutes.mjs";
import {
  NO_KEYS,
  defaultKeyOf,
  featuresForNewKey,
  isKeyProvider,
  keyUsable,
  normalizeKeyRecords,
  resolveFeatureKey,
  singleKeyEdit,
  type KeyRecords,
} from "../helpers/apiKeys.mjs";
import {
  ROOM_SPEECH_PREFERENCE,
  followsRoomSpeechDefault,
  migrateRoomSpeechDefault,
} from "../helpers/roomSpeechPreference.mjs";
import {
  LOCAL_SETUP_AUTHORIZED,
  migrateLocalSetupAuthorization,
} from "../helpers/localSetupConsent.mjs";
import {
  defaultWritingModel,
  CLOUD_WRITING_MODELS,
  followsDefaultWritingModel,
  migrateStoredWritingModel,
  WRITING_MODEL_KEY,
  WRITING_PROVIDER_KEY,
} from "../helpers/writingTier.mjs";
import { startDeviceTier, useDeviceTierStore } from "./deviceTierStore";
import type { DeviceTierSnapshot } from "../types/electron";
import {
  DEFAULT_SPEECH_LANGUAGE,
  migrateSpeechLanguageDefault,
  resolveSpeechLanguage,
} from "../helpers/speechLanguage.mjs";
import { getArch, getCachedPlatform } from "../utils/platform";
import { writingKeyPresent } from "../utils/writingKeys";

/** Which interface Oats wears. See `uiMode.mjs`. */
export type UiMode = "work" | "field";

/** The Conversation surface's two compositions. See `conversationDetail.mjs`. */
export type ConversationDetail = "clean" | "detailed";

/** How the conversation flow card draws its topics. See `conversationFlow.mjs`. */
export type ConversationFlowView = "lanes" | "graph";

let _ReasoningService: typeof import("../services/ReasoningService").default | null = null;

const isBrowser = typeof window !== "undefined";

function readString(key: string, fallback: string): string {
  if (!isBrowser) return fallback;
  return localStorage.getItem(key) ?? fallback;
}

function readBoolean(key: string, fallback: boolean): boolean {
  if (!isBrowser) return fallback;
  const stored = localStorage.getItem(key);
  if (stored === null) return fallback;
  if (fallback === true) return stored !== "false";
  return stored === "true";
}

function readStringArray(key: string, fallback: string[]): string[] {
  if (!isBrowser) return fallback;
  const stored = localStorage.getItem(key);
  if (stored === null) return fallback;
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

// One-time migration for legacy `meetingFollows{Transcription,Reasoning}` flags.
// When the flag was true (the default), meeting/note recordings inherited the
// main dictation/intelligence settings. We've removed the toggle; copy the
// effective values into the dedicated meeting fields so post-migration reads
// (which always go through meeting fields) preserve every existing user's
// behavior. After migration the flag stays at "false" as a marker so this
// never runs again. Safe to delete after a few releases.
const MEETING_TRANSCRIPTION_PAIRS: ReadonlyArray<[string, string]> = [
  ["useLocalWhisper", "meetingUseLocalWhisper"],
  ["whisperModel", "meetingWhisperModel"],
  ["localTranscriptionProvider", "meetingLocalTranscriptionProvider"],
  ["parakeetModel", "meetingParakeetModel"],
  ["cloudTranscriptionProvider", "meetingCloudTranscriptionProvider"],
  ["cloudTranscriptionModel", "meetingCloudTranscriptionModel"],
  ["cloudTranscriptionBaseUrl", "meetingCloudTranscriptionBaseUrl"],
  ["cloudTranscriptionMode", "meetingCloudTranscriptionMode"],
  ["transcriptionMode", "meetingTranscriptionMode"],
  ["remoteTranscriptionType", "meetingRemoteTranscriptionType"],
  ["remoteTranscriptionUrl", "meetingRemoteTranscriptionUrl"],
];
const MEETING_REASONING_PAIRS: ReadonlyArray<[string, string]> = [
  ["reasoningProvider", "meetingReasoningProvider"],
  ["reasoningModel", "meetingReasoningModel"],
  ["reasoningMode", "meetingReasoningMode"],
  ["cloudReasoningMode", "meetingCloudReasoningMode"],
  ["cloudReasoningBaseUrl", "meetingCloudReasoningBaseUrl"],
  ["remoteReasoningType", "meetingRemoteReasoningType"],
  ["remoteReasoningUrl", "meetingRemoteReasoningUrl"],
];

function migrateMeetingFollowFlags() {
  if (!isBrowser) return;
  for (const [flag, pairs] of [
    ["meetingFollowsTranscription", MEETING_TRANSCRIPTION_PAIRS],
    ["meetingFollowsReasoning", MEETING_REASONING_PAIRS],
  ] as const) {
    if (localStorage.getItem(flag) === "false") continue;
    for (const [src, dst] of pairs) {
      const v = localStorage.getItem(src);
      if (v !== null) localStorage.setItem(dst, v);
    }
    localStorage.setItem(flag, "false");
  }
}

migrateMeetingFollowFlags();

const BOOLEAN_SETTINGS = new Set([
  "useLocalWhisper",
  "meetingUseLocalWhisper",
  "uploadUseLocalWhisper",
  "allowOpenAIFallback",
  "allowLocalFallback",
  "assemblyAiStreaming",
  "autoGenerateNoteTitle",
  "useCleanupModel",
  "useDictationAgent",
  "useDictationTranslation",
  "translationDisableThinking",
  "preferBuiltInMic",
  "cloudBackupEnabled",
  "telemetryEnabled",
  "audioCuesEnabled",
  "pauseMediaOnDictation",
  "dictationEnabled",
  "floatingIconAutoHide",
  "startMinimized",
  "meetingProcessDetection",
  "speakerDiarizationEnabled",
  "dictationSileroEnabled",
  "noteRecordingSileroEnabled",
  "meetingSileroEnabled",
  "isSignedIn",
  "autoPasteEnabled",
  "keepTranscriptionInClipboard",
  "dataRetentionEnabled",
  "saveDiscardedTranscriptions",
  "noteFilesEnabled",
  "showTranscriptionPreview",
  "cleanupDisableThinking",
  "dictationAgentDisableThinking",
  "noteFormattingDisableThinking",
  "chatAgentDisableThinking",
  "notificationsEnabled",
  "notifyMeetingDetection",
  "notifyCalendarReminders",
  "notifyUpdates",
  "gcalPrimaryOnly",
]);

const ARRAY_SETTINGS = new Set([
  "customDictionary",
  "snippets",
  "gcalAccounts",
  "onboardingUseCases",
  "translationTargets",
]);

const NUMERIC_SETTINGS = new Set([
  "audioRetentionDays",
  "whisperVadThreshold",
  "whisperVadMinSpeechDurationMs",
  "whisperVadMinSilenceDurationMs",
  "whisperVadMaxSpeechDurationS",
  "whisperVadSpeechPadMs",
  "whisperVadSamplesOverlap",
]);

const WHISPER_VAD_DEFAULTS = whisperVadConstants.DEFAULTS;
const WHISPER_VAD_LIMITS = whisperVadConstants.LIMITS;

type WhisperVadKey = keyof typeof WHISPER_VAD_DEFAULTS;

const clampVadValue = (key: WhisperVadKey, raw: unknown): number => {
  const fallback = WHISPER_VAD_DEFAULTS[key];
  const n = raw === null || raw === undefined || raw === "" ? fallback : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const { min, max, round } = WHISPER_VAD_LIMITS[key];
  const clamped = Math.min(max, Math.max(min, n));
  return round ? Math.round(clamped) : clamped;
};

const LANGUAGE_MIGRATIONS: Record<string, string> = { zh: "zh-CN" };

function migratePreferredLanguage() {
  if (!isBrowser) return;
  const stored = localStorage.getItem("preferredLanguage");
  if (stored && LANGUAGE_MIGRATIONS[stored]) {
    localStorage.setItem("preferredLanguage", LANGUAGE_MIGRATIONS[stored]);
  }
  // English became the default on 2026-10-26. A stored "auto" is the old
  // default, so it moves to English once; a choice made after that stays.
  migrateSpeechLanguageDefault(localStorage);
}

migratePreferredLanguage();

// Map the underlying transcription fields to the InferenceMode the Settings
// tabs select on. Single source of truth shared by the provider-settings
// migration and the onboarding "use this provider everywhere" action.
function deriveTranscriptionMode(
  useLocalWhisper: boolean,
  cloudTranscriptionMode: string | null,
  cloudTranscriptionProvider: string | null
): InferenceMode {
  if (useLocalWhisper) return "local";
  if (cloudTranscriptionMode === "byok") {
    return cloudTranscriptionProvider === "custom" ? "self-hosted" : "providers";
  }
  return "local";
}

function migrateProviderSettings() {
  if (!isBrowser) return;
  if (localStorage.getItem("_providerSettingsMigrated") === "1") return;

  const cloudMode = localStorage.getItem("cloudTranscriptionMode");
  const useLocal = localStorage.getItem("useLocalWhisper") === "true";
  const provider = localStorage.getItem("cloudTranscriptionProvider");

  const transcriptionMode = deriveTranscriptionMode(useLocal, cloudMode, provider);
  localStorage.setItem("transcriptionMode", transcriptionMode);

  if (provider === "custom" && cloudMode === "byok") {
    localStorage.setItem("remoteTranscriptionType", "openai-compatible");
    const legacyBaseUrl = localStorage.getItem("cloudTranscriptionBaseUrl");
    const existingRemoteUrl = localStorage.getItem("remoteTranscriptionUrl");
    if (!existingRemoteUrl && legacyBaseUrl && legacyBaseUrl !== API_ENDPOINTS.TRANSCRIPTION_BASE) {
      localStorage.setItem("remoteTranscriptionUrl", legacyBaseUrl);
    }
  }

  const reasoningMode = localStorage.getItem("cloudReasoningMode");
  const reasoningProvider = localStorage.getItem("reasoningProvider");
  let newReasoningMode: InferenceMode = "local";
  if (reasoningMode === "byok") {
    if (reasoningProvider === "custom") {
      newReasoningMode = "self-hosted";
    } else if (
      reasoningProvider === "qwen" ||
      reasoningProvider === "llama" ||
      reasoningProvider === "mistral" ||
      reasoningProvider === "openai-oss" ||
      reasoningProvider === "gemma"
    ) {
      newReasoningMode = "local";
    } else {
      newReasoningMode = "providers";
    }
  }
  localStorage.setItem("reasoningMode", newReasoningMode);

  if (reasoningProvider === "custom" && reasoningMode === "byok") {
    localStorage.setItem("remoteReasoningType", "openai-compatible");
  }

  localStorage.setItem("_providerSettingsMigrated", "1");
}

migrateProviderSettings();

// One-time seed of the dedicated audio-upload transcription settings. Runs
// after migrateProviderSettings() so the `transcriptionMode` it derives and
// persists is available to copy. Before this context existed the upload page
// used the base dictation settings, so copy each value the user actually set
// into the matching `upload*` key. Fresh installs have no base keys persisted,
// so nothing is copied and the upload context falls through to its Oats
// Cloud defaults.
const UPLOAD_TRANSCRIPTION_PAIRS: ReadonlyArray<[string, string]> = [
  ["useLocalWhisper", "uploadUseLocalWhisper"],
  ["whisperModel", "uploadWhisperModel"],
  ["localTranscriptionProvider", "uploadLocalTranscriptionProvider"],
  ["parakeetModel", "uploadParakeetModel"],
  ["cloudTranscriptionProvider", "uploadCloudTranscriptionProvider"],
  ["cloudTranscriptionModel", "uploadCloudTranscriptionModel"],
  ["cloudTranscriptionBaseUrl", "uploadCloudTranscriptionBaseUrl"],
  ["cloudTranscriptionMode", "uploadCloudTranscriptionMode"],
  ["transcriptionMode", "uploadTranscriptionMode"],
];

function migrateUploadTranscription() {
  if (!isBrowser) return;
  if (localStorage.getItem("uploadTranscriptionMigrated") === "true") return;
  for (const [src, dst] of UPLOAD_TRANSCRIPTION_PAIRS) {
    const v = localStorage.getItem(src);
    if (v !== null) localStorage.setItem(dst, v);
  }
  localStorage.setItem("uploadTranscriptionMigrated", "true");
}

migrateUploadTranscription();

/**
 * The Whisper size a setting nobody changed resolves to: "small" on Apple
 * Silicon, whose bundle serves English speakers `small.en`, and "base"
 * elsewhere (`bundledWhisperModels.mjs`). The main process uses the same table
 * for a request that names no model.
 */
export const DEFAULT_WHISPER_MODEL = defaultWhisperModel(getCachedPlatform(), getArch());

/**
 * Whether the speech model follows the default: nobody chose one. A choice
 * is kept as it is, whatever this Mac measures (speechTier.mjs).
 */
export function whisperModelFollowsDefault(): boolean {
  return followsDefaultModel(isBrowser ? localStorage : null);
}

/** The default speech model this Mac qualifies for in a language (speechTier.mjs). */
export function speechChoiceFor(tier: DeviceTierSnapshot | null, language: string) {
  return localSetupFor(tier, language).whisper.choice;
}

/** The latest local plan, whether or not the person uses a key. */
export function localSetupFor(
  tier: DeviceTierSnapshot | null,
  language: string,
  processing: "local" | "providers" | null = null,
  { openaiKey = false, parakeetInstalled = false } = {}
) {
  return planLocalSetup({
    device: {
      platform: tier?.device?.platform ?? getCachedPlatform(),
      arch: tier?.device?.arch ?? getArch(),
      memoryBytes: tier?.memoryBytes ?? tier?.device?.memoryBytes ?? null,
      macosVersion: tier?.device?.macosVersion,
      smallClipMs: tier?.smallClipMs,
      turboClipMs: tier?.turboClipMs,
    },
    installed: {
      whisper: tier?.turbo?.installed && !tier.turbo.checking ? [TURBO_MODEL] : [],
      writing: tier?.writing?.installed ?? [],
      parakeet: parakeetInstalled ? [PARAKEET_ROOM_MODEL] : [],
    },
    language: resolveSpeechLanguage(language),
    processing,
    openaiKey,
  });
}

/**
 * The model a setting nobody changed uses now: turbo on a Mac that measured
 * fast enough once it is on disk, and this build's own model until then.
 */
export function currentDefaultWhisperModel(
  language: string,
  tier: DeviceTierSnapshot | null = useDeviceTierStore.getState().tier
): string {
  return localSetupFor(tier, language).whisper.setting;
}

// One time on Apple Silicon: a stored "base" goes, so the setting follows the
// new default. See migrateStoredWhisperModel for why a stored "base" is not
// proof that somebody chose it.
if (isBrowser) migrateStoredWhisperModel(localStorage, DEFAULT_WHISPER_MODEL);

// One time: a writing model an earlier version stored by itself goes, so the
// setting follows the default (isStoredDefault in writingTier.mjs).
if (isBrowser) migrateStoredWritingModel(localStorage);

/**
 * Whether the writing model follows the default: nobody chose one. A choice
 * is kept as it is, whatever this Mac or the keys say (writingTier.mjs).
 */
export function writingModelFollowsDefault(): boolean {
  return followsDefaultWritingModel(isBrowser ? localStorage : null);
}

/**
 * The writing model a setting nobody changed uses now, in the writing scope's
 * mode: on this Mac the model its memory holds (once it is on disk, the small
 * one until then if that is there already), with API keys the provider whose
 * key is stored. Null for a server of the person's own.
 */
export function currentDefaultWritingModel(
  state: Pick<SettingsState, "cleanupMode" | "openaiApiKey" | "anthropicApiKey">,
  tier: DeviceTierSnapshot | null = useDeviceTierStore.getState().tier
) {
  if (state.cleanupMode === "local") {
    return { provider: "local", ...localSetupFor(tier, DEFAULT_SPEECH_LANGUAGE).writing.choice };
  }
  return defaultWritingModel({
    mode: state.cleanupMode,
    openaiKey: Boolean(state.openaiApiKey?.trim()),
    anthropicKey: Boolean(state.anthropicApiKey?.trim()),
  });
}

function migrateAgentMode() {
  if (!isBrowser) return;
  if (localStorage.getItem("_agentModeMigrated") === "1") return;

  const cloudAgentMode = localStorage.getItem("cloudAgentMode");
  const agentProvider = localStorage.getItem("agentProvider");

  let agentInferenceMode: InferenceMode = "local";
  if (cloudAgentMode === "byok") {
    const localProviders = ["qwen", "llama", "mistral", "openai-oss", "gemma"];
    if (agentProvider === "custom") {
      agentInferenceMode = "self-hosted";
    } else if (agentProvider && localProviders.includes(agentProvider)) {
      agentInferenceMode = "local";
    } else {
      agentInferenceMode = "providers";
    }
  }
  localStorage.setItem("agentInferenceMode", agentInferenceMode);

  localStorage.setItem("_agentModeMigrated", "1");
}

migrateAgentMode();

function migrateCustomPrompts() {
  if (!isBrowser) return;
  if (localStorage.getItem("_promptsMigrated") === "1") return;

  const legacyUnified = localStorage.getItem("customUnifiedPrompt");
  if (legacyUnified) {
    try {
      const parsed = JSON.parse(legacyUnified);
      if (typeof parsed === "string" && parsed.length > 0) {
        if (!localStorage.getItem("customPrompt.cleanup")) {
          localStorage.setItem("customPrompt.cleanup", parsed);
        }
        if (!localStorage.getItem("customPrompt.dictationAgent")) {
          localStorage.setItem("customPrompt.dictationAgent", parsed);
        }
      }
    } catch {}
    localStorage.removeItem("customUnifiedPrompt");
  }

  const legacyChat = localStorage.getItem("agentSystemPrompt");
  if (legacyChat && legacyChat.length > 0 && !localStorage.getItem("customPrompt.chatAgent")) {
    localStorage.setItem("customPrompt.chatAgent", legacyChat);
  }
  if (legacyChat !== null) localStorage.removeItem("agentSystemPrompt");

  localStorage.setItem("_promptsMigrated", "1");
}

migrateCustomPrompts();

// One-time migration of legacy LLM-scope localStorage keys. Safe to delete
// after a few releases.
const LLM_SCOPE_KEY_PAIRS: ReadonlyArray<[string, string]> = [
  ["reasoningModel", "cleanupModel"],
  ["reasoningProvider", "cleanupProvider"],
  ["reasoningMode", "cleanupMode"],
  ["useReasoningModel", "useCleanupModel"],
  ["cloudReasoningMode", "cleanupCloudMode"],
  ["cloudReasoningBaseUrl", "cleanupCloudBaseUrl"],
  ["customReasoningApiKey", "cleanupCustomApiKey"],
  ["remoteReasoningUrl", "cleanupRemoteUrl"],
  ["meetingReasoningMode", "noteFormattingMode"],
  ["meetingReasoningProvider", "noteFormattingProvider"],
  ["meetingReasoningModel", "noteFormattingModel"],
  ["meetingCloudReasoningMode", "noteFormattingCloudMode"],
  ["meetingCloudReasoningBaseUrl", "noteFormattingCloudBaseUrl"],
  ["meetingRemoteReasoningUrl", "noteFormattingRemoteUrl"],
  ["agentInferenceMode", "chatAgentMode"],
  ["agentProvider", "chatAgentProvider"],
  ["agentModel", "chatAgentModel"],
  ["cloudAgentMode", "chatAgentCloudMode"],
  ["remoteAgentUrl", "chatAgentRemoteUrl"],
  ["agentKey", "chatAgentKey"],
];

function migrateLLMScopeKeys() {
  if (!isBrowser) return;
  if (localStorage.getItem("_llmScopeKeysMigrated") === "1") return;

  for (const [oldKey, newKey] of LLM_SCOPE_KEY_PAIRS) {
    const value = localStorage.getItem(oldKey);
    if (value === null) continue;
    if (localStorage.getItem(newKey) === null) {
      localStorage.setItem(newKey, value);
    }
    localStorage.removeItem(oldKey);
  }

  localStorage.setItem("_llmScopeKeysMigrated", "1");
}

migrateLLMScopeKeys();

export interface SettingsState
  extends
    TranscriptionSettings,
    CleanupSettings,
    HotkeySettings,
    OnboardingSettings,
    MicrophoneSettings,
    ApiKeySettings,
    PrivacySettings,
    ThemeSettings,
    ChatAgentSettings {
  isSignedIn: boolean;
  audioCuesEnabled: boolean;
  pauseMediaOnDictation: boolean;
  /** Dictation on or off: the oat, its keys and the Dictation page. See `dictationSetting.mjs`. */
  dictationEnabled: boolean;
  floatingIconAutoHide: boolean;
  startMinimized: boolean;
  gcalAccounts: GoogleCalendarAccount[];
  gcalConnected: boolean;
  gcalEmail: string;
  notificationsEnabled: boolean;
  notifyMeetingDetection: boolean;
  notifyCalendarReminders: boolean;
  notifyUpdates: boolean;
  gcalPrimaryOnly: boolean;
  meetingProcessDetection: boolean;
  speakerDiarizationEnabled: boolean;
  dictationSileroEnabled: boolean;
  noteRecordingSileroEnabled: boolean;
  meetingSileroEnabled: boolean;
  whisperVadThreshold: number;
  whisperVadMinSpeechDurationMs: number;
  whisperVadMinSilenceDurationMs: number;
  whisperVadMaxSpeechDurationS: number;
  whisperVadSpeechPadMs: number;
  whisperVadSamplesOverlap: number;
  panelStartPosition: "bottom-right" | "center" | "bottom-left";
  showTranscriptionPreview: boolean;
  autoPasteEnabled: boolean;
  keepTranscriptionInClipboard: boolean;
  noteFilesEnabled: boolean;
  noteFilesPath: string;

  transcriptionMode: InferenceMode;
  remoteTranscriptionType: SelfHostedType;
  remoteTranscriptionUrl: string;
  remoteTranscriptionModel: string;
  cleanupMode: InferenceMode;
  localSetupAuthorized: boolean;
  featurePreferences: FeaturePreferences;
  /** What the provider said of a key, for the providers whose keys have no names. */
  featureKeyStatus: Partial<Record<Provider, RouteKeyStatus>>;
  /**
   * The saved OpenAI and Anthropic keys, without their secrets, and the key
   * each feature uses (helpers/apiKeys.mjs). Main holds the secrets and sends
   * these; nothing here is stored in localStorage. See `stores/apiKeys.ts`.
   */
  keyRecords: KeyRecords;
  roomSpeechPreference: "default" | "shared" | "recommended";
  cleanupRemoteUrl: string;

  meetingTranscriptionMode: InferenceMode;
  meetingUseLocalWhisper: boolean;
  meetingWhisperModel: string;
  meetingLocalTranscriptionProvider: LocalTranscriptionProvider;
  meetingParakeetModel: string;
  meetingCloudTranscriptionProvider: string;
  meetingCloudTranscriptionModel: string;
  meetingCloudTranscriptionBaseUrl: string;
  meetingCloudTranscriptionMode: string;
  meetingRemoteTranscriptionType: SelfHostedType;
  meetingRemoteTranscriptionUrl: string;
  /** Which composition the Conversation surface draws. See `conversationDetail.mjs`. */
  conversationDetail: ConversationDetail;
  /** Lanes or the graph. See `conversationFlow.mjs`. */
  conversationFlowView: ConversationFlowView;
  /** Lanes or the graph in the reading view's Connections tab, chosen apart
   *  from the flow card's. */
  connectionsView: ConversationFlowView;
  /** A topic's description under its name, on the flow card and in the topic
   *  panel. Off, the flow card quotes the topic's latest line, as before. */
  topicDescriptions: boolean;
  /** The ledger, or the oat field. See `uiMode.mjs`. */
  uiMode: UiMode;
  conversationAideEnabled: boolean;
  topicProposalJudgeEnabled: boolean;
  topicProposalGreyEnabled: boolean;
  conversationAideOnlineEnabled: boolean;
  conversationAideInRoomEnabled: boolean;
  /** Record what this computer plays (the other side of a call) with the
   *  microphone. Off, a conversation is the room alone, through the room's
   *  pipeline; on, it takes the call route (`recordingMode: "online"`). */
  conversationSystemAudio: boolean;
  conversationAideModel: string;
  conversationAideConfidence: number;
  conversationAideSilenceSeconds: number;
  conversationAideSearchBaseUrl: string;
  conversationAutoSearchEnabled: boolean;
  // The last hotkey the platform refused, with its reason. Cleared on the next
  // successful registration. Read by Settings to explain a field that reverted.
  hotkeyRejection: { key: string; hotkey: string; message: string } | null;

  uploadTranscriptionMode: InferenceMode;
  uploadUseLocalWhisper: boolean;
  uploadWhisperModel: string;
  uploadLocalTranscriptionProvider: LocalTranscriptionProvider;
  uploadParakeetModel: string;
  uploadCloudTranscriptionProvider: string;
  uploadCloudTranscriptionModel: string;
  uploadCloudTranscriptionBaseUrl: string;
  uploadCloudTranscriptionMode: string;

  noteFormattingMode: InferenceMode;
  noteFormattingProvider: string;
  noteFormattingModel: string;
  noteFormattingCloudMode: string;
  noteFormattingCloudBaseUrl: string;
  noteFormattingRemoteUrl: string;
  noteFormattingCustomApiKey: string;

  translationMode: InferenceMode;
  translationProvider: string;
  translationModel: string;
  translationCloudMode: string;
  translationCloudBaseUrl: string;
  translationRemoteUrl: string;
  translationCustomApiKey: string;
  translationDisableThinking: boolean;
  useDictationTranslation: boolean;
  translationSourceLanguage: string;
  translationTargetLanguage: string;
  translationTargets: string[];

  dictationAgentMode: InferenceMode;
  dictationAgentProvider: string;
  dictationAgentModel: string;
  dictationAgentCloudMode: string;
  dictationAgentCloudBaseUrl: string;
  dictationAgentRemoteUrl: string;
  dictationAgentCustomApiKey: string;

  cleanupDisableThinking: boolean;
  dictationAgentDisableThinking: boolean;
  noteFormattingDisableThinking: boolean;
  chatAgentDisableThinking: boolean;

  customPrompts: Record<PromptKind, string>;
  setCustomPrompt: (kind: PromptKind, value: string) => void;

  setDictationAgentMode: (mode: InferenceMode) => void;
  setDictationAgentProvider: (value: string) => void;
  setDictationAgentModel: (value: string) => void;
  setDictationAgentCloudMode: (value: string) => void;
  setDictationAgentCloudBaseUrl: (value: string) => void;
  setDictationAgentRemoteUrl: (url: string) => void;
  setDictationAgentCustomApiKey: (key: string) => void;

  setTranscriptionMode: (mode: InferenceMode) => void;
  setRemoteTranscriptionType: (type: SelfHostedType) => void;
  setRemoteTranscriptionUrl: (url: string) => void;
  setRemoteTranscriptionModel: (model: string) => void;
  setCleanupMode: (mode: InferenceMode) => void;
  setCleanupRemoteUrl: (url: string) => void;

  setMeetingTranscriptionMode: (mode: InferenceMode) => void;
  setMeetingUseLocalWhisper: (value: boolean) => void;
  setMeetingWhisperModel: (value: string) => void;
  setMeetingLocalTranscriptionProvider: (value: LocalTranscriptionProvider) => void;
  setMeetingParakeetModel: (value: string) => void;
  setMeetingCloudTranscriptionProvider: (value: string) => void;
  setMeetingCloudTranscriptionModel: (value: string) => void;
  setMeetingCloudTranscriptionBaseUrl: (value: string) => void;
  setMeetingCloudTranscriptionMode: (value: string) => void;
  setMeetingRemoteTranscriptionType: (type: SelfHostedType) => void;
  setMeetingRemoteTranscriptionUrl: (url: string) => void;
  setConversationDetail: (value: ConversationDetail) => void;
  setConversationFlowView: (value: ConversationFlowView) => void;
  setConnectionsView: (value: ConversationFlowView) => void;
  setTopicDescriptions: (value: boolean) => void;
  setUiMode: (value: UiMode) => void;
  setConversationAideEnabled: (value: boolean) => void;
  setTopicProposalJudgeEnabled: (value: boolean) => void;
  setTopicProposalGreyEnabled: (value: boolean) => void;
  setConversationAideOnlineEnabled: (value: boolean) => void;
  setConversationAideInRoomEnabled: (value: boolean) => void;
  setConversationSystemAudio: (value: boolean) => void;
  setConversationAideModel: (value: string) => void;
  setConversationAideConfidence: (value: number) => void;
  setConversationAideSilenceSeconds: (value: number) => void;
  setConversationAideSearchBaseUrl: (value: string) => void;
  setConversationAutoSearchEnabled: (value: boolean) => void;

  setUploadTranscriptionMode: (mode: InferenceMode) => void;
  setUploadUseLocalWhisper: (value: boolean) => void;
  setUploadWhisperModel: (value: string) => void;
  setUploadLocalTranscriptionProvider: (value: LocalTranscriptionProvider) => void;
  setUploadParakeetModel: (value: string) => void;
  setUploadCloudTranscriptionProvider: (value: string) => void;
  setUploadCloudTranscriptionModel: (value: string) => void;
  setUploadCloudTranscriptionBaseUrl: (value: string) => void;
  setUploadCloudTranscriptionMode: (value: string) => void;

  setNoteFormattingMode: (mode: InferenceMode) => void;
  setNoteFormattingProvider: (value: string) => void;
  setNoteFormattingModel: (value: string) => void;
  setNoteFormattingCloudMode: (value: string) => void;
  setNoteFormattingCloudBaseUrl: (value: string) => void;
  setNoteFormattingRemoteUrl: (url: string) => void;
  setNoteFormattingCustomApiKey: (key: string) => void;

  setTranslationMode: (mode: InferenceMode) => void;
  setTranslationProvider: (value: string) => void;
  setTranslationModel: (value: string) => void;
  setTranslationCloudMode: (value: string) => void;
  setTranslationCloudBaseUrl: (value: string) => void;
  setTranslationRemoteUrl: (value: string) => void;
  setTranslationCustomApiKey: (value: string) => void;
  setTranslationDisableThinking: (value: boolean) => void;
  setUseDictationTranslation: (value: boolean) => void;
  setTranslationSourceLanguage: (value: string) => void;
  setTranslationTargetLanguage: (value: string) => void;
  setTranslationTargets: (targets: string[]) => void;

  setCleanupDisableThinking: (value: boolean) => void;
  setDictationAgentDisableThinking: (value: boolean) => void;
  setNoteFormattingDisableThinking: (value: boolean) => void;
  setChatAgentDisableThinking: (value: boolean) => void;

  setUseLocalWhisper: (value: boolean) => void;
  setWhisperModel: (value: string) => void;
  setLocalTranscriptionProvider: (value: LocalTranscriptionProvider) => void;
  setParakeetModel: (value: string) => void;
  setAllowOpenAIFallback: (value: boolean) => void;
  setAllowLocalFallback: (value: boolean) => void;
  setFallbackWhisperModel: (value: string) => void;
  setPreferredLanguage: (value: string) => void;
  setCloudTranscriptionProvider: (value: string) => void;
  setCloudTranscriptionModel: (value: string) => void;
  setCloudTranscriptionBaseUrl: (value: string) => void;
  setCloudTranscriptionMode: (value: string) => void;
  setCleanupCloudMode: (value: string) => void;
  setCleanupCloudBaseUrl: (value: string) => void;
  setCustomDictionary: (words: string[]) => void;
  applyCustomDictionaryFromExternal: (words: string[]) => void;
  setSnippets: (snippets: Snippet[]) => void;
  applySnippetsFromExternal: (snippets: Snippet[]) => void;
  setAssemblyAiStreaming: (value: boolean) => void;
  setAutoGenerateNoteTitle: (value: boolean) => void;
  setUseCleanupModel: (value: boolean) => void;
  setUseDictationAgent: (value: boolean) => void;
  setCleanupModel: (value: string) => void;
  setCleanupProvider: (value: string) => void;
  setUiLanguage: (language: string) => void;

  setOpenaiApiKey: (key: string) => void;
  setAnthropicApiKey: (key: string) => void;
  setGeminiApiKey: (key: string) => void;
  setGroqApiKey: (key: string) => void;
  setXaiApiKey: (key: string) => void;
  setMistralApiKey: (key: string) => void;
  setOpenrouterApiKey: (key: string) => void;
  setTinfoilApiKey: (key: string) => void;
  setDeepgramApiKey: (key: string) => void;
  obsidianVaultPath: string;
  setObsidianVaultPath: (value: string) => void;
  obsidianExportEnabled: boolean;
  setObsidianExportEnabled: (value: boolean) => void;
  // The context check (contextCheck.mjs): replies somebody was not sure of are
  // checked against past conversations and, when one is chosen, a team folder.
  contextCheckEnabled: boolean;
  setContextCheckEnabled: (value: boolean) => void;
  contextFolder: string;
  setContextFolder: (value: string) => void;
  // When the folder and past conversations have no answer: ask the user's
  // Claude Code, read-only (helpers/contextAgentRunner.js).
  contextAgentEnabled: boolean;
  setContextAgentEnabled: (value: boolean) => void;
  setAssemblyaiApiKey: (key: string) => void;
  setCustomTranscriptionApiKey: (key: string) => void;
  setCleanupCustomApiKey: (key: string) => void;

  // Enterprise providers
  bedrockAuthMode: string;
  bedrockRegion: string;
  bedrockProfile: string;
  bedrockAccessKeyId: string;
  bedrockSecretAccessKey: string;
  bedrockSessionToken: string;
  azureEndpoint: string;
  azureApiKey: string;
  azureDeploymentName: string;
  azureApiVersion: string;
  vertexAuthMode: string;
  vertexProject: string;
  vertexLocation: string;
  vertexApiKey: string;
  setBedrockAuthMode: (value: string) => void;
  setBedrockRegion: (value: string) => void;
  setBedrockProfile: (value: string) => void;
  setBedrockAccessKeyId: (key: string) => void;
  setBedrockSecretAccessKey: (key: string) => void;
  setBedrockSessionToken: (key: string) => void;
  setAzureEndpoint: (value: string) => void;
  setAzureApiKey: (key: string) => void;
  setAzureDeploymentName: (value: string) => void;
  setAzureApiVersion: (value: string) => void;
  setVertexAuthMode: (value: string) => void;
  setVertexProject: (value: string) => void;
  setVertexLocation: (value: string) => void;
  setVertexApiKey: (key: string) => void;

  setDictationKey: (key: string) => Promise<boolean>;
  setMeetingKey: (key: string) => Promise<boolean>;
  conversationKey: string;
  setConversationKey: (key: string) => Promise<boolean>;
  setVoiceAgentKey: (key: string) => Promise<boolean>;
  translationKey: string;
  setTranslationKey: (key: string) => Promise<boolean>;
  searchKey: string;
  setSearchKey: (key: string) => Promise<boolean>;
  setMeetingHotkeyLayoutMode: (mode: "side-panel" | "full-width") => void;
  setOnboardingUseCases: (useCases: string[]) => void;
  setOnboardingUseCaseNote: (note: string) => void;
  setActivationMode: (mode: "tap" | "push") => void;

  setPreferBuiltInMic: (value: boolean) => void;
  setSelectedMicDevice: (deviceId: string, label: string) => void;

  setTheme: (value: "light" | "dark" | "auto") => void;
  setCloudBackupEnabled: (value: boolean) => void;
  setTelemetryEnabled: (value: boolean) => void;
  setAudioRetentionDays: (days: number) => void;
  setDataRetentionEnabled: (value: boolean) => void;
  setSaveDiscardedTranscriptions: (value: boolean) => void;
  setAudioCuesEnabled: (value: boolean) => void;
  setPauseMediaOnDictation: (value: boolean) => void;
  setDictationEnabled: (enabled: boolean) => void;
  setFloatingIconAutoHide: (enabled: boolean) => void;
  setStartMinimized: (enabled: boolean) => void;
  setGcalAccounts: (accounts: GoogleCalendarAccount[]) => void;
  setNotificationsEnabled: (value: boolean) => void;
  setNotifyMeetingDetection: (value: boolean) => void;
  setNotifyCalendarReminders: (value: boolean) => void;
  setNotifyUpdates: (value: boolean) => void;
  setGcalPrimaryOnly: (value: boolean) => void;
  setMeetingProcessDetection: (value: boolean) => void;
  setSpeakerDiarizationEnabled: (value: boolean) => void;
  setDictationSileroEnabled: (value: boolean) => void;
  setNoteRecordingSileroEnabled: (value: boolean) => void;
  setMeetingSileroEnabled: (value: boolean) => void;
  setWhisperVadThreshold: (value: number) => void;
  setWhisperVadMinSpeechDurationMs: (value: number) => void;
  setWhisperVadMinSilenceDurationMs: (value: number) => void;
  setWhisperVadMaxSpeechDurationS: (value: number) => void;
  setWhisperVadSpeechPadMs: (value: number) => void;
  setWhisperVadSamplesOverlap: (value: number) => void;
  setPanelStartPosition: (position: "bottom-right" | "center" | "bottom-left") => void;
  setShowTranscriptionPreview: (value: boolean) => void;
  setAutoPasteEnabled: (value: boolean) => void;
  setKeepTranscriptionInClipboard: (value: boolean) => void;
  setNoteFilesEnabled: (value: boolean) => void;
  setNoteFilesPath: (value: string) => void;
  setIsSignedIn: (value: boolean) => void;

  setChatAgentModel: (value: string) => void;
  setChatAgentProvider: (value: string) => void;
  setChatAgentKey: (key: string) => Promise<boolean>;
  setChatAgentCloudMode: (value: string) => void;
  setChatAgentMode: (mode: InferenceMode) => void;
  setChatAgentCloudBaseUrl: (value: string) => void;
  setChatAgentRemoteUrl: (url: string) => void;
  setChatAgentCustomApiKey: (key: string) => void;

  updateTranscriptionSettings: (settings: Partial<TranscriptionSettings>) => void;
  setCloudTranscriptionForAllScopes: (settings: Partial<TranscriptionSettings>) => void;
  updateCleanupSettings: (settings: Partial<CleanupSettings>) => void;
  setCloudReasoningForAllScopes: (settings: Partial<CleanupSettings>) => void;
  updateApiKeys: (keys: Partial<ApiKeySettings>) => void;
  updateChatAgentSettings: (settings: Partial<ChatAgentSettings>) => void;
}

function createStringSetter(key: string) {
  return (value: string) => {
    if (isBrowser) localStorage.setItem(key, value);
    useSettingsStore.setState({ [key]: value });
  };
}

/** Writes a string setting whose key is computed rather than known up front. */
export function setStringSetting(key: keyof SettingsState, value: string): void {
  createStringSetter(key)(value);
}

function createBooleanSetter(key: string) {
  return (value: boolean) => {
    if (isBrowser) localStorage.setItem(key, String(value));
    useSettingsStore.setState({ [key]: value });
  };
}

function createNumberSetter(key: string) {
  return (value: number) => {
    if (!Number.isFinite(value)) return;
    if (isBrowser) localStorage.setItem(key, String(value));
    useSettingsStore.setState({ [key]: value });
  };
}

// Setter for hotkeys that must be registered with the main process before
// being persisted. Rolls back to the previous key if registration fails.
// Resolves to false on failure so optimistic UIs (HotkeyListInput) can revert.
function createRegisteredHotkeySetter(
  key:
    | "chatAgentKey"
    | "voiceAgentKey"
    | "translationKey"
    | "dictationKey"
    | "meetingKey"
    | "conversationKey"
    | "searchKey",
  label: string,
  getRegisterFn: () =>
    ((hotkey: string) => Promise<{ success: boolean; message: string }>) | undefined,
  fallbackSave?: (hotkey: string) => void
) {
  return async (hotkey: string): Promise<boolean> => {
    if (!isBrowser) {
      useSettingsStore.setState({ [key]: hotkey });
      return true;
    }

    const registerFn = getRegisterFn();
    if (!registerFn) {
      localStorage.setItem(key, hotkey);
      useSettingsStore.setState({ [key]: hotkey });
      fallbackSave?.(hotkey);
      return true;
    }

    const previousKey = useSettingsStore.getState()[key];

    try {
      const result = await registerFn(hotkey);
      if (!result?.success) {
        localStorage.setItem(key, previousKey);
        useSettingsStore.setState({ [key]: previousKey });
        logger.warn(`Failed to update ${label}`, { hotkey, message: result?.message }, "settings");
        // A field that silently snaps back is indistinguishable from a broken
        // one. The reason ("GNOME can only register a regular key") is the whole
        // difference between a dead end and an actionable one.
        useSettingsStore.setState({
          hotkeyRejection: { key, hotkey, message: result?.message || "" },
        });
        return false;
      }
      useSettingsStore.setState({ hotkeyRejection: null });

      localStorage.setItem(key, hotkey);
      useSettingsStore.setState({ [key]: hotkey });
      return true;
    } catch (error) {
      logger.warn(
        `Failed to update ${label}`,
        { hotkey, error: error instanceof Error ? error.message : String(error) },
        "settings"
      );
      return false;
    }
  };
}

let envPersistTimer: ReturnType<typeof setTimeout> | null = null;
function debouncedPersistToEnv() {
  if (!isBrowser) return;
  if (envPersistTimer) clearTimeout(envPersistTimer);
  envPersistTimer = setTimeout(() => {
    window.electronAPI?.saveAllKeysToEnv?.().catch((err) => {
      logger.warn(
        "Failed to persist API keys to .env",
        { error: (err as Error).message },
        "settings"
      );
    });
  }, 1000);
}

const SECRET_IPC_SAVERS = {
  openai: "saveOpenAIKey",
  anthropic: "saveAnthropicKey",
  gemini: "saveGeminiKey",
  groq: "saveGroqKey",
  xai: "saveXaiKey",
  mistral: "saveMistralKey",
  openrouter: "saveOpenrouterKey",
  tinfoil: "saveTinfoilKey",
  deepgram: "saveDeepgramKey",
  assemblyai: "saveAssemblyAIKey",
  customTranscription: "saveCustomTranscriptionKey",
  cleanupCustom: "saveCleanupCustomKey",
  bedrockAccessKeyId: "saveBedrockAccessKeyId",
  bedrockSecretAccessKey: "saveBedrockSecretAccessKey",
  bedrockSessionToken: "saveBedrockSessionToken",
  azureApiKey: "saveAzureApiKey",
  vertexApiKey: "saveVertexApiKey",
} as const;

type SecretProvider = keyof typeof SECRET_IPC_SAVERS;

const secretSaveTimers: Partial<Record<SecretProvider, ReturnType<typeof setTimeout>>> = {};
function debouncedSaveSecret(provider: SecretProvider, key: string) {
  if (!isBrowser) return;
  const timer = secretSaveTimers[provider];
  if (timer) clearTimeout(timer);
  secretSaveTimers[provider] = setTimeout(() => {
    const api = window.electronAPI;
    const save = api?.[SECRET_IPC_SAVERS[provider]] as
      ((k: string) => Promise<unknown>) | undefined;
    // OpenAI and Anthropic keys are not saved here: they have names
    // (createNamedSlotSetter, stores/apiKeys.ts).
    save?.(key)?.catch((err) => {
      logger.warn(
        "Failed to persist secret",
        { provider, error: (err as Error).message },
        "settings"
      );
    });
  }, 250);
}

const STALE_SECRET_LOCALSTORAGE_KEYS = [
  "openaiApiKey",
  "anthropicApiKey",
  "geminiApiKey",
  "groqApiKey",
  "xaiApiKey",
  "mistralApiKey",
  "openrouterApiKey",
  "tinfoilApiKey",
  "deepgramApiKey",
  "assemblyaiApiKey",
  "customTranscriptionApiKey",
  "customReasoningApiKey",
  "cleanupCustomApiKey",
  "bedrockAccessKeyId",
  "bedrockSecretAccessKey",
  "bedrockSessionToken",
  "azureApiKey",
  "vertexApiKey",
] as const;

function invalidateApiKeyCaches(
  provider?:
    "openai" | "anthropic" | "gemini" | "groq" | "mistral" | "tinfoil" | "custom" | "openrouter"
) {
  if (provider) {
    if (_ReasoningService) {
      _ReasoningService.clearApiKeyCache(provider);
    } else {
      import("../services/ReasoningService")
        .then((mod) => {
          _ReasoningService = mod.default;
          _ReasoningService.clearApiKeyCache(provider);
        })
        .catch(() => {});
    }
  }
  if (isBrowser) window.dispatchEvent(new Event("api-key-changed"));
  debouncedPersistToEnv();
}

// Uniform BYOK key setter: persist to the secure store (debounced) and clear
// the provider's cached key. cacheProvider is omitted where there is no scoped
// cache to clear (xai), preserving prior behavior.
function createSecretSetter(
  storeKey: string,
  saver: SecretProvider,
  cacheProvider?: Parameters<typeof invalidateApiKeyCaches>[0]
) {
  return (key: string) => {
    useSettingsStore.setState({ [storeKey]: key });
    debouncedSaveSecret(saver, key);
    invalidateApiKeyCaches(cacheProvider);
  };
}

// The fields that hold one key per provider (the Advanced pickers,
// useSettings' updateApiKeys). OpenAI and Anthropic keep named keys, so such a
// field shows the provider's default key and may change only that one
// (helpers/apiKeys.mjs, `singleKeyEdit`): text replaces it, or adds a key when
// there is none; empty text removes nothing. The key list removes keys.
const namedSlotTimers: Partial<Record<"openai" | "anthropic", ReturnType<typeof setTimeout>>> = {};
function createNamedSlotSetter(
  storeKey: "openaiApiKey" | "anthropicApiKey",
  provider: "openai" | "anthropic"
) {
  return (value: string) => {
    if (!isBrowser) return;
    const text = String(value ?? "").trim();
    // The key the field already holds, saved again (a form saved whole): nothing changes.
    if (text && text === useSettingsStore.getState()[storeKey]) return;
    if (text) useSettingsStore.setState({ [storeKey]: text });
    const timer = namedSlotTimers[provider];
    if (timer) clearTimeout(timer);
    namedSlotTimers[provider] = setTimeout(() => {
      const state = useSettingsStore.getState();
      const edit = singleKeyEdit(defaultKeyOf(state.keyRecords, provider), text);
      const api = window.electronAPI;
      const change =
        edit.action === "replace"
          ? api?.replaceApiKey?.(edit.id, { secret: text, status: null })
          : edit.action === "add"
            ? api?.addApiKey?.({
                provider,
                secret: text,
                name: "",
                number: 0,
                status: null,
                assign: featuresForNewKey(state.keyRecords, provider, {
                  writingProvider: state.featurePreferences.writingProvider,
                }),
              })
            : undefined;
      // The field then shows what is saved, also when nothing changed.
      void Promise.resolve(change)
        .then((result) => applyKeyRecords(result?.list ?? useSettingsStore.getState().keyRecords))
        .catch((err) => {
          logger.warn(
            "Failed to save a key",
            { provider, error: (err as Error).message },
            "settings"
          );
        });
    }, 250);
  };
}

export const MAX_TRANSLATION_TARGETS = 5;

if (isBrowser) {
  migrateLocalSetupAuthorization(localStorage);
  migrateFeaturePreferences(localStorage);
  migrateRoomSpeechDefault(localStorage);
}

export const useSettingsStore = create<SettingsState>()((set, get) => ({
  uiLanguage: normalizeUiLanguage(isBrowser ? localStorage.getItem("uiLanguage") : null),
  // Local by default. Oats bundles a Whisper model and promises it works the
  // instant it is installed, offline, with no account — a cloud default
  // contradicts that and fails on a fresh machine with "requires an API key".
  // Existing installs keep whatever they stored; only new ones see this.
  useLocalWhisper: readBoolean("useLocalWhisper", true),
  whisperModel: readString("whisperModel", DEFAULT_WHISPER_MODEL),
  localTranscriptionProvider: (readString("localTranscriptionProvider", "whisper") === "nvidia"
    ? "nvidia"
    : "whisper") as LocalTranscriptionProvider,
  parakeetModel: readString("parakeetModel", ""),
  allowOpenAIFallback: readBoolean("allowOpenAIFallback", false),
  allowLocalFallback: readBoolean("allowLocalFallback", false),
  fallbackWhisperModel: readString("fallbackWhisperModel", DEFAULT_WHISPER_MODEL),
  // English unless the person chose another language (speechLanguage.mjs).
  preferredLanguage: resolveSpeechLanguage(
    readString("preferredLanguage", DEFAULT_SPEECH_LANGUAGE)
  ),
  cloudTranscriptionProvider: readString("cloudTranscriptionProvider", "openai"),
  cloudTranscriptionModel: readString("cloudTranscriptionModel", "gpt-transcribe"),
  cloudTranscriptionBaseUrl: readString(
    "cloudTranscriptionBaseUrl",
    API_ENDPOINTS.TRANSCRIPTION_BASE
  ),
  // Secrets aren't hydrated yet at construction; the BYOK default is set
  // post-hydration in initializeSettings.
  cloudTranscriptionMode: readString("cloudTranscriptionMode", "local"),
  cleanupCloudMode: readString("cleanupCloudMode", "local"),
  cleanupCloudBaseUrl: readString("cleanupCloudBaseUrl", API_ENDPOINTS.OPENAI_BASE),
  customDictionary: readStringArray("customDictionary", []),
  snippets: (() => {
    try {
      const parsed = JSON.parse(readString("snippets", "[]"));
      return Array.isArray(parsed) ? (parsed as Snippet[]) : [];
    } catch {
      return [];
    }
  })(),
  assemblyAiStreaming: readBoolean("assemblyAiStreaming", true),

  autoGenerateNoteTitle: readBoolean("autoGenerateNoteTitle", true),
  useCleanupModel: readBoolean("useCleanupModel", true),
  useDictationAgent: readBoolean("useDictationAgent", true),
  cleanupModel: readString("cleanupModel", ""),
  cleanupProvider: readString("cleanupProvider", "openai"),

  // Secrets hydrate from main process in initializeSettings, never from localStorage.
  openaiApiKey: "",
  deepgramApiKey: "",
  assemblyaiApiKey: "",
  obsidianVaultPath: readString("obsidianVaultPath", ""),
  obsidianExportEnabled: readBoolean("obsidianExportEnabled", false),
  contextCheckEnabled: readBoolean("contextCheckEnabled", false),
  contextFolder: readString("contextFolder", ""),
  contextAgentEnabled: readBoolean("contextAgentEnabled", false),
  anthropicApiKey: "",
  geminiApiKey: "",
  groqApiKey: "",
  xaiApiKey: "",
  mistralApiKey: "",
  openrouterApiKey: "",
  tinfoilApiKey: "",
  customTranscriptionApiKey: "",
  cleanupCustomApiKey: "",

  // Enterprise providers
  bedrockAuthMode: readString("bedrockAuthMode", "sso"),
  bedrockRegion: readString("bedrockRegion", "us-east-1"),
  bedrockProfile: readString("bedrockProfile", ""),
  bedrockAccessKeyId: "",
  bedrockSecretAccessKey: "",
  bedrockSessionToken: "",
  azureEndpoint: readString("azureEndpoint", ""),
  azureApiKey: "",
  azureDeploymentName: readString("azureDeploymentName", ""),
  azureApiVersion: readString("azureApiVersion", "2024-10-21"),
  vertexAuthMode: readString("vertexAuthMode", "adc"),
  vertexProject: readString("vertexProject", ""),
  vertexLocation: readString("vertexLocation", "us-central1"),
  vertexApiKey: "",

  dictationKey: readString("dictationKey", ""),
  activeDictationKey: null,
  meetingKey: readString("meetingKey", ""),
  // The one shortcut that ships with a working default, so the idle screen
  // can teach it before the main process has answered.
  conversationKey: readString("conversationKey", "CommandOrControl+Shift+O"),
  voiceAgentKey: readString("voiceAgentKey", ""),
  translationKey: readString("translationKey", ""),
  searchKey: readString("searchKey", ""),
  onboardingUseCases: readStringArray("onboardingUseCases", []),
  onboardingUseCaseNote: readString("onboardingUseCaseNote", ""),
  meetingHotkeyLayoutMode: (readString("meetingHotkeyLayoutMode", "full-width") === "side-panel"
    ? "side-panel"
    : "full-width") as "side-panel" | "full-width",
  activationMode: (readString("activationMode", "tap") === "push" ? "push" : "tap") as
    "tap" | "push",

  preferBuiltInMic: readBoolean("preferBuiltInMic", true),
  selectedMicDeviceId: readString("selectedMicDeviceId", ""),
  selectedMicDeviceLabel: readString("selectedMicDeviceLabel", ""),

  theme: (() => {
    const v = readString("theme", "auto");
    if (v === "light" || v === "dark" || v === "auto") return v;
    return "auto" as const;
  })(),
  cloudBackupEnabled: readBoolean("cloudBackupEnabled", false),
  telemetryEnabled: readBoolean("telemetryEnabled", false),
  audioRetentionDays: (() => {
    if (!isBrowser) return 30;
    const stored = localStorage.getItem("audioRetentionDays");
    if (stored === null) return 30;
    const parsed = parseInt(stored, 10);
    return isNaN(parsed) ? 30 : parsed;
  })(),
  dataRetentionEnabled: readBoolean("dataRetentionEnabled", true),
  saveDiscardedTranscriptions: readBoolean("saveDiscardedTranscriptions", false),
  audioCuesEnabled: readBoolean("audioCuesEnabled", true),
  pauseMediaOnDictation: readBoolean("pauseMediaOnDictation", false),
  // Off on macOS until it is turned on in Settings › General › Advanced, on
  // elsewhere. Main reads its own copy from .env at launch, before any window
  // exists, and initializeSettings follows it.
  dictationEnabled: resolveDictationEnabled(
    isBrowser ? localStorage.getItem("dictationEnabled") : null,
    getCachedPlatform()
  ),
  floatingIconAutoHide: readBoolean("floatingIconAutoHide", false),
  startMinimized: readBoolean("startMinimized", false),
  notificationsEnabled: readBoolean("notificationsEnabled", true),
  // Off until a detected call can be recorded with both sides of it: the
  // conversation the prompt starts hears the microphone only, which on a call
  // with headphones is half of it.
  notifyMeetingDetection: readBoolean("notifyMeetingDetection", false),
  notifyCalendarReminders: readBoolean("notifyCalendarReminders", true),
  notifyUpdates: readBoolean("notifyUpdates", true),
  ...(() => {
    let accounts: GoogleCalendarAccount[] = [];
    try {
      const parsed = JSON.parse(readString("gcalAccounts", "[]"));
      if (Array.isArray(parsed)) accounts = parsed;
    } catch {
      /* use empty default */
    }
    return {
      gcalAccounts: accounts,
      gcalConnected: accounts.length > 0,
      gcalEmail: accounts[0]?.email ?? "",
    };
  })(),
  gcalPrimaryOnly: readBoolean("gcalPrimaryOnly", true),
  meetingProcessDetection: readBoolean("meetingProcessDetection", true),
  speakerDiarizationEnabled: readBoolean("speakerDiarizationEnabled", true),
  dictationSileroEnabled: readBoolean("dictationSileroEnabled", true),
  noteRecordingSileroEnabled: readBoolean("noteRecordingSileroEnabled", true),
  meetingSileroEnabled: readBoolean("meetingSileroEnabled", true),
  whisperVadThreshold: clampVadValue("threshold", readString("whisperVadThreshold", "0.5")),
  whisperVadMinSpeechDurationMs: clampVadValue(
    "minSpeechDurationMs",
    readString("whisperVadMinSpeechDurationMs", "250")
  ),
  whisperVadMinSilenceDurationMs: clampVadValue(
    "minSilenceDurationMs",
    readString("whisperVadMinSilenceDurationMs", "200")
  ),
  whisperVadMaxSpeechDurationS: clampVadValue(
    "maxSpeechDurationS",
    readString("whisperVadMaxSpeechDurationS", "30")
  ),
  whisperVadSpeechPadMs: clampVadValue("speechPadMs", readString("whisperVadSpeechPadMs", "100")),
  // From the constants rather than a second literal: the two had to agree, and
  // the overlap is a measured choice (docs/dictation-accuracy.md).
  whisperVadSamplesOverlap: clampVadValue(
    "samplesOverlap",
    readString("whisperVadSamplesOverlap", String(whisperVadConstants.DEFAULTS.samplesOverlap))
  ),
  panelStartPosition: (() => {
    const v = readString("panelStartPosition", "bottom-right");
    if (v === "bottom-right" || v === "center" || v === "bottom-left") return v;
    return "bottom-right" as const;
  })(),
  showTranscriptionPreview: readBoolean("showTranscriptionPreview", false),
  autoPasteEnabled: readBoolean("autoPasteEnabled", true),
  keepTranscriptionInClipboard: readBoolean("keepTranscriptionInClipboard", false),
  noteFilesEnabled: readBoolean("noteFilesEnabled", false),
  noteFilesPath: readString("noteFilesPath", ""),
  isSignedIn: readBoolean("isSignedIn", false),

  transcriptionMode: (() => {
    const v = readString("transcriptionMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  remoteTranscriptionType: (() => {
    const v = readString("remoteTranscriptionType", "lan");
    return v === "openai-compatible" ? "openai-compatible" : ("lan" as SelfHostedType);
  })(),
  remoteTranscriptionUrl: readString("remoteTranscriptionUrl", ""),
  remoteTranscriptionModel: readString("remoteTranscriptionModel", ""),
  cleanupMode: (() => {
    const v = readString("cleanupMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  cleanupRemoteUrl: readString("cleanupRemoteUrl", ""),
  localSetupAuthorized: readString(LOCAL_SETUP_AUTHORIZED, "") === "true",
  featurePreferences: readFeaturePreferences(isBrowser ? localStorage : null),
  featureKeyStatus: {},
  keyRecords: NO_KEYS,
  roomSpeechPreference: (() => {
    const preference = readString(ROOM_SPEECH_PREFERENCE, "");
    return preference === "shared" || preference === "recommended" ? preference : "default";
  })(),

  meetingTranscriptionMode: (() => {
    const v = readString("meetingTranscriptionMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  // This is the one the *primary action* reads (selectResolvedMeetingTranscription).
  // It used to default to false while meetingTranscriptionMode defaulted to
  // "local", so the two meeting settings contradicted each other out of the box
  // and recording a conversation failed on a fresh install.
  meetingUseLocalWhisper: readBoolean("meetingUseLocalWhisper", true),
  meetingWhisperModel: readString("meetingWhisperModel", ""),
  meetingLocalTranscriptionProvider: (readString("meetingLocalTranscriptionProvider", "whisper") ===
  "nvidia"
    ? "nvidia"
    : "whisper") as LocalTranscriptionProvider,
  meetingParakeetModel: readString("meetingParakeetModel", ""),
  meetingCloudTranscriptionProvider: readString("meetingCloudTranscriptionProvider", ""),
  meetingCloudTranscriptionModel: readString("meetingCloudTranscriptionModel", ""),
  meetingCloudTranscriptionBaseUrl: readString("meetingCloudTranscriptionBaseUrl", ""),
  meetingCloudTranscriptionMode: readString("meetingCloudTranscriptionMode", ""),
  meetingRemoteTranscriptionType: (() => {
    const v = readString("meetingRemoteTranscriptionType", "lan");
    return v === "openai-compatible" ? "openai-compatible" : ("lan" as SelfHostedType);
  })(),
  meetingRemoteTranscriptionUrl: readString("meetingRemoteTranscriptionUrl", ""),
  // Default ON: catching every question is the product's core promise
  // (CLAUDE.md question rules), it runs on local pattern matching with no
  // model, and the only thing that leaves the device — auto-search — has its
  // own toggle. An install where this is off has a flagship that never fires.
  // Quiet by default. A first conversation must not open onto moving text: the
  // person in the room is the point, and the words on screen are the one thing
  // that competes with them for the same faculty. The resolver is pure and
  // pinned so a missing or corrupt stored value lands here too, rather than on
  // the busy composition.
  conversationDetail: resolveConversationDetail(
    isBrowser ? localStorage.getItem("conversationDetail") : null
  ) as ConversationDetail,
  // Lanes unless the person chose the graph. A stored Auto or Stack, the views
  // the lanes replaced, reads as Lanes, and so does anything unknown.
  conversationFlowView: resolveFlowView(
    isBrowser ? localStorage.getItem("conversationFlowView") : null
  ) as ConversationFlowView,
  // The same two views and the same reading, kept apart: the room's flow and a
  // finished conversation's connections are read for different things.
  connectionsView: resolveFlowView(
    isBrowser ? localStorage.getItem("connectionsView") : null
  ) as ConversationFlowView,
  topicDescriptions: readBoolean("topicDescriptions", true),
  uiMode: resolveUiMode(isBrowser ? localStorage.getItem("uiMode") : null) as UiMode,
  conversationAideEnabled: readBoolean("conversationAideEnabled", true),
  topicProposalJudgeEnabled: readBoolean("topicProposalJudgeEnabled", false),
  topicProposalGreyEnabled: readBoolean("topicProposalGreyEnabled", false),
  conversationAideOnlineEnabled: readBoolean("conversationAideOnlineEnabled", true),
  conversationAideInRoomEnabled: readBoolean("conversationAideInRoomEnabled", true),
  conversationSystemAudio: readBoolean("conversationSystemAudio", false),
  conversationAideModel: readString("conversationAideModel", "qwen2.5-1.5b-instruct-q5_k_m"),
  conversationAideConfidence: Number(readString("conversationAideConfidence", "0.75")),
  conversationAideSilenceSeconds: Number(readString("conversationAideSilenceSeconds", "8")),
  conversationAideSearchBaseUrl: readString(
    "conversationAideSearchBaseUrl",
    "https://www.google.com/search"
  ),
  // On by default: a question nobody could answer is exactly when help is worth
  // having. This is the only default-on outbound action in the product, and it
  // sends the question text and nothing else (docs/network-allowlist.md).
  conversationAutoSearchEnabled: readBoolean("conversationAutoSearchEnabled", true),
  hotkeyRejection: null,

  uploadTranscriptionMode: (() => {
    const v = readString("uploadTranscriptionMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  uploadUseLocalWhisper: readBoolean("uploadUseLocalWhisper", true),
  uploadWhisperModel: readString("uploadWhisperModel", ""),
  uploadLocalTranscriptionProvider: (readString("uploadLocalTranscriptionProvider", "whisper") ===
  "nvidia"
    ? "nvidia"
    : "whisper") as LocalTranscriptionProvider,
  uploadParakeetModel: readString("uploadParakeetModel", ""),
  uploadCloudTranscriptionProvider: readString("uploadCloudTranscriptionProvider", ""),
  uploadCloudTranscriptionModel: readString("uploadCloudTranscriptionModel", ""),
  uploadCloudTranscriptionBaseUrl: readString("uploadCloudTranscriptionBaseUrl", ""),
  uploadCloudTranscriptionMode: readString("uploadCloudTranscriptionMode", ""),

  noteFormattingMode: (() => {
    const v = readString("noteFormattingMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  noteFormattingProvider: readString("noteFormattingProvider", ""),
  noteFormattingModel: readString("noteFormattingModel", ""),
  noteFormattingCloudMode: readString("noteFormattingCloudMode", ""),
  noteFormattingCloudBaseUrl: readString("noteFormattingCloudBaseUrl", ""),
  noteFormattingRemoteUrl: readString("noteFormattingRemoteUrl", ""),
  noteFormattingCustomApiKey: readString("noteFormattingCustomApiKey", ""),

  translationMode: (() => {
    const v = readString("translationMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  translationProvider: readString("translationProvider", ""),
  translationModel: readString("translationModel", ""),
  translationCloudMode: readString("translationCloudMode", "local"),
  translationCloudBaseUrl: readString("translationCloudBaseUrl", ""),
  translationRemoteUrl: readString("translationRemoteUrl", ""),
  translationCustomApiKey: readString("translationCustomApiKey", ""),
  translationDisableThinking: readBoolean("translationDisableThinking", true),
  useDictationTranslation: readBoolean("useDictationTranslation", false),
  translationSourceLanguage: readString("translationSourceLanguage", "auto"),
  translationTargetLanguage: readString("translationTargetLanguage", ""),
  translationTargets: (() => {
    // Seed from the saved array; otherwise from the single active target if set.
    const stored = isBrowser ? localStorage.getItem("translationTargets") : null;
    if (stored !== null) return readStringArray("translationTargets", []);
    const active = readString("translationTargetLanguage", "");
    return active ? [active] : [];
  })(),

  setTranscriptionMode: createStringSetter("transcriptionMode") as (mode: InferenceMode) => void,
  setRemoteTranscriptionType: createStringSetter("remoteTranscriptionType") as (
    type: SelfHostedType
  ) => void,
  setRemoteTranscriptionUrl: createStringSetter("remoteTranscriptionUrl"),
  setRemoteTranscriptionModel: createStringSetter("remoteTranscriptionModel"),
  setCleanupMode: createStringSetter("cleanupMode") as (mode: InferenceMode) => void,
  setCleanupRemoteUrl: createStringSetter("cleanupRemoteUrl"),

  setMeetingTranscriptionMode: createStringSetter("meetingTranscriptionMode") as (
    mode: InferenceMode
  ) => void,
  setMeetingUseLocalWhisper: createBooleanSetter("meetingUseLocalWhisper"),
  setMeetingWhisperModel: createStringSetter("meetingWhisperModel"),
  setMeetingLocalTranscriptionProvider: (value: LocalTranscriptionProvider) => {
    if (isBrowser) localStorage.setItem("meetingLocalTranscriptionProvider", value);
    useSettingsStore.setState({ meetingLocalTranscriptionProvider: value });
  },
  setMeetingParakeetModel: createStringSetter("meetingParakeetModel"),
  setMeetingCloudTranscriptionProvider: createStringSetter("meetingCloudTranscriptionProvider"),
  setMeetingCloudTranscriptionModel: createStringSetter("meetingCloudTranscriptionModel"),
  setMeetingCloudTranscriptionBaseUrl: createStringSetter("meetingCloudTranscriptionBaseUrl"),
  setMeetingCloudTranscriptionMode: createStringSetter("meetingCloudTranscriptionMode"),
  setMeetingRemoteTranscriptionType: createStringSetter("meetingRemoteTranscriptionType") as (
    type: SelfHostedType
  ) => void,
  setMeetingRemoteTranscriptionUrl: createStringSetter("meetingRemoteTranscriptionUrl"),
  setUiMode: createStringSetter("uiMode") as (value: UiMode) => void,
  setConversationDetail: createStringSetter("conversationDetail") as (
    value: ConversationDetail
  ) => void,
  setConversationFlowView: createStringSetter("conversationFlowView") as (
    value: ConversationFlowView
  ) => void,
  setConnectionsView: createStringSetter("connectionsView") as (
    value: ConversationFlowView
  ) => void,
  setTopicDescriptions: createBooleanSetter("topicDescriptions"),
  setConversationAideEnabled: createBooleanSetter("conversationAideEnabled"),
  setTopicProposalJudgeEnabled: createBooleanSetter("topicProposalJudgeEnabled"),
  setTopicProposalGreyEnabled: createBooleanSetter("topicProposalGreyEnabled"),
  setConversationAideOnlineEnabled: createBooleanSetter("conversationAideOnlineEnabled"),
  setConversationAideInRoomEnabled: createBooleanSetter("conversationAideInRoomEnabled"),
  setConversationSystemAudio: createBooleanSetter("conversationSystemAudio"),
  setConversationAideModel: createStringSetter("conversationAideModel"),
  setConversationAideConfidence: createNumberSetter("conversationAideConfidence"),
  setConversationAideSilenceSeconds: createNumberSetter("conversationAideSilenceSeconds"),
  setConversationAideSearchBaseUrl: createStringSetter("conversationAideSearchBaseUrl"),
  setConversationAutoSearchEnabled: createBooleanSetter("conversationAutoSearchEnabled"),

  setUploadTranscriptionMode: createStringSetter("uploadTranscriptionMode") as (
    mode: InferenceMode
  ) => void,
  setUploadUseLocalWhisper: createBooleanSetter("uploadUseLocalWhisper"),
  setUploadWhisperModel: createStringSetter("uploadWhisperModel"),
  setUploadLocalTranscriptionProvider: (value: LocalTranscriptionProvider) => {
    if (isBrowser) localStorage.setItem("uploadLocalTranscriptionProvider", value);
    useSettingsStore.setState({ uploadLocalTranscriptionProvider: value });
  },
  setUploadParakeetModel: createStringSetter("uploadParakeetModel"),
  setUploadCloudTranscriptionProvider: createStringSetter("uploadCloudTranscriptionProvider"),
  setUploadCloudTranscriptionModel: createStringSetter("uploadCloudTranscriptionModel"),
  setUploadCloudTranscriptionBaseUrl: createStringSetter("uploadCloudTranscriptionBaseUrl"),
  setUploadCloudTranscriptionMode: createStringSetter("uploadCloudTranscriptionMode"),

  setNoteFormattingMode: createStringSetter("noteFormattingMode") as (mode: InferenceMode) => void,
  setNoteFormattingProvider: createStringSetter("noteFormattingProvider"),
  setNoteFormattingModel: createStringSetter("noteFormattingModel"),
  setNoteFormattingCloudMode: createStringSetter("noteFormattingCloudMode"),
  setNoteFormattingCloudBaseUrl: createStringSetter("noteFormattingCloudBaseUrl"),
  setNoteFormattingRemoteUrl: createStringSetter("noteFormattingRemoteUrl"),
  setNoteFormattingCustomApiKey: createStringSetter("noteFormattingCustomApiKey"),

  setTranslationMode: createStringSetter("translationMode") as (mode: InferenceMode) => void,
  setTranslationProvider: createStringSetter("translationProvider"),
  setTranslationModel: createStringSetter("translationModel"),
  setTranslationCloudMode: createStringSetter("translationCloudMode"),
  setTranslationCloudBaseUrl: createStringSetter("translationCloudBaseUrl"),
  setTranslationRemoteUrl: createStringSetter("translationRemoteUrl"),
  setTranslationCustomApiKey: createStringSetter("translationCustomApiKey"),
  setTranslationDisableThinking: createBooleanSetter("translationDisableThinking"),
  setUseDictationTranslation: createBooleanSetter("useDictationTranslation"),
  setTranslationSourceLanguage: createStringSetter("translationSourceLanguage"),
  setTranslationTargetLanguage: createStringSetter("translationTargetLanguage"),
  setTranslationTargets: (targets: string[]) => {
    const normalized = Array.from(
      new Set(targets.filter((v) => typeof v === "string" && v.trim() && v !== "auto"))
    );
    if (isBrowser) localStorage.setItem("translationTargets", JSON.stringify(normalized));
    set({ translationTargets: normalized });
  },

  chatAgentModel: readString("chatAgentModel", "openai/gpt-oss-120b"),
  chatAgentProvider: readString("chatAgentProvider", "groq"),
  chatAgentKey: readString("chatAgentKey", ""),
  chatAgentCloudMode: readString("chatAgentCloudMode", "local"),
  chatAgentMode: (() => {
    const v = readString("chatAgentMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  chatAgentRemoteUrl: readString("chatAgentRemoteUrl", ""),
  chatAgentCloudBaseUrl: readString("chatAgentCloudBaseUrl", ""),
  chatAgentCustomApiKey: readString("chatAgentCustomApiKey", ""),

  dictationAgentMode: (() => {
    const v = readString("dictationAgentMode", "local");
    if (v === "providers" || v === "local" || v === "self-hosted") return v;
    return "local" as InferenceMode;
  })(),
  dictationAgentProvider: readString("dictationAgentProvider", ""),
  dictationAgentModel: readString("dictationAgentModel", ""),
  dictationAgentCloudMode: readString("dictationAgentCloudMode", "local"),
  dictationAgentCloudBaseUrl: readString("dictationAgentCloudBaseUrl", ""),
  dictationAgentRemoteUrl: readString("dictationAgentRemoteUrl", ""),
  dictationAgentCustomApiKey: readString("dictationAgentCustomApiKey", ""),

  cleanupDisableThinking: readBoolean("cleanupDisableThinking", true),
  dictationAgentDisableThinking: readBoolean("dictationAgentDisableThinking", true),
  noteFormattingDisableThinking: readBoolean("noteFormattingDisableThinking", true),
  chatAgentDisableThinking: readBoolean("chatAgentDisableThinking", true),

  customPrompts: PROMPT_KIND_LIST.reduce(
    (acc, kind) => ({ ...acc, [kind]: readString(`customPrompt.${kind}`, "") }),
    {} as Record<PromptKind, string>
  ),
  setCustomPrompt: (kind, value) => {
    if (isBrowser) localStorage.setItem(`customPrompt.${kind}`, value);
    useSettingsStore.setState((s) => ({
      customPrompts: { ...s.customPrompts, [kind]: value },
    }));
  },

  setDictationAgentMode: createStringSetter("dictationAgentMode") as (mode: InferenceMode) => void,
  setDictationAgentProvider: createStringSetter("dictationAgentProvider"),
  setDictationAgentModel: createStringSetter("dictationAgentModel"),
  setDictationAgentCloudMode: createStringSetter("dictationAgentCloudMode"),
  setDictationAgentCloudBaseUrl: createStringSetter("dictationAgentCloudBaseUrl"),
  setDictationAgentRemoteUrl: createStringSetter("dictationAgentRemoteUrl"),
  setDictationAgentCustomApiKey: createStringSetter("dictationAgentCustomApiKey"),

  setCleanupDisableThinking: createBooleanSetter("cleanupDisableThinking"),
  setDictationAgentDisableThinking: createBooleanSetter("dictationAgentDisableThinking"),
  setNoteFormattingDisableThinking: createBooleanSetter("noteFormattingDisableThinking"),
  setChatAgentDisableThinking: createBooleanSetter("chatAgentDisableThinking"),

  setUseLocalWhisper: createBooleanSetter("useLocalWhisper"),
  setWhisperModel: createStringSetter("whisperModel"),
  setLocalTranscriptionProvider: (value: LocalTranscriptionProvider) => {
    if (isBrowser) localStorage.setItem("localTranscriptionProvider", value);
    set({ localTranscriptionProvider: value });
  },
  setParakeetModel: createStringSetter("parakeetModel"),
  setAllowOpenAIFallback: createBooleanSetter("allowOpenAIFallback"),
  setAllowLocalFallback: createBooleanSetter("allowLocalFallback"),
  setFallbackWhisperModel: createStringSetter("fallbackWhisperModel"),
  setPreferredLanguage: createStringSetter("preferredLanguage"),
  setCloudTranscriptionProvider: createStringSetter("cloudTranscriptionProvider"),
  setCloudTranscriptionModel: createStringSetter("cloudTranscriptionModel"),
  setCloudTranscriptionBaseUrl: createStringSetter("cloudTranscriptionBaseUrl"),
  setCloudTranscriptionMode: createStringSetter("cloudTranscriptionMode"),
  setCleanupCloudMode: createStringSetter("cleanupCloudMode"),
  setCleanupCloudBaseUrl: createStringSetter("cleanupCloudBaseUrl"),
  setAssemblyAiStreaming: createBooleanSetter("assemblyAiStreaming"),
  setAutoGenerateNoteTitle: createBooleanSetter("autoGenerateNoteTitle"),
  setUseCleanupModel: createBooleanSetter("useCleanupModel"),
  setUseDictationAgent: createBooleanSetter("useDictationAgent"),
  setCleanupProvider: createStringSetter("cleanupProvider"),
  setCleanupModel: createStringSetter("cleanupModel"),

  setCustomDictionary: (words: string[]) => {
    if (isBrowser) localStorage.setItem("customDictionary", JSON.stringify(words));
    set({ customDictionary: words });
    window.electronAPI?.setDictionary(words).catch((err) => {
      logger.warn(
        "Failed to sync dictionary to SQLite",
        { error: (err as Error).message },
        "settings"
      );
    });
  },

  // For broadcasts from main process — DB is already authoritative, only update UI.
  applyCustomDictionaryFromExternal: (words: string[]) => {
    if (isBrowser) localStorage.setItem("customDictionary", JSON.stringify(words));
    set({ customDictionary: words });
  },

  setSnippets: (snippets: Snippet[]) => {
    if (isBrowser) localStorage.setItem("snippets", JSON.stringify(snippets));
    set({ snippets });
    window.electronAPI?.setSnippets?.(snippets).catch((err) => {
      logger.warn(
        "Failed to sync snippets to SQLite",
        { error: (err as Error).message },
        "settings"
      );
    });
  },

  // For broadcasts from main process — DB is already authoritative, only update UI.
  applySnippetsFromExternal: (snippets: Snippet[]) => {
    if (isBrowser) localStorage.setItem("snippets", JSON.stringify(snippets));
    set({ snippets });
  },

  setUiLanguage: (language: string) => {
    const normalized = normalizeUiLanguage(language);
    if (isBrowser) localStorage.setItem("uiLanguage", normalized);
    set({ uiLanguage: normalized });
    void i18n.changeLanguage(normalized);
    if (isBrowser && window.electronAPI?.setUiLanguage) {
      window.electronAPI.setUiLanguage(normalized).catch((err) => {
        logger.warn(
          "Failed to sync UI language to main process",
          { error: (err as Error).message },
          "settings"
        );
      });
    }
  },

  setOpenaiApiKey: createNamedSlotSetter("openaiApiKey", "openai"),
  setAnthropicApiKey: createNamedSlotSetter("anthropicApiKey", "anthropic"),
  setDeepgramApiKey: createSecretSetter("deepgramApiKey", "deepgram"),
  setObsidianVaultPath: createStringSetter("obsidianVaultPath"),
  setObsidianExportEnabled: createBooleanSetter("obsidianExportEnabled"),
  setContextCheckEnabled: createBooleanSetter("contextCheckEnabled"),
  setContextFolder: createStringSetter("contextFolder"),
  setContextAgentEnabled: createBooleanSetter("contextAgentEnabled"),
  setAssemblyaiApiKey: createSecretSetter("assemblyaiApiKey", "assemblyai"),
  setGeminiApiKey: createSecretSetter("geminiApiKey", "gemini", "gemini"),
  setGroqApiKey: createSecretSetter("groqApiKey", "groq", "groq"),
  setXaiApiKey: createSecretSetter("xaiApiKey", "xai"),
  setMistralApiKey: createSecretSetter("mistralApiKey", "mistral", "mistral"),
  setOpenrouterApiKey: createSecretSetter("openrouterApiKey", "openrouter", "openrouter"),
  setTinfoilApiKey: createSecretSetter("tinfoilApiKey", "tinfoil", "tinfoil"),
  setCustomTranscriptionApiKey: (key: string) => {
    set({ customTranscriptionApiKey: key });
    debouncedSaveSecret("customTranscription", key);
    invalidateApiKeyCaches("custom");
  },
  setCleanupCustomApiKey: (key: string) => {
    set({ cleanupCustomApiKey: key });
    debouncedSaveSecret("cleanupCustom", key);
    invalidateApiKeyCaches("custom");
  },

  // Enterprise provider setters
  setBedrockAuthMode: (value: string) => {
    if (isBrowser) localStorage.setItem("bedrockAuthMode", value);
    set({ bedrockAuthMode: value });
  },
  setBedrockRegion: (value: string) => {
    if (isBrowser) localStorage.setItem("bedrockRegion", value);
    set({ bedrockRegion: value });
    window.electronAPI?.saveBedrockRegion?.(value);
    debouncedPersistToEnv();
  },
  setBedrockProfile: (value: string) => {
    if (isBrowser) localStorage.setItem("bedrockProfile", value);
    set({ bedrockProfile: value });
    window.electronAPI?.saveBedrockProfile?.(value);
    debouncedPersistToEnv();
  },
  setBedrockAccessKeyId: (key: string) => {
    set({ bedrockAccessKeyId: key });
    debouncedSaveSecret("bedrockAccessKeyId", key);
    debouncedPersistToEnv();
  },
  setBedrockSecretAccessKey: (key: string) => {
    set({ bedrockSecretAccessKey: key });
    debouncedSaveSecret("bedrockSecretAccessKey", key);
    debouncedPersistToEnv();
  },
  setBedrockSessionToken: (key: string) => {
    set({ bedrockSessionToken: key });
    debouncedSaveSecret("bedrockSessionToken", key);
    debouncedPersistToEnv();
  },
  setAzureEndpoint: (value: string) => {
    if (isBrowser) localStorage.setItem("azureEndpoint", value);
    set({ azureEndpoint: value });
    window.electronAPI?.saveAzureEndpoint?.(value);
    debouncedPersistToEnv();
  },
  setAzureApiKey: (key: string) => {
    set({ azureApiKey: key });
    debouncedSaveSecret("azureApiKey", key);
    debouncedPersistToEnv();
  },
  setAzureDeploymentName: (value: string) => {
    if (isBrowser) localStorage.setItem("azureDeploymentName", value);
    set({ azureDeploymentName: value });
    window.electronAPI?.saveAzureDeployment?.(value);
    debouncedPersistToEnv();
  },
  setAzureApiVersion: (value: string) => {
    if (isBrowser) localStorage.setItem("azureApiVersion", value);
    set({ azureApiVersion: value });
    window.electronAPI?.saveAzureApiVersion?.(value);
    debouncedPersistToEnv();
  },
  setVertexAuthMode: (value: string) => {
    if (isBrowser) localStorage.setItem("vertexAuthMode", value);
    set({ vertexAuthMode: value });
  },
  setVertexProject: (value: string) => {
    if (isBrowser) localStorage.setItem("vertexProject", value);
    set({ vertexProject: value });
    window.electronAPI?.saveVertexProject?.(value);
    debouncedPersistToEnv();
  },
  setVertexLocation: (value: string) => {
    if (isBrowser) localStorage.setItem("vertexLocation", value);
    set({ vertexLocation: value });
    window.electronAPI?.saveVertexLocation?.(value);
    debouncedPersistToEnv();
  },
  setVertexApiKey: (key: string) => {
    set({ vertexApiKey: key });
    debouncedSaveSecret("vertexApiKey", key);
    debouncedPersistToEnv();
  },

  // Both of these used to write localStorage and stop there, so the shortcut kept
  // whatever it was bound to at startup and the field lied about it. They now go
  // through the registering setter, which reverts and explains on refusal.
  setDictationKey: createRegisteredHotkeySetter(
    "dictationKey",
    "dictation hotkey",
    () => window.electronAPI?.updateDictationHotkey,
    (key) => window.electronAPI?.notifyHotkeyChanged?.(key)
  ),
  setMeetingKey: createRegisteredHotkeySetter(
    "meetingKey",
    "meeting hotkey",
    () => window.electronAPI?.registerMeetingHotkey
  ),
  setConversationKey: createRegisteredHotkeySetter(
    "conversationKey",
    "conversation hotkey",
    () => window.electronAPI?.registerConversationHotkey
  ),
  setVoiceAgentKey: createRegisteredHotkeySetter(
    "voiceAgentKey",
    "voice agent hotkey",
    () => window.electronAPI?.updateVoiceAgentHotkey
  ),
  setTranslationKey: createRegisteredHotkeySetter(
    "translationKey",
    "translation hotkey",
    () => window.electronAPI?.updateTranslationHotkey
  ),
  setSearchKey: createRegisteredHotkeySetter(
    "searchKey",
    "search hotkey",
    () => window.electronAPI?.updateSearchHotkey
  ),

  setMeetingHotkeyLayoutMode: (mode: "side-panel" | "full-width") => {
    if (isBrowser) localStorage.setItem("meetingHotkeyLayoutMode", mode);
    set({ meetingHotkeyLayoutMode: mode });
  },

  setOnboardingUseCases: (useCases: string[]) => {
    if (isBrowser) localStorage.setItem("onboardingUseCases", JSON.stringify(useCases));
    set({ onboardingUseCases: useCases });
  },

  setOnboardingUseCaseNote: createStringSetter("onboardingUseCaseNote"),

  setActivationMode: (mode: "tap" | "push") => {
    if (isBrowser) localStorage.setItem("activationMode", mode);
    set({ activationMode: mode });
    if (isBrowser) {
      window.electronAPI?.notifyActivationModeChanged?.(mode);
    }
  },

  setPreferBuiltInMic: createBooleanSetter("preferBuiltInMic"),
  setSelectedMicDevice: (deviceId: string, label: string) => {
    if (isBrowser) {
      localStorage.setItem("selectedMicDeviceLabel", label);
      localStorage.setItem("selectedMicDeviceId", deviceId);
    }
    set({ selectedMicDeviceId: deviceId, selectedMicDeviceLabel: label });
  },

  setTheme: (value: "light" | "dark" | "auto") => {
    if (isBrowser) localStorage.setItem("theme", value);
    set({ theme: value });
  },

  setCloudBackupEnabled: createBooleanSetter("cloudBackupEnabled"),
  setTelemetryEnabled: createBooleanSetter("telemetryEnabled"),
  setAudioRetentionDays: (days: number) => {
    if (isBrowser) localStorage.setItem("audioRetentionDays", String(days));
    set({ audioRetentionDays: days });
  },
  setDataRetentionEnabled: (value: boolean) => {
    if (isBrowser) localStorage.setItem("dataRetentionEnabled", String(value));
    set({ dataRetentionEnabled: value });
    logger.info(
      value
        ? "Data retention enabled — transcriptions and audio will be saved"
        : "Data retention disabled — transcriptions and audio will not be saved",
      {},
      "settings"
    );
  },
  setSaveDiscardedTranscriptions: createBooleanSetter("saveDiscardedTranscriptions"),
  setAudioCuesEnabled: createBooleanSetter("audioCuesEnabled"),
  setPauseMediaOnDictation: createBooleanSetter("pauseMediaOnDictation"),

  setDictationEnabled: (enabled: boolean) => {
    if (get().dictationEnabled === enabled) return;
    if (isBrowser) localStorage.setItem("dictationEnabled", String(enabled));
    set(
      enabled ? { dictationEnabled: true } : { dictationEnabled: false, activeDictationKey: null }
    );
    if (!isBrowser) return;
    // Main binds or releases the keys and shows or hides the oat, at once. When
    // no dictation key was ever chosen (macOS, where dictation started off), the
    // shortcut row shows the key main bound instead of an empty field.
    Promise.resolve(window.electronAPI?.setDictationEnabled?.(enabled))
      .then((result) => {
        if (!enabled || !result?.activeDictationKey) return;
        useSettingsStore.setState({ activeDictationKey: result.activeDictationKey });
        if (!useSettingsStore.getState().dictationKey) {
          createStringSetter("dictationKey")(result.activeDictationKey);
        }
      })
      .catch((err) => {
        logger.warn(
          "Failed to apply the dictation setting",
          { enabled, error: (err as Error).message },
          "settings"
        );
      });
  },

  setFloatingIconAutoHide: (enabled: boolean) => {
    if (get().floatingIconAutoHide === enabled) return;
    if (isBrowser) localStorage.setItem("floatingIconAutoHide", String(enabled));
    set({ floatingIconAutoHide: enabled });
    if (isBrowser) {
      window.electronAPI?.notifyFloatingIconAutoHideChanged?.(enabled);
    }
  },

  setStartMinimized: (enabled: boolean) => {
    if (get().startMinimized === enabled) return;
    if (isBrowser) localStorage.setItem("startMinimized", String(enabled));
    set({ startMinimized: enabled });
    if (isBrowser) {
      window.electronAPI?.notifyStartMinimizedChanged?.(enabled);
    }
  },

  setGcalAccounts: (accounts: GoogleCalendarAccount[]) => {
    if (isBrowser) localStorage.setItem("gcalAccounts", JSON.stringify(accounts));
    useSettingsStore.setState({
      gcalAccounts: accounts,
      gcalConnected: accounts.length > 0,
      gcalEmail: accounts[0]?.email ?? "",
    });
  },
  setNotificationsEnabled: createBooleanSetter("notificationsEnabled"),
  setNotifyMeetingDetection: createBooleanSetter("notifyMeetingDetection"),
  setNotifyCalendarReminders: createBooleanSetter("notifyCalendarReminders"),
  setNotifyUpdates: createBooleanSetter("notifyUpdates"),
  setGcalPrimaryOnly: (value: boolean) => {
    if (isBrowser) localStorage.setItem("gcalPrimaryOnly", String(value));
    useSettingsStore.setState({ gcalPrimaryOnly: value });
    if (isBrowser) window.electronAPI?.gcalSetPrimaryOnly?.(value);
  },
  setMeetingProcessDetection: createBooleanSetter("meetingProcessDetection"),
  setSpeakerDiarizationEnabled: (value: boolean) => {
    if (isBrowser) localStorage.setItem("speakerDiarizationEnabled", String(value));
    useSettingsStore.setState({ speakerDiarizationEnabled: value });
    if (isBrowser) {
      window.electronAPI?.setSpeakerDiarizationEnabled?.(value);
    }
  },
  setDictationSileroEnabled: (value: boolean) => {
    if (isBrowser) localStorage.setItem("dictationSileroEnabled", String(value));
    useSettingsStore.setState({ dictationSileroEnabled: value });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ dictationSileroEnabled: value });
    }
  },
  setNoteRecordingSileroEnabled: (value: boolean) => {
    if (isBrowser) localStorage.setItem("noteRecordingSileroEnabled", String(value));
    useSettingsStore.setState({ noteRecordingSileroEnabled: value });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ noteRecordingSileroEnabled: value });
    }
  },
  setMeetingSileroEnabled: (value: boolean) => {
    if (isBrowser) localStorage.setItem("meetingSileroEnabled", String(value));
    useSettingsStore.setState({ meetingSileroEnabled: value });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ meetingSileroEnabled: value });
    }
  },
  setWhisperVadThreshold: (value: number) => {
    const next = clampVadValue("threshold", value);
    if (isBrowser) localStorage.setItem("whisperVadThreshold", String(next));
    useSettingsStore.setState({ whisperVadThreshold: next });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ threshold: next });
    }
  },
  setWhisperVadMinSpeechDurationMs: (value: number) => {
    const next = clampVadValue("minSpeechDurationMs", value);
    if (isBrowser) localStorage.setItem("whisperVadMinSpeechDurationMs", String(next));
    useSettingsStore.setState({ whisperVadMinSpeechDurationMs: next });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ minSpeechDurationMs: next });
    }
  },
  setWhisperVadMinSilenceDurationMs: (value: number) => {
    const next = clampVadValue("minSilenceDurationMs", value);
    if (isBrowser) localStorage.setItem("whisperVadMinSilenceDurationMs", String(next));
    useSettingsStore.setState({ whisperVadMinSilenceDurationMs: next });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ minSilenceDurationMs: next });
    }
  },
  setWhisperVadMaxSpeechDurationS: (value: number) => {
    const next = clampVadValue("maxSpeechDurationS", value);
    if (isBrowser) localStorage.setItem("whisperVadMaxSpeechDurationS", String(next));
    useSettingsStore.setState({ whisperVadMaxSpeechDurationS: next });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ maxSpeechDurationS: next });
    }
  },
  setWhisperVadSpeechPadMs: (value: number) => {
    const next = clampVadValue("speechPadMs", value);
    if (isBrowser) localStorage.setItem("whisperVadSpeechPadMs", String(next));
    useSettingsStore.setState({ whisperVadSpeechPadMs: next });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ speechPadMs: next });
    }
  },
  setWhisperVadSamplesOverlap: (value: number) => {
    const next = clampVadValue("samplesOverlap", value);
    if (isBrowser) localStorage.setItem("whisperVadSamplesOverlap", String(next));
    useSettingsStore.setState({ whisperVadSamplesOverlap: next });
    if (isBrowser) {
      window.electronAPI?.setWhisperVadConfig?.({ samplesOverlap: next });
    }
  },
  setPanelStartPosition: (position: "bottom-right" | "center" | "bottom-left") => {
    if (get().panelStartPosition === position) return;
    if (isBrowser) localStorage.setItem("panelStartPosition", position);
    set({ panelStartPosition: position });
    if (isBrowser) {
      window.electronAPI?.notifyPanelStartPositionChanged?.(position);
    }
  },

  setShowTranscriptionPreview: createBooleanSetter("showTranscriptionPreview"),
  setAutoPasteEnabled: createBooleanSetter("autoPasteEnabled"),
  setKeepTranscriptionInClipboard: createBooleanSetter("keepTranscriptionInClipboard"),
  setNoteFilesEnabled: createBooleanSetter("noteFilesEnabled"),
  setNoteFilesPath: createStringSetter("noteFilesPath"),

  setIsSignedIn: (value: boolean) => {
    if (isBrowser) localStorage.setItem("isSignedIn", String(value));
    set({ isSignedIn: value });
  },

  setChatAgentModel: createStringSetter("chatAgentModel"),
  setChatAgentProvider: createStringSetter("chatAgentProvider"),
  setChatAgentKey: createRegisteredHotkeySetter(
    "chatAgentKey",
    "chat agent hotkey",
    () => window.electronAPI?.updateAgentHotkey,
    (key) => window.electronAPI?.saveAgentKey?.(key)
  ),
  setChatAgentCloudMode: createStringSetter("chatAgentCloudMode"),
  setChatAgentMode: createStringSetter("chatAgentMode") as (mode: InferenceMode) => void,
  setChatAgentCloudBaseUrl: createStringSetter("chatAgentCloudBaseUrl"),
  setChatAgentRemoteUrl: createStringSetter("chatAgentRemoteUrl"),
  setChatAgentCustomApiKey: createStringSetter("chatAgentCustomApiKey"),

  updateTranscriptionSettings: (settings: Partial<TranscriptionSettings>) => {
    const s = useSettingsStore.getState();
    if (settings.useLocalWhisper !== undefined) s.setUseLocalWhisper(settings.useLocalWhisper);
    if (settings.uiLanguage !== undefined) s.setUiLanguage(settings.uiLanguage);
    if (settings.whisperModel !== undefined) s.setWhisperModel(settings.whisperModel);
    if (settings.localTranscriptionProvider !== undefined)
      s.setLocalTranscriptionProvider(settings.localTranscriptionProvider);
    if (settings.parakeetModel !== undefined) s.setParakeetModel(settings.parakeetModel);
    if (settings.allowOpenAIFallback !== undefined)
      s.setAllowOpenAIFallback(settings.allowOpenAIFallback);
    if (settings.allowLocalFallback !== undefined)
      s.setAllowLocalFallback(settings.allowLocalFallback);
    if (settings.fallbackWhisperModel !== undefined)
      s.setFallbackWhisperModel(settings.fallbackWhisperModel);
    if (settings.preferredLanguage !== undefined)
      s.setPreferredLanguage(settings.preferredLanguage);
    if (settings.cloudTranscriptionProvider !== undefined)
      s.setCloudTranscriptionProvider(settings.cloudTranscriptionProvider);
    if (settings.cloudTranscriptionModel !== undefined)
      s.setCloudTranscriptionModel(settings.cloudTranscriptionModel);
    if (settings.cloudTranscriptionBaseUrl !== undefined)
      s.setCloudTranscriptionBaseUrl(settings.cloudTranscriptionBaseUrl);
    if (settings.cloudTranscriptionMode !== undefined)
      s.setCloudTranscriptionMode(settings.cloudTranscriptionMode);
    if (settings.cloudTranscriptionMode !== undefined)
      s.setCloudTranscriptionMode(settings.cloudTranscriptionMode);
    if (settings.customDictionary !== undefined) s.setCustomDictionary(settings.customDictionary);
    if (settings.snippets !== undefined) s.setSnippets(settings.snippets);
    if (settings.assemblyAiStreaming !== undefined)
      s.setAssemblyAiStreaming(settings.assemblyAiStreaming);
    if (settings.showTranscriptionPreview !== undefined)
      s.setShowTranscriptionPreview(settings.showTranscriptionPreview);
  },

  // Apply a transcription config to dictation, then mirror its cloud routing to
  // note recording and audio upload when onboarding picks one provider for everything.
  setCloudTranscriptionForAllScopes: (settings: Partial<TranscriptionSettings>) => {
    const s = useSettingsStore.getState();
    s.updateTranscriptionSettings(settings);
    const {
      useLocalWhisper,
      cloudTranscriptionMode,
      cloudTranscriptionProvider,
      cloudTranscriptionModel,
    } = useSettingsStore.getState();
    // Each Settings tab selects on its InferenceMode field, so set it for every
    // scope — otherwise the UI keeps showing the previous mode (e.g. Oats
    // Cloud) even though the cloud routing now points at the new provider.
    const mode = deriveTranscriptionMode(
      useLocalWhisper,
      cloudTranscriptionMode,
      cloudTranscriptionProvider
    );
    s.setTranscriptionMode(mode);
    s.setMeetingTranscriptionMode(mode);
    s.setUploadTranscriptionMode(mode);
    s.setMeetingUseLocalWhisper(useLocalWhisper);
    s.setMeetingCloudTranscriptionMode(cloudTranscriptionMode);
    s.setMeetingCloudTranscriptionProvider(cloudTranscriptionProvider);
    s.setMeetingCloudTranscriptionModel(cloudTranscriptionModel);
    s.setUploadUseLocalWhisper(useLocalWhisper);
    s.setUploadCloudTranscriptionMode(cloudTranscriptionMode);
    s.setUploadCloudTranscriptionProvider(cloudTranscriptionProvider);
    s.setUploadCloudTranscriptionModel(cloudTranscriptionModel);
  },

  updateCleanupSettings: (settings: Partial<CleanupSettings>) => {
    const s = useSettingsStore.getState();
    if (settings.useCleanupModel !== undefined) s.setUseCleanupModel(settings.useCleanupModel);
    if (settings.useDictationAgent !== undefined)
      s.setUseDictationAgent(settings.useDictationAgent);
    if (settings.cleanupModel !== undefined) s.setCleanupModel(settings.cleanupModel);
    if (settings.cleanupProvider !== undefined) s.setCleanupProvider(settings.cleanupProvider);
    if (settings.cleanupCloudBaseUrl !== undefined)
      s.setCleanupCloudBaseUrl(settings.cleanupCloudBaseUrl);
    if (settings.cleanupCloudMode !== undefined) s.setCleanupCloudMode(settings.cleanupCloudMode);
  },

  // Apply a cleanup config to dictation, then mirror its cloud routing to the
  // other three LLM scopes when onboarding routes every reasoning scope to one provider.
  setCloudReasoningForAllScopes: (settings: Partial<CleanupSettings>) => {
    const s = useSettingsStore.getState();
    // Derive the mode from the incoming patch (falling back to current state) so
    // the helper patches are the single source of truth for every scope's mode.
    const mode = deriveReasoningMode(
      settings.cleanupCloudMode ?? s.cleanupCloudMode,
      settings.cleanupProvider ?? s.cleanupProvider
    );
    const {
      dictationCleanup,
      noteFormatting,
      dictationAgent,
      chatIntelligence,
      dictationTranslation,
    } = buildReasoningScopePatches(settings, mode);
    s.updateCleanupSettings(dictationCleanup);
    s.setCleanupMode(dictationCleanup.cleanupMode);
    // Each Settings tab selects on its own mode field, so set the mode for every
    // scope even when the routing fields are absent — otherwise the tab keeps
    // showing the previous provider despite the new cloud routing.
    if (noteFormatting.provider !== undefined) s.setNoteFormattingProvider(noteFormatting.provider);
    if (noteFormatting.model !== undefined) s.setNoteFormattingModel(noteFormatting.model);
    if (noteFormatting.cloudMode !== undefined)
      s.setNoteFormattingCloudMode(noteFormatting.cloudMode);
    s.setNoteFormattingMode(mode);
    if (dictationAgent.provider !== undefined) s.setDictationAgentProvider(dictationAgent.provider);
    if (dictationAgent.model !== undefined) s.setDictationAgentModel(dictationAgent.model);
    if (dictationAgent.cloudMode !== undefined)
      s.setDictationAgentCloudMode(dictationAgent.cloudMode);
    s.setDictationAgentMode(mode);
    if (chatIntelligence.provider !== undefined) s.setChatAgentProvider(chatIntelligence.provider);
    if (chatIntelligence.model !== undefined) s.setChatAgentModel(chatIntelligence.model);
    if (chatIntelligence.cloudMode !== undefined)
      s.setChatAgentCloudMode(chatIntelligence.cloudMode);
    s.setChatAgentMode(mode);
    if (dictationTranslation.provider !== undefined)
      s.setTranslationProvider(dictationTranslation.provider);
    if (dictationTranslation.model !== undefined) s.setTranslationModel(dictationTranslation.model);
    if (dictationTranslation.cloudMode !== undefined)
      s.setTranslationCloudMode(dictationTranslation.cloudMode);
    s.setTranslationMode(mode);
  },

  updateApiKeys: (keys: Partial<ApiKeySettings>) => {
    const s = useSettingsStore.getState();
    if (keys.openaiApiKey !== undefined) s.setOpenaiApiKey(keys.openaiApiKey);
    if (keys.anthropicApiKey !== undefined) s.setAnthropicApiKey(keys.anthropicApiKey);
    if (keys.geminiApiKey !== undefined) s.setGeminiApiKey(keys.geminiApiKey);
    if (keys.groqApiKey !== undefined) s.setGroqApiKey(keys.groqApiKey);
    if (keys.xaiApiKey !== undefined) s.setXaiApiKey(keys.xaiApiKey);
    if (keys.mistralApiKey !== undefined) s.setMistralApiKey(keys.mistralApiKey);
    if (keys.openrouterApiKey !== undefined) s.setOpenrouterApiKey(keys.openrouterApiKey);
    if (keys.tinfoilApiKey !== undefined) s.setTinfoilApiKey(keys.tinfoilApiKey);
    if (keys.customTranscriptionApiKey !== undefined)
      s.setCustomTranscriptionApiKey(keys.customTranscriptionApiKey);
    if (keys.cleanupCustomApiKey !== undefined) s.setCleanupCustomApiKey(keys.cleanupCustomApiKey);
  },

  updateChatAgentSettings: (settings: Partial<ChatAgentSettings>) => {
    const s = useSettingsStore.getState();
    if (settings.chatAgentModel !== undefined) s.setChatAgentModel(settings.chatAgentModel);
    if (settings.chatAgentProvider !== undefined)
      s.setChatAgentProvider(settings.chatAgentProvider);
    if (settings.chatAgentKey !== undefined) s.setChatAgentKey(settings.chatAgentKey);
    if (settings.chatAgentCloudMode !== undefined)
      s.setChatAgentCloudMode(settings.chatAgentCloudMode);
  },
}));

/**
 * Keep a setting nobody changed on the current default: when this Mac's
 * measure arrives, when turbo lands on disk or goes, and when the language
 * changes (turbo with detection costs twice the time). Only the store moves;
 * nothing is written, so the setting keeps following the default, and a
 * stored choice is never touched.
 */
function followDefaultWhisperModel(): void {
  if (!whisperModelFollowsDefault()) return;
  const state = useSettingsStore.getState();
  const next = settingWhisperModel(
    localStorage,
    currentDefaultWhisperModel(state.preferredLanguage)
  );
  if (state.whisperModel !== next) useSettingsStore.setState({ whisperModel: next });
}

/**
 * Keep a writing setting nobody changed on the current default: when this
 * Mac's report arrives or a writing model lands on disk, when the processing
 * choice changes, and when a key is added or removed. Only the store moves;
 * nothing is written, so the setting keeps following the default, and a
 * stored choice is never touched.
 */
function followDefaultWritingModel(): void {
  if (!writingModelFollowsDefault()) return;
  const state = useSettingsStore.getState();
  const next = currentDefaultWritingModel(state);
  if (!next) return;
  if (state.cleanupModel !== next.model || state.cleanupProvider !== next.provider) {
    useSettingsStore.setState({ cleanupModel: next.model, cleanupProvider: next.provider });
  }
}

/**
 * A cloud speech model somebody chose, for every scope at once. Only the
 * model and its provider: where speech runs is the processing choice's
 * (`applyProvidersSpeech`). A conversation streams only to OpenAI, so this is
 * one of OpenAI's realtime models.
 */
export function chooseCloudSpeechModel(provider: string, model: string): void {
  const store = useSettingsStore.getState();
  store.setCloudTranscriptionProvider(provider);
  store.setCloudTranscriptionModel(model);
  store.setMeetingCloudTranscriptionProvider(provider);
  store.setMeetingCloudTranscriptionModel(model);
  store.setUploadCloudTranscriptionProvider(provider);
  store.setUploadCloudTranscriptionModel(model);
}

/**
 * A local speech model somebody chose: its engine for dictation and
 * conversations alike (the preflight reads the meeting's), and the model,
 * stored, so the speech tier never moves it.
 */
export function chooseLocalSpeechModel(engine: LocalTranscriptionProvider, model: string): void {
  const store = useSettingsStore.getState();
  store.setLocalTranscriptionProvider(engine);
  store.setMeetingLocalTranscriptionProvider(engine);
  if (engine === "nvidia") store.setParakeetModel(model);
  else store.setWhisperModel(model);
  setRoomSpeechPreference("shared");
}

/**
 * Forget the speech model somebody chose: Whisper again, on the size this
 * Mac's tier picks (speechTier.mjs), and OpenAI's most accurate model in the
 * cloud.
 */
export function forgetSpeechChoice(): void {
  const store = useSettingsStore.getState();
  store.setLocalTranscriptionProvider("whisper");
  store.setMeetingLocalTranscriptionProvider("whisper");
  chooseCloudSpeechModel("openai", "gpt-transcribe");
  followRecommendedWhisper();
  setRoomSpeechPreference("default");
}

/** Keep the shared speech setting for rooms, or use the room recommendation. */
export function setRoomSpeechPreference(preference: SettingsState["roomSpeechPreference"]): void {
  if (isBrowser) localStorage.setItem(ROOM_SPEECH_PREFERENCE, preference);
  useSettingsStore.setState({ roomSpeechPreference: preference });
}

/**
 * The model for a room, when it is Parakeet Ultra: separate from the model
 * used for dictation and calls. On this Mac it is the default for rooms. With
 * an API key it is the person's choice (`chooseRoomsOnThisMac`), and a room
 * uses it once it is on disk (`getRoomTranscriptionOptions`).
 */
export function roomSpeechPlan(
  state: SettingsState,
  tier: DeviceTierSnapshot | null,
  parakeetInstalled = false
) {
  const chosen =
    selectFeatureRoute(state, "conversations").effective === "local"
      ? followsRoomSpeechDefault(
          state.roomSpeechPreference,
          state.localTranscriptionProvider,
          whisperModelFollowsDefault()
        )
      : roomsOnThisMac(state.featurePreferences);
  if (!chosen) return null;
  const plan = localSetupFor(tier, state.preferredLanguage, "local", {
    parakeetInstalled,
  });
  return plan.speech.engine === "parakeet" ? plan : null;
}

/**
 * Whether this Mac runs Parakeet Ultra for a room in this language: Apple
 * Silicon, macOS 14 or later, English (`planLocalSetup`). The same rule as
 * the default on this Mac; Settings offers it on the API-key route.
 */
export function macRunsRoomParakeet(
  state: Pick<SettingsState, "preferredLanguage">,
  tier: DeviceTierSnapshot | null
) {
  return localSetupFor(tier, state.preferredLanguage, "local").speech.engine === "parakeet";
}

/** Whether rooms stay on this Mac while Conversations use an API key. */
export function selectRoomsOnThisMac(state: Pick<SettingsState, "featurePreferences">) {
  return roomsOnThisMac(state.featurePreferences);
}

/** Keep rooms on this Mac, or not, while Conversations use an API key. */
export function chooseRoomsOnThisMac(on: boolean): void {
  const preferences = useSettingsStore.getState().featurePreferences;
  const next = setRoomsOnThisMac(preferences, on);
  if (next !== preferences) saveFeaturePreferences(next);
}

/** Return to the measured Whisper default without changing cloud settings. */
export function followRecommendedWhisper(): void {
  if (isBrowser) localStorage.removeItem("whisperModel");
  followDefaultWhisperModel();
}

/** A writing model somebody chose: stored, so no default moves it. */
export function chooseWritingModel(provider: string, model: string): void {
  const store = useSettingsStore.getState();
  if (isWritingProvider(provider)) {
    saveFeaturePreferences({ ...store.featurePreferences, writingProvider: provider });
  }
  store.setCleanupProvider(provider);
  store.setCleanupModel(model);
}

/** Forget the writing model somebody chose: the setting follows the default again. */
export function forgetWritingChoice(): void {
  if (isBrowser) {
    localStorage.removeItem(WRITING_MODEL_KEY);
    localStorage.removeItem(WRITING_PROVIDER_KEY);
  }
  followDefaultWritingModel();
}

/**
 * The default route: where a feature with no route of its own runs. A
 * feature's own route is stored only when it differs from this
 * (`setFeatureProcessing`). What the processing choice shows, "mixed"
 * included, is `selectProcessingChoice`.
 */
export function selectProcessingMode(state: Pick<SettingsState, "featurePreferences">): Route {
  return state.featurePreferences.defaultRoute;
}

/**
 * What Settings' processing choice shows: "local" or "providers" while every
 * feature asks for that route, "mixed" while they ask for different ones (the
 * Mixed card is open then).
 */
export function selectProcessingChoice(
  state: Pick<SettingsState, "featurePreferences">
): Route | "mixed" {
  return processingChoice(state.featurePreferences);
}

/** Only the committed processing choice authorizes automatic local downloads. */
export function setLocalSetupAuthorization(authorized: boolean): void {
  if (isBrowser) localStorage.setItem(LOCAL_SETUP_AUTHORIZED, String(authorized));
  useSettingsStore.setState({ localSetupAuthorized: authorized });
}

if (isBrowser) {
  startDeviceTier();
  useDeviceTierStore.subscribe(followDefaultWhisperModel);
  useDeviceTierStore.subscribe(followDefaultWritingModel);
  useSettingsStore.subscribe((state, previous) => {
    if (state.preferredLanguage !== previous.preferredLanguage) followDefaultWhisperModel();
    if (
      state.cleanupMode !== previous.cleanupMode ||
      state.openaiApiKey !== previous.openaiApiKey ||
      state.anthropicApiKey !== previous.anthropicApiKey ||
      state.keyRecords !== previous.keyRecords
    ) {
      followDefaultWritingModel();
      const preferences = pinWritingProvider(state.featurePreferences, featureKeyPresence(state));
      if (preferences !== state.featurePreferences) saveFeaturePreferences(preferences);
    }
  });
  followDefaultWhisperModel();
  followDefaultWritingModel();
}

// --- Selectors (derived state, not stored) ---
//
// The removed hosted cloud ("legacy" mode) has been removed — cloud
// access is BYOK-only now (`mode === "providers"`). These selectors are kept
// (many call sites still reference them) but can never be true anymore.

/**
 * Store the app default or one exception without overwriting the other
 * preferences. These are non-secret settings. Runtime callers use the
 * feature resolver, not the compatibility fields from older versions.
 */
export function setFeatureRoute(
  route: Route | null,
  feature?: Feature,
  writingProvider?: Provider
): void {
  const state = useSettingsStore.getState();
  const next = changeFeatureRoute(state.featurePreferences, route, feature);
  const preferences = pinWritingProvider(
    writingProvider ? { ...next, writingProvider } : next,
    featureKeyPresence(state)
  );
  saveFeaturePreferences(preferences);
}

export function saveFeaturePreferences(preferences: FeaturePreferences): void {
  if (isBrowser) localStorage.setItem(FEATURE_ROUTES_KEY, JSON.stringify(preferences));
  useSettingsStore.setState({ featurePreferences: preferences });
}

function featureKeyPresence(state: SettingsState) {
  return {
    openai: isUsableFeatureKey(selectFeatureKeyStatus(state, "openai")),
    anthropic: isUsableFeatureKey(selectFeatureKeyStatus(state, "anthropic")),
  };
}

/** A named key's status for the route: a key nobody asked about yet counts as "legacy". */
function namedKeyStatus(key: { status: RouteKeyStatus | null } | null) {
  return key ? (key.status ?? "legacy") : undefined;
}

/**
 * What a provider's key can do, for the questions asked of a provider rather
 * than of a feature (is there a usable OpenAI key?). For OpenAI and Anthropic,
 * the best of that provider's saved keys.
 */
function selectFeatureKeyStatus(state: SettingsState, provider: Provider) {
  if (isKeyProvider(provider)) {
    const own = state.keyRecords.keys.filter((key) => key.provider === provider);
    return namedKeyStatus(own.find((key) => keyUsable(key.status)) ?? own[0] ?? null);
  }
  const present =
    provider === "custom"
      ? Boolean(state.cleanupCustomApiKey.trim() && state.cleanupCloudBaseUrl.trim())
      : writingKeyPresent(state, provider);
  return present ? (state.featureKeyStatus[provider] ?? "legacy") : undefined;
}

export function selectUsableFeatureKey(state: SettingsState, provider: Provider) {
  return isUsableFeatureKey(selectFeatureKeyStatus(state, provider));
}

export function selectWritingKeyProvider(state: SettingsState) {
  const pinned = state.featurePreferences.writingProvider;
  return availableWritingProvider(pinned, {
    ...(pinned && { [pinned]: selectFeatureKeyStatus(state, pinned) }),
    openai: selectFeatureKeyStatus(state, "openai"),
    anthropic: selectFeatureKeyStatus(state, "anthropic"),
  });
}

/**
 * Where a feature runs. On the API-key route an OpenAI or Anthropic feature
 * is ready only when its own key is usable: the key chosen for it
 * (`resolveFeatureKey`), not any key of the provider.
 */
export function selectFeatureRoute(state: SettingsState, feature: Feature) {
  const provider =
    feature === "writing" ? (state.featurePreferences.writingProvider ?? "openai") : "openai";
  const status = isKeyProvider(provider)
    ? namedKeyStatus(resolveFeatureKey(state.keyRecords, feature, provider))
    : selectFeatureKeyStatus(state, provider);
  return resolveFeatureRoute(state.featurePreferences, feature, { [provider]: status });
}

/**
 * What the provider said of a key: by its id for an OpenAI or Anthropic key
 * (a provider's name stands for its default key), by the provider for the
 * others. A named key's status is kept with its record in main.
 */
export function setFeatureKeyStatus(target: string, status: RouteKeyStatus): void {
  const state = useSettingsStore.getState();
  const record =
    state.keyRecords.keys.find((key) => key.id === target) ??
    (isKeyProvider(target) ? defaultKeyOf(state.keyRecords, target) : null);
  if (record) {
    if (record.status === status) return;
    useSettingsStore.setState({
      keyRecords: {
        ...state.keyRecords,
        keys: state.keyRecords.keys.map((key) => (key.id === record.id ? { ...key, status } : key)),
      },
    });
    window.electronAPI
      ?.setApiKeyStatus?.(record.id, status)
      ?.then((result) => {
        if (result?.list) void applyKeyRecords(result.list);
      })
      .catch(() => {});
    return;
  }
  if (isKeyProvider(target)) return;
  useSettingsStore.setState({
    featureKeyStatus: { ...state.featureKeyStatus, [target as Provider]: status },
  });
}

/**
 * Take the key records main sent (`list-api-keys`, `api-keys-changed`, or
 * the answer to a change): normalized, with each provider's single slot
 * (`openaiApiKey`, its default key) read again, and the cached keys dropped.
 */
export async function applyKeyRecords(raw: unknown): Promise<void> {
  if (!isBrowser) return;
  const records = normalizeKeyRecords(raw);
  const [openai, anthropic] = await Promise.all([
    window.electronAPI?.getOpenAIKey?.().catch(() => undefined),
    window.electronAPI?.getAnthropicKey?.().catch(() => undefined),
  ]);
  useSettingsStore.setState({
    keyRecords: records,
    ...(typeof openai === "string" && { openaiApiKey: openai }),
    ...(typeof anthropic === "string" && { anthropicApiKey: anthropic }),
  });
  invalidateApiKeyCaches("openai");
  invalidateApiKeyCaches("anthropic");
}

export const selectIsCloudCleanupMode = (_state: SettingsState) => false;

export const selectEffectiveCleanupProvider = (state: SettingsState) => state.cleanupProvider;

export const selectIsCloudChatAgentMode = (_state: SettingsState) => false;

export const selectIsCloudDictationAgentMode = (_state: SettingsState) => false;

export const selectIsCloudTranslationMode = (_state: SettingsState) => false;

export const selectIsCloudNoteFormattingMode = (_state: SettingsState) => false;

export interface ResolvedMeetingTranscription {
  useLocalWhisper: boolean;
  whisperModel: string;
  localTranscriptionProvider: LocalTranscriptionProvider;
  parakeetModel: string;
  cloudTranscriptionProvider: string;
  cloudTranscriptionModel: string;
  cloudTranscriptionBaseUrl: string;
  cloudTranscriptionMode: string;
  transcriptionMode: InferenceMode;
  remoteTranscriptionType: SelfHostedType;
  remoteTranscriptionUrl: string;
}

export const selectResolvedMeetingTranscription = (
  state: SettingsState
): ResolvedMeetingTranscription => {
  const route = selectFeatureRoute(state, "conversations");

  // One speech model for conversations and dictation. The two paths share one
  // whisper-server (and one Parakeet server), which holds one model: with two
  // models, every alternation killed and reloaded it, and a request in flight
  // on the killed server failed, losing a dictation or a conversation segment.
  // The meeting-specific model keys are no longer read. The local/cloud switch
  // stays per scope; the processing choice sets both together.
  //
  // A cloud model still has to stream for a conversation:
  // `meetingRecordingStore` keeps OpenAI's realtime default when the chosen
  // model cannot, and Settings offers only models that can.
  return {
    useLocalWhisper: route.effective === "local",
    whisperModel: state.whisperModel,
    localTranscriptionProvider: state.localTranscriptionProvider,
    parakeetModel: state.parakeetModel,
    cloudTranscriptionProvider: "openai",
    cloudTranscriptionModel: state.cloudTranscriptionModel,
    cloudTranscriptionBaseUrl: "",
    cloudTranscriptionMode: "byok",
    transcriptionMode: route.effective,
    remoteTranscriptionType: state.meetingRemoteTranscriptionType,
    remoteTranscriptionUrl: state.meetingRemoteTranscriptionUrl || state.remoteTranscriptionUrl,
  };
};

export interface ResolvedUploadTranscription {
  useLocalWhisper: boolean;
  whisperModel: string;
  localTranscriptionProvider: LocalTranscriptionProvider;
  parakeetModel: string;
  cloudTranscriptionProvider: string;
  cloudTranscriptionModel: string;
  cloudTranscriptionBaseUrl: string;
  cloudTranscriptionMode: string;
  transcriptionMode: InferenceMode;
}

// Audio upload is batch (not streaming), so unset values fall back to the base
// dictation settings — matching the behavior before upload had its own context.
export const selectResolvedUploadTranscription = (
  state: SettingsState
): ResolvedUploadTranscription => ({
  useLocalWhisper: state.uploadUseLocalWhisper,
  whisperModel: state.uploadWhisperModel || state.whisperModel,
  localTranscriptionProvider: state.uploadLocalTranscriptionProvider,
  parakeetModel: state.uploadParakeetModel || state.parakeetModel,
  cloudTranscriptionProvider:
    state.uploadCloudTranscriptionProvider || state.cloudTranscriptionProvider,
  cloudTranscriptionModel: state.uploadCloudTranscriptionModel || state.cloudTranscriptionModel,
  cloudTranscriptionBaseUrl:
    state.uploadCloudTranscriptionBaseUrl || state.cloudTranscriptionBaseUrl || "",
  cloudTranscriptionMode: state.uploadCloudTranscriptionMode || state.cloudTranscriptionMode,
  transcriptionMode: state.uploadTranscriptionMode,
});

export interface ResolvedNoteFormatting {
  provider: string;
  model: string;
  mode: InferenceMode;
  cloudMode: string;
  cloudBaseUrl: string;
  remoteUrl: string;
  customApiKey: string;
  disableThinking: boolean;
}

export const selectResolvedNoteFormatting = (state: SettingsState): ResolvedNoteFormatting => {
  const cfg = selectResolvedLLMConfig(state, "noteFormatting");
  return {
    provider: cfg.provider,
    model: cfg.model,
    mode: cfg.mode,
    cloudMode: cfg.cloudMode || "",
    cloudBaseUrl: cfg.cloudBaseUrl || "",
    remoteUrl: cfg.remoteUrl || "",
    customApiKey: cfg.customApiKey || "",
    disableThinking: cfg.disableThinking,
  };
};

// Dictation cleanup and summaries share the installed local model. Their
// destinations do not follow one another.
function resolvedFeatureWriting(
  state: SettingsState,
  feature: "dictation" | "writing",
  scope: "dictationCleanup" | "dictationAgent" | "noteFormatting"
): ResolvedLLMConfig {
  const route = selectFeatureRoute(state, feature);
  const provider = route.effective === "local" ? "local" : (route.provider ?? "openai");
  const usesChoice =
    state.cleanupProvider === provider &&
    !writingModelFollowsDefault() &&
    state.cleanupModel.trim();
  const model = usesChoice
    ? state.cleanupModel
    : provider === "local"
      ? localSetupFor(useDeviceTierStore.getState().tier, DEFAULT_SPEECH_LANGUAGE).writing.choice
          .model
      : provider === "openai" || provider === "anthropic"
        ? CLOUD_WRITING_MODELS[provider]
        : "";
  return {
    scope,
    mode: route.effective,
    provider,
    model,
    cloudMode: route.effective === "providers" ? "byok" : undefined,
    cloudBaseUrl:
      provider === "openai"
        ? API_ENDPOINTS.OPENAI_BASE
        : provider === "custom"
          ? state.cleanupCloudBaseUrl
          : undefined,
    customApiKey: provider === "custom" ? state.cleanupCustomApiKey : undefined,
    disableThinking:
      scope === "dictationAgent"
        ? state.dictationAgentDisableThinking
        : state.cleanupDisableThinking,
  };
}

export function selectDictationSettings(state: SettingsState) {
  const route = selectFeatureRoute(state, "dictation");
  const cleanup = resolvedFeatureWriting(state, "dictation", "dictationCleanup");
  const agent = resolvedFeatureWriting(state, "dictation", "dictationAgent");
  const local = route.effective === "local";
  const openaiSpeechChoice =
    state.cloudTranscriptionProvider === "openai" ? state.cloudTranscriptionModel : "";
  return {
    ...state,
    useLocalWhisper: local,
    transcriptionMode: route.effective,
    cloudTranscriptionProvider: "openai",
    cloudTranscriptionModel: openaiSpeechChoice || "gpt-transcribe",
    cloudTranscriptionBaseUrl: "",
    cloudTranscriptionMode: "byok",
    allowOpenAIFallback: false,
    cleanupMode: cleanup.mode,
    cleanupProvider: cleanup.provider,
    cleanupModel: cleanup.model,
    cleanupCloudBaseUrl: "",
    cleanupRemoteUrl: "",
    dictationAgentMode: agent.mode,
    dictationAgentProvider: agent.provider,
    dictationAgentModel: state.dictationAgentModel ? agent.model : "",
  };
}

export function getDictationSettings(localOnly = false) {
  const state = useSettingsStore.getState();
  if (!localOnly) return selectDictationSettings(state);
  return selectDictationSettings({
    ...state,
    featurePreferences: {
      ...state.featurePreferences,
      exceptions: { ...state.featurePreferences.exceptions, dictation: "local" },
    },
  });
}

export interface ResolvedLLMConfig {
  scope: InferenceScope;
  mode: InferenceMode;
  provider: string;
  model: string;
  cloudMode?: string;
  cloudBaseUrl?: string;
  remoteUrl?: string;
  customApiKey?: string;
  disableThinking: boolean;
}

export const selectResolvedLLMConfig = (
  state: SettingsState,
  scope: InferenceScope
): ResolvedLLMConfig => {
  if (scope === "noteFormatting") {
    return resolvedFeatureWriting(state, "writing", scope);
  }
  if (scope === "dictationCleanup" || scope === "dictationAgent") {
    return resolvedFeatureWriting(state, "dictation", scope);
  }
  const def: InferenceScopeDefinition = INFERENCE_SCOPES[scope];
  const fallback = def.fallbackScope
    ? selectResolvedLLMConfig(state, def.fallbackScope as InferenceScope)
    : undefined;

  const read = (field: keyof InferenceScopeStoreKeys): string | undefined => {
    const key = def.storeKeys[field];
    if (!key) return undefined;
    return (state[key] as string | undefined) || undefined;
  };

  const disableThinkingKey = def.storeKeys.disableThinking;
  const disableThinking = disableThinkingKey ? (state[disableThinkingKey] as boolean) : true;

  return {
    scope,
    mode: state[def.storeKeys.mode] as InferenceMode,
    provider: read("provider") || fallback?.provider || "",
    model: read("model") || fallback?.model || "",
    cloudMode: read("cloudMode") || fallback?.cloudMode,
    cloudBaseUrl: read("cloudBaseUrl") || fallback?.cloudBaseUrl,
    remoteUrl: read("remoteUrl") || fallback?.remoteUrl,
    customApiKey: read("customApiKey"),
    disableThinking,
  };
};

export function setResolvedLLMConfig(
  scope: InferenceScope,
  patch: Partial<Omit<ResolvedLLMConfig, "scope">>
): void {
  const def: InferenceScopeDefinition = INFERENCE_SCOPES[scope];
  const updates: Partial<SettingsState> = {};
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const storeKey = def.storeKeys[field as keyof InferenceScopeStoreKeys];
    if (!storeKey) continue;
    // cleanupCustomApiKey is a secret kept in the OS secure store, not
    // localStorage (which is stripped on startup). Route it through the
    // dedicated setter so it survives restarts.
    if (storeKey === "cleanupCustomApiKey") {
      useSettingsStore.getState().setCleanupCustomApiKey(value as string);
      continue;
    }
    if (isBrowser) {
      localStorage.setItem(
        storeKey as string,
        typeof value === "boolean" ? String(value) : (value as string)
      );
    }
    (updates as Record<string, unknown>)[storeKey as string] = value;
  }
  if (Object.keys(updates).length > 0) useSettingsStore.setState(updates);
}

export function isCloudChatAgentMode() {
  return selectIsCloudChatAgentMode(useSettingsStore.getState());
}

// --- Convenience getters for non-React code ---

export function getSettings() {
  return useSettingsStore.getState();
}

export function getEffectiveCleanupModel() {
  return getDictationSettings().cleanupModel;
}

export function isCloudCleanupMode() {
  return selectIsCloudCleanupMode(useSettingsStore.getState());
}

export function isCloudDictationAgentMode() {
  return selectIsCloudDictationAgentMode(useSettingsStore.getState());
}

export function isCloudTranslationMode() {
  return selectIsCloudTranslationMode(useSettingsStore.getState());
}

// --- Initialization ---

let hasInitialized = false;

export async function initializeSettings(): Promise<void> {
  if (hasInitialized) return;
  hasInitialized = true;

  if (!isBrowser) return;

  const state = useSettingsStore.getState();

  if (window.electronAPI) {
    try {
      const [
        openai,
        anthropic,
        gemini,
        groq,
        xai,
        mistral,
        openrouter,
        tinfoil,
        deepgram,
        assemblyai,
        customTx,
        customRx,
        bedrockAccessKeyId,
        bedrockSecretAccessKey,
        bedrockSessionToken,
        azureApiKey,
        vertexApiKey,
        savedKeyList,
      ] = await Promise.all([
        window.electronAPI.getOpenAIKey?.(),
        window.electronAPI.getAnthropicKey?.(),
        window.electronAPI.getGeminiKey?.(),
        window.electronAPI.getGroqKey?.(),
        window.electronAPI.getXaiKey?.(),
        window.electronAPI.getMistralKey?.(),
        window.electronAPI.getOpenrouterKey?.(),
        window.electronAPI.getTinfoilKey?.(),
        window.electronAPI.getDeepgramKey?.(),
        window.electronAPI.getAssemblyAIKey?.(),
        window.electronAPI.getCustomTranscriptionKey?.(),
        window.electronAPI.getCleanupCustomKey?.(),
        window.electronAPI.getBedrockAccessKeyId?.(),
        window.electronAPI.getBedrockSecretAccessKey?.(),
        window.electronAPI.getBedrockSessionToken?.(),
        window.electronAPI.getAzureApiKey?.(),
        window.electronAPI.getVertexApiKey?.(),
        // The saved OpenAI and Anthropic keys: their records, no secret.
        window.electronAPI.listApiKeys?.(),
      ]);

      useSettingsStore.setState({
        keyRecords: normalizeKeyRecords(savedKeyList),
        openaiApiKey: openai || "",
        anthropicApiKey: anthropic || "",
        geminiApiKey: gemini || "",
        groqApiKey: groq || "",
        xaiApiKey: xai || "",
        mistralApiKey: mistral || "",
        openrouterApiKey: openrouter || "",
        tinfoilApiKey: tinfoil || "",
        deepgramApiKey: deepgram || "",
        assemblyaiApiKey: assemblyai || "",
        customTranscriptionApiKey: customTx || "",
        cleanupCustomApiKey: customRx || "",
        bedrockAccessKeyId: bedrockAccessKeyId || "",
        bedrockSecretAccessKey: bedrockSecretAccessKey || "",
        bedrockSessionToken: bedrockSessionToken || "",
        azureApiKey: azureApiKey || "",
        vertexApiKey: vertexApiKey || "",
      });

      for (const key of STALE_SECRET_LOCALSTORAGE_KEYS) {
        localStorage.removeItem(key);
      }

      // Users who configured OpenRouter through the Custom tab keep their key
      // in the shared custom slot — seed the dedicated slot from it once.
      if (!openrouter && customRx) {
        const hydrated = useSettingsStore.getState();
        const usesOpenRouterViaCustom = (Object.keys(INFERENCE_SCOPES) as InferenceScope[]).some(
          (scope) => {
            const cfg = selectResolvedLLMConfig(hydrated, scope);
            return cfg.provider === "custom" && (cfg.cloudBaseUrl || "").includes("openrouter.ai");
          }
        );
        if (usesOpenRouterViaCustom) {
          hydrated.setOpenrouterApiKey(customRx);
        }
      }
    } catch (err) {
      logger.warn(
        "Failed to hydrate secrets from main process",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Sync dictation key from main process.
    // localStorage holds the user's preferred hotkey. Only populate from .env
    // when localStorage is empty (fresh install / cleared data).
    try {
      if (!state.dictationKey) {
        const envKey = await window.electronAPI.getDictationKey?.();
        if (envKey) {
          createStringSetter("dictationKey")(envKey);
        }
      }
    } catch (err) {
      logger.warn(
        "Failed to sync dictation key on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Track what is actually registered, separately from the editable
    // dictationKey preference so partial registrations never get persisted.
    // May return constructor default during early startup; corrected by dictation-key-active event later.
    try {
      const activeKey = await window.electronAPI?.getActiveDictationKey?.();
      if (activeKey) {
        useSettingsStore.setState({ activeDictationKey: activeKey });
      }
    } catch (err) {
      logger.warn(
        "Failed to sync active dictation key on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Sync chat agent hotkey from main process
    try {
      const envKey = await window.electronAPI.getAgentKey?.();
      if (envKey && envKey !== state.chatAgentKey) {
        createStringSetter("chatAgentKey")(envKey);
      }
    } catch (err) {
      logger.warn(
        "Failed to sync chat agent hotkey on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Sync voice agent hotkey from main process
    try {
      const envKey = await window.electronAPI.getVoiceAgentKey?.();
      if (envKey && envKey !== state.voiceAgentKey) {
        createStringSetter("voiceAgentKey")(envKey);
      }
    } catch (err) {
      logger.warn(
        "Failed to sync voice agent hotkey on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Sync search hotkey from main process
    try {
      const envSearchKey = await window.electronAPI.getSearchKey?.();
      if (envSearchKey && envSearchKey !== state.searchKey) {
        createStringSetter("searchKey")(envSearchKey);
      }
    } catch (err) {
      logger.warn(
        "Failed to sync search hotkey on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Sync translation hotkey from main process
    try {
      const envKey = await window.electronAPI.getTranslationKey?.();
      if (envKey && envKey !== state.translationKey) {
        createStringSetter("translationKey")(envKey);
      }
    } catch (err) {
      logger.warn(
        "Failed to sync translation hotkey on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    try {
      let envMode = await window.electronAPI.getActivationMode?.();
      if (envMode && envMode !== state.activationMode) {
        if (isBrowser) localStorage.setItem("activationMode", envMode);
        useSettingsStore.setState({ activationMode: envMode });
      }
    } catch (err) {
      logger.warn(
        "Failed to sync activation mode on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Main decides at launch, from .env and before any window has loaded,
    // whether the oat is shown and the dictation keys are bound. So it is the
    // source of truth here, as it is for the activation mode.
    try {
      const mainDictationEnabled = await window.electronAPI.getDictationEnabled?.();
      if (
        typeof mainDictationEnabled === "boolean" &&
        mainDictationEnabled !== useSettingsStore.getState().dictationEnabled
      ) {
        if (isBrowser) localStorage.setItem("dictationEnabled", String(mainDictationEnabled));
        useSettingsStore.setState({ dictationEnabled: mainDictationEnabled });
      }
    } catch (err) {
      logger.warn(
        "Failed to sync the dictation setting on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Sync UI language from main process
    try {
      const envLanguage = await window.electronAPI.getUiLanguage?.();
      const resolved = normalizeUiLanguage(envLanguage || state.uiLanguage);
      if (resolved !== state.uiLanguage) {
        if (isBrowser) localStorage.setItem("uiLanguage", resolved);
        useSettingsStore.setState({ uiLanguage: resolved });
      }
      await i18n.changeLanguage(resolved);
    } catch (err) {
      logger.warn(
        "Failed to sync UI language on startup",
        { error: (err as Error).message },
        "settings"
      );
      void i18n.changeLanguage(normalizeUiLanguage(state.uiLanguage));
    }

    const migratedLang = isBrowser ? localStorage.getItem("preferredLanguage") : null;
    if (migratedLang && migratedLang !== state.preferredLanguage) {
      useSettingsStore.setState({ preferredLanguage: migratedLang });
    }

    // Sync dictionary from SQLite <-> localStorage
    try {
      if (window.electronAPI.getDictionary) {
        const currentDictionary = useSettingsStore.getState().customDictionary;
        const dbWords = await window.electronAPI.getDictionary();
        if (dbWords.length === 0 && currentDictionary.length > 0) {
          await window.electronAPI.setDictionary(currentDictionary);
        } else if (dbWords.length > 0 && currentDictionary.length === 0) {
          if (isBrowser) localStorage.setItem("customDictionary", JSON.stringify(dbWords));
          useSettingsStore.setState({ customDictionary: dbWords });
        }
      }
    } catch (err) {
      logger.warn(
        "Failed to sync dictionary on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Sync snippets from SQLite <-> localStorage
    try {
      if (window.electronAPI.getSnippets) {
        const currentSnippets = useSettingsStore.getState().snippets;
        const dbSnippets = await window.electronAPI.getSnippets();
        if (dbSnippets.length === 0 && currentSnippets.length > 0) {
          await window.electronAPI.setSnippets?.(currentSnippets);
          const normalizedSnippets = await window.electronAPI.getSnippets();
          if (isBrowser) localStorage.setItem("snippets", JSON.stringify(normalizedSnippets));
          useSettingsStore.setState({ snippets: normalizedSnippets });
        } else if (dbSnippets.length > 0) {
          if (isBrowser) localStorage.setItem("snippets", JSON.stringify(dbSnippets));
          useSettingsStore.setState({ snippets: dbSnippets });
        }
      }
    } catch (err) {
      logger.warn(
        "Failed to sync snippets on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    // Audio detection is derived from the meeting-notification toggle in
    // sync-notification-preferences, so only process detection is sent here.
    try {
      const currentState = useSettingsStore.getState();
      await window.electronAPI.meetingDetectionSetPreferences?.({
        processDetection: currentState.meetingProcessDetection,
      });
    } catch (err) {
      logger.warn(
        "Failed to sync meeting detection preferences on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    try {
      const currentState = useSettingsStore.getState();
      await window.electronAPI.syncNotificationPreferences?.({
        notificationsEnabled: currentState.notificationsEnabled,
        notifyMeetingDetection: currentState.notifyMeetingDetection,
        notifyCalendarReminders: currentState.notifyCalendarReminders,
        notifyUpdates: currentState.notifyUpdates,
      });
    } catch (err) {
      logger.warn(
        "Failed to sync notification preferences on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    try {
      const currentState = useSettingsStore.getState();
      await window.electronAPI.gcalSetPrimaryOnly?.(currentState.gcalPrimaryOnly);
    } catch (err) {
      logger.warn(
        "Failed to sync gcal primary-only on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    try {
      const currentState = useSettingsStore.getState();
      await window.electronAPI.setSpeakerDiarizationEnabled?.(
        currentState.speakerDiarizationEnabled
      );
    } catch (err) {
      logger.warn(
        "Failed to sync speaker diarization preference on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    try {
      const currentState = useSettingsStore.getState();
      await window.electronAPI.setWhisperVadConfig?.({
        dictationSileroEnabled: currentState.dictationSileroEnabled,
        noteRecordingSileroEnabled: currentState.noteRecordingSileroEnabled,
        meetingSileroEnabled: currentState.meetingSileroEnabled,
        threshold: currentState.whisperVadThreshold,
        minSpeechDurationMs: currentState.whisperVadMinSpeechDurationMs,
        minSilenceDurationMs: currentState.whisperVadMinSilenceDurationMs,
        maxSpeechDurationS: currentState.whisperVadMaxSpeechDurationS,
        speechPadMs: currentState.whisperVadSpeechPadMs,
        samplesOverlap: currentState.whisperVadSamplesOverlap,
      });
    } catch (err) {
      logger.warn(
        "Failed to sync whisper VAD config on startup",
        { error: (err as Error).message },
        "settings"
      );
    }

    ensureAgentNameInDictionary();
  }

  // Sync Zustand store when another window writes to localStorage
  window.addEventListener("storage", (event) => {
    if (!event.key || event.storageArea !== localStorage || event.newValue === null) return;

    const { key, newValue } = event;

    if (key === FEATURE_ROUTES_KEY) {
      useSettingsStore.setState({ featurePreferences: readFeaturePreferences(localStorage) });
      return;
    }

    if (key.startsWith("customPrompt.")) {
      const kind = key.slice("customPrompt.".length) as PromptKind;
      if (!PROMPT_KIND_LIST.includes(kind)) return;
      useSettingsStore.setState((s) => ({
        customPrompts: { ...s.customPrompts, [kind]: newValue },
      }));
      return;
    }

    const state = useSettingsStore.getState();
    if (!(key in state) || typeof (state as unknown as Record<string, unknown>)[key] === "function")
      return;

    let value: unknown;
    if (BOOLEAN_SETTINGS.has(key)) {
      value = newValue === "true";
    } else if (ARRAY_SETTINGS.has(key)) {
      try {
        const parsed = JSON.parse(newValue);
        value = Array.isArray(parsed) ? parsed : [];
      } catch {
        value = [];
      }
    } else if (NUMERIC_SETTINGS.has(key)) {
      const parsed = Number(newValue);
      if (Number.isNaN(parsed)) {
        value =
          key === "audioRetentionDays" ? 30 : (state as unknown as Record<string, unknown>)[key];
      } else {
        value = key === "audioRetentionDays" ? Math.round(parsed) : parsed;
      }
    } else {
      value = newValue;
    }

    useSettingsStore.setState({ [key]: value });

    if (key === "gcalAccounts" && Array.isArray(value)) {
      const accounts = value as GoogleCalendarAccount[];
      useSettingsStore.setState({
        gcalConnected: accounts.length > 0,
        gcalEmail: accounts[0]?.email ?? "",
      });
    }

    if (key === "uiLanguage" && typeof value === "string") {
      void i18n.changeLanguage(value);
    }
  });

  // A key added, renamed, removed or chosen in any window: main sends every
  // window the records (no secret), and each reads its providers' slots again.
  window.electronAPI?.onApiKeysChanged?.((list: unknown) => {
    void applyKeyRecords(list);
  });

  // Active hotkey updates from backend — display state, never persisted.
  window.electronAPI?.onDictationKeyActive?.((key: string) => {
    useSettingsStore.setState({ activeDictationKey: key });
  });

  // Sync settings pushed from main process (e.g., hotkey changed in control panel)
  window.electronAPI?.onSettingUpdated?.((data: { key: string; value: unknown }) => {
    const state = useSettingsStore.getState();
    if (
      data.key in state &&
      typeof (state as unknown as Record<string, unknown>)[data.key] !== "function"
    ) {
      localStorage.setItem(
        data.key,
        typeof data.value === "string" ? data.value : JSON.stringify(data.value)
      );
      useSettingsStore.setState({ [data.key]: data.value });
    }
  });
}
