import Color from 'color';

/**
 * The open tab's fill (calm-shell `cstabs.T1`): the theme's own text ink, one step above the hover
 * selection. `focused` is the open tab of the focused pane; `unfocused` is half of it, for the open
 * tab of a pane that is not focused, so focus between split panes still reads. Ink, not a grey, so it
 * sits on the canvas, a page or a custom material alike.
 */
export function deriveSelectionFocusInk(textPrimary: string, dark: boolean): Readonly<{ focused: string; unfocused: string }> {
    const alpha = dark ? 0.1 : 0.085;
    const ink = Color(textPrimary);
    return {
        focused: ink.alpha(alpha).rgb().string(),
        unfocused: ink.alpha(alpha / 2).rgb().string(),
    };
}

/**
 * The hover fill: the theme's own text ink at a lighter touch than every selection it sits beside — the
 * page's `surface.selected` and the navigation plane's elevated chip — so a row under a resting pointer
 * never reads as the open one (DESIGN.md → Materials). Ink, so it sits right on the page, the plane and
 * any custom material alike.
 */
export function deriveHoverInk(textPrimary: string, dark: boolean): string {
    return Color(textPrimary).alpha(dark ? 0.032 : 0.014).rgb().string();
}

/** The lightest selection's share of the page's selection fill (coherence lab r3e `.ch.on`, owner-approved 2026-12-03). */
const CHOICE_SELECTION_SHARE = 0.35;

/**
 * The lightest selection: the faint fill under a chosen choice row or cell, edge to edge (a flow's
 * `HappierRadioChoiceList` rows). The page's own selection ink at a third of its strength, so it follows every
 * theme profile and reads as chosen without competing with the row's content.
 */
export function deriveChoiceSelectionInk(selected: string): string {
    const ink = Color(selected);
    return ink.alpha(ink.alpha() * CHOICE_SELECTION_SHARE).rgb().string();
}

/**
 * The open tab and the hovered tab on the title strip's bar (design lab `shell-top-1212`, owner-approved). Light: the
 * page's own paper (the base surface) at 70% and 38%, which lifts a tab off the bar; the open one also casts the elevation
 * ladder's first shadow (`DocumentTabStrip`). Dark: the theme's text ink at 4% and 2.2%, a step lighter than the bar
 * and never a shadow. Paper and ink, so both follow every theme profile.
 */
export function deriveTabInk(textPrimary: string, page: string, dark: boolean): Readonly<{ open: string; hover: string }> {
    return dark
        ? { open: Color(textPrimary).alpha(0.04).rgb().string(), hover: Color(textPrimary).alpha(0.022).rgb().string() }
        : { open: Color(page).alpha(0.7).rgb().string(), hover: Color(page).alpha(0.38).rgb().string() };
}
