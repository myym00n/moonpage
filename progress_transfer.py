import hashlib
import hmac
import json
import secrets

from aiohttp import web
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


MAX_PROGRESS = 2_000_000
UPLOAD = b"moonpage-progress-v1:phone"
DOWNLOAD = b"moonpage-progress-v1:desktop"


def valid_progress(value):
    return (isinstance(value, dict) and value.get("version") == 1
            and (value.get("verbs") is None or isinstance(value["verbs"], dict))
            and isinstance(value.get("kindle"), list) and len(value["kindle"]) <= 8000)


class ProgressExchange:
    def __init__(self, desktop):
        self.desktop = json.dumps(desktop, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
        if len(self.desktop) > MAX_PROGRESS:
            raise ValueError("Progress too large")
        self.phone = None
        self.packet = None
        self.reply = None

    @staticmethod
    def proof(token):
        return hashlib.sha256(("moonpage-progress-v1:proof:" + token).encode()).hexdigest()

    async def receive(self, request, token):
        provided = request.headers.get("X-Moonpage-Transfer", "").encode()
        if not hmac.compare_digest(self.proof(token).encode(), provided):
            raise web.HTTPUnauthorized()
        packet = await request.read()
        if not 28 <= len(packet) <= MAX_PROGRESS + 28:
            raise web.HTTPBadRequest()
        if self.packet is not None:
            if not hmac.compare_digest(self.packet, packet):
                raise web.HTTPConflict()
            return self.reply
        key = hashlib.sha256(("moonpage-progress-v1:key:" + token).encode()).digest()
        cipher = AESGCM(key)
        try:
            phone = json.loads(cipher.decrypt(packet[:12], packet[12:], UPLOAD))
            if not valid_progress(phone):
                raise ValueError()
        except (InvalidTag, ValueError, UnicodeError, RecursionError):
            raise web.HTTPBadRequest() from None
        nonce = secrets.token_bytes(12)
        self.packet = packet
        self.phone = phone
        self.reply = nonce + cipher.encrypt(nonce, self.desktop, DOWNLOAD + packet[:12])
        return self.reply
