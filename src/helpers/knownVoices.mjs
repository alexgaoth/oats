// Knowing a voice again (Alex, 2026-11-29: Barley should learn the people who
// keep coming back, in a company or a group of friends, from a few answers).
//
// A room conversation keeps each person's voice at Stop: the centre of the
// lines grouped as them (roomVoices.mjs), about 200 numbers and no audio. When
// the reader names a voice, that conversation's voice becomes one of the named
// person's voices. At the next Stop each new voice is compared with every
// voice of every person Barley knows, and a person's score is their nearest:
//
//  - SURE (0.75) or more alike, and MARGIN (0.2) ahead of the next person's
//    score: it is that person, and the voice is named.
//  - ASK (0.6) or more: Barley's guess, for the reader to confirm.
//  - Under ASK: a voice Barley has not met.
//
// On the four AMI series where the same four people meet four times
// (docs/room-speakers.md, "Knowing people again"), a group was 0.85 to 0.98
// alike to the same person's voice from another meeting and at most 0.62 to
// anybody else's. The call path's 0.6 would have named a wrong person there.
//
// One person names at most one voice of a conversation, the most alike first.
// Only a reader's answer teaches: a name Barley gave itself is never kept as a
// voice, so a wrong guess cannot grow. A voice is kept per conversation, never
// averaged into one: a name given by mistake, or to a voice that is really a
// spot in the room, adds one voice the person's other voices outvote, and
// renaming or deleting that conversation takes it back.
//
// Pure and DOM-free; pinned by test/helpers/knownVoices.test.js.

export const KNOWN_VOICES = Object.freeze({ SURE: 0.75, MARGIN: 0.2, ASK: 0.6 });

function unit(vector) {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
  const norm = Math.sqrt(sum) || 1;
  return Float64Array.from(vector, (v) => v / norm);
}

function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

const round = (similarity) => Math.round(similarity * 1000) / 1000;

/** The people Barley knows, ready to compare: each voice as a unit vector. */
function prepare(people) {
  return (Array.isArray(people) ? people : [])
    .filter((p) => p && p.name && Array.isArray(p.voices) && p.voices.length)
    .map((p) => ({ id: p.id, name: p.name, voices: p.voices.filter((v) => v?.length).map(unit) }));
}

/** Each person and how alike they are to the unit voice `v`, the most alike first. */
function rank(v, known) {
  return known
    .map((person) => ({
      person,
      // A person's score is their nearest voice of the same model (length).
      similarity: Math.max(
        -1,
        ...person.voices.filter((p) => p.length === v.length).map((p) => dot(v, p))
      ),
    }))
    .sort((a, b) => b.similarity - a.similarity);
}

/**
 * Every person Barley knows, by how alike their nearest voice is to `voice`,
 * the most alike first: the names "Who said this?" may offer
 * (voiceQuestions.mjs). A person with no voice of this model is left out.
 * @param {ArrayLike<number>} voice
 * @param {Array<{ id: number, name: string, voices: ArrayLike<number>[] }>} people
 * @returns {Array<{ id: number, name: string, similarity: number }>}
 */
export function rankPeople(voice, people) {
  if (!voice || !voice.length) return [];
  return rank(unit(voice), prepare(people))
    .filter((r) => r.similarity > -1)
    .map(({ person, similarity }) => ({
      id: person.id,
      name: person.name,
      similarity: round(similarity),
    }));
}

/**
 * Who each voice of a conversation is, among the people Barley knows.
 * @param {Record<string, ArrayLike<number>>} voices the conversation's voices, by speaker
 * @param {Array<{ id: number, name: string, voices: ArrayLike<number>[] }>} people
 * @param {Partial<typeof KNOWN_VOICES>} [options]
 * @returns {Record<string, { id: number, name: string, similarity: number, sure: boolean }>}
 *   a speaker with no entry is a voice Barley has not met.
 */
export function knownVoices(voices, people, options = {}) {
  const o = { ...KNOWN_VOICES, ...options };
  const known = prepare(people);
  const scores = new Map();
  const pairs = [];
  for (const [speaker, voice] of Object.entries(voices ?? {})) {
    if (!voice || !voice.length) continue;
    const ranked = rank(unit(voice), known);
    scores.set(speaker, ranked);
    for (const r of ranked) if (r.similarity >= o.ASK) pairs.push({ speaker, ...r });
  }
  pairs.sort((a, b) => b.similarity - a.similarity);
  const out = {};
  const taken = new Set();
  for (const { speaker, person, similarity } of pairs) {
    if (out[speaker] || taken.has(person.id)) continue;
    taken.add(person.id);
    const next = scores.get(speaker).find((r) => r.person.id !== person.id)?.similarity ?? -1;
    out[speaker] = {
      id: person.id,
      name: person.name,
      similarity: round(similarity),
      sure: similarity >= o.SURE && similarity - next >= o.MARGIN,
    };
  }
  return out;
}
