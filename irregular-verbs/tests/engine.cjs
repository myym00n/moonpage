const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { create, defaults, normalize, wordExplanation } = require("../web/engine.js");

const source = readFileSync(resolve(__dirname, "../.build/preview/bank.js"), "utf8");
const bank = JSON.parse(source.replace(/^window\.VERB_BANK=/, "").replace(/;\s*$/, ""));
const engine = create(bank, () => .321);
const now = Date.UTC(2026, 11, 5, 12, 0);

test("the bank provides two different contexts and valid choices for every form", () => {
  assert.equal(bank.length, 280);
  for (const verb of bank) {
    assert.equal(new Set(verb.examples.flat().map(item => item.text)).size, 6);
    for (let form = 0; form < 3; form++) {
      for (const example of verb.examples[form]) {
        assert.match(example.translation, /[А-Яа-яЁё]/, verb.id);
        assert.doesNotMatch(example.translation, /\{…\}/, verb.id);
        assert.ok(example.explanation.includes(`V${form + 1}`), verb.id);
        assert.ok(example.answers.every(answer => example.explanation.includes(answer)), verb.id);
      }
      const state = engine.blank();
      state.favorites = [verb.id];
      const session = engine.start(state, { ...defaults, mode: "context", contextInput: "choice", form: String(form) }, "favorites", now);
      const q = engine.next(state, session, now);
      assert.equal(q.options.length, 4, verb.id);
      assert.equal(new Set(q.options.map(word => normalize(word, form))).size, 4, verb.id);
      assert.equal(q.options.filter(word => q.expected[0].includes(word)).length, 1, verb.id);
      assert.equal(engine.contextExample(q), verb.examples[form][0]);
    }
  }
});

test("the entire-bank round prioritizes remaining verbs and finishes without duplicates", () => {
  const state = engine.blank();
  state.seen.push(bank[0].id);
  const session = engine.start(state, { ...defaults, minutes: 20 }, "remaining", now);
  assert.equal(engine.timeLeft(session, now), null);
  const encountered = new Set(state.seen);
  for (let q = engine.next(state, session, now); q; q = engine.next(state, session, now)) {
    assert.ok(!encountered.has(q.id), q.id);
    encountered.add(q.id);
    engine.answer(state, session, q.expected.map(words => words[0]), now);
  }
  assert.equal(state.seen.length, bank.length);
  assert.equal(engine.start(state, defaults, "remaining", now), null);
});

test("word feedback explains the requested forms, shared spellings and accepted variants", () => {
  for (const verb of bank) {
    for (const form of [0, 1, 2, null]) {
      const rule = wordExplanation(verb, form);
      for (const index of form === null ? [0, 1, 2] : [form]) {
        assert.ok(rule.includes(`V${index + 1}`), verb.id);
        assert.ok(rule.includes(verb.forms[index][0]), verb.id);
      }
    }
  }
  assert.match(wordExplanation(engine.byId.get("go"), 1), /Past Simple.*went.*gone/);
  assert.match(wordExplanation(engine.byId.get("put"), 2), /Perfect.*три формы пишутся одинаково/);
  assert.match(wordExplanation(engine.byId.get("burn"), 1), /допустимы варианты «burned», «burnt»/);
});

test("a context enforces was/were while word exercises accept both", () => {
  const state = engine.blank();
  state.favorites = ["be"];
  const context = engine.start(state, { ...defaults, mode: "context", form: "1" }, "favorites", now);
  const q = engine.next(state, context, now);
  assert.deepEqual(q.expected[0], ["was"]);
  assert.match(engine.contextExample(q).explanation, /единственном числе.*was/);
  const missed = engine.answer(state, context, ["were"], now);
  assert.equal(missed.correct, false);
  const typed = engine.start(state, { ...defaults, mode: "typing", form: "1" }, "favorites", now);
  engine.next(state, typed, now);
  assert.equal(engine.answer(state, typed, ["  WERE "], now).correct, true);
  assert.equal(engine.errors(state, now).length, 1);
  const repeat = engine.start(state, { ...defaults, mode: "typing", form: "1" }, "errors", now);
  assert.equal(engine.next(state, repeat, now).id, "be");
  assert.equal(engine.answer(state, repeat, ["was"], now).correct, true);
  assert.equal(engine.errors(state, now).length, 0);
});

test("a context session from 1.0 resolves its translation and explanation after restore", () => {
  const state = engine.blank();
  state.favorites = ["be"];
  state.session = engine.start(state, { ...defaults, mode: "context", form: "1" }, "favorites", now);
  const legacySession = JSON.parse(JSON.stringify(state.session));
  legacySession.question = {
    id: "be", mode: "context", form: 1, expected: [["were"]],
    sentence: "We {…} on the same team last year.", repeat: false, options: [],
  };
  const restored = engine.restore({ ...state, session: legacySession });
  const example = engine.contextExample(restored.session.question);
  assert.equal(example.translation, "В прошлом году мы были в одной команде.");
  assert.match(example.explanation, /«we».*were/);
});

test("errors also return in a mixed training session after intervening words", () => {
  const state = engine.blank();
  state.favorites = [bank.at(-1).id];
  const first = engine.start(state, { ...defaults, mode: "triple" }, "favorites", now);
  const wrong = engine.next(state, first, now);
  engine.answer(state, first, ["", "", ""], now);
  const session = engine.start(state, defaults, "all", now + 60_000);
  for (let i = 0; i < 4; i++) {
    const q = engine.next(state, session, now + 60_000);
    assert.notEqual(q.id, wrong.id);
    engine.answer(state, session, q.expected.map(words => words[0]), now + 60_000);
  }
  const review = engine.next(state, session, now + 60_000);
  assert.equal(review.id, wrong.id);
  assert.equal(review.repeat, true);
});

test("a paused twenty-minute session survives serialization and resumes with remaining time", () => {
  const state = engine.blank();
  state.session = engine.start(state, defaults, "all", now);
  const first = engine.next(state, state.session, now);
  engine.pause(state.session, now + 71_000);
  const restored = engine.restore(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.session.question.id, first.id);
  assert.equal(engine.timeLeft(restored.session, now + 200_000), 1_129_000);
  engine.resume(restored.session, now + 200_000);
  assert.equal(engine.timeLeft(restored.session, now + 203_000), 1_126_000);
  assert.equal(engine.next(restored, restored.session, now + 2_000_000), null);
});
