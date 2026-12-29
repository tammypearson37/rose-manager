"""Merge per-vendor data into site/catalog.json: one record per rose, with each vendor's offers."""
import collections
import os
import re

from .common import DATA, SITE, Breeders, code_key, load_json, name_key, now, save_json


class Groups:
    def __init__(self, items):
        self.parent = {i: i for i in items}

    def find(self, x):
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a != b:
            self.parent[b] = a


def thumb(url, width=400):
    if url and "cdn.shopify.com" in url or (url and "/cdn/shop/" in url):
        return url + ("&" if "?" in url else "?") + f"width={width}"
    return url


def build(vendors_cfg, overrides, log=print):
    breeders = Breeders(overrides)
    order = [v["id"] for v in vendors_cfg]
    vendors, items = {}, {}
    for v in vendors_cfg:
        data = load_json(os.path.join(DATA, v["id"] + ".json"))
        if not data:
            continue
        vendors[v["id"]] = {"name": v["name"], "url": v["url"], "currency": data.get("currency", "USD"),
                            "prices_checked_at": data.get("prices_checked_at"),
                            "details_checked_at": data.get("details_checked_at")}
        for l in data["listings"]:
            if l.get("bundle"):
                continue
            items[f"{v['id']}:{l['handle']}"] = dict(l, vendor=v["id"])

    # --- names that are really codes ("AUSbite", "AUSimmon English Wedding"): take the
    # code from the name, and use the common name from overrides when we know it
    code_names = {k.upper(): v for k, v in (overrides.get("code_names") or {}).items()}
    for it in items.values():
        m = re.match(r"([A-Z]{3}[a-z]{2,})\b", it.get("name") or "")
        if not m or m.group(1)[:3].upper() not in breeders.prefixes:
            continue
        it["breeder_code"] = it.get("breeder_code") or m.group(1)
        common = code_names.get(m.group(1).upper())
        if common:
            it["name"] = common

    # --- code cleanup: some "codes" are really breeder names
    for it in items.values():
        code = (it.get("breeder_code") or "").strip()
        if code and breeders.code_is_name(code):
            it.setdefault("breeder_listed", breeders.code_is_name(code))
            code = ""
        it["_code"] = code_key(code) if re.match(r"[A-Za-z]{3}", code) else ""
        it["_name"] = name_key(it.get("name") or it.get("title"))

    separate = set(overrides.get("separate_rose") or [])
    g = Groups(items)
    codes_of = collections.defaultdict(set)

    by_code = collections.defaultdict(list)
    for k, it in items.items():
        if it["_code"] and k not in separate:
            by_code[it["_code"]].append(k)
    for ks in by_code.values():
        for k in ks[1:]:
            g.union(ks[0], k)
    for k, it in items.items():
        if it["_code"]:
            codes_of[g.find(k)].add(it["_code"])

    by_name = collections.defaultdict(list)
    for k, it in items.items():
        if it["_name"] and k not in separate:
            by_name[it["_name"]].append(k)
    for ks in by_name.values():
        for k in ks[1:]:
            a, b = g.find(ks[0]), g.find(k)
            if a == b:
                continue
            if len(codes_of[a] | codes_of[b]) > 1:  # same name, different registered codes
                continue
            g.union(a, b)
            r = g.find(a)
            codes_of[r] = codes_of[a] | codes_of[b]

    for group in overrides.get("same_rose") or []:
        group = [k for k in group if k in items]
        for k in group[1:]:
            g.union(group[0], k)

    clusters = collections.defaultdict(list)
    for k in items:
        clusters[g.find(k)].append(items[k])

    roses = []
    for members in clusters.values():
        members.sort(key=lambda it: order.index(it["vendor"]))

        def first(field):
            for it in members:
                if it.get(field):
                    return it[field]
            return ""

        rank = {"listed": 0, "code": 1, "unknown": 2, "none": 3}
        best = ("", "none")
        for it in members:
            b = breeders.resolve(it.get("breeder_listed", ""), it.get("breeder_code", "") if it["_code"] else "")
            if rank[b[1]] < rank[best[1]]:
                best = b
        code = next((it["breeder_code"] for it in members if it["_code"]), "")
        mins = [it["zone_min"] for it in members if it.get("zone_min") is not None]
        maxs = [it["zone_max"] for it in members if it.get("zone_max") is not None]
        # a listing that gives the registered code usually spells the name properly too
        name = next((it["name"] for it in members if it["_code"] and it.get("name")), "") or first("name")
        ckey = next((it["_code"] for it in members if it["_code"]), "")
        roses.append({
            # stable across refreshes: registered code if any, else normalized name
            "id": ("code:" + ckey) if ckey else "name:" + re.sub(r"\s+", "-", members[0]["_name"] or members[0]["handle"]),
            "name": name,
            "breeder": best[0] or "No breeder listed",
            "breeder_source": best[1],
            "code": code,
            "class": first("class"),
            "color": first("color"),
            "year": first("year"),
            "fragrance": first("fragrance"),
            "image": thumb(first("image")),
            "zone_min": min(mins) if mins else None,
            "zone_max": max(maxs) if maxs else None,
            "listings": [{
                "vendor": it["vendor"],
                "url": it["url"],
                "title": it["title"],
                "zone_text": it.get("zone_text") or "",
                "zone_min": it.get("zone_min"),
                "zone_max": it.get("zone_max"),
                "offers": [{k: o[k] for k in ("size", "root", "root_source", "price", "compare_at", "in_stock")}
                           for o in it.get("offers", [])],
            } for it in members],
        })
    seen = collections.Counter()
    for r in sorted(roses, key=lambda r: r["listings"][0]["url"]):
        seen[r["id"]] += 1
        if seen[r["id"]] > 1:  # rare: same name, kept apart by overrides
            r["id"] += "~" + str(seen[r["id"]])
    roses.sort(key=lambda r: r["name"].lower())
    catalog = {"generated_at": now(), "vendors": vendors, "roses": roses}
    save_json(os.path.join(SITE, "catalog.json"), catalog, compact=True)

    multi = sum(1 for r in roses if len({l["vendor"] for l in r["listings"]}) > 1)
    log(f"catalog: {len(roses)} roses from {len(items)} listings across {len(vendors)} vendors "
        f"({multi} sold by more than one vendor)")
    return catalog
