const assert = require("node:assert/strict");
const { test } = require("node:test");
const study = require("../web/kindle-study.js");

const day = 86_400_000;
const now = Date.UTC(2026, 11, 6, 12);

test("FSRS previews ordered intervals and relearns words graded Again", () => {
  const preview = study.previews(undefined, now);
  assert.ok(preview.again < preview.hard && preview.hard < preview.good && preview.good < preview.easy);
  let item = { id: "glimpse", note: "беглый взгляд" };
  item = study.grade(item, "easy", now);
  assert.equal(study.stage(item), "learning");
  assert.equal(study.due(item), preview.easy);
  const next = study.due(item);
  const later = study.previews(item, next);
  item = study.grade(item, "again", next);
  assert.equal(item.note, "беглый взгляд");
  assert.equal(study.mistake(item), true);
  assert.ok(study.due(item) < later.good);
  item = study.grade(item, "good", study.due(item));
  assert.equal(study.mistake(item), true);
  item = study.grade(item, "good", study.due(item));
  assert.equal(study.mistake(item), false);
});

test("old review dates and notes survive, and manually learned cards can be enabled again", () => {
  let item = { id: "go", note: "идти", level: 4, due: now + day };
  assert.equal(study.due(item), now + day);
  assert.equal(study.stage(item), "learning");
  const card = { id: item.id, saved: 1 };
  item = study.setKnown(item, true, now);
  assert.equal(study.stage(item), "learned");
  assert.deepEqual(study.pick([card], new Map([[item.id, item]]), now + 30 * day), []);
  item = study.setKnown(item, false, now);
  assert.equal(study.stage(item), "learning");
  assert.equal(study.due(item), now);
  assert.equal(item.note, "идти");
  assert.deepEqual(study.pick([card], new Map([[item.id, item]]), now), [card]);
});

test("due mistakes have priority and the standard queue limits new cards per local day", () => {
  const collection = Array.from({ length: 14 }, (_, index) => ({ id: String(index), saved: index }));
  const missed = study.grade({ id: "0" }, "again", now);
  const items = new Map([[missed.id, missed]]);
  const queue = study.pick(collection, items, now + 120_000);
  assert.equal(queue[0].id, missed.id);
  assert.equal(queue.length, study.newLimit);
  assert.deepEqual(study.pick(collection, items, now + 20_000, true).map(card => card.id), [missed.id]);
});

test("the daily budget is per language and known words leave all review queues", () => {
  const progress = new Map();
  for (let i = 0; i < study.newLimit; i++) {
    const id = String(i);
    progress.set(id, study.grade({ id }, "again", now));
  }
  const card = { id: "es:sol", saved: 1 };
  assert.deepEqual(study.pick([card], progress, now), [card]);
  const missed = study.grade({ id: card.id }, "again", now);
  const known = study.setKnown(missed, true, now);
  progress.set(card.id, known);
  assert.deepEqual(study.pick([card], progress, now + day, true), []);
  assert.deepEqual(study.pick([card], progress, now + day), []);
  progress.set(card.id, study.setKnown(known, false, now));
  assert.deepEqual(study.pick([card], progress, now), [card]);
});
