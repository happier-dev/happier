import * as React from 'react';
import type { MachineAgentIsolationPreviewResultV1, MachineAgentIsolationSetInputV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import { presentMachineAuthorityV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import { useMachineFields } from '@/sync/store/hooks';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

type ReadyPreview = Extract<MachineAgentIsolationPreviewResultV1, { kind: 'ready' }>;
/** How agents run on the Machine, one per-Machine policy: as Happier's own user, one shared agent user, or a user per person. */
export type MachineAgentRunAs = 'daemon' | 'sharedAgent' | 'member';
const policyInput = (target: MachineAgentRunAs) => ({ enabled: target !== 'daemon',
    ...(target === 'member' ? { memberProvisioning: 'linuxUsersV1' as const } : {}) });
/** No current Account binding: nothing is asked of the Machine. */
const UNBOUND = { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' } as const;

const GUEST_EXECUTION_FIELDS = [
    { section: 'metadata', field: 'platform' },
    { section: 'metadata', field: 'agentIsolation' },
    { section: 'daemonState', field: 'agentIsolation' },
] as const;

/** Grant disclosure reads desired placement, never claims native readiness.
 * Mount only with the share or Security surface. Setup remains the existing reviewed Action,
 * metadata CAS, operation progress and elevated-effect owner. `scope` is null while the Account
 * binding is not current; the Actions then refuse without asking the Machine. */
export function useMachineGuestExecution(input: Readonly<{
    machineId: string;
    scope: ServerAccountScope | null;
    /** The bound Account's credential lifetime, when the surface also follows the change's operation. */
    lifetime?: ServerAccountScopeLifetime | null;
    canManage: boolean;
    execute: FrontDoorActionExecute;
    /** Optional pre-read authority facts from a parent `useMachineAuthority` to avoid duplicate subscriptions. */
    authority?: Pick<ReturnType<typeof presentMachineAuthorityV1>, 'separateUsers' | 'isolation'>;
}>) {
    const { machineId, scope, execute, authority } = input;
    const serverId = scope?.serverId ?? null;
    const accountId = scope?.accountId ?? null;
    const [platform, storedPolicy, isolation] = useMachineFields(
        machineId,
        GUEST_EXECUTION_FIELDS,
        { serverId, enabled: authority === undefined },
    );
    const { separateUsers, isolation: readiness } = authority
        ?? presentMachineAuthorityV1({ platform, isolationPolicy: storedPolicy, isolation });
    const { placement } = separateUsers;
    // The reviewed target: a user per person (separate users), the shared agent user, or Happier's own user.
    const previewSeparateUsers = React.useCallback((signal?: AbortSignal, target: MachineAgentRunAs = 'member') => serverId && accountId
        ? execute('machines.agentIsolation.preview', {
            serverId, machineId, ...policyInput(target),
        }, { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId, signal })
        : Promise.resolve(UNBOUND),
    [execute, serverId, accountId, machineId]);
    // The UI must show the preview's effects before calling this on person intent; the direction is the reviewed one.
    // Return the typed Action result intact, including approval, conflict and refusal.
    const applySeparateUsers = React.useCallback((review: ReadyPreview, signal?: AbortSignal, target: MachineAgentRunAs = 'member', actionRequestId?: string) => serverId && accountId
        ? execute.confirmed('machines.agentIsolation.set', {
            serverId, machineId, ...policyInput(target),
            expectedPolicy: review.policy, expectedMetadataVersion: review.metadataVersion, expectedPlanDigest: review.plan.planDigest,
        } satisfies MachineAgentIsolationSetInputV1,
        { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId, signal,
            ...(actionRequestId ? { actionRequestId } : {}) })
        : Promise.resolve(UNBOUND),
    [execute, serverId, accountId, machineId]);
    // Recovery retires only the named reference through the existing confirmed Action.
    const forgetWorkspace = React.useCallback((workspaceId: string, signal?: AbortSignal) => serverId && accountId
        ? execute('projects.workspace.forget', { serverId, workspaceId },
            { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: accountId, signal })
        : Promise.resolve(UNBOUND),
    [execute, serverId, accountId]);
    const bound = scope !== null && input.canManage;
    return { machineId, serverId, lifetime: input.lifetime ?? null, placement, availability: separateUsers.availability, isolation: readiness,
        canEnableSeparateUsers: bound && separateUsers.availability.kind === 'can_turn_on',
        /** The Machine's current policy, readable on a supported Machine; the owner changes it through the review. */
        runAs: separateUsers.availability.kind === 'unavailable' ? null : placement,
        canChooseRunAs: bound && separateUsers.availability.kind !== 'unavailable',
        previewSeparateUsers, applySeparateUsers, forgetWorkspace };
}
