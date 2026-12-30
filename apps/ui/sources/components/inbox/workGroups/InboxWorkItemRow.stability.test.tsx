import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { workflowRunRowFromSummary } from '@/sync/store/domains/workflowRuns';
import { buildInboxWorkGroups, type InboxWorkItem } from '@/activity/presentation/buildInboxWorkGroups';
import { en } from '@/text/translations/en';
import { buildInboxItems } from '../inboxItems';
import { buildSessionActivityAttention } from '@/activity/attention/buildSessionActivityAttention';
import { resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import { Icon } from '@/components/ui/icons/Icon';

const paints = vi.hoisted(() => new Map<string, number>());
const openUrl = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios', select: (values: Record<string, unknown>) => values.ios ?? values.default },
        Linking: { openURL: openUrl }, View: ({ children, ...props }: React.PropsWithChildren<{ testID?: string }>) => {
        if (props.testID?.endsWith('.summary')) paints.set(props.testID, (paints.get(props.testID) ?? 0) + 1);
        return React.createElement('View', props, children);
    } });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('@/sync/sync', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/sync')>();
    const { createSessionListHydrationSyncBoundary } = await import('@/dev/testkit/mocks/sync');
    return { ...actual, sync: createSessionListHydrationSyncBoundary() };
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { tLoose, setPreferredLanguageFromSettings } = await vi.importActual<typeof import('@/text/i18n')>('@/text/i18n');
    setPreferredLanguageFromSettings('en');
    return createTextModuleMock({ translate: (key, options) => key === 'workflows.run.attentionWaitRow' ? `${options?.step} is waiting for you`
        : key === 'workflows.run.attentionWaitRowMore' ? `${options?.step} and ${options?.count} more wait for you`
        : key === 'workflows.run.attentionApprovalRow' ? `Approve ${options?.step}`
        : key.startsWith('files.') ? tLoose(key) : key });
});
const { InboxWorkItemRow } = await import('./InboxWorkItemRow');
const { WorkspaceDestinationRow } = await import('@/components/appShell/workspace/WorkspaceDestinationRow');

describe('Inbox Work row stability', () => {
    it('passes the complete typed snooze refusal from Inbox to the Custom form', async () => {
        const { createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { InboxSessionRowMenu } = await import('./InboxSessionRowMenu');
        const { InboxRowMenu } = await import('../InboxRowMenu');
        const { SessionReminderDateTimeModal } = await import('@/components/reminders/laterMenu/SessionReminderDateTimeModal');
        const { Modal } = await import('@/modal');
        const refusal = {
            ok: false as const, errorCode: 'session_attention_changed', error: 'session_attention_changed',
            details: { reason: 'new_agent_work' }, requestId: 'inbox-snooze-refusal',
        };
        const show = vi.spyOn(Modal, 'show').mockReturnValue('custom-snooze');
        const screen = await renderScreen(<InboxSessionRowMenu session={createSessionFixture({ id: 'later', serverId: 'home' })}
            settle={async () => {}} setReminder={async () => { throw createActionExecuteFailureError(refusal); }} />);
        try {
            await act(async () => screen.findAllByType(InboxRowMenu)[0]?.props.onOpenChange(true));
            expect(screen.findAllByType(InboxRowMenu)[0]?.props.items.find(
                (item: { id: string }) => item.id === 'attention-reminder',
            )?.title).toBe('sessionsList.reminders.later');
            await act(async () => screen.findAllByType(InboxRowMenu)[0]?.props.onSelect('attention-reminder:custom'));
            const modal = show.mock.calls[0]?.[0];
            const form = modal?.props as React.ComponentProps<typeof SessionReminderDateTimeModal>;
            expect(await form.onSubmit({ remindAt: Date.now() + 60_000 })).toEqual(refusal);
            modal?.onRequestClose?.();
        } finally {
            await screen.unmount();
            show.mockRestore();
        }
    });

    it('offers Ask somebody… on a row only while it has open questions, for exactly those questions', async () => {
        const { captureServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { InboxSessionRowMenu } = await import('./InboxSessionRowMenu');
        const { InboxRowMenu } = await import('../InboxRowMenu');
        const { Modal } = await import('@/modal');
        const scope = { serverId: 'ask-home', accountId: 'ask-person' };
        captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
        const show = vi.spyOn(Modal, 'show').mockReturnValue('ask-somebody');
        let open = ['where', 'when'];
        const screen = await renderScreen(<InboxSessionRowMenu session={createSessionFixture({ id: 'asking', serverId: scope.serverId })}
            setReminder={async () => {}} readQuestions={() => open.map(id => ({ key: id, sessionTitle: 'Asking',
                address: { serverId: scope.serverId, sessionId: 'asking' },
                request: { kind: 'user_action', tool: 'AskUserQuestion', id, createdAt: 2, arguments: { questions: [{ question: id }] } } }))} />);
        const menu = () => screen.findAllByType(InboxRowMenu)[0]!.props;
        const offered = () => menu().items.some((item: { id: string }) => item.id === 'inbox.askSomebody');
        try {
            await act(async () => menu().onOpenChange(true));
            expect(offered()).toBe(true);
            await act(async () => menu().onSelect('inbox.askSomebody'));
            expect(show.mock.calls[0]?.[0].props).toMatchObject({ scope, items: [
                { occurrence: { requestId: 'where', sessionId: 'asking', accountId: scope.accountId } }, { occurrence: { requestId: 'when' } },
            ] });
            await act(async () => menu().onOpenChange(false));
            open = [];
            await act(async () => menu().onOpenChange(true));
            expect(offered()).toBe(false);
        } finally {
            await screen.unmount();
            show.mockRestore();
        }
    });

    it('presents an interrupted run without a hold as an Update through the shared Work mapping', async () => {
        const row = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'interrupted', state: 'interrupted' }), null);
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const item = groups.flatMap(group => group.items)[0];
        if (!item) throw new Error('interrupted_item_missing');
        const projected = buildInboxItems({ workGroups: groups, sessionPresentation: { sessionsNeedingAttention: [], readySessions: [],
            markAllReadTargets: [], pendingRequestHydrationTargets: [] }, workflowServerId: 'home', accountServerId: 'home', notices: [] });
        expect(projected[0]).toMatchObject({ type: 'update', view: 'updates' });
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        const rendered = screen.tree.root.findAll(node => node.props.testID === 'inbox.run.interrupted' && node.props.status !== undefined)[0];
        expect(rendered?.props.status).toMatchObject(resolveWorkStatusTone({ kind: 'workflow_run', facts: {
            state: 'interrupted', word: rendered?.props.status.word, failureUnseen: false, invocationAttentionRequired: false,
            inAttentionWindow: false,
        } }));
    });
    it('names the failed scheduled Run and shows its Agent failure once in Updates', async () => {
        const summary = createWorkflowRunSummaryFixture({ id: 'digest', state: 'failed', failureUnseen: true,
            errorCode: 'claude_sdk_stream_error' });
        const row = { ...workflowRunRowFromSummary(summary, null),
            metadata: { kind: 'available', value: { title: 'Review recent usage' } } as const };
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const item = groups.flatMap(group => group.items)[0]!;
        const projected = buildInboxItems({ workGroups: groups, sessionPresentation: { sessionsNeedingAttention: [], readySessions: [],
            markAllReadTargets: [], pendingRequestHydrationTargets: [] }, workflowServerId: 'home', accountServerId: 'home', notices: [] });
        expect(projected).toMatchObject([{ title: 'Review recent usage', view: 'updates', context: 'errors.agentStoppedWithError' }]);
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        expect(screen.getTextContent()).toContain('Review recent usage');
        expect(screen.getTextContent().split('errors.agentStoppedWithError')).toHaveLength(2);
        await screen.unmount();
    });

    it('reads a failed Run with unavailable history in the same Updates anatomy as a named Run', async () => {
        const summary = createWorkflowRunSummaryFixture({ id: 'failed-unreadable', state: 'failed', failureUnseen: true });
        const row = { ...workflowRunRowFromSummary(summary, null),
            metadata: { kind: 'unavailable', reason: 'history_not_readable' } as const };
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const item = groups.flatMap(group => group.items)[0];
        if (!item) throw new Error('Expected failed Run');
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        expect(screen.getTextContent()).toContain('workflows.run.untitled');
        expect(screen.getTextContent()).not.toContain('workflows.readState.historyTitle');
        expect(screen.findAllByTestId('inbox.run.failed-unreadable.review')).toHaveLength(0);
        expect(screen.findAll(node => node.type === Icon && node.props.name === 'timer')).toHaveLength(1);
        await screen.unmount();
    });

    it('names a Run that failed before it started by its Workflow', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const definitionId = '10000000-0000-4000-8000-000000000009';
        const scope = { serverId: 'home', accountId: 'account-1' };
        const applied = getAppliedActiveServerSnapshot();
        const available = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot({ ...applied, serverId: scope.serverId });
        storage.getState().activateProfileScope(scope);
        storage.setState({ settingsScope: scope, artifacts: { [definitionId]: {
            id: definitionId, title: 'Nightly check', isDecrypted: true, seq: 1, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1,
            ownerAccountId: scope.accountId, access: 'owner',
            rawHeader: { kind: 'workflow-definition.v1', definitionId, metadata: { title: 'Nightly check' },
                revision: { headerVersion: 1, bodyVersion: 1 }, previewSteps: [] },
        } as never } });
        const row = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'never-started', state: 'failed', failureUnseen: true,
            sourceArtifactId: definitionId, availability: { inspectExecution: false } }), null);
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const screen = await renderScreen(<InboxWorkItemRow item={groups.flatMap(group => group.items)[0]!} spansHomes={false} workflowServerId="home"
            identityDisplay="none" presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        try { expect(screen.getTextContent()).toContain('Nightly check'); }
        finally { await screen.unmount(); storage.setState(storage.getInitialState(), true); publishAppliedActiveServerSnapshot(applied, available); }
    });

    it.each(['stalled', 'landing', 'snoozed'] as const)('asks for the content of the unread Session a %s row names', async kind => {
        const { sync } = await import('@/sync/sync');
        const hydrate = vi.spyOn(sync, 'hydrateSessionListRows');
        const session = createSessionFixture({ id: `unread-${kind}`, serverId: 'home', encryptionMode: 'e2ee',
            encryptedContentAvailability: undefined, metadata: null });
        const row = { key: `${kind}:${session.id}`, session };
        const item: InboxWorkItem = kind === 'snoozed' ? { kind, ...row, remindAt: Date.now() + 60_000 }
            : kind === 'landing' ? { kind, ...row, link: { number: 12, title: 'Fix', state: 'open', url: 'https://example.test/12' } }
                : { kind, ...row };
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="popover" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        try {
            expect(hydrate.mock.calls.flatMap(([addresses]) => addresses)).toEqual([{ serverId: 'home', sessionId: session.id }]);
            expect(screen.getTextContent()).toContain('message.provenanceSession');
            expect(screen.getTextContent()).not.toContain('session.access.lockedTitleFallback');
        } finally { await screen.unmount(); hydrate.mockRestore(); }
    });

    it('offers a Session row to the workspace as the same page its press opens', async () => {
        const session = createSessionFixture({ id: 'stuck', serverId: 'home' });
        const item = { kind: 'stalled', key: 'stalled:stuck', session } as const;
        const navigate = vi.fn();
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="popover" navigate={navigate} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        try {
            await screen.pressByTestIdAsync('inbox.stalled.stuck');
            expect(navigate).toHaveBeenCalledTimes(1);
            expect(screen.findAllByType(WorkspaceDestinationRow).map(node => node.props.href)).toEqual([navigate.mock.calls[0]?.[0]]);
        } finally { await screen.unmount(); }
    });

    it.each([true, false])('says an unread Session is unread once (state column: %s)', async (wide) => {
        const responsive = await import('@/utils/platform/responsive');
        const tablet = vi.spyOn(responsive, 'useIsTablet').mockReturnValue(wide);
        const session = createSessionFixture({ id: 'read-later', serverId: 'home', active: true, activeAt: 1000, latestTurnStatus: 'completed',
            metadata: { path: '/home/alice/garden', host: 'test-host', displayName: 'Compost notes' },
            viewer: { latestFailureSeq: null, readState: { state: 'tracking', lastViewedSessionSeq: 0, unreadSince: null },
                relevance: { relevant: true, reasons: ['owned_by_me'] }, follow: { follows: false, notificationLevel: null, includeInVoice: true },
                notification: { level: 'important', source: 'owner' },
                attention: { needsAttention: true, reasons: ['ready_after_read'], primary: 'ready_after_read', presentation: 'full' } } });
        const candidate = buildSessionActivityAttention({ session, nowMs: 1000 });
        const item = { kind: 'session', key: 'session:read-later', entry: { candidate, pendingPermissions: [], pendingUserActions: [] } } as unknown as InboxWorkItem;
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        try {
            const word = candidate.workStatus.word.toLowerCase();
            expect(word).not.toBe('');
            expect(screen.getTextContent().toLowerCase().split(word)).toHaveLength(2);
        } finally { await screen.unmount(); tablet.mockRestore(); }
    });

    it('shows distinct compact Home labels in narrow Session Updates', async () => {
        const { buildActivityOverviewFromSource } = await import('@/activity/source/buildActivityOverviewFromSource');
        const responsive = await import('@/utils/platform/responsive');
        const tablet = vi.spyOn(responsive, 'useIsTablet').mockReturnValue(false);
        const host = 'nldw3-5-36-32.long-shared-tailnet.example.test:8443';
        const homes = ['north', 'south'].map((suffix) => ({
            id: 'home-' + suffix, name: '', serverUrl: `https://${host}/${suffix}/`,
            createdAt: 1, updatedAt: 1, lastUsedAt: 1, source: 'manual' as const,
        }));
        const sessions = homes.map((home) => createSessionFixture({ id: 'session-' + home.id, serverId: home.id,
            metadata: { path: '/home/alice/garden', displayName: 'Session ' + home.id, host: 'dev-machine' } }));
        const overview = buildActivityOverviewFromSource({
            source: {
                isDataReady: true, activeServerId: 'current-home',
                sessionsById: Object.fromEntries(sessions.map(session => [session.id, session])),
                serverProfilesById: Object.fromEntries(homes.map(home => [home.id, home])),
                sessionListRowsByServerId: {}, ordinarySessionListMembershipByServerId: {},
                sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
            },
            addresses: sessions.map((session, index) => ({ sessionId: session.id, serverId: homes[index]!.id })),
            nowMs: 1000,
        });
        expect(overview.candidates).toHaveLength(2);
        const screen = await renderScreen(<>{overview.candidates.map((candidate) => (
            <InboxWorkItemRow key={candidate.sessionId}
                item={{ kind: 'session', key: candidate.sessionId, foldedUnderRunId: null,
                    entry: { candidate, pendingPermissions: [], pendingUserActions: [] } }}
                spansHomes workflowServerId="current-home" identityDisplay="none" presentation="screen"
                navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />
        ))}</>);
        try {
            expect(screen.getTextContent()).not.toContain('https://');
            for (const suffix of ['north', 'south']) {
                const shownHome = `${host}/${suffix}`;
                expect(screen.getTextContent()).toContain(shownHome);
                expect(screen.getTextContent()).not.toContain(shownHome + '/');
                expect(screen.findByTestId(`inbox.session.session-home-${suffix}`)?.props.accessibilityLabel).toContain(shownHome);
            }
        } finally { await screen.unmount(); tablet.mockRestore(); }
    });

    it('opens failed Run updates directly from the run row', async () => {
        const row = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'failed', state: 'failed', failureUnseen: true }), null);
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const item = groups.flatMap(group => group.items)[0];
        if (!item) throw new Error('failed_item_missing');
        const navigate = vi.fn();
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={navigate} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        await screen.pressByTestIdAsync('inbox.run.failed');
        expect(navigate).toHaveBeenCalledWith('/workflows/runs/failed?serverId=home');
        await screen.unmount();
    });
    it('opens the canonical PR URL as the Landing primary action even in a list-detail Inbox', async () => {
        const restoreAuth = installSignedOutAuthForTest();
        // URL opening is a local Action; keep its real policy/executor and mock only native Linking.
        await import('@/sync/ops/actions/defaultActionExecutor');
        openUrl.mockClear();
        const session = createSessionFixture({ id: 'landing', serverId: 'home' });
        const navigate = vi.fn();
        const onSelectItem = vi.fn();
        const item = { kind: 'landing', key: 'landing:landing', session,
            link: { sessionId: session.id, serverId: 'home', number: 42, url: 'https://github.com/acme/widgets/pull/42', state: 'open', observedAt: 100 } } as const;
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={navigate} onSelectItem={onSelectItem} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        expect(JSON.stringify(screen.tree.toJSON())).toContain(en.files.sourceControlOperations.update.pullRequests.states.open);
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('files.sourceControl.pullRequests.states.open');
        try {
            await act(async () => { screen.findHostByTestId('inbox.landing.landing')!.props.onPress(); });
            await vi.waitFor(() => expect(openUrl).toHaveBeenCalledWith(item.link.url));
            expect(navigate).not.toHaveBeenCalled();
            expect(onSelectItem).not.toHaveBeenCalled();
        } finally { await screen.unmount(); restoreAuth(); }
    });
    it('renders the held-step names from the Run summary through the real Inbox projection and row', async () => {
        const row = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'held', state: 'waiting_for_review', attentionRequired: true,
            heldStep: { invocationId: 'review', label: 'Review the changelog', laneLabel: 'Changelog' } }), null);
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const item = groups.flatMap(group => group.items)[0];
        if (!item) throw new Error('held_item_missing');
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        const content = JSON.stringify(screen.tree.toJSON());
        expect(content).toContain('Review the changelog is waiting for you');
        expect(content).toContain('Changelog');
    });
    it('names the first of several holds and how many more wait (DESIGN-17 R4)', async () => {
        const row = workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: 'held5', state: 'waiting_for_review', attentionRequired: true,
            heldCount: 5, heldStep: { invocationId: 'review', label: 'Review the changelog draft' } }), null);
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [row], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const item = groups.flatMap(group => group.items)[0];
        if (!item) throw new Error('held_item_missing');
        const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
            presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
        expect(JSON.stringify(screen.tree.toJSON())).toContain('Review the changelog draft and 4 more wait for you');
    });
    it('tells two approval-held Runs apart by the step each one waits on, from the Run summary alone', async () => {
        const approvalRun = (id: string, stepName: string, title: string) => workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
            id, state: 'paused', attentionRequired: true, invocationAttentionRequired: true,
            stepProgress: { completed: 0, total: 2, destinations: [
                { sourceKey: '$root', blockId: `${id}-block`, ordinal: 1, name: stepName, sessionIds: [],
                    observation: { recordId: `${id}-record`, sequence: '1', attempt: '0', contentRevision: '4',
                        lifecycle: 'waiting_for_approval', blockKind: 'action' } },
            ] } }), { kind: 'available', value: { title } });
        const rows = [approvalRun('digest', 'Send the weekly digest', 'Weekly digest'), approvalRun('notes', 'Publish the release notes', 'Release notes')];
        const groups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: rows, automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
        const items = groups.flatMap(group => group.items);
        expect(items).toHaveLength(2);
        const lines: string[] = [];
        for (const item of items) {
            const screen = await renderScreen(<InboxWorkItemRow item={item} spansHomes={false} workflowServerId="home" identityDisplay="none"
                presentation="screen" navigate={vi.fn()} settle={vi.fn(async () => {})} setReminder={vi.fn(async () => {})} />);
            lines.push(JSON.stringify(screen.tree.toJSON()));
            await screen.unmount();
        }
        // The need leads, so a narrow row that truncates the line trims the step name, never the need.
        expect(lines[0]).toContain('Approve Send the weekly digest');
        expect(lines[1]).toContain('Approve Publish the release notes');
        expect(lines[0]).not.toContain('Publish the release notes');
        // The Run's own name titles the row when the summary's metadata carries it.
        expect(lines[0]).toContain('Weekly digest');
        expect(lines[1]).toContain('Release notes');
    });
    it('does not repaint an unchanged real row when another Inbox run updates', async () => {
        const run = (id: string, updatedAt: string) => workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id, state: 'interrupted', updatedAt }), null);
        const a = run('a', '2026-09-30T11:00:00.000Z');
        const b = run('b', '2026-09-30T11:00:00.000Z');
        const input = { sessionEntries: [], workflowRuns: [a, b], automationRuns: [], automationServerId: null,
            openApprovals: [], stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null };
        const first = buildInboxWorkGroups(input);
        const actions = { navigate: vi.fn(), settle: vi.fn(async () => {}), setReminder: vi.fn(async () => {}) };
        const draw = (items: readonly InboxWorkItem[]) => <>{items.map((item) => <InboxWorkItemRow key={item.key} item={item}
            spansHomes={false} workflowServerId="home" identityDisplay="none" presentation="screen" {...actions} />)}</>;
        const screen = await renderScreen(draw(first.flatMap((group) => group.items)));
        expect(screen.findHostByTestId('inbox.run.a.summary')).not.toBeNull();
        expect(screen.findHostByTestId('inbox.run.b.summary')).not.toBeNull();
        const before = paints.get('inbox.run.a.summary');
        const changedBefore = paints.get('inbox.run.b.summary') ?? 0;
        expect(before).toBeGreaterThan(0);
        const next = buildInboxWorkGroups({ ...input, workflowRuns: [a, run('b', '2026-09-30T11:05:00.000Z')] }, first);
        await screen.update(draw(next.flatMap((group) => group.items)));
        expect(paints.get('inbox.run.a.summary')).toBe(before);
        expect(paints.get('inbox.run.b.summary')).toBeGreaterThan(changedBefore);
    });
});
