"""Servidor estático para desenvolvimento local do SIGPAR-SMAS.

- Escuta em IPv4 e IPv6 (localhost funciona nos dois).
- Envia Cache-Control: no-store para evitar index.html/app.js antigos em cache.
- Serve sempre os arquivos dentro de web/.
"""

from __future__ import annotations

import socket
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WEB_DIR = Path(__file__).resolve().parent


class DevHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):  # noqa: ANN002, ANN003
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def translate_path(self, path: str) -> str:
        # No dev, "/" e "/index.html" apontam para uma página separada, com
        # bibliotecas locais. O index.html de produção permanece intocável.
        # O alias do script evita cache/bloqueio do caminho "/app.js".
        only_path = path.split("?", 1)[0]
        if only_path in ("/", "/index.html"):
            path = "/index.dev.html"
        elif only_path == "/sigpar-app.js":
            path = "/app.js"
        return super().translate_path(path)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        super().end_headers()


class DualStackServer(ThreadingHTTPServer):
    address_family = socket.AF_INET6

    def server_bind(self) -> None:
        self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()


def main() -> None:
    server = DualStackServer(("::", 8080), DevHandler)
    print("SIGPAR dev: http://localhost:8080/ (IPv4 + IPv6, sem cache)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
