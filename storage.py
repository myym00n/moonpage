import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile


def write_atomic(path, data, check=None):
    temporary = None
    try:
        with NamedTemporaryFile(dir=path.parent, prefix=".listpad-", suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if check:
            check()
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def store_workspace(path, snapshot):
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(path, json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
