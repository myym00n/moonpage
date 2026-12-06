"use strict";

const $ = id => document.getElementById(id);
const bridge = window.VerbAndroid;
const desktop = location.pathname.startsWith("/learn/");
const study = window.KindleStudy;
const dictionary = window.KindleDictionary;
const quiz = window.KindleQuiz;
const meanings = new Map(VERB_BANK.map(verb => [verb.id, verb.meaning]));
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("listpad-kindle", 2);
  request.onupgradeneeded = () => {
    for (const store of ["cards", "progress", "custom"]) {
      if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: "id" });
    }
  };
  request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
  request.onerror = () => reject(request.error);
});
const filters = { all: "Все карточки", new: "Новые", learning: "В работе", learned: "Изученные", mistakes: "С ошибками" };
const gradeButtons = [...document.querySelectorAll("[data-grade]")];
let cards = new Map();
let progress = new Map();
let custom = new Map();
let filter = "all";
let limit = 60;
let view = "library";
let current;
let backView = "library";
let studySession;
let resultCards = [];
let currentEntry;
let question;
let cardRevision = 0;
let searchRevision = 0;
let searchTimer;
let importing = false;
let submitting = false;

async function transaction(stores, mode, action) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const result = action(tx);
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

async function load() {
  const [all, reviewed, own] = await transaction(["cards", "progress", "custom"], "readonly", tx =>
    [tx.objectStore("cards").getAll(), tx.objectStore("progress").getAll(), tx.objectStore("custom").getAll()]);
  cards = new Map(all.result.map(card => [card.id, card]));
  progress = new Map(reviewed.result.map(item => [item.id, item]));
  custom = new Map(own.result.map(item => [item.id, item.senses]));
  const previous = $("findBook").value;
  const books = [...new Set(all.result.map(card => card.book).filter(Boolean))].sort();
  const options = [new Option("Все источники", ""), new Option("Kindle", "kindle"), new Option("Офлайн-словарь", "dictionary"),
    ...books.map(book => new Option(book, `book:${book}`))];
  $("findBook").replaceChildren(...options);
  if (options.some(option => option.value === previous)) $("findBook").value = previous;
  paintLibrary();
}

function showNotice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

function show(viewName) {
  view = viewName;
  for (const id of ["library", "dictionaryView", "card", "sessionDone"]) $(id).hidden = id !== viewName;
  $("kindleNav").hidden = viewName === "card" || viewName === "sessionDone";
  $("libraryTab").setAttribute("aria-current", viewName === "library" ? "page" : "false");
  $("dictionaryTab").setAttribute("aria-current", viewName === "dictionaryView" ? "page" : "false");
  if (viewName === "library") paintLibrary();
  window.scrollTo(0, 0);
}

function checkedCard(row) {
  const fields = { id: 512, stem: 240, word: 240, context: 1300, book: 360 };
  if (!row || !Object.entries(fields).every(([key, size]) => typeof row[key] === "string" && row[key].length <= size)
      || !row.id || !row.stem || !Number.isSafeInteger(row.saved) || row.saved < 0) {
    throw new Error("Список слов пришёл в неизвестном формате.");
  }
  return { id: row.id, stem: row.stem, word: row.word, context: row.context, book: row.book, saved: row.saved };
}

async function checksum(card) {
  const fields = [card.id, card.word, card.stem, card.context, card.book, card.saved];
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function transferManifest() {
  const received = [...cards.values()].filter(card => card.source !== "dictionary").sort((a, b) => b.saved - a.saved);
  const known = await Promise.all(received.slice(0, 4000).map(checksum));
  return JSON.stringify({ known });
}

function putCards(incoming, fromKindle) {
  let added = 0, updated = 0;
  return transaction(["cards"], "readwrite", tx => {
    const store = tx.objectStore("cards");
    const unique = new Map(incoming.map(card => [card.id, card]));
    for (const card of unique.values()) {
      const request = store.get(card.id);
      request.onsuccess = () => {
        const previous = request.result;
        if (!previous) { added++; store.put(card); return; }
        if (!fromKindle) return;
        if (previous.source === "dictionary" || card.saved >= previous.saved) {
          updated++;
          store.put(card);
        }
      };
    }
  }).then(() => ({ added, updated }));
}

async function importDeck(payload) {
  if (payload?.version !== 1 || !Array.isArray(payload.cards) || payload.cards.length > 4000) {
    throw new Error("Список слов пришёл в неизвестном формате.");
  }
  const { added, updated } = await putCards(payload.cards.map(checkedCard), true);
  await load();
  $("importPanel").open = false;
  $("importLink").value = "";
  showNotice(added || updated ? `Новых слов: ${added} · Обновлено: ${updated}` : "Все слова уже на телефоне.");
}

async function beginImport() {
  if (importing) return;
  if (!bridge) { showNotice("Импорт открывается в приложении Android."); return; }
  importing = $("importButton").disabled = $("scanQr").disabled = true;
  showNotice("Проверяем, какие слова уже на телефоне…");
  try {
    await ready;
    bridge.receiveKindle($("importLink").value.trim(), await transferManifest());
  } catch {
    finishImport();
    showNotice("Не удалось подготовить импорт. Попробуйте ещё раз.");
  }
}

function finishImport() {
  importing = $("importButton").disabled = $("scanQr").disabled = false;
}

window.kindleOffer = (link, fromCamera = false) => {
  if (importing) return;
  show("library");
  $("importPanel").open = !fromCamera;
  $("importLink").value = link;
  if (fromCamera) beginImport();
  else showNotice("Ссылка получена. Нажмите «Получить слова».");
};

window.kindleReceive = async error => {
  try {
    if (error) throw new Error(error);
    const response = await fetch("incoming-kindle", { cache: "no-store" });
    if (!response.ok) throw new Error("Передача прервалась. Попробуйте ещё раз.");
    await importDeck(await response.json());
  } catch (failure) {
    $("importPanel").open = true;
    showNotice(failure.message || "Не удалось сохранить слова.");
  } finally {
    finishImport();
  }
};

function filtered() {
  const query = $("findWord").value.trim().toLowerCase();
  const source = $("findBook").value;
  return [...cards.values()].filter(card => {
    const item = progress.get(card.id);
    const category = filter === "all" || (filter === "mistakes" ? study.mistake(item) && !item?.known : filter === study.stage(item));
    const matchesSource = !source || source === (card.source || "kindle") || source === `book:${card.book}`;
    return category && matchesSource && `${card.stem} ${card.word} ${card.context} ${item?.note ?? ""}`.toLowerCase().includes(query);
  });
}

function wordRow(card, subtitle, kind) {
  const row = document.createElement("button");
  row.className = "word-row kindle-word";
  row.dataset[kind] = card.id;
  const word = document.createElement("strong");
  word.lang = "en";
  word.textContent = card.stem;
  const detail = document.createElement("small");
  detail.textContent = subtitle;
  row.append(word, detail);
  return row;
}

function paintLibrary() {
  const now = Date.now();
  const today = study.localDay(now);
  const counts = { new: 0, learning: 0, learned: 0, mistakes: 0 };
  let reviewed = 0;
  for (const card of cards.values()) {
    const item = progress.get(card.id);
    counts[study.stage(item)]++;
    if (study.mistake(item) && !item?.known) counts.mistakes++;
    if (item?.last && study.localDay(item.last) === today) reviewed++;
  }
  for (const [label, count] of Object.entries(counts)) $(`${label}Count`).textContent = count;
  $("learnedProgress").max = cards.size || 1;
  $("learnedProgress").value = counts.learned;
  $("todayStats").textContent = `Готово: ${study.pick(cards.values(), progress, now).length} · Сегодня: ${reviewed}`;
  $("review").disabled = !study.pick(cards.values(), progress, now).length;
  $("emptyLibrary").hidden = !!cards.size;
  $("collection").hidden = !cards.size;
  $("collectionTitle").textContent = filters[filter];
  $("resetFilter").hidden = filter === "all";
  for (const button of $("deckStats").querySelectorAll("[data-filter]")) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  }
  const visible = filtered();
  $("counts").textContent = `Карточек: ${visible.length}`;
  $("practiceErrors").hidden = filter !== "mistakes" || !visible.length;
  $("practiceNew").hidden = filter !== "new" || !visible.length;
  $("moreWords").hidden = visible.length <= limit;
  $("kindleWords").replaceChildren(...visible.slice(0, limit).map(card => {
    const item = progress.get(card.id);
    return wordRow(card, item?.note || card.book || (card.source === "dictionary" ? "Офлайн-словарь" : ""), "word");
  }));
}

function localCard(word) {
  return { id: word, stem: word, word, context: "", book: "", saved: 0, source: "dictionary" };
}

async function lookup(card) {
  const key = dictionary.normalize(card.stem);
  const own = custom.get(key);
  const builtIn = await dictionary.lookup(card.stem, card.word, VERB_BANK).catch(() => undefined);
  if (own) {
    const translations = new Set(own.map(sense => sense[3]));
    return { word: key, senses: [...own, ...(builtIn?.senses || []).filter(sense => !translations.has(sense[3]))] };
  }
  return builtIn;
}

async function renderDictionary() {
  const revision = ++searchRevision;
  const query = $("dictionarySearch").value.trim();
  const topic = dictionary.topics[$("topic").value];
  $("addTopic").hidden = !!query || !topic;
  try {
    let results = query ? await dictionary.search(query)
      : topic ? (await Promise.all(topic.words.map(dictionary.exact))).filter(Boolean) : [];
    if (query) {
      const start = dictionary.normalize(query);
      const own = [...custom].filter(([word]) => word.startsWith(start)).slice(0, 30)
        .map(([word, senses]) => ({ word, senses }));
      const matches = new Set(own.map(entry => entry.word));
      results = [...own, ...results.filter(entry => !matches.has(entry.word))].slice(0, 30);
    }
    if (revision !== searchRevision) return;
    $("dictionaryStatus").textContent = results.length ? ""
      : query ? "Слово не найдено. Попробуйте начальную форму." : "Найдите слово или выберите подборку.";
    $("dictionaryWords").replaceChildren(...results.map(entry => {
      const row = wordRow(localCard(entry.word), entry.senses[0][3], "definition");
      if (cards.has(entry.word)) {
        const label = document.createElement("span");
        label.className = "tag";
        label.textContent = "В карточках";
        row.insertBefore(label, row.lastChild);
      }
      return row;
    }));
  } catch {
    if (revision === searchRevision) $("dictionaryStatus").textContent = "Не удалось открыть встроенный словарь.";
  }
}

async function addDictionaryWords(words) {
  try {
    const { added } = await putCards(words.map(localCard), false);
    await load();
    showNotice(added ? `Добавлено карточек: ${added}.` : "Эти слова уже в карточках.");
  } catch {
    showNotice("Не удалось добавить карточки.");
  }
}

async function importDictionary(file) {
  if (!file) return;
  try {
    if (file.size > 4_000_000) throw new Error("Словарь должен занимать до 4 МБ.");
    const entries = quiz.parseDictionary(await file.text());
    await transaction(["custom"], "readwrite", tx => {
      const store = tx.objectStore("custom");
      for (const entry of entries) {
        const request = store.get(entry.id);
        request.onsuccess = () => {
          const previous = request.result?.senses || [];
          const added = new Set(entry.senses.map(sense => sense[3]));
          store.put({ id: entry.id, senses: [...entry.senses, ...previous.filter(sense => !added.has(sense[3]))] });
        };
      }
    });
    await load();
    showNotice(`Загружено словарных статей: ${entries.length}.`);
    renderDictionary();
  } catch (error) {
    showNotice(error.message || "Не удалось открыть словарь.");
  }
}

function makeSenseList(senses) {
  const container = document.createElement("ul");
  container.className = "kindle-senses";
  for (const [part, , gloss, meaning] of senses) {
    const item = document.createElement("li");
    const text = document.createElement("strong");
    text.textContent = meaning;
    item.append(text);
    if (part || gloss) {
      const detail = document.createElement("small");
      detail.textContent = [dictionary.parts[part] || part, gloss].filter(Boolean).join(" · ");
      item.append(detail);
    }
    container.append(item);
  }
  return container;
}

function renderDefinition() {
  const local = meanings.get(current.stem.toLowerCase());
  const note = progress.get(current.id)?.note;
  const box = $("definition");
  box.replaceChildren();
  if (note) {
    const heading = document.createElement("strong");
    heading.textContent = "Свой перевод";
    const body = document.createElement("p");
    body.textContent = note;
    box.append(heading, body);
  }
  if (currentEntry?.senses.length) {
    if (currentEntry.word !== dictionary.normalize(current.stem)) {
      const word = document.createElement("p");
      word.textContent = `Словарная форма: ${currentEntry.word}`;
      box.append(word);
    }
    if (note) {
      const extra = document.createElement("details");
      const title = document.createElement("summary");
      title.textContent = "Значения из словаря";
      extra.append(title, makeSenseList(currentEntry.senses));
      box.append(extra);
    } else {
      box.append(makeSenseList(currentEntry.senses.slice(0, 3)));
      if (currentEntry.senses.length > 3) {
        const extra = document.createElement("details");
        const title = document.createElement("summary");
        title.textContent = "Другие значения";
        extra.append(title, makeSenseList(currentEntry.senses.slice(3)));
        box.append(extra);
      }
    }
  } else if (!note) {
    box.textContent = currentEntry === undefined ? "Ищем в офлайн-словаре…"
      : local || "Для этого слова пока нет перевода. Можно добавить свой.";
  }
}

function cardButtons() {
  const saved = cards.has(current.id);
  $("addWord").hidden = saved;
  $("cardOptions").hidden = !saved;
  $("personalNote").value = progress.get(current.id)?.note || "";
  $("markKnown").textContent = progress.get(current.id)?.known ? "Вернуть в обучение" : "Отметить изученной";
}

function openCard(card, back) {
  current = card;
  currentEntry = undefined;
  backView = back;
  question = studySession?.questions.get(card.id);
  const revision = ++cardRevision;
  const mode = question ? studySession.mode : "flip";
  $("flashcard").dataset.mode = mode;
  $("headword").textContent = question?.text ?? card.stem;
  $("headword").lang = mode === "reverse" ? "ru" : "en";
  $("quizForm").hidden = !question;
  $("quizAnswer").value = "";
  $("quizFeedback").hidden = true;
  $("speak").hidden = mode === "reverse" || mode === "cloze";
  $("pronunciation").textContent = "";
  $("cardSource").textContent = card.book || (card.source === "dictionary" ? "Офлайн-словарь" : "Kindle");
  $("quote").textContent = card.context;
  $("context").hidden = !card.context || mode === "cloze" || mode === "reverse";
  $("context").open = false;
  $("cardOptions").open = false;
  $("answer").hidden = $("ratings").hidden = true;
  $("reveal").hidden = false;
  $("sessionProgress").hidden = !studySession;
  $("position").textContent = studySession ? `Карточек осталось: ${studySession.queue.length + 1}` : "";
  if (studySession) {
    $("sessionProgress").max = studySession.count;
    $("sessionProgress").value = studySession.covered.size;
  }
  show("card");
  if (!studySession && back === "dictionaryView") reveal();
  lookup(card).then(found => {
    if (cardRevision !== revision || view !== "card") return;
    currentEntry = found || null;
    const ipa = found?.senses.find(sense => sense[1])?.[1];
    if (ipa && (!$("speak").hidden || !$("answer").hidden)) $("pronunciation").textContent = `/${ipa}/`;
    if (!$("answer").hidden) renderDefinition();
  }).catch(() => {
    if (cardRevision !== revision || view !== "card") return;
    currentEntry = null;
    if (!$("answer").hidden) renderDefinition();
  });
}

function reveal(checked = null) {
  if (!current) return;
  cardButtons();
  renderDefinition();
  $("answer").hidden = false;
  $("reveal").hidden = true;
  $("quizForm").hidden = true;
  $("speak").hidden = false;
  $("context").hidden = !current.context;
  $("context").open = true;
  if (question) {
    $("headword").textContent = current.stem;
    $("headword").lang = "en";
    if (question.ipa) $("pronunciation").textContent = `/${question.ipa}/`;
    $("quizFeedback").textContent = checked === true ? "Ответ совпал."
      : `Ожидаемый ответ — ${question.expected.slice(0, 4).join(" / ")}.`;
    $("quizFeedback").hidden = false;
    $("quizFeedback").className = checked === true ? "match" : "correction";
  }
  $("ratings").hidden = !studySession;
  if (studySession) {
    const now = Date.now();
    const intervals = study.previews(progress.get(current.id), now);
    for (const button of gradeButtons) button.lastElementChild.textContent = study.interval(intervals[button.dataset.grade], now);
  }
}

async function updateStudy(id, transform) {
  let saved;
  await transaction(["progress"], "readwrite", tx => {
    const store = tx.objectStore("progress");
    const lookup = store.get(id);
    lookup.onsuccess = () => {
      saved = { ...transform(lookup.result || { id, note: "" }), updated: Date.now() };
      store.put(saved);
    };
  });
  progress.set(id, saved);
}

function nextCard() {
  const session = studySession;
  const due = [...session.waiting].find(([id]) => id !== current?.id && study.due(progress.get(id)) <= Date.now());
  const next = due ? due[1] : session.queue.shift();
  if (due) session.waiting.delete(due[0]);
  if (next) { openCard(next, "library"); return; }
  resultCards = [...session.waiting.values()];
  $("sessionTotal").textContent = `Оценок: ${session.ratings} · Не вспомнили: ${session.errors}`;
  $("retryMistakes").hidden = !resultCards.length;
  studySession = null;
  current = null;
  show("sessionDone");
}

async function review(selection) {
  if (!selection.length) return;
  if (submitting) return;
  submitting = true;
  const mode = $("quizMode").value;
  const queue = [], questions = new Map();
  if (mode !== "flip") showNotice("Подбираем карточки для этого формата…");
  try {
    for (const card of selection) {
      if (mode !== "flip") {
        const found = mode === "cloze" ? undefined : await lookup(card);
        const translations = [progress.get(card.id)?.note, ...((found?.senses || []).map(sense => sense[3])),
          meanings.get(card.stem.toLowerCase())].filter(Boolean);
        const item = quiz.prompt(mode, card, translations);
        if (!item) continue;
        item.ipa = found?.senses.find(sense => sense[1])?.[1];
        questions.set(card.id, item);
      }
      queue.push(card);
      if (queue.length === 24) break;
    }
  } finally { submitting = false; }
  if (!queue.length) {
    showNotice(mode === "cloze" ? "В этой очереди нет фраз, где можно скрыть изучаемое слово." : "Для этих карточек пока нужны переводы.");
    return;
  }
  studySession = { queue, questions, mode, count: queue.length, covered: new Set(), waiting: new Map(), ratings: 0, errors: 0 };
  current = null;
  showNotice("");
  nextCard();
}

async function rate(name) {
  if (!current || !studySession || submitting) return;
  const card = current;
  submitting = true;
  for (const button of gradeButtons) button.disabled = true;
  try {
    await updateStudy(card.id, item => study.grade(item, name, Date.now()));
    if (!studySession || current !== card) return;
    studySession.ratings++;
    studySession.covered.add(card.id);
    if (name === "again") {
      studySession.errors++;
      studySession.waiting.set(card.id, card);
    }
    nextCard();
  } catch {
    showNotice("Не удалось сохранить повторение.");
  } finally {
    submitting = false;
    for (const button of gradeButtons) button.disabled = false;
  }
}

function back() {
  if (view === "library") return false;
  if (view === "card") {
    current = null;
    studySession = null;
    show(backView);
  } else {
    show("library");
  }
  return true;
}

window.verbBack = back;
$("modules").onclick = () => { if (bridge) bridge.closeKindle(); else location.href = "/"; };
$("desktopImport").hidden = !desktop;
$("scanQr").hidden = $("importPanel").hidden = !bridge;
$("desktopImport").onclick = async () => {
  try {
    const response = await fetch("/kindle/list");
    if (!response.ok) throw new Error("Откройте Moonpage через приложение Windows, чтобы получить доступ к базе Kindle.");
    await importDeck(await response.json());
  } catch (error) { showNotice(error.message); }
};
$("scanQr").onclick = () => bridge?.scanKindle();
$("kindleUsb").hidden = $("kindleDatabase").hidden = !bridge;
$("kindleUsb").onclick = () => { showNotice("Ищем словарь Kindle по USB…"); bridge.readKindleUsb("database"); };
$("kindleDatabase").onclick = () => bridge.chooseKindleFile("database");
$("libraryTab").onclick = $("finishReview").onclick = () => show("library");
$("dictionaryTab").onclick = $("browseWords").onclick = () => { show("dictionaryView"); renderDictionary(); };
$("importForm").onsubmit = event => { event.preventDefault(); beginImport(); };
$("kindleWords").onclick = event => {
  const row = event.target.closest("[data-word]");
  if (row) openCard(cards.get(row.dataset.word), "library");
};
$("deckStats").onclick = event => {
  const button = event.target.closest("[data-filter]");
  if (!button) return;
  filter = button.dataset.filter === filter ? "all" : button.dataset.filter;
  limit = 60;
  paintLibrary();
};
$("resetFilter").onclick = () => { filter = "all"; limit = 60; paintLibrary(); };
$("findWord").oninput = $("findBook").onchange = () => { limit = 60; paintLibrary(); };
$("moreWords").onclick = () => { limit += 60; paintLibrary(); };
$("review").onclick = () => review(study.pick(cards.values(), progress, Date.now()));
$("practiceErrors").onclick = () => review(study.pick(filtered(), progress, Date.now(), true));
$("practiceNew").onclick = () => review(filtered().filter(card => study.stage(progress.get(card.id)) === "new"));
$("retryMistakes").onclick = () => review(resultCards);
$("backToWords").onclick = back;
$("reveal").onclick = () => reveal();
$("quizForm").onsubmit = event => {
  event.preventDefault();
  if (question) reveal(quiz.check($("quizAnswer").value, question.expected));
};
$("loadDictionary").onclick = () => { if (bridge) bridge.chooseKindleFile("dictionary"); else $("dictionaryFile").click(); };
window.dictionaryReceived = async error => {
  try {
    if (error) throw new Error(error);
    const response = await fetch("incoming-dictionary", { cache: "no-store" });
    if (!response.ok) throw new Error("Словарь не удалось открыть.");
    await importDictionary(await response.blob());
  } catch (failure) { showNotice(failure.message); }
};
$("dictionaryFile").onchange = async () => {
  const file = $("dictionaryFile").files[0];
  $("dictionaryFile").value = "";
  await importDictionary(file);
};
$("onlineDictionary").onclick = () => {
  if (!current) return;
  const word = current.stem.trim().replace(/\s+/g, "-");
  if (bridge) bridge.openDictionary(word);
  else window.open("https://dictionary.cambridge.org/dictionary/english-russian/" + encodeURIComponent(word), "_blank", "noopener,noreferrer");
};
$("speak").onclick = () => {
  if (!current) return;
  if (bridge) { bridge.speak(current.stem, "en-US"); return; }
  const voice = window.speechSynthesis?.getVoices().find(item => item.localService && item.lang.startsWith("en"));
  if (!voice) { showNotice("Офлайн-голос английского недоступен."); return; }
  const speech = new SpeechSynthesisUtterance(current.stem);
  speech.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(speech);
};
$("dictionaryWords").onclick = event => {
  const row = event.target.closest("[data-definition]");
  if (row) openCard(cards.get(row.dataset.definition) || localCard(row.dataset.definition), "dictionaryView");
};
$("dictionarySearch").oninput = () => {
  clearTimeout(searchTimer);
  searchRevision++;
  searchTimer = setTimeout(renderDictionary, 135);
};
$("topic").onchange = () => { $("dictionarySearch").value = ""; renderDictionary(); };
for (const [value, topic] of Object.entries(dictionary.topics)) $("topic").add(new Option(topic.title, value));
$("addTopic").onclick = async () => {
  const topic = dictionary.topics[$("topic").value];
  if (!topic) return;
  try {
    const entries = await Promise.all(topic.words.map(dictionary.exact));
    await addDictionaryWords(entries.filter(Boolean).map(entry => entry.word));
    await renderDictionary();
  } catch {
    showNotice("Не удалось загрузить подборку.");
  }
};
$("addWord").onclick = async () => {
  if (!current) return;
  const id = current.id;
  await addDictionaryWords([id]);
  if (current?.id === id) cardButtons();
};
$("noteForm").onsubmit = async event => {
  event.preventDefault();
  if (!current) return;
  const id = current.id;
  const note = $("personalNote").value.trim();
  try {
    await updateStudy(id, item => ({ ...item, note }));
    if (current?.id === id) renderDefinition();
    showNotice(note ? "Перевод сохранён." : "Свой перевод удалён.");
  } catch {
    showNotice("Не удалось сохранить перевод.");
  }
};
$("markKnown").onclick = async () => {
  if (!current || submitting) return;
  const card = current;
  submitting = true;
  try {
    await updateStudy(card.id, item => study.setKnown(item, !item.known, Date.now()));
    if (current !== card) return;
    if (studySession) { studySession.covered.add(card.id); nextCard(); }
    else cardButtons();
    showNotice(progress.get(card.id).known ? "Карточка отмечена изученной." : "Карточка возвращена в обучение.");
  } catch {
    showNotice("Не удалось изменить статус карточки.");
  } finally {
    submitting = false;
  }
};
$("readCredits").onclick = async () => {
  const target = $("creditsText");
  if (!target.hidden) { target.hidden = true; return; }
  try {
    const files = await Promise.all(["SOURCES.txt", "LICENSE.txt", "FSRS-LICENSE.txt", "ZXING-LICENSE.txt"].map(async file => {
      const response = await fetch(`lexicon/${file}`);
      if (!response.ok) throw new Error();
      return response.text();
    }));
    target.textContent = files.join("\n\n");
    target.hidden = false;
  } catch {
    showNotice("Не удалось открыть сведения о лицензиях.");
  }
};
for (const button of gradeButtons) button.onclick = () => rate(button.dataset.grade);
try {
  $("quizMode").value = localStorage.getItem("moonpage.kindleMode") || "flip";
  if (!$("quizMode").value) $("quizMode").value = "flip";
  $("quizMode").onchange = () => localStorage.setItem("moonpage.kindleMode", $("quizMode").value);
} catch {}
const ready = load();
ready.catch(() => showNotice("Не удалось открыть хранилище карточек на телефоне."));
if (location.hash === "#dictionary") $("dictionaryTab").click();
dictionary.metadata().then(data => {
  $("dictionaryCount").textContent = `${data.count.toLocaleString("ru-RU")} слов и выражений · доступно офлайн`;
}).catch(error => console.warn("Offline lexicon:", error.message));
setInterval(() => { if (view === "library" && !document.hidden) paintLibrary(); }, 30_000);
