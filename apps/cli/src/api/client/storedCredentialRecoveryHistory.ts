import { AsyncLocalStorage } from 'node:async_hooks';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';

import { createResourceDataKeyRead, type ResourceDataKeyHistory } from '../encryption/resourceDataKeyRead';
type Credential = Readonly<{ token?: string }>;

const readers = new WeakMap<Credential, Readonly<{
  token: string;
  resolveHome: () => Promise<string | undefined>;
  load: (home: string) => Promise<RecoverySelectedResealHistory | null>;
}>>();
const operation = new AsyncLocalStorage<Readonly<{ reader: NonNullable<ReturnType<typeof readers.get>>; history: ResourceDataKeyHistory }>>();

/** The installed sign-in's association is private to the credential object. */
export function bindStoredCredentialRecoveryHistory(
  credentials: Readonly<{ token: string }>,
  resolveHome: () => Promise<string | undefined>,
  load: (home: string) => Promise<RecoverySelectedResealHistory | null>,
): void {
  readers.set(credentials, { token: credentials.token, resolveHome, load });
}

/** Borrow a private copy for invocation scope while keeping the installed sign-in's history reader. */
export function copyStoredCredentialWithRecoveryHistory<T extends Credential>(credentials: T): T {
  const copy = Object.defineProperties({ ...credentials }, Object.getOwnPropertyDescriptors(credentials));
  return lendStoredCredentialRecoveryHistory(credentials, copy);
}

/** Lend the installed history after the caller has admitted use of the installed Account keys. */
export function lendStoredCredentialRecoveryHistory<T extends Credential>(installed: Credential, requester: T): T {
  const reader = readers.get(installed);
  if (reader && installed.token === reader.token && requester.token) {
    // The stored reader still opens history as the installed sign-in. The
    // requester's bearer still authorizes the request and its Session read.
    readers.set(requester, requester.token === reader.token ? reader : { ...reader, token: requester.token });
  }
  return requester;
}

export async function withStoredCredentialRecoveryHistory<T>(
  credentials: Credential,
  use: (history?: ResourceDataKeyHistory) => Promise<T>,
): Promise<T> {
  const reader = readers.get(credentials);
  if (!reader || credentials.token !== reader.token) return await use();
  const active = operation.getStore();
  if (active?.reader === reader) return await use(active.history);
  let leasedHome: string | undefined;
  const lease = createResourceDataKeyRead(async () => leasedHome ? await reader.load(leasedHome) : null);
  const history: ResourceDataKeyHistory = { openAtRoot: lease.openAtRoot, read: async () => {
    const home = await reader.resolveHome();
    if (!home || credentials.token !== reader.token || (leasedHome && leasedHome !== home)) return null;
    leasedHome = home;
    return await lease.read();
  } };
  try {
    return await operation.run({ reader, history }, () => use(history));
  } finally {
    lease.dispose();
  }
}
