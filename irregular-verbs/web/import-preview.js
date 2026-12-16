(function (root) {
  "use strict";

  function choose(entries, { heading, unit, noteLimit }) {
    if (!entries.length) return Promise.resolve(null);
    const dialog = document.createElement("dialog");
    const title = document.createElement("h2");
    const list = document.createElement("div");
    const count = document.createElement("output");
    const footer = document.createElement("div");
    dialog.className = "import-preview";
    dialog.setAttribute("aria-label", heading);
    title.textContent = heading;
    list.className = "import-preview-list";
    footer.className = "import-preview-controls";
    const drafts = new Map(entries.map(entry => [entry.id, { include: entry.selected !== false, note: entry.note || "" }]));
    let rendered = 0;
    let accepted;
    function button(text, handler, className = "") {
      const control = document.createElement("button");
      control.type = "button";
      control.className = className;
      control.textContent = text;
      control.onclick = handler;
      return control;
    }

    const save = button("Сохранить выбранное", () => {
      accepted = entries.filter(entry => drafts.get(entry.id).include)
        .map(entry => ({ id: entry.id, annotation: drafts.get(entry.id).note.trim() }));
      dialog.close();
    }, "import-preview-save");
    const close = button("Отмена", () => dialog.close());
    const all = button("Выбрать все", () => selectAll(true));
    const none = button("Снять выбор", () => selectAll(false));
    const more = button("Показать ещё", addRows);
    count.setAttribute("aria-live", "polite");
    function updateCount() {
      const checked = [...drafts.values()].filter(draft => draft.include).length;
      count.textContent = `${checked} из ${entries.length} ${unit}`;
      save.disabled = !checked;
    }
    function selectAll(include) {
      for (const draft of drafts.values()) draft.include = include;
      for (const checkbox of list.querySelectorAll('input[type="checkbox"]')) checkbox.checked = include;
      for (const row of list.querySelectorAll(".import-preview-row")) row.classList.toggle("is-excluded", !include);
      updateCount();
    }
    function addRows() {
      for (const entry of entries.slice(rendered, rendered + 45)) {
        const draft = drafts.get(entry.id);
        const row = document.createElement("section");
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        const name = document.createElement("strong");
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        const note = document.createElement("textarea");
        row.className = "import-preview-row";
        row.classList.toggle("is-excluded", !draft.include);
        checkbox.type = "checkbox";
        checkbox.checked = draft.include;
        checkbox.onchange = () => {
          draft.include = checkbox.checked;
          row.classList.toggle("is-excluded", !draft.include);
          updateCount();
        };
        name.textContent = entry.title;
        label.append(checkbox, name);
        row.append(label);
        for (const value of [entry.meta, entry.context]) {
          if (!value) continue;
          const text = document.createElement("p");
          text.textContent = value;
          row.append(text);
        }
        summary.textContent = draft.note ? "Моя пометка" : "Добавить пометку";
        note.value = draft.note;
        note.rows = 2;
        note.maxLength = noteLimit;
        note.setAttribute("aria-label", `Пометка для «${entry.title}»`);
        note.oninput = () => {
          draft.note = note.value;
          if (!checkbox.checked) { checkbox.checked = true; checkbox.onchange(); }
        };
        details.append(summary, note);
        row.append(details);
        list.append(row);
      }
      rendered += 45;
      more.hidden = rendered >= entries.length;
      list.append(more);
    }

    const toolbar = document.createElement("div");
    toolbar.className = "import-preview-controls";
    toolbar.append(all, none, count);
    footer.append(close, save);
    dialog.append(title, toolbar, list, footer);
    addRows();
    updateCount();
    document.body.append(dialog);
    return new Promise(resolve => {
      dialog.addEventListener("close", () => { dialog.remove(); resolve(accepted || null); }, { once: true });
      dialog.showModal();
    });
  }

  root.KindleImportPreview = {
    choose,
    dismiss() {
      const dialog = document.querySelector(".import-preview[open]");
      if (!dialog) return false;
      dialog.close();
      return true;
    },
  };
})(globalThis);
