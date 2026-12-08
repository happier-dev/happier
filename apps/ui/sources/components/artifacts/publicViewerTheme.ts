/// <reference lib="dom" />

import type { HappierUiTheme } from '@happier-dev/plugin-ui/environment';

/** The isolated public shell's palette (its `--bg`/`--fg`/`--line` custom properties, light and dark); app styling is host-owned. */
export function readPublicViewerTheme(root: HTMLElement): HappierUiTheme {
    const fontSize = Number.parseFloat(root.ownerDocument.defaultView?.getComputedStyle(root).fontSize ?? '') || 16;
    const body = { fontSize, lineHeight: fontSize * 1.5, fontWeight: '400' };
    return {
        version: 1,
        // React Native Web passes `var(...)` through but drops CSS system colours, so each role reads the
        // host page's palette custom property and falls back to the matching system colour.
        colors: {
            canvas: 'var(--bg, Canvas)', surface: 'var(--bg, Canvas)', elevatedSurface: 'var(--bg, Canvas)',
            text: 'var(--fg, CanvasText)', secondaryText: 'var(--fg2, CanvasText)', mutedText: 'var(--fg3, GrayText)',
            border: 'var(--line, GrayText)', divider: 'var(--line, GrayText)',
            focus: 'var(--focus, Highlight)', accent: 'var(--btn, Highlight)', onAccent: 'var(--btn-fg, HighlightText)',
            success: 'var(--fg, CanvasText)', warning: 'var(--fg, CanvasText)', attention: 'var(--fg, CanvasText)',
            danger: 'var(--fg, CanvasText)', info: 'var(--fg, CanvasText)',
            control: 'var(--fill, ButtonFace)', controlDisabled: 'var(--fill, ButtonFace)', overlay: 'var(--bg, Canvas)',
        },
        spacing: { xsmall: 4, small: 8, medium: 12, large: 16, xlarge: 20 },
        radii: { small: 4, control: 8, panel: 12, pill: 999 },
        typography: { body, reading: body, label: body, title: body, caption: body, code: { ...body, fontFamily: 'monospace' } },
    };
}
