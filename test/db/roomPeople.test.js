// The people Barley knows by voice, as Settings › People lists them, and
// forgetting them (DatabaseManager's listRoomPeople, forgetRoomPerson and
// forgetAllRoomPeople; the voices themselves are roomVoices.test.js's).

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

let userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "oats-room-people-"));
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
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "oats-room-people-"));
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

/** A room conversation recorded at `when` (SQLite's UTC form). */
const room = (db, when = "2026-11-01 10:00:00") => {
  const saved = db.saveNote("A room conversation", "", "meeting");
  const id = saved.note?.id ?? saved.id;
  db.db.prepare("UPDATE notes SET created_at = ? WHERE id = ?").run(when, id);
  return id;
};

/** Keep `speakers` as the conversation's voices, and name each one given a name. */
const voices = (db, id, speakers) => {
  db.saveRoomVoices(
    id,
    MODEL,
    Object.fromEntries(Object.keys(speakers).map((speaker, i) => [speaker, [i + 1, 0, 0]]))
  );
  for (const [speaker, name] of Object.entries(speakers)) {
    if (name) db.nameRoomVoice(id, speaker, name);
  }
};

const listed = (db) =>
  db.listRoomPeople().map(({ name, conversations, lastHeardAt }) => ({
    name,
    conversations,
    lastHeardAt,
  }));

const voiceRows = (db) =>
  db.db
    .prepare(
      `SELECT v.note_id AS noteId, v.speaker_id AS speaker, p.name AS name
       FROM room_voices v LEFT JOIN room_people p ON p.id = v.person_id
       ORDER BY v.note_id, v.speaker_id`
    )
    .all()
    .map((row) => ({ ...row }));

test("each person a reader named, with their conversations and the newest, newest first", (t) => {
  const db = createDb(t);
  if (!db) return;
  const first = room(db, "2026-11-01 10:00:00");
  const second = room(db, "2026-11-10 09:30:00");
  const third = room(db, "2026-11-20 16:45:00");
  voices(db, first, { speaker_1: "Maya", speaker_2: "Theo", speaker_3: null });
  voices(db, second, { speaker_1: "Theo" });
  voices(db, third, { speaker_1: "Maya", speaker_2: null });
  assert.deepEqual(listed(db), [
    { name: "Maya", conversations: 2, lastHeardAt: "2026-11-20 16:45:00" },
    { name: "Theo", conversations: 2, lastHeardAt: "2026-11-10 09:30:00" },
  ]);
});

test("two voices named as one person in one conversation are one conversation", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  voices(db, id, { speaker_1: "Maya", speaker_2: "Maya" });
  assert.deepEqual(listed(db), [
    { name: "Maya", conversations: 1, lastHeardAt: "2026-11-01 10:00:00" },
  ]);
});

test("a deleted conversation does not count, and a person with none left is not listed", (t) => {
  const db = createDb(t);
  if (!db) return;
  const kept = room(db, "2026-11-01 10:00:00");
  const deleted = room(db, "2026-11-20 10:00:00");
  const gone = room(db, "2026-11-21 10:00:00");
  voices(db, kept, { speaker_1: "Maya" });
  voices(db, deleted, { speaker_1: "Maya", speaker_2: "Theo" });
  voices(db, gone, { speaker_1: "Ines" });
  db.deleteNote(deleted);
  db.hardDeleteNote(gone);
  assert.deepEqual(listed(db), [
    { name: "Maya", conversations: 1, lastHeardAt: "2026-11-01 10:00:00" },
  ]);
});

test("a person whose only voice was renamed to someone else is not listed", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  voices(db, id, { speaker_1: "Maya" });
  db.nameRoomVoice(id, "speaker_1", "Lena");
  assert.deepEqual(
    listed(db).map((person) => person.name),
    ["Lena"]
  );
});

test("forgetting a person deletes every voice named as them, and nothing else", (t) => {
  const db = createDb(t);
  if (!db) return;
  const first = room(db, "2026-11-01 10:00:00");
  const trashed = room(db, "2026-11-02 10:00:00");
  voices(db, first, { speaker_1: "Maya", speaker_2: "Theo", speaker_3: null });
  voices(db, trashed, { speaker_1: "Maya" });
  db.deleteNote(trashed);
  const maya = db.listRoomPeople().find((person) => person.name === "Maya");

  assert.equal(db.forgetRoomPerson(maya.id), true);
  // Deleted, not only unlinked: no row of Maya's is left, even in the deleted conversation.
  assert.deepEqual(voiceRows(db), [
    { noteId: first, speaker: "speaker_2", name: "Theo" },
    { noteId: first, speaker: "speaker_3", name: null },
  ]);
  assert.deepEqual(
    db.db
      .prepare("SELECT name FROM room_people ORDER BY name")
      .all()
      .map((row) => row.name),
    ["Theo"]
  );
  assert.deepEqual(
    db.getKnownRoomPeople(MODEL).map((person) => person.name),
    ["Theo"]
  );
  // A forgotten voice cannot be named again: nothing of it is kept.
  assert.equal(db.nameRoomVoice(first, "speaker_1", "Maya"), false);
  assert.equal(db.forgetRoomPerson(maya.id), false, "nobody left to forget");
});

test("forgetting everyone keeps the voices nobody named", (t) => {
  const db = createDb(t);
  if (!db) return;
  const id = room(db);
  voices(db, id, { speaker_1: "Maya", speaker_2: "Theo", speaker_3: null });
  assert.equal(db.forgetAllRoomPeople(), 2);
  assert.deepEqual(voiceRows(db), [{ noteId: id, speaker: "speaker_3", name: null }]);
  assert.deepEqual(db.listRoomPeople(), []);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM room_people").get().n, 0);
  // Barley can still learn the voice that stayed.
  assert.equal(db.nameRoomVoice(id, "speaker_3", "Ines"), true);
  assert.deepEqual(
    listed(db).map((person) => person.name),
    ["Ines"]
  );
});
