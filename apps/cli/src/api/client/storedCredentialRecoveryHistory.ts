import { AsyncLocalStorage } from 'node:async_hooks';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';

type History = Pick<ReturnType<typeof createRecoverySelectedResealHistoryReader>, 'read'>;
type Credential = Readonly<{ token?: string }>;

const readers = new WeakMap<Credential, Readonly<{
  token: string;
  resolveHome: () => Promise<string | undefined>;
  load: (home: string) => Promise<RecoverySelectedResealHistory | null>;
}>>();
const operation = new AsyncLocalStorage<Readonly<{ reader: NonNullable<ReturnType<typeof readers.get>>; history: History }>>();

/** The installed sign-in's association belongs to the exact object. Copies and encoders cannot carry it. */
export function bindStoredCredentialRecoveryHistory(
  credentials: Readonly<{ token: string }>,
  resolveHome: () => Promise<string | undefined>,
  load: (home: string) => Promise<RecoverySelectedResealHistory | null>,
): void {
  readers.set(credentials, { token: credentials.token, resolveHome, load });
}

export async function withStoredCredentialRecoveryHistory<T>(
  credentials: Credential,
  use: (history?: History) => Promise<T>,
): Promise<T> {
  const reader = readers.get(credentials);
  if (!reader || credentials.token !== reader.token) return await use();
  const active = operation.getStore();
  if (active?.reader === reader) return await use(active.history);
  let leasedHome: string | undefined;
  const lease = createRecoverySelectedResealHistoryReader(async () => leasedHome ? await reader.load(leasedHome) : null);
  const history: History = { read: async () => {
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
