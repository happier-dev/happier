import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PluginContributionIdentityV1} from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { actionOperationPresentationCoordinator } from '@/components/inbox/actionOperations/actionOperationPresentationRuntime';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';

import { launchPluginSurfaceAction } from './launchPluginSurfaceAction';
import type { PluginSurfaceContributedActionTransport } from './pluginSurfaceActionDispatch';

vi.mock('@/platform/randomUUID', () => ({ randomUUID: () => 'plugin-request-1' }));
vi.mock('@/components/inbox/actionOperations/actionOperationPresentationRuntime', () => ({
    actionOperationPresentationCoordinator: { register: vi.fn() },
}));

const identity = { pluginId: 'acme.publisher', localId: 'publish' } as const;

function action(): PluginProjectedActionV2 {
    return {
        id: identity.localId,
        pluginId: identity.pluginId,
        title: 'Publish',
        scopes: ['session'],
        surfaces: ['ui'],
        placementBindings: ['primary'],
        execution: { target: 'daemon' },
        dangerLevel: 'safe',
        // The dispatcher's canonical executable projection requires this exact
        // fact; a fixture without it never reaches the daemon transport.
        available: true,
        operation: {
            version: 1,
            visibility: 'activity',
            progress: 'reported',
            presentation: { onStart: 'activity' },
        },
    } as PluginProjectedActionV2;
}

function resolveExact(projected: PluginProjectedActionV2) {
    return (requested: PluginContributionIdentityV1) => requested.pluginId === projected.pluginId
        && requested.localId === projected.id
        ? projected
        : null;
}

beforeEach(() => {
    vi.mocked(actionOperationPresentationCoordinator.register).mockReset();
});

describe('launchPluginSurfaceAction', () => {
    it('uses the historical contributed transport exactly once with a stable request ID', async () => {
        const projected = action();
        const operationOrigin = { resolve: () => null, collapse: vi.fn() };
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { published: true } },
        }));

        await expect(launchPluginSurfaceAction({
            action: identity,
            input: { title: 'Ready' },
            actionAccountLifetime: {
                scope: { serverId: 'action-home', accountId: 'action-account' },
                isCurrent: () => true,
                onRetire: () => ({ dispose() {} }),
            },
            resolveContributedAction: resolveExact(projected),
            contributedAction: {
                machineId: 'machine-1',
                execute,
            },
            operationOrigin,
        })).resolves.toEqual({ kind: 'settled', outcome: { ok: true, result: { published: true } } });

        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0]?.[1]).toMatchObject({ requestId: 'plugin-request-1' });
        expect(actionOperationPresentationCoordinator.register).toHaveBeenCalledWith(expect.objectContaining({
            serverId: 'action-home',
            accountId: 'action-account',
            requestId: 'plugin-request-1',
            onStart: 'activity',
            origin: operationOrigin,
        }));
        expect(actionOperationPresentationCoordinator.register).toHaveBeenCalledTimes(1);
    });

    // The canonical dispatcher owns cancellation, currentness and exact
    // executable projection. A launch it refuses produces no daemon operation,
    // so a presentation registration for it is custody for something that can
    // never exist — and the coordinator has no per-registration removal.
    it.each([
        [
            'a pre-aborted signal',
            () => ({ signal: AbortSignal.abort() }),
        ],
        [
            'a retired mount generation',
            () => ({ isCurrent: () => false }),
        ],
    ])('registers no operation presentation when the dispatcher refuses %s', async (_label, refusal) => {
        const projected = action();
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { published: true } },
        }));

        const outcome = await launchPluginSurfaceAction({
            action: identity,
            resolveContributedAction: resolveExact(projected),
            contributedAction: {
                machineId: 'machine-1',
                execute,
            },
            operationOrigin: { resolve: () => null },
            ...refusal(),
        });

        expect(outcome.outcome.ok).toBe(false);
        expect(execute).not.toHaveBeenCalled();
        expect(actionOperationPresentationCoordinator.register).not.toHaveBeenCalled();
    });

    it('registers no operation presentation for an Action the projection does not mark executable', async () => {
        const projected = { ...action(), available: false } as PluginProjectedActionV2;
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { published: true } },
        }));

        const outcome = await launchPluginSurfaceAction({
            action: identity,
            resolveContributedAction: resolveExact(projected),
            contributedAction: {
                machineId: 'machine-1',
                execute,
            },
            operationOrigin: { resolve: () => null },
        });

        expect(outcome.outcome).toMatchObject({
            ok: false,
            reason: 'plugin_surface_action_projection_unavailable',
        });
        expect(execute).not.toHaveBeenCalled();
        expect(actionOperationPresentationCoordinator.register).not.toHaveBeenCalled();
    });

    it.each(['observed', 'missing', 'other-account'] as const)('leaves a failure to Activity only for an observed operation in the launching Account (%s)', async (observation) => {
        const scope = { serverId: 'action-home', accountId: 'action-account' };
        const requestId = `publish-failure-${observation}`;
        const execute: PluginSurfaceContributedActionTransport = async (machineId, options) => {
            if (observation !== 'missing') {
                actionOperationStore.mergeSnapshots({ serverId: scope.serverId, snapshots: [{
                    version: 1, revision: 1, operationId: `operation-${observation}`, requestId: options.requestId,
                    actionId: options.qualifiedActionId, state: 'failed', cancellation: 'unsupported', title: 'Publish',
                    scope: { accountId: observation === 'other-account' ? 'other-account' : scope.accountId, machineId },
                    createdAt: 100, settledAt: 200, error: { errorCode: 'publish_refused', error: 'Publish refused' },
                }] });
            }
            return { supported: true, result: { ok: false, code: 'publish_refused', requestId: options.requestId } };
        };

        const launched = await launchPluginSurfaceAction({
            action: identity,
            actionRequestId: requestId,
            actionAccountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            resolveContributedAction: resolveExact(action()),
            contributedAction: { machineId: 'machine-1', execute },
        });

        expect(launched.outcome).toMatchObject({ ok: false, code: 'publish_refused', requestId });
        expect(launched.operationOwnsPresentation).toBe(observation === 'observed' ? true : undefined);
    });

    it('retains request correlation without registering progress for an Action that declares no operation', async () => {
        const { operation: _operation, ...withoutOperation } = action();
        const execute = vi.fn<PluginSurfaceContributedActionTransport>(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { published: true } },
        }));

        await launchPluginSurfaceAction({
            action: identity,
            resolveContributedAction: resolveExact(withoutOperation as PluginProjectedActionV2),
            contributedAction: {
                machineId: 'machine-1',
                execute,
            },
        });

        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0]?.[1]).toMatchObject({ requestId: 'plugin-request-1' });
        expect(actionOperationPresentationCoordinator.register).not.toHaveBeenCalled();
    });
});
