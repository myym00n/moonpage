(() => {
  "use strict";
  const choices = { system: "Системная", light: "Светлая", moon: "Лунная", dark: "Тёмная" };
  const media = matchMedia("(prefers-color-scheme: dark)");
  let choice = "system";
  try { choice = localStorage.getItem("moonpage.theme") || "system"; } catch {}
  if (!Object.hasOwn(choices, choice)) choice = "system";

  function apply() {
    document.documentElement.dataset.theme = choice === "system" ? (media.matches ? "dark" : "light") : choice;
  }

  function fill(container = document) {
    for (const select of container.querySelectorAll("[data-theme-picker]")) {
      select.replaceChildren(...Object.entries(choices).map(([key, title]) => new Option(title, key)));
      select.value = choice;
    }
  }

  document.addEventListener("change", event => {
    if (!event.target.matches("[data-theme-picker]") || !Object.hasOwn(choices, event.target.value)) return;
    choice = event.target.value;
    try { localStorage.setItem("moonpage.theme", choice); } catch {}
    apply();
    fill();
  });
  if (media.addEventListener) media.addEventListener("change", apply);
  else media.addListener(apply);
  apply();
  fill();
  window.MoonpageTheme = { fill };
})();
