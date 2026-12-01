const test = require("node:test");
const assert = require("node:assert/strict");

let knownVoices, rankPeople, KNOWN_VOICES;

test.before(async () => {
  ({ knownVoices, rankPeople, KNOWN_VOICES } = await import("../../src/helpers/knownVoices.mjs"));
});

const DIM = 8;
/** The i-th axis: voices along different axes are 0 alike. */
const axis = (i) => Array.from({ length: DIM }, (_, j) => (j === i ? 1 : 0));
/** A voice `similarity` alike to axis `i`, the rest along axis `j`. */
const near = (i, similarity, j = DIM - 1) => {
  const v = axis(i).map((x, k) => x * similarity + (k === j ? Math.sqrt(1 - similarity ** 2) : 0));
  return v;
};

const maya = { id: 1, name: "Maya", voices: [axis(0)] };
const theo = { id: 2, name: "Theo", voices: [axis(1)] };

test("the thresholds are the measured ones", () => {
  assert.deepEqual({ ...KNOWN_VOICES }, { SURE: 0.75, MARGIN: 0.2, ASK: 0.6 });
});

test("a voice as alike as the same person in another meeting is named", () => {
  const out = knownVoices({ speaker_00: near(0, 0.9), speaker_01: near(1, 0.86) }, [maya, theo]);
  assert.deepEqual(out.speaker_00, { id: 1, name: "Maya", similarity: 0.9, sure: true });
  assert.deepEqual(out.speaker_01, { id: 2, name: "Theo", similarity: 0.86, sure: true });
});

test("between 0.6 and 0.75 alike is Barley's guess, not a name", () => {
  const out = knownVoices({ speaker_00: near(0, 0.68) }, [maya, theo]);
  assert.equal(out.speaker_00.name, "Maya");
  assert.equal(out.speaker_00.sure, false);
});

test("under 0.6 is a voice Barley has not met", () => {
  assert.deepEqual(knownVoices({ speaker_00: near(0, 0.55) }, [maya, theo]), {});
});

test("too close to call: a name less than 0.2 ahead of the next person is only a guess", () => {
  const between = [0.8, 0.65, 0, 0, 0, 0, 0, 0];
  const out = knownVoices({ speaker_00: between }, [maya, theo]);
  assert.equal(out.speaker_00.name, "Maya");
  assert.equal(out.speaker_00.sure, false);
});

test("one person names one voice of a conversation, the most alike", () => {
  const out = knownVoices({ speaker_00: near(0, 0.8), speaker_01: near(0, 0.95) }, [maya]);
  assert.equal(out.speaker_01.name, "Maya");
  assert.equal(out.speaker_00, undefined);
});

test("a person is as alike as their nearest voice, so each room they were named in counts", () => {
  const twoRooms = { id: 1, name: "Maya", voices: [axis(0), axis(2)] };
  const out = knownVoices({ speaker_00: near(2, 0.88) }, [twoRooms, theo]);
  assert.equal(out.speaker_00.name, "Maya");
  assert.equal(out.speaker_00.sure, true);
});

test("a voice from another model (another length) is never compared", () => {
  const other = { id: 3, name: "Ines", voices: [Array.from({ length: 4 }, () => 0.5)] };
  assert.deepEqual(knownVoices({ speaker_00: near(0, 0.9).slice(0, DIM) }, [other]), {});
});

test("nothing known, nothing named; empty or missing voices are skipped", () => {
  assert.deepEqual(knownVoices({ speaker_00: axis(0) }, []), {});
  assert.deepEqual(knownVoices({}, [maya]), {});
  assert.deepEqual(knownVoices(null, null), {});
  assert.deepEqual(
    knownVoices({ speaker_00: [] }, [maya, { id: 4, name: "", voices: [axis(0)] }]),
    {}
  );
});

test("lengths do not matter, only directions", () => {
  const out = knownVoices({ speaker_00: near(0, 0.9).map((v) => v * 7) }, [
    { ...maya, voices: [axis(0).map((v) => v * 0.1)] },
  ]);
  assert.equal(out.speaker_00.similarity, 0.9);
});

test("rankPeople: everyone Barley knows by how alike their nearest voice is, the most alike first", () => {
  const twoRooms = { id: 1, name: "Maya", voices: [axis(0), axis(2)] };
  // 0.7 along Maya's second voice, the rest (0.714) along Theo's.
  const ranked = rankPeople(near(2, 0.7, 1), [twoRooms, theo]);
  assert.deepEqual(
    ranked.map((r) => [r.name, r.similarity]),
    [
      ["Theo", 0.714],
      ["Maya", 0.7],
    ]
  );
});

test("rankPeople: a person with no voice of this model is left out; no voice, nobody", () => {
  const other = { id: 3, name: "Ines", voices: [Array.from({ length: 4 }, () => 0.5)] };
  assert.deepEqual(
    rankPeople(axis(0), [maya, other]).map((r) => r.name),
    ["Maya"]
  );
  assert.deepEqual(rankPeople([], [maya]), []);
  assert.deepEqual(rankPeople(null, [maya]), []);
});
