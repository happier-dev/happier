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

const enrolling: AccountPqSelfEnrollment = { status: 'enrolling' };
const states = new Map<string, Readonly<{ state: AccountPqSelfEnrollment | null; completion?: Promise<void>; startNow?: () => void }>>();
const listeners = new Set<(key: string) => void>();

function enrollmentKey(scope: ServerAccountScope): string {
  return serverAccountScopeKeySuffix({ ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId) });
}

/** Only the enrollment scheduler starts and completes runs. `startNow` ends the run's wait for the first page. */
export function beginAccountPqSelfEnrollment(
  scope: ServerAccountScope,
  completion: Promise<void>,
  waitForRecipient: boolean,
  startNow?: () => void,
): void {
  const key = enrollmentKey(scope);
  states.set(key, { state: waitForRecipient ? enrolling : null, completion, startNow });
  for (const listener of listeners) listener(key);
}

export function completeAccountPqSelfEnrollment(
  scope: ServerAccountScope,
  completion: Promise<void>,
  state: Readonly<{ status: 'enrolled' | 'failed' }> | null,
): boolean {
  const key = enrollmentKey(scope);
  if (states.get(key)?.completion !== completion) return false;
  if (state) states.set(key, { state });
  else states.delete(key);
  for (const listener of listeners) listener(key);
  return true;
}

export function readAccountPqSelfEnrollment(
  scope: ServerAccountScope | null | undefined,
): AccountPqSelfEnrollment | null {
  return scope ? (states.get(enrollmentKey(scope))?.state ?? null) : null;
}

/** An editor can close while it is waiting. Prepared work keeps its approval lifetime. */
export function cancelPendingAccountPqSelfEnrollmentWait(scope: ServerAccountScope, caller: AbortController): void {
  if (states.get(enrollmentKey(scope))?.state?.status === 'enrolling') caller.abort();
}

/** Join the App's own enrollment before reading its signed recipient. The proof reader still decides readiness. */
export async function waitForAccountPqSelfEnrollment(
  scope: ServerAccountScope,
  options?: Readonly<{ signal?: AbortSignal; accountLifetime?: ServerAccountScopeLifetime }>,
): Promise<void> {
  const key = enrollmentKey(scope);
  if (states.get(key)?.state?.status !== 'enrolling') return;
  const { signal, accountLifetime } = options ?? {};
  signal?.throwIfAborted();

  const active = captureActiveServerAccountScopeLifetime();
  const focusLifetime = active && enrollmentKey(active.scope) === key ? active : null;
  let cancel: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  const retirements: { dispose(): void }[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      cancel = () => reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      signal?.addEventListener('abort', cancel, { once: true });
      const retire = () => reject(Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' }));
      if (accountLifetime) retirements.push(accountLifetime.onRetire(retire));
      if (focusLifetime && focusLifetime !== accountLifetime) retirements.push(focusLifetime.onRetire(retire));
      let followed: Promise<void> | undefined;
      const follow = (changedKey: string) => {
        if (changedKey !== key) return;
        const entry = states.get(key);
        if (!entry?.completion || entry.completion === followed) return;
        const { completion, state } = entry;
        followed = completion;
        if (!state) {
          // A replacement may already have the recipient and only verify it in the background.
          resolve();
          return;
        }
        // The first page can be waiting for this caller, so the run must not wait for that page.
        entry.startNow?.();
        void completion.then(
          () => { if (followed === completion) resolve(); },
          (error: unknown) => { if (followed === completion) reject(error); },
        );
      };
      unsubscribe = subscribe(follow);
      follow(key);
    });
  } finally {
    unsubscribe?.();
    if (cancel) signal?.removeEventListener('abort', cancel);
    for (const retirement of retirements) retirement.dispose();
  }
}

function subscribe(listener: (key: string) => void): () => void {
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
