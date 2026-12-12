const { invoke } = window.__TAURI__.core;
const $ = id => document.getElementById(id);
const settings = document.body;
if (/Mac/.test(navigator.platform)) {
  settings.classList.add("mac-titlebar");
  $("start-hidden-description").textContent = "Click TinyNotes in the Dock to bring the window back.";
}
// Startup: both saved per computer.
const startHidden = $("start-hidden"), startStickies = $("start-stickies");
invoke("get_startup").then(s => { startHidden.checked = s.hidden; startStickies.checked = s.stickies; })
  .catch(() => { startHidden.checked = false; startStickies.checked = true; });
for (const [input, key] of [[startHidden, "hidden"], [startStickies, "stickies"]]) {
  input.onchange = async () => {
    try { await invoke("set_startup", { [key]: input.checked }); }
    catch { input.checked = !input.checked; }
  };
}
for (const link of settings.querySelectorAll("[data-about-link]")) {
  link.onclick = async e => {
    e.preventDefault();
    const error = $(link.dataset.aboutLink === "agent-setup" ? "mcp-status" : "about-error");
    error.hidden = true;
    try { await invoke("open_about_link", { destination: link.dataset.aboutLink }); }
    catch (err) {
      error.textContent = `Couldn't open the link: ${String(err)}`;
      error.hidden = false;
    }
  };
}
const macKeyboard = /Mac|iPhone|iPad/.test(navigator.platform);
for (const key of settings.querySelectorAll("[data-key]")) {
  if (key.dataset.key === "sidebar") {
    key.textContent = macKeyboard ? "⌃" : "Shift";
    key.setAttribute("aria-label", macKeyboard ? "Control" : "Shift");
    continue;
  }
  const primary = key.dataset.key === "primary";
  key.textContent = primary ? (macKeyboard ? "⌘" : "Ctrl") : (macKeyboard ? "⌥" : "Alt");
  key.setAttribute("aria-label", primary ? (macKeyboard ? "Command" : "Control") : (macKeyboard ? "Option" : "Alt"));
}

tinyThemeCards($("appearance-modes"), $("themes"));
tinyAssistants.render($("assistants"), $("assistants-status"));

let mcpConfiguration = "";
invoke("app_info").then(info => {
  $("installed-version").textContent = `Version ${info.version}`;
  mcpConfiguration = JSON.stringify(info.mcp, null, 2);
  $("mcp-config").textContent = mcpConfiguration;
  $("copy-mcp").disabled = false;
}).catch(() => {
  $("installed-version").textContent = "Version unavailable";
  $("mcp-config").textContent = "Could not load the server configuration. Reopen Settings to try again.";
});
$("copy-mcp").onclick = async () => {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(mcpConfiguration);
    else {
      const range = document.createRange(); range.selectNodeContents($("mcp-config"));
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
      selection.removeAllRanges(); $("copy-mcp").focus();
    }
    $("mcp-status").textContent = "Configuration copied.";
  } catch { $("mcp-status").textContent = "Could not copy. Select the configuration above and copy it."; }
  $("mcp-status").hidden = false;
};
function showUpdate(status) {
  $("installed-version").textContent = `Version ${status.current_version}`;
  $("settings-download").hidden = !status.update_available;
  $("update-status").textContent = status.update_available ? `Version ${status.latest_version} is available.` : status.latest_version ? "You’re up to date." : "";
  $("update-status").hidden = !$("update-status").textContent;
}
async function checkUpdates(force) {
  $("check-updates").disabled = true;
  if (force) { $("update-status").textContent = "Checking…"; $("update-status").hidden = false; }
  try { showUpdate(await invoke("check_for_updates", { force })); }
  catch (err) { if (force) { $("update-status").textContent = String(err); $("update-status").hidden = false; } }
  finally { $("check-updates").disabled = false; }
}
$("check-updates").onclick = () => checkUpdates(true);
$("settings-download").onclick = async () => {
  try { await invoke("open_about_link", { destination: "releases" }); }
  catch (err) { $("update-status").textContent = `Couldn't open the download: ${String(err)}`; $("update-status").hidden = false; }
};
window.__TAURI__.event.listen("updates-changed", event => showUpdate(event.payload));
checkUpdates(false);

// Notes folder: the main window owns the picker, so it can open as a sheet there.
function showFolder(lib) {
  $("folder-path").textContent = lib?.chosen ? String(lib.root) : "No folder chosen";
  $("folder-path").title = lib?.chosen ? String(lib.root) : "";
  $("reveal-folder").hidden = !lib?.chosen;
}
const loadFolder = () => invoke("library_state").then(showFolder).catch(() => {});
loadFolder();
window.__TAURI__.event.listen("notes-changed", loadFolder);
$("reveal-folder").textContent = macKeyboard ? "Show in Finder" : /Win/.test(navigator.platform) ? "Show in File Explorer" : "Open folder";
$("change-folder").onclick = () => window.__TAURI__.event.emitTo("main", "menu", "change-folder");
$("reveal-folder").onclick = () => invoke("reveal_library").catch(() => {});

// The app and Help menus open Settings at a section.
function showSection(section) {
  settingsNav.show(section === "updates" ? "about" : section);
  if (section === "updates") checkUpdates(true);
}
if (location.hash) showSection(location.hash.slice(1));
window.__TAURI__.event.listen("settings-section", e => showSection(String(e.payload)));

document.addEventListener("keydown", async e => {
  if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w")) {
    e.preventDefault();
    try { await invoke("close_settings"); }
    catch (err) {
      $("about-error").textContent = `Couldn't close Settings: ${String(err)}`;
      $("about-error").hidden = false;
    }
  }
});
