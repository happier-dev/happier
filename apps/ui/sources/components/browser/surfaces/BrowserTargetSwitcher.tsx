import type { BrowserBridgeTabGroupSummaryV1 } from '@happier-dev/protocol/actions/browserBridgeActions';
import type { BrowserProfileV1 } from '@happier-dev/protocol/browser/profile/v1';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { browserProfileName } from '../profile/BrowserProfileStatus';
import { TabGroupSwatch } from '../tabGroups/TabGroupSwatch';
import { presentBrowserBridgeCaptureOnly, type BrowserBridgePresentation } from '../tabGroups/useBrowserBridgeStatus';

export type BrowserTargetChoice = 'userBrowser' | 'managed';

export type BrowserTargetSwitcherProps = Readonly<{
    selectedTarget: BrowserTargetChoice;
    extensionConnected: boolean;
    extensionAutomationAvailable: boolean;
    bridgePresentation?: BrowserBridgePresentation;
    browserName?: string;
    /** The Session's own group in Chrome; null when the agent has not used the person's browser yet. */
    group?: Pick<BrowserBridgeTabGroupSummaryV1, 'title' | 'tabCount' | 'color'> | null;
    /** The Session this browser belongs to, which is also where a phone's list of every tab group is pushed. */
    session?: Readonly<{ id: string; serverId?: string | null; title?: string | null }> | null;
    machineName?: string | null;
    /** The profile the managed browser in view is using; without a page there, a new one starts clean. */
    managedProfile?: BrowserProfileV1 | null;
    onSelectTarget: (target: BrowserTargetChoice) => void;
    testID?: string;
}>;

const MENU_MAX_WIDTH_PX = 380;
const MENU_MIN_WIDTH_PX = 300;
const MENU_MAX_HEIGHT_PX = 420;

/** What each browser is, in the words beside its name: whose sign-ins the agent has there. */
function getTargetCopy(choice: BrowserTargetChoice, props: BrowserTargetSwitcherProps): Readonly<{ title: string; tag: string }> {
    if (choice === 'userBrowser' && props.extensionConnected && !props.extensionAutomationAvailable) {
        return {
            title: props.browserName ?? t('browserPresence.tabGroups.yourBrowser'),
            tag: t('browserPresence.tabGroups.captureOnly'),
        };
    }
    return choice === 'userBrowser' ? {
        title: t('browserSurface.targetSwitcher.userBrowserTitle'),
        tag: props.bridgePresentation?.label ?? t(props.extensionConnected ? 'browserSurface.targetSwitcher.signedIn' : 'browserSurface.targetSwitcher.extensionDisconnected'),
    } : {
        title: t('browserSurface.targetSwitcher.managedTitle'),
        tag: props.managedProfile ? browserProfileName(props.managedProfile) : t('browserSurface.targetSwitcher.cleanProfile'),
    };
}

/** Where choosing it takes the agent: the Session's group in Chrome, or the managed browser's profile, and on which Machine. */
function describeTarget(choice: BrowserTargetChoice, props: BrowserTargetSwitcherProps): string | null {
    const machine = props.machineName?.trim();
    if (choice === 'managed') return [getTargetCopy(choice, props).tag, machine].filter(Boolean).join(' · ');
    if (!props.extensionConnected) return props.bridgePresentation?.kind === 'not_installed' ? null : props.bridgePresentation?.reason ?? null;
    if (!props.extensionAutomationAvailable) return machine ?? null;
    return [...(props.group
        ? [props.group.title, t('browserPresence.tabGroups.tabCount', { count: props.group.tabCount })]
        : [t('browserSurface.targetSwitcher.noGroupYet')]), props.browserName, machine].filter(Boolean).join(' · ');
}

/** A phone has no extension popup: every tab group the Machine's Chrome holds is a page of the app (lab 1208). */
function AllTabGroupsRow(props: Readonly<{ session: NonNullable<BrowserTargetSwitcherProps['session']>; onOpen: () => void }>): React.ReactElement {
    const { theme } = useUnistyles();
    const navigateToSession = useNavigateToSession();
    return <Pressable
        accessibilityRole="menuitem"
        onPress={() => {
            props.onOpen();
            void navigateToSession(props.session.id, { serverId: props.session.serverId, suffix: '/tab-groups' });
        }}
        style={({ pressed }) => [stylesheet.option, stylesheet.optionDivider, pressed ? stylesheet.pressed : null]}
        testID="browser-target-all-groups"
    >
        <View style={stylesheet.optionIcon}><Icon name="browsers" size={16} color={theme.colors.text.secondary} /></View>
        <View style={stylesheet.optionBody}>
            <Text style={stylesheet.optionTitle}>{t('browserSurface.targetSwitcher.allGroups')}</Text>
        </View>
        <View style={stylesheet.optionCheck}><Icon name="caret-right" size={14} color={theme.colors.text.tertiary} /></View>
    </Pressable>;
}

export const BrowserTargetSwitcher = React.memo(function BrowserTargetSwitcher(
    props: BrowserTargetSwitcherProps,
): React.ReactElement {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const anchorRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const [menuOpen, setMenuOpen] = React.useState(false);

    const phone = useDeviceType() === 'phone';
    const activeCopy = getTargetCopy(props.selectedTarget, props);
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
    const recovery = props.bridgePresentation?.recovery;
    const install = recovery?.kind === 'install';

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
                            <TabGroupSwatch color={props.group?.color} stale={!props.extensionConnected} />
                        ) : (
                            <Icon name="globe" size={15} color={theme.colors.text.secondary} />
                        )}
                        <Text numberOfLines={1} style={styles.triggerLabel}>
                            {activeCopy.title}
                        </Text>
                        <Text numberOfLines={1} style={styles.triggerTag}>{activeCopy.tag}</Text>
                        <Icon name="caret-down" size={12} color={theme.colors.text.tertiary} />
                    </Pressable>
                </View>
            </View>

            <Popover
                open={menuOpen}
                anchorRef={anchorRef}
                onRequestClose={() => setMenuOpen(false)}
                placement="bottom"
                phonePresentation="sheet"
                accessibilityLabel={t('browserSurface.targetSwitcher.menuTitle')}
                sheetSubtitle={[props.session?.title, props.machineName].filter(Boolean).join(' · ') || undefined}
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
                            {phone ? null : <Text style={styles.menuCategory}>{t('browserSurface.targetSwitcher.menuTitle')}</Text>}

                            {(['userBrowser', 'managed'] as const).map((choice) => {
                                const copy = getTargetCopy(choice, props);
                                const isSelected = props.selectedTarget === choice;
                                const unavailable = choice === 'userBrowser' && !props.extensionAutomationAvailable;
                                const detail = describeTarget(choice, props);
                                return (
                                    <Pressable
                                        key={choice}
                                        accessibilityRole="menuitem"
                                        accessibilityState={{ selected: isSelected, disabled: unavailable }}
                                        disabled={unavailable}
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
                                                name={choice === 'userBrowser' ? 'browsers' : 'globe'}
                                                size={16}
                                                color={unavailable ? theme.colors.text.tertiary : theme.colors.text.secondary}
                                            />
                                        </View>
                                        <View style={styles.optionBody}>
                                            <View style={styles.optionTitleRow}>
                                                <Text style={[styles.optionTitle, unavailable ? styles.optionUnavailable : null]}>{copy.title}</Text>
                                                {choice === 'userBrowser' ? <StatusPill variant="neutral" size="compact" hideDot label={copy.tag} /> : null}
                                            </View>
                                            {detail ? <Text style={styles.optionConsequence}>{detail}</Text> : null}
                                            {choice === 'userBrowser' && props.extensionConnected && !props.extensionAutomationAvailable
                                                ? <Text style={styles.optionConsequence} testID="browser-target-capture-only">{presentBrowserBridgeCaptureOnly(props.browserName)}</Text>
                                                : null}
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

                            {recovery ? (
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => {
                                        setMenuOpen(false);
                                        void recovery.onPress();
                                    }}
                                    style={({ pressed }) => [
                                        styles.option,
                                        styles.optionDivider,
                                        pressed ? styles.pressed : null,
                                    ]}
                                    testID={install ? "browser-target-install-host" : "browser-target-retry"}
                                >
                                    <View style={styles.optionIcon}>
                                        <Icon name={install ? 'download' : 'arrow-clockwise'} size={16} color={theme.colors.text.secondary} />
                                    </View>
                                    <View style={styles.optionBody}>
                                        <Text style={styles.optionTitle}>{recovery.label}</Text>
                                        {recovery.detail ? <Text style={styles.optionConsequence}>{recovery.detail}</Text> : null}
                                    </View>
                                </Pressable>
                            ) : null}

                            {phone && props.session ? <AllTabGroupsRow session={props.session} onOpen={() => setMenuOpen(false)} /> : null}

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
    triggerLabel: {
        ...Typography.variant('meta', 'semiBold'),
        color: theme.colors.text.primary,
        flexShrink: 1,
    },
    triggerTag: {
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
        flexShrink: 0,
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
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    optionTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s6,
    },
    optionUnavailable: {
        color: theme.colors.text.tertiary,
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
