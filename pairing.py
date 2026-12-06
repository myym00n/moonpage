import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import time
from collections import OrderedDict

from zeroconf import IPVersion
from zeroconf.asyncio import AsyncServiceInfo, AsyncZeroconf

from document import store_workspace


SERVICE = "_moonpage._tcp.local."
IDENTIFIER = re.compile(r"[0-9a-f]{16}\Z")
KEY = re.compile(r"[0-9a-f]{64}\Z")
NONCE = re.compile(r"[0-9a-f]{32}\Z")


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def proof(key, side, identity, client, server):
    message = f"moonpage/1:{side}:{identity}:{client}:{server}"
    return hmac.new(bytes.fromhex(key), message.encode("ascii"), hashlib.sha256).hexdigest()


class PairingProfile:
    def __init__(self, path):
        self.path = path
        self.identity = secrets.token_hex(8)
        self.key = None
        self.remember = False
        self.qr = None
        self.qr_deadline = 0
        self.challenges = OrderedDict()
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if matches(IDENTIFIER, data.get("id")):
                self.identity = data["id"]
                self.key = data["key"] if matches(KEY, data.get("key")) else None
                self.remember = data.get("remember") is True
        except (OSError, ValueError, AttributeError):
            pass

    def save(self, *, key, remember):
        store_workspace(self.path, {"id": self.identity, "key": key, "remember": remember})
        self.key, self.remember = key, remember

    def invalidate_qr(self):
        self.qr, self.qr_deadline = None, 0
        self.challenges.clear()

    def offer(self):
        if time.monotonic() >= self.qr_deadline:
            self.qr = secrets.token_hex(32)
            self.qr_deadline = time.monotonic() + 180
        return f"{self.identity}.{self.qr}"

    def access_key(self, kind):
        if kind == "saved":
            return self.key
        if kind == "QR" and time.monotonic() < self.qr_deadline:
            return self.qr

    def challenge(self, kind, identity, client, peer):
        key = self.access_key(kind)
        if not key or identity != self.identity or not matches(NONCE, client):
            return
        server = secrets.token_hex(16)
        now = time.monotonic()
        while self.challenges and (len(self.challenges) >= 96 or next(iter(self.challenges.values()))[0] <= now):
            self.challenges.popitem(last=False)
        self.challenges[server] = (now + 30, kind, client, peer, key)
        return {"challenge": server, "proof": proof(key, "server", identity, client, server)}

    def approve(self, kind, identity, client, server, response, peer):
        if identity != self.identity or not matches(NONCE, server) or not matches(NONCE, client) or not matches(KEY, response):
            return
        pending = self.challenges.pop(server, None)
        key = self.access_key(kind)
        if not key or not pending or pending[0] <= time.monotonic() or pending[1:] != (kind, client, peer, key):
            return
        if not hmac.compare_digest(response, proof(key, "phone", identity, client, server)):
            return
        return key


class Discovery:
    def __init__(self, identity):
        self.name = f"Moonpage-{identity}"
        self.registration = None
        self.zeroconf = None

    async def publish(self, addresses, port):
        await self.close()
        if not addresses:
            return
        info = AsyncServiceInfo(
            SERVICE, f"{self.name}.{SERVICE}", server=f"{self.name}.local.",
            addresses=[ipaddress.IPv4Address(address).packed for address in addresses], port=port,
        )
        try:
            self.zeroconf = AsyncZeroconf(interfaces=list(addresses), ip_version=IPVersion.V4Only)
            await self.zeroconf.async_register_service(info)
            self.registration = info
        except OSError:
            await self.close()

    async def close(self):
        stream, self.zeroconf = self.zeroconf, None
        registered, self.registration = self.registration, None
        if stream is not None:
            try:
                if registered is not None:
                    await stream.async_unregister_service(registered)
            finally:
                await stream.async_close()
