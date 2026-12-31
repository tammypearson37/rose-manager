# Roses by Breeder

`index.html` is a self-contained page for browsing current [Heirloom Roses](https://heirloomroses.com/) roses by breeder. Open it in any browser. Clicking a rose opens its page on heirloomroses.com in a new tab.

## Where the breeder comes from

The site shows breeder info in each rose's **Rose Details** block, in one of two ways:

- **Breeder**: a name such as "Weeks Roses" or "Kordes®". This is used as-is.
- **Breeder Code**: a registered cultivar code such as `KORfloci111`. Its uppercase prefix identifies the breeder (`KOR` = Kordes, `MEI` = Meilland, …). See `PREFIXES` in `build_data.py`. Prefixes not in that list are shown as "Unrecognized breeder codes".

Retired roses and multi-rose collections are left out.

## Refreshing the data

The data is a snapshot. To refresh it:

1. Download the catalog: every `https://heirloomroses.com/products.json?limit=250&page=N` page, until a page returns fewer than 250 products.
2. Save the products whose `product_type` is `Rose` to `roses.json`, as `{title, handle, type, img, avail}`.
3. Download each rose's page to `pages/<handle>.html`, **one at a time with a pause of a second or two**. The site shows a "Verifying your connection" check if you fetch in parallel.
4. Run:

   ```bash
   python3 roses/build_data.py <data_dir>
   ```

   This rewrites the data block inside `index.html`.
