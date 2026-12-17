"use strict";

let personalCategories = new Map();
let categoriesById = new Map();
let selectedCategory = "";
let memberLimit = 45;
let menuWordId;
let assignWordId;
let editingWordId;
let suggestionDraft;
let suggestionRevision = 0;
const dateLabel = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", year: "numeric" });

function categoryName(value) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ");
}

function loadCategories(records) {
  personalCategories = new Map(records.filter(item => item.language === profile).map(item => [item.id, item]));
  categoriesById = new Map(personalCategories);
  for (const card of cards.values()) {
    for (const book of booksOf(card)) categoriesById.set(`book:${book}`, { id: `book:${book}`, name: book, book: true });
  }
  const previous = $("bankCategory").value;
  const makeOptions = book => [...categoriesById.values()].filter(item => !!item.book === book)
    .sort((a, b) => a.name.localeCompare(b.name, "ru"))
    .map(item => new Option(book ? `Книга · ${item.name}` : item.name, item.id));
  $("bankCategory").replaceChildren(new Option("Все категории", ""), new Option("Есть категория", "has"),
    new Option("Без категории", "none"), new Option("Без своих категорий", "no-custom"),
    ...makeOptions(false), ...makeOptions(true));
  if ([...$("bankCategory").options].some(option => option.value === previous)) $("bankCategory").value = previous;
}

function categoryIdsOf(card) {
  return [...(card.categoryIds || []).filter(id => personalCategories.has(id)), ...booksOf(card).map(book => `book:${book}`)];
}

function matchesBankCategory(card, selected) {
  const ids = categoryIdsOf(card);
  if (!selected) return true;
  if (selected === "has") return ids.length > 0;
  if (selected === "none") return ids.length === 0;
  if (selected === "no-custom") return !ids.some(id => personalCategories.has(id));
  return ids.includes(selected);
}

function cardContext(card) {
  return card.editedContext ?? (card.context || ownWords.get(card.id)?.manualExample || "");
}

function cardAnnotation(card) {
  return card.editedAnnotation ?? card.annotation ?? "";
}

function dateAdded(card) {
  if (Number.isFinite(card.addedAt) && card.addedAt > 0) return card.addedAt;
  if (!Number.isFinite(card.saved)) return 0;
  const time = card.saved < 10_000_000_000 ? card.saved * 1000 : card.saved;
  return time >= Date.UTC(2000, 0) && time < Date.UTC(2100, 0) ? time : 0;
}

function compareBankCards(a, b) {
  const mode = $("bankSort").value;
  const alphabetical = a.stem.localeCompare(b.stem, profile);
  if (mode === "abc") return alphabetical;
  const first = dateAdded(a), second = dateAdded(b);
  if (first === second) return alphabetical;
  if (!first || !second) return first ? -1 : 1;
  return mode === "oldest" ? first - second : second - first;
}

function bankSearchText(card) {
  const categories = categoryIdsOf(card).map(id => categoriesById.get(id)?.name || "").join(" ");
  return [card.stem, card.word, cardContext(card), cardAnnotation(card), progress.get(card.id)?.note, categories]
    .join(" ").toLowerCase();
}

function paintCardCategories(card) {
  const button = $("cardCategories");
  button.hidden = !cards.has(card.id);
  const names = categoryIdsOf(card).map(id => categoriesById.get(id)?.name).filter(Boolean);
  button.textContent = names.length ? names.join(" · ") : "Без категории · добавить";
  button.setAttribute("aria-label", names.length ? `Категории: ${names.join(", ")}. Изменить` : "Без категории. Добавить категорию");
}

function bankRow(card, learned = false) {
  const frame = document.createElement("div");
  const front = document.createElement("div");
  const hint = document.createElement("span");
  const menu = document.createElement("button");
  const source = card.source === "manual" ? "Своё слово" : card.source === "dictionary" ? "Офлайн-словарь" : "";
  const row = wordRow(card, cardAnnotation(card) || progress.get(card.id)?.note || card.book || source, "word");
  const meta = document.createElement("small");
  const categories = categoryIdsOf(card).map(id => categoriesById.get(id)?.name).filter(Boolean);
  const added = dateAdded(card);
  meta.className = "bank-row-meta";
  meta.textContent = [categories.join(" · ") || "Без категории", added && dateLabel.format(added)].filter(Boolean).join("  /  ");
  row.append(meta);
  frame.className = "bank-row";
  front.className = "bank-row-front";
  hint.className = "bank-swipe-action";
  hint.textContent = "Удалить";
  hint.setAttribute("aria-hidden", "true");
  menu.type = "button";
  menu.className = "button bank-word-menu";
  menu.textContent = "⋯";
  menu.setAttribute("aria-label", `Действия для «${card.stem}»`);
  menu.onclick = () => {
    menuWordId = card.id;
    $("actionRestore").hidden = !learned;
    $("wordActionsTitle").textContent = card.stem;
    $("wordActions").showModal();
  };
  front.append(row, menu);
  frame.append(hint, front);
  bindBankSwipe(row, front, frame, hint, card, learned);
  return frame;
}

function bindBankSwipe(row, front, frame, hint, card, learned) {
  let start, dragged = false;
  function reset() {
    start = null;
    front.style.removeProperty("--bank-swipe-x");
    frame.removeAttribute("data-swiping");
  }
  row.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    dragged = false;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY };
    row.setPointerCapture(event.pointerId);
  });
  row.addEventListener("pointermove", event => {
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x, dy = Math.abs(event.clientY - start.y);
    if (!dragged && dy > 12 && dy > Math.abs(dx)) { reset(); return; }
    if (!dragged && (dx < -10 || (learned && dx > 10)) && Math.abs(dx) > dy) dragged = true;
    if (!dragged) return;
    frame.dataset.swiping = "";
    const restore = learned && dx > 0;
    hint.textContent = restore ? "Вернуть" : "Удалить";
    hint.classList.toggle("restore", restore);
    front.style.setProperty("--bank-swipe-x", `${Math.max(-108, Math.min(learned ? 108 : 0, dx))}px`);
  });
  row.addEventListener("pointerup", event => {
    if (start?.id !== event.pointerId) return;
    const delta = dragged ? event.clientX - start.x : 0;
    reset();
    if (delta <= -60) confirmCardRemoval(card);
    if (learned && delta >= 60) restoreLearned(card);
  });
  for (const name of ["pointercancel", "lostpointercapture"]) row.addEventListener(name, reset);
  row.addEventListener("click", event => {
    if (!dragged || !event.detail) return;
    dragged = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

function resetCategoryView() {
  selectedCategory = "";
  memberLimit = 45;
  for (const id of ["bankCategory", "bankDateFrom", "bankDateTo", "categorySearch", "newCategoryName"]) $(id).value = "";
  $("bankSort").value = "recent";
  $("englishCategories").hidden = profile !== "en";
  $("suggestedCategories").replaceChildren();
  setCategoryMessage("suggestionStatus", "");
  suggestionRevision++;
}

function setCategoryMessage(id, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function categoryMemberRows(category) {
  const query = $("categorySearch").value.trim().toLowerCase();
  const onlyMembers = category.book || $("categoryMembersOnly").checked;
  return [...cards.values()].filter(card => (!onlyMembers || categoryIdsOf(card).includes(category.id)) &&
    (!query || bankSearchText(card).includes(query))).sort((a, b) => a.stem.localeCompare(b.stem, profile));
}

function paintCategoryMembers(category) {
  const visible = categoryMemberRows(category);
  $("moreCategoryMembers").hidden = visible.length <= memberLimit;
  $("categoryMembers").replaceChildren(...visible.slice(0, memberLimit).map(card => {
    if (category.book) return wordRow(card, cardAnnotation(card), "categoryWord");
    const label = document.createElement("label");
    const box = document.createElement("input");
    label.className = "category-checkbox category-member";
    box.type = "checkbox";
    box.checked = categoryIdsOf(card).includes(category.id);
    box.onchange = async () => {
      const include = box.checked;
      box.disabled = true;
      try {
        await updateCategoryCards([card.id], category.id, include);
        await load();
      } catch {
        box.checked = !include;
        showNotice("Не удалось изменить категорию слова.");
      } finally { box.disabled = false; }
    };
    label.append(box, card.stem);
    return label;
  }));
}

function paintCategories() {
  $("englishCategories").hidden = profile !== "en";
  const totals = new Map();
  for (const card of cards.values()) for (const id of categoryIdsOf(card)) totals.set(id, (totals.get(id) || 0) + 1);
  const list = [...categoriesById.values()].sort((a, b) => Number(!!a.book) - Number(!!b.book) || a.name.localeCompare(b.name, "ru"));
  const active = categoriesById.get(selectedCategory);
  const detail = $("categoryDetail");
  detail.hidden = !active;
  if (!active && detail.parentElement !== $("categoryView")) $("categoryView").append(detail);
  $("categoryList").replaceChildren(...list.flatMap(category => {
    const button = document.createElement("button");
    const title = document.createElement("strong");
    const count = document.createElement("span");
    button.type = "button";
    button.className = "word-row";
    button.dataset.category = category.id;
    const expanded = active?.id === category.id;
    button.setAttribute("aria-expanded", String(expanded));
    button.setAttribute("aria-controls", detail.id);
    title.textContent = category.book ? `Книга · ${category.name}` : category.name;
    count.textContent = totals.get(category.id) || 0;
    button.append(title, count);
    return expanded ? [button, detail] : [button];
  }));
  if (!active) return;
  const enabled = enabledCards().filter(card => !progress.get(card.id)?.known && categoryIdsOf(card).includes(active.id)).length;
  const total = totals.get(active.id) || 0;
  $("categoryTitle").textContent = active.name;
  $("categoryStatus").textContent = enabled === total ? `Слов: ${total}` : `Для занятия доступно ${enabled} из ${total} · учитываются источники и выученные слова`;
  $("practiceCategory").disabled = !enabled;
  $("renameCategory").hidden = $("categoryMembersFilter").hidden = !!active.book;
  $("manageCategoryWords").hidden = !!active.book;
  if ($("renameCategoryName") !== document.activeElement) $("renameCategoryName").value = active.name;
  paintCategoryMembers(active);
}

function selectCategory(id) {
  selectedCategory = id;
  memberLimit = 45;
  $("categorySearch").value = "";
  $("categoryMembersOnly").checked = true;
  paintCategories();
  if (id) $("categoryDetail").scrollIntoView({ block: "nearest" });
}

function collapseCategory() {
  const previous = selectedCategory;
  selectCategory("");
  const button = $("categoryList").querySelector(`[data-category="${CSS.escape(previous)}"]`);
  button?.focus({ preventScroll: true });
  button?.scrollIntoView({ block: "nearest" });
}

async function changeCategories(stores, action) {
  let failure;
  try {
    await transaction(["categories", ...stores], "readwrite", tx => {
      const all = tx.objectStore("categories").getAll();
      all.onsuccess = () => {
        try { action(tx, all.result); }
        catch (error) { failure = error; tx.abort(); }
      };
    });
  } catch (error) { throw failure || error; }
}

function findCategoryName(list, name, language) {
  return list.find(item => item.language === language && item.name.toLowerCase() === name.toLowerCase());
}

function newCategory(tx, list, rawName, language, reuse) {
  const name = categoryName(rawName);
  if (!name || name.length > 60) throw new Error("Введите название категории.");
  const existing = findCategoryName(list, name, language);
  if (existing) {
    if (reuse) return existing.id;
    throw new Error("Такая категория уже есть.");
  }
  const category = { id: `tag:${crypto.randomUUID()}`, name, language };
  tx.objectStore("categories").add(category);
  return category.id;
}

function updateCategoryCards(ids, categoryId, include) {
  return changeCategories(["cards"], (tx, list) => {
    const category = list.find(item => item.id === categoryId);
    if (!category) throw new Error("Категория уже удалена.");
    setMembership(tx, ids, category, include);
  });
}

function setMembership(tx, ids, category, include) {
  const bank = tx.objectStore("cards");
  for (const id of ids) {
    if (languageOf(id) !== category.language) continue;
    const request = bank.get(id);
    request.onsuccess = () => {
      const card = request.result;
      if (!card) return;
      const chosen = new Set(card.categoryIds || []);
      if (include) chosen.add(category.id);
      else chosen.delete(category.id);
      bank.put({ ...card, categoryIds: [...chosen] });
    };
  }
}

function categoryCheckbox(title, checked, value) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  label.className = "category-checkbox";
  input.type = "checkbox";
  input.value = value;
  input.checked = checked;
  label.append(input, title);
  return label;
}

function openAssignment(card) {
  if (!card || !cards.has(card.id)) return;
  assignWordId = card.id;
  $("assignTitle").textContent = `Категории · ${card.stem}`;
  const books = booksOf(card);
  setCategoryMessage("assignBooks", books.length ? `Книги · ${books.join(" · ")}` : "");
  setCategoryMessage("assignError", "");
  const list = [...personalCategories.values()].sort((a, b) => a.name.localeCompare(b.name, "ru"));
  $("assignChoices").replaceChildren(...list.map(item =>
    categoryCheckbox(item.name, (card.categoryIds || []).includes(item.id), item.id)));
  $("assignNew").value = "";
  $("assignCategories").showModal();
}

function openWordEditor(card) {
  if (!card) return;
  editingWordId = card.id;
  $("editWordTitle").textContent = card.stem;
  $("editTranslation").value = progress.get(card.id)?.note || "";
  $("editAnnotation").value = cardAnnotation(card);
  $("editExample").value = cardContext(card);
  setCategoryMessage("editWordError", "");
  $("editWord").showModal();
}

const englishSuggestions = [
  { name: "Countable nouns", description: "Common nouns normally used as individual items or people.",
    words: "animal apple bag banana bicycle bird book bottle box boy bridge bus car cat chair city cloud computer cup day desk dog door egg flower fork girl house key lamp leaf letter map mountain orange page pencil person phone picture plant plate river road shoe spoon star street student table ticket train tree window word" },
  { name: "Uncountable nouns", description: "Common mass nouns and abstract nouns that normally have no plural in these senses.",
    words: "advice bread equipment evidence furniture homework information knowledge luggage machinery mail money music news patience rice research scenery software traffic vocabulary weather" },
  { name: "Both countable and uncountable", description: "Common nouns whose countability changes with meaning or context.",
    words: "beer business chicken chocolate coffee experience fire fish food glass hair iron language light paper room sound space stone tea time water work wood" },
  { name: "Irregular verbs", description: "Verbs matched against Moonpage’s irregular verb bank.", irregular: true },
  { name: "Phrasal verbs", description: "Common verb and particle combinations.",
    words: "act up|ask out|back down|back up|blow up|break down|break in|break up|bring back|bring up|call off|carry on|carry out|catch up|check in|check out|come across|come back|come in|come over|cut back|drop off|eat out|fall apart|fall behind|figure out|fill in|fill out|find out|get across|get along|get away|get back|get in|get off|get on|get out|get over|get up|give away|give back|give in|give up|go ahead|go away|go back|go on|grow up|hang on|hang out|hold on|keep up|let down|log in|look after|look around|look for|look out|look up|make up|move on|pass away|pass out|pay back|pick up|point out|put away|put off|put on|put out|run away|run out|set off|set up|shut down|sit down|slow down|sort out|stand up|take back|take off|take on|take out|take over|throw away|turn around|turn down|turn off|turn on|turn up|wake up|walk out|warm up|wear out|work out", phrases: true },
  { name: "Nouns", description: "Words with a noun sense in the offline dictionary.", part: "n" },
  { name: "Verbs", description: "Words with a verb sense in the offline dictionary.", part: "v" },
  { name: "Adjectives", description: "Words with an adjective sense in the offline dictionary.", part: "adj" },
  { name: "Adverbs", description: "Words with an adverb sense in the offline dictionary.", part: "adv" },
  { name: "Prepositions", description: "Words with a preposition sense in the offline dictionary.", part: "prep" },
].map(item => ({ ...item, words: item.words ? new Set(item.words.split(item.phrases ? "|" : " ")) : null }));

async function findEnglishSuggestions() {
  const revision = ++suggestionRevision;
  const control = $("scanCategories");
  control.disabled = true;
  $("suggestedCategories").replaceChildren();
  setCategoryMessage("suggestionStatus", "Checking words in your bank…");
  const entries = [...cards.values()].sort((a, b) => a.stem.localeCompare(b.stem, "en"));
  const lexicon = dictionaries.forLanguage("en");
  const irregular = new Set(VERB_BANK.flatMap(verb => [verb.id, ...verb.forms.flat()]).map(lexicon.normalize));
  const matches = englishSuggestions.map(() => []);
  try {
    for (let offset = 0; offset < entries.length; offset += 36) {
      if (revision !== suggestionRevision) return;
      await Promise.all(entries.slice(offset, offset + 36).map(async card => {
        const key = lexicon.normalize(card.stem);
        const entry = await lexicon.exact(key).catch(() => undefined);
        const parts = new Set(entry?.senses.map(sense => sense[0]) || []);
        englishSuggestions.forEach((rule, index) => {
          if ((rule.part && parts.has(rule.part)) || (rule.irregular && irregular.has(key)) || rule.words?.has(key)) {
            matches[index].push(card);
          }
        });
      }));
    }
    if (revision !== suggestionRevision) return;
    setCategoryMessage("suggestionStatus", matches.some(group => group.length) ? "" : "No matches in your word bank yet.");
    $("suggestedCategories").replaceChildren(...englishSuggestions.map((rule, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "word-row";
      const name = document.createElement("strong");
      const count = document.createElement("span");
      const existing = findCategoryName([...personalCategories.values()], rule.name, "en");
      const candidates = matches[index].filter(card => !existing || !(card.categoryIds || []).includes(existing.id));
      candidates.sort((a, b) => a.stem.localeCompare(b.stem, "en"));
      name.textContent = rule.name;
      count.textContent = `${candidates.length} new`;
      button.append(name, count);
      button.disabled = !candidates.length;
      button.onclick = () => openSuggestion(rule, candidates);
      return button;
    }));
  } finally { control.disabled = false; }
}

function openSuggestion(rule, candidates) {
  suggestionDraft = { rule, candidates, selected: new Set(candidates.map(card => card.id)), offset: 0 };
  $("suggestionTitle").textContent = rule.name;
  $("suggestionDescription").textContent = rule.description;
  setCategoryMessage("suggestionError", "");
  $("suggestionWords").replaceChildren();
  addSuggestionRows();
  paintSuggestionCount();
  $("suggestionDialog").showModal();
}

function addSuggestionRows() {
  const draft = suggestionDraft;
  for (const card of draft.candidates.slice(draft.offset, draft.offset + 50)) {
    const label = categoryCheckbox(card.stem, draft.selected.has(card.id), card.id);
    label.firstChild.onchange = event => {
      if (event.target.checked) draft.selected.add(card.id);
      else draft.selected.delete(card.id);
      paintSuggestionCount();
    };
    $("suggestionWords").append(label);
  }
  draft.offset += 50;
  $("moreSuggestions").hidden = draft.offset >= draft.candidates.length;
}

function paintSuggestionCount() {
  const { selected, candidates } = suggestionDraft;
  $("suggestionCount").textContent = `${selected.size} of ${candidates.length} selected`;
}

async function withForm(form, operation, status, fallback) {
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  button.disabled = true;
  setCategoryMessage(status, "");
  try { await operation(); }
  catch (error) { setCategoryMessage(status, fallback || error?.message || "Не удалось сохранить изменения."); }
  finally { button.disabled = false; }
}

function initCategories() {
  for (const close of document.querySelectorAll("[data-close-dialog]")) close.onclick = () => close.closest("dialog").close();
  for (const id of ["bankCategory", "bankSort", "bankDateFrom", "bankDateTo"]) $(id).onchange = () => {
    limit = 60;
    paintLibrary();
  };
  $("categoriesTab").onclick = () => show("categoryView");
  $("categoryList").onclick = event => {
    const item = event.target.closest("[data-category]");
    if (!item) return;
    if (selectedCategory === item.dataset.category) collapseCategory();
    else {
      selectCategory(item.dataset.category);
      if (!event.detail) {
        $("categoryList").querySelector(`[data-category="${CSS.escape(item.dataset.category)}"]`)?.focus({ preventScroll: true });
      }
    }
  };
  $("collapseCategory").onclick = collapseCategory;
  $("categoryInBank").onclick = () => {
    $("bankCategory").value = selectedCategory;
    $("findWord").value = $("bankDateFrom").value = $("bankDateTo").value = "";
    filter = "all";
    limit = 60;
    show("library");
    $("collection").scrollIntoView({ block: "start" });
  };
  $("categoryQuizMode").onchange = () => {
    $("quizMode").value = $("categoryQuizMode").value;
    $("quizMode").onchange();
  };
  $("practiceCategory").onclick = () => {
    const pool = enabledCards().filter(card => !progress.get(card.id)?.known && categoryIdsOf(card).includes(selectedCategory));
    const now = Date.now();
    pool.sort((a, b) => study.due(progress.get(a.id)) - study.due(progress.get(b.id)));
    if (pool.length) review(pool, "categoryView");
  };
  function refreshMembers() {
    const active = categoriesById.get(selectedCategory);
    if (active) paintCategoryMembers(active);
  }
  $("categorySearch").oninput = $("categoryMembersOnly").onchange = () => { memberLimit = 45; refreshMembers(); };
  $("manageCategoryWords").onclick = () => {
    $("categoryMembersOnly").checked = false;
    $("categorySearch").value = "";
    memberLimit = 45;
    refreshMembers();
    $("categorySearch").focus();
  };
  $("moreCategoryMembers").onclick = () => { memberLimit += 45; refreshMembers(); };
  $("categoryMembers").onclick = event => {
    const row = event.target.closest("[data-category-word]");
    if (row && cards.has(row.dataset.categoryWord)) openCard(cards.get(row.dataset.categoryWord), "categoryView");
  };

  $("createCategory").onsubmit = event => {
    event.preventDefault();
    withForm(event.currentTarget, async () => {
      const language = profile;
      const value = $("newCategoryName").value;
      let id;
      await changeCategories([], (tx, list) => { id = newCategory(tx, list, value, language, false); });
      await load();
      if (language === profile && view === "categoryView") {
        $("newCategoryName").value = "";
        selectCategory(id);
      }
    }, "categoryMessage");
  };
  $("renameCategory").onsubmit = event => {
    event.preventDefault();
    withForm(event.currentTarget, async () => {
      const id = selectedCategory;
      const name = categoryName($("renameCategoryName").value);
      if (!name || name.length > 60) throw new Error("Введите название категории.");
      await changeCategories([], (tx, list) => {
        const record = list.find(item => item.id === id);
        if (!record) throw new Error("Категория уже удалена.");
        const duplicate = findCategoryName(list, name, record.language);
        if (duplicate && duplicate.id !== record.id) throw new Error("Такая категория уже есть.");
        tx.objectStore("categories").put({ ...record, name });
      });
      await load();
      showNotice("Название сохранено.");
    }, "categoryMessage");
  };
  $("deleteCategory").onclick = () => {
    const record = personalCategories.get(selectedCategory);
    if (!record) return;
    $("deleteCategoryText").textContent = `Категория «${record.name}» исчезнет. Слова останутся в банке.`;
    $("deleteCategoryDialog").showModal();
  };
  $("confirmDeleteCategory").onclick = async () => {
    const id = selectedCategory;
    $("deleteCategoryDialog").close();
    try {
      await changeCategories(["cards"], (tx, list) => {
        const record = list.find(item => item.id === id);
        if (!record) return;
        const bank = tx.objectStore("cards");
        const all = bank.getAll();
        all.onsuccess = () => {
          for (const card of all.result) {
            if (card.categoryIds?.includes(id)) bank.put({ ...card, categoryIds: card.categoryIds.filter(value => value !== id) });
          }
        };
        tx.objectStore("categories").delete(id);
      });
      selectedCategory = "";
      await load();
      showNotice("Категория удалена.");
    } catch { showNotice("Не удалось удалить категорию."); }
  };
  $("cardCategories").onclick = () => openAssignment(current);
  $("actionCategories").onclick = () => { $("wordActions").close(); openAssignment(cards.get(menuWordId)); };
  $("actionEdit").onclick = () => { $("wordActions").close(); openWordEditor(cards.get(menuWordId)); };
  $("actionRestore").onclick = () => { $("wordActions").close(); restoreLearned(cards.get(menuWordId)); };
  $("actionRemove").onclick = () => { $("wordActions").close(); confirmCardRemoval(cards.get(menuWordId)); };

  $("assignForm").onsubmit = event => {
    event.preventDefault();
    withForm(event.currentTarget, async () => {
      const id = assignWordId;
      const language = languageOf(id);
      const name = categoryName($("assignNew").value);
      const checked = [...$("assignChoices").querySelectorAll(":checked")].map(input => input.value);
      const listed = new Set([...$("assignChoices").querySelectorAll("input")].map(input => input.value));
      await changeCategories(["cards"], (tx, records) => {
        const available = new Set(records.filter(item => item.language === language).map(item => item.id));
        if (name) {
          const created = newCategory(tx, records, name, language, true);
          checked.push(created);
          available.add(created);
        }
        const bank = tx.objectStore("cards");
        const request = bank.get(id);
        request.onsuccess = () => {
          const card = request.result;
          if (!card) { tx.abort(); return; }
          const unseen = (card.categoryIds || []).filter(key => !listed.has(key) && available.has(key));
          const categories = [...new Set([...unseen, ...checked.filter(key => available.has(key))])];
          bank.put({ ...card, categoryIds: categories });
        };
      });
      $("assignCategories").close();
      await load();
      if (current?.id === id && cards.has(id)) paintCardCategories(cards.get(id));
    }, "assignError", "Не удалось сохранить категории.");
  };

  $("editWordForm").onsubmit = event => {
    event.preventDefault();
    withForm(event.currentTarget, async () => {
      const id = editingWordId;
      const note = $("editTranslation").value.trim();
      const editedAnnotation = $("editAnnotation").value.trim();
      const editedContext = $("editExample").value.trim();
      await transaction(["cards", "progress"], "readwrite", tx => {
        const bank = tx.objectStore("cards"), history = tx.objectStore("progress");
        const request = bank.get(id);
        request.onsuccess = () => {
          const card = request.result;
          if (!card) { tx.abort(); return; }
          bank.put({ ...card, editedAnnotation, editedContext });
          const record = history.get(id);
          record.onsuccess = () => {
            if (note !== (record.result?.note || "")) {
              history.put({ ...record.result, id, note, updated: Date.now() });
            }
          };
        };
      });
      $("editWord").close();
      await load();
      showNotice("Карточка обновлена.");
    }, "editWordError", "Не удалось сохранить карточку.");
  };

  $("scanCategories").onclick = findEnglishSuggestions;
  $("moreSuggestions").onclick = addSuggestionRows;
  $("selectSuggestions").onclick = $("clearSuggestions").onclick = event => {
    const select = event.currentTarget.id === "selectSuggestions";
    suggestionDraft.selected = new Set(select ? suggestionDraft.candidates.map(card => card.id) : []);
    for (const input of $("suggestionWords").querySelectorAll("input")) input.checked = select;
    paintSuggestionCount();
  };
  $("applySuggestion").onsubmit = event => {
    event.preventDefault();
    if (!suggestionDraft?.selected.size) {
      setCategoryMessage("suggestionError", "Select at least one word.");
      return;
    }
    const draft = suggestionDraft;
    withForm(event.currentTarget, async () => {
      let categoryId;
      await changeCategories(["cards"], (tx, list) => {
        categoryId = newCategory(tx, list, draft.rule.name, "en", true);
        setMembership(tx, draft.selected, { id: categoryId, language: "en" }, true);
      });
      $("suggestionDialog").close();
      await load();
      if (profile !== "en" || view !== "categoryView") return;
      selectCategory(categoryId);
      await findEnglishSuggestions();
    }, "suggestionError", "Could not save this category.");
  };
}
