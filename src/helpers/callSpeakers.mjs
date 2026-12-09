// Who said each line from the other side of a call, once the whole call has
// been heard.
//
// While a call is recorded, its lines from this computer's audio are labelled
// live from short clips, and a reply after a pause with no clip to go on was
// once given a new speaker: a two-person call ended with seven. After Finish
// main clusters the whole of the computer's audio and labels every line
// (`_startOrSkipDiarization`, ipcHandlers.js). This puts that recount onto the
// transcript.
//
// The recount's own labels are cluster numbers and mean nothing to a reader,
// so each recounted voice keeps the live label most of its lines already
// carried, and with it any name given during the call. Two recounted voices
// never share a label: the smaller one is numbered after every label in use.
// A line somebody locked to a name is never moved, and does not vote.
//
// Pure and DOM-free; pinned by test/helpers/callSpeakers.test.js.

import { speakerNumber } from "./speakerTurns.mjs";

/** A line from main and the same line in the transcript share both of these. */
const lineKey = (timestamp, text) => `${timestamp}\u0000${String(text ?? "").trim()}`;

const isLocked = (segment) => segment.speakerLocked === true || segment.speakerStatus === "locked";

/**
 * @param {Array<Record<string, any>>} segments the conversation's transcript
 * @param {Array<{ timestamp: number, text: string, speaker: string }>} recount
 *   one entry per line from this computer's audio, as main labelled it
 * @returns {{ segments: Array<Record<string, any>>, changed: number }}
 */
export function applyCallRecount(segments, recount) {
  const list = Array.isArray(segments) ? segments : [];
  if (!Array.isArray(recount) || !recount.length) return { segments: list, changed: 0 };

  const found = new Map();
  for (const entry of recount) {
    if (!entry?.speaker || !Number.isFinite(entry.timestamp)) continue;
    found.set(lineKey(entry.timestamp, entry.text), entry.speaker);
  }

  // Each line the recount labelled, and which of its voices it heard there.
  const heard = new Map();
  list.forEach((segment, index) => {
    if (segment?.source !== "system" || !Number.isFinite(segment.timestamp)) return;
    // A locked line is neither moved nor counted: the reader decided it.
    if (isLocked(segment)) return;
    const voice = found.get(lineKey(segment.timestamp, segment.text));
    if (voice) heard.set(index, voice);
  });
  if (!heard.size) return { segments: list, changed: 0 };

  // Per recounted voice, how many of its lines carried each live label.
  const votes = new Map();
  for (const [index, voice] of heard) {
    const live = list[index].speaker;
    if (!votes.has(voice)) votes.set(voice, { lines: 0, labels: new Map() });
    const tally = votes.get(voice);
    tally.lines++;
    if (live) tally.labels.set(live, (tally.labels.get(live) ?? 0) + 1);
  }

  // The biggest voice chooses first; a label is given once.
  let highest = list.reduce((most, s) => Math.max(most, speakerNumber(s?.speaker) ?? -1), -1);
  const taken = new Set();
  const labelFor = new Map();
  const ordered = [...votes].sort((a, b) => b[1].lines - a[1].lines);
  for (const [voice, tally] of ordered) {
    const best = [...tally.labels]
      .filter(([label]) => !taken.has(label))
      .sort((a, b) => b[1] - a[1])[0];
    const label = best ? best[0] : `speaker_${++highest}`;
    taken.add(label);
    labelFor.set(voice, label);
  }

  // A label's name, from a line of it the reader or Barley named.
  const nameOf = new Map();
  for (const segment of list) {
    const name = typeof segment?.speakerName === "string" ? segment.speakerName.trim() : "";
    if (segment?.speaker && name && !segment.speakerIsPlaceholder && !nameOf.has(segment.speaker)) {
      nameOf.set(segment.speaker, name);
    }
  }

  let changed = 0;
  const next = list.map((segment, index) => {
    const voice = heard.get(index);
    if (!voice) return segment;
    const speaker = labelFor.get(voice);
    const name = nameOf.get(speaker);
    if (segment.speaker !== speaker) changed++;
    return {
      ...segment,
      speaker,
      speakerName: name,
      speakerIsPlaceholder: !name,
      speakerStatus: "confirmed",
    };
  });
  return { segments: next, changed };
}
