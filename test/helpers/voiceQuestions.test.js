const test = require("node:test");
const assert = require("node:assert/strict");

let voiceQuestions, VOICE_QUESTIONS;

test.before(async () => {
  ({ voiceQuestions, VOICE_QUESTIONS } = await import("../../src/helpers/voiceQuestions.mjs"));
});

const T0 = 1_764_400_000_000;
let ids = 0;
/** One transcript line of `speaker` from `fromS` to `toS` seconds, as the speaker pass leaves it. */
const line = (speaker, fromS, toS, text = "a line said in the room", extra = {}) => ({
  id: `s${++ids}`,
  text,
  source: "mic",
  speaker,
  speakerIsPlaceholder: true,
  startMs: fromS * 1000,
  endMs: toS * 1000,
  timestamp: T0 + fromS * 1000,
  ...extra,
});
/** One id a person, as room_people gives: the same name (any case) is the same person. */
const people = new Map();
const idOf = (name) => {
  const key = name.trim().toLowerCase();
  if (!people.has(key)) people.set(key, people.size + 1);
  return people.get(key);
};
const voice = (speaker, ...candidates) => ({
  speaker,
  candidates: candidates.map(([name, similarity]) => ({ id: idOf(name), name, similarity })),
});

test("the rules are the ones the doc gives", () => {
  assert.deepEqual(
    { ...VOICE_QUESTIONS, LINE_MS: [...VOICE_QUESTIONS.LINE_MS] },
    { MIN_SHARE: 0.05, MAX: 3, LINE_MS: [2000, 12000], MAX_CHARS: 200 }
  );
});

test("a voice under 5% of the talk is not asked about; the voices that talked most come first", () => {
  const segments = [
    line("speaker_1", 0, 10),
    line("speaker_2", 10, 40),
    line("speaker_3", 40, 41.5),
    line("speaker_1", 42, 52),
  ];
  const asked = voiceQuestions(segments, [
    voice("speaker_1"),
    voice("speaker_2"),
    voice("speaker_3"),
  ]);
  assert.deepEqual(
    asked.map((q) => q.speaker),
    ["speaker_2", "speaker_1"]
  );
});

test("at most three questions a conversation", () => {
  const segments = [1, 2, 3, 4].map((n) => line(`speaker_${n}`, n * 10, n * 10 + 5 + n));
  const asked = voiceQuestions(
    segments,
    [1, 2, 3, 4].map((n) => voice(`speaker_${n}`))
  );
  assert.deepEqual(
    asked.map((q) => q.speaker),
    ["speaker_4", "speaker_3", "speaker_2"]
  );
});

test("three a conversation in all: voices asked about on an earlier visit count", () => {
  const segments = [1, 2, 3, 4, 5].map((n) => line(`speaker_${n}`, n * 10, n * 10 + 4 + n));
  const voices = [1, 2, 3, 4, 5].map((n) => voice(`speaker_${n}`));
  assert.deepEqual(
    voiceQuestions(segments, voices, { asked: 1 }).map((q) => q.speaker),
    ["speaker_5", "speaker_4"]
  );
  assert.deepEqual(voiceQuestions(segments, voices, { asked: 3 }), []);
  assert.deepEqual(voiceQuestions(segments, voices, { asked: 7 }), []);
  assert.equal(voiceQuestions(segments, voices, { asked: Number.NaN }).length, 3);
});

test("two people close together: both names; a clear lead: Barley's guess; nobody alike: a name field", () => {
  const segments = [line("speaker_1", 0, 9), line("speaker_2", 9, 17), line("speaker_3", 17, 24)];
  const asked = voiceQuestions(segments, [
    voice("speaker_1", ["Maya", 0.7], ["Theo", 0.62]),
    voice("speaker_2", ["Ines", 0.72], ["Sam", 0.5]),
    voice("speaker_3"),
  ]);
  assert.deepEqual(
    asked.map((q) => q.choices),
    [["Maya", "Theo"], ["Ines"], []]
  );
});

test("a person is one voice's guess: the voice most like them gets it", () => {
  const segments = [line("speaker_1", 0, 9), line("speaker_2", 9, 17)];
  const asked = voiceQuestions(segments, [
    voice("speaker_1", ["Maya", 0.7]),
    voice("speaker_2", ["Maya", 0.66], ["Theo", 0.61]),
  ]);
  assert.deepEqual(
    asked.map((q) => q.choices),
    [["Maya"], ["Theo"]]
  );
});

test("under ASK (0.6) alike is not offered", () => {
  const asked = voiceQuestions([line("speaker_1", 0, 9)], [voice("speaker_1", ["Maya", 0.59])]);
  assert.deepEqual(asked[0].choices, []);
});

test("a named voice is not asked about, and its name is not offered for another voice", () => {
  const segments = [
    line("speaker_1", 0, 9, "I'll send the numbers on Friday", {
      speakerName: "Maya",
      speakerIsPlaceholder: false,
    }),
    line("speaker_2", 9, 17),
  ];
  const asked = voiceQuestions(segments, [
    voice("speaker_1", ["Maya", 0.9]),
    voice("speaker_2", ["maya ", 0.7], ["Theo", 0.65]),
  ]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].speaker, "speaker_2");
  assert.deepEqual(asked[0].choices, ["Theo"]);
});

test("the line: the voice's longest of 2 to 12 s, else its longest, cut at a word", () => {
  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
  const segments = [
    line("speaker_1", 0, 1, "Yes."),
    line("speaker_1", 1, 6, "Five seconds of it"),
    line("speaker_1", 6, 9, "Three seconds"),
    line("speaker_1", 9, 24, "Fifteen seconds, too long to be sure it is one person"),
    line("speaker_2", 24, 39, long),
  ];
  const [one, two] = voiceQuestions(segments, [voice("speaker_1"), voice("speaker_2")]);
  assert.equal(one.text, "Five seconds of it");
  assert.equal(one.segmentId, segments[1].id);
  assert.ok(two.text.endsWith("…"));
  assert.ok(two.text.length <= 201);
  assert.ok(long.startsWith(two.text.slice(0, -1)));
  assert.ok(!two.text.slice(0, -1).endsWith(" "));
});

test("the time is the transcript's: from the conversation's first line", () => {
  const segments = [line("speaker_1", 0, 30), line("speaker_2", 75, 80, "Over a minute in")];
  const asked = voiceQuestions(segments, [voice("speaker_2")]);
  assert.equal(asked[0].at, "1:15");
});

test("nothing timed, nothing to ask, or nothing given: no questions", () => {
  assert.deepEqual(voiceQuestions([], [voice("speaker_1")]), []);
  assert.deepEqual(voiceQuestions(null, null), []);
  assert.deepEqual(voiceQuestions([line("speaker_1", 0, 9)], []), []);
  assert.deepEqual(
    voiceQuestions([{ id: "x", text: "untimed", speaker: "speaker_1" }], [voice("speaker_1")]),
    []
  );
});
