// The question nobody in the room can answer, checked on the spot. At 7:50 the
// review is on the SAML fix. "Do we have a date from the auditors yet?" is
// asked at about 8:16, and the reply is "I don't know yet.": the card turns
// Unknown, and the context check (harness `check=1`, the team folder in
// demo/harness/context.mjs) finds "Fieldwork starts November 10" in
// soc2-plan.md while the room talks on. Real time; the edit runs the wait
// before the question fast (OatsDemo.tsx, CHECK).
import { READY, SHEET, questionRow, url } from "./_base.mjs";

const row = questionRow(SHEET.checkQuestion);

export default {
  // The seek lands 30 s early: the cards' ages ("7m") refresh every 15 s, and
  // right after a seek they read "now" until they do.
  url: url(`demo=live&from=${SHEET.checkFrom - 30}&end=hold&check=1`),
  cursorStart: { x: 1180, y: 560 },
  async run(d) {
    await d.waitFor(READY);
    await d.waitFor(
      `window.oatsDemo.status().phase === 'recording' && window.oatsDemo.status().seconds >= ${SHEET.checkFrom}`,
      60000
    );
    await d.record(async () => {
      await d.wait(700);
      // To the questions, where the next thing happens; clear of the cards'
      // own buttons, so nothing shows a hover.
      await d.moveTo({ x: 1290, y: 640 }, { duration: 1100 });
      d.cue("questions");
      await d.waitFor(row, 120000);
      d.cue("asked", { seconds: await d.eval("window.oatsDemo.status().seconds") });
      await d.waitFor(`${row}?.innerText.includes("Unknown")`, 60000);
      d.cue("unknown", { seconds: await d.eval("window.oatsDemo.status().seconds") });
      await d.waitFor(`${row}?.innerText.includes("Found it")`, 60000);
      d.cue("found", { seconds: await d.eval("window.oatsDemo.status().seconds") });
      await d.wait(6000);
    });
  },
};
