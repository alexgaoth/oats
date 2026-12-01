// Boots the real Oats renderer in a browser, against the fake main process and
// the sample conversations, then exposes `window.oatsDemo` to direct it.
//
//   /demo.html?panel=true                          the samples, to look around
//   /demo.html?panel=true&demo=live                the review, recorded live
//   /demo.html?panel=true&demo=live&from=720&speed=1&view=words&theme=dark
//   /demo.html?panel=true&profile=empty            nothing recorded yet
//
// Parameters: `demo=live` replays the launch review as a live recording (the
// other samples are already there; the review is the one being recorded);
// `from` seeks there once recording starts (seconds); `speed` is the replay
// rate; `start=click` waits for Record to be pressed instead of pressing it;
// `end=hold` keeps recording at the end instead of pressing Stop;
// `edits=0` leaves the voices unnamed after Stop; `tier` is the speed check's
// state and `chosen` a speech model the person chose, `writingState` and
// `memory` the writing model's state on disk and this Mac's memory
// (deviceTier.mjs), `writing` a writing model the person chose, or `none`
// (settings.mjs); `processing=providers` and `keys=openai,anthropic` set up
// "With an API key" (settings.mjs); `profile=empty` starts with
// no conversations at all, as a new install does, so Home and Conversations
// offer the example; `profile=many` holds two hundred synthetic conversations
// in three groups instead of the samples (`many.mjs`), to measure Global
// conversations at size; `loop=1` makes the writing model OpenAI's, so the
// live topic check runs, against the stand-in in fastModel.mjs, and
// `oatsDemo.openaiRequests()` lists what it was asked; with it, `fail=check`
// fails the check (HTTP 500), `fail=hang` never answers it, and `fail=key`
// refuses every request (HTTP 401), as a revoked key does; `theme`, `view` and
// `flow` as in `settings.mjs`. `panel=true` is the app's own: the workspace
// window.
//
// Summaries that start by themselves (stores/summaryQueueStore.ts):
// `download=<percent>` holds the local writing model (`writing=`, or the
// default for `memory=`) mid-download there, until `oatsDemo.download()` runs
// it to the end; `bare=<sample id>` or `bare=all` takes the summaries away, as from a
// conversation recorded before any model was ready; `summary=fail` fails every
// summary, `summary=fail-once` the first try of each, and `summary=too-long`
// answers as the server on this Mac does to a conversation over its context.
// `summary=context-full` answers as main does when that context fills while
// the answer is written (a 99-minute meeting), and `summary=output-limit` as
// it does when the answer reaches its own limit with room left. `grown=<sample
// id>` gives that conversation a summary of its first part only, owed again.

import mainFixture from "../../src/helpers/sampleConversations/launch-readiness-review.json";
import registry from "../../src/models/modelRegistryData.json";
import { installClock } from "./clock.mjs";
import { installFakeKeyCheck, installFakeOpenAI } from "./fastModel.mjs";
import { createFakeMain } from "./fake-main.mjs";
import { createFakeDeviceTier } from "./deviceTier.mjs";
import { installFakeMicrophone } from "./media.mjs";
import { manyConversations } from "./many.mjs";
import { createReplay } from "./replay.mjs";
import { applyDemoSettings } from "./settings.mjs";
import { summaryContentHash } from "../../src/helpers/summaryQueue.mjs";

const supporting = Object.values(
  import.meta.glob("../fixtures/*.json", { eager: true, import: "default" })
);

const params = new URLSearchParams(window.location.search);
const live = params.get("demo") === "live";
const empty = params.get("profile") === "empty";
const many = params.get("profile") === "many";

installClock();
applyDemoSettings(params);
installFakeMicrophone();

// The local writing model: the one settings.mjs stored as chosen, else the
// default this Mac's memory holds (writingTier.mjs); and whether it is still
// on its way.
const writingModel =
  params.get("writing") && params.get("writing") !== "none"
    ? params.get("writing")
    : (Number(params.get("memory")) > 0 ? Number(params.get("memory")) : 48) >= 16
      ? "gemma-4-e4b-it-q4_k_m"
      : "qwen3.5-4b-q4_k_m";
const downloadAt = params.get("loop") === "1" ? null : params.get("download");

const keyEntries = (params.get("keys") ?? "").split(",").map((entry) => entry.trim());
const main = createFakeMain({
  fixtures: empty || many ? [] : live ? supporting : [mainFixture, ...supporting],
  example: mainFixture,
  // The demo's conversations stand for somebody's own: no "Example" badge
  // unless `badges=1` asks for it.
  badges: params.get("badges") === "1",
  // The context check's agent (`agent=1`, with `check=1`): see context.mjs.
  agent: params.get("agent") === "1",
  // OpenAI as the writing model (`loop=1`): a key for the stand-in, which
  // never leaves the page. `keys=` stores the keys a person added: one per
  // provider named in it, as from before keys had names, and after them each
  // `provider:Name` as a key with that name (`keys=openai,openai:Work,anthropic`).
  openai: params.get("loop") === "1" || keyEntries.includes("openai"),
  anthropic: keyEntries.includes("anthropic"),
  namedKeys: keyEntries
    .filter((entry) => /^(openai|anthropic):./.test(entry))
    .map((entry) => ({
      provider: entry.slice(0, entry.indexOf(":")),
      name: entry.slice(entry.indexOf(":") + 1),
    })),
  missingModels: downloadAt === null ? [] : [writingModel],
  // What main measured, for the sidebar foot (`footer=small.en`): that speech
  // model loaded on Metal, and nothing sent since launch. The site's
  // sidebar-foot.webp is this shot.
  onDevice: params.get("footer")
    ? {
        requests: { outbound: 0, since: Date.now() },
        speech: { model: params.get("footer"), backend: "Metal" },
      }
    : null,
});
if (downloadAt !== null) {
  void main.downloadModel(writingModel, { from: Number(downloadAt) || 0, hold: true });
}
const bare = params.get("bare");
if (bare) {
  for (const note of main.db.notes) {
    if (bare === "all" || note.demo_sample === bare) note.enhanced_content = null;
  }
}
// `grown=<sample id>`: that conversation was resumed and finished again, so its
// summary was written from the first three quarters of the turns it holds now.
// Finish owes it a new summary, by the local writing model, unless `owed=keep`
// brings back the last page's list instead.
const grown = params.get("grown");
if (grown) {
  const note = main.db.noteBySample(grown);
  if (note?.enhanced_content && note.transcript) {
    const turns = JSON.parse(note.transcript);
    const first = JSON.stringify(turns.slice(0, Math.ceil(turns.length * 0.75)));
    note.enhanced_at_content_hash = summaryContentHash(first);
    if (params.get("owed") !== "keep") {
      localStorage.setItem(
        "oatsPendingSummaries",
        JSON.stringify([{ id: note.id, at: Date.now(), route: "local:" }])
      );
    }
  }
}
if (many) {
  // Work and Personal are seeded; Research is one the person made, between them.
  const seeded = Object.fromEntries(main.db.groups.map((group) => [group.seed_key, group]));
  const research = await main.api.createConversationGroup("Research");
  await main.api.reorderConversationGroups([seeded.work.id, research.group.id, seeded.personal.id]);
  const { notes, questions } = manyConversations({
    groups: { work: seeded.work.id, research: research.group.id, personal: seeded.personal.id },
  });
  main.db.notes.push(...notes);
  for (const question of questions) main.insertEvent(question);
}
// The speed check's report (deviceTier.mjs): `tier=` picks the state, and
// `writingState=` and `memory=` the writing model's. `writing=none` (no
// writing model ready) is nothing on disk, its download declined.
const deviceTier = createFakeDeviceTier({
  state: params.get("tier"),
  writing: params.get("writingState") ?? (params.get("writing") === "none" ? "declined" : null),
  memory: params.get("memory"),
  macosVersion: params.has("parakeet") ? "26.1" : null,
  emit: main.emit,
});
Object.assign(main.api, {
  getArch: deviceTier.getArch,
  getDeviceTier: deviceTier.getDeviceTier,
  prepareLocalSetup: deviceTier.prepareLocalSetup,
  startSpeechUpgrade: deviceTier.startSpeechUpgrade,
  cancelSpeechUpgrade: deviceTier.cancelSpeechUpgrade,
  startWritingModelDownload: deviceTier.startWritingModelDownload,
  cancelWritingModelDownload: deviceTier.cancelWritingModelDownload,
  writingModelChosen: deviceTier.writingModelChosen,
});
// Only a fixture that asks for the Neural Engine model offers it. All model
// operations below are local state in the browser.
const roomModel = "parakeet-ultra-ane";
const roomAvailable = params.has("parakeet") && deviceTier.getArch() === "arm64";
let roomInstalled = params.get("parakeet") === "ready";
let roomTransfer = null;
let roomDownloads = 0;
let roomStart = null;
Object.assign(main.api, {
  listParakeetModels: async () => ({
    success: true,
    models: roomAvailable ? [{ model: roomModel, downloaded: roomInstalled }] : [],
  }),
  checkParakeetModelStatus: async () => ({ success: true, downloaded: roomInstalled }),
  downloadParakeetModel: async (id) => {
    if (!roomAvailable || id !== roomModel || roomTransfer) return { success: false };
    roomDownloads++;
    const completed = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(true), 8000);
      roomTransfer = () => {
        clearTimeout(timer);
        resolve(false);
      };
      main.emit("onParakeetDownloadProgress", {}, { model: roomModel, percentage: 34 });
    });
    roomTransfer = null;
    roomInstalled = completed;
    return { success: completed, downloaded: completed };
  },
  cancelParakeetDownload: async () => roomTransfer?.(),
});
main.hooks.whisperModels = deviceTier.whisperModels;
main.hooks.writingInstalled = deviceTier.writingInstalled;
main.hooks.writingDeleted = deviceTier.writingDeleted;
// `model-get-all`: every local writing model, marked on disk as the report says.
main.hooks.localModels = () => {
  const installed = deviceTier.writingInstalled();
  return registry.localProviders.flatMap((provider) =>
    provider.models.map((model) => ({
      ...model,
      providerId: provider.id,
      providerName: provider.name,
      isDownloaded: installed.includes(model.id),
    }))
  );
};
window.electronAPI = main.api;

const replay = createReplay({
  main,
  fixture: mainFixture,
  options: {
    hold: params.get("end") === "hold",
    edits: params.get("edits") !== "0",
    // `nameHold=SOC 2`: that topic's name is answered after `nameHoldSeconds`
    // (15 by default), so a capture can show it being named.
    nameHold: params.get("nameHold") ?? "",
    nameHoldMs:
      Number(params.get("nameHoldSeconds")) > 0
        ? Number(params.get("nameHoldSeconds")) * 1000
        : 15000,
  },
});
const replayStart = main.hooks.start;
main.hooks.start = (options) => {
  roomStart = { provider: options.localProvider, model: options.localModel };
  return replayStart?.(options);
};
const openai =
  params.get("loop") === "1"
    ? installFakeOpenAI({
        reason: (request) => main.hooks.reason?.(request) ?? null,
        fail: params.get("fail"),
      })
    : null;
// A key typed into Settings or setup is checked with OpenAI (keyCheck.ts); here
// the check is answered in the page, and nothing leaves it.
if (!openai) installFakeKeyCheck();
// A summary that fails, as a model that stops early does: every time
// (`summary=fail`), or only the first try of each conversation (`fail-once`).
// `summary=too-long` answers as llama-server does to a conversation that does
// not fit its context, through main's error.
const failing = params.get("summary");
// How many summary requests reached main, for `oatsDemo.summaryAsks()`.
let summaryAsks = 0;
const CONTEXT_OVERFLOW = `Inference failed: llama-server returned status 400: ${JSON.stringify({
  error: {
    code: 400,
    message:
      "request (20123 tokens) exceeds the available context size (16384 tokens), try increasing it",
    type: "exceed_context_size_error",
    n_prompt_tokens: 20123,
    n_ctx: 16384,
  },
})}`;
// The counts main read from llama-server (b9763, Gemma 4 E4B, 16,384 tokens of
// context), measured on AMI TS3003a+b+c and a short exchange.
const CUT = "Inference failed: The local model stopped at its output limit before it finished";
const CUT_ANSWERS = {
  "context-full": {
    error: CUT,
    code: "summary-too-long",
    details: { promptTokens: 16111, completionTokens: 273, contextTokens: 16384, maxTokens: 2048 },
    delayMs: 600,
  },
  "output-limit": {
    error: CUT,
    code: "summary-output-limit",
    details: { promptTokens: 6242, completionTokens: 2048, contextTokens: 16384, maxTokens: 2048 },
    delayMs: 600,
  },
};
if (
  failing === "fail" ||
  failing === "fail-once" ||
  failing === "too-long" ||
  Object.hasOwn(CUT_ANSWERS, failing)
) {
  const answer = main.hooks.reason;
  const tried = new Set();
  main.hooks.reason = (request) => {
    if (/meeting notes assistant/i.test(request.prompt)) {
      summaryAsks += 1;
      if (failing === "too-long") return { error: CONTEXT_OVERFLOW, delayMs: 600 };
      if (Object.hasOwn(CUT_ANSWERS, failing)) return { ...CUT_ANSWERS[failing] };
      const first = !tried.has(request.text);
      tried.add(request.text);
      if (failing === "fail" || first) {
        return { error: "The model on this Mac stopped before it finished.", delayMs: 1500 };
      }
    }
    return answer?.(request) ?? null;
  };
}

const TABS = ["summary", "transcript", "connections"];

function pressTab(name) {
  const index = TABS.indexOf(name);
  const tab = document.querySelectorAll('[role="tab"]')[index];
  if (!tab) return false;
  // Radix tabs change on mouse down.
  tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
  tab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  // A script is not a keyboard: no focus ring left behind for a screenshot.
  tab.blur();
  return true;
}

function pressButton(label) {
  const button = [...document.querySelectorAll("button, [role='radio'], [role='tab']")].find(
    (element) => element.textContent?.trim() === label
  );
  button?.click();
  button?.blur();
  return Boolean(button);
}

const frame = () => new Promise((resolve) => setTimeout(resolve, 120));

window.oatsDemo = {
  ...replay,
  roomSpeech: () => ({ installed: roomInstalled, downloads: roomDownloads, start: roomStart }),
  /** Open a sample conversation in the reading view, on a tab. */
  async open(sampleId = "launch-readiness-review", { tab = "summary" } = {}) {
    const note = main.db.noteBySample(sampleId) ?? main.db.findNote(Number(sampleId));
    if (!note) throw new Error(`oatsDemo: no conversation ${sampleId}`);
    window.dispatchEvent(new CustomEvent("oats-open-note", { detail: note.id }));
    await frame();
    if (tab !== "summary") pressTab(tab);
    await frame();
    return note.id;
  },
  /** How many summary requests a `summary=` failure answered on this page. */
  summaryAsks: () => summaryAsks,
  /** Switch tab in the reading view: "summary", "transcript" or "connections". */
  tab: async (name) => {
    pressTab(name);
    await frame();
  },
  /** Go to "home", "conversations" or "global" (Global conversations; "map" is its old name). */
  async show(view) {
    if (view === "home") {
      pressButton("Home");
    } else {
      window.dispatchEvent(new Event("oats-show-conversations"));
      await frame();
      window.dispatchEvent(new Event("oats-intelligence-back"));
      await frame();
      pressButton(view === "global" || view === "map" ? "Global" : "List");
    }
    await frame();
  },
  /**
   * Point at a conversation on the Global conversations board, as the pointer
   * would, through the board's own highlight store; `null` points at nothing.
   */
  async point(id) {
    const { useGlobalHighlight } = await import("/components/global/highlightStore.ts");
    const store = useGlobalHighlight.getState();
    if (id === null) store.clear();
    else store.pointAtConversation(id);
    await frame();
  },
  /** What the app asked OpenAI (`loop=1`), oldest first: kind, model and characters quoted. */
  openaiRequests: () => openai?.requests() ?? [],
  /** The searches the app opened (auto-search with `autosearch=1`), oldest first. */
  searches: () => main.searches.map((search) => ({ ...search })),
  /** Put the speed check in another state: see deviceTier.mjs. */
  tier: (state) => deviceTier.set(state),
  /** Put the writing model on disk in another state: see deviceTier.mjs. */
  writingState: (state) => deviceTier.setWriting(state),
  /**
   * The local writing model's download: run on from where it is to the end
   * over `ms` (resolves when it lands), or held at `from` with `hold`
   * (resolves at once).
   */
  download: async ({ from, ms = 8000, hold = false } = {}) => {
    const landed = main.downloadModel(writingModel, { from, ms, hold });
    if (!hold) await landed;
  },
  /** The conversations owed a summary, newest first (stores/summaryQueueStore.ts). */
  owed: () => {
    try {
      return JSON.parse(localStorage.getItem("oatsPendingSummaries") || "[]");
    } catch {
      return [];
    }
  },
  /** A conversation as main holds it, by sample id or note id. */
  note: (sampleId) => {
    const note = main.db.noteBySample(sampleId) ?? main.db.findNote(Number(sampleId));
    return note ? { ...note } : null;
  },
  /** Open a Settings page, as any screen can ("models", "recording", ...). */
  async settings(page = "general") {
    window.dispatchEvent(new CustomEvent("oats-open-settings", { detail: page }));
    await frame();
  },
  /** The ids of the sample conversations held, newest first. */
  samples: () =>
    main.db.notes
      .filter((note) => note.demo_sample && !note.deleted_at)
      .map((note) => ({ id: note.id, sampleId: note.demo_sample, title: note.title })),
};

// "Who said this?" (Alex, 2026-11-29). `voices=unnamed`: every conversation's
// voices without names, as a room conversation is before anyone names them.
// `voiceQuestions=pair|guess|new|mix`: the voices main offers to ask about
// (getRoomVoiceQuestions), each with the people it is like, from the names the
// sample gave them: two people close together (the sample's name and Sam, a
// person not in it), Barley's guess, or a voice Barley has not met; `mix` is
// one of each, the voices that talked most first. The app's voiceQuestions.mjs
// builds the cards from them. `window.__oatsVoiceTruth(quote)` is the sample's
// own name for the voice of a quoted line, for a scripted answer (capture.mjs).
{
  const unnamed = params.get("voices") === "unnamed";
  const ask = params.get("voiceQuestions");
  const offered = new Map();
  const truth = [];
  for (const note of unnamed || ask ? main.db.notes : []) {
    let turns;
    try {
      turns = JSON.parse(note.transcript || "[]");
    } catch {
      continue;
    }
    if (ask) {
      const names = new Map();
      const talk = new Map();
      for (const turn of turns) {
        if (!turn.speaker) continue;
        if (turn.speakerName && !names.has(turn.speaker)) names.set(turn.speaker, turn.speakerName);
        if (turn.speakerName)
          truth.push({ text: String(turn.text ?? "").trim(), name: turn.speakerName });
        const ms = turn.endMs - turn.startMs;
        if (ms > 0) talk.set(turn.speaker, (talk.get(turn.speaker) ?? 0) + ms);
      }
      const ids = new Map([["Sam", 1]]);
      const idOf = (name) => ids.get(name) ?? ids.set(name, ids.size + 1).get(name);
      const speakers = [...talk.keys()].sort((a, b) => talk.get(b) - talk.get(a));
      offered.set(note.id, {
        voices: speakers.map((speaker, i) => {
          const kind = ask === "mix" ? (["pair", "guess"][i] ?? "new") : ask;
          const name = names.get(speaker);
          const candidates =
            !name || kind === "new"
              ? []
              : kind === "pair"
                ? [
                    { id: idOf(name), name, similarity: 0.68 },
                    { id: idOf("Sam"), name: "Sam", similarity: 0.64 },
                  ]
                : [{ id: idOf(name), name, similarity: 0.7 }];
          return { speaker, candidates };
        }),
        names: [...new Set([...names.values(), "Sam"])],
      });
    }
    if (unnamed) {
      note.transcript = JSON.stringify(
        turns.map((turn) =>
          turn.speaker
            ? {
                ...turn,
                speakerName: undefined,
                speakerIsPlaceholder: true,
                speakerStatus: "provisional",
                speakerLocked: false,
              }
            : turn
        )
      );
    }
  }
  const askedVoices = new Set();
  Object.assign(main.api, {
    getRoomVoiceQuestions: async (noteId) => {
      const payload = offered.get(noteId);
      if (!payload) return { voices: [], asked: 0, names: [] };
      const open = payload.voices.filter((voice) => !askedVoices.has(`${noteId}:${voice.speaker}`));
      return { voices: open, asked: payload.voices.length - open.length, names: payload.names };
    },
    markRoomVoiceAsked: async (noteId, speaker) => {
      askedVoices.add(`${noteId}:${speaker}`);
      return { success: true };
    },
  });
  window.__oatsVoiceTruth = (quote) => {
    const said = String(quote ?? "").replace(/…$/u, "");
    return truth.find((turn) => turn.text.startsWith(said))?.name ?? null;
  };
}

await import("/main.jsx");

if (live) {
  const speed = Number(params.get("speed"));
  if (speed > 0) replay.speed(speed);
  const from = Number(params.get("from"));
  if (from > 0) void replay.seek(from);
  if (params.get("start") === "click") {
    // Wait for Record to be pressed, by a person or by the film's director: the
    // app's own button and shortcut start the replay, and pressing again stops
    // it, instead of the page pressing Record as it loads.
    main.api.requestToggleConversation = async () => {
      if (replay.status().phase === "recording") await replay.finish();
      else await replay.play();
    };
  } else {
    void replay.play().catch((error) => console.error(error));
  }
}
