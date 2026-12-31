import type { ComponentType } from 'react';
import type { ModalCommandBridgeProps } from '@/modal/types';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { ExecutionRunLauncherDraftSeed } from './prepareExecutionRunLauncherDraft';

export async function openGlobalReviewExecutionRunDraft(
    seed: ExecutionRunLauncherDraftSeed,
    lifetime: ActiveServerAccountScopeLifetime,
    commandBridge?: ComponentType<ModalCommandBridgeProps>,
    isRequestCurrent: () => boolean = () => true,
): Promise<'opened' | 'stale' | 'unavailable'> {
    if (seed.sessionId !== null || !areServerAccountScopesEqual(lifetime.scope, seed.scope)) return 'stale';
    const { presentReviewExecutionRunLaunchSelection } = await import('./reviewExecutionRunLaunchSelection');
    if (!lifetime.isCurrent() || !isRequestCurrent()) return 'stale';
    const modal = presentReviewExecutionRunLaunchSelection({
        sessionId: null, serverId: seed.scope.serverId, draft: seed.input, isCurrent: lifetime.isCurrent,
        workspace: seed.workspace, commandBridge,
    });
    if (!modal.presented) return 'unavailable';
    const retirement = lifetime.onRetire(modal.close);
    void modal.result.finally(() => retirement.dispose());
    return 'opened';
}
