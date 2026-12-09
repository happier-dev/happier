import * as React from 'react';
import { Pressable, Text, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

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

    return (
        <View style={styles.container} testID={rootTestId}>
            <View style={styles.bar}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: menuOpen }}
                    onPress={toggleMenu}
                    style={[
                        styles.trigger,
                        {
                            backgroundColor: theme.colors.surface.inset,
                            borderColor: theme.colors.border.default,
                        },
                    ]}
                    testID={`${rootTestId}-trigger`}
                >
                    <View
                        style={[
                            styles.statusDot,
                            {
                                backgroundColor:
                                    props.selectedTarget === 'userBrowser' && props.extensionConnected
                                        ? theme.colors.status.connected
                                        : theme.colors.text.tertiary,
                            },
                        ]}
                    />
                    <Text
                        numberOfLines={1}
                        style={[styles.triggerLabel, { color: theme.colors.text.primary }]}
                    >
                        {activeCopy.title}
                    </Text>
                    {props.groupLabel ? (
                        <Text
                            numberOfLines={1}
                            style={[styles.groupLabel, { color: theme.colors.text.tertiary }]}
                        >
                            {props.groupLabel}
                        </Text>
                    ) : null}
                </Pressable>

                <View style={styles.controlBar}>
                    <Text style={[styles.controlStatus, { color: theme.colors.text.secondary }]}>
                        {props.controlOwner === 'agent'
                            ? t('browserSurface.targetSwitcher.agentDriving')
                            : t('browserSurface.targetSwitcher.youHaveControl')}
                    </Text>
                    {props.controlOwner === 'agent' ? (
                        <Pressable
                            accessibilityRole="button"
                            onPress={props.onTakeControl}
                            style={[
                                styles.controlButton,
                                {
                                    backgroundColor: theme.colors.surface.inset,
                                    borderColor: theme.colors.border.default,
                                },
                            ]}
                            testID="browser-target-take-control"
                        >
                            <Text style={[styles.controlButtonLabel, { color: theme.colors.text.primary }]}>
                                {t('browserSurface.targetSwitcher.takeControl')}
                            </Text>
                        </Pressable>
                    ) : (
                        <Pressable
                            accessibilityRole="button"
                            onPress={props.onHandBack}
                            style={[
                                styles.controlButton,
                                {
                                    backgroundColor: theme.colors.surface.inset,
                                    borderColor: theme.colors.border.default,
                                },
                            ]}
                            testID="browser-target-hand-back"
                        >
                            <Text style={[styles.controlButtonLabel, { color: theme.colors.text.primary }]}>
                                {t('browserSurface.targetSwitcher.handBack')}
                            </Text>
                        </Pressable>
                    )}
                </View>
            </View>

            {menuOpen ? (
                <View
                    style={[
                        styles.menu,
                        {
                            backgroundColor: theme.colors.surface.elevated,
                            borderColor: theme.colors.border.default,
                        },
                    ]}
                    testID={`${rootTestId}-menu`}
                >
                    {(['userBrowser', 'managed'] as const).map((choice) => {
                        const copy = getTargetCopy(choice);
                        const isSelected = props.selectedTarget === choice;
                        const statusSuffix =
                            choice === 'userBrowser' && !props.extensionConnected
                                ? ` · ${t('browserSurface.targetSwitcher.extensionDisconnected')}`
                                : '';
                        return (
                            <Pressable
                                key={choice}
                                accessibilityRole="menuitem"
                                accessibilityState={{ selected: isSelected }}
                                onPress={() => handleSelect(choice)}
                                style={[
                                    styles.option,
                                    isSelected && { backgroundColor: theme.colors.surface.selected },
                                ]}
                                testID={`browser-target-option-${choice}`}
                            >
                                <Text style={[styles.optionTitle, { color: theme.colors.text.primary }]}>
                                    {copy.title}
                                    {statusSuffix}
                                </Text>
                                <Text style={[styles.optionConsequence, { color: theme.colors.text.secondary }]}>
                                    {copy.consequence}
                                </Text>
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
                            style={[
                                styles.option,
                                { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
                            ]}
                            testID="browser-target-install-host"
                        >
                            <Text style={[styles.optionTitle, { color: theme.colors.text.primary }]}>
                                Install native host
                            </Text>
                            <Text style={[styles.optionConsequence, { color: theme.colors.text.secondary }]}>
                                Connect your signed-in browser extension to this Machine.
                            </Text>
                        </Pressable>
                    ) : null}

                    <View
                        style={[styles.footer, { borderTopColor: theme.colors.border.divider }]}
                        testID={`${rootTestId}-privacy-footer`}
                    >
                        <Text style={[styles.footerText, { color: theme.colors.text.tertiary }]}>
                            {t('browserSurface.targetSwitcher.zeroHostPermissionsFooter')}
                        </Text>
                    </View>
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create({
    container: {
        width: '100%',
        gap: 6,
    },
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    trigger: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        flexShrink: 1,
    },
    statusDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
    },
    triggerLabel: {
        fontSize: 13,
        fontWeight: '600',
    },
    groupLabel: {
        fontSize: 12,
    },
    controlBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    controlStatus: {
        fontSize: 12,
    },
    controlButton: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
    },
    controlButtonLabel: {
        fontSize: 12,
        fontWeight: '600',
    },
    menu: {
        borderRadius: 10,
        borderWidth: 1,
        overflow: 'hidden',
    },
    option: {
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 2,
    },
    optionTitle: {
        fontSize: 13,
        fontWeight: '600',
    },
    optionConsequence: {
        fontSize: 12,
    },
    footer: {
        borderTopWidth: 1,
        paddingHorizontal: 12,
        paddingVertical: 8,
    },
    footerText: {
        fontSize: 11,
    },
});
