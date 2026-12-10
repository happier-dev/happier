import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

export type BrowserTargetChoice = 'userBrowser' | 'managed';
export type BrowserTargetControlOwner = 'agent' | 'human';
export type BrowserBridgeConnectionStatus = 'connected' | 'disconnected' | 'not_installed' | 'policy_disabled';

export type BrowserTargetSwitcherProps = Readonly<{
    selectedTarget: BrowserTargetChoice;
    extensionConnected: boolean;
    bridgeStatus?: BrowserBridgeConnectionStatus;
    controlOwner: BrowserTargetControlOwner;
    groupLabel?: string | null;
    onSelectTarget: (target: BrowserTargetChoice) => void;
    onInstallHost?: () => void;
    onTakeControl?: () => void;
    onHandBack?: () => void;
    testID?: string;
}>;

const MENU_MAX_WIDTH_PX = 380;
const MENU_MIN_WIDTH_PX = 300;
const MENU_MAX_HEIGHT_PX = 420;

function getTargetCopy(choice: BrowserTargetChoice): Readonly<{ title: string; consequence: string }> {
    if (choice === 'userBrowser') {
        return {
            title: t('browserSurface.targetSwitcher.userBrowserTitle'),
            consequence: t('browserSurface.targetSwitcher.userBrowserConsequence'),
        };
    }
    return {
        title: t('browserSurface.targetSwitcher.managedTitle'),
        consequence: t('browserSurface.targetSwitcher.managedConsequence'),
    };
}

export const BrowserTargetSwitcher = React.memo(function BrowserTargetSwitcher(
    props: BrowserTargetSwitcherProps,
): React.ReactElement {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const [menuOpen, setMenuOpen] = React.useState(false);

    const activeCopy = getTargetCopy(props.selectedTarget);
    const toggleMenu = React.useCallback(() => {
        setMenuOpen((prev) => !prev);
    }, []);

    const handleSelect = React.useCallback(
        (choice: BrowserTargetChoice) => {
            setMenuOpen(false);
            props.onSelectTarget(choice);
        },
        [props.onSelectTarget],
    );

    const rootTestId = props.testID ?? 'browser-target-switcher';
    const isUserBrowser = props.selectedTarget === 'userBrowser';

    return (
        <View style={styles.container} testID={rootTestId}>
            <View style={styles.bar}>
                <View ref={anchorRef} style={styles.triggerAnchor}>
                    <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: menuOpen }}
                        onPress={toggleMenu}
                        style={({ pressed }) => [
                            styles.trigger,
                            menuOpen ? styles.triggerOpen : null,
                            pressed ? styles.pressed : null,
                        ]}
                        testID={`${rootTestId}-trigger`}
                    >
                        {isUserBrowser ? (
                            <View
                                style={[
                                    styles.groupSwatch,
                                    {
                                        backgroundColor: props.extensionConnected
                                            ? theme.colors.status.connected
                                            : theme.colors.text.tertiary,
                                    },
                                ]}
                            />
                        ) : (
                            <Icon name="globe" size={15} color={theme.colors.text.secondary} />
                        )}
                        <Text numberOfLines={1} style={styles.triggerLabel}>
                            {activeCopy.title}
                        </Text>
                        {props.groupLabel ? (
                            <Text numberOfLines={1} style={styles.groupLabel}>
                                {props.groupLabel}
                            </Text>
                        ) : null}
                        <Icon name="caret-down" size={12} color={theme.colors.text.tertiary} />
                    </Pressable>
                </View>

                <View style={styles.controlBar}>
                    <View style={styles.controlWho}>
                        {props.controlOwner === 'agent' ? (
                            <View
                                style={[
                                    styles.liveDot,
                                    { backgroundColor: theme.colors.status.connected },
                                ]}
                            />
                        ) : (
                            <Icon name="hand" size={14} color={theme.colors.text.secondary} />
                        )}
                        <Text numberOfLines={1} style={styles.controlStatus}>
                            {props.controlOwner === 'agent'
                                ? t('browserSurface.targetSwitcher.agentDriving')
                                : t('browserSurface.targetSwitcher.youHaveControl')}
                        </Text>
                    </View>

                    {props.controlOwner === 'agent' ? (
                        <Pressable
                            accessibilityRole="button"
                            onPress={props.onTakeControl}
                            style={({ pressed }) => [
                                styles.controlButton,
                                pressed ? styles.pressed : null,
                            ]}
                            testID="browser-target-take-control"
                        >
                            <Icon name="hand" size={13} color={theme.colors.text.secondary} />
                            <Text style={styles.controlButtonLabel}>
                                {t('browserSurface.targetSwitcher.takeControl')}
                            </Text>
                        </Pressable>
                    ) : (
                        <Pressable
                            accessibilityRole="button"
                            onPress={props.onHandBack}
                            style={({ pressed }) => [
                                styles.controlButton,
                                pressed ? styles.pressed : null,
                            ]}
                            testID="browser-target-hand-back"
                        >
                            <Icon name="sparkle" size={13} color={theme.colors.text.secondary} />
                            <Text style={styles.controlButtonLabel}>
                                {t('browserSurface.targetSwitcher.handBack')}
                            </Text>
                        </Pressable>
                    )}
                </View>
            </View>

            <Popover
                open={menuOpen}
                anchorRef={anchorRef}
                onRequestClose={() => setMenuOpen(false)}
                placement="bottom"
                gap={6}
                minWidth={MENU_MIN_WIDTH_PX}
                maxWidthCap={MENU_MAX_WIDTH_PX}
                maxHeightCap={MENU_MAX_HEIGHT_PX}
                portal={{
                    web: true,
                    native: true,
                    matchAnchorWidth: false,
                    anchorAlign: 'start',
                }}
            >
                {({ maxHeight }) => (
                    <FloatingOverlay maxHeight={maxHeight}>
                        <View style={styles.menu} testID={`${rootTestId}-menu`}>
                            <Text style={styles.menuCategory}>Where the agent browses</Text>

                            {(['userBrowser', 'managed'] as const).map((choice) => {
                                const copy = getTargetCopy(choice);
                                const isSelected = props.selectedTarget === choice;
                                const statusSuffix =
                                    choice === 'userBrowser' && !props.extensionConnected
                                        ? ` · ${t('browserSurface.targetSwitcher.extensionDisconnected')}`
                                        : '';
                                const consequenceLine =
                                    choice === 'userBrowser' && props.extensionConnected && props.groupLabel
                                        ? props.groupLabel
                                        : copy.consequence;
                                return (
                                    <Pressable
                                        key={choice}
                                        accessibilityRole="menuitem"
                                        accessibilityState={{ selected: isSelected }}
                                        onPress={() => handleSelect(choice)}
                                        style={({ pressed }) => [
                                            styles.option,
                                            isSelected ? styles.optionSelected : null,
                                            pressed ? styles.pressed : null,
                                        ]}
                                        testID={`browser-target-option-${choice}`}
                                    >
                                        <View style={styles.optionIcon}>
                                            <Icon
                                                name={choice === 'userBrowser' ? 'folder' : 'globe'}
                                                size={16}
                                                color={theme.colors.text.secondary}
                                            />
                                        </View>
                                        <View style={styles.optionBody}>
                                            <Text style={styles.optionTitle}>
                                                {copy.title}
                                                {statusSuffix}
                                            </Text>
                                            <Text style={styles.optionConsequence}>
                                                {consequenceLine}
                                            </Text>
                                        </View>
                                        {isSelected ? (
                                            <View
                                                style={styles.optionCheck}
                                                testID={`browser-target-option-${choice}-check`}
                                            >
                                                <Icon name="check" size={15} color={theme.colors.text.primary} />
                                            </View>
                                        ) : null}
                                    </Pressable>
                                );
                            })}

                            {props.bridgeStatus !== 'policy_disabled' && !props.extensionConnected && props.onInstallHost ? (
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => {
                                        setMenuOpen(false);
                                        props.onInstallHost?.();
                                    }}
                                    style={({ pressed }) => [
                                        styles.option,
                                        styles.optionDivider,
                                        pressed ? styles.pressed : null,
                                    ]}
                                    testID="browser-target-install-host"
                                >
                                    <View style={styles.optionIcon}>
                                        <Icon name="arrow-square-out" size={16} color={theme.colors.text.secondary} />
                                    </View>
                                    <View style={styles.optionBody}>
                                        <Text style={styles.optionTitle}>Install native host</Text>
                                        <Text style={styles.optionConsequence}>
                                            Connect your signed-in browser extension to this Machine.
                                        </Text>
                                    </View>
                                </Pressable>
                            ) : null}

                            <View style={styles.footer} testID={`${rootTestId}-privacy-footer`}>
                                <View style={styles.footerIcon}>
                                    <Icon name="shield-check" size={14} color={theme.colors.text.secondary} />
                                </View>
                                <Text style={styles.footerText}>
                                    {t('browserSurface.targetSwitcher.zeroHostPermissionsFooter')}
                                </Text>
                            </View>
                        </View>
                    </FloatingOverlay>
                )}
            </Popover>
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        width: '100%',
    },
    bar: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s8,
    },
    triggerAnchor: {
        flexShrink: 1,
        minWidth: 0,
    },
    trigger: {
        minHeight: 32,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s8,
        paddingVertical: theme.space.s4,
        borderRadius: theme.borderRadius.md,
        borderWidth: 1,
        borderColor: 'transparent',
        flexShrink: 1,
    },
    triggerOpen: {
        backgroundColor: theme.colors.surface.selected,
        borderColor: theme.colors.border.subtle,
    },
    pressed: {
        opacity: 0.8,
    },
    groupSwatch: {
        width: 10,
        height: 10,
        borderRadius: 3,
        flexShrink: 0,
    },
    triggerLabel: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    groupLabel: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        flexShrink: 1,
    },
    controlBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
        paddingLeft: theme.space.s10,
        paddingRight: theme.space.s4,
        paddingVertical: theme.space.s4,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.subtle,
    },
    controlWho: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        flexShrink: 1,
    },
    liveDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        flexShrink: 0,
    },
    controlStatus: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.text.primary,
    },
    controlButton: {
        minHeight: 28,
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: theme.borderRadius.sm,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.elevated,
    },
    controlButtonLabel: {
        ...Typography.variant('meta', 'strong'),
        color: theme.colors.text.primary,
    },
    menu: {
        padding: theme.space.s6,
        gap: theme.space.s2,
    },
    menuCategory: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        paddingHorizontal: theme.space.s10,
        paddingTop: theme.space.s6,
        paddingBottom: theme.space.s4,
    },
    option: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.md,
    },
    optionSelected: {
        backgroundColor: theme.colors.surface.selected,
    },
    optionDivider: {
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.divider,
        borderRadius: 0,
        marginTop: theme.space.s2,
    },
    optionIcon: {
        width: 20,
        height: 20,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 1,
        flexShrink: 0,
    },
    optionBody: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    optionTitle: {
        ...Typography.variant('body', 'strong'),
        color: theme.colors.text.primary,
    },
    optionConsequence: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    optionCheck: {
        width: 18,
        height: 18,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 2,
        flexShrink: 0,
    },
    footer: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s8,
        marginTop: theme.space.s4,
        marginHorizontal: theme.space.s4,
        paddingTop: theme.space.s10,
        paddingHorizontal: theme.space.s6,
        paddingBottom: theme.space.s4,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.divider,
    },
    footerIcon: {
        marginTop: 2,
        flexShrink: 0,
    },
    footerText: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        flex: 1,
    },
}));
