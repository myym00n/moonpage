"use strict";

const sentenceTenses = {
  en: ["Present Simple", "Present Continuous", "Past Simple", "Past Continuous",
    "Present Perfect", "Past Perfect", "Future Simple", "Future Continuous"],
  es: ["Presente de indicativo", "Pretérito perfecto simple", "Pretérito imperfecto",
    "Pretérito perfecto compuesto", "Futuro simple", "Condicional simple"],
};
const sentenceDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" });
let sentenceDatabase;
let sentenceDraft;
let journalRevision = 0;
let writingJournalKind = "sentence";
let sentenceCopyInFlight;
let nextSentenceCopyId = 0;
let openingSentence = false;
const relatedCache = new Map();
const relationNames = { synonym: "Синонимы", antonym: "Антонимы" };

function openSentenceDatabase() {
  if (!sentenceDatabase) sentenceDatabase = new Promise((resolve, reject) => {
    const request = indexedDB.open("moonpage-sentences", 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("sentences")) {
        const store = db.createObjectStore("sentences", { keyPath: "id", autoIncrement: true });
        store.createIndex("language", "language");
      }
      if (!db.objectStoreNames.contains("relations")) db.createObjectStore("relations", { keyPath: "cardId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => {
    sentenceDatabase = null;
    throw error;
  });
  return sentenceDatabase;
}

async function sentenceAccess(stores, mode, action) {
  const db = await openSentenceDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const request = action(tx);
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

function sentenceDay(now) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(value => String(value).padStart(2, "0")).join("-");
}

function randomSentenceTense(language, previous) {
  const choices = sentenceTenses[language].filter(tense => tense !== previous);
  return choices[Math.floor(Math.random() * choices.length)];
}

function sentenceForms(card, language) {
  const forms = [card.stem, card.word];
  if (language === "en") {
    const stem = card.stem.toLowerCase();
    const verb = VERB_BANK.find(entry => entry.id === stem);
    if (verb) forms.push(...verb.forms.flat());
  }
  return [...new Set(forms.filter(Boolean))];
}

function sentenceParts(text, words) {
  const patterns = [...new Set(words.map(word => word.normalize("NFC").trim()))].filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’‘]/g, "['’‘]").replace(/\s+/gu, "\\s+"));
  if (!patterns.length) return [{ text, highlight: false }];
  const matches = text.matchAll(new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${patterns.join("|")})(?![\\p{L}\\p{M}\\p{N}])`, "giu"));
  const parts = [];
  let end = 0;
  for (const match of matches) {
    if (match.index > end) parts.push({ text: text.slice(end, match.index), highlight: false });
    parts.push({ text: match[0], highlight: true });
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ text: text.slice(end), highlight: false });
  return parts;
}

function paintSentence(element, text, forms, language) {
  const parts = sentenceParts(text, forms);
  element.lang = language;
  element.replaceChildren(...parts.map(part => {
    if (!part.highlight) return document.createTextNode(part.text);
    const word = document.createElement("mark");
    word.className = "sentence-highlight";
    word.textContent = part.text.toLocaleUpperCase(language);
    return word;
  }));
}

function setSentenceStatus(id, value) {
  const status = $(id);
  status.textContent = value;
  status.hidden = !value;
}

function offerSentencePractice(card, concealed = false) {
  $("composeSentence").hidden = concealed;
  $("sentencePromptWord").lang = languageOf(card.id);
  $("sentencePromptWord").textContent = card.stem.toLocaleUpperCase(languageOf(card.id));
}

async function openSentenceComposer(card) {
  if (openingSentence || $("sentenceComposer").open || $("saveWriting").disabled) return;
  openingSentence = true;
  const language = languageOf(card.id);
  try {
    if (sentenceDraft?.cardId !== card.id) {
      const related = await getRelatedWords(card.id);
      if (current !== card || view !== "card") return;
      sentenceDraft = {
        cardId: card.id, word: card.stem, language, forms: sentenceForms(card, language),
        kind: "sentence", tense: "", text: "", description: "", variant: "", related: related.map(row => ({ ...row })),
      };
    }
    $("sentenceTaskWord").textContent = card.stem.toLocaleUpperCase(language);
    $("sentenceTaskWord").lang = $("sentenceTense").lang = $("sentenceText").lang = $("sentenceVariant").lang = language;
    $("sentenceVariant").value = sentenceDraft.variant;
    $("sentenceFormHelp").open = !!sentenceDraft.variant;
    $("wordRelationsEditor").open = !!sentenceDraft.related.length;
    paintRelatedEditor();
    setSentenceStatus("wordRelationsStatus", "");
    setSentenceStatus("sentenceError", "");
    showWritingKind(sentenceDraft.kind);
    $("sentenceComposer").showModal();
  } catch {
    if (current === card) showNotice("Не удалось открыть журнал предложений.");
  } finally { openingSentence = false; }
}

function paintWritingSwitch(id, kind) {
  for (const button of $(id).querySelectorAll("[data-writing-kind]")) {
    button.setAttribute("aria-pressed", String(button.dataset.writingKind === kind));
  }
}

function showWritingKind(kind) {
  const draft = sentenceDraft;
  draft.kind = kind;
  const description = kind === "description";
  paintWritingSwitch("writingComposerModes", kind);
  $("sentenceTense").hidden = $("rerollSentenceTense").hidden = $("sentenceFormHelp").hidden = description;
  $("sentenceTextLabel").textContent = description ? "Объясни слово своими словами" : "Твоё предложение";
  $("sentenceText").value = description ? draft.description : draft.text;
  if (!description && !draft.tense) draft.tense = randomSentenceTense(draft.language);
  $("sentenceTense").textContent = description ? "" : draft.tense;
  setSentenceStatus("sentenceError", "");
  previewSentence();
}

async function getRelatedWords(cardId) {
  if (!relatedCache.has(cardId)) {
    const saved = await sentenceAccess(["relations"], "readonly", tx => tx.objectStore("relations").get(cardId));
    if (!relatedCache.has(cardId)) relatedCache.set(cardId, saved?.related || []);
  }
  return relatedCache.get(cardId);
}

function relatedRows(draft) {
  const rows = draft.related.map(row => ({ kind: row.kind, word: row.word.trim(), translation: row.translation.trim() }));
  if (rows.some(row => !row.word && row.translation)) throw new Error("Добавь слово рядом с переводом.");
  return rows.filter(row => row.word);
}

function storeRelatedWords(tx, draft, rows) {
  const relationStore = tx.objectStore("relations");
  return rows.length ? relationStore.put({ cardId: draft.cardId, related: rows }) : relationStore.delete(draft.cardId);
}

function relatedLines(rows = []) {
  return Object.entries(relationNames).flatMap(([kind, label]) => {
    const words = rows.filter(row => row.kind === kind).map(row =>
      row.translation ? `${row.word} — ${row.translation}` : row.word);
    return words.length ? [`${label} · ${words.join(", ")}`] : [];
  });
}

function paintRelatedSummary(element, rows) {
  element.replaceChildren(...relatedLines(rows).map(line => {
    const text = document.createElement("p");
    text.textContent = line;
    return text;
  }));
}

async function paintCardRelatedWords(card) {
  try {
    const rows = await getRelatedWords(card.id);
    if (current?.id !== card.id || view !== "card" || $("answer").hidden) return;
    $("cardRelatedWords").hidden = !rows.length;
    paintRelatedSummary($("cardRelatedList"), rows);
  } catch {}
}

function paintRelatedEditor() {
  const draft = sentenceDraft;
  $("wordRelationsRows").replaceChildren(...draft.related.map((row, index) => {
    const wrapper = document.createElement("section");
    const header = document.createElement("div");
    const title = document.createElement("strong");
    const remove = document.createElement("button");
    wrapper.className = "stack related-row";
    header.className = "kindle-tools";
    title.textContent = row.kind === "synonym" ? "Синоним" : "Антоним";
    remove.type = "button";
    remove.className = "button compact";
    remove.textContent = "Убрать";
    remove.setAttribute("aria-label", `Убрать ${title.textContent.toLowerCase()} ${index + 1}`);
    remove.onclick = () => {
      draft.related.splice(index, 1);
      setSentenceStatus("wordRelationsStatus", "");
      paintRelatedEditor();
    };
    header.append(title, remove);
    wrapper.append(header);
    for (const [field, caption, language, max] of [
      ["word", "Слово", draft.language, 150],
      ["translation", "Перевод", "ru", 240],
    ]) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      label.className = "field";
      input.lang = language;
      input.maxLength = max;
      input.value = row[field];
      input.oninput = () => {
        row[field] = input.value;
        setSentenceStatus("wordRelationsStatus", "");
      };
      label.append(caption, input);
      wrapper.append(label);
    }
    return wrapper;
  }));
}

async function saveRelatedWords() {
  if (!sentenceDraft) return;
  const draft = sentenceDraft;
  const button = $("saveWordRelations");
  if (button.disabled) return;
  let rows;
  try { rows = relatedRows(draft); }
  catch (error) { setSentenceStatus("wordRelationsStatus", error.message); return; }
  button.disabled = true;
  try {
    await sentenceAccess(["relations"], "readwrite", tx => storeRelatedWords(tx, draft, rows));
    relatedCache.set(draft.cardId, rows);
    if (current?.id === draft.cardId) paintCardRelatedWords(current);
    if (sentenceDraft === draft) setSentenceStatus("wordRelationsStatus", "Слова сохранены.");
  } catch {
    if (sentenceDraft === draft) setSentenceStatus("wordRelationsStatus", "Не удалось сохранить слова.");
  } finally { button.disabled = false; }
}

function selectedSentenceForms(draft) {
  const manual = draft.variant.split(",").map(value => value.normalize("NFC").trim()).filter(Boolean);
  return manual.length ? manual : draft.forms;
}

function previewSentence() {
  const draft = sentenceDraft;
  if (!draft) return;
  if (draft.kind === "description") {
    draft.description = $("sentenceText").value;
    $("sentencePreview").hidden = true;
    return;
  }
  draft.text = $("sentenceText").value;
  draft.variant = $("sentenceVariant").value;
  const text = draft.text.trim().normalize("NFC");
  $("sentencePreview").hidden = !text;
  paintSentence($("sentencePreview"), text, selectedSentenceForms(draft), draft.language);
}

async function saveSentence(event) {
  event.preventDefault();
  const draft = sentenceDraft;
  const button = $("saveWriting");
  if (!draft || button.disabled || $("saveWordRelations").disabled) return;
  previewSentence();
  const description = draft.kind === "description";
  const text = (description ? draft.description : draft.text).trim().normalize("NFC");
  const forms = description ? [] : selectedSentenceForms(draft);
  const missing = !description && (draft.variant.trim()
    ? forms.some(form => !sentenceParts(text, [form]).some(part => part.highlight))
    : !sentenceParts(text, forms).some(part => part.highlight));
  if (!text || missing) {
    setSentenceStatus("sentenceError", text ? "Добавь слово в предложение или укажи форму, которую использовал."
      : description ? "Напиши своё описание слова." : "Напиши предложение.");
    return;
  }
  let related;
  try { related = relatedRows(draft); }
  catch (error) { setSentenceStatus("sentenceError", error.message); $("wordRelationsEditor").open = true; return; }
  button.disabled = true;
  $("saveWordRelations").disabled = true;
  const now = new Date();
  try {
    const entry = { kind: draft.kind, word: draft.word, language: draft.language, text, forms, related,
      day: sentenceDay(now), createdAt: now.getTime() };
    if (!description) entry.tense = draft.tense;
    await sentenceAccess(["sentences", "relations"], "readwrite", tx => {
      storeRelatedWords(tx, draft, related);
      return tx.objectStore("sentences").add(entry);
    });
    relatedCache.set(draft.cardId, related);
    if (current?.id === draft.cardId) paintCardRelatedWords(current);
    if (description) draft.description = "";
    else { draft.text = ""; draft.variant = ""; draft.tense = ""; }
    $("sentenceComposer").close();
    showNotice(description ? "Описание сохранено в журнал." : "Предложение сохранено в журнал.");
  } catch {
    setSentenceStatus("sentenceError", "Не удалось сохранить запись. Попробуй ещё раз.");
  } finally { button.disabled = $("saveWordRelations").disabled = false; }
}

function formatSentenceDay(day, entries, language, kind) {
  const title = language === "es" ? "Español" : "English";
  const lines = entries.map((entry, index) => {
    if (kind === "description") return [`${index + 1}. ${entry.word.toLocaleUpperCase(language)}`, entry.text,
      ...relatedLines(entry.related)].join("\n");
    const sentence = sentenceParts(entry.text, entry.forms)
      .map(part => part.highlight ? part.text.toLocaleUpperCase(language) : part.text).join("");
    return [`${index + 1}. [${entry.tense}] ${entry.word}`, sentence, ...relatedLines(entry.related)].join("\n");
  });
  return `${day} · ${title}${kind === "description" ? " · Мои описания" : ""}\n\n${lines.join("\n\n")}`;
}

window.sentenceCopyResult = (id, success) => {
  if (sentenceCopyInFlight?.id === id) sentenceCopyInFlight.finish(success);
};

function copySentenceNatively(text) {
  return new Promise(resolve => {
    const id = ++nextSentenceCopyId;
    const timeout = setTimeout(() => finish(false), 1500);
    function finish(success) {
      clearTimeout(timeout);
      if (sentenceCopyInFlight?.id === id) sentenceCopyInFlight = undefined;
      resolve(success);
    }
    sentenceCopyInFlight = { id, finish };
    try { bridge.copySentenceDay(id, text); }
    catch { finish(false); }
  });
}

async function copySentenceDay(day, entries, language, kind, button) {
  if (button.disabled || sentenceCopyInFlight) return;
  button.disabled = true;
  const text = formatSentenceDay(day, entries, language, kind);
  try {
    if (bridge?.copySentenceDay) {
      if (!await copySentenceNatively(text)) throw new Error();
    } else await navigator.clipboard.writeText(text);
    setSentenceStatus("sentencesStatus", `Скопированы ${kind === "description" ? "описания" : "предложения"} за ${day}.`);
    button.textContent = "Скопировано";
    setTimeout(() => { button.textContent = "Скопировать день"; }, 1600);
  } catch {
    $("sentenceCopyText").value = text;
    $("sentenceCopyFallback").showModal();
    $("sentenceCopyText").select();
  } finally { button.disabled = false; }
}

function exportDescriptionDay(day, entries, language) {
  const text = formatSentenceDay(day, entries, language, "description");
  if (bridge?.exportDescriptionDay) { bridge.exportDescriptionDay(day, text); return; }
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `Moonpage-Descriptions-${day}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function sentenceDayPanel(day, entries, language, kind, expanded) {
  const panel = document.createElement("section");
  const heading = document.createElement("div");
  const title = document.createElement("h2");
  const copy = document.createElement("button");
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  const sentences = document.createElement("ol");
  panel.className = "panel stack";
  panel.dataset.sentenceDay = day;
  heading.className = "kindle-tools";
  title.textContent = sentenceDate.format(new Date(day + "T12:00:00"));
  copy.type = "button";
  copy.className = "button primary compact";
  copy.textContent = "Скопировать день";
  copy.onclick = () => copySentenceDay(day, entries, language, kind, copy);
  details.className = "sentence-form-help";
  summary.textContent = `${kind === "description" ? "Описаний" : "Предложений"} · ${entries.length}`;
  sentences.className = "sentence-day-list";
  function showEntries() {
    if (!details.open || sentences.childElementCount) return;
    for (const entry of entries) {
      const row = document.createElement("li");
      const meta = document.createElement("strong");
      const text = document.createElement("p");
      meta.className = "sentence-entry-meta";
      meta.lang = language;
      meta.textContent = entry.tense ? `${entry.word} · ${entry.tense}` : entry.word;
      text.className = "sentence-entry";
      paintSentence(text, entry.text, entry.forms, language);
      row.append(meta, text);
      if (entry.related?.length) {
        const related = document.createElement("div");
        related.className = "related-summary";
        paintRelatedSummary(related, entry.related);
        row.append(related);
      }
      sentences.append(row);
    }
  }
  details.open = expanded;
  details.ontoggle = showEntries;
  details.append(summary, sentences);
  showEntries();
  heading.append(title, copy);
  if (kind === "description") {
    const download = document.createElement("button");
    download.type = "button";
    download.className = "button compact";
    download.textContent = "Скачать TXT";
    download.onclick = () => exportDescriptionDay(day, entries, language);
    heading.append(download);
  }
  panel.append(heading, details);
  return panel;
}

async function renderSentenceJournal() {
  const revision = ++journalRevision;
  const language = profile;
  const kind = writingJournalKind;
  paintWritingSwitch("writingJournalModes", kind);
  $("sentenceDays").replaceChildren();
  setSentenceStatus("sentencesStatus", "");
  try {
    const entries = await sentenceAccess(["sentences"], "readonly", tx => tx.objectStore("sentences").index("language").getAll(language));
    if (revision !== journalRevision || view !== "sentencesView" || language !== profile) return;
    const days = new Map();
    const selected = entries.filter(entry => (entry.kind || "sentence") === kind)
      .sort((a, b) => b.day.localeCompare(a.day) || a.createdAt - b.createdAt);
    for (const entry of selected) {
      if (!days.has(entry.day)) days.set(entry.day, []);
      days.get(entry.day).push(entry);
    }
    $("sentenceDays").replaceChildren(...[...days].map(([day, rows], index) => sentenceDayPanel(day, rows, language, kind, index === 0)));
    if (!days.size) setSentenceStatus("sentencesStatus", kind === "description"
      ? "Описания появятся здесь после записи на карточке слова." : "Предложения появятся здесь после записи на карточке слова.");
  } catch {
    if (revision === journalRevision && view === "sentencesView") {
      setSentenceStatus("sentencesStatus", "Не удалось открыть журнал предложений.");
    }
  }
}

function initSentencePractice() {
  $("sentencesTab").onclick = () => show("sentencesView");
  $("writingJournalModes").onclick = event => {
    const button = event.target.closest("[data-writing-kind]");
    if (!button || button.dataset.writingKind === writingJournalKind) return;
    writingJournalKind = button.dataset.writingKind;
    renderSentenceJournal();
  };
  $("writingComposerModes").onclick = event => {
    const button = event.target.closest("[data-writing-kind]");
    if (!button || !sentenceDraft || $("saveWriting").disabled) return;
    showWritingKind(button.dataset.writingKind);
  };
  $("composeSentence").onclick = () => {
    if (current) openSentenceComposer(current);
  };
  $("rerollSentenceTense").onclick = () => {
    if (!sentenceDraft) return;
    sentenceDraft.tense = randomSentenceTense(sentenceDraft.language, sentenceDraft.tense);
    $("sentenceTense").textContent = sentenceDraft.tense;
  };
  $("sentenceForm").oninput = event => {
    setSentenceStatus("sentenceError", "");
    if (event.target.id === "sentenceText" || event.target.id === "sentenceVariant") previewSentence();
  };
  $("sentenceForm").onsubmit = saveSentence;
  $("addSynonym").onclick = $("addAntonym").onclick = event => {
    if (!sentenceDraft) return;
    const kind = event.currentTarget.id === "addSynonym" ? "synonym" : "antonym";
    sentenceDraft.related.push({ kind, word: "", translation: "" });
    paintRelatedEditor();
    $("wordRelationsRows").lastElementChild.querySelector("input").focus();
    setSentenceStatus("wordRelationsStatus", "");
  };
  $("saveWordRelations").onclick = saveRelatedWords;
}
