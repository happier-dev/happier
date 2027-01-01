import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import { Text } from '@/components/ui/text/Text';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { createInboxAttentionFixture, createInboxApprovalArtifactFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { readOpenApprovalInboxEntry } from '@/sync/domains/artifacts/approvalArtifactAdmission';
import { createAccountNoticeArtifactFixture, createUsageNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { readInboxArtifactEntry } from '@/sync/domains/artifacts/inboxArtifacts';
import { buildInboxWorkGroups } from '@/activity/presentation/buildInboxWorkGroups';
import { buildInboxItems } from './inboxItems';
import type { InboxView } from './InboxContent';
import { evaluateMachineVitalsAlertsV1 } from '@happier-dev/protocol/machines/vitals/evaluateMachineVitalsAlertsV1';
import { MachineVitalsAlertsPolicyV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsAlertsV1';
import { MachineVitalsNotificationV1Schema } from '@happier-dev/protocol/activity/webhookPayload';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { Modal } from '@/modal';
import { t } from '@/text';
import { InboxWorkRow } from './InboxWorkRow';
import { resolveUsagePageInitialFilters } from '@/components/settings/usage/usageRouteParams';
import { resolveConnectedServiceDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/inbox' }).module;
});

function createModel(includeApproval = true, actionId: 'ui.voice_global.start' | 'file.editor.save' = 'ui.voice_global.start'): InboxModel {
    const openApprovals = includeApproval ? [createInboxApprovalArtifactFixture({ id: 'voice-start', title: 'Start Voice',
        actionId, serverIdentityId: 'srv_voice-home', sourceServerId: 'voice-home' })] : [];
    const workGroups = buildInboxWorkGroups({ sessionEntries: [], workflowRuns: [], automationRuns: [],
        automationServerId: null, openApprovals: openApprovals.map(artifact => readOpenApprovalInboxEntry(artifact)!),
        stalledSessions: [], landings: [], snoozed: [], resolveSession: () => null, resolveOriginRunId: () => null });
    const sessionPresentation = { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] };
    return {
        confirmMachineSignIn: async () => ({ ok: false, errorCode: 'auth_request_expired', error: 'auth_request_expired' }),
        invokePluginSessionControl: async () => ({ kind: 'unavailable' }),
        source: { isDataReady: true, sessionsById: {}, sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {}, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {}, audienceScopes: new Map() },
        openApprovals,
        friendRequests: [], sessionPresentation,
        targetBySessionAddress: new Map(), actionOperationEntries: [], pendingReadKeys: new Set(),
        readUnavailableReasonBySessionAddress: new Map(), markAllReadUnavailableReason: null,
        markAllPending: false, isLoading: false, hasPrimaryAttention: true, hasContent: true, showCaughtUp: false,
        workGroups,
        spansHomes: false, ...createInboxAttentionFixture(),
        items: buildInboxItems({ workGroups, sessionPresentation, workflowServerId: null, accountServerId: null, notices: [] }),
        openUsageNotices: [], dismissUsageNotice: async () => {},
        markRead: async () => new Map(), resolveActionOperation: () => {}, settle: async () => {}, setReminder: async () => {},
    };
}

async function renderHostedInbox(model: InboxModel, view?: InboxView) {
    const { InboxContent } = await import('./InboxContent');
    function HostedInbox() {
        const [route, setRoute] = React.useState('/inbox');
        const navigation = React.useMemo<DestinationNavigation>(() => ({
            push: href => setRoute(String(href)), replace: href => setRoute(String(href)), back: () => setRoute('/inbox'),
        }), []);
        return <DestinationInstanceHost tabId="inbox-qa" ref={{ kind: 'inbox', params: {} }} pathname={route} focused visible navigation={navigation}>
            {route === '/inbox' ? <InboxContent model={model} view={view} /> : <Text testID="opened-destination">{route}</Text>}
        </DestinationInstanceHost>;
    }
    return renderScreen(<HostedInbox />);
}

it('opens an approval in the workspace hosting the Inbox, retaining its exact Home', async () => {
    const screen = await renderHostedInbox(createModel());
    await screen.pressByTestIdAsync('inbox.approval.voice-start');
    expect(screen.findByTestId('opened-destination')?.props.children).toBe('/inbox/approvals/voice-start?serverId=voice-home');
});

it('reviews the file draft over the Inbox without replacing the editor’s destination', async () => {
    const screen = await renderHostedInbox(createModel(true, 'file.editor.save'));
    const show = vi.spyOn(Modal, 'show').mockReturnValue('review');
    try {
        await screen.pressByTestIdAsync('inbox.approval.voice-start');
        expect(show).toHaveBeenCalledWith(expect.objectContaining({
            props: expect.objectContaining({ artifactId: 'voice-start', serverId: 'voice-home' }),
            chrome: expect.objectContaining({ phonePresentation: 'sheet' }),
        }));
        expect(screen.findByTestId('opened-destination')).toBeNull();
    } finally {
        show.mockRestore();
    }
});

it('opens Usage in the Inbox workspace and dismisses a notice without opening another destination', async () => {
    const artifact = createUsageNoticeArtifactFixture();
    const dismiss = vi.fn(async (_entry: InboxModel['openUsageNotices'][number]) => {});
    const model = { ...createModel(false),
        openUsageNotices: [readInboxArtifactEntry(artifact)!.usageNotice!], dismissUsageNotice: dismiss,
        setAccountNoticeReminder: vi.fn(async () => {}),
    };
    const screen = await renderHostedInbox(model, 'updates');
    // The same reminder every other notice row offers.
    await chooseDropdownMenuItem(screen, `inbox.usage-notice.dismiss.${artifact.id}`, 'attention-reminder:3600000');
    expect(model.setAccountNoticeReminder).toHaveBeenCalledWith(model.openUsageNotices[0], expect.any(Number), undefined);
    await chooseDropdownMenuItem(screen, `inbox.usage-notice.dismiss.${artifact.id}`, 'inbox.dismiss');
    expect(dismiss.mock.calls[0]?.[0]).toEqual(model.openUsageNotices[0]);
    expect(screen.findByTestId(`inbox.usage-notice.${artifact.id}`)).not.toBeNull();
    // The notice carries its row anatomy (GO 344 RI D11): the service's mark, a title naming it, the evidence and its time.
    const row = screen.findAllByType(InboxWorkRow).find(node => node.props.testID === `inbox.usage-notice.${artifact.id}`)!;
    expect(row.props.title).not.toBe(artifact.header?.title);
    expect(row.props.title).toContain(resolveConnectedServiceDisplayName('happier.agent.codex', t));
    expect(row.props.facts).toHaveLength(1);
    expect(row.props.mark).toBeTruthy();
    expect(row.props.time).toBeTruthy();
    await screen.pressByTestIdAsync(`inbox.usage-notice.${artifact.id}`);
    // Opening an allowance notice lands on Plans, naming that allowance (GO 344 RI D12).
    const opened = new URL(String(screen.findByTestId('opened-destination')?.props.children), 'https://app.test');
    expect(opened.pathname).toBe('/settings/usage');
    expect(resolveUsagePageInitialFilters(Object.fromEntries(opened.searchParams))).toMatchObject({ layoutId: 'plans',
        allowance: { serviceId: 'happier.agent.codex', profileId: 'profile-a' } });
});

it('files a machine alert under Machines, opens the tab its push would, and dismisses through the notice owner', async () => {
    const notice = {
        topic: 'resource_limit', phase: 'started', kind: 'memory_pressure', machineId: 'edge-1-id', machineName: 'edge-1',
        at: 2_000_000, since: 1_700_000, guardEnabled: false,
        evidence: { level: 'critical', sustainMs: 300_000, swapUsedBytes: 1.8 * 2 ** 30, swapTotalBytes: 2 * 2 ** 30 },
    } as const;
    const artifact = createAccountNoticeArtifactFixture({ id: 'notice-machine', header: {
        source: { kind: 'host', topic: 'resource_limit' }, page: undefined,
        title: 'edge-1 is short on memory', notice, remindAt: Date.now() + 60_000,
    } });
    const dismiss = vi.fn(async (_entry: InboxModel['openUsageNotices'][number]) => {});
    const model = { ...createModel(false),
        openUsageNotices: [readInboxArtifactEntry(artifact)!.usageNotice!],
        dismissUsageNotice: dismiss, setAccountNoticeReminder: vi.fn(async () => {}),
    };
    const screen = await renderHostedInbox(model, 'updates');
    // A reminder already set can be taken back from the row.
    await chooseDropdownMenuItem(screen, 'inbox.machine-notice.dismiss.notice-machine', 'attention-reminder:remove');
    expect(model.setAccountNoticeReminder).toHaveBeenCalledWith(model.openUsageNotices[0], null, undefined);
    expect(screen.findByTestId('inbox.section.machines')).not.toBeNull();
    expect(screen.findByTestId('inbox.section.usage')).toBeNull();
    expect(screen.getTextContent()).toContain('edge-1 is short on memory');
    expect(screen.getTextContent()).toContain('Critical for 5 min · swap 1.8 of 2 GiB');
    await chooseDropdownMenuItem(screen, 'inbox.machine-notice.dismiss.notice-machine', 'inbox.dismiss');
    expect(dismiss.mock.calls[0]?.[0]).toEqual(model.openUsageNotices[0]);
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    try {
        dismiss.mockRejectedValueOnce(createActionExecuteFailureError({
            ok: false, errorCode: 'usage_notice_changed', error: 'usage_notice_changed',
        }));
        await chooseDropdownMenuItem(screen, 'inbox.machine-notice.dismiss.notice-machine', 'inbox.dismiss');
        const details = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === t('approvals.technicalDetails'));
        expect(details?.onPress).toBeDefined();
        details?.onPress?.();
        expect(alert.mock.calls.at(-1)?.[1]).toContain('usage_notice_changed');
    } finally {
        alert.mockRestore();
    }
    await screen.pressByTestIdAsync('inbox.machine-notice.notice-machine');
    expect(screen.findByTestId('opened-destination')?.props.children).toBe('/machines/edge-1-id?tab=processes&sort=memory');
});

it('reports the sustained CPU threshold rather than the latest qualifying minute as an interval value', async () => {
    const policy = MachineVitalsAlertsPolicyV1Schema.parse({ cpu: { enabled: true, abovePct: 82.5, sustainMs: 120_000 } });
    const [transition] = evaluateMachineVitalsAlertsV1({
        policy, episodes: [], now: 120_000,
        records: [83.5, 98].map((cpu, index) => ({
            t: (index + 1) * 60_000, cpu, cpuMax: cpu, mem: 0, memMax: 0,
            lvl: 'calm' as const, swp: null, rx: null, tx: null,
        })),
    });
    expect(transition?.episode.state).toBe('fired');
    const notice = MachineVitalsNotificationV1Schema.parse({
        topic: 'resource_limit', phase: 'started', kind: 'cpu_busy', machineId: 'edge-1-id', machineName: 'edge-1',
        at: transition!.episode.at, since: transition!.since, guardEnabled: false, evidence: transition!.evidence,
    });
    const header = { v: 1, kind: 'usage_notice.v1', title: 'CPU alert', status: 'open', notice } as const;
    const artifact = createUsageNoticeArtifactFixture({ id: 'notice-cpu', header, rawHeader: header,
        body: JSON.stringify({ v: 1, notice }) });
    const model = { ...createModel(false),
        openUsageNotices: [readInboxArtifactEntry(artifact)!.usageNotice!],
    };
    const screen = await renderHostedInbox(model, 'updates');
    expect(screen.getTextContent()).toContain(t('machineVitals.alerts.cpu.when', {
        threshold: '82.5%', sustain: '2 min',
    }));
    expect(screen.getTextContent()).not.toContain('98%');
});

