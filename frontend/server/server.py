"""Quiz night server, for hosting the quiz yourself (for example on a Raspberry Pi).

    python3 server/server.py

Needs only Python 3.9 or newer: no packages to install.

In Claude, the app gets its database, sign-in, uploads and live messages from
the artifact platform. This server provides the same things, and
server/platform.js gives the app the same JavaScript interface, so the app's
own code is identical in both places.

  * Database: quizzes, games and players, stored as JSON in a SQLite file.
  * Identity: each browser gets a random user id the first time it visits.
  * Hosting: making, editing and hosting quizzes needs the admin password.
  * Uploads: pictures and songs are saved on disk and served at /_blob/<id>.
  * Live updates: browsers keep one Server-Sent Events connection open and
    hear about every change and room message through it.

Settings, all optional, as environment variables:
  QUIZ_PORT            port to listen on (default 8080)
  QUIZ_DATA            folder for the database and uploads (default: data/ in the repo)
  QUIZ_ADMIN_PASSWORD  admin password; if not set, one is made up on first start
                       and saved in <data folder>/admin-password.txt
"""

import hmac
import http.server
import json
import mimetypes
import os
import pathlib
import queue
import re
import secrets
import socket
import sys
import sqlite3
import threading
import time
import urllib.parse

APP = pathlib.Path(__file__).resolve().parent.parent
SERVER_DIR = APP / "server"
DATA = pathlib.Path(os.environ.get("QUIZ_DATA", APP / "data")).resolve()
UPLOADS = DATA / "uploads"
PORT = int(os.environ.get("QUIZ_PORT", "8080"))

MAX_JSON_BYTES = 2 * 1024 * 1024      # one quiz, game or player record
MAX_UPLOAD_BYTES = 32 * 1024 * 1024   # same limit as the Claude artifact
MAX_ROOM_BYTES = 4 * 1024             # room messages are small nudges
UPLOAD_TYPES = re.compile(r"^(image/(png|jpeg|gif|webp|svg\+xml)|video/mp4)$")

COLLECTIONS = {"quizzes", "games", "players"}
DOC_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# Folders and files the web server never hands out
PRIVATE = ("/server/", "/data/", "/.git", "/.gitignore")

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("text/markdown", ".md")


# ---------- Admin password ----------

def load_admin_password():
    from_env = os.environ.get("QUIZ_ADMIN_PASSWORD")
    if from_env:
        return from_env, "the QUIZ_ADMIN_PASSWORD setting"
    file = DATA / "admin-password.txt"
    if not file.exists():
        file.write_text(secrets.token_urlsafe(9) + "\n")
        file.chmod(0o600)
    return file.read_text().strip(), str(file)


# ---------- Database ----------

class Store:
    """Documents stored as JSON text, keyed by path like "games/123456"."""

    def __init__(self, path):
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.executescript("""
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS docs (
                path TEXT PRIMARY KEY,
                collection TEXT NOT NULL,
                data TEXT NOT NULL,
                updated REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS docs_by_collection ON docs (collection);
            CREATE TABLE IF NOT EXISTS browsers (
                token TEXT PRIMARY KEY,
                uid TEXT NOT NULL,
                admin INTEGER NOT NULL DEFAULT 0,
                created REAL NOT NULL
            );
        """)

    def get(self, path):
        with self.lock:
            row = self.db.execute("SELECT data FROM docs WHERE path = ?", (path,)).fetchone()
        return json.loads(row[0]) if row else None

    def set(self, path, data):
        collection = path.split("/")[0]
        with self.lock, self.db:
            self.db.execute(
                "INSERT OR REPLACE INTO docs (path, collection, data, updated) VALUES (?, ?, ?, ?)",
                (path, collection, json.dumps(data), time.time()),
            )

    def delete(self, path):
        with self.lock, self.db:
            self.db.execute("DELETE FROM docs WHERE path = ?", (path,))

    def query(self, collection, field=None, value=None):
        with self.lock:
            rows = self.db.execute("SELECT path, data FROM docs WHERE collection = ?", (collection,)).fetchall()
        docs = [{"id": p.split("/", 1)[1], "data": json.loads(d)} for p, d in rows]
        if field is not None:
            docs = [d for d in docs if isinstance(d["data"], dict) and d["data"].get(field) == value]
        return docs

    def browser(self, token):
        """Returns (uid, is_admin) for a browser token, or None."""
        if not token:
            return None
        with self.lock:
            row = self.db.execute("SELECT uid, admin FROM browsers WHERE token = ?", (token,)).fetchone()
        return (row[0], bool(row[1])) if row else None

    def new_browser(self):
        token, uid = secrets.token_urlsafe(24), "u" + secrets.token_hex(8)
        with self.lock, self.db:
            self.db.execute("INSERT INTO browsers (token, uid, created) VALUES (?, ?, ?)", (token, uid, time.time()))
        return token, uid

    def set_admin(self, token, admin):
        with self.lock, self.db:
            self.db.execute("UPDATE browsers SET admin = ? WHERE token = ?", (int(admin), token))


# ---------- Live updates ----------

class Broadcaster:
    """Sends events to every open /api/events connection."""

    def __init__(self):
        self.lock = threading.Lock()
        self.clients = set()

    def add(self):
        inbox = queue.Queue(maxsize=500)
        with self.lock:
            self.clients.add(inbox)
        return inbox

    def remove(self, inbox):
        with self.lock:
            self.clients.discard(inbox)

    def send(self, event):
        message = json.dumps(event)
        with self.lock:
            for inbox in list(self.clients):
                try:
                    inbox.put_nowait(message)
                except queue.Full:
                    self.clients.discard(inbox)  # a stuck browser; it reconnects and catches up


# ---------- Permissions ----------
# The same rules as the Claude artifact:
#   quizzes            admin reads and writes
#   games              everyone reads, admin writes
#   players            everyone reads, admin writes
#   players/<own id>   each browser writes its own record

def can_read(collection, who):
    return collection != "quizzes" or (who and who[1])


def can_write(collection, doc_id, who):
    if not who:
        return False
    uid, admin = who
    return admin or (collection == "players" and doc_id == uid)


def parse_path(path, want_doc):
    parts = (path or "").split("/")
    if parts[0] not in COLLECTIONS:
        return None
    if want_doc:
        return parts if len(parts) == 2 and DOC_ID.match(parts[1]) else None
    return parts if len(parts) == 1 else None


# ---------- HTTP ----------

class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "QuizNight"
    protocol_version = "HTTP/1.1"

    # -- routing --

    def do_GET(self):
        self.route("GET")

    def do_HEAD(self):
        self.route("HEAD")

    def do_POST(self):
        self.route("POST")

    def do_PUT(self):
        self.route("PUT")

    def do_DELETE(self):
        self.route("DELETE")

    def route(self, method):
        url = urllib.parse.urlsplit(self.path)
        self.query = dict(urllib.parse.parse_qsl(url.query))
        path = urllib.parse.unquote(url.path)
        try:
            if path.startswith("/api/"):
                return self.api(method, path[5:])
            if method not in ("GET", "HEAD"):
                return self.fail(405, "Not allowed")
            if path in ("/", "/index.html"):
                return self.send_index()
            if path == "/_standalone/platform.js":
                return self.send_file(SERVER_DIR / "platform.js")
            if path.startswith("/_blob/"):
                return self.send_upload(path[7:])
            return self.send_static(path)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def api(self, method, name):
        who = STORE.browser(self.headers.get("X-Quiz-Token"))
        routes = {
            ("POST", "identity"): self.api_identity,
            ("GET", "me"): self.api_me,
            ("POST", "login"): self.api_login,
            ("POST", "logout"): self.api_logout,
            ("GET", "doc"): self.api_get_doc,
            ("PUT", "doc"): self.api_set_doc,
            ("DELETE", "doc"): self.api_delete_doc,
            ("GET", "query"): self.api_query,
            ("POST", "upload"): self.api_upload,
            ("POST", "room"): self.api_room,
            ("GET", "events"): self.api_events,
        }
        handler = routes.get((method, name))
        if not handler:
            return self.fail(404, "Unknown API call")
        return handler(who)

    # -- identity and admin --

    def api_identity(self, who):
        token, uid = STORE.new_browser()
        self.send_json({"token": token, "uid": uid, "admin": False})

    def api_me(self, who):
        if not who:
            return self.fail(401, "Unknown browser")
        self.send_json({"uid": who[0], "admin": who[1]})

    def api_login(self, who):
        if not who:
            return self.fail(401, "Unknown browser")
        body = self.read_json()
        if body is None:
            return
        if not hmac.compare_digest(str(body.get("password", "")).encode(), ADMIN_PASSWORD.encode()):
            time.sleep(1)  # slows down guessing
            return self.fail(403, "Wrong password")
        STORE.set_admin(self.headers.get("X-Quiz-Token"), True)
        self.send_json({"uid": who[0], "admin": True})

    def api_logout(self, who):
        if who:
            STORE.set_admin(self.headers.get("X-Quiz-Token"), False)
        self.send_json({"ok": True})

    # -- database --

    def api_get_doc(self, who):
        parts = parse_path(self.query.get("path"), want_doc=True)
        if not parts:
            return self.fail(400, "Bad path")
        if not can_read(parts[0], who):
            return self.fail(403, "Not allowed")
        data = STORE.get("/".join(parts))
        self.send_json({"exists": data is not None, "data": data})

    def api_set_doc(self, who):
        parts = parse_path(self.query.get("path"), want_doc=True)
        if not parts:
            return self.fail(400, "Bad path")
        if not can_write(parts[0], parts[1], who):
            return self.fail(403, "Not allowed")
        body = self.read_json()
        if body is None:
            return
        path = "/".join(parts)
        STORE.set(path, body)
        EVENTS.send({"t": "change", "path": path})
        self.send_json({"ok": True})

    def api_delete_doc(self, who):
        parts = parse_path(self.query.get("path"), want_doc=True)
        if not parts:
            return self.fail(400, "Bad path")
        if not can_write(parts[0], parts[1], who):
            return self.fail(403, "Not allowed")
        path = "/".join(parts)
        STORE.delete(path)
        EVENTS.send({"t": "change", "path": path})
        self.send_json({"ok": True})

    def api_query(self, who):
        parts = parse_path(self.query.get("path"), want_doc=False)
        if not parts:
            return self.fail(400, "Bad path")
        if not can_read(parts[0], who):
            return self.fail(403, "Not allowed")
        field = self.query.get("field")
        value = json.loads(self.query["value"]) if field and "value" in self.query else None
        self.send_json({"docs": STORE.query(parts[0], field, value)})

    # -- uploads --

    def api_upload(self, who):
        if not (who and who[1]):
            return self.fail(403, "Only the host can upload")
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if not UPLOAD_TYPES.match(content_type):
            return self.fail(415, "Pictures and MP4 videos only")
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_UPLOAD_BYTES:
            return self.fail(413, "Files can be up to 32 MB")
        blob_id = secrets.token_hex(10)
        target = UPLOADS / blob_id
        with open(target, "wb") as out:
            remaining = length
            while remaining:
                chunk = self.rfile.read(min(remaining, 1024 * 1024))
                if not chunk:
                    break
                out.write(chunk)
                remaining -= len(chunk)
        if remaining:
            target.unlink(missing_ok=True)
            return self.fail(400, "Upload was cut off")
        (UPLOADS / (blob_id + ".type")).write_text(content_type)
        self.send_json({"id": blob_id, "url": "/_blob/" + blob_id, "sizeBytes": length, "contentType": content_type})

    # -- room messages and live events --

    def api_room(self, who):
        if not who:
            return self.fail(401, "Unknown browser")
        body = self.read_json(MAX_ROOM_BYTES)
        if body is None:
            return
        EVENTS.send({"t": "room", "topic": str(body.get("topic", ""))[:20], "data": body.get("data")})
        self.send_json({"ok": True})

    def api_events(self, who):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        inbox = EVENTS.add()
        try:
            self.wfile.write(b"retry: 2000\n\n")
            self.wfile.flush()
            while True:
                try:
                    message = inbox.get(timeout=20)
                    self.wfile.write(b"data: " + message.encode() + b"\n\n")
                except queue.Empty:
                    self.wfile.write(b": still here\n\n")  # keeps proxies and phones from closing it
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            EVENTS.remove(inbox)
            self.close_connection = True

    # -- files --

    def send_index(self):
        html = (APP / "index.html").read_bytes()
        # Load the self-hosting platform before the app starts
        tag = b'<script src="/_standalone/platform.js"></script>\n'
        html = html.replace(b"<!-- QR codes", tag + b"<!-- QR codes", 1)
        self.send_bytes(html, "text/html; charset=utf-8", cache="no-store")

    def send_static(self, path):
        if any(path.startswith(p) for p in PRIVATE) or "/." in path:
            return self.fail(404, "Not found")
        file = (APP / path.lstrip("/")).resolve()
        if APP not in file.parents or not file.is_file():
            return self.fail(404, "Not found")
        self.send_file(file)

    def send_upload(self, blob_id):
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", blob_id):
            return self.fail(404, "Not found")
        file = UPLOADS / blob_id
        type_file = UPLOADS / (blob_id + ".type")
        if not file.is_file() or not type_file.is_file():
            return self.fail(404, "Not found")
        self.send_file(file, type_file.read_text(), cache="public, max-age=31536000, immutable")

    def send_file(self, file, content_type=None, cache="no-cache"):
        """Sends a file, supporting Range requests (iPhones need them to play video)."""
        content_type = content_type or mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        size = file.stat().st_size
        start, end = 0, size - 1
        match = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        if match and size:
            if match.group(1):
                start = int(match.group(1))
                end = min(int(match.group(2)), size - 1) if match.group(2) else size - 1
            elif match.group(2):
                start = max(0, size - int(match.group(2)))
            if start > end or start >= size:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        length = end - start + 1 if size else 0
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache)
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(file, "rb") as source:
            source.seek(start)
            remaining = length
            while remaining:
                chunk = source.read(min(remaining, 256 * 1024))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    # -- helpers --

    def read_json(self, limit=MAX_JSON_BYTES):
        length = int(self.headers.get("Content-Length") or 0)
        if length > limit:
            self.fail(413, "Too large")
            return None
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            self.fail(400, "Not valid JSON")
            return None

    def send_json(self, data, status=200):
        self.send_bytes(json.dumps(data).encode(), "application/json", status=status, cache="no-store")

    def send_bytes(self, body, content_type, status=200, cache="no-cache"):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def fail(self, status, message):
        self.send_json({"error": message}, status=status)

    def log_message(self, format, *args):
        # Keep the log readable: skip the constant stream of API calls
        if not self.path.startswith("/api/"):
            super().log_message(format, *args)


def local_addresses():
    """Addresses players can type on their phones."""
    addresses = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("10.255.255.255", 1))  # sends nothing; just picks the network interface
            addresses.append(probe.getsockname()[0])
    except OSError:
        pass
    addresses.append(socket.gethostname().split(".")[0] + ".local")
    return addresses


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)  # log lines show up at once under systemd
    UPLOADS.mkdir(parents=True, exist_ok=True)
    STORE = Store(DATA / "quiz.db")
    EVENTS = Broadcaster()
    ADMIN_PASSWORD, password_source = load_admin_password()

    try:
        server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    except OSError:
        raise SystemExit(
            f"Port {PORT} is already in use, probably by another copy of this server.\n"
            f"Stop it, or start this one on another port: QUIZ_PORT=8081 python3 server/server.py"
        )
    server.daemon_threads = True

    print("Quiz night is running. Open it on any device on this network:")
    for address in local_addresses():
        print(f"  http://{address}:{PORT}/")
    print(f"Admin password: in {password_source}")
    print("Press Ctrl-C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
