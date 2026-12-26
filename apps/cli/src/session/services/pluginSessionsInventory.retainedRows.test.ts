import axios from 'axios';
import { createDecipheriv, randomBytes } from 'node:crypto';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { ChangeEntry } from '@happier-dev/protocol/changes';
import type { SessionWatchEvent } from '@happier-dev/plugin-sdk/sessions';
import nacl from 'tweetnacl';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { issueMessageActionReferenceV1 } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { TransferSessionStore } from '@happier-dev/transfers/node';

import { configuration } from '@/configuration';
import { materializeSessionAttachments } from '@/session/attachments/materializeSessionAttachments';
import { sealSessionMessageContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { registerTransferUploadRpcHandlers } from '@/transfers/rpc/registerTransferUploadRpcHandlers';
import { encodeBase64, encrypt } from '@/api/encryption';
import { readOwnAccountXWingPublicKey } from '@/api/encryption/resourceDataKey';
import { createSessionNotificationContextFixture, createSessionRuntimeManagedSubtreeRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import { reloadConfiguration } from '@/configuration';
import type { HostExternalSessionsAuthorService } from '@/session/external/privateContract';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { pairReplacedRecoveryMachine, REPLACED_RECOVERY_MACHINE_ENV_KEYS } from '@/testkit/auth/replacedRecoverySessionRows';
import { createPluginSessionsInventory } from './pluginSessionsInventory';
import { listSessions } from './listSessions';

vi.mock('node:crypto', async importOriginal => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, createDecipheriv: vi.fn(actual.createDecipheriv) };
});

const env = createEnvKeyScope(REPLACED_RECOVERY_MACHINE_ENV_KEYS);
afterEach(() => { env.restore(); reloadConfiguration(); });

const unavailable = Object.freeze({ status: 'unavailable' as const, code: 'test_unavailable' });
const notUsed = async (): Promise<never> => { throw new Error('test_not_used'); };
const external = Object.freeze({
  capabilities: async () => Object.freeze({ list: unavailable, attach: unavailable, takeover: unavailable,
    transcript: unavailable, follow: unavailable }),
  list: async () => ({ items: [], nextCursor: null }),
  closeList: async () => {},
  attach: notUsed,
  readTranscript: notUsed,
  followTranscript: async () => unavailable,
  takeover: notUsed,
}) satisfies HostExternalSessionsAuthorService;

/**
 * A plugin's Session inventory on a Machine paired again after two recovery-key replacements. Rows are sealed by the
 * real writers and served by the Account's Home over HTTP (list page, read-batch, detail, currentness, history).
 */
async function inventoryOnReplacedAccount(dir: string, currentSessionId: string | null = null) {
  const machine = await pairReplacedRecoveryMachine({ dir, homeId: 'srv_12345678901234567890123456789016',
    accountId: 'rotated-inventory-owner', patchEnv: values => env.patch(values) });
  onTestFinished(async () => { await machine.home.close(); });
  const sessions = createPluginSessionsInventory({
    credentials: machine.credentials,
    signal: new AbortController().signal,
    currentSessionId,
    sessionScopes: [{ access: ['read'] }],
    isCurrent: () => true,
    external,
    readAccountEncryptionCurrentness: machine.readCurrentness,
    executeMessageAction: notUsed,
    createHandleCapabilities: () => ({ listSystemRecords: notUsed, upsertSystemRecord: notUsed,
      readSystemRecord: notUsed, deleteSystemRecord: notUsed }),
  });
  const metadata = (title: string) => ({ path: '/host/project', host: 'fixture-host', machineId: 'machine-1',
    flavor: 'claude', summary: { text: title, updatedAt: 5 } });
  /** One inventory operation and the history reads it made. */
  const measure = async <T>(operation: () => Promise<T>) => {
    const before = machine.home.state.historyReads;
    const result = await operation();
    return { result, historyReads: machine.home.state.historyReads - before };
  };
  return { machine, sessions, metadata, measure };
}

describe('the plugin Session inventory on an Account whose recovery key was replaced', () => {
  it('opens retained rows with one history read per list or Session read', async () => {
    await withTempDir('rotated-inventory-', async dir => {
      const { machine, sessions, metadata, measure } = await inventoryOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('Current title') });
      await machine.store({ id: 'retained', writer: 'retained', metadata: metadata('Retained title') });

      const listed = await measure(() => sessions.list());
      expect(listed.historyReads).toBe(1);
      expect(listed.result.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'current', title: 'Current title', machineId: 'machine-1', hasAttestedContext: false }),
        expect.objectContaining({ id: 'retained', title: 'Retained title', machineId: 'machine-1', hasAttestedContext: false }),
      ]));

      // Each single Session read is its own operation with its own lease.
      const handle = await measure(() => sessions.get('retained'));
      expect(handle.historyReads).toBe(1);
      const summary = await measure(async () => await handle.result!.summary());
      expect(summary).toMatchObject({ historyReads: 1,
        result: { id: 'retained', title: 'Retained title', machineId: 'machine-1', hasAttestedContext: false } });
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });

  it('reads no history for a page current custody opens', async () => {
    await withTempDir('rotated-inventory-', async dir => {
      const { machine, sessions, metadata, measure } = await inventoryOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('Current title') });

      const listed = await measure(() => sessions.list());
      expect(listed).toMatchObject({ historyReads: 0,
        result: { items: [expect.objectContaining({ id: 'current', title: 'Current title', machineId: 'machine-1' })] } });
      const handle = await measure(() => sessions.get('current'));
      expect(handle.historyReads).toBe(0);
      expect(await measure(async () => await handle.result!.summary())).toMatchObject({ historyReads: 0,
        result: { id: 'current', title: 'Current title' } });
      expect(machine.home.state.unexpected).toEqual([]);
    });
  });
});

describe('Session pages sharing a lazy recovery history', () => {
  it('opens healthy rows once and leaves only retained rows unreadable when history is unavailable', async () => {
    await withTempDir('rotated-session-pages-', async dir => {
      const { machine, sessions, metadata, measure } = await inventoryOnReplacedAccount(dir);
      const write = async (id: string, writer: 'current' | 'retained') => {
        await machine.store({ id, writer, metadata: { ...metadata(id), claudeSessionId: `native-${id}` } });
      };
      await write('a-retained', 'retained');
      await write('current', 'current');
      await write('z-retained', 'retained');

      const listCli = () => listSessions({ credentials: machine.credentials, accountSettings: null,
        includeSystem: true, resumableOnly: false, includeRows: true });
      const boxed = vi.spyOn(nacl.secretbox, 'open'); // Observe the actual key and owner-envelope opens.
      const shared = vi.mocked(createDecipheriv);
      const attemptsFor = (ciphertext: string) => {
        const bytes = Buffer.from(ciphertext.replace(ACCOUNT_SCOPED_BLOB_V2_PREFIX, ''), 'base64');
        return boxed.mock.calls.filter(([box]) => bytes.length >= box.length && bytes.subarray(-box.length).equals(box)).length;
      };
      const current = machine.home.state.sessions.get('current')!;
      try {
        boxed.mockClear();
        shared.mockClear();
        const healthy = await measure(listCli);
        expect(healthy.historyReads).toBe(1);
        expect(healthy.result.rows).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: 'current', title: 'current', vendorResume: { eligible: true, vendorResumeId: 'native-current' } }),
          expect.objectContaining({ id: 'a-retained', title: 'a-retained',
            vendorResume: { eligible: true, vendorResumeId: 'native-a-retained' } }),
          expect.objectContaining({ id: 'z-retained', title: 'z-retained' }),
        ]));
        expect.soft(attemptsFor(String(current.dataEncryptionKey))).toBe(1);
        expect.soft(attemptsFor((current.ownerMetadata as { c: string }).c)).toBe(1);
        expect.soft(shared).toHaveBeenCalledTimes(3);

        for (const failure of ['503', 'disconnect'] as const) {
          machine.home.state.historyStatus = failure === '503' ? 503 : 200;
          machine.home.state.disconnectHistory = failure === 'disconnect';
          const cli = await measure(listCli).catch((error: unknown) => ({ error }));
          expect.soft(cli, failure).toMatchObject({ historyReads: 1, result: { rows: expect.arrayContaining([
            expect.objectContaining({ id: 'current', title: 'current', vendorResume: expect.objectContaining({ eligible: true }) }),
            expect.objectContaining({ id: 'a-retained', title: null, vendorResume: expect.objectContaining({ eligible: false }) }),
            expect.objectContaining({ id: 'z-retained', title: null, vendorResume: expect.objectContaining({ eligible: false }) }),
          ]) } });
          const plugin = await measure(() => sessions.list()).catch((error: unknown) => ({ error }));
          expect.soft(plugin, failure).toMatchObject({ historyReads: 1, result: { items: expect.arrayContaining([
            expect.objectContaining({ id: 'current', title: 'current', machineId: 'machine-1' }),
            expect.objectContaining({ id: 'a-retained' }),
            expect.objectContaining({ id: 'z-retained' }),
          ]) } });
          if ('result' in plugin) {
            for (const row of plugin.result.items.filter(item => item.id.endsWith('-retained'))) {
              expect.soft(row, failure).not.toHaveProperty('title');
              expect.soft(row, failure).not.toHaveProperty('machineId');
            }
          }
        }

        machine.home.state.disconnectHistory = false;
        const recovered = await measure(listCli);
        expect(recovered.historyReads).toBe(1);
        expect(recovered.result.rows).toEqual(healthy.result.rows);
        const pluginRecovered = await measure(() => sessions.list());
        expect(pluginRecovered.historyReads).toBe(1);
        expect(pluginRecovered.result.items).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: 'a-retained', title: 'a-retained' }),
          expect.objectContaining({ id: 'z-retained', title: 'z-retained' }),
        ]));
        expect(machine.home.state.unexpected).toEqual([]);
      } finally {
        boxed.mockRestore();
      }
    });
  });

  it('preserves currentness failure, sign-in refusal and cancellation of the whole Session list', async () => {
    await withTempDir('rotated-session-page-abort-', async dir => {
      const { machine, sessions, metadata } = await inventoryOnReplacedAccount(dir);
      await machine.store({ id: 'retained', writer: 'retained', metadata: metadata('retained') });
      const listCli = (signal?: AbortSignal) => listSessions({ credentials: machine.credentials,
        accountSettings: null, includeSystem: true, resumableOnly: false, signal });

      machine.home.state.currentnessStatus = 503;
      await expect(listCli()).rejects.toMatchObject({ name: 'AccountEncryptionCurrentnessUnavailableError' });
      await expect(sessions.list()).rejects.toMatchObject({ code: 'plugin_sessions_inventory_unavailable' });
      expect(machine.home.state.historyReads).toBe(0);

      machine.home.state.currentnessStatus = 200;
      machine.home.state.historyStatus = 401;
      await expect(listCli()).rejects.toMatchObject({ code: 'not_authenticated' });
      await expect(sessions.list()).rejects.toMatchObject({ code: 'plugin_sessions_not_authenticated' });

      machine.home.state.historyStatus = 503;
      const cli = new AbortController();
      machine.home.state.onHistoryRead = () => cli.abort();
      await expect(listCli(cli.signal)).rejects.toMatchObject({ name: 'AbortError' });
      const plugin = new AbortController();
      machine.home.state.onHistoryRead = () => plugin.abort();
      await expect(sessions.list({}, { signal: plugin.signal })).rejects.toMatchObject({ code: 'plugin_operation_aborted' });
    });
  });

  it('resyncs a watch after history fails and recovers retained rows on the next change', async () => {
    await withTempDir('rotated-session-watch-', async dir => {
      const { machine, sessions, metadata } = await inventoryOnReplacedAccount(dir);
      await machine.store({ id: 'retained', writer: 'retained', metadata: metadata('Retained before change') });
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('Current') });
      const channel = await createRequesterCurrentnessSocketHarness();
      const changes: ChangeEntry[] = [];
      let cursor = 1;
      const get = axios.get.bind(axios);
      const changesFeed = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const request = new URL(url);
        if (request.pathname !== '/v2/changes') return await get(url, config);
        const after = Number(request.searchParams.get('after') ?? 0);
        return { status: 200, data: { changes: changes.filter(change => change.cursor > after), nextCursor: cursor } };
      });
      const events: SessionWatchEvent[] = [];
      const watch = sessions.watch({ machineId: 'machine-1' }, event => events.push(event));
      const pushChange = async (id: string) => {
        changes.push({ kind: 'session', entityId: id, cursor: ++cursor, changedAt: cursor });
        await channel.hintAccountChange(cursor);
      };
      try {
        await vi.waitFor(() => expect(events[0]).toMatchObject({ kind: 'snapshot', items: expect.arrayContaining([
          expect.objectContaining({ id: 'retained', title: 'Retained before change' }),
          expect.objectContaining({ id: 'current', title: 'Current' }),
        ]) }));
        await channel.settleTransport();

        machine.home.state.historyStatus = 503;
        await machine.store({ id: 'retained', writer: 'retained', metadata: metadata('Retained after change') });
        await pushChange('retained');
        await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ kind: 'resyncRequired' }));

        machine.home.state.historyStatus = 200;
        await pushChange('current');
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          kind: 'upserted', item: expect.objectContaining({ id: 'retained', title: 'Retained after change' }),
        })));
        expect(events).not.toContainEqual(expect.objectContaining({ kind: 'removed', id: 'retained' }));
        expect(machine.home.state.unexpected).toEqual([]);
      } finally {
        watch.dispose();
        changesFeed.mockRestore();
        await channel.close();
      }
    });
  });
});

describe('Session inventory decryption cost', () => {
  it('opens each needed ciphertext once on current reads and confines retries to retained rows', async () => {
    await withTempDir('rotated-inventory-cost-', async dir => {
      const { machine, sessions, metadata, measure } = await inventoryOnReplacedAccount(dir);
      await machine.store({ id: 'current', writer: 'current', metadata: metadata('Current title') });
      await machine.store({ id: 'retained', writer: 'retained', metadata: metadata('Retained title'), archivedAt: 5 });
      await machine.store({ id: 'attested', writer: 'current', metadata: {
        ...metadata('Private title'),
        attestedContext: { externalPrincipalId: 'account@example.test', sourceMessageId: '<message@example.test>' },
      } });
      // The owner fact is usable independently of shared presentation.
      machine.home.state.sessions.get('attested')!.metadata = 'invalid-shared-ciphertext';

      const dataKey = randomBytes(32);
      const recipientPublicKey = await readOwnAccountXWingPublicKey(machine.credentials);
      if (!recipientPublicKey) throw new Error('Expected the paired Account recipient');
      const other = sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'session', dataKey, recipientPublicKey,
        kem: await loadXWingDraft11(), randomBytes });
      const legacy = sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey,
        contentRoot: machine.account.contentRoot, randomBytes });
      const recipient = createSessionRuntimeManagedSubtreeRecordFixture({ id: 'recipient', encryptionMode: 'e2ee',
        dataEncryptionKey: encodeBase64(other), metadata: encodeBase64(encrypt(dataKey, 'dataKey', {
          v: 1, summary: { text: 'Recipient title', updatedAt: 5 },
        })) });
      const flat = { ...createSessionNotificationContextFixture('legacy'), metadataLayoutVersion: 0,
        encryptionMode: 'e2ee', dataEncryptionKey: encodeBase64(legacy),
        metadata: encodeBase64(encrypt(dataKey, 'dataKey', metadata('Layout zero title'))) };
      machine.home.state.sessions.set('recipient', recipient);
      machine.home.state.sessions.set('legacy', flat);

      const open = vi.spyOn(nacl.secretbox, 'open'); // Call through to the real cryptographic primitive.
      const decryptShared = vi.mocked(createDecipheriv);
      const resetCounts = () => {
        open.mockClear();
        decryptShared.mockClear();
      };
      const attemptsFor = (ciphertext: string) => {
        const bytes = Buffer.from(ciphertext.replace(ACCOUNT_SCOPED_BLOB_V2_PREFIX, ''), 'base64');
        return open.mock.calls.filter(([boxed]) => bytes.length >= boxed.length
          && bytes.subarray(-boxed.length).equals(boxed)).length;
      };
      const count = (id: string) => {
        const row = machine.home.state.sessions.get(id)!;
        const owner = row.ownerMetadata as { c?: string } | null | undefined;
        return { key: attemptsFor(String(row.dataEncryptionKey)), owner: owner?.c ? attemptsFor(owner.c) : 0 };
      };
      const expectScanCost = () => {
        expect.soft(count('current')).toEqual({ key: 1, owner: 1 });
        expect.soft(count('retained')).toEqual({ key: 2, owner: 2 });
        expect.soft(count('recipient')).toEqual({ key: 1, owner: 0 });
        expect.soft(count('legacy')).toEqual({ key: 1, owner: 0 });
        expect.soft(count('attested')).toEqual({ key: 1, owner: 1 });
        expect.soft(decryptShared).toHaveBeenCalledTimes(4);
      };
      try {
        resetCounts();
        const first = await measure(() => sessions.list({ limit: 1 }));
        expect(first.historyReads).toBe(1);
        expectScanCost();
        const all = [...first.result.items];
        let cursor = first.result.nextCursor;
        resetCounts();
        while (cursor) {
          const next = await measure(() => sessions.list({ limit: 1, cursor }));
          expect(next.historyReads).toBe(0);
          all.push(...next.result.items);
          cursor = next.result.nextCursor;
        }
        expect(open).not.toHaveBeenCalled();
        expect(decryptShared).not.toHaveBeenCalled();
        expect(all).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: 'current', title: 'Current title', hasAttestedContext: false }),
          expect.objectContaining({ id: 'retained', title: 'Retained title', state: 'archived', hasAttestedContext: false }),
          expect.objectContaining({ id: 'recipient', title: 'Recipient title' }),
          expect.objectContaining({ id: 'legacy', title: 'Layout zero title' }),
          expect.objectContaining({ id: 'attested', hasAttestedContext: true }),
        ]));
        for (const id of ['recipient', 'legacy', 'attested']) {
          const item = all.find(entry => entry.id === id);
          expect(item).not.toHaveProperty(id === 'attested' ? 'title' : 'hasAttestedContext');
        }

        const unchanged = await measure(() => sessions.list());
        expect(unchanged).toMatchObject({ historyReads: 1, result: { items: all } });
        expectScanCost();

        const row = machine.home.state.sessions.get('current')!;
        machine.home.state.sessions.set('current', { ...row, archivedAt: 6, updatedAt: 6 });
        resetCounts();
        const changed = await measure(() => sessions.list({ state: 'archived' }));
        expect(changed.historyReads).toBe(1);
        expect(changed.result.items.map(({ id, state, title }) => ({ id, state, title }))).toEqual(expect.arrayContaining([
          { id: 'current', state: 'archived', title: 'Current title' },
          { id: 'retained', state: 'archived', title: 'Retained title' },
        ]));
        expect.soft(count('current')).toEqual({ key: 1, owner: 1 });
        expect.soft(count('retained')).toEqual({ key: 2, owner: 2 });
        for (const [id, key, owner, historyReads] of [
          ['current', 1, 1, 0], ['retained', 2, 2, 1], ['recipient', 1, 0, 0], ['legacy', 1, 0, 0],
          ['attested', 1, 1, 0],
        ] as const) {
          resetCounts();
          const detail = await measure(() => sessions.get(id));
          expect(detail.result).not.toBeNull();
          expect(detail.historyReads).toBe(historyReads);
          expect.soft(count(id), id).toEqual({ key, owner });
          expect.soft(decryptShared.mock.calls.length, id).toBe(id === 'attested' ? 0 : 1);
        }
        expect(machine.home.state.unexpected).toEqual([]);
      } finally {
        open.mockRestore();
      }
    });
  });
});

describe('bound plugin message image reads', () => {
  it.each(['current', 'retained'] as const)('reads a %s image with the authorizing Session opening', async writer => {
    await withTempDir('rotated-message-image-', async dir => {
      const sessionId = 'c1234567890123456789012345';
      const { machine, sessions, metadata, measure } = await inventoryOnReplacedAccount(dir, sessionId);
      const dataKey = await machine.store({ id: sessionId, writer, metadata: { ...metadata('Image fixture'), path: dir } });
      const wrapped = String(machine.home.state.sessions.get(sessionId)?.dataEncryptionKey);
      const sharp = (await import('sharp')).default;
      const bytes = await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ee4411' } }).png().toBuffer();
      const store = new TransferSessionStore({ ttlMs: configuration.filesTransferSessionTtlMs });
      onTestFinished(async () => { await store.dispose(); });
      const rpc = registerTransferUploadRpcHandlers({ registerHandler: () => {} }, {
        workingDirectory: dir,
        store,
        sessionAttachment: { sessionId },
        attachmentUpload: { resolveSessionWorkingDirectory: async requested => requested === sessionId ? dir : null },
      });
      const attachmentId = 'selected-image';
      const { meta } = await materializeSessionAttachments({
        sessionId,
        messageLocalId: 'image-input',
        attachments: [{ kind: 'file', id: attachmentId, name: 'image.png', file: bytes }],
        readFile: async file => file,
        rpc,
        resolveSessionAttachment: handle => store.getIssuedAttachment(handle),
        signal: new AbortController().signal,
      });
      const reference = issueMessageActionReferenceV1({
        sessionId, messageId: 'message-image', observedRevision: 'message-updated-at:10',
        accessible: true, mountCurrent: true, actionEligible: true, state: 'available',
        snapshot: { role: 'user', seq: 7, contentCategory: 'text', visibleText: 'Image fixture',
          structuredPresentationSummary: null, provenanceCategory: 'owner' },
      });
      if (!reference) throw new Error('Expected the published message image reference');
      const message = { id: reference.messageId, seq: 7, createdAt: 10, updatedAt: 10, messageRole: 'user' as const,
        messageActionReference: reference, content: sealSessionMessageContent({ mode: 'e2ee',
          ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' },
          payload: { role: 'user', content: { type: 'text', text: 'Image fixture' }, meta },
        }) };
      machine.home.state.messages.set(sessionId, [message]);

      // The fixture Home serves the signed history, Session row and transcript over HTTP.
      // Stub only the durable reference endpoint, which this synthetic Home does not implement.
      const resolvePath = `/v1/sessions/${sessionId}/messages/action-reference/resolve`;
      const post = axios.post.bind(axios);
      const durable = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) =>
        new URL(String(url)).pathname === resolvePath
          ? { status: 200, data: { status: 'available', message: { sessionId, messageId: message.id,
            observedRevision: reference.observedRevision, seq: message.seq, messageRole: message.messageRole } } }
          : await post(url, body, config));
      const requests = vi.spyOn(axios, 'get');
      const attempts = vi.spyOn(nacl.secretbox, 'open');
      const boxed = Buffer.from(wrapped, 'base64');
      try {
        const read = sessions.current?.media.readImagePixels;
        if (!read) throw new Error('Expected the current Session media handle');
        const result = await measure(async () => await read({ message: reference, attachmentId })
          .then(pixels => ({ pixels }), (error: unknown) => ({ error })));
        const paths = requests.mock.calls.map(([url]) => new URL(String(url)).pathname);
        expect.soft(paths.filter(path => path === `/v2/sessions/${sessionId}`)).toHaveLength(1);
        expect.soft(paths.filter(path => path === '/v1/account/encryption/currentness')).toHaveLength(1);
        expect.soft(paths.filter(path => path === `/v1/sessions/${sessionId}/messages`)).toHaveLength(1);
        expect.soft(attempts.mock.calls.filter(([ciphertext]) => boxed.length >= ciphertext.length
          && boxed.subarray(-ciphertext.length).equals(ciphertext))).toHaveLength(writer === 'retained' ? 2 : 1);
        expect.soft(result.historyReads).toBe(writer === 'retained' ? 1 : 0);
        expect.soft(result.result).toMatchObject({ pixels: { width: 1, height: 1, rgba: new Uint8Array([238, 68, 17, 255]) } });
        expect(durable.mock.calls.filter(([url]) => new URL(String(url)).pathname === resolvePath)).toHaveLength(1);

        if ('pixels' in result.result) {
          await expect(read({ message: { ...reference, sessionId: 'another-session' }, attachmentId }))
            .rejects.toMatchObject({ code: 'plugin_session_media_unavailable' });
          expect(requests.mock.calls).toHaveLength(paths.length);
          const updatedMessage = {
            ...message,
            updatedAt: 11,
            messageActionReference: { ...reference, observedRevision: 'message-updated-at:11' },
          };
          machine.home.state.messages.set(sessionId, [updatedMessage]);
          await expect(read({ message: reference, attachmentId }))
            .rejects.toMatchObject({ code: 'plugin_session_media_unavailable' });
        }
        expect(machine.home.state.unexpected).toEqual([]);
      } finally {
        attempts.mockRestore();
        requests.mockRestore();
        durable.mockRestore();
      }
    });
  });
});
