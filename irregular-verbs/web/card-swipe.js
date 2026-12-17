(function (root) {
  "use strict";
  const threshold = width => Math.max(40, Math.min(74, width * .23));
  const activeStages = new WeakMap();
  let viewportFrame, viewportWidth, viewportHeight;

  function refreshViewport() {
    if (viewportFrame != null || !root.document) return;
    viewportFrame = root.requestAnimationFrame(() => {
      viewportFrame = null;
      const viewport = root.visualViewport;
      const height = Math.floor(viewport && viewport.scale === 1 ? Math.min(viewport.height, root.innerHeight) : root.innerHeight);
      const width = root.innerWidth;
      if (!height || !width || (width === viewportWidth && height === viewportHeight)) return;
      const element = root.document.documentElement;
      element.style.setProperty("--study-viewport-height", height + "px");
      element.toggleAttribute("data-short-study", height < 570);
      viewportWidth = width;
      viewportHeight = height;
      for (const stage of root.document.querySelectorAll("[data-swipe-pointer]")) activeStages.get(stage)?.();
    });
  }

  function target(dx, dy, lower) {
    if (dy < -16) lower = false;
    if (dy > 16) lower = true;
    return (dx < 0 ? 0 : 2) + Number(lower);
  }

  function bind(stage) {
    const face = stage.querySelector("[data-swipe-face]");
    const options = [...stage.querySelectorAll("[data-swipe-option]")];
    let active;
    function highlight(index = -1) {
      options.forEach((option, i) => option.toggleAttribute("data-active", i === index));
    }
    function reset() {
      const pointer = active?.pointer;
      active = null;
      delete stage.dataset.dragging;
      delete stage.dataset.ready;
      delete stage.dataset.swipePointer;
      face.style.removeProperty("--drag-x");
      face.style.removeProperty("--drag-y");
      face.style.removeProperty("--drag-angle");
      highlight();
      if (pointer != null && face.hasPointerCapture(pointer)) face.releasePointerCapture(pointer);
    }
    function move(event) {
      if (active?.pointer !== event.pointerId) return;
      const dx = event.clientX - active.x;
      const dy = event.clientY - active.y;
      if (!active.drag && Math.abs(dx) >= 9 && Math.abs(dx) >= Math.abs(dy) * .70) {
        active.drag = true;
        stage.dataset.dragging = "";
      }
      if (!active.drag) return;
      // Follow a vertical reversal even if the drag started near an edge.
      const index = target(dx, event.clientY - active.anchorY, active.lower);
      active.lower = index % 2 === 1;
      active.anchorY = active.lower ? Math.max(active.anchorY, event.clientY) : Math.min(active.anchorY, event.clientY);
      const distance = Math.abs(dx);
      const limit = threshold(active.width);
      active.ready = distance >= limit || (active.ready && distance >= limit - 8 && active.side === Math.sign(dx));
      active.side = Math.sign(dx);
      active.index = index;
      stage.toggleAttribute("data-ready", active.ready);
      const shift = Math.max(-120, Math.min(120, dx * .75));
      face.style.setProperty("--drag-x", shift + "px");
      face.style.setProperty("--drag-y", Math.max(-38, Math.min(38, dy * .4)) + "px");
      face.style.setProperty("--drag-angle", (shift / 22) + "deg");
      highlight(Math.abs(dx) >= 12 ? index : -1);
    }
    face.addEventListener("pointerdown", event => {
      if (active || stage.dataset.swipe !== "on" || !event.isPrimary || event.button !== 0 ||
          event.target.closest("button, a, input, select, textarea, summary, details, [contenteditable]")) return;
      const rect = face.getBoundingClientRect();
      active = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
        width: rect.width, anchorY: event.clientY, lower: event.clientY >= rect.top + rect.height / 2, drag: false };
      stage.dataset.swipePointer = "";
      face.setPointerCapture(event.pointerId);
    });
    face.addEventListener("pointermove", move);
    face.addEventListener("pointerup", event => {
      if (active?.pointer !== event.pointerId) return;
      move(event);
      const option = active.ready ? options[active.index] : null;
      reset();
      if (!option || option.disabled || stage.dataset.swipe !== "on") return;
      try {
        if (root.VerbAndroid?.hapticSwipe) root.VerbAndroid.hapticSwipe();
        else root.navigator?.vibrate?.(16);
      } catch {}
      option.click();
    });
    for (const type of ["pointercancel", "lostpointercapture"]) face.addEventListener(type, event => {
      if (active?.pointer === event.pointerId) reset();
    });
    activeStages.set(stage, reset);
    return { enable(on) { reset(); stage.dataset.swipe = on ? "on" : "off"; } };
  }

  if (root.document) {
    root.addEventListener("resize", refreshViewport);
    root.addEventListener("pageshow", refreshViewport);
    root.visualViewport?.addEventListener("resize", refreshViewport);
    refreshViewport();
  }
  const api = { bind, threshold, target, refreshViewport };
  if (typeof module !== "undefined") module.exports = api;
  root.CardSwipe = api;
})(globalThis);
