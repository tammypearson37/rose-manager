"""Shop scraping plus one small adapter per vendor for its naming, tag and page quirks.

Each adapter turns a product (from Shopify's /products.json, or a WooCommerce store's Store API
reshaped to look like one) into a *listing* with *offers*:

  listing: one vendor product page for one rose
  offer:   one size/form of that listing, with price, stock and root type
"""
import html
import os
import re

from .common import (Blocked, Fetcher, clean, html_lines, html_text, now, parse_zone,
                     root_from_text, size_label, strip_marks, to_float, zones_from_list)

PLATFORMS = ("shopify", "woocommerce")  # platforms with a feed reader below


class Shopify:
    """Defaults that work for a plain Shopify store. Adapters override what differs."""

    #: True when the variant labels / description can name the root type
    root_in_text = True

    def __init__(self, cfg, breeders):
        self.cfg = cfg
        self.breeders = breeders
        self.base = cfg["url"].rstrip("/")

    # ---- the whole catalog, as Shopify-shaped product dicts
    def fetch_feed(self, fetcher, log):
        products, page = [], 1
        while True:
            data = fetcher.json(f"{self.base}/products.json?limit=250&page={page}")
            batch = (data or {}).get("products", [])
            products += batch
            if len(batch) < 250:
                break
            page += 1
        log(f"  catalog: {len(products)} products in {page} page(s)")
        return products

    # ---- which products are roses
    def is_rose(self, p):
        return "rose" in (p.get("product_type") or "").lower()

    # ---- listing fields available in the catalog feed
    def feed_fields(self, p):
        return {"name": clean(p["title"])}

    # ---- listing fields from the product page (only if detail_pages)
    def page_fields(self, page):
        return {}

    # ---- offers
    def variant_root_text(self, p, v):
        return " ".join(filter(None, [v.get("title"), v.get("option1"), v.get("option2"), v.get("option3")]))

    def body_root_text(self, p):
        return ""

    def variant_size(self, p, v):
        return size_label(v.get("title"))

    def offers(self, p, listing, root_overrides):
        grafted = self.cfg.get("grafted_root") or "G"
        body_root = root_from_text(self.body_root_text(p), grafted)
        out = []
        for v in p.get("variants", []):
            root, source = None, None
            key = f"{self.cfg['id']}:{p['handle']}"
            if key in root_overrides:
                root, source = root_overrides[key], "override"
            if not root and self.root_in_text:
                root = root_from_text(self.variant_root_text(p, v), grafted)
                source = "page" if root else None
            if not root and body_root:
                root, source = body_root, "page"
            if not root and self.cfg.get("default_root"):
                root, source = self.cfg["default_root"], "vendor_default"
            out.append({
                "variant_id": v["id"],
                "label": clean(v.get("title")) if v.get("title") != "Default Title" else "",
                "size": self.join_form(listing.get("form"), self.variant_size(p, v)),
                "root": root or "?",
                "root_source": source or "unknown",
                "price": to_float(v.get("price")),
                "compare_at": to_float(v.get("compare_at_price")),
                "in_stock": bool(v.get("available")),
            })
        for o in out:
            if o["price"] is not None and o["price"] <= 0:  # placeholder variants
                o["price"] = None
            # drop compare_at that isn't a real markdown
            if o["compare_at"] is not None and (o["price"] is None or o["compare_at"] <= o["price"]):
                o["compare_at"] = None
        return out

    @staticmethod
    def join_form(form, size):
        return " ".join(x for x in (form, size) if x)

    # ---- helpers
    def url(self, p):
        return p.get("permalink") or f"{self.base}/products/{p['handle']}"

    def image(self, p):
        imgs = p.get("images") or []
        return imgs[0]["src"] if imgs else None

    def known_breeder_tag(self, tags):
        for t in tags:
            if self.breeders.is_known(t):
                return self.breeders.name(t)
        return ""


# ---------------------------------------------------------------- Heirloom Roses

class Heirloom(Shopify):
    root_in_text = False  # everything is own-root; variant options are garden tags

    SKIP = re.compile(r"collection|cutting garden|last chance|bouquet|bouqet", re.I)

    def is_rose(self, p):
        return p.get("product_type") == "Rose" and not self.SKIP.search(p["title"] + " " + p["handle"])

    def feed_fields(self, p):
        zones = [int(m.group(1)) for t in p.get("tags", []) for m in [re.fullmatch(r"Zone (\d+)", t)] if m]
        zmin, zmax, ztext = zones_from_list(zones)
        return {"name": clean(p["title"]), "zone_min": zmin, "zone_max": zmax, "zone_text": ztext}

    def offers(self, p, listing, root_overrides):
        # Variants are only "Black Tag"/"Pink Tag" add-ons: collapse to one offer.
        offers = super().offers(p, listing, root_overrides)
        if len(offers) <= 1:
            return offers
        best = min(offers, key=lambda o: o["price"] or 1e9)
        best = dict(best, label="", size=listing.get("form") or "",
                    in_stock=any(o["in_stock"] for o in offers))
        return [best]

    LABELS = {"Type": "class", "Color": "color", "Fragrance": "fragrance", "Hardiness Zone": "zone",
              "Size": "plant_size", "Rebloom": "rebloom", "Bloom Type": "bloom_type", "Year": "year",
              "Breeder Code": "breeder_code", "Breeder": "breeder_listed"}

    def page_fields(self, page):
        lines = html_lines(page)
        try:
            i = next(k for k, x in enumerate(lines) if x.lower() == "rose details")
        except StopIteration:
            return {"bundle": True}
        raw, j = {}, i + 1
        while j < len(lines) and lines[j] != "More Like This" and j - i < 60:
            label, j = lines[j], j + 1
            vals = []
            while j < len(lines) and lines[j] not in self.LABELS and lines[j] != "More Like This":
                vals.append(lines[j])
                j += 1
            raw[label] = " ".join(v for v in vals if v != "Zone")
        out = {self.LABELS[k]: v for k, v in raw.items() if k in self.LABELS and v}
        if "zone" in out:
            out["zone_min"], out["zone_max"], out["zone_text"] = parse_zone(out.pop("zone"))
        return out


# ---------------------------------------------------------------- High Garden Roses

class HighGarden(Shopify):
    SUFFIX = re.compile(
        r"\s+(?:(?:English|Japanese|German|French|American|Scottish|Dutch|Danish|Chinese|Kenyan|"
        r"Ecuadorian|New Zealand|British|Belgian|Italian|Spanish|Canadian|Irish|Australian)\s+)?"
        r"(?:Florist|Garden)?\s*(Shrub|Hybrid Tea|Climbing|Floribunda|Grandiflora|Miniature|Rambler|"
        r"Rambling|Polyantha|Patio|Spray|Groundcover)?\s*Rose\s*$", re.I)
    SIZES = {"S": "Small (band)", "S/M": "Small-medium", "M": "Medium", "M/L": "Medium-large", "L": "Large"}

    def is_rose(self, p):
        if any(o["name"] == "Denominations" for o in p.get("options", [])):
            return False
        return not re.search(r"gift card|collection|bundle", p["title"], re.I)

    def feed_fields(self, p):
        title = clean(p["title"])
        m = self.SUFFIX.search(title)
        name = title[:m.start()].strip() if m else title
        out = {"name": name, "class": (m.group(1) or "").title() if m and m.group(1) else ""}
        if re.fullmatch(r"[A-Z]{3}[a-z]\w+", name):
            out["breeder_code"] = name
        b = self.known_breeder_tag(p.get("tags", []))
        if b:
            out["breeder_listed"] = b
        return out

    def variant_size(self, p, v):
        for opt, val in zip(p.get("options", []), [v.get("option1"), v.get("option2"), v.get("option3")]):
            if opt["name"].lower() == "size" and val:
                return self.SIZES.get(val, val)
        return ""

    def page_fields(self, page):
        text = " ".join(html_lines(page))
        out = {}
        keys = {"Suitable for zones": "zone", "Breeder": "breeder_listed",
                "Year of introduction": "year", "Origin": "origin", "Fragrance": "fragrance",
                "Shrub size": "plant_size", "Repeat bloomer": "rebloom"}
        labels = list(keys) + ["Bloom form", "Bloom size", "Growth habit", "Disease resistance", "Vase life",
                               "Petal count", "Color", "Colour", "Height", "Thorns"]
        stop = r"(?=\s(?:" + "|".join(re.escape(x) for x in labels) + r")\s*:|\sSizes\b|$)"
        for label, field in keys.items():
            m = re.search(re.escape(label) + r"\s*:\s*(.+?)\s*" + stop, text)
            if m:
                out[field] = m.group(1).strip()[:80]
        if "zone" in out:
            out["zone_min"], out["zone_max"], out["zone_text"] = parse_zone(out.pop("zone"))
        if "year" in out:
            y = re.search(r"\d{4}", out["year"])
            out["year"] = y.group(0) if y else ""
        return out


# ---------------------------------------------------------------- Edmunds' Roses

class Edmunds(Shopify):
    def is_rose(self, p):
        return p.get("product_type") == "Roses" and p["title"].lower().startswith("rose")

    def feed_fields(self, p):
        parts = [x.strip() for x in clean(p["title"]).split(",")]
        if len(parts) >= 3 and parts[0].lower() == "rose":
            cls, name = parts[1], ", ".join(parts[2:])
        else:
            cls, name = "", clean(p["title"])
        name = name.rstrip(". ")
        out = {"name": name, "class": cls}
        if "tree" in cls.lower():
            out["form"] = cls.replace('"', "″")
            out["class"] = ""
        body = html_text(p.get("body_html"))
        m = re.search(r"Hybridi[sz]er:\s*([^,|]+?)\s*(?:,\s*(\d{4}))?\s*(?:\||$|,)", body)
        if m:
            out["breeder_listed"] = m.group(1).strip()
            if m.group(2):
                out["year"] = m.group(2)
        m = re.search(r"\bZones?\s+(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\b", body) or \
            re.search(r"\bZone\s+(\d{1,2})\s+hardy", body, re.I)
        if m:
            out["zone_min"], out["zone_max"], out["zone_text"] = parse_zone(m.group(0))
        return out

    def body_root_text(self, p):
        body = html_text(p.get("body_html"))
        m = re.search(r"OWN\s*-?\s*ROOT|Bare Root (?:Budded|Own Root)", body, re.I)
        if m:
            return m.group(0)
        if re.search(r'\bTree\b', p["title"]):
            return "budded"  # tree roses are always budded onto a standard
        return ""


# ---------------------------------------------------------------- Lakeview Roses

class Lakeview(Shopify):
    root_in_text = False  # all grafted onto multiflora (vendor default)

    def is_rose(self, p):
        return p.get("product_type") not in ("", "Gift Card", None)

    def feed_fields(self, p):
        tags = p.get("tags", [])
        out = {"name": clean(p["title"])}
        cls = p.get("product_type") or ""
        if "austin" in cls.lower():
            out["breeder_listed"] = "David Austin"
            cls = "Shrub"
        out["class"] = cls.split("-")[0]
        for t in tags:
            t2 = t.rstrip("'’")
            if re.fullmatch(r"[A-Z]{3}[a-z][\w]*", t2) and "breeder_code" not in out:
                out["breeder_code"] = t2
            elif re.fullmatch(r"(18|19|20)\d\d", t):
                out["year"] = t
            elif "USDA" in t and "zone_min" not in out:
                out["zone_min"], out["zone_max"], out["zone_text"] = parse_zone(t)
                out["zone_text"] = "USDA " + re.search(r"USDA\s*([\d\-+ ]+)", t).group(1).strip()
        b = self.known_breeder_tag(tags)
        if b and "breeder_listed" not in out:
            out["breeder_listed"] = b
        return out


# ---------------------------------------------------------------- David Austin Roses (US)

class DavidAustin(Shopify):
    root_in_text = False  # sold grafted; rootstock not stated (vendor default G)

    def is_rose(self, p):
        tags = p.get("tags", [])
        return ("rose-finder-product" in tags
                and not re.search(r"bundle|collection|print|hedging|gift", p["title"], re.I))

    def feed_fields(self, p):
        out = {"name": clean(p["title"])}
        ptype = p.get("product_type") or ""
        m = re.match(r"English\s+(Patio|Standard)\s+Tree\s+Rose", ptype, re.I)
        if m:
            out["form"] = m.group(1).title() + " tree"
            out["class"] = ""
        else:
            out["class"] = ptype
        if ptype.lower().startswith("english"):
            out["breeder_listed"] = "David Austin"  # "English" roses are David Austin's own breeding
        zones = []
        for t in p.get("tags", []):
            m = re.fullmatch(r"filter_zone:\s*(\d+)", t)
            if m:
                zones.append(int(m.group(1)))
            m = re.match(r"appelation:\s*(\S+)", t)
            if m:
                out["breeder_code"] = m.group(1)[:3].upper() + m.group(1)[3:]
            m = re.match(r"characteristics \| \d+ \| (Breeder|Year of Introduction|Colour|Fragrance):\s*(.+)", t)
            if m:
                field = {"Breeder": "breeder_listed", "Year of Introduction": "year",
                         "Colour": "color", "Fragrance": "fragrance"}[m.group(1)]
                val = m.group(2).strip()
                if field == "breeder_listed" and val.isupper():
                    val = val.title()
                if field == "year":
                    y = re.search(r"\d{4}", val)
                    val = y.group(0) if y else ""
                out[field] = val
            m = re.match(r"rose_finder_colour:\s*(.+)", t)
            if m and "color" not in out:
                out["color"] = m.group(1).strip()
        out["zone_min"], out["zone_max"], out["zone_text"] = zones_from_list(zones)
        return out


# ---------------------------------------------------------------- Antique Rose Emporium

class AntiqueRoseEmporium(Shopify):
    root_in_text = False  # everything is own-root (vendor default)

    # "Earth Angel™ - Parfuma®": the part after " - " is the series
    SERIES = re.compile(r"\s+-\s+[^-]+®\s*$")

    def is_rose(self, p):
        return p.get("product_type") == "Rose"

    def feed_fields(self, p):
        return {"name": self.SERIES.sub("", clean(p["title"]))}

    def variant_size(self, p, v):
        return "2-gal"  # every product page: "2-gallon own-root rose"; one variant per rose

    LABELS = {"Class:": "class", "Color:": "color", "Growth Habit:": "habit", "Fragrant:": "fragrant",
              "Hips:": "hips", "Blooms:": "rebloom", "Mature Height:": "plant_size",
              "Climate Zones:": "zones", "Year of Introduction:": "year"}

    def page_fields(self, page):
        lines = html_lines(page)
        raw = {}
        for i, x in enumerate(lines[:-1]):
            if x in self.LABELS and self.LABELS[x] not in raw:
                raw[self.LABELS[x]] = lines[i + 1]
        out = {}
        cls = raw.get("class", "")
        if cls.lower() in ("", "unclassified"):
            cls = raw.get("habit", "") if raw.get("habit", "").lower() == "climber" else ""
        if cls:
            out["class"] = cls
        if raw.get("color"):
            out["color"] = raw["color"]
        if raw.get("fragrant", "").lower() in ("yes", "no"):
            out["fragrance"] = "Fragrant" if raw["fragrant"].lower() == "yes" else "None to light"
        for k in ("rebloom", "plant_size"):
            if raw.get(k):
                out[k] = raw[k]
        y = re.search(r"\b(1[5-9]\d\d|20\d\d)\b", raw.get("year", ""))
        if y:
            out["year"] = y.group(1)
        zones = [int(z) for z in re.findall(r"zone\s*(\d{1,2})", raw.get("zones", ""), re.I)]
        if zones:
            out["zone_min"], out["zone_max"], out["zone_text"] = zones_from_list(zones)
        return out


# ---------------------------------------------------------------- WooCommerce

class WooCommerce(Shopify):
    """A WooCommerce store, read from its public Store API and reshaped to look like Shopify."""

    PER_PAGE = 100

    def fetch_feed(self, fetcher, log):
        products, page = [], 1
        while True:
            batch = fetcher.json(f"{self.base}/wp-json/wc/store/v1/products?per_page={self.PER_PAGE}&page={page}") or []
            products += [self.reshape(p) for p in batch]
            if len(batch) < self.PER_PAGE:
                break
            page += 1
        log(f"  catalog: {len(products)} products in {page} page(s)")
        return products

    @staticmethod
    def reshape(p):
        prices = p.get("prices") or {}
        unit = 10 ** int(prices.get("currency_minor_unit") or 0)
        money = lambda x: (int(x) / unit) if str(x or "").lstrip("-").isdigit() else None
        price, regular = money(prices.get("price")), money(prices.get("regular_price"))
        return {
            "id": p["id"], "handle": p["slug"], "title": html.unescape(p.get("name") or ""),
            "permalink": p.get("permalink"), "product_type": p.get("type"),
            "tags": [t["name"] for t in p.get("tags") or []],
            "categories": [html.unescape(c["name"]) for c in p.get("categories") or []],
            "body_html": (p.get("short_description") or "") + (p.get("description") or ""),
            "sku": p.get("sku"),
            "images": [{"src": i["src"]} for i in p.get("images") or [] if i.get("src")],
            "options": [],
            "variants": [{"id": p["id"], "title": "Default Title", "price": price,
                          "compare_at_price": regular if p.get("on_sale") else None,
                          "available": bool(p.get("is_in_stock"))}],
        }


# ---------------------------------------------------------------- Rogue Valley Roses

class RogueValley(WooCommerce):
    root_in_text = False  # everything is own-root from cuttings (vendor default)

    CLASSES = ("Hybrid Tea", "Floribunda", "Grandiflora", "Polyantha", "Miniature", "Mini-Flora",
               "Large-Flowered Climber", "Climber", "Rambler", "Hybrid Wichurana", "Hybrid Multiflora",
               "Hybrid Perpetual", "Hybrid Musk", "Hybrid Rugosa", "Rugosa", "Hybrid China", "China",
               "Tea", "Noisette", "Bourbon", "Hybrid Bourbon", "Portland", "Damask", "Damask Perpetual",
               "Gallica", "Hybrid Gallica", "Alba", "Centifolia", "Moss", "Hybrid Spinosissima",
               "Hybrid Foetida", "Hybrid Eglanteria", "Hybrid Setigera", "Hybrid Kordesii",
               "Hybrid Moyesii", "Hybrid Bracteata", "Hybrid Gigantea", "Species", "Shrub")
    # "Dark red Hybrid Tea." style sentence; most descriptions are prose and state no class
    CLASS_RE = re.compile(r"(?:^|\.\s+)([A-Za-z ,/-]{0,40}?)\s*\b(Climbing\s+)?(" +
                          "|".join(sorted(map(re.escape, CLASSES), key=len, reverse=True)) + r")\.")

    def is_rose(self, p):
        if p.get("product_type") != "simple" or not p["variants"][0]["price"]:
            return False
        return not {"Gift Card", "Mystery Rose"} & set(p.get("categories", []))

    def feed_fields(self, p):
        title = strip_marks(clean(p["title"])).replace("*", "").strip()
        name = re.sub(r"\s*\(.*\)\s*$", "", title)  # "Madrigal (Courageous)": keep the main name
        name = re.sub(r"\s+Cl\.?$", " Climbing", name)
        out = {"name": name or title}
        body = html_text(p.get("body_html"))
        m = re.search(r"•\s*([A-Z]{3}[a-z][A-Za-z0-9]+)\b", body)
        if m:
            out["breeder_code"] = m.group(1)
        m = self.CLASS_RE.search(body)
        if m:
            out["class"] = ((m.group(2) or "") + m.group(3)).strip()
        # names keep their initials and titles: "Dr. Walter Van Fleet", "David C. H. Austin"
        m = re.search(r"(?:Bred|Discovered) by\s+((?:(?:[A-Z][a-z]?|Dr|Mr|Mrs|Rev|Jr|Sr|St)\.\s*|[^(.|])+?)"
                      r"\s*(?:\(|\.(?:\s|$)|\||,\s*(?:1[5-9]|20)\d\d|$)", body)
        if m:
            who = re.split(r"\s+(?:in|for|before|prior|circa|and introduced)\b|,(?=\S)|;|\s+\d{4}\b", m.group(1))[0]
            out["breeder_listed"] = who.strip(" ,")
        m = re.search(r"Introduced in[^.|]*?\b(1[5-9]\d\d|20\d\d)\b", body)
        if m:
            out["year"] = m.group(1)
        m = re.search(r"USDA zones?\s*(\d{1,2})[ab]?(?:\s*(?:-|–|to|through)\s*(\d{1,2})[ab]?)?(\s*and warmer)?",
                      body, re.I)
        if m:
            zmin = int(m.group(1))
            zmax = int(m.group(2)) if m.group(2) else (None if m.group(3) else zmin)
            out["zone_min"], out["zone_max"], out["zone_text"] = zmin, zmax, clean(m.group(0)).replace("USDA zone", "USDA")
        return out

    def variant_size(self, p, v):
        return "Band"  # site FAQ: all plants ship in band pots


ADAPTERS = {"heirloom": Heirloom, "highgarden": HighGarden, "edmunds": Edmunds,
            "lakeview": Lakeview, "davidaustin": DavidAustin,
            "antiqueroseemporium": AntiqueRoseEmporium, "roguevalley": RogueValley}

FEED_FIELDS = ("name", "form", "class", "color", "fragrance", "year", "breeder_listed",
               "breeder_code", "zone_min", "zone_max", "zone_text")


# ---------------------------------------------------------------- refresh

def refresh(cfg, breeders, overrides, existing, details="new", cache_dir=None, log=print):
    """Refresh one vendor. details: 'none' | 'new' (pages for new listings only) | 'all'."""
    adapter = ADAPTERS[cfg["adapter"]](cfg, breeders)
    fetcher = Fetcher()
    products = adapter.fetch_feed(fetcher, log)
    old = {l["handle"]: l for l in (existing or {}).get("listings", [])}
    root_overrides = overrides.get("root") or {}

    listings = []
    for p in products:
        if not adapter.is_rose(p):
            continue
        l = dict(old.get(p["handle"], {}))
        l.update({"handle": p["handle"], "product_id": p["id"], "url": adapter.url(p),
                  "title": clean(p["title"]), "image": adapter.image(p)})
        feed = adapter.feed_fields(p)
        page_keys = set(l.get("page_fields") or [])
        for k in FEED_FIELDS:
            # page-scraped values win over feed values for the same field
            if k in feed and (k not in page_keys or not l.get(k)):
                l[k] = feed[k]
        l["offers"] = adapter.offers(p, l, root_overrides)
        listings.append(l)

    if cfg.get("detail_pages") and details != "none":
        todo = [l for l in listings if details == "all" or not l.get("details_checked_at")]
        todo.sort(key=lambda l: l.get("details_checked_at") or "")
        log(f"  product pages to read: {len(todo)}")
        done = 0
        for l in todo:
            page = None
            cached = os.path.join(cache_dir, l["handle"] + ".html") if cache_dir else None
            if cached and os.path.exists(cached) and os.path.getsize(cached) > 100000:
                with open(cached, errors="ignore") as f:
                    page = f.read()
            else:
                try:
                    page = fetcher.get(l["url"])
                except Blocked:
                    log(f"  stopped: site started bot-checking after {done} pages; the rest wait for the next run")
                    break
            if page is None:
                continue
            fields = adapter.page_fields(page)
            l.update(fields)
            l["page_fields"] = sorted(k for k in fields if k in FEED_FIELDS)
            l["details_checked_at"] = now()
            done += 1
            if done % 100 == 0:
                log(f"    {done}/{len(todo)}")

    listings.sort(key=lambda l: l["name"].lower())
    return {"vendor": cfg["id"], "name": cfg["name"], "url": cfg["url"], "currency": cfg.get("currency", "USD"),
            "prices_checked_at": now(),
            "details_checked_at": now() if cfg.get("detail_pages") and details == "all"
            else (existing or {}).get("details_checked_at"),
            "listings": listings}
