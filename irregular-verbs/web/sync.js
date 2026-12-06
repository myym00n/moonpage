"use strict";

const $ = id => document.getElementById(id);
const bridge = window.VerbAndroid;
const status = message => { $("status").textContent = message; };
let timer;

$("home").onclick = () => { if (bridge) bridge.closeKindle(); else location.href = "/"; };
$("desktop").hidden = Boolean(bridge);
$("phone").hidden = !bridge;
$("scan").onclick = () => bridge.scanKindle();

async function poll() {
  try {
    const response = await fetch("progress", { cache: "no-store" });
    if (!response.ok) throw new Error("Связь с Moonpage на компьютере прервалась.");
    const result = await response.json();
    if (result.phone) {
      await MoonpageSync.apply(result.phone);
      status("Прогресс объединён. Можно вернуться к тренировкам.");
      $("codes").replaceChildren();
      $("create").disabled = false;
      return;
    }
    if (!result.active) {
      status("Срок действия QR закончился. Чтобы продолжить, создайте новый код.");
      $("codes").replaceChildren();
      $("create").disabled = false;
      return;
    }
  } catch (failure) {
    status(failure.message);
    $("create").disabled = false;
    return;
  }
  timer = setTimeout(poll, 1200);
}

$("create").onclick = async () => {
  clearTimeout(timer);
  $("create").disabled = true;
  $("codes").replaceChildren();
  status("Готовим QR…");
  try {
    const response = await fetch("progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(await MoonpageSync.snapshot())
    });
    if (!response.ok) throw new Error(await response.text());
    const offer = await response.json();
    $("codes").replaceChildren(...offer.links.map((link, index) => {
      const figure = document.createElement("figure");
      const qr = document.createElement("img");
      qr.src = "/kindle/qr/" + index;
      qr.alt = "QR-код синхронизации";
      const caption = document.createElement("figcaption");
      caption.textContent = new URL(link).hostname;
      figure.append(qr, caption);
      return figure;
    }));
    status("Ожидаем телефон…");
    poll();
  } catch (error) {
    status(error.message);
    $("create").disabled = false;
  }
};

window.syncOffer = async link => {
  $("scan").disabled = true;
  status("Передаём прогресс…");
  try { bridge.syncProgress(link, JSON.stringify(await MoonpageSync.snapshot())); }
  catch (error) { window.syncReceived(error.message); }
};

window.syncReceived = async error => {
  try {
    if (error) throw new Error(error);
    const response = await fetch("incoming-progress", { cache: "no-store" });
    if (!response.ok) throw new Error("Прогресс с компьютера недоступен.");
    await MoonpageSync.apply(await response.json());
    status("Прогресс объединён. Можно вернуться к тренировкам.");
  } catch (failure) {
    status(failure.message);
  } finally { $("scan").disabled = false; }
};
