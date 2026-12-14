"""Read the actual Finder template with the standard library, even on non-Mac hosts."""
from pathlib import Path
import plistlib
import re
import struct
import unittest

ROOT = Path(__file__).resolve().parents[2]
TEMPLATE = ROOT / "cmake/macos/CaesuraFinder.dsstore"


def records(data):
    # Only the single-leaf, six-record template is supported. Walk the file's
    # block table so a stray string in unused space cannot satisfy the checks.
    version, magic, root, _, duplicate = struct.unpack_from(">I4sIII", data)
    if (version, magic, duplicate) != (1, b"Bud1", root):
        raise ValueError("Not a Finder store")
    root += 4
    count = struct.unpack_from(">I", data, root)[0]
    if count != 3:  # allocator, DSDB header, one leaf
        raise ValueError("Unexpected Finder block count")
    blocks = [(value & ~31) + 4 for value in struct.unpack_from(">3I", data, root + 8)]
    toc = root + 8 + 256 * 4
    entries, name, index = struct.unpack_from(">I5sI", data, toc)
    if entries != 1 or name != b"\x04DSDB":
        raise ValueError("Unexpected Finder table of contents")
    leaf, _, total, pages, _ = struct.unpack_from(">5I", data, blocks[index])
    offset = blocks[leaf]
    child, items = struct.unpack_from(">II", data, offset)
    if (child, items, total, pages) != (0, 6, 6, 1):
        raise ValueError("Unexpected Finder tree")
    offset += 8
    result = {}
    for _ in range(items):
        size = 2 * struct.unpack_from(">I", data, offset)[0]
        offset += 4
        filename = data[offset:offset + size].decode("utf-16be")
        offset += size
        key, kind = struct.unpack_from(">4s4s", data, offset)
        offset += 8
        if kind == b"blob":
            size = struct.unpack_from(">I", data, offset)[0]
            offset += 4
            value = data[offset:offset + size]
            offset += size
            if key == b"Iloc":
                value = struct.unpack(">4I", value)[:2]
            else:
                value = plistlib.loads(value)
        elif kind in (b"long", b"type"):
            value = struct.unpack_from(">I" if kind == b"long" else ">4s", data, offset)[0]
            offset += 4
        else:
            raise ValueError("Unexpected Finder record type")
        result[filename, key] = value
    return result


class FinderLayoutTests(unittest.TestCase):
    def test_icon_view_uses_native_appearance_and_hides_extra_bars(self):
        layout = records(TEMPLATE.read_bytes())
        self.assertEqual(layout[".", b"vSrn"], 1)
        self.assertEqual(layout[".", b"icvl"], b"icnv")
        window = layout[".", b"bwsp"]
        for key in ("ShowToolbar", "ShowSidebar", "ShowPathbar", "ShowStatusBar"):
            self.assertFalse(window[key])
        view = layout[".", b"icvp"]
        self.assertEqual(view["arrangeBy"], "none")
        self.assertEqual(view["backgroundType"], 0)
        self.assertNotIn("backgroundImageAlias", view)
        self.assertTrue(view["labelOnBottom"])
        self.assertFalse(view["showItemInfo"])

    def test_drag_targets_and_labels_fit_side_by_side(self):
        layout = records(TEMPLATE.read_bytes())
        window = layout[".", b"bwsp"]
        _, _, width, height = map(int, re.findall(r"\d+", window["WindowBounds"]))
        view = layout[".", b"icvp"]
        size = view["iconSize"]
        self.assertGreaterEqual(size, 96)
        left, y = layout["Caesura.app", b"Iloc"]
        right, other_y = layout["Applications", b"Iloc"]
        self.assertEqual(y, other_y)
        self.assertGreater(right - left, size + 80)
        self.assertGreater(min(left, width - right, y), size / 2 + 16)
        self.assertGreater(height - y, size / 2 + 2 * view["textSize"])


if __name__ == "__main__":
    unittest.main()
