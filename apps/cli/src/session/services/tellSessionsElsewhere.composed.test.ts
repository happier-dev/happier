import axios from 'axios';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { afterEach, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SessionPersonChoicesV1Schema, type SessionPersonChoicesV1 } from '@happier-dev/protocol/sessions/control/sessionPersonChoicesV1';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { tellActionChoicesElsewhere, tellSessionElsewhere } from '@/session/services/tellSessionsElsewhere';
import { resetAccountSettingsV2EtagCacheForTests, updateAccountSettingsV2OnceAgainstLatest } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createCompactSessionListQueryResponseFixture, createSessionReadBatchResponseFixture,
  createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const network = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: network.io }));

afterEach(() => { resetAccountSettingsV2EtagCacheForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); network.io.mockReset(); });

/** A person's terminal, their running Session and the computer it runs on. */
async function withGuest(input: Readonly<{ signIn: 'account' | 'terminal'; computerOf: 'guest' | 'friend'; plain?: true }>,
  run: (guest: Readonly<{ executor: ReturnType<typeof createCliActionExecutorFromCredentials>; sessionId: string; told: SessionPersonChoicesV1[];
    credentials: StoredCredentials; serverApiUrl: string; computer: { reachable: boolean; asked: number; held?: Promise<void> } }>) => Promise<void>): Promise<void> {
  await withConfiguredDaemonTestHome({ prefix: 'happier-cli-tell-' }, async () => {
    const serverApiUrl = 'https://tell.test', sessionId = 'c123456789012345678901236', machineId = 'owner-machine';
    const secret = new Uint8Array(32).fill(1);
    const material = { type: 'legacy' as const, secret };
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 1, provenance: { v: 1, kind: input.signIn,
      authority: input.signIn === 'account' ? 'present_user' : 'account_automation' } })).toString('base64url')}.signature`;
    const mode = input.plain ? 'plain' : 'e2ee';
    const credentials: StoredCredentials = { token, encryption: input.plain ? null : material, credentialProvenance: 'stored_session' };
    const fields = buildSessionMetadataEnvelopeFields({
      ...(input.plain ? { writePolicy: admitAccountWritePolicy({ mode: 'plain' }), accountEncryptionMode: 'plain', storedContentMode: 'plain' } as const
        : { writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountEncryptionMode: 'e2ee',
          storedContentMode: 'e2ee', encryptionVariant: 'legacy', encryptionKey: secret } as const),
      credentials,
      metadata: { machineId, path: '/repo', host: 'owner-host', flavor: 'claude' }, agentState: null });
    const session = createSessionRecordFixture({ id: sessionId, active: true, machineId, encryptionMode: mode, share: null,
      metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, dataEncryptionKey: null,
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint);
    let settings: { content: AccountSettingsStoredContentEnvelope | null; version: number } = { content: null, version: 4 };
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const { pathname } = new URL(url);
      if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode,
        ...(input.plain ? {} : { contentKeyFingerprint }) }) };
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (pathname === '/v2/account/settings') return { status: 200, data: settings };
      if (pathname === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId, active: true, presenceProtocolVersion: 1, kind: 'persistent',
        metadata: encodePlainMachineStoredContent({ host: 'studio', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
        installationId: 'installation', installationPublicKey: Buffer.alloc(32, 7).toString('base64'), accessClass: 'full',
        access: { custodian: { accountId: input.computerOf, displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready',
          ...(input.plain && config?.headers?.[MACHINE_ACCESS_CLASS_HTTP_HEADER_V1] && config.headers.Accept === MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 ? { sessionStart: 'scoped' } : {}) } } } };
      throw new Error(`Unexpected fixture Home read: ${pathname}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const { pathname } = new URL(url);
      if (pathname === '/v2/account/settings') {
        settings = { content: AccountSettingsV2UpdateRequestSchema.parse(body).content, version: settings.version + 1 };
        return { status: 200, data: { success: true, version: settings.version } };
      }
      if (pathname === '/v2/sessions/query') return { status: 200, data: createCompactSessionListQueryResponseFixture({ sessions: [{ ...createSessionNotificationContextFixture(sessionId), ...session }],
        nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false }) };
      if (pathname === '/v2/sessions/read-batch') return { status: 200, data: createSessionReadBatchResponseFixture({ request: body, sessions: [session] }) };
      if (pathname === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { didWrite: true, terminal: false } };
      throw new Error(`Unexpected fixture Home write: ${pathname}`);
    });
    vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
      const change = SessionMetadataOwnerPatchV1Schema.parse(body);
      Object.assign(session, { ownerMetadata: change.ownerMetadata, metadata: change.sharedMetadata.ciphertext, metadataVersion: session.metadataVersion + 1 });
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: session.metadataVersion }, agentState: { version: 1 } } };
    });
    vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_tell' } } }));
    const told: SessionPersonChoicesV1[] = [];
    const computer: { reachable: boolean; asked: number; held?: Promise<void> } = { reachable: true, asked: 0 };
    const runner = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: mode, encryptionKey: secret, encryptionVariant: 'legacy', logger: () => {} });
    runner.registerHandler(SESSION_RPC_METHODS.SESSION_PERSON_CHOICES_FOLLOW_V1, async request => {
      told.push(SessionPersonChoicesV1Schema.parse(request));
      return { ok: true };
    });
    const answer = async (packet: unknown) => {
      const request = packet as { method: string; params: string };
      computer.asked += 1;
      await computer.held;
      if (!computer.reachable) return { ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' };
      return { ok: true, result: await runner.handleRequest({ method: request.method, params: request.params, callerAuthority: 'present_user' }) };
    };
    network.io.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: (_event, packet) => answer(packet),
      emit: (_event, [packet, callback]) => { if (typeof callback === 'function') void answer(packet).then(value => callback(value)); } }));
    const executor = createCliActionExecutorFromCredentials({ credentials, serverApiUrl, externalActionClient: true,
      serverId: configuration.activeServerId, serverIdentityId: 'srv_tell',
      actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
        approvalWaivedSurfaces: { 'session.permission_mode.set': ['cli'], 'actions.policy.set': ['cli'], 'settings.set': ['cli'] } }) } });
    await run({ executor, sessionId, told, credentials, serverApiUrl, computer });
  });
}

const person = { surface: 'cli', authority: 'present_user' } as const;
const switchOff = { actionId: 'session.stop', audience: 'agent', mode: 'off' } as const;
const confirmed = { ...person, presentUserConfirmation: { actionId: 'actions.policy.set' } } as const;

it('tells an encrypted person\'s running Session on somebody else\'s computer their new mode and Action choices', async () => {
  await withGuest({ signIn: 'account', computerOf: 'friend' }, async ({ executor, sessionId, told }) => {
    const lowered = await executor.execute('session.permission_mode.set', { sessionId, permissionMode: 'read-only' }, person);
    expect(lowered, JSON.stringify(lowered)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(told).toEqual([{ v: 1, sessionId, permissionMode: { mode: 'read-only', updatedAt: expect.any(Number) } }]));
    const off = await executor.execute('actions.policy.set', switchOff, confirmed);
    expect(off, JSON.stringify(off)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(told).toHaveLength(2));
    expect(told[1]).toMatchObject({ sessionId, permissionMode: { mode: 'read-only' }, actionChoices: { settingsVersion: 5 } });
    expect(JSON.stringify(told[1]?.actionChoices)).toContain('session.stop');
  });
});

it.each([{}, { plain: true }] as const)('follows saved quota wait changes from the guest terminal (%j)', async mode => {
  await withGuest({ signIn: 'account', computerOf: 'friend', ...mode }, async ({ executor, sessionId, told }) => {
    if (!('plain' in mode)) {
      const lowered = await executor.execute('session.permission_mode.set', { sessionId, permissionMode: 'read-only' }, person);
      expect(lowered, JSON.stringify(lowered)).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(told).toHaveLength(1));
      told.length = 0;
    }
    const anchor = 'session.providerLimits.autoWait';
    for (const [index, enabled] of [true, false].entries()) {
      const updated = await executor.execute('settings.set', { anchor, value: enabled }, {
        ...person, presentUserConfirmation: { actionId: 'settings.set' },
      });
      expect(updated, JSON.stringify(updated)).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(told[index]).toEqual({ v: 1, sessionId, automaticUsageLimitWait: enabled }));
    }
  });
});

it('brings an encrypted Account’s explicit quota choice with the next tell', async () => {
  await withGuest({ signIn: 'account', computerOf: 'friend' }, async ({ credentials, serverApiUrl, sessionId, told }) => {
    await runWithServerHttpBaseUrl(serverApiUrl, async () => {
      for (const [index, preference] of (['wait', 'ask'] as const).entries()) {
        const enabled = preference === 'wait';
        const saved = await updateAccountSettingsV2OnceAgainstLatest({ credentials, mutate: raw => ({
          ...raw,
          usageLimitRecoveryPreference: preference,
          usageLimitRecoverySettingsV1: { mode: enabled ? 'ask' : 'auto_wait' },
        }) });
        expect(saved.status).toBe('applied');
        await tellSessionElsewhere({ credentials }, sessionId);
        expect(told[index]).toMatchObject({ v: 1, sessionId, automaticUsageLimitWait: enabled });
      }
    });
  });
});

it('brings a choice the other computer missed with the person\'s next message', async () => {
  await withGuest({ signIn: 'account', computerOf: 'friend' }, async ({ executor, sessionId, told, computer }) => {
    computer.reachable = false;
    const lowered = await executor.execute('session.permission_mode.set', { sessionId, permissionMode: 'read-only' }, person);
    expect(lowered, JSON.stringify(lowered)).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(computer.asked).toBe(1));
    expect(told).toEqual([]);
    computer.reachable = true;
    // The other computer is slow: the message is answered, and the choices arrive once it takes them.
    let answer = () => {};
    computer.held = new Promise<void>(resolve => { answer = resolve; });
    const sent = await executor.execute('session.message.send', { sessionId, message: 'Go on', reply: 'none' }, person);
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
    expect(told).toEqual([]);
    answer();
    await vi.waitFor(() => expect(told).toMatchObject([{ sessionId, permissionMode: { mode: 'read-only' } }]));
  });
});

it.each([
  ['on the person\'s own computer', { signIn: 'account', computerOf: 'guest' }],
  ['from a paired terminal', { signIn: 'terminal', computerOf: 'friend' }],
] as const)('tells a Session nothing %s', async (_case, guest) => {
  await withGuest(guest, async ({ executor, sessionId, told, credentials }) => {
    // The person's own computer saves a mode itself, after it checked its company's limit.
    for (const saved of [...(guest.computerOf === 'friend' ? [await executor.execute('session.permission_mode.set', { sessionId, permissionMode: 'yolo' }, person)] : []),
      await executor.execute('actions.policy.set', switchOff, confirmed)]) expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    await tellSessionElsewhere({ credentials }, sessionId);
    await tellActionChoicesElsewhere({ credentials });
    expect(told).toEqual([]);
  });
});
