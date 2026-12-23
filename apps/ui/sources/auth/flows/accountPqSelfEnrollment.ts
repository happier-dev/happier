import * as React from 'react';

/**
 * This device's own run of Account post-quantum enrollment for one Home, as the enrollment scheduler
 * reports it. `null` means this device is not enrolling the Account by itself on that Home.
 */
export type AccountPqSelfEnrollment = Readonly<{
  status: 'enrolling' | 'enrolled' | 'failed';
}>;

const states = new Map<string, AccountPqSelfEnrollment>();
const listeners = new Set<() => void>();

/** Only the enrollment scheduler writes this; readers consume its answer. */
export function publishAccountPqSelfEnrollment(
  serverId: string,
  state: AccountPqSelfEnrollment | null,
): void {
  if ((states.get(serverId) ?? null)?.status === state?.status) return;
  if (state) states.set(serverId, state);
  else states.delete(serverId);
  for (const listener of listeners) listener();
}

export function readAccountPqSelfEnrollment(
  serverId: string | null | undefined,
): AccountPqSelfEnrollment | null {
  return serverId ? (states.get(serverId) ?? null) : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAccountPqSelfEnrollment(
  serverId: string | null | undefined,
): AccountPqSelfEnrollment | null {
  const read = React.useCallback(
    () => readAccountPqSelfEnrollment(serverId),
    [serverId],
  );
  return React.useSyncExternalStore(subscribe, read, read);
}
