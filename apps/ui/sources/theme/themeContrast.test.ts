import { describe, expect, it } from 'vitest';
import { softenHappierWorkColor } from '../../../../packages/plugin-ui/src/presentation/work/workStatus';

import { BUILT_IN_THEME_PROFILES } from './profiles/builtInThemeProfiles';
import { resolveNavigationSelectedFill } from './raisedEdge';
import { resolveThemeProfile } from './profiles/resolveThemeProfile';

import { darkTheme, lightTheme } from '.';

/**
 * Computed WCAG contrast for the pairings the browser and local-services
 * surfaces actually paint (RU2 surfaces finalization, R-9).
 *
 * **Why this exists.** U-1 shipped a dark-mode primary CTA at 2.07:1 — text in
 * `button.primary.tint` on an `accent.indigo` fill, a pairing the tokens were
 * never designed for. Nothing in the repository computed a ratio over the real
 * token values, so no check could have caught it. `themeColorTokenDefinitions.ts`
 * declares `contrastPairs`, but those are advisory warnings shown to a user
 * *editing a theme profile*; the built-in themes were never asserted against a
 * measured floor.
 *
 * **What is asserted.** Every pairing below is one a corridor component renders
 * today, at the WCAG level that pairing requires: 4.5:1 for body text (1.4.3),
 * 3:1 for non-text UI and meaningful graphics (1.4.11). The point is not that
 * they pass today — it is that a token edit which quietly pushes one of them
 * under its floor fails here instead of shipping. Several sit close to the line
 * (`text.secondary` on `surface.base` is 4.86:1 in dark; `accent.blue` on
 * `surface.base` is 4.02:1 in light), so the margin is genuinely thin.
 *
 * **What is deliberately NOT asserted, and why.** Pairings that are below their
 * floor *today* are recorded in the lane report
 * (`.project/plans/2026-08-23-ru2-surfaces-finalization/lanes/Q2.md` §2–§4) with
 * their measured ratios and owning lane, not silently allowlisted here. They
 * split into two groups: call-site misuse inside `components/browser/**` and
 * `components/sessions/localServices/**` (owned by lanes A3 and F0), and
 * properties of the global palette — `input.placeholder` and `border.default` —
 * whose correction repaints the whole product and is a design decision above
 * this change. Adding them here as passing entries would assert a clean bill of
 * health the corridors do not have. (The light status marker inks were deepened
 * to clear 3:1 on their own tints; that check lives in its own block below.)
 *
 * Every pairing here is platform-invariant. `accent.indigo`, `accent.purple`,
 * `state.info.foreground`, `border.default` and `border.strong` resolve through
 * `Platform.select`, so a single-platform test run cannot speak for both
 * branches; the two that differ by branch (`accent.indigo`, `state.info.*`) are
 * not in this table.
 */

type Rgb = Readonly<{ red: number; green: number; blue: number; alpha: number }>;

function parseColor(value: string): Rgb {
    const normalized = value.trim();
    const hex = /^#([0-9a-fA-F]{3,8})$/.exec(normalized);
    if (hex) {
        const raw = hex[1];
        const expanded = raw.length === 3 || raw.length === 4
            ? raw.split('').map((character) => `${character}${character}`).join('')
            : raw;
        return {
            red: Number.parseInt(expanded.slice(0, 2), 16),
            green: Number.parseInt(expanded.slice(2, 4), 16),
            blue: Number.parseInt(expanded.slice(4, 6), 16),
            alpha: expanded.length === 8 ? Number.parseInt(expanded.slice(6, 8), 16) / 255 : 1,
        };
    }

    const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(normalized);
    if (!rgb) throw new Error(`Unparseable theme color: ${value}`);
    return {
        red: Number(rgb[1]),
        green: Number(rgb[2]),
        blue: Number(rgb[3]),
        alpha: rgb[4] === undefined ? 1 : Number(rgb[4]),
    };
}

/**
 * Composite a possibly translucent colour over an opaque backdrop.
 *
 * Several corridor tokens are `rgba(...)` tints — the dark `border.default`, the
 * `state.*.background` fills, the success halo. A ratio computed from the raw
 * channels of a 12%-alpha tint is meaningless, so the backdrop is folded in
 * first. (The theme-profile editor's warning helper skips this step; that gap is
 * recorded in the lane report.)
 */
function compositeOver(color: Rgb, backdrop: Rgb): Rgb {
    if (color.alpha >= 1) return color;
    return {
        red: (color.red * color.alpha) + (backdrop.red * (1 - color.alpha)),
        green: (color.green * color.alpha) + (backdrop.green * (1 - color.alpha)),
        blue: (color.blue * color.alpha) + (backdrop.blue * (1 - color.alpha)),
        alpha: 1,
    };
}

function relativeLuminance(color: Rgb): number {
    const [red, green, blue] = [color.red, color.green, color.blue].map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue);
}

function contrastRatio(foreground: string, background: string, canvas: string): number {
    const canvasColor = parseColor(canvas);
    const backgroundColor = compositeOver(parseColor(background), canvasColor);
    const foregroundColor = compositeOver(parseColor(foreground), backgroundColor);
    const foregroundLuminance = relativeLuminance(foregroundColor);
    const backgroundLuminance = relativeLuminance(backgroundColor);
    const lighter = Math.max(foregroundLuminance, backgroundLuminance);
    const darker = Math.min(foregroundLuminance, backgroundLuminance);
    return (lighter + 0.05) / (darker + 0.05);
}

function readTokenPath(colors: unknown, path: string): string {
    const value = path.split('.').reduce<unknown>(
        (node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined),
        colors,
    );
    if (typeof value !== 'string') throw new Error(`Theme token is not a colour string: ${path}`);
    return value;
}

type CorridorPairing = Readonly<{
    foreground: string;
    background: string;
    minRatio: number;
    /** A component that renders this pairing, so a failure names something real. */
    renderedBy: string;
}>;

const CORRIDOR_PAIRINGS: readonly CorridorPairing[] = [
    // Body and label text (1.4.3 — 4.5:1).
    { foreground: 'text.primary', background: 'surface.base', minRatio: 4.5, renderedBy: 'browser/diagnostics/BrowserDiagnosticsDrawer.tsx' },
    { foreground: 'text.primary', background: 'surface.inset', minRatio: 4.5, renderedBy: 'browser/BrowserUrlField.tsx:63,81 address input' },
    { foreground: 'text.primary', background: 'surface.elevated', minRatio: 4.5, renderedBy: 'browser/frame/engines/DesktopWebViewEngine.tsx' },
    { foreground: 'text.primary', background: 'surface.pressed', minRatio: 4.5, renderedBy: 'sessions/localServices/ServiceRowView.tsx:75,81 pressed address control' },
    { foreground: 'text.primary', background: 'background.canvas', minRatio: 4.5, renderedBy: 'the pane ancestor of both surfaces' },
    { foreground: 'text.secondary', background: 'surface.base', minRatio: 4.5, renderedBy: 'browser/frame/styles.ts statusText' },
    { foreground: 'text.secondary', background: 'surface.inset', minRatio: 4.5, renderedBy: 'browser/BrowserStatusBar.tsx' },

    // Informational meta (D8): card kickers, job facts lines, widget subtitles and section counts paint
    // `text.tertiary` on the page and on its sheets, and they are read, so they take the text floor.
    { foreground: 'text.tertiary', background: 'background.canvas', minRatio: 4.5, renderedBy: 'capabilities/add/RegistryShelf.tsx facts line' },
    { foreground: 'text.tertiary', background: 'surface.base', minRatio: 4.5, renderedBy: 'ui/lists/ItemGroup section counts' },
    // "Needs you" words (D8) take the attention text role; the dot beside them keeps the attention amber.
    { foreground: 'state.attention.textForeground', background: 'background.canvas', minRatio: 4.5, renderedBy: 'appShell/panes/PaneHeader.tsx attention fact' },
    { foreground: 'state.attention.textForeground', background: 'surface.base', minRatio: 4.5, renderedBy: 'widgets/glance/WidgetGlanceRow.tsx attention' },
    { foreground: 'state.active.textForeground', background: 'background.canvas', minRatio: 4.5, renderedBy: 'ui/linkBubble/LinkBubbleEditInput.tsx label' },
    { foreground: 'state.active.textForeground', background: 'surface.base', minRatio: 4.5, renderedBy: 'workspaces/scm/review/ChangedFilesReviewIndex.tsx count' },
    { foreground: 'state.active.textForeground', background: 'state.active.background', minRatio: 4.5, renderedBy: 'workflows/editor/WorkflowValuePicker.tsx token label' },

    // The canonical filled-button pair. `RoundButton` and `SurfaceStateCard.action`
    // paint this, and it is the pairing the corridor's two hand-rolled indigo CTAs
    // must move onto: 21.00:1 light, 7.06:1 dark, against 2.07:1 for the accent fill.
    { foreground: 'button.primary.tint', background: 'button.primary.background', minRatio: 4.5, renderedBy: 'components/ui/buttons/RoundButton.tsx' },

    // The scope control both corridors now use. `ServicesScopeToggle` painted its SELECTED
    // segment with `surface.pressed` — the press token — and F0 replaced it with the canonical
    // `SegmentedTabBar`, whose selected segment is a distinct `segmentedControl` surface. The
    // selected label is the one a user reads while choosing a scope, so it is asserted here
    // rather than inherited from the pairing the deleted component used to render.
    { foreground: 'text.primary', background: 'segmentedControl.activeBackground', minRatio: 4.5, renderedBy: 'components/ui/navigation/SegmentedTabBar.tsx:199,242 selected segment' },
    { foreground: 'text.secondary', background: 'segmentedControl.trackBackground', minRatio: 4.5, renderedBy: 'components/ui/navigation/SegmentedTabBar.tsx:125,236 unselected segment' },

    // Non-text UI and meaningful graphics (1.4.11 — 3:1).
    { foreground: 'accent.blue', background: 'surface.base', minRatio: 3, renderedBy: 'browser/BrowserLoadProgressBar.tsx' },
    { foreground: 'status.error', background: 'surface.inset', minRatio: 3, renderedBy: 'browser/BrowserUrlField.tsx:71 invalid field border' },
    { foreground: 'state.neutral.foreground', background: 'surface.base', minRatio: 3, renderedBy: 'sessions/localServices/ServiceStatusDot.tsx idle dot' },

    // The stale-snapshot banner's outline. It shares `surface.inset` with the sub-tab header it
    // sits under, so the 1px edge is the ONLY thing that separates the two boxes — a boundary that
    // carries meaning, at 1.4.11's 3:1. It shipped as `border.default` (1.13:1 in both themes) and
    // `border.strong`, the obvious heavier weight, reaches only 1.37:1 light / 1.28:1 dark: no
    // border-weight token in this palette can carry it, which is the same gap that produced the
    // unseeable focus ring above. The card's own status role can — and this IS the colour of the
    // glyph inside the card. `state.danger.foreground` rather than `state.danger.border` because
    // several built-in profiles define the border variant as a low-alpha tint that measures as
    // little as 1.28:1 against their own `surface.inset`, while the foreground variant holds
    // >= 3.34:1 in every profile mode (measured, GH1 lane report §5).
    { foreground: 'state.danger.foreground', background: 'surface.inset', minRatio: 3, renderedBy: 'workspaces/scm/states/SourceControlStaleSnapshotNotice.tsx:31 banner outline' },
];

/**
 * The keyboard focus ring, across every theme a user can actually be looking at.
 *
 * Before this guard the focus ring was `border.strong` — a border-*weight* token — at
 * **1.26-1.45:1** against every surface, where WCAG 1.4.11 asks 3:1 of any indicator that conveys
 * a control's state. It was worse under the shipped profiles, several of which override
 * `border.strong` to values like `rgba(255,255,255,0.075)`. The defect was not that the value was
 * badly chosen; it was that the token system had no focus *role*, so eleven call sites and the
 * whole plugin-UI theme projection borrowed the nearest-looking border and inherited its weight.
 *
 * `border.focus` is that missing role. This asserts it stays legible in the base themes **and in
 * every built-in profile**, because a profile is free to repaint both the ring and the surfaces
 * under it — which is exactly how the old ring got quietly worse than the base theme suggested.
 */
/**
 * The resting surfaces a focusable control sits on.
 *
 * `surface.pressed` is deliberately absent. WCAG 2.4.11 measures a focus indicator against the
 * adjacent colours of the component in its **unfocused resting** state, and the pressed fill exists
 * only while a pointer or key is held down — the one moment the user is certain which control they
 * are acting on. It is not a free pass: six curated profiles measure 2.39-2.76:1 against their own
 * pressed fill, recorded in the Q2 lane report, and the only fix that would clear it for every
 * palette is a two-tone ring, which is a component change across eleven call sites rather than a
 * token value. `surface.selected` IS included, because a selected row stays selected.
 */
const FOCUS_RING_BACKGROUNDS = [
    'background.canvas',
    'surface.base',
    'surface.inset',
    'surface.elevated',
    'surface.selected',
] as const;

const FOCUS_RING_MIN_RATIO = 3;

function focusRingFailures(colors: unknown, label: string): string[] {
    const canvas = readTokenPath(colors, 'background.canvas');
    const ring = readTokenPath(colors, 'border.focus');
    return FOCUS_RING_BACKGROUNDS.flatMap((background) => {
        const ratio = contrastRatio(ring, readTokenPath(colors, background), canvas);
        return ratio >= FOCUS_RING_MIN_RATIO
            ? []
            : [`${label}: border.focus (${ring}) on ${background} = ${ratio.toFixed(2)}:1 `
                + `(needs ${FOCUS_RING_MIN_RATIO}:1)`];
    });
}

describe('focus indicator contrast', () => {
    it('keeps the focus ring legible on every surface in both base themes', () => {
        expect([
            ...focusRingFailures(lightTheme.colors, 'light'),
            ...focusRingFailures(darkTheme.colors, 'dark'),
        ]).toEqual([]);
    });

    it('keeps the focus ring legible in every built-in theme profile', () => {
        const failures = BUILT_IN_THEME_PROFILES.flatMap((definition) => (
            (['light', 'dark'] as const).flatMap((mode) => {
                const theme = resolveThemeProfile({ mode, profile: definition.profile });
                return focusRingFailures(theme.colors, `${definition.presetId}/${mode}`);
            })
        ));

        expect(failures).toEqual([]);
    });

    it('does not reuse the border-weight token as the focus ring', () => {
        // `border.strong` keeps its real job (elevated and selected edges) and is deliberately NOT
        // legible enough to be a focus indicator. If a future change makes these equal, a focus
        // style pointed at either token would look correct while re-introducing the defect.
        expect(lightTheme.colors.border.focus).not.toBe(lightTheme.colors.border.strong);
        expect(darkTheme.colors.border.focus).not.toBe(darkTheme.colors.border.strong);
    });
});

describe('browser and local-services corridor contrast', () => {
    for (const [themeName, theme] of [['light', lightTheme], ['dark', darkTheme]] as const) {
        it(`keeps every corridor pairing at its WCAG floor in the ${themeName} theme`, () => {
            const canvas = readTokenPath(theme.colors, 'background.canvas');
            const failures = CORRIDOR_PAIRINGS.flatMap((pairing) => {
                const ratio = contrastRatio(
                    readTokenPath(theme.colors, pairing.foreground),
                    readTokenPath(theme.colors, pairing.background),
                    canvas,
                );
                return ratio >= pairing.minRatio
                    ? []
                    : [`${pairing.foreground} on ${pairing.background} = ${ratio.toFixed(2)}:1 `
                        + `(needs ${pairing.minRatio}:1, rendered by ${pairing.renderedBy})`];
            });

            expect(failures).toEqual([]);
        });
    }

    it('composites translucent tints over their backdrop before measuring', () => {
        // Guards the helper itself: without compositing, a 12%-alpha success tint
        // reads as saturated green and every ratio taken against it is wrong.
        const tint = contrastRatio(
            'rgba(52, 199, 89, 0.12)',
            '#ffffff',
            '#ffffff',
        );
        expect(tint).toBeLessThan(1.2);
        expect(contrastRatio('#767676', '#ffffff', '#ffffff')).toBeCloseTo(4.54, 1);
        expect(contrastRatio('#000000', '#ffffff', '#ffffff')).toBeCloseTo(21, 5);
    });
});

/**
 * Informational meta (D8) is read, so `text.tertiary` keeps the 4.5:1 text floor on the page, its
 * sheets, inset surfaces and the elevated chip fill, in the base themes and every built-in profile. In
 * the base themes it also holds on floating surfaces (menus, popovers: the machine popover's facts),
 * the segmented track (a tab's quiet count) and a selected row on the page (a session row's meta).
 */
const TERTIARY_BACKGROUNDS = ['background.canvas', 'surface.base', 'surface.inset', 'surface.elevated'] as const;
const BASE_THEME_TERTIARY_BACKGROUNDS = [...TERTIARY_BACKGROUNDS, 'edge.floatingFill', 'segmentedControl.trackBackground'] as const;

function tertiaryFailures(colors: unknown, label: string, backgrounds: ReadonlyArray<string> = TERTIARY_BACKGROUNDS): string[] {
    const canvas = readTokenPath(colors, 'background.canvas');
    const ink = readTokenPath(colors, 'text.tertiary');
    return backgrounds.flatMap((background) => {
        const ratio = contrastRatio(ink, readTokenPath(colors, background), canvas);
        return ratio >= 4.5 ? [] : [`${label}: text.tertiary (${ink}) on ${background} (${readTokenPath(colors, background)}) = ${ratio.toFixed(2)}:1`];
    });
}

/** The selection is a translucent ink tint laid over the page, so the meta on it is measured as painted there. */
function selectedRowTertiaryFailures(colors: unknown, label: string): string[] {
    const ink = readTokenPath(colors, 'text.tertiary');
    const row = compositeOver(parseColor(readTokenPath(colors, 'surface.selected')), parseColor(readTokenPath(colors, 'surface.base')));
    const ratio = contrastRatio(ink, `rgba(${row.red}, ${row.green}, ${row.blue}, 1)`, readTokenPath(colors, 'background.canvas'));
    return ratio >= 4.5 ? [] : [`${label}: text.tertiary (${ink}) on surface.selected over surface.base = ${ratio.toFixed(2)}:1`];
}

describe('tertiary meta contrast', () => {
    it('keeps text.tertiary readable on the page, its sheets, floating surfaces, the segmented track and a selected row', () => {
        expect((['light', 'dark'] as const).flatMap((name) => {
            const colors = (name === 'light' ? lightTheme : darkTheme).colors;
            return [...tertiaryFailures(colors, name, BASE_THEME_TERTIARY_BACKGROUNDS), ...selectedRowTertiaryFailures(colors, name)];
        })).toEqual([]);
    });

    // Built-in profiles author their own ink, and most of their floating and selection fills do not yet reach
    // the floor (measured in UISYS-PALETTE-CONTRAST-1206); they keep the page-and-sheets floor here.
    for (const definition of BUILT_IN_THEME_PROFILES) {
        it(`keeps text.tertiary readable on every surface in ${definition.presetId}`, () => {
            expect((['light', 'dark'] as const).flatMap((mode) =>
                tertiaryFailures(resolveThemeProfile({ mode, profile: definition.profile }).colors, `${definition.presetId}/${mode}`))).toEqual([]);
        });
    }
});

describe('default tinted status text contrast', () => {
    for (const [name, theme] of [['light', lightTheme], ['dark', darkTheme]] as const) {
        it(`keeps small status labels readable in ${name} without darkening their markers`, () => {
            const variants = ['success', 'warning', 'attention', 'danger', 'info', 'neutral'] as const;
            const failures = variants.flatMap((variant) => {
                const state = theme.colors.state;
                const colors = state[variant];
                const foreground = 'textForeground' in colors && typeof colors.textForeground === 'string'
                    ? colors.textForeground : colors.foreground;
                const background = readTokenPath(state, `${variant === 'attention' ? 'warning' : variant}.background`);
                return ['surface.base', 'surface.elevated', 'edge.cardFill', 'edge.floatingFill'].flatMap((surface) => {
                    const backdrop = readTokenPath(theme.colors, surface);
                    // Public Badge uses the shared 10% work tint rather than the core status fill.
                    const publicBackground = variant === 'neutral' ? theme.colors.surface.elevated : softenHappierWorkColor(colors.foreground, 0.1);
                    return [background, publicBackground ?? theme.colors.surface.elevated].flatMap((fill) => {
                        const ratio = contrastRatio(foreground, fill, backdrop);
                        return ratio >= 4.5 ? [] : [`${name}/${variant} on ${surface} (${fill}) = ${ratio.toFixed(2)}:1 (needs 4.5:1)`];
                    });
                });
            });
            expect(failures).toEqual([]);
        });
    }
});

/**
 * The pairings the Themes editor checks for the Default palette (`themeProfileTokens.ts` contrastPairs):
 * link and destructive copy are read on the page, its sheets, cards, popovers and control fills (4.5:1),
 * and each state marker ink (a dot, icon or border) is a non-text indicator (3:1, WCAG 1.4.11) on its
 * own tint over the page, a sheet and a control fill, and bare on a control fill (menus, chips).
 */
const READ_INK_TOKENS = ['text.link', 'text.destructive'] as const;
const READ_INK_BACKGROUNDS = ['background.canvas', 'surface.base', 'surface.elevated', 'edge.cardFill', 'edge.floatingFill'] as const;
const MARKER_BACKDROPS = ['background.canvas', 'surface.base', 'surface.elevated'] as const;
const STATE_MARKER_VARIANTS = ['success', 'warning', 'danger', 'info', 'neutral', 'active'] as const;

function defaultPaletteRoleFailures(colors: unknown, label: string): string[] {
    const canvas = readTokenPath(colors, 'background.canvas');
    const read = READ_INK_TOKENS.flatMap((token) => READ_INK_BACKGROUNDS.flatMap((background) => {
        const ratio = contrastRatio(readTokenPath(colors, token), readTokenPath(colors, background), canvas);
        return ratio >= 4.5 ? [] : [`${label}: ${token} on ${background} = ${ratio.toFixed(2)}:1 (needs 4.5:1)`];
    }));
    const markers = STATE_MARKER_VARIANTS.flatMap((variant) => {
        const ink = readTokenPath(colors, `state.${variant}.foreground`);
        const onTint = MARKER_BACKDROPS.flatMap((backdrop) => {
            const ratio = contrastRatio(ink, readTokenPath(colors, `state.${variant}.background`), readTokenPath(colors, backdrop));
            return ratio >= 3 ? [] : [`${label}: state.${variant}.foreground on its tint over ${backdrop} = ${ratio.toFixed(2)}:1 (needs 3:1)`];
        });
        const bare = contrastRatio(ink, readTokenPath(colors, 'surface.elevated'), canvas);
        return bare >= 3 ? onTint : [...onTint, `${label}: state.${variant}.foreground on surface.elevated = ${bare.toFixed(2)}:1 (needs 3:1)`];
    });
    return [...read, ...markers];
}

describe('default palette link, destructive and state marker contrast', () => {
    it('keeps link and destructive copy readable and every state marker visible on its tint in both base themes', () => {
        expect([
            ...defaultPaletteRoleFailures(lightTheme.colors, 'light'),
            ...defaultPaletteRoleFailures(darkTheme.colors, 'dark'),
        ]).toEqual([]);
    });
});

describe('default secondary text contrast on raised surfaces', () => {
    const themes = [
        ['light', lightTheme],
        ['dark', darkTheme],
        ['sunsetDark', resolveThemeProfile({
            mode: 'dark',
            profile: BUILT_IN_THEME_PROFILES.find((definition) => definition.presetId === 'sunsetDark')!.profile,
        })],
    ] as const;

    for (const [name, theme] of themes) {
        it(`keeps small subtitles readable on cards and dialogs in ${name}`, () => {
            // Item subtitles paint secondary ink on ItemGroup's card fill, including grant rows
            // inside a token dialog. Dialog headers and descriptions also use this ink on the
            // brighter floating fill. Testing the real derived fills catches palette changes
            // that pass against surface.base while failing in the mounted component.
            const failures = ['edge.cardFill', 'edge.floatingFill'].flatMap((background) => {
                const ratio = contrastRatio(
                    theme.colors.text.secondary,
                    readTokenPath(theme.colors, background),
                    theme.colors.background.canvas,
                );
                return ratio >= 4.5 ? [] : [`text.secondary on ${background} = ${ratio.toFixed(2)}:1 (needs 4.5:1)`];
            });
            expect(failures).toEqual([]);
        });
    }
});

// Owner decision 2026-12-03: on-state is primary ink; its thumb/centre is surface.base.
describe('control on-state ink and contrast', () => {
    const themes = [
        ['light', lightTheme], ['dark', darkTheme],
        ...BUILT_IN_THEME_PROFILES.flatMap(definition => (['light', 'dark'] as const).map(mode =>
            [`${definition.presetId}/${mode}`, resolveThemeProfile({ mode, profile: definition.profile })] as const)),
    ] as const;
    for (const [name, theme] of themes) {
        it(`keeps the on-state in primary ink and its inverse visible in ${name}`, () => {
            expect(theme.colors.switch.track.active).toBe(theme.colors.text.primary);
            expect(theme.colors.switch.thumb.active).toBe(theme.colors.surface.base);
            expect(theme.colors.radio.active).toBe(theme.colors.text.primary);
            expect(theme.colors.radio.dot).toBe(theme.colors.surface.base);
            expect(contrastRatio(theme.colors.switch.thumb.active, theme.colors.switch.track.active, theme.colors.surface.base)).toBeGreaterThanOrEqual(3);
        });
    }
});

/**
 * The "needs you" ink (Next: the header "2 need you" pill, the phone count capsule, the Next capsule's
 * dot and Go fill, their keycaps). The system warning orange it replaced measured ~2:1 on its own tint
 * in light mode. The pill paints the ink on its themed attention background, so each
 * pairing is measured against that composite, over every surface the pill stands on, in the base
 * themes and every built-in profile.
 */
const ATTENTION_SURFACES = ['surface.base', 'background.canvas'] as const;

function attentionInkFailures(colors: unknown, label: string): string[] {
    const canvas = readTokenPath(colors, 'background.canvas');
    const ink = readTokenPath(colors, 'state.attention.foreground');
    const failures: string[] = [];
    for (const surface of ATTENTION_SURFACES) {
        const backdrop = compositeOver(parseColor(readTokenPath(colors, 'state.attention.background')), parseColor(readTokenPath(colors, surface)));
        const pill = `rgba(${backdrop.red}, ${backdrop.green}, ${backdrop.blue}, 1)`;
        const ratio = contrastRatio(ink, pill, canvas);
        if (ratio < 4.5) failures.push(`${label}: attention ink on its tint over ${surface} = ${ratio.toFixed(2)}:1 (needs 4.5:1)`);
    }
    // Go knocks its label out of the fill in the surface colour, so it holds in every profile.
    const go = contrastRatio(readTokenPath(colors, 'surface.base'), ink, canvas);
    if (go < 4.5) failures.push(`${label}: Go label on the attention fill = ${go.toFixed(2)}:1 (needs 4.5:1)`);
    return failures;
}

describe('needs-you attention ink contrast', () => {
    it('keeps the attention ink AA on its own tint and under the Go label in both base themes', () => {
        expect([
            ...attentionInkFailures(lightTheme.colors, 'light'),
            ...attentionInkFailures(darkTheme.colors, 'dark'),
        ]).toEqual([]);
    });

    it('keeps the attention ink AA in every built-in theme profile', () => {
        const failures = BUILT_IN_THEME_PROFILES.flatMap((definition) => (
            (['light', 'dark'] as const).flatMap((mode) => attentionInkFailures(
                resolveThemeProfile({ mode, profile: definition.profile }).colors, `${definition.presetId}/${mode}`))
        ));
        expect(failures).toEqual([]);
    });
});

/**
 * An off switch is its track plus the thumb (DESIGN-8/9 N39): the track is what says "this is a
 * switch, and it is off". The light theme's off track stands apart from the cards a switch sits on;
 * the dark theme must not lose it to the card (it measured 1.05-1.10:1, a knob with no track). The
 * light theme is the reference rather than a WCAG floor, because neither theme's off track is meant
 * to carry state on its own (the thumb's side does).
 */
const SWITCH_SURFACES = ['surface.base', 'surface.elevated'] as const;

describe('switch off track', () => {
    it('stands apart from its surfaces in dark at least as much as in light', () => {
        const ratio = (colors: unknown, surface: string) => contrastRatio(
            readTokenPath(colors, 'switch.track.inactive'),
            readTokenPath(colors, surface),
            readTokenPath(colors, 'background.canvas'),
        );
        const failures = SWITCH_SURFACES.flatMap((surface) => {
            const light = ratio(lightTheme.colors, surface);
            const dark = ratio(darkTheme.colors, surface);
            return dark >= light ? [] : [`dark off track on ${surface} = ${dark.toFixed(2)}:1, light = ${light.toFixed(2)}:1`];
        });
        expect(failures).toEqual([]);
    });
});

/** Selected rings are ink on the row; their inverse centre is measured against the filled ring. */
const RADIO_DOT_BACKGROUNDS = ['background.canvas', 'surface.base', 'surface.inset', 'surface.elevated'] as const;

function radioDotFailures(colors: unknown, label: string): string[] {
    const canvas = readTokenPath(colors, 'background.canvas');
    const active = readTokenPath(colors, 'radio.active');
    const centreRatio = contrastRatio(readTokenPath(colors, 'radio.dot'), active, canvas);
    return [
        ...(centreRatio >= 3 ? [] : [`${label}: radio centre on active ring = ${centreRatio.toFixed(2)}:1`]),
        ...RADIO_DOT_BACKGROUNDS.flatMap(background => {
            const ratio = contrastRatio(active, readTokenPath(colors, background), canvas);
            return ratio >= 3 ? [] : [`${label}: radio.active on ${background} = ${ratio.toFixed(2)}:1`];
        }),
    ];
}

describe('selected radio contrast', () => {
    it('keeps the selected ring and its centre visible in both base themes and every built-in profile', () => {
        const failures = [
            ...radioDotFailures(lightTheme.colors, 'light'),
            ...radioDotFailures(darkTheme.colors, 'dark'),
            ...BUILT_IN_THEME_PROFILES.flatMap(definition => (['light', 'dark'] as const).flatMap(mode =>
                radioDotFailures(resolveThemeProfile({ mode, profile: definition.profile }).colors, `${definition.presetId}/${mode}`))),
        ];
        expect(failures).toEqual([]);
    });
});

/**
 * Hover is a lighter touch than selection (DESIGN.md → Materials: hover and selection are ink). A row
 * under a resting pointer must never read as more selected than the open row beside it, on the page
 * (`surface.selected` on `surface.base`) or on the navigation plane (the navigation-selected chip on the canvas: dark's
 * raised step, light's elevated surface).
 */
const FLAT_PLANE_CHIP_PROFILES = new Set(['githubLight/light']);

function hoverRankFailures(colors: Parameters<typeof resolveNavigationSelectedFill>[0], dark: boolean, label: string): string[] {
    const hover = readTokenPath(colors, 'surface.hover');
    const pairs = [
        { place: 'page', surface: readTokenPath(colors, 'surface.base'), selected: readTokenPath(colors, 'surface.selected') },
        { place: 'plane', surface: readTokenPath(colors, 'background.canvas'), selected: resolveNavigationSelectedFill(colors, dark) },
    ] as const;
    return pairs.flatMap(({ place, surface, selected }) => {
        const surfaceColor = parseColor(surface);
        const lift = (fill: string) => {
            const painted = compositeOver(parseColor(fill), surfaceColor);
            const a = relativeLuminance(painted);
            const b = relativeLuminance(surfaceColor);
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        };
        const hoverLift = lift(hover);
        const selectedLift = lift(selected);
        // A profile whose plane chip paints no lift at all (its elevated surface is its canvas) carries the
        // selection on the title's weight alone; hover cannot rank below nothing, so only its presence is checked.
        if (place === 'plane' && FLAT_PLANE_CHIP_PROFILES.has(label)) return hoverLift > 1 && selectedLift === 1 ? [] : [`${label} plane: no longer flat (${selectedLift.toFixed(3)}); drop it from FLAT_PLANE_CHIP_PROFILES`];
        return hoverLift > 1 && hoverLift < selectedLift
            ? []
            : [`${label} ${place}: hover ${hover} lifts ${hoverLift.toFixed(3)} vs selected ${selected} ${selectedLift.toFixed(3)}`];
    });
}

describe('hover ranks below selection', () => {
    it('keeps hover visible but quieter than the selected fill on the page and the plane, in both base themes and every built-in profile', () => {
        const failures = [
            ...hoverRankFailures(lightTheme.colors, false, 'light'),
            ...hoverRankFailures(darkTheme.colors, true, 'dark'),
            ...BUILT_IN_THEME_PROFILES.flatMap((definition) => (
                (['light', 'dark'] as const).flatMap((mode) => hoverRankFailures(
                    resolveThemeProfile({ mode, profile: definition.profile }).colors,
                    mode === 'dark',
                    `${definition.presetId}/${mode}`,
                ))
            )),
        ];

        expect(failures).toEqual([]);
    });
});
