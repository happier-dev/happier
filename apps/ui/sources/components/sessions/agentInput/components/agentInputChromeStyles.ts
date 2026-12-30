import { Platform } from 'react-native';
import type { UnistylesThemes } from 'react-native-unistyles';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

import { Typography } from '@/constants/Typography';
import { resolveInterfaceGlyphBearingPx } from '@/components/ui/icons/iconOpticalAlignment';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX } from '../definitions/agentInputChipIconMetrics';
import { MULTI_TEXT_INPUT_BASE_LINE_HEIGHT } from '@/components/ui/forms/multiTextInputTypography';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { glassSurfaceBackgroundColor } from '@/components/ui/glass/glassSurfacePaint';
import { buildGlassCastShadowStyle, resolveGlassRimStyle } from '@/shadowElevation';
import type { GlassSurfaceGroup } from '@/components/ui/glass/glassMaterial';
import { COMPOSER_PHONE_CARD_CONTENT_INSET } from '../composerContentInset';
import { resolveComposerSurfacePaint } from '../composerSurfaceStyle';
import { INSTRUMENT_STRIP_LINE_HEIGHT_PX } from '../instrumentStrip/instrumentStripStyles';


type Theme = UnistylesThemes[keyof UnistylesThemes];

/**
 * The composer's own chrome: the panel around the input and the action chips under it. `AgentInput`
 * paints these, and settings previews render the same chips inside the same panel, so the two
 * cannot drift apart.
 */
/**
 * The one gap between neighbouring chips on every rail and platform (phone lab D20: chips 4 apart). Web rails
 * state it as `columnGap`; native chips state it as their own trailing margin.
 */
export const AGENT_INPUT_ACTION_CHIP_GAP_X = 4;
/**
 * The one gap before Send: Send's own leading margin, so the Voice glyph beside it is drawn this far from the
 * circle plus its slot's slack (owner 11-10: the pair read as apart). Voice's press frame grows into half of it.
 */
export const AGENT_INPUT_SEND_LEADING_GAP_PX = 4;
/** The gap between wrapped chip lines: native rows state it as margins, web rows as `rowGap`; the rails' hit areas split this one value. */
export const NATIVE_ACTION_CHIP_GAP_Y = 1;

/**
 * The field's book and microphone accessories: sideways they touch each other, above them a new session's
 * Look chip sits 9 px away. The accessories take 5 px of that gap upward (the chip takes the other 4).
 */
/**
 * The composer's quiet icon button: the field's book and microphone, and the icon actions in the status row
 * above the card (a Docked card's Start another, Delete draft, collapse and close), draw this one square, so the
 * row and the card read as one set. Its glyph is the `IconButton` step that fits it (`ICON_SIZE.sm`).
 */
export const AGENT_INPUT_QUIET_ICON_SIZE_PX = 24;
export const AGENT_INPUT_FIELD_ACCESSORY_EDGES_PX = { leading: 0, trailing: 0, top: 5 } as const;
/**
 * Under the expand toggle the accessories' drawn top is 9 px below the toggle's bottom, so the toggle's hit
 * area takes the other 4 of the gap the accessories' 5 leave (the same split as the Look chip above them).
 */
export const AGENT_INPUT_EXPANSION_TOGGLE_HIT_REACH = { bottom: 4 } as const;
export const AGENT_INPUT_PANEL_PADDING_BOTTOM = 8;
/**
 * The field's own breathing room above and below its text: the step between the typed line and the chip rail.
 * The card's top padding is derived from its side padding (`resolveAgentInputPanelPaddingTop`), so the typed
 * line sits as far down as it sits in: 12 on a phone (lab D13's content inset), 16 on wider layouts.
 */
export const AGENT_INPUT_FIELD_PADDING_Y = 5;
export const AGENT_INPUT_NATIVE_FIELD_PADDING_Y = 8;
/**
 * The step from the field's row to the first chip rail, past the field's own padding: live, document and reading
 * cards alike. The typed text breathes above the controls while the rails themselves stay one block (owner
 * 2026-11-10: text-to-chips up, rail-to-rail down).
 */
export const AGENT_INPUT_FIELD_TO_CHIP_RAIL_GAP_PX = 8;

/**
 * The composer's one edge (calm-shell C1), the same for live, read-only, document and preview composers and for
 * both composer styles: the glass edge (`resolveGlassRimStyle`). Light draws no line, so the fill, inner shade and
 * cast shadow carry the edge, as 0.2's composer did; dark keeps one even glass line (owner, 2026-11-16).
 */
export function resolveAgentInputPanelEdgeStyle(theme: Theme) {
    return resolveGlassRimStyle(theme);
}

/** The material plane owns paint; this layout is shared by live input and previews. */
export function resolveAgentInputPanelLayoutStyle(theme: Theme) {
    return {
        // The composer stack's radius (`theme.parts.composer`), shared with the banners above it.
        borderRadius: theme.parts.composer.radius,
        ...resolveAgentInputPanelEdgeStyle(theme),
        overflow: 'hidden' as const,
        paddingTop: resolveAgentInputPanelPaddingTop(theme.space.s8),
        paddingBottom: AGENT_INPUT_PANEL_PADDING_BOTTOM,
        paddingHorizontal: theme.space.s8,
    };
}

/**
 * A document's composer card: live, at rest or read-only. It stands in flow on the page's white paper, where neither
 * its fill nor its inner shade shows an edge, so in light it draws the flat line the cards beside it have. The line
 * takes its pixel from the padding: words and buttons stay where they stand.
 */
export function resolveAgentInputDocumentPanelStyle(theme: Theme) {
    const layout = resolveAgentInputPanelLayoutStyle(theme);
    return theme.dark ? layout : {
        ...layout,
        borderWidth: 1,
        borderColor: theme.colors.border.surface,
        paddingTop: layout.paddingTop - 1,
        paddingBottom: layout.paddingBottom - 1,
        paddingHorizontal: layout.paddingHorizontal - 1,
    };
}

/**
 * A document composer inside a card its host draws (a Workflow step's prompt), live and at rest: the card is the edge
 * and its rhythm places the text, so the composer draws no edge and adds no inset, and pressing the prompt moves
 * nothing. The prompt and its tools share one line; no chip rail is drawn under it (lab round 1116b bstep-v-A).
 */
export function resolveAgentInputEmbeddedStyles(theme: Theme) {
    return {
        /** The tools may overhang the line, so the panel does not clip them. */
        embeddedPanel: { borderWidth: 0, borderRadius: 0, paddingHorizontal: 0, paddingTop: 0, paddingBottom: 0, overflow: 'visible' as const },
        embeddedLine: { flexDirection: 'row' as const, alignItems: 'flex-start' as const, columnGap: theme.space.s4 },
        embeddedTextSection: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
        /**
         * The line's tools, centred on the prompt's first line. They are a chip tall, a little taller than the
         * line, and overhang it equally above and below. They touch sideways, as the field corner's do: the
         * column is only as wide as they are.
         */
        embeddedTools: {
            flexDirection: 'row' as const,
            alignItems: 'center' as const,
            flexShrink: 0,
            height: AGENT_INPUT_ACTION_CHIP_HEIGHT_PX,
            marginVertical: (MULTI_TEXT_INPUT_BASE_LINE_HEIGHT - AGENT_INPUT_ACTION_CHIP_HEIGHT_PX) / 2,
        },
    };
}

export function resolveAgentInputPhonePanelLayoutStyle(theme: Theme) {
    const paddingHorizontal = resolveAgentInputPhonePanelPaddingX(theme);
    return { paddingHorizontal, paddingTop: resolveAgentInputPanelPaddingTop(paddingHorizontal) };
}

/**
 * The attention tray caps the card: it reaches the card's inner edge past the panel's own padding, so the tray and
 * the input read as one two-tone shell under the panel's radius and rim.
 */
export function resolveAgentInputPanelCapStyle(theme: Theme, phone: boolean) {
    const paddingX = phone ? resolveAgentInputPhonePanelPaddingX(theme) : theme.space.s8;
    return { marginHorizontal: -paddingX, marginTop: -resolveAgentInputPanelPaddingTop(paddingX) };
}

export function resolveAgentInputBandStyle(theme: Theme) {
    return { alignItems: 'center' as const, width: '100%' as const, paddingTop: theme.space.s8, paddingBottom: theme.space.s8 };
}

/** The one meta line a New Session composer keeps under its band for where the session runs, spoken or not. */
export function resolveNewSessionOutcomeSlotStyle(theme: Theme) {
    return { minHeight: Typography.variant('meta').lineHeight + theme.space.s8 };
}

/** The resting card starts below the band's top padding and its single instrument line. */
export function resolveAgentInputRestingCardTopInset(theme: Theme) {
    return resolveAgentInputBandStyle(theme).paddingTop + INSTRUMENT_STRIP_LINE_HEIGHT_PX;
}

export function resolveAgentInputPanelMaterial(input: Readonly<{
    theme: Theme;
    glass: boolean;
    surfaceGroup?: GlassSurfaceGroup;
    embedded?: boolean;
    customBackground?: unknown;
}>) {
    const { theme, glass, surfaceGroup = 'card', embedded = false, customBackground } = input;
    return {
        surfaceGroup,
        nested: surfaceGroup === 'card',
        solidColor: resolveComposerSurfacePaint({ theme, glass, embedded, customBackground }).color,
        finishRole: 'composer' as const,
        ...(embedded ? { noCoat: true } : {}),
    };
}

export function resolveAgentInputPanelShadowStyle(theme: Theme, glass: boolean) {
    return {
        borderRadius: theme.parts.composer.radius,
        ...(glass ? buildGlassCastShadowStyle(theme.colors.shadowLevels[4], theme.colors.glass.castShadow, true) : {}),
    };
}

export function resolveAgentInputPanelInnerShadowStyle(theme: Theme) {
    return { boxShadow: theme.colors.glass.composerInnerShadow };
}

/** The field's and the chip rail's own leading inset inside the card: the typed line and an icon chip's glyph. */
export const AGENT_INPUT_CARD_CONTENT_LEADING_INSET = 8;
/** The field row's own inset above and below the field (`AgentInput` `inputContainer`). */
export const AGENT_INPUT_FIELD_CONTAINER_PADDING_Y = 4;
export const AGENT_INPUT_FIELD_CONTAINER_STYLE = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderWidth: 0,
    paddingLeft: AGENT_INPUT_CARD_CONTENT_LEADING_INSET,
    paddingRight: AGENT_INPUT_CARD_CONTENT_LEADING_INSET,
    paddingVertical: AGENT_INPUT_FIELD_CONTAINER_PADDING_Y,
    minHeight: 40,
};

/**
 * The field row's vertical rhythm, by primary pointer: its inset around the field, its one-line floor, and the step
 * from it to the first chip rail. A finger keeps the roomy field (the phone composer as designed); a precise pointer
 * gets the compact desktop card, one text line close over its chips (owner, 2026-12-01;
 * supersedes 11-10's "text-to-chips up" on the desktop). The card's top padding follows from it.
 */
export type AgentInputFieldRhythm = Readonly<{ containerPaddingY: number; containerMinHeight: number; chipRailGap: number }>;

export const AGENT_INPUT_FIELD_RHYTHM: Readonly<Record<'touch' | 'precise', AgentInputFieldRhythm>> = Object.freeze({
    touch: Object.freeze({
        containerPaddingY: AGENT_INPUT_FIELD_CONTAINER_PADDING_Y,
        containerMinHeight: AGENT_INPUT_FIELD_CONTAINER_STYLE.minHeight,
        chipRailGap: AGENT_INPUT_FIELD_TO_CHIP_RAIL_GAP_PX,
    }),
    precise: Object.freeze({
        containerPaddingY: 0,
        // One composer line and the field's own padding.
        containerMinHeight: MULTI_TEXT_INPUT_BASE_LINE_HEIGHT + 2 * AGENT_INPUT_FIELD_PADDING_Y,
        chipRailGap: 4,
    }),
});

/** The field row's rhythm for this device's primary pointer; a stable frozen object per pointer kind. */
export function useAgentInputFieldRhythm(): AgentInputFieldRhythm {
    return useHappierTouchPrimaryPointer(Platform.OS) ? AGENT_INPUT_FIELD_RHYTHM.touch : AGENT_INPUT_FIELD_RHYTHM.precise;
}

/** The field row's own inset and floor for a rhythm (`AgentInput` `inputContainer` takes it over its base style). */
export const AGENT_INPUT_FIELD_CONTAINER_RHYTHM_STYLE: Readonly<Record<'touch' | 'precise', Readonly<{ paddingVertical: number; minHeight: number }>>> = Object.freeze({
    touch: Object.freeze({ paddingVertical: AGENT_INPUT_FIELD_RHYTHM.touch.containerPaddingY, minHeight: AGENT_INPUT_FIELD_RHYTHM.touch.containerMinHeight }),
    precise: Object.freeze({ paddingVertical: AGENT_INPUT_FIELD_RHYTHM.precise.containerPaddingY, minHeight: AGENT_INPUT_FIELD_RHYTHM.precise.containerMinHeight }),
});

export function resolveAgentInputFieldContainerRhythmStyle(rhythm: AgentInputFieldRhythm) {
    return rhythm === AGENT_INPUT_FIELD_RHYTHM.precise ? AGENT_INPUT_FIELD_CONTAINER_RHYTHM_STYLE.precise : AGENT_INPUT_FIELD_CONTAINER_RHYTHM_STYLE.touch;
}

/**
 * The card's top padding for a given side padding: the typed line stands as far below the card's top edge as
 * it stands in from the leading edge (owner 2026-11-10: the top read tighter than the side), whatever the field
 * row's own inset (`rhythm`).
 */
export function resolveAgentInputPanelPaddingTop(panelPaddingX: number, rhythm: AgentInputFieldRhythm = AGENT_INPUT_FIELD_RHYTHM.touch): number {
    return Math.max(0, panelPaddingX + AGENT_INPUT_CARD_CONTENT_LEADING_INSET
        - rhythm.containerPaddingY - AGENT_INPUT_FIELD_PADDING_Y);
}

/**
 * A phone composer's side padding, derived so its content lands `COMPOSER_PHONE_CARD_CONTENT_INSET` in from the
 * card's outer edge (card on 16, content on 28): that inset less the edge and the field's own leading inset.
 */
export function resolveAgentInputPhonePanelPaddingX(theme: Theme): number {
    return Math.max(0, COMPOSER_PHONE_CARD_CONTENT_INSET - resolveAgentInputPanelEdgeStyle(theme).borderWidth - AGENT_INPUT_CARD_CONTENT_LEADING_INSET);
}

/**
 * The composer's card for a field that is not the composer itself (a capture's note, a page comment): on light the
 * soft cast shadow is the card's only edge, so it comes along or the field has no outline on white.
 */
export function resolveAgentInputPanelStyle(theme: Theme) {
    return {
        ...resolveAgentInputPanelLayoutStyle(theme),
        ...resolveAgentInputPanelShadowStyle(theme, true),
        backgroundColor: glassSurfaceBackgroundColor(theme.colors.input.background, 'card'),
    };
}

/**
 * A rail chip's height. The chips draw no resting fill, so their height is the space between the rails: 28 holds
 * the 16 pt glyph and the label with an even margin and reads the two rails as one block (owner 2026-11-11, phone
 * 05–07: the 32 pt chips of 0.2 left the rows far apart). Hit areas still meet across the 1 px gap. A chip
 * grows past it only when its label does, at the largest text sizes.
 */
export const AGENT_INPUT_ACTION_CHIP_HEIGHT_PX = 28;

/** The setup and placement rails of a full New Session composer, each one chip tall at rest. */
export const NEW_SESSION_RESTING_RAILS_HEIGHT_PX = 2 * AGENT_INPUT_ACTION_CHIP_HEIGHT_PX + NATIVE_ACTION_CHIP_GAP_Y;

/**
 * A chip's ink inset: its first and last ink (a glyph's drawing, a brand mark, a label's letters) stand this far from
 * its edge, so the gaps between chips read even ink to ink (owner, 2026-12-01: a glyph-led chip's 12 px of air before
 * its glyph made the gap read wider than the next). The padding is the inset less a glyph's own bearing; a label gives
 * the same bearing back after itself (`resolveAgentInputActionChipTextStyle`), so a chip ending on its label or on its
 * glyph (labels off) inks alike.
 */
const AGENT_INPUT_ACTION_CHIP_INK_INSET_PX = 10;
const AGENT_INPUT_ACTION_CHIP_GLYPH_BEARING_PX = resolveInterfaceGlyphBearingPx(AGENT_INPUT_CHIP_ICON_SIZE_PX);

export const AGENT_INPUT_ACTION_CHIP_STYLE = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    borderRadius: AGENT_INPUT_ACTION_CHIP_HEIGHT_PX / 2,
    paddingHorizontal: AGENT_INPUT_ACTION_CHIP_INK_INSET_PX - AGENT_INPUT_ACTION_CHIP_GLYPH_BEARING_PX,
    justifyContent: 'center' as const,
    minHeight: AGENT_INPUT_ACTION_CHIP_HEIGHT_PX,
    gap: 6,
    ...(Platform.OS === 'web' ? {} : { marginRight: AGENT_INPUT_ACTION_CHIP_GAP_X, marginBottom: NATIVE_ACTION_CHIP_GAP_Y }),
};

/** A chip while pressed: the standard pressed dip. */
export const AGENT_INPUT_ACTION_CHIP_PRESSED_STYLE = {
    opacity: motionTokens.press.opacity,
};

/** A chip whose label is hidden (icon-only density). */
export const AGENT_INPUT_ACTION_CHIP_ICON_ONLY_STYLE = {
    gap: 0,
};

/**
 * Chip labels are quiet settings, not headings: Inter medium in the chip tint. Semibold (0.2's weight, drawn
 * there in the lighter Apple system face) read heavy and dark in Inter beside the prompt (owner 2026-10-30).
 */
export function resolveAgentInputActionChipTextStyle(theme: Theme) {
    return {
        fontSize: 13,
        color: theme.colors.composer.chipTint,
        fontWeight: '500' as const,
        ...Typography.default('medium'),
        // A chip ending on its label gives back the glyph bearing its padding left out (`AGENT_INPUT_ACTION_CHIP_STYLE`).
        marginRight: AGENT_INPUT_ACTION_CHIP_GLYPH_BEARING_PX,
    };
}
