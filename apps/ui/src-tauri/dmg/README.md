# DMG installer window styling

Both hosted and local Darwin release finalizers use the same headless layout.

1. Tauri bundles the app, background, volume icon when available and Applications
   link. The release build uses `CI=true`, which selects Tauri's `--skip-jenkins`
   path and skips its Finder AppleScript.
2. `scripts/pipeline/tauri/relayout-macos-dmg.mjs` mounts the image without
   browsing or opening a window. The layout writer uses
   `tauri.conf.json → bundle.macOS.dmg` for the background, window and icon
   positions. It writes the mounted volume's `.DS_Store` with 88pt icons, 12pt
   labels and off-window positions for the dot-files.
3. The finalizer compresses and re-signs the image before notarization.

The writer uses Python 3 with the versions and wheel hashes pinned in
`scripts/pipeline/tauri/dmg-layout-requirements.txt`. The two pure Python wheels
are installed in the relayout scratch directory. The background alias is
generated from the mounted image so it tracks that volume and its background
file across a remount.

## Source of truth

- Background master: marketing `dmg-bg.png`, **2824x2728** (27 Sep 2026
  export: tighter crop, headline on two lines). Supersedes the 3260x2728,
  4096x2728 and 3072x2046 exports.

## Geometry

- Window: **623x602 points** (the master's 1.035 aspect ratio).
- `dmg-background.png`: **1246x1204 px @144 DPI**, exactly 2x the window.
  Tauri's DMG `background` takes png/jpg/gif only, so 2x PNG + DPI metadata is
  the retina path. Regenerate:

  ```bash
  sips -z 1204 1246 dmg-bg.png --out dmg-background.png
  sips -s dpiWidth 144 -s dpiHeight 144 dmg-background.png
  ```

- Icon centres (Finder `position` = icon centre), measured on the master:
  - x on the QR-code columns: 27.18% and 72.36% of the width → `169` and `451`;
  - y `305`: level with the arrow's top (arrow spans 50.4%–55.2% of the height,
    its ends at 51.7%), a touch above its centre by design.
  At 88pt the arrow (38.7%–61.2% of the width, centred) sits between the two
  icons with an even ~27pt gap on each side.

## QR codes

Baked into the background; they target **https://happier.dev/appstore** and
**https://happier.dev/playstore** (website `_redirects`). If those URLs change,
regenerate the background from a new design export.

## Icon labels

Finder cannot hide labels. "Happier" must never be renamed: the label is the
bundle filename and follows the app into /Applications. Renaming the
Applications symlink to U+2800 (invisible) remains an option for the relayout
step; not applied.
