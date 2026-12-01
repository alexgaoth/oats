// The second time-lapse's take: from 8:10 at real speed until the context
// check has answered the auditors' question (so its card keeps "Found it", as
// d-check shows it), then at six times through SOC 2 and the room's return to
// the launch date. At six times from the start (b-timelapse) the check does
// not finish, and the answer would vanish in the film. The edit bakes c-lapse
// from this take (director/bake-lapse.mjs).
import { READY, SHEET, questionRow, url } from "./_base.mjs";

const row = questionRow(SHEET.checkQuestion);

export default {
  url: url(`demo=live&from=490&end=hold&check=1`),
  cursorStart: { x: 1500, y: 1100 },
  capture: { quality: 90, slow: 3, everyNthFrame: 2 },
  async run(d) {
    await d.waitFor(READY);
    await d.waitFor("window.oatsDemo.status().phase === 'recording' && window.oatsDemo.status().seconds >= 490", 60000);
    // Real speed through the question, its Unknown and the check's answer.
    await d.waitFor(`${row}?.innerText.includes("Found it")`, 120000);
    await d.eval("window.oatsDemo.speed(6)");
    await d.waitFor(`window.oatsDemo.status().seconds >= ${SHEET.lapses["c-lapse"].points[0].demo - 4}`, 60000);
    await d.record(async () => {
      for (;;) {
        const seconds = await d.eval("window.oatsDemo.status().seconds");
        const now = await d.eval(
          "[...document.querySelectorAll('main *')].find((el) => el.childElementCount === 0 && /, Now$/.test(el.textContent.trim()))?.textContent.trim() ?? ''"
        );
        const found = await d.eval(`Boolean(${row}?.innerText.includes("Found it"))`);
        d.cue("demo", { seconds, now, found });
        if (seconds >= SHEET.returnUntil) break;
        await d.wait(2000);
      }
    });
  },
};
