import { randomBytes } from 'node:crypto';
import axios from 'axios';
import nacl from 'tweetnacl';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SESSION_LIST_PREVIEW_MESSAGE_ROLES } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { encodeBase64, encrypt } from '@/api/encryption';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { handleSessionCommand } from '@/cli/commands/session';
import { reloadConfiguration } from '@/configuration';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { sealSessionMessageContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import { pairReplacedRecoveryMachine, REPLACED_RECOVERY_MACHINE_ENV_KEYS } from '@/testkit/auth/replacedRecoverySessionRows';
import { createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture, createSessionRuntimeManagedSubtreeRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';

import type { ListSessionsJsonSession } from './listSessions';

type SessionListEnvelope = Readonly<{ ok: boolean; data: { sessions: ListSessionsJsonSession[] } }>;

const env = createEnvKeyScope(REPLACED_RECOVERY_MACHINE_ENV_KEYS);
afterEach(() => { env.restore(); reloadConfiguration(); });

const sessionId = (index: number) => `c${String(index).padStart(24, '0')}`;

it.each([
  { label: 'current custody only', current: 1, retained: 0, historyStatus: 200 },
  { label: 'mixed current, retained, shared, and plain Sessions', current: 2, retained: 2, historyStatus: 200 },
  { label: 'mixed custody with unavailable history', current: 2, retained: 2, historyStatus: 503 },
])('lists the latest readable messages without reopening the Session ($label)', async ({ current, retained, historyStatus }) => {
  await withTempDir('session-list-preview-', async dir => {
    const { account, home, store, credentials } = await pairReplacedRecoveryMachine({
      dir, homeId: 'srv_12345678901234567890123456789016', accountId: 'preview-owner', patchEnv: values => env.patch(values),
    });
    onTestFinished(() => home.close());
    home.state.historyStatus = historyStatus;
    const saveMessage = (id: string, text: string, crypto: SessionStoredContentCryptoContext) => {
      const message = { id: `${id}-message`, seq: 1, localId: null, createdAt: 1, updatedAt: 1, messageRole: 'user' as const,
        content: sealSessionMessageContent({ ...crypto, payload: { role: 'user', content: { type: 'text', text } } }) };
      home.state.messages.set(id, [message]);
    };
    const ownRows = await Promise.all(Array.from({ length: current + retained }, async (_, index) => {
      const id = sessionId(index + 1);
      const writer = index < current ? 'current' : 'retained';
      const text = `${writer} message ${index + 1}`;
      const encryptionKey = await store({ id, writer, metadata: { summary: { text: `${writer} Session ${index + 1}`, updatedAt: 1 } } });
      const dataEncryptionKey = home.state.sessions.get(id)?.dataEncryptionKey;
      if (typeof dataEncryptionKey !== 'string') throw new Error('Expected the served Session key envelope');
      saveMessage(id, text, { mode: 'e2ee', ctx: { encryptionKey, encryptionVariant: 'dataKey' } });
      return { id, text, envelope: Buffer.from(dataEncryptionKey, 'base64'), readable: writer === 'current' || historyStatus === 200 };
    }));
    const rows: { id: string; text: string; readable: boolean }[] = [...ownRows];
    const retainedPlainId = retained > 0 ? sessionId(rows.length + 3) : undefined;
    if (retainedPlainId) {
      const recipientPublicKey = await readOwnAccountXWingPublicKey(credentials);
      if (!recipientPublicKey) throw new Error('Expected the paired Account recipient');
      const sharedId = sessionId(rows.length + 1);
      const sharedKey = randomBytes(32);
      const sharedEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'session', dataKey: sharedKey,
        recipientPublicKey, kem: await loadXWingDraft11(), randomBytes });
      home.state.sessions.set(sharedId, createSessionRuntimeManagedSubtreeRecordFixture({ id: sharedId, encryptionMode: 'e2ee',
        dataEncryptionKey: encodeBase64(sharedEnvelope), metadata: encodeBase64(encrypt(sharedKey, 'dataKey', { v: 1 })),
      }));
      saveMessage(sharedId, 'shared message', { mode: 'e2ee', ctx: { encryptionKey: sharedKey, encryptionVariant: 'dataKey' } });
      rows.push({ id: sharedId, text: 'shared message', readable: true });

      const plainId = sessionId(rows.length + 1);
      home.state.sessions.set(plainId, { ...createSessionNotificationContextFixture(plainId), encryptionMode: 'plain', metadata: '{}' });
      saveMessage(plainId, 'plain message', { mode: 'plain', ctx: null });
      rows.push({ id: plainId, text: 'plain message', readable: true });

      const fields = buildSessionMetadataEnvelopeCreateFields({
        credentials: { token: credentials.token, encryption: { type: 'legacy', secret: account.original } },
        accountEncryptionMode: 'e2ee',
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.currentness.accountScopedWriteV2At }),
        storedContentMode: 'plain',
        metadata: { summary: { text: 'Retained plaintext Session', updatedAt: 1 }, path: '/projects/retained' },
        agentState: null,
      });
      home.state.sessions.set(retainedPlainId, createCurrentSessionProjectionRecordFixture({
        ...createSessionNotificationContextFixture(retainedPlainId), encryptionMode: 'plain', dataEncryptionKey: null,
        metadataLayoutVersion: fields.metadataLayoutVersion, metadata: fields.sharedMetadata.ciphertext,
        ownerMetadata: fields.ownerMetadata, agentState: null,
      }));
      saveMessage(retainedPlainId, 'retained plain message', { mode: 'plain', ctx: null });
      rows.push({ id: retainedPlainId, text: 'retained plain message', readable: true });
    }

    const requests: URL[] = [];
    const observer = axios.interceptors.request.use(request => {
      const url = new URL(request.url ?? '/', home.origin);
      if (url.origin === home.origin) requests.push(url);
      return request;
    });
    onTestFinished(() => axios.interceptors.request.eject(observer));
    // Observe real opens for this page's encrypted Session keys, excluding other SecretBox operations.
    const keyOpens = vi.spyOn(nacl.secretbox, 'open');
    onTestFinished(() => { keyOpens.mockRestore(); });

    const list = async (previews: boolean) => {
      requests.length = 0;
      keyOpens.mockClear();
      const historyBefore = home.state.historyReads;
      const previousExitCode = process.exitCode;
      const output = captureConsoleJsonOutput<SessionListEnvelope>();
      let payload: SessionListEnvelope;
      try {
        await handleSessionCommand(['list', '--json', ...(previews ? ['--include-last-message-preview'] : [])], {
          readCredentialsFn: async () => credentials,
        });
        payload = output.json();
      } finally {
        output.restore();
        process.exitCode = previousExitCode;
      }
      expect(payload).toMatchObject({ ok: true, data: { sessions: expect.any(Array) } });
      const readPaths = (pattern: RegExp) => requests.filter(url => pattern.test(url.pathname));
      const messages = readPaths(/^\/v1\/sessions\/.+\/messages$/)
        .map(url => ({ path: url.pathname, query: Object.fromEntries(url.searchParams) }))
        .sort((left, right) => left.path.localeCompare(right.path));
      const opens = ownRows.map(({ envelope }) => keyOpens.mock.calls.filter(([ciphertext, nonce]) =>
        envelope.byteLength === 1 + nonce.byteLength + ciphertext.byteLength
        && envelope.subarray(1, 1 + nonce.byteLength).equals(nonce)
        && envelope.subarray(1 + nonce.byteLength).equals(ciphertext)).length);
      return {
        retainedPlain: payload.data.sessions.find(session => session.id === retainedPlainId),
        previews: payload.data.sessions.map(session => ({ id: session.id, text: session.lastMessagePreview?.text }))
          .sort((left, right) => left.id.localeCompare(right.id)),
        messages,
        work: {
          currentness: readPaths(/^\/v1\/account\/encryption\/currentness$/).length,
          history: home.state.historyReads - historyBefore,
          list: readPaths(/^\/v2\/sessions$/).length,
          documentBatches: readPaths(/^\/v2\/sessions\/read-batch$/).length,
          detail: readPaths(/^\/v[12]\/sessions\/c[a-z0-9]{24}$/).length,
          opens,
        },
        settingsReads: readPaths(/^\/v2\/account\/settings$/).length,
      };
    };

    const summary = await list(false);
    const preview = await list(true);
    expect(summary.previews).toEqual(rows.map(({ id }) => ({ id, text: undefined })));
    expect(summary.messages).toEqual([]);
    expect(summary.work.history).toBe(retained > 0 ? 1 : 0);
    expect(summary.work.opens.slice(0, current)).toEqual(Array.from({ length: current }, () => 1));
    expect.soft(preview.previews).toEqual(rows.map(({ id, text, readable }) => ({ id, text: readable ? text : undefined })));
    expect.soft(preview.messages).toEqual(rows.filter(row => row.readable).map(row => ({ path: `/v1/sessions/${row.id}/messages`,
      query: { limit: '1', scope: 'main', roles: SESSION_LIST_PREVIEW_MESSAGE_ROLES.join(',') } })));
    if (retainedPlainId) {
      if (historyStatus === 200) {
        expect(summary.retainedPlain).toMatchObject({
          id: retainedPlainId, title: 'Retained plaintext Session', path: '/projects/retained',
        });
      } else {
        expect(summary.retainedPlain?.id).toBe(retainedPlainId);
        expect(summary.retainedPlain?.path).toBeUndefined();
      }
    }
    expect(preview.work).toEqual(summary.work);
    expect(preview.settingsReads).toBeLessThanOrEqual(summary.settingsReads);
  });
});
