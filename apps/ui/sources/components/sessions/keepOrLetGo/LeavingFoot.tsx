import * as React from 'react';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { reanimatedMotionTokens as motionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { HAPPIER_TERMS_OF_SALE_URL } from '@/constants/legalUrls';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useHomeSentenceLabel } from '@/components/settings/server/homeDisplayName';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useServerFeaturesRuntimeSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { isDirectHomeCopy } from '@/sync/domains/session/retention/directHomeCopies';
import { readLeavingSessionPolicy, useLeavingSessionsValue, type LeavingSessionsEntry } from '@/sync/domains/session/retention/leavingSessionsResource';
import { useLeavingFootDismissal, writeLeavingFootDismissal } from '@/sync/domains/session/retention/leavingFootDismissal';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useMachineListForServerSelection, useSessionListRowsByServerId, type SessionListRowChanges } from '@/sync/store/hooks';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import { formatLeavingDate } from './keepOrLetGoCopy';
import { dismissLeavingNotice } from './keepOrLetGoActions';
import { useLeavingSessionsView } from './leavingSessionsView';

// The sheets bring export and every Action with them, so they load when they are opened.
const showHomeCopiesSheet = () => fireAndForget(import('./HomeCopiesSheet').then(sheet => sheet.showHomeCopiesSheet()),
    { tag: 'LeavingFoot.homeCopies' });
const showKeepOrLetGoSheet = () => fireAndForget(import('./KeepOrLetGoSheet').then(sheet => sheet.showKeepOrLetGoSheet()),
    { tag: 'LeavingFoot.keepOrLetGo' });

/** The notice's own gap to the bottom of the column, or to the phone's floating tab bar. */
const FOOT_BOTTOM_GAP_PX = 12;

const stylesheet = StyleSheet.create((theme) => ({
    well: {
        marginHorizontal: 12,
        marginTop: 8,
        paddingVertical: 10,
        paddingLeft: 14,
        paddingRight: 8,
        borderRadius: 14,
        backgroundColor: theme.colors.surface.inset,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    text: {
        flex: 1,
        minWidth: 0,
        gap: 2,
    },
    title: {
        ...Typography.variant('label', 'semiBold'),
        color: theme.colors.text.primary,
    },
    detail: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
    },
}));

/**
 * Rises 8 px with a fade, once per batch (the caller keys it); a fade alone with reduced motion. It rests above
 * the phone's floating tab bar, which would otherwise cover its controls.
 */
function FootArrival(props: Readonly<{ children: React.ReactNode; style: React.ComponentProps<typeof View>['style']; testID: string }>) {
    const reducedMotion = useReducedMotionPreference();
    const clearance = useFloatingChromeClearance();
    const progress = useSharedValue(0);
    React.useEffect(() => {
        progress.value = withTiming(1, { duration: motionTokens.durationMs.base, easing: motionTokens.easing.standard });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const animatedStyle = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ translateY: reducedMotion ? 0 : (1 - progress.value) * 8 }],
    }));
    return (
        <Animated.View testID={props.testID} style={[props.style, { marginBottom: FOOT_BOTTOM_GAP_PX + clearance }, animatedStyle]}>
            {props.children}
        </Animated.View>
    );
}

const MachineLeavingFoot = React.lazy(() => import('./MachineLeavingFoot'));
const selectLeavingRetentionDays = (entry: LeavingSessionsEntry) => entry.data?.rule.retentionDays;
const selectAccountRetentionDays = (entry: AccountPlanEntry) => entry.data?.limits.sessionRetentionDays;

function selectKeptDeparturePublications(machines: readonly Machine[]): string {
    return JSON.stringify(machines.flatMap(machine => {
        const dueAt = machine.metadata?.keptDueAtMs;
        return canManageMachine(machine) && typeof dueAt === 'number' ? [[machine.id, dueAt]] : [];
    }));
}

function LocalHistoryLeavingFoot({ serverId }: Readonly<{ serverId: string }>) {
    const publications = useMachineListForServerSelection(serverId, selectKeptDeparturePublications);
    const machines = React.useMemo((): [string, number][] => JSON.parse(publications), [publications]);
    const readNextNotice = React.useCallback((now: number) => {
        let next: number | null = null;
        for (const [, dueAt] of machines) {
            if (dueAt > now && (next === null || dueAt < next)) next = dueAt;
        }
        return next;
    }, [machines]);
    const now = useSessionListRuntimeDeadlineNowMs(readNextNotice, machines.length > 0);
    if (!machines.length) return null;
    return (
        <React.Suspense fallback={null}>
            {machines.map(([machineId, dueAt]) => dueAt <= now && <MachineLeavingFoot key={machineId}
                machineId={machineId} serverId={serverId} dueAt={dueAt} render={renderMachineFoot} />)}
        </React.Suspense>
    );
}

type SessionRowsByServerId = ReturnType<typeof useSessionListRowsByServerId>;

/** Whether any listed Session has a copy 0.2 left. After the first look, only changed rows are read again. */
function createHomeCopySelector() {
    let known = new Set<string>();
    return (rowsByServerId: SessionRowsByServerId, changes: SessionListRowChanges | null): boolean => {
        const next = changes ? new Set(known) : new Set<string>();
        for (const rows of Object.values(rowsByServerId)) {
            for (const id of changes ? changes.sessionIds : Object.keys(rows)) {
                const row = rows[id];
                if (row && isDirectHomeCopy(row)) next.add(id);
                else next.delete(id);
            }
        }
        known = next;
        return known.size > 0;
    };
}

/** Told once, to a person who comes from 0.2: their "Direct" Sessions also have a copy on this Home. */
function HomeCopiesFoot({ serverId }: Readonly<{ serverId: string }>) {
    const [selectHasCopies] = React.useState(createHomeCopySelector);
    const hasCopies = useSessionListRowsByServerId([serverId], selectHasCopies);
    const home = useHomeSentenceLabel(getServerProfileById(serverId));
    if (!hasCopies) return <LocalHistoryLeavingFoot serverId={serverId} />;
    return (
        <FootArrival testID="home-copies-foot" style={stylesheet.well}>
            <View style={stylesheet.text}>
                <Text style={stylesheet.detail}>{t('keepOrLetGo.homeCopies.foot', { home })}</Text>
            </View>
            <RoundButton size="small" display="inverted" title={t('keepOrLetGo.review')}
                onPress={showHomeCopiesSheet} testID="home-copies-foot-review" />
            <IconButton variant="plain" iconName="x" size={24} accessibilityLabel={t('keepOrLetGo.dismiss')}
                onPress={() => writeLeavingFootDismissal(serverId, { homeCopies: true })} testID="home-copies-foot-dismiss" />
        </FootArrival>
    );
}

export const LeavingFoot = React.memo(function LeavingFoot() {
    const styles = stylesheet;
    const view = useLeavingSessionsView();
    const activeServer = useActiveServerSnapshot();
    const serverId = activeServer.serverId;
    const dismissal = useLeavingFootDismissal(serverId);
    const features = useServerFeaturesRuntimeSnapshot();
    const policy = readLeavingSessionPolicy(features);
    const leavingRetentionDays = useLeavingSessionsValue(selectLeavingRetentionDays);
    const plans = features.status === 'ready' ? readServerEnabledBit(features.features, 'plans') : null;
    const policyStartsAt = policy?.sessions.mode === 'remove_cloud_copy'
        && dismissal?.policyStartsAt !== policy.startsAt ? policy.startsAt : undefined;
    const readPolicyDeadline = React.useCallback((now: number) =>
        policyStartsAt !== undefined && policyStartsAt > now ? policyStartsAt : null, [policyStartsAt]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(readPolicyDeadline, policyStartsAt !== undefined);
    const showPolicy = policyStartsAt !== undefined && nowMs < policyStartsAt;
    const accountRetentionDays = useAccountPlan(selectAccountRetentionDays, {
        enabled: plans === true && showPolicy && leavingRetentionDays === undefined && view === null,
    });

    const showLeaving = view !== null
        && !(view.batchId ? dismissal?.batchId === view.batchId
            : dismissal?.leavingThrough !== undefined && dismissal.leavingThrough >= view.newestLeavesAt);
    const dismissLabel = t('keepOrLetGo.dismiss');

    if (showLeaving) {
        const newestLeavesAt = view.newestLeavesAt;
        return (
            <FootArrival key={`leaving:${newestLeavesAt}`} testID="leaving-foot" style={styles.well}>
                <View style={styles.text}>
                    <Text style={styles.title} numberOfLines={1}>
                        {t('keepOrLetGo.footLeavingTitle', { count: view.count })}
                    </Text>
                    {view.soonestLeavesAt === null ? null : <Text style={styles.detail} numberOfLines={1}>
                        {t('keepOrLetGo.footLeavingDetail', { date: formatLeavingDate(view.soonestLeavesAt, nowMs) })}
                    </Text>}
                </View>
                <RoundButton
                    size="small"
                    display="inverted"
                    title={t('keepOrLetGo.review')}
                    onPress={showKeepOrLetGoSheet}
                    testID="leaving-foot-review"
                />
                <IconButton
                    variant="plain"
                    iconName="x"
                    size={24}
                    accessibilityLabel={dismissLabel}
                    onPress={() => dismissLeavingNotice(serverId, { through: newestLeavesAt, batchId: view.batchId })}
                    testID="leaving-foot-dismiss"
                />
            </FootArrival>
        );
    }

    if (showPolicy && policy?.sessions.mode === 'remove_cloud_copy') {
        const isCloud = isHappierCloudServerUrl(activeServer.serverUrl);
        const serverName = isCloud ? 'Happier Cloud' : getServerProfileById(serverId)?.name || activeServer.serverUrl;
        const date = formatLeavingDate(policyStartsAt, nowMs);
        const days = leavingRetentionDays ?? (plans === true ? accountRetentionDays : undefined)
            ?? (plans === false ? policy.sessions.inactivityDays : undefined);
        return (
            <FootArrival key={`policy:${policyStartsAt}`} testID="leaving-foot-policy" style={styles.well}>
                <View style={styles.text}>
                    <Text style={styles.detail}>
                        {days === undefined
                            ? t('keepOrLetGo.policyFootUnknownPeriod', { date, serverName })
                            : t('keepOrLetGo.policyFoot', { date, days, serverName })}
                    </Text>
                </View>
                {isCloud ? <RoundButton size="small" display="inverted" title={t('keepOrLetGo.learnMore')}
                    onPress={() => fireAndForget(openExternalUrl(HAPPIER_TERMS_OF_SALE_URL), { tag: 'LeavingFoot.learnMore' })}
                    testID="leaving-foot-learn-more" /> : null}
                <IconButton variant="plain" iconName="x" size={24} accessibilityLabel={dismissLabel}
                    onPress={() => dismissLeavingNotice(serverId, { policyStartsAt })}
                    testID="leaving-foot-policy-dismiss" />
            </FootArrival>
        );
    }

    return dismissal?.homeCopies ? <LocalHistoryLeavingFoot serverId={serverId} /> : <HomeCopiesFoot serverId={serverId} />;
});

function renderMachineFoot(count: number | null, machineName: string | null, onReview?: () => void, onRetry?: () => void) {
    return (
        <FootArrival testID="local-history-leaving-foot" style={stylesheet.well}>
            <View style={stylesheet.text}>
                <Text style={stylesheet.title} numberOfLines={1}>
                    {count === null ? t('machineStorage.localHistory.dueOfflineTitle') : t('machineStorage.localHistory.dueCount', { count })}
                </Text>
                {machineName ? <Text style={stylesheet.detail} numberOfLines={1}>{machineName}</Text> : null}
            </View>
            {onReview ? <RoundButton size="small" display="inverted" title={t('keepOrLetGo.review')}
                testID="local-history-leaving-foot-review" onPress={onReview} /> : null}
            {onRetry ? <RoundButton size="small" display="inverted" title={t('machineStorage.tryAgain')}
                testID="local-history-leaving-foot-retry" onPress={onRetry} /> : null}
        </FootArrival>
    );
}
