import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

export type ConnectedServiceSetupMethod = Readonly<{
    id: string;
    title: string;
    recommended: boolean;
}>;

/**
 * The inside of a setup panel for one service: the ways to sign in (the recommended one first and
 * selected by default), then its Ready action or running flow — the code to enter, the steps to paste back, or the
 * key to paste — with its waiting, failure and recovery states from the controller.
 */
export function ConnectedServiceSetupFlowBody(props: Readonly<{
    state: 'ready' | 'preparing' | 'chooseMachine' | 'unknownService';
    methods?: readonly ConnectedServiceSetupMethod[];
    activeMethodId?: string | null;
    methodsDisabled?: boolean;
    onSelectMethod?: (methodId: string) => void;
    flow?: React.ReactNode;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    if (props.state === 'chooseMachine') {
        return (
            <SurfaceStateCard
                testID="connected-service-setup:choose-machine"
                size="line"
                kind="unavailable"
                title={t('connectedServicesSettings.setupChooseMachine')}
            />
        );
    }
    if (props.state === 'unknownService') {
        return (
            <SurfaceStateCard
                testID="connected-service-setup:unknown-service"
                size="line"
                kind="unavailable"
                title={t('connectedServices.detail.unknownService')}
            />
        );
    }
    const methods = props.methods ?? [];
    const activeMethodId = props.activeMethodId && methods.some((method) => method.id === props.activeMethodId)
        ? props.activeMethodId
        : methods[0]?.id ?? null;
    // One method draws no control; two or three are one segmented choice; more are choice rows, the chosen one
    // holding its flow in place (FLOW-GRAMMAR-DECISIONS-1203, Choices).
    const asRows = methods.length > 3;
    const flow = props.state === 'preparing' || !props.flow ? (
        <SurfaceStateCard
            testID="connected-service-setup:preparing"
            size="line"
            kind="loading"
            title={t('connectedServices.deviceAuth.preparing')}
        />
    ) : props.flow;
    return (
        <View style={styles.body} testID="connected-service-setup:flow">
            {methods.length > 1 && activeMethodId ? (
                <HappierField label={t('connectedServicesSettings.setupHowToSignIn')} theme={pluginTheme}>
                    {asRows ? (
                        <HappierRadioChoiceList
                            presentation="rows"
                            theme={pluginTheme}
                            testIDPrefix="connected-service-setup:method"
                            accessibilityLabel={t('connectedServicesSettings.setupHowToSignIn')}
                            disabled={props.methodsDisabled}
                            options={methods.map((method) => ({
                                id: method.id,
                                title: method.title,
                                tag: method.recommended ? t('connectedServicesSettings.methodRecommended') : undefined,
                                // The selected method's own first step is its flow, opened in its row.
                                detail: method.id === activeMethodId ? <View style={styles.rowFlow}>{flow}</View> : undefined,
                            }))}
                            value={activeMethodId}
                            onChange={(id) => props.onSelectMethod?.(id)}
                        />
                    ) : (
                        <SegmentedTabBar
                            role="radiogroup"
                            testIDPrefix="connected-service-setup:method"
                            accessibilityLabel={t('connectedServicesSettings.setupHowToSignIn')}
                            labelSize="field"
                            segmentSizing="equal"
                            tabs={methods.map((method) => ({ id: method.id, label: method.title }))}
                            activeTabId={activeMethodId}
                            disabled={props.methodsDisabled}
                            onSelectTab={(id) => props.onSelectMethod?.(id)}
                        />
                    )}
                </HappierField>
            ) : null}
            {/* The selected method's own first step is the flow (its form, or its one start action); there is
                no generic Continue between choosing a way and seeing it. */}
            {asRows && methods.length > 1 && activeMethodId ? null : flow}
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s16,
    },
    rowFlow: {
        paddingTop: theme.space.s12,
    },
}));

export type ConnectedServiceSetupFlowAction = Readonly<{
    testID: string;
    label: string;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
    /** The action leaves Happier (a browser sign-in): the pill carries the open-outside mark. */
    opensOutside?: boolean;
}>;

/**
 * A browser sign-in's first step (lab journey-deploy A2b): the service's mark, where the person goes,
 * what they do there and that they come back. The footer's primary carries the same words.
 */
export function ConnectedServiceBrowserHandoff(props: Readonly<{
    mark: React.ReactNode;
    title: string;
    description: string;
}>) {
    return (
        <ItemGroup header="none">
            <Item
                testID="connected-service-setup:browser-handoff"
                icon={props.mark}
                title={props.title}
                subtitle={props.description}
                subtitleLines={0}
                showChevron={false}
            />
        </ItemGroup>
    );
}

/** A sign-in flow's actions, handed to a host that draws them in its own footer. */
export type ConnectedServiceSetupFooter = Readonly<{
    cancel: (() => void) | null;
    primary: ConnectedServiceSetupFlowAction | null;
}>;

/**
 * A host with a footer of its own (the Connect sheet's frame) takes the flow's actions there: the flow publishes
 * them while it shows, and retracts them when it goes. Without a host the actions draw under the flow.
 */
export const ConnectedServiceSetupFooterSlot = React.createContext<((footer: ConnectedServiceSetupFooter | null) => void) | null>(null);

/**
 * A sign-in flow's footer in a setup panel: one row with where what you enter is kept on the leading edge and
 * secondary Cancel (local: the panel steps back at once) beside the step's one primary on the trailing edge.
 * A phone is too narrow for both, so the note takes its own line above the actions (UI refinements 11-19).
 */
export function ConnectedServiceSetupFlowActions(props: Readonly<{
    /** What the primary will do, in one sentence, before it (a browser or code sign-in, D5). */
    description?: string;
    onCancel?: () => void;
    primary?: ConnectedServiceSetupFlowAction;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const publish = React.useContext(ConnectedServiceSetupFooterSlot);
    const latest = React.useRef(props);
    latest.current = props;
    // What the footer shows; handlers read the latest props, so a re-render with new closures publishes nothing.
    const shown = publish ? JSON.stringify([Boolean(props.onCancel), props.primary ? [props.primary.testID, props.primary.label,
        Boolean(props.primary.disabled), Boolean(props.primary.loading), Boolean(props.primary.opensOutside)] : null]) : null;
    React.useLayoutEffect(() => {
        if (!publish) return;
        const primary = latest.current.primary;
        publish({
            cancel: latest.current.onCancel ? () => latest.current.onCancel?.() : null,
            primary: primary ? { ...primary, onPress: () => latest.current.primary?.onPress() } : null,
        });
    }, [publish, shown]);
    React.useLayoutEffect(() => (publish ? () => publish(null) : undefined), [publish]);
    if (publish) {
        return props.description ? <Text style={flowActionStyles.description}>{props.description}</Text> : null;
    }
    return (
        <View style={flowActionStyles.footer}>
            {props.description ? <Text style={flowActionStyles.description}>{props.description}</Text> : null}
            <View style={phone ? flowActionStyles.barPhone : flowActionStyles.bar}>
                <View style={phone ? flowActionStyles.trust : [flowActionStyles.trust, flowActionStyles.trustLead]}>
                    <Icon name="lock" size={14} color={theme.colors.text.secondary} />
                    <Text style={flowActionStyles.trustText}>{t('connectedServicesSettings.setupTrust')}</Text>
                </View>
                <View style={flowActionStyles.row}>
                    {props.onCancel ? (
                        <RoundButton
                            testID="connected-account-setup:cancel"
                            size="small"
                            display="inverted"
                            title={t('common.cancel')}
                            onPress={props.onCancel}
                        />
                    ) : null}
                    {props.primary ? (
                        <RoundButton
                            testID={props.primary.testID}
                            size="small"
                            leading={props.primary.opensOutside
                                ? <Icon name="arrow-up-right" size={14} color={theme.colors.button.primary.tint} /> : undefined}
                            title={props.primary.label}
                            disabled={props.primary.disabled}
                            loading={props.primary.loading}
                            onPress={props.primary.onPress}
                        />
                    ) : null}
                </View>
            </View>
        </View>
    );
}

const flowActionStyles = StyleSheet.create((theme) => ({
    footer: {
        gap: theme.space.s16,
    },
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s16,
    },
    barPhone: {
        gap: theme.space.s12,
    },
    trust: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s6,
    },
    trustLead: {
        flex: 1,
        minWidth: 0,
    },
    description: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    trustText: {
        flex: 1,
        minWidth: 0,
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    row: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        alignItems: 'center',
        gap: theme.space.s8,
    },
}));
