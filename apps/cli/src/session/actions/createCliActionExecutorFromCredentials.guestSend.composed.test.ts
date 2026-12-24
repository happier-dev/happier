import axios, { AxiosError } from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

const network = vi.hoisted(() => ({ connect: undefined as (() => ReturnType<typeof createApiSessionSocketStub>) | undefined }));
vi.mock('socket.io-client', async importOriginal => {
  const socketIo = await importOriginal<typeof import('socket.io-client')>();
  return { ...socketIo, io: (url: string, options: Parameters<typeof socketIo.io>[1]) => network.connect?.() ?? socketIo.io(url, options) };
});

afterEach(() => { network.connect = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['plain', 'e2ee'] as const)(
  'lets a paired computer send to its person’s own Session on someone else’s Machine and read the answer (%s Account)', async mode => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-guest-send-' }, async () => {
      const home = 'https://home.test', serverIdentityId = 'srv_home', machineId = 'owner-machine';
      const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5', localId = 'guest-input', turnId = 'accepted-turn', answerId = 'answer-message';
      const secret = new Uint8Array(32).fill(1);
      const material = { type: 'legacy' as const, secret };
      // Pairing stores a terminal sign-in.
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 4,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
      const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: mode === 'e2ee' ? material : null };
      const contentKeyFingerprint = mode === 'plain' ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint);
      const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        credentials, accountEncryptionMode: mode, storedContentMode: mode,
        ...(mode === 'e2ee' ? { encryptionVariant: 'legacy' as const, encryptionKey: secret } : {}),
        metadata: { machineId, path: '/repo', lifecycleState: 'running' }, agentState: null });
      const machineKey = mode === 'e2ee' ? await createResourceDataKey({ suite: 'legacy', purpose: 'machine', credentials: { token, encryption: material }, mode }) : null;
      const session = { ...createSessionNotificationContextFixture(sessionId), active: true, encryptionMode: mode, metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, machineId, dataEncryptionKey: null };
      const row = (id: string, seq: number, payload: object, messageLocalId: string | null = null) => ({ id, seq, localId: messageLocalId,
        createdAt: 1, updatedAt: 1, content: mode === 'plain' ? { t: 'plain', v: payload }
          : { t: 'encrypted', c: encryptSessionPayload({ ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, payload }) } });
      const inputPath = `/v2/sessions/${sessionId}/messages/by-local-id/${localId}`;
      let accepted = false;
      let disposition = 'observing';
      const progress = () => ({ v: 1, mode: 'wait', disposition, acceptedTurnId: turnId,
        outcome: { kind: 'answer', result: { sessionId, messageId: answerId } } });
      const unexpected: string[] = [];
      const waiting: unknown[] = [];
      const signedActions: string[] = [];
      const notFound = (message: string) => Object.assign(new AxiosError(message), { response: { status: 404, data: { error: message } } });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname } = new URL(String(url), home);
        if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint } };
        if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 1 } };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
        if (pathname === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId, active: true, kind: 'persistent',
          storageMode: mode, dataEncryptionKey: machineKey?.mode === 'e2ee' ? machineKey.dataEncryptionKey : null, revokedAt: null,
          replacedByMachineId: null, managedMachineRef: null, installationId: 'owner-installation',
          installationPublicKey: Buffer.alloc(32, 9).toString('base64'), accessClass: 'full',
          // The Home's answer for a Machine that runs this person's Sessions without their sign-in.
          access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: mode, accessState: 'ready', sessionStart: 'scoped' } } } };
        if (pathname.endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
        if (pathname === inputPath) {
          if (!accepted) throw notFound('Message not found');
          return { status: 200, data: { message: {
            ...row('input-message', 1, { role: 'user', content: { type: 'text', text: 'Question' } }, localId),
            // The Home joins the Turn that answered this input.
            acceptedTurnId: turnId, turn: { turnId, status: 'completed', startedAt: 1, updatedAt: 3, terminalAt: 3,
              transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 } } } } };
        }
        if (pathname === `${inputPath}/reply`) return { status: 200, data: { v: 1, status: 'available', progress: progress() } };
        if (pathname === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pending: [] } };
        if (pathname === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { hasMore: false, messages: [
          row(answerId, 2, { role: 'agent', content: { type: 'text', text: 'The answer' } })] } };
        if (pathname === '/v2/sessions' || pathname === '/v2/sessions/archived') return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
        unexpected.push(`GET ${pathname}`);
        throw notFound('not found');
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        const { pathname } = new URL(String(url), home);
        if (pathname.startsWith('/v1/actions/')) {
          signedActions.push(pathname);
          return { status: 409, data: { ok: false, errorCode: 'project_transport_unavailable', error: 'project_transport_unavailable' } };
        }
        if (pathname.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
        if (pathname === `/v2/sessions/${sessionId}/pending`) {
          accepted = true;
          waiting.push(body);
          return { status: 200, data: { didWrite: true, terminal: false } };
        }
        if (pathname === `${inputPath}/reply`) {
          disposition = Reflect.get(Object(body), 'kind') === 'inline' ? 'inline' : 'released';
          return { status: 200, data: { v: 1, ok: true, progress: progress() } };
        }
        unexpected.push(`POST ${pathname}`);
        throw notFound('not found');
      });
      vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } }));
      network.connect = () => createApiSessionSocketStub();
      const actionsSettings = normalizeActionsSettingsV1({ v: 1 });
      const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
        serverId: configuration.activeServerId, serverIdentityId, serverApiUrl: home,
        actionsSettingsProvider: { getActionsSettings: () => actionsSettings,
          getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: actionsSettings }) } });
      const sent = await executor.execute('session.message.send',
        { sessionId, message: 'Question', reply: 'wait', localId, timeoutSeconds: 10 }, { surface: 'cli' });
      const read = await executor.execute('session.input.result.get', { sessionId, localId }, { surface: 'cli' });
      const goal = await executor.execute('session.goal.get', { sessionId }, { surface: 'cli' });
      const seen = JSON.stringify({ sent, read, goal, signedActions, unexpected });
      expect.soft(sent, seen).toMatchObject({ ok: true, result: { status: 'replied', localId, outcome: { kind: 'answer', text: 'The answer' } } });
      expect.soft(read, seen).toMatchObject({ ok: true, result: { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'The answer' } } });
      // Work on that Machine itself stays refused.
      expect.soft(goal, seen).toMatchObject({ ok: false, failureCause: { nativeErrorReason: 'session_runs_without_requester_sign_in' } });
      // The Session stopped. A message starts it again, and so does Resume, which waits at the Home without one.
      session.active = false;
      waiting.length = 0;
      const next = await executor.execute('session.message.send', { sessionId, message: 'Go on', reply: 'none', localId: 'next-input' }, { surface: 'cli', authority: 'present_user' });
      const resumed = await executor.execute('session.open', { sessionId, serverId: configuration.activeServerId, intent: 'resume' },
        { surface: 'cli', authority: 'present_user', actionRequestId: 'resume-request' });
      const restarted = JSON.stringify({ next, resumed, signedActions, unexpected, waiting });
      expect.soft(next, restarted).toMatchObject({ ok: true });
      expect.soft(resumed, restarted).toMatchObject({ ok: true, result: { status: 'opened', sessionId } });
      const readEntry = (entry: unknown) => {
        const { content, ciphertext, ...rest } = Object(entry);
        return { ...rest, opened: openSessionStoredContent({ ...(mode === 'plain' ? { mode, ctx: null }
          : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } }), content: content ?? { t: 'encrypted', c: ciphertext } }) };
      };
      expect.soft(waiting.map(readEntry), restarted).toEqual([
        expect.objectContaining({ localId: 'next-input', opened: expect.objectContaining({ role: 'user' }) }),
        expect.objectContaining({ localId: 'resume-request', resumeWhenAvailable: true, opened: SESSION_OPEN_REQUEST_V1 }),
      ]);
      expect.soft(signedActions, seen).toEqual([]);
    });
  }, 30_000);
