// The "Star on GitHub" card in the main window's bottom-right corner. src/starcard.rs decides when
// it is due and remembers the answer. Shared word for word with the sibling app.
window.starCard = (() => {
  const FIRST_CHECK = 20 * 1000, CHECK = 60 * 1000, ASK_AGAIN = 60 * 60 * 1000;
  const STAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/></svg>';
  const invoke = (...args) => window.__TAURI__.core.invoke(...args);

  function show(name, notice) {
    const card = document.createElement("section");
    card.id = "star-card";
    card.setAttribute("aria-label", `Star ${name} on GitHub`);
    card.innerHTML = `<h2><span class="star-mark">${STAR}</span><span class="star-text">Enjoying ${name}?</span></h2>
      <button class="icon star-close" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></button>
      <p>${name} is free and open source. If it helps you, a star on GitHub helps other people find it.</p>
      <div class="star-actions"><button class="star-go">${STAR}<span class="star-text">Star on GitHub</span></button><button class="star-later"><span class="star-text">Later</span></button></div>`;
    const leave = () => {
      card.inert = true;
      card.classList.add("leaving");
      setTimeout(() => card.remove(), 180);
    };
    const never = () => invoke("star_card_close").catch(err => notice(String(err)));
    card.querySelector(".star-close").onclick = () => { leave(); never(); };
    // The showing is already saved, and it comes back once.
    card.querySelector(".star-later").onclick = leave;
    card.querySelector(".star-go").onclick = async () => {
      try { await invoke("open_about_link", { destination: "source" }); }
      catch (err) { notice(`Couldn't open the link: ${String(err)}`); return; }
      leave();
      never();
    };
    // It never takes the focus, so it can't interrupt typing.
    document.body.append(card);
  }

  // `ready` says whether the window has something in it besides the first-start screen.
  function start({ name, notice, ready = () => true }) {
    let next = 0;
    const check = async () => {
      if (Date.now() < next || document.hidden || !document.hasFocus() || !ready()) return;
      next = Date.now() + ASK_AGAIN;
      // Not worth a message: without an answer the card just stays away.
      const due = await invoke("star_card_due").catch(() => false);
      if (due === true && !document.getElementById("star-card")) show(name, notice);
    };
    setTimeout(check, FIRST_CHECK);
    setInterval(check, CHECK);
  }
  return { start };
})();
