// Shared by every page: Supabase client, sign-in state, top navigation, small UI helpers.
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/+esm";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

// "implicit" lets a sign-in link work in whichever browser opens it. ("pkce" only works in the
// browser that asked for the link, which breaks when the email app opens a different one.)
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { flowType: "implicit", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

export const ROOTS = [
  ["OR", "Own root"], ["DH", "Grafted on Dr. Huey"], ["MF", "Grafted on multiflora"],
  ["G", "Grafted, rootstock not stated"], ["?", "Root type not stated"],
];

export const STATUSES = [
  ["growing", "Growing"], ["wishlist", "Wishlist"], ["ordered", "Ordered"],
  ["moved", "Moved"], ["removed", "Removed"], ["died", "Died"],
];

export const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const rootBadge = r => {
  const label = (ROOTS.find(x => x[0] === r) || [, ""])[1];
  return `<span class="root ${r === "?" ? "unk" : esc(r)}" title="${esc(label)}">${esc(r || "?")}</span>`;
};

export async function getUser() {
  const { data } = await supabase.auth.getSession();
  return data.session?.user || null;
}

/** The page the sign-in email should bring you back to (no hash or query). */
export function pageUrl(file) {
  const u = new URL(file, location.href);
  u.hash = ""; u.search = "";
  return u.toString();
}

export async function sendSignInLink(email) {
  return supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: false, emailRedirectTo: pageUrl("my-roses.html") },
  });
}

export function renderNav(active) {
  const nav = document.createElement("nav");
  nav.className = "topnav";
  nav.innerHTML = `
    <div class="topnav-inner">
      <a class="brand" href="index.html">Rose Manager</a>
      <div class="links">
        <a href="index.html" ${active === "find" ? 'aria-current="page"' : ""}>Find roses</a>
        <a href="my-roses.html" ${active === "mine" ? 'aria-current="page"' : ""}>My roses</a>
      </div>
      <div class="account" id="account"></div>
    </div>`;
  document.body.prepend(nav);

  const draw = user => {
    const el = nav.querySelector("#account");
    el.innerHTML = user
      ? `<span class="who" title="${esc(user.email)}">${esc(user.email)}</span><button type="button" class="linkish" id="signout">Sign out</button>`
      : `<a href="my-roses.html" class="linkish">Sign in</a>`;
    el.querySelector("#signout")?.addEventListener("click", async () => {
      await supabase.auth.signOut();
      location.reload();
    });
    document.body.classList.toggle("signed-in", !!user);
  };
  getUser().then(draw);
  supabase.auth.onAuthStateChange((_e, session) => draw(session?.user || null));
}

let toastTimer;
export function toast(html, ms = 3500) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast"; el.className = "toast"; el.setAttribute("role", "status");
    document.body.append(el);
  }
  el.innerHTML = html;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), ms);
}

let catalogPromise;
export function loadCatalog() {
  catalogPromise ||= fetch("catalog.json", { cache: "no-cache" }).then(r => r.json());
  return catalogPromise;
}

/** Fields for a new plant, taken from a catalog rose. */
export function plantFromCatalog(rose) {
  const roots = new Set(rose.listings.flatMap(l => l.offers.map(o => o.root)));
  const breeder = /^(No breeder listed|Unrecognized code)/.test(rose.breeder) ? null : rose.breeder;
  return {
    catalog_rose_id: rose.id,
    name: rose.name,
    breeder,
    breeder_code: rose.code || null,
    root: roots.size === 1 ? [...roots][0] : "?",
  };
}
