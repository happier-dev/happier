import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import * as React from 'react';
import { SHARED_SAVED_SECRET_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';

import { resumeActionExecutionResult } from '@/components/approvals/actionApprovalContinuation';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

/** Present Action approvals and return a created Saved Secret only after it exists. */
export function usePluginSurfaceActionApproval(input: Readonly<{
    accountLifetime: ActiveServerAccountScopeLifetime | null;
    scopeKey: string;
    serverId?: string | null;
    hasCustomExecutor: boolean;
    scopeActionOwner?: import('@/sync/ops/actions/scopeActionFamily').MountedScopeActionOwner;
    hostedArtifactBinary?: import('@/sync/api/plugins/data/hostedWebArtifactBinary').HostedWebArtifactBinary;
}>) {
    const { accountLifetime, serverId, hasCustomExecutor } = input;
    const approval = useActionApprovalContinuation({
        scopeKey: input.scopeKey,
        serverId: accountLifetime?.scope.serverId ?? serverId ?? '',
        onExecuted: () => {},
    });
    const requestApproval = approval.requestApproval;
    const pendingApproval = React.useMemo(() => approval.approvalPending && approval.approvalId
        ? { artifactId: approval.approvalId,
            href: buildApprovalHref(approval.approvalId, accountLifetime?.scope.serverId ?? serverId ?? '') }
        : null, [approval.approvalPending, approval.approvalId, accountLifetime, serverId]);
    // Presentation-only binding changes retain the controller's executor.
    const execute = React.useMemo(() => {
        if (hasCustomExecutor || !accountLifetime
            || (serverId && !areServerProfileIdentifiersEquivalent(serverId, accountLifetime.scope.serverId))) return undefined;
        const present = ({ artifactId, signal }: Readonly<{ artifactId: string; signal?: AbortSignal }>) => {
            if (!accountLifetime.isCurrent() || signal?.aborted) return;
            requestApproval({ artifactId, scope: accountLifetime.scope,
                refreshAfterExecution: false, ...(signal ? { signal } : {}),
                onExecuted: async () => 'ignored',
            });
        };
        const executor = scopedHomeActionExecutor(accountLifetime.scope, {
            onBlockingApprovalPending: present, scopeActionOwner: input.scopeActionOwner, hostedArtifactBinary: input.hostedArtifactBinary,
        });
        const observe = async (operation: ReturnType<typeof executor>, [actionId, , context]: Parameters<typeof executor>) => {
            const result = await operation;
            const receipt = result.ok ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result) : null;
            if (!receipt?.success) return result;
            const signal = context?.signal;
            if (actionId === SHARED_SAVED_SECRET_CREATE_ACTION_ID_V1 && context?.actionCaller?.kind === 'plugin') {
                return await resumeActionExecutionResult({ result, actionId, scope: accountLifetime.scope, signal,
                    pluginId: context.actionCaller.pluginId, onApprovalPending: requestApproval });
            }
            present({ artifactId: receipt.data.artifactId, ...(signal ? { signal } : {}) });
            return result;
        };
        return Object.assign((...args: Parameters<typeof executor>) => observe(executor(...args), args), {
            confirmed: (...args: Parameters<typeof executor>) => observe(executor.confirmed(...args), args),
            prepare: executor.prepare,
        });
    }, [accountLifetime, hasCustomExecutor, requestApproval, serverId, input.scopeActionOwner, input.hostedArtifactBinary]);
    return { approval, pendingApproval, execute };
}
