import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { SessionMetadataOwnerPatchV1Schema, createPlainSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

const network = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: network.io }));

it.each(['execute', 'prepare'] as const)('keeps paired-terminal Role %s edits on the authenticated owner Session RPC', async method => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-cli-role-ingress-' }, async () => {
    const serverApiUrl = 'https://role-home.test';
    const sub = 'role-owner';
    const token = `e30.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 1,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const sessionId = 'c123456789012345678901234';
    const machineId = 'role-machine';
    const session = createSessionRecordFixture({ id: sessionId, active: true, machineId,
      encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: '/fixture' }),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    });
    const scopeKey = runWithServerHttpBaseUrl(serverApiUrl, () => resolveAccountSettingsScopeKey(credentials));
    setActiveAccountSettingsSnapshot({ scopeKey, source: 'network', settings: accountSettingsParse({}),
      rawSettings: {}, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1,
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      throw new Error(`Unexpected fixture Home read: ${new URL(url).pathname}`);
    });
    const actionRelay = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Direct Role RPC fixture has no Machine Action relay'));
    const rpc = vi.fn(async (_event: string, _packet: unknown) => ({ ok: true, result: { updated: true } }));
    network.io.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: (event, packet) => rpc(event, packet),
      emit: (event, [packet, callback]) => {
        if (typeof callback === 'function') void rpc(event, packet).then(value => callback(value));
      } }));
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials, serverApiUrl, machineId,
        serverId: configuration.activeServerId, serverIdentityId: 'srv_role_home',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
          approvalWaivedSurfaces: { 'session.role.set': ['cli'] } }) },
      });
      for (const edit of [{ answersWorkerQuestions: false }, { roleId: 'orchestrator' }]) {
        const input = { sessionId, ...edit };
        const context = { surface: 'cli' as const, authority: 'present_user' as const };
        const result = method === 'execute' ? await executor.execute('session.role.set', input, context)
          : await (async () => {
            const prepared = await executor.prepare('session.role.set', input, context);
            return prepared.kind === 'ready' ? prepared.invocation.run() : prepared.result;
          })();
        expect(result)
          .toMatchObject({ ok: true, result: { updated: true } });
        expect(rpc).toHaveBeenLastCalledWith('rpc-call', expect.objectContaining({
          method: `${sessionId}:session.role.set`, params: input,
        }));
      }
      expect(actionRelay).not.toHaveBeenCalled();
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
      vi.restoreAllMocks();
      network.io.mockReset();
    }
  });
});

it('saves and removes Crew rows for the paired-terminal owner while the Session is asleep', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-cli-crew-ingress-' }, async () => {
    const serverApiUrl = 'https://crew-home.test';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'crew-owner', tokenEpoch: 1,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const sessionId = 'c123456789012345678901234';
    const machineId = 'crew-machine';
    const session = createSessionRecordFixture({ id: sessionId, active: false, machineId,
      encryptionMode: 'plain', share: null, metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
      ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1, workspace: { path: '/fixture', host: 'fixture' } }),
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
    });
    const scopeKey = runWithServerHttpBaseUrl(serverApiUrl, () => resolveAccountSettingsScopeKey(credentials));
    setActiveAccountSettingsSnapshot({ scopeKey, source: 'network', settings: accountSettingsParse({}),
      rawSettings: {}, settingsVersion: 1, settingsSecretsReadKeys: [], loadedAtMs: 1,
      promptLibraryCatalog: { status: 'ready', rows: [], tombstones: [], diagnostics: [] } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      throw new Error(`Unexpected fixture Home read: ${new URL(url).pathname}`);
    });
    const relay = vi.spyOn(axios, 'post').mockRejectedValue(new Error('The saved Crew has no Session Action relay'));
    vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
      expect(url).toBe(`${serverApiUrl}/v2/sessions/${sessionId}`);
      const change = SessionMetadataOwnerPatchV1Schema.parse(body);
      session.ownerMetadata = change.ownerMetadata;
      session.metadata = change.sharedMetadata.ciphertext;
      session.metadataVersion += 1;
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: session.metadataVersion }, agentState: { version: 1 } } };
    });
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials, serverApiUrl, machineId,
        serverId: configuration.activeServerId, serverIdentityId: 'srv_crew_home',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
          approvalWaivedSurfaces: { 'session.roles.add': ['cli'], 'session.roles.remove': ['cli'] } }) },
      });
      const context = { surface: 'cli', defaultSessionId: sessionId } as const;
      const row = { rowId: 'scout', as: 'session', label: 'Scout', job: 'Read the release notes' };
      expect(await executor.execute('session.roles.add', { sessionId, row }, context))
        .toMatchObject({ ok: true, result: { updated: true } });
      expect(session.ownerMetadata).toMatchObject({ t: 'plain', v: {
        work: { sessionRolesV1: { crew: { rows: [expect.objectContaining(row)] } } },
      } });
      expect(await executor.execute('session.roles.remove', { sessionId, rowId: 'scout' }, context))
        .toMatchObject({ ok: true, result: { updated: true } });
      expect(session.ownerMetadata).toMatchObject({ t: 'plain', v: {
        work: { sessionRolesV1: { crew: { rows: [] } } },
      } });
      expect(session.active).toBe(false);
      expect(relay).not.toHaveBeenCalled();
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
      vi.restoreAllMocks();
      network.io.mockReset();
    }
  });
});

it('saves the Role and model of an encrypted person\'s Session that runs on somebody else\'s computer', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-cli-guest-choice-' }, async () => {
    const serverApiUrl = 'https://guest-choice.test', sessionId = 'c123456789012345678901235', machineId = 'owner-machine';
    const secret = new Uint8Array(32).fill(1);
    const material = { type: 'legacy' as const, secret };
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 1,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const credentials = { token, encryption: material, credentialProvenance: 'stored_session' as const };
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionVariant: 'legacy', encryptionKey: secret,
      metadata: { machineId, path: '/repo', host: 'owner-host', flavor: 'claude' }, agentState: null });
    const session = createSessionRecordFixture({ id: sessionId, active: true, machineId, encryptionMode: 'e2ee', share: null,
      metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, dataEncryptionKey: null,
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', contentKeyFingerprint }) };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      throw new Error(`Unexpected fixture Home read: ${new URL(url).pathname}`);
    });
    // The other computer can't open this person's sealed Actions.
    const relay = vi.spyOn(axios, 'post').mockRejectedValue(new Error('invalid_encrypted_envelope'));
    vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
      const change = SessionMetadataOwnerPatchV1Schema.parse(body);
      Object.assign(session, { ownerMetadata: change.ownerMetadata, metadata: change.sharedMetadata.ciphertext, metadataVersion: session.metadataVersion + 1 });
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: session.metadataVersion }, agentState: { version: 1 } } };
    });
    const model = { agentTargetKey: 'agent:claude', providerConnectionId: null, modelId: 'claude-sonnet-4-5' };
    // The running Session on the other computer, with nothing but the Session's key. It follows the choice and can't save it.
    const runner = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'e2ee', encryptionKey: secret, encryptionVariant: 'legacy', logger: () => {} });
    runner.registerHandler('session.role.set', async () => ({ ok: false, errorCode: 'session_role_saved_by_requester', error: 'session_role_saved_by_requester' }));
    runner.registerHandler(SESSION_RPC_METHODS.SESSION_MODEL_TRANSITION, async () => ({ ok: true, status: 'applied', activeSelection: model,
      unsavedIntent: { ref: model, updatedAt: 7 } }));
    const answer = async (packet: unknown) => {
      const request = packet as { method: string; params: string };
      return { ok: true, result: await runner.handleRequest({ method: request.method, params: request.params, callerAuthority: 'present_user' }) };
    };
    network.io.mockImplementation(() => createApiSessionSocketStub({ emitWithAck: (_event, packet) => answer(packet),
      emit: (_event, [packet, callback]) => { if (typeof callback === 'function') void answer(packet).then(value => callback(value)); } }));
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials, serverApiUrl, externalActionClient: true,
        serverId: configuration.activeServerId, serverIdentityId: 'srv_guest_choice',
        actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1,
          approvalWaivedSurfaces: { 'session.role.set': ['cli'], 'session.model.set': ['cli'] } }) } });
      const context = { surface: 'cli', defaultSessionId: sessionId, authority: 'present_user' } as const;
      const role = await executor.execute('session.role.set', { sessionId, roleId: 'builder' }, context);
      expect(role, JSON.stringify(role)).toMatchObject({ ok: true, result: { updated: true } });
      const changed = await executor.execute('session.model.set', { sessionId, modelId: model.modelId }, context);
      expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true, result: { status: 'applied', modelId: model.modelId } });
      expect(changed).not.toHaveProperty('result.unsavedIntent');
      const saved = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: session.ownerMetadata, material });
      if (!saved.ok) throw new Error('The saved owner record must open with its person\'s key');
      expect(saved.ownerMetadata).toMatchObject({ work: { sessionRolesV1: { roleId: 'builder' } } });
      expect(JSON.stringify(saved.ownerMetadata)).toContain(model.modelId);
      expect(relay).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
      network.io.mockReset();
    }
  });
});
