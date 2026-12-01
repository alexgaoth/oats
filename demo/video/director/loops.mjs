// node director/loops.mjs [--out <dir>] [--only loop-record,loop-search]
//
// The site's four loops, cut from the film's takes (public/seq/<clip>, the
// 2x frames assemble.mjs and bake-lapse.mjs lay on a 60 fps clock), on the
// same speed curves as the film, so a loop shows what the film shows:
//
//   loop-record     a-record, b-lapse and c-lapse: Record, then the line and
//                   the lanes growing, through the return to the launch date
//   loop-questions  d-check: a question appears, turns Unknown, and the
//                   team's notes answer it
//   loop-search     g-search: a search across every conversation
//   loop-global     h-global: the board, pointed at
//
// Each loop is the app alone: no window frame, no backdrop and no drawn
// pointer (the film draws those). For each: <name>.mp4 (H.264, 30 fps, for
// the site), <name>.webp (the poster, what reduced motion shows) and
// <name>.anim.webp (an animated WebP at 15 fps, for the README, which cannot
// play video). Written to out/loops (or --out).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { ramp, speedCurve } from "../src/edit/speedCurve.mjs";
import SHEET from "./sets/pellwood.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, "..");
const args = process.argv.slice(2);
const outDir = path.resolve(args.includes("--out") ? args[args.indexOf("--out") + 1] : path.join(root, "out/loops"));
const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : null;
const FILM_FPS = 60;
const LOOP_FPS = 30;
const ANIM_FPS = 15;

const capture = (clip) => JSON.parse(fs.readFileSync(path.join(root, "public/clips", `${clip}.json`), "utf8"));
const cueAt = (c, name) => (c.cues.find((cue) => cue.name === name)?.t ?? 0) / 1000;
const lastFrame = (c) => (c.baked ? Math.round(c.baked.seconds * FILM_FPS) - 1 : Math.ceil(cueAt(c, "end") * FILM_FPS) - 1);

/**
 * The clip frames a segment shows, one per loop frame. `from` (seconds into
 * the take) and `map(t)` (clip seconds past `from` at loop second t) are the
 * film's; a baked time-lapse plays its own frames in order.
 */
function segmentFrames(segment) {
  const c = capture(segment.clip);
  const last = lastFrame(c);
  if (c.baked) {
    const count = Math.round(c.baked.seconds * LOOP_FPS);
    return Array.from({ length: count }, (_, i) => Math.min(last, Math.round((i / LOOP_FPS) * FILM_FPS)));
  }
  const from = typeof segment.from === "function" ? segment.from(c) : segment.from ?? 0;
  const map = segment.map ? segment.map(c, from) : (t) => t;
  const count = Math.round(segment.seconds * LOOP_FPS);
  return Array.from({ length: count }, (_, i) => Math.min(last, Math.max(0, Math.round((from + map(i / LOOP_FPS)) * FILM_FPS))));
}

const CHECK = speedCurve(SHEET.check);

/** Crops are in the app's CSS pixels (the takes are 1440x900 at 2x). */
const LOOPS = [
  {
    name: "loop-record",
    size: [1680, 1050],
    segments: [
      {
        clip: "a-record",
        from: (c) => cueAt(c, "recording") - 1.8,
        // The film's record scene: the replay's own ramp to 6x, tripled.
        map: (c, from) => ramp(1, 3, cueAt(c, "fast-end") - from, 0.5),
        seconds: 4.6,
      },
      { clip: "b-lapse" },
      { clip: "c-lapse" },
    ],
    hold: 2,
    poster: "last",
  },
  {
    // The question cards' words (their left 460 CSS px), at 2x: the site shows
    // this loop about 600 px wide, so the words are a little larger than the
    // app draws them. The cards' Search and dismiss buttons are cut off.
    name: "loop-questions",
    size: [920, 600],
    crop: { x: 248, y: 590, w: 460, h: 300 },
    segments: [
      {
        clip: "d-check",
        from: CHECK.start,
        map: () => (t) => CHECK.clipAt(t) - CHECK.start,
        seconds: CHECK.seconds + SHEET.checkHold,
      },
    ],
    hold: 2,
    poster: "last",
  },
  {
    name: "loop-search",
    size: [1460, 680],
    crop: { x: 472, y: 70, w: 730, h: 340 },
    segments: [{ clip: "g-search", from: (c) => cueAt(c, "search") - 0.8, seconds: 8.5 }],
    hold: 1.5,
    poster: "last",
  },
  {
    name: "loop-global",
    size: [1680, 1050],
    segments: [{ clip: "h-global", from: (c) => cueAt(c, "hover-arcs") - 1.5, seconds: 12.5 }],
    hold: 0.5,
    poster: 0.45,
  },
];

fs.mkdirSync(outDir, { recursive: true });
const ffmpeg = path.join(root, "node_modules/.bin/remotion");
for (const loop of LOOPS) {
  if (only && !only.includes(loop.name)) continue;
  // The frames, in order, as hard links into one numbered sequence.
  const frames = [];
  for (const segment of loop.segments) {
    for (const index of segmentFrames(segment)) frames.push({ clip: segment.clip, index });
  }
  const holdFrames = Math.round((loop.hold ?? 0) * LOOP_FPS);
  for (let i = 0; i < holdFrames; i += 1) frames.push(frames.at(-1));
  const seq = path.join(outDir, `${loop.name}.seq`);
  fs.rmSync(seq, { recursive: true, force: true });
  fs.mkdirSync(seq);
  frames.forEach((frame, i) => {
    const source = fs.realpathSync(path.join(root, "public/seq", frame.clip, `${String(frame.index).padStart(6, "0")}.jpg`));
    fs.linkSync(source, path.join(seq, `${String(i).padStart(6, "0")}.jpg`));
  });

  const [width, height] = loop.size;
  const crop = loop.crop ? `crop=${loop.crop.w * 2}:${loop.crop.h * 2}:${loop.crop.x * 2}:${loop.crop.y * 2},` : "";
  const scale = `scale=${width}:${height}:flags=lanczos`;
  const mp4 = path.join(outDir, `${loop.name}.mp4`);
  execFileSync(ffmpeg, [
    "ffmpeg", "-y", "-loglevel", "error",
    "-framerate", String(LOOP_FPS), "-i", path.join(seq, "%06d.jpg"),
    "-vf", `${crop}${scale}`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-tune", "stillimage",
    "-pix_fmt", "yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-movflags", "+faststart", mp4,
  ]);

  // The poster: the last frame, or the frame at that share of the loop.
  const posterIndex = loop.poster === "last" ? frames.length - 1 : Math.round(loop.poster * (frames.length - 1));
  const posterPng = path.join(outDir, `${loop.name}.poster.png`);
  execFileSync(ffmpeg, [
    "ffmpeg", "-y", "-loglevel", "error",
    "-i", path.join(seq, `${String(posterIndex).padStart(6, "0")}.jpg`),
    "-vf", `${crop}${scale}`, posterPng,
  ]);
  execFileSync("cwebp", ["-quiet", "-q", "85", "-m", "6", posterPng, "-o", path.join(outDir, `${loop.name}.webp`)]);

  // The README's animated WebP: every second loop frame (15 fps), lossy.
  const animDir = path.join(outDir, `${loop.name}.anim`);
  fs.rmSync(animDir, { recursive: true, force: true });
  fs.mkdirSync(animDir);
  execFileSync(ffmpeg, [
    "ffmpeg", "-y", "-loglevel", "error",
    "-framerate", String(LOOP_FPS), "-i", path.join(seq, "%06d.jpg"),
    // Remotion's ffmpeg has no fps filter; -r on the output drops frames the same way.
    "-vf", `${crop}${scale}`, "-r", String(ANIM_FPS), path.join(animDir, "%04d.png"),
  ]);
  const pngs = fs.readdirSync(animDir).filter((name) => name.endsWith(".png")).sort().map((name) => path.join(animDir, name));
  execFileSync("img2webp", ["-loop", "0", "-lossy", "-q", "60", "-m", "4", "-d", String(Math.round(1000 / ANIM_FPS)), ...pngs, "-o", path.join(outDir, `${loop.name}.anim.webp`)]);

  const kb = (file) => Math.round(fs.statSync(file).size / 1024);
  console.log(
    `${loop.name}: ${frames.length} frames (${(frames.length / LOOP_FPS).toFixed(2)} s), ${width}x${height}, mp4 ${kb(mp4)} KB, poster ${kb(path.join(outDir, `${loop.name}.webp`))} KB, anim ${kb(path.join(outDir, `${loop.name}.anim.webp`))} KB`
  );
}
