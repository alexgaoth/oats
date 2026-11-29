import React from "react";
import { AbsoluteFill, Sequence, useCurrentFrame } from "remotion";
import { FilmClock } from "../brand/filmClock";
import { AppShot, cueAt } from "../edit/AppShot";
import { Fade } from "../edit/Fade";
import { TitleCard } from "../scenes/TitleCard";
import type { Capture } from "../edit/types";
import { ramp, speedCurve } from "../edit/speedCurve.mjs";
import SHEET from "../../director/sets/pellwood.mjs";

/**
 * The Barley film: about 65 seconds, no sound, no captions, no zooms. The
 * whole window is always in view and the pointer says where to look. It is the
 * Pellwood launch review (the app's own sample), recorded in the current app
 * (the takes are re-shot by director/capture-all.sh whenever the app changes).
 *
 * The rules the cut follows (Alex, cuts 3-9 of the first film, October 2026):
 * - The camera holds the whole window. Zooms, even ones aimed at the thing
 *   that changes next, read as the film deciding for the viewer.
 * - Fast stretches run on speed curves (edit/speedCurve.mjs): fast through
 *   what does not matter, slower, never stopped, around what does. Hurry
 *   through the first topics; linger on the room's return to the first one.
 * - A scene ends soon after its moment.
 *
 * To fine-tune: `npm run studio` in demo/video, then edit a scene below. Each
 * scene says where its clip starts (`*_FROM`, seconds into the take, from its
 * cues), how fast it plays (a ramp or a speed curve), and how long it lasts
 * (`seconds`).
 */

export const FPS = 60;
const s = (seconds: number) => Math.round(seconds * FPS);

/** Each scene dissolves in over the one before it; they share one backdrop. */
const OVERLAP = 8;

/**
 * The two time-lapses, baked into their own frames by director/bake-lapse.mjs
 * from the sheet's speed curves (director/sets/pellwood.mjs): their lengths in
 * seconds (the bake prints the frame counts).
 */
const BAKED = { lapse: 240 / 60, ret: 240 / 60 };

type SceneProps = { seconds: number; children: React.ReactNode };
/** One scene of the film; the film places each after the one before it. */
const Scene: React.FC<SceneProps> = ({ children }) => <>{children}</>;

// Where each scene starts in its take (seconds), from the take's cues.
const RECORD_FROM = (c: Capture) => cueAt(c, "recording") - 1.8;
/**
 * a-record: the replay itself speeds up from one to six times between the
 * cues "fast" and "fast-end", soon after Record. The film then triples that
 * (18x), and the scene ends with the clock at about 0:23.
 */
const RECORD_RAMP = (sceneSeconds: number, c: Capture) =>
  ramp(1, 3, cueAt(c, "fast-end") - RECORD_FROM(c), 0.5)(sceneSeconds);
const READ_FROM = (c: Capture) => cueAt(c, "opened") - 0.8;
const LINK_FROM = (c: Capture) => cueAt(c, "connections") - 1.2;
const SEARCH_FROM = (c: Capture) => cueAt(c, "search") - 0.8;
const GLOBAL_FROM = (c: Capture) => cueAt(c, "hover-arcs") - 1.5;

/**
 * d-check, on the sheet's speed curve over the take (director/sets/pellwood.mjs,
 * `check`): real speed to the questions, 20x for the wait, 2x as the question
 * appears, 1x from Unknown through Found it, which it holds.
 */
const CHECK = speedCurve(SHEET.check);
/** How long d-check holds after the curve ends (the clip runs on at 1x). */
const CHECK_HOLD = SHEET.checkHold;
/**
 * e-stop, on the sheet's curve (`stop`): Stop and the sidebar at real speed,
 * 2x while Recent's new row names its voices, 1x as the title lands and holds.
 */
const STOP = speedCurve(SHEET.stop);

const SCENES = (
  <>
    {/* The grain is tossed, lands, and the name settles. */}
    <Scene seconds={3.5}>
      <TitleCard tossAt={0.3} />
    </Scene>

    {/* Home; New recording is pressed; the sidebar steps aside, the clock
        starts, and time speeds up. */}
    <Scene seconds={4.6}>
      <AppShot clip="a-record" from={RECORD_FROM} timeMap={RECORD_RAMP} />
    </Scene>

    {/* Seven minutes, fast: the line fills, and the lanes grow a row for the
        launch date and one for the SAML fix. */}
    <Scene seconds={BAKED.lapse}>
      <AppShot clip="b-lapse" cursor={false} />
    </Scene>

    {/* A question nobody in the room can answer: it turns Unknown, then the
        team's notes answer it while the room talks on. */}
    <Scene seconds={Math.round((CHECK.seconds + CHECK_HOLD) * FPS) / FPS}>
      <AppShot clip="d-check" from={CHECK.start} timeMap={(t) => CHECK.clipAt(t) - CHECK.start} />
    </Scene>

    {/* Fast again: the SOC 2 topic, then the room climbs back to the launch
        date, which the curve lingers on. */}
    <Scene seconds={BAKED.ret}>
      <AppShot clip="c-lapse" cursor={false} />
    </Scene>

    {/* Stop; the sidebar comes back; the new row in Recent names its voices,
        then the conversation's title and summary land. */}
    <Scene seconds={Math.round(STOP.seconds * FPS) / FPS}>
      <AppShot clip="e-stop" from={STOP.start} timeMap={(t) => STOP.clipAt(t) - STOP.start} />
    </Scene>

    {/* The finished conversation: its shape (questions on the line, who
        talked), then it scrolls to the summary. */}
    <Scene seconds={7.4}>
      <AppShot clip="f-reading" from={READ_FROM} />
    </Scene>

    {/* Connections: the lanes with each question on its topic; one topic is
        chosen and its questions are listed. */}
    <Scene seconds={6.2}>
      <AppShot clip="f-connections" from={LINK_FROM} />
    </Scene>

    {/* Search: one term across every conversation. */}
    <Scene seconds={5}>
      <AppShot clip="g-search" from={SEARCH_FROM} />
    </Scene>

    {/* Global conversations: one conversation lights in both maps, then the
        conversations of one subject, then the Work tab. */}
    <Scene seconds={11.2}>
      <AppShot clip="h-global" from={GLOBAL_FROM} />
    </Scene>

    {/* End card: where to get it. */}
    <Scene seconds={4}>
      <TitleCard line="barley.alexgaoth.com" tossAt={0.1} />
    </Scene>
  </>
);

const scenes = React.Children.toArray(
  (SCENES as React.ReactElement<{ children: React.ReactNode }>).props.children
).map((scene) => (scene as React.ReactElement<SceneProps>).props);

/** Where each scene starts, in frames: right after the one before, less the dissolve. */
const starts = scenes.reduce<number[]>((list, scene, index) => {
  list.push(index === 0 ? 0 : list[index - 1] + s(scenes[index - 1].seconds) - OVERLAP);
  return list;
}, []);

export const OatsDemo: React.FC = () => {
  // The film's frame, for the backdrop's fluid (brand/filmClock.ts).
  const frame = useCurrentFrame();
  return (
    <FilmClock.Provider value={frame}>
      <AbsoluteFill style={{ background: "#f3f3f3" }}>
        {scenes.map((scene, index) => (
          <Sequence key={index} from={starts[index]} durationInFrames={s(scene.seconds)}>
            <Fade inFrames={index === 0 ? 0 : OVERLAP} outFrames={0}>
              {scene.children}
            </Fade>
          </Sequence>
        ))}
      </AbsoluteFill>
    </FilmClock.Provider>
  );
};
export const DURATION = starts[starts.length - 1] + s(scenes[scenes.length - 1].seconds);
