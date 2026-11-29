// The Pellwood launch review (the app's own sample): what each scene of the
// film looks for, and when (demo seconds from the recording's start). Times
// from the app as of 2026-11-28 (a probe of the live view at six times):
// "Pellwood launch date decision" is named at 0:30, "SAML clock skew fix" at
// 6:01, the auditors' question is asked at 8:17, "SOC 2 audit timeline" is
// named at 9:55, and the room comes back to the launch date at 11:46.
export default {
  name: "pellwood",
  query: "",
  /** b-timelapse: the replay at six times from 0:20, up to here. */
  lapseUntil: 480,
  /** c-timelapse: from just after the check's answer, at six times, up to here. */
  returnUntil: 730,
  /**
   * The film's two time-lapses (director/bake-lapse.mjs), at demo times:
   * speed in clip seconds per film second (each take's six times on top).
   * - b-lapse, from b-timelapse: from just after where the record scene leaves
   *   the clock (0:25, 18x), fast through the launch date and the SAML fix,
   *   down to 6x where d-check picks up (7:50).
   * - c-lapse, from c-timelapse: from just after d-check's answer (8:26), fast
   *   through SOC 2, and slow (21x) for the room's climb back to the launch
   *   date at about 11:46.
   */
  lapses: {
    "b-lapse": {
      take: "b-timelapse",
      points: [
        { demo: 25, speed: 3 },
        { demo: 50, speed: 30 },
        { demo: 440, speed: 30 },
        { demo: 468, speed: 1 },
      ],
    },
    "c-lapse": {
      take: "c-timelapse",
      points: [
        { demo: 506, speed: 1 },
        { demo: 530, speed: 30 },
        { demo: 680, speed: 30 },
        { demo: 698, speed: 3.5 },
        { demo: 728, speed: 3.5 },
      ],
    },
  },
  /** d-check: from here, the question the room cannot answer and the team's notes can. */
  checkFrom: 470,
  checkQuestion: "Do we have a date from the auditors yet?",
  /**
   * The film's speed curve over the d-check take (clip seconds; speed in clip
   * seconds per film second), from the take's cues (public/clips/d-check.json):
   * the pointer reaches the questions at 1.85 s (real speed), the wait runs at
   * 20x, the question appears at 26.9 s (2x), turns Unknown at 30.0 s and the
   * check reads the team's notes (1x), and "Found it" shows at 31.25 s and is
   * held for two seconds.
   */
  check: [
    { at: 0.5, speed: 1 },
    { at: 1.9, speed: 1 },
    { at: 3.4, speed: 20 },
    { at: 24.4, speed: 20 },
    { at: 26.3, speed: 2 },
    { at: 29.6, speed: 2 },
    { at: 30.0, speed: 1 },
    { at: 33.3, speed: 1 },
  ],
  /** Seconds the film stays on d-check after the curve ends. */
  checkHold: 0.2,
  /** e-stop: the last question, then Stop. */
  stopFrom: 1738,
  stopAfter: 1750,
  /**
   * The film's speed curve over the e-stop take (clip seconds), from its cues
   * and frames (public/clips/e-stop.json): Stop is pressed at 13.47 s and the
   * sidebar comes back (1x); Recent's new row names its voices ("Speaker 1",
   * then "Maya") at 2x; the title and summary land at 19.68 s and are held.
   */
  stop: [
    { at: 12.07, speed: 1 },
    { at: 14.8, speed: 1 },
    { at: 15.6, speed: 2 },
    { at: 18.8, speed: 2 },
    { at: 19.4, speed: 1 },
    { at: 21.0, speed: 1 },
  ],
  /** The main conversation, as Recent shows it once written up, and its sample id. */
  mainTitle: "Enterprise launch review: SSO gates the date",
  mainSample: "launch-readiness-review",
  /** f-connections: the topic chosen in the lanes. */
  connectionsTopic: "SOC",
  /** g-search: a term found in three conversations. */
  searchTerm: "import bug",
  /** h-global: a conversation in the arc timeline, one in the force graph, a subject chip, a tab. */
  arcsHover: "Design crit",
  forceHover: "Enterprise launch review",
  chip: "SSO",
  tab: "Work",
};
