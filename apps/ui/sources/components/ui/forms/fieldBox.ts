import { HAPPIER_FIELD_BOX_METRICS, HAPPIER_FIELD_BOX_SHAPE, type HappierRaisedEdge } from '@happier-dev/plugin-ui/presentation';

import { resolveThemeControlEdge } from '@/components/ui/surfaces/themeRaisedEdge';
import type { ShadowLevels } from '@/shadowElevation';
import { compositeRaisedEdgeColor, type RaisedEdgeColors } from '@/theme/raisedEdge';

/**
 * The bordered field box of configuration pages: a page select's trigger and a page text field share
 * this one shape, so a row of fields reads as one set whatever the control. The shape is owned by
 * shared presentation (a plugin page-row select draws the same box); this adapter maps the colours.
 */
export const FIELD_BOX_METRICS = HAPPIER_FIELD_BOX_METRICS;

type FieldBoxTheme = Readonly<{
    dark: boolean;
    colors: Readonly<{
        edge: RaisedEdgeColors;
        shadowLevels: ShadowLevels;
        text: Readonly<{ primary: string }>;
        input: Readonly<{ placeholder: string; background: string }>;
        border: Readonly<{ strong: string; focus: string }>;
        state: Readonly<{ danger: Readonly<{ foreground: string }> }>;
    }>;
}>;

/** `focused`: a select trigger whose own box carries the keyboard focus ring (the box sits flat inside it). */
export type FieldBoxState = 'idle' | 'invalid' | 'focused';

export type FieldBoxColors = Readonly<{
    borderColor: string;
    backgroundColor: string;
    valueColor: string;
    placeholderColor: string;
    edge: HappierRaisedEdge | null;
    /** The shared focus ring's colour while a select trigger's box carries it. */
    focusRing: string | null;
}>;

/**
 * The field box colours. A text field has no focused colour: its caret is its focus cue (DESIGN.md →
 * focus); a select trigger whose box carries the ring passes `focused`. The box
 * stands on its raised edge; an invalid box sits flat so its danger border speaks alone.
 */
export function resolveFieldBoxColors(
    theme: FieldBoxTheme,
    state: FieldBoxState = 'idle',
    presentation: 'field' | 'document' | 'inline' | 'headline' = 'field',
): FieldBoxColors {
    if (presentation === 'document') {
        // Prose edited in place: the input fill as a soft card, no border or raised edge until it is invalid.
        return {
            borderColor: state === 'invalid' ? theme.colors.state.danger.foreground : 'transparent',
            backgroundColor: theme.colors.input.background,
            valueColor: theme.colors.text.primary,
            placeholderColor: theme.colors.input.placeholder,
            edge: null,
            focusRing: null,
        } as const;
    }
    return {
        borderColor: state === 'invalid' ? theme.colors.state.danger.foreground : theme.colors.border.strong,
        // Inside a sentence the box is outlined like the choices beside it: no fill or raised edge of its own.
        backgroundColor: presentation === 'inline' ? 'transparent' : theme.colors.edge.fill,
        valueColor: theme.colors.text.primary,
        placeholderColor: theme.colors.input.placeholder,
        edge: presentation === 'inline' ? null
            : resolveThemeControlEdge(theme, 'strong', { invalid: state === 'invalid', focused: state === 'focused' }),
        focusRing: state === 'focused' ? theme.colors.border.focus : null,
    } as const;
}

/**
 * A field box under a resting pointer, where the field alone answers it (a form card's field row, whose label takes no
 * hover): the theme's hover ink laid inside the box over its own fill; border and edge unchanged.
 */
export function resolveFieldBoxHoverColors<Colors extends Readonly<{ backgroundColor: string }>>(
    theme: Readonly<{ colors: Readonly<{ surface: Readonly<{ hover: string }> }> }>,
    colors: Colors,
): Colors {
    return { ...colors, backgroundColor: compositeRaisedEdgeColor(colors.backgroundColor, theme.colors.surface.hover) };
}

/** A `document` field standing on a card: the card already has the input's own fill, so the field takes the quiet ink on it. */
export function resolveFieldBoxOnCardColors<Colors extends Readonly<{ backgroundColor: string }>>(
    theme: Readonly<{ colors: Readonly<{ surface: Readonly<{ selected: string }> }> }>,
    colors: Colors,
): Colors {
    return { ...colors, backgroundColor: theme.colors.surface.selected };
}

/**
 * A field box holding an unsaved edit the page has staged (a grid of limits, reviewed and applied together): the
 * theme's selection ink laid inside the box over its own fill, so the edit reads apart from the values in force. Border
 * and edge unchanged; an invalid box keeps its own colours.
 */
export function resolveFieldBoxStagedColors<Colors extends Readonly<{ backgroundColor: string }>>(
    theme: Readonly<{ colors: Readonly<{ surface: Readonly<{ selected: string }> }> }>,
    colors: Colors,
): Colors {
    return { ...colors, backgroundColor: compositeRaisedEdgeColor(colors.backgroundColor, theme.colors.surface.selected) };
}

export const fieldBoxShapeStyle: typeof HAPPIER_FIELD_BOX_SHAPE = HAPPIER_FIELD_BOX_SHAPE;
