import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import { describe, expect, it } from 'vitest';
import { createSecretSourceHostFixture } from '@/plugins/testkit/secretSources';
import { registerCapabilitiesHandlers } from './capabilities';
import { createEncryptedRpcTestClient } from './encryptedRpc.testkit';

describe('private native vault transport', () => {
  it('carries only the typed verification result through the existing Account-mode and Machine browse boundary', async () => {
    const subjects: unknown[] = [];
    const source = await createSecretSourceHostFixture({ runtime: {
      async acquire() { throw new Error('Verification must not acquire values'); },
      async verify(input) { subjects.push(input); return { ok: false, code: 'rate_limited', repair: 'retry' }; },
    } });
    try {
      const { call } = createEncryptedRpcTestClient({ scopePrefix: 'machine-vault',
        registerHandlers: manager => registerCapabilitiesHandlers(manager, { secretSources: source.host }) });
      const request = { contribution: source.contribution, account: 'account', reference: 'op://vault/private-item/private-field' };
      expect(await call(RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE, { operation: 'verify', source: request,
        accountEncryptionMode: 'plain' })).toEqual({ ok: false, code: 'access_denied' });
      expect(subjects).toEqual([]);
      expect(await call(RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE, { operation: 'verify', source: request,
        accountEncryptionMode: 'e2ee' })).toEqual({ ok: false, code: 'rate_limited', repair: 'retry' });
      expect(subjects).toEqual([{ account: request.account, reference: request.reference }]);
    } finally { await source.dispose(); }
  });

  it('lists destination vaults through the existing Machine list operation', async () => {
    const source = await createSecretSourceHostFixture({ runtime: {
      async acquire() { throw new Error('Listing must not acquire values'); },
      async list(input) {
        if (!('vaultsOnly' in input)) throw new Error('Destination intent must reach the plugin');
        return { ok: true, fields: [], vaults: [{ id: 'destination', name: 'Empty vault' }] };
      },
    } });
    try {
      const { call } = createEncryptedRpcTestClient({ scopePrefix: 'machine-vault',
        registerHandlers: manager => registerCapabilitiesHandlers(manager, { secretSources: source.host }) });
      expect(await call(RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE, { operation: 'list',
        source: { contribution: source.contribution, account: 'work', vaultsOnly: true },
        accountEncryptionMode: 'e2ee' })).toEqual({ ok: true, fields: [], vaults: [{ id: 'destination', name: 'Empty vault' }] });
    } finally { await source.dispose(); }
  });

  it('writes through the live source and returns only its reference, with Account mode admitted before native I/O', async () => {
    let written: string | null = null;
    const source = await createSecretSourceHostFixture({ runtime: {
      async acquire() { return { ok: true, value: written ?? '' }; },
      async store(input) { written = input.value; return { ok: true, account: input.account, reference: 'op://vault/item/secret' }; },
    } });
    try {
      const { call } = createEncryptedRpcTestClient({ scopePrefix: 'machine-vault',
        registerHandlers: manager => registerCapabilitiesHandlers(manager, { secretSources: source.host }) });
      const target = { contribution: source.contribution, account: 'account', vaultId: 'vault' };
      const mismatch = await call('daemon.secrets.source.invoke.v1', { operation: 'store', target, title: 'Token',
        value: 'private-fixture', accountEncryptionMode: 'plain' });
      expect(mismatch).toMatchObject({ ok: false, code: 'access_denied' });
      expect(written).toBeNull();
      const result = await call('daemon.secrets.source.invoke.v1', { operation: 'store', target, title: 'Token',
        value: 'private-fixture', accountEncryptionMode: 'e2ee' });
      expect(result).toEqual({ ok: true, account: 'account', reference: 'op://vault/item/secret' });
      expect(written).toBe('private-fixture');
      expect(JSON.stringify(result)).not.toContain('private-fixture');
    } finally { await source.dispose(); }
  });
});

// Exercise the native handler through the real daemon admission owner. Only the
// Home's grant verification is a boundary fixture; internal policy stays real.
it('admits the vault custodian and refuses an ungranted Account or Session Agent before native I/O', async () => {
  const stored: string[] = [];
  let verified = 0;
  const source = await createSecretSourceHostFixture({ runtime: {
    async acquire() { return { ok: true, value: '' }; },
    async store(input) { stored.push(input.value); return { ok: true, account: input.account, reference: 'op://vault/item/secret' }; },
    async verify() { verified += 1; return { ok: true, scope: 'vault' }; },
  } });
  try {
    const manager = new RpcHandlerManager({ scopePrefix: 'machine-vault', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId: 'machine-vault',
        resolveCustodianAccountId: async () => 'owner', resolveInstallationId: () => 'installation',
        verifyMachineAdmission: async ({ context }) => context.actorAccountId !== 'ungranted',
      }),
    });
    registerCapabilitiesHandlers(manager, { secretSources: source.host });
    const request = { method: 'machine-vault:' + RPC_METHODS.DAEMON_SECRET_SOURCE_INVOKE,
      params: { operation: 'store', target: { contribution: source.contribution, account: 'account', vaultId: 'vault' },
        title: 'Token', value: 'private-fixture', accountEncryptionMode: 'plain' },
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine-vault',
        installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const },
      callerAuthority: 'present_user' as const };
    expect(await manager.handleRequest({ ...request,
      machineAdmission: { ...request.machineAdmission, actorAccountId: 'ungranted' } })).toMatchObject({
      errorCode: 'confidential_continuation_failed', effectAttempted: false,
    });
    expect(await manager.handleRequest({ ...request, callerAuthority: 'account_automation', sessionActionOrigin: {
      v: 1, caller: { kind: 'session', sessionId: 'agent', starterDepth: 0, turnDepth: 0 },
      callerPermissionMode: 'default', sourceTurnId: 'turn', requestId: 'agent-request',
    } })).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
    expect(await manager.handleRequest({ ...request,
      params: { operation: 'verify', source: { contribution: source.contribution, account: 'account', vaultId: 'vault' },
        accountEncryptionMode: 'plain' }, machineAdmission: { ...request.machineAdmission, actorAccountId: 'separate-requester' },
    })).toEqual({ ok: false, code: 'access_denied' });
    expect(verified).toBe(0);
    // Neither may a store or a listing sign in as the computer's Account for somebody else.
    expect(await manager.handleRequest({ ...request,
      machineAdmission: { ...request.machineAdmission, actorAccountId: 'separate-requester' },
    })).toEqual({ ok: false, code: 'source_unavailable', repair: 'configure' });
    expect(await manager.handleRequest({ ...request,
      params: { operation: 'list', source: { contribution: source.contribution, account: 'account' }, accountEncryptionMode: 'plain' },
      machineAdmission: { ...request.machineAdmission, actorAccountId: 'separate-requester' },
    })).toEqual({ ok: false, code: 'source_unavailable', repair: 'configure' });
    expect(stored).toEqual([]);
    expect(await manager.handleRequest(request)).toEqual({ ok: true, account: 'account', reference: 'op://vault/item/secret' });
    expect(stored).toEqual(['private-fixture']);
  } finally { await source.dispose(); }
});
