// "Let AI assistants use your notes": a list of AI apps found on this computer, each with a
// Connect button that adds TinyNotes to that app's settings (src/assistants.rs). Used by the
// first-start guide and Settings > Agents.
window.tinyAssistants = (() => {
  const { invoke } = window.__TAURI__.core;
  async function render(list, status) {
    let apps = [];
    try { apps = await invoke("list_assistants"); } catch (err) { status.textContent = String(err); status.hidden = false; }
    const found = apps.filter(a => a.found || a.status !== "off");
    list.replaceChildren();
    if (!found.length) {
      const none = document.createElement("p");
      none.className = "assistant-none";
      none.textContent = "No AI apps found on this computer. If you install Claude, Cursor or Windsurf later, connect them in Settings.";
      list.appendChild(none);
      return;
    }
    for (const app of found) {
      const row = document.createElement("div");
      row.className = "assistant-row";
      const name = document.createElement("div");
      name.className = "assistant-name";
      name.textContent = app.name;
      const state = document.createElement("div");
      state.className = "assistant-state";
      state.textContent = app.status === "connected" ? "Connected" : app.status === "outdated" ? "Connected to another copy of TinyNotes" : "Not connected";
      const text = document.createElement("div");
      text.append(name, state);
      const button = document.createElement("button");
      button.textContent = app.status === "connected" ? "Connected" : app.status === "outdated" ? "Reconnect" : "Connect";
      button.disabled = app.status === "connected";
      button.onclick = async () => {
        status.hidden = true;
        try {
          await invoke("connect_assistant", { id: app.id });
          status.textContent = `${app.name} can now use your notes. ${app.after}`;
        } catch (err) { status.textContent = String(err); }
        status.hidden = false;
        render(list, status);
      };
      row.append(text, button);
      list.appendChild(row);
    }
  }
  return { render };
})();
