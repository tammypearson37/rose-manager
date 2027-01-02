import {
  supabase, getUser, renderNav, sendSignInLink, toast, esc, rootBadge, ROOTS, STATUSES,
  loadCatalog, plantFromCatalog,
} from "./app.js";
import { syncPurchases, plantFromItems, purchaseDetails, varietyKey, ACTIVE } from "./garden-sync.js";

const $ = id => document.getElementById(id);
const BUCKET = "photos";
const TABS = [
  ["growing", "Growing", s => s === "growing"],
  ["wishlist", "Wishlist", s => s === "wishlist"],
  ["ordered", "Ordered", s => s === "ordered"],
  ["past", "Past", s => ["moved", "removed", "died"].includes(s)],
  ["all", "All", () => true],
];
const statusLabel = s => (STATUSES.find(x => x[0] === s) || [, s])[1];
const fmtDate = d => d ? new Date(d + "T12:00:00").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";

const state = {
  user: null, plants: [], beds: [], photos: [], urls: {},
  catalog: null, byId: {}, tab: "growing", bed: "", q: "",
  items: [], ordersById: {}, review: [], coming: {}, reviewOpen: false,
};

renderNav("mine");
init();

// ------------------------------------------------------------------ startup / sign in

async function init() {
  // A sign-in link that failed comes back with an error in the address.
  const params = new URLSearchParams(location.search + "&" + location.hash.slice(1));
  if (params.get("error_description")) {
    showSignin(params.get("error_description"));
    history.replaceState(null, "", location.pathname);
    return;
  }
  state.user = await getUser();
  supabase.auth.onAuthStateChange((event, session) => {
    const u = session?.user || null;
    if (!!u !== !!state.user) { state.user = u; u ? startGarden() : showSignin(); }
  });
  state.user ? startGarden() : showSignin();
}

function showSignin(error) {
  $("garden").hidden = true; $("head-actions").hidden = true; $("signin").hidden = false;
  $("signin-err").hidden = !error; $("signin-err").textContent = error || "";
}

$("signin-form").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("email").value.trim();
  const btn = e.submitter; btn.disabled = true;
  const { error } = await sendSignInLink(email);
  btn.disabled = false;
  $("signin-err").hidden = !error;
  $("signin-sent").hidden = !!error;
  if (error) {
    $("signin-err").textContent = /signups not allowed|not found/i.test(error.message)
      ? "That email hasn't been invited to Rose Manager." : error.message;
  } else {
    $("signin-sent").textContent = `Check ${email} for a sign-in link. Open it on this device.`;
  }
});

async function startGarden() {
  $("signin").hidden = true; $("garden").hidden = false; $("head-actions").hidden = false;
  $("list").innerHTML = `<div class="empty"><p>Loading your roses…</p></div>`;
  await reload();
  loadCatalog().then(c => {
    state.catalog = c;
    for (const r of c.roses) state.byId[r.id] = r;
    $("vendor-list").innerHTML = Object.values(c.vendors).map(v => `<option value="${esc(v.name)}">`).join("");
    render();
  }).catch(() => {});
}

async function reload() {
  const [sync, b, ph] = await Promise.all([
    syncPurchases().catch(error => ({ error })),
    supabase.from("beds").select("*").order("sort_order").order("name"),
    supabase.from("photos").select("id, plant_id, storage_path, created_at").order("created_at"),
  ]);
  const err = sync.error || b.error || ph.error;
  if (err) { toast("Couldn't load your roses: " + esc(err.message), 6000); return; }
  Object.assign(state, { plants: sync.plants, items: sync.items, ordersById: sync.ordersById, review: sync.review, coming: sync.coming });
  state.beds = b.data; state.photos = ph.data;
  await signUrls(state.photos.map(x => x.storage_path));
  render();
}

async function signUrls(paths) {
  paths = paths.filter(p => !state.urls[p]);
  if (!paths.length) return;
  const { data } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 60 * 60 * 6);
  for (const d of data || []) if (d.signedUrl) state.urls[d.path] = d.signedUrl;
}

// ------------------------------------------------------------------ list

function photosOf(plantId) { return state.photos.filter(p => p.plant_id === plantId); }

function render() {
  drawReview();
  // tabs
  $("tabs").innerHTML = TABS.map(([id, label, match]) => {
    const n = state.plants.filter(p => match(p.status)).length;
    return `<button class="tab" role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}<span class="n">${n}</span></button>`;
  }).join("");
  // bed filter
  $("bed-filter").innerHTML = `<option value="">All beds</option>` +
    state.beds.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("") +
    `<option value="none">Not in a bed</option>`;
  $("bed-filter").value = state.bed;

  if (!state.plants.length) {
    $("list").innerHTML = `<div class="empty"><h3>No roses yet</h3>
      <p>Add the roses you grow, or save ones you want to your wishlist.</p>
      <div class="btns"><button class="btn primary" type="button" data-action="add">＋ Add a rose</button>
      <a class="btn" href="index.html">Browse Find roses</a></div></div>`;
    return;
  }

  const match = TABS.find(t => t[0] === state.tab)[2];
  const q = state.q.trim().toLowerCase();
  let list = state.plants.filter(p => match(p.status));
  if (state.bed === "none") list = list.filter(p => !p.bed_id);
  else if (state.bed) list = list.filter(p => p.bed_id === state.bed);
  if (q) list = list.filter(p => [p.name, p.breeder, p.breeder_code, p.vendor, p.notes, p.position].join(" ").toLowerCase().includes(q));

  if (!list.length) {
    $("list").innerHTML = `<div class="empty"><p>No roses here${q || state.bed ? " match those filters" : " yet"}.</p></div>`;
    return;
  }

  const groupByBed = ["growing", "all", "past"].includes(state.tab) && !state.bed;
  if (!groupByBed) { $("list").innerHTML = `<div class="cards">${list.map(card).join("")}</div>`; return; }

  const groups = state.beds.map(b => [b, list.filter(p => p.bed_id === b.id)]).filter(g => g[1].length);
  const loose = list.filter(p => !p.bed_id || !state.beds.some(b => b.id === p.bed_id));
  const sunText = { full: "Full sun", part: "Part sun", shade: "Shade" };
  $("list").innerHTML = groups.map(([b, ps]) => `<div class="group">
      <h3>${esc(b.name)} <span class="sun">${b.sun ? "· " + sunText[b.sun] : ""} · ${ps.length}</span></h3>
      <div class="cards">${ps.map(card).join("")}</div></div>`).join("") +
    (loose.length ? `<div class="group"><h3>${groups.length ? "Not in a bed" : "Your roses"} <span class="sun">· ${loose.length}</span></h3>
      <div class="cards">${loose.map(card).join("")}</div></div>` : "");
}

function card(p) {
  const ph = photosOf(p.id)[0];
  const img = (ph && state.urls[ph.storage_path]) || state.byId[p.catalog_rose_id]?.image || "";
  const bed = state.beds.find(b => b.id === p.bed_id);
  const where = [bed?.name, p.position].filter(Boolean).join(" · ");
  const coming = state.coming[p.id] || 0;
  const when = p.status === "growing" && p.planted_on ? "Planted " + fmtDate(p.planted_on)
    : p.vendor ? "From " + p.vendor : "";
  return `<button class="pcard" type="button" data-id="${p.id}">
    <div class="ph">${img ? `<img src="${esc(img)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</div>
    <div class="bd">
      <div class="nm">${esc(p.name)}${p.quantity > 1 ? ` <span class="qty">×${p.quantity}</span>` : ""}</div>
      <div class="meta">${esc([p.breeder, p.breeder_code].filter(Boolean).join(" · ") || "Breeder not set")}</div>
      <div class="row">${rootBadge(p.root)}
        ${state.tab === "growing" ? "" : `<span class="chip-s ${esc(p.status)}">${esc(statusLabel(p.status))}</span>`}
        ${coming ? `<span class="chip-s ordered">+${coming} on the way</span>` : ""}
        ${where && !(state.tab === "growing" && !state.bed && !p.position) ? `<span class="meta">${esc(where)}</span>` : ""}</div>
      ${when ? `<div class="meta">${esc(when)}</div>` : ""}
    </div></button>`;
}

$("tabs").addEventListener("click", e => {
  const t = e.target.closest("[data-tab]"); if (!t) return;
  state.tab = t.dataset.tab; render();
});
$("bed-filter").addEventListener("change", () => { state.bed = $("bed-filter").value; render(); });
let qt;
$("search").addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(() => { state.q = $("search").value; render(); }, 120); });
$("list").addEventListener("click", e => {
  if (e.target.closest("[data-action=add]")) return openPlant();
  const c = e.target.closest(".pcard"); if (c) openPlant(state.plants.find(p => p.id === c.dataset.id));
});
$("add-plant").addEventListener("click", () => openPlant());
$("open-beds").addEventListener("click", openBeds);
document.querySelectorAll("dialog").forEach(d => d.addEventListener("click", e => {
  if (e.target.closest("[data-close]") || e.target === d) d.close();
}));

// ------------------------------------------------------------------ add / edit a rose

const dlg = $("plant-dialog");
let editing = null;     // plant row being edited, or null for new
let linked = null;      // catalog rose linked in the form
let pending = [];       // photos chosen before a new rose is saved: {file, url}

$("f-status").innerHTML = STATUSES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
$("f-root").innerHTML = ROOTS.map(([v, l]) => `<option value="${v}">${v} · ${l}</option>`).join("");

function bedOptions(selected) {
  $("f-bed").innerHTML = `<option value="">Not in a bed</option>` +
    state.beds.map(b => `<option value="${b.id}">${esc(b.name)}</option>`).join("") +
    `<option value="__new">＋ New bed…</option>`;
  $("f-bed").value = selected || "";
}

export function openPlant(p = null, preset = {}) {
  editing = p; pending = [];
  const v = { status: state.tab === "wishlist" || state.tab === "ordered" ? state.tab : "growing", root: "?", ...preset, ...(p || {}) };
  $("plant-title").textContent = p ? "Edit rose" : "Add a rose";
  $("f-name").value = v.name || "";
  $("f-breeder").value = v.breeder || ""; $("f-code").value = v.breeder_code || "";
  $("f-status").value = v.status; $("f-root").value = v.root;
  bedOptions(v.bed_id || (state.bed && state.bed !== "none" ? state.bed : ""));
  $("f-position").value = v.position || ""; $("f-vendor").value = v.vendor || "";
  $("f-size").value = v.size_purchased || ""; $("f-bought").value = v.purchased_on || "";
  $("f-price").value = v.price_paid ?? ""; $("f-planted").value = v.planted_on || "";
  $("f-qty").value = v.quantity ?? 1;
  $("split-plant").hidden = !p || (p.quantity || 1) < 2;
  $("lose-plant").hidden = !p || p.status !== "growing" || !p.quantity;
  drawPlantOrders(p);
  $("f-notes").value = v.notes || "";
  $("delete-plant").hidden = !p;
  setLinked(v.catalog_rose_id ? (state.byId[v.catalog_rose_id] || { id: v.catalog_rose_id, name: v.name, listings: [] }) : null, false);
  drawPhotos();
  $("suggest").hidden = true;
  dlg.showModal();
  if (!p) $("f-name").focus();
}

function setLinked(rose, fill = true) {
  linked = rose;
  $("linked").hidden = !rose;
  $("name-hint").hidden = !!rose;
  if (!rose) { $("root-hint").hidden = true; return; }
  const vendors = [...new Set((rose.listings || []).map(l => state.catalog?.vendors[l.vendor]?.name).filter(Boolean))];
  $("linked").innerHTML = `✓ Linked to Find roses${vendors.length ? ` · sold by ${esc(vendors.join(", "))}` : ""}
    <button type="button" class="linkish" id="unlink">Unlink</button>`;
  $("unlink").onclick = () => setLinked(null);
  const roots = [...new Set((rose.listings || []).flatMap(l => l.offers.map(o => o.root)))];
  $("root-hint").hidden = roots.length < 2;
  $("root-hint").innerHTML = `Sold as ${roots.map(rootBadge).join(" ")}`;
  if (fill) {
    const f = plantFromCatalog(rose);
    $("f-name").value = f.name;
    $("f-breeder").value = f.breeder || "";
    $("f-code").value = f.breeder_code || "";
    if ($("f-root").value === "?") $("f-root").value = f.root;
  }
}

// rose picker: search the Find roses catalog as you type
let sugg = [], active = -1;
$("f-name").addEventListener("input", () => {
  if (linked && $("f-name").value !== linked.name) setLinked(null);
  const q = $("f-name").value.trim().toLowerCase();
  if (!state.catalog || q.length < 2) { $("suggest").hidden = true; return; }
  const starts = [], has = [];
  for (const r of state.catalog.roses) {
    const n = r.name.toLowerCase();
    if (n.startsWith(q)) starts.push(r); else if (n.includes(q) || (r.code || "").toLowerCase() === q) has.push(r);
    if (starts.length > 8) break;
  }
  sugg = starts.concat(has).slice(0, 8); active = -1;
  $("suggest").hidden = !sugg.length;
  $("suggest").innerHTML = sugg.map((r, i) => `<button type="button" data-i="${i}">
      ${r.image ? `<img src="${esc(r.image)}" alt="">` : `<span class="noimg"></span>`}
      <span>${esc(r.name)}<small>${esc([r.breeder, r.class, r.year].filter(Boolean).join(" · "))}</small></span></button>`).join("");
});
$("suggest").addEventListener("mousedown", e => {
  const b = e.target.closest("[data-i]"); if (!b) return;
  e.preventDefault(); setLinked(sugg[+b.dataset.i]); $("suggest").hidden = true;
});
$("f-name").addEventListener("keydown", e => {
  if ($("suggest").hidden) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    active = (active + (e.key === "ArrowDown" ? 1 : -1) + sugg.length) % sugg.length;
    [...$("suggest").children].forEach((c, i) => c.classList.toggle("active", i === active));
  } else if (e.key === "Enter" && active >= 0) {
    e.preventDefault(); setLinked(sugg[active]); $("suggest").hidden = true;
  } else if (e.key === "Escape") { $("suggest").hidden = true; e.stopPropagation(); e.preventDefault(); }
});
$("f-name").addEventListener("blur", () => setTimeout(() => $("suggest").hidden = true, 150));

$("f-bed").addEventListener("change", async () => {
  if ($("f-bed").value !== "__new") return;
  const name = prompt("Name for the new bed:");
  if (!name?.trim()) { bedOptions(editing?.bed_id || ""); return; }
  const { data, error } = await supabase.from("beds").insert({ name: name.trim(), sort_order: state.beds.length }).select().single();
  if (error) { toast(esc(error.message)); bedOptions(""); return; }
  state.beds.push(data); bedOptions(data.id);
});

$("plant-form").addEventListener("submit", async e => {
  e.preventDefault();
  const num = v => v === "" ? null : Number(v);
  const row = {
    name: $("f-name").value.trim(),
    catalog_rose_id: linked?.id || null,
    breeder: $("f-breeder").value.trim() || null,
    breeder_code: $("f-code").value.trim() || null,
    status: $("f-status").value, root: $("f-root").value,
    bed_id: $("f-bed").value && $("f-bed").value !== "__new" ? $("f-bed").value : null,
    position: $("f-position").value.trim() || null,
    vendor: $("f-vendor").value.trim() || null,
    size_purchased: $("f-size").value.trim() || null,
    purchased_on: $("f-bought").value || null,
    price_paid: num($("f-price").value),
    planted_on: $("f-planted").value || null,
    notes: $("f-notes").value.trim() || null,
    quantity: Math.max(0, parseInt($("f-qty").value, 10) || 0),
  };
  if (!row.name) return;
  $("save-plant").disabled = true;
  const q = editing ? supabase.from("plants").update(row).eq("id", editing.id) : supabase.from("plants").insert(row);
  const { data, error } = await q.select().single();
  if (error) { $("save-plant").disabled = false; toast("Couldn't save: " + esc(error.message), 6000); return; }
  if (pending.length) await uploadPhotos(data.id, pending.map(x => x.file));
  $("save-plant").disabled = false;
  dlg.close();
  toast(editing ? `Saved ${esc(data.name)}` : `Added ${esc(data.name)}`);
  if (!editing) state.tab = TABS.find(t => t[2](data.status))[0];
  await reload();
});

$("delete-plant").addEventListener("click", async () => {
  if (!editing || !confirm(`Delete ${editing.name} and its photos? This can't be undone.`)) return;
  const paths = photosOf(editing.id).map(p => p.storage_path);
  if (paths.length) await supabase.storage.from(BUCKET).remove(paths);
  const { error } = await supabase.from("plants").delete().eq("id", editing.id);
  if (error) { toast("Couldn't delete: " + esc(error.message), 6000); return; }
  dlg.close(); toast(`Deleted ${esc(editing.name)}`); await reload();
});

// ------------------------------------------------------------------ photos

function drawPhotos() {
  const saved = editing ? photosOf(editing.id) : [];
  $("photos").innerHTML =
    saved.map(p => `<div class="photo"><img src="${esc(state.urls[p.storage_path] || "")}" alt="">
      <button type="button" data-del-photo="${p.id}" aria-label="Delete photo">×</button></div>`).join("") +
    pending.map((p, i) => `<div class="photo pending"><img src="${esc(p.url)}" alt="">
      <button type="button" data-del-pending="${i}" aria-label="Remove photo">×</button></div>`).join("") +
    `<label class="addphoto" for="photo-input">＋ Add photos</label>`;
}

$("photos").addEventListener("click", async e => {
  const del = e.target.closest("[data-del-photo]");
  if (del) {
    const ph = state.photos.find(p => p.id === del.dataset.delPhoto);
    if (!ph || !confirm("Delete this photo?")) return;
    await supabase.storage.from(BUCKET).remove([ph.storage_path]);
    await supabase.from("photos").delete().eq("id", ph.id);
    state.photos = state.photos.filter(p => p.id !== ph.id);
    drawPhotos(); render(); return;
  }
  const dp = e.target.closest("[data-del-pending]");
  if (dp) { pending.splice(+dp.dataset.delPending, 1); drawPhotos(); }
});

$("photo-input").addEventListener("change", async () => {
  const files = [...$("photo-input").files];
  $("photo-input").value = "";
  if (!files.length) return;
  if (!editing) {  // keep until the rose is saved
    for (const f of files) pending.push({ file: f, url: URL.createObjectURL(f) });
    drawPhotos(); return;
  }
  toast(`Uploading ${files.length} photo${files.length > 1 ? "s" : ""}…`, 60000);
  await uploadPhotos(editing.id, files);
  toast("Photos added");
  drawPhotos(); render();
});

/** Shrink big phone photos before upload (keeps storage small); falls back to the original file. */
async function shrink(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (s === 1 && file.type === "image/jpeg" && file.size < 1.5e6) return file;
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.85));
    return blob ? new File([blob], "photo.jpg", { type: "image/jpeg" }) : file;
  } catch { return file; }
}

async function uploadPhotos(plantId, files) {
  for (const f of files) {
    const file = await shrink(f);
    const ext = file.type === "image/jpeg" ? "jpg" : (file.name.split(".").pop() || "img").toLowerCase();
    const path = `${state.user.id}/${plantId}/${crypto.randomUUID()}.${ext}`;
    const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
    if (up.error) { toast("Photo upload failed: " + esc(up.error.message), 6000); continue; }
    const { data, error } = await supabase.from("photos").insert({ plant_id: plantId, storage_path: path }).select().single();
    if (error) { toast("Couldn't save photo: " + esc(error.message), 6000); continue; }
    state.photos.push(data);
  }
  await signUrls(state.photos.map(p => p.storage_path));
}

// ------------------------------------------------------------------ beds

function openBeds() { drawBeds(); $("beds-dialog").showModal(); }

function drawBeds() {
  $("bed-rows").innerHTML = state.beds.length ? state.beds.map(b => {
    const n = state.plants.filter(p => p.bed_id === b.id).length;
    return `<div class="bedrow" data-bed="${b.id}">
      <input class="input" data-f="name" value="${esc(b.name)}" aria-label="Bed name">
      <select class="input" data-f="sun" aria-label="Sun">
        <option value="">Sun?</option><option value="full">Full sun</option><option value="part">Part sun</option><option value="shade">Shade</option>
      </select>
      <span class="count">${n} rose${n === 1 ? "" : "s"}</span>
      <button class="btn small danger" type="button" data-del-bed>Delete</button></div>`;
  }).join("") : `<p class="hint" style="margin:0">No beds yet.</p>`;
  for (const b of state.beds) $("bed-rows").querySelector(`[data-bed="${b.id}"] [data-f=sun]`).value = b.sun || "";
}

$("bed-rows").addEventListener("change", async e => {
  const row = e.target.closest("[data-bed]"); const f = e.target.dataset.f; if (!row || !f) return;
  const val = e.target.value.trim() || null;
  if (f === "name" && !val) { drawBeds(); return; }
  const { error } = await supabase.from("beds").update({ [f]: val }).eq("id", row.dataset.bed);
  if (error) { toast(esc(error.message)); return; }
  Object.assign(state.beds.find(b => b.id === row.dataset.bed), { [f]: val });
  render();
});

$("bed-rows").addEventListener("click", async e => {
  if (!e.target.closest("[data-del-bed]")) return;
  const id = e.target.closest("[data-bed]").dataset.bed;
  const b = state.beds.find(x => x.id === id);
  const n = state.plants.filter(p => p.bed_id === id).length;
  if (!confirm(`Delete ${b.name}?` + (n ? ` Its ${n} rose${n === 1 ? "" : "s"} will stay, just without a bed.` : ""))) return;
  const { error } = await supabase.from("beds").delete().eq("id", id);
  if (error) { toast(esc(error.message)); return; }
  if (state.bed === id) state.bed = "";
  await reload(); drawBeds();
});

$("new-bed").addEventListener("submit", async e => {
  e.preventDefault();
  const name = $("new-bed-name").value.trim(); if (!name) return;
  const { data, error } = await supabase.from("beds").insert({ name, sort_order: state.beds.length }).select().single();
  if (error) { toast(esc(error.message)); return; }
  state.beds.push(data); $("new-bed-name").value = ""; drawBeds(); render();
});


// ------------------------------------------------------------------ purchases

/** The orders a rose came from, shown in its edit form. */
function drawPlantOrders(p) {
  const when = i => state.ordersById[i.order_id]?.ordered_on || "";
  const items = p ? state.items.filter(i => i.plant_id === p.id).sort((a, b) => when(a).localeCompare(when(b))) : [];
  $("plant-orders").hidden = !items.length;
  $("plant-orders").innerHTML = `<span class="label">Bought</span>` + items.map(i => {
    const o = state.ordersById[i.order_id] || {};
    const paid = i.amount_paid != null ? " for $" + Number(i.amount_paid).toFixed(2) : "";
    return `<a class="orderlink" href="purchases.html#${o.id}">${esc(fmtDate(o.ordered_on) || "No date")} · ${esc(o.vendor)}
      · ${i.quantity} rose${i.quantity === 1 ? "" : "s"}${paid}${o.status === "ordered" ? " · on the way" : o.status === "canceled" ? " · canceled" : ""}</a>`;
  }).join("");
}

/** Record plants of a variety that died: they leave this card's count and go to its card under Past. */
async function recordLoss(p, n) {
  const when = new Date().toLocaleDateString(undefined, { month: "short", year: "numeric" });
  const note = `${n} died ${when}`;
  const addNote = notes => notes ? notes + "\n" + note : note;
  const past = state.plants.find(x => x.status === "died" && x.id !== p.id && varietyKey(x) === varietyKey(p));
  if (past) {
    return supabase.from("plants").update({ quantity: (past.quantity || 0) + n, notes: addNote(past.notes) }).eq("id", past.id);
  }
  const { catalog_rose_id, name, breeder, breeder_code, root, vendor, purchased_on, size_purchased } = p;
  return supabase.from("plants").insert({ catalog_rose_id: catalog_rose_id || null, name, breeder: breeder || null,
    breeder_code: breeder_code || null, root: root || "?", vendor: vendor || null, purchased_on: purchased_on || null,
    size_purchased: size_purchased || null, status: "died", quantity: n, notes: note });
}

$("lose-plant").addEventListener("click", async () => {
  if (!editing) return;
  const have = editing.quantity;
  const ans = prompt(`How many of your ${have} ${editing.name} died?`, "1");
  if (ans == null) return;
  const n = parseInt(ans, 10);
  if (!(n > 0 && n <= have)) { toast(`Enter a number from 1 to ${have}.`); return; }
  let error;
  if (n === have && state.coming[editing.id]) {
    // all of them, but more are on the way: keep this card for those (as Ordered) and record the loss under Past
    ({ error } = await supabase.from("plants").update({ quantity: 0, status: "ordered" }).eq("id", editing.id));
    if (!error) ({ error } = await recordLoss(editing, n));
  } else if (n === have) {  // all of them: this card moves to Past, keeping its photos and orders
    const when = new Date().toLocaleDateString(undefined, { month: "short", year: "numeric" });
    ({ error } = await supabase.from("plants").update({ status: "died",
      notes: (editing.notes ? editing.notes + "\n" : "") + `${n} died ${when}` }).eq("id", editing.id));
  } else {
    ({ error } = await supabase.from("plants").update({ quantity: have - n }).eq("id", editing.id));
    if (!error) ({ error } = await recordLoss(editing, n));
  }
  if (error) { toast("Couldn't save: " + esc(error.message), 6000); return; }
  dlg.close();
  toast(n === have && state.coming[editing.id] ? `Recorded ${n} ${esc(editing.name)} under Past. The ones on the way stay under Ordered.`
    : n === have ? `${esc(editing.name)} moved to Past` : `Recorded ${n} ${esc(editing.name)} under Past. ${have - n} still growing.`);
  await reload();
});

/** Split some plants of a variety onto their own card, e.g. when they grow in another bed. */
$("split-plant").addEventListener("click", async () => {
  if (!editing) return;
  const n = parseInt(prompt(`How many of your ${editing.quantity} ${editing.name} should get their own card?`, "1"), 10);
  if (!(n > 0 && n < editing.quantity)) return;
  const { id, owner_id, created_at, updated_at, ...copy } = editing;
  const { error } = await supabase.from("plants").insert({ ...copy, quantity: n, bed_id: null, position: null });
  if (error) { toast("Couldn't split: " + esc(error.message), 6000); return; }
  await supabase.from("plants").update({ quantity: editing.quantity - n }).eq("id", editing.id);
  dlg.close(); toast(`Made a new card for ${n} ${esc(editing.name)}. Set its bed there.`); await reload();
});

/** Roses from orders that arrived but aren't in Your roses yet: you say which are still growing. */
function drawReview() {
  const el = $("from-purchases");
  const show = state.review.length && ["growing", "all"].includes(state.tab);
  el.hidden = !show;
  if (!show) return;
  const total = state.review.reduce((s, g) => s + g.reduce((t, i) => t + i.quantity, 0), 0);
  const rows = state.review.map((g, n) => {
    const rose = state.byId[g[0].catalog_rose_id];
    const qty = g.reduce((s, i) => s + i.quantity, 0);
    const vendors = [...new Set(g.map(i => state.ordersById[i.order_id]?.vendor))].join(", ");
    const years = [...new Set(g.map(i => (state.ordersById[i.order_id]?.ordered_on || "").slice(0, 4)).filter(Boolean))].sort();
    return `<div class="rv" data-g="${n}">
      <div class="ph">${rose?.image ? `<img src="${esc(rose.image)}" alt="" loading="lazy" onerror="this.remove()">` : ""}</div>
      <div class="rvname"><b>${esc(rose?.name || g[0].name)}</b>
        <span class="meta">Bought ${qty} · ${esc(vendors)}${years.length ? " · " + years.join(", ") : ""}</span></div>
      <label class="rvqty">How many now <input class="input" type="number" min="0" step="1" value="${qty}" data-qty aria-label="How many ${esc(g[0].name)} you have now"></label>
      <div class="rvbtns">
        <button class="btn small primary" type="button" data-rv="growing">Growing</button>
        <button class="btn small" type="button" data-rv="died" title="Every one of these died">All died</button>
        <button class="btn small" type="button" data-rv="skip">Skip</button></div></div>`;
  }).join("");
  el.innerHTML = `<button type="button" class="rvhead" aria-expanded="${state.reviewOpen}">
      <span><b>From your purchases</b> · ${state.review.length} rose${state.review.length === 1 ? "" : "s"} (${total} plants) you've bought that aren't here yet</span>
      <span class="linkish">${state.reviewOpen ? "Hide" : "Check them"}</span></button>
    ${state.reviewOpen ? `<p class="hint">Set <b>How many now</b> to the number still alive and click <b>Growing</b>; any that died are recorded under Past. Use <b>All died</b> if none survived, or <b>Skip</b> to leave a rose out. Purchase details come along.</p><div class="rvlist">${rows}</div>` : ""}`;
}

$("from-purchases").addEventListener("click", async e => {
  if (e.target.closest(".rvhead")) { state.reviewOpen = !state.reviewOpen; drawReview(); return; }
  const b = e.target.closest("[data-rv]"); if (!b) return;
  const row = b.closest("[data-g]"); const g = state.review[+row.dataset.g];
  const ids = g.map(i => i.id);
  row.querySelectorAll("button").forEach(x => x.disabled = true);
  let error, lost = 0;
  if (b.dataset.rv === "skip") {
    ({ error } = await supabase.from("order_items").update({ skip_garden: true }).in("id", ids));
  } else {
    const qty = parseInt(row.querySelector("[data-qty]").value, 10);
    const status = b.dataset.rv === "died" || qty === 0 ? "died" : "growing";
    // a card you already have for this variety (say, a replacement still on the way) takes these in
    const card = status === "growing" && state.plants.find(x => ACTIVE.includes(x.status) && varietyKey(x) === varietyKey(g[0]));
    let plantId;
    if (card) {
      const fill = Object.fromEntries(Object.entries(purchaseDetails(g, state.ordersById)).filter(([k]) => card[k] == null));
      ({ error } = await supabase.from("plants").update({ ...fill, status, quantity: qty >= 0 ? qty : card.quantity }).eq("id", card.id));
      plantId = card.id;
    } else {
      const plant = plantFromItems(g, state.ordersById, state.catalog, { status });
      if (status === "growing" && qty >= 0) plant.quantity = qty;
      const ins = await supabase.from("plants").insert(plant).select("id").single();
      error = ins.error; plantId = ins.data?.id;
    }
    if (!error) ({ error } = await supabase.from("order_items").update({ plant_id: plantId, counted: true }).in("id", ids));
    // fewer now than you bought: record the difference as died
    const bought = g.reduce((s, i) => s + i.quantity, 0);
    if (!error && status === "growing" && qty >= 0 && qty < bought) {
      ({ error } = await recordLoss(card || plantFromItems(g, state.ordersById, state.catalog), bought - qty));
      lost = bought - qty;
    }
  }
  if (error) { toast("Couldn't save: " + esc(error.message), 6000); row.querySelectorAll("button").forEach(x => x.disabled = false); return; }
  toast(`${esc(g[0].name)}: ${b.dataset.rv === "skip" ? "left out" : b.dataset.rv === "died" || row.querySelector("[data-qty]").value === "0" ? "moved to Past"
    : "added to Growing" + (lost ? `, ${lost} recorded as died` : "")}`);
  await reload();
});
