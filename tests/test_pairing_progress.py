import hashlib
import json
import secrets
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from aiohttp import ClientSession
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from kindle import KindleTransfer, decode_clippings
from pairing import PairingProfile, proof
from progress_transfer import DOWNLOAD, UPLOAD, ProgressExchange


class PairingTests(unittest.TestCase):
    def test_remembered_pair_survives_restart_and_challenge_cannot_be_reused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "pairing.json"
            first = PairingProfile(path)
            identity, key = first.offer().split(".")
            client = secrets.token_hex(16)
            challenge = first.challenge("QR", identity, client, "192.168.0.2")
            nonce = challenge["challenge"]
            answer = proof(key, "phone", identity, client, nonce)
            self.assertEqual(challenge["proof"], proof(key, "server", identity, client, nonce))
            self.assertEqual(first.approve("QR", identity, client, nonce, answer, "192.168.0.2"), key)
            self.assertIsNone(first.approve("QR", identity, client, nonce, answer, "192.168.0.2"))
            first.save(key=key, remember=True)
            again = PairingProfile(path)
            self.assertTrue(again.remember)
            self.assertEqual(again.identity, identity)
            challenge = again.challenge("saved", identity, client, "192.168.0.3")
            nonce = challenge["challenge"]
            self.assertEqual(again.approve("saved", identity, client, nonce,
                                           proof(key, "phone", identity, client, nonce), "192.168.0.3"), key)
            self.assertIsNone(again.challenge("QR", identity, client, "192.168.0.3"))

    def test_clippings_unicode_preserves_source_metadata(self):
        metadata = "- Ваша заметка на странице 17 | Добавлено 3 декабря 2026 г."
        original = "A Book (Fictional Writer)\r\n" + metadata + "\r\n"
        for encoding in ("utf-8-sig", "utf-16", "utf-16-le", "utf-16-be"):
            self.assertEqual(decode_clippings(original.encode(encoding)), original)


class ProgressTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_encrypted_progress_is_accepted_and_same_packet_retry_is_safe(self):
        local = {"version": 1, "verbs": None, "kindle": [{"id": "desk", "last": 1}]}
        phone = {"version": 1, "verbs": None, "kindle": [{"id": "phone", "last": 2}]}
        receiver = KindleTransfer(lambda: ["127.0.0.1"], lambda ip: ip == "127.0.0.1")
        try:
            offer = await receiver.start({"version": 1, "cards": []}, 0, progress=local)
            address = urlsplit(offer["links"][0])
            endpoint = address.geturl().split("#", 1)[0]
            token = address.fragment
            cipher = AESGCM(hashlib.sha256(("moonpage-progress-v1:key:" + token).encode()).digest())
            nonce = secrets.token_bytes(12)
            packet = nonce + cipher.encrypt(nonce, json.dumps(phone).encode(), UPLOAD)
            headers = {"X-Moonpage-Transfer": ProgressExchange.proof(token)}
            async with ClientSession() as session:
                async with session.post(endpoint, data=packet) as response:
                    self.assertEqual(response.status, 401)
                async with session.post(endpoint, data=packet[:-1] + bytes([packet[-1] ^ 1]), headers=headers) as response:
                    self.assertEqual(response.status, 400)
                async with session.get(endpoint.replace("/sync", "/deck"), headers={"Authorization": f"Bearer {token}"}) as response:
                    self.assertEqual(response.status, 401)
                async with session.post(endpoint, data=packet, headers=headers) as response:
                    self.assertEqual(response.status, 200)
                    reply = await response.read()
                self.assertEqual(json.loads(cipher.decrypt(reply[:12], reply[12:], DOWNLOAD + nonce)), local)
                self.assertEqual(receiver.progress.phone, phone)
                async with session.post(endpoint, data=packet, headers=headers) as response:
                    self.assertEqual(await response.read(), reply)
                async with session.post(endpoint, data=secrets.token_bytes(64), headers=headers) as response:
                    self.assertEqual(response.status, 409)
        finally:
            await receiver.stop()
