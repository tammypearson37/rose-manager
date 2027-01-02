import { syncPurchases } from "./garden-sync.js";
import { supabase, getUser, renderNav, signinForm, toast, esc, fmtDate, loadCatalog } from "./app.js";

const $ = id => document.getElementById(id);
const usd = n => n == null ? "" : "$" + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = n => "$" + Math.round(Number(n) || 0).toLocaleString();
const year = o => (o.ordered_on || "").slice(0, 4) || "No date";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

const state = { user: null, orders: [], items: {}, open: new Set(), vendor: "", q: "", catalogIds: {} };

renderNav("purchases");
init();

async function init() {
  state.user = await getUser();
  supabase.auth.onAuthStateChange((_e, session) => {
    const u = session?.user || null;
    if (!!u !== !!state.user) { state.user = u; u ? start() : showSignin(); }
  });
  state.user ? start() : showSignin();
}

function showSignin() {
  $("content").hidden = true; $("head-actions").hidden = true; $("signin").hidden = false;
  signinForm($("signin"));
}

async function start() {
  $("signin").hidden = true; $("content").hidden = false; $("head-actions").hidden = false;
  $("orders").innerHTML = `<div class="empty">Loading your purchases…</div>`;
  await reload();
  openFromHash();
  loadCatalog().then(c => {
    for (const r of c.roses) state.catalogIds[r.name.toLowerCase()] = r.id;
    $("rose-list").innerHTML = c.roses.map(r => `<option value="${esc(r.name)}">`).join("");
    vendorOptions(Object.values(c.vendors).map(v => v.name));
  }).catch(() => {});
}

async function reload() {
  const [o, i] = await Promise.all([
    supabase.from("orders").select("*").order("ordered_on", { ascending: false, nullsFirst: false }),
    supabase.from("order_items").select("*").order("sort_order"),
  ]);
  const err = o.error || i.error;
  if (err) { toast("Couldn't load purchases: " + esc(err.message), 6000); return; }
  state.orders = o.data;
  state.items = {};
  for (const it of i.data) (state.items[it.order_id] ||= []).push(it);
  vendorOptions([]);
  render();
}

function vendorOptions(extra) {
  const names = [...new Set([...state.orders.map(o => o.vendor), ...extra])].sort();
  $("vendor-list").innerHTML = names.map(n => `<option value="${esc(n)}">`).join("");
  const inOrders = [...new Set(state.orders.map(o => o.vendor))].sort();
  $("f-vendor-filter").innerHTML = `<option value="">All vendors</option>` +
    inOrders.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
  $("f-vendor-filter").value = state.vendor;
}

// ------------------------------------------------------------------ numbers

const live = () => state.orders.filter(o => o.status !== "canceled");
const rosesIn = o => (state.items[o.id] || []).filter(i => i.is_rose).reduce((s, i) => s + i.quantity, 0);
const spent = os => os.reduce((s, o) => s + Number(o.total || 0), 0);

function render() {
  if (!state.orders.length) {
    $("stats").innerHTML = ""; $("coming-sec").hidden = true;
    $("by-year").innerHTML = $("by-vendor").innerHTML = "";
    $("orders").innerHTML = `<div class="empty">No purchases yet. Use <b>＋ Add order</b> when you buy roses.</div>`;
    return;
  }
  const os = live();
  const total = spent(os), roses = os.reduce((s, o) => s + rosesIn(o), 0);
  const coming = state.orders.filter(o => o.status === "ordered");
  const vendors = new Set(os.map(o => o.vendor)).size;
  $("stats").innerHTML = [
    ["Spent", usd0(total), "all orders, with shipping & tax"],
    ["Roses bought", roses, plural(os.length, "order")],
    ["Per rose", usd(roses ? total / roses : 0), "on average, all in"],
    ["Vendors", vendors, coming.length ? `${plural(coming.length, "order")} on the way` : "nothing on the way"],
  ].map(([k, v, s]) => `<div class="stat"><div class="k">${k}</div><div class="v num">${v}</div><div class="s">${s}</div></div>`).join("");

  $("coming-sec").hidden = !coming.length;
  $("coming").innerHTML = coming.map(o => {
    const items = (state.items[o.id] || []).filter(i => i.is_rose);
    return `<button type="button" class="ccard" data-open="${o.id}">
      <div class="vd">${esc(o.vendor)}</div>
      <div class="meta">${esc(items.map(i => (i.quantity > 1 ? i.quantity + " × " : "") + i.name).join(", "))}</div>
      <div class="ship">${o.expected_ship ? "Ships " + esc(o.expected_ship) : "Ship date not set"}</div>
      <div class="meta">Ordered ${esc(fmtDate(o.ordered_on) || "—")} · ${usd(o.total)}</div></button>`;
  }).join("");

  bars($("by-year"), group(os, year).sort((a, b) => b.key.localeCompare(a.key)));
  bars($("by-vendor"), group(os, o => o.vendor).sort((a, b) => b.amount - a.amount));
  drawOrders();
}

function group(os, keyOf) {
  const m = new Map();
  for (const o of os) {
    const k = keyOf(o);
    const g = m.get(k) || { key: k, amount: 0, roses: 0, orders: 0 };
    g.amount += Number(o.total || 0); g.roses += rosesIn(o); g.orders += 1;
    m.set(k, g);
  }
  return [...m.values()];
}

function bars(el, groups) {
  const max = Math.max(...groups.map(g => g.amount), 1);
  el.innerHTML = groups.map(g => `<div class="bar" title="${esc(g.key)}: ${usd(g.amount)} · ${plural(g.roses, "rose")} · ${plural(g.orders, "order")}">
      <span class="lbl">${esc(g.key)}</span>
      <span class="track"><span class="fill" style="display:block;width:${(g.amount / max * 100).toFixed(1)}%"></span></span>
      <span class="val num">${usd0(g.amount)}<small>${plural(g.roses, "rose")}</small></span></div>`).join("");
}

// ------------------------------------------------------------------ orders table

function matches(o) {
  if (state.vendor && o.vendor !== state.vendor) return false;
  const q = state.q.trim().toLowerCase();
  if (!q) return true;
  const hay = [o.vendor, o.order_number, o.notes, o.discount, ...(state.items[o.id] || []).map(i => i.name)].join(" ").toLowerCase();
  return hay.includes(q);
}

function drawOrders() {
  const list = state.orders.filter(matches);
  if (!list.length) { $("orders").innerHTML = `<div class="empty">No orders match.</div>`; return; }
  let html = `<table class="orders"><thead><tr><th>Ordered</th><th>Vendor</th><th class="hide-sm">Roses</th><th class="r">Total</th></tr></thead><tbody>`;
  let yr = null;
  for (const o of list) {
    if (year(o) !== yr) {
      yr = year(o);
      const ys = list.filter(x => year(x) === yr && x.status !== "canceled");
      html += `<tr class="yr"><td colspan="4">${esc(yr)}<span class="num">${usd(spent(ys))} · ${plural(ys.reduce((s, x) => s + rosesIn(x), 0), "rose")}</span></td></tr>`;
    }
    const items = state.items[o.id] || [];
    const roseText = items.filter(i => i.is_rose && i.quantity).map(i => (i.quantity > 1 ? i.quantity + " × " : "") + i.name).join(", ");
    const chip = o.status === "ordered" ? `<span class="chip-s ordered">On the way</span>` : o.status === "canceled" ? `<span class="chip-s canceled">Canceled</span>` : "";
    html += `<tr class="o" data-id="${o.id}" aria-expanded="${state.open.has(o.id)}">
      <td class="num" style="white-space:nowrap">${esc(fmtDate(o.ordered_on) || "—")}</td>
      <td><span class="vname">${esc(o.vendor)}</span> ${chip}<div class="ono">${o.order_number ? "#" + esc(o.order_number) : ""}</div></td>
      <td class="roses hide-sm">${esc(roseText || "—")}</td>
      <td class="r num">${usd(o.total)}</td></tr>`;
    if (state.open.has(o.id)) html += `<tr class="detail"><td colspan="4">${detail(o, items)}</td></tr>`;
  }
  $("orders").innerHTML = html + `</tbody></table>`;
}

function detail(o, items) {
  const rows = items.map(i => `<tr>
      <td>${esc(i.name)}${i.is_rose ? "" : ' <span class="dim">(not a rose)</span>'}${i.notes ? `<div class="dim">${esc(i.notes)}</div>` : ""}</td>
      <td class="r num">${i.quantity}</td>
      <td class="r num hide-sm">${i.unit_price != null ? usd(i.unit_price) : ""}</td>
      <td class="r num">${i.amount_paid != null ? usd(i.amount_paid) : ""}</td>
      <td class="hide-sm">${esc([i.size, i.root !== "?" ? i.root : ""].filter(Boolean).join(" · "))}</td></tr>`).join("");
  const bits = [
    o.discount && `Discount <b>${esc(o.discount)}</b>`,
    o.shipping != null && `Shipping <b>${Number(o.shipping) ? usd(o.shipping) : "free"}</b>`,
    o.tax != null && `Tax <b>${usd(o.tax)}</b>`,
    `Total <b>${usd(o.total)}</b>`,
    o.status === "received" && o.received_on && `Received <b>${esc(fmtDate(o.received_on))}</b>`,
    o.status === "ordered" && o.expected_ship && `Ships <b>${esc(o.expected_ship)}</b>`,
  ].filter(Boolean).map(b => `<span>${b}</span>`).join("");
  return `<table class="items"><thead><tr><th>Item</th><th class="r">Qty</th><th class="r hide-sm">List each</th><th class="r">Paid</th><th class="hide-sm">Size · root</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <div class="sumline">${bits}<button class="btn small" type="button" data-edit="${o.id}">Edit</button></div>
    ${o.notes ? `<div class="onote">${esc(o.notes)}</div>` : ""}`;
}

$("orders").addEventListener("click", e => {
  const ed = e.target.closest("[data-edit]");
  if (ed) return openOrder(state.orders.find(o => o.id === ed.dataset.edit));
  const tr = e.target.closest("tr.o"); if (!tr) return;
  state.open.has(tr.dataset.id) ? state.open.delete(tr.dataset.id) : state.open.add(tr.dataset.id);
  drawOrders();
});
$("coming").addEventListener("click", e => {
  const c = e.target.closest("[data-open]"); if (!c) return;
  state.vendor = ""; state.q = ""; $("search").value = ""; $("f-vendor-filter").value = "";
  state.open.add(c.dataset.open); drawOrders();
  document.querySelector(`tr.o[data-id="${c.dataset.open}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
});
$("f-vendor-filter").addEventListener("change", () => { state.vendor = $("f-vendor-filter").value; drawOrders(); });
let qt;
$("search").addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(() => { state.q = $("search").value; drawOrders(); }, 120); });
$("add-order").addEventListener("click", () => openOrder());
document.querySelectorAll("dialog").forEach(d => d.addEventListener("click", e => {
  if (e.target.closest("[data-close]") || e.target === d) d.close();
}));

/** purchases.html#<order id> (linked from a rose in Your roses) opens that order. */
function openFromHash() {
  const id = location.hash.slice(1);
  if (!state.orders.some(o => o.id === id)) return;
  state.open.add(id); drawOrders();
  document.querySelector(`tr.o[data-id="${id}"]`)?.scrollIntoView({ block: "center" });
}
window.addEventListener("hashchange", openFromHash);

// ------------------------------------------------------------------ add / edit an order

const dlg = $("order-dialog");
let editing = null;

function itemRow(i = {}) {
  const div = document.createElement("div");
  div.className = "itemrow";
  div.dataset.rose = i.is_rose === false ? "n" : "y";
  div.innerHTML = `<input class="input" data-f="name" list="rose-list" placeholder="Rose name" value="${esc(i.name || "")}" aria-label="Rose or item">
    <input class="input num" data-f="quantity" type="number" min="0" step="1" value="${i.quantity ?? 1}" aria-label="Quantity">
    <input class="input num list" data-f="unit_price" type="number" min="0" step="0.01" value="${i.unit_price ?? ""}" aria-label="List price each">
    <input class="input num" data-f="amount_paid" type="number" min="0" step="0.01" value="${i.amount_paid ?? ""}" aria-label="Paid for the line">
    <button type="button" class="x" aria-label="Remove item">×</button>`;
  div.querySelector(".x").onclick = () => div.remove();
  // keep the fields an edit can't see (size, root, notes…) so saving doesn't lose them
  div._keep = i;
  return div;
}

function openOrder(o = null) {
  editing = o;
  $("order-title").textContent = o ? "Edit order" : "Add an order";
  $("o-vendor").value = o?.vendor || ""; $("o-number").value = o?.order_number || "";
  $("o-date").value = o?.ordered_on || ""; $("o-status").value = o?.status || "ordered";
  $("o-received").value = o?.received_on || ""; $("o-ship").value = o?.expected_ship || "";
  $("o-shipping").value = o?.shipping ?? ""; $("o-tax").value = o?.tax ?? ""; $("o-total").value = o?.total ?? "";
  $("o-discount").value = o?.discount || ""; $("o-notes").value = o?.notes || "";
  $("itemrows").innerHTML = "";
  const items = o ? (state.items[o.id] || []) : [];
  (items.length ? items : [{}]).forEach(i => $("itemrows").append(itemRow(i)));
  $("delete-order").hidden = !o;
  dlg.showModal();
  if (!o) $("o-vendor").focus();
}

$("add-item").addEventListener("click", () => { const r = itemRow(); $("itemrows").append(r); r.querySelector("input").focus(); });

$("order-form").addEventListener("submit", async e => {
  e.preventDefault();
  const num = v => v === "" ? null : Number(v);
  const items = [...$("itemrows").children].map((row, n) => {
    const f = k => row.querySelector(`[data-f="${k}"]`).value.trim();
    const name = f("name"); if (!name) return null;
    const keep = row._keep || {};
    const catalogId = state.catalogIds[name.toLowerCase()] || (keep.name === name ? keep.catalog_rose_id : null) || null;
    return {
      name, quantity: num(f("quantity")) ?? 1, unit_price: num(f("unit_price")), amount_paid: num(f("amount_paid")),
      catalog_rose_id: catalogId, is_rose: keep.is_rose ?? true,
      size: keep.size ?? null, root: keep.root ?? "?", notes: keep.notes ?? null, sort_order: n,
    };
  }).filter(Boolean);
  const shipping = num($("o-shipping").value), tax = num($("o-tax").value);
  let total = num($("o-total").value);
  if (total == null && items.some(i => i.amount_paid != null))
    total = Math.round((items.reduce((s, i) => s + (i.amount_paid || 0), 0) + (shipping || 0) + (tax || 0)) * 100) / 100;
  const status = $("o-status").value;
  const row = {
    vendor: $("o-vendor").value.trim(), order_number: $("o-number").value.trim() || null,
    ordered_on: $("o-date").value || null, status,
    received_on: status === "received" ? ($("o-received").value || null) : null,
    expected_ship: $("o-ship").value.trim() || null,
    shipping, tax, total, discount: $("o-discount").value.trim() || null, notes: $("o-notes").value.trim() || null,
  };
  if (!row.vendor) return;
  $("save-order").disabled = true;
  const q = editing ? supabase.from("orders").update(row).eq("id", editing.id) : supabase.from("orders").insert({ ...row, source: "app" });
  const { data, error } = await q.select().single();
  if (error) { $("save-order").disabled = false; toast("Couldn't save: " + esc(error.message), 6000); return; }
  // replace the order's items with what's in the form
  const del = await supabase.from("order_items").delete().eq("order_id", data.id);
  const ins = items.length && !del.error
    ? await supabase.from("order_items").insert(items.map(i => ({ ...i, order_id: data.id }))) : { error: del.error };
  $("save-order").disabled = false;
  if (ins.error) { toast("Saved the order, but not its items: " + esc(ins.error.message), 6000); }
  else toast(editing ? "Order saved" : `Added your ${esc(data.vendor)} order`);
  dlg.close();
  state.open.add(data.id);
  await syncPurchases().catch(() => {});  // roses on the way show under Ordered in Your roses
  await reload();
});

$("delete-order").addEventListener("click", async () => {
  if (!editing || !confirm(`Delete this ${editing.vendor} order and its items? This can't be undone.`)) return;
  const { error } = await supabase.from("orders").delete().eq("id", editing.id);
  if (error) { toast("Couldn't delete: " + esc(error.message), 6000); return; }
  dlg.close(); toast("Order deleted"); await reload();
});
