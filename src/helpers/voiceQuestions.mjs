// "Who said this?" (Alex, 2026-11-29): after a room conversation Barley asks
// about the voices nobody has named, one line a voice, so that the reader's
// answers teach it the people who keep coming back (knownVoices.mjs). One
// answer a voice is enough: on AMI, more answers named later meetings no
// better (docs/room-speakers.md, "Knowing people again").
//
// What is asked, and in what order:
//  - Only the voices the conversation kept at Stop that nobody has named and
//    that were not asked about before (main's "room-voice-questions").
//  - Only a voice that said MIN_SHARE (5%) of the timed speech or more: under
//    that it is a few words, or a spot in the room rather than a person.
//  - The voices that talked most first, at most MAX (3) a conversation in
//    all: a voice answered or skipped on an earlier visit counts.
//
// What a question offers, from how alike the voice is to the people Barley
// knows (knownVoices.mjs's ASK and MARGIN):
//  - Two names, when two people are ASK alike or more and less than MARGIN
//    apart: "Maya or Theo?".
//  - One name, Barley's guess, to confirm: "Is this Maya?".
//  - No name: a voice Barley has not met, and a field for its name.
// A person already named in this conversation is not offered for another of
// its voices, and a person is the guess for one voice only.
//
// The line shown is the voice's longest of LINE_MS (2 to 12 s), long enough to
// recognise and short enough to be one person; else its longest line. Text
// over MAX_CHARS is cut at a word.
//
// Pure and DOM-free; pinned by test/helpers/voiceQuestions.test.js.

import { KNOWN_VOICES } from "./knownVoices.mjs";
import { offsetClock } from "./conversationFlow.mjs";

export const VOICE_QUESTIONS = Object.freeze({
  MIN_SHARE: 0.05,
  MAX: 3,
  LINE_MS: Object.freeze([2_000, 12_000]),
  MAX_CHARS: 200,
});

const speakerNumber = (speaker) => Number(/(\d+)$/u.exec(String(speaker))?.[1] ?? Infinity);
const lower = (name) =>
  String(name ?? "")
    .trim()
    .toLowerCase();

function lengthMs(segment) {
  const ms = segment.endMs - segment.startMs;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function cut(text, maxChars) {
  if (text.length <= maxChars) return text;
  const head = text.slice(0, maxChars);
  const space = head.lastIndexOf(" ");
  return `${(space > maxChars / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** The line a question shows for one voice, or null when it said nothing. */
function lineFor(speaker, segments, o) {
  let inBand = null;
  let longest = null;
  for (const segment of segments) {
    if (segment?.speaker !== speaker) continue;
    const text = String(segment.text ?? "").trim();
    if (!text) continue;
    const ms = lengthMs(segment);
    // Untimed lines (a legacy transcript) are compared by their text.
    const size = ms || text.length;
    if (!longest || size > longest.size) longest = { segment, text, size };
    if (ms >= o.LINE_MS[0] && ms <= o.LINE_MS[1] && (!inBand || ms > inBand.size)) {
      inBand = { segment, text, size: ms };
    }
  }
  const pick = inBand ?? longest;
  return pick ? { segment: pick.segment, text: cut(pick.text, o.MAX_CHARS) } : null;
}

/**
 * The questions to ask about a finished room conversation.
 * @param {Array<{ id: string | number, text?: string, speaker?: string, speakerName?: string,
 *   speakerIsPlaceholder?: boolean, startMs?: number, endMs?: number, timestamp?: number }>} segments
 *   the conversation's transcript
 * @param {Array<{ speaker: string, candidates?: Array<{ id: number, name: string, similarity: number }> }>} voices
 *   the voices that may be asked about, each with the known people most alike first
 * @param {Partial<typeof VOICE_QUESTIONS & typeof KNOWN_VOICES> & { asked?: number }} [options]
 *   `asked`: how many of the conversation's voices were asked about before,
 *   answered or skipped; they count towards MAX, which is a conversation's.
 * @returns {Array<{ speaker: string, segmentId: string, text: string, at: string, choices: string[] }>}
 *   the voices that talked most first; `choices` holds two names, one guess, or none.
 */
export function voiceQuestions(segments, voices, options = {}) {
  const o = { ...KNOWN_VOICES, ...VOICE_QUESTIONS, ...options };
  const left = o.MAX - (Number.isFinite(o.asked) ? Math.max(0, o.asked) : 0);
  if (!(left > 0)) return [];
  const list = Array.isArray(segments) ? segments.filter(Boolean) : [];

  let totalMs = 0;
  const talk = new Map();
  const named = new Set();
  const present = new Set();
  for (const segment of list) {
    const ms = lengthMs(segment);
    totalMs += ms;
    if (!segment.speaker) continue;
    talk.set(segment.speaker, (talk.get(segment.speaker) ?? 0) + ms);
    if (segment.speakerName && !segment.speakerIsPlaceholder) {
      named.add(segment.speaker);
      present.add(lower(segment.speakerName));
    }
  }
  if (!(totalMs > 0)) return [];

  const startedAt = list.find((segment) => Number.isFinite(segment.timestamp))?.timestamp;
  const asked = (Array.isArray(voices) ? voices : [])
    .filter((voice) => voice?.speaker && !named.has(voice.speaker))
    .filter((voice) => (talk.get(voice.speaker) ?? 0) / totalMs >= o.MIN_SHARE)
    .map((voice) => ({ voice, line: lineFor(voice.speaker, list, o) }))
    .filter(({ line }) => line)
    .sort(
      (a, b) =>
        (talk.get(b.voice.speaker) ?? 0) - (talk.get(a.voice.speaker) ?? 0) ||
        speakerNumber(a.voice.speaker) - speakerNumber(b.voice.speaker)
    )
    .slice(0, left);

  // The names each voice may be: alike enough, and not someone already here.
  const offers = new Map(
    asked.map(({ voice }) => [
      voice.speaker,
      (Array.isArray(voice.candidates) ? voice.candidates : [])
        .filter((c) => c?.name && c.similarity >= o.ASK && !present.has(lower(c.name)))
        .sort((a, b) => b.similarity - a.similarity),
    ])
  );
  // Barley's guesses, the most alike first: one person is one voice's guess.
  const pairs = [...offers].flatMap(([speaker, offered]) => offered.map((c) => ({ speaker, c })));
  pairs.sort((a, b) => b.c.similarity - a.c.similarity);
  const guesses = new Map();
  const guessed = new Set();
  for (const { speaker, c } of pairs) {
    if (guesses.has(speaker) || guessed.has(c.id)) continue;
    guesses.set(speaker, c);
    guessed.add(c.id);
  }

  return asked.map(({ voice, line }) => {
    const guess = guesses.get(voice.speaker);
    const second =
      guess && offers.get(voice.speaker).find((c) => c.id !== guess.id && !guessed.has(c.id));
    const choices = !guess
      ? []
      : second && guess.similarity - second.similarity < o.MARGIN
        ? [guess.name, second.name]
        : [guess.name];
    const { segment } = line;
    const at =
      Number.isFinite(segment.timestamp) && Number.isFinite(startedAt)
        ? offsetClock(Math.max(0, segment.timestamp - startedAt))
        : Number.isFinite(segment.startMs)
          ? offsetClock(segment.startMs)
          : "";
    return { speaker: voice.speaker, segmentId: String(segment.id), text: line.text, at, choices };
  });
}
