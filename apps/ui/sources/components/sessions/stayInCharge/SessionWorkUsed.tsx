import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { create } from 'zustand';
import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { UsageAnalyticsContribution, UsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { WorkSpendingLimitV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';

import { useSessionJobUsage, type SessionJobUsageMember } from '@/components/sessions/usage/useSessionJobUsage';
import { useConnectedAccountTargetLabels } from '@/components/settings/connectedServices/account/useConnectedAccountTargetLabel';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    readSessionPresentationInputDisplay, readSessionPresentationRecord,
} from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readOrdinarySessionListCoverageForHome } from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { loadAccountProfile } from '@/sync/domains/state/accountProfilePersistence';
import { getStorage, useStorage } from '@/sync/domains/state/storage';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { formatUsageCost } from '@/utils/format/usageNumbers';
import { sessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import { editOwnTask } from '../work/editOwnTask';
import { readSessionRelationRecord } from '../work/reportSubtree';
import type { WorkSpendingJob } from '../work/sessionWorkTaskItems';
import { useLastWrite } from '../work/useLastWrite';
import type { useSessionArchivedReports } from '../work/useSessionArchivedReports';
import { useWorkHold, WorkNoticeRetry } from '../work/WorkPauseLine';
import { SaveWorkAsTasksContext } from '../work/WorkRowEnd';

import { describeUsedOfLimit, firstWorkSpendingLimit } from './spendingLimitTerms';
import { WorkSpendingLimit, WorkSpendingLimitNeedsTasks } from './WorkSpendingLimit';
import { readWorkUsed, readWorkUsedScale, type WorkPayer } from './workUsed';
import { WorkUsedPicture } from './WorkUsedPicture';

/** Someone who worked on the job in a Session of its own; `accountId` says whose usage it counts in. */
export type WorkUsedWorker = Readonly<{ key: string; title: string; agentId: string | null; sessionId: string; accountId: string }>;
type Total = Readonly<{ amount: number | null; bound: UsageCoverageTotalBound }>;

function describePayer(payer: WorkPayer, accountLabel: string | null): string {
    if (payer.kind === 'account') return accountLabel ?? t('stayInCharge.usedUnknownPayer');
    return t(payer.kind === 'provider' ? 'stayInCharge.usedProvider' : 'stayInCharge.usedUnknownPayer');
}

/** What one job used: the amount, and one picture from who pays to who used it. */
export function WorkUsed({ rows, workers, tokens, money, elsewhere, readAtMs, scope, limit }: Readonly<{
    rows: readonly UsageAnalyticsContribution[];
    workers: readonly WorkUsedWorker[];
    tokens: Total;
    money: Total;
    /** Chats of other people in this job. Their usage is theirs and isn't in the total. */
    elsewhere: number;
    readAtMs: number | null;
    scope?: ServerAccountScope;
    /** How much the job may use, beneath the amount it is compared with. */
    limit?: React.ReactNode;
}>) {
    const { payers, flows } = React.useMemo(() => readWorkUsed(rows, workers), [rows, workers]);
    const hasConnectedPayer = payers.some(({ account }) => account !== null);
    const focusedAccounts = useStorage(state => areServerAccountScopesEqual(state.profileScope, scope)
        ? state.profile.connectedAccountsV4 ?? NO_ACCOUNTS : null, PAYER_PROFILE_DEMAND);
    const accounts = React.useMemo(() => focusedAccounts
        ?? (scope && hasConnectedPayer ? loadAccountProfile(scope).connectedAccountsV4 : undefined)
        ?? NO_ACCOUNTS, [focusedAccounts, hasConnectedPayer, scope]);
    const own = React.useMemo(() => payers.map(({ account }) =>
        account ? accounts.find(({ ref }) => sameQualifiedConnectedAccountRef(ref, account)) ?? null : null), [accounts, payers]);
    const labels = useConnectedAccountTargetLabels(own, { scope: scope ?? null, accounts });
    const { theme } = useUnistyles();
    const scale = readWorkUsedScale(tokens.amount ?? 0);
    const inPlans = !money.amount && rows.length > 0 && rows.every(({ cost }) => cost.billingContext === 'subscription_included');
    const recorded = tokens.amount !== null || Boolean(money.amount);
    const incompleteZero = tokens.amount === 0 && tokens.bound !== 'exact' && !money.amount;
    return <View testID="session-work-used" style={styles.body}>
        {incompleteZero ? null : recorded ? <View style={styles.sum}>
            <Text style={styles.amount}>{tokens.amount === null ? '–' : scale.format(tokens.amount)}</Text>
            <View style={styles.sumWords}>
                <Text style={styles.unit}>{t(SCALE_UNITS[scale.unit])}</Text>
                {inPlans ? <Text style={styles.unit}>{t('stayInCharge.usedInPlans')}</Text> : null}
            </View>
        </View> : <SurfaceStateCard testID="session-work-used-empty" size="line" kind="empty"
            title={t('stayInCharge.usedNothing')} />}
        {limit}
        {flows.length === 0 ? null : <WorkUsedPicture testID="session-work-used-picture" flows={flows} workers={workers} formatAmount={scale.format}
            payers={payers.map((payer, index) => ({ key: payer.key, agentId: payer.agentId, title: describePayer(payer, labels[index] ?? null),
                line: own[index] ? t('stayInCharge.usedYouPay') : undefined }))} />}
        {money.amount ? <View style={styles.money}>
            <Icon name="credit-card" size={17} color={theme.colors.text.secondary} />
            <Text style={styles.moneyTitle}>{t('stayInCharge.usedBilled', { amount: formatUsageCost(money.amount, 'USD') })}</Text>
        </View> : null}
        <View>
            {elsewhere > 0 ? <Text style={styles.line}>{t('stayInCharge.usedWithoutOthers', { count: elsewhere })}</Text> : null}
            {tokens.bound !== 'exact' || (money.amount && money.bound !== 'exact') ? <Text style={styles.line}>{t('stayInCharge.usedMissing')}</Text> : null}
            {readAtMs === null ? null : <Text style={styles.line}>{t('stayInCharge.usedReadAt', { time: formatMoment(readAtMs, Date.now()) })}</Text>}
        </View>
    </View>;
}

type SessionWorkUsedReadingProps = Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    workers: readonly WorkUsedWorker[];
    omitsJobMembers: boolean;
}>;
/** Undefined while the saved jobs aren't read; null when this chat leads none. */
type JobTerms = Readonly<{ job?: WorkSpendingJob | null }>;
type Allowing = Readonly<{ lifetime: ServerAccountScopeLifetime | null }>;

/** Stands in the Work pane's place while it is open. */
function SessionWorkUsedPage(props: SessionWorkUsedReadingProps & JobTerms & Allowing) {
    const isSessionVisible = useSessionRecordingVisibility();
    // The Work source includes each visible ancestor. If recording now hides one, the captured reading is stale.
    const readingWithheld = props.workers.some(({ sessionId }) => !isSessionVisible({ sessionId, serverId: props.scope.serverId }));
    return readingWithheld ? <SurfaceStateCard size="line" kind="empty" title={t('screenCapture.privacy.hiddenSessionsWhileRecording')} />
        : <SessionWorkUsedReading {...props} />;
}

function SessionWorkUsedReading({ scope, sessionId, workers, omitsJobMembers, job, lifetime }: SessionWorkUsedReadingProps & JobTerms & Allowing) {
    const members = React.useMemo(() => workers.map(({ sessionId, accountId }): SessionJobUsageMember => ({ sessionId, accountId, machineId: null })), [workers]);
    const saveAsTasks = React.useContext(SaveWorkAsTasksContext);
    const edit = job ? async (fields: object) => (await editOwnTask(scope, job.address, { fields })).error : null;
    const terms = useLastWrite<string | null>(job?.limit ? JSON.stringify(job.limit) : null,
        edit && (value => edit({ workSpendingLimit: value === null ? null : JSON.parse(value) })));
    const limit = React.useMemo((): WorkSpendingLimitV1 | null => terms.value === null ? null : JSON.parse(terms.value), [terms.value]);
    const { busy, error, retry, hold } = useWorkHold(lifetime, sessionId);
    const usage = useSessionJobUsage({ ...scope, jobId: sessionId, members, omitsJobMembers, includeContributions: true, limit: limit ?? undefined });
    const hasFinishedTurn = useStorage(({ sessions, sessionListRowsByServerId }) => workers.some(({ sessionId: id }) => {
        const relation = readSessionRelationRecord(sessions, id, scope.serverId, sessionListRowsByServerId);
        return relation !== undefined && readSessionPresentationRecord(relation).latestTurnStatus === 'completed';
    }), React.useMemo(() => ({ sessions: workers.map(worker => worker.sessionId), sessionListRowsByServerId: [scope.serverId] }), [scope.serverId, workers]));
    // Before the first turn is through nothing could be counted yet, also of an Agent that does report what it used.
    const undecided = usage.decision?.status === 'unresolved' && (Boolean(usage.decision.amount) || hasFinishedTurn);
    const row = job ? <><WorkSpendingLimit limit={limit} first={firstWorkSpendingLimit({ rows: usage.contributions ?? NO_ROWS, tokens: usage.tokens.amount, money: usage.money.amount })}
        used={usage.decision?.amount ?? null} undecided={undecided} reached={job.reached} paused={job.held} busy={busy} problem={terms.problem ?? error}
        onChange={job.mine ? next => terms.set?.(next && JSON.stringify(next)) : null} onAllow={() => hold([{ address: job.address, named: { name: job.title } }], null)} />
        {retry ? <WorkNoticeRetry id={job.address.taskId} busy={busy} retry={retry} /> : null}</>
        : job === null && saveAsTasks ? <WorkSpendingLimitNeedsTasks onSave={saveAsTasks} /> : null;
    if (usage.settled) return <WorkUsed rows={usage.contributions ?? NO_ROWS} workers={workers} tokens={usage.tokens}
        money={usage.money} elsewhere={usage.excluded.length} readAtMs={usage.readAtMs} scope={scope} limit={row} />;
    if (usage.error) return <SurfaceStateCard testID="session-work-used-error" size="line" kind="error" title={t('usage.board.page.readFailedTitle')}
        action={{ label: t('common.retry'), onPress: () => { void usage.refresh(); } }} />;
    return <SurfaceStateCard testID="session-work-used-loading" size="line" kind="loading" title={t('common.loading')} />;
}

/** The amount alone, for a head that names the job; a press opens the page. Draws nothing until it is known. */
function WorkUsedAmount({ read, onPress, quiet = false, job }: JobTerms & Readonly<{ read: () => SessionWorkUsedReadingProps; onPress: () => void; quiet?: boolean }>) {
    const { theme } = useUnistyles();
    const { scope, sessionId, workers, omitsJobMembers } = React.useMemo(read, [read]);
    const members = React.useMemo(() => workers.map(({ sessionId, accountId }): SessionJobUsageMember => ({ sessionId, accountId, machineId: null })), [workers]);
    const limit = job?.limit ?? null;
    const { tokens: { amount }, decision } = useSessionJobUsage({ ...scope, jobId: sessionId, members, omitsJobMembers, limit: limit ?? undefined });
    if (!amount) return null;
    const words = limit && decision?.amount != null ? describeUsedOfLimit(decision.amount, limit)
        : formatWithCachedNumberFormatter(amount, undefined, { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 });
    return <RoundButton testID="session-work-used-amount" size="small" display={quiet ? 'ghost' : 'secondary'} title={words} accessibilityLabel={`${t('stayInCharge.usedTitle')}, ${words}`}
        leading={<Icon name="stack" size={14} color={theme.colors.text.secondary} />} onPress={onPress} />;
}

/** The job whose page the chat's head asked for; Work, which may only be opening now, takes it from here. */
const useAskedWorkUsed = create<Readonly<{ key: string | null }>>(() => ({ key: null }));
export function askForWorkUsed(address: SessionAddress): void {
    useAskedWorkUsed.setState({ key: sessionAddressKey(address) });
}

type JobInput = JobTerms & Readonly<{
    sessionId: string;
    agentId?: string | null;
    reportIds: readonly string[] | undefined;
    scope: ServerAccountScope | null;
    recordingPrivacyWithheld: boolean;
    archivedReports: Pick<ReturnType<typeof useSessionArchivedReports>, 'readingMembership' | 'coverageComplete'>;
}>;

/** Reads who is on the job when it is called; null while that isn't known. */
function useReadJob({ sessionId, agentId = null, reportIds, scope, recordingPrivacyWithheld, archivedReports }: JobInput) {
    const { readingMembership, coverageComplete } = archivedReports;
    return React.useMemo(() => {
        if (!scope || !reportIds?.length || readingMembership) return null;
        return (): SessionWorkUsedReadingProps => {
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
            return { scope, sessionId, workers, omitsJobMembers };
        };
    }, [agentId, coverageComplete, recordingPrivacyWithheld, readingMembership, reportIds, scope, sessionId]);
}

/** The amount for the chat's head. It asks what Work's asks, so both share one reading. */
export function useSessionWorkUsedAmount({ onPress, ...job }: JobInput & Readonly<{ onPress: () => void }>): React.ReactElement | null {
    const read = useReadJob(job);
    // While the members are read again the amount that is known stays.
    const [known, setKnown] = React.useState<Readonly<{ sessionId: string; read: () => SessionWorkUsedReadingProps }> | null>(null);
    React.useEffect(() => { if (read) setKnown({ sessionId: job.sessionId, read }); }, [job.sessionId, read]);
    return known?.sessionId === job.sessionId && !job.recordingPrivacyWithheld ? <WorkUsedAmount quiet read={known.read} job={job.job} onPress={onPress} /> : null;
}

/** The amount in the head of Work over the whole width. A press shows beneath it what it used and how much it may use. */
export function useSessionWorkUsedBeneath({ lifetime, onSaveAsTasks, ...input }: Omit<JobInput, 'scope'> & Allowing & Readonly<{ onSaveAsTasks: (() => void) | null }>): React.ReactElement | null {
    const scope = lifetime?.scope ?? null;
    const anchorRef = React.useRef<View>(null);
    const [opened, setOpened] = React.useState<SessionWorkUsedReadingProps | null>(null);
    const read = useReadJob({ ...input, scope });
    const amount = useSessionWorkUsedAmount({ ...input, scope, onPress: () => setOpened(opened ? null : read?.() ?? null) });
    const shown = opened?.sessionId === input.sessionId && areServerAccountScopesEqual(opened.scope, scope) ? opened : null;
    return amount && <>
        <View ref={anchorRef} collapsable={false}>{amount}</View>
        {shown ? <Popover open anchorRef={anchorRef} placement="bottom" gap={6} maxWidthCap={USED_WIDTH_PX} phonePresentation="sheet" autoFocusOnOpen
            portal={USED_PORTAL} accessibilityLabel={t('stayInCharge.usedTitle')} onRequestClose={() => setOpened(null)}>
            {({ maxHeight, maxWidth }) => <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" containerStyle={{ width: Math.min(maxWidth, USED_WIDTH_PX) }}>
                <View style={styles.beneath}><SaveWorkAsTasksContext.Provider value={onSaveAsTasks}>
                    <SessionWorkUsedPage {...shown} job={input.job} lifetime={lifetime} />
                </SaveWorkAsTasksContext.Provider></View>
            </FloatingOverlay>}
        </Popover> : null}
    </>;
}

/** "What it used" of the Work pane, for a job of the person's own with helpers in chats of their own: its menu row, and the page it opens in the pane's place. */
export function useSessionWorkUsed({ lifetime, ...input }: Omit<JobInput, 'scope'> & Allowing): Readonly<{ action: ItemAction | null; amount: React.ReactElement | null; page: React.ReactElement | null; close: () => void }> {
    const scope = lifetime?.scope ?? null;
    const job = { ...input, scope };
    const { sessionId, recordingPrivacyWithheld } = job;
    const [opened, setOpened] = React.useState<SessionWorkUsedReadingProps | null>(null);
    const close = React.useCallback(() => setOpened(null), []);
    const read = useReadJob(job);
    const open = React.useCallback(() => setOpened(read?.() ?? null), [read]);
    const asked = useAskedWorkUsed(state => state.key !== null && scope !== null && state.key === sessionAddressKey({ sessionId, serverId: scope.serverId }));
    React.useEffect(() => {
        if (!asked || !read) return;
        open();
        useAskedWorkUsed.setState({ key: null });
    }, [asked, open, read]);
    const action = React.useMemo(() => read ? {
        id: 'work.used', icon: 'stack', title: t('stayInCharge.usedTitle'), inlineTestID: 'session-work-more.used', onPress: open,
    } as const : null, [open, read]);
    const shown = opened?.sessionId === sessionId && areServerAccountScopesEqual(opened.scope, scope) ? opened : null;
    return { action, amount: read && !recordingPrivacyWithheld ? <WorkUsedAmount read={read} job={job.job} onPress={open} /> : null, page: shown ? <SessionWorkUsedPage {...shown} job={job.job} lifetime={lifetime} /> : null, close };
}

const USED_WIDTH_PX = 380;
const USED_PORTAL = { web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' } as const;
const SCALE_UNITS = { million: 'stayInCharge.usedMillion', thousand: 'stayInCharge.usedThousand', one: 'stayInCharge.usedUnit' } as const;

const PAYER_PROFILE_DEMAND = { profileScope: true, profile: ['connectedAccountsV4'] } as const;
const NO_ROWS: readonly UsageAnalyticsContribution[] = Object.freeze([]);
const NO_ACCOUNTS: readonly QualifiedConnectedAccountProfileV4[] = Object.freeze([]);

const styles = StyleSheet.create(theme => ({
    body: { gap: 18 },
    beneath: { padding: theme.space.s16 },
    sum: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    amount: { ...Typography.variant('title', 'semiBold'), fontSize: 40, lineHeight: 44, letterSpacing: -1.6, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    sumWords: { flex: 1, minWidth: 0 },
    unit: { ...Typography.variant('label'), lineHeight: 18, color: theme.colors.text.secondary },
    money: { flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 13, paddingHorizontal: 14, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
    moneyTitle: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary, flex: 1 },
    line: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
}));
