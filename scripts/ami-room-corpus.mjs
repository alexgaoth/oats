#!/usr/bin/env node
// Lay out AMI meetings for scripts/room-speakers-eval.mjs and
// scripts/people-labels-eval.mjs: wav16/<id>.wav (the first microphone of the
// table array, one far microphone, like a laptop on the table) and
// trn/<id>.trn (each speaker's segments with their words, in the Santa
// Barbara Corpus's "start end<TAB>SPEAKER:<TAB>words" form).
//
// The speaker is AMI's global participant name (FEE013, MEE014, ...), so one
// person keeps one name across the four meetings of a series (ES2004a to d).
//
//   node scripts/ami-room-corpus.mjs --ami ~/oats-asr-cache/AMI --out ~/oats-asr-cache/ami-room
//
// --ami holds audio/<id>.Array1-01.wav and the AMI manual annotations 1.6.2
// (corpusResources/meetings.xml, segments/, words/). AMI is CC BY 4.0. Nothing
// leaves this computer.

import fs from "node:fs";
import path from "node:path";

function args(argv) {
  const out = { ami: null, out: null, ids: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--ami") out.ami = argv[++i];
    else if (argv[i] === "--out") out.out = argv[++i];
    else if (argv[i] === "--ids") out.ids = argv[++i].split(",").filter(Boolean);
  }
  if (!out.ami || !out.out) {
    console.error("usage: ami-room-corpus.mjs --ami DIR --out DIR [--ids ES2004a,ES2004b]");
    process.exit(2);
  }
  return out;
}

const attr = (text, name) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(text);
  return m ? m[1] : null;
};

const decode = (text) =>
  text
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** observation -> { agent letter: global participant name } */
function readMeetings(file) {
  const meetings = new Map();
  const xml = fs.readFileSync(file, "latin1");
  for (const m of xml.matchAll(/<meeting\b([^>]*)>([\s\S]*?)<\/meeting>/g)) {
    const id = attr(m[1], "observation");
    const agents = {};
    for (const s of m[2].matchAll(/<speaker\b([^>]*)\/?>/g)) {
      agents[attr(s[1], "nxt_agent")] = attr(s[1], "global_name");
    }
    meetings.set(id, agents);
  }
  return meetings;
}

/** The words file's elements in order: { id, word } (word only for <w>, not punctuation). */
function readWords(file) {
  const xml = fs.readFileSync(file, "latin1");
  const order = [];
  const index = new Map();
  for (const m of xml.matchAll(
    /<(w|vocalsound|disfmarker|gap|pause|nonvocalsound|comment)\b([^>]*?)(?:\/>|>([^<]*)<\/\1>)/g
  )) {
    const id = attr(m[2], "nite:id");
    const word = m[1] === "w" && attr(m[2], "punc") !== "true" ? decode((m[3] ?? "").trim()) : null;
    index.set(id, order.length);
    order.push({ id, word });
  }
  return { order, index };
}

/** Segments with their times and words: { start, end, text }. */
function readSegments(file, words) {
  const xml = fs.readFileSync(file, "latin1");
  const out = [];
  for (const m of xml.matchAll(/<segment\b([^>]*)>([\s\S]*?)<\/segment>/g)) {
    const start = Number(attr(m[1], "transcriber_start"));
    const end = Number(attr(m[1], "transcriber_end"));
    const text = [];
    for (const child of m[2].matchAll(/href="[^"#]*#([^"]*)"/g)) {
      const ids = [...child[1].matchAll(/id\(([^)]*)\)/g)].map((x) => x[1]);
      const from = words.index.get(ids[0]);
      const to = words.index.get(ids.at(-1));
      if (from === undefined || to === undefined) continue;
      for (let i = from; i <= to; i++) if (words.order[i].word) text.push(words.order[i].word);
    }
    if (end > start) out.push({ start, end, text: text.join(" ") });
  }
  return out;
}

const opts = args(process.argv.slice(2));
const meetings = readMeetings(path.join(opts.ami, "annotations/corpusResources/meetings.xml"));
const audio = path.join(opts.ami, "audio");
const ids =
  opts.ids ??
  fs
    .readdirSync(audio)
    .filter((f) => f.endsWith(".Array1-01.wav"))
    .map((f) => f.replace(".Array1-01.wav", ""))
    .sort();
fs.mkdirSync(path.join(opts.out, "wav16"), { recursive: true });
fs.mkdirSync(path.join(opts.out, "trn"), { recursive: true });
const people = {};
for (const id of ids) {
  const agents = meetings.get(id);
  if (!agents) throw new Error(`${id}: not in meetings.xml`);
  const rows = [];
  for (const [agent, person] of Object.entries(agents)) {
    const base = path.join(opts.ami, "annotations");
    const segFile = path.join(base, "segments", `${id}.${agent}.segments.xml`);
    const wordFile = path.join(base, "words", `${id}.${agent}.words.xml`);
    if (!fs.existsSync(segFile) || !fs.existsSync(wordFile)) continue;
    for (const s of readSegments(segFile, readWords(wordFile))) rows.push({ ...s, person });
  }
  rows.sort((a, b) => a.start - b.start || a.end - b.end);
  fs.writeFileSync(
    path.join(opts.out, "trn", `${id}.trn`),
    rows
      .map((r) => `${r.start.toFixed(3)} ${r.end.toFixed(3)}\t${r.person}:\t${r.text}`)
      .join("\n") + "\n"
  );
  const link = path.join(opts.out, "wav16", `${id}.wav`);
  fs.rmSync(link, { force: true });
  fs.symlinkSync(path.join(audio, `${id}.Array1-01.wav`), link);
  people[id] = agents;
  const speech = new Map();
  for (const r of rows) speech.set(r.person, (speech.get(r.person) ?? 0) + r.end - r.start);
  console.log(
    `${id}\t${rows.length} segments\t${[...speech].map(([p, t]) => `${p} ${Math.round(t)} s`).join(", ")}`
  );
}
fs.writeFileSync(path.join(opts.out, "people.json"), JSON.stringify(people, null, 2) + "\n");
