(function (root) {
  "use strict";
  const types = { highlight: "Выделение", note: "Заметка", bookmark: "Закладка", comment: "Комментарий", other: "Прочее" };
  const maxBytes = 32 * 1024 * 1024;
  const markdown = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

  function parse(text) {
    const result = [];
    for (const clip of text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split(/^={5,}[ \t]*$/m)) {
      const [heading, meta, ...lines] = clip.trim().split("\n");
      if (!heading || !meta) continue;
      const cleanHeading = heading.trim().replace(/(?:\s+\(\d{1,3}\))+$/, "");
      const parts = cleanHeading.match(/^(.*?)\s+\(([^()]*)\)$/);
      const title = parts?.[1] || cleanHeading;
      const author = parts?.[2] || "";
      const source = meta.trim();
      const type = /highlight|выделени/i.test(source) ? "highlight" : /bookmark|закладк/i.test(source) ? "bookmark"
        : /comment|комментари/i.test(source) ? "comment" : /note|заметк/i.test(source) ? "note" : "other";
      result.push({
        title, author, type, text: lines.join("\n").trim(), source,
        page: source.match(/(?:page|страниц[аеуы]?)\s*[:№]?\s*(\d+(?:\s*[-–]\s*\d+)?)/i)?.[1] || "",
        position: source.match(/(?:location|loc\.|позици[яию]|позиц\.|местоположени[еи])\s*[:№]?\s*(\d+(?:\s*[-–]\s*\d+)?)/i)?.[1] || "",
        date: source.match(/(?:added on|добавлен[ао]?\s*:?)\s*(.+)$/i)?.[1] || "",
      });
    }
    return result;
  }

  function toFile(items, format) {
    if (format === "json") return JSON.stringify({ version: 1, clippings: items }, null, 2);
    if (format === "csv") {
      const keys = ["title", "author", "type", "page", "position", "date", "text", "annotation", "source"];
      const cell = value => '"' + String(value ?? "").replace(/^(\s*[=+@-]|[\t\r\n])/, "'$1").replaceAll('"', '""') + '"';
      return "\uFEFF" + [keys.join(","), ...items.map(item => keys.map(key => cell(item[key])).join(","))].join("\r\n");
    }
    return items.map(item => [
      `## ${markdown(item.title)}${item.author ? ` · ${markdown(item.author)}` : ""}`,
      [types[item.type], item.page && `стр. ${item.page}`, item.position && `позиция ${item.position}`, item.date].filter(Boolean).join(" · "),
      markdown(item.text), item.annotation && `Пометка Moonpage — ${markdown(item.annotation)}`, `Kindle — ${markdown(item.source)}`,
    ].filter(Boolean).join("\n\n")).join("\n\n---\n\n");
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { parse, toFile };
    return;
  }

  const $ = id => document.getElementById(id);
  const bridge = root.VerbAndroid;
  const desktop = location.pathname.startsWith("/learn/");
  let items = [];
  let importing = false;
  let selected = new Set(), limit = 45;
  const db = new Promise((resolve, reject) => {
    const request = indexedDB.open("moonpage-notebook", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("clippings", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  async function access(mode, run) {
    const database = await db;
    return new Promise((resolve, reject) => {
      const tx = database.transaction("clippings", mode);
      const result = run(tx.objectStore("clippings"));
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  function notice(message) { $("status").textContent = message; $("status").hidden = !message; }
  async function refresh() {
    items = (await access("readonly", store => store.getAll())).result;
    const title = $("books").value;
    const books = [...new Set(items.map(item => item.title))].sort();
    $("books").replaceChildren(new Option("Все книги", ""), ...books.map(book => new Option(book, book)));
    if (books.includes(title)) $("books").value = title;
    $("workspace").hidden = !items.length;
    render();
  }

  async function importText(text) {
    if (importing) return;
    importing = true;
    try { await previewImport(text); }
    finally { importing = false; }
  }

  async function previewImport(text) {
    await ready;
    const clips = parse(text);
    if (!clips.length) throw new Error("В файле не найдены записи My Clippings.");
    if (clips.length > 20000) throw new Error("Один файл может содержать до 20 000 записей.");
    const incoming = new Map();
    const existing = new Map(items.map(item => [item.id, item]));
    const encoder = new TextEncoder();
    for (const item of clips) {
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(item))));
      const id = [...hash].map(byte => byte.toString(16).padStart(2, "0")).join("");
      incoming.set(id, { ...item, id });
    }
    const selection = await root.KindleImportPreview.choose([...incoming.values()].map(item => ({
      id: item.id, title: `${types[item.type]} · ${item.title}`,
      meta: [item.author, item.source].filter(Boolean).join(" · "), context: item.text,
      note: existing.get(item.id)?.annotation, selected: !existing.has(item.id),
    })), { heading: "Предпросмотр записей Kindle", unit: "записей", noteLimit: 4000 });
    if (!selection) { notice("Импорт отменён."); return; }
    let added = 0, updated = 0;
    await access("readwrite", store => {
      for (const { id, annotation } of selection) {
        const request = store.get(id);
        request.onsuccess = () => {
          if (request.result) {
            if (request.result.annotation !== annotation) { store.put({ ...request.result, annotation }); updated++; }
          } else {
            store.put({ ...incoming.get(id), annotation });
            added++;
          }
        };
      }
    });
    await refresh();
    notice(`Добавлено записей: ${added}. Обновлено пометок: ${updated}.`);
  }

  function visible() {
    const query = $("search").value.trim().toLowerCase();
    return items.filter(item => (!$("books").value || item.title === $("books").value) &&
      (!$("types").value || item.type === $("types").value) &&
      [item.title, item.author, item.text, item.annotation, item.source].join(" ").toLowerCase().includes(query));
  }

  function updateButtons() {
    $("export").disabled = $("clear").disabled = !selected.size;
    $("export").textContent = `Выгрузить ${selected.size}`;
  }

  function createRow(item) {
    const li = document.createElement("li"), label = document.createElement("label"), pick = document.createElement("input");
    const heading = document.createElement("strong"), clip = document.createElement("blockquote"), raw = document.createElement("small");
    const details = document.createElement("details"), summary = document.createElement("summary"), note = document.createElement("textarea");
    const save = document.createElement("button");
    li.className = "notebook-entry";
    li.dataset.type = item.type;
    pick.type = "checkbox";
    pick.checked = selected.has(item.id);
    pick.onchange = () => { if (pick.checked) selected.add(item.id); else selected.delete(item.id); updateButtons(); };
    heading.textContent = `${types[item.type]} · ${item.title}`;
    label.append(pick, heading);
    clip.textContent = item.text;
    clip.hidden = !item.text;
    raw.textContent = [item.author, item.page && `стр. ${item.page}`, item.position && `позиция ${item.position}`, item.date].filter(Boolean).join(" · ");
    const annotation = document.createElement("p");
    annotation.hidden = !item.annotation;
    annotation.className = "notebook-annotation";
    annotation.textContent = item.annotation ? `Моя пометка · ${item.annotation}` : "";
    summary.textContent = item.annotation ? "Метаданные и моя пометка" : "Метаданные и пометка";
    const source = document.createElement("p");
    source.textContent = item.source;
    note.value = item.annotation;
    note.maxLength = 4000;
    note.setAttribute("aria-label", "Моя пометка");
    save.className = "button compact";
    save.textContent = "Сохранить пометку";
    save.onclick = async () => {
      const updated = { ...item, annotation: note.value.trim() };
      try { await access("readwrite", store => store.put(updated)); await refresh(); notice("Пометка сохранена."); }
      catch { notice("Не удалось сохранить пометку."); }
    };
    details.append(summary, source, note, save);
    li.append(label, raw, clip, annotation, details);
    return li;
  }

  function render() {
    const rows = visible();
    $("count").textContent = `Найдено: ${rows.length}`;
    $("more").hidden = rows.length <= limit;
    $("entries").replaceChildren(...rows.slice(0, limit).map(createRow));
    updateButtons();
  }

  async function loadFile(file) {
    if (!file) return;
    try {
      if (file.size > maxBytes) throw new Error("Файл должен занимать до 32 МБ.");
      const bytes = await file.arrayBuffer();
      const header = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
      const encoding = header[0] === 255 && header[1] === 254 ? "utf-16le"
        : header[0] === 254 && header[1] === 255 ? "utf-16be" : "utf-8";
      await importText(new TextDecoder(encoding).decode(bytes));
    } catch (error) { notice(error.message || "Не удалось открыть файл."); }
  }

  $("home").onclick = () => { if (bridge) bridge.closeKindle(); else location.href = window.moonpageBrowser ? "#home" : "/"; };
  $("choose").onclick = () => { if (bridge) bridge.chooseKindleFile("notebook"); else $("file").click(); };
  $("file").onchange = () => { const file = $("file").files[0]; $("file").value = ""; loadFile(file); };
  $("usb").hidden = !desktop && !bridge;
  if (root.moonpageBrowser && root.showDirectoryPicker) {
    $("usb").hidden = false;
    $("usb").textContent = "Найти My Clippings.txt в папке Kindle";
  }
  $("usb").onclick = async () => {
    if (root.moonpageBrowser) {
      try {
        const folder = await root.showDirectoryPicker({mode: "read"});
        let handle;
        try {
          handle = await folder.getFileHandle("My Clippings.txt");
        } catch (error) {
          if (error.name !== "NotFoundError") throw error;
          const documents = await folder.getDirectoryHandle("documents");
          handle = await documents.getFileHandle("My Clippings.txt");
        }
        await loadFile(await handle.getFile());
      } catch (error) {
        if (error.name !== "AbortError") notice("Выберите My Clippings.txt вручную.");
      }
      return;
    }
    notice("Ищем My Clippings.txt на Kindle…");
    try {
      if (bridge) { bridge.readKindleUsb("notebook"); return; }
      const response = await fetch("/notebook/kindle", { method:"POST" });
      if (!response.ok) throw new Error(await response.text());
      await importText(await response.text());
    } catch (error) { notice(error.message); }
  };
  root.notebookReceived = async error => {
    try {
      if (error) throw new Error(error);
      const response = await fetch("incoming-notebook", { cache: "no-store" });
      if (!response.ok) throw new Error("Копия файла недоступна.");
      await importText(await response.text());
    } catch (failure) { notice(failure.message); }
  };
  $("types").replaceChildren(new Option("Все типы", ""), ...Object.entries(types).map(([id, name]) => new Option(name, id)));
  $("search").oninput = $("books").onchange = $("types").onchange = () => { limit = 45; render(); };
  $("more").onclick = () => { limit += 45; render(); };
  $("selectAll").onclick = () => { for (const item of visible()) selected.add(item.id); render(); };
  $("clear").onclick = () => { selected = new Set(); render(); };
  $("export").onclick = () => {
    const format = $("format").value;
    const name = `Moonpage-Kindle.${format}`;
    const content = toFile(items.filter(item => selected.has(item.id)), format);
    if (bridge) { bridge.exportNotebook(format, content); return; }
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const ready = refresh();
  ready.catch(() => notice("Не удалось открыть хранилище блокнота."));
})(globalThis);
