(function (root) {
  "use strict";

  const topics = {
    story: {
      title: "Язык художественных книг",
      words: ["glimpse", "whisper", "stare", "gaze", "frown", "sigh", "nod", "shrug", "mutter", "glance",
        "hesitate", "stumble", "tremble", "linger", "grin", "clutch", "peculiar", "reluctant", "weary", "vivid"],
    },
    travel: {
      title: "Путешествия",
      words: ["journey", "departure", "arrival", "destination", "luggage", "fare", "platform", "delay", "boarding pass",
        "accommodation", "reservation", "sightseeing", "crossroads", "map", "route", "abroad", "currency", "landmark"],
    },
    phrases: {
      title: "Фразовые глаголы",
      words: ["look after", "run out", "find out", "carry on", "come across", "turn down", "give up", "put off",
        "work out", "take over", "get along", "bring up", "look up", "pick up", "make up", "set off", "call off", "turn up"],
    },
  };
  const parts = { n: "сущ.", v: "гл.", adj: "прил.", adv: "нареч.", interj: "межд.", prop: "имя собств.",
    pron: "местоим.", prep: "предлог", conj: "союз", article: "артикль", phrase: "выражение", num: "числ." };
  const cache = new Map();
  let index;

  const normalize = value => String(value ?? "").trim().toLowerCase().replace(/[’‘]/g, "'")
    .replace(/[‐‑–]/g, "-").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
  const bucket = word => word.padEnd(2, "_").slice(0, 2).replace(/[^a-z]/g, "_");
  const valid = word => /^[a-z][a-z0-9.' -]{0,99}$/.test(word);

  function metadata() {
    if (!index) index = get("index").catch(error => { index = null; throw error; });
    return index;
  }

  async function get(name) {
    const response = await fetch(`lexicon/${name}.json`);
    if (!response.ok) throw new Error(`Packaged lexicon ${name}: HTTP ${response.status}`);
    return response.json();
  }

  async function shard(name) {
    if (!(await metadata()).shards.includes(name)) return {};
    if (!cache.has(name)) {
      cache.set(name, get(name).catch(error => { cache.delete(name); throw error; }));
      if (cache.size > 24) cache.delete(cache.keys().next().value);
    }
    return cache.get(name);
  }

  async function exact(input) {
    const word = normalize(input);
    if (!valid(word)) return;
    const senses = (await shard(bucket(word)))[word];
    if (Array.isArray(senses)) return { word, senses };
  }

  function inflections(word, bank) {
    const candidates = new Set([word]);
    for (const verb of bank) {
      if (verb.forms.some(variants => variants.includes(word))) candidates.add(verb.id);
    }
    if (word.endsWith("ies") || word.endsWith("ied")) candidates.add(word.slice(0, -3) + "y");
    for (const suffix of ["ing", "ed", "es", "s"]) {
      if (!word.endsWith(suffix) || word.length <= suffix.length + 2) continue;
      const base = word.slice(0, -suffix.length);
      candidates.add(base);
      if (suffix === "ing" || suffix === "ed") {
        candidates.add(base + "e");
        if (/(.)\1$/.test(base)) candidates.add(base.slice(0, -1));
      }
    }
    return [...candidates];
  }

  async function lookup(stem, seen, bank) {
    for (const word of new Set([...inflections(normalize(stem), bank), ...inflections(normalize(seen), bank)])) {
      const found = await exact(word);
      if (found) return found;
    }
  }

  async function search(input) {
    const query = normalize(input);
    if (!valid(query)) return [];
    const prefix = await shard(bucket(query));
    return Object.keys(prefix).filter(word => word.startsWith(query)).sort((a, b) => a.length - b.length || a.localeCompare(b))
      .slice(0, 30).map(word => ({ word, senses: prefix[word] }));
  }

  root.KindleDictionary = { topics, parts, metadata, exact, lookup, search, normalize };
})(globalThis);
