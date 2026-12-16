import asyncio
import hashlib
import io
import json
import secrets
import time

import qrcode
from aiohttp import web
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from qrcode.image.pure import PyPNGImage

from kindle import CHECKSUM, MAX_CARDS, MAX_KNOWN, MAX_TRANSFER, TRANSFER_LIFETIME, card_checksum


REQUEST = b"moonpage-kindle-v2:request"
RESPONSE = b"moonpage-kindle-v2:response"
NONCE_SIZE = 12
PACKET_OVERHEAD = NONCE_SIZE + 16


class KindleTransfer:
    def __init__(self, network_addresses, local_peer):
        self.network_addresses = network_addresses
        self.local_peer = local_peer
        self.runner = None
        self.listeners = {}
        self.cipher = None
        self.cards = ()
        self.expires = 0
        self.expiry_task = None
        self.lock = asyncio.Lock()

    async def start(self, snapshot, count):
        payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(payload) + 32 > MAX_TRANSFER:
            raise web.HTTPBadRequest(text="Список слишком большой для передачи.")
        async with self.lock:
            await self.close()
            token = secrets.token_urlsafe(24)
            self.cipher = AESGCM(hashlib.sha256(("moonpage-kindle-v2:key:" + token).encode()).digest())
            self.cards = tuple((card_checksum(card), card) for card in snapshot["cards"])
            self.expires = time.monotonic() + TRANSFER_LIFETIME
            app = web.Application(client_max_size=MAX_KNOWN + PACKET_OVERHEAD + 1,
                                  middlewares=[self.local_only])
            app.router.add_post("/kindle/deck", self.send_deck)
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
                self.listeners[host] = f"http://{host}/kindle/receive#{token}"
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
        self.cipher = None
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
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        })
        return response

    async def send_deck(self, request):
        if request.content_type != "application/octet-stream":
            raise web.HTTPUnsupportedMediaType()
        cipher, cards = self.cipher, self.cards
        if cipher is None or time.monotonic() >= self.expires:
            raise web.HTTPUnauthorized()
        packet = await request.read()
        if not PACKET_OVERHEAD <= len(packet) <= MAX_KNOWN + PACKET_OVERHEAD:
            raise web.HTTPBadRequest()
        request_nonce = packet[:NONCE_SIZE]
        try:
            plaintext = cipher.decrypt(request_nonce, packet[NONCE_SIZE:], REQUEST)
        except InvalidTag:
            raise web.HTTPUnauthorized() from None
        if cipher is not self.cipher or time.monotonic() >= self.expires:
            raise web.HTTPUnauthorized()
        try:
            data = json.loads(plaintext)
        except (ValueError, RecursionError):
            raise web.HTTPBadRequest() from None
        if not isinstance(data, dict):
            raise web.HTTPBadRequest()
        known, languages = data.get("known"), data.get("languages")
        if (not isinstance(known, list) or len(known) > MAX_CARDS
                or any(not isinstance(value, str) or not CHECKSUM.fullmatch(value) for value in known)
                or not isinstance(languages, list) or not languages or len(languages) > 2
                or any(lang not in ("en", "es") for lang in languages)):
            raise web.HTTPBadRequest()
        fingerprints = set(known)
        cards = tuple((sig, card) for sig, card in cards if ("es" if card["id"].startswith("es:") else "en") in languages)
        changed = [card for signature, card in cards if signature not in fingerprints]
        payload = json.dumps({"version": 1, "cards": changed, "total": len(cards)},
                             ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        nonce = secrets.token_bytes(NONCE_SIZE)
        return web.Response(body=nonce + cipher.encrypt(nonce, payload, RESPONSE + request_nonce),
                            content_type="application/octet-stream")

    def qr(self, index):
        if self.cipher is None or time.monotonic() >= self.expires or not 0 <= index < len(self.listeners):
            raise web.HTTPNotFound()
        result = io.BytesIO()
        image = qrcode.make(list(self.listeners.values())[index], box_size=5, image_factory=PyPNGImage)
        image.save(result)
        return web.Response(body=result.getvalue(), content_type="image/png")
