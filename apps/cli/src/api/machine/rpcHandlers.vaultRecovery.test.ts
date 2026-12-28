import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { proveMachineRpcAccountRequestV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';

import { RpcHandlerManager } from '../rpc/RpcHandlerManager';
import type { RpcHandler, RpcHandlerContext } from '../rpc/types';
import { registerMachineVaultRecoveryRpcHandler } from './rpcHandlers.vaultRecovery';

const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
const METHOD = RPC_METHODS.DAEMON_DEPLOYMENT_VAULT_RECOVERY;
const machineId = 'backup-machine';
const installedCredentials = { token: 'test-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
const encrypted = { contentMode: 'e2ee' as const };
function prove(intent: string, destination = machineId) {
    return proveMachineRpcAccountRequestV1({ machineId: destination, method: METHOD }, { intent }, resolveAccountProofKeys(installedCredentials));
}
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function createFixture(verifyRepository: () => Promise<'verified' | 'incorrect' | 'empty'> = async () => 'verified') {
    const root = await mkdtemp(join(tmpdir(), 'happier-vault-phrase-'));
    roots.push(root);
    const custody = createVaultRepositoryPasswordCustody({ homeDir: root, keyFile: join(root, 'device-local-key.json') });
    let handler: RpcHandler | undefined;
    registerMachineVaultRecoveryRpcHandler({ getCustody: () => custody, verifyRepository, installedCredentials, machineId,
        rpcHandlerManager: { registerHandler: (_method: string, registered: RpcHandler) => { handler = registered; } } });
    const context = { signal: new AbortController().signal, machineAdmission: { actorAccountId: accountId,
        custodianAccountId: accountId, machineId, installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
    } satisfies RpcHandlerContext;
    return { custody, context, call: (request: string | ReturnType<typeof prove>, extra: Partial<RpcHandlerContext>) =>
        handler!(typeof request === 'string' ? { intent: request } : request, { ...context, ...extra }) };
}

it('shows the phrase only on a confidential path, and marks it saved only when the person says so', async () => {
    const { custody, call } = await createFixture();
    const loopback = { contentMode: 'plain' as const, verifiedLocalPeer: true as const };
    const plain = { contentMode: 'plain' as const };

    // Before the first backup there is no key; asking must not make one that a Vault with older backups could not open.
    expect(await call('status', plain)).toEqual({ kind: 'status', phrase: 'none', showable: false });
    expect(await call('show', loopback)).toEqual({ kind: 'refused', reason: 'phrase_unavailable' });
    expect(await call('saved', loopback)).toEqual({ kind: 'refused', reason: 'phrase_unavailable' });
    expect(await custody.readRecoveryState(accountId)).toBe('none');

    await custody.readOrCreate(accountId);
    const phrase = `happier-vault-v1:${await custody.read(accountId)}`;
    expect(await call('status', plain)).toEqual({ kind: 'status', phrase: 'notSaved', showable: false });
    for (const intent of ['show', 'saved']) {
        expect(await call(intent, plain)).toEqual({ kind: 'refused', reason: 'confidential_path_unavailable' });
    }
    expect(await call('show', loopback)).toEqual({ kind: 'phrase', phrase });
    expect(await call('status', loopback)).toEqual({ kind: 'status', phrase: 'notSaved', showable: true });
    expect(await call('saved', loopback)).toEqual({ kind: 'status', phrase: 'saved', showable: true });
    expect(await custody.readRecoveryState(accountId)).toBe('saved');
});

it('requires this Machine’s Account proof to show or mark a phrase saved over encrypted RPC', async () => {
    const { custody, context, call } = await createFixture();
    await custody.readOrCreate(accountId);
    const path = { ...encrypted, machineAdmission: { ...context.machineAdmission, encryptionMode: 'e2ee' as const } };

    expect(await call('status', path)).toEqual({ kind: 'status', phrase: 'notSaved', showable: true });
    for (const intent of ['show', 'saved']) {
        for (const request of [intent, prove(intent, 'other-machine')]) {
            const result = await call(request, path);
            expect(result.kind).toBe('refused');
            expect(result.reason).toBe('confidential_path_unavailable');
        }
    }
    expect(await custody.readRecoveryState(accountId)).toBe('notSaved');
    expect(await call(prove('show'), path)).toEqual({ kind: 'phrase', phrase: `happier-vault-v1:${await custody.read(accountId)}` });
    expect(await call(prove('saved'), path)).toEqual({ kind: 'status', phrase: 'saved', showable: true });
    expect(await custody.readRecoveryState(accountId)).toBe('saved');
});

it.each(['incorrect', 'empty'] as const)('never shows a phrase that opens no backup (%s)', async repository => {
    const { custody, call } = await createFixture(async () => repository);
    // The first backup failed after it made this key; another Machine may have made the Account's first real one.
    await custody.readOrCreate(accountId);
    expect(await call(prove('show'), encrypted)).toEqual({ kind: 'refused', reason: 'phrase_unavailable' });
    expect(await custody.readRecoveryState(accountId)).toBe('notSaved');
});

it('refuses another person on a shared Machine, whatever they ask', async () => {
    const { custody, context, call } = await createFixture();
    await custody.readOrCreate(accountId);
    const otherPerson = { contentMode: 'e2ee' as const, machineAdmission: { ...context.machineAdmission, actorAccountId: 'other-person' } };
    for (const intent of ['status', 'show', 'saved']) {
        expect(await call(intent, otherPerson)).toEqual({ kind: 'refused', reason: 'access_removed' });
        expect(await call(intent, { contentMode: 'e2ee', machineAdmission: undefined })).toEqual({ kind: 'refused', reason: 'access_removed' });
    }
    expect(await custody.readRecoveryState(accountId)).toBe('notSaved');
});

it('keeps the phrase out of the daemon log, receipts and errors', async () => {
    const { custody, context } = await createFixture();
    await custody.readOrCreate(accountId);
    const phrase = `happier-vault-v1:${await custody.read(accountId)}`;
    const logs: unknown[] = [];
    let receipts = 0;
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain',
        logger: (message, data) => logs.push({ message, data }), projectTransportAcknowledgement: () => { receipts += 1; return null; } });
    let fail = false;
    const shown: unknown[] = [];
    registerMachineVaultRecoveryRpcHandler({
        installedCredentials, machineId,
        getCustody: () => fail ? { ...custody, exportRecovery: async () => { throw new Error(`cannot open ${phrase}`); } } : custody,
        verifyRepository: async () => 'verified',
        rpcHandlerManager: { registerHandler: (method: string, handler: RpcHandler) => rpc.registerHandler(method, async (raw: unknown) => {
            const result = await handler(raw, { ...context, contentMode: 'e2ee' });
            shown.push(result);
            return result;
        }) },
    });
    await rpc.handleRequest({ method: `machine:${METHOD}`, params: prove('show'), transportResponseEnvelopeVersion: 1 });
    expect(shown).toEqual([{ kind: 'phrase', phrase }]);
    fail = true;
    const failed = await rpc.handleRequest({ method: `machine:${METHOD}`, params: prove('show') });
    expect(JSON.stringify({ failed, logs })).not.toContain(phrase);
    expect(receipts).toBe(0);
});
