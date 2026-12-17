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
  const spanishTopics = {
    story: { title: "Язык художественных книг", words: ["mirar", "susurrar", "sonreír", "dudar", "temblar", "sombra", "silencio", "mirada", "huella", "olvidar", "despertar", "ocultar", "asombro"] },
    travel: { title: "Путешествия", words: ["viaje", "equipaje", "billete", "andén", "estación", "salida", "llegada", "alojamiento", "reserva", "mapa", "frontera", "ciudad"] },
    everyday: { title: "На каждый день", words: ["hola", "gracias", "por favor", "mañana", "ahora", "todavía", "quizá", "siempre", "nunca", "calle", "puerta", "comida", "agua"] },
  };
  const fold = value => value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const bucket = word => fold(word).padEnd(2, "_").slice(0, 2).replace(/[^a-z]/g, "_");

  function makeDictionary(language) {
    const spanish = language === "es";
    const cache = new Map();
    let index;
    const normalize = value => {
      const clean = String(value ?? "").normalize("NFKC").trim().toLowerCase().replace(/[’‘]/g, "'")
        .replace(/[‐‑–]/g, "-").replace(/\s+/g, " ");
      return spanish ? clean : fold(clean);
    };
    const valid = word => (spanish ? /^[a-záéíóúüñ][a-záéíóúüñ0-9.,' /¡!¿?()-]{0,99}$/ : /^[a-z][a-z0-9.' -]{0,99}$/).test(word);

  function metadata() {
    if (!index) index = get("index").catch(error => { index = null; throw error; });
    return index;
  }

  async function get(name) {
    const file = `${spanish ? "es-" : ""}${name}.json`;
    const response = await (window.readLexicon ? window.readLexicon(file) : fetch(`lexicon/${file}`));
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

  async function lookup(stem, seen, bank = []) {
    const keys = [normalize(stem), normalize(seen)];
    const candidates = spanish ? keys : keys.flatMap(word => inflections(word, bank));
    for (const word of new Set(candidates)) {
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

    return { topics: spanish ? spanishTopics : topics, parts, metadata, exact, lookup, search, normalize };
  }
  const english = makeDictionary("en");
  const spanish = makeDictionary("es");
  root.KindleDictionary = { ...english, forLanguage: language => language === "es" ? spanish : english };
})(globalThis);
