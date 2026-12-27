import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';

import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen as renderBareScreen } from '@/dev/testkit/render/renderScreen';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource as renderScreen } from '@/dev/testkit/sessionTranscriptSource';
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
    const { registerSessionComposerPresentationTarget } = await import('../presentation/sessionComposerPresentationTargets');
    const { buildSessionUsageLimitRecoveryPresentation } = await import('../usageLimitRecovery/sessionUsageLimitRecoveryPresentation');
    // What the Session loop commits for the Home's 429 (sessionTurnPublication.ts).
    const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 1_000,
        failureCause: { code: 'concurrent_interactive_runs_limit', phase: 'turn_start', failureReason: 'usage_limit', retryable: false } } satisfies SessionRuntimeIssueV1;
    // No reset ever frees a place, so the card that waits for one stays away.
    expect(buildSessionUsageLimitRecoveryPresentation({ featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed',
        recoveryState: null, settings: { v: 1, mode: 'ask' }, translate: key => key })).toBeNull();

    await homes.addHome({ name: 'Cloud', serverUrl: 'https://agents-limit.example', serverIdentityId: 'srv_agents_limit', accountId: 'owner' });
    const serverId = (await import('@/sync/domains/server/serverProfiles')).getActiveServerId();
    const plan = alwaysOnAccountPlanFixture('free');
    homes.answer(serverId, '/v1/account/plan?includeQuota=1', { body: { ...plan, limits: { ...plan.limits, concurrentInteractiveRuns: 2 },
        quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [], live: { workflowRuns: 0, activeVoiceSessions: 0, connectedMachines: 1, concurrentAgents: 2, sandboxAvailableMillicredits: null } } } });
    const working = (id: string, status: 'in_progress' | 'completed', shared = false) => createSessionListRenderableSessionFixture({
        id, latestTurnStatus: status, ...(shared ? { owner: 'someone-else' } : {}) });
    const publish = (rows: readonly ReturnType<typeof working>[]) => act(async () => {
        storage.setState({ sessionListRowsByServerId: { [serverId]: Object.fromEntries(rows.map(row => [row.id, row])) } });
    });
    await publish([working('busy-1', 'in_progress'), working('busy-2', 'in_progress'), working('idle', 'completed'), working('theirs', 'in_progress', true)]);
    const failure = reducer(createReducer(), [normalizeRawMessage('failure', 'failure', 1_000, { role: 'agent', content: { type: 'acp', agentId: 'custom-acp',
        data: { type: 'message', message: 'Agent turn failed: usage limit' } }, meta: { source: 'runtime', runtimeIssueV1: issue } }, { seq: 2 })!]).messages[0]!;
    const input: Message = { kind: 'user-text', id: 'committed', seq: 1, localId: 'original', createdAt: 1, text: 'Add a dark theme' };
    const source = { ...createTestSessionTranscriptSource({ sessionId: 's1', serverId, messages: [input, failure],
        interaction: { canSendMessages: true, canApprovePermissions: true } }),
        useSessionTurns: () => [{ turnId: 'refused', status: 'failed', startedAt: 1, updatedAt: 1_000, lastRuntimeIssue: issue,
            transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1] } } satisfies SessionTurnV1],
    };
    const submitted: (string | undefined)[] = [];
    const unregister = registerSessionComposerPresentationTarget({ serverId, sessionId: 's1' }, {
        readSnapshot: () => ({ revision: 0, ref: { kind: 'session', sessionId: 's1' }, text: '', references: [], attachments: [], layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true }, state: { focused: false, editable: true, submittable: true, submitting: false, running: false } }),
        readRevision: () => 0, replace: () => 1,
        submitDraft: async options => { submitted.push(options?.inputTextOverride); return { ok: true, result: {} }; },
    });
    try {
        const screen = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" serverId={serverId} />, source);
        expect(screen.getTextContent().toLowerCase()).toContain(t('planSurface.quotaLive.agents').toLowerCase());
        expect(screen.findByTestId('transcript-turn-failure-retry')).not.toBeNull();
        await screen.pressByTestIdAsync('transcript-turn-failure-stop-another');
        await waitForHomeGovernance(() => expect(show).toHaveBeenCalled());
        const shown = show.mock.calls.at(-1)?.[0];
        if (!shown) throw new Error('Expected the limit sheet');
        const Sheet = shown.component as React.ComponentType<Record<string, unknown>>;
        const onClose = vi.fn();
        const setChrome = vi.fn();
        const sheet = await renderBareScreen(<Sheet {...shown.props} onClose={onClose} setChrome={setChrome} />);
        // The sheet names the limit, and lists the Account's own working Sessions only.
        await waitForHomeGovernance(() => expect(setChrome).toHaveBeenLastCalledWith(expect.objectContaining({
            title: t('planLimit.agentsTitle'), subtitle: t('planLimit.agentsLead', { plan: t('planSurface.free'), limit: '2', working: '2' }) })));
        expect(sheet.findByTestId('agents-limit-sheet.stop:busy-1')).not.toBeNull();
        expect(sheet.findByTestId('agents-limit-sheet.stop:idle')).toBeNull();
        expect(sheet.findByTestId('agents-limit-sheet.stop:theirs')).toBeNull();
        await sheet.pressByTestIdAsync('agents-limit-sheet.stop:busy-2');
        await waitForHomeGovernance(() => expect(sessionRpc).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: 'busy-2', method: 'abort' })));
        // Nothing is sent before the Home recorded the end of that turn.
        expect(submitted).toEqual([]);
        await publish([working('busy-1', 'in_progress'), working('busy-2', 'completed')]);
        await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalledOnce());
        await waitForHomeGovernance(() => expect(submitted).toEqual(['Add a dark theme']));
    } finally { await act(() => unregister()); }
});
