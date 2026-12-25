import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { t } from '@/text';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { UpdateItem } from './items/updateItem';
import type { UpdatesGroup } from './buildMachineUpdateGroups';
import { createUpdatesAction, registerUpdatesActionOwner } from './updatesActionRuntime';
import { readMachineUpdateRuns } from './machineUpdateRuns';

const scope = { serverId: 'srv_updates_runtime', accountId: 'alice' } as const;

function createAccountStub(): LazyActionAccountContext {
    return {
        serverId: scope.serverId,
        accountId: scope.accountId,
        accountLifetime: {
            scope,
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        },
        assertCurrent: () => {},
    } as unknown as LazyActionAccountContext;
}

const cliItem: UpdateItem = {
    id: 'studio:happier-cli',
    subject: { kind: 'happier-cli' },
    machineId: 'studio',
    title: 'Happier CLI',
    currentVersion: '1.0.0',
    latestVersion: '1.1.0',
    state: 'available',
    progressPercent: null,
    step: null,
    managedBy: 'happier',
    action: { kind: 'run', verb: 'update' },
    failure: null,
    skipped: false,
};

const agentItem: UpdateItem = {
    ...cliItem,
    id: 'studio:agent-cli:claude',
    subject: { kind: 'agent-cli', agentId: 'claude' },
    title: 'Claude Code',
};

const installableItem: UpdateItem = {
    ...cliItem,
    id: 'studio:installable:gh',
    subject: { kind: 'installable', key: 'gh' },
    title: 'GitHub CLI',
};

const homeAppItem: UpdateItem = {
    ...cliItem,
    id: 'app:happier',
    subject: { kind: 'app' },
    machineId: null,
    title: 'Happier',
};

const controller = { machineId: 'laptop', installationId: 'laptop-installation' };
const managedInstall = (ended: object): ActionExecuteResult => ({ ok: true, result: { kind: 'found', operation: {
    version: 1, operationId: 'install', revision: 2, actionId: MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, title: 'Install',
    scope: { accountId: scope.accountId, machineId: controller.machineId }, createdAt: 1, startedAt: 1, settledAt: 2, cancellation: 'supported', ...ended,
} } });

const unregisters: Array<() => void> = [];
afterEach(() => {
    while (unregisters.length > 0) unregisters.pop()?.();
});

describe('createUpdatesAction', () => {
    it('preserves Action context and routes non-managed remote CLI, agent CLI, and installable rows through executeChild', async () => {
        const executeItemSpy = vi.fn(async () => {});
        const groups: UpdatesGroup[] = [
            { id: 'app', kind: 'app', machineId: null, machineName: null, online: true, lastSeenAt: null, items: [homeAppItem] },
            { id: 'machine:studio', kind: 'machine', machineId: 'studio', machineName: 'Studio', online: true, lastSeenAt: null,
                lastCliUpdateSignature: 'previous-update', items: [cliItem, agentItem, installableItem] },
        ];
        unregisters.push(registerUpdatesActionOwner(() => ({
            scope,
            groups,
            check: async () => {},
            executeItem: executeItemSpy,
        })));

        const executeChild = vi.fn<Parameters<typeof createUpdatesAction>[1]>(async (_parentId, childId) => {
            if (childId === MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1) return { ok: true as const, result: { status: 'accepted' } };
            if (childId === 'machines.agents.install') return { ok: true as const, result: { ok: true, jobId: 'job-1' } };
            if (childId === 'machines.capabilities.install') return { ok: true as const, result: { supported: true, response: { ok: true } } };
            return { ok: false as const, errorCode: 'unexpected_child', error: 'unexpected_child' };
        });

        const controller = new AbortController();
        const actionCaller = { kind: 'session' as const, sessionId: 'sess-42', starterDepth: 0, turnDepth: 0 };
        const context: ActionExecutorContext = {
            surface: 'agent',
            authority: 'account_automation',
            serverId: scope.serverId,
            runtimeAccountId: scope.accountId,
            actionCaller,
            signal: controller.signal,
        };
        const action = createUpdatesAction(createAccountStub(), executeChild);

        const cliResult = await action({
            actionId: 'machines.cli.update',
            input: { target: { kind: 'machine', machineId: 'studio' } },
            context,
        });
        expect(cliResult).toEqual({ status: 'requested' });
        expect(readMachineUpdateRuns(scope).get(cliItem.id)).toEqual({ status: 'accepted', baseline: 'previous-update' });
        expect(readMachineUpdateRuns({ ...scope, accountId: 'bob' }).has(cliItem.id)).toBe(false);
        expect(executeChild).toHaveBeenCalledWith(
            'machines.cli.update',
            MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1,
            { serverId: scope.serverId, machineId: 'studio' },
            expect.objectContaining({
                actionCaller,
                runtimeAccountId: scope.accountId,
                signal: controller.signal,
            }),
        );

        executeChild.mockClear();
        const batchResult = await action({
            actionId: 'updates.batch.start',
            input: { groupId: 'machine:studio', itemIds: [cliItem.id, agentItem.id, installableItem.id] },
            context,
        });
        expect(batchResult).toEqual({ status: 'requested' });
        expect(executeChild.mock.calls.map(([parentId, childId, childInput]) => [parentId, childId, childInput])).toEqual([
            ['updates.batch.start', 'machines.capabilities.install', { serverId: scope.serverId, machineId: 'studio', capabilityId: 'dep.gh', method: 'upgrade' }],
            ['updates.batch.start', 'machines.agents.install', { machineId: 'studio', agentId: 'claude', intent: 'update', consent: { vendorRecipe: true } }],
            ['updates.batch.start', MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1, { serverId: scope.serverId, machineId: 'studio' }],
        ]);
        for (const [, , , childContext] of executeChild.mock.calls) {
            expect(childContext).toMatchObject({
                actionCaller,
                runtimeAccountId: scope.accountId,
                signal: controller.signal,
            });
        }
        expect(executeItemSpy).not.toHaveBeenCalled();
    });

    it.each([
        { ends: 'finished', answer: { ok: true as const, result: { managedId: 'cloud' } }, run: { status: 'finished' } },
        { ends: 'failed', answer: { ok: false as const, errorCode: 'guest_payload_missing', error: 'guest_payload_missing' },
            run: { status: 'failed', message: t('managedMachines.creation.homeFilesMissing') } },
        { ends: 'failed without a known cause', answer: { ok: false as const, errorCode: 'action_failed', error: 'action_failed' },
            run: { status: 'failed', message: t('updates.row.failedGeneric') } },
        // The computer that manages it answers at once and works on.
        { ends: 'finished on the computer that manages it', answer: managedInstall({ state: 'succeeded', result: { managedId: 'cloud' } }),
            run: { status: 'finished' }, controller },
        { ends: 'failed on the computer that manages it', answer: managedInstall({ state: 'failed',
            error: { errorCode: 'guest_payload_missing', error: 'guest_payload_missing' } }),
            run: { status: 'failed', message: t('managedMachines.creation.homeFilesMissing') }, controller },
        { ends: 'can no longer be read', answer: { ok: false as const, errorCode: 'target_unavailable', error: 'target_unavailable' },
            run: { status: 'failed', message: t('updates.row.outcomeUnknown') }, controller },
    ])('shows the update of a computer Happier made on its row, from the press until it $ends', async ({ answer, run, controller: managedBy }) => {
        const provider = { pluginId: 'happier.machine.vercel', localId: 'vercel' };
        const machine = ManagedMachineV1Schema.parse({ id: 'cloud', homeId: scope.serverId, custodianAccountId: scope.accountId,
            launch: { provider, schemaVersion: 1, name: 'Cloud', choices: {} }, allocation: 'bound', creationState: 'active',
            desired: 'start', desiredWhen: 'now', intentRevision: 4, enrolledMachineId: 'studio',
            resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'native' } },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            ...(managedBy ? { controller: managedBy } : {}) });
        unregisters.push(registerUpdatesActionOwner(() => ({ scope, machineOnly: true, groups: [{
            id: 'machine:studio', kind: 'machine', machineId: 'studio', machineName: 'Cloud', online: true, lastSeenAt: null,
            managedMachineRef: { homeId: scope.serverId, managedId: machine.id }, items: [cliItem],
        }] })));
        let settle = (_: ActionExecuteResult) => {};
        const retried = new Promise<ActionExecuteResult>(resolve => { settle = resolve; });
        const action = createUpdatesAction(createAccountStub(), async (_parentId, childId) =>
            childId === MANAGED_GET_ACTION_ID_V1 ? { ok: true, result: machine }
                : childId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 && machine.controller
                    ? { ok: true, result: { managedId: machine.id, operation: { operationId: 'install' } } } : retried);

        const pressed = action({ actionId: 'machines.cli.update', input: { target: { kind: 'machine', machineId: 'studio' } },
            context: { surface: 'ui', authority: 'present_user', serverId: scope.serverId, runtimeAccountId: scope.accountId },
        }).catch(() => undefined);
        await vi.waitFor(() => expect(readMachineUpdateRuns(scope).get(cliItem.id)).toEqual({ status: 'running' }));
        settle(answer);
        await pressed;
        expect(readMachineUpdateRuns(scope).get(cliItem.id)).toEqual(run);
    });

    it('does not silently fall back from home-wide Updates actions to a single-Machine tab owner', async () => {
        const singleMachineGroups: UpdatesGroup[] = [
            { id: 'machine:studio', kind: 'machine', machineId: 'studio', machineName: 'Studio', online: true, lastSeenAt: null, items: [cliItem] },
        ];
        unregisters.push(registerUpdatesActionOwner(() => ({
            scope,
            machineOnly: true,
            groups: singleMachineGroups,
        })));

        const executeChild = vi.fn(async () => ({ ok: true as const, result: { status: 'accepted' } }));
        const context: ActionExecutorContext = {
            surface: 'ui',
            authority: 'present_user',
            serverId: scope.serverId,
            runtimeAccountId: scope.accountId,
        };
        const action = createUpdatesAction(createAccountStub(), executeChild);

        expect(await action({ actionId: 'updates.get', input: {}, context })).toMatchObject({
            ok: false,
            errorCode: 'update_target_unavailable',
        });
        expect(await action({ actionId: 'updates.check', input: {}, context })).toMatchObject({
            ok: false,
            errorCode: 'update_target_unavailable',
        });
        expect(await action({
            actionId: 'updates.batch.start',
            input: { groupId: 'machine:studio', itemIds: [cliItem.id] },
            context,
        })).toMatchObject({
            ok: false,
            errorCode: 'update_target_unavailable',
        });
        expect(executeChild).not.toHaveBeenCalled();

        // Targeted single-Machine CLI update still works via the mounted Machine tab owner.
        expect(await action({
            actionId: 'machines.cli.update',
            input: { target: { kind: 'machine', machineId: 'studio' } },
            context,
        })).toEqual({ status: 'requested' });
        expect(executeChild).toHaveBeenCalledWith(
            'machines.cli.update',
            MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1,
            { serverId: scope.serverId, machineId: 'studio' },
            context,
        );
    });
});
