import sqlite3
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import ClientSession
from aiohttp.test_utils import TestServer

from kindle import KindleLibrary, KindleTransfer, card_checksum
from server import PadServer, local_peer


def fixture(path):
    with sqlite3.connect(path) as db:
        db.executescript("""
            CREATE TABLE WORDS(id TEXT PRIMARY KEY, word TEXT, stem TEXT, lang TEXT, timestamp INTEGER);
            CREATE TABLE BOOK_INFO(id TEXT PRIMARY KEY, title TEXT);
            CREATE TABLE LOOKUPS(word_key TEXT, book_key TEXT, usage TEXT, timestamp INTEGER);
            INSERT INTO WORDS VALUES
                ('en:go', 'went', 'go', 'en', 100),
                ('en:gone', 'gone', 'go', 'en-US', 120),
                ('en:glimpse', 'glimpse', 'glimpse', 'en', 110),
                ('fr:voir', 'voir', 'voir', 'fr', 100);
            INSERT INTO BOOK_INFO VALUES ('a', 'A reading sample');
            INSERT INTO LOOKUPS VALUES
                ('en:go', 'a', 'I went home.', 130),
                ('en:gone', 'a', 'She has gone home.', 140),
                ('en:glimpse', 'a', 'I caught a glimpse of the sea.', 110);
        """)
    db.close()


class KindleTests(unittest.IsolatedAsyncioTestCase):
    async def test_merge_english_words_with_latest_context_and_leave_original_intact(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "vocab.db"
            fixture(source)
            original = source.read_bytes()
            stamp = source.stat().st_mtime_ns
            library = KindleLibrary(root / "kindle.json")
            await library.import_cards(source)
            self.assertEqual(list(library.cards), ["go", "glimpse"])
            self.assertEqual(library.cards["go"]["context"], "She has gone home.")
            self.assertEqual(library.cards["go"]["book"], "A reading sample")
            await library.import_cards(source)
            self.assertEqual(library.revision, 1)
            self.assertEqual(source.read_bytes(), original)
            self.assertEqual(source.stat().st_mtime_ns, stamp)
            self.assertEqual(sorted(path.name for path in root.iterdir()), ["kindle.json", "vocab.db"])
            restored = KindleLibrary(root / "kindle.json")
            restored.restore()
            self.assertEqual(restored.cards, library.cards)

    async def test_word_list_requires_desktop_pairing_and_transfer_has_its_own_listener(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "vocab.db"
            fixture(source)

            async def picker(_current):
                return str(source)

            pad = PadServer(root / "workspace.json", kindle_picker=picker)
            pad.kindle_transfer = KindleTransfer(lambda: ["127.0.0.1"], local_peer)
            async with TestServer(pad.app) as server, ClientSession() as client:
                pad.port = server.port
                origin = f"http://127.0.0.1:{pad.port}"
                async with client.get(origin + "/kindle/list") as response:
                    self.assertEqual(response.status, 401)
                async with client.post(origin + "/pair", json={"code": pad.desktop_key}, headers={"Origin": origin}) as response:
                    self.assertEqual(response.status, 200)
                    cookie = {"listpad": response.cookies["listpad"].value}
                async with client.post(origin + "/kindle/import", json={"file": True},
                                       headers={"Origin": origin}, cookies=cookie) as response:
                    self.assertEqual(response.status, 200)
                async with client.get(origin + "/kindle/list", cookies=cookie) as response:
                    self.assertEqual(len((await response.json())["cards"]), 2)
                async with client.post(origin + "/kindle/share", json={},
                                       headers={"Origin": origin}, cookies=cookie) as response:
                    share = await response.json()
                address = urlsplit(share["links"][0])
                self.assertNotEqual(address.port, pad.port)
                self.assertFalse(pad.sites)
                async with client.get(origin + "/kindle/qr/0", cookies=cookie) as response:
                    self.assertTrue((await response.read()).startswith(b"\x89PNG"))
                endpoint = f"http://{address.netloc}/kindle/deck"
                async with client.get(endpoint) as response:
                    self.assertEqual(response.status, 401)
                auth = {"Authorization": f"Bearer {address.fragment}"}
                async with client.get(endpoint, headers=auth) as response:
                    self.assertEqual((await response.json())["cards"][0]["id"], "go")
                known = [card_checksum(pad.kindle.cards["go"])]
                async with client.post(endpoint, json={"known": known}, headers=auth) as response:
                    self.assertEqual([card["id"] for card in (await response.json())["cards"]], ["glimpse"])
                changed = dict(pad.kindle.cards["glimpse"], context="An updated context.")
                async with client.post(endpoint, json={"known": [*known, card_checksum(changed)]}, headers=auth) as response:
                    self.assertEqual([card["id"] for card in (await response.json())["cards"]], ["glimpse"])
                known.append(card_checksum(pad.kindle.cards["glimpse"]))
                async with client.post(endpoint, json={"known": known}, headers=auth) as response:
                    self.assertEqual((await response.json())["cards"], [])
                async with client.post(endpoint, json={"known": ["invalid"]}, headers=auth) as response:
                    self.assertEqual(response.status, 400)
                async with client.post(endpoint, json={"known": known}) as response:
                    self.assertEqual(response.status, 401)
                async with client.get(f"http://{address.netloc}/session", headers=auth) as response:
                    self.assertEqual(response.status, 404)
                pad.kindle_transfer.expires = 0
                async with client.get(endpoint, headers=auth) as response:
                    self.assertEqual(response.status, 401)
                async with client.post(origin + "/kindle/share", json={"stop": True},
                                       headers={"Origin": origin}, cookies=cookie) as response:
                    self.assertEqual((await response.json())["links"], [])
                self.assertIsNone(pad.kindle_transfer.runner)
