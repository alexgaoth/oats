// The voices a room conversation keeps at Stop, and the people a reader named
// (DatabaseManager's room voice methods; knownVoices.mjs reads what they keep).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "oats-room-voices-"));
const originalLoad = Module._load;

Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") {
    return {
      app: {
        getPath: () => userDataDir,
        getAppPath: () => process.cwd(),
        isReady: () => false,
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

process.env.NODE_ENV = "test";
const DatabaseManager = require("../../src/helpers/database.js");

function isNativeBindingUnavailable(error) {
  const message = String(error?.message || error);
  return (
    message.includes("NODE_MODULE_VERSION") ||
    message.includes("Could not locate the bindings file") ||
    message.includes("ERR_DLOPEN_FAILED")
  );
}

function createDb(t) {
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "oats-room-voices-"));
  try {
    const db = new DatabaseManager();
    t.after(() => {
      db.db?.close();
      fs.rmSync(userDataDir, { recursive: true, force: true });
    });
    return db;
  } catch (error) {
    if (isNativeBindingUnavailable(error)) {
      t.skip("better-sqlite3 is built for Electron; test:oats:db runs this test there");
      return null;
    }
    throw error;
  }
}

const MODEL = "3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx";
const room = (db) => {
  const saved = db.saveNote("A room conversation", "", "meeting");
  return saved.note?.id ?? saved.id;
};
const known = (db, model = MODEL) =>
  db.getKnownRoomPeople(model).map((p) => ({
    name: p.name,
    voices: p.voices.map((v) => Array.from(v)),
  }));

test("a voice is kept unnamed, and known once a reader names it", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  db.saveRoomVoices(id, MODEL, { speaker_1: [1, 0, 0], speaker_2: [0, 1, 0] });
  assert.deepEqual(known(db), []);
  assert.equal(db.nameRoomVoice(id, "speaker_1", "Maya"), true);
  assert.deepEqual(known(db), [{ name: "Maya", voices: [[1, 0, 0]] }]);
});

test("naming a voice nothing was kept for keeps nothing", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  db.saveRoomVoices(id, MODEL, { speaker_1: [1, 0, 0] });
  assert.equal(db.nameRoomVoice(id, "speaker_9", "Theo"), false);
  assert.equal(db.nameRoomVoice(id + 1000, "speaker_1", "Theo"), false);
  assert.deepEqual(known(db), []);
});

test("keeping the voices again keeps who they were named as", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  db.saveRoomVoices(id, MODEL, { speaker_1: [1, 0, 0] });
  db.nameRoomVoice(id, "speaker_1", "Maya");
  db.saveRoomVoices(id, MODEL, { speaker_1: [0.6, 0.8, 0] });
  const [maya] = known(db);
  assert.equal(maya.name, "Maya");
  assert.ok(Math.abs(maya.voices[0][1] - 0.8) < 1e-6);
});

test("a new name moves the voice to that person; an empty name takes it back", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  db.saveRoomVoices(id, MODEL, { speaker_1: [1, 0, 0] });
  db.nameRoomVoice(id, "speaker_1", "Maya");
  db.nameRoomVoice(id, "speaker_1", " Lena ");
  assert.deepEqual(known(db), [{ name: "Lena", voices: [[1, 0, 0]] }]);
  db.nameRoomVoice(id, "speaker_1", "");
  assert.deepEqual(known(db), []);
});

test("a person's voices, one per conversation, newest first and at most twenty", (t) => {
  const db = createDb(t);
  if (!db) return;
  for (let i = 0; i < 22; i++) {
    const id = room(db);
    db.saveRoomVoices(id, MODEL, { speaker_1: [i, 1, 0] });
    db.nameRoomVoice(id, "speaker_1", "Maya");
  }
  const [maya] = known(db);
  assert.equal(maya.voices.length, 20);
  assert.deepEqual(maya.voices[0], [21, 1, 0]);
});

test("a deleted conversation's voices stop counting at once, and go at the next launch", (t) => {
  const db = createDb(t);
  if (!db) return;
  const [kept, deleted, gone] = [room(db), room(db), room(db)];
  for (const id of [kept, deleted, gone]) {
    db.saveRoomVoices(id, MODEL, { speaker_1: [id, 0, 0] });
    db.nameRoomVoice(id, "speaker_1", "Maya");
  }
  db.deleteNote(deleted);
  db.hardDeleteNote(gone);
  assert.deepEqual(known(db), [{ name: "Maya", voices: [[kept, 0, 0]] }]);
  const again = new DatabaseManager();
  t.after(() => again.db?.close());
  const rows = again.db.prepare("SELECT note_id FROM room_voices ORDER BY note_id").all();
  assert.deepEqual(
    rows.map((row) => row.note_id),
    [kept, deleted]
  );
});

test("another model's voices are never read", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  db.saveRoomVoices(id, "another_model.onnx", { speaker_1: [1, 0, 0] });
  db.nameRoomVoice(id, "speaker_1", "Maya");
  assert.deepEqual(known(db), []);
  assert.deepEqual(known(db, "another_model.onnx"), [{ name: "Maya", voices: [[1, 0, 0]] }]);
});

test("a name is the same person however it is cased", (t) => {
  const db = createDb(t);
  if (!db) return;
  const [first, second] = [room(db), room(db)];
  db.saveRoomVoices(first, MODEL, { speaker_1: [1, 0, 0] });
  db.saveRoomVoices(second, MODEL, { speaker_1: [0, 1, 0] });
  db.nameRoomVoice(first, "speaker_1", "Maya");
  db.nameRoomVoice(second, "speaker_1", "maya");
  assert.deepEqual(known(db), [
    {
      name: "Maya",
      voices: [
        [0, 1, 0],
        [1, 0, 0],
      ],
    },
  ]);
});

test("a conversation can be left out of the people it is compared with", (t) => {
  const db = createDb(t);
  if (!db) return;
  const [before, now] = [room(db), room(db)];
  db.saveRoomVoices(before, MODEL, { speaker_1: [1, 0, 0] });
  db.saveRoomVoices(now, MODEL, { speaker_1: [0, 1, 0] });
  db.nameRoomVoice(before, "speaker_1", "Maya");
  db.nameRoomVoice(now, "speaker_1", "Maya");
  const others = db.getKnownRoomPeople(MODEL, 20, now);
  assert.deepEqual(
    others.map((p) => p.voices.map((v) => Array.from(v))),
    [[[1, 0, 0]]]
  );
});

test("who said this: unnamed voices not asked about, once each", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  db.saveRoomVoices(id, MODEL, {
    speaker_1: [1, 0, 0],
    speaker_2: [0, 1, 0],
    speaker_3: [0, 0, 1],
  });
  db.nameRoomVoice(id, "speaker_1", "Maya");
  const ask = () =>
    Object.fromEntries(
      Object.entries(db.getRoomVoicesToAsk(id, MODEL)).map(([speaker, voice]) => [
        speaker,
        Array.from(voice),
      ])
    );
  assert.deepEqual(ask(), { speaker_2: [0, 1, 0], speaker_3: [0, 0, 1] });
  assert.equal(db.markRoomVoiceAsked(id, "speaker_2"), true);
  assert.deepEqual(ask(), { speaker_3: [0, 0, 1] });
  assert.equal(db.markRoomVoiceAsked(id, "speaker_9"), false);
  assert.deepEqual(db.getRoomVoicesToAsk(id, "another_model.onnx"), {});
  assert.equal(db.countAskedRoomVoices(id), 1);
  db.markRoomVoiceAsked(id, "speaker_3");
  assert.equal(db.countAskedRoomVoices(id), 2);
  assert.equal(db.countAskedRoomVoices(id + 1000), 0);
  // Saving the voices again (a pass run again) does not ask again.
  db.saveRoomVoices(id, MODEL, { speaker_2: [0, 0.8, 0.6] });
  assert.deepEqual(db.getRoomVoicesToAsk(id, MODEL), {});
});

test("a database from before the questions gets the asked column at launch", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  db.saveRoomVoices(id, MODEL, { speaker_1: [1, 0, 0] });
  // As #275 left it: room_voices without asked_at.
  db.db.exec("ALTER TABLE room_voices DROP COLUMN asked_at");
  db.db.close();
  const again = new DatabaseManager();
  t.after(() => again.db?.close());
  const columns = again.db.prepare("PRAGMA table_info(room_voices)").all();
  assert.ok(columns.some((column) => column.name === "asked_at"));
  assert.deepEqual(Object.keys(again.getRoomVoicesToAsk(id, MODEL)), ["speaker_1"]);
});
