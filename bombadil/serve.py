"""Serve the page over HTTPS for a Bombadil run, uncached.

Usage: serve.py DIRECTORY PORT CERT KEY

Nix store files all date from 1970, so a Last-Modified header would let the
browser cache a page across runs for years; no-store keeps each run honest.
"""

import functools
import http.server
import ssl
import sys


class NoStore(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, format, *args):
        pass  # Bombadil's own log says what the page did


directory, port, cert, key = sys.argv[1:]
server = http.server.HTTPServer(("127.0.0.1", int(port)), functools.partial(NoStore, directory=directory))
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(cert, key)
server.socket = context.wrap_socket(server.socket, server_side=True)
server.serve_forever()
