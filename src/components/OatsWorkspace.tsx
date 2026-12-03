import React, {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  CalendarDays,
  Captions,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Clock,
  Copy,
  Download,
  History,
  Info,
  List,
  MessageSquarePlus,
  MessagesSquare,
  Mic,
  MoreHorizontal,
  PanelLeft,
  Search,
  SearchX,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Users,
  Vault,
  WavesHorizontal,
  Waypoints,
  X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "./lib/utils";
import { Button } from "./ui/button";
import { Card, CardFooter, CardHeader, CardTitle } from "./ui/card";
import { Badge } from "./ui/badge";
import { Kbd } from "./ui/kbd";
import { Input } from "./ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import { ViewSwitch } from "./ui/view-switch";
import { ShortcutTooltip } from "./ui/shortcut-tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { ConfirmDialog } from "./ui/dialog";
import { useNotes, initializeNotes, setActiveNoteId } from "../stores/noteStore";
import { AppSidebar } from "./shell/AppSidebar";
import { useSettingsNavStore } from "../stores/settingsNavStore";
import { isSettingsPageId, SETTINGS_PAGES, shownSettingsPage } from "./settings/settingsPages";
import { SettingsPageHeader } from "./settings/SettingsKit";
import {
  useMeetingRecordingStore,
  startRecording,
  stopRecording,
  getConversationTopicSnapshot,
  cutRecordTopics,
  markMoment,
  applyConversationSpeakers,
  sittingLoudness,
} from "../stores/meetingRecordingStore";
import {
  useSettingsStore,
  type ConversationDetail,
  type ConversationFlowView,
} from "../stores/settingsStore";
import {
  selectIsCloudNoteFormattingMode,
  selectResolvedNoteFormatting,
} from "../stores/settingsStore";
import { useConversationEvents } from "../hooks/useConversationEvents";
import ConversationGraph from "./notes/ConversationGraph";
import TopicGraph from "./notes/TopicGraph";
import TopicLanes, { type LaneQuestion, type Lanes } from "./conversation/TopicLanes";
import { flowCaption, flowViewOptions } from "./conversation/flowText";
import { questionTopics, topicLanes } from "../helpers/topicLanes.mjs";
import GlobalConversations from "./global/GlobalConversations";
import {
  ConversationLibrary,
  CompareMenuItem,
  LibraryMenu,
  SavePassageButton,
} from "./library/ConversationLibrary";
import { useLibraryTools } from "./library/libraryContext";
import { LibraryFilteredResults, LibraryFilters } from "./library/LibraryBrowser";
import type { LibraryCriteria } from "../types/conversationLibrary";
import FieldBackdrop from "./field/FieldBackdrop";
import { useFieldColumn } from "./field/fieldColumns";
import LiveConversationFlow from "./conversation/LiveConversationFlow";
import LiveSignalRail from "./conversation/LiveSignalRail";
import { StateMark } from "./conversation/StateMark";
import ConversationContour from "./conversation/ConversationContour";
import ListeningRing from "./conversation/ListeningRing";
import ContourLegend from "./conversation/ContourLegend";
import ConversationDialogue from "./conversation/ConversationDialogue";
import RecordingCounters from "./conversation/RecordingCounters";
import { ExampleBadge, ExampleOffer } from "./conversation/ExampleConversation";
import { MoveToGroupMenu, NewGroupDialog, type GroupMove } from "./conversation/MoveToGroup";
import { ScrollFade, useScrollFade } from "./conversation/useScrollFade";
import { ConversationReview } from "./conversation/ConversationReview";
import { TalkTime } from "./conversation/TalkTime";
import { VoiceQuestions, type VoiceQuestion } from "./conversation/VoiceQuestions";
import { ShownSpeaker, TranscriptView } from "./conversation/Transcript";
import { contourLabel } from "./conversation/contourLabel";
import {
  FOCUS_AT_REST,
  focusApplies,
  focusStep,
  isSidebarKey,
  sidebarHidden,
} from "../helpers/recordingFocus.mjs";
import {
  findExcerpt,
  mergeRecall,
  recallText,
  withOlderMatches,
} from "../helpers/conversationRecall.mjs";
import { findMatches, foldText } from "../helpers/searchFold.mjs";
import { isSearching, openWhileRecording, shellNav } from "../helpers/shellNav.mjs";
import { formatSearchDuration, olderScanState, tallyMatches } from "../helpers/searchReceipt.mjs";
import { speakerText } from "../utils/speakerLabel";
import {
  openQuestionCount,
  questionMoments,
  questionOutcomes,
} from "../helpers/conversationReview.mjs";
import { readingExport } from "../helpers/obsidianNote.mjs";
import {
  momentSegment,
  parseMoments,
  removeMoment,
  setMomentNote,
} from "../helpers/conversationMoments.mjs";
import {
  conversationSpanMs,
  formatSpan,
  ledgerDate,
  ledgerDateLong,
  ledgerDayGroup,
  ledgerTime,
} from "../helpers/ledgerDate.mjs";
import { checkpointRisk, transcriptionStalled } from "../helpers/recordingHealth.mjs";
import TranscriptLagBadge from "./conversation/TranscriptLagBadge";
import { speakerKey, talkTime } from "../helpers/talkTime.mjs";
import { voiceQuestions } from "../helpers/voiceQuestions.mjs";
import { findResumableConversation } from "../helpers/conversationResume.mjs";
import { parseDbTimestamp } from "../helpers/dbTime.mjs";
import { NO_EVENTS, useContourStrip, useStoredContour } from "./conversation/useContour";
import { useLiveContour } from "./conversation/useLiveContour";
import { useDetailChange } from "./conversation/useDetailChange";
import CleanQuestionList from "./conversation/CleanQuestionList";
import { MarkdownRenderer } from "./ui/MarkdownRenderer";
import MeetingRecordingMount from "./MeetingRecordingMount";
import BackgroundActionToastListener from "./notes/BackgroundActionToastListener";
import SpeechUpgradeNotice from "./SpeechUpgradeNotice";
import WritingModelNotice from "./WritingModelNotice";
import PostMigrationOnboarding from "./PostMigrationOnboarding";
import { useAppBootstrap } from "../hooks/useAppBootstrap";
import { useConversationPreflight } from "../hooks/useConversationPreflight";
import { preflightSettingsPage } from "../utils/preflight";
import { getCachedPlatform } from "../utils/platform";
import { ariaKeyShortcuts, formatHotkey } from "../utils/hotkeyLabel";
import { initializeActions } from "../stores/actionStore";
import {
  runBackgroundAction,
  useActionProcessingStore,
  type BackgroundActionOutcome,
} from "../stores/actionProcessingStore";
import { nameFinalTopics, topicNamingGeneration } from "../stores/topicNamingRunner";
import { useSummaryReadinessState } from "../hooks/useSummaryReadiness";
import { isRegenerableNoteTitle } from "../helpers/regenerableNoteTitle";
import {
  holdForFinish,
  oweSummary,
  runSummary,
  summaryFingerprint,
  useStandingSummaryFailure,
  useSummaryQueue,
  useSummaryQueueMarks,
  useWritingRouteKey,
  writingRouteKey,
} from "../stores/summaryQueueStore";
import { writingModelReady } from "../stores/conversationGroupSortStore";
import { localModelName, useModelDownloadPercent } from "../stores/modelDownloadStore";
import {
  needsSummary,
  recordSummaryState,
  routeStaysHome,
  summaryContentHash,
} from "../helpers/summaryQueue.mjs";
import { serializeTranscriptSegments } from "../utils/transcriptSpeakerState";
import { matchTarget } from "../utils/conversationSearch";
import { consumePendingNote, parkPendingNote } from "../utils/pendingNote";
import { useSpeechUpgrade } from "../hooks/useSpeechUpgrade";
import { useWritingModelDownload } from "../hooks/useWritingModel";
import type { TranscriptSegment } from "../stores/meetingRecordingStore";
import type {
  ConversationEvent,
  ConversationTopicNode,
  ConversationTopicSnapshot,
  QuestionOutcome,
} from "../types/conversationEvents";
import type { NoteItem } from "../types/electron";
import type { TFunction } from "i18next";

// Advanced Settings is the inherited OpenWhispr settings application: every
// provider, every model picker, every diagnostic. It is behind a deliberate,
// non-default path (DESIGN.md §13), and a static import pulled all of it — and
// everything it imports — into the chunk that has to render before the first
// conversation. Splitting it means the Oats path never pays for a room it does
// not walk into.
const AdvancedSettings = React.lazy(() => import("./SettingsPage"));

// Advanced is the inherited settings page, which draws one section at a time and
// used to rely on a sidebar this app deleted. Mounted with no section it showed
// "General" and nothing else, so everything behind it — the speech model, the
// shortcuts, the question cards, the summary model — was unreachable, including
// the screens other messages point people to.

type Surface = "conversation" | "intelligence" | "settings";
// The title over each surface comes from helpers/shellNav.mjs, with Search's.
type DetailTab = "summary" | "transcript" | "connections";

// Three destinations, named. No icons — see the nav comment in OatsWorkspace.

// Rendering order for the stacked, always-mounted surfaces. Declared once rather
// than branched at the call site so the three panes are unambiguously siblings
// with stable keys — a conditional would let React reconcile one surface's
// subtree onto another's and carry state across.
const SURFACES: { id: Surface; render: () => React.ReactNode }[] = [
  { id: "conversation", render: () => <ConversationSurface /> },
  { id: "intelligence", render: () => <IntelligenceSurface /> },
  { id: "settings", render: () => <SettingsSurface /> },
];

// The summary is markdown. A two-line preview is no place for "## Threads" or
// stray asterisks, so the syntax is stripped rather than rendered — the list is
// scanning, not reading.
//
// A heading goes whole, not just its hashes. Stripping only the marker left the
// heading's words in the run of prose — "only one of them closed. Threads
// Enterprise pricing is…" — a sentence nobody wrote.
function plainPreview(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s.*$/gm, " ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/[*_`>]/g, "")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A stored transcript as readable text.
 *
 * The speaker labels take a `t` because they are user-facing copy, and they
 * reach further than the screen: this feeds the reading view, the list preview
 * and `copy`. Hard-coded, they put English into every transcript and every
 * export in all ten locales. The saved `.txt` is written in the main process by
 * `helpers/transcriptFormatter.js`, which labels speakers by the same rule.
 */
function transcriptText(raw: string | null, t: TFunction): string {
  if (!raw) return "";
  try {
    const segments = JSON.parse(raw);
    if (Array.isArray(segments)) {
      return segments
        .map((s) => {
          const label = speakerText(s, t);
          return label ? `${label}: ${s.text}` : s.text;
        })
        .join("\n\n");
    }
  } catch {}
  return raw;
}

// Resolved by the Finish effect once the final transcript write has landed, or
// once there turned out to be nothing to write. Quitting during a conversation
// waits on exactly this (conversationGuards.js), rather than on capture
// stopping, which happens well before the transcript is safe.
let finishSavedWaiters: Array<() => void> = [];

function whenFinishSaved(): Promise<void> {
  return new Promise((resolve) => finishSavedWaiters.push(resolve));
}

function finishSaved(): void {
  const waiters = finishSavedWaiters;
  finishSavedWaiters = [];
  for (const resolve of waiters) resolve();
}

function parseSegments(raw: string | null): TranscriptSegment[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Transcripts saved before ids were kept get stable positional ones, so a
    // list of turns has keys and a resumed conversation saves them from then
    // on. Questions asked in those recordings point at ids that were never
    // saved, and stay unlinked — nothing can recover those.
    return (parsed as TranscriptSegment[]).map((segment, index) =>
      segment && segment.id != null ? segment : { ...segment, id: `legacy-${index}` }
    );
  } catch {
    return [];
  }
}

/**
 * Write a conversation's title, summary and threads.
 *
 * Finish runs this once, automatically. So does the record, when somebody
 * opens a conversation that has none, and the summary queue, for one that
 * finished before its writing model was ready or whose summary a quit cut off
 * (stores/summaryQueueStore.ts). It resolves once the summary is saved or has
 * failed twice; nobody has to wait for it.
 */
async function summarizeConversation(
  noteId: number,
  transcript: string,
  t: TFunction,
  { allowTitleGeneration, route }: { allowTitleGeneration: boolean; route: string }
): Promise<BackgroundActionOutcome> {
  return runSummary(
    noteId,
    async () => {
      const action = (await initializeActions()).find((item) => item.is_builtin);
      if (!action) return "refused";
      // The title now: renamed while the summary is written, it keeps the new name.
      const note = await Promise.resolve(window.electronAPI?.getNote?.(noteId)).catch(() => null);
      if (route !== writingRouteKey()) return "cancelled";
      const settings = useSettingsStore.getState();
      const config = selectResolvedNoteFormatting(settings);
      const formatted = transcriptText(transcript, t);
      return runBackgroundAction(
        noteId,
        `## Conversation Transcript\n${formatted}`,
        summaryContentHash(transcript),
        action,
        {
          isCloudMode: selectIsCloudNoteFormattingMode(settings),
          modelId: config.model,
          isMeetingNote: true,
          allowTitleGeneration,
          titleAtStart: note ? (note.title ?? "") : undefined,
        },
        {
          noModel: t("oats.errors.noModel"),
          noEndpoint: t("oats.errors.noEndpoint"),
          noKey: t("oats.preflight.no-writing-key"),
          actionFailed: t("oats.errors.actionFailed"),
          noSummary: t("oats.errors.noSummary"),
          tooLong: t("oats.intelligence.summaryTooLong"),
          outputLimit: t("oats.intelligence.summaryOutputLimit"),
        }
      );
    },
    summaryFingerprint(transcript)
  );
}

/**
 * The same, for a conversation that is not being finished: the record opening
 * it, the queue, "Summarize again". A title somebody wrote is theirs; only a
 * placeholder is replaced.
 */
function summarizeLater(
  note: NoteItem,
  t: TFunction,
  route = writingRouteKey()
): Promise<BackgroundActionOutcome> {
  return summarizeConversation(note.id, note.transcript ?? "", t, {
    allowTitleGeneration: isRegenerableNoteTitle(note.title, [t("oats.untitled")]),
    route,
  });
}

/**
 * How many questions a conversation left open, from its stored events, or null
 * when they cannot be read. Never throws: the transcript's own write must not
 * fail on it.
 */
async function countOpenQuestions(noteId: number): Promise<number | null> {
  try {
    const events = await window.electronAPI?.listConversationEvents?.(noteId);
    return Array.isArray(events) ? openQuestionCount(events) : null;
  } catch {
    return null;
  }
}

// Same forgiving fingerprint comparison the lifetime graph uses; kept local here
// rather than imported so this stays a pure view concern.
const CARRY_OVER_THRESHOLD = 0.3;

function topicOverlap(a: string[] = [], b: string[] = []): number {
  const left = new Set(a.slice(0, 5));
  const right = new Set(b.slice(0, 5));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

// The most recent conversation, at the foot of the idle Conversation surface:
// its name, when it was, and its contour. One row, no chrome, and it opens the
// conversation in Intelligence.
//
// It is not a list. A list here would be the Intelligence surface drawn twice,
// and the whole architecture rests on there being exactly three surfaces.
function RecentRow({ note }: { note: NoteItem }) {
  const { t, i18n } = useTranslation();
  const preview = note.enhanced_content
    ? plainPreview(note.enhanced_content)
    : transcriptText(note.transcript ?? null, t);
  return (
    <li>
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent("oats-open-note", { detail: note.id }))}
        className={cn(
          "flex w-full flex-col gap-1 px-5 py-3.5 text-left transition-colors hover:bg-muted/60",
          "outline-none focus-visible:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50"
        )}
      >
        <span className="flex items-baseline gap-4">
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-sm font-medium">{note.title || t("oats.untitled")}</span>
            <ExampleBadge note={note} />
            <OpenQuestions count={note.open_questions} />
          </span>
          <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">
            {ledgerDate(note.created_at, { locale: i18n.language })}
          </span>
        </span>
        <span className="flex items-center gap-6">
          <span className="line-clamp-1 min-w-0 flex-1 text-[13px] text-muted-foreground">
            {preview}
          </span>
          {/* Its shape beside its length: the strip the Intelligence list
              draws, so a conversation looks the same in both places. */}
          <NoteContourStrip note={note} />
        </span>
      </button>
    </li>
  );
}

/** The few most recent conversations, one press from Home. */
function RecentConversations() {
  const { t } = useTranslation();
  const notes = useNotes();
  const recent = useMemo(
    () => notes.filter((note) => note.note_type === "meeting").slice(0, 5),
    [notes]
  );
  if (!recent.length) return null;
  return (
    <section aria-labelledby="oats-recent-heading">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="oats-recent-heading" className="text-sm font-semibold">
          {t("oats.conversation.recentHeading")}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => window.dispatchEvent(new Event("oats-show-conversations"))}
        >
          {t("oats.conversation.viewAll")}
        </Button>
      </div>
      <Card className="gap-0 overflow-hidden">
        <ul className="divide-y divide-border">
          {recent.map((note) => (
            <RecentRow key={note.id} note={note} />
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** mm:ss, or h:mm:ss once a conversation has run past the hour. */
function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const seconds = String(total % 60).padStart(2, "0");
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  if (hours) return `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`;
  return `${minutes}:${seconds}`;
}

/**
 * How long this sitting has run.
 *
 * The origin comes from the store (`recordingStartedAt`, stamped when record is
 * pressed), so the clock and the contour cannot disagree about what "this
 * conversation" is — and so neither restarts if this surface ever remounts.
 * They did disagree: continuing a recent conversation seeds up to half an hour
 * of older segments into the store, and a contour that took its origin from the
 * transcript drew an hour-wide window, two thirds of it dead air, beside a
 * clock reading 1:30.
 *
 * Ticks once a second, and only while a conversation is running.
 */
function useElapsed(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, now - startedAt);
}

function ConversationSurface() {
  const recording = useMeetingRecordingStore((s) => s.isRecording);
  // Where the field mode backdrop keeps clear of (field/fieldColumns.ts).
  const homeColumn = useFieldColumn("home");
  const recordingColumn = useFieldColumn("recording");
  // Still true for a moment after Finish, while the last words since the final
  // pause are transcribed. The save below waits for them.
  const transcribing = useMeetingRecordingStore((s) => s.isTranscribing);
  const recordingNoteId = useMeetingRecordingStore((s) => s.recordingNoteId);
  const transcript = useMeetingRecordingStore((s) => s.transcript);
  const { t } = useTranslation();
  const notes = useNotes();
  const [starting, setStarting] = useState(false);
  // A conversation that resumes a recent one usually *is* the same conversation —
  // a coffee refill, a person joining, a laptop dying. Oats resumes it silently
  // and names it here, rather than blocking on a question whose answer is
  // almost always yes and whose asking costs the opening sentences.
  const [continuingFrom, setContinuingFrom] = useState<string | null>(null);
  const [nothingHeard, setNothingHeard] = useState(false);
  const startingRef = useRef(false);
  // Shown on the idle screen so the window teaches the shortcut that replaces it.
  const conversationKey = useSettingsStore((state) => state.conversationKey);
  const shortcut = useMemo(
    () => formatHotkey(conversationKey, getCachedPlatform()),
    [conversationKey]
  );
  const shortcutAria = useMemo(
    () => ariaKeyShortcuts(conversationKey, getCachedPlatform()),
    [conversationKey]
  );
  const micSilentSince = useMeetingRecordingStore((s) => s.micSilentSince);
  const checkpointFailedSince = useMeetingRecordingStore((s) => s.checkpointFailedSince);
  const checkpointedSegments = useMeetingRecordingStore((s) => s.checkpointedSegments);
  const lastCheckpointAt = useMeetingRecordingStore((s) => s.lastCheckpointAt);
  const segmentCount = useMeetingRecordingStore((s) => s.segments.length);
  const lastSoundAt = useMeetingRecordingStore((s) => s.lastSoundAt);
  const lastSegmentAt = useMeetingRecordingStore((s) => s.lastSegmentAt);
  const sessionStartedAt = useMeetingRecordingStore((s) => s.recordingStartedAt);
  const elapsed = useElapsed(sessionStartedAt);
  // Which composition to draw. The details are the default, and Hide details
  // goes to the plain view (`clean`); see `helpers/conversationDetail.mjs`.
  const detail = useSettingsStore((s) => s.conversationDetail);
  const setDetail = useSettingsStore((s) => s.setConversationDetail);
  // The person's choice, which the toggle shows at once.
  const expanded = detail === "detailed";
  // Expand details and Hide details are one movement, so the composition being
  // left stays drawn until its parts have closed or faded (useDetailChange.ts).
  const change = useDetailChange(expanded);
  // Drawn, not chosen: the details stay drawn while they close.
  const detailed = change.drawDetails;
  const contour = useLiveContour(sessionStartedAt, detailed);
  // Questions is the first tab and the one the details open on. Expanding
  // again keeps the tab the person had.
  const [detailTab, setDetailTab] = useState<"transcript" | "questions">("questions");
  const detailsId = useId();
  // Keep the previous composition available for design comparisons, not as
  // another permanent choice in the product.
  const classicRecordingControls =
    import.meta.env.VITE_OATS_RECORDING_CONTROLS === "classic" ||
    (import.meta.env.DEV &&
      new URLSearchParams(window.location.search).get("recordingControls") === "classic");
  const showQuestions = detailed && (classicRecordingControls || detailTab === "questions");

  // Which question annotation is being read, so its mark on the trace can rise.
  // Re-evaluated on the same tick the elapsed clock already ticks on, so a
  // failing write becomes visible within a second of crossing the grace period
  // rather than at the next utterance — which, if transcription is what broke,
  // may never come.
  // Deliberately not memoised: it must be recomputed on the clock's own tick, so
  // a failing write becomes visible within a second of crossing the grace period
  // rather than at the next utterance — which, if transcription is what broke,
  // may never come. A `useMemo` keyed on `elapsed` says the same thing while
  // pretending `elapsed` is an input, and lint is right to call that out.
  // The failure the dead-microphone warning cannot see: level healthy, backend
  // producing nothing. Same tick, same reason.
  const stalled = transcriptionStalled({
    lastSoundAt,
    lastSegmentAt,
    startedAt: sessionStartedAt,
    micSilent: micSilentSince !== null,
    now: Date.now(),
  });

  const atRisk = checkpointRisk({
    failingSince: checkpointFailedSince,
    unsavedTurns: Math.max(0, segmentCount - checkpointedSegments),
    lastSavedAt: lastCheckpointAt,
    now: Date.now(),
  });

  const [focusedGroup, setFocusedGroup] = useState<string | null>(null);
  // The fade says "more below", so it must be measured rather than remembered.
  //
  // It used to be an `atEnd` flag starting `false` and updated only by
  // `onScroll` — so a band that never scrolls never fired the event and the
  // fade stayed on forever. Measured with a single question card: band
  // `clientHeight 68 === scrollHeight 68`, the card's outcome line at **1.58:1**
  // against paper and its Search control's focus ring at 1.00:1 along the
  // bottom. The ordinary one-question case, permanently half-erased.
  const bandRef = useRef<HTMLDivElement | null>(null);
  const cardCount = useMeetingRecordingStore((s) => s.questionCards.length);
  const { faded: bandFaded, measure: measureBand } = useScrollFade(bandRef, cardCount);
  const wasRecording = useRef(false);
  // Announced once when a recording ends, then cleared, so an idle screen the
  // user merely navigated to says nothing.
  const [justStopped, setJustStopped] = useState(false);
  useEffect(() => {
    if (recording) {
      setJustStopped(false);
      return undefined;
    }
    if (!wasRecording.current) return undefined;
    setJustStopped(true);
    const timer = window.setTimeout(() => setJustStopped(false), 8000);
    return () => window.clearTimeout(timer);
  }, [recording]);
  // Checked before the first word rather than discovered after the last one.
  const preflight = useConversationPreflight();

  useEffect(() => {
    if (!wasRecording.current || recording || transcribing) {
      wasRecording.current = recording || transcribing;
      return;
    }
    wasRecording.current = false;
    const state = useMeetingRecordingStore.getState();
    const finalTranscript = state.segments.length
      ? serializeTranscriptSegments(state.segments)
      : state.transcript || transcript;
    if (!recordingNoteId) {
      finishSaved();
      return;
    }
    // A conversation that captured nothing is not a conversation. Leaving an
    // empty note behind means the Intelligence list slowly fills with blanks the
    // user has to clean up, and it hides the actual problem: the mic heard
    // nothing. Say so, and delete the note.
    if (!finalTranscript.trim()) {
      setNothingHeard(true);
      void window.electronAPI?.deleteNote?.(recordingNoteId);
      finishSaved();
      return;
    }
    setNothingHeard(false);
    // Snapshot the topics before anything else awaits: the tracker is live
    // renderer state, and the graph in Intelligence reads only what is persisted.
    const topics = getConversationTopicSnapshot();
    const naming = topicNamingGeneration();
    const moments = state.moments;
    // How loud each second was, so the finished contour keeps the shape the
    // live line had. Taken now, with the topics, before anything awaits.
    const loudness = sittingLoudness();
    // From here the conversation is owed a summary, written down before
    // anything can stop it: a writing model that is not ready yet, or a quit,
    // leaves it to the summary queue instead of losing it.
    const finishWritingRoute = writingRouteKey();
    const releaseFinish = holdForFinish(recordingNoteId);
    void (async () => {
      try {
        // Stop waits for local verdict writes for questions that got a reply.
        // A question with no reply is still open.
        const openQuestions = await countOpenQuestions(recordingNoteId);
        await window.electronAPI?.updateNote(recordingNoteId, {
          ...(openQuestions === null ? {} : { open_questions: openQuestions }),
          transcript: finalTranscript,
          ...(topics ? { conversation_topics: JSON.stringify(topics) } : {}),
          // Written on every press already; once more here so a press whose
          // write was refused still lands with the transcript it belongs to.
          ...(moments.length ? { conversation_marks: JSON.stringify(moments) } : {}),
          ...(loudness ? { conversation_loudness: loudness } : {}),
        });
      } finally {
        finishSaved();
      }
      // The record keeps the tracker's final cuts, saved above. Only the
      // rollback in meetingRecordingStore.ts can replace them.
      const cut = await cutRecordTopics(recordingNoteId, state.segments, naming);
      // The writing model's last names for the topics, for the record. With a
      // model on this computer they go before the summary, which would
      // otherwise hold them behind it (topicNamingRunner.ts).
      await nameFinalTopics(recordingNoteId, cut ?? topics, state.segments, naming);
      // With no writing model ready (none chosen yet, or the one on this Mac
      // still downloading), the queue writes it as soon as one is.
      if (await writingModelReady()) {
        await summarizeConversation(recordingNoteId, finalTranscript, t, {
          allowTitleGeneration: true,
          route: finishWritingRoute,
        });
      }
    })().finally(releaseFinish);
    // `t` is a dependency only because the failure messages are translated. A
    // language change re-runs this, but the `wasRecording` guard above makes that
    // an immediate no-op rather than a second intelligence run.
  }, [recording, transcribing, recordingNoteId, transcript, t]);

  const startFresh = async () => {
    setStarting(true);
    startingRef.current = true;
    setContinuingFrom(null);
    setNothingHeard(false);
    try {
      const result = await window.electronAPI?.saveNote(t("oats.untitled"), "", "meeting");
      if (!result?.success || !result.note) return;
      setActiveNoteId(result.note.id);
      await startRecording({
        noteId: result.note.id,
        noteTitle: result.note.title,
        folderId: null,
        mode: "in_room",
      });
    } finally {
      setStarting(false);
      startingRef.current = false;
    }
  };

  // Appends to the previous conversation: the same note keeps recording, so the
  // transcript, the topics, and the summary stay one thing.
  const resume = async (note: NoteItem) => {
    setStarting(true);
    startingRef.current = true;
    setNothingHeard(false);
    try {
      setActiveNoteId(note.id);
      await startRecording({
        noteId: note.id,
        noteTitle: note.title,
        folderId: note.folder_id ?? null,
        mode: "in_room",
        seedSegments: parseSegments(note.transcript),
        seedMoments: note.conversation_marks,
        seedLoudness: note.conversation_loudness ?? null,
      });
    } finally {
      setStarting(false);
      startingRef.current = false;
    }
  };

  // Recording starts on the first press, always. Asking "is this the same
  // conversation?" before capturing costs the opening sentences — which are
  // the ones worth catching — so a recent conversation is resumed silently and
  // the interface simply says that it did. A merged note can be split later; a
  // lost opening cannot be recovered.
  const begin = async () => {
    // Re-checked on the press, not just on mount: a microphone can be plugged in
    // while this window sits open, and a stale "no microphone" that refuses to
    // record would be worse than the problem it reports.
    const problem = await preflight.check();
    if (problem === "no-microphone") return;
    const recent = findResumableConversation(notes);
    if (recent) {
      setContinuingFrom(recent.title || t("oats.untitled"));
      await resume(recent);
      return;
    }
    setContinuingFrom(null);
    await startFresh();
  };

  // `begin` closes over the notes list, so it is held in a ref: the IPC
  // subscription below stays mounted for the life of the surface while still
  // running the current implementation on each press.
  const beginRef = useRef(begin);
  beginRef.current = begin;

  // Marking the moment. One press, nothing to type while somebody is talking;
  // a note can be added afterwards in the record. `markedAt` drives the brief
  // "Marked" on the control and the announcement — the caret on the trace is
  // the lasting answer.
  const [markedAt, setMarkedAt] = useState<number | null>(null);
  const mark = useCallback(async () => {
    const moment = await markMoment();
    if (moment) setMarkedAt(moment.at);
  }, []);
  useEffect(() => {
    if (markedAt === null) return undefined;
    const timer = window.setTimeout(() => setMarkedAt(null), 1600);
    return () => window.clearTimeout(timer);
  }, [markedAt]);
  // And from the floating oat's clock, which is all there is on screen when a
  // conversation is recorded with this window hidden.
  useEffect(() => {
    const cleanup = window.electronAPI?.onMarkMoment?.(() => void mark());
    return () => cleanup?.();
  }, [mark]);
  // `M`, while a conversation is running and nothing is being typed into.
  useEffect(() => {
    if (!recording) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "m" && event.key !== "M") return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      void mark();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [recording, mark]);

  // Quitting during a conversation lands here. Main holds the quit until this
  // answers, so it answers only once the transcript is written: capture is
  // released, main transcribes what it still holds, and the Finish effect saves.
  useEffect(() => {
    const cleanup = window.electronAPI?.onFinishConversationForQuit?.(() => {
      void (async () => {
        try {
          const { isRecording, isTranscribing } = useMeetingRecordingStore.getState();
          if (isRecording || isTranscribing) {
            const saved = whenFinishSaved();
            if (isRecording) await stopRecording();
            await saved;
          }
        } finally {
          window.electronAPI?.reportConversationFinishedForQuit?.();
        }
      })();
    });
    return () => cleanup?.();
  }, []);

  // The global hotkey lands here. The window may be hidden, unfocused, or on
  // another workspace; nothing about this path surfaces it.
  useEffect(() => {
    const cleanup = window.electronAPI?.onToggleConversation?.(() => {
      if (useMeetingRecordingStore.getState().isRecording) {
        void stopRecording();
      } else if (!startingRef.current) {
        void beginRef.current();
      }
    });
    return () => cleanup?.();
  }, []);

  // One alert line for anything worth saying before or around a recording,
  // with the press that fixes it when there is one.
  const notice = (tone: "warning" | "danger", text: string, action?: React.ReactNode) => (
    <div
      role="note"
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-[13px] leading-5",
        tone === "danger"
          ? "border-destructive/30 bg-destructive/5 text-foreground"
          : "border-warning/30 bg-warning/5 text-foreground"
      )}
    >
      <AlertTriangle
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          tone === "danger" ? "text-destructive" : "text-warning"
        )}
      />
      <span className={cn(action && "min-w-0 flex-1")}>{text}</span>
      {action}
    </div>
  );
  // The Settings page that fixes the line under Record, one press away rather
  // than two (Settings, then the page).
  const fixPage = preflightSettingsPage(preflight.problem);

  return (
    <>
      <section
        className={cn(
          "oats-surface flex min-h-0 flex-1 flex-col",
          recording && !detailed ? "overflow-clip" : "overflow-y-auto"
        )}
      >
        {recording ? (
          // Capped in index.css, where the frame widens it (focus on record).
          <div
            ref={recordingColumn}
            className="oats-record-column mx-auto flex min-h-0 w-full flex-1 flex-col gap-3 px-8 py-6"
            onTransitionEnd={change.onMotionEnd}
            onAnimationEnd={change.onMotionEnd}
          >
            {/* Announcements: a mark on its own, and the recording's health. */}
            <p aria-live="polite" className="sr-only">
              {markedAt !== null && sessionStartedAt !== null
                ? t("oats.conversation.markAnnounced", {
                    time: clock(markedAt - sessionStartedAt),
                  })
                : ""}
            </p>
            <p aria-live="polite" role="status" className="sr-only">
              {atRisk.atRisk
                ? t("oats.conversation.notSaving", { count: atRisk.unsavedTurns })
                : stalled.stalled
                  ? t("oats.conversation.notTranscribing")
                  : micSilentSince !== null
                    ? t("oats.conversation.micSilent")
                    : t("oats.conversation.statusRecording")}
            </p>

            <Card className="shrink-0 gap-0 overflow-hidden">
              {/* Two lines: the clock's, then the counters'. The `after:` box is the
                  break between them, so the counters line can hold the lag badge
                  too when the clock's line has no room for it (a narrow window in
                  a long language): it moves down rather than pushing Stop off. */}
              <div className="@container flex flex-wrap items-center gap-x-3 gap-y-px px-5 py-4 after:order-1 after:basis-full after:content-['']">
                <span aria-hidden="true" className="relative flex size-2.5">
                  <ListeningRing />
                  <span className="relative inline-flex size-2.5 rounded-full bg-recording" />
                </span>
                {/* The clock is the heading: the one thing on this screen that is
                    unambiguously true, and what a person glances at. */}
                <h1 className="text-2xl font-semibold tabular-nums tracking-[-0.02em]">
                  <span className="sr-only">{t("oats.conversation.listening")} </span>
                  {clock(elapsed)}
                </h1>
                {/* Under the clock, on the second line, indented to the clock's
                    edge: the dot's 10 px and the 12 px gap. Read straight after
                    the clock. */}
                <RecordingCounters
                  className="order-2 pl-5.5"
                  onQuestions={
                    classicRecordingControls
                      ? undefined
                      : () => {
                          setDetailTab("questions");
                          setDetail("detailed");
                        }
                  }
                />
                <Badge variant="recording" className="text-foreground">
                  {t("oats.conversation.recordingBadge")}
                </Badge>
                {/* How far behind the text is, once it trails by more than 2 s.
                    Not beside the "not transcribing" warning, which says it. */}
                <TranscriptLagBadge
                  hidden={stalled.stalled}
                  className="@max-[40rem]:order-3 @max-[40rem]:-my-px"
                />
                <div className="ml-auto flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void mark()}
                    aria-label={t("oats.conversation.markLabel")}
                    aria-keyshortcuts="M"
                    title={`${t("oats.conversation.markLabel")} (M)`}
                  >
                    <Bookmark className={cn(markedAt !== null && "fill-current")} />
                    {markedAt !== null
                      ? t("oats.conversation.marked")
                      : t("oats.conversation.mark")}
                    <Kbd className="ml-0.5 text-foreground">M</Kbd>
                  </Button>
                  {/* Stop wears its key, as Mark does: the one shortcut that ends
                      the conversation from any app. */}
                  <Button
                    variant="destructive"
                    size="sm"
                    className="hover:bg-destructive hover:brightness-95 dark:text-background"
                    onClick={() => void stopRecording()}
                    aria-label={t("oats.conversation.finish")}
                    aria-keyshortcuts={shortcutAria || undefined}
                  >
                    <Square className="size-3.5 fill-current" />
                    {t("oats.conversation.stop")}
                    {shortcut && (
                      <Kbd className="ml-0.5 border-current/30 bg-transparent text-current">
                        {shortcut}
                      </Kbd>
                    )}
                  </Button>
                </div>
              </div>

              {/* Resumed without asking — asking would cost the opening words —
                  so it says so, and offers the way out. */}
              {continuingFrom && (
                <div className="flex items-center gap-2 border-t border-border px-5 py-2.5 text-[13px] text-muted-foreground">
                  <History aria-hidden="true" className="size-4 shrink-0" />
                  <span className="min-w-0 truncate">
                    {t("oats.conversation.continuing", { title: continuingFrom })}
                  </span>
                  <Button
                    variant="link"
                    size="sm"
                    className="ml-auto text-[13px]"
                    onClick={() => {
                      void (async () => {
                        await stopRecording();
                        await startFresh();
                      })();
                    }}
                  >
                    {t("oats.conversation.notAContinuation")}
                  </Button>
                </div>
              )}

              {/* Opens and closes with the details, in height and opacity
                  (index.css, `.oats-detail-reveal`), under a top line that
                  does not move. */}
              {contour && (
                <div
                  data-detail-part=""
                  data-arriving={change.changing ? "" : undefined}
                  data-state={expanded ? "open" : "closed"}
                  className="oats-detail-reveal min-h-0 shrink-0 overflow-clip"
                >
                  <div className="border-t border-border px-5 pb-3 pt-4">
                    <ConversationContour
                      contour={contour}
                      height="clamp(44px, 10vh, 84px)"
                      focusedGroup={focusedGroup}
                      label={contourLabel(contour, t)}
                    />
                  </div>
                </div>
              )}

              {/* What the recording view shows changes the whole surface, so it is
                  one of the few choices drawn with character (DESIGN.md §2). */}
              <div className="flex items-center justify-end border-t border-border px-3 py-1.5">
                {classicRecordingControls ? (
                  <ViewSwitch<ConversationDetail>
                    className="h-8"
                    aria-label={t("oats.conversation.view.label")}
                    value={detail}
                    onValueChange={setDetail}
                    options={[
                      {
                        value: "clean",
                        label: t("oats.conversation.view.calm"),
                        icon: WavesHorizontal,
                      },
                      {
                        value: "detailed",
                        label: t("oats.conversation.view.words"),
                        icon: Captions,
                      },
                    ]}
                  />
                ) : (
                  // A disclosure, so a chevron: down opens the details, up
                  // closes them. Expanding keeps the tab the person had.
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8"
                    aria-expanded={expanded}
                    onClick={() => setDetail(expanded ? "clean" : "detailed")}
                  >
                    {expanded ? (
                      <ChevronUp aria-hidden="true" />
                    ) : (
                      <ChevronDown aria-hidden="true" />
                    )}
                    {t(expanded ? "oats.library.hideDetails" : "oats.library.expandDetails")}
                  </Button>
                )}
              </div>
            </Card>

            {micSilentSince !== null && notice("danger", t("oats.conversation.micSilent"))}
            {atRisk.atRisk &&
              notice("danger", t("oats.conversation.notSaving", { count: atRisk.unsavedTurns }))}
            {stalled.stalled && notice("warning", t("oats.conversation.notTranscribing"))}

            {/* Opens and closes with the details, in height and opacity, to
                its height at rest (`.oats-detail-flow`: 34% of the column at
                most). The margins keep the column's gap from doubling while it
                is closed: the card's 12px above it is part of what opens. The
                card shrinks with its box rather than being cut, so its edge and
                shadow show while it opens. */}
            {detailed && (
              <div
                data-detail-part=""
                data-arriving={change.changing ? "" : undefined}
                data-state={expanded ? "open" : "closed"}
                className="oats-detail-reveal oats-detail-flow -mt-3 flex min-h-0 shrink-0 flex-col"
              >
                <LiveConversationFlow compact className="mt-3 min-h-0" />
              </div>
            )}

            {/* The question list: the plain view's, or the details' tabs. They
                share one cell, and a change hands one over to the other: the
                leaving list fades out before the arriving one fades in, so
                their lines never cross (index.css, `.oats-detail-fade`). */}
            <div
              className={cn(
                "relative grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)]",
                detailed && "[@media(max-height:640px)]:min-h-[13rem]"
              )}
            >
              {change.drawClean && (
                <div
                  data-detail-part=""
                  data-arriving={change.changing ? "" : undefined}
                  data-state={expanded ? "closed" : "open"}
                  inert={expanded}
                  className="oats-detail-fade col-start-1 row-start-1 flex max-h-full min-h-0 flex-col self-start"
                >
                  <CleanQuestionList />
                </div>
              )}

              {/* Keep the rail's live region mounted across disclosures and tabs. */}
              <Tabs
                value={detailTab}
                onValueChange={(value) => setDetailTab(value as "transcript" | "questions")}
                data-detail-part=""
                data-state={detailed ? (expanded ? "open" : "closed") : undefined}
                className={
                  detailed
                    ? cn(
                        "oats-detail-fade col-start-1 row-start-1 flex min-h-0 flex-col gap-0",
                        change.tabsFadeIn && "oats-detail-fade-in"
                      )
                    : "sr-only"
                }
              >
                {detailed && !classicRecordingControls && (
                  <TabsList className="mb-3 shrink-0 self-start">
                    <TabsTrigger
                      id={`${detailsId}-questions-tab`}
                      aria-controls={`${detailsId}-questions`}
                      value="questions"
                    >
                      {t("oats.library.questionsTab")}
                    </TabsTrigger>
                    <TabsTrigger
                      id={`${detailsId}-transcript-tab`}
                      aria-controls={`${detailsId}-transcript`}
                      value="transcript"
                    >
                      {t("oats.library.transcriptTab")}
                    </TabsTrigger>
                  </TabsList>
                )}
                <div
                  id={`${detailsId}-questions`}
                  role={showQuestions && !classicRecordingControls ? "tabpanel" : undefined}
                  aria-labelledby={
                    showQuestions && !classicRecordingControls
                      ? `${detailsId}-questions-tab`
                      : undefined
                  }
                  tabIndex={showQuestions && !classicRecordingControls ? 0 : undefined}
                  className={cn(
                    "group relative flex min-h-0 shrink-0 flex-col",
                    showQuestions
                      ? classicRecordingControls
                        ? "max-h-[52%]"
                        : "flex-1 overflow-y-auto"
                      : "max-h-0"
                  )}
                >
                  <div
                    ref={bandRef}
                    onScroll={measureBand}
                    className={cn("min-h-0", showQuestions ? "overflow-y-auto" : "overflow-hidden")}
                  >
                    <LiveSignalRail onFocus={setFocusedGroup} announceOnly={!showQuestions} />
                  </div>
                  <ScrollFade edges={showQuestions ? bandFaded : { top: false, bottom: false }} />
                </div>
                {detailed && (classicRecordingControls || detailTab === "transcript") && (
                  <TabsContent
                    id={`${detailsId}-transcript`}
                    role={classicRecordingControls ? "region" : "tabpanel"}
                    aria-label={
                      classicRecordingControls ? t("oats.library.transcriptTab") : undefined
                    }
                    aria-labelledby={
                      classicRecordingControls ? undefined : `${detailsId}-transcript-tab`
                    }
                    value="transcript"
                    forceMount
                    className="flex min-h-0 flex-1"
                  >
                    <ConversationDialogue
                      className={cn(
                        "min-h-[4.5rem] flex-1 basis-0",
                        classicRecordingControls && cardCount > 0
                          ? "mt-4 border-t border-border pt-4"
                          : "mt-1"
                      )}
                    />
                  </TabsContent>
                )}
              </Tabs>
            </div>
          </div>
        ) : (
          <div ref={homeColumn} className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-8 py-8">
            <p aria-live="polite" role="status" className="sr-only">
              {justStopped ? t("oats.conversation.statusStopped") : ""}
            </p>

            <Card className="gap-0">
              <div className="flex items-start gap-4 p-6">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15">
                  <Mic aria-hidden="true" className="size-5 text-brand-ink" />
                </div>
                <div className="min-w-0 flex-1">
                  <h1 className="text-base font-semibold tracking-[-0.01em]">
                    {t("oats.conversation.recordTitle")}
                  </h1>
                  <p className="mt-1 max-w-prose text-sm text-muted-foreground">
                    {starting ? t("oats.conversation.preparing") : t("oats.conversation.subtitle")}
                  </p>
                  <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Button
                      onClick={begin}
                      disabled={starting || preflight.blocking}
                      aria-label={t("oats.conversation.record")}
                    >
                      <span aria-hidden="true" className="size-2 rounded-full bg-current" />
                      {t("oats.conversation.start")}
                    </Button>
                    {shortcut && (
                      <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
                        <Kbd>{shortcut}</Kbd>
                        {t("oats.conversation.shortcutAnywhere")}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              {(nothingHeard || preflight.problem) && (
                <div className="border-t border-border px-6 py-4">
                  {nothingHeard
                    ? notice("warning", t("oats.conversation.nothingHeard"))
                    : notice(
                        preflight.blocking ? "danger" : "warning",
                        t(`oats.preflight.${preflight.problem}`),
                        fixPage && (
                          <Button
                            variant="outline"
                            size="xs"
                            className="-my-0.5 shrink-0"
                            onClick={() =>
                              window.dispatchEvent(
                                new CustomEvent("oats-open-settings", { detail: fixPage })
                              )
                            }
                          >
                            {t(`oats.settings.pages.${fixPage}.title`)}
                          </Button>
                        )
                      )}
                </div>
              )}
            </Card>

            {/* Only while nothing has been recorded: a finished conversation to
                explore first. The recent list takes this place afterwards. */}
            <ExampleOffer />
            <RecentConversations />
          </div>
        )}
      </section>
    </>
  );
}

/**
 * Tells the main process when a conversation is running.
 *
 * Headless, and mounted beside the other two headless mounts in the workspace
 * shell rather than inside the Conversation surface: the report must keep
 * flowing while the user is reading Intelligence or changing Settings, and the
 * recording it describes outlives every one of those views.
 */
function ConversationStateBridge() {
  const recording = useMeetingRecordingStore((s) => s.isRecording);
  // Stamped here rather than in the store: the store sets `isRecording: false`
  // from five different places, and a start time that four of them cleared would
  // be a timer that occasionally lied. This component sees every transition.
  const startedAt = useRef<number | null>(null);
  useEffect(() => {
    if (recording && startedAt.current === null) startedAt.current = Date.now();
    if (!recording) startedAt.current = null;
    window.electronAPI?.reportConversationState?.({
      recording,
      startedAt: startedAt.current,
    });
  }, [recording]);
  return null;
}

// Under four topics there is no graph worth drawing — a three-node graph looks
// broken, not minimal — so the linear thread list stands in. It is also the
// keyboard-and-screen-reader equivalent view, not a degraded one (DESIGN.md §9.4).
// The lanes have no such floor: one topic is one row.
const MIN_GRAPH_TOPICS = 4;

function readTopicSnapshot(raw: unknown): ConversationTopicSnapshot | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) return null;
    // Records stored before `snapshot({ final: true })` carry the topic that was
    // current at stop as `live`, which the graph draws gold. Nothing in a record
    // is being spoken; unresolved is the most that is known about it.
    for (const node of parsed.nodes) if (node?.state === "live") node.state = "open";
    return parsed as ConversationTopicSnapshot;
  } catch {
    return null;
  }
}

// How the conversation moved between its topics, after it.
//
// The contour at the head of the document carries the everyday reading; this
// tab is for the question "how did this conversation move?". The lanes are the
// default: one row per topic in the order raised, one line for the room, and
// each question on the line where it was asked, so a dropped topic shows its
// unanswered questions. The force-directed graph is the alternative. Both
// select the same topic, whose questions are listed below.
function ConnectionsView({
  note,
  events,
  onReload,
}: {
  note: NoteItem;
  events: ConversationEvent[];
  onReload: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [selectedTopic, setSelectedTopic] = useState<ConversationTopicNode | null>(null);
  const searchBaseUrl = useSettingsStore((s) => s.conversationAideSearchBaseUrl);
  const view = useSettingsStore((s) => s.connectionsView);
  const setView = useSettingsStore((s) => s.setConnectionsView);
  const descriptions = useSettingsStore((s) => s.topicDescriptions);
  const snapshot = useMemo(() => readTopicSnapshot(note.conversation_topics), [note]);
  const segments = useMemo(() => parseSegments(note.transcript), [note.transcript]);
  const lanes = useMemo(() => topicLanes({ snapshot, segments }) as Lanes, [snapshot, segments]);
  // Each question at the turn it was asked in, read as the counts under the
  // title and the transcript's margin read it, and the topic it belongs to:
  // the row its mark sits on, so the list below names the marks on that row.
  const moments = useMemo(() => questionMoments(events, segments), [events, segments]);
  const questions = useMemo<LaneQuestion[]>(
    () =>
      moments.map((moment) => ({
        id: moment.key,
        at: moment.at,
        state: (moment.outcome === "open" ? "asked" : moment.outcome) as QuestionOutcome,
      })),
    [moments]
  );
  const topicOfQuestion = useMemo(
    () => questionTopics(lanes, moments, snapshot),
    [lanes, moments, snapshot]
  );

  if (!snapshot || lanes.empty) {
    return (
      <ConversationGraph
        events={events}
        searchBaseUrl="https://www.google.com/search?q="
        onReload={onReload}
      />
    );
  }

  const graphable = snapshot.nodes.length >= MIN_GRAPH_TOPICS;
  const caption =
    view === "lanes"
      ? flowCaption(t, { topics: lanes.rows.length, returns: lanes.returns.length })
      : graphable
        ? flowCaption(t, {
            topics: snapshot.nodes.length,
            returns: snapshot.edges.filter((edge) => edge.kind === "return").length,
          })
        : null;

  // Pressing a row selects its topic, and pressing it again lets it go: the
  // same selection the graph makes, so it survives a change of view.
  const selectTopic = (id: number) =>
    setSelectedTopic((current) =>
      current?.id === id ? null : (snapshot.nodes.find((node) => node.id === id) ?? null)
    );

  const topicQuestions = selectedTopic
    ? events.filter(
        (event) => event.kind === "question" && topicOfQuestion.get(event.id) === selectedTopic.id
      )
    : [];

  // Re-searching from a node goes through the same host-validated main-process
  // path as the live card — there is exactly one way out to the network.
  const research = (query: string) =>
    void window.electronAPI?.openConversationSearch?.({ eventId: null, query, searchBaseUrl });

  return (
    <div className="mt-7">
      {/* How the topics are drawn is one of the choices with character
          (DESIGN.md §2), and it sits above the views so its indicator can
          slide between them. */}
      <div className="flex min-h-8 items-center justify-between gap-4">
        <p className="min-w-0 text-[13px] text-muted-foreground">{caption}</p>
        <ViewSwitch<ConversationFlowView>
          className="h-8"
          aria-label={t("oats.flow.viewLabel")}
          value={view}
          onValueChange={setView}
          options={flowViewOptions(t)}
        />
      </div>
      {view === "lanes" ? (
        // No box, as for the graph: the rows are the content. Their hover runs
        // a little past the column so the words line up with the text above.
        <TopicLanes
          className="-mx-2 mt-4 border-y border-border"
          inset="px-2"
          lanes={lanes}
          selected={selectedTopic?.id ?? null}
          onSelect={selectTopic}
          questions={questions}
        />
      ) : graphable ? (
        <ConnectionsGraph
          snapshot={snapshot}
          selectedId={selectedTopic?.id ?? null}
          onSelect={setSelectedTopic}
          layoutKey={`oats:topic-layout:${note.id}`}
        />
      ) : (
        <div className="mt-4">
          <ConversationGraph
            events={events}
            searchBaseUrl="https://www.google.com/search?q="
            onReload={onReload}
          />
        </div>
      )}
      {/* The panel's *space* is permanent even though its content is not.
          
          Rendering it only on selection meant the first click inserted a block
          and pushed the graph up, and every click after that resized it —
          a topic with three questions is much taller than one with none — so
          moving between bubbles made the whole page jump under the cursor. The
          band is a fixed height that scrolls inside itself, so selecting
          anything moves nothing. Still no "select a topic to see…" placeholder:
          empty space is not an instruction. */}
      {(view === "lanes" || graphable) && (
        <div className="mt-6 h-44 overflow-y-auto border-t border-border pt-5">
          {selectedTopic && (
            <aside>
              <h3 className="text-sm font-semibold text-foreground">{selectedTopic.label}</h3>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {/* In minutes, as its row says: the panel said "174s" beside a row that said "3 min". */}
                {[
                  formatSpan(selectedTopic.durationMs, { locale: i18n.language }),
                  selectedTopic.returns > 0
                    ? t("topicGraph.returned", { count: selectedTopic.returns })
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {descriptions && selectedTopic.description && (
                <p className="mt-2 max-w-prose text-pretty text-sm leading-snug text-foreground">
                  {selectedTopic.description}
                </p>
              )}
              <ul className="mt-3 divide-y divide-border">
                {topicQuestions.map((question) => (
                  <li key={question.id} className="flex items-start gap-3 py-2.5">
                    <p className="min-w-0 flex-1 text-pretty text-sm leading-snug text-foreground">
                      {question.text}
                    </p>
                    {/* A ghost button, not the brand: the selected node keeps the
                        brand colour, and one row per question would multiply it. */}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => research(question.text)}
                      className="-my-0.5 shrink-0 text-muted-foreground"
                    >
                      <Search aria-hidden="true" />
                      {t("topicGraph.search")}
                    </Button>
                  </li>
                ))}
                {!topicQuestions.length && (
                  <li className="py-2.5 text-[13px] text-muted-foreground">
                    {t("topicGraph.noQuestions")}
                  </li>
                )}
              </ul>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The topic graph, sized to the room left below it.
 *
 * Its own component so it measures when it appears: the lanes are the default,
 * and a box measured while the lanes were showing would have no room to give.
 */
function ConnectionsGraph({
  snapshot,
  selectedId,
  onSelect,
  layoutKey,
}: {
  snapshot: ConversationTopicSnapshot;
  selectedId: number | null;
  onSelect: (node: ConversationTopicNode | null) => void;
  layoutKey: string;
}) {
  const graphBox = useRef<HTMLDivElement | null>(null);
  const graphHeight = useRoomBelow(graphBox);
  // No box. The graph is the content, not a widget inside a panel, and a
  // rounded border around it is exactly the chrome §1 rules out. Full column
  // width so labels have somewhere to sit.
  //
  // Sized to the room left rather than to a constant. A fixed 26rem put the
  // graph at 452–868 in an 800px window: 68px of it below the fold, on the one
  // tab whose entire payload is a picture, and it is a picture you drag nodes
  // around in — so the fix for "I cannot see the bottom" was to scroll the page
  // out from under your own cursor.
  //
  // The room is measured, not estimated. `calc(100vh - 29rem)` assumed a head
  // of one known height, and a title that wraps to two lines or a "left open
  // last time" line made it taller: measured at 1200x800 the graph ended 16px
  // below the window and cut its lowest label in half. The bounds keep it
  // usable in a short window and stop it becoming a field in a tall one.
  return (
    <div ref={graphBox} className="mt-4 w-full" style={{ height: graphHeight }}>
      <TopicGraph
        snapshot={snapshot}
        selectedId={selectedId}
        onSelect={onSelect}
        layoutKey={layoutKey}
      />
    </div>
  );
}

/**
 * How much of the window is left below an element, in px, within bounds.
 *
 * Measured against the element's position in its scrolling column rather than
 * on screen, so it does not change as the reader scrolls. Re-measured when the
 * window is resized and never otherwise — nothing here runs per frame.
 */
function useRoomBelow(
  ref: React.RefObject<HTMLElement | null>,
  { min = 256, max = 544, clearance = 24 } = {}
): number {
  const [room, setRoom] = useState(min);
  useLayoutEffect(() => {
    const measure = () => {
      const element = ref.current;
      if (!element) return;
      let scroller: HTMLElement | null = element.parentElement;
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
        scroller = scroller.parentElement;
      }
      const top = element.getBoundingClientRect().top + (scroller?.scrollTop ?? 0);
      const next = Math.round(Math.min(max, Math.max(min, window.innerHeight - top - clearance)));
      setRoom((previous) => (previous === next ? previous : next));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [ref, min, max, clearance]);
  return room;
}

// Which of the three Intelligence views is showing. Drives the cross-fade key.
type IntelligenceView = "list" | "reading" | "global";

function IntelligenceViews(props: React.ComponentProps<typeof IntelligenceContent>) {
  return (
    <ConversationLibrary>
      <IntelligenceContent {...props} />
    </ConversationLibrary>
  );
}

// Conversations whose "Who said this?" was put away with Not now, or closed
// when answered: away until Barley starts again, wherever the reader goes.
// A skipped or answered voice is not asked about again at all (main keeps it).
const voiceQuestionsShut = new Set<number>();

function IntelligenceContent({
  view,
  setView,
  reading,
  setReading,
}: {
  view: "list" | "global";
  setView: (view: "list" | "global") => void;
  reading: boolean;
  setReading: (reading: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const library = useLibraryTools();
  const libraryFiltered = library.criteria !== null;
  const notes = useNotes();
  // Where the field mode backdrop keeps clear of (field/fieldColumns.ts).
  const listColumn = useFieldColumn("conversations");
  const globalColumn = useFieldColumn("global");
  const recordColumn = useFieldColumn("record");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tab, setTab] = useState<DetailTab>("summary");
  // Global conversations is a lens on the same conversations, not a fourth
  // surface: the product has exactly three, and a board of charts across them
  // is a question about your conversations, so it belongs in Intelligence.
  const [query, setQuery] = useState("");
  // The auto-generated title is usually right and occasionally wrong. Editing it
  // in place beats making the user hunt for where a title can be changed.
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  // Enter and Escape end a rename from the keyboard. The field unmounts with
  // the focus in it, so the focus goes back to the title it replaced, not <body>.
  const titleButton = useRef<HTMLButtonElement>(null);
  const refocusTitle = useRef(false);
  useEffect(() => {
    if (renaming || !refocusTitle.current) return;
    refocusTitle.current = false;
    titleButton.current?.focus();
  }, [renaming]);
  // A conversation opened from a result the list does not hold — one older than
  // the newest hundred, found by the main process's scan or by the vector index.
  // `selected` fell back to `notes[0]` for an id it could not find, so opening
  // one of those opened the newest conversation instead.
  const [openedNote, setOpenedNote] = useState<NoteItem | null>(null);
  const selected =
    notes.find((note) => note.id === selectedId) ??
    (openedNote && openedNote.id === selectedId ? openedNote : null) ??
    (selectedId === null ? notes[0] : null) ??
    null;
  useEffect(() => {
    if (reading && openedNote?.id === selected?.id) titleButton.current?.focus();
  }, [openedNote, reading, selected?.id]);
  const { events, reload } = useConversationEvents(selected?.id ?? null);

  // The store's listeners keep only the notes it holds current, so a rename, a
  // mark's note, or a deletion has to reach an opened older one here.
  const openedId = openedNote?.id ?? null;
  useEffect(() => {
    if (openedId == null) return undefined;
    const offUpdated = window.electronAPI?.onNoteUpdated?.((note) => {
      if (note?.id === openedId) setOpenedNote(note);
    });
    const offDeleted = window.electronAPI?.onNoteDeleted?.((payload) => {
      if (payload?.id === openedId) setOpenedNote(null);
    });
    return () => {
      offUpdated?.();
      offDeleted?.();
    };
  }, [openedId]);

  // Sent by the Conversation surface's last-entry row (see the shell). Both
  // halves are needed: the listener covers a mounted Intelligence, and the
  // consume call covers the cold first visit, where the press is what mounted
  // this component and the pushed event predates the listener.
  useEffect(() => {
    const open = (noteId: number) => {
      setSelectedId(noteId);
      setTab("summary");
      setReading(true);
    };
    const onSelect = (event: Event) => {
      const noteId = (event as CustomEvent<number>).detail;
      if (Number.isFinite(noteId)) open(noteId);
    };
    window.addEventListener("oats-select-note", onSelect);
    const pending = consumePendingNote();
    if (pending !== null) open(pending);
    return () => window.removeEventListener("oats-select-note", onSelect);
  }, [setReading]);

  useEffect(() => {
    void initializeNotes("meeting", 100);
  }, []);

  // The recall hotkey's landing: the list, with recall focused. The input is
  // unconditional — see the comment at its markup for why the old
  // four-conversation gate was removed.
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const focusSearch = () => {
      setReading(false);
      setView("list");
      requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    window.addEventListener("oats-focus-search", focusSearch);
    return () => window.removeEventListener("oats-focus-search", focusSearch);
  }, [setReading, setView]);

  // Searching is shown outside this page: the sidebar marks Search and the
  // title says Search (helpers/shellNav.mjs). The shell hears it by event, as
  // it hears everything else from here. Conversations in the sidebar asks for
  // the whole list again, so it clears the search.
  // Only changes are reported: on the first visit the page mounts while the
  // shell already shows Search, and an opening "not searching" would flick the
  // sidebar back to Conversations until the field took focus.
  const [searchFocused, setSearchFocused] = useState(false);
  useEffect(() => {
    const openSource = (event: Event) => {
      const { note, segmentId } = (
        event as CustomEvent<{ note: NoteItem; segmentId: string | null }>
      ).detail;
      setOpenedNote(note);
      setSelectedId(note.id);
      setTab(segmentId ? "transcript" : "summary");
      setLandedOnSegment(segmentId);
      setReading(true);
    };
    const applyView = (event: Event) => {
      const criteria = (event as CustomEvent<LibraryCriteria>).detail;
      setQuery(criteria.query ?? "");
      setReading(false);
      setView("list");
    };
    window.addEventListener("oats-library-source", openSource);
    window.addEventListener("oats-library-view", applyView);
    return () => {
      window.removeEventListener("oats-library-source", openSource);
      window.removeEventListener("oats-library-view", applyView);
    };
  }, [setReading, setView]);
  useEffect(() => {
    const off = window.electronAPI?.onNoteDeleted?.(({ id }) => {
      if (id === selectedId) {
        setOpenedNote(null);
        setSelectedId(null);
        setReading(false);
      }
    });
    return () => off?.();
  }, [selectedId, setReading]);
  const searching = isSearching({ view, reading, focused: searchFocused, query });
  const reportedSearching = useRef(false);
  useEffect(() => {
    if (reportedSearching.current === searching) return;
    reportedSearching.current = searching;
    window.dispatchEvent(new CustomEvent<boolean>("oats-search-state", { detail: searching }));
  }, [searching]);
  useEffect(() => {
    const clear = () => {
      setQuery("");
      setReading(false);
      setView("list");
      searchInputRef.current?.blur();
    };
    window.addEventListener("oats-clear-search", clear);
    return () => window.removeEventListener("oats-clear-search", clear);
  }, [setReading, setView]);

  // Find in this conversation. `null` is closed; a string is the find line,
  // open, with what is typed in it. "Search what you are looking at": in the
  // list `/` searches conversations, in a record it finds inside that record —
  // the global recall hotkey keeps its own event and always means the list.
  const [finding, setFinding] = useState<string | null>(null);
  const [findAt, setFindAt] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    setFinding(null);
    setFindAt(0);
  }, [selectedId, reading]);
  useEffect(() => setFindAt(0), [finding]);

  // Whose turns the transcript shows, chosen in the talk-time legend: a speaker
  // key (`talkTime.mjs`), or null for everyone. Another conversation, or the
  // list, starts from everyone again.
  const [speakerFilter, setSpeakerFilter] = useState<string | null>(null);
  useEffect(() => setSpeakerFilter(null), [selectedId, reading]);

  // Escape: one step back towards the list, which is where every path in here
  // starts — and an open find line is the nearest step. Read from refs so the
  // listeners are registered once.
  const backState = useRef({ reading, view, finding });
  backState.current = { reading, view, finding };
  useEffect(() => {
    const back = () => {
      if (backState.current.finding !== null) setFinding(null);
      else if (backState.current.reading) setReading(false);
      else if (backState.current.view === "global") setView("list");
    };
    const find = () => {
      if (!backState.current.reading) {
        window.dispatchEvent(new Event("oats-focus-search"));
        return;
      }
      setTab("transcript");
      setFinding((current) => current ?? "");
      requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
    };
    window.addEventListener("oats-intelligence-back", back);
    window.addEventListener("oats-find", find);
    return () => {
      window.removeEventListener("oats-intelligence-back", back);
      window.removeEventListener("oats-find", find);
    };
  }, [setReading, setView]);
  // The newest, until something is chosen. Set through the current value: on
  // a first visit the conversation that was pressed is chosen in the same
  // pass, and a plain set here replaced it with the newest one.
  useEffect(() => {
    if (notes.length && selectedId == null) setSelectedId((current) => current ?? notes[0].id);
  }, [notes, selectedId]);

  // What the list does not hold. It holds the hundred most recently updated
  // conversations and nothing else, so a word said in anything older could not
  // be found at all. The main process runs the same literal test over the rest
  // and returns only the matches: no transcript is loaded that a query does not
  // need. Keyed on which notes are held, not on the array, which is replaced on
  // every recording checkpoint.
  const heldIds = useMemo(() => notes.map((note) => note.id).join(","), [notes]);
  const [olderNotes, setOlderNotes] = useState<NoteItem[]>([]);
  // Until the scan for this query answers, "nothing matches" is not yet true.
  const [olderPending, setOlderPending] = useState(false);
  // How long that scan took, from the request to its answer: the main
  // process's half of the search, for the receipt under the box. `complete`
  // is false when the scan failed, so a count would leave the older ones out.
  const olderScan = useRef<{ needle: string; ms: number; complete: boolean } | null>(null);
  // The same answer as state, so the page can say which query it settled.
  const [olderResult, setOlderResult] = useState<{ needle: string; complete: boolean } | null>(
    null
  );
  const [olderRetry, setOlderRetry] = useState(0);
  useEffect(() => {
    const needle = query.trim();
    if (!needle || libraryFiltered) {
      setOlderNotes([]);
      setOlderPending(false);
      return undefined;
    }
    let cancelled = false;
    setOlderPending(true);
    // Debounced like the vector search below: each call reads every older
    // transcript. A newer call also ends the older one's scan in main.
    const timer = window.setTimeout(() => {
      const excludeIds = heldIds ? heldIds.split(",").map(Number) : [];
      const startedAt = performance.now();
      void Promise.resolve(window.electronAPI?.recallNotes?.(needle, { excludeIds }))
        .then((found) => {
          if (cancelled) return;
          const complete = Array.isArray(found);
          olderScan.current = { needle, ms: performance.now() - startedAt, complete };
          setOlderResult({ needle, complete });
          setOlderNotes(complete ? found : []);
          setOlderPending(false);
        })
        .catch(() => {
          if (cancelled) return;
          olderScan.current = { needle, ms: performance.now() - startedAt, complete: false };
          setOlderResult({ needle, complete: false });
          setOlderNotes([]);
          setOlderPending(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, heldIds, libraryFiltered, olderRetry]);

  // Local filter over title, summary, and transcript: the conversations the list
  // holds, then the older matches for this query. The older ones are tested
  // again here, so the matches for a previous query that this one no longer
  // matches drop out on the keystroke, not when the next answer lands.
  const searchable = useMemo(() => withOlderMatches(notes, olderNotes), [notes, olderNotes]);
  // Timed, as the renderer's half of the search: the filter pass that made
  // the list on screen.
  const literal = useMemo(() => {
    const startedAt = performance.now();
    const needle = foldText(query.trim());
    const matched = needle ? searchable.filter((note) => foldedNote(note).includes(needle)) : notes;
    return { notes: matched, ms: performance.now() - startedAt };
  }, [notes, searchable, query]);
  const literalNotes = literal.notes;
  const olderState = olderScanState(query, olderPending, olderResult);
  const awaitingOlder = olderState === "pending";
  // The older conversations were not searched: the list holds only the newest,
  // and "nothing matches" would be a claim about conversations nobody read.
  const olderFailed = olderState === "failed";
  // Said only when the scan is slow enough to notice, so a quick one does not
  // flash a line on every keystroke.
  const [olderSlow, setOlderSlow] = useState(false);
  useEffect(() => {
    if (!awaitingOlder) {
      setOlderSlow(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setOlderSlow(true), 400);
    return () => window.clearTimeout(timer);
  }, [awaitingOlder, query]);

  // The receipt under the search box: "12 matches in 4 conversations · 9 ms".
  // It counts the literal matches the list shows and times the search that
  // found them: the older conversations' scan in main, then the filter pass
  // here. Related results are not matches and are not counted. It changes
  // only when a search settles (the scan has answered for this query), so it
  // holds still while somebody types, and it is gone once the box is empty.
  const [receipt, setReceipt] = useState<{
    matches: number;
    conversations: number;
    ms: number;
  } | null>(null);
  const searched = query.trim();
  useEffect(() => {
    if (!searched) {
      setReceipt(null);
      return;
    }
    const scan = olderScan.current;
    if (olderPending || !scan || scan.needle !== searched) return;
    const tally = tallyMatches(literalNotes.map(foldedNote), foldText(searched));
    setReceipt(
      scan.complete && tally.conversations > 0 ? { ...tally, ms: scan.ms + literal.ms } : null
    );
  }, [searched, olderPending, literalNotes, literal.ms]);

  // What the local vector index thinks the question is about.
  //
  // Substring matching answers "where did somebody say this word"; it cannot
  // answer "what did we decide about pricing", which is the question people
  // actually have about their own conversations. The index is already in the
  // product — Qdrant plus a local MiniLM, with a keyword fallback in the main
  // process — and Intelligence was the one surface not using it.
  //
  // It runs *behind* the literal filter, never instead of it: literal results
  // keep their order and their place at the top, and these are appended as
  // `related`. It is also entirely optional — no index, no network, no model,
  // and the search still works exactly as it did.
  const [semanticNotes, setSemanticNotes] = useState<NoteItem[]>([]);
  const [landedOnSegment, setLandedOnSegment] = useState<string | null>(null);
  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 3 || libraryFiltered) {
      setSemanticNotes([]);
      return undefined;
    }
    let cancelled = false;
    // Debounced: this crosses IPC and embeds the query, so firing it per
    // keystroke would queue a model call behind every letter.
    const timer = window.setTimeout(() => {
      void Promise.resolve(window.electronAPI?.semanticSearchNotes?.(needle, 8))
        .then((found) => {
          if (!cancelled && Array.isArray(found)) setSemanticNotes(found);
        })
        .catch(() => {
          if (!cancelled) setSemanticNotes([]);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, libraryFiltered]);

  const recalled = useMemo(
    () =>
      query.trim()
        ? mergeRecall(literalNotes, semanticNotes)
        : literalNotes.map((note) => ({ note, related: false })),
    [literalNotes, semanticNotes, query]
  );
  const visibleNotes = useMemo(() => recalled.map((entry) => entry.note), [recalled]);

  // The list without a query, by day: the bearing a record of conversations is
  // scanned by.
  const dayGroups = useMemo(() => {
    const names = {
      now: new Date(),
      locale: i18n.language,
      today: t("controlPanel.history.dateGroups.today"),
      yesterday: t("controlPanel.history.dateGroups.yesterday"),
    };
    // The store orders by last change; a day heading is about when it happened.
    const byTime = [...visibleNotes].sort(
      (a, b) => (parseDbTimestamp(b.created_at) || 0) - (parseDbTimestamp(a.created_at) || 0)
    );
    const groups = new Map<string, { key: string; label: string; notes: NoteItem[] }>();
    for (const note of byTime) {
      const { key, label } = ledgerDayGroup(note.created_at, names);
      const group = groups.get(key);
      if (group) group.notes.push(note);
      else groups.set(key, { key, label, notes: [note] });
    }
    return [...groups.values()];
  }, [visibleNotes, i18n.language, t]);

  // What the previous conversation on this subject left open. The lifetime graph
  // already knows which conversations share a subject; this puts that knowledge
  // where it is actually useful — at the top of the one you are reading.
  const carriedOver = useMemo(() => {
    if (!selected) return null;
    const current = readTopicSnapshot(selected.conversation_topics);
    if (!current) return null;
    const earlier = notes
      .filter((note) => note.id !== selected.id && note.conversation_topics)
      .filter((note) => parseDbTimestamp(note.created_at) < parseDbTimestamp(selected.created_at))
      .sort((a, b) => parseDbTimestamp(b.created_at) - parseDbTimestamp(a.created_at));
    for (const note of earlier) {
      const past = readTopicSnapshot(note.conversation_topics);
      if (!past) continue;
      const shared = past.nodes.filter((pastNode) =>
        current.nodes.some(
          (node) => topicOverlap(node.words, pastNode.words) >= CARRY_OVER_THRESHOLD
        )
      );
      if (!shared.length) continue;
      const left = past.nodes.filter((node) => node.state === "open" || node.state === "dropped");
      if (!left.length) continue;
      return { note, open: left.slice(0, 3) };
    }
    return null;
  }, [selected, notes]);

  const commitRename = async () => {
    setRenaming(false);
    const title = draftTitle.trim();
    if (!selected || !title || title === selected.title) return;
    await window.electronAPI?.updateNote?.(selected.id, { title });
    await initializeNotes("meeting", 100);
  };

  // What the summary area can honestly say. "Being prepared" only while it is;
  // otherwise why there is none, and when it will be written. Nothing here
  // waits for a press: a conversation opened without a summary starts one
  // (helpers/summaryQueue.mjs, `recordSummaryState`).
  const { readiness: summaryReadinessNow, settled: summaryReadinessSettled } =
    useSummaryReadinessState();
  const summarizing = useActionProcessingStore((state) => {
    const status = selected ? state.noteStates[selected.id]?.status : undefined;
    // "success" lasts the moment until the saved summary reaches the list.
    return status === "processing" || status === "success";
  });
  // Why the last summary of this conversation failed, while the app runs: a
  // timeout, an error, or an answer that was empty or cut off, which is never
  // saved as the summary (actionProcessingStore.ts). Only a second failure.
  const summaryFailure = useActionProcessingStore((state) => {
    const noteState = selected ? state.noteStates[selected.id] : undefined;
    return noteState?.status === "failed" ? (noteState.message ?? "") : null;
  });
  // Too long for the writing model on this Mac: asking again there fails the
  // same way, so the record says why and points to an API key instead.
  const summaryTooLong = useActionProcessingStore((state) => {
    const noteState = selected ? state.noteStates[selected.id] : undefined;
    return noteState?.status === "failed" && noteState.kind === "too-long";
  });
  // The model's answer reached its own limit: not the conversation's length.
  const summaryOutputLimit = useActionProcessingStore((state) => {
    const noteState = selected ? state.noteStates[selected.id] : undefined;
    return noteState?.status === "failed" && noteState.kind === "output-limit";
  });
  const summaryMarks = useSummaryQueueMarks(selected?.id ?? null);
  const recordingSelected = useMeetingRecordingStore(
    (state) =>
      selected != null &&
      state.recordingNoteId === selected.id &&
      (state.isRecording || state.isTranscribing)
  );
  // A conversation being recorded or finished now, whichever: a writing model
  // at home would compete with its live transcription for the GPU and memory.
  const anyRecording = useMeetingRecordingStore(
    (state) => state.isRecording || state.isTranscribing
  );
  const writingRoute = useWritingRouteKey();
  // How far the writing model on this Mac has downloaded, while it does.
  const writingMode = useSettingsStore((state) => selectResolvedNoteFormatting(state).mode);
  const writingModel = useSettingsStore((state) => selectResolvedNoteFormatting(state).model);
  const writingDownload = useModelDownloadPercent(writingMode === "local" ? writingModel : null);
  // A failure that would repeat, kept across restarts: the same transcript,
  // model and context fail the same way, so opening it again does not ask.
  const standingFailure = useStandingSummaryFailure(
    selected?.id ?? null,
    selected?.transcript ?? null
  );
  const summaryState = recordSummaryState({
    hasSummary: Boolean(selected?.enhanced_content),
    stale: selected ? needsSummary(selected) : false,
    processing: summarizing || summaryMarks.running,
    failed: summaryFailure !== null || standingFailure !== null,
    tooLong: summaryTooLong || standingFailure === "too-long",
    outputLimit: summaryOutputLimit || standingFailure === "output-limit",
    writingLocal: writingMode === "local",
    recording: recordingSelected,
    finishing: summaryMarks.finishing,
    hasTranscript: selected?.note_type === "meeting" && Boolean(selected.transcript?.trim()),
    readiness: summaryReadinessNow,
    settled: summaryReadinessSettled,
    downloading: writingDownload !== null,
    unavailable: summaryMarks.refused,
    recordingElsewhere: anyRecording || summaryMarks.anyFinishing,
    routeAtHome: routeStaysHome(writingRoute),
  });

  // Opened with nothing in the way, a conversation without a summary starts
  // one at once. Opened while no writing model is ready, or while another
  // conversation is recorded with the model at home, it is owed one, and the
  // queue writes it when it can (stores/summaryQueueStore.ts).
  const openedRecord = useRef(selected);
  openedRecord.current = selected;
  const openedRecordId = reading ? (selected?.id ?? null) : null;
  useEffect(() => {
    const note = openedRecord.current;
    if (openedRecordId === null || !note || note.id !== openedRecordId) return;
    if (summaryState === "starting") void summarizeLater(note, t);
    else if (
      summaryState === "needs-model" ||
      summaryState === "downloading" ||
      summaryState === "after-recording"
    ) {
      oweSummary(note);
    }
  }, [openedRecordId, summaryState, t]);

  // The opened conversation's own contour: its speech, its questions with the
  // verdicts they actually reached, and its topics — all from the record rather
  // than from the live session, which does not outlive the recording.
  const selectedSegments = useMemo(
    () => parseSegments(selected?.transcript ?? null),
    [selected?.transcript]
  );

  // "Who said this?" (voiceQuestions.mjs) for the opened room conversation,
  // never while it is being recorded. Built when it opens, and again when its
  // voices land after Stop (the speakers the transcript tells apart change; a
  // name given to one does not), so an answer does not reshuffle the rest.
  const recordingId = useMeetingRecordingStore((s) => (s.isRecording ? s.recordingNoteId : null));
  const [voiceAsk, setVoiceAsk] = useState<{
    noteId: number;
    fetched: number;
    questions: VoiceQuestion[];
    names: string[];
  } | null>(null);
  const [, setVoiceAskShut] = useState(0);
  const segmentsNow = useRef(selectedSegments);
  segmentsNow.current = selectedSegments;
  const speakerIds = useMemo(
    () => [...new Set(selectedSegments.map((s) => s.speaker).filter(Boolean))].sort().join(" "),
    [selectedSegments]
  );
  const askNoteId = reading && selected && selected.id !== recordingId ? selected.id : null;
  useEffect(() => {
    if (askNoteId == null || voiceQuestionsShut.has(askNoteId)) return undefined;
    let cancelled = false;
    void Promise.resolve(window.electronAPI?.getRoomVoiceQuestions?.(askNoteId)).then((payload) => {
      if (cancelled) return;
      // Every answer and skip counts at once: a conversation opened again asks
      // only what is left of its three, and nothing once they are asked.
      setVoiceAsk((last) => ({
        noteId: askNoteId,
        fetched: (last?.fetched ?? 0) + 1,
        questions: payload?.voices?.length
          ? voiceQuestions(segmentsNow.current, payload.voices, { asked: payload.asked })
          : [],
        names: payload?.names ?? [],
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [askNoteId, speakerIds]);

  const selectedTopics = useMemo(
    () => readTopicSnapshot(selected?.conversation_topics ?? null)?.nodes ?? [],
    [selected?.conversation_topics]
  );
  const selectedMoments = useMemo(
    () => parseMoments(selected?.conversation_marks ?? null),
    [selected?.conversation_marks]
  );
  const findQuery = finding?.trim() ?? "";
  const findCount = useMemo(() => {
    if (!findQuery) return 0;
    if (!selectedSegments.length) {
      return findMatches(transcriptText(selected?.transcript ?? null, t), findQuery).length;
    }
    return selectedSegments.reduce(
      (total, segment) => total + findMatches(String(segment.text ?? ""), findQuery).length,
      0
    );
  }, [findQuery, selectedSegments, selected?.transcript, t]);
  const storedContour = useStoredContour(
    selectedSegments,
    events,
    selectedTopics,
    selectedMoments,
    selected?.conversation_loudness ?? null
  );
  const selectedSpan = formatSpan(conversationSpanMs(selectedSegments), { locale: i18n.language });

  // Who spoke for how long, and whose turns the transcript shows. The filter
  // holds only while its speaker is still in the transcript: naming a speaker
  // changes their key, and a filter that matched nobody would empty the page.
  const talk = useMemo(() => talkTime(selectedSegments), [selectedSegments]);
  const shownSpeaker = talk.speakers.find((speaker) => speaker.key === speakerFilter) ?? null;
  const shownSegments = useMemo(
    () =>
      shownSpeaker
        ? selectedSegments.filter((segment) => speakerKey(segment) === shownSpeaker.key)
        : selectedSegments,
    [selectedSegments, shownSpeaker]
  );
  // The find line counts what the transcript shows: one speaker's turns, when
  // that is what is showing.
  const shownFindCount = useMemo(() => {
    if (!shownSpeaker) return findCount;
    if (!findQuery) return 0;
    return shownSegments.reduce(
      (total, segment) => total + findMatches(String(segment.text ?? ""), findQuery).length,
      0
    );
  }, [shownSpeaker, findCount, findQuery, shownSegments]);

  // Three regions — rail, list, detail — is a mail client, and DESIGN.md §1 is
  // explicit that a surface needing a third region is really two screens. So the
  // list *is* the screen until you open something, and then the reading view
  // replaces it. Nothing is ever half-visible in a column you are not using.
  // The board is the list seen another way, so it has no reading view of its
  // own: it opens this one, and Escape goes back to whichever view opened it.
  if (reading && selected) {
    const speakerCount = new Set(selectedSegments.map((segment) => segment.speaker).filter(Boolean))
      .size;
    const openTurn = (segmentId: string | null) => {
      setLandedOnSegment(segmentId);
      setTab("transcript");
      // A turn somebody else said would be filtered out of the page it opens.
      setSpeakerFilter(null);
    };
    // One speaker's turns, and the same press again for everyone's. Shown on
    // the transcript, since that is what it changes.
    const selectSpeaker = (key: string) => {
      if (key === shownSpeaker?.key) {
        setSpeakerFilter(null);
        return;
      }
      setSpeakerFilter(key);
      setTab("transcript");
    };
    // Naming a voice ("Speaker 2"), once, for every turn it said here. In a
    // room conversation it also teaches Barley that voice, so the next
    // conversation with the same person names them (knownVoices.mjs); an empty
    // name takes it back.
    const renameSpeaker = async (speaker: string, name: string) => {
      const next = selectedSegments.map((s) =>
        s.speaker === speaker
          ? name
            ? {
                ...s,
                speakerName: name,
                speakerIsPlaceholder: false,
                speakerStatus: "locked" as const,
              }
            : { ...s, speakerName: undefined, speakerIsPlaceholder: true }
          : s
      );
      await window.electronAPI?.updateNote?.(selected.id, {
        transcript: serializeTranscriptSegments(next),
      });
      await window.electronAPI?.nameRoomVoice?.(selected.id, speaker, name);
      await initializeNotes("meeting", 100);
    };
    return (
      <section
        key="reading"
        className="oats-surface oats-enter relative min-h-0 flex-1 overflow-y-auto"
      >
        <div ref={recordColumn} className="mx-auto w-full max-w-3xl px-8 pb-16 pt-6">
          {/* The way back, and what can be done with the whole record. */}
          <div className="flex items-center justify-between gap-4">
            <BackButton onClick={() => setReading(false)} label={t("oats.shell.conversations")} />
            <ConversationActions
              note={selected}
              tab={tab}
              events={events}
              onDeleted={async () => {
                setReading(false);
                setSelectedId(null);
                await initializeNotes("meeting", 100);
              }}
            />
          </div>

          <div className="mt-6">
            {renaming ? (
              <input
                autoFocus
                aria-label={t("oats.intelligence.renameHint")}
                value={draftTitle}
                onChange={(event) => setDraftTitle(event.target.value)}
                onBlur={() => void commitRename()}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "Escape") refocusTitle.current = true;
                  if (event.key === "Enter") {
                    // Unhandled, this Enter's keypress lands on the title the
                    // focus has just returned to, and opens the rename again.
                    event.preventDefault();
                    void commitRename();
                  }
                  if (event.key === "Escape") setRenaming(false);
                }}
                className="-mx-2 block w-[calc(100%+1rem)] rounded-md border border-input bg-transparent px-2 py-0.5 text-[28px] font-semibold leading-tight tracking-[-0.02em] shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              />
            ) : (
              // A heading you can rename is still a heading; the control that
              // makes it operable goes inside it, so it has focus, Enter, and a
              // role a screen reader announces. An example says so beside it,
              // on the title's first line.
              <div className="flex items-start gap-3">
                <h1 className="min-w-0 flex-1 text-[28px] font-semibold leading-tight tracking-[-0.02em]">
                  <button
                    ref={titleButton}
                    type="button"
                    title={t("oats.intelligence.renameHint")}
                    data-library-source-heading
                    onClick={() => {
                      setDraftTitle(selected.title || "");
                      setRenaming(true);
                    }}
                    className="-mx-2 block max-w-[calc(100%+1rem)] cursor-text rounded-md border border-transparent px-2 py-0.5 text-left outline-none transition-colors hover:bg-accent/70 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    {selected.title || t("oats.untitled")}
                  </button>
                </h1>
                <ExampleBadge note={selected} className="mt-2 py-0.5" />
              </div>
            )}

            {/* When, for how long, with how many voices: the bearings a record is
                found again by. Each value says what it is, so no labels. */}
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted-foreground">
              <MetaItem icon={CalendarDays}>
                {ledgerDateLong(selected.created_at, { locale: i18n.language })}
              </MetaItem>
              {selectedSpan && <MetaItem icon={Clock}>{selectedSpan}</MetaItem>}
              {speakerCount > 0 && (
                <MetaItem icon={Users}>
                  {t("oats.intelligence.speakerCount", { count: speakerCount })}
                </MetaItem>
              )}
              {selectedMoments.length > 0 && (
                <MetaItem icon={Bookmark}>
                  {t("oats.intelligence.markedCount", { count: selectedMoments.length })}
                </MetaItem>
              )}
            </div>
            {/* What was asked and how it came out, in the marks the transcript's
                margin draws. */}
            <QuestionOutcomes events={events} />
          </div>

          {/* What the last conversation on this subject left unfinished. Shown
              once, at the top, because that is the moment it is useful. */}
          {carriedOver && (
            <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-[13px]">
              <History aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">{t("oats.intelligence.carriedOver")}</span>
              {carriedOver.open.map((node) => (
                <Badge key={node.id} variant="outline">
                  {node.label}
                </Badge>
              ))}
              <Button
                variant="ghost"
                size="sm"
                className="-my-1 ml-auto"
                onClick={() => {
                  setSelectedId(carriedOver.note.id);
                  setTab("summary");
                }}
              >
                {t("oats.intelligence.openPrevious")}
                <ArrowRight aria-hidden="true" />
              </Button>
            </div>
          )}

          {/* Who said this: one line a voice nobody has named, answered with a
              key, a swipe or a press (Alex, 2026-11-29). An answer names the
              voice here and teaches Barley the voice for the next conversation;
              a skip is kept too, so a voice is asked about once. */}
          {voiceAsk?.noteId === selected.id &&
            voiceAsk.questions.length > 0 &&
            !voiceQuestionsShut.has(selected.id) && (
              <VoiceQuestions
                key={`${voiceAsk.noteId}:${voiceAsk.fetched}`}
                className="mt-6"
                questions={voiceAsk.questions}
                names={voiceAsk.names}
                onAnswer={(speaker, name) => {
                  void window.electronAPI?.markRoomVoiceAsked?.(selected.id, speaker);
                  if (name) void renameSpeaker(speaker, name);
                }}
                onClose={() => {
                  voiceQuestionsShut.add(selected.id);
                  setVoiceAskShut((closed) => closed + 1);
                }}
              />
            )}

          {/* The conversation's own shape: how the talking was distributed,
              where the subject turned, what was asked and how settled it came
              out. It is also the way in — a click on the trace opens the
              transcript at that moment, and the hairline under the pointer says
              when that was before you press. */}
          <Card className="mt-6 px-5 pb-4 pt-7">
            <ConversationContour
              contour={storedContour}
              height={92}
              label={contourLabel(storedContour, t)}
              onPick={(time) => {
                const segment = momentSegment({ at: time }, selectedSegments);
                openTurn(segment?.id != null ? String(segment.id) : null);
              }}
              pickLabel={(time) => clock(Math.max(0, time - (storedContour.start ?? time)))}
            />
            <ContourLegend contour={storedContour} className="mt-4" />
            {/* Who did the talking, once Finish has told the voices apart. A
                speaker in its legend is also the way into their turns. */}
            <TalkTime
              talk={talk}
              selected={shownSpeaker?.key ?? null}
              onSelect={selectSpeaker}
              className="mt-4"
            />
          </Card>

          <Tabs
            value={tab}
            onValueChange={(value) => setTab(value as DetailTab)}
            className="mt-8 gap-5"
          >
            <TabsList>
              {(["summary", "transcript", "connections"] as DetailTab[]).map((item) => (
                <TabsTrigger key={item} value={item}>
                  {t(`oats.intelligence.tabs.${item}`)}
                </TabsTrigger>
              ))}
            </TabsList>

            {/* Certain first, inferred second: what the reader marked, then what
                was asked and how it came out, and only then the model's prose. */}
            <TabsContent value="summary" className="flex flex-col gap-4">
              <MarkedMoments
                note={selected}
                moments={selectedMoments}
                segments={selectedSegments}
                onOpenTurn={openTurn}
              />
              <ConversationReview events={events} topics={selectedTopics} onOpenTurn={openTurn} />
              {/* The summary is markdown — the pipeline emits headings and bold.
                  Without one, the page says why, and when it will be written:
                  it starts by itself, so the only press left is after a
                  failure, or to choose a model when there is none. */}
              {summaryState === "summary" ? (
                <MarkdownRenderer
                  content={selected.enhanced_content ?? ""}
                  className="max-w-[70ch] pt-2 text-[15px] leading-7 text-foreground"
                />
              ) : summaryState === "checking" ? null : summaryState === "preparing" ||
                summaryState === "starting" ? (
                // While it is written: what is happening, then the shape of the
                // paragraph it will become. Still under reduced motion.
                <div role="status" className="flex max-w-[70ch] flex-col gap-3 pt-2">
                  <p className="flex items-center gap-2 text-[13px] text-muted-foreground">
                    <Sparkles aria-hidden="true" className="size-4 shrink-0 text-brand-ink" />
                    {t("oats.intelligence.preparing")}
                  </p>
                  <div aria-hidden="true" className="flex flex-col gap-2.5">
                    <div className="h-3 w-11/12 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                    <div className="h-3 w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
                    <div className="h-3 w-3/5 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                  </div>
                </div>
              ) : (
                <>
                  <div
                    role="status"
                    // A download's percent changes every few seconds: read where it
                    // stands, not announced at each step.
                    aria-live={summaryState === "downloading" ? "off" : undefined}
                    className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-border bg-muted/40 px-4 py-3 text-[13px] leading-5 text-muted-foreground"
                  >
                    <Sparkles aria-hidden="true" className="size-4 shrink-0" />
                    <p className="min-w-0 flex-1">
                      {summaryState === "failed"
                        ? t("oats.intelligence.summaryFailed", { reason: summaryFailure })
                        : summaryState === "too-long"
                          ? t("oats.intelligence.summaryTooLong")
                          : summaryState === "output-limit"
                            ? t("oats.intelligence.summaryOutputLimit")
                            : summaryState === "downloading"
                              ? t("oats.intelligence.summaryAfterDownload", {
                                  model: localModelName(writingModel),
                                  percent: writingDownload,
                                })
                              : summaryState === "needs-model"
                                ? t("oats.intelligence.needsSummaryModel")
                                : summaryState === "recording"
                                  ? t("oats.intelligence.summaryAfterRecording")
                                  : summaryState === "after-recording"
                                    ? t("oats.intelligence.summaryWhenRecordingEnds")
                                    : t("oats.intelligence.notSummarized")}
                    </p>
                    {summaryState === "needs-model" && (
                      <Button
                        size="sm"
                        onClick={() =>
                          window.dispatchEvent(
                            new CustomEvent("oats-open-settings", { detail: "models" })
                          )
                        }
                      >
                        {t("oats.intelligence.setUpModel")}
                      </Button>
                    )}
                    {summaryState === "failed" && (
                      <Button size="sm" onClick={() => void summarizeLater(selected, t)}>
                        <Sparkles aria-hidden="true" />
                        {t("oats.intelligence.summarizeAgain")}
                      </Button>
                    )}
                    {/* Asking the model on this Mac again would fail the same way:
                      the way forward is a writing model with an API key. */}
                    {(summaryState === "too-long" || summaryState === "output-limit") && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          window.dispatchEvent(
                            new CustomEvent("oats-open-settings", { detail: "models" })
                          )
                        }
                      >
                        {t("oats.settings.pages.models.title")}
                      </Button>
                    )}
                  </div>
                  {/* The conversation went on and its new summary failed: the
                    earlier one still says what the first part was about. */}
                  {selected.enhanced_content ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-[13px] text-muted-foreground">
                        {t("oats.intelligence.summaryEarlier")}
                      </p>
                      <MarkdownRenderer
                        content={selected.enhanced_content}
                        className="max-w-[70ch] text-[15px] leading-7 text-foreground"
                      />
                    </div>
                  ) : null}
                </>
              )}
            </TabsContent>

            <TabsContent value="transcript">
              {shownSpeaker && (
                <ShownSpeaker
                  label={speakerText(shownSpeaker.segment, t)}
                  onEveryone={() => setSpeakerFilter(null)}
                />
              )}
              {finding !== null && (
                // Find in this conversation. It stays at the top of the scroll
                // while you step through the matches.
                <div className="sticky top-0 z-10 -mx-1 mb-4 bg-background px-1 pb-2 pt-1">
                  <div className="flex h-9 items-center gap-0.5 rounded-md border border-input bg-background pl-2.5 pr-1 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/20">
                    <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <input
                      ref={findInputRef}
                      // Mounting is the first open, and the frame callback in
                      // the `oats-find` handler runs before this commits; it only
                      // covers a second `/` while the bar is already open.
                      autoFocus
                      type="text"
                      value={finding}
                      onChange={(event) => setFinding(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setFinding(null);
                        } else if (event.key === "Enter" && shownFindCount > 0) {
                          event.preventDefault();
                          setFindAt(
                            (at) =>
                              (at + (event.shiftKey ? shownFindCount - 1 : 1)) % shownFindCount
                          );
                        }
                      }}
                      aria-label={t("oats.find.label")}
                      placeholder={t("oats.find.label")}
                      autoComplete="off"
                      spellCheck={false}
                      className="h-full min-w-0 flex-1 bg-transparent px-2 text-sm text-foreground outline-none placeholder:text-muted-foreground"
                    />
                    <span
                      aria-live="polite"
                      className="shrink-0 px-1.5 text-xs tabular-nums text-muted-foreground"
                    >
                      {findQuery
                        ? shownFindCount
                          ? t("oats.find.count", { current: findAt + 1, total: shownFindCount })
                          : t("oats.find.none")
                        : ""}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7"
                      aria-label={t("oats.find.previous")}
                      disabled={!shownFindCount}
                      onClick={() => setFindAt((at) => (at + shownFindCount - 1) % shownFindCount)}
                    >
                      <ChevronUp aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7"
                      aria-label={t("oats.find.next")}
                      disabled={!shownFindCount}
                      onClick={() => setFindAt((at) => (at + 1) % shownFindCount)}
                    >
                      <ChevronDown aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7"
                      aria-label={t("oats.find.close")}
                      onClick={() => setFinding(null)}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              )}
              <TranscriptView
                renderPassageAction={(segmentId, textRoot) => (
                  <SavePassageButton
                    source={{ noteId: selected.id, segmentId }}
                    textRoot={textRoot}
                  />
                )}
                segments={selectedSegments}
                fallback={
                  selectedSegments.length
                    ? ""
                    : transcriptText(selected.transcript, t) || t("oats.intelligence.noTranscript")
                }
                query={findQuery || query}
                scrollToId={landedOnSegment}
                events={events}
                moments={selectedMoments}
                currentMatch={findQuery && shownFindCount ? findAt : null}
                speaker={shownSpeaker?.key ?? null}
                onRenameSpeaker={(speaker, name) => void renameSpeaker(speaker, name)}
              />
            </TabsContent>

            <TabsContent value="connections">
              <ConnectionsView
                key={selected.id}
                note={selected}
                events={events}
                onReload={reload}
              />
            </TabsContent>
          </Tabs>
        </div>
      </section>
    );
  }

  const openResult = (note: NoteItem) => {
    setSelectedId(note.id);
    // A result the list does not hold (an older conversation recall found) is
    // kept here, or the reading view would open the newest one in its place.
    if (!notes.some((held) => held.id === note.id)) setOpenedNote(note);
    setTab(matchedTab(note, query, t));
    setLandedOnSegment(findExcerpt(note, query)?.segmentId ?? null);
    setReading(true);
  };

  // List and Global are two ways to see the same conversations, and the choice
  // between them is one of the few drawn with character (DESIGN.md §2). Its row
  // stays while the view under it changes, so the indicator slides from one
  // choice to the other, and only the view under it arrives again. The board is
  // as wide as the window, so in Global the row widens with it and its edges
  // line up with the board's, in the frame's own 280 ms.
  return (
    <section
      key="browse"
      className="oats-surface relative flex min-h-0 flex-1 flex-col overflow-y-auto"
    >
      <div
        className={cn(
          "oats-enter mx-auto flex w-full shrink-0 items-center gap-2 pt-6",
          "transition-[max-width,padding] duration-[var(--motion-frame)] ease-[var(--ease-oats)] motion-reduce:transition-none",
          view === "global" ? "max-w-full px-[var(--board-inset,24px)]" : "max-w-3xl px-8"
        )}
      >
        {view === "global" ? (
          <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold tracking-[-0.02em]">
            {t("oats.global.title")}
          </h1>
        ) : (
          // Search is always here, from the first conversation: "what did that
          // candidate say about equity?" is the reason to keep a record at all.
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchInputRef}
              type="search"
              aria-label={t("oats.intelligence.searchPlaceholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholder={t("oats.intelligence.searchPlaceholder")}
              className="peer pl-8 pr-9"
            />
            {!query && (
              <Kbd
                aria-hidden="true"
                className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 peer-focus:hidden"
              >
                /
              </Kbd>
            )}
          </div>
        )}
        {notes.length > 0 && (
          <ViewSwitch<"list" | "global">
            aria-label={t("oats.global.view.label")}
            value={view}
            onValueChange={setView}
            options={[
              { value: "list", label: t("oats.global.view.list"), icon: List },
              { value: "global", label: t("oats.global.view.global"), icon: Waypoints },
            ]}
          />
        )}
        <LibraryMenu query={query} />
      </div>

      {view === "global" ? (
        <div
          key="global"
          ref={globalColumn}
          className="oats-enter relative mt-4 flex min-h-0 flex-1 flex-col"
        >
          <GlobalConversations
            onOpen={(noteId, segmentId) => void library.openSource(noteId, segmentId)}
          />
        </div>
      ) : (
        <div key="list" ref={listColumn} className="oats-enter mx-auto w-full max-w-3xl px-8 pb-16">
          <LibraryFilters query={query} />
          {library.criteria !== null ? (
            <LibraryFilteredResults query={query} />
          ) : (
            <>
              {/* Its line is kept while there is a query, so the list below does not
              move when a receipt arrives or changes. */}
              {searched && (
                <p className="mt-2 h-4 px-0.5 text-xs leading-4 text-muted-foreground tabular-nums">
                  {awaitingOlder && olderSlow
                    ? t("oats.intelligence.search.searchingOlder")
                    : receipt &&
                      t("oats.intelligence.search.receipt", {
                        matches: t("oats.intelligence.search.matches", { count: receipt.matches }),
                        conversations: t("oats.intelligence.search.conversations", {
                          count: receipt.conversations,
                        }),
                        duration: formatSearchDuration(receipt.ms, i18n.language),
                      })}
                </p>
              )}
              {searched && olderFailed && (
                <div
                  role="alert"
                  className="mt-3 flex items-center gap-2.5 rounded-lg border border-warning/30 bg-warning/5 px-3.5 py-2.5 text-[13px] leading-5 text-foreground"
                >
                  <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-warning" />
                  <span className="min-w-0 flex-1">
                    {t("oats.intelligence.search.olderFailed")}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setOlderRetry((n) => n + 1);
                      // This alert goes while the scan runs again, and the search
                      // box is where its answer is read.
                      searchInputRef.current?.focus();
                    }}
                  >
                    {t("oats.intelligence.search.retry")}
                  </Button>
                </div>
              )}
              {/* The result, announced. A screen-reader user who types should not have
              to tab into the list to learn whether anything matched. */}
              <p aria-live="polite" role="status" className="sr-only">
                {/* Literal matches first, then the related ones; "only related" only
                when there are related results to speak of, so assistive output
                never claims a match the screen does not show. */}
                {!query.trim()
                  ? ""
                  : literalNotes.length
                    ? // The count is the *literal* matches, not the row count.
                      `${t("oats.intelligence.searchResults", { count: literalNotes.length })}.${
                        recalled.length > literalNotes.length
                          ? ` ${t("oats.intelligence.plusRelated", {
                              count: recalled.length - literalNotes.length,
                            })}.`
                          : ""
                      }`
                    : // Older conversations are still being read, or could not be:
                      // saying nothing matches would be a claim about them. A failure
                      // is announced by its own alert.
                      awaitingOlder || olderFailed
                      ? ""
                      : recalled.length
                        ? t("oats.intelligence.onlyRelated")
                        : t("oats.intelligence.noMatches")}
              </p>

              {/* With no literal hit, every row below is the index's guess, and the
              page says so before the reader takes them as findings. */}
              {query.trim() &&
                !literalNotes.length &&
                !awaitingOlder &&
                !olderFailed &&
                recalled.length > 0 && (
                  <p className="mt-3 flex items-start gap-2 text-[13px] leading-5 text-muted-foreground">
                    <Info aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    {t("oats.intelligence.onlyRelated")}
                  </p>
                )}

              {!visibleNotes.length ? (
                // Older conversations are still being read: say nothing yet, rather
                // than "Nothing matches that" a moment before a match arrives.
                awaitingOlder || olderFailed ? null : query.trim() ? (
                  <EmptyState
                    icon={SearchX}
                    title={t("oats.intelligence.noMatches")}
                    description={t("oats.intelligence.noMatchesHint")}
                  />
                ) : (
                  <EmptyState
                    icon={MessagesSquare}
                    title={t("oats.intelligence.empty")}
                    description={t("oats.intelligence.emptyDescription")}
                    action={
                      <div className="flex flex-col items-center gap-6">
                        <StartRecordingButton />
                        <ExampleOffer layout="stacked" />
                      </div>
                    }
                  />
                )
              ) : query.trim() ? (
                // Ranked, not dated: literal matches first, then the related ones, and
                // a date heading between them would break that order.
                <Card className="mt-3 gap-0 overflow-hidden">
                  <ul className="divide-y divide-border">
                    {recalled.map(({ note, related }) => (
                      <ConversationRow
                        key={note.id}
                        note={note}
                        query={query}
                        related={related}
                        onOpen={() => openResult(note)}
                      />
                    ))}
                  </ul>
                </Card>
              ) : (
                dayGroups.map((group) => (
                  <section key={group.key} aria-label={group.label} className="mt-6">
                    <h2 className="mb-2 px-1 text-xs font-medium text-muted-foreground">
                      {group.label}
                    </h2>
                    <Card className="gap-0 overflow-hidden">
                      <ul className="divide-y divide-border">
                        {group.notes.map((note) => (
                          <ConversationRow
                            key={note.id}
                            note={note}
                            query=""
                            related={false}
                            timeOnly
                            onOpen={() => openResult(note)}
                          />
                        ))}
                      </ul>
                    </Card>
                  </section>
                ))
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * A note's searchable text, folded once per note object.
 *
 * The filter runs on every keystroke over every conversation, and folding —
 * NFD, drop the marks, lowercase — over a hundred transcripts each time would
 * be the same work repeated for an answer that has not changed. A note object
 * is replaced whenever the note is, so a stale fold cannot outlive its text.
 *
 * What is searched is `recallText`, the same function the main process runs
 * over the conversations this list does not hold: the words of every turn and
 * who said them, never the JSON keys they are stored under.
 */
const foldedNotes = new WeakMap<NoteItem, string>();
function foldedNote(note: NoteItem): string {
  let folded = foldedNotes.get(note);
  if (folded === undefined) {
    folded = foldText(recallText(note));
    foldedNotes.set(note, folded);
  }
  return folded;
}

/** Which tab to open a search result on. The rule itself is in `conversationSearch`. */
function matchedTab(note: NoteItem, query: string, t: TFunction): DetailTab {
  return matchTarget(
    {
      title: note.title,
      summary: note.enhanced_content,
      transcript: transcriptText(note.transcript, t),
    },
    query
  );
}

/**
 * The moments the reader marked, quoted.
 *
 * Each is the words being said when "Mark" was pressed — a place in the
 * record, so pressing it opens the transcript there — with the time, and a note
 * that can be added here, afterwards, where there is time to write one. Nothing
 * to type during the conversation was the whole point of the mark.
 */
function MarkedMoments({
  note,
  moments,
  segments,
  onOpenTurn,
}: {
  note: NoteItem;
  moments: { id: string; at: number; note: string }[];
  segments: TranscriptSegment[];
  onOpenTurn: (segmentId: string | null) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => setEditing(null), [note.id]);
  if (!moments.length) return null;
  const startedAt =
    segments.find((segment) => Number.isFinite(segment.timestamp))?.timestamp ?? moments[0].at;

  const write = async (next: { id: string; at: number; note: string }[]) => {
    if (JSON.stringify(next) === JSON.stringify(moments)) return;
    await window.electronAPI?.updateNote?.(note.id, { conversation_marks: JSON.stringify(next) });
    await initializeNotes("meeting", 100);
  };
  const save = async (id: string, text: string) => {
    setEditing(null);
    await write(setMomentNote(moments, id, text));
  };

  return (
    <Card className="gap-0 overflow-hidden">
      <CardHeader className="flex-row items-center justify-between pb-4">
        <CardTitle>{t("oats.review.markedTitle")}</CardTitle>
        <Badge className="tabular-nums">{moments.length}</Badge>
      </CardHeader>
      <ul className="divide-y divide-border border-t border-border">
        {moments.map((moment) => {
          const segment = momentSegment(moment, segments);
          const time = clock(Math.max(0, moment.at - (startedAt as number)));
          return (
            <li key={moment.id} className="group flex items-start gap-3 px-5 py-3">
              <Bookmark aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <span className="block text-xs tabular-nums leading-6 text-muted-foreground">
                  {time}
                </span>
                {/* The words being said when Mark was pressed: a place in the
                    record, so pressing them opens the transcript there. */}
                <button
                  type="button"
                  onClick={() => onOpenTurn(segment?.id != null ? String(segment.id) : null)}
                  disabled={!segment}
                  className={cn(
                    "line-clamp-2 w-full rounded-sm text-left text-sm leading-6 text-foreground outline-none",
                    "focus-visible:ring-[3px] focus-visible:ring-ring/50",
                    segment
                      ? "decoration-muted-foreground/50 underline-offset-4 hover:underline"
                      : "cursor-default"
                  )}
                >
                  {segment ? String(segment.text ?? "").trim() : time}
                </button>
                {editing === moment.id ? (
                  <Input
                    autoFocus
                    defaultValue={moment.note}
                    maxLength={280}
                    aria-label={t("oats.review.noteLabel", { time })}
                    placeholder={t("oats.review.addNote")}
                    spellCheck
                    onBlur={(event) => void save(moment.id, event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                      if (event.key === "Escape") setEditing(null);
                    }}
                    className="mt-2 h-8 text-[13px]"
                  />
                ) : moment.note ? (
                  // The reader's own words. Pressing them edits them.
                  <button
                    type="button"
                    onClick={() => setEditing(moment.id)}
                    aria-label={t("oats.review.noteLabel", { time })}
                    className="mt-1 flex max-w-full items-start gap-1.5 rounded-sm text-left text-[13px] leading-5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  >
                    <StickyNote aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                    <span className="min-w-0">{moment.note}</span>
                  </button>
                ) : null}
              </div>
              {/* Row actions, on hover or focus: add a note, or take back a mark
                  pressed by mistake. A mark is a highlight, not evidence, so
                  removing it does not ask twice. */}
              {editing !== moment.id && (
                <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                  {!moment.note && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("oats.review.noteLabel", { time })}
                      title={t("oats.review.addNote")}
                      onClick={() => setEditing(moment.id)}
                    >
                      <MessageSquarePlus aria-hidden="true" />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("oats.review.removeMarkLabel", { time })}
                    title={t("oats.review.removeMark")}
                    onClick={() => void write(removeMoment(moments, moment.id))}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/**
 * Copy it, export it, file it, or delete it.
 *
 * Whatever is being read is what leaves: the transcript tab copies and exports
 * the transcript, the other two the summary, because that is what is on the
 * screen. The tooltip and the accessible name say which.
 *
 * Saving to the vault appears only once a vault folder has been chosen, and it
 * says whether it worked — a write that quietly did nothing is the failure this
 * product does not accept. Moving it to a group says so the same way.
 */
function ConversationActions({
  note,
  tab,
  events,
  onDeleted,
}: {
  note: NoteItem;
  tab: DetailTab;
  /** The conversation's question events, for the open questions Save writes. */
  events: ConversationEvent[];
  onDeleted: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const vaultPath = useSettingsStore((state) => state.obsidianVaultPath);
  // null when idle, true once it landed, false when the write was refused.
  const [filed, setFiled] = useState<boolean | null>(null);
  // "New group…" names a group in a dialog, opened as Delete's is; a move says
  // where the conversation went, the way the vault says it saved.
  const [naming, setNaming] = useState(false);
  const [moved, setMoved] = useState<GroupMove | null>(null);
  const transcript = tab === "transcript";
  const copyLabel = transcript
    ? t("oats.intelligence.copyTranscript")
    : t("oats.intelligence.copySummary");
  const exportLabel = transcript
    ? t("oats.intelligence.exportTranscript")
    : t("oats.intelligence.exportSummary");
  // Find has a key and no button, so the menu names it, the way macOS menus do.
  // Chosen here, the menu leaves the focus to the find line it opens instead of
  // taking it back to its own button.
  const findKeys = useMemo(() => {
    const platform = getCachedPlatform();
    return {
      label: formatHotkey("CommandOrControl+F", platform),
      aria: ariaKeyShortcuts("CommandOrControl+F", platform),
    };
  }, []);
  const findChosen = useRef(false);
  // Delete asks in a dialog, opened once the menu has closed (see
  // ui/dropdown-menu.tsx). When the dialog closes, the focus goes back to the
  // menu's button. The menu takes a moment to close, so the dialog opens only if
  // the same conversation is still on screen.
  const moreButton = useRef<HTMLButtonElement>(null);
  const shownId = useRef(note.id);

  // Whatever is being read is what leaves. The transcript tab copies the
  // transcript with the screen's speaker labels; the other two copy exactly what
  // Export writes from them — the title, the marks, the open questions and the
  // summary — so the clipboard and the saved file are one document.
  const payload = () =>
    transcript ? transcriptText(note.transcript, t) : readingExport({ note, events, t });

  useEffect(() => {
    shownId.current = note.id;
    setConfirming(false);
    setNaming(false);
  }, [note.id]);
  useEffect(() => setFiled(null), [note.id]);
  useEffect(() => setMoved(null), [note.id]);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (moved === null) return undefined;
    const timer = setTimeout(() => setMoved(null), 2500);
    return () => clearTimeout(timer);
  }, [moved]);
  useEffect(() => {
    if (filed === null) return undefined;
    const timer = setTimeout(() => setFiled(null), 2500);
    return () => clearTimeout(timer);
  }, [filed]);

  const copy = async () => {
    const text = payload();
    if (!text.trim()) return;
    await window.electronAPI?.writeClipboard?.(text);
    setCopied(true);
  };

  const exportFile = () => {
    if (transcript) void window.electronAPI?.exportTranscript?.(note.id, "txt");
    else void window.electronAPI?.exportNote?.(note.id, "md");
  };

  // Every conversation files itself once the vault is set, so this is for the
  // ones recorded before it was.
  const file = async () => {
    const result = await window.electronAPI?.exportNoteToVault?.(note.id);
    setFiled(Boolean(result?.success));
  };

  return (
    <div className="flex shrink-0 items-center gap-2">
      {filed !== null && (
        <span
          role="status"
          className={cn(
            "flex items-center gap-1.5 text-[13px]",
            filed ? "text-muted-foreground" : "text-destructive"
          )}
        >
          {filed ? (
            <Check aria-hidden="true" className="size-4" />
          ) : (
            <AlertTriangle aria-hidden="true" className="size-4" />
          )}
          {filed ? t("oats.intelligence.vaultSaved") : t("oats.intelligence.vaultFailed")}
        </span>
      )}
      {moved !== null && (
        <span
          role="status"
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-[13px]",
            moved.ok ? "text-muted-foreground" : "text-destructive"
          )}
        >
          {moved.ok ? (
            <Check aria-hidden="true" className="size-4 shrink-0" />
          ) : (
            <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
          )}
          <span className="max-w-48 truncate">
            {!moved.ok
              ? t("oats.groups.moveFailed")
              : moved.group
                ? t("oats.groups.movedTo", { group: moved.group })
                : t("oats.groups.movedOut")}
          </span>
        </span>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="outline" size="sm" aria-label={copyLabel} onClick={() => void copy()}>
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied ? t("oats.intelligence.copied") : t("oats.intelligence.copy")}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{copyLabel}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="outline" size="sm" aria-label={exportLabel} onClick={exportFile}>
            <Download aria-hidden="true" />
            {t("oats.intelligence.export")}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{exportLabel}</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            ref={moreButton}
            variant="ghost"
            size="icon-sm"
            aria-label={t("oats.intelligence.more")}
          >
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-48"
          onCloseAutoFocus={(event) => {
            if (!findChosen.current) return;
            findChosen.current = false;
            event.preventDefault();
          }}
        >
          <DropdownMenuItem
            aria-keyshortcuts={findKeys.aria}
            onSelect={() => {
              findChosen.current = true;
              window.dispatchEvent(new Event("oats-find"));
            }}
          >
            <Search aria-hidden="true" />
            {t("oats.find.label")}
            <DropdownMenuShortcut>{findKeys.label}</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <MoveToGroupMenu
            note={note}
            onMoved={setMoved}
            onNewGroup={() => {
              if (shownId.current === note.id) setNaming(true);
            }}
          />
          <CompareMenuItem noteId={note.id} returnTo={() => moreButton.current} />
          {vaultPath && (
            <DropdownMenuItem onSelect={() => void file()}>
              <Vault aria-hidden="true" />
              {t("oats.intelligence.vaultAction")}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelectAfterClose={() => {
              if (shownId.current === note.id) setConfirming(true);
            }}
          >
            <Trash2 aria-hidden="true" />
            {t("oats.intelligence.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Deleting a conversation is the one irreversible thing in the product,
          so it asks, and the safe answer has the focus. */}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("oats.intelligence.deleteConfirm")}
        description={t("oats.intelligence.deleteDescription")}
        confirmText={t("oats.intelligence.deleteYes")}
        cancelText={t("common.cancel")}
        variant="destructive"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          moreButton.current?.focus();
        }}
        onConfirm={() => {
          void (async () => {
            await window.electronAPI?.deleteNote?.(note.id);
            await onDeleted();
          })();
        }}
      />
      <NewGroupDialog
        open={naming}
        onOpenChange={setNaming}
        noteId={note.id}
        onMoved={setMoved}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          moreButton.current?.focus();
        }}
      />
    </div>
  );
}

/** Back to where the reader came from, named, the way a desktop app says it. */
function BackButton({ onClick, label }: { onClick: () => void; label: string }) {
  const { t } = useTranslation();
  // Escape steps back on this surface (the Intelligence keys), and says so here.
  return (
    <ShortcutTooltip label={t("oats.shell.back")} keys="Esc" align="start">
      <Button
        variant="ghost"
        size="sm"
        onClick={onClick}
        aria-keyshortcuts="Escape"
        className="-ml-2.5 text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft aria-hidden="true" />
        {label}
      </Button>
    </ShortcutTooltip>
  );
}

/** One fact about a record, with the icon that says which fact it is. */
function MetaItem({
  icon: Icon,
  children,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;
  children: React.ReactNode;
}) {
  return (
    <span className="flex items-center gap-1.5 tabular-nums">
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </span>
  );
}

/**
 * How the questions came out: how many were asked, then each outcome that
 * occurred with its count and its mark. Counted from the stored events by the
 * rule the transcript's margin marks use, so the line and the marks agree.
 * A conversation with no questions shows nothing, not "0 questions".
 */
function QuestionOutcomes({ events }: { events: ConversationEvent[] }) {
  const { t } = useTranslation();
  const tally = useMemo(() => questionOutcomes(events), [events]);
  if (!tally.total) return null;
  return (
    <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] tabular-nums text-muted-foreground">
      <li className="font-medium text-foreground">
        {t("oats.intelligence.outcomes.questions", { count: tally.total })}
      </li>
      {tally.outcomes.map(({ outcome, count }) => {
        // No verdict is the transcript's `asked`: an empty ring.
        const state = (outcome === "open" ? "asked" : outcome) as QuestionOutcome;
        return (
          <li key={outcome} className="flex items-center gap-1.5">
            <StateMark state={state} className="" />
            {t("oats.intelligence.outcomes.item", {
              count,
              outcome: t(`questionCard.state.${state}`),
            })}
          </li>
        );
      })}
    </ul>
  );
}

/** The record action, from a page that has nothing to show without it. */
function StartRecordingButton() {
  const { t } = useTranslation();
  const conversationKey = useSettingsStore((state) => state.conversationKey);
  const shortcut = useMemo(
    () => formatHotkey(conversationKey, getCachedPlatform()),
    [conversationKey]
  );
  return (
    <div className="flex flex-col items-center gap-3">
      <Button
        className="oats-cta"
        onClick={() => void window.electronAPI?.requestToggleConversation?.()}
      >
        <span aria-hidden="true" className="size-2 rounded-full bg-current" />
        {t("oats.conversation.start")}
      </Button>
      {shortcut && (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Kbd>{shortcut}</Kbd>
          {t("oats.conversation.shortcutAnywhere")}
        </span>
      )}
    </div>
  );
}

/** An empty page that says what would be here, and how to fill it. */
function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" }>;
  title: string;
  description?: string | null;
  action?: React.ReactNode;
}) {
  return (
    <div className="mt-20 flex flex-col items-center text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-muted">
        <Icon aria-hidden="true" className="size-5 text-muted-foreground" />
      </div>
      <p className="mt-4 text-sm font-medium text-foreground">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-[13px] leading-5 text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

/**
 * One conversation in the list: its name, when, what it was about, and its
 * shape. The same row the Home page's recent list uses, plus the contour — so
 * two conversations of the same length and title still look different here,
 * because this is drawn from what was said in them.
 */
function ConversationRow({
  note,
  query,
  related,
  timeOnly = false,
  onOpen,
}: {
  note: NoteItem;
  query: string;
  related: boolean;
  /** Under a day heading the day is already said, so the row gives the time. */
  timeOnly?: boolean;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const marked = useMemo(
    () => parseMoments(note.conversation_marks ?? null).length,
    [note.conversation_marks]
  );
  const when = timeOnly
    ? ledgerTime(note.created_at, { locale: i18n.language })
    : ledgerDate(note.created_at, { locale: i18n.language });
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          "flex w-full flex-col gap-1 px-5 py-3.5 text-left transition-colors hover:bg-muted/60",
          "outline-none focus-visible:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50"
        )}
      >
        <span className="flex items-baseline gap-4">
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-foreground">
              {note.title || t("oats.untitled")}
            </span>
            <ExampleBadge note={note} />
            <OpenQuestions count={note.open_questions} />
            {marked > 0 && (
              <span className="flex shrink-0 items-center gap-1 self-center text-xs tabular-nums text-muted-foreground">
                <Bookmark aria-hidden="true" className="size-3" />
                <span aria-hidden="true">{marked}</span>
                <span className="sr-only">
                  {t("oats.intelligence.markedCount", { count: marked })}
                </span>
              </span>
            )}
          </span>
          <span className="shrink-0 text-[13px] tabular-nums text-muted-foreground">{when}</span>
        </span>
        <span className="flex items-center gap-6">
          <RecallExcerpt note={note} query={query} related={related} />
          <NoteContourStrip note={note} />
        </span>
      </button>
    </li>
  );
}

/**
 * How many questions a conversation left open, beside its title: the empty
 * ring the question marks use for no verdict, and a count. Stored at Finish
 * (`notes.open_questions`), so a row draws it without reading the events.
 * Nothing when none were left open, or for a conversation finished before the
 * count was kept.
 */
function OpenQuestions({ count }: { count: number | null | undefined }) {
  const { t } = useTranslation();
  if (!count || count < 1) return null;
  const said = t("oats.intelligence.openQuestions", { count });
  return (
    <span
      title={said}
      className="flex shrink-0 items-center gap-1 self-center text-xs tabular-nums text-muted-foreground"
    >
      <StateMark state="asked" className="" />
      <span aria-hidden="true">{t("oats.intelligence.openCount", { count })}</span>
      <span className="sr-only">{said}</span>
    </span>
  );
}

/**
 * One search result's evidence line.
 *
 * With no query this is the ordinary preview. With one it is the passage that
 * matched, marked, under a label saying where it came from — "these are the
 * words that were spoken" and "this is what a model wrote" are different claims,
 * and a tool whose premise is evidence may not present them identically.
 *
 * `related` is the weakest claim on the page: the vector index thinks this
 * conversation is about your question, and nothing in it literally matched.
 */
function RecallExcerpt({
  note,
  query,
  related,
}: {
  note: NoteItem;
  query: string;
  related: boolean;
}) {
  const { t } = useTranslation();
  const excerpt = useMemo(() => (query.trim() ? findExcerpt(note, query) : null), [note, query]);

  if (!excerpt) {
    return (
      <span className="line-clamp-1 min-w-0 flex-1 text-[13px] leading-5 text-muted-foreground">
        {related && (
          <Badge variant="outline" className="mr-1.5 py-0">
            {t("oats.intelligence.matchRelated")}
            <span className="sr-only">: </span>
          </Badge>
        )}
        {plainPreview(note.enhanced_content) ||
          transcriptText(note.transcript, t) ||
          t("oats.intelligence.processing")}
      </span>
    );
  }

  const source = t(`oats.intelligence.match.${excerpt.source}`);
  return (
    <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-5 text-muted-foreground">
      {/* Where it came from, and how far in: a result that says what was said
          but not when leaves you to find it again by eye. One text node, so a
          screen reader and the clipboard read "Said 12:04: …". */}
      <Badge className="mr-1.5 py-0 tabular-nums">
        {excerpt.offsetMs !== undefined ? `${source} ${clock(excerpt.offsetMs)}` : source}
        <span className="sr-only">: </span>
      </Badge>
      {excerpt.prefixed && "…"}
      {excerpt.before}
      <mark className="rounded-sm bg-highlight px-0.5 text-foreground">{excerpt.match}</mark>
      {excerpt.after}
      {excerpt.suffixed && "…"}
    </span>
  );
}

function NoteContourStrip({ note }: { note: NoteItem }) {
  // Only the rows you can see are drawn.
  //
  // The list loads a hundred conversations, and drawing a hundred strips on open
  // cost 263ms and three long tasks at DPR 2, with 18.9MB of canvas backing
  // store then retained for the life of the process. Each row parses its own
  // transcript to build its geometry, so the parse is behind the same gate.
  //
  // Once a row has been seen it stays drawn: re-drawing on every scroll reversal
  // would trade a one-off cost for a permanent one.
  const box = useRef<HTMLSpanElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = box.current;
    if (!element || seen) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setSeen(true);
      },
      // A screen of lead time, so a strip is drawn before it is scrolled to.
      { rootMargin: "400px" }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen]);

  // The box is reserved at the strip's size so revealing one does not reflow
  // the row. A note with no transcript has no strip and never will.
  if (typeof note.transcript !== "string" || note.transcript.length < 3) return null;
  return (
    <span ref={box} className="flex h-4 min-w-[8.5rem] shrink-0 items-center justify-end gap-2">
      {seen && <LoadedContourStrip note={note} />}
    </span>
  );
}

/**
 * A conversation's contour as a sparkline, and how long it ran.
 *
 * Every strip is drawn to the same width whatever the conversation's length, so
 * the strip alone cannot say which ran longer; its length is written beside it.
 */
function LoadedContourStrip({ note }: { note: NoteItem }) {
  const { i18n } = useTranslation();
  const segments = useMemo(() => parseSegments(note.transcript), [note.transcript]);
  const strip = useContourStrip(segments, NO_EVENTS, note.conversation_loudness ?? null);
  if (strip.empty) return null;
  const span = formatSpan(conversationSpanMs(segments), { locale: i18n.language });
  return (
    <>
      <ConversationContour contour={strip} className="w-20" height={16} showMarks={false} />
      {span && (
        <span className="min-w-12 shrink-0 whitespace-nowrap text-right text-[13px] tabular-nums text-muted-foreground">
          {span}
        </span>
      )}
    </>
  );
}

// Wraps the three Intelligence views so switching between them cross-fades, the
// same way the three surfaces do. The inner component reports which branch is
// live; this one only owns the transition.
function IntelligenceSurface() {
  // The view state lives here rather than inside IntelligenceViews so the branch
  // that is showing is owned in one place; the three branches are keyed, so each
  // change remounts and replays the enter animation.
  const [view, setView] = useState<"list" | "global">("list");
  const [reading, setReading] = useState(false);
  return (
    <IntelligenceViews view={view} setView={setView} reading={reading} setReading={setReading} />
  );
}

/** Settings: the page the sidebar has open, under its title. */
function SettingsSurface() {
  const { t } = useTranslation();
  // A page that is no longer listed (Dictation, with dictation off) draws as
  // General from the first frame; the shell then moves the sidebar there too.
  const requested = useSettingsNavStore((state) => state.page);
  const dictationEnabled = useSettingsStore((state) => state.dictationEnabled);
  const page = shownSettingsPage(requested, dictationEnabled);
  const entry = SETTINGS_PAGES.find((item) => item.id === page) ?? SETTINGS_PAGES[0];
  const scroller = useRef<HTMLElement | null>(null);
  const column = useFieldColumn("settings");
  // A new page starts at its top, not where the last one was scrolled to.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [page]);
  return (
    <section ref={scroller} className="oats-surface relative min-h-0 flex-1 overflow-y-auto">
      <div ref={column} className="mx-auto w-full max-w-2xl px-8 pb-16 pt-8">
        <SettingsPageHeader title={t(entry.title)} description={t(entry.description)} />
        <Suspense
          fallback={
            <p className="text-sm text-muted-foreground">{t("oats.settings.advancedLoading")}</p>
          }
        >
          <AdvancedSettings activeSection={page} />
        </Suspense>
      </div>
    </section>
  );
}

/**
 * The header's sidebar button, offered while focus on record applies
 * (`helpers/recordingFocus.mjs`). Its own component, so a tooltip opening
 * re-renders this button and not the whole frame, and the tooltip's state ends
 * with the recording.
 */
function SidebarButton({
  hidden,
  sidebar,
  sidebarId,
  onToggle,
}: {
  hidden: boolean;
  sidebar: React.RefObject<HTMLDivElement | null>;
  sidebarId: string;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const mac = getCachedPlatform() === "darwin";
  const shortcut = useMemo(() => formatHotkey("CommandOrControl+\\", getCachedPlatform()), []);
  const button = useRef<HTMLButtonElement | null>(null);
  const [tip, setTip] = useState(false);
  // An inert subtree cannot hold focus, so a sidebar that steps aside while it
  // has the keyboard (Enter on New recording) would drop it on the page. This
  // button takes it instead, quietly: the tooltip stays shut for that one
  // focus, so nothing is said or shown beyond the button itself.
  const handingFocus = useRef(false);
  useLayoutEffect(() => {
    if (!hidden) return;
    const active = document.activeElement;
    if (!active || !sidebar.current?.contains(active)) return;
    handingFocus.current = true;
    button.current?.focus();
    handingFocus.current = false;
  }, [hidden, sidebar]);
  return (
    <Tooltip open={tip} onOpenChange={(open) => setTip(open && !handingFocus.current)}>
      <TooltipTrigger asChild>
        <Button
          ref={button}
          variant="ghost"
          size="icon-sm"
          className="mr-2 text-muted-foreground"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          aria-label={t("oats.shell.sidebar")}
          aria-expanded={!hidden}
          aria-controls={sidebarId}
          aria-keyshortcuts={mac ? "Meta+\\" : "Control+\\"}
          onClick={onToggle}
        >
          <PanelLeft aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start">
        {hidden ? t("oats.shell.showSidebar") : t("oats.shell.hideSidebar")}
        <span className="ml-2 opacity-70">{shortcut}</span>
      </TooltipContent>
    </Tooltip>
  );
}

export default function OatsWorkspace() {
  const { t } = useTranslation();
  // The workspace shows only after setup: from here on, a Mac whose GPU
  // measured fast enough fetches Whisper Turbo (speechTier.mjs), and "On this
  // Mac" fetches its writing model when none is ready (writingTier.mjs).
  useSpeechUpgrade();
  useWritingModelDownload();
  // A conversation that finished before its writing model was ready, or whose
  // summary a quit cut off, is summarized once the model is ready
  // (stores/summaryQueueStore.ts).
  useSummaryQueue((note, route) => summarizeLater(note, t, route));
  const fieldMode = useSettingsStore((s) => s.uiMode) === "field";
  const [surface, setSurface] = useState<Surface>("conversation");
  // Whether the Conversations page is searching, as it reports it. Search in
  // the sidebar sets it at once, so the item lights on the click rather than
  // when the field takes focus two frames later.
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const onState = (event: Event) => setSearching(Boolean((event as CustomEvent<boolean>).detail));
    window.addEventListener("oats-search-state", onState);
    return () => window.removeEventListener("oats-search-state", onState);
  }, []);
  const nav = shellNav(surface, searching);
  const settingsPage = useSettingsNavStore((state) => state.page);
  const setSettingsPage = useSettingsNavStore((state) => state.setPage);
  // Turning dictation off removes the Dictation page; if it was open, General
  // takes its place in the sidebar as well as on screen.
  const dictationEnabled = useSettingsStore((s) => s.dictationEnabled);
  useEffect(() => {
    const shown = shownSettingsPage(settingsPage, dictationEnabled);
    if (shown !== settingsPage) setSettingsPage(shown);
  }, [settingsPage, dictationEnabled, setSettingsPage]);
  // Where "Back to app" returns to: the last screen that was not Settings.
  const lastSurface = useRef<Exclude<Surface, "settings">>("conversation");
  useEffect(() => {
    if (surface !== "settings") lastSurface.current = surface;
  }, [surface]);
  // Any screen can send you to a Settings page ("set up a summary model").
  useEffect(() => {
    const open = (event: Event) => {
      if (useMeetingRecordingStore.getState().isRecording) return;
      const page = (event as CustomEvent<unknown>).detail;
      if (isSettingsPageId(page)) setSettingsPage(page);
      setSurface("settings");
    };
    window.addEventListener("oats-open-settings", open);
    return () => window.removeEventListener("oats-open-settings", open);
  }, [setSettingsPage]);

  // Which surfaces have been opened at least once. A surface is built on first
  // visit and never torn down again — so the conversation lifecycle, once
  // started, cannot be unmounted by navigating, which is the whole point of the
  // stack below.
  const [visited, setVisited] = useState<Set<Surface>>(() => new Set<Surface>(["conversation"]));
  useEffect(() => {
    setVisited((previous) => {
      if (previous.has(surface)) return previous;
      const next = new Set(previous);
      next.add(surface);
      return next;
    });
  }, [surface]);

  // Who spoke, once the speaker pass over a stopped conversation finishes.
  // Mounted here, beside the other headless subscriptions, because the result
  // arrives minutes later on whichever surface is showing.
  useEffect(() => {
    const cleanup = window.electronAPI?.onConversationSpeakers?.(
      (payload) => void applyConversationSpeakers(payload)
    );
    return () => cleanup?.();
  }, []);

  // The vault path lives in the renderer's settings, but the write happens in
  // the main process on every note update — so main has to be told, on boot and
  // on every change. Same shape as `activation-mode-changed`.
  const vaultPathSetting = useSettingsStore((s) => s.obsidianVaultPath);
  const vaultEnabledSetting = useSettingsStore((s) => s.obsidianExportEnabled);
  useEffect(() => {
    void window.electronAPI?.configureObsidianVault?.({
      vaultPath: vaultPathSetting || null,
      enabled: vaultEnabledSetting,
    });
  }, [vaultPathSetting, vaultEnabledSetting]);

  // The context check's folder is indexed in main (contextService.js), which
  // has to be told the same way: on boot and on every change.
  const contextEnabledSetting = useSettingsStore((s) => s.contextCheckEnabled);
  const contextFolderSetting = useSettingsStore((s) => s.contextFolder);
  useEffect(() => {
    void window.electronAPI?.configureContext?.({
      folder: contextEnabledSetting && contextFolderSetting ? contextFolderSetting : null,
    });
  }, [contextEnabledSetting, contextFolderSetting]);

  // Opening a conversation from the Conversation surface's last-entry row.
  // Delegated rather than lifted into props for the same reason the recall
  // hotkey is: the shell owns `surface`, the row is three components down, and
  // threading a callback through would tie the composition to the shell.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const noteId = (event as CustomEvent<number>).detail;
      if (!Number.isFinite(noteId)) return;
      // Push *and* pull, which is the house pattern for exactly this
      // (CLAUDE.md, the `conversation-assist-ready` handshake and
      // `consume-pending-focus-search`). On a cold first visit Intelligence has
      // not mounted its listener yet, so a fired event lands on nothing: the
      // press navigated to the list and stopped there, and the row whose job is
      // to answer "did that save?" appeared to do nothing. The parked id is
      // consumed by Intelligence on mount, so the first press works like the
      // second.
      parkPendingNote(noteId);
      setSurface("intelligence");
      window.dispatchEvent(new CustomEvent("oats-select-note", { detail: noteId }));
    };
    window.addEventListener("oats-open-note", onOpen);
    return () => window.removeEventListener("oats-open-note", onOpen);
  }, []);

  useEffect(() => {
    const onShow = () => setSurface("intelligence");
    window.addEventListener("oats-show-conversations", onShow);
    return () => window.removeEventListener("oats-show-conversations", onShow);
  }, []);

  // The recall hotkey: from any application into cross-conversation search.
  // It works while recording, as the sidebar's Search does (DESIGN.md §1): the
  // recording surface stays mounted, so the conversation goes on. The focus step
  // is delegated via a DOM event so it works whether Intelligence is already
  // mounted or is mounting right now. Push covers a running panel; the consume
  // call covers a cold start, where the press created this window and the
  // pushed event predates any listener.
  useEffect(() => {
    const goToSearch = () => {
      setSurface("intelligence");
      setSearching(true);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => window.dispatchEvent(new Event("oats-focus-search")));
      });
    };
    const cleanup = window.electronAPI?.onFocusConversationSearch?.(() => {
      void window.electronAPI?.consumePendingFocusSearch?.();
      goToSearch();
    });
    void window.electronAPI?.consumePendingFocusSearch?.().then((pending) => {
      if (pending) goToSearch();
    });
    return () => cleanup?.();
  }, []);

  const showSettings = useCallback(() => {
    // Same reasoning as the Cmd+, gate below. This is also the macOS app menu's
    // "Settings" item (menuManager.js registers Command+, as its accelerator),
    // which is why the guard has to live here and not only in the key handler.
    if (useMeetingRecordingStore.getState().isRecording) return;
    setSurface("settings");
  }, []);
  const { showPostMigration, dismissPostMigration } = useAppBootstrap(showSettings);

  // Cmd/Ctrl+, is the platform convention for settings.
  //
  // It is still refused while a conversation is live, but the reason has changed
  // and is now much smaller. It used to be existential: `ConversationSurface` was
  // unmounted on leaving, taking the recording lifecycle with it, so the keyboard
  // could strand a conversation that nothing could then stop. The surfaces no
  // longer unmount, so that failure mode is gone.
  //
  // What remains is that the nav is deliberately hidden while recording (A7 — the
  // tool gets out of the way). A keyboard shortcut that moves you to a surface
  // with no visible way back is a trap, so the shortcut agrees with the screen.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = getCachedPlatform() === "darwin" ? event.metaKey : event.ctrlKey;
      if (mod && event.key === ",") {
        event.preventDefault();
        if (useMeetingRecordingStore.getState().isRecording) return;
        setSurface("settings");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const recording = useMeetingRecordingStore((state) => state.isRecording);

  // Intelligence's two keys: `/` to search, the convention every reading tool
  // shares, and Escape to step back — from a record or the map to the list.
  // Only on that surface, and never while somebody is typing: Escape in the
  // rename field cancels the rename, and in the search field clears it.
  useEffect(() => {
    if (surface !== "intelligence") return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      // Ctrl/Cmd+F is the platform's find, and Electron draws no find bar of its
      // own — so it is ours, from anywhere on this surface, field or not.
      const mod = getCachedPlatform() === "darwin" ? event.metaKey : event.ctrlKey;
      if (mod && !event.altKey && (event.key === "f" || event.key === "F")) {
        event.preventDefault();
        window.dispatchEvent(new Event("oats-find"));
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // An open menu or dialog closes on this same Escape and marks it handled
      // first (Radix listens on the document, in capture).
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === "/") {
        event.preventDefault();
        window.dispatchEvent(new Event("oats-find"));
      } else if (event.key === "Escape") {
        window.dispatchEvent(new Event("oats-intelligence-back"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [surface]);

  // A conversation starting always brings the Conversation surface with it.
  //
  // The global hotkey works from anywhere — that is the point of it — but until
  // this existed, pressing it on Settings started a recording and left you on
  // Settings, where there is no pulse, no timer and no stop control, and where
  // the nav has just faded out and stopped taking clicks (A7). Recording had
  // begun and the only evidence was a shortcut you could no longer see, on a page
  // whose own copy promises it "starts or stops a conversation from any
  // application". The pencil standard is that it fails loudly at the start rather
  // than quietly at the end; this is the same rule applied to succeeding.
  //
  // Watching the store rather than the hotkey covers every way a conversation can
  // begin, including ones added later.
  useEffect(() => {
    if (recording) setSurface("conversation");
  }, [recording]);

  // Focus on record: while a conversation is recorded, the sidebar steps aside
  // and the conversation takes the window. The rules are in
  // `helpers/recordingFocus.mjs`, and the movement is `.oats-frame` in
  // `index.css`. The state lives here, not in a store: it lasts one recording,
  // and nothing outside the frame needs it.
  const [focus, dispatchFocus] = useReducer(focusStep, FOCUS_AT_REST);
  useEffect(() => {
    dispatchFocus({ type: "recording", recording });
  }, [recording]);
  const sidebarAway = sidebarHidden(focus, surface);
  // The sidebar button and its key exist only where focus applies.
  const sidebarToggle = focusApplies(focus, surface);
  const toggleSidebar = useCallback(() => dispatchFocus({ type: "toggle", surface }), [surface]);
  useEffect(() => {
    if (!sidebarToggle) return undefined;
    const platform = getCachedPlatform();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSidebarKey(event, platform)) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarToggle, toggleSidebar]);
  const sidebarId = useId();
  const sidebarCell = useRef<HTMLDivElement | null>(null);

  return (
    <TooltipProvider>
      <div
        className={cn(
          // `overflow-clip`, not `overflow-hidden`: a hidden box is still
          // scrollable by script, and `scrollIntoView` scrolls every ancestor that
          // is. Opening a search result scrolled this root by 8px — the drag band
          // and the nav slid half out of the window and stayed there, because a
          // hidden box has no scrollbar to bring them back. A clip box cannot be
          // scrolled at all.
          "relative flex h-screen flex-col overflow-clip bg-background text-foreground antialiased",
          // The field paints on the shell's own background, so in field mode the
          // background must be transparent or it would cover the sky.
          fieldMode && "bg-transparent",
          // Field mode is a class on the shell, so every surface inside can
          // answer to it without threading a prop, and so the whole thing is
          // inert — not merely hidden — in work mode.
          fieldMode && "oats-field-mode"
        )}
      >
        {/* Behind everything, and only in field mode. Returns null otherwise, so
          work mode pays nothing for it. */}
        <FieldBackdrop surface={surface} />
        {/* Renders nothing. It drives microphone level and the dead-mic warning,
          and pre-warms the audio worklet so the first recording starts fast.
          It was previously mounted only inside unreachable ControlPanel markup,
          which silently disabled all three. */}
        <MeetingRecordingMount />
        {/* Also headless, and also previously mounted only in unreachable markup.
          The post-recording intelligence pipeline reports failures through the
          action-processing store, so without this a conversation could finish,
          its summary could fail, and the user would never be told. */}
        <BackgroundActionToastListener />
        <SpeechUpgradeNotice />
        <WritingModelNotice />
        {/* Headless too: reports the recording to the tray and the floating oat,
          which are the only parts of Oats visible when this window is not. */}
        <ConversationStateBridge />
        <PostMigrationOnboarding
          open={showPostMigration}
          onOpenChange={(open) => {
            if (!open) void dismissPostMigration();
          }}
          onDone={dismissPostMigration}
        />

        {/* All three surfaces stay mounted and cross-fade in place.

          This is DESIGN.md §8's "the outgoing view dims to 0 as the incoming
          rises", which an enter-only fade on a keyed, remounting `<main>` could
          not express — there was nothing left on screen to dim. Two earlier
          attempts to hold the outgoing view (re-rendering it, and cloning its DOM
          in a layout effect) were both wrong because both produced a *second*
          instance of a view that was being left. Not unmounting is the version
          with no copy in it.

          It also fixes a functional bug. `ConversationSurface` is the only
          registrant of `onToggleConversation`, so while it was unmounted the
          global conversation hotkey — the product's primary action, documented in
          CLAUDE.md as starting a conversation "from anywhere" — did nothing at
          all on Intelligence and Settings. */}
        <div
          className="oats-frame min-h-0 flex-1"
          data-sidebar={sidebarAway ? "hidden" : "shown"}
          data-sidebar-toggle={sidebarToggle ? "" : undefined}
        >
          {/* Inert while it is away, so Tab cannot reach a sidebar nobody can see. */}
          <div ref={sidebarCell} id={sidebarId} className="oats-frame-sidebar" inert={sidebarAway}>
            <AppSidebar
              surface={surface}
              current={nav.current}
              away={sidebarAway}
              settingsPage={settingsPage}
              onSettingsPage={setSettingsPage}
              onExitSettings={() => setSurface(lastSurface.current)}
              onNavigate={(next) => {
                // Settings stays closed while a conversation is live, as Cmd+, does;
                // everything else stays open (DESIGN.md §1).
                if (useMeetingRecordingStore.getState().isRecording && !openWhileRecording(next)) {
                  return;
                }
                // Conversations is the whole list: it ends a search.
                if (next === "intelligence") {
                  window.dispatchEvent(new Event("oats-clear-search"));
                  setSearching(false);
                }
                setSurface(next);
              }}
              onOpenNote={(noteId) =>
                window.dispatchEvent(new CustomEvent("oats-open-note", { detail: noteId }))
              }
              onSearch={() => {
                setSurface("intelligence");
                setSearching(true);
                requestAnimationFrame(() => {
                  requestAnimationFrame(() => window.dispatchEvent(new Event("oats-focus-search")));
                });
              }}
            />
          </div>
          <div className="flex min-w-0 flex-col">
            {/* The window is frameless (windowConfig.js); this band and the
              sidebar's are what move it, so they take real layout rather than
              floating over content a drag region would stop being clickable. */}
            <header
              className="flex h-[52px] shrink-0 items-center border-b border-border pr-6"
              style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
            >
              {/* The leading inset. It holds the sidebar button while focus
                applies, and on macOS it keeps clear of the traffic lights
                whenever the sidebar is not under them. */}
              <div className="oats-frame-lead">
                {sidebarToggle && (
                  <SidebarButton
                    hidden={sidebarAway}
                    sidebar={sidebarCell}
                    sidebarId={sidebarId}
                    onToggle={toggleSidebar}
                  />
                )}
              </div>
              <h1 className="text-sm font-semibold tracking-[-0.01em]">{t(nav.titleKey)}</h1>
            </header>
            <div className="oats-enter relative min-h-0 flex-1">
              {SURFACES.map(({ id, render }) => (
                <main
                  key={id}
                  data-active={surface === id}
                  inert={surface !== id}
                  aria-hidden={surface !== id}
                  className="oats-pane absolute inset-0 flex min-h-0 flex-col overflow-clip"
                >
                  {/* The pane element exists from the first render; its *contents* wait
                until the surface has been opened once, and then stay.

                Both halves matter. Mounting the element early is what makes the
                first visit a cross-fade rather than a pop: the transition needs a
                committed `opacity: 0` to move away from. Waiting to mount the
                contents is because a surface is not free to build — `Settings`
                reaches for the microphone device list, and on a machine whose mic
                permission has been reset that means an OS permission prompt and a
                live `getUserMedia` at launch, on the Conversation screen, with
                nothing on screen to explain it (and on macOS it pauses whatever
                is playing). A user who never opens Settings should never pay for
                it. */}
                  {visited.has(id) ? render() : null}
                </main>
              ))}
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
