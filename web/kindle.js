"use strict";

const $ = id => document.getElementById(id);
let cards = [];
let revision;
let limit = 80;
let links = [];
let transferUntil = 0;
let importing = false;
let loaded = false;

async function post(path, body) {
  const response = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

function renderWords() {
  const query = $("search").value.trim().toLowerCase();
  const found = cards.filter(card => `${card.word} ${card.stem} ${card.book} ${card.context}`.toLowerCase().includes(query));
  $("count").textContent = query ? `${found.length} из ${cards.length}` : `Всего: ${cards.length}`;
  $("words").replaceChildren(...found.slice(0, limit).map(card => {
    const item = document.createElement("li");
    const heading = document.createElement("div");
    heading.className = "row";
    const word = document.createElement("strong");
    const spanish = card.id.startsWith("es:");
    word.lang = spanish ? "es" : "en";
    word.textContent = card.stem;
    const dictionary = document.createElement("a");
    dictionary.href = spanish ? "https://www.wikdict.com/es-ru/" + encodeURIComponent(card.stem)
      : "https://dictionary.cambridge.org/dictionary/english-russian/" + encodeURIComponent(card.stem.replace(/\s+/g, "-"));
    dictionary.target = "_blank";
    dictionary.rel = "noopener noreferrer";
    dictionary.textContent = "В словаре";
    heading.append(word, dictionary);
    item.append(heading);
    if (card.context) {
      const context = document.createElement("p");
      context.lang = word.lang;
      context.textContent = card.context;
      item.append(context);
    }
    if (card.book) {
      const book = document.createElement("small");
      book.textContent = (card.books || [card.book]).join(" · ");
      item.append(book);
    }
    if (card.annotation) {
      const note = document.createElement("p");
      note.textContent = `Моя пометка · ${card.annotation}`;
      item.append(note);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Удалить слово";
    remove.onclick = async () => {
      if (!window.confirm(`Удалить «${card.stem}» из списка на ПК?`)) return;
      try { await post("/kindle/import", { remove: card.id }); await refresh(); }
      catch (error) { $("status").textContent = error.message; }
    };
    item.append(remove);
    return item;
  }));
  $("more").hidden = limit >= found.length;
  $("share").disabled = !cards.length;
}

async function refresh() {
  const response = await fetch("/kindle/list?since=" + (revision ?? ""));
  if (!response.ok) throw new Error("Снова откройте «Слова Kindle» через значок Листа в трее.");
  const data = await response.json();
  if (data.cards && (revision === undefined || data.revision >= revision)) {
    cards = data.cards;
    revision = data.revision;
    renderWords();
  }
  if (!importing) $("status").textContent = data.status;
}

async function importWords(file) {
  if (importing) return;
  importing = true;
  $("scan").disabled = $("file").disabled = true;
  $("status").textContent = file ? "Выберите копию базы Kindle на этом компьютере." : "Ищем Kindle и читаем список слов…";
  try {
    const result = await post("/kindle/import", { file, preview: true });
    $("status").textContent = result.status;
    if (result.previewId) {
      const selection = await KindleImportPreview.choose(result.cards.map(card => ({
        id: card.id, title: card.stem, meta: (card.books || [card.book]).filter(Boolean).join(" · "),
        context: card.context, note: card.annotation, selected: !card.existing,
      })), { heading: "Предпросмотр слов Kindle", unit: "слов", noteLimit: 800 });
      if (!selection) { $("status").textContent = "Импорт отменён."; return; }
      const saved = await post("/kindle/import", { previewId: result.previewId, selection });
      $("status").textContent = saved.status;
    }
    await refresh();
  } catch {
    $("status").textContent = "Импорт не удался. Проверьте подключение и повторите попытку.";
  } finally {
    importing = false;
    $("scan").disabled = $("file").disabled = false;
  }
}

function selectAddress() {
  const index = Number($("addresses").value || 0);
  $("link").value = links[index];
  $("qr").src = `/kindle/qr/${index}?v=${transferUntil}`;
}

function closeTransfer() {
  links = [];
  transferUntil = 0;
  $("transfer").hidden = true;
  $("link").value = "";
  $("qr").removeAttribute("src");
}

async function share(stop) {
  $("share").disabled = $("stop").disabled = true;
  try {
    const data = await post("/kindle/share", { stop });
    if (!data.links.length) {
      closeTransfer();
      $("transferStatus").textContent = "Доступ закрыт.";
      return;
    }
    links = data.links;
    transferUntil = Date.now() + data.seconds * 1000;
    $("addresses").replaceChildren(...links.map((link, index) => new Option(new URL(link).hostname, index)));
    $("networkChoice").hidden = links.length === 1;
    selectAddress();
    $("transfer").hidden = false;
    $("transferStatus").textContent = `Готово к передаче: ${data.count} слов.`;
    tick();
  } catch (error) {
    closeTransfer();
    $("transferStatus").textContent = error.message || "Не удалось открыть локальную передачу.";
  } finally {
    $("share").disabled = !cards.length;
    $("stop").disabled = false;
  }
}

function tick() {
  if (!transferUntil) return;
  const seconds = Math.ceil((transferUntil - Date.now()) / 1000);
  if (seconds <= 0) {
    closeTransfer();
    $("transferStatus").textContent = "Срок ссылки истёк. Чтобы передать слова, создайте новый QR-код.";
    return;
  }
  $("expires").textContent = `Ссылка действует ещё ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}.`;
}

$("scan").onclick = () => importWords(false);
$("file").onclick = () => importWords(true);
$("share").onclick = () => share(false);
$("stop").onclick = () => share(true);
$("addresses").onchange = selectAddress;
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("link").value);
    $("transferStatus").textContent = "Ссылка скопирована.";
  } catch {
    $("link").select();
    $("transferStatus").textContent = "Скопируйте выделенную ссылку.";
  }
};
$("search").oninput = () => { limit = 80; renderWords(); };
$("more").onclick = () => { limit += 80; renderWords(); };

async function init() {
  const code = new URLSearchParams(location.hash.slice(1)).get("desktop");
  if (code) {
    history.replaceState(null, "", "/kindle");
    await post("/pair", { code });
  }
  await refresh();
  loaded = true;
}

init().catch(() => { $("status").textContent = "Откройте «Слова Kindle» через значок Moonpage в трее."; });
setInterval(() => { if (loaded && !document.hidden) refresh().catch(() => {}); }, 4000);
setInterval(tick, 1000);
