---
name: data-extraction
description: Pull structured data out of a page, such as HTML tables as Markdown and lists of links filtered by text.
tools: extract_table, extract_links
---
# Data extraction

## extract_table

Reads an HTML `<table>` as a Markdown table. With no arguments it reads the first table on the page.

- `selector` narrows which tables count, for example `#results table` or `table.wikitable`.
- `index` picks among the matching tables, from 0. The result says how many matched, so read a later one if the first is a layout table.
- `max_rows` caps the rows (default 200). The result says when rows were left out.

Many sites build grids from `div`s, not tables. When `extract_table` finds nothing useful, use `read_page` with a selector for the grid instead.

## extract_links

Lists links as `- [text](address)`, without duplicates.

- `selector` limits it to one part of the page, such as `main` or `nav`.
- `filter` keeps links whose text or address contains a word, which is the quickest way to find "next page", "download" or a product link.

```json
{"filter": "pdf", "selector": "main"}
```

Quote numbers and names exactly as extracted. Say when a table was cut off.
