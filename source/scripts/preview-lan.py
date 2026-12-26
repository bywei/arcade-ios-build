"""LAN preview with temporary, token-bound phone cover uploads (no disk writes)."""
import argparse
import base64
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import secrets
import socket
import threading
import time
from urllib.parse import parse_qs, urlsplit

ASSETS = Path(__file__).resolve().parents[1] / 'app/src/main/assets'
MAX_IMAGE = 10 * 1024 * 1024


class PreviewServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, lan_address):
        self.lan_address = lan_address
        self.sessions = {}
        self.lock = threading.Lock()
        super().__init__(address, partial(Handler, directory=str(ASSETS)))


class Handler(SimpleHTTPRequestHandler):
    def response(self, status, data, mime='application/json; charset=utf-8'):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8') if isinstance(data, dict) else data
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def session(self, ticket):
        now = time.monotonic()
        for key, value in list(self.server.sessions.items()):
            if value['expires'] <= now:
                del self.server.sessions[key]
        return self.server.sessions.get(ticket)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == '/cover-upload/':
            ticket = parse_qs(url.query).get('ticket', [''])[0]
            with self.server.lock:
                exists = self.session(ticket) is not None
            if not exists:
                return self.response(410, {'error': '二维码已过期，请重新扫码'})
            return self.response(200, (ASSETS / 'cover-upload/index.html').read_bytes(), 'text/html; charset=utf-8')
        # The static preview is confined to bundled assets; do not follow symlinks outside it.
        try:
            Path(self.translate_path(self.path)).resolve().relative_to(ASSETS.resolve())
        except ValueError:
            return self.response(403, {'error': 'Forbidden'})
        super().do_GET()

    def do_POST(self):
        self.connection.settimeout(20)
        url = urlsplit(self.path)
        try:
            length = int(self.headers.get('Content-Length', '0'))
            image = url.path == '/cover-upload/image'
            if length < 1 or length > (MAX_IMAGE if image else 4096):
                return self.response(413, {'error': 'File too large'})
            body = self.rfile.read(length)
            if len(body) != length:
                return self.response(400, {'error': 'Incomplete upload'})
            if self.headers.get('Origin', 'http://' + self.headers.get('Host', '')) != 'http://' + self.headers.get('Host', ''):
                return self.response(403, {'error': 'Origin rejected'})
            values = {} if image else json.loads(body.decode('utf-8'))
            if not isinstance(values, dict):
                return self.response(400, {'error': 'Invalid request'})
            ticket = parse_qs(url.query).get('ticket', [''])[0] if image else values.get('ticket', '')
            with self.server.lock:
                current = self.session(ticket)
                if url.path == '/__covers/start':
                    if len(self.server.sessions) >= 4:
                        return self.response(409, {'error': '请关闭旧二维码后重试'})
                    ticket = secrets.token_hex(32)
                    self.server.sessions[ticket] = {'expires': time.monotonic() + 600, 'state': 'waiting'}
                    port = self.server.server_address[1]
                    return self.response(200, {'ticket': ticket, 'url': f'http://{self.server.lan_address}:{port}/cover-upload/?ticket={ticket}'})
                if not current:
                    return self.response(200 if url.path == '/__covers/status' else 410, {'state': 'expired'})
                if url.path == '/__covers/status':
                    return self.response(200, {k: v for k, v in current.items() if k != 'expires'})
                if url.path == '/__covers/stop':
                    del self.server.sessions[ticket]
                    return self.response(200, {'state': 'closed'})
                if not image:
                    return self.response(404, {'error': 'Not Found'})
                if current['state'] == 'ready':
                    return self.response(409, {'error': '等待游戏厅确认'})
                mime = 'image/png' if body.startswith(b'\x89PNG\r\n\x1a\n') else 'image/jpeg' if body.startswith(b'\xff\xd8\xff') else 'image/webp' if body.startswith(b'RIFF') and body[8:12] == b'WEBP' else None
                if not mime:
                    return self.response(400, {'error': '请选择 JPG、PNG 或 WebP 图片'})
                current.update(state='ready', image='data:' + mime + ';base64,' + base64.b64encode(body).decode('ascii'))
                return self.response(200, {'state': 'ready'})
        except (ValueError, OSError):
            self.response(400, {'error': 'Upload failed'})

    def log_message(self, format, *args):
        # Upload tokens are temporary credentials; keep them out of console logs.
        if self.path.startswith(('/__covers/', '/cover-upload/')):
            return
        super().log_message(format, *args)


def lan_address():
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(('192.0.2.1', 9))
            return probe.getsockname()[0]
    except OSError:
        return socket.gethostbyname(socket.gethostname())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8080)
    parser.add_argument('--lan-address', default=lan_address())
    args = parser.parse_args()
    server = PreviewServer(('0.0.0.0', args.port), args.lan_address)
    print(f'Local: http://127.0.0.1:{args.port}/\nLAN: http://{args.lan_address}:{args.port}/', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
