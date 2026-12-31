// Find roses: navigation, and "＋ Your roses" buttons on each card when signed in.
import { supabase, getUser, renderNav, toast, esc, plantFromCatalog, STATUSES } from "./app.js";

renderNav("find");

const mine = new Map();   // catalog_rose_id -> status
let user = null;
const label = s => (STATUSES.find(x => x[0] === s) || [, s])[1];

function mark(root = document) {
  for (const b of root.querySelectorAll("[data-add-rose]")) {
    const st = mine.get(b.dataset.addRose);
    b.classList.toggle("owned", !!st);
    b.textContent = st ? `✓ ${label(st)}` : "＋ Your roses";
    b.title = st ? "In Your roses. Click to open." : "Add to Your roses";
  }
}

async function loadMine() {
  user = await getUser();
  mine.clear();
  if (user) {
    const { data } = await supabase.from("plants").select("catalog_rose_id, status").not("catalog_rose_id", "is", null);
    // a rose you're growing outranks one on the wishlist
    const rank = { growing: 0, ordered: 1, wishlist: 2 };
    for (const p of data || []) {
      const cur = mine.get(p.catalog_rose_id);
      if (!cur || (rank[p.status] ?? 9) < (rank[cur] ?? 9)) mine.set(p.catalog_rose_id, p.status);
    }
  }
  mark();
}

loadMine();
supabase.auth.onAuthStateChange(() => loadMine());
new MutationObserver(muts => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) mark(n); })
  .observe(document.getElementById("list"), { childList: true });

const dlg = document.getElementById("quick-add");
let rose = null;

document.addEventListener("click", e => {
  const b = e.target.closest("[data-add-rose]");
  if (!b) return;
  e.stopPropagation();
  if (mine.has(b.dataset.addRose)) { location.href = "my-roses.html"; return; }
  rose = window.ROSE_CATALOG?.roses.find(r => r.id === b.dataset.addRose);
  if (!rose) return;
  document.getElementById("qa-title").textContent = `Add ${rose.name}`;
  dlg.showModal();
}, true);

dlg.addEventListener("click", async e => {
  if (e.target.closest("[data-close]") || e.target === dlg) { dlg.close(); return; }
  const s = e.target.closest("[data-status]");
  if (!s || !rose) return;
  s.disabled = true;
  const { error } = await supabase.from("plants").insert({ ...plantFromCatalog(rose), status: s.dataset.status });
  s.disabled = false;
  dlg.close();
  if (error) { toast("Couldn't add: " + esc(error.message), 6000); return; }
  mine.set(rose.id, s.dataset.status);
  mark();
  toast(`Added ${esc(rose.name)} to your ${esc(label(s.dataset.status).toLowerCase())}. <a href="my-roses.html">Open Your roses</a>`);
});

// ---- "Refresh now": start the same vendor refresh that runs every morning (signed-in users only).
// It runs as a GitHub Action through the refresh-vendors Edge Function; see the README.
const box = document.getElementById("refresh");
const ago = t => {
  const m = Math.round((Date.now() - new Date(t)) / 60000);
  return m < 1 ? "just now" : m === 1 ? "1 minute ago" : m < 120 ? `${m} minutes ago` : `${Math.round(m / 60)} hours ago`;
};
let pollTimer, startedAt = 0;

async function callRefresh(method) {
  const { data, error } = await supabase.functions.invoke("refresh-vendors", { method });
  if (!error) return data;
  const body = await error.context?.json?.().catch(() => null);
  return { ...body, error: body?.error || error.message, status: error.context?.status };
}

function drawRefresh(state, run) {
  clearTimeout(pollTimer);
  if (!user) { box.hidden = true; return; }
  box.hidden = false;
  if (state === "running") {
    box.innerHTML = `<span>Refreshing vendors${run ? ` · started ${esc(ago(run.created_at))}` : "…"}</span>`;
    pollTimer = setTimeout(checkRefresh, 20000);
  } else {
    box.innerHTML = `<button type="button" class="linkish" id="refresh-now" title="Check every vendor for new prices, stock and roses now">↻ Refresh now</button>`;
    box.querySelector("button").addEventListener("click", startRefresh);
  }
}

async function checkRefresh() {
  const { run, error } = await callRefresh("GET");
  if (error) { drawRefresh("idle"); return; }
  const ours = startedAt && run && new Date(run.created_at) >= startedAt - 60000;
  if (run && run.status !== "completed") { drawRefresh("running", run); return; }
  if (startedAt && !ours) {   // our run hasn't shown up on GitHub yet
    if (Date.now() - startedAt < 3 * 60000) { drawRefresh("running"); return; }
    startedAt = 0;
    toast("The refresh didn't start. Try again in a few minutes.", 6000);
  } else if (ours) {
    startedAt = 0;
    toast(run.conclusion === "success"
      ? `Vendor refresh finished. New prices show up here within a few minutes. <a href="">Reload</a>`
      : `The vendor refresh didn't finish (${esc(run.conclusion)}). <a href="${esc(run.url)}" target="_blank" rel="noopener">See what happened</a>`, 10000);
  }
  drawRefresh("idle");
}

async function startRefresh(e) {
  e.target.disabled = true;
  e.target.textContent = "Starting…";
  const res = await callRefresh("POST");
  if (res?.status === 409) { toast("A refresh is already running."); drawRefresh("running", res.run); return; }
  if (res?.error) { toast("Couldn't start the refresh: " + esc(res.error), 6000); drawRefresh("idle"); return; }
  startedAt = Date.now();
  toast("Refresh started. It usually takes a few minutes.");
  drawRefresh("running");
}

// Defer: supabase-js can hang if the auth callback itself awaits other Supabase calls.
supabase.auth.onAuthStateChange((_e, session) => {
  user = session?.user || null;
  setTimeout(() => (user ? checkRefresh() : drawRefresh("idle")));
});
