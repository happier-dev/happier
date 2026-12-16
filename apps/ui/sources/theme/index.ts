import type { ThemeSurfaceStyleTable } from './css/types';
import { Platform } from 'react-native';
import Color from 'color';
import { PLANET_ATTENTION_HEX } from '@happier-dev/brand/planet';
import { HAPPIER_DEFAULT_SURFACE_COLORS } from '@happier-dev/plugin-ui/environment';
import {
    buildCardShadow,
    buildDarkShadowLevels,
    buildGlassBorderColor,
    buildGlassCastShadow,
    buildGlassInnerShadow,
    buildLightShadowLevels,
    buildJoinedPanelShade,
    buildPaneHeaderShade,
    buildSeamCastShadow,
    buildShadowPopoverArrowBoxShadow,
} from '../shadowElevation';
import { withRaisedEdgeColors } from './raisedEdge';
import { deriveHoverInk, deriveSelectionFocusInk, deriveTabInk } from './selectionInk';
import { deriveTraySurface, deriveWarmSurface } from './warmSurface';
import { DEFAULT_THEME_STYLE_SCALES } from './themeStyleScales';
import { createVerticalGradient } from './verticalGradient';
// Read before any app code runs too: the launch page (tools/launch/buildLaunchShellTheme.mjs).
import navigationCanvas from './navigationCanvas.json';

// The opt-in glass composer is a large surface, so its top inner-shadow reads a
// touch stronger than on the small floating chrome (tab bar / jump-to-bottom).
// Fade the composer's inner-shadow opacity slightly — COMPOSER ONLY; every other
// glass surface keeps the shared `glass.innerShadow` at full strength.
const COMPOSER_GLASS_INNER_SHADOW_OPACITY_SCALE = 0.7;

// Shared spacing, sizing constants (DRY - used by both themes). The radius scale, spacing, the
// radius of the five session parts, the transcript rhythm and the theme-held font families are the
// default step of each style scale (`themeStyleScales.ts`); an embed selects other steps at runtime.
const sharedSpacing = {
    ...DEFAULT_THEME_STYLE_SCALES,

    // Icon sizes (based on actual usage patterns)
    iconSize: {
        small: 12,  // Inline icons (checkmark, lock, status indicators)
        medium: 16, // Section headers, add buttons
        large: 20,  // Action buttons (delete, duplicate, edit) - most common
        xlarge: 24, // Main section icons (desktop, folder)
    },
} as const;

// `effect.surfaceHighlight` (the edge ink) and `edge.*` (each border role's raised colour) are derived
// from these colours by `withRaisedEdgeColors` below; see `raisedEdge.ts`.
const lightThemeBase = {
    dark: false,
    colors: {

        //
        // Main colors
        //

        text: {
            primary: HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground,
            secondary: HAPPIER_DEFAULT_SURFACE_COLORS.light.secondary,
            // Informational meta (kickers, facts lines, counts) is read: at least 4.5:1 on the page, its sheets
            // and the elevated chip fill (#EEEEED). The ladder is primary > secondary > tertiary > placeholder,
            // each its own step; tertiary and placeholder sit on the AA floor of the fills they are read on.
            tertiary: '#676767',
            link: HAPPIER_DEFAULT_SURFACE_COLORS.light.link,
            // Destructive copy is read on the page, its sheets and control fills: the system red's hue, deepened to 4.5:1 there.
            destructive: '#D70C00',
            // Placeholder ink is read: the lowest text step, still at least 4.5:1 on fields (#FFFFFF) and sheets (WCAG AA).
            placeholder: '#6C6C6C',
            disabled: '#A1A1A1',
        },
        accent: {
            blue: '#007AFF',
            green: '#34C759',
            orange: '#FF9500',
            yellow: '#FFCC00',
            red: '#FF3B30',
            indigo: Platform.select({ ios: '#5856D6', default: '#5C6BC0' }),
            purple: Platform.select({ ios: '#AF52DE', default: '#9C27B0' }),
        },
        state: {
            // Each marker ink (dot, icon, border) holds 3:1 on its own tint over the page, its sheets and control fills;
            // asserted in `themeContrast.test.ts`.
            success: {
                foreground: '#279443',
                // Lab status hues, deepened for small text on their tints; markers retain their ink.
                textForeground: '#177331',
                background: 'rgba(52, 199, 89, 0.12)',
                border: '#34C759',
            },
            // State tints are translucent in every theme, like success and info: on white they paint the
            // lab's #FFF8F0 / #FFF0F0, and a glass plane keeps their hue instead of repainting an opaque
            // fill as its neutral inner coat (a warning badge turned grey on the glass composer).
            warning: {
                foreground: '#C27100',
                textForeground: '#915600',
                background: 'rgba(255, 149, 0, 0.06)',
                border: '#FF9500',
            },
            // "Needs you" (Next): the ink of the count pill, the phone capsule and the Next capsule's dot and
            // Go fill. A deep amber, not the system warning orange, so its label stays AA on its own 12% tint
            // (the warning orange measured ~2:1 there). Contrast is asserted in `themeContrast.test.ts`.
            attention: {
                foreground: PLANET_ATTENTION_HEX.light,
                textForeground: PLANET_ATTENTION_HEX.light,
                background: Color(PLANET_ATTENTION_HEX.light).alpha(0.12).rgb().string(),
            },
            danger: {
                foreground: '#FF190C',
                textForeground: '#BB2424',
                background: 'rgba(255, 59, 48, 0.075)',
                // The faint failure tint a cause block stands on (lab machine-pick-1204 o-fail: 7% of the danger ink).
                tint: 'rgba(255, 59, 48, 0.075)',
                border: '#FF3B30',
            },
            info: {
                foreground: Platform.select({ ios: '#5856D6', default: '#5C6BC0' }),
                textForeground: '#4E5BA5',
                background: 'rgba(0, 122, 255, 0.10)',
                border: '#007AFF',
            },
            neutral: {
                foreground: '#878787',
                textForeground: '#6B6B6B',
                background: '#F2F2F7',
                border: '#D1D1D6',
            },
            active: {
                foreground: '#007AFF',
                textForeground: '#0060C9',
                background: 'rgba(0, 122, 255, 0.10)',
                border: 'rgba(0, 122, 255, 0.40)',
            },
        },
        background: {
            canvas: navigationCanvas.light,
        },
        surface: {
            base: HAPPIER_DEFAULT_SURFACE_COLORS.light.background,
            inset: '#F5F5F4',
            elevated: HAPPIER_DEFAULT_SURFACE_COLORS.light.elevated,
            ripple: 'rgba(0, 0, 0, 0.08)',
            // Loading-placeholder ink: the theme's own text ink, quiet but plainly there on every surface
            // (re-derived from a profile's text ink in `deriveThemeColors` unless the profile sets it).
            skeleton: 'rgba(30, 30, 30, 0.16)',
            pressed: '#F5F5F4',
            // Selection is ink (DESIGN.md → "Borders, dividers and selection are ink"), never a grey.
            selected: 'rgba(0, 0, 0, 0.055)',
            // The open tab: the focused pane's, and a half step for a pane that is not focused (`selectionInk.ts`).
            selectedFocused: deriveSelectionFocusInk(HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground, false).focused,
            selectedUnfocused: deriveSelectionFocusInk(HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground, false).unfocused,
            // Hover: ink, a lighter touch than every selection beside it (`selectionInk.ts`).
            hover: deriveHoverInk(HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground, false),
            // The title strip's open and hovered tab (`selectionInk.ts`): white over the bar on light, ink on dark.
            tabOpen: deriveTabInk(HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground, HAPPIER_DEFAULT_SURFACE_COLORS.light.background, false).open,
            tabHover: deriveTabInk(HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground, HAPPIER_DEFAULT_SURFACE_COLORS.light.background, false).hover,
            pressedOverlay: '#F5F5F4',
            // Barely-there grouped-section tint. Baked as an opacity overlay (not a
            // solid inset) so it reads a hair off the base surface; a runtime opacity
            // transform would be a silent no-op once web var-ifies the token.
            sectionTint: 'rgba(0,0,0,0.012)',
            // The warm stone (`warmSurface.ts`): the attention tray and the worked example sit on it.
            warm: deriveWarmSurface('#FF9500', HAPPIER_DEFAULT_SURFACE_COLORS.light.elevated, false),
            // The composer's attention tray (`warmSurface.ts`): a neutral ink step off the glass composer fill.
            tray: deriveTraySurface('#ffffff', HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground),
        },
        // Borders are ink in three weights — border 8%, divider (`subtle`) 6%, selection 5.5% — so they sit
        // right on every surface, tint and theme profile (lab `ui-refine` R1). `strong` is a control's border.
        border: {
            default: HAPPIER_DEFAULT_SURFACE_COLORS.light.border,
            surface: 'rgba(0, 0, 0, 0.08)',
            strong: 'rgba(0, 0, 0, 0.1)',
            // The keyboard focus ring, and the ONE token any focus-visible treatment may use.
            // It is a semantic role, not a border weight: WCAG 1.4.11 requires a focus indicator to
            // reach 3:1 against every surface it can land on, and no *border* token in this theme
            // does — `border.strong` measures 1.26–1.45:1, so the ring it used to paint was very
            // close to unseeable in both themes and worse under several shipped theme profiles.
            // Tracks `state.active.foreground` (see `profiles/deriveThemeColors.ts`), which is
            // already the app's "this control is active" colour and measures 3.68–9.71:1 across
            // every surface in both themes. Do not point a focus style back at `border.strong`;
            // that token keeps its real job of drawing higher-emphasis edges.
            focus: '#007AFF',
            modal: 'rgba(0, 0, 0, 0.08)',
            // Half the weight of `default`, for seams and for controls whose border should imply an
            // edge without competing with the content inside it. Introduced for the sidebar/content
            // seam and shared by the quiet toolbar buttons rather than re-typed as a literal.
            subtle: 'rgba(0, 0, 0, 0.06)',
            // The one list-row rule between rows of two or more lines (DESIGN "One list-row rule"): the divider ink.
            divider: 'rgba(0, 0, 0, 0.06)',
            // About half the weight of `subtle`: the content-width separator between groups of one
            // section's rows (a pause inside the section), so it never competes with the section's
            // own full-width hairline (`subtle`) above it.
            faint: 'rgba(0, 0, 0, 0.034)',
        },
        chrome: {
            header: {
                background: '#ffffff',
                foreground: '#18171C',
            },
        },
        overlay: {
            scrimSoft: 'rgba(0, 0, 0, 0.18)',
            scrim: 'rgba(0, 0, 0, 0.45)',
            scrimStrong: 'rgba(255, 255, 255, 0.68)',
            scrimWizard: 'rgba(255, 255, 255, 0.52)',
            // The Media stage's immersive backdrop: near-black in every theme, so a picture reads as on a
            // darkened screen whatever the page colour (lab files MS1i).
            stageImmersive: '#0C0B0B',
            // The desktop notch's material: the hardware camera notch's own black in every theme, so a
            // docked or floating island reads as one object with the camera cut-out (notch lab M-A).
            notch: '#000000',
            // Always-white paper: PDF pages and the Light media background, the same in every theme.
            mediaPaper: '#FFFFFF',
            foreground: '#FFFFFF',
            secondaryForeground: 'rgba(255, 255, 255, 0.9)',
        },
        desktopPetOverlay: {
            bubble: {
                background: '#FFFFFF',
                backgroundPressed: '#F8F8F8',
                text: '#1C1C1E',
                textSecondary: '#5F6368',
                controlBackground: 'rgba(255, 255, 255, 0.96)',
                controlBackgroundPressed: '#F2F2F7',
            },
        },
        // The one supporter colour (plans program, Decided 10): Supporter pins, the avatar ring and
        // the plan chip glyph. Glyphs and marks only; text beside it uses `text.*` for contrast.
        supporter: {
            accent: HAPPIER_DEFAULT_SURFACE_COLORS.light.supporter,
            // The gold chip (plan chip, "Kept a year"): a 14% wash of the lab's gold with ink that
            // clears AA on it.
            tint: 'rgba(212, 162, 58, 0.14)',
            onTint: '#855A0B',
        },
        /** Legacy tint helper (`Color(theme.colors.shadow.color)...`); prefer `shadowLevels` for cast shadows. */
        shadow: {
            color: '#000000',
            opacity: 0.1,
        },
        shadowLevels: buildLightShadowLevels(),
        // An in-flow card's grounding (W3 on light), apart from the control ladder's level 1.
        shadowCard: buildCardShadow(false),
        shadowPopoverArrowBoxShadow: buildShadowPopoverArrowBoxShadow(false),
        shadowSeamCastBoxShadow: buildSeamCastShadow(false),
        shadowPaneHeaderShade: buildPaneHeaderShade(false),
        shadowJoinedPanelShade: buildJoinedPanelShade(false),
        glass: {
            border: buildGlassBorderColor(false),
            innerShadow: buildGlassInnerShadow(false),
            // Composer-only: a hair fainter than the shared `innerShadow`.
            composerInnerShadow: buildGlassInnerShadow(false, COMPOSER_GLASS_INNER_SHADOW_OPACITY_SCALE),
            castShadow: buildGlassCastShadow(false),
            // Glass composer fill: white on light (unchanged from `surface.base`).
            composerSurface: '#ffffff',
            // Near-white solid fallback for glass panels (e.g. the session-list
            // selection action bar) when blur is unavailable/off — lighter than
            // `surface.elevated` (#EEEEED), close to white so it reads as glass.
            panelSurface: '#FBFBFA',
            // Translucent tint behind the web `backdrop-filter` blur (GlassSurface webBlur
            // tier) — kept fairly transparent so the blurred content actually shows through
            // as frosted glass (too opaque reads as a flat panel over the light list).
            webBlurTint: 'rgba(255, 255, 255, 0.5)',
        },

        //
        // System components
        //

        switch: {
            track: {
                active: HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground,
                inactive: '#dddddc',
            },
            thumb: {
                active: HAPPIER_DEFAULT_SURFACE_COLORS.light.background,
                off: HAPPIER_DEFAULT_SURFACE_COLORS.light.background,
                inactive: '#767676',
            },
        },
        fab: {
            background: '#000000',
            backgroundPressed: '#1a1a1a',
            gradient: createVerticalGradient(['#000000', '#171717']),
            icon: '#FFFFFF',
        },
        segmentedControl: {
            // One step darker than the plane it sits on (white page, #F8F8F7 sidebar): a recess under the raised thumb.
            trackBackground: '#F0F0EF',
            trackGradient: undefined,
            // The thumb is the raised-control fill (`edge.fill`); `withRaisedEdgeColors` writes it, so this is
            // only the pre-derivation placeholder.
            activeBackground: '#ffffff',
            activeGradient: createVerticalGradient(['#FFFFFF', '#FFFFFF']),
        },
        radio: {
            active: HAPPIER_DEFAULT_SURFACE_COLORS.light.foreground,
            inactive: '#C0C0C0',
            dot: HAPPIER_DEFAULT_SURFACE_COLORS.light.background,
        },
        button: {
            primary: {
                background: '#000000',
                gradient: createVerticalGradient(['#000000', '#020202']),
                tint: '#FFFFFF',
                // A primary that cannot act yet: a muted ink slab, never the dimmed black fill.
                disabled: '#E8E8E8',
            },
            secondary: {
                background: 'transparent',
                tint: '#666666',
            }
        },
        feed: {
            card: {
                background: '#F5F5F4',
            }
        },
        input: {
            background: '#FFFFFF',
            text: '#1E1E1E',
            // Placeholder ink is read: the lowest text step, still at least 4.5:1 on fields (#FFFFFF) and sheets (WCAG AA).
            placeholder: '#6C6C6C',
        },
        composer: {
            chipTint: '#767676',
        },
        //
        // App components
        //

        status: {
            connected: '#34C759',
            connecting: '#007AFF',
            actionRequired: '#FF9500',
            disconnected: '#999999',
            error: '#FF3B30',
            default: '#8E8E93',
        },

        // Permission mode colors
        permission: {
            default: '#8E8E93',
            acceptEdits: '#007AFF',
            bypass: '#FF9500',
            plan: '#34C759',
            readOnly: '#8B8B8B',
            safeYolo: '#FF6B35',
            yolo: '#DC143C',
        },

        // Permission button colors
        permissionButton: {
            allow: {
                background: '#34C759',
                text: '#34C759',
            },
            deny: {
                background: '#FF3B30',
                text: '#FF3B30',
            },
            allowAll: {
                background: '#007AFF',
                text: '#007AFF',
            },
            inactive: {
                background: '#E5E5EA',
                border: '#D1D1D6',
                text: '#8E8E93',
            },
            selected: {
                background: '#F2F2F7',
                border: '#D1D1D6',
                text: '#3C3C43',
            },
        },


        // Diff view
        diff: {
            outline: '#E0E0E0',
            success: '#28A745',
            error: '#DC3545',
            added: {
                background: '#E6FFED',
                border: '#34D058',
                foreground: '#24292E',
            },
            removed: {
                background: '#FFEEF0',
                border: '#D73A49',
                foreground: '#24292E',
            },
            context: {
                background: '#F8F8F8',
                foreground: '#586069',
            },
            lineNumber: {
                background: '#F8F8F8',
                foreground: '#959DA5',
            },
            hunk: {
                background: '#F1F8FF',
                foreground: '#005CC5',
            },
            leadingSpaceDot: '#E8E8E8',
            // An ink-alpha wash like dark's, so a word mark reads the same weight as its removed sibling on
            // a plain row (Replace) and deepens over the added row tint (diffs); lab `--dl-addw`.
            inlineAdded: {
                background: 'rgba(52, 199, 89, 0.28)',
                foreground: '#0A3F0A',
            },
            inlineRemoved: {
                background: '#FFCECB',
                foreground: '#5A0A05',
            },
        },

        // Find (⌘F): every match tinted, the current one solid with dark ink. One pair for chat,
        // terminal, diff, file and Search snippets (Find lab, `.happier/design-lab/find/`).
        find: {
            matchAll: 'rgba(255, 204, 0, 0.30)',
            matchCurrent: '#FFCC00',
            matchCurrentForeground: '#1D1A12',
            // The overview ruler's marks on the scroll track: a deeper yellow that reads on white.
            overviewMark: '#D9A400',
        },

        // Message View colors
        message: {
            user: {
                // Half an ink step over the page, still warm: the fill alone marks a prompt (no hairline or rim).
                background: '#F3F1EC',
                foreground: '#222222',
            },
            agent: {
                foreground: '#222222',
            },
            event: {
                foreground: '#666666',
            },
        },

        // Code/Syntax colors
        syntax: {
            keyword: '#1d4ed8',
            string: '#04825B',
            comment: '#6b7280',
            number: '#077C99',
            function: '#9333ea',
            bracket1: '#E60000',
            bracket2: '#247F79',
            bracket3: '#247C91',
            bracket4: '#996906',
            bracket5: '#5f27cd',
            default: '#374151',
        },

        // Git status colors
        versionControl: {
            added: {
                foreground: '#22c55e',
                background: 'rgba(34, 197, 94, 0.12)',
            },
            removed: {
                foreground: '#ef4444',
                background: 'rgba(239, 68, 68, 0.12)',
            },
        },

    },

    ...sharedSpacing,
};

export const lightTheme = withRaisedEdgeColors(lightThemeBase);

const darkThemeBase = {
    dark: true,
    colors: {

        //
        // Main colors
        //

        text: {
            primary: HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground,
            secondary: HAPPIER_DEFAULT_SURFACE_COLORS.dark.secondary,
            // Informational meta is read: at least 4.5:1 on the canvas, the page, its cards, floating surfaces
            // (menus, popovers), the segmented track and a selected row.
            tertiary: '#9E9E9E',
            link: HAPPIER_DEFAULT_SURFACE_COLORS.dark.link,
            destructive: '#F37977',
            // Placeholder ink is read: the lowest text step, still at least 4.5:1 on fields and sheets (WCAG AA).
            placeholder: '#979797',
            disabled: '#6A6A6A',
        },
        accent: {
            blue: '#9EB9FF',
            green: '#66DC7E',
            // Seven distinct hues on dark surfaces (each >= 5.6:1 on surface.elevated): orange/yellow and
            // blue/indigo/purple used to collapse into near-twins, which broke the session colour presets.
            orange: '#F2955A',
            yellow: '#F1D163',
            red: '#EE6E6C',
            indigo: '#8F8CFF',
            purple: '#D99EFF',
        },
        state: {
            success: {
                foreground: '#66DC7E',
                textForeground: '#66DC7E',
                background: 'rgba(102, 220, 126, 0.15)',
                border: '#66DC7E',
            },
            warning: {
                foreground: '#E0B65A',
                textForeground: '#E0B65A',
                background: 'rgba(224, 182, 90, 0.15)',
                border: '#E0B65A',
            },
            // "Needs you" (Next): dark mode's warning amber already clears AA on its own tint. Brand owns the
            // value so the status cell and scene beacons paint the same amber.
            attention: {
                foreground: PLANET_ATTENTION_HEX.dark,
                textForeground: PLANET_ATTENTION_HEX.dark,
                background: Color(PLANET_ATTENTION_HEX.dark).alpha(0.12).rgb().string(),
            },
            danger: {
                foreground: '#EE6E6C',
                textForeground: '#F58B89',
                background: 'rgba(238, 110, 108, 0.15)',
                tint: Color('#EE6E6C').alpha(0.07).rgb().string(),
                border: '#EE6E6C',
            },
            info: {
                foreground: '#9EB9FF',
                textForeground: '#9EB9FF',
                background: 'rgba(158, 185, 255, 0.14)',
                border: '#9EB9FF',
            },
            neutral: {
                foreground: '#9A9A9A',
                textForeground: '#A6A6A6',
                background: '#363635',
                border: '#3A3A3A',
            },
            active: {
                foreground: '#9EB9FF',
                textForeground: '#9EB9FF',
                background: 'rgba(158, 185, 255, 0.12)',
                border: 'rgba(158, 185, 255, 0.50)',
            },
        },
        // Dark is layered, not inverted: the navigation plane (canvas) < the page (base) < cards < the composer < floating
        // surfaces, so the page stands above the plane as it does on light (owner 2026-12-12), each a small step of light up (cards and floating fills derive in `raisedEdge.ts`).
        background: {
            canvas: navigationCanvas.dark,
        },
        surface: {
            base: HAPPIER_DEFAULT_SURFACE_COLORS.dark.background,
            inset: '#1A1A19',
            elevated: HAPPIER_DEFAULT_SURFACE_COLORS.dark.elevated,
            ripple: 'rgba(255, 255, 255, 0.055)',
            skeleton: 'rgba(236, 236, 236, 0.16)',
            pressed: '#3A3A39',
            selected: 'rgba(255, 255, 255, 0.065)',
            selectedFocused: deriveSelectionFocusInk(HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground, true).focused,
            selectedUnfocused: deriveSelectionFocusInk(HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground, true).unfocused,
            hover: deriveHoverInk(HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground, true),
            tabOpen: deriveTabInk(HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground, HAPPIER_DEFAULT_SURFACE_COLORS.dark.background, true).open,
            tabHover: deriveTabInk(HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground, HAPPIER_DEFAULT_SURFACE_COLORS.dark.background, true).hover,
            pressedOverlay: 'rgba(255,255,255,0.036)',
            sectionTint: 'rgba(255,255,255,0.014)',
            warm: deriveWarmSurface('#E0B65A', HAPPIER_DEFAULT_SURFACE_COLORS.dark.elevated, true),
            tray: deriveTraySurface(HAPPIER_DEFAULT_SURFACE_COLORS.dark.elevated, HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground),
        },
        border: {
            default: HAPPIER_DEFAULT_SURFACE_COLORS.dark.border,
            surface: 'rgba(255,255,255,0.080)',
            strong: 'rgba(255,255,255,0.100)',
            // See the light theme's note. Tracks dark `state.active.foreground`.
            focus: '#9EB9FF',
            modal: 'rgba(255,255,255,0.080)',
            subtle: 'rgba(255,255,255,0.040)',
            // The list-row rule, visible on the dark page (owner 2026-11-15: 6% inverted all but vanished) yet never
            // heavier than the borders beside it, as in light (divider 6% < border 8%); owner 2026-12-01.
            divider: 'rgba(255,255,255,0.070)',
            faint: 'rgba(255,255,255,0.024)',
        },
        chrome: {
            header: {
                background: '#171716',
                foreground: '#ECECEC',
            },
        },
        overlay: {
            scrimSoft: 'rgba(14,14,13,0.54)',
            scrim: 'rgba(14,14,13,0.72)',
            scrimStrong: 'rgba(14,14,13,0.86)',
            scrimWizard: 'rgba(14,14,13,0.78)',
            stageImmersive: '#0C0B0B',
            notch: '#000000',
            // Always-white paper: PDF pages and the Light media background, the same in every theme.
            mediaPaper: '#FFFFFF',
            foreground: '#ECECEC',
            secondaryForeground: '#9A9A9A',
        },
        desktopPetOverlay: {
            bubble: {
                background: '#2B2B2A',
                backgroundPressed: '#343433',
                text: '#ECECEC',
                textSecondary: '#9A9A9A',
                controlBackground: 'rgba(43, 43, 42, 0.96)',
                controlBackgroundPressed: '#2F2F2E',
            },
        },
        // The one supporter colour (plans program, Decided 10): Supporter pins, the avatar ring and
        // the plan chip glyph. Glyphs and marks only; text beside it uses `text.*` for contrast.
        supporter: {
            accent: HAPPIER_DEFAULT_SURFACE_COLORS.dark.supporter,
            tint: 'rgba(212, 162, 58, 0.14)',
            onTint: '#E6BE6A',
        },
        shadow: {
            color: '#000000',
            opacity: 0.1,
        },
        shadowLevels: buildDarkShadowLevels(),
        shadowCard: buildCardShadow(true),
        shadowPopoverArrowBoxShadow: buildShadowPopoverArrowBoxShadow(true),
        shadowSeamCastBoxShadow: buildSeamCastShadow(true),
        shadowPaneHeaderShade: buildPaneHeaderShade(true),
        shadowJoinedPanelShade: buildJoinedPanelShade(true),
        glass: {
            border: buildGlassBorderColor(true),
            innerShadow: buildGlassInnerShadow(true),
            // Composer-only: a hair fainter than the shared `innerShadow`.
            composerInnerShadow: buildGlassInnerShadow(true, COMPOSER_GLASS_INNER_SHADOW_OPACITY_SCALE),
            castShadow: buildGlassCastShadow(true),
            // Glass composer fill: a lifted/elevated tone on dark so the dark glass
            // composer reads as raised glass (vs the flat `surface.base` = #212120), one step above the cards.
            composerSurface: '#2D2D2C',
            // Solid grey-ish fill for opt-in glass panels — the same lifted/elevated
            // tone as the dark glass composer (already glass-ish vs the flat base).
            panelSurface: HAPPIER_DEFAULT_SURFACE_COLORS.dark.elevated,
            // Translucent tint behind the web `backdrop-filter` blur — a frosted dark
            // (≈ `surface.base` #212120), kept transparent enough to read as glass.
            webBlurTint: 'rgba(33, 33, 32, 0.5)',
        },

        //
        // System components
        //

        switch: {
            track: {
                active: HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground,
                // Off track a step above the cards it sits on, so an off switch keeps its track in dark
                // as it does in light (DESIGN-9 N39); #252121 vanished into surface.base/elevated.
                inactive: '#4A4A49',
            },
            thumb: {
                active: HAPPIER_DEFAULT_SURFACE_COLORS.dark.background,
                off: HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground,
                inactive: '#727272',
            },
        },
        fab: {
            background: '#30302F',
            backgroundPressed: '#363635',
            gradient: createVerticalGradient(['#30302F', '#313130']),
            icon: '#ECECEC',
        },
        segmentedControl: {
            // The track is a recess in the page and its cards, and a quiet step above the darker navigation plane; the chosen segment is the raised-control fill, written by `withRaisedEdgeColors` (this is the placeholder).
            trackBackground: '#1A1A19',
            trackGradient: undefined,
            activeBackground: '#30302F',
            activeGradient: createVerticalGradient(['#30302F', '#30302F']),
        },
        radio: {
            active: HAPPIER_DEFAULT_SURFACE_COLORS.dark.foreground,
            inactive: '#727272',
            dot: HAPPIER_DEFAULT_SURFACE_COLORS.dark.background,
        },
        button: {
            // Inverted primary: a light fill with dark text, mirroring the light theme's
            // black-on-white, so the primary action never reads as disabled on dark surfaces.
            primary: {
                background: '#ECECEC',
                gradient: createVerticalGradient(['#ECECEC', '#F2F2F2']),
                tint: '#151515',
                // A primary that cannot act yet: the ink at 9% over the page (lab `widget-add` `.wa-add.off`),
                // a neutral muted slab rather than a warm one. Light's #E8E8E8 is the same recipe on white.
                disabled: '#3C3C3B',
            },
            secondary: {
                background: 'transparent',
                tint: '#ECECEC',
            }
        },
        input: {
            background: '#1A1A19',
            text: '#ECECEC',
            // Placeholder ink is read: the lowest text step, still at least 4.5:1 on fields and sheets (WCAG AA).
            placeholder: '#979797',
        },
        composer: {
            chipTint: '#A1A1A1',
        },
        feed: {
            card: {
                background: HAPPIER_DEFAULT_SURFACE_COLORS.dark.elevated,
            }
        },
        //
        // App components
        //

        status: { // App Connection Status
            connected: '#66DC7E',
            connecting: '#9EB9FF',
            actionRequired: '#E0B65A',
            disconnected: '#9A9A9A',
            error: '#EE6E6C',
            default: '#9A9A9A',
        },

        // Permission mode colors
        permission: {
            default: '#9A9A9A',
            acceptEdits: '#66DC7E',
            bypass: '#E0B65A',
            plan: '#C0A7FF',
            readOnly: '#9EB9FF',
            safeYolo: '#F1C96A',
            yolo: '#EE6E6C',
        },

        // Permission button colors
        permissionButton: {
            allow: {
                background: '#66DC7E',
                text: '#66DC7E',
            },
            deny: {
                background: '#EE6E6C',
                text: '#EE6E6C',
            },
            allowAll: {
                background: '#9EB9FF',
                text: '#9EB9FF',
            },
            inactive: {
                background: '#161615',
                border: 'rgba(255,255,255,0.050)',
                text: '#9A9A9A',
            },
            selected: {
                background: '#363635',
                border: 'rgba(255,255,255,0.090)',
                text: '#ECECEC',
            },
        },


        // Diff view
        diff: {
            outline: '#333333',
            success: '#66DC7E',
            error: '#EE6E6C',
            added: {
                background: 'rgba(102, 220, 126, 0.12)',
                border: '#66DC7E',
                foreground: '#E7F4EA',
            },
            removed: {
                background: 'rgba(238, 110, 108, 0.12)',
                border: '#EE6E6C',
                foreground: '#F4DEDE',
            },
            context: {
                background: '#1A1A19',
                foreground: '#9A9A9A',
            },
            lineNumber: {
                background: '#1A1A19',
                foreground: '#727272',
            },
            hunk: {
                background: 'rgba(158, 185, 255, 0.10)',
                foreground: '#9EB9FF',
            },
            leadingSpaceDot: '#333333',
            inlineAdded: {
                background: 'rgba(102, 220, 126, 0.16)',
                foreground: '#E7F4EA',
            },
            inlineRemoved: {
                background: 'rgba(238, 110, 108, 0.16)',
                foreground: '#F4DEDE',
            },
        },

        // Find (⌘F): a warmer amber for dark, the same dark ink on the solid current match.
        find: {
            matchAll: 'rgba(241, 201, 106, 0.22)',
            matchCurrent: '#F1C96A',
            matchCurrentForeground: '#1D1A12',
            overviewMark: '#F1C96A',
        },

        // Message View colors
        message: {
            user: {
                background: '#353534',
                foreground: '#ECECEC',
            },
            agent: {
                foreground: '#ECECEC',
            },
            event: {
                foreground: '#9A9A9A',
            },
        },

        // Code/Syntax colors (brighter for dark mode)
        syntax: {
            keyword: '#9EB9FF',
            string: '#66DC7E',
            comment: '#838383',
            number: '#E0B65A',
            function: '#C0A7FF',
            bracket1: '#FFD700',
            bracket2: '#C0A7FF',
            bracket3: '#9EB9FF',
            bracket4: '#FF8C00',
            bracket5: '#66DC7E',
            default: '#ECECEC',
        },

        // Git status colors
        versionControl: {
            added: {
                foreground: '#66DC7E',
                background: 'rgba(102, 220, 126, 0.15)',
            },
            removed: {
                foreground: '#EE6E6C',
                background: 'rgba(238, 110, 108, 0.15)',
            },
        },

    },

    ...sharedSpacing,
} satisfies typeof lightThemeBase;

export const darkTheme = withRaisedEdgeColors(darkThemeBase);

export type Theme = typeof lightTheme & Readonly<{ surfaces?: ThemeSurfaceStyleTable }>;
