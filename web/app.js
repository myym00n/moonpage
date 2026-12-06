"use strict";

const $ = id => document.getElementById(id);
const canvas = $("canvas");
const context = canvas.getContext("2d", { alpha: false });
const surface = $("surface");
const color = { blue: "#173dae", black: "#141c29", red: "#bd1f33" };
const gap = 24;
const pointers = new Map();
const committed = new Map();
const live = new Map();
const images = new Map();
const detailImages = new Map();
const tileSize = 384;
const clamp = (number, low, high) => Math.min(high, Math.max(low, number));

let role;
let socket;
let retry;
let mode = "pen";
let revision = 0;
let renderId = 0;
let change = 0;
let fileBusy = false;
let name = "";
let pages = [];
let total = 0;
let maxWidth = 0;
let view;
let selectedPage = 0;
let pendingPage = null;
let canRedo = false;
let focusInitialized = false;
let sidebarOpen = true;
let thumbnails = [];
let highlightedThumbnail;
let width = 0;
let height = 0;
let pixelRatio = 1;
let frame = 0;
let detailTimer = 0;
let viewPending = false;
let gesture;
let drawing;
let strokeCounter = 0;
const landscape = matchMedia("(orientation: landscape)");
const idPrefix = Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(36)).join("-");
let volumeKeysAvailable = /\bAndroid\b[^)]*;\s*wv\)/i.test(navigator.userAgent);

function status(text, error = false) {
  $("status").textContent = text;
  $("status").toggleAttribute("data-error", error);
}

function showPair(message = "") {
  window.moonpageSessionLost = true;
  $("work").hidden = true;
  $("desktopActions").hidden = true;
  $("modes").hidden = true;
  setFocus(false);
  updateVolumeHint();
  $("pairing").hidden = false;
  $("pin").value = "";
  $("pairError").textContent = message;
}

async function authenticate(code) {
  const response = await fetch("/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (response.status === 429) throw new Error("Слишком много попыток. Повторите через минуту.");
  if (response.status === 401) throw new Error("Код не подошёл. Сверьте его с кодом на ПК.");
  if (!response.ok) throw new Error("Не удалось подключиться к ПК.");
  return (await response.json()).role;
}

function startWorkspace(account) {
  window.moonpageSessionLost = false;
  role = account;
  focusInitialized = false;
  document.body.dataset.role = account;
  $("pairing").hidden = true;
  $("work").hidden = false;
  $("desktopActions").hidden = account !== "desktop";
  $("modes").hidden = account !== "phone";
  $("toggleSidebar").hidden = account !== "desktop";
  updateSidebar();
  $("emptyOpen").hidden = account !== "desktop";
  $("emptyTitle").textContent = account === "desktop" ? "Откройте PDF" : "Ожидаем документ";
  $("emptyText").textContent = account === "desktop"
    ? "Откройте документ, чтобы писать на нём с телефона."
    : "Откройте PDF в Moonpage на компьютере.";
  setMode("pen");
  connectSocket();
}

function connectSocket() {
  clearTimeout(retry);
  socket = new WebSocket(`ws://${location.host}/ws`);
  const current = socket;
  current.onopen = () => {
    status("Подключено");
    updateControls();
  };
  current.onmessage = event => receive(JSON.parse(event.data));
  current.onclose = async event => {
    if (socket !== current) return;
    live.clear();
    cancelInteraction(false);
    pendingPage = null;
    viewPending = false;
    queueFrame();
    updateControls();
    status("Связь потеряна. Переподключение…", true);
    if (event.code === 4000) {
      showPair("Подключение завершилось. Включите доступ по Wi-Fi на ПК, затем введите код.");
      return;
    }
    try {
      const session = await fetch("/session", { cache: "no-store" });
      if (session.status === 401) {
        if ($("connectDialog").open) $("connectDialog").close();
        showPair("Подключение завершилось. Введите код с компьютера.");
        return;
      }
    } catch {
    }
    retry = setTimeout(connectSocket, 1200);
  };
}

function connected() {
  return socket?.readyState === WebSocket.OPEN;
}

function send(type, data = {}) {
  if (connected()) socket.send(JSON.stringify({ type, rev: revision, ...data }));
}

function receive(message) {
  if (message.type === "network") {
    showNetwork(message);
    return;
  }
  if (message.type === "notice") {
    status(message.text, true);
    return;
  }
  if (message.type === "phones") {
    $("pinDisplay").textContent = message.pin;
    $("connectionCount").textContent = message.count ? "Телефон подключён" : "Телефон не подключён";
    return;
  }
  if (message.type === "document") {
    cancelInteraction(false);
    pendingPage = null;
    viewPending = false;
    const sameDocument = revision === message.rev;
    if (renderId !== message.render) {
      images.clear();
      detailImages.clear();
    }
    revision = message.rev;
    renderId = message.render;
    change = message.change;
    name = message.name;
    let top = 0;
    pages = message.pages.map(([w, h]) => {
      const page = { w, h, top, left: -w / 2 };
      top += h + gap;
      return page;
    });
    total = top - gap;
    maxWidth = pages.reduce((maximum, page) => Math.max(maximum, page.w), 0);
    view = message.view;
    selectedPage = message.page;
    canRedo = message.canRedo;
    committed.clear();
    live.clear();
    for (const stroke of message.strokes) committed.set(stroke.id, stroke);
    for (const stroke of message.live) live.set(stroke.id, stroke);
    $("docName").textContent = name;
    $("docName").hidden = !name;
    $("empty").hidden = Boolean(pages.length);
    $("toolbar").hidden = !pages.length;
    if (!sameDocument || !focusInitialized) {
      setFocus(landscape.matches);
      focusInitialized = true;
    }
    updateVolumeHint();
    refreshThumbnails();
    updateSidebar();
    updateControls();
    queueFrame();
    return;
  }
  if (message.rev !== revision) return;
  switch (message.type) {
    case "page":
      if (message.page !== selectedPage) {
        closeStroke(true);
        cancelInteraction();
        pendingPage = null;
        viewPending = false;
        centerPage(message.page, view.z);
      }
      break;
    case "start":
      live.set(message.stroke.id, message.stroke);
      break;
    case "points":
      live.get(message.id)?.points.push(...message.points);
      break;
    case "finish":
      live.delete(message.id);
      committed.set(message.id, message.stroke);
      change = message.change;
      canRedo = message.canRedo;
      paintThumbnail(message.stroke.page);
      break;
    case "cancel":
      live.delete(message.id);
      break;
    case "undo": {
      const stroke = committed.get(message.id);
      committed.delete(message.id);
      change = message.change;
      canRedo = message.canRedo;
      if (stroke) paintThumbnail(stroke.page);
      break;
    }
    case "redo":
      committed.set(message.stroke.id, message.stroke);
      change = message.change;
      canRedo = message.canRedo;
      paintThumbnail(message.stroke.page);
      break;
    case "saved":
      for (const id of message.ids) committed.delete(id);
      renderId = message.render;
      change = message.change;
      canRedo = message.canRedo;
      images.clear();
      detailImages.clear();
      refreshThumbnails();
      break;
  }
  updateControls();
  queueFrame();
}

function updateControls() {
  $("undo").disabled = !committed.size || !connected();
  $("redo").disabled = !canRedo || !connected();
  $("savePdf").disabled = fileBusy || !committed.size || !connected();
  $("savePdf").textContent = committed.size ? "Сохранить •" : "Сохранить";
  $("downloadCopy").disabled = fileBusy || !pages.length;
  $("choosePdf").disabled = $("emptyOpen").disabled = fileBusy || !connected();
  $("choosePdf").textContent = name ? "Выбрать другой PDF" : "Выбрать PDF";
  $("currentDocument").textContent = name || "PDF пока не открыт.";
  if (!view || !pages.length) return;
  $("pageCounter").textContent = `${selectedPage + 1} / ${pages.length}`;
  $("previous").disabled = selectedPage === 0 || !connected();
  $("next").disabled = selectedPage === pages.length - 1 || !connected();
  $("minus").disabled = view.z <= 1 || !connected();
  $("plus").disabled = (role === "desktop" && view.z >= 8) || !connected();
  $("fit").textContent = `${Math.round(view.z * 100)}%`;
  highlightThumbnail();
}

function setFocus(wanted) {
  const canFocus = role === "phone" && pages.length > 0 && !$("work").hidden;
  const focused = canFocus && wanted;
  const navigation = $("pageNavigation");
  const historyTools = $("historyControls");
  if (focused && navigation.parentElement !== $("focusControls")) {
    closeStroke(true);
    $("focusControls").prepend(navigation, historyTools);
  } else if (!focused && navigation.parentElement !== $("toolbar")) {
    closeStroke(true);
    $("toggleSidebar").after(navigation);
    $("toolbar").append(historyTools);
  }
  document.body.dataset.focus = String(focused);
  $("hidePanels").hidden = !canFocus;
  $("focusControls").hidden = !focused;
}

function updateSidebar() {
  const visible = role === "desktop" && pages.length > 0 && sidebarOpen;
  $("workspace").dataset.sidebar = String(visible);
  $("pageSidebar").hidden = !visible;
  $("toggleSidebar").setAttribute("aria-pressed", String(visible));
  if (visible) highlightThumbnail(true);
}

function refreshThumbnails() {
  if (role !== "desktop") return;
  const list = $("pageList");
  const items = document.createDocumentFragment();
  thumbnails = pages.map((page, index) => {
    const button = document.createElement("button");
    button.className = "thumbnail";
    button.type = "button";
    button.dataset.page = index;
    button.setAttribute("aria-label", `Страница ${index + 1}`);
    const preview = document.createElement("div");
    preview.className = "thumbnail-preview";
    const image = new Image();
    const factor = 220 / Math.max(page.w, page.h);
    image.width = Math.max(1, Math.round(page.w * factor));
    image.height = Math.max(1, Math.round(page.h * factor));
    image.loading = "lazy";
    image.decoding = "async";
    image.alt = "";
    image.src = `/page/${renderId}/${index}/220`;
    const label = document.createElement("span");
    label.textContent = index + 1;
    preview.append(image);
    button.append(preview, label);
    items.append(button);
    return { button, preview, image };
  });
  highlightedThumbnail = undefined;
  list.replaceChildren(items);
  const withInk = new Set(Array.from(committed.values(), stroke => stroke.page));
  for (const index of withInk) paintThumbnail(index);
  highlightThumbnail();
}

function highlightThumbnail(forceScroll = false) {
  const current = thumbnails[selectedPage]?.button;
  if (current === highlightedThumbnail && !forceScroll) return;
  highlightedThumbnail?.removeAttribute("aria-current");
  highlightedThumbnail = current;
  current?.setAttribute("aria-current", "page");
  if (!$("pageSidebar").hidden) current?.scrollIntoView({ block: "nearest" });
}

function paintThumbnail(index) {
  const thumbnail = thumbnails[index];
  if (!thumbnail) return;
  const strokes = [...committed.values()].filter(stroke => stroke.page === index);
  if (!strokes.length) {
    thumbnail.ink?.remove();
    thumbnail.ink = undefined;
    return;
  }
  const { image } = thumbnail;
  const w = Number(image.getAttribute("width"));
  const h = Number(image.getAttribute("height"));
  if (!thumbnail.ink) {
    thumbnail.ink = document.createElement("canvas");
    thumbnail.ink.width = w;
    thumbnail.ink.height = h;
    thumbnail.preview.append(thumbnail.ink);
  }
  const layer = thumbnail.ink.getContext("2d");
  layer.clearRect(0, 0, w, h);
  for (const stroke of strokes) {
    paintStroke(stroke, 0, 0, w, h, w / pages[index].w, layer);
  }
}

function setMode(next) {
  if (next !== "pen" && next !== "navigate") return;
  if (mode !== next) {
    closeStroke(true);
    pointers.clear();
    gesture = undefined;
  }
  mode = next;
  document.body.dataset.mode = mode;
  $("pens").hidden = mode === "navigate";
  for (const button of document.querySelectorAll("button[data-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
  $("gestureHint").textContent = role === "desktop"
    ? "Колесо прокручивает · Ctrl + колесо меняет масштаб"
    : mode === "pen" ? "Пишите пальцем или стилусом" : "Два пальца прокручивают · щипок меняет масштаб";
}

function updateVolumeHint() {
  const hint = $("volumeHint");
  hint.hidden = role !== "phone" || !volumeKeysAvailable || $("work").hidden || !pages.length;
  const angle = (screen.orientation?.angle ?? window.orientation ?? 0) + 360;
  hint.dataset.edge = landscape.matches
    ? (angle % 360 === 270 ? "bottom" : "top")
    : (angle % 360 === 180 ? "left" : "right");
}

window.listPadSetMode = next => {
  volumeKeysAvailable = true;
  setMode(next);
  updateVolumeHint();
};

function pageAt(cy) {
  for (let i = 0; i < pages.length - 1; i++) {
    if (cy < pages[i].top + pages[i].h + gap / 2) return i;
  }
  return pages.length - 1;
}

function baseScale() {
  if (!pages.length) return 1;
  const first = pages[0];
  return Math.max(.001, Math.min((width - 22) / first.w, (height - 22) / first.h));
}

function geometry(state = view) {
  const scale = baseScale() * state.z;
  return { scale, x: width / 2 - state.cx * scale, y: height / 2 - state.cy * scale };
}

function position(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  return [clientX - rect.left, clientY - rect.top];
}

function worldAt(x, y, state = view) {
  const transform = geometry(state);
  return [(x - transform.x) / transform.scale, (y - transform.y) / transform.scale];
}

function zoomLevel(z) {
  if (role === "desktop") return clamp(z, 1, 8);
  return Number.isFinite(z * Math.max(1, maxWidth, total) * baseScale()) ? Math.max(1, z) : view.z;
}

function moveView(cx, cy, z, scrolling = false) {
  const scale = baseScale() * z;
  const oldY = view.cy;
  const vertical = Math.max(0, Math.min(total / 2, (height / 2 - 11) / scale));
  const horizontal = Math.max(0, maxWidth / 2 - (width / 2 - 11) / scale);
  view = { cx: clamp(cx, -horizontal, horizontal), cy: clamp(cy, vertical, total - vertical), z };
  if (scrolling && Math.abs(view.cy - oldY) > 1e-8) selectPage(pageAt(view.cy));
  viewPending = true;
  if (role === "phone") {
    clearTimeout(detailTimer);
    detailTimer = setTimeout(() => {
      detailTimer = 0;
      queueFrame();
    }, 140);
  }
  updateControls();
  queueFrame();
}

function selectPage(index) {
  if (index !== selectedPage) pendingPage = index;
  selectedPage = index;
}

function centerPage(index, zoom) {
  const page = pages[index];
  selectedPage = index;
  view = { cx: 0, cy: page.top + page.h / 2, z: zoom };
}

function goPage(index, zoom = view?.z) {
  if (!view || !connected() || !pages.length) return;
  closeStroke(true);
  index = clamp(index, 0, pages.length - 1);
  selectPage(index);
  centerPage(index, zoom);
  viewPending = true;
  updateControls();
  queueFrame();
}

function zoomAt(z, x = width / 2, y = height / 2) {
  if (!view || !connected()) return;
  const [wx, wy] = worldAt(x, y);
  z = zoomLevel(z);
  const scale = baseScale() * z;
  moveView(wx - (x - width / 2) / scale, wy - (y - height / 2) / scale, z);
}

function pageImage(index, resolution) {
  return getImage(images, 28, `/page/${renderId}/${index}/${resolution}`);
}

function getImage(cache, limit, path, load = true) {
  const cached = cache.get(path);
  if (cached) {
    cache.delete(path);
    cache.set(path, cached);
    return cached;
  }
  if (!load) return;
  const image = new Image();
  image.onload = queueFrame;
  image.src = path;
  cache.set(path, image);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return image;
}

function paintDetail(index, page, left, top, scale) {
  const level = Math.min(10, Math.floor(Math.log2(scale * pixelRatio)));
  if (level < 1 || Math.max(page.w, page.h) * 2 ** level <= 2400) return;
  const side = tileSize / (2 ** level);
  const size = side * scale;
  const firstColumn = Math.max(0, Math.floor(-left / size));
  const firstRow = Math.max(0, Math.floor(-top / size));
  const lastColumn = Math.min(Math.ceil(page.w / side), Math.ceil((width - left) / size));
  const lastRow = Math.min(Math.ceil(page.h / side), Math.ceil((height - top) / size));
  for (let row = firstRow; row < lastRow; row++) {
    for (let column = firstColumn; column < lastColumn; column++) {
      const path = `/detail/${renderId}/${index}/${level}/${column}/${row}`;
      const image = getImage(detailImages, 48, path, !detailTimer);
      if (image?.naturalWidth) {
        const w = Math.min(side, page.w - column * side) * scale;
        const h = Math.min(side, page.h - row * side) * scale;
        context.drawImage(image, left + column * size, top + row * size, w, h);
      }
    }
  }
}

function queueFrame() {
  if (!frame) frame = requestAnimationFrame(renderFrame);
}

function renderFrame() {
  frame = 0;
  if (gesture?.pending) applyGesture();
  flushPoints();
  if (viewPending) {
    viewPending = false;
    send("view", pendingPage === null ? view : { ...view, page: pendingPage });
    pendingPage = null;
  }
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  context.fillStyle = "#0c1525";
  context.fillRect(0, 0, width, height);
  if (!view || !width || !height) return;

  const { scale, x, y } = geometry();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const left = x + page.left * scale;
    const top = y + page.top * scale;
    const w = page.w * scale;
    const h = page.h * scale;
    if (left > width || left + w < 0 || top > height || top + h < 0) continue;
    context.fillStyle = "white";
    context.fillRect(left, top, w, h);
    if (Math.max(w, h) < 6) continue;
    const base = pageImage(i, 1400);
    if (base.naturalWidth) context.drawImage(base, left, top, w, h);
    if (Math.max(w, h) * pixelRatio > 1500) {
      const high = pageImage(i, 2400);
      if (high.naturalWidth) context.drawImage(high, left, top, w, h);
    }
    if (role === "phone") paintDetail(i, page, left, top, scale);
    context.save();
    context.beginPath();
    context.rect(left, top, w, h);
    context.clip();
    for (const collection of [committed, live]) {
      for (const stroke of collection.values()) {
        if (stroke.page === i) paintStroke(stroke, left, top, w, h, scale);
      }
    }
    context.restore();
  }
}

function paintStroke(stroke, left, top, w, h, scale, target = context) {
  const [first, ...rest] = stroke.points;
  if (!first) return;
  const size = stroke.width * scale;
  target.beginPath();
  target.strokeStyle = target.fillStyle = color[stroke.color];
  target.lineWidth = size;
  target.lineCap = target.lineJoin = "round";
  const x = left + first[0] * w;
  const y = top + first[1] * h;
  if (rest.length === 0) {
    target.arc(x, y, size / 2, 0, 2 * Math.PI);
    target.fill();
    return;
  }
  target.moveTo(x, y);
  for (const [px, py] of rest) target.lineTo(left + px * w, top + py * h);
  target.stroke();
}

function fitCanvas() {
  const rect = surface.getBoundingClientRect();
  width = rect.width;
  height = rect.height;
  pixelRatio = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.max(1, Math.round(width * pixelRatio));
  canvas.height = Math.max(1, Math.round(height * pixelRatio));
  cancelInteraction();
  queueFrame();
}

function inkPoint(clientX, clientY, index) {
  const page = pages[index];
  const [wx, wy] = worldAt(...position(clientX, clientY));
  return [clamp((wx - page.left) / page.w, 0, 1), clamp((wy - page.top) / page.h, 0, 1)];
}

function startStroke(event) {
  if (drawing) return;
  const [wx, wy] = worldAt(...position(event.clientX, event.clientY));
  const page = pages.findIndex(box => wx >= box.left && wx <= -box.left && wy >= box.top && wy <= box.top + box.h);
  if (page === -1) return;
  const id = `${idPrefix}-${(++strokeCounter).toString(36)}`;
  const stroke = {
    id, page, color: $("color").value, width: Number($("width").value),
    points: [inkPoint(event.clientX, event.clientY, page)],
  };
  drawing = { pointer: event.pointerId, stroke, pending: [] };
  live.set(id, stroke);
  canvas.setPointerCapture(event.pointerId);
  send("start", stroke);
  queueFrame();
}

function addPoint(event) {
  const { stroke, pending } = drawing;
  if (stroke.points.length >= 20000) return;
  const point = inkPoint(event.clientX, event.clientY, stroke.page);
  const last = stroke.points[stroke.points.length - 1];
  if (point[0] === last[0] && point[1] === last[1]) return;
  stroke.points.push(point);
  pending.push(point);
}

function flushPoints() {
  if (!drawing) return;
  const { stroke, pending } = drawing;
  while (pending.length) {
    send("points", { id: stroke.id, points: pending.splice(0, 128) });
  }
}

function closeStroke(finish, transmit = true) {
  if (!drawing) return;
  const id = drawing.stroke.id;
  if (transmit) {
    if (finish) flushPoints();
    send(finish ? "finish" : "cancel", { id });
  }
  if (!finish || !transmit) live.delete(id);
  drawing = undefined;
  queueFrame();
}

function cancelInteraction(transmit = true) {
  closeStroke(false, transmit);
  pointers.clear();
  gesture = undefined;
}

function touchingPair() {
  const [a, b] = pointers.values();
  return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, span: Math.hypot(a[0] - b[0], a[1] - b[1]) };
}

function startGesture() {
  const pair = touchingPair();
  gesture = { start: pair, anchor: worldAt(pair.x, pair.y), z: view.z, kind: "", pending: false };
}

function applyGesture() {
  gesture.pending = false;
  if (pointers.size !== 2) return;
  const { x, y, span } = touchingPair();
  const { start, anchor, z } = gesture;
  const movement = Math.hypot(x - start.x, y - start.y);
  const change = Math.abs(span - start.span);
  if (!gesture.kind) {
    if (change > Math.max(8, start.span * .06) && change > movement * .85) gesture.kind = "pinch";
    else if (movement > 8) gesture.kind = "pan";
    else return;
  }
  const zoom = gesture.kind === "pinch" ? zoomLevel(z * span / Math.max(start.span, 12)) : z;
  const scale = baseScale() * zoom;
  moveView(anchor[0] - (x - width / 2) / scale, anchor[1] - (y - height / 2) / scale, zoom, gesture.kind === "pan");
}

canvas.addEventListener("pointerdown", event => {
  if (!view || !connected() || event.button !== 0) return;
  if (mode === "pen") {
    if (event.pointerType === "pen" && drawing?.pointer !== event.pointerId) closeStroke(false);
    startStroke(event);
    return;
  }
  if (event.pointerType !== "touch" || pointers.size >= 2) return;
  pointers.set(event.pointerId, position(event.clientX, event.clientY));
  canvas.setPointerCapture(event.pointerId);
  if (pointers.size === 2) startGesture();
});

canvas.addEventListener("pointermove", event => {
  if (drawing?.pointer === event.pointerId) {
    const samples = event.getCoalescedEvents?.();
    for (const sample of samples?.length ? samples : [event]) addPoint(sample);
    queueFrame();
  }
  if (!pointers.has(event.pointerId)) return;
  pointers.set(event.pointerId, position(event.clientX, event.clientY));
  if (gesture) {
    gesture.pending = true;
    queueFrame();
  }
});

function endPointer(event) {
  if (drawing?.pointer === event.pointerId) {
    const finish = event.type === "pointerup";
    if (finish) addPoint(event);
    closeStroke(finish);
  }
  if (!pointers.has(event.pointerId)) return;
  if (gesture?.pending && event.type === "pointerup") applyGesture();
  pointers.delete(event.pointerId);
  gesture = undefined;
}

for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  canvas.addEventListener(type, endPointer);
}

canvas.addEventListener("wheel", event => {
  if (!view || !connected() || drawing) return;
  event.preventDefault();
  const units = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? height : 1;
  if (event.ctrlKey || event.metaKey) {
    zoomAt(view.z * Math.exp(-event.deltaY * units / 400), ...position(event.clientX, event.clientY));
  } else {
    const scale = geometry().scale;
    moveView(view.cx + event.deltaX * units / scale, view.cy + event.deltaY * units / scale, view.z, event.deltaY !== 0);
  }
}, { passive: false });

surface.addEventListener("contextmenu", event => event.preventDefault());
new ResizeObserver(fitCanvas).observe(surface);
window.addEventListener("blur", () => cancelInteraction());

function updateQr() {
  const selected = $("addressList").value;
  if (selected) $("qr").src = `/qr/${new URL(selected).hostname}?t=${Date.now()}`;
  else $("qr").removeAttribute("src");
}

function showNetwork(message) {
  $("pinDisplay").textContent = message.pin;
  const list = $("addressList");
  const previous = list.value;
  list.replaceChildren(...message.addresses.map(address => new Option(address, address)));
  if (message.addresses.includes(previous)) list.value = previous;
  const enabled = message.addresses.length > 0;
  $("addressBlock").hidden = !enabled;
  $("networkActions").hidden = !message.enabled;
  $("networkOn").hidden = message.enabled;
  $("rememberNetwork").checked = message.remember === true;
  $("forgetPhone").hidden = !message.paired;
  updateQr();
}

async function setNetwork(on) {
  const button = $(on ? "networkOn" : "networkOff");
  button.disabled = true;
  const error = $("networkError");
  error.hidden = true;
  try {
    const response = await fetch("/network", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on, remember: $("rememberNetwork").checked && on }),
    });
    if (!response.ok) throw new Error("Не удалось изменить доступ по Wi-Fi.");
    const network = await response.json();
    showNetwork(network);
    if (on && !network.addresses.length) throw new Error("ПК не найден в локальной сети. Проверьте подключение к Wi-Fi.");
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function openPdf() {
  if (fileBusy) return;
  const discard = committed.size > 0;
  if (discard && !confirm("В текущем PDF есть несохранённые штрихи. Продолжить выбор другого файла?")) return;
  $("documentDialog").close();
  fileBusy = true;
  updateControls();
  status("Выберите PDF в окне Windows…");
  try {
    const response = await fetch("/choose-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ discard, rev: revision, change }),
    });
    if (!response.ok) throw new Error(await response.text());
    status((await response.json()).opened ? "Документ открыт" : "Выбор PDF завершён");
  } catch (error) {
    status(error.message || "Не удалось открыть PDF.", true);
  } finally {
    fileBusy = false;
    updateControls();
  }
}

async function saveOriginal() {
  if (fileBusy || !committed.size) return;
  fileBusy = true;
  updateControls();
  status("Сохраняем исходный PDF…");
  try {
    const response = await fetch(`/save-source?rev=${revision}`, { method: "POST" });
    if (!response.ok) throw new Error(await response.text());
    status((await response.json()).written ? "Исходный PDF сохранён" : "Изменений для сохранения нет");
  } catch (error) {
    status(error.message || "Не удалось сохранить исходный PDF.", true);
  } finally {
    fileBusy = false;
    updateControls();
  }
}

async function download() {
  if (fileBusy) return;
  $("documentDialog").close();
  fileBusy = true;
  updateControls();
  status("Готовим PDF…");
  try {
    const response = await fetch(`/save?rev=${revision}`, { cache: "no-store" });
    if (!response.ok) throw new Error(response.status === 400 ? await response.text() : "Не удалось сохранить PDF.");
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    const encodedName = response.headers.get("Content-Disposition")?.split("UTF-8''")[1];
    anchor.download = encodedName ? decodeURIComponent(encodedName) : "заполнено.pdf";
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    status("Копия отправлена в загрузки");
  } catch (error) {
    status(error.message, true);
  } finally {
    fileBusy = false;
    updateControls();
  }
}

$("pairForm").addEventListener("submit", async event => {
  event.preventDefault();
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  $("pairError").textContent = "";
  try {
    startWorkspace(await authenticate($("pin").value));
  } catch (error) {
    $("pairError").textContent = error.message;
  } finally {
    if (submit) submit.disabled = false;
  }
});

for (const button of document.querySelectorAll("button[data-mode]")) {
  button.onclick = () => setMode(button.dataset.mode);
}
$("openMenu").onclick = () => $("documentDialog").showModal();
$("closeDocumentMenu").onclick = () => $("documentDialog").close();
$("choosePdf").onclick = $("emptyOpen").onclick = openPdf;
$("savePdf").onclick = saveOriginal;
$("downloadCopy").onclick = download;
$("hidePanels").onclick = () => setFocus(true);
$("showPanels").onclick = () => setFocus(false);
landscape.addEventListener("change", () => {
  setFocus(landscape.matches);
  updateVolumeHint();
});
screen.orientation?.addEventListener("change", updateVolumeHint);
$("connectPhone").onclick = () => { $("connectDialog").showModal(); updateQr(); };
$("closeDialog").onclick = () => $("connectDialog").close();
$("networkOn").onclick = () => setNetwork(true);
$("networkOff").onclick = () => setNetwork(false);
$("addressList").onchange = updateQr;
async function resetPairing(forget) {
  try {
    const response = await fetch("/disconnect", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ forget }),
    });
    if (!response.ok) throw new Error();
    showNetwork(await response.json());
  } catch {
    status("Не удалось обновить сопряжение. Проверьте соединение.", true);
  }
}
$("forgetPhone").onclick = () => resetPairing(true);
$("resetPairing").onclick = () => resetPairing(false);
$("rememberNetwork").onchange = async () => {
  if (!$("networkOn").hidden) return;
  const response = await fetch("/network", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ remember: $("rememberNetwork").checked }),
  }).catch(() => null);
  if (response?.ok) showNetwork(await response.json());
  else status("Не удалось сохранить настройку Wi-Fi.", true);
};
$("previous").onclick = () => goPage(selectedPage - 1);
$("next").onclick = () => goPage(selectedPage + 1);
$("fit").onclick = () => goPage(selectedPage, 1);
$("plus").onclick = () => zoomAt(view.z * 1.4);
$("minus").onclick = () => zoomAt(view.z / 1.4);
$("undo").onclick = () => send("undo");
$("redo").onclick = () => send("redo");
$("toggleSidebar").onclick = () => {
  sidebarOpen = !sidebarOpen;
  updateSidebar();
};
$("pageList").onclick = event => {
  const thumbnail = event.target.closest("button[data-page]");
  if (thumbnail) goPage(Number(thumbnail.dataset.page));
};

window.addEventListener("keydown", event => {
  if (role === "desktop" && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (connected()) saveOriginal();
  }
});

async function initialize() {
  try {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const key = fragment.get("desktop");
    if (fragment.has("moonpage")) history.replaceState(null, "", "/");
    if (key) {
      history.replaceState(null, "", "/");
      startWorkspace(await authenticate(key));
      return;
    }
    const response = await fetch("/session", { cache: "no-store" });
    if (response.ok) {
      startWorkspace((await response.json()).role);
    } else {
      showPair();
    }
  } catch {
    showPair("Не удалось связаться с ПК. Проверьте, запущен ли Moonpage.");
  }
}

initialize();
