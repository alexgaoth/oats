#!/usr/bin/env node
// Screenshots of the demo harness, as 2x PNGs, light and dark: headless Chrome
// driven over the DevTools protocol with Node's own WebSocket, so nothing is
// installed for it. Start the harness first (`npm run demo:harness`).
//
//   node demo/capture.mjs --out ~/oats-screens
//   node demo/capture.mjs --out ~/oats-screens --only home,global --themes dark
//
//   --url <origin>    the harness (default http://127.0.0.1:5391)
//   --out <dir>       where the PNGs go (required)
//   --chrome <path>   Chrome or Chromium (default: CHROME_PATH, then the macOS app)
//   --only a,b        shot names (see SHOTS below)
//   --themes a,b      light, dark (default both)
//   --size WxH        the window, in CSS pixels (default 1440x900; a shot's
//                     own `size` wins)
//   --scale n         device pixel ratio (default 2)
//
// Chrome runs with a throwaway profile in the system temp directory. The
// harness never asks for a microphone, so no permission is ever involved.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SHOTS = [
  { name: "home", query: "", script: "" },
  // The site's sidebar-foot.webp: crop the sidebar's last 352 CSS px.
  { name: "sidebar-foot", query: "footer=small.en", script: "" },
  // The site's screens (site/media/manifest.json says how each is cropped).
  // A window the app can have: its default is 1200x800, its minimum 880x680.
  // The hero: the live view at 11:09, three topics, and an answered, an
  // unknown and an unanswered question on the line.
  {
    name: "site-live",
    size: "1120x700",
    query: "demo=live&from=665&end=hold&view=calm",
    script: "await demo.untilSeconds(668)",
  },
  // The lanes at 12:33, just after the room went back to the first topic.
  {
    name: "site-topics",
    size: "1120x700",
    query: "demo=live&from=750&end=hold&view=calm",
    script: "await demo.untilSeconds(753)",
  },
  // The context check under an unknown question, from the demo's team folder.
  {
    name: "site-check",
    size: "880x900",
    query: "check=1&demo=live&from=470&end=hold&view=words",
    script: "await demo.untilSeconds(512)",
  },
  // The finished conversation, at the app's default window.
  { name: "site-after", size: "1200x800", query: "", script: "await oatsDemo.open()" },
  // Nothing recorded yet: the offer of the example, then the example opened.
  { name: "first-run", query: "profile=empty", script: "" },
  {
    name: "first-run-conversations",
    query: "profile=empty",
    script: "await oatsDemo.show('conversations')",
  },
  {
    name: "example-opened",
    query: "profile=empty",
    script: "await demo.press('Open an example conversation'); await demo.wait(600)",
  },
  {
    name: "live-calm-lanes",
    query: "demo=live&from=560&end=hold&view=calm",
    script: "await demo.untilSeconds(563)",
  },
  // Topic descriptions (src/helpers/topicNaming.mjs), at the smallest window:
  // the topic now, described under the lanes; a pressed topic; the earlier
  // look, which quotes a pressed topic (`describe=0`); and a finished
  // conversation's topic, described in its panel after Finish named it.
  {
    name: "live-described",
    size: "880x680",
    query: "demo=live&from=560&end=hold&view=calm",
    script: "await demo.untilSeconds(580)",
  },
  {
    name: "live-described-pressed",
    size: "880x680",
    query: "demo=live&from=560&end=hold&view=calm",
    script: "await demo.untilSeconds(580); await demo.pressTopic('SOC 2 audit timeline')",
  },
  {
    name: "live-quoted",
    size: "880x680",
    query: "demo=live&from=560&end=hold&view=calm&describe=0",
    script: "await demo.untilSeconds(580); await demo.pressTopic('SOC 2 audit timeline')",
  },
  {
    name: "reading-topic-described",
    size: "880x680",
    query: "demo=live&from=1700&edits=0",
    script: [
      "await demo.untilStopped();",
      "await oatsDemo.open(oatsDemo.status().noteId, { tab: 'connections' });",
      "await demo.wait(1500);",
      "await demo.pressTopic('SOC 2 audit timeline');",
      "await demo.scrollTo('Summary', 'tab');",
    ].join(" "),
  },
  {
    name: "live-calm-graph",
    query: "demo=live&from=1062&end=hold&view=calm&flow=graph",
    script: "await demo.untilSeconds(1066)",
  },
  {
    name: "live-words",
    query: "demo=live&from=1452&end=hold&view=words",
    script: "await demo.untilSeconds(1457)",
  },
  // "Who said this?" over a conversation whose voices nobody has named
  // (boot.mjs, `voices=unnamed`): two names, Barley's guess, a new voice.
  {
    name: "voice-questions-pair",
    query: "voices=unnamed&voiceQuestions=pair",
    script: "await oatsDemo.open(); await demo.wait(900)",
  },
  {
    name: "voice-questions-guess",
    query: "voices=unnamed&voiceQuestions=guess",
    script: "await oatsDemo.open(); await demo.wait(900)",
  },
  {
    name: "voice-questions-new",
    query: "voices=unnamed&voiceQuestions=new",
    script: "await oatsDemo.open(); await demo.wait(900)",
  },
  // All three answered: the first of two names, Yes to the guess, a name typed in.
  {
    name: "voice-questions-after",
    query: "voices=unnamed&voiceQuestions=mix",
    script:
      "await oatsDemo.open(); await demo.wait(900);" +
      " window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); await demo.wait(500);" +
      " window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })); await demo.wait(500);" +
      " const input = document.querySelector('input[aria-label=\"Their name\"]');" +
      " const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;" +
      " const name = window.__oatsVoiceTruth(document.querySelector('blockquote p').textContent);" +
      " set.call(input, name); input.dispatchEvent(new Event('input', { bubbles: true })); await demo.wait(200);" +
      " input.form.requestSubmit(); await demo.wait(1200)",
  },
  { name: "reading-summary", query: "", script: "await oatsDemo.open()" },
  {
    name: "reading-outcomes",
    query: "",
    script:
      "await oatsDemo.open(); await demo.press('Show the answers'); await demo.scrollTo('What this left open')",
  },
  {
    name: "reading-threads",
    query: "",
    script: "await oatsDemo.open(); await demo.scrollTo('Threads')",
  },
  {
    name: "reading-transcript",
    query: "",
    script:
      "await oatsDemo.open(undefined, { tab: 'transcript' }); await demo.scrollTo('Summary', 'tab')",
  },
  {
    name: "reading-connections",
    query: "",
    script:
      "await oatsDemo.open(undefined, { tab: 'connections' }); await demo.scrollTo('Summary', 'tab'); await demo.wait(2500)",
  },
  // Summaries that start by themselves (stores/summaryQueueStore.ts), in each
  // state the record can say instead of a summary. `bare=` takes the review's
  // summary away, as from a conversation recorded before a model was ready.
  {
    // Opened with the model ready: it starts at once, with nothing to press.
    name: "summary-starting",
    query: "bare=launch-readiness-review",
    script: "await oatsDemo.open(); await demo.toSummary()",
  },
  {
    // The writing model on this Mac still downloading.
    name: "summary-downloading",
    query: "writing=gemma-4-e4b-it-q4_k_m&download=40&bare=launch-readiness-review",
    script: "await oatsDemo.open(); await demo.toSummary()",
  },
  {
    // No writing model chosen yet.
    name: "summary-needs-model",
    query: "writing=none&bare=launch-readiness-review",
    script: "await oatsDemo.open(); await demo.toSummary()",
  },
  {
    // Both tries failed: only now does the record say so.
    name: "summary-failed",
    query: "summary=fail&bare=launch-readiness-review",
    script:
      "await oatsDemo.open(); await demo.until(() => /could not be written/.test(document.body.innerText), 30000); await demo.wait(6500); await demo.toSummary()",
  },
  {
    // Too long for the model on this Mac: why, and the way to a model that can.
    name: "summary-too-long",
    query: "summary=too-long&bare=launch-readiness-review",
    script:
      "await oatsDemo.open(); await demo.until(() => /too long for the writing model/.test(document.body.innerText), 30000); await demo.wait(6500); await demo.toSummary()",
  },
  {
    // The context filled while the answer was written: the same, asked once.
    name: "summary-context-full",
    query: "summary=context-full&bare=launch-readiness-review",
    script:
      "await oatsDemo.open(); await demo.until(() => /too long for the writing model/.test(document.body.innerText), 30000); await demo.wait(6500); await demo.toSummary()",
  },
  {
    // The answer reached its own limit: said so, not called too long.
    name: "summary-output-limit",
    query: "summary=output-limit&bare=launch-readiness-review",
    script:
      "await oatsDemo.open(); await demo.until(() => /most it can write in one answer/.test(document.body.innerText), 30000); await demo.wait(6500); await demo.toSummary()",
  },
  {
    // The conversation being recorded: its Finish writes the summary.
    name: "summary-while-recording",
    query: "demo=live&end=hold&from=120&edits=0",
    script:
      "await demo.untilSeconds(121); await oatsDemo.open(oatsDemo.status().noteId); await demo.toSummary()",
  },
  {
    // Another conversation, opened during a recording with the model on this
    // Mac: it waits, so the model does not compete with the transcription.
    name: "summary-after-recording",
    query: "demo=live&end=hold&from=120&edits=0&bare=all",
    script:
      "await demo.untilSeconds(121); await oatsDemo.open(oatsDemo.samples()[0].id); await demo.toSummary()",
  },
  {
    // The line under Record names the setting, and goes there in one press.
    name: "home-no-writing-model",
    query: "writing=none",
    script: "",
  },
  { name: "conversations", query: "", script: "await oatsDemo.show('conversations')" },
  { name: "global", query: "", script: "await oatsDemo.show('global'); await demo.wait(1500)" },
  {
    // The board linked by words, as before it read meaning (and as it still is
    // when Oats listens for a language other than English).
    name: "global-words",
    query: "speech=de",
    script: "await oatsDemo.show('global'); await demo.wait(1500)",
  },
  {
    // The review as a cloud model's link check would leave it: its links are
    // the check's, with the check's name for the subject. The check is written
    // the way conversationLinkStore.ts writes one.
    name: "global-cloud-check",
    query: "",
    script: [
      "await oatsDemo.show('global'); await demo.wait(1200);",
      "const notes = await window.electronAPI.getNotes('meeting', 50);",
      "const find = (pattern) => notes.find((note) => pattern.test(note.title));",
      "const review = find(/Enterprise launch review/), corbel = find(/Corbel/), crit = find(/Design crit/), hiring = find(/Backend hiring/);",
      "const link = (note, subject, topic, earlierTopic) => ({ id: note.id, subject, topic, earlierTopic });",
      "await window.electronAPI.updateNote(review.id, { conversation_links: JSON.stringify({ checkedAt: new Date().toISOString(), model: 'claude-opus-5-5', candidates: [corbel.id, crit.id, hiring.id],",
      "links: [link(corbel, 'SSO as a launch gate', 'SSO', 'SSO'), link(crit, 'SSO as a launch gate', 'SSO', 'SAML errors'), link(hiring, 'Data migration risk', 'data migration', 'data migration')] }) });",
      "await demo.wait(1500);",
    ].join(" "),
  },
  {
    // Pointing at the newest conversation lights it in both charts.
    name: "global-highlight",
    query: "",
    script:
      "await oatsDemo.show('global'); await demo.wait(1500); await demo.point(oatsDemo.samples()[0].id)",
  },
  {
    // The Add menu, open: what the board can hold.
    name: "global-add",
    query: "",
    script:
      "await oatsDemo.show('global'); await demo.wait(1200); [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Add').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); await demo.wait(400)",
  },
  {
    name: "global-many",
    query: "profile=many",
    script: "await oatsDemo.show('global'); await demo.wait(2500)",
  },
  // The speech model this Mac's GPU decides (src/helpers/speechTier.mjs), in
  // each state the speed check reports (harness/deviceTier.mjs).
  // Setup names Turbo among the downloads of "On this Mac" (its second step).
  { name: "speech-setup", query: "firstrun=1&setupStep=1&tier=fast", ready: "h1", script: "" },
  { name: "speech-sidebar-downloading", query: "tier=downloading", script: "" },
  // Oats starts the download by itself and says so, once (SpeechUpgradeNotice).
  { name: "speech-notice", query: "tier=fast", script: "" },
  ...["downloading", "checking", "ready", "declined", "failed", "slow", "intel"].map((tier) => ({
    name: `speech-settings-${tier}`,
    query: `tier=${tier}`,
    script: "await oatsDemo.settings('models')",
  })),
  // Field mode (Settings › General › Advanced): the backdrop composed for each
  // screen in front of it (src/components/field/fieldViews.ts).
  { name: "field-home", query: "field=1", script: "" },
  { name: "field-home-empty", query: "field=1&profile=empty", script: "" },
  {
    name: "field-conversations",
    query: "field=1",
    script: "await oatsDemo.show('conversations')",
  },
  {
    name: "field-conversations-empty",
    query: "field=1&profile=empty",
    script: "await oatsDemo.show('conversations')",
  },
  {
    name: "field-global",
    query: "field=1",
    script: "await oatsDemo.show('global'); await demo.wait(1500)",
  },
  { name: "field-record", query: "field=1", script: "await oatsDemo.open()" },
  {
    name: "field-live",
    query: "field=1&demo=live&from=560&end=hold&view=calm",
    script: "await demo.untilSeconds(563)",
  },
  { name: "field-settings", query: "field=1", script: "await oatsDemo.settings('general')" },
  // Settings › People (src/components/settings/PeopleSettings.tsx): the people
  // a reader named, Forget's question, and nobody yet (`people=none`).
  {
    name: "settings-people",
    query: "",
    script:
      "await oatsDemo.settings('people'); await demo.until(() => document.querySelector('[data-forget-person]'))",
  },
  {
    name: "settings-people-forget",
    query: "",
    script:
      "await oatsDemo.settings('people'); await demo.until(() => document.querySelector('[data-forget-person]'));" +
      " document.querySelector('[data-forget-person]').click(); await demo.until(() => document.querySelector('[role=dialog]')); await demo.wait(400)",
  },
  {
    name: "settings-people-empty",
    query: "people=none",
    script:
      "await oatsDemo.settings('people'); await demo.until(() => /Nobody yet/.test(document.body.innerText))",
  },
  {
    name: "speech-settings-chosen",
    query: "tier=ready&chosen=small",
    script: "await oatsDemo.settings('models')",
  },
  {
    name: "speech-settings-detection",
    query: "tier=ready&speech=auto",
    script: "await oatsDemo.settings('models')",
  },
  // Settings › AI models: the processing choice, one row per model with its
  // state, and Advanced (src/components/settings/ModelsPage.tsx). The writing
  // model on this Mac follows its memory (src/helpers/writingTier.mjs).
  ...[
    ["default", "parakeet=ready"],
    ["upgrade", "parakeet=missing&chosen=turbo-q5"],
  ].map(([name, query]) => ({
    name: `parakeet-${name}`,
    size: "880x680",
    query,
    script:
      "await oatsDemo.settings('models'); await demo.until(() => document.body.innerText.includes('Parakeet Ultra'))",
  })),
  ...[
    ["speech", "tier=fast&processing=providers&keys=anthropic"],
    ["writing", "writingState=small"],
  ].map(([name, query]) => ({
    name: `models-upgrade-${name}`,
    size: "880x680",
    query,
    script: "await oatsDemo.settings('models')",
  })),
  ...[
    ["local-ready", ""],
    ["local-downloading", "tier=downloading&writingState=downloading"],
    ["local-declined", "writingState=declined&tier=declined"],
    ["local-failed", "writingState=failed&tier=failed"],
    ["local-8gb", "memory=8&writingState=small&tier=none"],
    ["local-chosen", "writing=qwen3.5-9b-q4_k_m&chosen=small"],
    ["providers-nokey", "processing=providers"],
    ["providers-openai", "processing=providers&keys=openai"],
    ["providers-anthropic", "processing=providers&keys=anthropic"],
  ].map(([name, query]) => ({
    name: `models-${name}`,
    query,
    script: "await oatsDemo.settings('models')",
  })),
  // With an API key, on a Mac that runs Parakeet Ultra (Alex, 2026-11-27):
  // Conversations' row offers it for rooms, its menu's third place, the
  // download, and rooms on this Mac (FeatureModelRow.tsx).
  ...[
    ["offer", "parakeet=missing", ""],
    [
      "menu",
      "parakeet=missing",
      "document.querySelector('[data-feature-row=conversations] [data-row-place]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); await demo.wait(400)",
    ],
    [
      "downloading",
      "parakeet=missing",
      "[...document.querySelectorAll('[data-feature-row=conversations] button')].find((b) => b.textContent.trim() === 'Download').click(); await demo.wait(600)",
    ],
    [
      "on",
      "parakeet=ready",
      "[...document.querySelectorAll('[data-feature-row=conversations] button')].find((b) => b.textContent.trim() === 'Use').click(); await demo.wait(400)",
    ],
  ].map(([name, extra, script]) => ({
    name: `models-rooms-${name}`,
    size: "880x680",
    query: `processing=providers&keys=openai&${extra}`,
    script: `await oatsDemo.settings('models'); await demo.wait(600); ${script}`,
  })),
  ...[
    ["advanced-local", ""],
    ["advanced-providers", "processing=providers&keys=openai"],
  ].map(([name, query]) => ({
    name: `models-${name}`,
    query,
    script: [
      "await oatsDemo.settings('models');",
      "await demo.openAdvanced();",
      "await demo.scrollTo('Choose models yourself')",
    ].join(" "),
  })),
  {
    // The writing chooser under Advanced, on its own: the rows of one family.
    name: "models-advanced-writing",
    query: "writingState=downloading",
    script: [
      "await oatsDemo.settings('models');",
      "await demo.openAdvanced();",
      "await demo.scrollTo('Writing', 'heading')",
    ].join(" "),
  },
  {
    // An Anthropic key pasted in the writing row's Add API key: checked,
    // saved, and the row turns to Claude Opus 5.5 on it (ProviderKeyField).
    name: "models-key-saved",
    query: "processing=providers",
    script:
      "await oatsDemo.settings('models'); await demo.wait(600); document.querySelector('[data-feature-row=writing] [data-status=add-key]').click(); await demo.typeKey('sk-ant-api03-demo-key-0123456789'); await demo.wait(800)",
  },
  {
    // A key that is neither OpenAI's nor Anthropic's is not saved.
    name: "models-key-wrong",
    query: "processing=providers",
    script:
      "await oatsDemo.settings('models'); await demo.wait(600); document.querySelector('[data-feature-row=writing] [data-status=add-key]').click(); await demo.typeKey('AIzaSyD-not-an-openai-key'); await demo.wait(400)",
  },
  // Named keys: two OpenAI keys (one named Work) and an Anthropic key. The key
  // menu on Writing (FeatureModelRow.tsx), and the API keys list (ApiKeysList.tsx).
  {
    name: "models-keys-menu",
    query: "processing=providers&keys=openai,openai:Work,anthropic&parakeet=ready",
    script:
      "await oatsDemo.settings('models'); await demo.wait(600); document.querySelector('[data-feature-row=writing] [data-key-pill]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })); await demo.wait(400)",
  },
  {
    name: "models-keys-list",
    query: "processing=providers&keys=openai,openai:Work,anthropic&parakeet=ready",
    script:
      "await oatsDemo.settings('models'); await demo.wait(600); await demo.scrollTo('API keys', 'heading')",
  },
  // Setup's second step, "Where Oats thinks" (components/onboarding/): the
  // same processing choice as Settings, with what "On this Mac" downloads.
  { name: "setup-permissions", query: "firstrun=1&tier=fast", ready: "h1", script: "" },
  {
    name: "setup-processing-local",
    query: "firstrun=1&setupStep=1&tier=fast&writingState=none",
    ready: "h1",
    script: "await demo.wait(600)",
  },
  {
    name: "setup-processing-8gb",
    query: "firstrun=1&setupStep=1&tier=none&writingState=none&memory=8",
    ready: "h1",
    script: "await demo.wait(600)",
  },
  {
    name: "setup-processing-key",
    query: "firstrun=1&setupStep=1&tier=fast&writingState=none",
    ready: "h1",
    script:
      "await demo.wait(600); [...document.querySelectorAll('[role=radio]')].find((r) => r.textContent.includes('With an API key')).click(); await demo.wait(300)",
  },
  {
    name: "setup-processing-key-saved",
    query: "firstrun=1&setupStep=1&tier=fast&writingState=none",
    ready: "h1",
    script:
      "await demo.wait(600); [...document.querySelectorAll('[role=radio]')].find((r) => r.textContent.includes('With an API key')).click(); await demo.wait(300); await demo.typeKey('sk-proj-demo-key-0123456789'); await demo.wait(800)",
  },
  // "Where Oats thinks" with only an Anthropic key pasted, on a Mac that runs
  // Parakeet Ultra: speech stays on this Mac, and the step names its downloads.
  {
    name: "setup-processing-anthropic",
    query: "firstrun=1&setupStep=1&tier=fast&writingState=none&parakeet=missing",
    ready: "h1",
    script: [
      "await demo.wait(1200);",
      "[...document.querySelectorAll('[role=radio]')].find((r) => r.textContent.includes('With an API key')).click(); await demo.wait(300);",
      "const input = document.querySelector('form input[type=password]');",
      "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'sk-ant-api03-demo-key-0123456789');",
      "input.dispatchEvent(new Event('input', { bubbles: true })); input.blur(); await demo.wait(400)",
    ].join(" "),
  },
  // Setup's third step, "Your models" (components/onboarding/ModelsStep.tsx):
  // On this Mac's downloads start on Continue and show here, then Ready; with
  // an OpenAI key every model is Ready on it; with only an Anthropic key,
  // speech downloads and Writing is Ready on the key.
  ...[
    ["local", "", "await demo.wait(2500)"],
    [
      "local-ready",
      "",
      "await demo.until(() => document.querySelectorAll('[data-setup-models] [data-status=ready]').length === 3, 40000)",
    ],
    ["openai", "sk-proj-demo-key-0123456789", "await demo.wait(1500)"],
    ["anthropic", "sk-ant-api03-demo-key-0123456789", "await demo.wait(2500)"],
  ].map(([name, key, settle]) => ({
    name: `setup-models-${name}`,
    query: "firstrun=1&setupStep=1&tier=fast&writingState=none",
    ready: "h1",
    script: [
      "await demo.wait(600);",
      ...(key
        ? [
            "[...document.querySelectorAll('[role=radio]')].find((r) => r.textContent.includes('With an API key')).click(); await demo.wait(300);",
            `await demo.typeKey('${key}'); await demo.wait(1200);`,
          ]
        : []),
      "await demo.press('Continue');",
      settle,
    ].join(" "),
  })),
  // Oats starts the writing model's download by itself and says so, once
  // (WritingModelNotice), and Home says what it means for a conversation now.
  {
    name: "writing-notice",
    query: "writingState=none&tier=ready",
    script: "await demo.wait(1500)",
  },
  {
    name: "writing-home-downloading",
    query: "writingState=downloading&noticedWriting=1",
    script: "",
  },
  { name: "writing-home-nokey", query: "processing=providers", script: "" },
  // The tour at the end of setup (components/onboarding/OatsTour.tsx): setup
  // finished the way a person finishes it, then Next to each slide. The
  // questions slide is taken twice: while its newest card is still open, and
  // once the reply has settled it.
  ...[
    ["tour-topics", 0, 0],
    ["tour-questions-asked", 1, 0],
    ["tour-questions", 1, 1200],
    ["tour-shape", 2, 0],
    ["tour-voices", 3, 0],
    ["tour-open", 4, 0],
  ].map(([name, slide, settle]) => ({
    name,
    query: "firstrun=1",
    ready: "h1",
    script: [
      "await demo.press('Allow'); await demo.wait(400);",
      // Where Oats thinks: On this Mac, as it comes; then Your models.
      "await demo.press('Continue'); await demo.wait(400);",
      "await demo.press('Continue'); await demo.wait(400);",
      "await demo.press('Get started');",
      "await demo.until(() => document.querySelector('section[aria-label] h1'));",
      ...Array.from({ length: slide }, () => "await demo.press('Next');"),
      `await demo.wait(${settle});`,
      // The tour gives Next the focus; a script is not a keyboard.
      "document.activeElement?.blur();",
    ].join(" "),
  })),
  // The questions slide under reduced motion: its cards are settled at once.
  {
    name: "tour-questions-still",
    query: "firstrun=1",
    ready: "h1",
    reducedMotion: true,
    script: [
      "await demo.press('Allow'); await demo.wait(400);",
      // Where Oats thinks: On this Mac, as it comes; then Your models.
      "await demo.press('Continue'); await demo.wait(400);",
      "await demo.press('Continue'); await demo.wait(400);",
      "await demo.press('Get started');",
      "await demo.until(() => document.querySelector('section[aria-label] h1'));",
      "await demo.press('Next');",
      "document.activeElement?.blur();",
    ].join(" "),
  },
];

// Page helpers, evaluated in the page before each shot's script.
const PAGE_HELPERS = `
window.demo = {
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  async until(test, ms = 10000) {
    const until = performance.now() + ms;
    while (!test()) {
      if (performance.now() > until) throw new Error("demo.until: timed out");
      await demo.wait(100);
    }
  },
  async untilSeconds(seconds) {
    const until = performance.now() + 60000;
    while (!(oatsDemo.status().phase === "recording" && oatsDemo.status().seconds >= seconds)) {
      if (performance.now() > until) throw new Error("the replay did not reach " + seconds + "s");
      await demo.wait(100);
    }
  },
  async press(label) {
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label);
    button?.click();
    button?.blur();
    await demo.wait(300);
  },
  // Press a topic's row in the lanes (or its node in the graph) by its name.
  async pressTopic(label) {
    await demo.until(() =>
      [...document.querySelectorAll("button")].some((b) => b.textContent.includes(label))
    );
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent.includes(label));
    button.click();
    button.blur();
    await demo.wait(400);
  },
  // The recording stopped, and its record was named at Finish.
  async untilStopped() {
    await demo.until(() => !["recording", "stopping"].includes(oatsDemo.status().phase), 90000);
    await demo.wait(12000);
  },
  // Paste a key into the first key field on the page and save it.
  async typeKey(text) {
    const until = performance.now() + 10000;
    let input;
    while (!(input = document.querySelector("form input[type='password']"))) {
      if (performance.now() > until) throw new Error("no key field on the page");
      await demo.wait(100);
    }
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await demo.wait(100);
    input.form.requestSubmit();
    input.blur();
  },
  // Settings › AI models: open "Choose models yourself" once the page is there.
  async openAdvanced() {
    const until = performance.now() + 10000;
    let button;
    while (!(button = [...document.querySelectorAll("button[aria-expanded]")].find((b) =>
      b.textContent.includes("Choose models yourself")))) {
      if (performance.now() > until) throw new Error("no Advanced on the models page");
      await demo.wait(100);
    }
    button.click();
    button.blur();
    await demo.wait(400);
  },
  // Point at a conversation on the Global conversations board, as the pointer
  // would (oatsDemo.point, in the harness).
  async point(id) {
    await oatsDemo.point(id);
    await demo.wait(200);
  },
  async until(test, ms = 20000) {
    const end = performance.now() + ms;
    while (!test()) {
      if (performance.now() > end) throw new Error("timed out");
      await demo.wait(100);
    }
  },
  // The record's summary area, or what it says instead, in the middle of the window.
  async toSummary() {
    const panel = document.querySelector('[role="tabpanel"][data-state="active"]');
    const status = [...(panel?.querySelectorAll('[role="status"]') ?? [])].at(-1);
    status?.scrollIntoView({ block: "center", behavior: "instant" });
    await demo.wait(300);
  },
  async scrollTo(text, role) {
    const candidates = role === "heading"
      ? [...document.querySelectorAll("h1, h2, h3, h4")]
      : role
      ? [...document.querySelectorAll('[role="' + role + '"]')]
      : [...document.querySelectorAll("h1, h2, h3, h4, [data-slot='card-title'], div, p, span")];
    const target = candidates.find((element) => element.textContent.trim() === text);
    target?.scrollIntoView({ block: "start", behavior: "instant" });
    const scroller = target?.closest(".overflow-y-auto");
    if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 24);
    await demo.wait(300);
  },
};
`;

function parseArgs(argv) {
  const args = {
    url: "http://127.0.0.1:5391",
    out: null,
    chrome:
      process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    only: null,
    themes: ["light", "dark"],
    width: 1440,
    height: 900,
    scale: 2,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const [flag, inline] = argv[index].split("=");
    const value = () => inline ?? argv[(index += 1)];
    if (flag === "--url") args.url = value().replace(/\/$/, "");
    else if (flag === "--out") args.out = value();
    else if (flag === "--chrome") args.chrome = value();
    else if (flag === "--only") args.only = value().split(",");
    else if (flag === "--themes") args.themes = value().split(",");
    else if (flag === "--scale") args.scale = Number(value());
    else if (flag === "--size") [args.width, args.height] = value().split("x").map(Number);
    else throw new Error(`unknown option ${flag}`);
  }
  if (!args.out) throw new Error("pass --out <dir>");
  args.out = args.out.replace(/^~(?=$|\/)/, os.homedir());
  return args;
}

function launchChrome(chrome, profile) {
  const child = spawn(
    chrome,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--use-mock-keychain",
      "--password-store=basic",
      "--hide-scrollbars",
      "--mute-audio",
      "--autoplay-policy=no-user-gesture-required",
      "--deny-permission-prompts",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  return new Promise((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(new Error(`Chrome did not start:\n${log}`)), 20000);
    child.stderr.on("data", (chunk) => {
      log += chunk;
      const found = /DevTools listening on (ws:\/\/\S+)/.exec(log);
      if (found) {
        clearTimeout(timer);
        resolve({ child, endpoint: found[1] });
      }
    });
    child.on("exit", (code) => reject(new Error(`Chrome exited (${code}):\n${log}`)));
  });
}

function connect(endpoint) {
  const socket = new WebSocket(endpoint);
  let nextId = 1;
  const pending = new Map();
  const waiters = [];
  socket.addEventListener("message", (message) => {
    const data = JSON.parse(message.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(data.error.message));
      else resolve(data.result);
      return;
    }
    for (const waiter of [...waiters]) {
      if (waiter.method === data.method && waiter.sessionId === data.sessionId) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(data.params);
      }
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const once = (method, sessionId) =>
    new Promise((resolve) => waiters.push({ method, sessionId, resolve }));
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve({ send, once, close: () => socket.close() }));
    socket.addEventListener("error", reject);
  });
}

async function evaluate(cdp, sessionId, expression) {
  const result = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    sessionId
  );
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  }
  return result.result?.value;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(args.out, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "oats-capture-"));
  const { child, endpoint } = await launchChrome(args.chrome, profile);
  const cdp = await connect(endpoint);
  try {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Runtime.enable", {}, sessionId);
    const shots = SHOTS.filter((shot) => !args.only || args.only.includes(shot.name));
    for (const theme of args.themes) {
      for (const shot of shots) {
        const [width, height] = shot.size
          ? shot.size.split("x").map(Number)
          : [args.width, args.height];
        await cdp.send(
          "Emulation.setDeviceMetricsOverride",
          { width, height, deviceScaleFactor: args.scale, mobile: false },
          sessionId
        );
        // A shot with `reducedMotion` is taken as somebody who asked the
        // system for less motion sees the app.
        await cdp.send(
          "Emulation.setEmulatedMedia",
          {
            features: [
              { name: "prefers-color-scheme", value: theme },
              {
                name: "prefers-reduced-motion",
                value: shot.reducedMotion ? "reduce" : "no-preference",
              },
            ],
          },
          sessionId
        );
        const query = ["panel=true", `theme=${theme}`, shot.query].filter(Boolean).join("&");
        const loaded = cdp.once("Page.loadEventFired", sessionId);
        await cdp.send("Page.navigate", { url: `${args.url}/demo.html?${query}` }, sessionId);
        await loaded;
        // What shows once the page is up: the workspace, or a shot's own
        // `ready` selector (the setup screen has no workspace).
        const ready = JSON.stringify(shot.ready ?? "main[data-active='true'] section");
        await evaluate(
          cdp,
          sessionId,
          `(async () => {
            const until = performance.now() + 20000;
            while (!(window.oatsDemo && document.querySelector(${ready}))) {
              if (performance.now() > until) throw new Error("the app did not render");
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            await new Promise((resolve) => setTimeout(resolve, 800));
          })()`
        );
        await evaluate(cdp, sessionId, PAGE_HELPERS);
        if (shot.script) await evaluate(cdp, sessionId, `(async () => { ${shot.script}; })()`);
        // The surfaces cross-fade, and the live contour redraws once a second.
        await evaluate(cdp, sessionId, "new Promise((resolve) => setTimeout(resolve, 1600))");
        const { data } = await cdp.send("Page.captureScreenshot", { format: "png" }, sessionId);
        const file = path.join(args.out, `${shot.name}-${theme}.png`);
        fs.writeFileSync(file, Buffer.from(data, "base64"));
        console.log(file);
      }
    }
  } finally {
    cdp.close();
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5000))]);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      // Chrome can still be closing files; the system cleans its temp directory.
    }
  }
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
