(function (root) {
  "use strict";
  const key = "irregular-verbs-v1";
  const union = (a, b) => [...new Set([...a, ...b])].sort();
  const rank = item => item.updated || item.last || 0;
  const newest = (a, b) => !a ? b : !b ? a : rank(a) === rank(b)
    ? (JSON.stringify(a) < JSON.stringify(b) ? b : a) : rank(a) < rank(b) ? b : a;

  function mergeVerbs(local, remote) {
    if (!remote) return local;
    if (!local) return remote;
    const records = Object.fromEntries(union(Object.keys(local.records), Object.keys(remote.records))
      .map(id => [id, newest(local.records[id], remote.records[id])]));
    const seen = local.round === remote.round ? union(local.seen, remote.seen)
      : local.round > remote.round ? local.seen : remote.seen;
    const days = Object.fromEntries(union(Object.keys(local.days), Object.keys(remote.days)).map(date => {
      const a = local.days[date], b = remote.days[date];
      return [date, { hits: Math.max(a?.hits || 0, b?.hits || 0), total: Math.max(a?.total || 0, b?.total || 0) }];
    }));
    const history = [...new Map([...local.history, ...remote.history].map(item => [JSON.stringify(item), item])).values()]
      .sort((a, b) => b.at - a.at || JSON.stringify(a).localeCompare(JSON.stringify(b))).slice(0, 50);
    return { ...local, records, seen, days, history, round: Math.max(local.round, remote.round), favorites: union(local.favorites, remote.favorites) };
  }

  function kindleProgress(row) {
    if (!row || typeof row.id !== "string" || !row.id || row.id.length > 512) return null;
    const result = { id: row.id };
    for (const field of ["last", "updated", "due", "level", "reviews", "mistakes", "successes", "recovery", "first"]) {
      if (Number.isFinite(row[field]) && row[field] >= 0) result[field] = row[field];
    }
    if (typeof row.known === "boolean") result.known = row.known;
    if (row.schedule && typeof row.schedule === "object") {
      const fields = ["due", "stability", "difficulty", "elapsed_days", "scheduled_days", "reps", "lapses", "state", "learning_steps", "last_review"];
      const schedule = Object.fromEntries(fields.filter(field => Number.isFinite(row.schedule[field])).map(field => [field, row.schedule[field]]));
      if (Number.isFinite(schedule.due) && [0, 1, 2, 3].includes(schedule.state)) result.schedule = schedule;
    }
    return result;
  }

  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open("listpad-kindle", 2);
      request.onupgradeneeded = () => {
        for (const store of ["cards", "progress", "custom"]) {
          if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function kindleTransaction(mode, operate) {
    const db = await database();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("progress", mode);
        const request = operate(tx.objectStore("progress"));
        tx.oncomplete = () => resolve(request?.result);
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  }

  function readVerbs() {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : null;
  }

  async function snapshot() {
    let verbs = readVerbs();
    if (verbs) {
      const { session, settings, ...progress } = verbs;
      verbs = progress;
    }
    const kindle = (await kindleTransaction("readonly", store => store.getAll())).map(kindleProgress).filter(Boolean);
    return { version: 1, verbs, kindle };
  }

  async function apply(input) {
    if (!input || input.version !== 1 || !Array.isArray(input.kindle) || input.kindle.length > 8000) throw new Error("Неизвестный формат прогресса.");
    const engine = root.VerbTrainer.create(root.VERB_BANK);
    const local = readVerbs();
    const remote = input.verbs ? engine.restore(input.verbs, false) : null;
    const verbs = mergeVerbs(local && engine.restore(local), remote);
    await kindleTransaction("readwrite", store => {
      for (const raw of input.kindle) {
        const row = kindleProgress(raw);
        if (!row) continue;
        const request = store.get(row.id);
        request.onsuccess = () => {
          if (newest(request.result, row) === row) store.put(row);
        };
      }
    });
    if (verbs) localStorage.setItem(key, JSON.stringify(verbs));
  }

  const api = { snapshot, apply, mergeVerbs, kindleProgress, newest };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.MoonpageSync = api;
})(globalThis);
