import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory

import pymupdf


COLORS = {"blue": (0.09, 0.24, 0.68), "black": (0.08, 0.11, 0.16), "red": (0.74, 0.12, 0.20)}
WIDTHS = (1, 2, 4)
MAX_PDF = 100 * 1024 * 1024
TILE_SIZE = 384
MAX_TILE_LEVEL = 10


def load_pdf(path):
    with path.open("rb") as stream:
        data = stream.read(MAX_PDF + 1)
    if len(data) > MAX_PDF:
        raise ValueError("Выберите PDF размером до 100 МБ.")
    name, pages = read_document(data, path.name)
    return data, name, pages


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


def save_source(path, original, strokes):
    def unchanged():
        with path.open("rb") as stream:
            current = stream.read(len(original) + 1)
        if current != original:
            raise ValueError("Исходный PDF изменился в другой программе. Скачайте копию со своими штрихами или заново откройте файл.")

    unchanged()
    result = save_pdf(original, strokes)
    if strokes:
        write_atomic(path, result, unchanged)
    return result


def store_workspace(path, snapshot):
    path.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(path, json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def read_document(data, filename):
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        if not doc.is_pdf or not doc.page_count:
            raise ValueError("В файле нет страниц PDF.")
        if doc.needs_pass:
            raise ValueError("Сначала снимите пароль с PDF.")
        if doc.is_encrypted or not doc.permissions & pymupdf.PDF_PERM_ANNOTATE:
            raise ValueError("Этот PDF защищён от добавления аннотаций.")
        pages = [[page.rect.width, page.rect.height] for page in doc]
        if any(width <= 0 or height <= 0 for width, height in pages):
            raise ValueError("В PDF есть страница с некорректным размером.")
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", Path(filename).name)
    if not name.lower().endswith(".pdf"):
        name += ".pdf"
    return name, pages


def preview(data, page_index, resolution, tile=None):
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        page = doc[page_index]
        if tile is None:
            scale = resolution / max(page.rect.width, page.rect.height)
            clip = None
        else:
            level, column, row = tile
            scale = 2 ** level
            side = TILE_SIZE / scale
            clip = pymupdf.Rect(column * side, row * side, (column + 1) * side, (row + 1) * side)
        pixmap = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=clip)
        return pixmap.tobytes("png")


def save_pdf(data, strokes):
    if not strokes:
        return data
    with TemporaryDirectory(prefix="listpad-") as directory:
        path = Path(directory) / "document.pdf"
        path.write_bytes(data)
        with pymupdf.open(path) as doc:
            for stroke in strokes:
                page = doc[stroke["page"]]
                rect = page.rect
                to_pdf = page.derotation_matrix
                points = [
                    pymupdf.Point(x * rect.width, y * rect.height) * to_pdf
                    for x, y in stroke["points"]
                ]
                if all(point == points[0] for point in points):
                    points = [points[0], points[0] + (0.01, 0)]
                annotation = page.add_ink_annot([[(point.x, point.y) for point in points]])
                annotation.set_border(width=stroke["width"])
                annotation.set_colors(stroke=COLORS[stroke["color"]])
                annotation.update()
            if doc.can_save_incrementally():
                doc.saveIncr()
            elif doc.get_sigflags() > 0 and doc.get_sigflags() & 2:
                raise ValueError("В этот подписанный PDF не удалось добавить аннотации.")
            else:
                return doc.tobytes(garbage=3, deflate=True, encryption=pymupdf.PDF_ENCRYPT_KEEP)
        return path.read_bytes()
