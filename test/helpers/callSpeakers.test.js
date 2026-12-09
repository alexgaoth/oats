const test = require("node:test");
const assert = require("node:assert/strict");

let applyCallRecount;

test.before(async () => {
  ({ applyCallRecount } = await import("../../src/helpers/callSpeakers.mjs"));
});

const sys = (id, timestamp, text, speaker, extra = {}) => ({
  id,
  source: "system",
  timestamp,
  text,
  speaker,
  ...extra,
});
const mic = (id, timestamp, text) => ({ id, source: "mic", timestamp, text });
const heard = (timestamp, text, speaker) => ({ timestamp, text, speaker });

test("a phantom live voice folds into the voice the recount hears", () => {
  // The two-person call that showed seven: short replies after a pause were
  // given a new speaker live.
  const segments = [
    sys("a", 1000, "Okay, so you're interning there?", "speaker_0", {
      speakerName: "Lakota Camp",
      speakerIsPlaceholder: false,
    }),
    mic("b", 2000, "Yeah, second year."),
    sys("c", 3000, "Right, right.", "speaker_6", { speakerIsPlaceholder: true }),
    sys("d", 4000, "Nice, you're crushing it.", "speaker_0", {
      speakerName: "Lakota Camp",
      speakerIsPlaceholder: false,
    }),
  ];
  const { segments: next, changed } = applyCallRecount(segments, [
    heard(1000, "Okay, so you're interning there?", "speaker_0"),
    heard(3000, "Right, right.", "speaker_0"),
    heard(4000, "Nice, you're crushing it.", "speaker_0"),
  ]);
  assert.equal(changed, 1);
  assert.deepEqual(
    next.map((s) => [s.id, s.speaker ?? null, s.speakerName ?? null]),
    [
      ["a", "speaker_0", "Lakota Camp"],
      ["b", null, null],
      ["c", "speaker_0", "Lakota Camp"],
      ["d", "speaker_0", "Lakota Camp"],
    ]
  );
  assert.equal(next[2].speakerIsPlaceholder, false);
  assert.equal(next[1], segments[1], "the microphone's lines are untouched");
});

test("two recounted voices never share a label; the smaller is numbered after the rest", () => {
  const segments = [
    sys("a", 1, "one", "speaker_0"),
    sys("b", 2, "two", "speaker_0"),
    sys("c", 3, "three", "speaker_0"),
    sys("d", 4, "four", "speaker_0"),
  ];
  const { segments: next } = applyCallRecount(segments, [
    heard(1, "one", "speaker_0"),
    heard(2, "two", "speaker_0"),
    heard(3, "three", "speaker_1"),
    heard(4, "four", "speaker_0"),
  ]);
  assert.deepEqual(
    next.map((s) => s.speaker),
    ["speaker_0", "speaker_0", "speaker_1", "speaker_0"]
  );
  assert.equal(next[2].speakerIsPlaceholder, true);
  assert.equal(next[2].speakerName, undefined);
});

test("recount labels are matched to the live ones, not taken as they are", () => {
  // The recount happens to call the one voice speaker_3; the reader knows it
  // as speaker_0.
  const segments = [sys("a", 1, "one", "speaker_0"), sys("b", 2, "two", "speaker_2")];
  const { segments: next } = applyCallRecount(segments, [
    heard(1, "one", "speaker_3"),
    heard(2, "two", "speaker_3"),
  ]);
  assert.deepEqual(
    next.map((s) => s.speaker),
    ["speaker_0", "speaker_0"]
  );
});

test("a new label skips every number the conversation already uses", () => {
  // An earlier sitting of the same conversation holds speaker_4.
  const segments = [
    { id: "old", source: "mic", timestamp: 0, text: "earlier", speaker: "speaker_4" },
    sys("a", 1, "one", "speaker_0"),
    sys("b", 2, "two", "speaker_0"),
    sys("c", 3, "three", "speaker_0"),
  ];
  const { segments: next } = applyCallRecount(segments, [
    heard(1, "one", "speaker_0"),
    heard(2, "two", "speaker_0"),
    heard(3, "three", "speaker_1"),
  ]);
  assert.equal(next[3].speaker, "speaker_5");
  assert.equal(next[0], segments[0]);
});

test("a line somebody locked to a name is never moved", () => {
  const locked = sys("a", 1, "one", "speaker_2", {
    speakerName: "Someone",
    speakerIsPlaceholder: false,
    speakerStatus: "locked",
  });
  const { segments: next, changed } = applyCallRecount(
    [locked, sys("b", 2, "two", "speaker_0")],
    [heard(1, "one", "speaker_0"), heard(2, "two", "speaker_0")]
  );
  assert.equal(next[0], locked);
  assert.equal(changed, 0);
});

test("nothing to match leaves the transcript as it was", () => {
  const segments = [sys("a", 1, "one", "speaker_0")];
  assert.equal(applyCallRecount(segments, []).segments, segments);
  assert.equal(applyCallRecount(segments, undefined).segments, segments);
  assert.equal(applyCallRecount(segments, [heard(9, "other", "speaker_1")]).segments, segments);
});
