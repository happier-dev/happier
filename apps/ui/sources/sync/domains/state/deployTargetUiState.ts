import {
  serverAccountScopeKeySuffix,
  type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import {
  createPersistentUiState,
  UiStatePersistenceError,
  usePersistentUiStateValue,
} from './persistentUiState';

/**
 * Deploy an app's "Last used" place (lab deploy-target-step-1129 dt10/dt12): the deploy target this person last deployed
 * an app to from this device, per Account and Home. It is an observation, not a preference, so it lives in the device KV
 * store beside the other last-used memories, never in Account settings. A damaged value reads as nothing remembered.
 */
const deployTargetLastUsedState = createPersistentUiState(
  'deploy-target-last-used-v1',
  (value) => (typeof value === 'string' && value.length > 0 ? value : null),
);

export function readDeployTargetLastUsed(
  scope: ServerAccountScope | null,
): string | null {
  return scope
    ? (deployTargetLastUsedState.read(serverAccountScopeKeySuffix(scope)) ??
        null)
    : null;
}

export function useDeployTargetLastUsed(
  scope: ServerAccountScope | null,
): string | null {
  return (
    usePersistentUiStateValue(
      deployTargetLastUsedState,
      scope ? serverAccountScopeKeySuffix(scope) : null,
    ) ?? null
  );
}

/** Written on the person's own press that deployed there, never on mount. */
export function rememberDeployTargetLastUsed(
  scope: ServerAccountScope,
  targetKey: string,
): void {
  try {
    deployTargetLastUsedState.set(
      serverAccountScopeKeySuffix(scope),
      targetKey,
    );
  } catch (error) {
    if (!(error instanceof UiStatePersistenceError)) throw error;
    console.warn('[deployments] Last-used place could not be persisted.');
  }
}
