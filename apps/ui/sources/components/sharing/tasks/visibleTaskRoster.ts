import { InternalTaskAccessOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceRecipientReadinessSummaryV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';
import { openTeamGroupNameProjection } from '@/sync/ops/teams/teamGroupLabels';

import { sharePrincipalKey } from '../sharePrincipalPresentation';
import { buildVisibleTaskInitialAccess } from './visibleTaskJoin';

type TaskRef = TaskResourceAddressV1 & { scope: ServerAccountScope };
export type VisibleTaskRecipient = Readonly<{
    principal: PrincipalRefV1;
    name: string | null;
    readiness?: ResourceRecipientReadinessSummaryV1;
}>;

export async function readVisibleTaskRoster(
    { scope, ownerAccountId, taskId }: TaskRef,
    execute: FrontDoorActionExecute = createFrontDoorActionExecute(),
) {
    const response = await execute('tasks.internal.grants', { taskId, ownerAccountId }, {
        surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
    });
    if (!response.ok) return { kind: 'failed' as const, reason: response.errorCode };
    const parsed = InternalTaskAccessOutputSchema.safeParse(response.result);
    if (!parsed.success) return { kind: 'failed' as const, reason: 'invalid_action_output' };
    const roster = parsed.data;
    if (roster.status !== 'access') {
        return { kind: 'failed' as const, reason: roster.status === 'unavailable' ? 'task_unavailable' : roster.reason };
    }
    const initials = buildVisibleTaskInitialAccess(roster.ownerAccountId, roster.grants.map(({ principal }) => principal), scope.accountId);
    return { kind: 'ready' as const, roster, initials };
}

export async function readVisibleTaskRecipientNames(
    { scope }: TaskRef, { roster, initials }: Extract<Awaited<ReturnType<typeof readVisibleTaskRoster>>, { kind: 'ready' }>,
    signal: AbortSignal,
): Promise<VisibleTaskRecipient[]> {
    const names = new Map(roster.grants.map(row => [sharePrincipalKey(row.principal), row]));
    const groupLabels = createPrivateLabelClient(scope);
    return await Promise.all(initials.grants.map(async ({ subject }) => {
        const row = names.get(sharePrincipalKey(subject));
        const name = subject.kind === 'group' && row?.groupName
            ? await openTeamGroupNameProjection({ client: groupLabels, groupId: subject.groupId, name: row.groupName, signal })
            : subject.kind === 'account' && subject.accountId === roster.ownerAccountId
                ? roster.ownerDisplayName ?? row?.display.name ?? null : row?.display.name ?? null;
        return { principal: subject, name };
    }));
}

export function singleRecipientReadiness(
    reason?: keyof ResourceRecipientReadinessSummaryV1['unavailableCounts'], pending = false,
): ResourceRecipientReadinessSummaryV1 {
    const unavailableCounts = { plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0 };
    if (reason) unavailableCounts[reason] = 1;
    return { readyCount: reason || pending ? 0 : 1, pendingCount: pending ? 1 : 0, unavailableCounts };
}
