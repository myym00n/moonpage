"use strict";

async function openMoonpage() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const code = fragment.get("desktop");
  const next = fragment.get("next");
  if (location.hash) history.replaceState(null, "", "/");
  const response = code
    ? await fetch("/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      })
    : await fetch("/session");
  if (!response.ok) throw new Error("Session unavailable");
  if (["/kindle", "/learn/kindle", "/learn/notebook", "/learn/verbs"].includes(next)) {
    location.replace(next);
    return;
  }
  document.getElementById("startup").hidden = true;
  document.getElementById("modules").hidden = false;
}

openMoonpage().catch(() => {
  document.getElementById("startup").textContent = "Откройте Moonpage через значок в трее Windows.";
});
