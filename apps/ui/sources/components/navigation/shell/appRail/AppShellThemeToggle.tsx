import * as React from 'react';
import { Animated, Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { resolveThemeMode, useApplyThemeSelection, useToggleThemeMode } from '@/components/settings/appearance/useApplyThemeSelection';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { useChromeGlyphInk } from '@/components/ui/icons/chromeGlyphInk';
import { Icon } from '@/components/ui/icons/Icon';
import { CONTENT_SIZED_POPOVER_WIDTH, Popover } from '@/components/ui/popover';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { NavigationPresentationRow } from '@/components/settings/appearance/NavigationPresentationPreview';
import { useDeviceType } from '@/utils/platform/responsive';
import { GlassAppearanceControls } from '@/components/settings/appearance/GlassAppearanceControls';
import { Text } from '@/components/ui/text/Text';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { motionTokens } from '@/components/ui/motion';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useLocalSettingMutable } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { formatKeybindingInline, useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { readHappierPointerModifiers, resolveHappierPointerPlatform } from '@happier-dev/plugin-ui/presentation';

/**
 * The same Appearance entry in the title strip and phone header. Ordinary, long and secondary
 * presses open the shared popover; modifier-click switches through the canonical theme owner.
 */
export const AppShellThemeToggle = React.memo(function AppShellThemeToggle(props: Readonly<{
    buttonSize: number;
    glyphSize: number;
    /** A header's own ink; omitted, the glyph is shell chrome (`useChromeGlyphInk`). */
    color?: string;
    interactiveTargetGapPx?: number;
    /** Which side of the button its menu and tooltip open: below in a header, above at the column's foot. */
    placement?: 'top' | 'bottom';
}>) {
    const [visible, setVisible] = useLocalSettingMutable('titleStripThemeToggleVisible');
    if (visible === false) return null;
    return <ThemeToggleButton {...props} onHide={() => setVisible(false)} />;
});

function ThemeToggleButton(props: Readonly<{
    buttonSize: number;
    glyphSize: number;
    color?: string;
    interactiveTargetGapPx?: number;
    placement?: 'top' | 'bottom';
    onHide: () => void;
}>) {
    const placement = props.placement ?? 'bottom';
    const { theme } = useUnistyles();
    const toggle = useToggleThemeMode();
    const [menuOpen, setMenuOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const dark = theme.dark;
    const label = t('settingsAppearance.glassControls.appearance');
    const openMenu = React.useCallback(() => setMenuOpen(true), []);
    const openMenuFromContext = React.useCallback((event: unknown) => {
        (event as { preventDefault?: () => void } | null)?.preventDefault?.();
        setMenuOpen((open) => !open);
    }, []);
    return (
      <>
        <View ref={anchorRef} collapsable={false}>
            <IconButton
                testID="app-shell-theme-toggle"
                // Its key shows in the tooltip and while the modifier is held, like every other title-strip control.
                shortcutCommandId="appearance.theme.toggle"
                variant="plain"
                size={props.buttonSize}
                interactiveTargetGapPx={props.interactiveTargetGapPx}
                accessibilityLabel={label}
                tooltip={label}
                tooltipPlacement={placement}
                tooltipHidden={menuOpen}
                hasPopup="dialog"
                expanded={menuOpen}
                icon={<ThemeToggleGlyph dark={dark} size={props.glyphSize} color={props.color} />}
                onPress={event => {
                    const modifiers = readHappierPointerModifiers(event);
                    const platform = resolveHappierPointerPlatform(Platform.OS);
                    if (platform === 'macos' || platform === 'ios' ? modifiers.metaKey : modifiers.ctrlKey) return toggle();
                    else setMenuOpen(open => !open);
                }}
                onLongPress={openMenu}
                onContextMenu={openMenuFromContext}
            />
        </View>
        <Popover
            open={menuOpen}
            anchorRef={anchorRef}
            onRequestClose={() => setMenuOpen(false)}
            autoFocusOnOpen
            maxWidthCap={CONTENT_SIZED_POPOVER_WIDTH.maxPx}
            placement={placement}
            portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'start' }}
        >
            {({ maxHeight }) => <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme">
                <AppearancePopoverContent onClose={() => setMenuOpen(false)} onHide={props.onHide} />
            </FloatingOverlay>}
        </Popover>
      </>
    );
}

/** Detailed settings subscribe only while the Appearance surface is open. */
function AppearancePopoverContent(props: Readonly<{ onClose: () => void; onHide: () => void }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const applyThemeSelection = useApplyThemeSelection();
    const deviceType = useDeviceType();
    const [themePreference] = useLocalSettingMutable('themePreference');
    const openAppearance = () => {
        props.onClose();
        router.push({ pathname: '/settings/appearance', params: {} });
    };
    const pointerPlatform = resolveHappierPointerPlatform(Platform.OS);
    const modifier = pointerPlatform === 'macos' || pointerPlatform === 'ios' ? '⌘' : 'Ctrl';
    // The key as the person has it bound here (Safari's default differs), from the one label owner.
    const shortcut = useKeyboardShortcutLabel('appearance.theme.toggle');
    return <ItemGroup>
        <SegmentedChoiceItem
            title={t('settingsAppearance.theme')}
            testIDPrefix="app-shell-theme-menu"
            options={[
                { id: 'light', label: t('settingsAppearance.themeOptions.light') },
                { id: 'dark', label: t('settingsAppearance.themeOptions.dark') },
                { id: 'adaptive', label: t('settingsAppearance.themeToggle.matchSystem') },
            ]}
            value={resolveThemeMode(themePreference)}
            onChange={mode => applyThemeSelection(mode)}
        />
        <GlassAppearanceControls presentation="compact" />
        {deviceType !== 'phone' ? <NavigationPresentationRow compact /> : null}
        <Item testID="appearance-more-settings" title={t('settingsAppearance.glassControls.moreSettings')} onPress={openAppearance} />
        <Item testID="app-shell-theme-menu-hide" title={t('settingsAppearance.themeToggle.hideFromToolbar')} onPress={() => { props.onClose(); props.onHide(); }} showChevron={false} />
        <SectionContentRow showDivider={false}><Text variant="meta" style={{ color: theme.colors.text.secondary }}>{t('settingsAppearance.glassControls.shortcutHint', { modifier, shortcut: shortcut ? formatKeybindingInline(shortcut) : null })}</Text></SectionContentRow>
    </ItemGroup>;
}

/** The half-filled circle turns half a turn between the modes; it starts settled (nothing animates on arrival). */
function ThemeToggleGlyph(props: Readonly<{ dark: boolean; size: number; color?: string }>) {
    const styles = stylesheet;
    const chromeInk = useChromeGlyphInk();
    const reducedMotion = useReducedMotionPreference();
    const [progress] = React.useState(() => new Animated.Value(props.dark ? 1 : 0));
    const settledDarkRef = React.useRef(props.dark);
    React.useEffect(() => {
        if (settledDarkRef.current === props.dark) return;
        settledDarkRef.current = props.dark;
        const animation = Animated.timing(progress, {
            toValue: props.dark ? 1 : 0,
            duration: reducedMotion ? motionTokens.durationMs.instant : motionTokens.durationMs.fast,
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        animation.start();
        return () => animation.stop();
    }, [progress, props.dark, reducedMotion]);
    const turn = React.useMemo(
        () => ({ transform: [{ rotate: progress.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '180deg'] }) }] }),
        [progress],
    );
    const glyphSizeStyle = React.useMemo(
        () => [styles.glyph, { width: props.size, height: props.size }],
        [props.size, styles.glyph],
    );
    const layerStyle = React.useMemo(() => [styles.layer, turn], [styles.layer, turn]);
    return (
        <View style={glyphSizeStyle}>
            <Animated.View style={layerStyle}>
                <Icon name="circle-half" weight="fill" size={props.size} color={props.color ?? chromeInk.color}
                    style={props.color ? undefined : chromeInk.style} />
            </Animated.View>
        </View>
    );
}

const stylesheet = StyleSheet.create(() => ({
    glyph: {
        position: 'relative',
    },
    layer: {
        ...StyleSheet.absoluteFill,
        alignItems: 'center',
        justifyContent: 'center',
    },
}));
