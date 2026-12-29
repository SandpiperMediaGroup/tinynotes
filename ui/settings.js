const { invoke } = window.__TAURI__.core;
const $ = id => document.getElementById(id);
const settings = document.body;
// macOS has no TinyNotes tray icon; the Dock brings the window back.
const mac = /Mac/.test(navigator.platform);
if (mac) {
  settings.classList.add("mac-titlebar");
  $("show-tray-setting").hidden = true;
}
// General: saved per computer.
for (const [id, get, set] of [["show-tray", "get_show_tray", "set_show_tray"], ["open-at-start", "get_open_at_start", "set_open_at_start"]]) {
  const input = $(id);
  invoke(get).then(on => { input.checked = on; }).catch(() => { input.checked = true; });
  input.onchange = async () => {
    try { await invoke(set, { on: input.checked }); }
    catch { input.checked = !input.checked; }
  };
}
// Recording: which microphone, and the speech model transcripts need.
{
  const mic = $("microphone"), status = $("speech-status"), action = $("speech-action"), locate = $("speech-locate"), problem = $("recording-error");
  const failed = err => { problem.textContent = String(err || ""); problem.hidden = !err; };
  invoke("microphones").then(({ chosen, all }) => {
    for (const m of all) mic.add(new Option(m.name, m.id));
    if (chosen && !all.some(m => m.id === chosen)) mic.add(new Option("Not connected", chosen));
    mic.value = chosen || "";
  }).catch(() => {});
  let before = "";
  mic.onfocus = () => { before = mic.value; };
  mic.onchange = () => invoke("set_microphone", { id: mic.value || null }).then(() => { before = mic.value; failed(""); }, err => { mic.value = before; failed(err); });
  const showSpeech = s => {
    const name = `${s.name}, ${Math.round(s.size / 1e7) * 10} MB`;
    status.textContent = !s.available ? "Not available on this computer" : s.downloading ? `Downloading, ${Math.floor(s.progress * 100)}%` : s.located ? `${s.name}, from “${s.located}”` : name;
    action.hidden = !s.available;
    action.textContent = s.downloading ? "Cancel" : s.located ? "Stop using" : s.installed ? "Remove" : "Download";
    action.onclick = () => invoke(s.downloading ? "cancel_download" : s.installed ? "remove_model" : "download_model").then(() => failed(""), failed);
    locate.hidden = !s.available || s.downloading || s.installed;
    if (!s.downloading) failed(s.error);
  };
  locate.onclick = () => { failed(""); invoke("locate_model").catch(failed); };
  invoke("speech_state").then(showSpeech).catch(() => {});
  window.__TAURI__.event.listen("speech", e => showSpeech(e.payload));

  // The hotkeys: press "Choose keys", then the keys.
  const NAMES = mac ? { Control: "⌃", Alt: "⌥", Shift: "⇧", Super: "⌘" } : { Control: "Ctrl", Super: "Win" };
  const readable = k => k.split("+").map(p => NAMES[p] || p.replace(/^(Key|Digit)(?=.$)/, "").replace(/^Arrow/, "")).join(mac ? " " : " + ");
  for (const [id, command] of [["hotkey", "record_hotkey"], ["snip-hotkey", "snip_hotkey"]]) {
    const keys = $(id), set = $(`${id}-set`), off = $(`${id}-off`);
    let current = null, listening = false;
    const showKeys = held => {
      keys.textContent = listening ? held || "Press the keys" : current ? readable(current) : "Off";
      set.textContent = listening ? "Cancel" : current ? "Change" : "Choose keys";
      off.hidden = listening || !current;
    };
    const listenForKeys = on => { listening = on; showKeys(); };
    const save = k => invoke(`set_${command}`, { keys: k }).then(() => { current = k; failed(""); }, failed).then(() => listenForKeys(false));
    invoke(command).then(k => { current = k; showKeys(); }).catch(() => {});
    showKeys();
    set.onclick = () => { failed(""); listenForKeys(!listening); };
    set.onblur = () => { if (listening) listenForKeys(false); };
    off.onclick = () => save(null);
    document.addEventListener("keydown", e => {
      if (!listening) return;
      e.preventDefault(); e.stopImmediatePropagation();
      const held = [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Super"].filter(Boolean);
      if (e.key === "Escape" && !held.length) return listenForKeys(false);
      if (/^(Control|Alt|Shift|Meta|OS)/.test(e.code) || !e.code) return showKeys(held.length ? readable(held.join("+")) : "");
      // One plain letter would stop working everywhere else.
      if (!held.some(k => k !== "Shift") && !/^F\d+$/.test(e.code)) return showKeys(`Add ${mac ? "⌘, ⌥ or ⌃" : "Ctrl or Alt"}`);
      save([...held, e.code].join("+"));
    }, true);
  }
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
  if ($("installed-version").textContent === "Loading version…") $("installed-version").textContent = `Version ${info.version}`;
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
  if (section === "updates") tinyAbout.check(true);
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
