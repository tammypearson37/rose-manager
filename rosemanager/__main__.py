"""Rose Manager command line.

  python -m rosemanager refresh                 prices + stock for every vendor, plus details for new roses
  python -m rosemanager refresh --details all   also re-read every product page (slow; weekly)
  python -m rosemanager refresh --vendor heirloom
  python -m rosemanager build                   rebuild site/catalog.json from data/vendors/*.json
"""
import argparse
import os
import sys

from .build import build
from .common import DATA, Breeders, load_json, load_yaml, save_json
from .vendors import ADAPTERS, PLATFORMS, refresh


def main(argv=None):
    ap = argparse.ArgumentParser(prog="rosemanager")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("refresh", help="scrape vendors into data/vendors/")
    r.add_argument("--vendor", action="append", help="only this vendor id (repeatable)")
    r.add_argument("--details", choices=["none", "new", "all"], default="new",
                   help="product pages to read: none, only new roses (default), or all")
    r.add_argument("--cache", help="folder of saved product pages (<handle>.html) to use instead of fetching")
    r.add_argument("--no-build", action="store_true", help="skip rebuilding site/catalog.json")
    sub.add_parser("build", help="rebuild site/catalog.json")
    args = ap.parse_args(argv)

    vendors = [v for v in load_yaml("vendors.yaml") if v.get("enabled", True)]
    overrides = load_yaml("overrides.yaml")

    if args.cmd == "refresh":
        breeders = Breeders(overrides)
        failed = []
        for v in vendors:
            if args.vendor and v["id"] not in args.vendor:
                continue
            if v.get("platform") not in PLATFORMS or v.get("adapter") not in ADAPTERS:
                print(f"skip {v['id']}: no scraper for platform {v.get('platform')}")
                continue
            print(f"{v['name']}:")
            path = os.path.join(DATA, v["id"] + ".json")
            try:
                data = refresh(v, breeders, overrides, load_json(path), details=args.details, cache_dir=args.cache)
            except Exception as e:  # keep the last good data for this vendor
                print(f"  FAILED: {e!r}; keeping previous data")
                failed.append(v["id"])
                continue
            save_json(path, data)
            n = len(data["listings"])
            stock = sum(1 for l in data["listings"] if any(o["in_stock"] for o in l["offers"]))
            print(f"  {n} roses, {stock} with something in stock")
        if not args.no_build:
            build(vendors, overrides)
        return 1 if failed and len(failed) == len(vendors) else 0

    build(vendors, overrides)
    return 0


if __name__ == "__main__":
    sys.exit(main())
