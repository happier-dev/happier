import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { buildComposerBannerHideAction } from '@/components/sessions/composerBanners/composerBannerCollapse';
import { AgentInputChipPickerSurface } from '@/components/sessions/agentInput/components/AgentInputChipPickerSurface';
import { AgentPickerHelpersNote } from '@/components/sessions/agentPicker/AgentPickerHelpersNote';
import { Text } from '@/components/ui/text/Text';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { SessionWorkSourcesProvider } from '@/components/sessions/work/sessionWorkSources';
import { SessionUsageLimitRecoveryCard } from '@/components/sessions/usageLimitRecovery/SessionUsageLimitRecoveryBanner';
import { WorkSpendingLimit } from '@/components/sessions/stayInCharge/WorkSpendingLimit';
import { firstWorkSpendingLimit } from '@/components/sessions/stayInCharge/spendingLimitTerms';
import { WorkUsed } from '@/components/sessions/stayInCharge/SessionWorkUsed';
import { HandOverBoard, HandOverWay, type HandOverGood } from '@/components/sessions/stayInCharge/HandOverBoard';
import { describeHandOverRuns, type HandOverRun, type RunHandOver } from '@/components/sessions/stayInCharge/handOverRuns';
import { describeRefusedJobs } from '@/components/sessions/stayInCharge/handOverSavedJobs';
import { HandOverForm } from '@/components/sessions/stayInCharge/HandOverPage';
import { readHandOverFacts } from '@/components/sessions/stayInCharge/handOverFacts';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { WorkPieceMarks } from '@/components/sessions/work/WorkPieceRow';
import { WorkItemRow } from '@/components/sessions/work/WorkItemRow';
import type { WorkItem } from '@/components/sessions/work/workProjection';
import type { WorkWentOnRow } from '@/components/sessions/stayInCharge/WorkWentOn';
import { UsageLimitWays } from '@/components/sessions/usageLimitRecovery/UsageLimitWays';
import { UsageLimitWentOn } from '@/components/sessions/usageLimitRecovery/UsageLimitWentOn';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { usePaneHeaderSlotContent } from '@/components/appShell/panes/paneHeaderSlot';
import { SessionCockpitFullscreenSurface } from '@/components/workspaceCockpit/session/SessionCockpitFullscreenSurface';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import { FIXTURE_NOW, FIXTURE_RESET_AT, stayInChargeWorkSources } from './stayInChargeFixture';

const noop = () => {};
const agentOptions = ['Claude', 'Codex', 'OpenCode', 'Cursor', 'GitHub Copilot', 'Kimi'].map(label => ({
    id: label, label, renderDetailContent: () => <Text>{label}</Text>,
}));
const limitedWork = stayInChargeWorkSources({ limited: true });

const wentOn: readonly WorkWentOnRow[] = [
    { key: 'lead', title: 'Claude', agentId: 'claude', line: 'Looks at what came back', changed: 'done', wentOn: 'seen' },
    { key: 'page', title: 'Page', agentId: 'claude', line: 'Not yet', changed: 'done', wentOn: 'pending' },
    { key: 'checkout', title: 'Checkout', agentId: 'claude', line: 'Not yet', changed: 'pending', wentOn: 'pending' },
];

const helpers = ['Page', 'Checkout', 'Email', 'Codes', 'Tests'].map(title => ({ key: title, title, stays: title === 'Tests' }));
const backPieces = Array.from({ length: 22 }, (_, index) => ({ key: String(index), group: 'done' })) as unknown as React.ComponentProps<typeof WorkPieceMarks>['pieces'];
const goods = (state: HandOverGood['state']): readonly HandOverGood[] => [
    { key: 'goal', icon: 'target', title: t('stayInCharge.goalGood'), line: 'Gift cards are live on Friday at 9:00', state },
    { key: 'back', icon: 'tray', title: t('stayInCharge.cameBack', { count: 22 }), picture: <WorkPieceMarks workerKey="back" pieces={backPieces} size={12} />, state },
    { key: 'todo', icon: 'circle', title: t('stayInCharge.stillToDo', { count: 4 }), line: 'New work in Email stays paused', state },
    { key: 'question', icon: 'circle', attention: true, title: t('stayInCharge.openQuestions', { count: 1 }), line: 'What happens with the rest on a card?', state },
    { key: 'helpers', icon: 'users', title: t('stayInCharge.helpersGood', { count: 5 }), helpers, state },
];
const partly = goods('over').map((good): HandOverGood => good.key === 'question' ? { ...good, state: 'failed', line: 'Checkout couldn\u2019t be told who answers now.', onTryAgain: noop } : good);

const workflow = (key: string, title: string, word: string, workflowPause?: WorkItem['workflowPause']): WorkItem => ({
    key, kind: 'workflow_run', title, agentId: null, facts: [], parentKey: null, level: 0, progress: { completed: 11, total: 22 },
    status: { state: 'running', bucket: 'working', tone: 'neutral', attentionType: null, word }, open: { kind: 'workflow_run', runId: key }, workflowPause,
});
const pausing: readonly WorkItem[] = [
    workflow('r1', 'Spring catalogue', 'Working', { action: 'pause', runId: 'r1', expectedRevision: 1, workingWithinCount: 2, workingBesideCount: 1 }),
    workflow('r2', 'Gift cards', 'Working', { action: 'resume', runId: 'r2', expectedRevision: 1, workingWithinCount: 2, workingBesideCount: 1 }),
    workflow('r3', 'Prices', 'Waiting', { action: 'resume', runId: 'r3', expectedRevision: 1, workingWithinCount: 0, workingBesideCount: 0 }),
];

const limitIssue: SessionRuntimeIssueV1 = {
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', agentId: 'claude', occurredAt: FIXTURE_NOW, sanitizedPreview: 'Usage limit reached',
    usageLimit: { v: 1, recoverability: 'switch_account', quotaScope: 'account', resetAtMs: FIXTURE_RESET_AT, retryAfterMs: null, connectedService: { serviceId: 'claude-subscription', profileId: 'nora', groupId: null } },
};

const usedWorkers = [['lead', 'Leading', 'claude'], ['page', 'Page', 'claude'], ['checkout', 'Checkout', 'claude'], ['email', 'Email', 'codex'], ['codes', 'Codes', 'codex'], ['tests', 'Tests', 'codex']]
    .map(([key, title, agentId]) => ({ key: key!, title: title!, agentId: agentId!, sessionId: key!, accountId: 'me' }));
const usedRow = (sessionId: string, agentId: string, total: number, viaProvider: boolean): React.ComponentProps<typeof WorkUsed>['rows'][number] => ({
    id: `${sessionId}-${total}`, observedAtMs: FIXTURE_NOW, sessionId, turnId: null, agentId, modelId: null,
    machineId: null, projectKey: null, workspaceId: null, source: null,
    providerAttribution: 'known', providerSource: viaProvider ? 'provider' : 'native',
    providerConnectionId: viaProvider ? `specimen-${agentId}` : null, connectedAccount: null,
    cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
    tokens: { total, input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null },
});
const usedRows = [usedRow('lead', 'claude', 480_000, true), usedRow('lead', 'claude', 220_000, false), usedRow('page', 'claude', 1_840_000, true),
    usedRow('checkout', 'claude', 740_000, true), usedRow('checkout', 'claude', 1_300_000, false), usedRow('email', 'codex', 740_000, true),
    usedRow('codes', 'codex', 1_730_000, true), usedRow('tests', 'codex', 12_000, true)];

/** The job's limit as the page draws it; a press changes it here only. */
function SpendScene({ reached = false, paused = false, undecided = false }: Readonly<{ reached?: boolean; paused?: boolean; undecided?: boolean }>) {
    const first = firstWorkSpendingLimit({ rows: usedRows, tokens: 7_062_000, money: null });
    const [limit, setLimit] = React.useState<typeof first | null>(reached || undecided ? { ...first, amount: '7000000', response: 'pause' } : first);
    const [allowed, setAllowed] = React.useState(false);
    return <WorkUsed rows={usedRows} workers={usedWorkers} tokens={{ amount: 7_062_000, bound: undecided ? 'partial' : 'exact' }} money={{ amount: 2.4, bound: 'exact' }} elsewhere={0} readAtMs={FIXTURE_NOW}
        limit={<WorkSpendingLimit limit={limit} first={first} used={7_062_000} undecided={undecided} reached={reached} paused={paused && !allowed} onChange={setLimit} onAllow={() => setAllowed(true)} />} />;
}

type AskedPerson = React.ComponentProps<typeof HandOverForm>['person'];
const nobodyAsked: AskedPerson = { answer: null, busy: false, refusal: null, refusalOf: 'question', note: null, person: null, gaveBack: null, ready: true,
    newLead: null, canTakeBackAccepted: false, askedBefore: false, otherAsk: null, current: null, jobTitle: 'Gift cards', readFailed: false, hadQuestion: false, retryRead: noop, shareFailures: null, canStillOpen: undefined, opensPart: false, partlyShared: false, canRetry: false, missingPieces: undefined, canChangeJobSharing: false, retrySharing: async () => undefined, accessKept: [], othersWhoEdit: [], endAccess: noop, openSharing: noop,
    choose: async () => false, clear: noop, ask: async () => undefined, postAgain: noop, takeBack: async () => undefined };
const askedMoments: Readonly<Record<string, Partial<AskedPerson>>> = {
    chosen: { canStillOpen: false, current: { workSpendingLimit: {} } as unknown as AskedPerson['current'] }, asked: { answer: 'asked', note: { state: 'over', text: 'Gift cards are almost done.', localId: 'specimen' } }, resumed: { answer: 'asked', partlyShared: true, canRetry: true, canStillOpen: true }, taken: { answer: 'taken' },
    led: { answer: 'taken', newLead: { name: 'Sam', sessionId: 'sams', key: 'specimen' } },
    back: { answer: 'gaveBack', askedBefore: true, canStillOpen: true, gaveBack: { name: 'Sam', line: 'Not this week, sorry.', endsAccess: true } },
    kept: { askedBefore: true, canStillOpen: true, accessKept: [{ accountId: 'sam', name: 'Sam', accessBefore: 'none' }] },
    twokept: { askedBefore: true, canStillOpen: true, accessKept: [{ accountId: 'sam', name: 'Sam', accessBefore: 'none' }, { accountId: 'eve', name: 'Eve', accessBefore: 'view' }] },
    passedon: { canStillOpen: false, othersWhoEdit: ['Eve'] }, passedons: { canStillOpen: false, othersWhoEdit: ['Eve', 'Bob', 'Ann', 'Tom'] },
    refused: { refusal: t('shareSheet.tasks.errors.ownerOnly') },
    unshared: { refusal: '-', shareFailures: { pieces: 3, job: false }, canStillOpen: true },
    unread: { person: null, refusal: '-', readFailed: true },
};

const specimenJob = (title: string) => ({ ownerAccountId: 'me', taskId: title, title, expectedVersion: 1 });

/** One moment of asking a person, on the page itself. */
function PersonScene({ moment }: Readonly<{ moment: string }>) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const phone = useDeviceType() === 'phone';
    const [needsTasks, setNeedsTasks] = React.useState(false);
    if (!lifetime) return null;
    const saved = moment !== 'unsaved';
    const person: AskedPerson = { ...nobodyAsked, ...(saved ? { person: { accountId: 'sam', name: 'Sam', chosen: ['chosen', 'passedon', 'passedons', 'refused', 'unshared', 'jobs'].includes(moment), mark: <Avatar id="sam" size={24} /> } } : {}), ...askedMoments[moment] };
    return <View style={[styles.pageScene, phone ? styles.pageScenePhone : null]}><HandOverForm sessionId="lead" title="Gift cards" agentId="claude" agent="Claude" lifetime={lifetime} accountId="me" below={null} phone={phone}
        facts={{ ...readHandOverFacts({ projection: limitedWork.projection, metadata: null, question: null }), goal: 'Gift cards are live on Friday at 9:00', back: backPieces }}
        savedJobs={saved ? [specimenJob('Gift cards')] : []} jobChoices={moment === 'jobs' ? <View>{['Gift cards', 'Memberships'].map(name => <HandOverWay key={name} testID="specimen-job" icon="list-checks" title={name} selected={name === 'Gift cards'} onPress={noop} />)}</View> : null} moveJobs={async () => []} onNothingMoved={noop} person={person} needsTasks={needsTasks} setNeedsTasks={setNeedsTasks} saveAsTasks={noop} saved={null} onBegin={noop} /></View>;
}

const specimenRun = (key: string, title: string, kind: HandOverRun['kind'], reachable = true): HandOverRun =>
    ({ key, title, runId: key, kind, recipientSessionId: 'lead', reachable, ...(reachable ? {} : { machineName: 'Shop' }) });
const specimenRuns = [specimenRun('catalogue', 'Spring catalogue', 'workflow'), specimenRun('prices', 'Check every price against last year’s orders and the supplier’s list', 'workflow'),
    specimenRun('review', 'Review the checkout', 'execution'), specimenRun('stock', 'Count the stock', 'execution', false)];
const notAllowed: RunHandOver = { state: 'failed', failure: { ok: false, errorCode: 'action_not_admitted', error: 'action_not_admitted' }, retry: {} };
const noAnswer: RunHandOver = { state: 'maybe', failure: { ok: false, errorCode: 'action_outcome_unknown', error: 'action_outcome_unknown' }, retry: {} };
const offlineNow: RunHandOver = { state: 'failed', failure: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }, retry: {} };
const runMoments: Readonly<Record<string, readonly RunHandOver[]>> = {
    moving: [{ state: 'over' }, { state: 'moving' }, { state: 'moving' }],
    over: [{ state: 'over' }, { state: 'over' }, { state: 'over' }],
    mixed: [{ state: 'asked' }, noAnswer, offlineNow],
    refused: [notAllowed, notAllowed, { state: 'over' }],
};

/** Runs among what goes over: on the page before the press, and on its board after it. */
function RunsScene({ moment }: Readonly<{ moment: string }>) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const phone = useDeviceType() === 'phone';
    const outcomes = runMoments[moment];
    if (!lifetime) return null;
    if (!outcomes) {
        const facts = readHandOverFacts({ projection: limitedWork.projection, metadata: null, question: null });
        return <View style={[styles.pageScene, phone ? styles.pageScenePhone : null]}><HandOverForm sessionId="lead" title="Gift cards" agentId="claude" agent="Claude" lifetime={lifetime} accountId="me" below={null} phone={phone}
            facts={moment === 'only' ? { ...facts, helpers: [], todo: [], asking: [] } : { ...facts, goal: 'Gift cards are live on Friday at 9:00', back: backPieces }} runs={specimenRuns}
            savedJobs={[]} moveJobs={async () => []} onNothingMoved={noop} person={{ ...nobodyAsked, person: null }} needsTasks={false} setNeedsTasks={noop} saveAsTasks={noop} saved={null} onBegin={noop} /></View>;
    }
    return <View style={styles.scene}><HandOverBoard
        goods={[...goods('over').filter(good => good.key === 'goal' || good.key === 'helpers').map(good => good.key === 'helpers' ? { ...good, helpers: helpers.map(helper => ({ ...helper, stays: false })) } : good),
            ...describeHandOverRuns({ runs: specimenRuns, stays: new Set(), serverId: lifetime.scope.serverId, onTryAgain: noop, readMove: key => outcomes[specimenRuns.findIndex(run => run.key === key)] })]}
        from={{ title: 'Claude', line: t('stayInCharge.ledUntil', { time: '15:34' }), mark: <AgentIcon agentId="claude" size={24} />, past: true }}
        to={{ title: 'The new checkout', line: t('stayInCharge.leadsThereNow', { agent: 'Codex' }), mark: <AgentIcon agentId="codex" size={24} /> }}
        notes={[{ key: 'stays', text: t('stayInCharge.oldChatOpen', { agent: 'Claude' }) }, { key: 'keeps', text: t('stayInCharge.keepAnswering', { names: 'Count the stock', count: 1, agent: 'Claude' }) }]} /></View>;
}

/** The page as a phone's Session screen shows it: its name and the way back to Work above it. */
function UsedOnPhone() {
    usePaneHeaderSlotContent(React.useMemo(() => ({ subpage: { title: t('stayInCharge.usedTitle'), onBack: noop, closes: true } }), []));
    return <View style={styles.phonePage}><SpendScene /></View>;
}

/** Dev-only: the moments of staying in charge (Agents at Work lab, story 12), drawn by their real owners over fixture facts. */
export function StayInChargeSpecimen({ only }: Readonly<{ only: string | null }>) {
    const shows = (scene: string) => only === null || only === scene;
    return (
        <ScrollView style={styles.page} contentContainerStyle={styles.content}>
            {shows('limit') ? <SessionWorkSourcesProvider value={limitedWork}>{[false, true].map(waiting => <View key={String(waiting)} style={styles.scene}>
                <SessionUsageLimitRecoveryCard serverId={null} leadAgentId="claude" testID="specimen-limit" actionTestID="specimen-limit-wait" runtimeIssue={limitIssue} waiting={waiting}
                    title={t(waiting ? 'session.usageLimitRecovery.banner.waitingTitle' : 'session.usageLimitRecovery.banner.title')}
                    body={t(waiting ? 'session.usageLimitRecovery.banner.waitingBody' : 'session.usageLimitRecovery.banner.body')}
                    resetAtMs={FIXTURE_RESET_AT} onUseAnotherAccount={noop} onActionPress={noop}
                    actionLabel={t(waiting ? 'session.usageLimitRecovery.actions.cancel' : 'session.usageLimitRecovery.actions.enable')}
                    secondaryActions={[
                        buildComposerBannerHideAction({ bannerTestID: 'specimen-limit', accessibilityLabel: t('session.usageLimitRecovery.actions.hideBanner'), onPress: noop }),
                        ...(waiting ? [{ key: 'check_now', label: t('session.usageLimitRecovery.actions.checkNow'), accessibilityLabel: t('session.usageLimitRecovery.actions.checkNow'), testID: 'specimen-limit-check', onPress: noop }] : []),
                    ]} />
            </View>)}</SessionWorkSourcesProvider> : null}
            {shows('agents') ? <View style={styles.scene}>
                <AgentInputChipPickerSurface testID="specimen-agents" title="" showCloseButton={false} options={agentOptions} selectedOptionId="Claude"
                    onSelect={noop} onRequestClose={noop} detailContentOwnsScroll maxHeight={440} footer={<AgentPickerHelpersNote count={5} onHandOver={noop} />} />
            </View> : null}
            {shows('ways') ? [FIXTURE_RESET_AT, null].map(resetAtMs => <View key={String(resetAtMs)} style={styles.scene}>
                <UsageLimitWays projection={limitedWork.projection} leadAgentId="claude" nowMs={FIXTURE_NOW} resetAtMs={resetAtMs}
                    accounts={resetAtMs ? [{ key: 'shop', label: 'shop@example.com', leftRatio: 0.64, staleSince: null }]
                        : [
                            { key: 'shop', label: 'shop@example.com', leftRatio: 0.64, staleSince: FIXTURE_NOW - 600_000 },
                            { key: 'own', label: 'nora@example.com', leftRatio: 0.2, staleSince: null },
                        ]} onUseAccount={noop} onWait={noop} />
            </View>) : null}
            {shows('went-on') ? [wentOn,
                wentOn.map((row): WorkWentOnRow => row.key === 'checkout' ? { ...row, changed: 'done', wentOn: 'not_seen' } : { ...row, wentOn: 'seen' }),
                wentOn.map((row): WorkWentOnRow => ({ ...row, line: 'At work', changed: 'done', wentOn: 'seen' })),
            ].map((rows, index) => <View key={index} style={styles.scene}>
                <UsageLimitWentOn rows={rows} account="shop@example.com" onTryAgain={noop} onClose={noop} />
            </View>) : null}
            {shows('used') ? [usedRows, []].map((rows, index) => <View key={index} style={styles.scene}>
                <WorkUsed rows={rows} workers={usedWorkers} tokens={{ amount: 7_062_000, bound: 'at_least' }} money={{ amount: 2.4, bound: 'exact' }} elsewhere={1} readAtMs={FIXTURE_NOW} />
            </View>) : null}
            {shows('spend') ? [{}, { reached: true, paused: true }, { undecided: true }].map((moment, index) => <View key={index} style={styles.scene}><SpendScene {...moment} /></View>) : null}
            {shows('phone') ? <View style={styles.phone}><SessionCockpitFullscreenSurface screenTestID="stay-in-charge-phone" safeAreaPadding={false}
                header={{ slotKey: 'work', title: t('sessionWork.title') }}><UsedOnPhone /></SessionCockpitFullscreenSurface></View> : null}
            {shows('pause') ? <View style={styles.scene}>{pausing.map(item => <WorkItemRow key={item.key} item={item} onOpen={noop} />)}</View> : null}
            {only?.startsWith('person-') ? <PersonScene key={only} moment={only.slice('person-'.length)} /> : null}
            {only?.startsWith('runs-') ? <RunsScene key={only} moment={only.slice('runs-'.length)} /> : null}
            {shows('jobs-refused') ? <View style={styles.scene}>
                <HandOverBoard from={{ title: 'Claude', line: t('stayInCharge.leadsUntilNow'), mark: <AgentIcon agentId="claude" size={24} /> }}
                    to={{ title: 'The new checkout', line: 'Codex', mark: <AgentIcon agentId="codex" size={24} /> }}
                    goods={[...goods('here').filter(good => good.key !== 'question'), ...describeRefusedJobs({ moving: false, onTryAgain: noop, outcomes: [
                        { job: specimenJob('Gift cards'), error: null }, { job: specimenJob('Postage'), error: t('session.planOutput.saveConflict') }] })]}
                    notes={[{ key: 'stays', text: t('stayInCharge.oldChatStays', { agent: 'Claude', summary: t('stayInCharge.summaryWord') }) }]} />
            </View> : null}
            {shows('hand') ? ['here', 'over'].map(state => <View key={state} style={styles.scene}>
                <HandOverBoard goods={state === 'here' ? goods('here') : partly} onToggleHelper={noop}
                    from={{ title: 'Claude', line: state === 'here' ? t('stayInCharge.leadsUntilNow') : t('stayInCharge.ledUntil', { time: '15:34' }), mark: <AgentIcon agentId="claude" size={26} />, past: state === 'over' }}
                    to={{ title: 'The new checkout', line: 'Codex', mark: <AgentIcon agentId="codex" size={26} /> }}
                    choice={state === 'here' ? <SelectionTiles value="chat" onChange={noop} options={[
                        { id: 'chat', title: t('stayInCharge.anotherChat'), subtitle: t('stayInCharge.anotherChatWhy'), icon: 'chat' },
                        { id: 'person', title: t('stayInCharge.aPerson'), subtitle: t('stayInCharge.aPersonWhy'), icon: 'user-circle' },
                    ]} maximumColumns={1} density="compact" tileGap="tight" /> : null}
                    notes={[{ key: 'stays', text: t('stayInCharge.oldChatStays', { agent: 'Claude', summary: t('stayInCharge.summaryWord') }) }]} />
            </View>) : null}
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    page: { flex: 1, backgroundColor: theme.colors.surface.base },
    content: { paddingVertical: theme.space.s20, alignItems: 'center', gap: theme.space.s32 },
    phone: { width: 390, height: 760 },
    phonePage: { paddingHorizontal: 20 },
    pageScene: { width: '100%', height: 780 },
    pageScenePhone: { height: 740 },
    scene: { width: '100%', maxWidth: 740, paddingHorizontal: theme.space.s8 },
}));
