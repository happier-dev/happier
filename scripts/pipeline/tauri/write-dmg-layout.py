"""Write Finder's icon view metadata directly on the mounted installer volume."""

import json
from pathlib import Path
import sys


def main():
    volume = Path(sys.argv[1])
    layout = json.loads(sys.argv[2])
    sys.path.insert(0, sys.argv[3])
    from ds_store import DSStore
    from mac_alias import Alias

    width = layout["windowSize"]["width"]
    height = layout["windowSize"]["height"]
    icon_view = {
        "viewOptionsVersion": 1,
        "arrangeBy": "none",
        "gridOffsetX": 0.0,
        "gridOffsetY": 0.0,
        "gridSpacing": 100.0,
        "labelOnBottom": True,
        "showIconPreview": True,
        "showItemInfo": False,
        "iconSize": 88.0,
        "textSize": 12.0,
        "backgroundType": 0,
    }
    if layout.get("background"):
        background = volume / ".background" / Path(layout["background"]).name
        # mac_alias needs the kernel's mount path (for example /private/var)
        # to record the path relative to the image and collect its file IDs.
        icon_view["backgroundImageAlias"] = Alias.for_file(str(background.resolve(strict=True))).to_bytes()
        icon_view["backgroundType"] = 2

    app, = volume.glob("*.app")
    with DSStore.open(str(volume / ".DS_Store"), "w+") as store:
        store["."]["vSrn"] = ("long", 1)
        store["."]["icvl"] = ("type", b"icnv")
        store["."]["bwsp"] = {
            # AppKit's saved frame from the published layout, in points.
            "WindowBounds": f"{{{{100, 66}}, {{{width}, {height}}}}}",
            "ShowSidebar": False,
            "ContainerShowSidebar": False,
            "ShowToolbar": False,
            "ShowStatusBar": False,
            "ShowTabView": False,
        }
        store["."]["icvp"] = icon_view
        for name, position in (
            (app.name, layout["appPosition"]),
            ("Applications", layout["applicationFolderPosition"]),
        ):
            store[name]["Iloc"] = (position["x"], position["y"])
        hidden_items = (".background", ".VolumeIcon.icns", ".fseventsd", ".Trashes")
        for index, name in enumerate(hidden_items):
            store[name]["Iloc"] = (width + 200, 100 + index * 150)


if __name__ == "__main__":
    main()
