import {
    HappierSelectionActionBar,
    type HappierSelectionActionBarAction,
    type HappierSelectionActionBarHost,
    type HappierSelectionActionBarProps,
} from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useSelectionBarPlacement } from './useSelectionBarPlacement';
import type { SelectionBarListType } from './selectionBarListTypes';
import { useClaimPhoneBottomForPageBar } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { useDeviceType } from '@/utils/platform/responsive';
import type { KeyboardCommandId } from '@/keyboard/types';
import { resolveThemeSurfaceFinish } from '@/components/ui/surfaces/themeRaisedEdge';
import { renderSelectionBarMaterialSurface } from './selectionBarMaterialSurface';
import { SelectionBarVerbStrip } from './SelectionBarVerbStrip';
import { CoreSelectionBarOverflowMenu, CoreSelectionBarActionHint } from './selectionBarPresentation';
import { HelpTextSideContext } from '@/components/ui/overlays/helpTextSide';
import { PhoneSelectionActionBarFrame, SelectionActionBarPinnedFrame, useSelectionActionBarPinnedBottom } from './SelectionActionBarPinnedFrame';
export { SELECTION_ACTION_BAR_RESERVE_PX, SelectionActionBarReserve } from './SelectionActionBarPinnedFrame';

function CoreSelectionBarText(props: React.ComponentProps<HappierSelectionActionBarHost['Text']>): React.ReactElement {
    return (
        <Text
            style={(props.tabularNumbers
                ? [props.style, Typography.tabular()]
                : props.style) as React.ComponentProps<typeof Text>['style']}
            numberOfLines={props.numberOfLines}
            testID={props.testID}
            accessibilityLabel={props.accessibilityLabel}
        >
            {props.children}
        </Text>
    );
}

const CORE_SELECTION_BAR_HOST: HappierSelectionActionBarHost = {
    VerbStrip: SelectionBarVerbStrip,
    Text: CoreSelectionBarText,
    formatCount: formatWithCachedNumberFormatter,
    OverflowMenu: CoreSelectionBarOverflowMenu,
    ActionHint: CoreSelectionBarActionHint,
    renderGlyph: (glyph, color, size) => <Icon name={glyph === 'dismiss' ? 'x' : glyph === 'more' ? 'dots-three' : glyph === 'restore' ? 'caret-up' : 'caret-down'} size={size} color={color} />,
};

// A sheet preview scrolls within the sheet; it never claims the Session band's horizontal axis.
const CORE_SELECTION_BAR_PREVIEW_HOST: HappierSelectionActionBarHost = { ...CORE_SELECTION_BAR_HOST, VerbStrip: undefined };

/** One verb on the bar; its shortcut is a keyboard command the app already runs. */
export type SelectionActionBarAction = Omit<HappierSelectionActionBarAction, 'shortcutCommandId'> & Readonly<{ shortcutCommandId?: KeyboardCommandId }>;

export type SelectionActionBarProps = Omit<HappierSelectionActionBarProps, 'colors' | 'host' | 'reducedMotion' | 'moreLabel' | 'shape' | 'actions' | 'selectAll'> & Readonly<{
    actions: readonly SelectionActionBarAction[];
    selectAll?: Readonly<{ label: string; onPress: () => unknown; shortcutCommandId?: KeyboardCommandId; testID?: string }>;
    /**
     * `pinned` (the default): the page's one bottom action bar. It floats over the bottom of its page, above the
     * shell's floating bottom chrome or the safe area, and the page keeps `SelectionActionBarReserve` clear under its
     * last content while it shows. Its parent is the page's own frame, not its scroll content. On a phone it is the
     * one bottom chrome while it shows: the tab bar yields, and the bar takes its slot and capsule.
     * `inline`: a surface that seats the bar itself at every width (a dialog's footer, code selection's own phone seat).
     * `seated`: a surface that seats the bar itself (the transcript, just above its composer), a pill on a wide layout
     * and the phone capsule on a phone, where it offers `collapse`: collapsed, it takes the tab bar's slot as a pinned
     * bar does, and its surface folds the composer away (owner 12-02, superseding 12-01 P2).
     */
    placement?: 'inline' | 'pinned' | 'seated';
    listType: SelectionBarListType;
}>;

/**
 * Happier core's binding of the ONE selection action bar (`HappierSelectionActionBar` in
 * `@happier-dev/plugin-ui/presentation`, the same owner behind a plugin's `List.SelectionActionBar`).
 * It supplies only what the runtime owns: app typography (font scale), the icon pack, the anchored
 * menu, the reduced-motion preference and the inverted primary-button colour pair. Keyboard Esc stays
 * with each selection owner (session list layer, transcript shortcut), never a second handler here.
 */
export function SelectionActionBar({ placement = 'pinned', listType, ...props }: SelectionActionBarProps): React.ReactElement | null {
    const { theme } = useUnistyles();
    // The shell decides once that a page bar holds the phone's bottom; the tab bar folds while it does.
    const phone = useDeviceType() === 'phone';
    const seatedOnPhone = placement === 'seated' && phone;
    const claimsPhoneBottom = useClaimPhoneBottomForPageBar(placement === 'seated'
        ? props.visible && seatedOnPhone && props.collapse?.collapsed === true
        : placement !== 'inline' && props.visible);
    // The collapse chevron is a phone control: on a wide layout nothing below the bar folds away.
    const collapse = seatedOnPhone ? props.collapse : undefined;
    const shape = claimsPhoneBottom || seatedOnPhone ? 'capsule' : 'pill';
    const bottom = useSelectionActionBarPinnedBottom(claimsPhoneBottom);
    const reducedMotion = useReducedMotionPreference();
    // Floating glass in the page's ink, like the tab bar and menus; only the primary verb wears the inverted pair.
    const colors = React.useMemo(() => ({
        foreground: theme.colors.text.primary,
        primary: { background: theme.colors.button.primary.background, foreground: theme.colors.button.primary.tint },
        destructive: theme.colors.state.danger.foreground,
        destructiveText: theme.colors.state.danger.textForeground,
    }), [theme.colors.text.primary, theme.colors.button.primary.background, theme.colors.button.primary.tint,
        theme.colors.state.danger.foreground, theme.colors.state.danger.textForeground]);
    const renderPreview = React.useCallback((actions: readonly HappierSelectionActionBarAction[]) => (
        <HappierSelectionActionBar {...props} visible colors={colors} host={CORE_SELECTION_BAR_PREVIEW_HOST}
            reducedMotion moreLabel={t('common.moreActions')} shape={shape}
            collapse={collapse ? { ...collapse, onPress() {} } : undefined}
            dismiss={props.dismiss ? { ...props.dismiss, onPress() {} } : undefined}
            selectAll={props.selectAll ? { ...props.selectAll, onPress() {} } : undefined}
            onLayoutChange={undefined} actions={actions.map(action => ({ ...action, onPress() {}, onLongPress: undefined, choices: undefined }))}
            renderMaterialSurface={renderSelectionBarMaterialSurface} />
    ), [props, colors, shape, collapse]);
    const selectionPlacement = useSelectionBarPlacement(listType, props.actions, renderPreview);
    const bar = (
        <HappierSelectionActionBar
            {...props}
            actions={selectionPlacement.actions}
            colors={colors}
            shape={shape}
            collapse={collapse}
            host={CORE_SELECTION_BAR_HOST}
            reducedMotion={reducedMotion}
            moreLabel={t('common.moreActions')}
            gradient={resolveThemeSurfaceFinish(theme, 'floating')}
            renderMaterialSurface={renderSelectionBarMaterialSurface}
        />
    );
    // The bar sits at the bottom of what it acts on, so its controls' help opens above it, never over that content.
    const content = <HelpTextSideContext.Provider value="above">
        <View pointerEvents="box-none" onLayout={selectionPlacement.onContainerLayout} style={{ width: '100%' }}>{bar}{selectionPlacement.menu}</View>
    </HelpTextSideContext.Provider>;
    if (placement === 'inline') return content;
    if (placement === 'seated') return <PhoneSelectionActionBarFrame active={claimsPhoneBottom} travels={seatedOnPhone}>{content}</PhoneSelectionActionBarFrame>;
    return <SelectionActionBarPinnedFrame bottom={bottom}>{content}</SelectionActionBarPinnedFrame>;
}
