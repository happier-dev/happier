import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { MachinePoolErrorV1Schema } from '@happier-dev/protocol/machines/pools/v1';
import type {
    MachinePoolActionIdV1,
    MachinePoolActionInputV1,
    MachinePoolActionOutputV1,
} from '@happier-dev/protocol/machines/pools/actionsV1';
import type {
    MachinePoolCreateInputV1,
    MachinePoolDeleteInputV1,
    MachinePoolMemberEligibilityV1,
    MachinePoolResolveInputV1,
    MachinePoolResolveResultV1,
    MachinePoolUpdateInputV1,
    MachinePoolViewV1,
} from '@happier-dev/protocol/machines/pools/v1';
import { randomUUID } from '@/platform/randomUUID';
import { MachinePoolActionError } from '@/sync/api/machines/machinePoolActions';
import { isActionAccountScopeChangedError } from '@/sync/domains/scope/actionAccountScopeError';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { executeBeforeDefaultActionCapture, withDefaultActionExecuteContext } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';

const machinePoolListRefreshes = createScopedResolutionSingleFlight<readonly MachinePoolViewV1[]>();
import {
    createMachinePoolPrivateLabelClientForAccount,
    openMachinePoolPrivateViewV1,
} from './machinePoolPrivateLabelProjection';

/** A refusal from the shared Action front door: this intent never reached the Home. */
export class MachinePoolActionRefusedError extends Error {
    constructor(public readonly errorCode: string) {
        super(errorCode);
        this.name = 'MachinePoolActionRefusedError';
        Object.setPrototypeOf(this, MachinePoolActionRefusedError.prototype);
    }
}

/**
 * The shared approval policy deferred this intent: an approval request exists and the Home has not
 * been changed. It is neither a failure nor a result, so nothing may be published for it.
 */
export class MachinePoolActionApprovalPendingError extends Error {
    constructor(public readonly artifactId: string) {
        super('machine_pool_action_approval_pending');
        this.name = 'MachinePoolActionApprovalPendingError';
        Object.setPrototypeOf(this, MachinePoolActionApprovalPendingError.prototype);
    }
}

function machinePoolErrorStatus(errorCode: string): number {
    if (errorCode === 'pool_changed') return 409;
    if (errorCode === 'pool_not_found') return 404;
    if (errorCode === 'invalid_request' || errorCode === 'member_machine_not_eligible') return 400;
    return 500;
}

function machinePoolActionRequestId<TActionId extends MachinePoolActionIdV1>(
    actionId: TActionId,
    input: MachinePoolActionInputV1<TActionId>,
    accountId: string,
): string {
    const value = input as Readonly<{ poolId?: string; requestKey?: string; expectedRevision?: number }>;
    if (value.requestKey) return `${actionId}:${value.requestKey}`;
    if (value.poolId) {
        return `${actionId}:${value.poolId}${value.expectedRevision === undefined ? '' : `:${value.expectedRevision}`}`;
    }
    return `${actionId}:${accountId}`;
}

type MachinePoolActionConsumeContext = Readonly<{
    sourceServerId: string;
    sourceAccountId: string;
    assertCurrent: () => void;
}>;

async function executeMachinePoolAction<TActionId extends MachinePoolActionIdV1, TResult>(
    serverId: string,
    actionId: TActionId,
    input: MachinePoolActionInputV1<TActionId>,
    consume: (result: MachinePoolActionOutputV1<TActionId>, context: MachinePoolActionConsumeContext) => TResult | Promise<TResult>,
    onStart?: (sourceServerId: string, sourceAccountId: string) => void,
    expectedAccountId?: string,
    onCurrentError?: (error: unknown) => void,
    createOperation?: MachinePoolCreateOperation,
): Promise<TResult> {
    const normalizedServerId = serverId.trim();
    if (!normalizedServerId) throw new Error('action_home_not_found');
    return executeBeforeDefaultActionCapture(actionId, input, { surface: 'ui', serverId: normalizedServerId, expectedAccountId },
        async outcome => {
            if (!outcome.ok) throw new MachinePoolActionRefusedError(outcome.errorCode ?? 'unsupported_action');
            const binding = await resolveServerCredentialAccountScope(normalizedServerId);
            if (binding.kind !== 'bound' || !binding.lifetime || expectedAccountId !== undefined && binding.scope.accountId !== expectedAccountId) {
                throw new Error('action_account_scope_changed');
            }
            const { scope: { serverId: sourceServerId, accountId: sourceAccountId }, lifetime } = binding;
            storage.getState().beginMachinePoolAccountScope(sourceServerId, sourceAccountId);
            onStart?.(sourceServerId, sourceAccountId);
            return consume(outcome.result as MachinePoolActionOutputV1<TActionId>, {
                sourceServerId, sourceAccountId, assertCurrent: () => {
                    if (!lifetime.isCurrent()) throw new Error('action_account_scope_changed');
                },
            });
        }, () => withDefaultActionExecuteContext(createOperation ? {
        onMachinePoolCreatePrepared: (wire, lifetime) => {
            createOperation.prepared = { draft: input, wire, lifetime };
        },
    } : undefined, {
        serverId: normalizedServerId,
        ...(expectedAccountId !== undefined ? { expectedAccountId } : {}),
        ...(onCurrentError !== undefined ? { onCurrentError } : {}),
    }, async (executor, account) => {
        account.assertCurrent();
        storage.getState().beginMachinePoolAccountScope(account.serverId, account.accountId);
        onStart?.(account.serverId, account.accountId);
        const labels = createMachinePoolPrivateLabelClientForAccount(account);
        const prepared = createOperation?.prepared;
        const retryInput = prepared && retainDeep(prepared.draft, input) === prepared.draft
            && areServerAccountScopesEqual(prepared.lifetime.scope, account.accountOnlyLifetime.scope)
            && prepared.lifetime.isCurrent() ? prepared.wire : input;
        const outcome = await executor.execute(actionId, retryInput, {
            surface: 'ui',
            serverId: account.serverId,
            runtimeAccountId: account.accountId,
            actionRequestId: machinePoolActionRequestId(actionId, input, account.accountId),
        });
        account.assertCurrent();
        if (!outcome.ok) {
            const parsedDetail = MachinePoolErrorV1Schema.safeParse(outcome.details);
            if (parsedDetail.success) {
                const currentView = parsedDetail.data.code === 'pool_changed' && parsedDetail.data.current
                    ? await openMachinePoolPrivateViewV1({ view: parsedDetail.data.current, labels })
                    : undefined;
                account.assertCurrent();
                throw new MachinePoolActionError(machinePoolErrorStatus(parsedDetail.data.code), parsedDetail.data, currentView);
            }
            throw new MachinePoolActionRefusedError(String(outcome.errorCode ?? 'unsupported_action'));
        }
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.result);
        if (approval.success) throw new MachinePoolActionApprovalPendingError(approval.data.artifactId);
        const result = outcome.result as MachinePoolActionOutputV1<TActionId>;
        account.assertCurrent();
        return await consume(result, {
            sourceServerId: account.serverId,
            sourceAccountId: account.accountId,
            assertCurrent: () => account.assertCurrent(),
        });
    }));
}

export type MachinePoolCreateDraftV1 = Omit<MachinePoolCreateInputV1, 'poolId' | 'name' | 'description'> & Readonly<{
    poolId?: string;
    name: string;
    description?: string | null;
}>;

export type MachinePoolCreateOperation = {
    readonly poolId: string;
    prepared?: Readonly<{
        draft: MachinePoolActionInputV1<MachinePoolActionIdV1>;
        wire: MachinePoolCreateInputV1;
        lifetime: ServerAccountScopeLifetime;
    }>;
};

export type MachinePoolUpdateDraftV1 = Omit<MachinePoolUpdateInputV1, 'name' | 'description'> & Readonly<{
    name: string;
    description?: string | null;
}>;

export async function refreshMachinePools(serverId: string): Promise<readonly MachinePoolViewV1[]> {
    const normalizedServerId = serverId.trim();
    if (!normalizedServerId) return [];
    const scopeId = resolveServerProfileScopeIdForIdentifier(normalizedServerId) || normalizedServerId;
    const key = JSON.stringify(['machine-pools-list-v1', scopeId, readHomeAccountReadRevision(normalizedServerId)]);
    return await machinePoolListRefreshes.run(key, async () => {
        let baseline: readonly MachinePoolViewV1[] = [];
        try {
            return await executeMachinePoolAction(normalizedServerId, 'machines.pools.list', {}, async (result, context) => {
                const pools = result.pools;
                context.assertCurrent();
                storage.getState().replaceMachinePools(pools, {
                    sourceServerId: context.sourceServerId,
                    sourceAccountId: context.sourceAccountId,
                    baseline,
                    loadLimitsSupported: result.loadLimitsSupported === true,
                });
                return pools;
            }, (sourceServerId) => {
                storage.getState().setMachinePoolListStatus(sourceServerId, 'loading');
                baseline = storage.getState().machinePoolListByServerId[sourceServerId] ?? [];
            });
        } catch (error) {
            if (isActionAccountScopeChangedError(error)) throw error;
            storage.getState().setMachinePoolListStatus(
                normalizedServerId,
                String((error as Error)?.message) === 'action_home_signed_out' ? 'signedOut' : 'error',
            );
            throw error;
        }
    }, { scope: 'machine-pools-list' });
}

/** Reads the server admission owner's decision without changing the saved Pool projection. */
export async function getMachinePoolMemberEligibility(serverId: string, machineIds: readonly string[]): Promise<readonly MachinePoolMemberEligibilityV1[]> {
    return await executeMachinePoolAction(serverId, 'machines.pools.list', { memberMachineIds: [...machineIds], projection: 'eligibility' }, (result) => {
        if (result.memberEligibility === undefined) throw new Error('Machine Pool eligibility is unavailable.');
        return result.memberEligibility;
    });
}

export async function createMachinePool(serverId: string, input: MachinePoolCreateDraftV1, operation?: MachinePoolCreateOperation): Promise<MachinePoolViewV1> {
    // The shared executor seals the authored labels for this Account's mode and the Pool audience.
    return await executeMachinePoolAction(serverId, 'machines.pools.create', { ...input, poolId: operation?.poolId ?? input.poolId ?? randomUUID() }, async (result, context) => {
        const view = result;
        context.assertCurrent();
        storage.getState().patchMachinePool(view, {
            sourceServerId: context.sourceServerId,
            sourceAccountId: context.sourceAccountId,
        });
        return view;
    }, undefined, undefined, undefined, operation);
}

export async function updateMachinePool(serverId: string, input: MachinePoolUpdateDraftV1): Promise<MachinePoolViewV1> {
    // An omitted audience is read and pinned by the shared executor before it seals the labels.
    return await executeMachinePoolAction(serverId, 'machines.pools.update', input, async (result, context) => {
        const view = result;
        context.assertCurrent();
        storage.getState().patchMachinePool(view, {
            sourceServerId: context.sourceServerId,
            sourceAccountId: context.sourceAccountId,
        });
        return view;
    });
}

export async function deleteMachinePool(serverId: string, input: MachinePoolDeleteInputV1): Promise<void> {
    await executeMachinePoolAction(serverId, 'machines.pools.delete', input, (_result, context) => {
        storage.getState().removeMachinePool(input.poolId, {
            sourceServerId: context.sourceServerId,
            sourceAccountId: context.sourceAccountId,
        });
    });
}

type MachinePoolPressResult = Exclude<MachinePoolResolveResultV1, { kind: 'waiting_for_capacity' }>;

export async function resolveMachinePool(
    serverId: string,
    input: MachinePoolResolveInputV1 & { startOrigin?: 'press' },
    options?: Readonly<{
        expectedAccountId: string;
        /** Runs synchronously while the exact Home/Account Action lifetime is still current. */
        onSettled?: (settlement:
            | Readonly<{ kind: 'result'; result: MachinePoolPressResult }>
            | Readonly<{ kind: 'error'; error: unknown }>) => void;
    }>,
) {
    return await executeMachinePoolAction(
        serverId,
        'machines.pools.resolve',
        'workspace' in input || input.purpose === 'managed-preset' ? input : { ...input, startOrigin: 'press' },
        (result) => {
            if (result.kind === 'waiting_for_capacity') throw new MachinePoolActionRefusedError(result.kind);
            options?.onSettled?.({ kind: 'result', result });
            return result;
        },
        undefined,
        options?.expectedAccountId,
        (error) => options?.onSettled?.({ kind: 'error', error }),
    );
}
