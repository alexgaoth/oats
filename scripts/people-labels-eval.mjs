#!/usr/bin/env node
// Would a few answers to "who said this?" let Barley name the people it
// meets again? On meeting series where the same people meet four times (AMI:
// ES2004a to d, ...), Barley asks about a few lines of each meeting, the
// answers (the transcript's truth: a reader who was there) build one voice per
// named person, and each later meeting is named from those voices before any
// question is asked about it.
//
// The lines, their voices and the grouping are the app's own: the speech
// segmenter cuts the lines, ERes2Net embeds each one over kaldiFbank.mjs
// features, roomVoices.mjs groups them and speakerTurns.mjs gives each line
// its group as the reader shows it. Each meeting's lines and voices are
// cached, so later runs only regroup and rename.
//
//   node scripts/people-labels-eval.mjs --corpus ~/oats-asr-cache/ami-room \
//     --model 3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx \
//     --cache ~/oats-asr-cache/ami-room/cache --series ES2004,IS1009,TS3003,EN2002
//   ... --baseline all      the app's grouping alone, every meeting in the corpus
//   ... --known             with --series: how alike a group is to the right
//                           person's voice from another meeting of the series,
//                           and to the nearest wrong one (the naming threshold)
//
// The corpus is scripts/ami-room-corpus.mjs's layout: wav16/<id>.wav and
// trn/<id>.trn, the speaker a global participant name. Nothing leaves this
// computer.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { SpeechSegmenter, SAMPLE_RATE } = await import(
  path.join(here, "../src/helpers/speechSegmenter.mjs")
);
const { computeFbank, NUM_BINS } = await import(path.join(here, "../src/helpers/kaldiFbank.mjs"));
const { groupVoices } = await import(path.join(here, "../src/helpers/roomVoices.mjs"));
const { assignSpeakers } = await import(path.join(here, "../src/helpers/speakerTurns.mjs"));

const MIN_SHARE = 0.05; // a person holds 5% of the speech or more (room-speakers-eval.mjs)
const ASK_MIN_MS = 1500; // a line Barley asks about is long enough to read and to carry a voice

function args(argv) {
  const out = {
    corpus: null,
    model: null,
    cache: null,
    series: [],
    baseline: null,
    known: false,
    json: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const next = () => argv[++i];
    if (argv[i] === "--corpus") out.corpus = next();
    else if (argv[i] === "--model") out.model = next();
    else if (argv[i] === "--cache") out.cache = next();
    else if (argv[i] === "--series") out.series = next().split(",").filter(Boolean);
    else if (argv[i] === "--baseline") out.baseline = next();
    else if (argv[i] === "--known") out.known = true;
    else if (argv[i] === "--json") out.json = next();
  }
  if (!out.corpus || !out.cache || (!out.series.length && !out.baseline)) {
    console.error(
      "usage: people-labels-eval.mjs --corpus DIR --model MODEL.onnx --cache DIR [--series ES2004,..] [--baseline all|A,B] [--json OUT]"
    );
    process.exit(2);
  }
  return out;
}

function readWav16(file) {
  const buf = fs.readFileSync(file);
  let off = 12;
  while (off < buf.length - 8) {
    const tag = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (tag === "fmt " && buf.readUInt32LE(off + 12) !== SAMPLE_RATE) {
      throw new Error(`${file}: not ${SAMPLE_RATE} Hz`);
    }
    if (tag === "data") {
      const data = buf.subarray(off + 8, off + 8 + size);
      return new Int16Array(data.buffer, data.byteOffset, data.length >> 1);
    }
    off += 8 + size;
  }
  throw new Error(`${file}: no data chunk`);
}

/** "start end<TAB>SPEAKER:<TAB>words"; turns of breaths and noises only are left out. */
function readTrn(file) {
  const turns = [];
  for (const raw of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*\t?\s*([^:\s]+):\s*(.*)$/.exec(raw);
    if (!m) continue;
    const [start, end] = [Number(m[1]), Number(m[2])];
    if (end > start && /[a-z]{2,}/i.test(m[4]))
      turns.push({ start, end, speaker: m[3], words: m[4] });
  }
  return turns;
}

function segment(pcm) {
  const segmenter = new SpeechSegmenter();
  const out = [];
  for (let i = 0; i < pcm.length; i += SAMPLE_RATE / 2) {
    out.push(...segmenter.push(pcm.subarray(i, Math.min(pcm.length, i + SAMPLE_RATE / 2))));
  }
  out.push(...segmenter.flush());
  return out.map((s, n) => ({ id: String(n), startMs: s.startMs, endMs: s.endMs }));
}

async function embed(ort, session, pcm, line) {
  let a = line.startMs / 1000;
  let b = line.endMs / 1000;
  if (b - a < 0.5) return null;
  if (b - a > 8) [a, b] = [(a + b) / 2 - 4, (a + b) / 2 + 4];
  const from = Math.floor(a * SAMPLE_RATE);
  const samples = new Float32Array(Math.floor(b * SAMPLE_RATE) - from);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm[from + i] / 32768;
  const { features, numFrames } = computeFbank(samples);
  const input = session.inputNames[0];
  const out = await session.run({
    [input]: new ort.Tensor("float32", features, [1, numFrames, NUM_BINS]),
  });
  return Float32Array.from(out[session.outputNames[0]].data);
}

/**
 * Each line's person, by room-speakers-eval.mjs's rule: whoever holds most of
 * its time; null when nobody's words cover it or nobody holds half of it;
 * "other" for someone under MIN_SHARE of the speech.
 */
function truthOf(lines, turns) {
  const time = new Map();
  for (const t of turns) time.set(t.speaker, (time.get(t.speaker) ?? 0) + t.end - t.start);
  const total = [...time.values()].reduce((a, b) => a + b, 0);
  const people = [...time].filter(([, t]) => t / total >= MIN_SHARE).map(([s]) => s);
  for (const line of lines) {
    const share = new Map();
    let speech = 0;
    const said = [];
    for (const t of turns) {
      const o = Math.min(line.endMs, t.end * 1000) - Math.max(line.startMs, t.start * 1000);
      if (o > 0) {
        share.set(t.speaker, (share.get(t.speaker) ?? 0) + o);
        speech += o;
        said.push(t);
      }
    }
    line.who = null;
    if (!speech) continue;
    const [who, ms] = [...share].sort((a, b) => b[1] - a[1])[0];
    if (ms < 0.5 * (line.endMs - line.startMs) && ms < 0.5 * speech) continue;
    line.who = people.includes(who) ? who : "other";
    line.words = said
      .filter((t) => t.speaker === who)
      .map((t) => t.words)
      .join(" ")
      .slice(0, 160);
  }
  return people;
}

let ortSession = null;
async function meeting(opts, id) {
  const file = path.join(opts.cache, `${id}.json`);
  if (fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const l of cached.lines) if (l.embedding) l.embedding = Float32Array.from(l.embedding);
    return cached;
  }
  if (!ortSession) {
    const ort = require("onnxruntime-node");
    ortSession = {
      ort,
      session: await ort.InferenceSession.create(opts.model, { intraOpNumThreads: 1 }),
    };
  }
  const pcm = readWav16(path.join(opts.corpus, "wav16", `${id}.wav`));
  const lines = segment(pcm);
  for (const l of lines) l.embedding = await embed(ortSession.ort, ortSession.session, pcm, l);
  const people = truthOf(lines, readTrn(path.join(opts.corpus, "trn", `${id}.trn`)));
  const out = { id, people, lines };
  fs.mkdirSync(opts.cache, { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      ...out,
      lines: lines.map((l) => ({
        ...l,
        embedding: l.embedding ? Array.from(l.embedding, (v) => Math.round(v * 1e5) / 1e5) : null,
      })),
    })
  );
  return out;
}

const unit = (v) => {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const n = Math.sqrt(s) || 1;
  return Float64Array.from(v, (x) => x / n);
};
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const centreOf = (vectors) => {
  const sum = new Float64Array(vectors[0].length);
  for (const v of vectors) for (let i = 0; i < sum.length; i++) sum[i] += v[i];
  return unit(sum);
};

/** The app's grouping: each line's group as the reader shows it (null: no label). Seeded, so kept. */
const grouped = new WeakMap();
function appGroups(lines) {
  if (!grouped.has(lines)) {
    const turns = groupVoices(lines);
    const { assignments } = assignSpeakers(lines, turns);
    grouped.set(lines, new Map(lines.map((l) => [l.id, assignments.get(l.id) ?? null])));
  }
  return grouped.get(lines);
}

/** The best one-to-one match of keys to values by `gain(key, value)`; pairs under `floor` are not made. */
function bestMatch(keys, values, gain, floor = -Infinity) {
  let best = { total: 0, pairs: new Map() };
  const search = (i, used, pairs, total) => {
    if (i === keys.length) {
      if (total > best.total) best = { total, pairs: new Map(pairs) };
      return;
    }
    search(i + 1, used, pairs, total);
    for (const v of values) {
      if (used.has(v)) continue;
      const g = gain(keys[i], v);
      if (!(g >= floor)) continue;
      used.add(v);
      pairs.set(keys[i], v);
      search(i + 1, used, pairs, total + g);
      used.delete(v);
      pairs.delete(keys[i]);
    }
  };
  search(0, new Set(), new Map(), 0);
  return best.pairs;
}

/** The app's grouping alone: lines on the right person under the best match of groups to people. */
function baseline(m) {
  const groups = appGroups(m.lines);
  const scored = m.lines.filter((l) => l.who);
  const labels = [...new Set(scored.map((l) => groups.get(l.id)).filter(Boolean))];
  const people = m.people.filter((p) => scored.some((l) => l.who === p));
  const pairs = bestMatch(
    labels,
    people,
    (g, p) => scored.filter((l) => groups.get(l.id) === g && l.who === p).length
  );
  const right = scored.filter((l) => pairs.get(groups.get(l.id)) === l.who).length;
  return {
    people: people.length,
    shown: labels.length,
    lines: scored.length,
    right: right / scored.length,
  };
}

/**
 * Names for a meeting's groups from the voices Barley knows: a group takes the
 * name whose voice is nearest its centre, one name a group, only at `floor`
 * alike or more. Returns { groups, names: Map(group -> person), sims }.
 */
function nameGroups(lines, groups, voices, floor) {
  const byGroup = new Map();
  for (const l of lines) {
    const g = groups.get(l.id);
    if (!g || !l.embedding) continue;
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(unit(l.embedding));
  }
  const centres = new Map([...byGroup].map(([g, vs]) => [g, centreOf(vs)]));
  const known = [...voices.keys()];
  const sim = (g, p) => dot(centres.get(g), voices.get(p).centre);
  const names = bestMatch([...centres.keys()], known, sim, floor);
  return { centres, names, sim };
}

/**
 * Each line named on its own: the known voice nearest its voice, at `floor`
 * alike or more and `margin` ahead of the next; otherwise its group's name.
 * Lines too short to carry a voice take their group's name.
 */
function nameLines(lines, groups, groupNames, voices, floor, margin) {
  const known = [...voices];
  const names = new Map();
  for (const l of lines) {
    const fallback = groupNames.get(groups.get(l.id)) ?? null;
    if (!l.embedding || !known.length) {
      names.set(l.id, fallback);
      continue;
    }
    const v = unit(l.embedding);
    const ranked = known.map(([p, voice]) => [p, dot(v, voice.centre)]).sort((a, b) => b[1] - a[1]);
    const [top, next] = [ranked[0], ranked[1] ?? [null, -1]];
    names.set(l.id, top[1] >= floor && top[1] - next[1] >= margin ? top[0] : fallback);
  }
  return names;
}

/** Lines Barley would ask about in a group: long enough, nearest the group's centre first. */
function questionsFor(lines, groups, centres, group, count, asked) {
  return lines
    .filter(
      (l) =>
        groups.get(l.id) === group &&
        l.embedding &&
        l.endMs - l.startMs >= ASK_MIN_MS &&
        !asked.has(l.id)
    )
    .map((l) => ({ l, s: dot(unit(l.embedding), centres.get(group)) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, count)
    .map((x) => x.l);
}

/**
 * One series, meeting by meeting. Before a meeting's questions its groups are
 * named from the voices Barley knows; then Barley asks `perGroup` questions
 * about each group without a name and `confirm` about each named one, and
 * every answer adds its line's voice to that person's.
 */
function runSeries(meetings, { perGroup, confirm, floor, margin = 0.05 }) {
  const voices = new Map(); // person -> { sum, n, centre }
  const rows = [];
  meetings.forEach((m, index) => {
    const groups = appGroups(m.lines);
    const { centres, names } = nameGroups(m.lines, groups, voices, floor);
    const scored = m.lines.filter((l) => l.who);
    const tally = (nameOf) => {
      let right = 0;
      let wrong = 0;
      for (const l of scored) {
        const name = nameOf(l);
        if (!name) continue;
        if (name === l.who) right++;
        else wrong++;
      }
      return {
        right: right / scored.length,
        wrong: wrong / scored.length,
        unnamed: (scored.length - right - wrong) / scored.length,
      };
    };
    const byGroup = tally((l) => names.get(groups.get(l.id)));
    const lineNames = nameLines(m.lines, groups, names, voices, floor, margin);
    const byLine = tally((l) => lineNames.get(l.id));
    const { right, wrong } = byGroup;
    const peopleNamed = m.people.filter(
      (p) =>
        [...names.values()].includes(p) &&
        [...names].some(
          ([g, n]) =>
            n === p &&
            scored.filter((l) => groups.get(l.id) === g && l.who === p).length * 2 >
              scored.filter((l) => groups.get(l.id) === g).length
        )
    ).length;
    // The questions, answered from the transcript; "other" and unknown lines are skipped.
    const asked = new Set();
    let questions = 0;
    for (const g of centres.keys()) {
      const count = names.has(g) ? confirm : perGroup;
      for (const l of questionsFor(m.lines, groups, centres, g, count, asked)) {
        asked.add(l.id);
        questions++;
        if (!l.who || l.who === "other") continue;
        const v = unit(l.embedding);
        const voice = voices.get(l.who) ?? { sum: new Float64Array(v.length), n: 0 };
        for (let i = 0; i < v.length; i++) voice.sum[i] += v[i];
        voice.n++;
        voice.centre = unit(voice.sum);
        voices.set(l.who, voice);
      }
    }
    rows.push({
      id: m.id,
      index,
      lines: scored.length,
      right,
      wrong,
      unnamed: 1 - right - wrong,
      line: byLine,
      oracle: baseline(m).right,
      people: m.people.length,
      peopleNamed,
      questions,
      known: voices.size,
    });
  });
  return rows;
}

const opts = args(process.argv.slice(2));
const ids = fs
  .readdirSync(path.join(opts.corpus, "wav16"))
  .filter((f) => f.endsWith(".wav"))
  .map((f) => f.replace(/\.wav$/, ""))
  .sort();
const pct = (v) => `${(v * 100).toFixed(1)}%`;
const report = {};

if (opts.baseline) {
  const list = opts.baseline === "all" ? ids : opts.baseline.split(",");
  const rows = [];
  for (const id of list) {
    const m = await meeting(opts, id);
    const r = { id, ...baseline(m) };
    rows.push(r);
    console.log(
      `${id}\tpeople=${r.people} shown=${r.shown}\tlines=${r.lines}\tright=${pct(r.right)}`
    );
  }
  const mean = rows.reduce((s, r) => s + r.right, 0) / rows.length;
  console.log(
    `BASELINE ${rows.length} meetings\tright count ${rows.filter((r) => r.shown === r.people).length}/${rows.length}\tright=${pct(mean)}\tshown: ${rows.map((r) => `${r.shown}/${r.people}`).join(" ")}`
  );
  report.baseline = rows;
}

if (opts.series.length) {
  const series = opts.series.map((prefix) => ids.filter((id) => id.startsWith(prefix)));
  const loaded = [];
  for (const list of series) {
    const ms = [];
    for (const id of list) ms.push(await meeting(opts, id));
    loaded.push(ms);
  }
  report.series = {};
  for (const perGroup of [1, 2, 3, 5]) {
    for (const floor of [0.3, 0.4, 0.5, 0.6]) {
      const settings = { perGroup, confirm: 1, floor };
      const all = loaded.map((ms) => runSeries(ms, settings));
      const byIndex = [1, 2, 3].map((i) => all.map((rows) => rows[i]).filter(Boolean));
      const avg = (rows, k) => rows.reduce((s, r) => s + r[k], 0) / rows.length;
      const avgLine = (rows, k) => rows.reduce((s, r) => s + r.line[k], 0) / rows.length;
      const line = byIndex
        .map(
          (rows, i) =>
            `m${i + 2}: groups ${pct(avg(rows, "right"))}/${pct(avg(rows, "wrong"))} lines ${pct(avgLine(rows, "right"))}/${pct(avgLine(rows, "wrong"))} (best grouping ${pct(avg(rows, "oracle"))})`
        )
        .join(" | ");
      const asked = all.map((rows) => rows[0].questions);
      console.log(
        `ask ${perGroup}/group, floor ${floor}\tfirst meeting: ${asked.join(",")} questions\t${line}`
      );
      report.series[`${perGroup}-${floor}`] = all;
    }
  }
}
/** A meeting's groups that are one person: 70% of their lines or more, with the lines' voices. */
function peopleGroups(m) {
  const groups = appGroups(m.lines);
  const byGroup = new Map();
  for (const l of m.lines) {
    const g = groups.get(l.id);
    if (!g || !l.embedding) continue;
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(l);
  }
  const out = [];
  for (const lines of byGroup.values()) {
    const counts = new Map();
    for (const l of lines) if (l.who) counts.set(l.who, (counts.get(l.who) ?? 0) + 1);
    const [owner, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    if (!owner || owner === "other" || n / lines.length < 0.7) continue;
    out.push({ person: owner, centre: centreOf(lines.map((l) => unit(l.embedding))) });
  }
  return out;
}

// What the app would keep at Stop once a group is named: the group's centre.
// For each meeting, each person's voice is their group's centre in the
// earliest other meeting of the series; each of the meeting's groups is then
// compared with the right person's voice and with the nearest other person's.
if (opts.known && opts.series.length) {
  const right = [];
  const wrong = [];
  for (const prefix of opts.series) {
    const list = ids.filter((id) => id.startsWith(prefix));
    const groups = new Map();
    for (const id of list) groups.set(id, peopleGroups(await meeting(opts, id)));
    for (const target of list) {
      const known = new Map();
      for (const other of list.filter((id) => id !== target)) {
        for (const g of groups.get(other)) if (!known.has(g.person)) known.set(g.person, g.centre);
      }
      for (const g of groups.get(target)) {
        if (!known.has(g.person)) continue;
        right.push(dot(g.centre, known.get(g.person)));
        wrong.push(
          Math.max(...[...known].filter(([p]) => p !== g.person).map(([, v]) => dot(g.centre, v)))
        );
      }
    }
  }
  const q = (xs, p) =>
    [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))].toFixed(2);
  console.log(
    `KNOWN ${right.length} groups\tright person: lowest ${q(right, 0)}, median ${q(right, 0.5)}\tnearest other: median ${q(wrong, 0.5)}, highest ${q(wrong, 1)}`
  );
  report.known = { right, wrong };
}
if (opts.json) fs.writeFileSync(opts.json, JSON.stringify(report, null, 2));
