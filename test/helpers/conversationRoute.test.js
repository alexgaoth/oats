const test = require("node:test");
const assert = require("node:assert/strict");

// A conversation records the room unless the detected-call prompt asked for a
// call. When this was a setting, an in-person conversation recorded with it on
// went down the call route and came back as one speaker: the room's voice
// pipeline never ran (2026-12-09).

let conversationRoute;
test.before(async () => {
  ({ conversationRoute } = await import("../../src/helpers/conversationRoute.mjs"));
});

test("Record, the hotkey, the tray and the oat record the room", () => {
  for (const request of [undefined, null, {}, { mode: "in_room" }]) {
    assert.deepEqual(conversationRoute(request, 8), { mode: "in_room" });
  }
});

test("a mode nobody sends is the room, not a call", () => {
  assert.deepEqual(conversationRoute({ mode: "meeting" }, 8), { mode: "in_room" });
  // A click event (Record's onClick once passed one straight through) is not a request.
  assert.deepEqual(conversationRoute({ type: "click" }, 8), { mode: "in_room" });
});

test("the detected-call prompt takes the call route, its count unknown", () => {
  assert.deepEqual(conversationRoute({ mode: "online" }, 8), {
    mode: "online",
    expectedCount: 8,
    speakerCountKnown: false,
  });
});
