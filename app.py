import argparse
import asyncio
import ctypes
import hashlib
import os
import queue
import sys
import threading
import tkinter as tk
import webbrowser
from concurrent.futures import Future
from pathlib import Path
from tkinter import filedialog, messagebox

from aiohttp import web

from server import PadServer


DEFAULT_PORT = 8765
ASSETS = Path(__file__).resolve().with_name("assets")


def default_state_dir():
    local = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    legacy = local / "ListPad"
    return legacy if legacy.is_dir() else local / "Moonpage"


async def serve(port, ready, stop, state_dir, picker, kindle_picker):
    model = PadServer(state_dir / "workspace.json", picker, kindle_picker)
    await asyncio.to_thread(model.kindle.restore)
    await model.restore()
    runner = web.AppRunner(model.app, access_log=None, shutdown_timeout=2)
    await runner.setup()
    try:
        try:
            await web.TCPSite(runner, "127.0.0.1", port).start()
        except OSError:
            if port != DEFAULT_PORT:
                raise
            await web.TCPSite(runner, "127.0.0.1", 0).start()
        port = runner.addresses[0][1]
        model.runner, model.port = runner, port
        model.lan_monitor = asyncio.create_task(model.watch_interfaces())
        if kindle_picker is not None:
            model.kindle.monitor = asyncio.create_task(model.kindle.watch())
        ready.put((model, port, None))
        await asyncio.to_thread(stop.wait)
    finally:
        await runner.cleanup()


def start_server(port, ready, stop, state_dir, picker=None, kindle_picker=None):
    try:
        asyncio.run(serve(port, ready, stop, state_dir, picker, kindle_picker))
    except Exception as error:
        ready.put((None, None, error))


def editor_url(model, port, path="/"):
    return f"http://127.0.0.1:{port}{path}#desktop={model.desktop_key}"


def windows_main(port, state_dir, activation_pending):
    import pystray
    from PIL import Image

    root = tk.Tk()
    root.withdraw()
    root.iconbitmap(str(ASSETS / "moonpage.ico"))
    ready = queue.Queue()
    dialogs = queue.Queue()
    commands = queue.Queue()
    stop = threading.Event()
    state = {}

    async def choose_file(current_path, kind="pdf"):
        response = Future()
        dialogs.put((response, current_path, kind))
        return await asyncio.wrap_future(response)

    async def choose_database(current_path):
        return await choose_file(current_path, "kindle")

    def check_requests():
        if state and activation_pending():
            open_editor()
        try:
            commands.get_nowait()()
        except queue.Empty:
            pass
        if stop.is_set():
            return
        try:
            response, current_path, kind = dialogs.get_nowait()
        except queue.Empty:
            root.after(80, check_requests)
            return
        if response.set_running_or_notify_cancel():
            folder = current_path.parent if current_path else Path.home()
            pdf = kind == "pdf"
            root.attributes("-topmost", True)
            try:
                selected = filedialog.askopenfilename(
                    parent=root, title="Moonpage · выбрать PDF" if pdf else "Moonpage · выбрать копию vocab.db",
                    initialdir=folder, filetypes=[("Документы PDF", "*.pdf")] if pdf else [("База Kindle", "*.db")],
                )
                response.set_result(selected)
            except tk.TclError as error:
                response.set_exception(error)
            finally:
                root.attributes("-topmost", False)
        root.after(80, check_requests)

    def open_editor(path="/"):
        if state and not webbrowser.open(editor_url(state["model"], state["port"], path)):
            messagebox.showerror("Moonpage", "Не удалось открыть браузер Windows.", parent=root)

    def close_app():
        model = state.get("model")
        if model and model.writing:
            messagebox.showinfo("Moonpage", "Дождитесь сохранения PDF.", parent=root)
            return
        stop.set()
        root.destroy()

    def check_server():
        try:
            model, listening_port, error = ready.get_nowait()
        except queue.Empty:
            root.after(100, check_server)
            return
        if error:
            messagebox.showerror("Moonpage", f"Не удалось запустить локальное подключение. {error}", parent=root)
            close_app()
            return
        state.update(model=model, port=listening_port)
        open_editor()

    with Image.open(ASSETS / "moonpage.ico") as artwork:
        tray_image = artwork.convert("RGBA")
    tray = pystray.Icon("Moonpage", tray_image, "Moonpage", pystray.Menu(
        pystray.MenuItem("Открыть Moonpage", lambda icon, item: commands.put(open_editor), default=True),
        pystray.MenuItem("Слова Kindle", lambda icon, item: commands.put(lambda: open_editor("/kindle"))),
        pystray.MenuItem("Блокнот Kindle", lambda icon, item: commands.put(lambda: open_editor("/learn/notebook"))),
        pystray.MenuItem("Выход", lambda icon, item: commands.put(close_app)),
    ))
    threading.Thread(target=tray.run, daemon=True).start()
    worker = threading.Thread(target=start_server, args=(port, ready, stop, state_dir, choose_file, choose_database), daemon=True)
    worker.start()
    root.after(100, check_server)
    root.after(80, check_requests)
    root.mainloop()
    stop.set()
    tray.stop()
    worker.join(timeout=3)


def headless_main(port, state_dir):
    ready = queue.Queue()
    stop = threading.Event()
    worker = threading.Thread(target=start_server, args=(port, ready, stop, state_dir), daemon=True)
    worker.start()
    model, listening_port, error = ready.get()
    if error:
        raise error
    if sys.stdout:
        print(editor_url(model, listening_port), flush=True)
    try:
        worker.join()
    except KeyboardInterrupt:
        stop.set()
        worker.join(timeout=3)


def run_windows_once(port, state_dir):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    kernel.CreateMutexW.restype = ctypes.c_void_p
    kernel.CreateEventW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_wchar_p]
    kernel.CreateEventW.restype = ctypes.c_void_p
    kernel.SetEvent.argtypes = [ctypes.c_void_p]
    kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    profile = hashlib.sha256(os.path.normcase(str(state_dir.resolve())).encode("utf-8")).hexdigest()
    activate = kernel.CreateEventW(None, False, False, "Local\\Moonpage-open-" + profile)
    if not activate:
        raise ctypes.WinError(ctypes.get_last_error())
    ctypes.set_last_error(0)
    mutex = kernel.CreateMutexW(None, False, "Local\\ListPad-" + profile)
    status = ctypes.get_last_error()
    try:
        if not mutex:
            raise ctypes.WinError(status)
        if status == 183:
            kernel.SetEvent(activate)
        else:
            windows_main(port, state_dir, lambda: kernel.WaitForSingleObject(activate, 0) == 0)
    finally:
        if mutex:
            kernel.CloseHandle(mutex)
        kernel.CloseHandle(activate)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Moonpage")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--headless", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--state-dir", type=Path, default=default_state_dir(), help=argparse.SUPPRESS)
    options = parser.parse_args()
    if options.headless:
        headless_main(options.port, options.state_dir)
    else:
        run_windows_once(options.port, options.state_dir)
