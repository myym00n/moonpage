(() => {
  const panel = document.getElementById("offlinePanel");
  if (panel) {
    panel.hidden = false;
    const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
    document.getElementById("installGuide").hidden = Boolean(installed);
  }
  const status = document.getElementById("offlineStatus");
  const retry = document.getElementById("offlineRetry");
  if (retry) retry.onclick = () => location.reload();

  async function prepare() {
    if (!("serviceWorker" in navigator)) throw Error();
    const registration = await navigator.serviceWorker.register("./sw.js", {updateViaCache: "none"});
    if (!registration.active && registration.installing) {
      const worker = registration.installing;
      await new Promise((resolve, reject) => {
        function check() {
          if (worker.state === "activated") resolve();
          if (worker.state === "redundant") reject();
        }
        worker.addEventListener("statechange", check);
        check();
      });
    }
    const ready = await navigator.serviceWorker.ready;
    if (!status) return;
    const channel = new MessageChannel();
    const cached = await new Promise(resolve => {
      channel.port1.onmessage = event => resolve(event.data);
      ready.active.postMessage("offline-status", [channel.port2]);
    });
    if (!cached) throw Error();
    status.textContent = "✓ Готово к работе без интернета";
    retry.hidden = true;
  }
  function failed() {
    if (!status) return;
    status.textContent = "Офлайн-режим пока недоступен. Проверьте подключение и свободное место.";
    retry.hidden = false;
  }
  const timer = setTimeout(failed, 90000);
  prepare().catch(failed).finally(() => clearTimeout(timer));
})();
