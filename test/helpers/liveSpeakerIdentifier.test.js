const test = require("node:test");
const assert = require("node:assert/strict");
const { LiveSpeakerIdentifier } = require("../../src/helpers/liveSpeakerIdentifier");

// Unit vectors with an exact cosine to a reference voice: the identifier only
// ever compares directions, so these stand in for real embeddings.
const DIM = 8;
const axis = (i) => {
  const v = new Float32Array(DIM);
  v[i] = 1;
  return v;
};
/** A vector whose cosine to axis(a) is `cos`, leaning toward axis(b). */
const toward = (a, b, cos) => {
  const v = new Float32Array(DIM);
  v[a] = cos;
  v[b] = Math.sqrt(1 - cos * cos);
  return v;
};

const identifier = (voices = []) => {
  const id = new LiveSpeakerIdentifier();
  id.maxSpeakers = 7;
  for (const [speakerId, embedding, count = 3] of voices) {
    id.transientEmbeddings.set(speakerId, embedding);
    id.transientCounts.set(speakerId, count);
    const n = Number(speakerId.split("_")[1]);
    id.nextLiveIndex = Math.max(id.nextLiveIndex, n + 1);
  }
  id.getSpeakerProfiles = () => [];
  return id;
};

test("one voice at 0.6 is the same person, where 0.65 once split it", () => {
  const id = identifier([["speaker_0", axis(0)]]);
  const resolved = id._resolveSpeakerForEmbedding(toward(0, 1, 0.6), { mayCreate: true });
  assert.equal(resolved.speakerId, "speaker_0");
  assert.equal(id.transientEmbeddings.size, 1);
});

test("a voice near two clusters joins the nearer, never starting a third", () => {
  // Both clusters are this voice split in two; the margin rule refused both.
  const id = identifier([
    ["speaker_0", axis(0)],
    // 0.74 and 0.75 to the clip: inside the old 0.03 margin.
    ["speaker_1", toward(0, 2, 0.99)],
  ]);
  const resolved = id._resolveSpeakerForEmbedding(toward(0, 1, 0.75), { mayCreate: true });
  assert.ok(["speaker_0", "speaker_1"].includes(resolved.speakerId));
  assert.equal(id.transientEmbeddings.size, 2);
});

test("a different person (0.3) with a whole turn behind them is somebody new", () => {
  const id = identifier([["speaker_0", axis(0)]]);
  const resolved = id._resolveSpeakerForEmbedding(toward(0, 1, 0.3), { mayCreate: true });
  assert.equal(resolved.speakerId, "speaker_1");
  assert.equal(id.transientEmbeddings.size, 2);
});

test("too little to be sure: the nearest voice, provisionally, and nobody new", () => {
  const id = identifier([
    ["speaker_0", axis(0)],
    ["speaker_1", axis(1)],
  ]);
  const before = Float32Array.from(id.transientEmbeddings.get("speaker_1"));
  const resolved = id._resolveSpeakerForEmbedding(toward(1, 2, 0.3), {
    mayCreate: false,
    updateCentroid: true,
  });
  assert.equal(resolved.speakerId, "speaker_1");
  assert.equal(resolved.matched, false);
  assert.equal(id.transientEmbeddings.size, 2);
  // Thin evidence does not drag the voice it was lent to.
  assert.deepEqual(id.transientEmbeddings.get("speaker_1"), before);
});

test("a clip before anybody has been heard labels nothing", () => {
  const id = identifier();
  assert.equal(id._resolveSpeakerForEmbedding(axis(0), { mayCreate: false }), null);
  assert.equal(id.transientEmbeddings.size, 0);
});

test("a live clip never pins its turn unless it matched", async () => {
  const id = identifier([["speaker_0", axis(0)]]);
  id.enabled = true;
  id.speechChunks = [new Float32Array(16000 * 2)];
  id.segmentEndSample = 32000;
  const embeddings = require("../../src/helpers/speakerEmbeddings");
  const original = embeddings.extractEmbeddingFromSamples;
  try {
    embeddings.extractEmbeddingFromSamples = async () => toward(0, 1, 0.2);
    await id._identifyActiveSpeechSegment(true);
    assert.equal(id.currentSegmentSpeakerId, null);
    assert.equal(id.transientEmbeddings.size, 1);

    embeddings.extractEmbeddingFromSamples = async () => toward(0, 1, 0.8);
    await id._identifyActiveSpeechSegment(true);
    assert.equal(id.currentSegmentSpeakerId, "speaker_0");
  } finally {
    embeddings.extractEmbeddingFromSamples = original;
  }
});

test("a short turn that matches nobody goes to the nearest voice; a long one is new", async () => {
  const embeddings = require("../../src/helpers/speakerEmbeddings");
  const original = embeddings.extractEmbeddingFromSamples;
  try {
    embeddings.extractEmbeddingFromSamples = async () => toward(0, 1, 0.2);

    const short = identifier([["speaker_0", axis(0)]]);
    short.speechChunks = [new Float32Array(16000 * 2)];
    await short._finalizeSpeechSegment();
    assert.equal(short.transientEmbeddings.size, 1);

    const long = identifier([["speaker_0", axis(0)]]);
    long.speechChunks = [new Float32Array(16000 * 4)];
    await long._finalizeSpeechSegment();
    assert.equal(long.transientEmbeddings.size, 2);
  } finally {
    embeddings.extractEmbeddingFromSamples = original;
  }
});

test("the first voice is made from any whole turn", async () => {
  const embeddings = require("../../src/helpers/speakerEmbeddings");
  const original = embeddings.extractEmbeddingFromSamples;
  try {
    embeddings.extractEmbeddingFromSamples = async () => axis(0);
    const id = identifier();
    id.speechChunks = [new Float32Array(16000 * 2)];
    await id._finalizeSpeechSegment();
    assert.equal(id.transientEmbeddings.size, 1);
  } finally {
    embeddings.extractEmbeddingFromSamples = original;
  }
});

test("duplicates of one voice merge; two people measured apart stay two", () => {
  // From a real call: one person's clusters 0.53-0.72, two people 0.17-0.46.
  const id = identifier([
    ["speaker_0", axis(0), 9],
    ["speaker_1", toward(0, 2, 0.72), 2],
    ["speaker_2", axis(1), 6],
    ["speaker_3", toward(1, 3, 0.63), 2],
  ]);
  id._performRecluster();
  assert.deepEqual([...id.transientEmbeddings.keys()].sort(), ["speaker_0", "speaker_2"]);
});
