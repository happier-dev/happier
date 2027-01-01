import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { describe, expect, it, vi } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Encryption } from '@/sync/encryption/encryption';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import * as scopedSocket from '@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { serveAccountHomes, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { executeMachineAccessHttpAction } from './machineAccessApi';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

describe('Machine access through the real Action front door', () => {
    it('reports a Home that is not answering yet as a read failure of the transport kind, not as an unknown failure', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-connecting.test', accountId: 'alice' }],
            route: () => undefined });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const before = storage.getState().endpointStatus;
        try {
            // The connection supervisor has concluded the Home is not answering: no transport can be acquired for it.
            storage.setState({ endpointStatus: 'offline' });
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            await expect(executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grants.list',
                input: { serverId: scope.serverId, machineId: 'machine' } })).rejects.toMatchObject({ code: 'machine_access_request_failed' });
        } finally { storage.setState({ endpointStatus: before }); await home.dispose(); }
    });
    it('accepts a bound local profile target at the captured Home while rejecting another Home', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-alias.test', accountId: 'alice',
            serverIdentityId: 'srv_machine_alias' }],
            route: request => {
                if (request.path === '/v1/machines/machine') {
                    return Response.json({ machine: createPlainMachineRowFixture({ id: 'machine', accountId: 'alice' }) });
                }
                return request.path.endsWith('/access') ? Response.json({ kind: 'saved',
                    grant: { machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'view' },
                    readiness: 'ready', canPrepareKeys: false }) : undefined;
            } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            const input = { serverId: home.homes.machine!.profileId, machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'view' };
            expect(await executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input }))
                .toMatchObject({ kind: 'saved' });
            await expect(executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input: { ...input, serverId: 'srv_foreign_home' } }))
                .rejects.toMatchObject({ code: 'machine_access_stale_scope' });
            expect(home.requests.filter(request => request.path.endsWith('/access'))).toHaveLength(1);
        } finally { await home.dispose(); }
    });
    it('surfaces incomplete publication after a committed grant when Machine detail is unavailable', async () => {
        const accountId = 'alice';
        const machineId = 'machine';
        let detailAvailable = false;
        let includeNewProjection = false;
        let granted: string | null = null;
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-share-publication.test', accountId }],
            route: request => {
                if (request.path === '/v1/machines/machine') {
                    if (!detailAvailable) return Response.json({ error: 'unavailable' }, { status: 503 });
                    return Response.json({ machine: createPlainMachineRowFixture({ id: machineId, accountId }) });
                }
                if (request.path === '/v1/machines/machine/access' && request.method === 'PUT') {
                    granted = 'view';
                    return Response.json({ kind: 'saved', grant: { machineId,
                        principal: { kind: 'account', accountId: 'bob' }, level: granted,
                        ...(includeNewProjection ? { futureDisplayField: true } : {}) }, readiness: 'ready', canPrepareKeys: false });
                }
                return undefined;
            },
        });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            const input = { serverId: scope.serverId, machineId, principal: { kind: 'account', accountId: 'bob' }, level: 'view' };
            const setGrant = () => executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input });
            await expect(setGrant()).rejects.toMatchObject({ code: 'machine_owner_share_write_incomplete' });
            expect(granted).toBe('view');
            detailAvailable = true;
            const expected = { kind: 'saved', grant: { machineId, principal: { kind: 'account', accountId: 'bob' }, level: 'view' },
                readiness: 'ready', canPrepareKeys: false };
            await expect(setGrant()).resolves.toEqual(expected);
            includeNewProjection = true;
            await expect(setGrant()).resolves.toEqual(expected);
        } finally { await home.dispose(); }
    });
    it('finishes a removal that also ended the remover\'s own access', async () => {
        const accountId = 'alice';
        const machineId = 'machine';
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-own-team-removal.test', accountId }],
            route: request => {
                if (request.path === `/v1/machines/${machineId}`) return Response.json({ error: 'Machine not found' }, { status: 404 });
                if (request.path === `/v1/machines/${machineId}/access` && request.method === 'DELETE') {
                    return Response.json({ kind: 'removed', effectiveAccess: 'none' });
                }
                return undefined;
            },
        });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            await expect(executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.remove',
                input: { serverId: scope.serverId, machineId, principal: { kind: 'team', teamId: 'team-1' } } }))
                .resolves.toEqual({ kind: 'removed', effectiveAccess: 'none' });
        } finally { await home.dispose(); }
    });
    it('preserves the Home present-user refusal in the grant Action result', async () => {
        const home = await serveActionHomes({
            homes: [{ key: 'machine', serverUrl: 'https://machine-refusal.test', accountId: 'alice', settings: {
                actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'machines.access.grant.set': ['ui'] } },
            } }],
            route: request => {
                if (request.path !== '/v1/machines/machine/access') return undefined;
                if (request.method === 'PUT') return Response.json({ error: 'present_user_required' }, { status: 403 });
                return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
                    machineId: 'machine', custodian: { accountId: 'alice', displayName: 'Alice' },
                    access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                    // An existing Admin grant makes this a permission reduction, so no UI confirmation is needed.
                    canManage: true, grants: [{ machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'admin',
                        display: { name: 'Bob' }, readiness: 'ready', audience: [{ accountId: 'bob', displayName: 'Bob',
                            readiness: 'ready', reason: null, canPrepareKeys: false }], removal: { losesAccessAccountIds: ['bob'] } }],
                    ownDirectGrant: false, ownAccessSources: [],
                }));
            },
        });
        try {
            const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
            const serverId = home.homes.machine!.id;
            const result = await execute('machines.access.grant.set', {
                serverId, machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'view',
            }, { surface: 'ui', serverId, expectedAccountId: 'alice' });
            expect(result).toMatchObject({ ok: false, errorCode: 'present_user_required' });
            expect(home.requests.filter(request => request.method === 'PUT').map(request => request.path))
                .toEqual(['/v1/machines/machine/access']);
        } finally { await home.dispose(); }
    });
    it('does not classify an issued permission write as replayable when its captured view retires before acknowledgement', async () => {
        let current = true;
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://machine-retired.test', accountId: 'alice' }],
            route: request => {
                if (request.path !== '/v1/machines/machine/access') return undefined;
                current = false;
                return Response.json(request.method === 'PUT' ? { kind: 'saved', grant: { machineId: 'machine',
                    principal: { kind: 'account', accountId: 'bob' }, level: 'view' }, readiness: 'ready', canPrepareKeys: false } : {
                    machineId: 'machine', custodian: { accountId: 'alice', displayName: 'Alice' },
                    access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                    canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
                });
            } });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId: 'alice' };
            const target = { serverId: scope.serverId, machineId: 'machine' };
            await expect(executeMachineAccessHttpAction({ scope, isCurrent: () => current,
                actionId: 'machines.access.grant.set', input: { ...target, principal: { kind: 'account', accountId: 'bob' }, level: 'view' },
            })).rejects.toMatchObject({ code: 'outcome_unknown' });
            current = true;
            await expect(executeMachineAccessHttpAction({ scope, isCurrent: () => current,
                actionId: 'machines.access.grants.list', input: target,
            })).rejects.toMatchObject({ code: 'machine_access_stale_scope' });
            expect(home.requests.filter(request => request.path.endsWith('/access')).map(request => request.method)).toEqual(['PUT', 'GET']);
        } finally { await home.dispose(); }
    });
    it('stores the owner share when the App grants, changes, and removes it', async () => {
        const accountId = 'alice';
        const machineId = 'machine';
        const installationId = 'installation';
        const homeId = 'srv_machine_share';
        const secret = new Uint8Array(32).fill(17);
        const key = new Uint8Array(32).fill(19);
        const owner = await Encryption.create(secret);
        const dataEncryptionKey = encodeBase64(await owner.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }));
        const cipher = new AES256Encryption(key);
        let metadata = encodeBase64((await cipher.encrypt([{ host: 'host', platform: 'linux', happyCliVersion: '0.3',
            homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' }]))[0]!);
        let metadataVersion = 1;
        let metadataWriteAvailable = true;
        let leavePage: (() => void) | undefined;
        const principal = { kind: 'account', accountId: 'bob' } as const;
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://owner-share.test',
            accountId, accountMode: 'e2ee', serverIdentityId: homeId,
            credentials: { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret) },
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) }],
            route: request => {
                if (request.path === '/v1/machines/machine') leavePage?.();
                if (request.path === '/v1/machines/machine') return Response.json({ machine: { id: machineId, installationId,
                    metadata, metadataVersion, daemonState: null, daemonStateVersion: 0, dataEncryptionKey, storageMode: 'e2ee',
                    keyBasis: { dataEncryptionKey, metadataVersion, daemonStateVersion: 0 },
                    access: { custodian: { accountId, displayName: 'Alice' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
                } });
                if (request.path !== '/v1/machines/machine/access') return undefined;
                if (request.method === 'DELETE') return Response.json({ kind: 'removed', effectiveAccess: 'none' });
                const { level } = request.body as { level: string };
                return Response.json({ kind: 'saved', grant: { machineId, principal, level }, readiness: 'ready', canPrepareKeys: false });
            },
        });
        const emitWithAck = async (event: string, payload: unknown) => {
            expect(event).toBe('machine-update-metadata');
            expect(payload).toMatchObject({ machineId, expectedDataEncryptionKey: dataEncryptionKey, expectedVersion: metadataVersion });
            if (!metadataWriteAvailable) return { result: 'error' };
            metadata = (payload as { metadata: string }).metadata;
            return { result: 'success', version: ++metadataVersion, metadata };
        };
        const socket = vi.spyOn(scopedSocket, 'createEphemeralServerSocketClient').mockResolvedValue({
            connected: true, emit: vi.fn(), emitWithAck, disconnect: vi.fn(),
        } as unknown as Awaited<ReturnType<typeof scopedSocket.createEphemeralServerSocketClient>>);
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            const input = { serverId: scope.serverId, machineId, principal };
            const read = async () => {
                const [raw] = await cipher.decrypt([decodeBase64(metadata)]);
                return openMachineOwnerShareStatementV1(MachinePublishedMetadataV1Schema.parse(raw).ownerShareStatement,
                    { homeId, machineId, installationId, accountId }, deriveAccountContentRootV2(secret));
            };
            for (const [level, role] of [['admin', 'manage'], ['view', 'use']] as const) {
                expect(await executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input: { ...input, level } }))
                    .toMatchObject({ kind: 'saved' });
                expect((await read())?.[role]?.accountIds).toEqual(['bob']);
            }
            metadataWriteAvailable = false;
            await expect(executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input: { ...input, level: 'admin' } }))
                .rejects.toMatchObject({ code: 'machine_owner_share_write_incomplete' });
            expect((await read())?.use?.accountIds).toEqual(['bob']);
            metadataWriteAvailable = true;
            // The sharing page closes as soon as Home has saved the change.
            const page = new AbortController();
            leavePage = () => page.abort();
            await executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input: { ...input, level: 'admin' },
                signal: page.signal }).catch(() => undefined);
            expect(page.signal.aborted).toBe(true);
            expect((await read())?.manage?.accountIds).toEqual(['bob']);
            leavePage = undefined;
            // A page that is already gone starts nothing.
            const requested = home.requests.length;
            await expect(executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input: { ...input, level: 'view' },
                signal: page.signal })).rejects.toMatchObject({ code: 'cancelled' });
            expect(home.requests).toHaveLength(requested);
            expect(await executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.remove', input }))
                .toMatchObject({ kind: 'removed' });
            expect(await read()).toBeNull();
        } finally { socket.mockRestore(); await home.dispose(); }
    });

    it("asks the computer to record a change made by somebody who manages it but doesn't own it", async () => {
        const accountId = 'mona';
        const machineId = 'machine';
        const secret = new Uint8Array(32).fill(23);
        const key = new Uint8Array(32).fill(29);
        const manager = await Encryption.create(secret);
        const dataEncryptionKey = encodeBase64(await manager.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'machine' }));
        const cipher = new AES256Encryption(key);
        const metadata = encodeBase64((await cipher.encrypt([{ host: 'host', platform: 'linux', happyCliVersion: '0.3',
            homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' }]))[0]!);
        const principal = { kind: 'account', accountId: 'bob' } as const;
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://manager-share.test',
            accountId, accountMode: 'e2ee', serverIdentityId: 'srv_manager_share',
            credentials: { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret) },
            encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) }],
            route: request => {
                const machine = { id: machineId, installationId: 'installation',
                    metadata, metadataVersion: 1, daemonState: null, daemonStateVersion: 0, dataEncryptionKey, storageMode: 'e2ee',
                    keyBasis: { dataEncryptionKey, metadataVersion: 1, daemonStateVersion: 0 },
                    active: true, activeAt: Date.now(), revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
                    access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
                };
                if (request.path === '/v1/machines/machine') return Response.json({ machine });
                if (request.path === '/v1/machines/read-batch') return Response.json({ results: [{ machineId, status: 'found', machine }] });
                if (request.path !== '/v1/machines/machine/access') return undefined;
                if (request.method === 'DELETE') return Response.json({ kind: 'removed', effectiveAccess: 'none' });
                return Response.json({ kind: 'saved', grant: { machineId, principal, level: 'view' }, readiness: 'key_pending', canPrepareKeys: false });
            },
        });
        const content: SocketRpcContent = { mode: 'e2ee', cipher: {
            encryptRaw: async value => encodeBase64((await cipher.encrypt([value]))[0]!),
            decryptRaw: async value => (await cipher.decrypt([decodeBase64(value)]))[0],
        } };
        const asked: unknown[] = [];
        let online = true;
        const emitWithAck = async (event: string, payload: unknown) => {
            expect(event).toBe('rpc-call');
            const call = payload as { method: string; params: string };
            expect(call.method).toBe('machine:machines.ownerShare.change');
            if (!online) return { ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' };
            const request = await socketRpcCodec.decodeRequestParams(content, call.params, call.method);
            asked.push(request.params);
            return { ok: true, result: await socketRpcCodec.encodeResponse(content, { status: 'applied' }, request.callId) };
        };
        const socket = vi.spyOn(scopedSocket, 'createEphemeralServerSocketClient').mockResolvedValue({
            connected: true, emit: vi.fn(), on: vi.fn(), once: vi.fn(), off: vi.fn(), emitWithAck, disconnect: vi.fn(),
            timeout: () => ({ emitWithAck }),
        } as unknown as Awaited<ReturnType<typeof scopedSocket.createEphemeralServerSocketClient>>);
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            const input = { serverId: scope.serverId, machineId, principal };
            expect(await executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input: { ...input, level: 'view' } }))
                .toMatchObject({ kind: 'saved' });
            expect(await executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.remove', input })).toMatchObject({ kind: 'removed' });
            expect(asked).toEqual([{ machineId, principal, role: 'use' }, { machineId, principal }]);
            online = false;
            await expect(executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set', input: { ...input, level: 'view' } }))
                .rejects.toMatchObject({ code: 'machine_owner_share_write_incomplete' });
        } finally { socket.mockRestore(); await home.dispose(); }
    });

    it.each([
        ['a manager', 'alice'],
        ['the owner', 'mona'],
    ])("says a change by %s isn't finished when this sign-in has no keys", async (_who, custodianId) => {
        const accountId = 'mona';
        const machineId = 'machine';
        const principal = { kind: 'account', accountId: 'bob' } as const;
        const home = await serveAccountHomes({ homes: [{ key: 'machine', serverUrl: 'https://keyless-manager.test', accountId,
            serverIdentityId: 'srv_keyless_manager', credentials: { token: createAccountTokenForTests(accountId) } }],
            route: request => {
                if (request.path === '/v1/machines/machine') return Response.json({ machine: { id: machineId, installationId: 'installation',
                    metadata: 'sealed', metadataVersion: 1, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: null, storageMode: 'e2ee',
                    access: { custodian: { accountId: custodianId, displayName: 'Alice' }, role: 'manage', resourceMode: 'e2ee',
                        accessState: 'key_pending', reason: 'recipient_key_pending' },
                } });
                if (request.path !== '/v1/machines/machine/access') return undefined;
                return Response.json({ kind: 'saved', grant: { machineId, principal, level: 'view' }, readiness: 'key_pending', canPrepareKeys: false });
            },
        });
        try {
            const scope = { serverId: home.homes.machine!.id, accountId };
            await expect(executeMachineAccessHttpAction({ scope, actionId: 'machines.access.grant.set',
                input: { serverId: scope.serverId, machineId, principal, level: 'view' } }))
                .rejects.toMatchObject({ code: 'machine_owner_share_write_incomplete' });
            expect(home.requests.some(request => request.path === '/v1/machines/machine')).toBe(true);
        } finally { await home.dispose(); }
    });

    it('captures the qualified Home and Account for permission-only grants and leave, rejecting Edit before HTTP', async () => {
        const home = await serveActionHomes({ homes: [
            { key: 'machine', serverUrl: 'https://machine-access.test', accountId: 'alice', settings: {
                actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: {
                    'machines.access.grant.set': ['ui'], 'machines.access.leave': ['ui'],
                } },
            } },
            { key: 'focused', serverUrl: 'https://machine-focused.test', accountId: 'cara' },
        ], route: (request) => {
            if (request.home !== 'machine') return undefined;
            if (request.path === '/v1/machines/machine') {
                return Response.json({ machine: createPlainMachineRowFixture({ id: 'machine', accountId: 'alice' }) });
            }
            if (request.path !== '/v1/machines/machine/access') return undefined;
            // The Action owner reads committed access before classifying an Admin → View reduction.
            if (request.method === 'GET') return Response.json(MachineAccessGrantsListResponseV1Schema.parse({
                machineId: 'machine', custodian: { accountId: 'alice', displayName: 'Alice' },
                access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                canManage: true, grants: [{ machineId: 'machine', principal: { kind: 'account', accountId: 'bob' }, level: 'admin',
                    display: { name: 'Bob' }, readiness: 'ready', audience: [{ accountId: 'bob', displayName: 'Bob',
                        readiness: 'ready', reason: null, canPrepareKeys: false }], removal: { losesAccessAccountIds: ['bob'] } }],
                ownDirectGrant: false, ownAccessSources: [],
            }));
            if (request.method === 'PUT') return Response.json({ kind: 'saved', grant: { machineId: 'machine',
                principal: { kind: 'account', accountId: 'bob' }, level: 'view' }, readiness: 'ready', canPrepareKeys: false });
            if (request.method === 'DELETE') return Response.json({ kind: 'left', effectiveAccess: 'none' });
            return undefined;
        } });
        try {
            const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
            const target = { serverId: home.homes.machine!.id, machineId: 'machine' };
            const context = { surface: 'ui' as const, source: 'ui_button' as const,
                serverId: target.serverId, expectedAccountId: 'alice' };
            const input = { ...target, principal: { kind: 'account', accountId: 'bob' }, level: 'view' };
            expect(await execute('machines.access.grant.set', input, context)).toMatchObject({ ok: true, result: {
                kind: 'saved', grant: { machineId: 'machine', principal: input.principal, level: 'view' }, readiness: 'ready', canPrepareKeys: false,
            } });
            expect(await execute('machines.access.grant.set', { ...input, level: 'edit' }, context)).toMatchObject({ ok: false });
            expect(await execute('machines.access.leave', target, context)).toMatchObject({ ok: true, result: { kind: 'left' } });
            const requests = home.requests.filter(request => request.path.endsWith('/access'));
            expect(requests.map(request => ({ home: request.home, accountId: request.accountId, body: request.body }))).toEqual([
                { home: 'machine', accountId: 'alice', body: undefined },
                { home: 'machine', accountId: 'alice', body: { principal: input.principal, level: 'view' } },
                { home: 'machine', accountId: 'alice', body: {} },
            ]);
            expect(home.requests.filter(request => request.path.includes('data-key-envelopes'))).toEqual([]);
        } finally { await home.dispose(); }
    });
});
