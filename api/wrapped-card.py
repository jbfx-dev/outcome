"""Render a Hyperliquid Wrapped share card as a JPEG.

GET /api/wrapped-card?w=0x..[,0x..][&fmt=story|feed][&hide=1][&tz=420]
GET /wrapped-card/<w>.jpg  (rewrite, used for og:image; .png still routes here)

Every figure comes from /api/wrapped/wrap, never from the query string, so the
endpoint cannot be used to forge a card with made-up numbers.
"""
import json
import os
import re
import sys
import tempfile
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "_kit_wrapped"))
import render as wrapped_render  # noqa: E402

ADDR = re.compile(r"^0x[0-9a-fA-F]{40}$")


def base_url(headers):
    host = headers.get("x-forwarded-host") or headers.get("host")
    proto = headers.get("x-forwarded-proto") or "https"
    return os.environ.get("WRAPPED_INTERNAL_BASE") or f"{proto}://{host}"


class handler(BaseHTTPRequestHandler):
    def _fail(self, status, code):
        body = json.dumps({"ok": False, "error": code}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        raw = q.get("w") or q.get("slug") or ""
        wallets = [a.lower() for a in re.split(r"[,\s+_]+", raw) if a]
        if not wallets or len(wallets) > 5 or not all(ADDR.match(a) for a in wallets):
            return self._fail(400, "bad_address")
        fmt = "feed" if q.get("fmt") == "feed" else "story"
        hide = q.get("hide") == "1"
        # Same query string, character for character, as the page sends, so the
        # CDN answers this from the copy it already cached for the page.
        tz = q.get("tz", "0")
        tz = tz if re.fullmatch(r"-?\d{1,4}", tz) else "0"
        url = base_url(self.headers) + "/api/wrapped/wrap?w=" + ",".join(sorted(wallets)) + "&tz=" + tz + ("&hide=1" if hide else "")
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"Accept": "application/json"}), timeout=50) as r:
                wrap = json.loads(r.read().decode())
        except Exception:
            return self._fail(502, "wrap_unavailable")
        if not wrap.get("ok"):
            return self._fail(502, wrap.get("error") or "wrap_failed")
        card = dict(wrap["card"])
        card["seed"] = ",".join(wrap.get("wallets") or wallets)
        out = os.path.join(tempfile.gettempdir(), f"wrapped-{os.getpid()}.jpg")
        wrapped_render.render(card, out, fmt)
        with open(out, "rb") as f:
            img = f.read()
        self.send_response(200)
        self.send_header("Content-Type", "image/jpeg")
        # max-age lets the browser reuse the copy it loaded behind the loader.
        self.send_header("Cache-Control", "public, max-age=600, s-maxage=3600, stale-while-revalidate=86400")
        self.send_header("Content-Length", str(len(img)))
        self.end_headers()
        self.wfile.write(img)
