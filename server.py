import asyncio
import hashlib
import hmac
import io
import ipaddress
import json
import math
import re
import secrets
import socket
import time
from bisect import bisect_right
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from sys import float_info
from urllib.parse import quote

import qrcode
from aiohttp import WSMsgType, web
from qrcode.image.pure import PyPNGImage

from document import COLORS, MAX_TILE_LEVEL, TILE_SIZE, WIDTHS, load_pdf, preview, save_pdf, save_source, store_workspace
from kindle import KindleLibrary, KindleTransfer, read_notebook
from pairing import Discovery, PairingProfile
from progress_transfer import MAX_PROGRESS, valid_progress


WEB = Path(__file__).resolve().with_name("web")
LEARNING_WEB = Path(__file__).resolve().with_name("learning_web")
if not LEARNING_WEB.is_dir():
    LEARNING_WEB = WEB.parent / ".build" / "desktop-learn"
PAGE_GAP = 24
ZOOM_LIMITS = {"desktop": 8, "phone": float_info.max}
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


def valid_number(number, low, high):
    return type(number) in (float, int) and low <= number <= high and math.isfinite(number)


def coordinates(points):
    if not isinstance(points, list) or not 1 <= len(points) <= 128:
        return False
    return all(
        isinstance(point, list) and len(point) == 2 and all(valid_number(n, 0, 1) for n in point)
        for point in points
    )


class PadServer:
    def __init__(self, state_path, picker=None, kindle_picker=None):
        self.state_path = state_path
        self.picker = picker
        self.kindle_picker = kindle_picker
        self.kindle = KindleLibrary(state_path.with_name("kindle.json"))
        self.kindle_transfer = KindleTransfer(network_addresses, local_peer)
        self.runner = None
        self.port = None
        self.sites = {}
        self.pairing = PairingProfile(state_path.with_name("pairing.json"))
        self.discovery = Discovery(self.pairing.identity)
        self.lan_enabled = self.pairing.remember
        self.lan_monitor = None
        self.network_lock = asyncio.Lock()
        self.file_lock = asyncio.Lock()
        self.writing = False
        self.workspace_timer = None
        self.workspace_warning = ""
        self.path = None
        self.digest = ""
        self.desktop_key = secrets.token_urlsafe(32)
        self.pin = self.new_pin()
        self.pin_deadline = time.monotonic() + 300
        self.attempts = deque()
        self.sessions = {}
        self.native_session = None
        self.connections = {}
        self.active = {}
        self.strokes = {}
        self.undone = []
        self.images = OrderedDict()
        self.thumbnails = OrderedDict()
        self.tiles = OrderedDict()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="pdf")
        self.revision = 0
        self.render = 0
        self.change = 0
        self.name = ""
        self.data = b""
        self.pages = []
        self.page = 0
        self.views = dict.fromkeys(ZOOM_LIMITS)
        self.centers = []
        self.breaks = []
        self.total_height = self.max_width = 0
        self.app = web.Application(client_max_size=MAX_PROGRESS + 1, middlewares=[self.local_only])
        self.app.add_routes([
            web.get("/", self.asset),
            web.get("/assets/{name}", self.asset),
            web.get("/learn/progress", self.learn_progress),
            web.post("/learn/progress", self.learn_progress),
            web.get("/learn/{file:.+}", self.learning),
            web.post("/notebook/kindle", self.notebook_kindle),
            web.get("/kindle", self.kindle_page),
            web.get("/kindle/list", self.kindle_words),
            web.post("/kindle/import", self.kindle_import),
            web.post("/kindle/share", self.kindle_share),
            web.get(r"/kindle/qr/{index:\d+}", self.kindle_qr),
            web.get("/session", self.session_info),
            web.post("/pair", self.pair),
            web.post("/device/challenge", self.device_challenge),
            web.post("/device/session", self.device_session),
            web.post("/disconnect", self.disconnect),
            web.post("/network", self.network),
            web.get("/qr/{address}", self.qr),
            web.post("/choose-pdf", self.choose_pdf),
            web.post("/save-source", self.save_original),
            web.get("/save", self.download),
            web.get(r"/page/{render:\d+}/{page:\d+}/{resolution:\d+}", self.page_image),
            web.get(r"/detail/{render:\d+}/{page:\d+}/{level:\d+}/{column:\d+}/{row:\d+}", self.detail_image),
            web.get("/ws", self.websocket),
        ])
        self.app.on_shutdown.append(self.shutdown)

    @staticmethod
    def new_pin():
        return f"{secrets.randbelow(1_000_000):06}"

    @web.middleware
    async def local_only(self, request, handler):
        host = request.host.partition(":")[0]
        hosts = {"127.0.0.1", "localhost", *self.sites}
        if not local_peer(request.remote) or host not in hosts or request.host != f"{host}:{self.port}":
            raise web.HTTPForbidden()
        if request.method == "POST" or request.path == "/ws":
            origin = request.headers.get("Origin")
            native = request.path in ("/device/challenge", "/device/session") and origin is None
            if not native and origin != f"http://{request.host}":
                raise web.HTTPForbidden()
            if request.path != "/learn/progress":
                request = request.clone(client_max_size=8192)
        response = await handler(request)
        if not response.prepared:
            response.headers["Cache-Control"] = "no-store"
            response.headers["X-Content-Type-Options"] = "nosniff"
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["Content-Security-Policy"] = (
                f"default-src 'self'; connect-src 'self' ws://{request.host}; frame-ancestors 'none'; "
                "object-src 'none'; base-uri 'none'; form-action 'self'"
            )
        return response

    async def asset(self, request):
        name = request.match_info.get("name", "index.html")
        if name not in ("index.html", "app.js", "style.css", "icon.svg", "kindle.js", "kindle.css", "theme.js"):
            raise web.HTTPNotFound()
        return web.FileResponse(WEB / name)

    async def learning(self, request):
        self.role(request, desktop=True)
        name = request.match_info["file"]
        pages = {"verbs": "index.html", "kindle": "kindle.html", "notebook": "notebook.html", "sync": "sync.html"}
        file = pages.get(name, name)
        if not re.fullmatch(r"(?:[a-z][a-z-]*\.(?:html|css|js)|lexicon/(?:[a-z_]{2}\.json|index\.json|[A-Z-]+\.txt))", file):
            raise web.HTTPNotFound()
        path = LEARNING_WEB / file
        if not path.is_file():
            raise web.HTTPNotFound()
        return web.FileResponse(path)

    async def kindle_page(self, request):
        if request.remote != "127.0.0.1" or request.host.partition(":")[0] not in ("127.0.0.1", "localhost"):
            raise web.HTTPForbidden()
        return web.FileResponse(WEB / "kindle.html")

    async def notebook_kindle(self, request):
        self.role(request, desktop=True)
        try:
            content = await asyncio.to_thread(read_notebook)
        except (OSError, ValueError, TimeoutError):
            raise web.HTTPNotFound(text="Файл My Clippings.txt не удалось прочитать. Откройте его вручную.") from None
        return web.Response(text=content)

    async def learn_progress(self, request):
        self.role(request, desktop=True)
        if request.method == "GET":
            exchange = self.kindle_transfer.progress
            return web.json_response({"active": exchange is not None, "phone": exchange.phone if exchange else None})
        try:
            snapshot = await request.json()
            if not valid_progress(snapshot):
                raise ValueError()
            offer = await self.kindle_transfer.start({"version": 1, "cards": []}, 0, progress=snapshot)
        except (ValueError, UnicodeError, RecursionError):
            raise web.HTTPBadRequest(text="Не удалось прочитать прогресс.") from None
        return web.json_response(offer)
    async def kindle_words(self, request):
        self.role(request, desktop=True)
        revision = self.kindle.revision
        state = self.kindle.snapshot() if request.query.get("since") != str(revision) else {}
        return web.json_response({**state, "revision": revision, "status": self.kindle.status})

    async def kindle_import(self, request):
        self.role(request, desktop=True)
        body = await request.json()
        source = None
        if body.get("file") is True:
            if self.kindle_picker is None:
                raise web.HTTPServiceUnavailable(text="Выбор файла доступен в ListPad для Windows.")
            selected = await self.kindle_picker(None)
            if not selected:
                return web.json_response({"status": self.kindle.status})
            source = Path(selected)
        await self.kindle.import_cards(source)
        return web.json_response({"status": self.kindle.status})

    async def kindle_share(self, request):
        self.role(request, desktop=True)
        body = await request.json()
        if body.get("stop") is True:
            await self.kindle_transfer.stop()
            return web.json_response({"links": []})
        if not self.kindle.cards:
            raise web.HTTPBadRequest(text="Сначала импортируйте слова с Kindle.")
        return web.json_response(await self.kindle_transfer.start(self.kindle.snapshot(), len(self.kindle.cards)))

    async def kindle_qr(self, request):
        self.role(request, desktop=True)
        return self.kindle_transfer.qr(int(request.match_info["index"]))

    def role(self, request, desktop=False):
        token = request.cookies.get("listpad")
        role = self.sessions.get(token)
        if not role or (desktop and role != "desktop"):
            raise web.HTTPUnauthorized()
        if role == "desktop" and (request.remote != "127.0.0.1" or request.host.partition(":")[0] not in ("127.0.0.1", "localhost")):
            raise web.HTTPForbidden()
        if role == "phone" and not self.sites:
            raise web.HTTPUnauthorized()
        return role

    async def session_info(self, request):
        return web.json_response({"role": self.role(request)})

    async def pair(self, request):
        if request.content_length is None or request.content_length > 512:
            raise web.HTTPBadRequest()
        try:
            body = await request.json()
            code = body["code"].encode("ascii")
        except (ValueError, KeyError, TypeError, AttributeError):
            raise web.HTTPBadRequest()
        if (request.remote == "127.0.0.1" and request.host.partition(":")[0] in ("127.0.0.1", "localhost")
            and hmac.compare_digest(code, self.desktop_key.encode())):
            role = "desktop"
            token = self.desktop_key
        else:
            async with self.network_lock:
                if not self.sites:
                    raise web.HTTPForbidden()
                now = time.monotonic()
                while self.attempts and self.attempts[0] <= now - 60:
                    self.attempts.popleft()
                if len(self.attempts) >= 10:
                    raise web.HTTPTooManyRequests()
                if now >= self.pin_deadline or not hmac.compare_digest(code, self.pin.encode()):
                    self.attempts.append(now)
                    raise web.HTTPUnauthorized()
                self.attempts.clear()
                role = "phone"
                await self.revoke_phones()
                token = secrets.token_urlsafe(32)
        return self.login(token, role)

    def login(self, token, role):
        self.sessions[token] = role
        response = web.json_response({"role": role})
        response.set_cookie("listpad", token, httponly=True, samesite="Strict")
        return response

    async def device_body(self, request):
        if request.host.partition(":")[0] not in self.sites or request.content_type != "application/json":
            raise web.HTTPForbidden()
        try:
            data = await request.json()
        except ValueError:
            raise web.HTTPBadRequest() from None
        if not isinstance(data, dict):
            raise web.HTTPBadRequest()
        return data

    async def device_challenge(self, request):
        body = await self.device_body(request)
        result = self.pairing.challenge(body.get("kind"), body.get("id"), body.get("nonce"), request.remote)
        if result is None:
            raise web.HTTPUnauthorized()
        return web.json_response(result)

    async def device_session(self, request):
        body = await self.device_body(request)
        async with self.network_lock:
            if request.host.partition(":")[0] not in self.sites:
                raise web.HTTPForbidden()
            kind = body.get("kind")
            key = self.pairing.approve(kind, body.get("id"), body.get("nonce"), body.get("challenge"),
                                       body.get("proof"), request.remote)
            if key is None:
                raise web.HTTPUnauthorized()
            if kind == "QR":
                await asyncio.to_thread(self.pairing.save, key=key, remember=self.pairing.remember)
                self.pairing.invalidate_qr()
                await self.revoke_phones()
                await self.broadcast(self.network_state(), desktops_only=True)
            else:
                if self.native_session is not None:
                    return self.login(self.native_session, "phone")
                await self.revoke_phones()
            self.native_session = secrets.token_urlsafe(32)
            return self.login(self.native_session, "phone")

    async def revoke_phones(self):
        self.native_session = None
        for token, role in list(self.sessions.items()):
            if role == "phone":
                del self.sessions[token]
        for ws, role in list(self.connections.items()):
            if role == "phone":
                await ws.close(code=4000)

    async def disconnect(self, request):
        self.role(request, desktop=True)
        body = await request.json() if request.can_read_body else {}
        async with self.network_lock:
            if body.get("forget") is True:
                await asyncio.to_thread(self.pairing.save, key=None, remember=self.pairing.remember)
            await self.revoke_phones()
            self.pin = self.new_pin()
            self.pin_deadline = time.monotonic() + 300
            self.pairing.invalidate_qr()
            self.attempts.clear()
            await self.connection_status()
            state = self.network_state()
            await self.broadcast(state, desktops_only=True)
        return web.json_response(state)

    def network_state(self):
        return {
            "type": "network", "pin": self.pin,
            "addresses": [f"http://{ip}:{self.port}" for ip in self.sites],
            "remember": self.pairing.remember, "paired": self.pairing.key is not None, "enabled": self.lan_enabled,
        }

    async def network(self, request):
        self.role(request, desktop=True)
        body = await request.json()
        async with self.network_lock:
            if isinstance(body.get("remember"), bool):
                remember = body["remember"]
                if remember != self.pairing.remember:
                    await asyncio.to_thread(self.pairing.save, key=self.pairing.key, remember=remember)
            if isinstance(body.get("on"), bool):
                self.lan_enabled = body["on"]
            if not self.lan_enabled:
                if self.pairing.remember:
                    await asyncio.to_thread(self.pairing.save, key=self.pairing.key, remember=False)
                await self.revoke_phones()
                self.pin = self.new_pin()
                self.pin_deadline = time.monotonic() + 300
                self.pairing.invalidate_qr()
                self.attempts.clear()
                await self.connection_status()
            elif time.monotonic() >= self.pin_deadline:
                self.pin, self.pin_deadline = self.new_pin(), time.monotonic() + 300
            await self.refresh_interfaces()
            state = self.network_state()
            await self.broadcast(state, desktops_only=True)
        return web.json_response(state)

    async def refresh_interfaces(self):
        desired = set(await asyncio.to_thread(network_addresses)) if self.lan_enabled else set()
        previous = set(self.sites)
        for ip in previous - desired:
            await self.sites.pop(ip).stop()
        for ip in desired - previous:
            site = web.TCPSite(self.runner, ip, self.port)
            try:
                await site.start()
            except OSError:
                continue
            self.sites[ip] = site
        if previous != set(self.sites):
            await self.discovery.publish(sorted(self.sites), self.port)
            return True
        return False

    async def watch_interfaces(self):
        while True:
            async with self.network_lock:
                if await self.refresh_interfaces():
                    await self.broadcast(self.network_state(), desktops_only=True)
            await asyncio.sleep(10)

    async def qr(self, request):
        self.role(request, desktop=True)
        address = request.match_info["address"]
        if address not in self.sites:
            raise web.HTTPNotFound()
        code = self.pairing.offer()
        img = qrcode.make(f"http://{address}:{self.port}/#moonpage={code}", box_size=5, image_factory=PyPNGImage)
        result = io.BytesIO()
        img.save(result)
        return web.Response(body=result.getvalue(), content_type="image/png")

    async def pdf_job(self, job, *args):
        return await asyncio.get_running_loop().run_in_executor(self.executor, job, *args)

    def switch_document(self, path, document):
        data, name, pages = document
        self.path = path
        self.digest = hashlib.sha256(data).hexdigest()
        self.revision += 1
        self.render += 1
        self.change = 0
        self.name, self.pages, self.data = name, pages, data
        self.centers, self.breaks = [], []
        top = 0
        for _, height in pages:
            self.centers.append(top + height / 2)
            top += height + PAGE_GAP
            self.breaks.append(top - PAGE_GAP / 2)
        self.breaks.pop()
        self.total_height = top - PAGE_GAP
        self.max_width = max(page[0] for page in pages)
        self.page = 0
        self.views = {role: self.centered_view(0, 1) for role in ZOOM_LIMITS}
        self.active.clear()
        self.strokes.clear()
        self.undone.clear()
        self.images.clear()
        self.thumbnails.clear()
        self.tiles.clear()

    def centered_view(self, page, zoom):
        return {"cx": 0, "cy": self.centers[page], "z": zoom}

    def valid_view(self, view, role):
        return isinstance(view, dict) and all((
            valid_number(view.get("cx"), -self.max_width, self.max_width),
            valid_number(view.get("cy"), 0, self.total_height),
            valid_number(view.get("z"), 1, ZOOM_LIMITS[role]),
        ))

    def valid_page(self, page):
        return type(page) is int and 0 <= page < len(self.pages)

    def restore_views(self, state):
        if self.valid_page(state.get("page")):
            self.page = state["page"]
            views = state.get("views", {})
            for role in ZOOM_LIMITS:
                view = views.get(role)
                self.views[role] = view if self.valid_view(view, role) else self.centered_view(self.page, 1)
            return
        old_view = state.get("view")
        if self.valid_view(old_view, "phone"):
            self.page = bisect_right(self.breaks, old_view["cy"])
            self.views = {"desktop": self.centered_view(self.page, 1), "phone": old_view}

    def restore_strokes(self, records):
        for stroke in records:
            points = stroke["points"]
            if (stroke["color"] in COLORS and stroke["width"] in WIDTHS and self.valid_page(stroke["page"])
                and 1 <= len(points) <= 20000 and all(coordinates(points[i:i + 128]) for i in range(0, len(points), 128))):
                yield stroke

    async def restore(self):
        if not self.state_path.exists():
            return
        try:
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
            path = Path(state["path"])
            self.switch_document(path, await self.pdf_job(load_pdf, path))
            if state.get("digest") != self.digest:
                self.workspace_warning = "Файл изменился после прошлого запуска. Открыта его текущая версия."
                return
            self.restore_views(state)
            for stroke in self.restore_strokes(state.get("strokes", [])):
                self.strokes[stroke["id"]] = stroke
            self.undone = list(self.restore_strokes(state.get("undone", [])))
        except (OSError, ValueError, RuntimeError, KeyError, TypeError, AttributeError):
            self.workspace_warning = "Не удалось восстановить прошлый документ или черновик. Выберите PDF в меню «Документ»."

    def plan_workspace_write(self):
        if self.workspace_timer is None:
            self.workspace_timer = asyncio.get_running_loop().call_later(
                .45, lambda: asyncio.create_task(self.persist_workspace())
            )

    async def persist_workspace(self):
        if self.workspace_timer:
            self.workspace_timer.cancel()
            self.workspace_timer = None
        if self.path is None:
            return
        snapshot = {
            "path": str(self.path), "digest": self.digest, "page": self.page, "views": self.views.copy(),
            "strokes": list(self.strokes.values()), "undone": self.undone.copy(),
        }
        try:
            await self.pdf_job(store_workspace, self.state_path, snapshot)
        except OSError:
            self.workspace_warning = "Не удалось записать локальный черновик. Сохраните изменения в PDF перед выходом."
            await self.broadcast({"type": "notice", "text": self.workspace_warning}, desktops_only=True)

    async def choose_pdf(self, request):
        self.role(request, desktop=True)
        if self.picker is None:
            raise web.HTTPServiceUnavailable(text="Выбор PDF доступен из окна Windows.")
        selection = await request.json()
        async with self.file_lock:
            selected = await self.picker(self.path)
            if not selected:
                return web.json_response({"opened": False})
            try:
                path = Path(selected).resolve(strict=True)
                document = await self.pdf_job(load_pdf, path)
                if path == self.path and document[0] == self.data:
                    return web.json_response({"opened": False})
                if self.active or (self.strokes and (selection.get("discard") is not True
                    or selection.get("rev") != self.revision or selection.get("change") != self.change)):
                    raise web.HTTPConflict(text="В текущем PDF появились новые штрихи. Сохраните их и повторите выбор.")
                self.switch_document(path, document)
            except ValueError as exc:
                raise web.HTTPBadRequest(text=str(exc))
            except (OSError, RuntimeError):
                raise web.HTTPBadRequest(text="Не удалось открыть выбранный PDF. Проверьте, доступен ли файл.")
            self.workspace_warning = ""
            await self.persist_workspace()
            await asyncio.gather(*(
                ws.send_json(self.document_state(role)) for ws, role in list(self.connections.items()) if not ws.closed
            ), return_exceptions=True)
        return web.json_response({"opened": True})

    async def save_original(self, request):
        self.role(request, desktop=True)
        async with self.file_lock:
            if self.path is None or request.query.get("rev") != str(self.revision):
                raise web.HTTPNotFound()
            strokes = tuple(self.strokes.values())
            if not strokes:
                return web.json_response({"written": False})
            self.writing = True
            try:
                data = await self.pdf_job(save_source, self.path, self.data, strokes)
            except ValueError as exc:
                raise web.HTTPConflict(text=str(exc))
            except (OSError, RuntimeError):
                raise web.HTTPBadRequest(text="Не удалось сохранить исходный PDF. Проверьте доступ на запись и закройте файл в другой программе.")
            finally:
                self.writing = False
            self.data = data
            self.digest = hashlib.sha256(data).hexdigest()
            self.render += 1
            self.change += 1
            self.images.clear()
            self.thumbnails.clear()
            self.tiles.clear()
            self.undone.clear()
            ids = [stroke["id"] for stroke in strokes]
            for ident in ids:
                self.strokes.pop(ident, None)
            await self.persist_workspace()
            await self.broadcast({"type": "saved", "rev": self.revision, "render": self.render, "ids": ids,
                                  "change": self.change, "canRedo": False})
        return web.json_response({"written": True})

    async def download(self, request):
        self.role(request, desktop=True)
        if not self.data or request.query.get("rev") != str(self.revision):
            raise web.HTTPNotFound()
        name = Path(self.name).stem + "-заполнено.pdf"
        try:
            data = await self.pdf_job(save_pdf, self.data, tuple(self.strokes.values()))
        except ValueError as exc:
            raise web.HTTPBadRequest(text=str(exc))
        return web.Response(body=data, content_type="application/pdf", headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
        })

    async def page_image(self, request):
        render, page, resolution = (int(request.match_info[key]) for key in ("render", "page", "resolution"))
        thumbnail = resolution == 220
        self.role(request, desktop=thumbnail)
        if render != self.render or not self.valid_page(page) or resolution not in (220, 1400, 2400):
            raise web.HTTPNotFound()
        cache = self.thumbnails if thumbnail else self.images
        limit = 80 if thumbnail else 16
        return await self.preview_response(cache, limit, render, (page, resolution), page, resolution)

    async def detail_image(self, request):
        self.role(request)
        render, page, level, column, row = (
            int(request.match_info[key]) for key in ("render", "page", "level", "column", "row")
        )
        if render != self.render or not self.valid_page(page) or not 1 <= level <= MAX_TILE_LEVEL:
            raise web.HTTPNotFound()
        width, height = self.pages[page]
        side = TILE_SIZE / (2 ** level)
        if column >= math.ceil(width / side) or row >= math.ceil(height / side):
            raise web.HTTPNotFound()
        tile = (level, column, row)
        return await self.preview_response(self.tiles, 96, render, (page, *tile), page, None, tile)

    async def preview_response(self, cache, limit, render, key, page, resolution, tile=None):
        image = cache.get(key)
        if image is None:
            image = await self.pdf_job(preview, self.data, page, resolution, tile)
            if render != self.render:
                raise web.HTTPNotFound()
            cache[key] = image
            while len(cache) > limit:
                cache.popitem(last=False)
        else:
            cache.move_to_end(key)
        return web.Response(body=image, content_type="image/png")

    def document_state(self, role):
        return {
            "type": "document", "rev": self.revision, "render": self.render, "name": self.name, "pages": self.pages,
            "page": self.page, "view": self.views[role], "strokes": list(self.strokes.values()), "change": self.change,
            "canRedo": bool(self.undone),
            "live": list(self.active.values()),
        }

    async def broadcast(self, data, *, skip=None, desktops_only=False):
        message = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        targets = [
            ws.send_str(message) for ws, role in self.connections.items()
            if ws is not skip and not ws.closed and (not desktops_only or role == "desktop")
        ]
        if targets:
            await asyncio.gather(*targets, return_exceptions=True)

    async def connection_status(self):
        await self.broadcast({
            "type": "phones", "count": sum(role == "phone" and not ws.closed for ws, role in self.connections.items()),
            "pin": self.pin,
        }, desktops_only=True)

    async def websocket(self, request):
        role = self.role(request)
        ws = web.WebSocketResponse(heartbeat=15, max_msg_size=32 * 1024, compress=False)
        await ws.prepare(request)
        if self.sessions.get(request.cookies.get("listpad")) != role:
            await ws.close(code=4000)
            return ws
        self.connections[ws] = role
        try:
            if role == "desktop":
                await ws.send_json(self.network_state())
            await ws.send_json(self.document_state(role))
            if role == "desktop" and self.workspace_warning:
                await ws.send_json({"type": "notice", "text": self.workspace_warning})
            await self.connection_status()
            async for message in ws:
                if message.type == WSMsgType.TEXT:
                    try:
                        body = message.json()
                    except (ValueError, RecursionError):
                        continue
                    if isinstance(body, dict) and self.pages and body.get("rev") == self.revision:
                        await self.event(ws, body)
        finally:
            self.connections.pop(ws, None)
            active = self.active.pop(ws, None)
            if active:
                await self.broadcast({"type": "cancel", "id": active["id"], "rev": self.revision})
            await self.connection_status()
        return ws

    async def event(self, ws, body):
        kind = body.get("type")
        if kind == "view":
            role = self.connections[ws]
            view = {key: body.get(key) for key in ("cx", "cy", "z")}
            if self.valid_view(view, role):
                self.views[role] = view
                self.plan_workspace_write()
                page = body.get("page")
                if self.valid_page(page) and page != self.page:
                    self.page = page
                    for other in ZOOM_LIMITS.keys() - {role}:
                        self.views[other] = self.centered_view(page, self.views[other]["z"])
                    await self.broadcast({"type": "page", "rev": self.revision, "page": page}, skip=ws)
            return
        if kind == "undo":
            if self.strokes and not self.writing:
                stroke = self.strokes.pop(next(reversed(self.strokes)))
                self.undone.append(stroke)
                self.change += 1
                self.plan_workspace_write()
                await self.broadcast({"type": "undo", "rev": self.revision, "id": stroke["id"],
                                      "change": self.change, "canRedo": True})
            return
        if kind == "redo":
            if self.undone and not self.writing:
                stroke = self.undone.pop()
                self.strokes[stroke["id"]] = stroke
                self.change += 1
                self.plan_workspace_write()
                await self.broadcast({"type": "redo", "rev": self.revision, "stroke": stroke,
                                      "change": self.change, "canRedo": bool(self.undone)})
            return
        stroke = self.active.get(ws)
        ident = body.get("id")
        if not isinstance(ident, str) or not re.fullmatch(r"[a-z0-9-]{8,64}", ident):
            return
        if kind == "start" and stroke is None:
            color, width, page, points = (body.get(key) for key in ("color", "width", "page", "points"))
            if (not isinstance(color, str) or color not in COLORS or type(width) is not int or width not in WIDTHS
                or type(page) is not int or not 0 <= page < len(self.pages) or not coordinates(points)
                or ident in self.strokes or any(s["id"] == ident for s in self.active.values())):
                return
            stroke = {"id": ident, "color": color, "width": width, "page": page, "points": points}
            self.active[ws] = stroke
            await self.broadcast({"type": "start", "stroke": stroke, "rev": self.revision}, skip=ws)
        elif stroke and stroke["id"] == ident:
            if kind == "points" and coordinates(body.get("points")):
                points = body["points"][:max(0, 20000 - len(stroke["points"]))]
                stroke["points"].extend(points)
                await self.broadcast({"type": "points", "id": ident, "points": points, "rev": self.revision}, skip=ws)
            elif kind in ("finish", "cancel"):
                del self.active[ws]
                message = {"type": kind, "id": ident, "rev": self.revision}
                if kind == "finish":
                    self.strokes[ident] = stroke
                    self.undone.clear()
                    self.change += 1
                    self.plan_workspace_write()
                    message.update({"stroke": stroke, "change": self.change, "canRedo": False})
                await self.broadcast(message)

    async def shutdown(self, _app):
        if self.lan_monitor is not None:
            self.lan_monitor.cancel()
            await asyncio.gather(self.lan_monitor, return_exceptions=True)
        await self.discovery.close()
        if self.kindle.monitor is not None:
            self.kindle.monitor.cancel()
            await asyncio.gather(self.kindle.monitor, return_exceptions=True)
        await self.kindle_transfer.stop()
        for ws in list(self.connections):
            await ws.close(code=1001)
        await self.persist_workspace()
        self.executor.shutdown(wait=False, cancel_futures=True)
