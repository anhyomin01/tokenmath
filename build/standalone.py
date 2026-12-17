#!/usr/bin/env python3
"""Bundle TokenMath into one self-contained HTML file.

The result has no external requests at all: CSS, JS, price data and the icon
are inlined, and links to the other pages are repointed or removed so the file
works when opened from a phone's file manager, an email attachment or any
static host.

Run: python3 build/standalone.py [outfile]
"""
from __future__ import annotations

import base64
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist" / "tokenmath.html"


def read(path: pathlib.Path) -> str:
    return path.read_text(encoding="utf-8")


def sub_once(pattern: str, repl, text: str, label: str) -> str:
    new, n = re.subn(pattern, repl, text, count=1, flags=re.S)
    if n != 1:
        raise SystemExit(f"standalone: could not find {label}")
    return new


def main() -> int:
    html = read(ROOT / "index.html")

    css = read(ROOT / "assets" / "styles.css")
    html = sub_once(r'<link rel="stylesheet" href="assets/styles\.css">',
                    "<style>\n" + css.replace("\\", "\\\\") + "\n</style>", html, "stylesheet link")

    svg = read(ROOT / "assets" / "favicon.svg").strip()
    data_uri = "data:image/svg+xml;base64," + base64.b64encode(svg.encode()).decode()
    html = sub_once(r'<link rel="icon" href="assets/favicon\.svg" type="image/svg\+xml">',
                    f'<link rel="icon" href="{data_uri}" type="image/svg+xml">', html, "favicon link")

    for name in ("models", "calc", "app"):
        body = read(ROOT / "assets" / f"{name}.js")
        html = sub_once(rf'<script src="assets/{name}\.js"></script>',
                        lambda m, b=body: "<script>\n" + b + "\n</script>", html, f"{name}.js script")

    # This build has only the calculator: point the other pages' links at nothing useful.
    html = html.replace('<a href="./compare.html">Compare</a>', '<a href="#compare">Compare</a>')
    html = html.replace('<a href="./compare.html" aria-current="page">Compare</a>', '<a href="#compare">Compare</a>')
    html = html.replace('<a href="./guide.html">Guide</a>', '<a href="#fineprint">Guide</a>')
    html = html.replace('<a class="btn" href="./compare.html">Full price table</a>',
                        '<span class="btn" aria-hidden="true">Full price table ships with the hosted version</span>')
    html = html.replace('<link rel="canonical" href="https://anhyomin01.github.io/tokenmath/">', '')

    # single-file build has no sibling pages
    html = html.replace('<a class="brand" href="./index.html" aria-label="TokenMath home">',
                        '<a class="brand" href="#main" aria-label="TokenMath">')
    html = html.replace('<a href="./index.html">Calculator</a>', '<a href="#main">Calculator</a>')
    html = html.replace('<a href="./index.html" aria-current="page">Calculator</a>', '<a href="#main" aria-current="page">Calculator</a>')
    html = html.replace('<a href="./about.html">About</a>', '<a href="#fineprint">About</a>')
    html = html.replace('<a href="./privacy.html">Privacy</a>', '<a href="#privacy-note">Privacy</a>')

    # anchor targets used by the repointed links
    html = html.replace('<section class="section wrap" id="compare">', '<section class="section wrap" id="compare">')
    html = html.replace('<section class="section wrap">\n    <div class="section-head">\n      <div>\n        <h2>The fine print',
                        '<section class="section wrap" id="fineprint">\n    <div class="section-head">\n      <div>\n        <h2>The fine print')

    html = html.replace('<section class="section wrap faq">',
                        '<section class="section wrap faq" id="privacy-note">')

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    size = OUT.stat().st_size
    external = re.findall(r'(?:src|href)="(?!data:|#|mailto:)([^"]+)"', html)
    print(f"wrote {OUT} ({size:,} bytes)")
    print("non-inline references:", sorted(set(external)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
