"""Shared helpers: polite HTTP, text cleanup, and zone / root / breeder / name parsing."""
import datetime
import html
import json
import os
import re
import time
import unicodedata
import urllib.error
import urllib.request

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG = os.path.join(ROOT, "config")
DATA = os.path.join(ROOT, "data", "vendors")
SITE = os.path.join(ROOT, "site")

USER_AGENT = "Mozilla/5.0 (compatible; RoseBrowser/0.1; rose catalog search)"
ROOT_CODES = ("OR", "DH", "MF", "G")


def now():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


def load_yaml(name):
    with open(os.path.join(CONFIG, name)) as f:
        return yaml.safe_load(f) or {}


def load_json(path, default=None):
    if not os.path.exists(path):
        return default
    with open(path) as f:
        return json.load(f)


def save_json(path, obj, compact=False):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        if compact:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(obj, f, ensure_ascii=False, indent=1, sort_keys=False)
            f.write("\n")
    os.replace(tmp, path)


# ---------------------------------------------------------------- HTTP

class Blocked(Exception):
    """The site answered with a bot check instead of the page."""


class Fetcher:
    """One request at a time with a pause between them. Stops if the site starts bot-checking."""

    def __init__(self, delay=1.5):
        self.delay = delay
        self._last = 0.0

    def get(self, url, retries=2):
        for attempt in range(retries + 1):
            wait = self.delay - (time.time() - self._last)
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
            try:
                with urllib.request.urlopen(req, timeout=40) as r:
                    body = r.read().decode("utf-8", errors="replace")
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return None
                if e.code in (429, 503) and attempt < retries:
                    time.sleep(60)
                    continue
                raise
            except urllib.error.URLError:
                if attempt < retries:
                    time.sleep(10)
                    continue
                raise
            if "Verifying your connection" in body[:5000]:
                if attempt < retries:
                    time.sleep(90)
                    continue
                raise Blocked(url)
            return body
        return None

    def json(self, url):
        body = self.get(url)
        return json.loads(body) if body else None


# ---------------------------------------------------------------- text

def clean(s):
    return re.sub(r"\s+", " ", html.unescape(s or "")).strip()


def html_lines(page):
    """Visible text of an HTML page as a list of non-empty lines."""
    t = re.sub(r"<script.*?</script>|<style.*?</style>", "", page, flags=re.S | re.I)
    t = re.sub(r"<[^>]+>", "\n", t)
    return [x for x in (clean(l) for l in t.split("\n")) if x]


def html_text(fragment):
    return clean(re.sub(r"<[^>]+>", " | ", fragment or ""))


def strip_marks(s):
    return re.sub(r"[®™©]", "", s or "").strip()


def fold(s):
    """Lowercase ASCII key for comparisons: strips accents, marks and punctuation."""
    s = unicodedata.normalize("NFKD", strip_marks(s)).encode("ascii", "ignore").decode()
    s = s.lower().replace("&", " and ")
    s = re.sub(r"[‘’'`\".,!?()\[\]]", "", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return s.strip()


def name_key(name):
    k = fold(name)
    k = re.sub(r"^the ", "", k)
    k = re.sub(r"\b(rose|roses)$", "", k).strip()
    return k


def code_key(code):
    code = re.sub(r"[^A-Za-z0-9]", "", code or "")
    return code.lower() if len(code) >= 5 else ""


def to_float(s):
    try:
        return round(float(s), 2) if s not in (None, "") else None
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- zones

def parse_zone(text):
    """'5-9', 'Zones 5-11', 'Zone 4 hardy', 'USDA 4-5+' -> (min, max, text). Max is None for open-ended."""
    if not text:
        return None, None, ""
    t = clean(text)
    m = re.search(r"USDA\s*(\d{1,2})\s*(?:-\s*(\d{1,2}))?\s*(\+)?", t, re.I)
    if m:
        return int(m.group(1)), None, t
    m = re.search(r"(\d{1,2})[ab]?\s*(?:-|–|to)\s*(\d{1,2})[ab]?", t)
    if m:
        a, b = int(m.group(1)), int(m.group(2))
        return min(a, b), max(a, b), t
    m = re.search(r"(\d{1,2})[ab]?\s*(\+)?", t)
    if m:
        z = int(m.group(1))
        return z, (None if m.group(2) or re.search(r"hardy", t, re.I) else z), t
    return None, None, t


def zones_from_list(nums, text=""):
    nums = sorted(set(int(n) for n in nums if 0 < int(n) < 14))
    if not nums:
        return None, None, text
    return nums[0], nums[-1], text or (f"{nums[0]}-{nums[-1]}" if nums[0] != nums[-1] else str(nums[0]))


# ---------------------------------------------------------------- roots

def root_from_text(text, grafted_default="G"):
    """Root code stated in text, or None if the text doesn't say."""
    t = (text or "").lower()
    if re.search(r"dr\.?\s*huey", t):
        return "DH"
    if re.search(r"multi-?flora", t):
        return "MF"
    if re.search(r"own[\s-]*root", t):
        return "OR"
    if re.search(r"\b(grafted|budded)\b", t):
        return grafted_default or "G"
    return None


# ---------------------------------------------------------------- sizes

def size_label(label):
    """Normalize a vendor's variant label into a short size name."""
    l = clean(label)
    if not l or l.lower() == "default title":
        return ""
    low = l.lower()
    low = re.sub(r"\b(own[\s-]*root|budded|grafted)\b", "", low)
    low = re.sub(r"[,/|]+", " ", low).strip()
    if re.search(r"bare\s*-?\s*root", low):
        return "Bare root"
    m = re.search(r"(\d+(?:\.\d+)?)\s*-?\s*(?:gal|gallon)", low)
    if m:
        return f"{m.group(1)}-gal"
    if "band" in low:
        return "Band"
    return clean(re.sub(r"\s+", " ", low)).title() if low else ""


# ---------------------------------------------------------------- breeders

class Breeders:
    def __init__(self, overrides):
        self.prefixes = {k.upper(): v for k, v in (overrides.get("breeder_prefixes") or {}).items()}
        self.code_names = {fold(k): v for k, v in (overrides.get("breeder_code_names") or {}).items()}
        self.aliases = {}
        canon = set(self.prefixes.values()) | set((overrides.get("breeder_aliases") or {}).values())
        for c in canon:
            self.aliases[self._k(c)] = c
        for k, v in (overrides.get("breeder_aliases") or {}).items():
            self.aliases[self._k(k)] = v

    @staticmethod
    def _k(name):
        return re.sub(r"\broses?$", "", fold(name)).strip()

    def name(self, listed):
        listed = strip_marks(clean(listed))
        if not listed:
            return ""
        return self.aliases.get(self._k(listed), listed)

    def is_known(self, name):
        return self._k(name) in self.aliases

    def code_is_name(self, code):
        return self.code_names.get(fold(code))

    def resolve(self, listed="", code=""):
        """-> (breeder, source) where source is listed | code | unknown | none."""
        if listed:
            return self.name(listed), "listed"
        if code:
            as_name = self.code_is_name(code)
            if as_name:
                return as_name, "listed"
            m = re.match(r"([A-Z]{3})", code.strip())
            if m:
                p = m.group(1)
                if p in self.prefixes:
                    return self.prefixes[p], "code"
                return "Unrecognized code: " + p, "unknown"
        return "", "none"
