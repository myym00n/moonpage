import json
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


def build(assets):
    pages = {"home": {"html": read(BROWSER / "home.html"), "styles": ["style.css", "kindle.css"], "scripts": ["theme.js"]}}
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
    return read(BROWSER / "shell.html").replace("/*DATA*/", bundle)


if __name__ == "__main__":
    with TemporaryDirectory() as folder:
        subprocess.run([sys.executable, ROOT / "build_assets.py", folder], check=True)
        output = ROOT.parent / "dist/Moonpage.html"
        output.parent.mkdir(exist_ok=True)
        output.write_text(build(Path(folder)), encoding="utf-8", newline="\n")
