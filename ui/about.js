// About in Settings: checking for, downloading and installing updates, and "Our other apps".
// Shared word for word by TinyTasks and TinyNotes (src/selfupdate.rs and src/otherapps.rs).
(() => {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;
  const $ = id => document.getElementById(id);
  const status = $("update-status");
  const download = $("settings-download");
  let canInstall = false;
  let appName = "";
  let installing = false;

  const say = text => { status.textContent = text; status.hidden = !text; };

  function show(update) {
    if (installing) return;
    $("installed-version").textContent = `Version ${update.current_version}`;
    download.hidden = !update.update_available;
    download.textContent = canInstall ? "Download and restart" : "View download ↗";
    say(update.update_available ? `Version ${update.latest_version} is available.` : update.latest_version ? "You’re up to date." : "");
  }

  async function check(force) {
    if (installing) return;
    $("check-updates").disabled = true;
    if (force) say("Checking…");
    try { show(await invoke("check_for_updates", { force })); }
    catch (err) { if (force) say(String(err)); }
    finally { $("check-updates").disabled = installing; }
  }

  async function openDownloadPage() {
    try { await invoke("open_about_link", { destination: "releases" }); }
    catch (err) { say(`Couldn't open the download: ${String(err)}`); }
  }

  download.onclick = async () => {
    if (!canInstall) return openDownloadPage();
    installing = true;
    download.disabled = $("check-updates").disabled = true;
    say("Downloading…");
    try {
      await invoke("install_update");
      // macOS restarts from here; Windows hands over to the installer, which reopens the app.
      say(`Restarting ${appName}…`);
    } catch (err) {
      installing = false;
      // Whatever went wrong, the download page still works.
      canInstall = false;
      download.textContent = "View download ↗";
      download.disabled = $("check-updates").disabled = false;
      say(String(err));
    }
  };

  listen("update-progress", ({ payload }) => {
    if (!installing) return;
    if (payload.stage === "downloading") say(payload.percent == null ? "Downloading…" : `Downloading… ${payload.percent}%`);
    else if (payload.stage === "saving") say("Saving your work…");
    else if (payload.stage === "installing") say("Installing…");
  });
  listen("updates-changed", event => show(event.payload));
  $("check-updates").onclick = () => check(true);

  // ---- Our other apps ----
  const list = $("other-apps");
  const theme = () => document.documentElement.dataset.theme || "parchment";
  const iconFor = id => id === "timecal" ? "other-apps/timecal.svg" : `other-apps/${id}/${theme()}.png`;
  function render(apps) {
    list.replaceChildren(...apps.map(app => {
      const row = document.createElement("li");
      row.className = app.id;
      const icon = document.createElement("img");
      icon.src = iconFor(app.id); icon.alt = ""; icon.dataset.app = app.id;
      icon.onerror = () => { icon.onerror = null; icon.src = `other-apps/${app.id}/parchment.png`; };
      const text = document.createElement("span");
      text.className = "other-app-text";
      const name = document.createElement("b"); name.textContent = app.name;
      const line = document.createElement("span"); line.textContent = app.line;
      text.append(name, line);
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = app.installed ? "Open" : "Download ↗";
      button.setAttribute("aria-label", app.installed ? `Open ${app.name}` : `Download ${app.name}`);
      button.onclick = async () => {
        $("about-error").hidden = true;
        try { await invoke("open_other_app", { id: app.id }); }
        catch (err) { $("about-error").textContent = `Couldn't open ${app.name}: ${String(err)}`; $("about-error").hidden = false; }
      };
      row.append(icon, text, button);
      return row;
    }));
  }
  const load = () => invoke("other_apps").then(render).catch(() => { $("other-apps-heading").hidden = true; });
  load();
  // An app installed while Settings is open shows Open the next time this window is focused.
  window.addEventListener("focus", load);
  new MutationObserver(() => {
    for (const icon of list.querySelectorAll("img[data-app]")) icon.src = iconFor(icon.dataset.app);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  invoke("app_info").then(info => {
    canInstall = !!info.updates?.can_install;
    appName = info.updates?.app || "";
    if (!download.hidden) download.textContent = canInstall ? "Download and restart" : "View download ↗";
  }).catch(() => {}).finally(() => check(false));

  window.tinyAbout = { check };
})();
