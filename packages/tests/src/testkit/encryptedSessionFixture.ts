import {
  encryptStoredSessionPayload,
  openSessionForRead,
} from '../../../../apps/cli/src/session/transport/encryption/sessionEncryptionContext';

import type { TestAuth } from './auth';
import { fetchSessionV2 } from './sessions';

type FixtureAccount = Readonly<{ baseUrl: string; auth: TestAuth }>;

function legacyFixtureCredentials(auth: TestAuth) {
  return { token: auth.token, encryption: { type: 'legacy' as const, secret: auth.accountSigningSeed } };
}

export async function readEncryptedSessionFixture({ baseUrl, auth, sessionId }: FixtureAccount & {
  sessionId: string;
}) {
  const { crypto } = await openSessionForRead({
    credentials: legacyFixtureCredentials(auth),
    accountEncryptionMode: 'e2ee',
    rawSession: await fetchSessionV2(baseUrl, auth.token, sessionId),
  });
  if (crypto?.mode !== 'e2ee') throw new Error(`Could not open encrypted fixture Session (${sessionId})`);

  return {
    encrypt: (payload: unknown) => encryptStoredSessionPayload({ ...crypto, payload }),
  };
}
