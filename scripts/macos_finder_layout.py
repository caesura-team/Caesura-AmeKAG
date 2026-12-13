"""Maintain the Finder layout for CPack's DragNDrop generator.

The checked-in template is a packaging input, generated from empty memory.
Only maintainers changing the layout need ds_store (1.3.4, mac_alias 2.2.4).
Run this script with --write to update the template, or without it to compare.
"""
from argparse import ArgumentParser
from io import BytesIO
from pathlib import Path

TEMPLATE = Path(__file__).resolve().parents[1] / "cmake/macos/CaesuraFinder.dsstore"


def finder_layout() -> bytes:
    from ds_store import DSStore

    # Use Finder's native background so the volume adapts to light and dark
    # appearances and carries no machine-specific background path or alias.
    buffer = BytesIO()
    with DSStore.open(buffer, "w+") as store:
        root = store["."]
        root["vSrn"] = ("long", 1)
        root["icvl"] = ("type", b"icnv")
        root["bwsp"] = {
            "WindowBounds": "{{160, 160}, {540, 260}}",
            "ShowToolbar": False,
            "ShowStatusBar": False,
            "ShowSidebar": False,
            "ContainerShowSidebar": False,
            "ShowTabView": False,
            "ShowPathbar": False,
            "PreviewPaneVisibility": False,
        }
        root["icvp"] = {
            "viewOptionsVersion": 1,
            "backgroundType": 0,
            "arrangeBy": "none",
            "gridSpacing": 100.0,
            "gridOffsetX": 0.0,
            "gridOffsetY": 0.0,
            "scrollPositionX": 0.0,
            "scrollPositionY": 0.0,
            "showIconPreview": True,
            "showItemInfo": False,
            "labelOnBottom": True,
            "textSize": 13.0,
            "iconSize": 112.0,
        }
        store["Caesura.app"]["Iloc"] = (136, 112)
        store["Applications"]["Iloc"] = (404, 112)
        store.flush()
        return buffer.getvalue()


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    layout = finder_layout()
    if args.write:
        if TEMPLATE.is_symlink():
            raise SystemExit("Refusing to overwrite a linked Finder template")
        TEMPLATE.write_bytes(layout)
    elif TEMPLATE.read_bytes() != layout:
        raise SystemExit("The Finder template differs from the declared geometry")
