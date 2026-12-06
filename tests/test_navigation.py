import unittest
from pathlib import Path

from server import PadServer


class NavigationStateTest(unittest.TestCase):
    def setUp(self):
        self.pad = PadServer(Path("workspace.json"))
        self.addCleanup(self.pad.executor.shutdown)
        self.pad.switch_document(Path("sample.pdf"), (b"example", "sample.pdf", [[595, 842], [430, 600]]))

    def test_migrates_shared_view_to_separate_zoom(self):
        old_view = {"cx": 12, "cy": 1030, "z": 5}
        self.pad.restore_views({"view": old_view})
        desktop = self.pad.document_state("desktop")
        phone = self.pad.document_state("phone")
        self.assertEqual(desktop["page"], phone["page"])
        self.assertEqual(desktop["page"], 1)
        self.assertEqual(desktop["view"], {"cx": 0, "cy": 1166, "z": 1})
        self.assertEqual(phone["view"], old_view)

    def test_restores_independent_scales_above_old_phone_limit(self):
        desktop_view = {"cx": -100, "cy": 1166, "z": 1.4}
        phone_view = {"cx": 20, "cy": 1100, "z": 24}
        self.pad.restore_views({"page": 1, "views": {"desktop": desktop_view, "phone": phone_view}})
        self.assertEqual(self.pad.document_state("desktop")["view"], desktop_view)
        self.assertEqual(self.pad.document_state("phone")["view"], phone_view)
