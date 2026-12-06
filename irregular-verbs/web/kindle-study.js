(function (root, library) {
  "use strict";

  const { Rating, State, createEmptyCard, fsrs } = library;
  const scheduler = fsrs({ request_retention: .9, learning_steps: ["1m", "10m"], relearning_steps: ["5m"] });
  const grades = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good, easy: Rating.Easy };
  const day = 86_400_000;
  const newLimit = 10;

  function localDay(timestamp) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  function ratingCard(item, now) {
    if (item?.schedule) return item.schedule;
    const card = createEmptyCard(now, plain);
    if (!item?.due) return card;
    const level = Math.max(0, Math.min(5, item.level || 0));
    const interval = [5 / 1440, 1, 3, 7, 14, 30][level];
    return { ...card, due: item.due, last_review: Math.max(0, item.due - interval * day),
      state: level ? State.Review : State.Relearning, stability: level ? interval : .4,
      difficulty: level ? 5 : 6, reps: 1, lapses: Number(!level), scheduled_days: Math.floor(interval) };
  }

  function plain(card) {
    return { ...card, due: +card.due, last_review: card.last_review == null ? undefined : +card.last_review };
  }

  function stage(item) {
    if (item?.known) return "learned";
    if (item?.schedule) {
      return item.schedule.state === State.Review && item.schedule.scheduled_days >= 21 && (item.successes || 0) >= 3
        ? "learned" : "learning";
    }
    if (!item?.due) return "new";
    return item.level >= 4 ? "learned" : "learning";
  }

  function due(item) {
    return item?.schedule?.due ?? item?.due ?? 0;
  }

  function mistake(item) {
    return (item?.recovery ?? Number(Boolean(item?.due && !item.level && !item.schedule))) > 0;
  }

  function previews(item, now) {
    const record = scheduler.repeat(ratingCard(item, now), now);
    return Object.fromEntries(Object.entries(grades).map(([name, value]) => [name, +record[value].card.due]));
  }

  function grade(item, name, now) {
    const previous = ratingCard(item, now);
    const { card } = scheduler.next(previous, now, grades[name]);
    return { ...item, schedule: plain(card), first: item.first ?? (previous.state === State.New ? now : undefined),
      last: now, reviews: (item.reviews || 0) + 1, mistakes: (item.mistakes || 0) + Number(name === "again"),
      recovery: name === "again" ? 2 : Math.max(0, (item.recovery ?? Number(mistake(item))) - Number(name === "good" || name === "easy")),
      successes: name === "again" ? 0 : (item.successes || 0) + 1 };
  }

  function setKnown(item, known, now) {
    if (known || (!item.schedule && !item.due)) return { ...item, known };
    return { ...item, known: false, schedule: { ...ratingCard(item, now), due: now }, successes: 0 };
  }

  function pick(cards, progress, now, errorsOnly = false) {
    const today = localDay(now);
    const started = [...progress.values()].filter(item => item.first && localDay(item.first) === today).length;
    const reviews = [], unseen = [];
    for (const card of cards) {
      const item = progress.get(card.id);
      if (item?.known || (errorsOnly ? !mistake(item) : due(item) > now)) continue;
      (stage(item) === "new" ? unseen : reviews).push(card);
    }
    reviews.sort((a, b) => {
      const first = progress.get(a.id), second = progress.get(b.id);
      return Number(mistake(second)) - Number(mistake(first))
        || due(first) - due(second) || (second.mistakes || 0) - (first.mistakes || 0);
    });
    unseen.sort((a, b) => b.saved - a.saved);
    return [...reviews, ...unseen.slice(0, Math.max(0, newLimit - started))];
  }

  function interval(target, now) {
    const minutes = Math.max(1, Math.round((target - now) / 60_000));
    if (minutes < 60) return `${minutes} мин`;
    if (minutes < 1440) return `${Math.round(minutes / 60)} ч`;
    return `${Math.round(minutes / 1440)} дн.`;
  }

  const api = { grades, stage, due, mistake, previews, grade, setKnown, pick, interval, localDay, newLimit };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.KindleStudy = api;
})(globalThis, typeof module !== "undefined" && module.exports ? require("./fsrs.js") : globalThis.FSRS);
