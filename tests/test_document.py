import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf

from document import preview, read_document, save_pdf, save_source


def fixture():
    with pymupdf.open() as doc:
        page = doc.new_page(width=595, height=842)
        page.insert_text((50, 64), "Sample form", fontsize=24)
        page.insert_text((50, 102), "Name", fontsize=12)
        field = pymupdf.Widget()
        field.field_name = "name"
        field.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
        field.field_value = "Test value"
        field.rect = pymupdf.Rect(50, 111, 300, 137)
        field.border_color = (0.25, 0.30, 0.4)
        page.add_widget(field)
        page.draw_rect(pymupdf.Rect(50, 320, 545, 505), color=(0.5, 0.55, 0.65))
        page.insert_text((50, 306), "Handwritten notes", fontsize=12)

        page = doc.new_page(width=600, height=430)
        page.set_rotation(90)
        page.insert_text((50, 380), "Rotated page", fontsize=24, rotate=90)
        return doc.tobytes()


class DocumentTest(unittest.TestCase):
    def test_detail_matches_the_crop_of_a_rotated_page(self):
        source = fixture()
        tile = pymupdf.Pixmap(preview(source, 1, None, (1, 0, 0)))
        self.assertEqual((tile.width, tile.height), (384, 384))
        with pymupdf.open(stream=source) as doc:
            page = doc[1].get_pixmap(matrix=pymupdf.Matrix(2, 2))
            samples = page.samples
            crop = b"".join(samples[i * page.stride:i * page.stride + tile.stride] for i in range(tile.height))
        self.assertEqual(tile.samples, crop)

    def test_save_source_stops_on_external_edit(self):
        source = fixture()
        stroke = {"page": 1, "points": [[.35, .45], [.42, .51]], "width": 2, "color": "blue"}
        with TemporaryDirectory() as directory:
            path = Path(directory) / "Форма.pdf"
            path.write_bytes(source)
            saved = save_source(path, source, [stroke])
            self.assertEqual(path.read_bytes(), saved)
            latest = source + b"\n% edited elsewhere\n"
            path.write_bytes(latest)
            with self.assertRaises(ValueError):
                save_source(path, saved, [stroke])
            self.assertEqual(path.read_bytes(), latest)
            self.assertEqual(list(path.parent.iterdir()), [path])

    def test_ink_preserves_form_and_rotated_coordinates(self):
        source = fixture()
        name, pages = read_document(source, "Образец.pdf")
        self.assertEqual(name, "Образец.pdf")
        self.assertEqual(pages, [[595, 842], [430, 600]])
        self.assertTrue(preview(source, 1, 1400).startswith(b"\x89PNG"))
        points = [[0.35, 0.45], [0.42, 0.51], [0.60, 0.48]]
        result = save_pdf(source, [
            {"page": 0, "points": [[0.36, 0.45]], "width": 4, "color": "red"},
            {"page": 1, "points": points, "width": 2, "color": "blue"},
        ])
        self.assertTrue(result.startswith(source))
        with pymupdf.open(stream=result) as doc:
            page = doc[0]
            self.assertEqual(page.first_widget.field_value, "Test value")
            self.assertEqual(page.first_annot.type[1], "Ink")
            page = doc[1]
            ink = page.first_annot
            self.assertEqual(ink.type[1], "Ink")
            self.assertEqual(ink.border["width"], 2)
            for value, (x, y) in zip(ink.vertices[0], points, strict=True):
                position = pymupdf.Point(value) * page.rotation_matrix
                self.assertAlmostEqual(position.x, x * page.rect.width, places=3)
                self.assertAlmostEqual(position.y, y * page.rect.height, places=3)


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--fixture":
        Path(sys.argv[2]).write_bytes(fixture())
    else:
        unittest.main()
