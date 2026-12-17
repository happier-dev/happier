import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createPersistentUiState, UiStatePersistenceError, usePersistentUiStateValue } from './persistentUiState';

const routingHintDismissal = createPersistentUiState('session-model-routing-hint-dismissal-v1', value => value === true);

export function useSessionModelRoutingHintDismissed(scope: ServerAccountScope | null): boolean {
    return usePersistentUiStateValue(routingHintDismissal, scope ? serverAccountScopeKeySuffix(scope) : null) === true;
}

export function setSessionModelRoutingHintDismissed(scope: ServerAccountScope, dismissed: boolean): void {
    const key = serverAccountScopeKeySuffix(scope);
    try {
        if (dismissed) routingHintDismissal.set(key, true);
        else routingHintDismissal.remove(key);
    } catch (error) {
        if (!(error instanceof UiStatePersistenceError)) throw error;
        console.warn('[model picker] Routing hint visibility could not be saved on this device.');
    }
}
