# Data schema

Rose Manager keeps three kinds of data:

| Where | Who writes it | What |
|---|---|---|
| `config/vendors.yaml` | you | the vendor sites to scrape |
| `config/overrides.yaml` | you | corrections and lookup tables |
| `data/vendors/<id>.json` | the refresh | everything scraped from one vendor |
| `site/catalog.json` | the build | all vendors merged into one record per rose, for the web page |

## Records

```
Rose (one per cultivar, built by matching)
 └─ Listing (one vendor product page)
     └─ Offer (one size / form: price, stock, root)
```

### Vendor (`config/vendors.yaml`)

| Field | Meaning |
|---|---|
| `id` | short unique name; also the data file name |
| `name`, `url` | display name and home page |
| `platform` | `shopify`, `woocommerce` (supported), `squarespace`, `custom` |
| `adapter` | vendor-specific parser in `rosemanager/vendors.py` |
| `currency` | `USD`, `CAD`, … |
| `default_root` | root code when a product doesn't say (`OR`/`DH`/`MF`/`G`); omit for unknown |
| `grafted_root` | code for "grafted"/"budded" without a named rootstock (usually `G`) |
| `detail_pages` | `true` if zone/breeder only appear on product pages (read slowly, weekly) |
| `enabled` | `false` to skip |

### Listing (`data/vendors/<id>.json` → `listings[]`)

| Field | Meaning |
|---|---|
| `handle`, `product_id`, `url`, `title` | the vendor's product |
| `name` | rose name with the vendor's prefixes/suffixes removed (for matching) |
| `form` | `Patio tree`, `Standard tree`, `36″ Tree`… when not a bush |
| `class`, `color`, `fragrance`, `year` | as the vendor states them |
| `breeder_listed` | breeder name the vendor states |
| `breeder_code` | registered cultivar code, e.g. `KORfloci111` |
| `zone_min`, `zone_max`, `zone_text` | vendor's hardiness zone; `zone_max` null = open-ended ("4+") |
| `bundle` | true for multi-rose collections (left out of the site) |
| `page_fields`, `details_checked_at` | which fields came from the product page, and when it was read |
| `offers[]` | see below |

### Offer (`listings[].offers[]`)

| Field | Meaning |
|---|---|
| `variant_id`, `label` | the vendor's variant and its raw label |
| `size` | normalized: `Bare root`, `1-gal`, `Band`, `Small (band)`, tree forms… |
| `root` | `OR` own root · `DH` Dr. Huey · `MF` multiflora · `G` grafted, rootstock not stated · `?` unknown |
| `root_source` | `page` (stated on the product), `vendor_default`, `override`, `unknown` |
| `price`, `compare_at` | in the vendor's currency; `compare_at` only when it's a real markdown |
| `in_stock` | from the vendor's catalog |

### Rose (`site/catalog.json` → `roses[]`)

Built by `rosemanager/build.py`. Listings are grouped when they share a **breeder code**, or else a
**normalized name** (marks, accents, punctuation, "The …" and a trailing "Rose" ignored). Two listings
with the same name but different registered codes are kept apart. `overrides.yaml` can force a merge
(`same_rose`) or a split (`separate_rose`).

| Field | Meaning |
|---|---|
| `name`, `class`, `color`, `year`, `fragrance`, `image` | first non-empty value, in `vendors.yaml` order |
| `breeder`, `breeder_source` | a stated name beats one decoded from the code prefix (`listed` > `code` > `unknown`) |
| `code` | breeder code |
| `zone_min`, `zone_max` | widest range across vendors |
| `listings[]` | each vendor's listing with its offers and its own zone |

## Root type rules

For each offer, the first of these that applies:

1. `overrides.yaml` → `root: {"vendor:handle": OR}`
2. the variant label or product text says it ("Own Root", "Budded", "Grafted on Rosa Multiflora", "Dr. Huey")
3. the vendor's `default_root`
4. `?`

## Refresh schedule

| Run | Reads | Updates |
|---|---|---|
| nightly | each vendor's catalog feed (a few requests) + pages of newly added roses | prices, stock, sizes, feed details, new roses |
| weekly (Sunday) | every product page, one at a time | zone, breeder, year, etc. from pages |
