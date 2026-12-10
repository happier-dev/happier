import * as React from 'react';
import type { DeploymentPublishPrepareInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { prepareCatalogAppPublish } from '@/sync/ops/actions/deploymentPublishActions';

/** Store/New app explicitly enter the existing pinned template preparation; mounting does no work. */
export function useCatalogAppPreparation(lifetime: ServerAccountScopeLifetime) {
    return React.useCallback((input: DeploymentPublishPrepareInputV1, signal?: AbortSignal) =>
        prepareCatalogAppPublish(input, lifetime, async (actionId, operand, options) => {
            const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
            return createFrontDoorActionExecute()(actionId, operand, {
                surface: 'ui', serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId,
                signal: options?.signal,
            });
        }, signal), [lifetime]);
}
