import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { UsageAnalyticsContribution, UsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import { useSessionJobUsage, type SessionJobUsageMember } from '@/components/sessions/usage/useSessionJobUsage';
import { useConnectedAccountTargetLabels } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    readSessionPresentationInputDisplay, readSessionPresentationRecord,
} from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readOrdinarySessionListCoverageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { t } from '@/text';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { readSessionRelationRecord } from '../work/reportSubtree';
import type { useSessionArchivedReports } from '../work/useSessionArchivedReports';

import { readWorkUsed, type WorkPayer } from './workUsed';
import { WorkUsedPicture } from './WorkUsedPicture';

/** Someone who worked on the job in a Session of its own; `accountId` says whose usage it counts in. */
export type WorkUsedWorker = Readonly<{ key: string; title: string; agentId: string | null; sessionId: string; accountId: string }>;
type Total = Readonly<{ amount: number | null; bound: UsageCoverageTotalBound }>;

function describePayer(payer: WorkPayer, accountLabel: string | null): string {
    if (payer.kind === 'account') return accountLabel ?? t('stayInCharge.usedUnknownPayer');
    return t(payer.kind === 'provider' ? 'stayInCharge.usedProvider' : 'stayInCharge.usedUnknownPayer');
}

/** What one job used: the amount, and one picture from who pays to who used it. */
export function WorkUsed({ rows, workers, tokens, money, elsewhere, scope }: Readonly<{
    rows: readonly UsageAnalyticsContribution[];
    workers: readonly WorkUsedWorker[];
    tokens: Total;
    money: Total;
    /** Chats of other people in this job. Their usage is theirs and isn't in the total. */
    elsewhere: number;
    scope?: ServerAccountScope;
}>) {
    const { payers, flows } = React.useMemo(() => readWorkUsed(rows, workers), [rows, workers]);
    const accounts = useStorage(state => areServerAccountScopesEqual(state.profileScope, scope)
        ? state.profile.connectedAccountsV4 ?? NO_ACCOUNTS : NO_ACCOUNTS, PAYER_PROFILE_DEMAND);
    const labels = useConnectedAccountTargetLabels(React.useMemo(() => payers.map(({ account }) =>
        account ? accounts.find(({ ref }) => sameQualifiedConnectedAccountRef(ref, account)) ?? null : null), [accounts, payers]));
    const recorded = tokens.amount !== null || money.amount !== null;
    return <View testID="session-work-used" style={styles.body}>
        {recorded ? <View style={styles.sum}>
            <Text style={styles.amount}>{formatTokenCount(tokens.amount)}</Text>
            <View style={styles.sumWords}>
                <Text style={styles.line}>{joinHappierFacts(t('stayInCharge.usedUnit'), describeCoverage(tokens.bound))}</Text>
                <Text style={styles.line}>{money.amount === null ? t('usage.board.page.noCostFactsTitle') : joinHappierFacts(
                    t('stayInCharge.usedBilled', { amount: formatUsageCost(money.amount, 'USD') }), describeCoverage(money.bound),
                )}</Text>
            </View>
        </View> : <SurfaceStateCard testID="session-work-used-empty" size="line" kind="empty"
            title={describeCoverage(tokens.bound) ?? describeCoverage(money.bound) ?? t('stayInCharge.usedNothing')} />}
        {flows.length === 0 ? null : <WorkUsedPicture testID="session-work-used-picture" flows={flows} workers={workers}
            payers={payers.map((payer, index) => ({ key: payer.key, agentId: payer.agentId, title: describePayer(payer, labels[index] ?? null) }))} />}
        <View>
            {elsewhere > 0 ? <Text style={styles.line}>{t('stayInCharge.usedWithoutOthers', { count: elsewhere })}</Text> : null}
            <Text style={styles.line}>{t('stayInCharge.usedLate')}</Text>
        </View>
    </View>;
}

type SessionWorkUsedReadingProps = Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    workers: readonly WorkUsedWorker[];
    omitsJobMembers: boolean;
}>;

function SessionWorkUsedSheet(props: CustomModalInjectedProps & SessionWorkUsedReadingProps) {
    useModalCardChrome(props.setChrome, React.useMemo(() => ({
        kind: 'card' as const, title: t('stayInCharge.usedTitle'), phonePresentation: 'sheet' as const,
    }), []));
    const isSessionVisible = useSessionRecordingVisibility();
    // The Work source includes each visible ancestor. If recording now hides one, the captured reading is stale.
    const readingWithheld = props.workers.some(({ sessionId }) => !isSessionVisible({ sessionId, serverId: props.scope.serverId }));
    return <View style={styles.sheet}>
        {readingWithheld ? <SurfaceStateCard size="line" kind="empty" title={t('usage.board.charts.coveragePartialShort')} />
            : <SessionWorkUsedReading scope={props.scope} sessionId={props.sessionId} workers={props.workers} omitsJobMembers={props.omitsJobMembers} />}
    </View>;
}

function SessionWorkUsedReading({ scope, sessionId, workers, omitsJobMembers }: SessionWorkUsedReadingProps) {
    const members = React.useMemo(() => workers.map(({ sessionId, accountId }): SessionJobUsageMember => ({ sessionId, accountId, machineId: null })), [workers]);
    const usage = useSessionJobUsage({ ...scope, jobId: sessionId, members, omitsJobMembers });
    if (usage.settled) return <WorkUsed rows={usage.contributions ?? NO_ROWS} workers={workers} tokens={usage.tokens}
        money={usage.money} elsewhere={usage.excluded.length} scope={scope} />;
    if (usage.error) return <SurfaceStateCard testID="session-work-used-error" size="line" kind="error" title={t('usage.board.page.readFailedTitle')}
        action={{ label: t('common.retry'), onPress: () => { void usage.refresh(); } }} />;
    return <SurfaceStateCard testID="session-work-used-loading" size="line" kind="loading" title={t('common.loading')} />;
}

/** "What it used" of the Work pane's menu, for a job of the person's own with helpers in chats of their own. */
export function useSessionWorkUsedAction({
    sessionId, agentId, reportIds, scope, recordingPrivacyWithheld, archivedReports,
}: Readonly<{
    sessionId: string;
    agentId: string | null;
    reportIds: readonly string[] | undefined;
    scope: ServerAccountScope | null;
    recordingPrivacyWithheld: boolean;
    archivedReports: Pick<ReturnType<typeof useSessionArchivedReports>, 'readingMembership' | 'coverageComplete'>;
}>): ItemAction | null {
    const { readingMembership, coverageComplete } = archivedReports;
    return React.useMemo(() => {
        if (!scope || !reportIds?.length || readingMembership) return null;
        return {
            id: 'work.used', icon: 'stack', title: t('stayInCharge.usedTitle'), inlineTestID: 'session-work-more.used',
            onPress: () => {
                const { sessions, sessionListRowsByServerId } = getStorage().getState();
                const workers = [sessionId, ...reportIds].map((id, index): WorkUsedWorker => {
                    const relation = readSessionRelationRecord(sessions, id, scope.serverId, sessionListRowsByServerId);
                    const record = relation ? readSessionPresentationRecord(relation) : undefined;
                    // Only admitted owner access qualifies a member for the viewer's Usage.
                    const accountId = record && isSessionAccessOwner(record.access ?? null, record.accessLevel)
                        ? record.owner ?? scope.accountId : '';
                    if (index === 0) return { key: 'lead', title: t('stayInCharge.usedLeading'), agentId, sessionId: id, accountId };

                    const display = relation && accountId === scope.accountId ? readSessionPresentationInputDisplay(relation) : null;
                    return {
                        key: `session:${id}`,
                        title: sessionDisplayTitle(display) ?? t('session.untitled'),
                        agentId: display ? readSessionPresentationAgentId(display) : null,
                        sessionId: id,
                        accountId,
                    };
                });
                const omitsJobMembers = recordingPrivacyWithheld || !coverageComplete
                    || readOrdinarySessionListCoverageForHome(scope.serverId) !== 'complete';
                Modal.show({ component: SessionWorkUsedSheet, props: { scope, sessionId, workers, omitsJobMembers } });
            },
        };
    }, [agentId, coverageComplete, recordingPrivacyWithheld, readingMembership, reportIds, scope, sessionId]);
}

function describeCoverage(bound: UsageCoverageTotalBound): string | null {
    switch (bound) {
        case 'at_least': return t('usage.board.page.atLeast');
        case 'partial': return t('usage.board.charts.coveragePartialShort');
        case 'unknown': return t('usage.board.sources.coverageUnknown');
        case 'exact': return null;
    }
}

const PAYER_PROFILE_DEMAND = { profileScope: true, profile: ['connectedAccountsV4'] } as const;
const NO_ROWS: readonly UsageAnalyticsContribution[] = Object.freeze([]);
const NO_ACCOUNTS: readonly QualifiedConnectedAccountProfileV4[] = Object.freeze([]);

const styles = StyleSheet.create(theme => ({
    sheet: { padding: theme.space.s16 },
    body: { gap: theme.space.s20 },
    sum: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    amount: { ...Typography.variant('title', 'semiBold'), fontSize: 34, lineHeight: 40, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    sumWords: { flex: 1, minWidth: 0 },
    line: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
