import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { buildLocalServiceInventoryState } from '@/dev/testkit/fixtures/localServices';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';
import { LocalServiceStartApprovalReviewV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';

// Home HTTP and modal presentation are the external boundaries.
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    confirmResult: true, renderCustomModals: true,
}).module);
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { LocalServicesSurfaceHost } = await import('./LocalServicesSurfaceHost');
const { ItemRowActions } = await import('@/components/ui/lists/ItemRowActions');
const { applyLocalServiceLauncherSnapshot, createLocalServiceLauncherState } = await import('@/sync/domains/local/services/launch');
const { ModalProvider } = await import('@/modal');

const REVIEW_DIGEST = 'M'.repeat(43);

beforeEach(async () => { await home.reset(); });
afterEach(() => { standardCleanup(); });

it.each(['approve', 'reject'] as const)('reviews native Restart from the mounted Services row before its %s decision', async decision => {
    const actionId = 'localServices.actions.restartManaged' as const;
    const machineId = 'restart-machine';
    const serverIdentityId = 'srv_restart_review';
    const serverId = await home.addHome({ localServicesEnabled: true, name: 'Restart Home', serverUrl: 'https://mounted-restart.test',
        accountId: 'alice', serverIdentityId, currentAccount: true });
    const workspace = { serverId: serverIdentityId, machineId, workspaceId: 'checkout', rootPath: '/repo' };
    const start = { machineId, workspace, targetId: 'web',
        declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'web' } },
        expectedEffectDigest: 'a'.repeat(64) };
    const preview = { hostReviewedChildren: { children: [{ action: 'localServices.launcher.start', role: 'service.restart.start', input: start }] },
        hostReviewedContent: { serviceStartReview: LocalServiceStartApprovalReviewV1Schema.parse({ request: start, target: workspace,
            reviewedEffectDigest: start.expectedEffectDigest,
            setup: { required: false, project: { serverId: serverIdentityId, projectId: 'project' },
                reviewedEffectDigest: 'b'.repeat(64), reviewedEffect: {} },
            reviewedEffect: { command: { source: { kind: 'command', command: 'serve web' } } } }) } };
    let running = 'original';
    const dispatches: Array<{ input: unknown; confirmed: boolean }> = [];
    // Constructed receiving-daemon response: without a presenter, the Machine carries its own review back
    // and restarts only a confirmation of that exact review. Everything on this side of HTTP stays real.
    await answerExternalActionAccountForHome(home, serverId, { machineId, actionId, tokenEpoch: 0, requesterInvocation: 'optional',
        failure: result => typeof result === 'object' && result !== null && 'reviewOf' in result
            ? { errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                details: { review: { actionArgs: result.reviewOf, preview }, reviewDigest: REVIEW_DIGEST } }
            : null,
        execute: (received, context) => {
            const confirmed = context.invocation?.presentUserConfirmation?.reviewDigest === REVIEW_DIGEST;
            dispatches.push({ input: received, confirmed });
            if (!confirmed) return { reviewOf: received };
            running = 'replacement';
            return { v: 1, requestId: getActionSpec(actionId).inputSchema.parse(received).requestId,
                action: 'restart_managed', status: 'succeeded', auditEvents: [] };
        } });
    const target: LocalServiceLaunchTarget = { id: 'web', source: 'managed_service',
        sourceClass: { kind: 'managed_service', managedServiceId: 'original' }, machineId, title: 'web',
        confidence: 'high', state: 'available', serviceState: 'running', actions: ['manage'], cwd: '/repo', workspaceId: 'checkout',
        workspace: { serverId, machineId, workspaceId: 'checkout', rootPath: '/repo' },
        declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'web' } } };
    const screen = await renderScreen(<ModalProvider><LocalServicesSurfaceHost serverId={serverId} machineId={machineId} workspaceRoot="/repo"
        inventoryState={buildLocalServiceInventoryState({ rows: [] })}
        launcherState={applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), {
            v: 1, machineId, updatedAt: 1, targets: [target],
        })} testID="restart-review" /></ModalProvider>);
    const rowIsLoading = () => screen.findAllByTestId('restart-review-row:web-item').some(row => row.props.loading === true);
    const restart = screen.findAllByType(ItemRowActions).flatMap(menu =>
        (menu.props as { actions: Array<{ id: string; onPress: () => void }> }).actions)
        .find(action => action.id === 'restart');
    expect(restart).toBeDefined();
    await act(async () => { restart!.onPress(); });
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('actions.confirmation-review'),
        JSON.stringify({ dispatches, text: screen.getTextContent(), paths: home.requests.map(request => request.path) })).not.toBeNull());
    // The exact command the Machine would start is on screen, and nothing has restarted.
    expect(screen.getTextContent()).toContain('serve web');
    expect(running).toBe('original');
    expect(dispatches.map(dispatch => dispatch.confirmed)).toEqual([false]);
    // The card's decisions arrive with its footer.
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(`actions.confirmation-review.decision-${decision}`)).not.toBeNull());
    await screen.pressByTestIdAsync(`actions.confirmation-review.decision-${decision}`);
    await waitForHomeGovernance(() => expect(rowIsLoading()).toBe(false));
    if (decision === 'approve') {
        await waitForHomeGovernance(() => expect(running).toBe('replacement'));
        expect(dispatches.map(dispatch => dispatch.confirmed)).toEqual([false, true]);
        expect(dispatches[1]!.input).toEqual(dispatches[0]!.input);
    } else {
        expect(running).toBe('original');
        expect(dispatches.map(dispatch => dispatch.confirmed)).toEqual([false]);
    }
    // A person's own press is confirmed in place; it never leaves an approval waiting in the Inbox.
    expect(home.artifacts(serverId).list()).toEqual([]);
});
