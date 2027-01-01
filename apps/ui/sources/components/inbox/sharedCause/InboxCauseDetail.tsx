import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierDivider, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { shallow } from 'zustand/shallow';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { InboxAccountCause, InboxMachineCause, InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { SessionListIdentity } from '@/components/sessions/shell/SessionListIdentity';
import { SESSION_LIST_ROW_IDENTITY_METRICS } from '@/components/sessions/shell/resolveSessionListDensityViewState';
import { formatTranscriptNavigationClockTime } from '@/components/sessions/transcript/navigation/transcriptNavigationTimeFormat';
import { ManagedSectionCount } from '@/components/settings/machines/managed/ManagedSectionCount';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu } from '@/components/ui/layout/PageHeaderEntityParts';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useStorage } from '@/sync/domains/state/storageStore';
import { useSessionListRowSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { resolveInboxItemPageRoute } from '../inboxItemFocus';
import { readInboxSessionTitle } from '../sessionAttention/inboxSessionPrivacy';
import { AccountCauseRepairButton, accountCauseFacts, accountCauseTitle } from './InboxAccountCauseRow';
import { useMachineCauseName } from './InboxMachineCauseRow';
import { useAccountCauseRepair, type RepairedSession } from './useAccountCauseRepair';

const STANDINGS = {
    waiting: 'waiting', resumed: 'resumed', needs_you: 'needsYou', unknown: 'noUpdate', stopped: 'stopped',
} as const satisfies Record<RepairedSession['standing'], string>;
const ORDER = ['resumed', 'needs_you', 'unknown', 'waiting', 'stopped'] as const satisfies readonly RepairedSession['standing'][];

/** One shared cause with everybody it held up: what is known, what isn't, and what each Session does since. */
export function InboxCauseDetail({ cause }: Readonly<{ cause: InboxSharedCause }>) {
    return cause.kind === 'machine' ? <MachineCauseDetail cause={cause} /> : <AccountCauseDetail cause={cause} />;
}

function MachineCauseDetail({ cause }: Readonly<{ cause: InboxMachineCause }>) {
    const router = useRouter();
    const name = useMachineCauseName(cause);
    const repaired = cause.standing === 'repaired';
    const at = repaired ? cause.repairedAtMs : cause.sinceMs;
    const time = at === null ? null : formatTranscriptNavigationClockTime(at);
    const { theme } = useUnistyles();
    return (
        <ItemList testID="inbox.cause.detail">
            <PageHeader
                testID="inbox.cause.header"
                alwaysShowTitle
                leading={<Icon name={repaired ? 'desktop' : 'cloud-slash'} size={22} color={theme.colors.text.secondary} />}
                actionsLayout="hang"
                title={t(repaired ? 'inbox.work.sharedCause.backOnline' : 'inbox.work.sharedCause.offline', { name })}
                description={[
                    time === null ? null : repaired ? t('inbox.work.sharedCause.away.backSince', { time, count: cause.affected.length,
                        resumed: cause.affected.filter(worker => worker.standing === 'resumed').length }) : t('inbox.work.sharedCause.away.lastHeard', { time }),
                    repaired ? null : t('inbox.work.sharedCause.away.yoursThere', { count: cause.workerCount }),
                ].filter(Boolean).join(' ') || undefined}
                descriptionLines={0}
                menu={<PageHeaderMenu testID="inbox.cause.menu" actions={[{ id: 'open-computer', testID: 'inbox.cause.open-computer', icon: 'desktop',
                    title: t('inbox.work.sharedCause.openComputer'),
                    onSelect: () => router.push(machinePageHref({ door: 'rail', target: { machineId: cause.machineId, serverId: cause.serverId } }) as never) }]} />}
            />
            {repaired ? <StandingSections
                // Everybody waited for the computer; now that it is back, one that shows nothing yet says exactly that.
                sessions={cause.affected.map(worker => worker.standing === 'waiting' ? { ...worker, standing: 'unknown' } : worker)} /> : (
                <>
                    <ItemGroup testID="inbox.cause.working" title={t('inbox.work.sharedCause.away.working')} surface="none" density="compact"
                        titleAccessory={<ManagedSectionCount count={cause.affected.length} />} description={t('inbox.work.sharedCause.away.workingHint')}>
                        {cause.affected.map(worker => <CauseSession key={worker.itemKey} session={worker} state="offline" />)}
                    </ItemGroup>
                    {cause.idle.length > 0 ? <SectionRule /> : null}
                    {cause.idle.length > 0 ? (
                        <ItemGroup testID="inbox.cause.idle" title={t('inbox.work.sharedCause.away.notAffected')} surface="none"
                            titleAccessory={<ManagedSectionCount count={cause.idle.length} />} description={<IdleSentence idle={cause.idle} name={name} />}>{null}</ItemGroup>
                    ) : null}
                    <SectionRule />
                    <ItemGroup testID="inbox.cause.not-known" title={t('inbox.work.sharedCause.away.notKnown')} surface="none"
                        description={t('inbox.work.sharedCause.away.notKnownWhy', { name })}>{null}</ItemGroup>
                    <ItemGroup testID="inbox.cause.when-back" surface="none">
                        <View style={styles.after}>
                            <Icon name="info" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                            <Text style={styles.afterText}>{t('inbox.work.sharedCause.away.whenBack', { name })}</Text>
                        </View>
                    </ItemGroup>
                </>
            )}
        </ItemList>
    );
}

function AccountCauseDetail({ cause }: Readonly<{ cause: InboxAccountCause }>) {
    const state = useAccountCauseRepair(cause);
    return (
        <ItemList testID="inbox.cause.detail">
            <PageHeader
                testID="inbox.cause.header"
                alwaysShowTitle
                leading={<ConnectedServiceMark legacyServiceId={null} service={state.account?.service} size="title" />}
                actionsLayout="hang"
                title={accountCauseTitle(state)}
                description={joinHappierFacts(...accountCauseFacts(cause, state)) || undefined}
                descriptionLines={0}
                actions={<AccountCauseRepairButton state={state} testID="inbox.cause.detail.repair" />}
                actionsPlacement="page"
            />
            <StandingSections sessions={state.sessions} />
        </ItemList>
    );
}

/** The Sessions under what each of them does now: those that went on first, then the ones that still ask for something. */
function StandingSections({ sessions }: Readonly<{ sessions: readonly RepairedSession[] }>) {
    const shown = ORDER.filter(standing => sessions.some(session => session.standing === standing));
    return shown.map((standing, index) => {
        const those = sessions.filter(session => session.standing === standing);
        return (
            <React.Fragment key={standing}>
                {index > 0 ? <SectionRule /> : null}
                <ItemGroup testID={`inbox.cause.standing.${standing}`} title={t(`inbox.work.sharedCause.${STANDINGS[standing]}`)} surface="none" density="compact"
                    titleAccessory={<ManagedSectionCount count={those.length} />}>
                    {those.map(session => <CauseSession key={session.itemKey} session={session} state={standing === 'resumed' ? 'progress' : null} />)}
                </ItemGroup>
            </React.Fragment>
        );
    });
}

function SectionRule() {
    const { theme } = useUnistyles();
    return <ItemGroup header="none" surface="none"><HappierDivider decorative color={theme.colors.border.default} style={styles.rule} /></ItemGroup>;
}

function CauseSession({ session, state }: Readonly<{ session: RepairedSession; state: 'offline' | 'progress' | null }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const { serverId, sessionId } = session.titleSource;
    const row = useSessionListRowSelector(serverId, sessionId, value => value);
    const working = state === 'progress' && row?.latestTurnStatus === 'in_progress';
    // A request of its own stays said while its computer is away.
    const asks = session.standing === 'needs_you';
    const word = asks ? t('inbox.work.sharedCause.needsYou') : state === 'offline' ? t('sessionWork.workerFollow.offline')
        : working ? t('workStatus.buckets.working') : null;
    const size = SESSION_LIST_ROW_IDENTITY_METRICS.compact;
    const title = row ? readInboxSessionTitle(row, serverId) : t('session.untitled');
    return (
        <Item
            testID={`inbox.cause.worker.${session.address.id}`}
            title={title}
            subtitle={session.refusal}
            accessibilityLabel={joinHappierFacts(title, word ?? t(`inbox.work.sharedCause.${STANDINGS[session.standing]}`), session.refusal)}
            leftElement={row ? <SessionListIdentity session={row} display="agentLogo" serverId={serverId} color={theme.colors.text.primary}
                avatarSize={size.slotSize} agentLogoSize={size.agentLogoSize} connected={state !== 'offline'} /> : undefined}
            rightElement={word === null ? undefined : <View style={styles.side}>
                {working ? <ActivitySpinner size={12} color={theme.colors.text.secondary} /> : null}
                <Text style={[styles.state, (asks || state === 'offline') && styles.stateAttention]}>{word}</Text>
            </View>}
            showChevron={false}
            onPress={() => router.push(resolveInboxItemPageRoute(session.address) as never)}
        />
    );
}

function IdleSentence({ idle, name }: Readonly<{ idle: readonly SessionAddress[]; name: string }>) {
    const names = useStorage(state => idle.map(({ serverId, sessionId }) => {
        const row = readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
        return row ? readInboxSessionTitle(row, serverId) : t('session.untitled');
    }), { sessionListRowsByServerId: [...new Set(idle.map(address => address.serverId))] }, shallow);
    return t('inbox.work.sharedCause.away.idle', { names: joinList(names), name, count: idle.length });
}

const styles = StyleSheet.create((theme) => ({
    side: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    rule: { marginTop: theme.space.s12, marginHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
    after: { flexDirection: 'row', gap: theme.space.s8, paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
    afterText: { ...Typography.variant('label', 'regular'), color: theme.colors.text.secondary, flex: 1 },
    state: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    stateAttention: { color: theme.colors.state.attention.foreground },
}));
