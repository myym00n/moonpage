"use strict";

const $ = id => document.getElementById(id);
const bridge = window.VerbAndroid;
const desktop = location.pathname.startsWith("/learn/");
const study = window.KindleStudy;
const dictionaries = window.KindleDictionary;
const quiz = window.KindleQuiz;
const meanings = new Map(VERB_BANK.map(verb => [verb.id, verb.meaning]));
const languageOf = id => id.startsWith("es:") ? "es" : "en";
const bareId = id => languageOf(id) === "es" ? id.slice(3) : id;
const profileId = (word, language = profile) => language === "es" ? `es:${word}` : word;
const verbMeaning = card => languageOf(card.id) === "en" ? meanings.get(card.stem.toLowerCase()) : undefined;
let profile = "en";
try { if (localStorage.getItem("moonpage.kindleLanguage") === "es") profile = "es"; } catch {}
let dictionary = dictionaries.forLanguage(profile);
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("listpad-kindle", 3);
  request.onupgradeneeded = () => {
    for (const store of ["cards", "progress", "custom", "categories"]) {
      if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: "id" });
    }
  };
  request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
  request.onerror = () => reject(request.error);
});
const filters = { all: "Все карточки", new: "Новые", learning: "В работе", learned: "Выученные слова", mistakes: "С ошибками" };
const gradeButtons = [...document.querySelectorAll("[data-grade]")];
const swipe = CardSwipe.bind($("ratings"));
let allCards = [];
let cards = new Map();
let sourceOptions = new Map();
let disabledSources = new Set();
let progress = new Map();
let custom = new Map();
let ownWords = new Map();
let manualRevision = 0;
let manualTimer;
let manualAuto = new Map();
let filter = "all";
let limit = 60;
let view = "library";
let current;
let backView = "library";
let sessionOrigin = "library";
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
  const [all, reviewed, own, categories] = await transaction(["cards", "progress", "custom", "categories"], "readonly", tx =>
    ["cards", "progress", "custom", "categories"].map(name => tx.objectStore(name).getAll()));
  const legacy = all.result.filter(card => {
    if (card.source && card.source !== "kindle") return false;
    const clean = cleanImported(card);
    return ["id", "stem", "word", "book"].some(key => clean[key] !== card[key]);
  });
  if (legacy.length) {
    await migrateCopies(legacy, all.result, reviewed.result);
    return load();
  }
  allCards = all.result;
  cards = new Map(allCards.filter(card => languageOf(card.id) === profile).map(card => [card.id, card]));
  progress = new Map(reviewed.result.map(item => [item.id, item]));
  custom = new Map(own.result.map(item => [item.id, item.senses]));
  ownWords = new Map(own.result.filter(item => item.manual).map(item => [item.id, item]));
  loadCategories(categories.result);
  paintSources();
  paintLibrary();
  paintManualWords();
  if (view === "learnedView") paintLearned();
  if (view === "categoryView") paintCategories();
}

function showNotice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

function show(viewName) {
  view = viewName;
  for (const id of ["library", "learnedView", "dictionaryView", "manualView", "categoryView", "sentencesView", "card", "sessionDone"]) $(id).hidden = id !== viewName;
  document.querySelector(".kindle-shell").classList.toggle("kindle-studying", viewName === "card");
  $("kindleNav").hidden = viewName === "card" || viewName === "sessionDone";
  $("profileControl").hidden = $("kindleNav").hidden;
  $("kindleHeader").hidden = viewName === "card";
  $("learnedTab").setAttribute("aria-current", viewName === "learnedView" ? "page" : "false");
  if (viewName === "learnedView") paintLearned();
  $("libraryTab").setAttribute("aria-current", viewName === "library" ? "page" : "false");
  $("dictionaryTab").setAttribute("aria-current", viewName === "dictionaryView" ? "page" : "false");
  $("manualTab").setAttribute("aria-current", viewName === "manualView" ? "page" : "false");
  $("categoriesTab").setAttribute("aria-current", viewName === "categoryView" ? "page" : "false");
  $("sentencesTab").setAttribute("aria-current", viewName === "sentencesView" ? "page" : "false");
  if (viewName !== "manualView") manualRevision++;
  if (viewName === "library") paintLibrary();
  if (viewName === "categoryView") paintCategories();
  if (viewName === "sentencesView") renderSentenceJournal();
  window.scrollTo(0, 0);
}

function checkedCard(row) {
  const fields = { id: 512, stem: 240, word: 240, context: 1300, book: 360 };
  if (!row || !Object.entries(fields).every(([key, size]) => typeof row[key] === "string" && row[key].length <= size)
      || !row.id || !row.stem || !Number.isSafeInteger(row.saved) || row.saved < 0) {
    throw new Error("Список слов пришёл в неизвестном формате.");
  }
  const books = Array.isArray(row.books) ? row.books.filter(book => typeof book === "string" && book.length <= 360).slice(0, 16) : [];
  const annotation = typeof row.annotation === "string" ? row.annotation.slice(0, 800) : "";
  return { id: row.id, stem: row.stem, word: row.word, context: row.context, book: row.book, saved: row.saved,
    ...(books.length ? { books } : {}), ...(annotation ? { annotation } : {}) };
}

async function checksum(card) {
  const fields = [card.id, card.word, card.stem, card.context, card.book, card.saved];
  if (card.books?.length || card.annotation) fields.push(card.books || [], card.annotation || "");
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function transferManifest() {
  const received = allCards.filter(card => !card.source || card.source === "kindle").sort((a, b) => b.saved - a.saved);
  const known = await Promise.all(received.slice(0, 4000).map(card => card.importHash || checksum(card)));
  return JSON.stringify({ known, languages: ["en", "es"] });
}

const stripCopy = text => text.replace(/(?:\s*\(\d{1,3}\))+\s*$/u, "").trim();
const booksOf = card => [...new Set([card.book, ...(card.books || [])].map(book => stripCopy(book || "")).filter(Boolean))].slice(0, 16);

function cleanImported(card) {
  const stem = stripCopy(card.stem) || card.stem;
  const baseId = stripCopy(bareId(card.id));
  const id = profileId(baseId || stem.normalize("NFKC").toLowerCase(), languageOf(card.id));
  const books = booksOf(card);
  const result = { ...card, id, stem, word: stripCopy(card.word) || stem, book: stripCopy(card.book) || books[0] || "" };
  if (books.length > 1) result.books = books;
  else delete result.books;
  return result;
}

function mergeImported(previous, card) {
  if (!previous) return card;
  const local = previous.source === "manual" || previous.source === "dictionary";
  const [latest, other] = local || card.saved >= previous.saved ? [card, previous] : [previous, card];
  const result = { ...latest, context: latest.context || other.context, book: latest.book || other.book };
  const books = [...new Set([...booksOf(result), ...booksOf(other)])].slice(0, 16);
  if (books.length > 1) result.books = books;
  result.annotation = card.annotation ?? previous.annotation ?? "";
  if (card.importHash) result.importHash = card.importHash;
  if (previous.addedAt || card.addedAt) result.addedAt = Math.min(previous.addedAt || Infinity, card.addedAt || Infinity);
  if (previous.categoryIds || card.categoryIds) result.categoryIds = [...new Set([...(previous.categoryIds || []), ...(card.categoryIds || [])])];
  if (previous.editedAnnotation != null) result.editedAnnotation = previous.editedAnnotation;
  if (previous.editedContext != null) result.editedContext = previous.editedContext;
  return result;
}

async function migrateCopies(legacy, all, reviewed) {
  const existing = new Map(all.map(card => [card.id, card]));
  const results = new Map(reviewed.map(item => [item.id, item]));
  await transaction(["cards", "progress"], "readwrite", tx => {
    const bank = tx.objectStore("cards"), history = tx.objectStore("progress");
    const changed = new Set();
    for (const original of legacy) {
      const card = cleanImported(original);
      if (card.id === original.id) { existing.set(card.id, card); changed.add(card.id); }
    }
    for (const original of legacy) {
      const card = cleanImported(original);
      if (card.id === original.id) continue;
      const merged = mergeImported(existing.get(card.id), card);
      existing.set(card.id, merged);
      changed.add(card.id);
      bank.delete(original.id);
      const old = results.get(original.id);
      if (!old) continue;
      const saved = results.get(card.id);
      const recent = !saved || (old.updated || old.last || 0) > (saved.updated || saved.last || 0) ? old : saved;
      const record = { ...recent, id: card.id, note: recent.note || old.note || saved?.note || "" };
      results.set(card.id, record);
      history.put(record);
      history.delete(original.id);
    }
    for (const id of changed) bank.put(existing.get(id));
  });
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
        if (!previous) { added++; store.put({ ...card, addedAt: Date.now() }); return; }
        if (!fromKindle) return;
        const merged = mergeImported(previous, card);
        if (JSON.stringify(merged) !== JSON.stringify(previous)) {
          updated++;
          store.put(merged);
        }
      };
    }
  }).then(() => ({ added, updated }));
}

async function importDeck(payload) {
  if (payload?.version !== 1 || !Array.isArray(payload.cards) || payload.cards.length > 4000) {
    throw new Error("Список слов пришёл в неизвестном формате.");
  }
  await ready;
  const incoming = new Map();
  for (const raw of payload.cards.map(checkedCard)) {
    const card = cleanImported(raw);
    card.importHash = await checksum(raw);
    incoming.set(card.id, mergeImported(incoming.get(card.id), card));
  }
  if (!incoming.size) { showNotice("Новых слов для импорта нет."); return; }
  const existing = new Map(allCards.map(card => [card.id, card]));
  const selection = await KindleImportPreview.choose([...incoming.values()].map(card => {
    const old = existing.get(card.id);
    return { id: card.id, title: card.stem, context: card.context, meta: booksOf(card).join(" · "),
      note: old?.annotation || card.annotation, selected: !old || card.importHash !== old.importHash };
  }), { heading: "Предпросмотр слов Kindle", unit: "слов", noteLimit: 800 });
  if (!selection) { showNotice("Импорт отменён."); return; }
  const received = selection.map(({ id, annotation }) => ({ ...incoming.get(id), annotation }));
  const { added, updated } = await putCards(received, true);
  await load();
  $("importPanel").open = false;
  $("importLink").value = "";
  const other = received.some(card => languageOf(card.id) !== profile);
  showNotice((added || updated ? `Новых слов: ${added} · Обновлено: ${updated}.` : "Все слова уже в приложении.") +
    (other ? " Слова другого языка доступны в его профиле." : ""));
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

function sourcesOf(card) {
  const books = booksOf(card);
  const sources = books.length ? books.map(book => `book:${book}`) : [card.source || "kindle"];
  if (ownWords.has(card.id) && !sources.includes("manual")) sources.push("manual");
  return sources;
}

function paintSources() {
  const labels = { kindle: "Kindle · без названия книги", dictionary: "Офлайн-словарь", manual: "Свои слова" };
  sourceOptions = new Map();
  for (const card of cards.values()) {
    for (const source of sourcesOf(card)) sourceOptions.set(source, labels[source] || source.slice(5));
  }
  const ordered = [...sourceOptions].sort((a, b) => a[1].localeCompare(b[1], "ru"));
  $("sources").replaceChildren(...ordered.map(([key, title]) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = !disabledSources.has(key);
    checkbox.onchange = () => {
      if (checkbox.checked) disabledSources.delete(key);
      else disabledSources.add(key);
      saveSources();
    };
    label.append(checkbox, title);
    return label;
  }));
}

function saveSources() {
  try { localStorage.setItem(`moonpage.kindleSources.${profile}`, JSON.stringify([...disabledSources])); } catch {}
  limit = 60;
  paintLibrary();
}

function enabledCards() {
  return [...cards.values()].filter(card => sourcesOf(card).some(source => !disabledSources.has(source)));
}

function filtered(pool = cards.values()) {
  const query = $("findWord").value.trim().toLowerCase();
  const from = $("bankDateFrom").value;
  const through = $("bankDateTo").value;
  const selection = $("bankCategory").value;
  return [...pool].filter(card => {
    const item = progress.get(card.id);
    const level = filter === "all" || (filter === "mistakes" ? study.mistake(item) && !item?.known : filter === study.stage(item));
    if (!level || !matchesBankCategory(card, selection)) return false;
    if (from || through) {
      const time = dateAdded(card);
      const day = time && study.localDay(time).split("-").map((part, index) => index ? part.padStart(2, "0") : part).join("-");
      if (!day || (from && day < from) || (through && day > through)) return false;
    }
    return bankSearchText(card).includes(query);
  }).sort(compareBankCards);
}

function wordRow(card, subtitle, kind) {
  const row = document.createElement("button");
  row.className = "word-row kindle-word";
  row.dataset[kind] = card.id;
  const word = document.createElement("strong");
  word.lang = languageOf(card.id);
  word.textContent = card.stem;
  const detail = document.createElement("small");
  detail.textContent = subtitle;
  row.append(word, detail);
  return row;
}

let learnedLimit = 60;
function paintLearned() {
  const query = $("learnedQuery").value.toLowerCase().trim();
  const learned = [...cards.values()].filter(card => progress.get(card.id)?.known);
  const matches = learned.filter(card => bankSearchText(card).includes(query))
    .sort((a, b) => (progress.get(b.id).updated || 0) - (progress.get(a.id).updated || 0));
  $("learnedTotal").textContent = learned.length ? `Найдено: ${matches.length} из ${learned.length}`
    : "Здесь появятся слова, которые вы отметите как выученные.";
  $("learnedWords").replaceChildren(...matches.slice(0, learnedLimit).map(card => bankRow(card, true)));
  $("learnedMore").hidden = matches.length <= learnedLimit;
}

async function restoreLearned(card) {
  if (!card || submitting || !progress.get(card.id)?.known) return;
  submitting = true;
  try {
    await updateStudy(card.id, item => study.setKnown(item, false, Date.now()));
    paintLearned();
    paintLibrary();
    showNotice(`«${card.stem}» снова в обучении.`);
  } catch {
    showNotice("Не удалось вернуть слово в обучение.");
  } finally { submitting = false; }
}

function paintLibrary() {
  const now = Date.now();
  const today = study.localDay(now);
  const counts = { new: 0, learning: 0, learned: 0, mistakes: 0 };
  let reviewed = 0;
  const enabled = enabledCards();
  for (const card of enabled) {
    const item = progress.get(card.id);
    counts[study.stage(item)]++;
    if (study.mistake(item) && !item?.known) counts.mistakes++;
    if (item?.last && study.localDay(item.last) === today) reviewed++;
  }
  for (const [label, count] of Object.entries(counts)) $(`${label}Count`).textContent = count;
  $("learnedProgress").max = enabled.length || 1;
  $("learnedProgress").value = counts.learned;
  const due = study.pick(enabled, progress, now).length;
  $("todayStats").textContent = `Готово: ${due} · Сегодня: ${reviewed}`;
  $("review").disabled = !due;
  const upcoming = enabled.map(card => progress.get(card.id))
    .filter(item => !item?.known && study.due(item) > now).map(study.due);
  $("nextReview").hidden = !!due || !upcoming.length;
  if (!due && upcoming.length) {
    const next = new Date(Math.min(...upcoming));
    $("nextReview").textContent = "Повторение " + next.toLocaleString("ru-RU", {
      day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    });
  }
  const sources = [...sourceOptions.keys()].filter(key => !disabledSources.has(key)).length;
  $("sourceCount").textContent = `${sources} из ${sourceOptions.size}`;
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
  $("kindleWords").replaceChildren(...visible.slice(0, limit).map(card => bankRow(card)));
}

function localCard(word, language = profile) {
  return { id: profileId(word, language), stem: word, word, context: "", book: "", saved: 0, source: "dictionary" };
}

const manualFields = ["manualMeaning", "manualIpa", "manualGloss"];

function paintManualWords() {
  const rows = [...ownWords].filter(([id]) => languageOf(id) === profile)
    .sort(([a], [b]) => bareId(a).localeCompare(bareId(b), profile));
  $("manualWords").replaceChildren(...rows.map(([id, entry]) =>
    wordRow(cards.get(id) || localCard(bareId(id)), entry.manualSense?.[3] || "", "manualWord")));
}

function editManualWord(entry) {
  clearTimeout(manualTimer);
  manualRevision++;
  manualAuto = new Map();
  $("manualForm").reset();
  $("manualStatus").textContent = "";
  if (!entry) return;
  $("manualWord").value = bareId(entry.id);
  const [, ipa, gloss, meaning] = entry.manualSense;
  $("manualMeaning").value = meaning;
  $("manualIpa").value = ipa;
  $("manualGloss").value = gloss;
  $("manualExample").value = entry.manualExample || "";
}

async function suggestManualWord(explicit = false) {
  const revision = ++manualRevision;
  const language = profile;
  const word = dictionary.normalize($("manualWord").value);
  if (!word) return;
  try {
    const entry = await lookup(localCard(word, language));
    if (revision !== manualRevision || view !== "manualView" || language !== profile) return;
    if (!entry?.senses.length) {
      $("manualStatus").textContent = "В словаре этого слова нет. Можно вписать свой перевод.";
      return;
    }
    const [part, ipa, gloss, meaning] = entry.senses[0];
    const details = [dictionaries.parts[part] || part, gloss].filter(Boolean).join(" · ");
    const values = [meaning, ipa, details];
    let updated = false;
    manualFields.forEach((id, index) => {
      const field = $(id);
      if (field.value.trim() && field.value !== manualAuto.get(id)) return;
      const value = values[index].slice(0, field.maxLength);
      if (value) updated = true;
      field.value = value;
      manualAuto.set(id, value);
    });
    $("manualStatus").textContent = updated ? "Данные из словаря можно отредактировать."
      : explicit ? "Слово найдено. Ваши заполненные поля сохранены." : "";
  } catch {
    if (revision === manualRevision) $("manualStatus").textContent = "Словарь не открылся. Перевод можно вписать вручную.";
  }
}

async function saveManualWord() {
  clearTimeout(manualTimer);
  const revision = ++manualRevision;
  const language = profile;
  const word = dictionary.normalize($("manualWord").value);
  const meaning = $("manualMeaning").value.trim();
  if (!/^\p{L}[\p{L}\p{M}\p{N}\p{P} ]{0,99}$/u.test(word) || !meaning) {
    $("manualStatus").textContent = "Введите слово и его перевод.";
    return;
  }
  const candidate = localCard(word, language);
  const ipa = $("manualIpa").value.trim().replace(/^\/|\/$/g, "");
  const sense = ["", ipa, $("manualGloss").value.trim(), meaning];
  const example = $("manualExample").value.trim();
  $("manualSave").disabled = true;
  try {
    await transaction(["cards", "custom"], "readwrite", tx => {
      const customStore = tx.objectStore("custom");
      const savedEntry = customStore.get(candidate.id);
      savedEntry.onsuccess = () => {
        const previous = savedEntry.result;
        const other = (previous?.senses || []).filter(item =>
          item[3] !== meaning && item[3] !== previous?.manualSense?.[3]);
        customStore.put({ id: candidate.id, manual: true, manualSense: sense, manualExample: example, senses: [sense, ...other] });
      };
      const cardStore = tx.objectStore("cards");
      const savedCard = cardStore.get(candidate.id);
      savedCard.onsuccess = () => {
        const previous = savedCard.result;
        if (!previous || previous.source === "manual" || previous.source === "dictionary") {
          cardStore.put({ ...candidate, ...previous, source: "manual", context: example,
            ...(previous ? {} : { addedAt: Date.now() }) });
        }
      };
    });
    await load();
    if (revision === manualRevision) {
      editManualWord();
      $("manualStatus").textContent = "Слово сохранено. Оно уже в карточках.";
    }
  } catch {
    if (revision === manualRevision) $("manualStatus").textContent = "Слово не сохранилось. Попробуйте ещё раз.";
  } finally { $("manualSave").disabled = false; }
}

async function lookup(card) {
  const language = languageOf(card.id);
  const lexicon = dictionaries.forLanguage(language);
  const key = lexicon.normalize(card.stem);
  const own = custom.get(profileId(key, language));
  const builtIn = await lexicon.lookup(card.stem, card.word, language === "en" ? VERB_BANK : []).catch(() => undefined);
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
      const own = [...custom].filter(([id]) => languageOf(id) === profile && bareId(id).startsWith(start)).slice(0, 30)
        .map(([id, senses]) => ({ word: bareId(id), senses }));
      const matches = new Set(own.map(entry => entry.word));
      results = [...own, ...results.filter(entry => !matches.has(entry.word))].slice(0, 30);
    }
    if (revision !== searchRevision) return;
    $("dictionaryStatus").textContent = results.length ? ""
      : query ? "Слово не найдено. Попробуйте начальную форму." : "Найдите слово или выберите подборку.";
    $("dictionaryWords").replaceChildren(...results.map(entry => {
      const row = wordRow(localCard(entry.word), entry.senses[0][3], "definition");
      if (cards.has(profileId(entry.word))) {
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

async function addDictionaryWords(words, language = profile) {
  try {
    const { added } = await putCards(words.map(word => localCard(word, language)), false);
    await load();
    showNotice(added ? `Добавлено карточек: ${added}.` : "Эти слова уже в карточках.");
  } catch {
    showNotice("Не удалось добавить карточки.");
  }
}

async function importDictionary(file) {
  if (!file) return;
  const language = profile;
  try {
    if (file.size > 4_000_000) throw new Error("Словарь должен занимать до 4 МБ.");
    const entries = quiz.parseDictionary(await file.text(), language);
    await transaction(["custom"], "readwrite", tx => {
      const store = tx.objectStore("custom");
      for (const entry of entries) {
        const id = profileId(entry.id, language);
        const request = store.get(id);
        request.onsuccess = () => {
          const previous = request.result?.senses || [];
          const added = new Set(entry.senses.map(sense => sense[3]));
          const item = request.result;
          const primary = item?.manualSense ? [item.manualSense] : [];
          const combined = [...primary, ...entry.senses, ...previous.filter(sense => !added.has(sense[3]))];
          const unique = new Map();
          for (const sense of combined) if (!unique.has(sense[3])) unique.set(sense[3], sense);
          store.put({ ...item, id, senses: [...unique.values()] });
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
  const local = verbMeaning(current);
  const note = progress.get(current.id)?.note;
  const box = $("definition");
  $("cardBackMeaning").textContent = note || currentEntry?.senses[0]?.[3] || local ||
    (currentEntry === undefined ? "Ищем перевод…" : "Нет перевода");
  box.replaceChildren();
  if (note) {
    const heading = document.createElement("strong");
    heading.textContent = "Свой перевод";
    const body = document.createElement("p");
    body.textContent = note;
    box.append(heading, body);
  }
  if (currentEntry?.senses.length) {
    if (currentEntry.word !== dictionaries.forLanguage(languageOf(current.id)).normalize(current.stem)) {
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
  $("markKnown").hidden = !saved;
  $("markKnown").textContent = progress.get(current.id)?.known ? "Вернуть в обучение" : "Я уже выучил это слово";
}

function openCard(card, back) {
  current = card;
  currentEntry = undefined;
  backView = back;
  question = studySession?.questions.get(card.id);
  const revision = ++cardRevision;
  const mode = question ? studySession.mode : "flip";
  const language = languageOf(card.id);
  const context = cardContext(card);
  paintCardCategories(card);
  $("flashcard").dataset.mode = mode;
  offerSentencePractice(card, mode === "reverse" || mode === "cloze");
  $("cardRelatedWords").hidden = true;
  $("cardRelatedWords").open = false;
  const turn = $("kindleTurn");
  turn.classList.add("reset-turn");
  turn.classList.remove("is-flipped");
  $("kindleFront").setAttribute("aria-hidden", "false");
  $("kindleBack").setAttribute("aria-hidden", "true");
  $("headword").textContent = question?.text ?? card.stem;
  $("headword").lang = mode === "reverse" ? "ru" : language;
  $("cardBackWord").textContent = card.stem;
  $("cardBackWord").lang = language;
  $("quizAnswer").lang = mode === "input" ? "ru" : language;
  $("quote").lang = $("pronunciation").lang = language;
  $("onlineDictionary").textContent = language === "es" ? "Открыть в WikDict" : "Открыть в Cambridge Dictionary";
  $("quizForm").hidden = !question;
  $("quizAnswer").value = "";
  $("quizFeedback").hidden = true;
  $("speak").hidden = mode === "reverse" || mode === "cloze";
  $("pronunciation").textContent = "";
  $("cardSource").textContent = "";
  $("quote").textContent = context;
  $("context").hidden = !context || mode !== "flip";
  $("context").open = mode === "flip";
  $("markKnown").hidden = true;
  $("englishLinks").hidden = language !== "en";
  $("cardOptions").open = false;
  $("answer").hidden = true;
  delete $("flashcard").dataset.revealed;
  $("cardInfo").tabIndex = -1;
  $("cardInfo").scrollTop = 0;
  swipe.enable(false);
  $("flipCard").hidden = !!question;
  $("reveal").hidden = !question;
  $("sessionProgress").hidden = !studySession;
  $("position").textContent = studySession ? `Карточек осталось: ${studySession.queue.length + 1}` : "";
  if (studySession) {
    $("sessionProgress").max = studySession.count;
    $("sessionProgress").value = studySession.covered.size;
  }
  show("card");
  turn.getBoundingClientRect();
  turn.classList.remove("reset-turn");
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
  if (!current || !$("answer").hidden) return;
  cardButtons();
  renderDefinition();
  $("answer").hidden = false;
  offerSentencePractice(current);
  paintCardRelatedWords(current);
  $("flashcard").dataset.revealed = "";
  $("cardSource").textContent = current.book || (current.source === "dictionary" ? "Офлайн-словарь" : current.source === "manual" ? "Своё слово" : "Kindle");
  const annotation = cardAnnotation(current);
  $("cardAnnotation").textContent = annotation ? `Моя пометка · ${annotation}` : "";
  $("cardAnnotation").hidden = !annotation;
  $("cardInfo").tabIndex = 0;
  $("kindleFront").setAttribute("aria-hidden", "true");
  $("kindleBack").setAttribute("aria-hidden", "false");
  $("kindleTurn").classList.add("is-flipped");
  $("flipCard").hidden = true;
  $("reveal").hidden = true;
  $("quizForm").hidden = true;
  $("speak").hidden = false;
  $("context").hidden = !$("quote").textContent;
  $("context").open = true;
  if (question) {
    $("headword").textContent = current.stem;
    $("headword").lang = languageOf(current.id);
    if (question.ipa) $("pronunciation").textContent = `/${question.ipa}/`;
    $("quizFeedback").textContent = checked === true ? "Ответ совпал."
      : `Ожидаемый ответ — ${question.expected.slice(0, 4).join(" / ")}.`;
    $("quizFeedback").hidden = false;
    $("quizFeedback").className = checked === true ? "match" : "correction";
  }
  swipe.enable(!!studySession);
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
  const due = [...session.waiting].sort(([a], [b]) => study.due(progress.get(a)) - study.due(progress.get(b))).find(([id]) => id !== current?.id && study.due(progress.get(id)) <= Date.now());
  const next = due ? due[1] : session.queue.shift();
  if (due) session.waiting.delete(due[0]);
  if (next) { openCard(cards.get(next.id) || next, sessionOrigin); return; }
  resultCards = [...session.waiting.values()].filter(card => study.mistake(progress.get(card.id)));
  $("sessionTotal").textContent = `Оценок: ${session.ratings} · Не вспомнили: ${session.errors}`;
  $("finishReview").textContent = sessionOrigin === "categoryView" ? "К категории" : "К карточкам";
  $("retryMistakes").hidden = !resultCards.length;
  studySession = null;
  current = null;
  show("sessionDone");
}

async function review(selection, origin = "library") {
  selection = selection.filter(card => !progress.get(card.id)?.known);
  if (!selection.length) return;
  if (submitting) return;
  submitting = true;
  const language = profile;
  const mode = $("quizMode").value;
  const queue = [], questions = new Map();
  if (mode !== "flip") showNotice("Подбираем карточки для этого формата…");
  try {
    for (const card of selection) {
      if (mode !== "flip") {
        const found = mode === "cloze" ? undefined : await lookup(card);
        const translations = [progress.get(card.id)?.note, ...((found?.senses || []).map(sense => sense[3])),
          verbMeaning(card)].filter(Boolean);
        const context = cardContext(card);
        const item = quiz.prompt(mode, { ...card, context }, translations);
        if (!item) continue;
        item.ipa = found?.senses.find(sense => sense[1])?.[1];
        questions.set(card.id, item);
      }
      queue.push(card);
      if (queue.length === 24) break;
    }
  } finally { submitting = false; }
  if (language !== profile) return;
  if (!queue.length) {
    showNotice(mode === "cloze" ? "В этой очереди нет фраз, где можно скрыть изучаемое слово." : "Для этих карточек пока нужны переводы.");
    return;
  }
  studySession = { queue, questions, mode, count: queue.length, covered: new Set(), waiting: new Map(), ratings: 0, errors: 0 };
  sessionOrigin = origin;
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
    }
    const remaining = study.due(progress.get(card.id)) - Date.now();
    if (remaining <= 10 * 60_000) studySession.waiting.set(card.id, card);
    nextCard();
  } catch {
    showNotice("Не удалось сохранить повторение.");
  } finally {
    submitting = false;
    for (const button of gradeButtons) button.disabled = false;
  }
}

function back() {
  const dialog = document.querySelector("dialog[open]");
  if (dialog) { dialog.close(); return true; }
  if (view === "library") return false;
  if (view === "card") {
    current = null;
    studySession = null;
    show(backView);
  } else show(view === "sessionDone" ? sessionOrigin : "library");
  return true;
}

window.verbBack = back;
$("modules").onclick = () => { if (bridge) bridge.closeKindle(); else location.href = window.moonpageBrowser ? "#home" : "/"; };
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
$("learnedTab").onclick = () => show("learnedView");
$("learnedQuery").oninput = () => { learnedLimit = 60; paintLearned(); };
$("learnedMore").onclick = () => { learnedLimit += 60; paintLearned(); };
$("learnedWords").onclick = event => {
  const row = event.target.closest("[data-word]");
  if (row) openCard(cards.get(row.dataset.word), "learnedView");
};
$("libraryTab").onclick = () => show("library");
$("finishReview").onclick = () => show(sessionOrigin);
$("dictionaryTab").onclick = $("browseWords").onclick = () => { show("dictionaryView"); renderDictionary(); };
$("manualTab").onclick = () => show("manualView");
$("manualWord").oninput = () => {
  clearTimeout(manualTimer);
  manualRevision++;
  for (const [id, value] of manualAuto) {
    if ($(id).value === value) $(id).value = "";
  }
  manualAuto.clear();
  $("manualStatus").textContent = "";
  manualTimer = setTimeout(suggestManualWord, 280);
};
$("manualLookup").onclick = () => {
  clearTimeout(manualTimer);
  suggestManualWord(true);
};
$("manualForm").onsubmit = event => {
  event.preventDefault();
  saveManualWord();
};
$("manualWords").onclick = event => {
  const row = event.target.closest("[data-manual-word]");
  const entry = ownWords.get(row?.dataset.manualWord);
  if (!entry?.manualSense) return;
  editManualWord(entry);
  $("manualWord").focus();
};
$("importForm").onsubmit = event => { event.preventDefault(); beginImport(); };
$("kindleWords").onclick = event => {
  const row = event.target.closest("[data-word]");
  if (row) openCard(cards.get(row.dataset.word), "library");
};
$("deckStats").onclick = event => {
  const button = event.target.closest("[data-filter]");
  if (!button) return;
  if (button.dataset.filter === "learned") { show("learnedView"); return; }
  filter = button.dataset.filter === filter ? "all" : button.dataset.filter;
  limit = 60;
  paintLibrary();
};
$("resetFilter").onclick = () => { filter = "all"; limit = 60; paintLibrary(); };
$("findWord").oninput = () => { limit = 60; paintLibrary(); };
$("allSources").onclick = $("noSources").onclick = event => {
  disabledSources = event.currentTarget.id === "allSources" ? new Set() : new Set(sourceOptions.keys());
  paintSources();
  saveSources();
};
$("moreWords").onclick = () => { limit += 60; paintLibrary(); };
$("review").onclick = () => review(study.pick(enabledCards(), progress, Date.now()));
$("practiceErrors").onclick = () => review(study.pick(filtered(enabledCards()), progress, Date.now(), true));
$("practiceNew").onclick = () => review(filtered(enabledCards()).filter(card => study.stage(progress.get(card.id)) === "new"));
$("retryMistakes").onclick = () => review(resultCards, sessionOrigin);
$("backToWords").onclick = back;
$("reveal").onclick = () => reveal();
$("flipCard").onclick = () => {
  const keyboard = document.activeElement === $("flipCard");
  reveal();
  if (keyboard) (studySession ? gradeButtons[0] : $("cardInfo")).focus({ preventScroll: true });
};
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
function openEnglishSource(source) {
  if (!current || languageOf(current.id) !== "en") return;
  const word = (currentEntry?.word || current.stem).trim().replace(/\s+/g, "-");
  if (bridge) return bridge.openEnglishSource(source, word);
  const links = {
    learner: "https://dictionary.cambridge.org/dictionary/learner-english/" + encodeURIComponent(word),
    longman: "https://www.ldoceonline.com/dictionary/" + encodeURIComponent(word),
    study: "https://www.pearson.com/languages/educators/connected-english-learning-program/longman-english-dictionaries.html"
  };
  window.open(links[source], "_blank", "noopener,noreferrer");
}
$("learnerLookup").onclick = () => openEnglishSource("learner");
$("longmanLookup").onclick = () => openEnglishSource("longman");
$("longmanStudy").onclick = () => openEnglishSource("study");
$("onlineDictionary").onclick = () => {
  if (!current) return;
  const spanish = languageOf(current.id) === "es";
  const word = (currentEntry?.word || current.stem).trim();
  if (spanish && bridge) bridge.openSpanishDictionary(word);
  else if (spanish) window.open("https://www.wikdict.com/es-ru/" + encodeURIComponent(word), "_blank", "noopener,noreferrer");
  else if (bridge) bridge.openDictionary(word.replace(/\s+/g, "-"));
  else window.open("https://dictionary.cambridge.org/dictionary/english-russian/" + encodeURIComponent(word.replace(/\s+/g, "-")), "_blank", "noopener,noreferrer");
};
$("speak").onclick = () => {
  if (!current) return;
  const language = languageOf(current.id);
  if (bridge) { bridge.speak(current.stem, language === "es" ? "es-ES" : "en-US"); return; }
  const voice = window.speechSynthesis?.getVoices().find(item => item.localService && item.lang.toLowerCase().split(/[-_]/)[0] === language);
  if (!voice) { showNotice("Для этого языка нет установленного офлайн-голоса."); return; }
  const speech = new SpeechSynthesisUtterance(current.stem);
  speech.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(speech);
};
$("dictionaryWords").onclick = event => {
  const row = event.target.closest("[data-definition]");
  if (row && languageOf(row.dataset.definition) === profile) {
    openCard(cards.get(row.dataset.definition) || localCard(bareId(row.dataset.definition)), "dictionaryView");
  }
};
$("dictionarySearch").oninput = () => {
  clearTimeout(searchTimer);
  searchRevision++;
  searchTimer = setTimeout(renderDictionary, 135);
};
$("topic").onchange = () => { $("dictionarySearch").value = ""; renderDictionary(); };
$("addTopic").onclick = async () => {
  const language = profile;
  const lexicon = dictionary;
  const topic = dictionary.topics[$("topic").value];
  if (!topic) return;
  try {
    const entries = await Promise.all(topic.words.map(lexicon.exact));
    if (language !== profile) return;
    await addDictionaryWords(entries.filter(Boolean).map(entry => entry.word), language);
    if (language === profile) await renderDictionary();
  } catch {
    showNotice("Не удалось загрузить подборку.");
  }
};
$("addWord").onclick = async () => {
  if (!current) return;
  const id = current.id;
  await addDictionaryWords([current.stem], languageOf(id));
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
$("markKnown").onclick = () => {
  if (!current || submitting) return;
  const known = progress.get(current.id)?.known;
  $("knownTitle").textContent = known ? `Вернуть «${current.stem}» в обучение?` : `Выучили «${current.stem}»?`;
  $("knownExplanation").textContent = known
    ? "Слово снова появится в очереди повторений."
    : "Слово уйдёт из тренировок. Вернуть его можно из списка «Выученные слова».";
  $("knownDialog").showModal();
};
$("confirmKnown").onclick = async () => {
  $("knownDialog").close();
  if (!current || submitting) return;
  const card = current;
  submitting = true;
  try {
    await updateStudy(card.id, item => study.setKnown(item, !item.known, Date.now()));
    if (current !== card) return;
    if (studySession) {
      studySession.waiting.delete(card.id);
      studySession.covered.add(card.id);
      nextCard();
    } else cardButtons();
    showNotice(progress.get(card.id).known ? "Слово перенесено в «Выученные слова»." : "Карточка возвращена в обучение.");
  } catch {
    showNotice("Не удалось изменить статус карточки.");
  } finally {
    submitting = false;
  }
};
let deleteTarget;
function confirmCardRemoval(card) {
  if (!card || submitting || $("removeWordDialog").open) return;
  deleteTarget = card.id;
  $("removeWordText").textContent = `«${card.stem}» исчезнет из списка и занятий.`;
  $("removeWordDialog").showModal();
}
$("removeWord").onclick = () => confirmCardRemoval(current);
$("cancelRemoveWord").onclick = () => $("removeWordDialog").close();
$("confirmRemoveWord").onclick = async () => {
  $("removeWordDialog").close();
  const id = deleteTarget;
  if (!id || submitting) return;
  submitting = true;
  try {
    await transaction(["cards", "progress"], "readwrite", tx => {
      tx.objectStore("cards").delete(id);
      tx.objectStore("progress").delete(id);
    });
    await load();
    if (studySession && current?.id === id) {
      studySession.queue = studySession.queue.filter(card => card.id !== id);
      studySession.waiting.delete(id);
      nextCard();
    }
    else if (view === "card" && current?.id === id) back();
    showNotice("Карточка удалена.");
  } catch { showNotice("Не удалось удалить карточку."); }
  finally { submitting = false; }
};
$("readCredits").onclick = async () => {
  const target = $("creditsText");
  if (!target.hidden) { target.hidden = true; return; }
  try {
    const files = await Promise.all(["SOURCES.txt", "LICENSE.txt", "WIKDICT-LICENSE.txt", "FSRS-LICENSE.txt", "ZXING-LICENSE.txt"].map(async file => {
      const response = await (window.readLexicon ? window.readLexicon(file) : fetch(`lexicon/${file}`));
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
const modeKey = () => profile === "es" ? "moonpage.kindleMode.es" : "moonpage.kindleMode";
function profileControls() {
  const language = profile;
  const spanish = language === "es";
  disabledSources = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(`moonpage.kindleSources.${profile}`) || "[]");
    if (Array.isArray(saved)) disabledSources = new Set(saved);
  } catch {}
  $("languageProfile").value = language;
  $("dictionaryTitle").textContent = spanish ? "Испанско-русский словарь" : "Англо-русский словарь";
  $("dictionarySearch").placeholder = `Слово или выражение по-${spanish ? "испански" : "английски"}`;
  $("dictionarySearch").lang = $("findWord").lang = language;
  $("manualWord").lang = $("manualExample").lang = language;
  $("manualLanguage").textContent = spanish
    ? "Испанские слова и выражения с переводом на русский."
    : "Английские слова и выражения с переводом на русский.";
  $("topic").replaceChildren(new Option("Выбрать тему", ""),
    ...Object.entries(dictionary.topics).map(([id, topic]) => new Option(topic.title, id)));
  $("quizMode").options[1].textContent = `Написать перевод · ${language.toUpperCase()} → RU`;
  $("quizMode").options[2].textContent = `Вспомнить слово · RU → ${language.toUpperCase()}`;
  $("quizMode").value = "flip";
  try { $("quizMode").value = localStorage.getItem(modeKey()) || "flip"; } catch {}
  if (!$("quizMode").value) $("quizMode").value = "flip";
  $("categoryQuizMode").replaceChildren(...[...$("quizMode").options].map(option => new Option(option.textContent, option.value)));
  $("categoryQuizMode").value = $("quizMode").value;
  $("dictionaryCount").textContent = "";
  dictionary.metadata().then(data => {
    if (language === profile) $("dictionaryCount").textContent = `${data.count.toLocaleString("ru-RU")} слов и выражений · доступно офлайн`;
  }).catch(() => {
    if (language === profile) $("dictionaryCount").textContent = "Встроенные данные недоступны.";
  });
}
$("quizMode").onchange = () => {
  $("categoryQuizMode").value = $("quizMode").value;
  try { localStorage.setItem(modeKey(), $("quizMode").value); } catch {}
};
$("languageProfile").onchange = async () => {
  const language = $("languageProfile").value;
  if (language === profile) return;
  profile = language === "es" ? "es" : "en";
  dictionary = dictionaries.forLanguage(profile);
  try { localStorage.setItem("moonpage.kindleLanguage", profile); } catch {}
  searchRevision++;
  clearTimeout(searchTimer);
  filter = "all";
  limit = 60;
  $("findWord").value = $("dictionarySearch").value = "";
  $("learnedQuery").value = "";
  resetCategoryView();
  $("dictionaryWords").replaceChildren();
  editManualWord();
  showNotice("");
  profileControls();
  if (view === "sentencesView") renderSentenceJournal();
  try {
    await load();
    if (view === "dictionaryView") await renderDictionary();
  } catch { showNotice("Не удалось открыть выбранный профиль."); }
};
initCategories();
initSentencePractice();
profileControls();
const ready = load();
ready.catch(() => showNotice("Не удалось открыть хранилище карточек на телефоне."));
if (location.hash === "#dictionary") $("dictionaryTab").click();
setInterval(() => { if (view === "library" && !document.hidden) paintLibrary(); }, 30_000);
