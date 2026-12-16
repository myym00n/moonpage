import asyncio
import ctypes
import hashlib
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import unicodedata
from contextlib import closing
from pathlib import Path

from aiohttp import web

from storage import store_workspace


MAX_DATABASE = 32 * 1024 * 1024
MAX_CARDS = 4000
MAX_TRANSFER = 4_000_000
MAX_KNOWN = 275_000
TRANSFER_LIFETIME = 600
USB_HELPER = Path(__file__).with_name("assets") / "kindle-usb.ps1"
CARD_FIELDS = ("id", "word", "stem", "context", "book", "saved")
CHECKSUM = re.compile(r"[a-f0-9]{64}\Z")


def card_checksum(card):
    fields = [card[field] for field in CARD_FIELDS]
    if card.get("books") or card.get("annotation"):
        fields.extend((card.get("books", []), card.get("annotation", "")))
    return hashlib.sha256(json.dumps(fields, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def clean(value, limit):
    return " ".join(value[:limit].split()) if isinstance(value, str) else ""

def without_copy_number(text):
    return re.sub(r"(?:\s*\(\d{1,3}\))+\Z", "", text).rstrip()


def card_books(card):
    return list(dict.fromkeys(book for book in [card["book"], *card.get("books", [])] if book))[:16]


def merge_card(old, incoming):
    if old is None:
        return incoming
    latest, other = (incoming, old) if incoming["saved"] >= old["saved"] else (old, incoming)
    result = {**latest, "context": latest["context"] or other["context"], "book": latest["book"] or other["book"]}
    books = list(dict.fromkeys(card_books(result) + card_books(other)))[:16]
    if len(books) > 1:
        result["books"] = books
    if "annotation" in incoming:
        result["annotation"] = incoming["annotation"]
    elif "annotation" in old:
        result["annotation"] = old["annotation"]
    return result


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
            language = re.split("[-_]", clean(row["lang"], 16).lower(), maxsplit=1)[0]
            spanish = language in ("es", "spa")
            if not spanish and language not in ("", "en", "eng"):
                continue
            word = without_copy_number(clean(row["word"], 120))
            stem = without_copy_number(clean(row["stem"], 120)) or word
            key = unicodedata.normalize("NFKC", stem).casefold().replace("’", "'")
            if not key:
                continue
            if spanish:
                key = "es:" + key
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
            title_by_book = {row["id"]: without_copy_number(clean(row["title"], 180)) for row in db.execute("SELECT id, title FROM BOOK_INFO LIMIT 16000")}
    fields = ", ".join(column if column in columns else f"NULL AS {column}"
                       for column in ("usage", "book_key", "timestamp"))
    seen = set()
    order = "ORDER BY timestamp DESC" if "timestamp" in columns else ""
    for row in db.execute(f"SELECT word_key, {fields} FROM LOOKUPS {order} LIMIT 64000"):
        key = by_word_id.get(row["word_key"])
        if key is None:
            continue
        context = clean(row["usage"], 650)
        title = title_by_book.get(row["book_key"], "")
        if not context and not title:
            continue
        card = cards[key]
        if key in seen:
            if title and not card["book"]:
                card["book"] = title
            books = card_books(card)
            if title and title not in books and len(books) < 16:
                card["books"] = [*books, title]
            continue
        seen.add(key)
        card["context"], card["book"] = context, title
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
        self.revision = 0
        self.pending = None

    def restore(self):
        if self.path.is_file():
            try:
                with self.path.open(encoding="utf-8") as file:
                    for card in json.load(file)["cards"]:
                        kind = "es:" if card["id"].startswith("es:") else ""
                        stem = without_copy_number(card["stem"]) or card["stem"]
                        word_id = kind + (without_copy_number(card["id"][len(kind):]) or stem.casefold())
                        card = {**card, "id": word_id, "stem": stem, "word": without_copy_number(card["word"]) or stem,
                                "book": without_copy_number(card["book"])}
                        if card.get("books"):
                            card["books"] = card_books({**card, "books": [without_copy_number(book) for book in card["books"]]})
                        self.cards[word_id] = merge_card(self.cards.get(word_id), card)
                    self.cards = dict(sorted(self.cards.items(), key=lambda row: (-row[1]["saved"], row[0])))
            except (OSError, ValueError, TypeError, KeyError):
                self.status = "Не удалось открыть список на ПК. Можно повторить импорт."

    def snapshot(self):
        return {"version": 1, "cards": list(self.cards.values())}

    async def import_cards(self, source=None, preview=False):
        async with self.lock:
            try:
                with tempfile.TemporaryDirectory(prefix="listpad-kindle-") as directory:
                    folder = Path(directory)
                    if source is not None:
                        await asyncio.to_thread(read_copy, source, folder)
                        status = "copied"
                    else:
                        status, _ = await asyncio.to_thread(scan_usb, folder, None)
                    if status == "unchanged":
                        return
                    if status != "copied":
                        self.status = {
                            "absent": "Kindle не найден. Проверьте кабель и подключение USB.",
                            "missing": "Kindle найден, но Windows не видит vocab.db. Если у вас есть копия базы, выберите её.",
                            "unavailable": "Не удалось прочитать Kindle по USB. Проверьте подключение или выберите копию базы.",
                        }.get(status, "Не удалось скопировать базу Kindle.")
                        return
                    incoming = await asyncio.to_thread(read_vocabulary, folder / "vocab.db")
                if not incoming:
                    self.status = "В базе Vocabulary Builder пока нет английских или испанских слов."
                    return
                if preview:
                    token = secrets.token_urlsafe(16)
                    self.pending = (token, time.monotonic() + 1800, {card["id"]: card for card in incoming})
                    return {"previewId": token, "cards": [
                        {**card, "annotation": self.cards.get(card["id"], {}).get("annotation", ""),
                         "existing": card["id"] in self.cards and merge_card(self.cards[card["id"]], card) == self.cards[card["id"]]}
                        for card in incoming]}
                await self.commit(incoming)
            except (OSError, sqlite3.Error, ValueError, subprocess.SubprocessError):
                self.status = "Не удалось прочитать базу Kindle. Проверьте подключение или выберите другую копию."

    async def commit(self, incoming):
        merged = dict(self.cards)
        for card in incoming:
            merged[card["id"]] = merge_card(merged.get(card["id"]), card)
        added = sum(card["id"] not in self.cards for card in incoming)
        await self.write_cards(merged)
        self.status = f"Сохранено новых слов: {added}. Всего: {len(self.cards)}."

    async def write_cards(self, cards):
        ordered = sorted(cards.values(), key=lambda card: (-card["saved"], card["id"]))[:MAX_CARDS]
        if list(self.cards.values()) != ordered:
            await asyncio.to_thread(store_workspace, self.path, {"version": 1, "cards": ordered})
            self.cards = {card["id"]: card for card in ordered}
            self.revision += 1

    async def save_preview(self, token, selection):
        async with self.lock:
            pending = self.pending
            if not isinstance(token, str) or not pending or pending[0] != token or time.monotonic() >= pending[1]:
                raise web.HTTPGone(text="Предпросмотр устарел. Откройте список заново.")
            if not isinstance(selection, list) or not 1 <= len(selection) <= MAX_CARDS:
                raise web.HTTPBadRequest(text="Выберите слова для сохранения.")
            incoming = {}
            for entry in selection:
                if (not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or
                        entry["id"] not in pending[2] or not isinstance(entry.get("annotation"), str) or
                        len(entry["annotation"]) > 800):
                    raise web.HTTPBadRequest(text="Не удалось прочитать выбранные слова.")
                card = pending[2][entry["id"]]
                note = entry["annotation"].strip()
                incoming[card["id"]] = {**card, "annotation": note} if note or "annotation" in self.cards.get(card["id"], {}) else card
            await self.commit(list(incoming.values()))
            self.pending = None

    async def remove(self, word_id):
        async with self.lock:
            if not isinstance(word_id, str) or word_id not in self.cards:
                return
            await self.write_cards({key: card for key, card in self.cards.items() if key != word_id})
            self.status = f"Слово удалено. Всего: {len(self.cards)}."
