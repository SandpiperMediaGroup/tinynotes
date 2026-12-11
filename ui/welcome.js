// The first-start guide, in its own window: choose a folder, then how to organize it.
const { invoke } = window.__TAURI__.core;
const $ = id => document.getElementById(id);
if (/Mac/.test(navigator.platform)) document.body.classList.add("mac-titlebar");

let lib = null;
async function render() {
  try { lib = await invoke("library_state"); } catch { return; }
  const needFolder = !lib.chosen || lib.missing;
  $("onboard-title").textContent = lib.missing ? "Your notes folder can’t be found" : needFolder ? "Open your notes" : "Organize your notes";
  $("onboard-error").hidden = !lib.missing;
  if (lib.missing) $("onboard-error").textContent = `${lib.root} isn’t available. Is the drive or sync folder connected? Choose another folder, or reconnect it.`;
  $("onboard-folder").hidden = needFolder;
  $("folder-pick").hidden = !needFolder;
  $("organize").hidden = needFolder;
  if (needFolder) return;
  $("folder-path").textContent = lib.root;
  $("folder-meta").textContent = `${lib.isVault ? "Obsidian vault" : "Markdown folder"} · ${lib.noteCount.toLocaleString()} ${lib.noteCount === 1 ? "note" : "notes"}`;
  const mode = lib.organize || "agent";
  for (const r of document.querySelectorAll('input[name="organize"]')) r.checked = r.value === mode;
  updatePromptBox();
  invoke("agent_prompt").then(p => { $("agent-prompt").textContent = p; }).catch(() => {});
}
function updatePromptBox() {
  $("prompt-box").hidden = document.querySelector('input[name="organize"]:checked')?.value !== "agent";
}
for (const r of document.querySelectorAll('input[name="organize"]')) r.onchange = updatePromptBox;

async function pick() {
  try {
    const picked = await invoke("pick_library");
    if (!picked) return;
    // A library that's already organized, or empty, needs nothing more.
    const topics = await invoke("list_topics").catch(() => []);
    if (picked.organize != null || picked.noteCount === 0 || topics.length) { await invoke("close_welcome"); return; }
    await render();
  } catch (err) { $("onboard-error").textContent = String(err); $("onboard-error").hidden = false; }
}
$("folder-pick").onclick = pick;
$("folder-change").onclick = pick;
$("copy-prompt").onclick = async () => {
  try { await navigator.clipboard.writeText($("agent-prompt").textContent); $("copy-prompt").textContent = "Copied"; }
  catch { $("copy-prompt").textContent = "Select and copy above"; }
  setTimeout(() => { $("copy-prompt").textContent = "Copy prompt"; }, 2000);
};
$("organize-done").onclick = async () => {
  const mode = document.querySelector('input[name="organize"]:checked')?.value || "flat";
  try { await invoke("set_organize", { mode }); await invoke("close_welcome"); }
  catch (err) { $("onboard-error").textContent = String(err); $("onboard-error").hidden = false; }
};
document.addEventListener("keydown", e => {
  if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w")) { e.preventDefault(); invoke("close_welcome").catch(() => {}); }
});
window.__TAURI__.event.listen("welcome-refresh", render);
render();
