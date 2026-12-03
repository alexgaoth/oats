import React, { useState, useEffect, useCallback, useId, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "./lib/utils";
import {
  AlertTriangle,
  Check,
  Cpu,
  Keyboard,
  Languages,
  Mic,
  Shield,
  Sparkles,
} from "lucide-react";
import { AlertDialog, ConfirmDialog } from "./ui/dialog";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import LanguageSelector from "./ui/LanguageSelector";
import { OatsMark } from "./shell/OatsMark";
import { formatHotkey } from "../utils/hotkeyLabel";
import { getCachedPlatform } from "../utils/platform";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useDialogs } from "../hooks/useDialogs";
import { usePermissions } from "../hooks/usePermissions";
import { useClipboard } from "../hooks/useClipboard";
import { useSettings } from "../hooks/useSettings";
import {
  selectProcessingMode,
  selectUsableFeatureKey,
  useSettingsStore,
} from "../stores/settingsStore";
import { ProcessingStep } from "./onboarding/ProcessingStep";
import { ModelsStep } from "./onboarding/ModelsStep";
import { prepareLocalSetup, useLocalDownloads } from "./onboarding/processingSetup";
import { setFeatureProcessing, setProcessing, type ProcessingMode } from "./settings/processing";
import { useSpeechUpgrade } from "../hooks/useSpeechUpgrade";
import { useWritingModelDownload } from "../hooks/useWritingModel";
import { SETUP_PROCESSING_DONE } from "../helpers/localSetupConsent.mjs";
import type { ProviderKeyHandle } from "./settings/ProviderKeyField";
import { setAgentName as saveAgentName } from "../utils/agentName";
import { getDefaultHotkey, parseHotkeyList, serializeHotkeyList } from "../utils/hotkeys";
import { useHotkeyModeInfo } from "../hooks/useHotkeyModeInfo";
import logger from "../utils/logger";
import { ACCESSIBILITY_SKIPPED_KEY, areRequiredPermissionsMet } from "../utils/permissions";

const MAX_STEP_INDEX = 2;

// The tour of what Oats does, shown once setup is saved (onboarding/OatsTour.tsx).
// Its own chunk, because it carries the example conversation it shows; fetched
// while setup is on screen, so it is there the moment setup is done.
const loadTour = () => import("./onboarding/OatsTour");
const OatsTour = React.lazy(loadTour);

interface OnboardingFlowProps {
  onComplete: (options?: { openSettings?: boolean }) => void;
}

export default function OnboardingFlow({ onComplete }: OnboardingFlowProps) {
  const { t, i18n } = useTranslation();

  const [currentStep, setCurrentStep, removeCurrentStep] = useLocalStorage(
    "onboardingCurrentStep",
    0,
    {
      serialize: String,
      deserialize: (value) => {
        const parsed = parseInt(value, 10);
        // Clamp to valid range to handle users upgrading from older versions
        // with different step counts. The steps array is dynamic, so a second
        // effect below clamps against the actual flow length.
        if (isNaN(parsed) || parsed < 0) return 0;
        return Math.min(parsed, MAX_STEP_INDEX);
      },
    }
  );
  const [accessibilitySkipped, setAccessibilitySkipped] = useLocalStorage(
    ACCESSIBILITY_SKIPPED_KEY,
    false,
    {
      serialize: String,
      deserialize: (value) => value === "true",
    }
  );

  const {
    useLocalWhisper,
    whisperModel,
    localTranscriptionProvider,
    parakeetModel,
    cloudTranscriptionProvider,
    openaiApiKey,
    groqApiKey,
    xaiApiKey,
    mistralApiKey,
    tinfoilApiKey,
    dictationKey,
    dictationEnabled,
    preferredLanguage,
    setActivationMode,
    setDictationKey,
    updateTranscriptionSettings,
  } = useSettings();
  const languageTitleId = useId();
  // Where Oats thinks (the processing step): chosen here, committed when the
  // person continues, so trying both options changes nothing. On this Mac by
  // default; what it downloads is named in the step (processingSetup.ts).
  const [processingChoice, setProcessingChoice] = useState<ProcessingMode>(() =>
    selectProcessingMode(useSettingsStore.getState()) === "providers" ? "providers" : "local"
  );
  const localDownloads = useLocalDownloads();
  // Once "Where Oats thinks" is continued, the models it named download with
  // the workspace's own hooks, so nothing downloads twice, and "Your models"
  // shows them coming (setupAllowsDownloads, localSetupConsent.mjs).
  useSpeechUpgrade();
  useWritingModelDownload();
  const providerKeySaved = useSettingsStore((state) =>
    Boolean(state.openaiApiKey.trim() || state.anthropicApiKey.trim())
  );
  // A key pasted in the step and not saved yet: Continue checks and saves it.
  const keyField = useRef<ProviderKeyHandle>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [checkingKey, setCheckingKey] = useState(false);

  // Onboarding edits only the primary dictation hotkey; extra bindings are
  // preserved via withExtraDictationHotkeys.
  const [hotkey, setHotkey] = useState(
    () => parseHotkeyList(dictationKey)[0] || getDefaultHotkey()
  );
  const [agentName, setAgentName] = useState("Barley");
  const [isModelDownloaded, setIsModelDownloaded] = useState(false);
  const { isUsingNativeShortcut, supportsPushToTalk } = useHotkeyModeInfo("onboarding");
  const { alertDialog, confirmDialog, showAlertDialog, hideAlertDialog, hideConfirmDialog } =
    useDialogs();

  // Replace the primary dictation hotkey while keeping additional bindings intact.
  const withExtraDictationHotkeys = useCallback(
    (primary: string) => serializeHotkeyList([primary, ...parseHotkeyList(dictationKey).slice(1)]),
    [dictationKey]
  );

  // The step shows a microphone failure under the request itself.
  const permissionsHook = usePermissions(showAlertDialog, { micErrorInline: true });
  useClipboard(showAlertDialog); // Initialize clipboard hook for permission checks

  useEffect(() => {
    if (permissionsHook.accessibilityPermissionGranted && accessibilitySkipped) {
      setAccessibilitySkipped(false);
    }
  }, [
    permissionsHook.accessibilityPermissionGranted,
    accessibilitySkipped,
    setAccessibilitySkipped,
  ]);

  // The steps, in order: one screen each, with one way forward. The
  // microphone first, because it is the one thing that blocks a first
  // conversation; then where Oats thinks, because that decides the downloads
  // and the key; then the models it chose, downloading and then ready (Alex,
  // 2026-11-22). The dictation shortcut and the congratulations screen went
  // long ago. To add a step: an entry here, its body in renderStep (kept in
  // its own file), and its condition in canProceed. The last step's button
  // says "Get started"; every other step's says "Continue".
  const steps = useMemo(() => {
    return [
      { id: "permissions", title: t("onboarding.steps.permissions"), icon: Shield },
      { id: "processing", title: t("onboarding.steps.processing"), icon: Cpu },
      { id: "models", title: t("onboarding.steps.models"), icon: Sparkles },
    ];
  }, [t]);

  const currentStepId = steps[currentStep]?.id;

  // The steps array can shrink (e.g. meeting step removed after deselecting
  // meetings on the way back) — keep the index in range.
  useEffect(() => {
    if (currentStep > steps.length - 1) {
      setCurrentStep(steps.length - 1);
    }
  }, [currentStep, steps.length, setCurrentStep]);

  useEffect(() => {
    if (isUsingNativeShortcut && !supportsPushToTalk) {
      setActivationMode("tap");
    }
  }, [isUsingNativeShortcut, supportsPushToTalk, setActivationMode]);

  // Update wizard UI when backend falls back to a different hotkey.
  // Only update local state — don't persist to localStorage so the app
  // retries the preferred key on next launch.
  useEffect(() => {
    const unsubscribe = window.electronAPI?.onHotkeyFallbackUsed?.((data: { fallback: string }) => {
      if (data?.fallback) {
        setHotkey(data.fallback);
      }
    });
    return () => unsubscribe?.();
  }, []);

  useEffect(() => {
    const modelToCheck = localTranscriptionProvider === "nvidia" ? parakeetModel : whisperModel;
    if (!useLocalWhisper || !modelToCheck) {
      setIsModelDownloaded(false);
      return;
    }

    const checkStatus = async () => {
      try {
        const result =
          localTranscriptionProvider === "nvidia"
            ? await window.electronAPI?.checkParakeetModelStatus(modelToCheck)
            : await window.electronAPI?.checkModelStatus(modelToCheck);
        setIsModelDownloaded(result?.downloaded ?? false);
      } catch (error) {
        logger.error("Failed to check model status", { error }, "onboarding");
        setIsModelDownloaded(false);
      }
    };

    checkStatus();
  }, [useLocalWhisper, whisperModel, parakeetModel, localTranscriptionProvider]);

  /**
   * Try to register the dictation shortcut, and **never block first run on it**.
   *
   * This used to return false on failure and `saveSettings` returned early, so
   * `onboardingCompleted` was never written: a user whose shortcut could not be
   * registered could not enter the product at all. There is no skip, no back
   * and no "continue anyway" on this screen, so that is a dead end — over a
   * *dictation* shortcut, which is not one of the three surfaces and which this
   * flow no longer even asks about. `hotkeyManager.updateHotkey` returns
   * `success: false` on a slot conflict and on GNOME, Hyprland and KDE
   * registration failure, all of which CLAUDE.md documents as fragile.
   *
   * The failure is still reported — quietly, and after the user is inside,
   * where Settings can fix it. Losing a shortcut is an inconvenience; being
   * unable to reach a conversation recorder you have already granted the
   * microphone to is not.
   */
  const tryRegisterHotkey = useCallback(async () => {
    if (!window.electronAPI?.updateHotkey) return;
    try {
      const result = await window.electronAPI.updateHotkey(withExtraDictationHotkeys(hotkey));
      if (result && !result.success) {
        logger.info(
          "Dictation hotkey not registered during onboarding; continuing",
          { message: result.message },
          "onboarding"
        );
      }
    } catch (error) {
      logger.error("Failed to register onboarding hotkey", { error }, "onboarding");
    }
  }, [hotkey, withExtraDictationHotkeys]);

  const saveSettings = useCallback(async () => {
    // With dictation off (the macOS default) first run binds no dictation key.
    // Turning dictation on in Settings binds the saved key, or the platform
    // default when there is none.
    if (dictationEnabled) {
      await tryRegisterHotkey();
      setDictationKey(withExtraDictationHotkeys(hotkey));
    }
    saveAgentName(agentName);

    localStorage.setItem("onboardingCompleted", "true");

    // Fresh install: write the bundle-migration sentinel so the
    // PostMigrationOnboarding modal doesn't fire on next launch.
    // Migrating users skip onboarding entirely (their flag carries over
    // via productName-keyed userData), so they never reach this code.
    void window.electronAPI?.markBundleMigrated?.();

    // Cloud mode defaults to BYOK — there is no hosted cloud path.
    if (!useLocalWhisper) {
      updateTranscriptionSettings({ cloudTranscriptionMode: "byok" });
    }

    try {
      await window.electronAPI?.saveAllKeysToEnv?.();
    } catch (error) {
      logger.error("Failed to persist API keys", { error }, "onboarding");
    }

    return true;
  }, [
    dictationEnabled,
    hotkey,
    withExtraDictationHotkeys,
    agentName,
    setDictationKey,
    tryRegisterHotkey,
    useLocalWhisper,
    updateTranscriptionSettings,
  ]);

  // Focus moves to the only remaining action the moment permission lands, so
  // the keyboard is where the user needs it without hunting.
  const doneRef = useRef<HTMLButtonElement | null>(null);
  // The conversation shortcut, shown as keys so the first thing learned is how
  // to start one from anywhere.
  const conversationKey = useSettingsStore((state) => state.conversationKey);
  const shortcut = useMemo(
    () => formatHotkey(conversationKey, getCachedPlatform()),
    [conversationKey]
  );
  useEffect(() => {
    if (permissionsHook.micPermissionGranted) doneRef.current?.focus();
  }, [permissionsHook.micPermissionGranted]);

  const [isFinishing, setIsFinishing] = useState(false);
  const openSettingsOnCompleteRef = useRef(false);
  const [touring, setTouring] = useState(false);
  useEffect(() => {
    loadTour().catch(() => {});
  }, []);

  // Setup is saved before the tour opens, so the tour is never a step of
  // setup: Start, Skip or a quit in the middle of it all land in the app, and
  // it never shows again.
  const finishOnboarding = useCallback(
    async (openSettings = false) => {
      openSettingsOnCompleteRef.current = openSettings;
      setIsFinishing(true);
      try {
        const saved = await saveSettings();
        if (!saved) {
          return;
        }
        removeCurrentStep();
        setTouring(true);
      } finally {
        setIsFinishing(false);
      }
    },
    [saveSettings, removeCurrentStep]
  );

  const isLastStep = currentStep >= steps.length - 1;
  // A step's heading takes focus when the step comes, so a screen reader reads
  // the new screen from its top. The first screen keeps focus where it was.
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const shownStep = useRef(currentStep);
  useEffect(() => {
    if (shownStep.current === currentStep) return;
    shownStep.current = currentStep;
    stepHeadingRef.current?.focus();
  }, [currentStep]);

  // Continue, or Get started on the last step. Leaving the processing step
  // commits its choice and starts the downloads it named (the hooks above),
  // which "Your models" shows; Get started does not wait for them. With an
  // API key, a key pasted and not saved yet is checked and saved by this one
  // press; a key the provider refuses keeps the step, its reason under the
  // field. With no text in the field, a saved key goes on, and no key at all
  // keeps the button disabled (`canProceed`): never a press that does nothing.
  // Back from "Your models" stops nothing: only another choice, continued,
  // does (a feature on a key no longer authorizes its download).
  const goForward = async () => {
    if (currentStepId === "processing") {
      const field = keyField.current;
      if (processingChoice === "providers" && keyDraft.trim()) {
        if (field) {
          setCheckingKey(true);
          const saved = await field.commit();
          setCheckingKey(false);
          if (!saved) return;
        } else {
          // The field went away with its text (it clears the draft when it does).
          setKeyDraft("");
          if (!providerKeySaved) return;
        }
      }
      setProcessing(processingChoice);
      // With an API key but no OpenAI key, speech stays on this Mac as its
      // own route, so its model downloads too; Anthropic has no speech.
      const speechHere =
        processingChoice === "local" ||
        !selectUsableFeatureKey(useSettingsStore.getState(), "openai");
      if (processingChoice === "providers" && speechHere) {
        setFeatureProcessing("conversations", "local");
        setFeatureProcessing("dictation", "local");
      }
      // Before anything is awaited, so the render the choice causes already
      // finds it (the download hooks read it as they render).
      try {
        localStorage.setItem(SETUP_PROCESSING_DONE, "true");
      } catch {
        // Then the downloads start when setup is done, as before.
      }
      if (speechHere) {
        await prepareLocalSetup().catch((error) =>
          logger.warn("Could not reset the local setup declines", { error }, "onboarding")
        );
      }
    }
    if (isLastStep) await finishOnboarding();
    else setCurrentStep(currentStep + 1);
  };

  const renderStep = () => {
    switch (currentStepId) {
      case "permissions": {
        const granted = permissionsHook.micPermissionGranted;
        return (
          <div className="flex flex-col items-center text-center">
            <OatsMark className="size-12" shadow spinOnMount />
            <h1
              ref={stepHeadingRef}
              tabIndex={-1}
              className="mt-6 text-2xl font-semibold tracking-[-0.02em] text-foreground outline-none"
            >
              {t("onboarding.permissions.title")}
            </h1>
            <p className="mt-2 max-w-md text-sm leading-6 text-muted-foreground">
              {t("onboarding.permissions.microphoneDescription")}
            </p>

            {/* Granting used to unmount the focused button and replace it with
                static text while "Get started" silently became enabled, so a
                screen-reader user heard nothing. The grant is announced, and
                focus moves to the way forward (see the effect above). */}
            <p aria-live="polite" role="status" className="sr-only">
              {granted ? t("onboarding.permissions.microphoneGranted") : ""}
            </p>

            <div className="mt-8 w-full divide-y divide-border overflow-hidden rounded-xl border border-border bg-card text-left shadow-xs">
              <div className="flex items-center gap-3 px-4 py-3.5">
                <div
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-lg",
                    granted ? "bg-success/10 text-success" : "bg-muted text-muted-foreground"
                  )}
                >
                  {granted ? (
                    <Check aria-hidden="true" className="size-4" strokeWidth={2.5} />
                  ) : (
                    <Mic aria-hidden="true" className="size-4" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">
                    {t("onboarding.permissions.microphoneTitle")}
                  </p>
                  <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                    {t("onboarding.permissions.requiredForApp")}
                  </p>
                </div>
                {granted ? (
                  <span className="text-[13px] text-success">
                    {t("onboarding.welcome.allowed")}
                  </span>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void permissionsHook.requestMicPermission()}
                  >
                    {t("onboarding.welcome.allow")}
                  </Button>
                )}
              </div>
              {/* What Oats listens for. English unless somebody here speaks
                  another language; it saves as it changes, to the setting
                  Settings › Recording shows. */}
              <div className="flex items-center gap-3 px-4 py-3.5">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Languages aria-hidden="true" className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p id={languageTitleId} className="text-sm font-medium text-foreground">
                    {t("onboarding.language.title")}
                  </p>
                  <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                    {t("onboarding.language.description")}
                  </p>
                </div>
                <LanguageSelector
                  variant="control"
                  align="end"
                  aria-labelledby={languageTitleId}
                  className="w-36 shrink-0"
                  value={preferredLanguage}
                  onChange={(value) => updateTranscriptionSettings({ preferredLanguage: value })}
                />
              </div>
              {shortcut && (
                <div className="flex items-center gap-3 px-4 py-3.5">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <Keyboard aria-hidden="true" className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-foreground">
                      {t("onboarding.welcome.shortcutTitle")}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">
                      {t("onboarding.welcome.shortcutDescription")}
                    </p>
                  </div>
                  <Kbd>{shortcut}</Kbd>
                </div>
              )}
            </div>

            {/* Only once the system prompt cannot help any more. */}
            {permissionsHook.micPermissionError && (
              <div
                role="alert"
                className="mt-4 flex w-full items-start gap-3 rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-left"
              >
                <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
                <p className="min-w-0 flex-1 text-[13px] leading-5 text-foreground">
                  {permissionsHook.micPermissionError}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void permissionsHook.openMicPrivacySettings()}
                >
                  {t("onboarding.permissions.openSystemSettings")}
                </Button>
              </div>
            )}
          </div>
        );
      }

      case "models":
        return <ModelsStep ref={stepHeadingRef} />;

      case "processing":
        return (
          <ProcessingStep
            ref={stepHeadingRef}
            value={processingChoice}
            onChange={(mode) => {
              // The key field shows only under its option: its text goes with it.
              setProcessingChoice(mode);
              setKeyDraft("");
            }}
            downloads={localDownloads}
            keyField={keyField}
            keyDraft={keyDraft}
            onKeyDraft={setKeyDraft}
          />
        );

      default:
        return null;
    }
  };

  const canProceed = () => {
    switch (currentStepId) {
      case "usecase":
        return true; // Selection is optional — Next doubles as skip
      case "setup":
        // Setup - check if configuration is complete
        if (useLocalWhisper) {
          const modelToCheck =
            localTranscriptionProvider === "nvidia" ? parakeetModel : whisperModel;
          return modelToCheck !== "" && isModelDownloaded;
        } else {
          // For cloud mode, check if appropriate API key is set
          if (cloudTranscriptionProvider === "openai") {
            return openaiApiKey.trim().length > 0;
          } else if (cloudTranscriptionProvider === "groq") {
            return groqApiKey.trim().length > 0;
          } else if (cloudTranscriptionProvider === "xai") {
            return xaiApiKey.trim().length > 0;
          } else if (cloudTranscriptionProvider === "mistral") {
            return mistralApiKey.trim().length > 0;
          } else if (cloudTranscriptionProvider === "tinfoil") {
            return tinfoilApiKey.trim().length > 0;
          } else if (cloudTranscriptionProvider === "custom") {
            // Custom can work without API key for local endpoints
            return true;
          }
          return openaiApiKey.trim().length > 0; // Default to OpenAI
        }
      case "permissions":
        return areRequiredPermissionsMet(permissionsHook.micPermissionGranted);
      case "processing":
        // With an API key, the key comes first: OpenAI's or Anthropic's, saved
        // or pasted (Continue checks and saves it).
        return processingChoice === "local" || providerKeySaved || keyDraft.trim().length > 0;
      case "models":
        // The downloads go on in the background: nothing here to wait for.
        return true;
      default:
        return false;
    }
  };

  if (touring) {
    return (
      <React.Suspense fallback={null}>
        <OatsTour onDone={() => onComplete({ openSettings: openSettingsOnCompleteRef.current })} />
      </React.Suspense>
    );
  }

  return (
    // First run, in the same system as the workspace.
    //
    // This used to be a wizard chassis — title bar, step progress, a rounded
    // card, and a footer of pill buttons — around a flow that had one step. It
    // announced itself as a different product from the three surfaces behind
    // it, on the first screen anybody sees. Each step is one column, one
    // heading, and one way forward, with Back from the second step on.
    <div
      className="oats-surface flex h-screen flex-col bg-background antialiased"
      style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
    >
      <ConfirmDialog
        open={confirmDialog.open}
        onOpenChange={(open) => !open && hideConfirmDialog()}
        title={confirmDialog.title}
        description={confirmDialog.description}
        confirmText={confirmDialog.confirmText}
        cancelText={confirmDialog.cancelText}
        onConfirm={confirmDialog.onConfirm}
      />

      <AlertDialog
        open={alertDialog.open}
        onOpenChange={(open) => !open && hideAlertDialog()}
        title={alertDialog.title}
        description={alertDialog.description}
        onOk={() => {}}
      />

      {/* The window is frameless; this band moves it and holds the traffic
          lights, at the same height as the app's own. */}
      <div
        className="h-[52px] shrink-0"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      />

      <div className="flex min-h-0 flex-1 items-center overflow-y-auto px-8 pb-8">
        <div className="mx-auto flex w-full max-w-md flex-col items-stretch">
          {renderStep()}
          <div className="mt-8 flex gap-3">
            {currentStep > 0 && (
              <Button
                variant="ghost"
                size="lg"
                onClick={() => setCurrentStep(currentStep - 1)}
                disabled={isFinishing || checkingKey}
              >
                {t("onboarding.back")}
              </Button>
            )}
            <Button
              ref={doneRef}
              size="lg"
              className="flex-1"
              onClick={() => void goForward()}
              disabled={!canProceed() || isFinishing || checkingKey}
            >
              {isLastStep ? t("onboarding.welcome.getStarted") : t("onboarding.continue")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
