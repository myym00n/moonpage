(function (root) {
  "use strict";

  const FORMS = ["V1", "V2", "V3"];
  const MODES = ["mixed", "choice", "typing", "context", "triple"];
  const GROUPS = ["all", "core", "extended", "derived"];
  const PATTERNS = ["all", "AAA", "ABB", "ABA", "AAB", "ABC"];
  const DURATIONS = [5, 10, 20, 30, 0];
  const SOURCES = ["all", "remaining", "errors", "favorites"];
  const DAY = 86_400_000;
  const EMPTY = { hits: 0, misses: 0, written: 0, streak: 0, recovery: 0, active: false, due: 0, last: 0, wrong: "" };
  const defaults = { mode: "mixed", group: "all", pattern: "all", form: "all", minutes: 20,
    contextInput: "typing", contextClue: false, accent: "en-US" };
  const formRules = [
    "V1 — начальная форма. Её используют, например, после will.",
    "V2 — форма для утверждений в Past Simple.",
    "V3 — причастие прошедшего времени. В конструкциях Perfect оно ставится после вспомогательного have, has или had.",
  ];

  function normalize(value, form) {
    let word = String(value ?? "").normalize("NFKC").trim().toLowerCase()
      .replace(/[’‘]/g, "'").replace(/[‐‑–]/g, "-").replace(/\s+/g, " ");
    if (form === 0) word = word.replace(/^to /, "");
    return word;
  }

  function localDay(timestamp) {
    const date = new Date(timestamp);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map(value => String(value).padStart(2, "0")).join("-");
  }

  function pattern(verb) {
    const [a, b, c] = verb.forms.map(forms => forms[0]);
    if (a === b) return a === c ? "AAA" : "AAB";
    if (b === c) return "ABB";
    return a === c ? "ABA" : "ABC";
  }

  function wordExplanation(verb, form) {
    const [base, past, participle] = verb.forms.map(variants => variants[0]);
    if (form === 0) return `${formRules[0]} У этого глагола начальная форма — «${base}».`;
    const rule = form === null ? "V1 — начальная форма. V2 нужна в утверждениях Past Simple, а V3 — в конструкциях Perfect." : formRules[form];
    if (verb.forms.some(variants => variants.length > 1)) {
      if (form === null) {
        return `${rule} Один из наборов форм — «${base} · ${past} · ${participle}». Формы через косую черту показывают допустимые варианты.`;
      }
      const variants = verb.forms[form];
      return variants.length === 1
        ? `${rule} У «${base}» эта форма — «${variants[0]}».`
        : `${rule} У «${base}» допустимы варианты ${variants.map(word => `«${word}»`).join(", ")}.`;
    }
    const patterns = {
      AAA: `Все три формы пишутся одинаково: «${base}».`,
      ABB: `У «${base}» V2 и V3 пишутся одинаково: «${past}».`,
      ABA: `V1 и V3 пишутся одинаково: «${base}». В V2 используется «${past}».`,
      AAB: `V1 и V2 пишутся одинаково: «${base}». В V3 используется «${participle}».`,
      ABC: `У глагола «${base}» разные V2 и V3: «${past}» и «${participle}».`,
    };
    return `${rule} ${patterns[pattern(verb)]}`;
  }

  function settings(value = {}) {
    const allowed = (key, list) => list.includes(value[key]) ? value[key] : defaults[key];
    return {
      mode: allowed("mode", MODES), group: allowed("group", GROUPS), pattern: allowed("pattern", PATTERNS),
      form: allowed("form", ["all", "0", "1", "2"]), minutes: allowed("minutes", DURATIONS),
      contextInput: allowed("contextInput", ["choice", "typing"]), contextClue: value.contextClue === true,
      accent: allowed("accent", ["en-US", "en-GB"]),
    };
  }

  function create(bank, random = Math.random) {
    const byId = new Map(bank.map(verb => [verb.id, verb]));
    const key = (id, form) => `${id}:${form}`;
    const read = (state, id, form) => state.records[key(id, form)] ?? EMPTY;
    const uniqueIds = ids => Array.isArray(ids) ? [...new Set(ids.filter(id => byId.has(id)))] : [];
    const nowNumber = (n, max = 10 ** 13) => Number.isSafeInteger(n) && n >= 0 ? Math.min(n, max) : 0;
    const choose = list => list[Math.floor(random() * list.length)];

    function shuffle(list) {
      const result = [...list];
      for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
      }
      return result;
    }

    function blank() {
      return { version: 1, records: {}, seen: [], favorites: [], days: {}, history: [],
        settings: settings(), session: null, round: 1 };
    }

    function restore(input, resume = true) {
      if (!input || input.version !== 1 || typeof input.records !== "object" || input.records === null) {
        throw new Error("Файл прогресса не подходит этому приложению.");
      }
      const state = blank();
      state.seen = uniqueIds(input.seen);
      state.favorites = uniqueIds(input.favorites);
      state.settings = settings(input.settings ?? {});
      state.round = nowNumber(input.round) || 1;
      for (const verb of bank) {
        for (let form = 0; form < 3; form++) {
          const item = input.records[key(verb.id, form)];
          if (!item || typeof item !== "object") continue;
          state.records[key(verb.id, form)] = {
            hits: nowNumber(item.hits), misses: nowNumber(item.misses), written: nowNumber(item.written),
            streak: nowNumber(item.streak), recovery: nowNumber(item.recovery), active: item.active === true,
            due: nowNumber(item.due), last: nowNumber(item.last),
            wrong: typeof item.wrong === "string" ? item.wrong.slice(0, 80) : "",
          };
        }
      }
      for (const [date, counts] of Object.entries(input.days ?? {})) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(date) && counts && typeof counts === "object") {
          state.days[date] = { hits: nowNumber(counts.hits), total: nowNumber(counts.total) };
        }
      }
      if (Array.isArray(input.history)) {
        state.history = input.history.slice(0, 50).filter(item => item && nowNumber(item.at)).map(item => ({
          at: nowNumber(item.at), answered: nowNumber(item.answered), hits: nowNumber(item.hits),
          total: nowNumber(item.total), mode: MODES.includes(item.mode) ? item.mode : "mixed",
        }));
      }
      if (resume && validSession(input.session)) state.session = input.session;
      return state;
    }

    function validSession(s) {
      const validTask = task => task && byId.has(task.id) && (task.form === null || [0, 1, 2].includes(task.form));
      const question = s?.question;
      return s && s.config && SOURCES.includes(s.source) && Array.isArray(s.queue) && s.queue.every(validTask)
        && Array.isArray(s.ids) && s.ids.every(id => byId.has(id)) && Array.isArray(s.recent)
        && Array.isArray(s.submitted) && Number.isSafeInteger(s.answered) && Number.isSafeInteger(s.total)
        && Number.isSafeInteger(s.hits) && Number.isSafeInteger(s.newVerbs) && Number.isSafeInteger(s.deadline)
        && (s.remaining === null || Number.isSafeInteger(s.remaining))
        && (!question || (byId.has(question.id) && MODES.includes(question.mode)
          && question.form !== undefined && [null, 0, 1, 2].includes(question.form)
          && Array.isArray(question.expected) && question.expected.every(variants => Array.isArray(variants)
            && variants.length && variants.every(word => typeof word === "string"))
          && Array.isArray(question.options) && question.options.every(word => typeof word === "string")
          && typeof question.sentence === "string"));
    }

    function bankFor(config, state, source = "all") {
      const favorites = new Set(state.favorites);
      return bank.filter(verb =>
        (config.group === "all" || verb.group === config.group)
        && (config.pattern === "all" || pattern(verb) === config.pattern)
        && (source !== "favorites" || favorites.has(verb.id)));
    }

    function errors(state, now = Date.now()) {
      return bank.flatMap(verb => FORMS.flatMap((_, form) => {
        const item = read(state, verb.id, form);
        return item.active ? [{ id: verb.id, form, item, due: item.due <= now }] : [];
      })).sort((a, b) => Number(b.due) - Number(a.due) || b.item.misses - a.item.misses || a.item.due - b.item.due);
    }

    function start(state, config, source = "all", now = Date.now()) {
      config = settings(config);
      const ids = bankFor(config, state, source).map(verb => verb.id);
      const eligible = new Set(ids);
      const seen = new Set(state.seen);
      const newIds = shuffle(ids.filter(id => !seen.has(id)));
      const previous = source === "remaining" ? [] : shuffle(ids.filter(id => seen.has(id)));
      const byVerb = [...newIds, ...previous].map(id => ({ id, form: null }));
      const queue = source === "errors" ? errors(state, now)
        .filter(error => eligible.has(error.id) && (config.form === "all" || error.form === Number(config.form)))
        .map(({ id, form }) => ({ id, form })) : byVerb;
      if (!queue.length) return null;
      const remaining = config.minutes > 0 && source !== "remaining" ? config.minutes * 60_000 : null;
      return {
        config, source, ids, queue, recent: [], submitted: [], answered: 0, newVerbs: 0, hits: 0, total: 0,
        remaining, deadline: remaining === null ? 0 : now + remaining, question: null, feedback: null, hinted: false,
      };
    }

    function timeLeft(session, now = Date.now()) {
      if (session.remaining === null) return null;
      return session.deadline ? Math.max(0, session.deadline - now) : session.remaining;
    }

    function pause(session, now = Date.now()) {
      session.remaining = timeLeft(session, now);
      session.deadline = 0;
    }

    function resume(session, now = Date.now()) {
      if (session.remaining !== null && !session.deadline) session.deadline = now + session.remaining;
    }

    function chooseForm(state, id, configured) {
      if (configured !== "all") return Number(configured);
      return shuffle([0, 1, 2]).sort((a, b) => {
        const earlier = read(state, id, a);
        const later = read(state, id, b);
        return earlier.hits + earlier.misses - later.hits - later.misses;
      })[0];
    }

    function distractors(verb, form, accepted) {
      const blocked = new Set(accepted.map(word => normalize(word, form)));
      const add = (pool, word) => {
        const normalized = normalize(word, form);
        if (!blocked.has(normalized)) {
          blocked.add(normalized);
          pool.push(word);
        }
      };
      const result = [choose(accepted)];
      const choices = [];
      if (form !== 0) {
        for (const other of shuffle([0, 1, 2].filter(index => index !== form))) {
          add(choices, verb.forms[other][0]);
        }
        for (const alternate of verb.forms[form]) add(choices, alternate);
        const regular = verb.id.endsWith("e") ? verb.id + "d" : verb.id.replace(/([^aeiou])y$/, "$1i") + "ed";
        if (choices.length < 3) add(choices, regular);
      }
      const glossary = verb.meaning.toLowerCase().split(";").map(item => item.trim());
      const neighbors = shuffle(bank).filter(item => item.id !== verb.id
        && !item.meaning.toLowerCase().split(";").some(part => glossary.includes(part.trim())))
        .sort((a, b) => Math.abs(a.id.length - verb.id.length) - Math.abs(b.id.length - verb.id.length));
      for (const item of neighbors) {
        if (choices.length >= 3) break;
        add(choices, item.forms[form][0]);
      }
      return shuffle(result.concat(choices.slice(0, 3)));
    }

    function makeQuestion(state, session, task, repeat) {
      const { config } = session;
      const verb = byId.get(task.id);
      let mode = config.mode;
      if (mode === "mixed") mode = repeat ? choose(["typing", "context"]) : choose(["choice", "typing", "context", "choice"]);
      if (session.source === "errors" && config.mode === "triple") mode = "typing";
      const form = mode === "triple" ? null : task.form ?? chooseForm(state, verb.id, config.form);
      let example = null;
      if (mode === "context") {
        const examples = verb.examples[form];
        const attempts = read(state, verb.id, form);
        example = examples[(attempts.hits + attempts.misses) % examples.length];
      }
      const expected = form === null ? verb.forms : [example ? example.answers : verb.forms[form]];
      const choiceMode = mode === "choice" || (mode === "context" && config.contextInput === "choice");
      return {
        id: verb.id, mode, form, expected, sentence: example?.text ?? "", repeat,
        options: choiceMode ? distractors(verb, form, expected[0]) : [],
      };
    }

    function contextExample(question) {
      if (question.mode !== "context") return;
      return byId.get(question.id)?.examples[question.form]?.find(example => example.text === question.sentence);
    }

    function pickRetry(state, session, now) {
      if (session.source === "errors" || !session.queue.length || !session.answered || session.answered % 4 !== 0) return null;
      const eligible = new Set(session.ids);
      const candidates = errors(state, now).filter(error => eligible.has(error.id)
        && !session.recent.includes(error.id)
        && (session.config.form === "all" || error.form === Number(session.config.form))
        && (error.due || !error.item.recovery));
      return choose(candidates.slice(0, 6)) ?? null;
    }

    function next(state, session, now = Date.now()) {
      if (timeLeft(session, now) === 0) return null;
      let task = pickRetry(state, session, now);
      const repeat = Boolean(task) || session.source === "errors";
      if (!task) {
        const position = session.queue.findIndex(item => !session.recent.slice(-1).includes(item.id));
        if (!session.queue.length) return null;
        [task] = session.queue.splice(Math.max(0, position), 1);
      }
      session.question = makeQuestion(state, session, task, repeat);
      session.feedback = null;
      session.hinted = false;
      session.translationOpen = false;
      return session.question;
    }

    function advanceRecord(record, correct, written, value, now) {
      const result = { ...record, last: now };
      if (!correct) {
        return { ...result, misses: result.misses + 1, streak: 0, recovery: 0, active: true,
          due: now + 30_000, wrong: value };
      }
      const intervals = [0, 4 * 60_000, DAY, 3 * DAY, 7 * DAY, 14 * DAY];
      result.hits++;
      result.streak++;
      if (written) result.written++;
      result.due = now + intervals[Math.min(result.streak, intervals.length - 1)];
      if (result.active) {
        result.recovery++;
        if (result.recovery >= 2) result.active = false;
      }
      return result;
    }

    function answer(state, session, values, now = Date.now()) {
      if (!session.question || session.feedback) return session.feedback;
      const question = session.question;
      const wasNew = !state.seen.includes(question.id);
      if (wasNew) {
        state.seen.push(question.id);
        session.newVerbs++;
      }
      if (!session.submitted.includes(question.id)) session.submitted.push(question.id);
      session.recent.push(question.id);
      if (session.recent.length > 4) session.recent.shift();
      const day = localDay(now);
      const counts = state.days[day] ?? { hits: 0, total: 0 };
      const details = question.expected.map((expected, index) => {
        const form = question.form ?? index;
        const value = String(values[index] ?? "").trim().slice(0, 80);
        const correct = expected.some(word => normalize(word, form) === normalize(value, form));
        const written = !question.options.length && !session.hinted;
        state.records[key(question.id, form)] = advanceRecord(read(state, question.id, form), correct, written, value, now);
        counts.hits += Number(correct);
        counts.total++;
        return { value, form, correct, expected };
      });
      state.days[day] = counts;
      session.answered++;
      session.total += details.length;
      session.hits += details.filter(item => item.correct).length;
      session.feedback = { correct: details.every(item => item.correct), details };
      return session.feedback;
    }

    function finish(state, session, now = Date.now()) {
      pause(session, now);
      if (session.answered) {
        state.history.unshift({ at: now, answered: session.answered, hits: session.hits, total: session.total,
          mode: session.config.mode });
        state.history = state.history.slice(0, 50);
      }
      state.session = null;
    }

    function mastered(state, id) {
      return [0, 1, 2].every(form => {
        const record = read(state, id, form);
        return record.hits >= 2 && record.written >= 1 && !record.active;
      });
    }

    function stats(state, now = Date.now()) {
      const totals = Object.values(state.days).reduce((sum, item) => ({
        hits: sum.hits + item.hits, total: sum.total + item.total,
      }), { hits: 0, total: 0 });
      const date = new Date(now);
      if (!state.days[localDay(+date)]?.total) date.setDate(date.getDate() - 1);
      let streak = 0;
      while (state.days[localDay(+date)]?.total) {
        streak++;
        date.setDate(date.getDate() - 1);
      }
      const pending = errors(state, now);
      return { ...totals, streak, mastered: bank.filter(verb => mastered(state, verb.id)).length,
        seen: state.seen.length, errors: pending.length, due: pending.filter(error => error.due).length };
    }

    return { bank, byId, blank, restore, read, errors, bankFor, start, next, answer, stats, mastered,
      contextExample, finish, timeLeft, pause, resume };
  }

  const api = { create, FORMS, MODES, DURATIONS, defaults, pattern, settings, localDay, normalize, wordExplanation };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.VerbTrainer = api;
})(globalThis);
