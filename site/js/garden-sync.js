// Keeps Your roses in step with Purchases. One card per variety; its count is the plants you have now.
//
// - Roses on an order that's on the way are linked to their variety's card (a new Ordered card if you
//   don't have one) but not counted yet: the card shows "+N on the way".
// - When the order arrives they're added to the count, and an Ordered card moves to Growing.
// - Roses from orders that arrived before the card existed aren't added by themselves (you may have
//   lost them or given them away). They wait in "From your purchases" until you mark them
//   Growing, Died or Skip.
import { supabase, loadCatalog, plantFromCatalog } from "./app.js";

export const varietyKey = x => x.catalog_rose_id || "name:" + x.name.trim().toLowerCase();
export const ACTIVE = ["growing", "ordered", "wishlist"];
const sum = items => items.reduce((s, i) => s + i.quantity, 0);

/** Purchase details for a card, from the order items of one variety. */
export function plantFromItems(items, ordersById, catalog, extra = {}) {
  const rose = catalog?.roses.find(r => r.id === items[0].catalog_rose_id);
  const base = rose ? plantFromCatalog(rose) : { name: items[0].name, catalog_rose_id: items[0].catalog_rose_id };
  const dates = items.map(i => ordersById[i.order_id]?.ordered_on).filter(Boolean).sort();
  const root = items.map(i => i.root).find(r => r && r !== "?");
  const paid = items.some(i => i.amount_paid != null) ? items.reduce((s, i) => s + Number(i.amount_paid || 0), 0) : null;
  return {
    ...base,
    root: root || base.root || "?",
    quantity: sum(items),
    vendor: [...new Set(items.map(i => ordersById[i.order_id]?.vendor).filter(Boolean))].join(", ") || null,
    purchased_on: dates[0] || null,
    price_paid: paid == null ? null : Math.round(paid * 100) / 100,
    size_purchased: items.map(i => i.size).find(Boolean) || null,
    ...extra,
  };
}

/** Purchase fields only (no name or breeder), for filling in a card that already exists. */
export function purchaseDetails(items, ordersById) {
  const { name, catalog_rose_id, breeder, breeder_code, root, ...rest } = plantFromItems(items, ordersById, null);
  return rest;
}

/** Bring Your roses up to date with Purchases. Returns the fresh rows, what's on the way and what's waiting for review. */
export async function syncPurchases() {
  const load = () => Promise.all([
    supabase.from("plants").select("*").order("name"),
    supabase.from("orders").select("id, vendor, order_number, ordered_on, status"),
    supabase.from("order_items").select("*").eq("is_rose", true),
  ]);
  let [p, o, i] = await load();
  const err = p.error || o.error || i.error;
  if (err) throw err;
  const ordersById = Object.fromEntries(o.data.map(x => [x.id, x]));
  const st = it => ordersById[it.order_id]?.status;
  const live = it => it.quantity > 0 && st(it) && st(it) !== "canceled";
  const upd = (t, row, ids) => supabase.from(t).update(row).in("id", ids);
  let changed = false;

  // 1. link unlinked purchases to their variety's card
  const cardFor = {};
  for (const pl of p.data) if (ACTIVE.includes(pl.status)) cardFor[varietyKey(pl)] ||= pl;
  const newOrdered = {};
  for (const it of i.data) {
    if (it.plant_id || it.skip_garden || !live(it)) continue;
    const card = cardFor[varietyKey(it)];
    if (!card) { if (st(it) === "ordered") (newOrdered[varietyKey(it)] ||= []).push(it); continue; }
    if (st(it) === "ordered") {
      await upd("order_items", { plant_id: card.id, counted: false }, [it.id]);
      if (card.status === "wishlist") {
        await supabase.from("plants").update({ ...purchaseDetails([it], ordersById), quantity: 0, status: "ordered" }).eq("id", card.id);
        card.status = "ordered";
      }
    } else {
      // Arrived. Bought after the card was made (or off the wishlist): add it to the count.
      // Bought before: leave it for you to check in "From your purchases".
      if (card.status !== "wishlist" && it.created_at <= card.created_at) continue;
      await upd("order_items", { plant_id: card.id, counted: true }, [it.id]);
      if (card.status === "wishlist") {
        await supabase.from("plants").update({ ...purchaseDetails([it], ordersById), status: "growing" }).eq("id", card.id);
        card.status = "growing"; card.quantity = it.quantity;
      } else {
        card.quantity += it.quantity;
        await supabase.from("plants").update({ quantity: card.quantity }).eq("id", card.id);
      }
    }
    changed = true;
  }
  if (Object.keys(newOrdered).length) {
    const catalog = await loadCatalog().catch(() => null);
    for (const items of Object.values(newOrdered)) {
      const { data, error } = await supabase.from("plants")
        .insert(plantFromItems(items, ordersById, catalog, { status: "ordered", quantity: 0 })).select("id").single();
      if (!error) await upd("order_items", { plant_id: data.id, counted: false }, items.map(x => x.id));
    }
    changed = true;
  }
  if (changed) [p, o, i] = await load();

  // 2. orders that arrived: add their roses to the count; Ordered cards with nothing left on the way move to Growing
  for (const pl of p.data) {
    const mine = i.data.filter(it => it.plant_id === pl.id && live(it));
    const arrived = mine.filter(it => !it.counted && st(it) === "received");
    const stillComing = mine.some(it => !it.counted && st(it) === "ordered");
    const row = {};
    if (arrived.length) {
      row.quantity = pl.quantity + sum(arrived);
      await upd("order_items", { counted: true }, arrived.map(x => x.id));
    }
    if (pl.status === "ordered" && !stillComing && (arrived.length || mine.length)) row.status = "growing";
    if (Object.keys(row).length) { await supabase.from("plants").update(row).eq("id", pl.id); changed = true; }
  }
  if (changed) [p, o, i] = await load();

  // 3. on the way, per card; and arrived roses not in Your roses yet, grouped by variety
  const coming = {}, review = {};
  for (const it of i.data) {
    if (!live(it)) continue;
    if (it.plant_id && !it.counted && st(it) === "ordered") coming[it.plant_id] = (coming[it.plant_id] || 0) + it.quantity;
    if (!it.plant_id && !it.skip_garden && st(it) === "received") (review[varietyKey(it)] ||= []).push(it);
  }
  return { plants: p.data, orders: o.data, ordersById, items: i.data, review: Object.values(review), coming };
}
