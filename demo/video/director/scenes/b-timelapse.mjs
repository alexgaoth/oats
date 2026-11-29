// The conversation from 0:20 at six times speed, through the first topics, the
// question the context check answers (d-check is filmed on its own, from
// 7:50) and the room's return to the launch date. The edit bakes two
// time-lapses from this one take (director/bake-lapse.mjs): 0:22 to 7:50,
// into d-check, and from after it through the return.
//
// At six times the app pauses for 100-300 ms about once a second (a turn's
// work arrives six times as often). Filmed at a third of real speed, a pause
// is under 100 ms of page time; every second screen frame is plenty.
import { READY, SHEET, url } from "./_base.mjs";

export default {
  url: url("demo=live&from=20&speed=6&end=hold&check=1"),
  cursorStart: { x: 1500, y: 1100 },
  capture: { quality: 90, slow: 3, everyNthFrame: 2 },
  async run(d) {
    await d.waitFor(READY);
    // Recording starts before the seek to 0:20 has landed; film from there.
    await d.waitFor("window.oatsDemo.status().phase === 'recording' && window.oatsDemo.status().seconds >= 20", 60000);
    await d.record(async () => {
      // After the sidebar has stepped aside, so the cards are where they stay.
      await d.wait(2500);
      await d.rect("status", "text=Recording", { closest: "[data-slot=card]" });
      await d.rect("flow", "text=Conversation flow", { closest: "[data-slot=card]" });
      // The replay's own clock, every two seconds, so the bake can place a
      // demo time in the take (director/bake-lapse.mjs).
      for (;;) {
        const seconds = await d.eval("window.oatsDemo.status().seconds");
        // Which topic the room is on, as the flow card says it ("<name>, Now").
        const now = await d.eval(
          "[...document.querySelectorAll('main *')].find((el) => el.childElementCount === 0 && /, Now$/.test(el.textContent.trim()))?.textContent.trim() ?? ''"
        );
        d.cue("demo", { seconds, now });
        if (seconds >= SHEET.lapseUntil) break;
        await d.wait(2000);
      }
    });
  },
};
