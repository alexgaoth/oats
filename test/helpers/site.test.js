const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "../..");
const SITE = path.join(ROOT, "site");
const HTML = fs.readFileSync(path.join(SITE, "index.html"), "utf8");

// The site serves a committed bundle (no build on the host), so a change to the
// mark, the field or the app's painter must come with a rebuild.
test("the site's script is built from the current sources", async () => {
  const { sourceHash } = await import(pathToFileURL(path.join(SITE, "sources.mjs")).href);
  const recorded = fs.readFileSync(path.join(SITE, "assets/site.js.sources"), "utf8").trim();
  assert.equal(recorded, sourceHash(), "site/assets/site.js is stale: run npm run build:site");
});

// The buttons link to releases/latest/download/<name>, so the names must be the
// ones the release job publishes, in every version.
test("the download buttons use the names the release job publishes", () => {
  const download = fs.readFileSync(path.join(SITE, "src/download.js"), "utf8");
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/build-and-notarize.yml"), "utf8");
  for (const name of ["Barley-arm64.dmg", "Barley-x64.dmg"]) {
    assert.match(download, new RegExp(`/latest/download/${name.replace(".", "\\.")}`));
    assert.match(workflow, new RegExp(`\\b${name.replace(".", "\\.")}\\b`), `the release job publishes ${name}`);
  }
});

test("the page names the version in package.json", () => {
  const { version } = require(path.join(ROOT, "package.json"));
  const named = [...HTML.matchAll(/Version (\d+\.\d+\.\d+)/g)].map((match) => match[1]);
  assert.ok(named.length > 0);
  for (const value of named) assert.equal(value, version);
});

test("every file the page uses is in site/", () => {
  const references = new Set();
  for (const [, value] of HTML.matchAll(/(?:src|href|poster)="([^"#:]+)"/g)) references.add(value);
  for (const [, list] of HTML.matchAll(/srcset="([^"]+)"/g)) {
    for (const entry of list.split(",")) references.add(entry.trim().split(/\s+/)[0]);
  }
  const css = fs.readFileSync(path.join(SITE, "assets/site.css"), "utf8");
  for (const [, value] of css.matchAll(/url\("([^"]+)"\)/g)) references.add(path.posix.join("assets", value));
  assert.ok(references.size > 10);
  for (const reference of references) {
    assert.ok(fs.existsSync(path.join(SITE, reference)), `missing: site/${reference}`);
  }
});

test("every image says what it shows and keeps its space", () => {
  const images = [...HTML.matchAll(/<img\b[^>]*>/g)].map((match) => match[0]);
  assert.ok(images.length > 0);
  for (const image of images) {
    assert.match(image, /\balt="[^"]{12,}"/, image);
    assert.match(image, /\bwidth="\d+"/, image);
    assert.match(image, /\bheight="\d+"/, image);
  }
  // The product loops have no sound, so their description is their label, and
  // their poster is what reduced motion shows.
  const loops = [...HTML.matchAll(/<video\b[^>]*\bdata-loop\b[^>]*>/g)].map((match) => match[0]);
  assert.ok(loops.length > 0);
  for (const loop of loops) {
    assert.match(loop, /\baria-label="[^"]{12,}"/, loop);
    assert.match(loop, /\bposter="media\/[^"]+"/, loop);
    assert.match(loop, /\bmuted\b/, loop);
    assert.match(loop, /\bwidth="\d+"/, loop);
    assert.match(loop, /\bheight="\d+"/, loop);
  }
});

// The figures the app's own components will replace, live, keep a stable hook,
// with the still or the loop inside as what shows until then.
test("the live slots are figures with their media inside", () => {
  for (const slot of ["hero", "map", "topics", "questions", "after"]) {
    const figure = new RegExp(
      `<figure\\b[^>]*\\bdata-live-slot="${slot}"[^>]*>([\\s\\S]*?)</figure>`
    ).exec(HTML);
    assert.ok(figure, `a figure with data-live-slot="${slot}"`);
    assert.match(figure[1], /<(?:img|video)\b/, `the ${slot} slot keeps its media`);
  }
});

// media/manifest.json says what each file shows and how it was made; its sizes
// tell when a file changed without the manifest.
test("the media manifest lists every file at its size", () => {
  const media = path.join(SITE, "media");
  const { files } = JSON.parse(fs.readFileSync(path.join(media, "manifest.json"), "utf8"));
  const listed = new Map(files.map((entry) => [entry.name, entry]));
  for (const name of fs.readdirSync(media)) {
    if (name === "manifest.json") continue;
    assert.ok(listed.has(name), `site/media/${name} is in the manifest`);
    assert.equal(listed.get(name).bytes, fs.statSync(path.join(media, name)).size, name);
  }
  for (const entry of files) {
    assert.ok(fs.existsSync(path.join(media, entry.name)), `missing: site/media/${entry.name}`);
    assert.match(entry.alt ?? "", /.{12,}/, `${entry.name} has an alt text`);
  }
});

// DESIGN.md §8: no em or en dash, and no exclamation mark, in visible English.
// The page keeps its script and styles in files, so everything after the
// doctype is markup or words a reader sees (text, alt, labels, titles).
test("the page's English follows the voice rules", () => {
  const page = HTML.slice(HTML.indexOf("<html"));
  assert.doesNotMatch(page, /[\u2013\u2014]/, "an em or en dash");
  assert.doesNotMatch(page, /!/, "an exclamation mark");
  assert.doesNotMatch(page, /AI-powered|nothing leaves your Mac/i);
});

// The page makes no request to another site until someone downloads: its
// fonts, script and media are its own.
test("the page loads nothing from other sites", () => {
  for (const [tag] of HTML.matchAll(/<(?:script|link|img|source|video)\b[^>]*>/gi)) {
    if (/rel="canonical"/.test(tag)) continue;
    assert.doesNotMatch(tag, /\b(?:src|href|poster|srcset)="https?:/, tag);
  }
  const css = fs.readFileSync(path.join(SITE, "assets/site.css"), "utf8");
  assert.doesNotMatch(css, /url\(["']?https?:/);
});

// The site moved to barley.alexgaoth.com with the name (2026-11-28). Search
// engines and link previews read these, so they must all name one address.
test("the page, the sitemap and robots.txt name barley.alexgaoth.com", () => {
  const site = "https://barley.alexgaoth.com/";
  // Exact text, not a pattern built from the address: a "." in a pattern
  // would let a look-alike host pass.
  const has = (text, wanted) => assert.ok(text.includes(wanted), `missing: ${wanted}`);
  has(HTML, `<link rel="canonical" href="${site}" />`);
  has(HTML, `<meta property="og:url" content="${site}" />`);
  has(HTML, `<meta property="og:image" content="${site}assets/og.png" />`);
  has(fs.readFileSync(path.join(SITE, "sitemap.xml"), "utf8"), `<loc>${site}</loc>`);
  has(fs.readFileSync(path.join(SITE, "robots.txt"), "utf8"), `Sitemap: ${site}sitemap.xml`);
  for (const file of ["index.html", "404.html", "sitemap.xml", "robots.txt"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(SITE, file), "utf8"), /oats\.alexgaoth\.com|oats-mac\.vercel\.app/, file);
  }
});
