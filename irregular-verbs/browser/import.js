(() => {
  const button = $("kindleDatabase");
  const input = document.createElement("input");
  input.type = "file";
  input.hidden = true;
  button.after(input);
  button.hidden = false;
  button.onclick = () => input.click();
  if (window.showDirectoryPicker) {
    const usb = $("kindleUsb");
    usb.hidden = false;
    usb.textContent = "Найти vocab.db в папке Kindle";
    usb.onclick = async () => {
      try {
        const root = await window.showDirectoryPicker({mode: "read"});
        for (const path of [[], ["vocabulary"], ["system", "vocabulary"], ["documents", "system", "vocabulary"]]) {
          try {
            let folder = root;
            for (const part of path) folder = await folder.getDirectoryHandle(part);
            const handle = await folder.getFileHandle("vocab.db");
            await importDatabase(await handle.getFile());
            return;
          } catch (error) {
            if (error.name !== "NotFoundError") throw error;
          }
        }
        showNotice("В этой папке нет vocab.db. Выберите папку Kindle или откройте файл вручную.");
      } catch (error) {
        if (error.name !== "AbortError") showNotice("Не удалось открыть папку. Выберите файл vocab.db вручную.");
      }
    };
  }
  input.onchange = () => {
    const file = input.files[0];
    input.value = "";
    if (file) importDatabase(file);
  };
  async function importDatabase(file) {
    if (button.disabled) return;
    if (file.size > 32 * 1024 * 1024) return showNotice("Размер базы превышает 32 МБ.");
    button.disabled = $("kindleUsb").disabled = true;
    showNotice("Читаем слова Kindle…");
    const url = URL.createObjectURL(new Blob([window.databaseWorker], {type:"text/javascript"}));
    let worker, timer;
    try {
      worker = new Worker(url);
      const data = await file.arrayBuffer();
      const deck = await new Promise((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = reject;
        timer = setTimeout(reject, 30000);
        worker.postMessage(data, [data]);
      });
      if (!deck) throw Error();
      await importDeck(deck);
    } catch {
      showNotice("Не удалось импортировать слова. Выберите файл vocab.db из папки system/vocabulary на Kindle.");
    } finally {
      clearTimeout(timer);
      worker?.terminate();
      URL.revokeObjectURL(url);
      button.disabled = $("kindleUsb").disabled = false;
    }
  };
})();
