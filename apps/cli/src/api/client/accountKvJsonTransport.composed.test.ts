import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { expect, it } from 'vitest';
import axios from 'axios';
import { createActionExecutor } from '@happier-dev/protocol';
import { createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { legacyAccountKvVectors } from '../../../../../packages/protocol/src/crypto/fixtures/accountKvLegacyV0';
import { createAccountKvHttpFixture } from '../../../../ui/sources/dev/testkit/fixtures/accountKvHttpFixture';
import { Encryption } from '../../../../ui/sources/sync/encryption/encryption';
import { createAccountKvJsonTransport } from '../../../../ui/sources/sync/ops/account/accountKvJsonTransport';
import { encodeBase64, encrypt } from '@/api/encryption';
import type { ClientToServerEvents, ServerToClientEvents } from '@/api/types';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES } from '@happier-dev/protocol/rpcErrors';
import { USAGE_SOURCE_ACTION_INPUT_SCHEMAS, USAGE_SOURCE_GET_ACTION_ID, buildUsageSourceDismissalsKvKey } from '@happier-dev/protocol/usage/usageSources';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { handleActionsCommand } from '@/cli/commands/actions';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { runWithAccountEncryptionCurrentnessAttempt } from './accountEncryptionCurrentnessAttempt';
import { acquireRequesterAccountEncryptionCurrentness } from './accountEncryptionCurrentnessObservation';
import { createCliAccountKvJsonTransport } from './accountKvJsonTransport';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

async function accountKvAuthorityFixture() {
    const channel = await createRequesterCurrentnessSocketHarness();
    const secret = new Uint8Array(32).fill(7);
    const accountId = 'kv-authority-account';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint);
    let currentness: AccountEncryptionCurrentnessResponse = { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current',
        contentKeyFingerprint: fingerprint, updatedAt: 1 };
    let currentnessReads = 0;
    let holdRead = false;
    const rowRequested = deferred();
    const releaseRow = deferred();
    const storage = createAccountKvHttpFixture();
    const server = createServer(async (request, response) => {
        try {
            if (request.url === '/v1/account/encryption/currentness') {
                currentnessReads++;
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify(currentness));
            } else {
                if (holdRead && request.method === 'GET') { rowRequested.resolve(); await releaseRow.promise; }
                if (!await storage.handle(request, response)) { response.statusCode = 404; response.end(); }
            }
        } catch { response.statusCode = 500; response.end(); }
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const holder = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: base });
    const transport = (key: string) => createCliAccountKvJsonTransport({ credentials: { token, encryption: { type: 'legacy', secret } },
        key, serverBaseUrl: base, resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) });
    return {
        base, accountId, token, holder, setCurrentness: (next: AccountEncryptionCurrentnessResponse) => { currentness = next; },
        storage, transport, rowRequested, releaseRow,
        warm: () => holder.read(),
        currentnessReads: () => currentnessReads,
        holdRead: () => { holdRead = true; },
        seed: async (key: string, value: string) => { await axios.post(`${base}/v1/kv`, { mutations: [{ key, value, version: -1 }] }); },
        async close() {
            releaseRow.resolve();
            await holder.dispose();
            await channel.close();
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        },
    };
}

it('uses the warm admitted identity for pure Account KV reads without recurring currentness HTTP', async () => {
    const fixture = await accountKvAuthorityFixture();
    try {
        const key = 'todo.current-cipher';
        const value = { title: 'Current ciphertext' };
        const machineKey = deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(7));
        await fixture.seed(key, encodeBase64(encrypt(machineKey, 'dataKey', value)));
        await fixture.warm();
        await expect(fixture.transport(key).read()).resolves.toEqual({ value, version: 0 });
        await expect(fixture.transport(key).read()).resolves.toEqual({ value, version: 0 });
        expect(fixture.currentnessReads()).toBe(1);
        expect(fixture.storage.readRequests().filter(request => request.method === 'POST')).toHaveLength(1);
    } finally { await fixture.close(); }
});

// p03redesign.F3 flow shape: `client mode reads per write = 0`, `observation reads = 1 per Account+Home connection`.
// The refusals this relies on after a mode or key change run against a real Home in the server's
// accountKvHeldIdentity.sqlite.composed.integration.spec.ts, which also covers Plain Accounts asking again.
it('p03redesign.F3: N Account KV writes on a held observation cost 0 mode reads beyond the one connect read', async () => {
    const fixture = await accountKvAuthorityFixture();
    const writes = 3;
    try {
        await fixture.warm();
        for (let index = 0; index < writes; index += 1) {
            await expect(fixture.transport(`todo.f3-${index}`).compareAndSet({ title: `F3 write ${index}` }, -1))
                .resolves.toEqual({ success: true, version: 0 });
        }
        const modeReadsPerWrite = (fixture.currentnessReads() - 1) / writes;
        console.info(`[p03redesign.F3] currentness reads=${fixture.currentnessReads()} for 1 connect + ${writes} writes`);
        expect({ observationReads: Math.min(fixture.currentnessReads(), 1), modeReadsPerWrite },
            `F3 current: ${fixture.currentnessReads()} currentness reads for 1 connect + ${writes} writes`)
            .toEqual({ observationReads: 1, modeReadsPerWrite: 0 });
    } finally { await fixture.close(); }
});

it('asks the Home before readable content leaves when the held encrypted identity gives way to an older Plain answer', async () => {
    const fixture = await accountKvAuthorityFixture();
    const { base, accountId, token } = fixture;
    try {
        await fixture.holder.dispose();
        await runWithAccountEncryptionCurrentnessAttempt(async () => {
            let whileAuthorizing: (() => Promise<void>) | undefined;
            // This computer has no Account keys, so only the Home's answer stops readable content.
            const transport = createCliAccountKvJsonTransport({ credentials: { token, encryption: null }, key: 'todo.readable', serverBaseUrl: base,
                resolveAuthorizationHeaders: async () => { await whileAuthorizing?.(); return { Authorization: `Bearer ${token}` }; } });
            fixture.setCurrentness({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
            await expect(transport.read()).resolves.toEqual({ value: null, version: -1 });

            fixture.setCurrentness({ mode: 'e2ee', version: 2, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content', updatedAt: 2 });
            const held = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: base });
            await expect(held.read()).resolves.toMatchObject({ mode: 'e2ee' });
            // The socket goes away between choosing the held identity and using it.
            whileAuthorizing = () => held.dispose();
            await expect(transport.compareAndSet({ title: 'Readable' }, -1)).rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
            expect(fixture.storage.readRequests().filter(request => request.method === 'POST')).toEqual([]);
        });
    } finally { await fixture.close(); }
});

it.each(['cli', 'agent'] as const)('persists a %s Usage Sources dismissal through the credentialed dispatcher without an App', async surface => {
    const serverId = 'usage-sources-home';
    const machineId = 'usage-sources-machine';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'usage-sources-account', session: 'stored-session', tokenEpoch: 7,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' } as const;
    const input = { serverId, machineId, sourceId: 'source' };
    const source = { ...input, agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
        root: { kind: 'default', path: '/fixture' }, consent: 'disabled', status: 'found',
        coverage: 'unknown', pendingCount: 0, asOfMs: null } as const;
    const storage = createAccountKvHttpFixture();
    const server = createServer(async (request, response) => {
        if (request.url === `/v1/machines/${machineId}`) {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ machine: { id: machineId, storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } }));
        } else if (request.url === '/v1/account/encryption/currentness') {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({ mode: 'plain' })));
        } else if (request.url === '/v1/account/encryption') {
            response.setHeader('Content-Type', 'application/json');
            response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        } else if (!await storage.handle(request, response)) {
            response.statusCode = 404;
            response.end();
        }
    });
    // Sources reads use the authenticated Home RPC ingress, including on an owned Machine.
    const sockets = new Server<ClientToServerEvents, ServerToClientEvents>(server, { path: '/v1/updates' });
    sockets.on('connection', socket => {
        socket.on(SOCKET_RPC_EVENTS.CALL, (request, acknowledge) => {
            const target = USAGE_SOURCE_ACTION_INPUT_SCHEMAS[USAGE_SOURCE_GET_ACTION_ID].safeParse(request.params);
            if (request.method !== `${machineId}:${USAGE_SOURCE_GET_ACTION_ID}` || !target.success
                || target.data.serverId !== serverId || target.data.machineId !== machineId) {
                acknowledge({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE });
                return;
            }
            const sources = [source];
            acknowledge({ ok: true, result: { sources: sources.filter(row =>
                target.data.sourceId === undefined || row.sourceId === target.data.sourceId) } });
        });
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
        const actionsSettings = setScopedActionApprovalPreference({ actionId: 'usage.sources.dismiss',
            scope: { kind: 'machine', machineId }, surface, mode: 'waived', settings: ActionsSettingsV1Schema.parse({ v: 1, actions: {} }) });
        const options = {
            credentials, serverId, serverApiUrl: base,
            actionsSettingsProvider: { getActionsSettings: () => actionsSettings },
            pluginActionExecutionOwner: 'current_process' as const,
        };
        const execute = () => createCliActionExecutorFromCredentials(options);
        const context = { surface, serverId,
            authority: surface === 'cli' ? 'present_user' : 'account_automation', bypassApprovals: true } as const;
        if (surface === 'cli') {
            const output = captureConsoleJsonOutput();
            const previousExitCode = process.exitCode;
            try {
                await handleActionsCommand(['invoke', 'usage.sources.dismiss', '--server-id', serverId,
                    '--input-json', JSON.stringify(input), '--yes', '--json'], {
                    getServerProfileFn: async () => ({ id: serverId, name: 'Fixture Home', serverUrl: base, webappUrl: base,
                        createdAt: 1, updatedAt: 1, lastUsedAt: 1 }),
                    readCredentialsForServerIdFn: async () => credentials,
                    createExecutorFn: params => createCliActionExecutorFromCredentials({ ...options, ...params }),
                });
                const printed = output.json();
                expect(printed, JSON.stringify(printed)).toMatchObject({ ok: true, data: { status: 'dismissed' } });
            } finally { output.restore(); process.exitCode = previousExitCode; }
        } else {
            expect(await execute().execute('usage.sources.dismiss', input, context))
                .toMatchObject({ ok: true, result: { status: 'dismissed' } });
        }
        if (surface === 'agent') {
            const inventory = await execute().execute('usage.sources.get', { serverId, machineId }, context);
            expect(inventory).toMatchObject({ ok: true, result: { sources: [],
                summary: { sourceCount: 0, dismissedSourceIds: [source.sourceId] } } });
            expect(JSON.stringify(inventory)).not.toContain(source.root.path);
        }
        const port = createAccountKvJsonTransport({ encryption: null, key: buildUsageSourceDismissalsKvKey(machineId), credentials: { token },
            request: (path, init) => fetch(`${base}${path}`, init), shouldContinue: () => true });
        await expect(port.read()).resolves.toMatchObject({ value: { v: 1, sourceIds: [input.sourceId] } });
    } finally {
        await new Promise<void>(resolve => sockets.close(() => resolve()));
    }
});

it('UI and recovery-bearing CLI open predecessor rows without changing the HTTP store', async () => {
    const secret = new Uint8Array(32).fill(7);
    const scope = { serverId: 'fx51-home', accountId: 'fx51-account' };
    const token = `header.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.signature`;
    const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint);
    const storage = createAccountKvHttpFixture();
    const server = createServer(async (request, response) => {
        try {
            if (request.url === '/v1/account/encryption/currentness') {
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify({ mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current', contentKeyFingerprint: fingerprint, updatedAt: 1 }));
            } else if (!await storage.handle(request, response)) {
                response.statusCode = 404;
                response.setHeader('Content-Type', 'application/json');
                response.end(JSON.stringify({ statusCode: 404, error: 'Not Found', message: `Route ${request.method}:${request.url} not found` }));
            }
        } catch { response.statusCode = 500; response.end(); }
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
        await axios.post(`${base}/v1/kv`, { mutations: legacyAccountKvVectors.map(row => ({ key: row.key, value: row.encoded, version: -1 })) });
        const encryption = await Encryption.create(secret);
        for (const row of legacyAccountKvVectors) {
            const ui = createAccountKvJsonTransport({ key: row.key, credentials: { token, secret: encodeBase64(secret, 'base64url') },
                encryption, request: (path, init) => fetch(`${base}${path}`, init), shouldContinue: () => true });
            await expect(ui.read()).resolves.toEqual({ value: row.value, version: 0 });
            await expect(ui.read()).resolves.toEqual({ value: row.value, version: 0 });
        }
        const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: { type: 'legacy', secret } },
            sessionId: 'cli-global', mode: 'e2ee', ctx: { encryptionKey: secret, encryptionVariant: 'legacy' },
            serverId: scope.serverId, serverHttpBaseUrl: base }));
        expect(await executor.execute('tasks.internal.list', {}, { surface: 'agent', authority: 'account_automation', bypassApprovals: true }))
            .toMatchObject({ ok: true, result: { status: 'ok', scope, undoneOrder: ['fx51-legacy'], todos: [{ id: 'fx51-legacy',
                title: legacyAccountKvVectors[0].value.title, linkedSessions: legacyAccountKvVectors[0].value.linkedSessions }] } });
        for (const row of legacyAccountKvVectors) expect(storage.read(row.key)).toMatchObject({ value: row.encoded, version: 0 });
        expect(storage.readRequests().filter(request => request.method === 'POST' && request.path === '/v1/kv')).toHaveLength(1);
    } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
});
