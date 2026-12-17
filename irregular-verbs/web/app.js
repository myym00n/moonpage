"use strict";

const $ = id => document.getElementById(id);
const engine = VerbTrainer.create(VERB_BANK);
const forms = ["V1", "V2", "V3"];
const formNames = ["Начальная форма", "Past Simple", "Past Participle"];
const groupNames = { all: "Весь банк", core: "Основные", extended: "Расширенные", derived: "Производные" };
const modeNames = { mixed: "Смешанный", choice: "Выбор", typing: "Ввод", context: "В предложениях", triple: "Три формы" };
const modeCards = [
  ["choice", "list", "Подберите форму по переводу"],
  ["typing", "pen", "Напишите форму самостоятельно"],
  ["context", "chat", "Вставьте форму в предложение"],
  ["triple", "stack", "Вспомните V1, V2 и V3"],
];
const storageKey = "irregular-verbs-v1";
const paths = {
  book: '<path d="M4 5c3-1 5-.6 8 1.4V20c-3-2-5-2.7-8-1.6zm16 0c-3-1-5-.6-8 1.4V20c3-2 5-2.7 8-1.6z"/>',
  bolt: '<path d="m13 2-8 12h6l-1 8 9-12h-6z"/>',
  repeat: '<path d="M20 7a8 8 0 1 0 0 10m0-14v5h-5"/>',
  chart: '<path d="M4 20h16M6 16v-4m6 4V8m6 8V4"/>',
  list: '<path d="M10 6h10m-10 6h10m-10 6h10M4 6l1 1 2-2m-3 7l1 1 2-2m-3 7l1 1 2-2"/>',
  pen: '<path d="m4 20 1-5L16 4l4 4L9 19zm10-14 4 4"/>',
  chat: '<path d="M4 5h16v12h-8l-5 4v-4H4zM8 9h8m-8 4h6"/>',
  stack: '<path d="M5 5h14v4H5zm0 7h14m-14 4h14m-14 4h9"/>',
  settings: '<path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h10m4 0h2"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  arrow: '<path d="M4 12h15m-5-5 5 5-5 5"/>',
  back: '<path d="M20 12H5m5 5-5-5 5-5"/>',
  pause: '<path d="M9 5v14m6-14v14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  star: '<path d="m12 3 2.7 5.7 6.3.8-4.6 4.5 1.1 6.4-5.5-3-5.5 3 1.1-6.4L3 9.5l6.3-.8z"/>',
  speaker: '<path d="M3 9h4l5-4v14l-5-4H3zm12 0c2 2 2 4 0 6m3-9c4 3 4 9 0 12"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 5 5"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] ?? ""}</svg>`;
const html = value => String(value ?? "").replace(/[&<>"']/g, char => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[char]);
const formTitle = index => `${forms[index]} · ${formNames[index]}`;
const percent = (part, total) => total ? `${Math.round(100 * part / total)}%` : "—";
const blank = '<span class="blank" aria-label="пропуск">&nbsp;</span>';
const fmt = ms => {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
};

let state = engine.blank();
let route = "home";
let paused = false;
let result = null;
let settingsDraft;
let setupSource;
let selectedWord;
let search = "";
let dictionaryGroup = "all";
let dictionaryPattern = "all";
let showFavorites = false;
let errorsDue = false;
let toastTimer;
let draft = [];

try {
  const stored = localStorage.getItem(storageKey);
  if (stored) state = engine.restore(JSON.parse(stored));
  if (state.session) engine.pause(state.session);
} catch (error) {
  window.setTimeout(() => notify("Локальный прогресс пока недоступен."), 50);
}

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    notify("Не удалось сохранить прогресс на устройстве.");
  }
}

function notify(message) {
  const toast = $("toast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3300);
}

function button(text, action, className = "", extra = "") {
  return `<button type="button" class="button ${className}" data-action="${action}" ${extra}>${text}</button>`;
}

function iconButton(name, label, action, extra = "") {
  return `<button type="button" class="icon-button" aria-label="${html(label)}" data-action="${action}" ${extra}>${icon(name)}</button>`;
}

function paint() {
  const practicing = route === "practice";
  document.body.classList.toggle("work", practicing);
  $("navigation").hidden = practicing;
  const active = state.session;
  if (practicing && active) {
    const time = engine.timeLeft(active);
    $("top").innerHTML = `<div class="topline">${iconButton("back", "Вернуться на главную", "home")}
      <span class="brand">${modeNames[active.config.mode]}</span><div class="head-right">
      ${time === null ? "" : `<span id="timer" class="timer mono" aria-label="Оставшееся время">${fmt(time)}</span>`}
      ${iconButton(paused ? "arrow" : "pause", paused ? "Продолжить" : "Пауза", "pause")}
      ${iconButton("close", "Завершить занятие", "end-session")}</div></div>`;
  } else {
    const home = window.moonpageBrowser ? '<a href="#home" class="button compact">← Moonpage</a>'
      : location.pathname.startsWith("/learn/") ? '<a href="/" class="button compact">← Moonpage</a>' : "";
    $("top").innerHTML = `<div class="topline">${home}<span class="brand"><span class="brand-mark">${icon("book")}</span> Irregular Verbs</span>
      ${iconButton("settings", "Настройки", "preferences")}</div>`;
    $("navigation").innerHTML = [
      ["home", "Практика", "bolt"], ["errors", "Ошибки", "repeat"],
      ["dictionary", "Словарь", "book"], ["progress", "Прогресс", "chart"],
    ].map(([page, label, symbol]) => `<button class="nav-item" data-action="route" data-value="${page}"
      ${route === page ? 'aria-current="page"' : ""}><span class="nav-icon">${icon(symbol)}</span>${label}</button>`).join("");
  }
  const pages = { home: homePage, practice: practicePage, errors: errorsPage, dictionary: dictionaryPage,
    progress: progressPage, result: resultPage };
  $("content").innerHTML = pages[route]();
  const swipe = $("content").querySelector(".swipe-stage");
  if (swipe) CardSwipe.bind(swipe);
  if (route === "dictionary") refreshWords();
  if (route === "practice" && !paused && active?.feedback) $("nextAnswer")?.focus({ preventScroll: true });
}

function navigate(next) {
  if (route === "practice" && next !== "practice" && state.session) {
    readDraft();
    engine.pause(state.session);
    save();
  }
  route = next;
  paint();
  window.scrollTo(0, 0);
}

function homePage() {
  const remaining = engine.bank.length - state.seen.length;
  return `
    <section class="hero">
      <span class="hero-time">${icon("clock")} 20 МИНУТ</span>
      <h1>Неправильные<br>глаголы</h1>
      <p>Тренировка из всего банка с повторением ошибок.</p>
      <div class="split">
        ${button(state.session ? "Продолжить" : `Начать 20 минут ${icon("arrow")}`, state.session ? "continue" : "quick", "lime")}
        ${button("Настроить", "setup", "flat")}
      </div>
      <div class="coverage"><span>Круг ${state.round}</span><b>${state.seen.length} из ${engine.bank.length}</b>
        <progress value="${state.seen.length}" max="${engine.bank.length}" aria-label="Глаголы в текущем круге"></progress>
      </div>
    </section>
    <section>
      <div class="section-heading"><h2>Режимы заданий</h2></div>
      <div class="modes">${modeCards.map(([mode, symbol, hint]) => `<button class="mode" data-action="setup" data-value="${mode}">
        <span class="mode-icon">${icon(symbol)}</span><strong>${modeNames[mode]}</strong><small>${hint}</small></button>`).join("")}</div>
    </section>
    <section>
      <div class="section-heading"><h2>Весь банк</h2></div>
      <div class="line-card"><div><strong>${remaining ? `Осталось ${remaining}` : "Круг пройден"}</strong>
        <small>${remaining ? "Продолжайте с места остановки." : "Прогресс по формам сохраняется."}</small></div>
        ${button(remaining ? "До конца круга" : "Новый круг", remaining ? "remaining" : "new-round", "compact")}
      </div>
    </section>`;
}

function readDraft() {
  const inputs = $("answerForm")?.querySelectorAll('input[name="answer"]');
  if (inputs) draft = [...inputs].map(input => input.value);
}

function explainQuestion(question, verb, example) {
  if (question.mode === "triple") return [headTag("V1 · V2 · V3"), `<h1 class="study-word">${html(verb.meaning)}</h1>`, "<p>Введите три формы этого глагола.</p>"];
  if (question.mode === "context") {
    const title = state.session.config.contextClue ? formTitle(question.form) : "Пропуск в предложении";
    return [headTag(title), `<span class="sentence" lang="en">${html(question.sentence).replace("{…}", blank)}</span>`,
      `<p>${html(verb.meaning)}</p>`,
      example ? `<details class="context-translation" id="contextTranslation"${state.session.translationOpen ? " open" : ""}>
        <summary>Перевод предложения</summary><p>${html(example.translation)}</p></details>` : ""];
  }
  return [headTag(formTitle(question.form)), `<h1 class="study-word">${html(verb.meaning)}</h1>`,
    `<p>${question.options.length ? "Выберите" : "Напишите"} ${question.form === 0 ? "английский глагол" : "нужную форму глагола"}.</p>`];
}

function headTag(label) {
  return `<span class="tag">${label}</span>`;
}

function grammarHint(question, example) {
  if (question.mode === "triple") return "Вспомните по порядку начальную форму, простое прошедшее и причастие прошедшего времени.";
  if (question.mode === "context") {
    if (question.form === 0) return "Посмотрите на конструкцию перед пропуском. После модальных глаголов, let’s и в просьбах используется начальная форма.";
    if (question.form === 1) return "Проверьте, описывает ли предложение законченное событие в прошлом без вспомогательного глагола.";
    return /(?:\b(?:have|has|had)|[’']ve)\s+(?:\w+\s+){0,3}\{/i.test(example?.text ?? question.sentence)
      ? "После have, has или had в конструкции Perfect употребляется причастие прошедшего времени."
      : "Для Perfect и пассивного залога употребляется причастие прошедшего времени. Проверьте вспомогательный глагол.";
  }
  return [
    "Нужна словарная форма без частицы to.",
    "Нужна форма, которая используется в утвердительном предложении в Past Simple.",
    "Нужна форма, которая используется после have в Perfect или после be в пассивном залоге.",
  ][question.form];
}

function practicePage() {
  const session = state.session;
  if (paused) return `<section class="panel empty"><h1>Пауза</h1><p>Текущий вопрос сохранён.</p>
    ${button("Продолжить", "pause", "fill wide")} ${button("Завершить занятие", "end-session", "flat wide")}</section>`;
  const question = session?.question;
  if (!question) return "";
  const verb = engine.byId.get(question.id);
  const example = engine.contextExample(question);
  const feedback = session.feedback;
  const answered = session.answered;
  const attempted = session.submitted.length;
  const length = Math.max(attempted, session.source === "errors" ? answered + session.queue.length + Number(!feedback) : session.ids.length);
  const choices = question.options.map((word, index) => {
    return `<button class="answer" type="button" data-action="choose" data-swipe-option
      data-index="${index}"><span class="pick">${index + 1}</span><span lang="en" class="study-word">${html(word)}</span></button>`;
  });
  const typed = question.expected.map((_, index) => {
    const form = question.form ?? index;
    const title = question.mode === "context" && !session.config.contextClue ? "Ваша форма" : formTitle(form);
    return `<label class="field"><span>${title}</span>
      <input type="text" name="answer" value="${html(draft[index] ?? "")}" placeholder="Напишите по-английски"
        lang="en" maxlength="80" spellcheck="false" autocorrect="off" autocapitalize="off" autocomplete="off"
        enterkeyhint="${index === question.expected.length - 1 ? "done" : "next"}" required></label>`;
  }).join("");
  const hint = session.hinted
    ? `<p class="hint">${html(grammarHint(question, example))}</p>`
    : "";
  const swipeChoices = choices.length === 4;
  const [tag, main, description, translation = ""] = explainQuestion(question, verb, feedback ? null : example);
  const prompt = tag + main + description;
  return `<section class="study-layout">
    <div class="study-reference stack">
      <div class="practice-head"><div class="practice-subhead">
        <span>Задание ${answered + Number(!feedback)}</span>
        <span>${question.repeat ? "Повторение ошибки" : `${attempted} / ${length} в занятии`}</span>
      </div><progress value="${attempted}" max="${length || 1}" aria-label="Прогресс занятия"></progress></div>
      ${feedback ? feedbackHTML(question, verb, feedback, example) : translation + hint}
    </div>
    <div class="study-dock">
    ${feedback ? button(`Дальше ${icon("arrow")}`, "next", "primary wide", 'id="nextAnswer"') :
      swipeChoices ? `<div class="swipe-stage verb-swipe" data-swipe="on" role="group" aria-label="Варианты ответа">
      <div class="swipe-rail">${choices.slice(0, 2).join("")}</div>
      <div class="question-box study-card swipe-face" data-swipe-face>${prompt}</div>
      <div class="swipe-rail">${choices.slice(2).join("")}</div>
    </div>` : `<div class="question-box study-card">${prompt}</div>
      ${question.options.length ? `<div class="answers">${choices.join("")}</div>` : `<form id="answerForm" class="typed">${typed}
      <button type="submit" class="button primary wide">Проверить</button></form>`}`}
    ${feedback ? "" : `<div class="assist">
      ${session.hinted ? "" : '<button type="button" class="link-button" data-action="hint">Подсказка</button>'}
      <button type="button" class="link-button" data-action="skip">Не помню</button></div>`}
    </div>
  </section>`;
}

function feedbackHTML(question, verb, feedback, example) {
  const first = feedback.details[0];
  const answer = first.expected.find(word => VerbTrainer.normalize(word, first.form) === VerbTrainer.normalize(first.value, first.form))
    ?? first.expected[0];
  const sentence = question.sentence ? question.sentence.replace("{…}", answer) : "";
  const spoken = sentence || (question.form === null ? verb.forms.map(group => group[0]).join(", ") : pronounce(verb, question.form, answer));
  const explanation = example?.explanation ?? VerbTrainer.wordExplanation(verb, question.form);
  const translation = example?.translation ?? verb.meaning;
  const triplet = verb.forms.map(group => group.join(" / ")).join(" · ");
  const correction = feedback.details.filter(item => !item.correct)
    .map(item => `${forms[item.form]}: <b lang="en">${html(item.expected.join(" / "))}</b>`).join(" · ");
  return `<div class="feedback ${feedback.correct ? "" : "wrong"}" role="status">
    <div class="feedback-head"><strong>${feedback.correct ? "Верно" : "Разберём ответ"}</strong>
    ${iconButton("speaker", "Произнести ответ", "speak", `data-value="${html(spoken)}"`)}</div>
    ${correction ? `<p>${correction}</p>` : ""}
    ${sentence ? `<p lang="en" class="full-sentence">${html(question.sentence).replace("{…}", `<b>${html(answer)}</b>`)}</p>` : ""}
    <p class="mono triplet" lang="en">${html(triplet)}</p>
    <div class="answer-explanation">
      <h2>Правило</h2>
      <p>${html(explanation)}</p>
      ${verb.note ? `<p>${html(verb.note)}</p>` : ""}
      <h2>${example ? "Перевод предложения" : "Перевод глагола"}</h2>
      <p class="answer-translation">${html(translation)}</p>
    </div>
    </div>`;
}

function errorsPage() {
  const allErrors = engine.errors(state);
  const due = allErrors.filter(item => item.due).length;
  const visible = errorsDue ? allErrors.filter(item => item.due) : allErrors;
  return `<div class="page-heading"><h1>Ошибки</h1><p>Формы из всех режимов. Два верных повторения уберут форму из списка.</p></div>
    ${allErrors.length ? `<div class="stack">
      <div class="line-card"><div><strong>${due} к повторению</strong><small>${allErrors.length} форм в списке</small></div>
        ${button("Повторить ошибки", "review", "fill compact")}</div>
      <div class="capsule" aria-label="Фильтр ошибок">
        <button data-action="error-filter" data-value="all" aria-pressed="${!errorsDue}">Все</button>
        <button data-action="error-filter" data-value="due" aria-pressed="${errorsDue}">Пора повторить</button>
      </div><div class="word-list">${visible.length ? visible.map(({ id, form, item, due }) => {
        const verb = engine.byId.get(id);
        return `<button class="word-row" data-action="word" data-value="${html(id)}"><strong lang="en">${html(id)} · ${forms[form]}</strong>
          <span class="tag ${due ? "due" : ""}">${due ? "Повторить" : "Позже"}</span>
          <small>${html(verb.meaning)} · ${item.wrong ? `Ваш ответ: <s>${html(item.wrong)}</s>` : "Пропуск"} · <b lang="en">${html(verb.forms[form].join(" / "))}</b></small></button>`;
      }).join("") : '<div class="panel empty"><p>Все формы из списка пока отложены.</p></div>'}</div>
    </div>` : `<div class="panel empty"><h2>Здесь появятся ошибки</h2><p>Ответьте на несколько заданий, чтобы собрать личный список повторений.</p>${button("Начать тренировку", "quick", "fill")}</div>`}`;
}

function selectOptions(items, active) {
  return Object.entries(items).map(([value, name]) => `<option value="${value}" ${value === String(active) ? "selected" : ""}>${name}</option>`).join("");
}

const patternLabels = { all: "Все схемы", AAA: "AAA · cut → cut → cut", ABB: "ABB · buy → bought → bought",
  ABA: "ABA · come → came → come", AAB: "AAB · beat → beat → beaten", ABC: "ABC · go → went → gone" };

function dictionaryPage() {
  return `<div class="page-heading"><h1>Словарь</h1><p>${engine.bank.length} глаголов. Нажмите на слово, чтобы открыть формы и примеры.</p></div>
    <label class="search">${icon("search")}<input id="dictionarySearch" type="search" aria-label="Поиск по словарю"
      placeholder="Глагол, форма или перевод" value="${html(search)}" autocomplete="off"></label>
    <div class="filters"><select id="dictionaryGroup" aria-label="Группа словаря">${selectOptions(groupNames, dictionaryGroup)}</select>
      <select id="dictionaryPattern" aria-label="Схема форм">${selectOptions(patternLabels, dictionaryPattern)}</select></div>
    <div class="capsule">
      <button data-action="favorites-filter" data-value="all" aria-pressed="${!showFavorites}">Все слова</button>
      <button data-action="favorites-filter" data-value="favorites" aria-pressed="${showFavorites}">Избранное · ${state.favorites.length}</button>
      ${showFavorites && state.favorites.length ? '<button data-action="train-favorites">Тренировать</button>' : ""}
    </div><p id="dictionaryCount" class="dictionary-count" role="status"></p><div id="wordList" class="word-list"></div>`;
}

function refreshWords() {
  const query = search.trim().toLowerCase().replace(/ё/g, "е");
  const found = engine.bankFor({ group: dictionaryGroup, pattern: dictionaryPattern }, state, showFavorites ? "favorites" : "all")
    .filter(verb => `${verb.forms.flat().join(" ")} ${verb.meaning}`.toLowerCase().replace(/ё/g, "е").includes(query));
  $("dictionaryCount").textContent = `Найдено: ${found.length}`;
  $("wordList").innerHTML = found.map(verb => `<button class="word-row" data-action="word" data-value="${html(verb.id)}">
    <strong lang="en">${html(verb.id)}${state.favorites.includes(verb.id) ? " ★" : ""}</strong>
    <span class="mono" lang="en">${html(verb.forms.slice(1).map(variants => variants[0]).join(" · "))}</span>
    <small>${html(verb.meaning)}</small></button>`).join("")
    || '<div class="panel empty"><p>Здесь пока нет слов. Попробуйте изменить поиск или фильтр.</p></div>';
}

function statistic(value, title) {
  return `<div class="stat"><strong>${value}</strong><span>${title}</span></div>`;
}

function progressPage() {
  const stats = engine.stats(state);
  const now = new Date();
  const dates = Array.from({ length: 7 }, (_, index) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + index));
  const max = Math.max(1, ...dates.map(date => state.days[VerbTrainer.localDay(+date)]?.total ?? 0));
  const chart = dates.map(date => {
    const value = state.days[VerbTrainer.localDay(+date)]?.total ?? 0;
    return `<div class="week-row"><span>${date.toLocaleDateString("ru", { weekday: "short" })}</span>
    <progress max="${max}" value="${value}" aria-label="${date.toLocaleDateString("ru")}"></progress><span>${value}</span></div>`;
  }).join("");
  return `<div class="page-heading"><h1>Прогресс</h1><p>Круг ${state.round} · ${state.seen.length} из ${engine.bank.length} глаголов.</p></div>
    <div class="stats">${statistic(stats.seen, "Глаголов в круге")}${statistic(stats.mastered, "Глаголов закреплено")}
    ${statistic(percent(stats.hits, stats.total), "Точность ответов")}${statistic(stats.streak, "Дней подряд")}</div>
    <div class="section-heading"><h2>Последние 7 дней</h2><small>Проверенные формы</small></div>
    <section class="panel"><div class="week">${chart}</div></section>
    ${state.history.length ? `<div class="section-heading"><h2>Занятия</h2></div><div class="stack">${state.history.slice(0, 5).map(item =>
      `<div class="line-card"><div><strong>${modeNames[item.mode]}</strong><small>${new Date(item.at).toLocaleDateString("ru")} · ${item.answered} заданий</small></div>
      <span class="tag">${percent(item.hits, item.total)}</span></div>`).join("")}</div>` : ""}
    <div class="section-heading"><h2>Резервная копия</h2></div><div class="split">
      ${button("Экспорт", "export", "compact")}${button("Импорт", "import", "compact")}</div>`;
}

function resultPage() {
  const remaining = engine.bank.length - state.seen.length;
  const stats = engine.stats(state);
  return `<div class="page-heading"><h1>${result.reason}</h1><p>${remaining ? `До конца круга осталось ${remaining} глаголов.` : "Вы отработали весь круг банка."}</p></div>
    <div class="stats">${statistic(result.answered, "Заданий выполнено")}
    ${statistic(percent(result.hits, result.total), "Правильных форм")}${statistic(result.newVerbs, "Новых глаголов")}
    ${statistic(result.total - result.hits, "Ошибочных форм")}</div>
    <div class="section-heading"><h2>Следующее занятие</h2></div><div class="stack">
      ${remaining ? button("Продолжить до конца круга", "remaining", "fill wide") : button("Начать новый круг", "new-round", "fill wide")}
      ${stats.errors ? button("Отработать ошибки", "review", "wide") : ""}
      ${button("На главную", "home", "flat wide")}
    </div>`;
}

function dialog(title, body) {
  $("sheet").innerHTML = `<div class="sheet-head"><h2 id="sheetTitle">${title}</h2>${iconButton("close", "Закрыть", "close-sheet")}</div>
    <div class="sheet-body">${body}</div>`;
  if (!$("sheet").open) $("sheet").showModal();
}

function showSetup(mode, source = "all") {
  settingsDraft = { ...state.settings, mode: mode || state.settings.mode };
  setupSource = source;
  paintSetup();
}

function paintSetup() {
  const picks = engine.bankFor(settingsDraft, state, setupSource).length;
  dialog(setupSource === "favorites" ? "Избранные глаголы" : "Настроить тренировку", `<form id="setupForm" class="stack">
    <label class="field">Режим<select name="mode">${selectOptions(modeNames, settingsDraft.mode)}</select></label>
    <div class="control-row"><label class="field">Группа<select name="group">${selectOptions(groupNames, settingsDraft.group)}</select></label>
      <label class="field">Схема форм<select name="pattern">${selectOptions(patternLabels, settingsDraft.pattern)}</select></label></div>
    ${settingsDraft.mode === "triple" ? "" : `<label class="field">Форма<select name="form">
      ${selectOptions({ all: "Все формы", "0": formTitle(0), "1": formTitle(1), "2": formTitle(2) }, settingsDraft.form)}</select></label>`}
    ${["context", "mixed"].includes(settingsDraft.mode) ? `<div class="control-row">
      <label class="field">В предложениях<select name="contextInput">${selectOptions({ typing: "Печатать", choice: "Выбирать" }, settingsDraft.contextInput)}</select></label>
      <label class="field check"><input type="checkbox" name="contextClue" ${settingsDraft.contextClue ? "checked" : ""}>Показывать требуемую форму</label></div>` : ""}
    <div class="field">Время<div class="capsule" aria-label="Время занятия">${VerbTrainer.DURATIONS.map(value => `<button type="button"
      data-action="duration" data-value="${value}" aria-pressed="${settingsDraft.minutes === value}">${value ? `${value} мин` : "Без таймера"}</button>`).join("")}</div></div>
    <button class="button fill wide" type="submit" ${picks ? "" : "disabled"}>Начать · ${picks} глаголов</button>
  </form>`);
}

function showPreferences() {
  dialog("Настройки", `<div class="stack">
    <label class="field">Произношение<select id="accent">${selectOptions({ "en-US": "Американское", "en-GB": "Британское" }, state.settings.accent)}</select></label>
    <p class="note">Для озвучки нужен установленный английский голос. Задания и прогресс доступны офлайн.</p>
    <p class="note"><b>${engine.bank.length} глаголов</b> с вариантами написания и контекстами. Схемы AAA, ABB и другие определяются по основным формам.</p>
    <p class="note">Форма считается закреплённой после двух верных ответов, включая самостоятельный ввод. Глагол закреплён, когда отработаны все три формы.</p>
    <div class="split">${button("Экспорт прогресса", "export", "compact")}${button("Импорт прогресса", "import", "compact")}</div>
  </div>`);
}

function pronounce(verb, form, word) {
  if (["read", "misread", "reread"].includes(verb.id)) {
    return word.replace(/read$/, form === 0 ? "reed" : "red");
  }
  return word;
}

function showWord(id) {
  const verb = engine.byId.get(id);
  if (!verb) return;
  selectedWord = id;
  const favorite = state.favorites.includes(id);
  dialog(`<span lang="en">${html(id)}</span>`, `<div class="stack">
    <div class="line-card"><div><strong>${html(verb.meaning)}</strong><small>${groupNames[verb.group]} · ${VerbTrainer.pattern(verb)}</small></div>
      ${iconButton("star", favorite ? "Убрать из избранного" : "Добавить в избранное", "toggle-favorite", `aria-pressed="${favorite}"`)}</div>
    <div class="forms">${verb.forms.map((variants, index) => `<div class="form-tile"><span class="tag">${forms[index]}</span>
      <strong lang="en">${variants.map(html).join(" / ")}</strong>${iconButton("speaker", `Произнести ${forms[index]}`, "speak",
        `data-value="${html(pronounce(verb, index, variants[0]))}"`)}</div>`).join("")}</div>
    ${verb.note ? `<p class="note">${html(verb.note)}</p>` : ""}
    <h3>В предложениях</h3><div class="example-list">${verb.examples.map((examples, i) => examples.map(example =>
      `<p><span class="tag">${forms[i]}</span> <span lang="en">${html(example.text).replace("{…}", `<b>${html(example.answers[0])}</b>`)}</span></p>`).join("")).join("")}</div>
  </div>`);
}

function start(config, source) {
  const session = engine.start(state, config, source);
  if (!session) { notify("Для выбранных настроек нет заданий."); return; }
  if (state.session) {
    if (!window.confirm("Завершить текущее занятие и начать новое?")) return;
    engine.finish(state, state.session);
  }
  if ($("sheet").open) $("sheet").close();
  state.session = session;
  paused = false;
  draft = [];
  engine.next(state, session);
  save();
  navigate("practice");
}

function continueSession() {
  if (!state.session) return;
  engine.resume(state.session);
  paused = false;
  save();
  navigate("practice");
  tick();
}

function end(reason) {
  if (!state.session) return;
  result = { ...state.session, reason };
  engine.finish(state, state.session);
  save();
  navigate("result");
}

function submit(values) {
  const session = state.session;
  if (!session || session.feedback || paused) return;
  if (engine.timeLeft(session) === 0) { end("Время вышло"); return; }
  engine.answer(state, session, values);
  draft = [];
  save();
  paint();
  document.querySelector(".answer-explanation")?.scrollIntoView({ block: "nearest" });
}

function next() {
  if (!state.session?.feedback || paused) return;
  if (!engine.next(state, state.session)) { end(engine.timeLeft(state.session) === 0 ? "Время вышло" : "Занятие завершено"); return; }
  save();
  paint();
  window.scrollTo(0, 0);
}

function togglePause() {
  if (!state.session) return;
  if (paused) { continueSession(); return; }
  readDraft();
  engine.pause(state.session);
  paused = true;
  save();
  paint();
  window.scrollTo(0, 0);
}

function tick() {
  if (route !== "practice" || paused || !state.session) return;
  const time = engine.timeLeft(state.session);
  if (time === null) return;
  if (time === 0 && !document.hidden) { end("Время вышло"); return; }
  if ($("timer")) $("timer").textContent = fmt(time);
}

function exportProgress() {
  const data = JSON.stringify({ ...state, session: null }, null, 2);
  if (window.VerbAndroid) window.VerbAndroid.exportProgress(data);
  else {
    const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "irregular-verbs-progress.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

function importProgress(data) {
  try {
    const incoming = engine.restore(JSON.parse(data), false);
    if (!window.confirm("Заменить текущий прогресс данными из файла?")) return;
    state = incoming;
    save();
    if ($("sheet").open) $("sheet").close();
    navigate("progress");
    notify("Прогресс восстановлен.");
  } catch {
    notify("Не удалось прочитать файл прогресса.");
  }
}

function speak(text) {
  if (window.VerbAndroid) { window.VerbAndroid.speak(text, state.settings.accent); return; }
  const voice = window.speechSynthesis?.getVoices().find(item => item.localService && item.lang === state.settings.accent);
  if (!voice) { notify("Английский голос недоступен на устройстве."); return; }
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  speechSynthesis.speak(utterance);
}

const actions = {
  route: control => navigate(control.dataset.value),
  home: () => navigate("home"),
  quick: () => start({ ...state.settings, mode: "mixed", minutes: 20, group: "all", form: "all", pattern: "all" }, "all"),
  setup: control => showSetup(control.dataset.value),
  "train-favorites": () => showSetup(undefined, "favorites"),
  duration: control => { settingsDraft.minutes = Number(control.dataset.value); paintSetup(); },
  remaining: () => start({ ...state.settings, mode: "mixed", group: "all", form: "all", pattern: "all", minutes: 0 }, "remaining"),
  "new-round": () => {
    if (state.session) {
      if (!window.confirm("Завершить текущее занятие и начать новый круг?")) return;
      engine.finish(state, state.session);
    }
    state.round++;
    state.seen = [];
    save();
    actions.remaining();
  },
  review: () => start({ ...state.settings, group: "all", pattern: "all", mode: "mixed", form: "all", minutes: 0 }, "errors"),
  "error-filter": control => { errorsDue = control.dataset.value === "due"; paint(); },
  "favorites-filter": control => { showFavorites = control.dataset.value === "favorites"; paint(); },
  word: control => showWord(control.dataset.value),
  "toggle-favorite": () => {
    state.favorites = state.favorites.includes(selectedWord) ? state.favorites.filter(id => id !== selectedWord) : [...state.favorites, selectedWord];
    save();
    paint();
    showWord(selectedWord);
  },
  preferences: showPreferences,
  "close-sheet": () => $("sheet").close(),
  continue: continueSession,
  pause: togglePause,
  "end-session": () => end("Занятие завершено"),
  choose: control => submit([state.session.question.options[Number(control.dataset.index)]]),
  hint: () => { readDraft(); state.session.hinted = true; save(); paint(); },
  skip: () => submit([]),
  next,
  speak: control => speak(control.dataset.value),
  export: exportProgress,
  import: () => window.VerbAndroid ? window.VerbAndroid.importProgress() : $("importFile").click(),
};

document.addEventListener("click", event => {
  const control = event.target.closest("button[data-action]");
  if (control && !control.disabled) actions[control.dataset.action]?.(control);
});

document.addEventListener("submit", event => {
  const form = event.target;
  if (form.id === "answerForm") {
    event.preventDefault();
    if (form.reportValidity()) submit(new FormData(form).getAll("answer"));
  } else if (form.id === "setupForm") {
    event.preventDefault();
    state.settings = VerbTrainer.settings(settingsDraft);
    save();
    start(state.settings, setupSource);
  }
});

document.addEventListener("input", event => {
  if (event.target.id === "dictionarySearch") { search = event.target.value; refreshWords(); }
});

document.addEventListener("toggle", event => {
  const details = event.target;
  const session = state.session;
  if (details.id === "contextTranslation" && details.isConnected && session && session.translationOpen !== details.open) {
    session.translationOpen = details.open;
    save();
  }
}, true);

document.addEventListener("change", async event => {
  const field = event.target;
  if (field.closest("#setupForm")) {
    settingsDraft[field.name] = field.type === "checkbox" ? field.checked : field.value;
    if (field.name === "mode" && field.value === "triple") settingsDraft.form = "all";
    paintSetup();
  } else if (field.id === "dictionaryGroup") {
    dictionaryGroup = field.value; refreshWords();
  } else if (field.id === "dictionaryPattern") {
    dictionaryPattern = field.value; refreshWords();
  } else if (field.id === "accent") {
    state.settings.accent = field.value; save();
  } else if (field.id === "importFile" && field.files.length) {
    const file = field.files[0];
    field.value = "";
    if (file.size > 2_000_000) { notify("Файл прогресса слишком большой."); return; }
    try { importProgress(await file.text()); } catch { notify("Не удалось открыть файл прогресса."); }
  }
});

document.addEventListener("keydown", event => {
  if (route !== "practice" || paused || $("sheet").open) return;
  const active = document.activeElement;
  if (state.session.feedback && event.key === "Enter" && !active?.closest("button, summary")) {
    event.preventDefault();
    next();
  } else if (!state.session.feedback && /^[1-4]$/.test(event.key) && !["INPUT", "SELECT", "TEXTAREA"].includes(active?.tagName)) {
    document.querySelectorAll(".answer")[Number(event.key) - 1]?.click();
  } else if (active?.name === "answer" && event.key === "Enter") {
    const fields = [...$("answerForm").querySelectorAll('input[name="answer"]')];
    const following = fields[fields.indexOf(active) + 1];
    if (following) { event.preventDefault(); following.focus(); }
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && route === "practice" && !paused) togglePause();
});

window.verbBack = () => {
  if ($("sheet").open) { $("sheet").close(); return true; }
  if (route !== "home") { navigate("home"); return true; }
  return false;
};
window.verbNotice = notify;
window.verbImport = importProgress;
paint();
setInterval(tick, 250);
