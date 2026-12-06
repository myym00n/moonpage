import asyncio
import ctypes
import hashlib
import hmac
import io
import json
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unicodedata
from contextlib import closing
from pathlib import Path

import qrcode
from aiohttp import web
from qrcode.image.pure import PyPNGImage

from document import store_workspace
from progress_transfer import MAX_PROGRESS, ProgressExchange


MAX_DATABASE = 32 * 1024 * 1024
MAX_CARDS = 4000
MAX_TRANSFER = 4_000_000
MAX_KNOWN = 275_000
TRANSFER_LIFETIME = 600
USB_HELPER = Path(__file__).with_name("assets") / "kindle-usb.ps1"
WEB = Path(__file__).with_name("web")
CARD_FIELDS = ("id", "word", "stem", "context", "book", "saved")
CHECKSUM = re.compile(r"[a-f0-9]{64}\Z")


def card_checksum(card):
    fields = [card[field] for field in CARD_FIELDS]
    return hashlib.sha256(json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def clean(value, limit):
    return " ".join(value[:limit].split()) if isinstance(value, str) else ""


def read_vocabulary(path):
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        db.row_factory = sqlite3.Row
        tables = {name.lower() for (name,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        if "words" not in tables:
            raise ValueError("В этой базе нет таблицы слов Kindle.")
        columns = {row["name"].lower() for row in db.execute("PRAGMA table_info(WORDS)")}
        if not {"id", "word"} <= columns:
            raise ValueError("Формат таблицы слов Kindle не распознан.")
        fields = ", ".join(column if column in columns else f"NULL AS {column}"
                           for column in ("stem", "lang", "timestamp"))
        cards, by_word_id = {}, {}
        for row in db.execute(f"SELECT id, word, {fields} FROM WORDS LIMIT 16000"):
            language = clean(row["lang"], 16).lower()
            if language and not (language == "en" or language.startswith(("en-", "en_"))):
                continue
            word = clean(row["word"], 120)
            stem = clean(row["stem"], 120) or word
            key = unicodedata.normalize("NFKC", stem).casefold().replace("’", "'")
            if not key:
                continue
            by_word_id[row["id"]] = key
            stamp = row["timestamp"] if type(row["timestamp"]) is int and 0 <= row["timestamp"] <= 9_999_999_999_999 else 0
            if key not in cards or stamp >= cards[key]["saved"]:
                cards[key] = {"id": key, "word": word or stem, "stem": stem, "context": "", "book": "", "saved": stamp}
        if "lookups" in tables:
            attach_context(db, tables, cards, by_word_id)
        return sorted(cards.values(), key=lambda card: (-card["saved"], card["id"]))[:MAX_CARDS]


def attach_context(db, tables, cards, by_word_id):
    columns = {row["name"].lower() for row in db.execute("PRAGMA table_info(LOOKUPS)")}
    if "word_key" not in columns:
        return
    title_by_book = {}
    if "book_info" in tables:
        book_columns = {row["name"].lower() for row in db.execute("PRAGMA table_info(BOOK_INFO)")}
        if {"id", "title"} <= book_columns:
            title_by_book = {row["id"]: clean(row["title"], 180) for row in db.execute("SELECT id, title FROM BOOK_INFO LIMIT 16000")}
    fields = ", ".join(column if column in columns else f"NULL AS {column}"
                       for column in ("usage", "book_key", "timestamp"))
    seen = set()
    order = "ORDER BY timestamp DESC" if "timestamp" in columns else ""
    for row in db.execute(f"SELECT word_key, {fields} FROM LOOKUPS {order} LIMIT 64000"):
        key = by_word_id.get(row["word_key"])
        if key is None or key in seen:
            continue
        context = clean(row["usage"], 650)
        title = title_by_book.get(row["book_key"], "")
        if not context and not title:
            continue
        seen.add(key)
        cards[key]["context"], cards[key]["book"] = context, title
        if type(row["timestamp"]) is int and 0 <= row["timestamp"] <= 9_999_999_999_999:
            cards[key]["saved"] = max(cards[key]["saved"], row["timestamp"])


def read_copy(source, folder):
    target = folder / "vocab.db"
    for suffix in ("", "-wal"):
        file = source.with_name(source.name + suffix)
        if suffix and not file.is_file():
            continue
        with file.open("rb") as origin, target.with_name(target.name + suffix).open("wb") as copy:
            remaining = MAX_DATABASE + 1
            while remaining and (block := origin.read(min(remaining, 65536))):
                copy.write(block)
                remaining -= len(block)
            if not remaining:
                raise ValueError("База Kindle слишком большая для импорта.")
    return target


def removable_file(parts):
    drives = ctypes.windll.kernel32.GetLogicalDrives()
    for index in range(26):
        if not drives & (1 << index):
            continue
        root = Path(chr(ord("A") + index) + ":\\")
        if ctypes.windll.kernel32.GetDriveTypeW(str(root)) == 2:
            for base in (root, root / "documents"):
                candidate = base.joinpath(*parts)
                if candidate.is_file():
                    return candidate
    return None


def scan_portable(folder, previous, kind):
    result = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass",
         "-File", str(USB_HELPER), str(folder), previous or "none", kind],
        capture_output=True, encoding="utf-8", errors="replace", timeout=22,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if result.returncode or not result.stdout.strip():
        return "unavailable", None
    response = json.loads(result.stdout)
    return response["status"], response.get("fingerprint")


def scan_usb(folder, previous):
    if sys.platform != "win32":
        return "absent", None
    source = removable_file(("system", "vocabulary", "vocab.db"))
    if not source:
        return scan_portable(folder, previous, "vocabulary")
    stat = source.stat()
    wal = source.with_name("vocab.db-wal")
    wal_time = wal.stat().st_mtime_ns if wal.is_file() else 0
    fingerprint = f"{source}:{stat.st_size}:{stat.st_mtime_ns}:{wal_time}"
    if fingerprint == previous:
        return "unchanged", previous
    read_copy(source, folder)
    return "copied", fingerprint


def decode_clippings(data):
    if data.startswith((b"\x00\x00\xfe\xff", b"\xff\xfe\x00\x00")):
        raise ValueError("Неподдерживаемая кодировка блокнота.")
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    if data[1:48:2].count(0) > 10:
        return data.decode("utf-16-le")
    if data[0:48:2].count(0) > 10:
        return data.decode("utf-16-be")
    return data.decode("utf-8-sig")


def read_notebook():
    if sys.platform != "win32":
        raise FileNotFoundError()
    source = removable_file(("My Clippings.txt",))
    with tempfile.TemporaryDirectory(prefix="moonpage-notebook-") as directory:
        if not source:
            folder = Path(directory)
            status, _ = scan_portable(folder, None, "notebook")
            if status != "copied":
                raise FileNotFoundError()
            source = folder / "My Clippings.txt"
        with source.open("rb") as file:
            content = file.read(MAX_DATABASE + 1)
        if len(content) > MAX_DATABASE:
            raise ValueError("Файл блокнота превышает 32 МБ.")
        return decode_clippings(content)


class KindleLibrary:
    def __init__(self, path):
        self.path = path
        self.cards = {}
        self.lock = asyncio.Lock()
        self.status = "Подключите Kindle по USB или выберите копию vocab.db на компьютере."
        self.fingerprint = None
        self.monitor = None
        self.revision = 0

    def restore(self):
        if self.path.is_file():
            try:
                with self.path.open(encoding="utf-8") as file:
                    self.cards = {card["id"]: card for card in json.load(file)["cards"]}
            except (OSError, ValueError, TypeError, KeyError):
                self.status = "Не удалось открыть список на ПК. Можно повторить импорт."

    def snapshot(self):
        return {"version": 1, "cards": list(self.cards.values())}

    async def import_cards(self, source=None, quiet=False):
        async with self.lock:
            try:
                with tempfile.TemporaryDirectory(prefix="listpad-kindle-") as directory:
                    folder = Path(directory)
                    if source is not None:
                        await asyncio.to_thread(read_copy, source, folder)
                        status, fingerprint = "copied", None
                    else:
                        status, fingerprint = await asyncio.to_thread(scan_usb, folder, self.fingerprint if quiet else None)
                    if status == "unchanged":
                        return
                    if status != "copied":
                        self.fingerprint = None
                        if status != "absent" or not quiet:
                            self.status = {
                                "absent": "Kindle не найден. Проверьте кабель и подключение USB.",
                                "missing": "Kindle найден, но Windows не видит vocab.db. Если у вас есть копия базы, выберите её.",
                                "unavailable": "Не удалось прочитать Kindle по USB. Проверьте подключение или выберите копию базы.",
                            }.get(status, "Не удалось скопировать базу Kindle.")
                        return
                    incoming = await asyncio.to_thread(read_vocabulary, folder / "vocab.db")
                merged = dict(self.cards)
                for card in incoming:
                    old = merged.get(card["id"])
                    if old is None or card["saved"] >= old["saved"]:
                        if old:
                            card = {**card, "context": card["context"] or old["context"], "book": card["book"] or old["book"]}
                        merged[card["id"]] = card
                ordered = sorted(merged.values(), key=lambda card: (-card["saved"], card["id"]))[:MAX_CARDS]
                added = sum(card["id"] not in self.cards for card in ordered)
                if list(self.cards.values()) != ordered:
                    await asyncio.to_thread(store_workspace, self.path, {"version": 1, "cards": ordered})
                    self.cards = {card["id"]: card for card in ordered}
                    self.revision += 1
                self.status = (f"Импортировано новых слов: {added}. Всего: {len(self.cards)}."
                               if incoming else "В базе пока нет английских слов Vocabulary Builder.")
                if fingerprint is not None:
                    self.fingerprint = fingerprint
            except (OSError, sqlite3.Error, ValueError, subprocess.SubprocessError):
                self.status = "Не удалось прочитать базу Kindle. Проверьте подключение или выберите другую копию."

    async def watch(self):
        while True:
            await self.import_cards(quiet=True)
            await asyncio.sleep(15)


class KindleTransfer:
    def __init__(self, network_addresses, local_peer):
        self.progress = None
        self.network_addresses = network_addresses
        self.local_peer = local_peer
        self.runner = None
        self.listeners = {}
        self.token = ""
        self.payload = b""
        self.cards = ()
        self.expires = 0
        self.expiry_task = None
        self.lock = asyncio.Lock()

    async def start(self, snapshot, count, progress=None):
        payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(payload) > MAX_TRANSFER:
            raise web.HTTPBadRequest(text="Список слишком большой для передачи.")
        async with self.lock:
            await self.close()
            self.token = secrets.token_urlsafe(24)
            self.progress = ProgressExchange(progress) if progress is not None else None
            self.payload = payload
            self.cards = tuple((card_checksum(card), card) for card in snapshot["cards"])
            self.expires = time.monotonic() + TRANSFER_LIFETIME
            app = web.Application(client_max_size=MAX_PROGRESS + 29 if self.progress else MAX_KNOWN,
                                  middlewares=[self.local_only])
            app.add_routes([
                web.get("/kindle/receive", self.receiver),
                web.get("/kindle/receive.js", self.receiver),
                web.get("/kindle/receive.css", self.receiver),
                web.get("/kindle/deck", self.send_deck),
                web.post("/kindle/deck", self.send_deck),
                web.post("/kindle/sync", self.sync_progress),
            ])
            self.runner = web.AppRunner(app, access_log=None, shutdown_timeout=2)
            await self.runner.setup()
            for address in self.network_addresses():
                site = web.TCPSite(self.runner, address, 0)
                previous = set(self.runner.addresses)
                try:
                    await site.start()
                except OSError:
                    continue
                ip, port = (set(self.runner.addresses) - previous).pop()[:2]
                host = f"{ip}:{port}"
                endpoint = "sync" if self.progress else "receive"
                self.listeners[host] = f"http://{host}/kindle/{endpoint}#{self.token}"
            if not self.listeners:
                await self.close()
                raise web.HTTPServiceUnavailable(text="Не найден локальный адрес. Подключите ПК к домашней сети.")
            self.expiry_task = asyncio.create_task(self.expire())
            return {"links": list(self.listeners.values()), "seconds": TRANSFER_LIFETIME, "count": count}

    async def expire(self):
        await asyncio.sleep(TRANSFER_LIFETIME)
        async with self.lock:
            self.expiry_task = None
            await self.close()

    async def stop(self):
        async with self.lock:
            await self.close()

    async def close(self):
        if self.expiry_task is not None:
            self.expiry_task.cancel()
            self.expiry_task = None
        self.token = ""
        self.progress = None
        self.payload = b""
        self.cards = ()
        self.listeners.clear()
        if self.runner is not None:
            runner, self.runner = self.runner, None
            await runner.cleanup()

    @web.middleware
    async def local_only(self, request, handler):
        if request.host not in self.listeners or not self.local_peer(request.remote):
            raise web.HTTPForbidden()
        response = await handler(request)
        response.headers.update({
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        })
        return response

    async def receiver(self, request):
        suffix = request.path.rsplit(".", 1)[-1]
        name = "receive." + (suffix if suffix in ("js", "css") else "html")
        return web.FileResponse(WEB / name)

    async def send_deck(self, request):
        code = request.headers.get("Authorization", "").encode()
        if self.progress or not self.token or time.monotonic() >= self.expires or not hmac.compare_digest(code, f"Bearer {self.token}".encode()):
            raise web.HTTPUnauthorized()
        if request.method != "POST":
            return web.Response(body=self.payload, content_type="application/json")
        token, cards = self.token, self.cards
        try:
            data = await request.json()
        except (ValueError, UnicodeError):
            raise web.HTTPBadRequest() from None
        known = data.get("known") if isinstance(data, dict) else None
        if (not isinstance(known, list) or len(known) > MAX_CARDS
                or any(not isinstance(value, str) or not CHECKSUM.fullmatch(value) for value in known)):
            raise web.HTTPBadRequest()
        if token != self.token or time.monotonic() >= self.expires:
            raise web.HTTPUnauthorized()
        fingerprints = set(known)
        changed = [card for signature, card in cards if signature not in fingerprints]
        payload = json.dumps({"version": 1, "cards": changed, "total": len(cards)},
                             ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        return web.Response(body=payload, content_type="application/json")

    async def sync_progress(self, request):
        exchange, token = self.progress, self.token
        if not exchange or not token or time.monotonic() >= self.expires:
            raise web.HTTPUnauthorized()
        reply = await exchange.receive(request, token)
        if exchange is not self.progress or time.monotonic() >= self.expires:
            raise web.HTTPUnauthorized()
        return web.Response(body=reply, content_type="application/octet-stream")

    def qr(self, index):
        if not self.token or time.monotonic() >= self.expires or not 0 <= index < len(self.listeners):
            raise web.HTTPNotFound()
        result = io.BytesIO()
        image = qrcode.make(list(self.listeners.values())[index], box_size=5, image_factory=PyPNGImage)
        image.save(result)
        return web.Response(body=result.getvalue(), content_type="image/png")
