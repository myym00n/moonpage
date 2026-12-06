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
    word.lang = "en";
    word.textContent = card.stem;
    const dictionary = document.createElement("a");
    dictionary.href = "https://dictionary.cambridge.org/dictionary/english-russian/" + encodeURIComponent(card.stem.replace(/\s+/g, "-"));
    dictionary.target = "_blank";
    dictionary.rel = "noopener noreferrer";
    dictionary.textContent = "В словаре";
    heading.append(word, dictionary);
    item.append(heading);
    if (card.context) {
      const context = document.createElement("p");
      context.lang = "en";
      context.textContent = card.context;
      item.append(context);
    }
    if (card.book) {
      const book = document.createElement("small");
      book.textContent = card.book;
      item.append(book);
    }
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
    const result = await post("/kindle/import", { file });
    $("status").textContent = result.status;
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
