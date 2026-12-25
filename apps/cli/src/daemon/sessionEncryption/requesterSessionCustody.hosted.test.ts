import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { configuration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createRequesterSessionCredentialCustody } from './requesterSessionCredentials';
import { readReviewRunKeyForSession, withReviewRunKeyForSession } from './reviewRunKeyHandover';

it('opens each hosted Session custody using its own environment and refuses a different Session', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-hosted-custody-'));
  const attribution = { serverId: configuration.activeServerId, accountId: 'requester',
    machineId: 'machine', installationId: 'installation' };
  const credentials = { token: 'requester-test-token', encryption: null } as const;
  try {
    const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: directory,
      sessionId: 'hosted-session', attribution, credentials });
    const read = (sessionId: string) => runInHostedSessionScope({
      environment: { HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: custody.path,
        HAPPIER_SESSION_REQUESTER_SESSION_ID: sessionId },
    }, readStoredCredentials);
    const [own, other] = await Promise.all([read('hosted-session'), read('different-session')]);
    expect(own?.token).toBe(credentials.token);
    expect(own?.requesterSessionCredentialScope?.requesterSession?.sessionId).toBe('hosted-session');
    expect(other).toBeNull();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('hands a Review key to its own request in the guest’s Session process and keeps nothing afterwards', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'review-key-handover-' }, async () => {
    const serverId = configuration.activeServerId;
    const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: configuration.happyHomeDir, sessionId: 'guest-session',
      attribution: { serverId, accountId: 'guest', machineId: 'machine', installationId: 'installation' },
      credentials: { token: 'guest-test-token', encryption: null } });
    const read = (sessionId: string, requestId: string) => runInHostedSessionScope({ environment: {
      HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: custody.path, HAPPIER_SESSION_REQUESTER_SESSION_ID: sessionId,
    } }, () => readReviewRunKeyForSession(requestId));
    const reviewRunKey = { discussionId: 'discussion', reviewDataKey: encodeBase64(new Uint8Array(32).fill(3)), dataEncryptionKey: encodeBase64(
      sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'artifact', contentRoot: new Uint8Array(32).fill(4),
        dataKey: new Uint8Array(32).fill(3), randomBytes: size => new Uint8Array(size).fill(5) })) };
    const request = { serverId, sessionId: 'guest-session', requesterAccountId: 'guest', requestId: 'request-1', reviewRunKey };
    const files = async () => (await readdir(configuration.happyHomeDir, { recursive: true })).filter(name => name.includes('review-keys') && name.endsWith('.json'));

    await expect(withReviewRunKeyForSession(request, async () => {
      expect(await read('guest-session', 'request-1')).toMatchObject({ reviewRunKey, machineId: 'machine', credentials: { token: 'guest-test-token' } });
      expect(await read('guest-session', 'request-2')).toBeNull();
      expect(await read('other-session', 'request-1')).toBeNull();
      expect(await files()).toHaveLength(1);
      throw new Error('the round could not start');
    })).rejects.toThrow('the round could not start');
    expect(await files()).toEqual([]);
    expect(await read('guest-session', 'request-1')).toBeNull();

    // Another guest's key never lands beside this guest's sign-in.
    await expect(withReviewRunKeyForSession({ ...request, requesterAccountId: 'someone-else' }, async () => 'ran')).rejects
      .toMatchObject({ message: 'requester_account_material_unavailable' });
    expect(await files()).toEqual([]);
  });
});
