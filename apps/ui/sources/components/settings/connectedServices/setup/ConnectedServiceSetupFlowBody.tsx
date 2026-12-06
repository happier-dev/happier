import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HAPPIER_SEGMENTED_METRICS,
    HappierField,
    HappierRadioChoiceList,
    HappierSegmentedChoice,
    HappierText,
    resolveHappierTextStepStyle,
} from '@happier-dev/plugin-ui/presentation';
import { useOptionalHappierUiTypography } from '@happier-dev/plugin-ui/environment';

import { useHappierSegmentedChoiceColors, usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

export type ConnectedServiceSetupMethod = Readonly<{
    id: string;
    title: string;
    /** How the method works, in one sentence ("Enter a short code on another device"), from the method's title owner. */
    description?: string;
    /** Its title alone does not tell it apart (a code sign-in): the choice is listed with every sentence. */
    descriptionNeeded?: boolean;
    /** Its glyph in a choice row: where the sign-in goes, or what it reads. */
    icon?: IconName;
    /**
     * It is the one other way of a pair that reads as a method and its fallback, named as the link that switches to it
     * ("Paste a token instead"), from the method's title owner; absent where the pair are peers.
     */
    switchLabel?: string;
}>;

/**
 * Set inside a method's choice row, which already says how the method works: the flow it holds does not say it again
 * (a browser hand-off card, a code sign-in's lead line).
 */
const MethodDescribedByRow = React.createContext(false);

/**
 * The method control's shape (lab coherence-map-r2 "One body, three method shapes", JOURNEYS-A-ACCEPT-1204 fix 3, UI
 * SYSTEM ORCH ruling 12-04 02:18Z): choice rows, each with its sentence, when a method needs its sentence to be told
 * apart (ChatGPT's code sign-in), when there are four or more, or when a label would not fit its segment at the
 * sheet's width (a phone); otherwise one segmented choice of the few bare labels (Claude and Gemini on a wide sheet).
 * `labelsFit` is null until the labels are measured, when the bare labels are assumed to fit.
 */
function methodsAsRows(methods: readonly ConnectedServiceSetupMethod[], labelsFit: boolean | null): boolean {
    return methods.length > 3 || labelsFit === false || methods.some((method) => method.descriptionNeeded === true);
}

/**
 * A method and its fallback (a browser sign-in and a pasted token; Providers ORCH ruling 5, lab credentials crConnect
 * triageWait): the chosen one's flow and one quiet link under it to the other, at every width; never a choice control.
 */
function alternateOf(methods: readonly ConnectedServiceSetupMethod[], activeMethodId: string | null): ConnectedServiceSetupMethod | null {
    if (methods.length !== 2 || methods.some((method) => !method.switchLabel)) return null;
    return methods.find((method) => method.id !== activeMethodId) ?? null;
}

/** A segment's label at its chosen weight, the widest it is drawn (the segmented control's own label step). */
function useSegmentLabelStyle() {
    const typography = useOptionalHappierUiTypography();
    return resolveHappierTextStepStyle({
        fontSize: HAPPIER_SEGMENTED_METRICS.labelFontSizePx.default,
        lineHeight: HAPPIER_SEGMENTED_METRICS.labelSlotPx.default,
        weight: HAPPIER_SEGMENTED_METRICS.labelActiveEmphasis,
    }, typography);
}

/**
 * Whether every label shows whole in its share of a filled segmented track as wide as the body: each label is laid
 * out once, unseen, at its natural width, against the room a segment leaves it (the track's inset and the segment's
 * narrow side padding). Null until both are known.
 */
function useSegmentLabelsFit(labels: readonly string[]): Readonly<{ fit: boolean | null; onBodyLayout: (width: number) => void; measurers: React.ReactNode }> {
    const labelStyle = useSegmentLabelStyle();
    const [available, setAvailable] = React.useState(0);
    const [widths, setWidths] = React.useState<Readonly<Record<string, number>>>({});
    const known = labels.every((label) => widths[label] !== undefined);
    const room = labels.length > 0
        ? (available - HAPPIER_SEGMENTED_METRICS.trackPaddingPx * 2) / labels.length - HAPPIER_SEGMENTED_METRICS.segmentPaddingTightPx * 2
        : 0;
    const fit = available > 0 && known ? labels.every((label) => (widths[label] ?? 0) <= room + 0.5) : null;
    const onBodyLayout = React.useCallback((width: number) => setAvailable((current) => current === width ? current : width), []);
    const measurers = (
        <View style={measureStyles.layer} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {labels.map((label) => (
                <HappierText key={label} numberOfLines={1} style={[labelStyle, measureStyles.label]}
                    onLayout={(event) => {
                        const width = event.nativeEvent.layout.width;
                        setWidths((current) => current[label] === width ? current : { ...current, [label]: width });
                    }}>{label}</HappierText>
            ))}
        </View>
    );
    return { fit, onBodyLayout, measurers };
}

const measureStyles = StyleSheet.create(() => ({
    // Laid out for its width only: no height, nothing seen, nothing pressed or announced.
    layer: {
        position: 'absolute',
        left: 0,
        top: 0,
        height: 0,
        overflow: 'hidden',
        opacity: 0,
        alignItems: 'flex-start',
    },
    label: {
        alignSelf: 'flex-start',
        flexShrink: 0,
    },
}));

/**
 * The inside of a setup panel for one service: the ways to sign in (the recommended one first and
 * selected by default), then its Ready action or running flow — the code to enter, the steps to paste back, or the
 * key to paste — with its waiting, failure and recovery states from the controller. A sign-in that runs on a
 * Machine names it last, as a field under the steps that refer to it (lab connect-cli "Import from").
 */
export function ConnectedServiceSetupFlowBody(props: Readonly<{
    state: 'ready' | 'preparing' | 'chooseMachine' | 'unknownService';
    methods?: readonly ConnectedServiceSetupMethod[];
    activeMethodId?: string | null;
    methodsDisabled?: boolean;
    onSelectMethod?: (methodId: string) => void;
    flow?: React.ReactNode;
    /**
     * The flow is only the method's start action, which the host draws in its footer (a browser or code sign-in before it
     * runs): a chosen row then opens only what it needs (its Machine), not an empty space.
     */
    flowIsStartAction?: boolean;
    /**
     * The Machine the chosen method runs on, as a labelled field under its steps ("Sign in on", "Import from"); the
     * controller passes it only where its host draws the Machine in the body (the Connect sheet).
     */
    machineField?: Readonly<{ label: string; control: React.ReactNode }>;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const segmentColors = useHappierSegmentedChoiceColors(theme);
    const methodTitles = (props.methods ?? []).map((method) => method.title);
    const labels = useSegmentLabelsFit(methodTitles.length > 1 && methodTitles.length < 4 ? methodTitles : NO_LABELS);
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
    const alternate = activeMethodId !== null ? alternateOf(methods, activeMethodId) : null;
    const choosing = methods.length > 1 && activeMethodId !== null && alternate === null;
    const asRows = choosing && methodsAsRows(methods, labels.fit);
    const steps = props.state === 'preparing' || !props.flow ? (
        <SurfaceStateCard
            testID="connected-service-setup:preparing"
            size="line"
            kind="loading"
            title={t('connectedServices.deviceAuth.preparing')}
        />
    ) : props.flow;
    const machineField = props.machineField ? (
        <HappierField label={props.machineField.label} theme={pluginTheme}>{props.machineField.control}</HappierField>
    ) : null;
    const flow = <>{steps}{machineField}</>;
    // A start action alone draws nothing in the body; it stays mounted (beside the rows) to hand the footer its primary.
    const idleInRow = asRows && props.flowIsStartAction === true && props.state !== 'preparing' && Boolean(props.flow);
    const label = t('connectedServicesSettings.setupHowToSignIn');
    return (
        <View style={styles.body} testID="connected-service-setup:flow"
            onLayout={(event) => labels.onBodyLayout(event.nativeEvent.layout.width)}>
            {choosing ? labels.measurers : null}
            {choosing ? (
                <HappierField label={label} theme={pluginTheme}>
                    {asRows ? (
                        <HappierRadioChoiceList
                            presentation="rows"
                            theme={pluginTheme}
                            testIDPrefix="connected-service-setup:method"
                            accessibilityLabel={label}
                            disabled={props.methodsDisabled}
                            options={methods.map((method) => ({
                                id: method.id,
                                title: method.title,
                                ...(method.icon ? { leading: <Icon name={method.icon} size={14} color={theme.colors.text.secondary} /> } : {}),
                                ...(method.description ? { description: method.description } : {}),
                                // The chosen method's own first step is its flow, opened in its row.
                                detail: method.id !== activeMethodId || idleInRow && !machineField ? undefined : (
                                    <MethodDescribedByRow.Provider value={Boolean(method.description)}>
                                        <View style={styles.rowFlow}>{idleInRow ? machineField : flow}</View>
                                    </MethodDescribedByRow.Provider>
                                ),
                            }))}
                            value={activeMethodId}
                            onChange={(id) => props.onSelectMethod?.(id)}
                        />
                    ) : (
                        <HappierSegmentedChoice
                            accessibilityLabel={label}
                            fill
                            disabled={props.methodsDisabled}
                            segments={methods.map((method) => ({
                                key: method.id,
                                label: method.title,
                                selected: method.id === activeMethodId,
                                disabled: false,
                                testID: `connected-service-setup:method:${method.id}`,
                            }))}
                            onSelect={(index) => {
                                const method = methods[index];
                                if (method && method.id !== activeMethodId) props.onSelectMethod?.(method.id);
                            }}
                            colors={segmentColors}
                        />
                    )}
                </HappierField>
            ) : null}
            {/* The selected method's own first step is the flow (its form, or its one start action); there is
                no generic Continue between choosing a way and seeing it. */}
            {asRows ? null : flow}
            {idleInRow ? (
                <MethodDescribedByRow.Provider value={Boolean(methods.find((method) => method.id === activeMethodId)?.description)}>
                    {props.flow}
                </MethodDescribedByRow.Provider>
            ) : null}
            {alternate?.switchLabel ? (
                <View style={styles.alternate}>
                    <TextLinkButton presentation="inline" size="meta" label={alternate.switchLabel}
                        testID={`connected-service-setup:method:${alternate.id}`} disabled={props.methodsDisabled}
                        onPress={() => props.onSelectMethod?.(alternate.id)} />
                </View>
            ) : null}
        </View>
    );
}

const NO_LABELS: readonly string[] = Object.freeze([]);

const stylesheet = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s16,
    },
    rowFlow: {
        // The choice row already leaves its own 12 px below the description.
        gap: theme.space.s16,
    },
    // The link keeps its own width (it starts its line); the box around it is what centres under the flow.
    alternate: {
        alignSelf: 'center',
        maxWidth: '100%',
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
 * A browser sign-in's first step: where the person goes, what they do there and that they come back, as one line of the
 * body (no box: the sheet's head already names the service). The footer's primary carries the same words. A described
 * method's row already says it.
 */
export function ConnectedServiceBrowserHandoff(props: Readonly<{ description: string }>) {
    if (React.useContext(MethodDescribedByRow)) return null;
    return <Text testID="connected-service-setup:browser-handoff" style={flowActionStyles.description}>{props.description}</Text>;
}

/** A sign-in flow's actions, handed to a host that draws them in its own footer. */
export type ConnectedServiceSetupFooter = Readonly<{
    cancel: (() => void) | null;
    /** The flow's own name for its Cancel, kept wherever the host draws it. */
    cancelTestID?: string;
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
    cancelTestID?: string;
    primary?: ConnectedServiceSetupFlowAction;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const publish = React.useContext(ConnectedServiceSetupFooterSlot);
    // A described method's row already carries its lead sentence.
    const description = React.useContext(MethodDescribedByRow) ? undefined : props.description;
    const latest = React.useRef(props);
    latest.current = props;
    // What the footer shows; handlers read the latest props, so a re-render with new closures publishes nothing.
    const shown = publish ? JSON.stringify([Boolean(props.onCancel), props.cancelTestID ?? null, props.primary ? [props.primary.testID, props.primary.label,
        Boolean(props.primary.disabled), Boolean(props.primary.loading), Boolean(props.primary.opensOutside)] : null]) : null;
    React.useLayoutEffect(() => {
        if (!publish) return;
        const primary = latest.current.primary;
        publish({
            cancel: latest.current.onCancel ? () => latest.current.onCancel?.() : null,
            ...(latest.current.cancelTestID ? { cancelTestID: latest.current.cancelTestID } : {}),
            primary: primary ? { ...primary, onPress: () => latest.current.primary?.onPress() } : null,
        });
    }, [publish, shown]);
    React.useLayoutEffect(() => (publish ? () => publish(null) : undefined), [publish]);
    if (publish) {
        return description ? <Text style={flowActionStyles.description}>{description}</Text> : null;
    }
    return (
        <View style={flowActionStyles.footer}>
            {description ? <Text style={flowActionStyles.description}>{description}</Text> : null}
            <View style={phone ? flowActionStyles.barPhone : flowActionStyles.bar}>
                <View style={phone ? flowActionStyles.trust : [flowActionStyles.trust, flowActionStyles.trustLead]}>
                    <Icon name="lock" size={14} color={theme.colors.text.secondary} />
                    <Text style={flowActionStyles.trustText}>{t('connectedServicesSettings.setupTrust')}</Text>
                </View>
                <View style={flowActionStyles.row}>
                    {props.onCancel ? (
                        <RoundButton
                            testID={props.cancelTestID ?? 'connected-account-setup:cancel'}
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
