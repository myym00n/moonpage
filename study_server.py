import asyncio
import hmac
import ipaddress
import re
import secrets
import socket
from pathlib import Path

from aiohttp import web

from kindle import KindleLibrary, read_notebook
from kindle_transfer import KindleTransfer


WEB = Path(__file__).resolve().with_name("web")
LEARNING_WEB = WEB.parent / "learning_web"
if not LEARNING_WEB.is_dir():
    LEARNING_WEB = WEB.parent / ".build" / "release-learning"

DESKTOP_ASSETS = {"icon.svg", "study.js", "theme.js", "kindle.js", "kindle.css"}
LEARNING_PAGES = {"verbs": "index.html", "kindle": "kindle.html", "notebook": "notebook.html"}
LEARNING_ASSETS = {
    "app.js", "engine.js", "bank.js", "style.css", "card-swipe.js", "card-swipe.css", "theme.js",
    "kindle.css", "kindle.js", "kindle-study.js", "kindle-dictionary.js", "kindle-quiz.js",
    "kindle-categories.js", "kindle-sentences.js", "import-preview.css", "import-preview.js", "fsrs.js",
    "notebook.js", "notebook.css",
}
LEXICON_PATH = re.compile(r"lexicon/(?:(?:es-)?(?:[a-z_]{2}|index)\.json|[A-Z-]+\.txt)")

LOCAL_NETWORKS = tuple(
    ipaddress.ip_network(network)
    for network in ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16")
)


def local_peer(address):
    try:
        return any(ipaddress.ip_address(address) in network for network in LOCAL_NETWORKS)
    except ValueError:
        return False


def network_addresses():
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)}
    except OSError:
        addresses = set()
    return sorted(
        (ip for ip in addresses if local_peer(ip) and not ip.startswith("127.")),
        key=lambda ip: (not ip.startswith("192.168."), ip.startswith("169.254."), ip),
    )


async def json_body(request):
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType()
    try:
        body = await request.json()
    except (ValueError, RecursionError):
        raise web.HTTPBadRequest() from None
    if not isinstance(body, dict):
        raise web.HTTPBadRequest()
    return body


class StudyServer:
    def __init__(self, state_dir, kindle_picker=None):
        self.kindle_picker = kindle_picker
        self.kindle = KindleLibrary(state_dir / "kindle.json")
        self.kindle_transfer = KindleTransfer(network_addresses, local_peer)
        self.port = None
        self.desktop_key = secrets.token_urlsafe(32)
        self.session = secrets.token_urlsafe(32)
        self.app = web.Application(client_max_size=16_000_000, middlewares=[self.local_only])
        self.app.add_routes([
            web.get("/", self.home),
            web.get("/assets/{name}", self.asset),
            web.post("/pair", self.pair),
            web.get("/session", self.session_info),
            web.get("/learn/{file:.+}", self.learning),
            web.post("/notebook/kindle", self.notebook_kindle),
            web.get("/kindle", self.kindle_page),
            web.get("/kindle/list", self.kindle_words),
            web.post("/kindle/import", self.kindle_import),
            web.post("/kindle/share", self.kindle_share),
            web.get(r"/kindle/qr/{index:\d+}", self.kindle_qr),
        ])
        self.app.on_shutdown.append(self.shutdown)

    @web.middleware
    async def local_only(self, request, handler):
        if request.remote != "127.0.0.1" or request.host != f"127.0.0.1:{self.port}":
            raise web.HTTPForbidden()
        if request.method == "POST" and request.headers.get("Origin") != f"http://{request.host}":
            raise web.HTTPForbidden()
        response = await handler(request)
        response.headers.update({
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": (
                "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
            ),
        })
        return response

    def role(self, request):
        token = request.cookies.get("listpad", "").encode()
        if not hmac.compare_digest(token, self.session.encode()):
            raise web.HTTPUnauthorized()

    async def pair(self, request):
        if request.content_length is None or request.content_length > 512:
            raise web.HTTPBadRequest()
        code = (await json_body(request)).get("code")
        if not isinstance(code, str) or not hmac.compare_digest(code.encode(), self.desktop_key.encode()):
            raise web.HTTPUnauthorized()
        response = web.json_response({"role": "desktop"})
        response.set_cookie("listpad", self.session, httponly=True, samesite="Strict")
        return response

    async def session_info(self, request):
        self.role(request)
        return web.json_response({"role": "desktop"})

    async def home(self, request):
        return web.FileResponse(WEB / "study.html")

    async def asset(self, request):
        name = request.match_info["name"]
        if name in DESKTOP_ASSETS:
            return web.FileResponse(WEB / name)
        if name in {"import-preview.js", "import-preview.css"}:
            return web.FileResponse(LEARNING_WEB / name)
        raise web.HTTPNotFound()

    async def learning(self, request):
        self.role(request)
        name = request.match_info["file"]
        if name in LEARNING_PAGES:
            name = LEARNING_PAGES[name]
        elif name not in LEARNING_ASSETS and not LEXICON_PATH.fullmatch(name):
            raise web.HTTPNotFound()
        path = LEARNING_WEB / name
        if not path.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(path)

    async def kindle_page(self, request):
        self.role(request)
        return web.FileResponse(WEB / "kindle.html")

    async def notebook_kindle(self, request):
        self.role(request)
        try:
            content = await asyncio.to_thread(read_notebook)
        except (OSError, ValueError, TimeoutError):
            raise web.HTTPNotFound(text="Файл My Clippings.txt не удалось прочитать. Откройте его вручную.") from None
        return web.Response(text=content)

    async def kindle_words(self, request):
        self.role(request)
        revision = self.kindle.revision
        state = self.kindle.snapshot() if request.query.get("since") != str(revision) else {}
        return web.json_response({**state, "revision": revision, "status": self.kindle.status})

    async def kindle_import(self, request):
        self.role(request)
        body = await json_body(request)
        if "previewId" in body:
            await self.kindle.save_preview(body["previewId"], body.get("selection"))
            return web.json_response({"status": self.kindle.status})
        if "remove" in body:
            await self.kindle.remove(body["remove"])
            return web.json_response({"status": self.kindle.status})
        source = None
        if body.get("file") is True:
            if self.kindle_picker is None:
                raise web.HTTPServiceUnavailable(text="Выбор файла доступен в Moonpage для Windows.")
            selected = await self.kindle_picker(None)
            if not selected:
                return web.json_response({"status": self.kindle.status})
            source = Path(selected)
        preview = await self.kindle.import_cards(source, preview=body.get("preview") is True)
        return web.json_response({"status": self.kindle.status, **(preview or {})})

    async def kindle_share(self, request):
        self.role(request)
        body = await json_body(request)
        if body.get("stop") is True:
            await self.kindle_transfer.stop()
            return web.json_response({"links": []})
        if not self.kindle.cards:
            raise web.HTTPBadRequest(text="Сначала импортируйте слова с Kindle.")
        return web.json_response(await self.kindle_transfer.start(self.kindle.snapshot(), len(self.kindle.cards)))

    async def kindle_qr(self, request):
        self.role(request)
        return self.kindle_transfer.qr(int(request.match_info["index"]))


    async def shutdown(self, _app):
        await self.kindle_transfer.stop()
