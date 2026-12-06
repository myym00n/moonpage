const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, toFile } = require("../web/notebook.js");
const { mergeVerbs, newest, kindleProgress } = require("../web/learning-sync.js");

test("the notebook groups clippings by type and carries original metadata and annotations into exports", () => {
  const clippings = [
    "Night Garden (Sample Author)\r\n- Your Highlight on page 11 | Location 101-104 | Added on Friday, March 6\r\n\r\nA red leaf.",
    "Night Garden (Sample Author)\n- Ваша закладка на странице 12 | позиция 125 | Добавлено 7 марта\n",
    "Night Garden (Sample Author)\n- Your Note on Location 126 | Added on Saturday, March 7\n\n=1+2",
    "Night Garden (Sample Author)\n- Комментарий на странице 13 | Добавлено 8 марта\n\nSome extra context.",
  ].join("\r\n==========\r\n");
  const items = parse("\uFEFF" + clippings);
  assert.deepEqual(items.map(item => item.type), ["highlight", "bookmark", "note", "comment"]);
  assert.equal(items[0].author, "Sample Author");
  assert.equal(items[0].position, "101-104");
  assert.equal(items[1].date, "7 марта");
  assert.equal(items[1].text, "");
  const note = { ...items[2], annotation: "My own note" };
  assert.deepEqual(JSON.parse(toFile([note], "json")).clippings, [note]);
  assert.match(toFile([note], "md"), /My own note/);
  assert.match(toFile([note], "csv"), /"'=1\+2"/);
});

test("progress uses the latest result and merges round coverage without inflating days", () => {
  const make = changes => ({ records: {}, seen: [], days: {}, favorites: [], history: [], round: 2, ...changes });
  const local = make({ records: { turn: { last: 20 } }, seen: ["be"], favorites: ["be"],
    session: { active: true }, days: { "2026-03-06": { hits: 3, total: 4 } } });
  const remote = make({ records: { turn: { last: 19 }, see: { last: 21 } }, seen: ["see"], favorites: ["see"],
    days: { "2026-03-06": { hits: 2, total: 5 } } });
  const merged = mergeVerbs(local, remote);
  assert.deepEqual(merged.seen, ["be", "see"]);
  assert.deepEqual(merged.favorites, ["be", "see"]);
  assert.deepEqual(merged.session, local.session);
  assert.equal(merged.records.turn.last, 20);
  assert.deepEqual(merged.days["2026-03-06"], { hits: 3, total: 5 });
  assert.deepEqual(mergeVerbs(local, { ...remote, round: 3 }).seen, ["see"]);
  assert.equal(newest({ id: "leaf", last: 50 }, { id: "leaf", updated: 51, known: true }).known, true);
  assert.deepEqual(kindleProgress({ id: "leaf", last: 1, book: "A private book" }), { id: "leaf", last: 1 });
});
