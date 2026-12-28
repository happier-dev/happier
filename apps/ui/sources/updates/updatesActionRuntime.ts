import { UpdatesActionInputSchemas } from '@happier-dev/protocol/actions/updatesActionFamily';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { ACTION_OPERATION_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/operations/actionIdsV1';
import { ActionOperationGetV1ResponseSchema, readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import type { DaemonAgentInstallStartResponse } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { waitForAgentInstallJob } from '@/agents/machineAgents/installJobs/installJobStore';
import { MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, MANAGED_GET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { buildManagedInstallationRetryInput, describeManagedInstallationFailure } from '@/components/settings/machines/managed/managedCreationPresentation';
import { getInstallablesRegistryEntries } from '@/capabilities/installablesRegistry';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { HappyError } from '@/utils/errors/errors';
import type { UpdatesGroup } from './buildMachineUpdateGroups';
import { isUpdateItemBatchEligible, type UpdateItem } from './items/updateItem';
import { observeManagedCliUpdate, observeRemoteCliUpdate, readUpdateBatch, runUpdateBatch, stopUpdateBatch } from './machineUpdateRuns';

export type UpdatesActionOwner = Readonly<{
    scope: ServerAccountScope | null;
    groups: readonly UpdatesGroup[];
}> & (
    | Readonly<{ machineOnly: true; executeItem?: (item: UpdateItem) => Promise<void> }>
    | Readonly<{ machineOnly?: false; check: () => Promise<void>; executeItem: (item: UpdateItem) => Promise<void> }>
);

// The mounted detail exposes its current selection, never another updater or batch store.
const owners = new Set<() => UpdatesActionOwner>();
export function registerUpdatesActionOwner(read: () => UpdatesActionOwner): () => void {
    owners.add(read);
    return () => { owners.delete(read); };
}

/** The same words the computer's own page uses for an installation that failed. */
function describeManagedUpdateFailure(error: unknown): string | null {
    if (!(error instanceof HappyError) || !error.code || error.code === RPC_ERROR_CODES.OUTCOME_UNKNOWN) return null;
    return describeManagedInstallationFailure({ errorCode: error.code, error: error.message,
        ...(error.failureCause ? { failureCause: error.failureCause } : {}) }, undefined);
}

const unavailable = () => ({ ok: false as const, errorCode: 'update_target_unavailable', error: 'update_target_unavailable' });

export function readCurrentMachineUpdateItem(scope: ServerAccountScope, machineId: string,
    subject: Readonly<{ kind: 'agent-cli'; agentId: string }> | Readonly<{ kind: 'installable'; capabilityId: string }>): UpdateItem | null {
    const item = [...owners].map(read => read()).reverse()
        .filter(candidate => areServerAccountScopesEqual(candidate.scope, scope))
        .flatMap(owner => owner.groups.flatMap(group => group.items)).find(candidate => {
        if (candidate.machineId !== machineId) return false;
        if (subject.kind === 'agent-cli') return candidate.subject.kind === 'agent-cli' && candidate.subject.agentId === subject.agentId;
        if (candidate.subject.kind !== 'installable') return false;
        const key = candidate.subject.key;
        return getInstallablesRegistryEntries().some(entry => entry.key === key && entry.capabilityId === subject.capabilityId);
    });
    return item ?? null;
}

export function createUpdatesAction(
    account: LazyActionAccountContext | null | undefined,
    executeChild: (parentId: ActionId, actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
): NonNullable<ActionExecutorDeps['updatesAction']> {
    return async ({ actionId, input, context }) => {
        if (!account) return unavailable();
        account.assertCurrent();
        context.signal?.throwIfAborted();
        const scope = account.accountLifetime.scope;
        if (actionId === 'updates.batch.stop') {
            stopUpdateBatch(scope);
            return { status: 'requested' };
        }
        const currentOwners = [...owners].map(read => read()).reverse().filter(candidate => areServerAccountScopesEqual(candidate.scope, scope));
        // The full Updates surface owns the Home-wide list, Check, and Batch.
        // Single-Machine tabs (`machineOnly: true`) supply only their target's rows
        // for `machines.cli.update` and never stand in for the Home-wide surface.
        const homeOwners = currentOwners.filter(candidate => candidate.machineOnly !== true);
        const homeOwner = homeOwners.find(candidate => candidate.groups.some(group => group.kind === 'app')) ?? homeOwners[0];
        const executeItem = async (targetOwner: UpdatesActionOwner, group: UpdatesGroup, item: UpdateItem) => {
            context.signal?.throwIfAborted();
            if (item.subject.kind === 'happier-cli') {
                const machineId = item.machineId;
                const managedMachineRef = group.managedMachineRef;
                if (managedMachineRef && machineId) {
                    await observeManagedCliUpdate(scope, item.id, machineId, describeManagedUpdateFailure, async () => {
                        const read = await executeChild(actionId, MANAGED_GET_ACTION_ID_V1, managedMachineRef, context);
                        requireActionSuccess(read, MANAGED_GET_ACTION_ID_V1);
                        const machine = unwrapManagedMachineReadV1(ManagedMachineActionOutputSchemasV1[MANAGED_GET_ACTION_ID_V1].parse(read.result));
                        context.signal?.throwIfAborted();
                        const updated = await executeChild(actionId, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, buildManagedInstallationRetryInput(machine), context);
                        requireActionSuccess(updated, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1);
                        const { operation } = ManagedMachineActionOutputSchemasV1[MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1].parse(updated.result);
                        if (!operation || !machine.controller) return;
                        // The computer that manages it answers once it has begun; its operation says how the installation ended.
                        const observed = await executeChild(actionId, ACTION_OPERATION_GET_ACTION_ID_V1, {
                            serverId: scope.serverId, machineId: machine.controller.machineId, ...operation, waitForTerminal: true,
                            ...(machine.custodianAccountId === scope.accountId ? {} : { managed: { homeId: machine.homeId, managedId: machine.id } }),
                        }, context);
                        const found = observed.ok ? ActionOperationGetV1ResponseSchema.safeParse(observed.result).data : undefined;
                        const ended = found?.kind === 'found' ? readActionOperationTerminalResultV1(found.operation) : null;
                        if (!ended) throw new HappyError(RPC_ERROR_CODES.OUTCOME_UNKNOWN, true, { code: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
                        requireActionSuccess(ended, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1);
                    });
                    return;
                }
                if (group.kind === 'machine' && machineId) {
                    await observeRemoteCliUpdate(scope, item.id, machineId, group.lastCliUpdateSignature ?? '', async () => {
                        const updated = await executeChild(
                            actionId,
                            MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1,
                            { serverId: scope.serverId, machineId },
                            context,
                        );
                        requireActionSuccess(updated, MACHINE_CLI_UPDATE_REMOTE_ACTION_ID_V1);
                    });
                    return;
                }
            } else if (item.subject.kind === 'agent-cli' && item.machineId) {
                const started = await executeChild(
                    actionId,
                    'machines.agents.install',
                    { machineId: item.machineId, agentId: item.subject.agentId, intent: 'update', consent: { vendorRecipe: true } },
                    context,
                );
                requireActionSuccess(started, 'machines.agents.install');
                const { jobId } = started.result as Extract<DaemonAgentInstallStartResponse, { ok: true }>;
                await waitForAgentInstallJob({ ...scope, machineId: item.machineId, agentId: item.subject.agentId }, jobId);
                return;
            } else if (item.subject.kind === 'installable' && item.machineId) {
                const key = item.subject.key;
                const entry = getInstallablesRegistryEntries().find(candidate => candidate.key === key);
                if (!entry) throw new Error('update_target_unavailable');
                const installed = await executeChild(
                    actionId,
                    'machines.capabilities.install',
                    { serverId: scope.serverId, machineId: item.machineId, capabilityId: entry.capabilityId, method: 'upgrade' },
                    context,
                );
                requireActionSuccess(installed, 'machines.capabilities.install');
                return;
            }
            if (!targetOwner.executeItem) throw new HappyError('update_target_unavailable', false, { code: 'update_target_unavailable' });
            return targetOwner.executeItem(item);
        };
        if (actionId === 'updates.get') {
            if (!homeOwner) return unavailable();
            const installables = getInstallablesRegistryEntries();
            return {
                groups: homeOwner.groups.map(group => ({
                groupId: group.id, machineName: group.machineName, online: group.online === true,
                target: group.kind === 'app' ? { kind: 'app' as const } : group.kind === 'thisComputer'
                    ? { kind: 'local' as const } : { kind: 'machine' as const, machineId: group.machineId },
                items: group.items.map(item => ({
                    itemId: item.id, title: item.title, subject: item.subject, state: item.state,
                    currentVersion: item.currentVersion, latestVersion: item.latestVersion,
                    managedBy: item.managedBy, action: item.action.kind === 'run' ? item.action.verb : null,
                    batchEligible: isUpdateItemBatchEligible(item),
                    capabilityId: item.subject.kind === 'installable' ? (() => {
                        const key = item.subject.key;
                        return installables.find(entry => entry.key === key)?.capabilityId ?? null;
                    })() : null,
                    manualCommand: item.action.kind === 'manual' ? item.action.command : null, logPath: item.logPath ?? null,
                })),
                })),
                batch: readUpdateBatch(scope),
            };
        }
        if (actionId === 'updates.check') {
            if (!homeOwner) return unavailable();
            await homeOwner.check();
        } else if (actionId === 'machines.cli.update') {
            const { target } = UpdatesActionInputSchemas[actionId].parse(input);
            const matchesTarget = (candidate: UpdatesGroup) => target.kind === 'local'
                ? candidate.kind === 'thisComputer' : candidate.kind === 'machine' && candidate.machineId === target.machineId;
            const targetOwner = currentOwners.find(candidate => candidate.groups.some(matchesTarget));
            const group = targetOwner?.groups.find(matchesTarget);
            const item = group?.items.find(candidate => candidate.subject.kind === 'happier-cli');
            if (!targetOwner || !group || !item || item.managedBy !== 'happier' || item.action.kind !== 'run'
                || item.action.verb !== 'update' && item.action.verb !== 'retry') return unavailable();
            // The owner selects Home payloads for managed guests and release
            // channels for standalone installs; displayed versions never pin a recipe.
            await executeItem(targetOwner, group, item);
        } else {
            if (!homeOwner) return unavailable();
            const request = UpdatesActionInputSchemas['updates.batch.start'].parse(input);
            const group = request.groupId === null ? null : homeOwner.groups.find(candidate => candidate.id === request.groupId);
            if (request.groupId !== null && !group) return unavailable();
            const candidates = new Map((group ? [group] : homeOwner.groups)
                .flatMap(group => group.items.map(item => [item.id, { group, item }] as const)));
            const items: UpdateItem[] = [];
            for (const itemId of request.itemIds) {
                const candidate = candidates.get(itemId);
                if (!candidate || !isUpdateItemBatchEligible(candidate.item)) return unavailable();
                items.push(candidate.item);
            }
            // Reuse the batch's custody, overlap checks, Stop intent and per-machine order.
            await runUpdateBatch(scope, items, item => executeItem(homeOwner, candidates.get(item.id)!.group, item), request.groupId);
        }
        return { status: 'requested' };
    };
}
