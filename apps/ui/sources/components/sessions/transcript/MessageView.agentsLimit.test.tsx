import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { renderScreen as renderBareScreen } from '@/dev/testkit/render/renderScreen';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource as renderScreen } from '@/dev/testkit/sessionTranscriptSource';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';

installApprovalCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text') });
// The Session RPC transport is a network boundary; the runner acknowledges an abort without a body.
const sessionRpc = vi.hoisted(() => vi.fn(async (_request: { sessionId: string; method: string }) => undefined));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope')>()),
    sessionRpcWithPreferredSessionScope: sessionRpc,
}));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
await import('./MessageView');

beforeEach(() => homes.reset());
afterEach(() => { vi.restoreAllMocks(); standardCleanup(); });

it('offers to stop one of the working agents when the Home refused the turn, and sends the kept words once one stopped', async () => {
    const { MessageView } = await import('./MessageView');
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('limit-sheet');
    const { storage } = await import('@/sync/domains/state/storage');
    const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { alwaysOnAccountPlanFixture } = await import('@/dev/testkit/fixtures/alwaysOnAccountPlan');
    const { buildSessionUsageLimitRecoveryPresentation } = await import('../usageLimitRecovery/sessionUsageLimitRecoveryPresentation');
    const { translateUsageLimitRecoveryPresentationKey } = await import('../usageLimitRecovery/translateUsageLimitRecoveryPresentationKey');
    // What the Session loop commits for the Home's 429 (sessionTurnPublication.ts).
    const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 1_000,
        failureCause: { code: 'concurrent_interactive_runs_limit', phase: 'turn_start', failureReason: 'usage_limit', retryable: false } } satisfies SessionRuntimeIssueV1;
    // No reset ever frees a place, so the card that waits for one stays away.
    expect(buildSessionUsageLimitRecoveryPresentation({ featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed',
        recoveryState: null, settings: { v: 1, mode: 'ask' }, translate: translateUsageLimitRecoveryPresentationKey })).toBeNull();

    await homes.addHome({ name: 'Cloud', serverUrl: 'https://agents-limit.example', serverIdentityId: 'srv_agents_limit', accountId: 'owner' });
    const serverId = (await import('@/sync/domains/server/serverProfiles')).getActiveServerId();
    const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    act(() => { storage.setState({ profileScope: { serverId, accountId: 'owner' } }); publishAppliedActiveServerSnapshot(getActiveServerSnapshot()); });
    const plan = alwaysOnAccountPlanFixture('free');
    homes.answer(serverId, '/v1/account/plan?includeQuota=1', { body: { ...plan, limits: { ...plan.limits, concurrentInteractiveRuns: 2 },
        quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [], live: { workflowRuns: 0, activeVoiceSessions: 0, connectedMachines: 1, concurrentAgents: 2, sandboxAvailableMillicredits: null } } } });
    const working = (id: string, status: 'in_progress' | 'completed', shared = false) => createSessionListRenderableSessionFixture({
        id, latestTurnStatus: status, metadata: null, ...(shared ? { owner: 'someone-else' } : {}) });
    const publish = (rows: readonly ReturnType<typeof working>[]) => act(async () => {
        storage.setState({ sessionListRowsByServerId: { [serverId]: Object.fromEntries(rows.map(row => [row.id, row])) } });
    });
    await publish([working('busy-1', 'in_progress'), working('busy-2', 'in_progress'), working('idle', 'completed'), working('theirs', 'in_progress', true)]);
    const failure = reducer(createReducer(), [normalizeRawMessage('failure', 'failure', 1_000, { role: 'agent', content: { type: 'acp', agentId: 'custom-acp',
        data: { type: 'message', message: 'Agent turn failed: usage limit' } }, meta: { source: 'runtime', runtimeIssueV1: issue } }, { seq: 2 })!]).messages[0]!;
    // The refused words never reach the history: the Home keeps them as the message its refusal blocked.
    const waiting: PendingMessage = { id: 'original', localId: 'original', createdAt: 1, updatedAt: 1, source: 'server_pending', text: 'Add a dark theme', rawRecord: null,
        pendingOutboxScope: { serverId, accountId: 'owner' }, pendingDeliveryStatus: 'blocked',
        pendingDeliveryBlockedReason: 'delivery_outcome_uncertain', pendingDeliveryRuntimeIssue: issue, pendingRecovery: { canSendAsNew: true } };
    act(() => storage.getState().applyPendingMessages('s1', [waiting]));
    const source = { ...createTestSessionTranscriptSource({ sessionId: 's1', serverId, messages: [failure],
        interaction: { canSendMessages: true, canApprovePermissions: true } }),
        useSessionTurns: () => [{ turnId: 'refused', status: 'failed', startedAt: 1, updatedAt: 1_000, lastRuntimeIssue: issue } satisfies SessionTurnV1],
    };
    // The queue's own request and its settlement are covered in pendingQueueV2.*.test.ts.
    const sentAgain = vi.spyOn(sync, 'sendPendingDeliveryAsNew').mockResolvedValue('again');
    const screen = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" serverId={serverId} />, source);
    expect(screen.getTextContent().toLowerCase()).toContain(t('planSurface.quotaLive.agents').toLowerCase());
    await screen.pressByTestIdAsync('transcript-turn-failure-stop-another');
    await waitForHomeGovernance(() => expect(show).toHaveBeenCalled());
    const shown = show.mock.calls.at(-1)?.[0];
    if (!shown) throw new Error('Expected the limit sheet');
    const Sheet = shown.component as React.ComponentType<Record<string, unknown>>;
    const onClose = vi.fn();
    const setChrome = vi.fn();
    const read = vi.spyOn(sync, 'hydrateSessionListRows').mockResolvedValue(undefined);
    const sheet = await renderBareScreen(<Sheet {...shown.props} onClose={onClose} setChrome={setChrome} />);
    // The sheet names the limit, and lists the Account's own working Sessions only.
    await waitForHomeGovernance(() => expect(setChrome).toHaveBeenLastCalledWith(expect.objectContaining({
        title: t('planLimit.agentsTitle'), subtitle: t('planLimit.agentsLead', { plan: t('planSurface.free'), limit: '2', working: '2' }) })));
    // On a phone no list is open beneath the sheet, so the sheet asks for the names it shows.
    expect(read).toHaveBeenCalledWith([{ serverId, sessionId: 'busy-1' }, { serverId, sessionId: 'busy-2' }], { contentDemand: 'list-display' });
    expect(sheet.findByTestId('agents-limit-sheet.stop:busy-1')).not.toBeNull();
    expect(sheet.findByTestId('agents-limit-sheet.stop:idle')).toBeNull();
    expect(sheet.findByTestId('agents-limit-sheet.stop:theirs')).toBeNull();
    await sheet.pressByTestIdAsync('agents-limit-sheet.stop:busy-2');
    await waitForHomeGovernance(() => expect(sessionRpc).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'busy-2', method: 'abort' })));
    // Nothing is sent before the Home recorded the end of that turn.
    expect(sentAgain).not.toHaveBeenCalled();
    const confirmation = holdNativeConfirmation();
    await publish([working('busy-1', 'in_progress'), working('busy-2', 'completed')]);
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledOnce());
    // Sending a message again asks its own question first, as the message's menu does.
    confirmation.settle(true);
    await waitForHomeGovernance(() => expect(sentAgain).toHaveBeenCalledWith('s1', 'original', expect.objectContaining({ serverId })));
});
