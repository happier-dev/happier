import { z } from 'zod/mini';
import {
  serverAccountScopeKeySuffix,
  type ServerAccountScope,
} from '@/sync/domains/scope/serverAccountScope';
import {
  createPersistentUiState,
  usePersistentUiStateValue,
} from './persistentUiState';

/**
 * Which rail arrivals (owner 11-28, rail C) this device has seen the person have something in, per exact
 * Account and Home: once a destination joins the rail by default it stays, even if its last item goes. A
 * device-local observation like the Machines rail's seen record: not a preference, never synchronized.
 */
export const appRailArrivalsState = createPersistentUiState(
  'app-rail-arrivals-v1',
  (value) => z.literal(true).parse(value),
);

function arrivalKey(scope: ServerAccountScope, id: string): string {
  return `${serverAccountScopeKeySuffix(scope)}:${id}`;
}

export function readAppRailArrival(scope: ServerAccountScope, id: string): boolean {
  return appRailArrivalsState.read(arrivalKey(scope, id)) === true;
}

export function useAppRailArrival(
  scope: ServerAccountScope | null,
  id: string,
): boolean {
  return (
    usePersistentUiStateValue(
      appRailArrivalsState,
      scope ? arrivalKey(scope, id) : null,
    ) === true
  );
}

/** Records the arrival and returns whether this page should announce it. */
export function recordAppRailArrival(
  scope: ServerAccountScope,
  id: string,
): boolean {
  const key = arrivalKey(scope, id);
  if (readAppRailArrival(scope, id)) return false;
  appRailArrivalsState.set(key, true);
  return true;
}
