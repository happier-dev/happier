import type { Theme } from '@/theme';
import { parseThemeColor } from '../../../theme/parseThemeColor';
import { deriveThemePaint, fixedThemePaint, tokenThemePaint, type ThemePaint } from '../../../theme/profiles/themePaint';

export type RoundButtonDisplay = 'default' | 'secondary' | 'destructive' | 'inverted' | 'quietDestructive' | 'ghost' | 'plain';

/** The disabled primary keeps 38% of its ink over the page, as one solid colour. */
const DISABLED_PRIMARY_PRESENCE = 0.38;
const disabledPrimaryPaints = new WeakMap<object, Readonly<{ background: ThemePaint; foreground: ThemePaint }>>();

function resolveDisabledPrimaryPaint(theme: Pick<Theme, 'colors'>) {
    const existing = disabledPrimaryPaints.get(theme);
    if (existing) return existing;
    const page = tokenThemePaint(theme, 'surface.base');
    const background = tokenThemePaint(theme, 'control.button.primary.background');
    const foreground = tokenThemePaint(theme, 'control.button.primary.foreground');
    const pageColor = parseThemeColor(page.color);
    const backgroundColor = parseThemeColor(background.color);
    const foregroundColor = parseThemeColor(foreground.color);
    const result = pageColor && backgroundColor && foregroundColor
        ? {
            background: deriveThemePaint([page, background], (base, ink) => parseThemeColor(base)!.mix(parseThemeColor(ink)!, DISABLED_PRIMARY_PRESENCE).rgb().string()),
            foreground: deriveThemePaint([page, foreground], (base, ink) => parseThemeColor(base)!.mix(parseThemeColor(ink)!, DISABLED_PRIMARY_PRESENCE).rgb().string()),
        }
        : { background: tokenThemePaint(theme, 'control.button.primary.disabled'), foreground };
    disabledPrimaryPaints.set(theme, result);
    return result;
}

/**
 * Under a pointer the primary steps toward its own label ink, the direction its finish already leans (paper over the
 * accent): a black primary lifts toward white, a light one settles toward its dark ink. Each gradient stop moves
 * the same step, so the gradient stays and only its brightness changes.
 */
const HOVER_PRIMARY_STEP = 0.14;

function stepTowardInk(background: string, ink: string): string {
    const base = parseThemeColor(background);
    const target = parseThemeColor(ink);
    return base && target ? base.mix(target, HOVER_PRIMARY_STEP).rgb().string() : background;
}

function resolveHoveredPrimaryPaint(theme: Pick<Theme, 'colors'>) {
    const background = tokenThemePaint(theme, 'control.button.primary.background');
    const foreground = tokenThemePaint(theme, 'control.button.primary.foreground');
    const gradient = theme.colors.button.primary.gradient;
    return {
        background: deriveThemePaint([background, foreground], stepTowardInk),
        foreground,
        border: fixedThemePaint('transparent'),
        gradient: { ...gradient, colors: gradient.colors.map(color => stepTowardInk(color, foreground.color)) as unknown as typeof gradient.colors },
    };
}

/** The renderer and inspector select one display here, including the disabled blend and the pointer's hover. */
export function resolveRoundButtonPaint(theme: Pick<Theme, 'colors'>, input: Readonly<{
    display?: RoundButtonDisplay;
    disabled?: boolean;
    /** The surrounding material owns a secondary control's fill. */
    secondaryFill: ThemePaint;
    /** The pointer rests on the button. A disabled button has no hover; a bare text button answers with its words. */
    hovered?: boolean;
}>): Readonly<{ background: ThemePaint; foreground: ThemePaint; border: ThemePaint; hoverWash?: ThemePaint; gradient?: Theme['colors']['button']['primary']['gradient'] }> {
    const display = input.display ?? 'default';
    if (display === 'default') {
        if (input.disabled) return { ...resolveDisabledPrimaryPaint(theme), border: fixedThemePaint('transparent') };
        if (input.hovered) return resolveHoveredPrimaryPaint(theme);
        return {
            background: tokenThemePaint(theme, 'control.button.primary.background'),
            foreground: tokenThemePaint(theme, 'control.button.primary.foreground'),
            border: fixedThemePaint('transparent'),
            gradient: theme.colors.button.primary.gradient,
        };
    }
    const destructive = display === 'destructive' || display === 'quietDestructive';
    const outlined = display === 'secondary' || display === 'destructive';
    // A raised bordered control and the quiet ghost take the hover ink IconButton hovers with, laid over their fill
    // (`hoverWash`), named whenever the display takes one so the renderer keeps that layer mounted and fades it in and
    // out under the pointer. A bare text button has no fill to move.
    const hoverWash = !input.disabled && (outlined || display === 'ghost')
        ? fixedThemePaint(theme.colors.surface.selected) : undefined;
    return {
        background: outlined ? input.secondaryFill : fixedThemePaint('transparent'),
        hoverWash,
        foreground: tokenThemePaint(theme, destructive ? 'state.danger.textForeground' : display === 'ghost' ? 'text.secondary' : 'text.primary'),
        border: outlined ? tokenThemePaint(theme, destructive ? 'state.danger.border' : 'border.strong') : fixedThemePaint('transparent'),
    };
}
