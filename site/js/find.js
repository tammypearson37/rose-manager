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
