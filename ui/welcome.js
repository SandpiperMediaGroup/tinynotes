// The first-start guide, in its own window: a welcome with a note from Evan, choose a folder (and how to organize it), pick a
// look, and let AI apps use the notes. Only the folder step comes back if the folder goes missing.
const { invoke } = window.__TAURI__.core;
const $ = id => document.getElementById(id);
if (/Mac/.test(navigator.platform)) document.body.classList.add("mac-titlebar");

let lib = null;
let hello = false;
const needFolderNow = () => !lib || !lib.chosen || lib.missing;
const onboarded = () => { try { return localStorage.getItem("onboarded") != null; } catch { return true; } };
function step(name) {
  for (const s of ["hello", "folder", "look", "ai"]) $(`step-${s}`).hidden = s !== name;
  const n = { look: 2, ai: 3 }[name];
  $("step-count").hidden = !n;
  if (n) $("step-count").textContent = `Step ${n} of 3`;
  if (name === "ai") tinyAssistants.render($("assistants"), $("assistants-status"));
}
// After the folder: the rest of the first start, or close if it's been done before.
async function next() {
  if (onboarded()) { await invoke("close_welcome"); return; }
  step("look");
}
async function finish() {
  try { localStorage.setItem("onboarded", "1"); } catch {}
  await invoke("close_welcome").catch(() => {});
}
tinyThemeCards($("appearance-modes"), $("themes"));
$("look-next").onclick = () => step("ai");
$("ai-done").onclick = finish;
$("hello-next").onclick = () => { hello = false; step("folder"); render(); };
$("send-feedback").onclick = async e => {
  e.preventDefault();
  $("feedback-error").hidden = true;
  try { await invoke("open_about_link", { destination: "feedback" }); }
  catch (err) { $("feedback-error").textContent = `Couldn't open the link: ${String(err)}`; $("feedback-error").hidden = false; }
};
$("copy-setup").onclick = async () => {
  try {
    const info = await invoke("app_info");
    await navigator.clipboard.writeText(JSON.stringify(info.mcp, null, 2));
    $("assistants-status").textContent = "Copied. Paste it into your app's MCP settings.";
  } catch { $("assistants-status").textContent = "Couldn't copy. Settings > Agents shows the setup to copy by hand."; }
  $("assistants-status").hidden = false;
};
async function render() {
  try { lib = await invoke("library_state"); } catch { return; }
  if (!hello && (needFolderNow() || !$("step-folder").hidden)) step("folder");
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
    if (picked.organize != null || picked.noteCount === 0 || topics.length) { await next(); return; }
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
  try { await invoke("set_organize", { mode }); await next(); }
  catch (err) { $("onboard-error").textContent = String(err); $("onboard-error").hidden = false; }
};
document.addEventListener("keydown", e => {
  if (e.key === "Escape" || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "w")) { e.preventDefault(); invoke("close_welcome").catch(() => {}); }
});
window.__TAURI__.event.listen("welcome-refresh", render);
// Only a brand-new start opens on the welcome; a missing folder goes straight to the folder step.
if (!onboarded()) { hello = true; step("hello"); }
render();
