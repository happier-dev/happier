import * as React from 'react';

import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

/**
 * This device's own run of post-quantum enrollment for a Home Account, as the enrollment scheduler
 * reports it. `null` means this device is not enrolling the Account by itself on that Home.
 */
export type AccountPqSelfEnrollment = Readonly<{
  status: 'enrolling' | 'enrolled' | 'failed';
}>;

const states = new Map<string, AccountPqSelfEnrollment>();
const listeners = new Set<() => void>();

/** Only the enrollment scheduler writes this; readers consume its answer. */
export function publishAccountPqSelfEnrollment(
  scope: ServerAccountScope,
  state: AccountPqSelfEnrollment | null,
): void {
  const key = serverAccountScopeKeySuffix(scope);
  if ((states.get(key) ?? null)?.status === state?.status) return;
  if (state) states.set(key, state);
  else states.delete(key);
  for (const listener of listeners) listener();
}

export function readAccountPqSelfEnrollment(
  scope: ServerAccountScope | null | undefined,
): AccountPqSelfEnrollment | null {
  return scope ? (states.get(serverAccountScopeKeySuffix(scope)) ?? null) : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAccountPqSelfEnrollment(
  scope: ServerAccountScope | null | undefined,
): AccountPqSelfEnrollment | null {
  const read = React.useCallback(
    () => readAccountPqSelfEnrollment(scope),
    [scope],
  );
  return React.useSyncExternalStore(subscribe, read, read);
}
