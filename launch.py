#!/usr/bin/env python3
"""Shade Scanner launcher.

Starts a tiny web server bound to 127.0.0.1 (your computer only - nothing is
reachable from the network) and opens the app in your default browser.
A local server is needed because browsers only allow camera access and
WebAssembly loading from http://localhost, not from file:// pages.
It also lets the app download a shop listing you paste (the page and its product
photos), which a web page can't do by itself. That download goes straight from
your computer to the shop, like opening the page in a browser: no other service is used.
Close this window (or press Ctrl+C) to quit.
"""
import functools
import http.server
import ipaddress
import os
import socket
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".data": "application/octet-stream",
        ".binarypb": "application/octet-stream",
        ".css": "text/css",
        ".html": "text/html",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        if self.path.startswith("/fetch?"):
            return self.fetch_listing()
        return super().do_GET()

    # ---- shop-listing download: /fetch?url=https://... ----
    def fetch_listing(self):
        # Only the app itself may use this: it must come to "localhost" (not a rebound
        # DNS name) and carry a custom header, which other websites cannot add.
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("localhost", "127.0.0.1") or self.headers.get("X-Shade-Scanner") != "1":
            return self.send_error(403)
        qs = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        if "ping" in qs:
            return self.reply(200, b"ok", "text/plain")
        url = (qs.get("url") or [""])[0]
        try:
            check_public_url(url)
            req = urllib.request.Request(url, headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/json,image/avif,image/webp,image/*,*/*;q=0.8",
                "Accept-Language": "en-GB,en;q=0.9",
            })
            with OPENER.open(req, timeout=20) as r:
                body = r.read(MAX_BYTES + 1)
                if len(body) > MAX_BYTES:
                    raise ValueError("that file is too big")
                self.reply(200, body, r.headers.get("Content-Type", "application/octet-stream"), r.geturl())
        except urllib.error.HTTPError as e:
            self.reply(502, f"The shop answered {e.code} ({e.reason}).".encode(), "text/plain")
        except Exception as e:  # noqa: BLE001 - report anything to the app
            self.reply(502, f"Couldn't download it: {e}".encode(), "text/plain")

    def reply(self, code, body, ctype, final_url=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if final_url:
            self.send_header("X-Final-URL", urllib.parse.quote(final_url, safe=":/?&=%#+,;@!$*'()~"))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass  # keep the console quiet


MAX_BYTES = 25 * 1024 * 1024
ALLOW_LOCAL = os.environ.get("SHADE_ALLOW_LOCAL") == "1"  # for testing with a local mock shop


def check_public_url(url):
    """Only plain web addresses on the public internet (not your router or other local devices)."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("that isn't a web link")
    if ALLOW_LOCAL:
        return
    for info in socket.getaddrinfo(parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)):
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:
            raise ValueError("that address is on your local network")


class CheckedRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_public_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


OPENER = urllib.request.build_opener(CheckedRedirects)


def free_port(preferred=8765):
    for port in [preferred] + list(range(preferred + 1, preferred + 50)):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return 0


def main():
    port = free_port()
    handler = functools.partial(Handler, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    url = f"http://localhost:{httpd.server_address[1]}/index.html"
    print("Shade Scanner is running at", url)
    print("Close this window or press Ctrl+C to quit.")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
