(() => {
  "use strict";
  const choices = { paper: "Чёрное на белом", ink: "Белое на чёрном", moon: "Цветная · Лунная" };
  const nativeChoice = window.VerbAndroid?.themeChoice?.();
  let choice = nativeChoice;
  try { if (!choice) choice = localStorage.getItem("moonpage.theme"); } catch {}
  if (!Object.hasOwn(choices, choice)) {
    const dark = choice === "dark" || (choice !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
    choice = dark ? "ink" : "paper";
    try { localStorage.setItem("moonpage.theme", choice); } catch {}
  }
  if (!nativeChoice) window.VerbAndroid?.initializeTheme?.(choice);

  function apply() {
    document.documentElement.dataset.theme = choice;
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
  apply();
  fill();
  window.MoonpageTheme = {
    setForMobile(theme) {
      if (!Object.hasOwn(choices, theme)) return;
      choice = theme;
      apply();
    },
  };
})();
