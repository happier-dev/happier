import {
  decryptStoredSessionPayload,
  encryptStoredSessionPayload,
  openSessionForRead,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';

import type { StoredCredentials } from '../../../../apps/cli/src/persistence';

import type { TestAuth } from './auth';
import { fetchSessionV2 } from './sessions';
import { unwrapSerializedJsonValue } from './unwrapSerializedJsonValue';

type FixtureAccount = Readonly<{ baseUrl: string; auth: TestAuth }>;

function legacyFixtureCredentials(auth: TestAuth) {
  return { token: auth.token, encryption: { type: 'legacy' as const, secret: auth.accountSigningSeed } };
}

export async function readEncryptedSessionFixture({ baseUrl, auth, sessionId, credentials }: FixtureAccount & {
  sessionId: string;
  credentials?: StoredCredentials;
}) {
  const { crypto } = await openSessionForRead({
    credentials: credentials ?? legacyFixtureCredentials(auth),
    accountEncryptionMode: 'e2ee',
    rawSession: await fetchSessionV2(baseUrl, auth.token, sessionId),
  });
  if (crypto?.mode !== 'e2ee') throw new Error(`Could not open encrypted fixture Session (${sessionId})`);

  return {
    secret: crypto.ctx.encryptionKey,
    encryptionVariant: crypto.ctx.encryptionVariant,
    encrypt: (payload: unknown) => encryptStoredSessionPayload({ ...crypto, payload }),
    decrypt: (value: string) => unwrapSerializedJsonValue(decryptStoredSessionPayload({ ...crypto, value })),
  };
}
