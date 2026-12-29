import * as React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { useMachineServicesList } from '@/components/machines/services/useMachineServicesList';
import { useMachineServiceWatch } from '@/components/machines/services/useMachineServiceWatch';
import { machineServiceWatchChoices } from '@/components/machines/services/machineServicesPresentation';
import { MachineCliGlyphs } from '@/components/sessions/new/components/MachineCliGlyphs';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { PlanChecklistCard } from '@/components/systemTasks/planChecklist/PlanChecklistCard';
import { projectReportedSteps } from '@/components/systemTasks/planChecklist/projectReportedSteps';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { InlineCode } from '@/components/ui/text/InlineCode';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { hapticsSuccess } from '@/components/ui/theme/haptics';
import { Typography } from '@/constants/Typography';
import { useElapsedTime } from '@/hooks/ui/useElapsedTime';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { MachineArrivalHardening } from './MachineArrivalHardening';
import type { MachineAddTaskHandle } from './machineAddFlowStore';
import type { MachineAddArrivalNext } from './useMachineAddFlow';

/** A pushed way's page (lab add/sshp, phone-system-1109 p5-pair): its page header names the way and shows its lead. */
export type MachineAddPageLead = Readonly<{ publish: (lead: string | null) => void }>;

const MachineAddPageLeadContext = React.createContext<MachineAddPageLead | null>(null);

/** Inside a pushed way's page the pane hands its lead to the page header instead of drawing its own. */
export const MachineAddPageLeadProvider = MachineAddPageLeadContext.Provider;

/** Whether the pane header draws itself (false on a pushed way's page, where the page header shows its lead). */
export function useMachineAddPaneHeaderDrawn(): boolean {
    return React.useContext(MachineAddPageLeadContext) === null;
}

/** The pane's title and one-paragraph lead (what this way does, in the person's words). */
export function MachineAddPaneHeader(props: Readonly<{ title: string; lead: string; testID?: string }>) {
    const styles = stylesheet;
    const page = React.useContext(MachineAddPageLeadContext);
    const publish = page?.publish;
    // Before paint, so the page header's description never arrives late and pushes the page down.
    React.useLayoutEffect(() => {
        if (!publish) return undefined;
        publish(props.lead);
        return () => publish(null);
    }, [publish, props.lead]);
    if (page) return null;
    return (
        <View testID={props.testID} style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>{props.title}</Text>
            <Text style={styles.lead}>{props.lead}</Text>
        </View>
    );
}

/** The watch line's mark column: an icon's box, so the line's text starts where a row's text does after its icon. */
const WATCH_MARK_PX = 16;

function formatElapsed(ms: number): string {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The elapsed time of a wait, ticking in its own leaf so nothing else re-renders each second. */
function Elapsed(props: Readonly<{ sinceMs: number }>) {
    const styles = stylesheet;
    const elapsed = useElapsedTime(props.sinceMs);
    return <Text style={styles.elapsed}>{formatElapsed(elapsed * 1000)}</Text>;
}

/** Published docs: setting up certificate sign-in, including the files a new computer needs. */
const MTLS_GUIDE_URL = 'https://docs.happier.dev/apps/cli#try-a-client-certificate-for-a-home-03-development';

export function MachineAddApprovalNotice({ testID, openApproval }: Readonly<{ testID: string; openApproval: () => void }>) {
    useCurrentUiContextLocalCommands([{ key: testID, title: t('approvals.details'), invoke: openApproval }]);
    return <AttentionBanner testID={testID} title={t('approvals.title')} description={t('approvals.status.open')}
        action={{ label: t('approvals.details'), onPress: openApproval }} />;
}

/**
 * A remote computer's CLI cannot use this device's certificate: it joins with its own files (MTLS M3).
 * A quiet note led by its key, with the guide that explains the files (lab r2 `machines`, Command step).
 */
export function MachineCertificateFilesNote(props: Readonly<{ testID: string }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    return (
        <View testID={props.testID} style={styles.certificateNote}>
            <Icon name="key" size={14} color={theme.colors.text.secondary} />
            <View style={styles.certificateNoteText}>
                <Text variant="meta" style={styles.secondaryInk}>
                    {t('addFlows.certificateFilesNeeded')}{' '}
                    <InlineCode>happier server add …</InlineCode>{' '}
                    <InlineCode>--client-certificate …</InlineCode>{' '}
                    <InlineCode>--client-key …</InlineCode>
                </Text>
                <TextLinkButton
                    testID={`${props.testID}.guide`}
                    label={t('addFlows.certificateFilesGuide')}
                    size="meta"
                    trailingIcon="arrow-square-out"
                    onPress={() => { void requestOpenExternalUrl(MTLS_GUIDE_URL); }}
                />
            </View>
        </View>
    );
}

/**
 * "Watching for devbox on Personal Home… 0:42": the one live line while the flow waits for a machine
 * to join (lab machine-pick n-2): a spinner in the mark column, the line, its elapsed time at the end and,
 * when given, one quiet fact under it. The watch itself is the arrival owner's; this only says it is happening.
 */
export const MachineWatchLine = React.memo(function MachineWatchLine(props: Readonly<{
    testID: string;
    subject: string;
    homeName: string;
    startedAtMs: number | null;
    /** One quiet line under it: what can join and what the wait keeps ("your message stays in the composer"). */
    detail?: string | null;
}>) {
    const styles = stylesheet;
    return (
        <View testID={props.testID} style={styles.watch} accessibilityRole="text" accessibilityLiveRegion="polite">
            <View style={styles.watchMark}><ActivitySpinner size={iconMatchedSpinnerSize(WATCH_MARK_PX)} /></View>
            <View style={styles.watchCopy}>
                <View style={styles.watchTitleRow}>
                    <Text style={styles.watchText}>
                        {t('addFlows.machineWatching', { subject: props.subject, home: props.homeName })}
                    </Text>
                    {props.startedAtMs !== null ? <Elapsed sinceMs={props.startedAtMs} /> : null}
                </View>
                {props.detail ? <Text testID={`${props.testID}.detail`} style={styles.watchDetail}>{props.detail}</Text> : null}
            </View>
        </View>
    );
});

/** After a long quiet wait (the flow's timer): the likely causes, while watching goes on (lab MX "Not seeing it"). */
export const MachineNotSeeingNotice = React.memo(function MachineNotSeeingNotice(props: Readonly<{
    testID: string;
    subject: string;
    homeName: string;
}>) {
    return (
        <AttentionBanner
            testID={props.testID}
            tone="warning"
            title={t('addFlows.machineNotSeeingTitle', { subject: props.subject })}
            description={t('addFlows.machineNotSeeingBody', { home: props.homeName })}
            accessibilityLiveRegion="polite"
        />
    );
});

export type MachineAddStep = Readonly<{
    id: string;
    label: string;
    state: 'done' | 'running' | 'pending' | 'failed';
    elapsedMs: number | null;
}>;

/**
 * A running setup's steps, as the system task reports them (lab MS "setting up", MS2 "running"). Over SSH the
 * card opens with the server it is setting up and, on a phone, closes with the hold line (lab af-ssh Ip).
 */
export const MachineAddStepList = React.memo(function MachineAddStepList(props: Readonly<{
    testID: string;
    steps: readonly MachineAddStep[];
    identity?: Readonly<{ title: string; subtitle: string }> | null;
    hold?: string | null;
}>) {
    const steps = React.useMemo(() => projectReportedSteps(props.steps.map((step) => {
        const state = step.state === 'pending' ? 'upcoming' : step.state;
        return {
            key: step.id,
            title: step.label,
            state,
            ...(step.elapsedMs !== null && step.state !== 'pending' ? { meta: formatElapsed(step.elapsedMs) } : {}),
        };
    })), [props.steps]);
    const styles = stylesheet;
    const { theme } = useUnistyles();
    return (
        <View style={styles.steps}>
            {props.identity ? (
                <View testID={`${props.testID}.identity`} style={styles.identity}>
                    <Icon name="hard-drives" size={22} color={theme.colors.text.secondary} />
                    <View style={styles.cardCopy}>
                        <Text style={styles.cardName} numberOfLines={1}>{props.identity.title}</Text>
                        <Text style={styles.cardFact} numberOfLines={1}>{props.identity.subtitle}</Text>
                    </View>
                </View>
            ) : null}
            <PlanChecklistCard testID={props.testID} phase="execute" {...steps} />
            {props.hold ? (
                <View testID={`${props.testID}.hold`} style={styles.hold}>
                    <Icon name="device-mobile" size={16} color={theme.colors.text.secondary} />
                    <Text style={styles.holdText}>{props.hold}</Text>
                </View>
            ) : null}
        </View>
    );
});

export type MachineAddFailure = Readonly<{
    title: string;
    body: string;
    details: string | null;
    /** The Account's Machine places are all taken: the way on is to free one, then Retry. */
    onFreePlace?: (() => void) | null;
}>;

/**
 * A setup that stopped: the cause and one recovery, where the eye already is; the inputs stay as they
 * were (lab MS "failed", MX "sign-in refused"). Same notice as every other failure in the app.
 */
export const MachineAddFailureNotice = React.memo(function MachineAddFailureNotice(props: Readonly<{
    testID: string;
    failure: MachineAddFailure;
    onRetry?: () => void;
    secondary?: Readonly<{ label: string; onPress: () => void }> | null;
}>) {
    const { onFreePlace } = props.failure;
    const retry = props.onRetry ? { label: t('common.retry'), onPress: props.onRetry, testID: `${props.testID}.retry` } : null;
    return (
        <AttentionBanner
            testID={props.testID}
            tone="warning"
            title={props.failure.title}
            description={props.failure.body}
            details={props.failure.details ? [props.failure.details] : undefined}
            announce="alert"
            action={onFreePlace ? { label: t('planLimit.freePlace'), onPress: onFreePlace, testID: `${props.testID}.freePlace` } : retry}
            secondaryAction={onFreePlace ? retry : props.secondary ? { ...props.secondary, testID: `${props.testID}.secondary` } : null}
        />
    );
});

export function useMachineArrivalAction(
    next: MachineAddArrivalNext,
    onUseMachine: (machine: Readonly<{ machineId: string; serverId: string }>) => void,
) {
    const router = useRouter();
    return React.useCallback((machine: Readonly<{ machineId: string; serverId: string }>) => {
        if (next === 'machine') {
            router.push(machinePageHref({ door: 'settings', target: machine, tab: { id: 'services' } }) as never);
        } else {
            onUseMachine(machine);
        }
    }, [next, onUseMachine, router]);
}

/**
 * The machine that just joined (lab MX 3, the Git SX grammar): one quiet success line, the machine's card
 * with one soft ring, and the next step. Phones get one light success haptic.
 */
export const MachineArrivedCard = React.memo(function MachineArrivedCard(props: Readonly<{
    testID: string;
    machineId: string;
    serverId: string;
    name: string;
    facts: string;
    remoteHostSaveFailure?: MachineAddTaskHandle['remoteHostSaveFailure'];
    /** Where continuing takes the person (the add flow decides from where they started); absent, Start a session. */
    next?: MachineAddArrivalNext;
    hardeningOffer?: React.ReactNode;
    /**
     * `flow`: inside a flow sheet (lab machine-pick n-3): the line is plain text, and Use and Add another are the
     * sheet footer's, so the card draws no buttons of its own.
     */
    presentation?: 'page' | 'flow';
    onStartSession: () => void;
    onAddAnother: () => void;
}>) {
    const styles = stylesheet;
    // The arrival line (ruling 08:07Z): what the first successful read of this Machine found, said here and nowhere else.
    const { rows, firstInventoryCount } = useMachineServicesList({ serverId: props.serverId, machineId: props.machineId, active: true });
    const { discovery } = useMachineServiceWatch({ serverId: props.serverId, machineId: props.machineId, active: true });
    const arrivalCount = React.useMemo(() => {
        if (firstInventoryCount === null) return null;
        if (discovery.kind === 'listed') {
            const unwatched = machineServiceWatchChoices(discovery.candidates, rows ?? []).filter((choice) => !choice.watched).length;
            const total = firstInventoryCount + unwatched;
            if (total > 0 || discovery.failures.length === 0) return total;
            return null;
        }
        if (discovery.kind === 'unavailable') {
            return firstInventoryCount > 0 ? firstInventoryCount : null;
        }
        return firstInventoryCount > 0 ? firstInventoryCount : null;
    }, [discovery, firstInventoryCount, rows]);
    const next = props.next ?? 'session';
    const { machineId, serverId } = props;
    const continueWithMachine = useMachineArrivalAction(next, props.onStartSession);
    const continueArrival = () => continueWithMachine({ machineId, serverId });
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const ring = useSharedValue(reducedMotion ? 0 : 1);
    React.useEffect(() => {
        void hapticsSuccess();
        if (!reducedMotion) ring.value = withTiming(0, { duration: 900 });
    }, [reducedMotion, ring]);
    const ringStyle = useAnimatedStyle(() => ({ opacity: ring.value * 0.6 }));
    const inFlow = props.presentation === 'flow';
    const foundServices = arrivalCount === null ? undefined : t('addFlows.machineFoundServices', { count: arrivalCount });

    const saveWarning = props.remoteHostSaveFailure
        ? `${t('setupOnboarding.remoteHosts.saveHostTitle')} · ${t('errors.operationFailed')}`
        : undefined;
    const reason = [foundServices, saveWarning].filter(Boolean).join(' · ');

    return (
        <View testID={props.testID} style={styles.arrived}>
            {inFlow ? (
                <View testID={`${props.testID}.line`} style={styles.flowLine} accessibilityRole="text" accessibilityLiveRegion="polite">
                    <Text style={styles.flowTitle}>{t('addFlows.machineArrived', { machine: props.name })}</Text>
                    {reason ? <Text style={styles.cardFact}>{reason}</Text> : null}
                </View>
            ) : <SurfaceStateCard
                testID={`${props.testID}.line`}
                kind="success"
                size="line"
                title={t('addFlows.machineArrived', { machine: props.name })}
                reason={reason || undefined}
                accessibilitySemantics="status"
            />}
            <View style={styles.cardFrame}>
                <Animated.View pointerEvents="none" style={[styles.ring, { borderColor: theme.colors.status.connected }, ringStyle]} />
                <SurfaceCard testID={`${props.testID}.card`} padding="sm">
                    <View style={[styles.cardRow, inFlow ? styles.flowCardRow : null]}>
                        <Icon name="desktop" size={inFlow ? 18 : 22} color={theme.colors.text.secondary} />
                        <View style={styles.cardCopy}>
                            <Text style={inFlow ? styles.flowTitle : styles.cardName} numberOfLines={1}>{props.name}</Text>
                            {/* The arrived Machine is online: its facts through the one inline Status (UI refinements 2026-11-15). */}
                            <InlineStatus tone="success" label={props.facts} />
                        </View>
                        {inFlow ? null : <MachineCliGlyphs machineId={props.machineId} serverId={props.serverId} isOnline />}
                    </View>
                </SurfaceCard>
            </View>
            {props.hardeningOffer ?? <MachineArrivalHardening
                key={JSON.stringify([serverId, machineId])}
                testID={`${props.testID}.hardening`}
                machineId={machineId}
                serverId={serverId}
                machineName={props.name}
            />}
            {inFlow ? null : <View style={styles.actions}>
                {next === 'session' ? <RoundButton
                    testID={`${props.testID}.startSession`}
                    size="small"
                    title={t('addFlows.machineStartSession', { machine: props.name })}
                    onPress={continueArrival}
                /> : <RoundButton
                    testID={`${props.testID}.continue`}
                    size="small"
                    title={t(next === 'picker' ? 'addFlows.machineUse' : 'addFlows.machineOpen', { machine: props.name })}
                    onPress={continueArrival}
                />}
                <RoundButton
                    testID={`${props.testID}.addAnother`}
                    size="small"
                    display="inverted"
                    title={t('addFlows.machineAddAnother')}
                    leading={<Icon name="plus" size={14} color={theme.colors.text.primary} />}
                    onPress={props.onAddAnother}
                />
            </View>}
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    header: {
        gap: theme.space.s6,
        paddingRight: 28,
    },
    title: {
        ...Typography.variant('heading'),
        lineHeight: 24,
        color: theme.colors.text.primary,
    },
    lead: {
        ...Typography.default(),
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text.secondary,
    },
    watch: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s12,
    },
    // The spinner centred on the line's first row (the label role's line).
    watchMark: {
        width: WATCH_MARK_PX,
        alignItems: 'center',
        minHeight: Typography.variant('label').lineHeight,
        justifyContent: 'center',
    },
    watchCopy: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    watchTitleRow: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s12,
    },
    watchText: {
        flex: 1,
        minWidth: 0,
        ...Typography.variant('label'),
        color: theme.colors.text.primary,
    },
    watchDetail: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    certificateNote: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s6,
    },
    certificateNoteText: {
        flex: 1,
        minWidth: 0,
        alignItems: 'flex-start',
        gap: theme.space.s2,
    },
    secondaryInk: {
        color: theme.colors.text.secondary,
    },
    elapsed: {
        ...Typography.variant('meta'),
        fontVariant: ['tabular-nums'],
        color: theme.colors.text.tertiary,
    },
    steps: {
        borderRadius: 10,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
        overflow: 'hidden',
        paddingHorizontal: theme.space.s12,
    },
    identity: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s4,
    },
    hold: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: theme.space.s10,
        marginBottom: theme.space.s12,
        padding: theme.space.s12,
        borderRadius: theme.borderRadius.md,
        backgroundColor: theme.colors.surface.inset,
    },
    holdText: {
        flex: 1,
        minWidth: 0,
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
    arrived: {
        gap: theme.space.s12,
    },
    cardFrame: {
        position: 'relative',
    },
    // The line, then the machine a step further down than the rest of the arrival (lab n-3: 16 over 12).
    flowLine: {
        gap: theme.space.s4,
        paddingBottom: theme.space.s4,
    },
    flowCardRow: {
        gap: theme.space.s16,
    },
    flowTitle: {
        ...Typography.variant('label'),
        color: theme.colors.text.primary,
    },
    ring: {
        position: 'absolute',
        top: -3,
        left: -3,
        right: -3,
        bottom: -3,
        borderRadius: 14,
        borderWidth: 3,
    },
    cardRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s12,
    },
    cardCopy: {
        flex: 1,
        minWidth: 0,
        gap: theme.space.s2,
    },
    cardName: {
        ...Typography.variant('heading'),
        color: theme.colors.text.primary,
    },
    cardFact: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s8,
    },
}));
