/**
 * Which route a conversation records on, decided by what started it.
 *
 * Record, the conversation hotkey, the tray and the floating oat record the
 * room: the microphone alone, cut at pauses and told apart by voice after
 * Finish. Only the detected-call prompt ("Take notes" when another app holds
 * the microphone) asks for the call route: microphone plus this computer's
 * audio, where the microphone is one person ("you") and only the other side
 * is told apart.
 *
 * This was a setting until 2026-12-09. With it on, an in-person conversation
 * went down the call route and came back as one speaker in 5 s chunks: the
 * room pipeline never ran. The route now follows the press, not a switch
 * somebody has to remember.
 *
 * @param {{ mode?: string } | null | undefined} request what the toggle carried
 * @param {number} maxSpeakers the most voices Barley follows on a call
 */
export function conversationRoute(request, maxSpeakers) {
  if (request?.mode === "online") {
    // A call has no invite here to say how many are on it, so the voices on
    // the other side are told apart up to the most Barley can follow.
    return { mode: "online", expectedCount: maxSpeakers, speakerCountKnown: false };
  }
  return { mode: "in_room" };
}
