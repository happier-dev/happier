import * as React from 'react';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopeKeySuffix, type ServerAccountScope,
    type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

/**
 * This device's own run of post-quantum enrollment for a Home Account, as the enrollment scheduler
 * reports it. `null` means this device is not enrolling the Account by itself on that Home.
 */
export type AccountPqSelfEnrollment = Readonly<{
  status: 'enrolling' | 'enrolled' | 'failed';
}>;

const states = new Map<string, Readonly<{ state: AccountPqSelfEnrollment; completion?: Promise<void> }>>();
const listeners = new Set<() => void>();

function enrollmentKey(scope: ServerAccountScope): string {
  return serverAccountScopeKeySuffix({ ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId) });
}

/** Only the enrollment scheduler writes this; readers consume its answer. */
export function publishAccountPqSelfEnrollment(
  scope: ServerAccountScope,
  state: AccountPqSelfEnrollment | null,
  completion?: Promise<void>,
): void {
  const key = enrollmentKey(scope);
  if (states.get(key)?.state.status === state?.status) return;
  if (state) states.set(key, { state, completion });
  else states.delete(key);
  for (const listener of listeners) listener();
}

export function readAccountPqSelfEnrollment(
  scope: ServerAccountScope | null | undefined,
): AccountPqSelfEnrollment | null {
  return scope ? (states.get(enrollmentKey(scope))?.state ?? null) : null;
}

/** An editor can close while it is waiting. Prepared work keeps its approval lifetime. */
export function cancelPendingAccountPqSelfEnrollmentWait(scope: ServerAccountScope, caller: AbortController): void {
  if (states.get(enrollmentKey(scope))?.completion) caller.abort();
}

/** Join the App's own enrollment before reading its signed recipient. The proof reader still decides readiness. */
export async function waitForAccountPqSelfEnrollment(
  scope: ServerAccountScope,
  options?: Readonly<{ signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime }>,
): Promise<void> {
  const key = enrollmentKey(scope);
  const completion = states.get(key)?.completion;
  if (!completion) return;
  const { signal, accountLifetime } = options ?? {};
  signal?.throwIfAborted();

  const active = captureActiveServerAccountScopeLifetime();
  const focusLifetime = active && enrollmentKey(active.scope) === key ? active : null;
  let cancel: (() => void) | undefined;
  const retirements: { dispose(): void }[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      cancel = () => reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      signal?.addEventListener('abort', cancel, { once: true });
      const retire = () => reject(Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' }));
      if (accountLifetime) retirements.push(accountLifetime.onRetire(retire));
      if (focusLifetime && focusLifetime !== accountLifetime) retirements.push(focusLifetime.onRetire(retire));
      void completion.then(resolve, reject);
    });
  } finally {
    if (cancel) signal?.removeEventListener('abort', cancel);
    for (const retirement of retirements) retirement.dispose();
  }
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
