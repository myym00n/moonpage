"use strict";

function readDeck(db) {
  const clean = (text, size) => typeof text === "string" ? text.slice(0, size).trim().replace(/\s+/g, " ") : "";
  const title = (text, size) => clean(text, size).replace(/(?:\s*\(\d{1,3}\))+$/, "").trim();
  const stamp = time => Number.isSafeInteger(time) && time >= 0 ? time : 0;
  const tables = new Set(db.exec("SELECT lower(name) FROM sqlite_master WHERE type='table'")[0]?.values.flat());
  function columns(table) {
    if (!tables.has(table.toLowerCase())) return new Set();
    return new Set(db.exec(`PRAGMA table_info(${table})`)[0].values.map(row => row[1].toLowerCase()));
  }
  const words = columns("WORDS");
  if (!words.has("id") || !words.has("word")) throw Error("Missing WORDS");
  const field = (set, name) => set.has(name) ? name : "NULL";
  const ids = new Map(), cards = new Map();
  db.each(`SELECT id, word, ${field(words,"stem")} AS stem, ${field(words,"lang")} AS lang,
    ${field(words,"timestamp")} AS saved FROM WORDS LIMIT 16000`, row => {
    const language = clean(row.lang, 16).toLowerCase().split(/[-_]/)[0];
    if (!["","en","eng","es","spa"].includes(language)) return;
    const word = title(row.word, 120);
    const stem = title(row.stem, 120) || word;
    if (!stem) return;
    const prefix = ["es","spa"].includes(language) ? "es:" : "";
    const id = prefix + stem.normalize("NFKC").toLowerCase().replace(/’/g, "'");
    ids.set(row.id, id);
    const saved = stamp(row.saved);
    if (!cards.has(id) || cards.get(id).saved <= saved) {
      cards.set(id, {id, stem, word: word || stem, saved, book: "", context: ""});
    }
  });
  const books = columns("BOOK_INFO"), titles = new Map();
  if (books.has("id") && books.has("title")) {
    db.each("SELECT id, title FROM BOOK_INFO LIMIT 16000", row => titles.set(row.id, title(row.title, 180)));
  }
  const lookups = columns("LOOKUPS");
  if (lookups.has("word_key")) {
    db.each(`SELECT word_key, ${field(lookups,"usage")} AS phrase, ${field(lookups,"book_key")} AS book,
      ${field(lookups,"timestamp")} AS saved FROM LOOKUPS ORDER BY saved DESC LIMIT 64000`, row => {
      const card = cards.get(ids.get(row.word_key));
      if (!card) return;
      const book = titles.get(row.book) || "";
      const context = clean(row.phrase, 650);
      if (!book && !context) return;
      if (!card.context && !card.book) {
        card.context = context;
        card.saved = Math.max(card.saved, stamp(row.saved));
      }
      if (!card.book) card.book = book;
      if (book && book !== card.book) {
        card.books ??= [card.book];
        if (card.books.length < 16 && !card.books.includes(book)) card.books.push(book);
      }
    });
  }
  return {version: 1, cards: [...cards.values()].sort((a,b) => b.saved - a.saved).slice(0,4000)};
}

self.onmessage = async event => {
  let db;
  try {
    const sqlite = await initSqlJs();
    db = new sqlite.Database(new Uint8Array(event.data));
    db.run("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
    self.postMessage(readDeck(db));
  } catch {
    self.postMessage(null);
  } finally {
    db?.close();
  }
};
