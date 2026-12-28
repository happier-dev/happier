import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState, usePersistentUiStateValue } from './persistentUiState';

const routingHintDismissal = createPersistentUiState('session-model-routing-hint-dismissal-v1', value => value === true);

export function useSessionModelRoutingHintDismissed(scope: ServerAccountScope | null): boolean {
    return usePersistentUiStateValue(routingHintDismissal, scope ? serverAccountScopeKeySuffix(scope) : null) === true;
}

export function setSessionModelRoutingHintDismissed(scope: ServerAccountScope, dismissed: boolean): void {
    const key = serverAccountScopeKeySuffix(scope);
    if (dismissed) routingHintDismissal.set(key, true);
    else routingHintDismissal.remove(key);
}
