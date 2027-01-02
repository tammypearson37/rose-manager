# Rose Manager

A home for everything about growing roses: finding them, keeping track of the ones you have, and caring for them.

## Features

| | Status |
|---|---|
| **Find roses**: search several rose nurseries at once by name, breeder, hardiness zone, root type (own root or grafted) and stock, with each vendor's current price | working |
| **My roses**: personal inventory of what you grow, where and since when | planned |
| **Purchases**: every rose order, where it came from, when, and what you paid, with what's still on the way (`python -m rosemanager.import_orders` loads a CSV of past orders) | working |
| **Garden layout & design**: beds, placement and planning | planned |
| **Care & maintenance**: routines and schedules (feeding, pruning, spraying, winter prep) | planned |

## Find roses

| Code | Root type |
|---|---|
| **OR** | own root |
| **DH** | grafted on Dr. Huey |
| **MF** | grafted on *Rosa multiflora* |
| **G** | grafted, rootstock not stated |
| **?** | not stated |

### Vendors

Listed in [`config/vendors.yaml`](config/vendors.yaml). Working now: Heirloom Roses, High Garden Roses,
Edmunds' Roses, Lakeview Roses (prices in CAD), David Austin Roses (US), Antique Rose Emporium and
Rogue Valley Roses. All My Thyme,
Jackson & Perkins and High Country Roses are listed but still need their own scrapers.

### How it works

```
config/vendors.yaml ─┐
                     ├─ python -m rosemanager refresh ─→ data/vendors/<id>.json ─┐
vendor websites ─────┘                                                           ├─ build ─→ site/catalog.json ─→ site/index.html
config/overrides.yaml ───────────────────────────────────────────────────────────┘
```

- A GitHub Action ([`refresh.yml`](.github/workflows/refresh.yml)) refreshes **prices and stock nightly**,
  and re-reads every product page **weekly**. It commits the new data.
- Signed-in users can also start that nightly refresh from **Find roses → ↻ Refresh now** (see
  [Refresh on demand](#refresh-on-demand)).
- The site is static ([`site/`](site/)), so GitHub Pages can host it.
- Details of every field: [`docs/SCHEMA.md`](docs/SCHEMA.md).

## Run it locally

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m rosemanager refresh            # prices, stock, new roses
.venv/bin/python -m rosemanager refresh --details all --vendor heirloom   # slow: every product page
python3 -m http.server 8737 --directory site       # then open http://localhost:8737
```

Product pages are fetched one at a time with a pause between them. Some sites show a
"Verifying your connection" check if you go faster. When that happens the refresh stops for that vendor
and picks up where it left off next time.

## Refresh on demand

The **↻ Refresh now** link on Find roses (signed-in users only) runs the same refresh as the nightly
job: prices, stock, and product pages for new roses. The page calls the Supabase Edge Function
[`refresh-vendors`](supabase/functions/refresh-vendors/index.ts), which starts the
[`refresh.yml`](.github/workflows/refresh.yml) workflow on GitHub. The GitHub token stays in Supabase,
never in the browser. Only one refresh runs at a time.

One-time setup:

1. On GitHub, create a fine-grained personal access token (Settings → Developer settings →
   Fine-grained tokens) for **only** the `rose-manager` repo, with **Actions: Read and write**.
2. Store it in Supabase and deploy the function:

   ```bash
   supabase secrets set GH_REFRESH_TOKEN=<token>
   supabase functions deploy refresh-vendors
   ```

You can also start a refresh without the site: GitHub → Actions → Refresh rose data → Run workflow,
or `gh workflow run refresh.yml -f details=new`.

## Fixing data

Edit [`config/overrides.yaml`](config/overrides.yaml):

- `same_rose` / `separate_rose`: fix cross-vendor matching
- `root`: set a product's root type
- `breeder_prefixes`, `breeder_aliases`: decode breeder codes and unify breeder names

## Adding a vendor

1. Add it to `config/vendors.yaml`.
2. If it runs on Shopify (`<site>/products.json` returns JSON) or WooCommerce
   (`<site>/wp-json/wc/store/v1/products` returns JSON), add a small adapter class in
   [`rosemanager/vendors.py`](rosemanager/vendors.py) for how it names products and where it puts
   zone, breeder and root info. WooCommerce adapters subclass `WooCommerce`.
3. Run `python -m rosemanager refresh --vendor <id>` and check the site.

## Publishing on GitHub Pages

The repo is private for now. A free GitHub plan only serves Pages from public repos. To go live:

1. Make the repo public: Settings → General → Danger Zone → Change visibility.
2. Settings → Pages → Source: **GitHub Actions**.
3. Run the **Deploy site to GitHub Pages** workflow, or push a change under `site/`.
