// Theme cards (app icon, two-tone preview, name, description) and the Auto/Light/Dark
// choice, shared by Settings and the first-start guide.
function tinyThemeCards(modes, themes) {
  for (const input of modes.querySelectorAll("input")) {
    input.onchange = () => { if (input.checked) tinyThemes.setMode(input.value); };
  }
  for (const theme of tinyThemes.catalog) {
    const card = document.createElement("label");
    card.className = "theme-card";
    card.innerHTML = '<input type="radio" name="theme"><img class="theme-icon" alt=""><span class="theme-preview" aria-hidden="true"><span class="side"></span><span class="page"><b></b><b></b></span></span><span class="theme-text"><span class="theme-name"></span><span class="theme-description"></span></span>';
    const input = card.querySelector("input");
    input.value = theme.id;
    input.setAttribute("aria-label", theme.name);
    input.onchange = () => { if (input.checked) tinyThemes.select(theme.id); };
    card.querySelector(".theme-icon").src = `app-icons/${theme.id}.png`;
    card.querySelector(".theme-name").textContent = theme.name;
    if (theme.kind) {
      const kind = document.createElement("span");
      kind.className = "theme-kind";
      kind.textContent = theme.kind;
      card.querySelector(".theme-name").appendChild(kind);
    }
    card.querySelector(".theme-description").textContent = theme.description;
    themes.appendChild(card);
  }
  function updateThemes() {
    for (const input of modes.querySelectorAll("input")) input.checked = input.value === tinyThemes.mode;
    for (const card of themes.children) {
      const input = card.querySelector("input");
      input.checked = input.value === tinyThemes.current;
      tinyThemes.paint(card.querySelector(".theme-preview"), tinyThemes.catalog.find(t => t.id === input.value));
    }
  }
  window.addEventListener("themechange", updateThemes);
  updateThemes();
}
