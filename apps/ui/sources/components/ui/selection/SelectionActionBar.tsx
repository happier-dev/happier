import {
    HappierSelectionActionBar,
    HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX,
    type HappierSelectionActionBarAction,
    type HappierSelectionActionBarHost,
    type HappierSelectionActionBarOverflowItem,
    type HappierSelectionActionBarProps,
    type HappierMaterialSurfaceRender,
} from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useOptionalSafeAreaInsets } from '@/hooks/ui/useOptionalSafeAreaInsets';
import { useSessionCockpitPageBottomClearance } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { t } from '@/text';
import { useSelectionBarPlacement } from './useSelectionBarPlacement';
import type { SelectionBarListType } from './selectionBarListTypes';
import { renderThemeMaterialSurface } from '@/components/ui/glass/GlassSurface';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { useClaimPhoneBottomForPageBar } from '@/components/navigation/mobile/chrome/PageBarFoldedChrome';
import { resolveFloatingTabBarBottomPadding } from '@/components/ui/navigation/floatingTabBarBottomInset';
import type { KeyboardCommandId } from '@/keyboard/types';
import { resolveThemeRaisedEdge, resolveThemeSurfaceFinish } from '@/components/ui/surfaces/themeRaisedEdge';
import { resolveThemeSurfaceBorderStyle } from '@/components/ui/surfaces/resolveThemeHairlineBorderStyle';
import { surfaceUsesRim } from '@/components/ui/surfaces/surfaceEdgeTreatment';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { readSurfaceStyleProperty } from '@/components/ui/surfaces/surfaceStyle';
import { shadowLevelStyle } from '@/shadowElevation';
import { KeyboardShortcutLabelsContext } from '@/keyboard/shortcutLabels';
import { HelpTextSideContext } from '@/components/ui/overlays/helpTextSide';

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

function CoreSelectionBarOverflowMenu(props: Readonly<{
    items: readonly HappierSelectionActionBarOverflowItem[];
    onSelect: (id: string) => void;
    accessibilityLabel: string;
    renderTrigger: (open: () => void) => React.ReactNode;
}>): React.ReactElement {
    const [open, setOpen] = React.useState(false);
    const { theme } = useUnistyles();
    const shortcuts = React.use(KeyboardShortcutLabelsContext);
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            // The bar's own setting (Customize bar…) sits under a rule, apart from the verbs.
            separateCategories
            items={props.items.map((item) => {
                const shortcut = item.shortcutCommandId === undefined ? undefined : shortcuts[item.shortcutCommandId as KeyboardCommandId];
                return {
                    id: item.id,
                    title: item.label,
                    category: item.separated ? 'setting' : 'verb',
                    ...(item.renderIcon ? { icon: item.renderIcon(item.destructive ? theme.colors.state.danger.foreground : theme.colors.text.secondary, ICON_SIZE.sm) } : {}),
                    ...(shortcut ? { shortcut } : {}),
                    ...(item.disabled ? { disabled: true } : {}),
                    ...(item.destructive ? { destructive: true } : {}),
                    ...(item.testID ? { testID: item.testID } : {}),
                };
            })}
            onSelect={(id) => {
                setOpen(false);
                props.onSelect(id);
            }}
            matchTriggerWidth={false}
            placement="top"
            popoverAnchorAlign="end"
            // The trigger itself (no Fragment around it), so the menu can mark it expanded.
            trigger={({ toggle }) => props.renderTrigger(toggle)}
        />
    );
}

/** The bar's help text is the app tooltip: the control's name and its keys, and the held-modifier badge with them. */
function CoreSelectionBarActionHint(props: React.ComponentProps<NonNullable<HappierSelectionActionBarHost['ActionHint']>>): React.ReactElement {
    // The wrapper's own action type admits only keyboard command ids (`SelectionActionBarAction`).
    const commandId = props.shortcutCommandId as KeyboardCommandId | undefined;
    return <Tooltip label={props.label} shortcutCommandId={commandId} focusable={false}>{props.children}</Tooltip>;
}

/**
 * The bar floats over its page's content, so it stands on the floating edge menus wear: the floating hairline drawn
 * by the rim, and the menu step of elevation on a frame around the glass (DESIGN.md → Materials).
 */
const renderSelectionBarMaterialSurface: HappierMaterialSurfaceRender = (input) => <SelectionBarMaterialSurface {...input} />;

function SelectionBarMaterialSurface(input: Parameters<HappierMaterialSurfaceRender>[0]): React.ReactElement {
    const radius = readSurfaceStyleProperty(input.style, 'borderRadius');
    const corner = typeof radius === 'number' ? radius : 0;
    return (
        <View style={[materialStyles.lift, { borderRadius: corner }]}>
            {renderThemeMaterialSurface({
                ...input,
                style: [input.style, materialStyles.edge],
                children: <>{input.children}<SurfaceRim role="floating" radius={corner} border="modal" /></>,
            })}
        </View>
    );
}

const materialStyles = StyleSheet.create((theme) => ({
    lift: { maxWidth: '100%', ...shadowLevelStyle(theme.colors.shadowLevels[2]) },
    edge: resolveThemeSurfaceBorderStyle({
        borderColor: theme.colors.border.modal,
        edge: resolveThemeRaisedEdge(theme, 'modal'),
        rim: surfaceUsesRim('floating', theme.dark),
    }),
}));

const CORE_SELECTION_BAR_HOST: HappierSelectionActionBarHost = {
    Text: CoreSelectionBarText,
    OverflowMenu: CoreSelectionBarOverflowMenu,
    ActionHint: CoreSelectionBarActionHint,
    renderGlyph: (glyph, color, size) => <Icon name={glyph === 'dismiss' ? 'x' : glyph === 'more' ? 'dots-three' : 'caret-down'} size={size} color={color} />,
};

/** One verb on the bar; its shortcut is a keyboard command the app already runs. */
export type SelectionActionBarAction = Omit<HappierSelectionActionBarAction, 'shortcutCommandId'> & Readonly<{ shortcutCommandId?: KeyboardCommandId }>;

export type SelectionActionBarProps = Omit<HappierSelectionActionBarProps, 'colors' | 'host' | 'reducedMotion' | 'moreLabel' | 'shape' | 'actions' | 'selectAll'> & Readonly<{
    actions: readonly SelectionActionBarAction[];
    selectAll?: Readonly<{ label: string; onPress: () => unknown; shortcutCommandId?: KeyboardCommandId; testID?: string }>;
    /**
     * `pinned`: the page's one bottom action bar. It floats over the bottom of its page, above the shell's floating
     * bottom chrome or the safe area, and the page keeps `SELECTION_ACTION_BAR_RESERVE_PX` clear under its last
     * content while it shows. Its parent is the page's own frame, not its scroll content. On a phone it is the one
     * bottom chrome while it shows: the tab bar yields, and the bar takes its slot and capsule.
     */
    placement?: 'inline' | 'pinned';
    listType: SelectionBarListType;
}>;

/** The gap the pinned bar keeps above whatever is under it, and above the page's last content. */
const PINNED_GAP_PX = 12;
/** What a page reserves under its last content while its pinned bar shows, so nothing ends behind the bar. */
export const SELECTION_ACTION_BAR_RESERVE_PX = HAPPIER_SELECTION_ACTION_BAR_HEIGHT_PX + PINNED_GAP_PX * 2;

/**
 * Happier core's binding of the ONE selection action bar (`HappierSelectionActionBar` in
 * `@happier-dev/plugin-ui/presentation`, the same owner behind a plugin's `List.SelectionActionBar`).
 * It supplies only what the runtime owns: app typography (font scale), the icon pack, the anchored
 * menu, the reduced-motion preference and the inverted primary-button colour pair. Keyboard Esc stays
 * with each selection owner (session list layer, transcript shortcut), never a second handler here.
 */
export function SelectionActionBar({ placement, listType, ...props }: SelectionActionBarProps): React.ReactElement | null {
    const selectionPlacement = useSelectionBarPlacement(listType, props.actions);
    const { theme } = useUnistyles();
    // The shell decides once that a page bar holds the phone's bottom; the tab bar folds while it does.
    const claimsPhoneBottom = useClaimPhoneBottomForPageBar(placement === 'pinned' && props.visible);
    const bottomChrome = useSessionCockpitPageBottomClearance();
    const safeArea = useOptionalSafeAreaInsets();
    const reducedMotion = useReducedMotionPreference();
    // Floating glass in the page's ink, like the tab bar and menus; only the primary verb wears the inverted pair.
    const colors = React.useMemo(() => ({
        foreground: theme.colors.text.primary,
        primary: { background: theme.colors.button.primary.background, foreground: theme.colors.button.primary.tint },
        destructive: theme.colors.state.danger.foreground,
        destructiveText: theme.colors.state.danger.textForeground,
    }), [theme.colors.text.primary, theme.colors.button.primary.background, theme.colors.button.primary.tint,
        theme.colors.state.danger.foreground, theme.colors.state.danger.textForeground]);
    const bar = (
        <HappierSelectionActionBar
            {...props}
            actions={selectionPlacement.actions}
            colors={colors}
            shape={claimsPhoneBottom ? 'capsule' : 'pill'}
            host={CORE_SELECTION_BAR_HOST}
            reducedMotion={reducedMotion}
            moreLabel={t('common.moreActions')}
            gradient={resolveThemeSurfaceFinish(theme, 'floating')}
            renderMaterialSurface={renderSelectionBarMaterialSurface}
        />
    );
    // The bar sits at the bottom of what it acts on, so its controls' help opens above it, never over that content.
    const content = <HelpTextSideContext.Provider value="above">
        <View style={{ width: '100%' }}>{bar}{selectionPlacement.menu}</View>
    </HelpTextSideContext.Provider>;
    if (placement !== 'pinned') return content;
    // In the tab bar's own slot while it holds the phone's bottom; else above the floating bottom chrome when the shell
    // draws one (it reports its height), else above the safe area.
    const bottom = claimsPhoneBottom
        ? resolveFloatingTabBarBottomPadding(safeArea.bottom, Platform.OS === 'ios')
        : (bottomChrome > 0 ? bottomChrome : safeArea.bottom) + PINNED_GAP_PX;
    return <View pointerEvents="box-none" style={[styles.pinned, { bottom }]}>{content}</View>;
}

const styles = StyleSheet.create((theme) => ({
    pinned: { position: 'absolute', left: theme.space.s16, right: theme.space.s16, zIndex: 30, elevation: 30, alignItems: 'center' },
}));
