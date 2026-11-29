import pellwood from "../sets/pellwood.mjs";

// Where the harness runs (npm run demo:harness, from the repo root).
export const HARNESS = process.env.OATS_HARNESS ?? "http://127.0.0.1:5391";
/** The content the film shows: the Pellwood launch review, the app's own sample. */
export const SHEET = pellwood;
export const url = (query = "") => {
  const all = [query, SHEET.query].filter(Boolean).join("&");
  return `${HARNESS}/demo.html?panel=true${all ? `&${all}` : ""}`;
};
/** The workspace is up: the sidebar is drawn and the demo is listening. */
export const READY = "window.oatsDemo && document.querySelector('aside') && document.fonts.status === 'loaded'";
/**
 * The row of a question card, found by the question's words: the nearest
 * ancestor that also holds the card's Search button. Null while it is not shown.
 */
export const questionRow = (question) => `(() => {
  let node = [...document.querySelectorAll("p, span, div")].find(
    (el) => el.offsetParent !== null && el.childElementCount === 0 && el.textContent.trim() === ${JSON.stringify(question)}
  );
  for (let up = 0; node && up < 8; up += 1) {
    if (node.querySelector?.("button") && /Search/.test(node.innerText)) return node;
    node = node.parentElement;
  }
  return null;
})()`;
