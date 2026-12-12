// "Let AI assistants use your notes": one switch for all AI access (when it's off, TinyNotes'
// MCP server answers every tool call with a refusal), then a switch for each AI app found on this
// computer that adds or removes TinyNotes in that app's own settings (src/assistants.rs).
// Used by the first-start guide and Settings > Agents.
window.tinyAssistants = (() => {
  const { invoke } = window.__TAURI__.core;

  function toggle(label, checked, onchange) {
    const box = document.createElement("label");
    box.className = "switch";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.checked = checked;
    input.setAttribute("aria-label", label);
    input.onchange = () => onchange(input);
    const track = document.createElement("span");
    track.className = "switch-track";
    track.setAttribute("aria-hidden", "true");
    box.append(input, track);
    return box;
  }

  function row(className, title, detail, control) {
    const el = document.createElement("div");
    el.className = className;
    const text = document.createElement("div");
    const name = document.createElement("div");
    name.className = "assistant-name";
    name.textContent = title;
    const state = document.createElement("div");
    state.className = "assistant-state";
    state.textContent = detail;
    text.append(name, state);
    el.append(text, control);
    return el;
  }

  // An answer that never comes would leave a switch halfway; after this long, give up and redraw.
  const patience = 10000;
  const answer = (cmd, args) => Promise.race([
    invoke(cmd, args),
    new Promise((_, fail) => setTimeout(() => fail(new Error("timeout")), patience)),
  ]);

  // Draws the switches from what the settings files say now, and returns that. Only the latest
  // drawing lands, so a slow answer can't put back switches that no longer match.
  async function render(list, status) {
    const turn = list.dataset.turn = String(Number(list.dataset.turn || 0) + 1);
    let access = { on: false, apps: [] };
    try { access = await invoke("ai_access"); } catch (err) { status.textContent = String(err); status.hidden = false; }
    if (list.dataset.turn !== turn) return access;
    const say = text => { status.textContent = text; status.hidden = !text; };
    // A setting that can't be read counts as off until it's set again.
    if (access.error) say(`${access.error} AI access is off until you turn it on again.`);
    const redo = () => render(list, status);
    list.replaceChildren();

    list.appendChild(row("assistant-row assistant-master", "Let AI assistants use your notes",
      access.on ? "Connected apps can search, read and add notes." : "Off. No app can read or change your notes.",
      toggle("Let AI assistants use your notes", access.on, async input => {
        input.disabled = true;
        try { await answer("set_ai_access", { on: input.checked }); say(""); } catch (err) { say(err.message === "timeout" ? "TinyNotes didn't finish changing AI access. Try again." : String(err)); }
        redo();
      })));

    const apps = access.apps.filter(a => a.found || a.status !== "off");
    const group = document.createElement("div");
    group.className = "assistant-apps";
    group.classList.toggle("off", !access.on);
    if (!apps.length) {
      const none = document.createElement("p");
      none.className = "assistant-none";
      none.textContent = "No AI apps found on this computer. If you install Claude, Codex, Cursor or another AI app later, turn it on in Settings.";
      group.appendChild(none);
    }
    for (const app of apps) {
      const on = app.status !== "off";
      const detail = !on ? "Off" : app.status === "outdated" ? "On, but set up for another copy of TinyNotes. Turn off and on to fix." : "On";
      let appRow;
      const control = toggle(app.name, on, async input => {
        // The words beside a switch always say what it shows: while TinyNotes changes the app's
        // settings, the switch waits and says so; afterwards both come from the file again.
        const want = input.checked;
        input.disabled = true;
        appRow.querySelector(".assistant-state").textContent = want ? "Turning on…" : "Turning off…";
        let error = "";
        try { await answer("set_assistant", { id: app.id, on: want }); }
        catch (err) { error = err.message === "timeout" ? `TinyNotes didn't finish changing ${app.name}'s settings. Try again.` : String(err); }
        const now = (await redo()).apps.find(a => a.id === app.id);
        if (!error && now && (now.status !== "off") !== want) {
          error = want ? `TinyNotes couldn't add itself to ${app.name}'s settings. Try again, or add it by hand with the setup below.`
            : `TinyNotes couldn't remove itself from ${app.name}'s settings. Try again.`;
        }
        say(error || (want ? `${app.name} can now use your notes. ${app.after}` : `${app.name} no longer has TinyNotes.`));
      });
      control.querySelector("input").disabled = !access.on;
      appRow = row("assistant-row", app.name, detail, control);
      group.appendChild(appRow);
    }
    list.appendChild(group);
    return access;
  }
  return { render };
})();
