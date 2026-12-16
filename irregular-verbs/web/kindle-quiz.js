(function (root) {
  "use strict";

  const normalize = value => String(value ?? "").normalize("NFKC").toLowerCase()
    .replace(/ё/g, "е").replace(/\u0301/g, "").replace(/[’‘]/g, "'").replace(/[‐‑–]/g, "-")
    .replace(/^[\s"'«»(¿¡]+|[\s"'«».,!?;:)]+$/g, "").replace(/\s+/g, " ");
  const simplify = value => normalize(value).replace(/ *\[[^\]]+\] */g, " ").replace(/ *\([^)]*\) */g, " ").replace(/\s+/g, " ").trim();
  const splitMeanings = value => value.split(/[,;\n]+/).map(simplify).filter(Boolean);

  function cloze(card) {
    for (const word of new Set([card.word, card.stem])) {
      if (!word) continue;
      const safe = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/['’]/g, "['’]");
      const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])(${safe})(?![\\p{L}\\p{N}])`, "giu");
      const match = pattern.exec(card.context);
      if (match) return { text: card.context.replace(pattern, (_, edge) => edge + "____"), answer: match[2] };
    }
  }

  function prompt(mode, card, meanings) {
    if (mode === "cloze") {
      const gap = cloze(card);
      if (gap) return { text: gap.text, expected: [gap.answer] };
    }
    const translations = [...new Set(meanings.flatMap(splitMeanings))];
    if (mode === "input" && translations.length) return { text: card.stem, expected: translations };
    if (mode === "reverse" && translations.length) {
      return { text: translations.slice(0, 3).join(", "), expected: [card.stem] };
    }
  }

  function check(input, expected) {
    return expected.some(value => normalize(input) === normalize(value));
  }

  function readRows(text, delimiter) {
    const result = [];
    let field = "", row = [], quoted = false;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '"') {
        if (quoted && text[i + 1] === '"') { field += '"'; i++; }
        else if (quoted || !field.length) quoted = !quoted;
        else field += char;
      } else if (!quoted && (char === delimiter || char === "\n")) {
        row.push(field.trim());
        field = "";
        if (char === "\n") { result.push(row); row = []; }
      } else {
        field += char;
      }
    }
    if (quoted) throw new Error("Проверьте закрывающие кавычки в словаре.");
    row.push(field.trim());
    result.push(row);
    return result;
  }

  function parseDictionary(content, language = "en") {
    const text = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    const line = text.split("\n").find(value => value.trim() && !value.startsWith("#")) || "";
    let quoted = false, delimiter = ",";
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      if (!quoted && ["\t", ";", ","].includes(char)) { delimiter = char; break; }
    }
    const entries = new Map();
    for (const [head, meaning, note = "", ipa = ""] of readRows(text, delimiter)) {
      if (!head || head.startsWith("#") || !meaning || !/[а-яё]/i.test(meaning)) continue;
      if (/^(english|word|en|английский)$/i.test(head) && /^(russian|ru|русский|перевод)$/i.test(meaning)) continue;
      if (head.length > 100 || meaning.length > 500 || note.length > 300 || ipa.length > 100) continue;
      const id = normalize(head);
      if (!(language === "es" ? /^[a-záéíóúüñ][a-záéíóúüñ0-9' .-]*$/i : /^[a-z][a-z0-9' .-]*$/i).test(id)) continue;
      const senses = entries.get(id) || [];
      const row = ["", ipa.replace(/^\/|\/$/g, ""), note, meaning];
      if (!senses.some(sense => sense[3] === meaning)) senses.push(row);
      entries.set(id, senses);
    }
    if (!entries.size) throw new Error(`В файле нужны ${language === "es" ? "испанское" : "английское"} слово и русский перевод. Формат TSV или CSV, кодировка UTF-8.`);
    if (entries.size > 20000) throw new Error("В одном файле можно загрузить до 20 000 слов.");
    return [...entries].map(([id, senses]) => ({ id, senses }));
  }

  const api = { cloze, prompt, check, parseDictionary };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.KindleQuiz = api;
})(globalThis);
