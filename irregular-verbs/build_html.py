import hashlib
import json
import shutil
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent
BROWSER = ROOT / "browser"
VENDOR = ROOT / "vendor"


def read(path):
    return path.read_text(encoding="utf-8-sig")


def build(assets, *, pwa=False):
    pages = {"home": {"html": read(BROWSER / "home.html"), "styles": ["style.css", "kindle.css"], "scripts": ["theme.js"]}}
    if pwa:
        home = pages["home"]
        home["html"] = home["html"].replace('<details class="panel stack">', read(BROWSER / "pwa/panel.html") + '<details class="panel stack">')
        home["html"] = home["html"].replace("в этом браузере", "на этом устройстве")
    for module, name in (("kindle", "kindle"), ("verbs", "index"), ("notebook", "notebook")):
        source = read(assets / (name + ".html"))
        pages[module] = {
            "html": source.split("<body>")[1].split("</body>")[0],
            "styles": re.findall(r'<link rel="stylesheet" href="([^"]+)"', source),
            "scripts": re.findall(r'<script defer src="([^"]+)"', source),
        }
    files = {name: read(assets / name) for page in pages.values() for name in page["styles"] + page["scripts"]}
    files["import.js"] = read(BROWSER / "import.js")
    pages["kindle"]["scripts"].append("import.js")
    lexicon = {path.name: read(path) for path in sorted((assets / "lexicon").iterdir())}
    lexicon["SOURCES.txt"] += "\n\nsql.js 1.13.0\n" + read(VENDOR / "SQLJS-LICENSE.txt")
    worker = read(VENDOR / "sql-asm.js") + "\n" + read(BROWSER / "read-db.js")
    bundle = json.dumps(dict(pages=pages, files=files, lexicon=lexicon, worker=worker),
                        ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
    shell = read(BROWSER / "shell.html")
    if pwa:
        shell = shell.replace("worker-src blob:", "worker-src 'self' blob:; manifest-src 'self'; img-src 'self'")
        shell = shell.replace("<title>Moonpage</title>", """<title>Moonpage</title>
  <link rel="manifest" href="./manifest.webmanifest">
  <link rel="apple-touch-icon" href="./icon-180.png">
  <meta name="theme-color" content="#162137">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="Moonpage">""")
        shell = shell.replace("</script>", read(BROWSER / "pwa/setup.js") + "\n</script>")
    return shell.replace("/*DATA*/", bundle)


def build_site(assets, site):
    site.mkdir(exist_ok=True, parents=True)
    (site / "index.html").write_text(build(assets, pwa=True), encoding="utf-8", newline="\n")
    (site / "support").mkdir(exist_ok=True)
    shutil.copyfile(BROWSER / "support/index.html", site / "support/index.html")
    for name in ("manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"):
        shutil.copyfile(BROWSER / "pwa" / name, site / name)
    worker = read(BROWSER / "pwa/sw.js")
    digest = hashlib.sha256(worker.encode())
    for name in ("index.html", "support/index.html", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"):
        digest.update((site / name).read_bytes())
    (site / "sw.js").write_text(worker.replace("__REVISION__", digest.hexdigest()[:20]), encoding="utf-8", newline="\n")
    (site / ".nojekyll").touch()


if __name__ == "__main__":
    with TemporaryDirectory() as folder:
        subprocess.run([sys.executable, ROOT / "build_assets.py", folder], check=True)
        output = ROOT.parent / "dist/Moonpage.html"
        output.parent.mkdir(exist_ok=True)
        output.write_text(build(Path(folder)), encoding="utf-8", newline="\n")
        build_site(Path(folder), output.parent / "site")
