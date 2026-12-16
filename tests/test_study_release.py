import hashlib
import json
import secrets
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import ClientSession, CookieJar
from aiohttp.test_utils import TestServer
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from kindle import card_checksum
from kindle_transfer import REQUEST, RESPONSE
from study_server import StudyServer


class StudyReleaseTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.model = StudyServer(Path(folder.name))
        self.server = TestServer(self.model.app)
        await self.server.start_server()
        self.addAsyncCleanup(self.server.close)
        self.model.port = self.server.port
        self.origin = str(self.server.make_url("/")).rstrip("/")
        self.client = ClientSession(cookie_jar=CookieJar(unsafe=True))
        self.addAsyncCleanup(self.client.close)

    async def authorize(self):
        async with self.client.post(self.origin + "/pair", headers={"Origin": self.origin},
                                    json={"code": self.model.desktop_key}) as response:
            self.assertEqual(response.status, 200)
            self.assertTrue(response.cookies["listpad"]["httponly"])
            self.assertEqual(response.cookies["listpad"]["samesite"], "Strict")

    async def test_desktop_requires_session_and_rejects_disabled_modules(self):
        async with self.client.get(self.origin + "/kindle/list") as response:
            self.assertEqual(response.status, 401)
        async with self.client.post(self.origin + "/pair", headers={"Origin": "https://example.com"},
                                    json={"code": self.model.desktop_key}) as response:
            self.assertEqual(response.status, 403)
        async with self.client.get(self.origin + "/", headers={"Host": "example.com"}) as response:
            self.assertEqual(response.status, 403)
        await self.authorize()
        paths = {
            "/learn/verbs": 200, "/learn/kindle": 200, "/learn/notebook": 200, "/kindle": 200,
            "/learn/lexicon/index.json": 200, "/learn/lexicon/es-index.json": 200,
            "/learn/spanish": 404, "/learn/spanish.js": 404, "/learn/sync": 404, "/learn/progress": 404,
            "/save": 404, "/ws": 404, "/assets/app.js": 404,
        }
        for path, status in paths.items():
            async with self.client.get(self.origin + path) as response:
                self.assertEqual(response.status, status, path)

    async def test_qr_transfer_encryption_and_duplicate_filter(self):
        en = {"id": "tree", "stem": "tree", "word": "tree", "book": "", "context": "", "saved": 1}
        es = {"id": "es:árbol", "stem": "árbol", "word": "árbol", "book": "", "context": "", "saved": 2}
        self.model.kindle.cards = {card["id"]: card for card in (en, es)}
        self.model.kindle_transfer.network_addresses = lambda: ["127.0.0.1"]
        await self.authorize()
        origin = {"Origin": self.origin}
        async with self.client.post(self.origin + "/kindle/share", headers=origin, json={}) as response:
            self.assertEqual(response.status, 200)
            offer = urlsplit((await response.json())["links"][0])
        base = f"{offer.scheme}://{offer.netloc}"
        endpoint = base + "/kindle/deck"
        async with self.client.get(base + offer.path) as response:
            self.assertEqual(response.status, 404)
        cipher = AESGCM(hashlib.sha256(("moonpage-kindle-v2:key:" + offer.fragment).encode()).digest())
        request_nonce = secrets.token_bytes(12)
        manifest = json.dumps({"known": [card_checksum(en)], "languages": ["en", "es"]}).encode()
        packet = request_nonce + cipher.encrypt(request_nonce, manifest, REQUEST)
        headers = {"Content-Type": "application/octet-stream"}
        tampered = packet[:-1] + bytes([packet[-1] ^ 1])
        async with self.client.post(endpoint, data=tampered, headers=headers) as response:
            self.assertEqual(response.status, 401)
        async with self.client.post(endpoint, data=packet, headers=headers) as response:
            self.assertEqual(response.status, 200)
            reply = await response.read()
        deck = json.loads(cipher.decrypt(reply[:12], reply[12:], RESPONSE + request_nonce))
        self.assertEqual(deck, {"version": 1, "cards": [es], "total": 2})
        async with self.client.post(self.origin + "/kindle/share", headers=origin, json={"stop": True}) as response:
            self.assertEqual(response.status, 200)
        self.assertEqual(self.model.kindle_transfer.listeners, {})


if __name__ == "__main__":
    unittest.main()
