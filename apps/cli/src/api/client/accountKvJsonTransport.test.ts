import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createCliAccountKvJsonCollectionTransport, createCliAccountKvJsonTransport, resolveCliAccountContentStorageContext } from './accountKvJsonTransport';
import { createCliTaskResourceClient, createCliTaskResourceOptions } from './taskResourceTransport';
import { createCliTasksActionDeps } from '@/session/actions/cliActionDeps/tasks';
import { createResourceDataKey, openResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { TaskRecipientKeyEnvelopeCommitInputV1Schema, TaskResourceMutateRequestV1Schema, TaskResourceV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { StoredJsonContentEnvelopeSchema } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountKvCipher } from '@happier-dev/protocol/crypto/accountKvCipher';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1,
    createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { legacyAccountKvVectors } from '../../../../../packages/protocol/src/crypto/fixtures/accountKvLegacyV0';
import { decryptResult, decodeBase64, encrypt, encodeBase64, getRandomBytes } from '@/api/encryption';
import { readStoredCredentialsForServerId, type StoredCredentials } from '@/persistence';
import { installOwnAccountSignIn } from '@/testkit/auth/ownAccountSignIn';
import tweetnacl from 'tweetnacl';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { machineOutcomeSummaryAddress, readMachineOutcomeSummaries, retainMachineOutcomeSummary } from '@happier-dev/protocol/machines/resources/machineOutcomeSummaryV1';
import { sealConnectedAccountCredentialForWrite } from '@/daemon/connectedServices/accountScopedCryptoMaterial';
import { openQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { createDeferred } from '@/testkit/async/deferred';

afterEach(() => vi.restoreAllMocks());
it.each(['admitted', 'refused'] as const)('starts the authorized KV GET while Account identity is pending (%s)', async identity => {
    const releaseIdentity = createDeferred();
    const key = 'usage.sources.dismissals';
    const path = `/v1/kv/${key}`;
    const requested: string[] = [];
    const token = 'requester-token';
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        const { pathname } = new URL(url);
        requested.push(pathname);
        expect(config?.headers?.Authorization).toBe(`Bearer ${token}`);
        if (pathname.endsWith('/currentness')) {
            await releaseIdentity.promise;
            return identity === 'admitted' ? { status: 200, data: { mode: 'plain', version: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } } : { status: 401, data: {} };
        }
        return { status: 404, data: { error: 'not_found' } };
    });
    const transport = createCliAccountKvJsonTransport({ key, credentials: { token, encryption: null },
        serverBaseUrl: 'https://requester-kv-home.test', resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) });
    const reading = transport.read();
    const outcome = identity === 'admitted' ? expect(reading).resolves.toEqual({ value: null, version: -1 })
        : expect(reading).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
    let startedInParallel = false;
    try {
        await vi.waitFor(() => expect(requested).toContain(path));
        startedInParallel = true;
    } finally {
        releaseIdentity.resolve();
        await outcome;
    }
    expect(startedInParallel).toBe(true);
    expect(requested.sort()).toEqual(['/v1/account/encryption/currentness', path]);
});

it('writes, reads and lists keyless plain rows through protocol-admitted Account KV HTTP', async () => {
    const key = 'todo.plain-protocol';
    const value = { title: 'Plain Account Task', notes: 'private to this Account' };
    let stored: { key: string; value: string; version: number } | undefined;
    // The HTTP boundary requires the same declaration as Home before accepting current envelopes.
    const admitted = (headers: unknown) => typeof headers === 'object' && headers !== null
        && Number(Reflect.get(headers, ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER)) >= CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION;
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
        if (url.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (!admitted(config?.headers)) return { status: 426, data: { error: 'client-upgrade-required' } };
        const row = stored && { ...stored, futureRowField: true };
        return url.includes('?') ? { status: 200, data: { items: row ? [row] : [], futurePageField: true } }
            : row ? { status: 200, data: row } : { status: 404 };
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body, config) => {
        if (!admitted(config?.headers)) return { status: 426, data: { error: 'client-upgrade-required' } };
        const mutation = (body as { mutations: { key: string; value: string; version: number }[] }).mutations[0]!;
        stored = { key: mutation.key, value: mutation.value, version: mutation.version + 1 };
        return { status: 200, data: { success: true, zzNewField: true, results: [{
            key: stored.key, version: stored.version, zzNewField: true,
        }] } };
    });
    const transport = createCliAccountKvJsonCollectionTransport({ credentials: { token: 'plain-token', encryption: null },
        serverBaseUrl: 'https://plain-home.test', resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer plain-token' }) });
    await expect(transport.mutate([{ key, value, version: -1 }])).resolves.toEqual({ success: true, results: [{ key, version: 0 }] });
    expect(JSON.parse(Buffer.from(stored!.value, 'base64').toString())).toEqual({ t: 'plain', v: value });
    await expect(transport.read(key)).resolves.toEqual({ value, version: 0 });
    await expect(transport.list('todo.')).resolves.toEqual([{ key, value, version: 0 }]);
    post.mockResolvedValueOnce({ status: 409, data: { success: false, errors: [{
        key, value: null, version: 0, error: 'unknown-conflict',
    }] } });
    await expect(transport.mutate([{ key, value, version: -1 }])).rejects.toMatchObject({
        issues: [expect.objectContaining({ path: ['errors', 0, 'error'] })],
    });
});
it.each([
    { status: 401, body: {}, code: 'not_authenticated' },
    { status: 403, body: { error: 'project_requester_authority_unavailable' }, code: 'project_requester_authority_unavailable' },
])('preserves HTTP $status Account KV read refusals', async ({ status, body, code }) => {
    vi.spyOn(axios, 'get').mockImplementation(async url => url.endsWith('/currentness')
        ? { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } }
        : { status, data: body });
    const transport = createCliAccountKvJsonTransport({
        credentials: { token: 'plain-token', encryption: null }, key: 'usage.sources.dismissals',
        serverBaseUrl: 'https://kv-refusal-home.test', resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer plain-token' }),
    });
    await expect(transport.read()).rejects.toMatchObject({ response: { status }, code });
});

it('classifies a recognized network outage during the Account KV read', async () => {
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
    });
    const transport = createCliAccountKvJsonTransport({
        credentials: { token: 'plain-token', encryption: null }, key: 'usage.sources.dismissals',
        serverBaseUrl: 'https://kv-outage-home.test', resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer plain-token' }),
    });
    await expect(transport.read()).rejects.toMatchObject({ code: 'account_kv_unavailable' });
});

it.each(['fresh-authority', 'identity'] as const)('lets the keys saved on this computer decide a plain Home report for %s storage', async usage => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_API_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE']);
    try {
        await withTempDir('storage-requester-custody-', async home => {
            env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_API_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
            vi.resetModules();
            const persistence = await import('@/persistence');
            const { configuration } = await import('@/configuration');
            const { resolveCliAccountContentStorageContext: resolveStorage } = await import('./accountKvJsonTransport');
            const network = (await import('axios')).default;
            // HTTP is redirected; real persistence and Account mode admission remain in the path.
            vi.spyOn(network, 'get').mockResolvedValue({ status: 200, data: { mode: 'plain', version: 2,
                signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 2 } });
            const token = `e30.${Buffer.from(JSON.stringify({ sub: 'requester', usage })).toString('base64url')}.sig`;
            const active: StoredCredentials = { token, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(17) } };
            const plain: StoredCredentials = { token, encryption: null };
            await persistence.writeStoredCredentialsForServerId(configuration.activeServerId, active);
            await expect(resolveStorage({ credentials: plain, serverBaseUrl: 'https://requester-storage.test', usage }))
                .rejects.toMatchObject({ code: 'account_mode_downgrade_unverified', canTryAgain: false });
            await persistence.writeStoredCredentialsForServerId(configuration.activeServerId, plain);
            await expect(resolveStorage({ credentials: plain, serverBaseUrl: 'https://requester-storage.test', usage }))
                .resolves.toMatchObject({ mode: 'plain', material: null });
            await expect(resolveStorage({ credentials: active, serverBaseUrl: 'https://requester-storage.test', usage }))
                .rejects.toMatchObject({ code: 'account_mode_downgrade_unverified', canTryAgain: false });
        });
    } finally {
        env.restore();
        vi.resetModules();
    }
});
it('settles invalid Account material as the existing storage refusal without masking currentness transport errors', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { mode: 'e2ee', version: 1,
        signingKeyFingerprint: 'signing-current', contentKeyFingerprint: 'current', updatedAt: 1 } });
    const machineKey = new Uint8Array(32).fill(11);
    for (const encryption of [
        { type: 'legacy' as const, secret: new Uint8Array(31) },
        { type: 'dataKey' as const, machineKey, publicKey: new Uint8Array(32) },
    ]) {
        await expect(resolveCliAccountContentStorageContext({ credentials: { token: 'token', encryption },
            serverBaseUrl: 'https://material-home.test', authorizationHeaders: { 'x-admitted-root': 'fixture' } }))
            .rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
    }
    get.mockRejectedValue(Object.assign(new Error('connection reset'), { code: 'ECONNRESET' }));
    await expect(resolveCliAccountContentStorageContext({ credentials: { token: 'token', encryption: null },
        serverBaseUrl: 'https://material-home.test', authorizationHeaders: { 'x-admitted-root': 'fixture' } }))
        .rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
});
it('authorizes the exact encoded CAS body, not an empty-body signature', async () => {
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } });
    let authorizedBody: unknown;
    vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
        expect(authorizedBody).toEqual(body);
        return { status: 200, data: { success: true, results: [{ key: 'todo.task-a', version: 2 }] } };
    });
    const transport = createCliAccountKvJsonTransport({ credentials: { token: 'token', encryption: null }, key: 'todo.task-a',
        serverBaseUrl: 'https://task-home.test', resolveAuthorizationHeaders: request => {
            if (request.method === 'POST') authorizedBody = 'body' in request ? request.body : undefined;
            return { Authorization: 'Bearer token' };
        } });
    await expect(transport.compareAndSet({ task: 'accepted' }, 1)).resolves.toEqual({ success: true, version: 2 });
});

const secret = new Uint8Array(32).fill(7);
const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
const legacy = { token: 'token', encryption: { type: 'legacy', secret } } satisfies StoredCredentials;
const dataKey = { token: 'token', encryption: { type: 'dataKey', machineKey,
    publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } } satisfies StoredCredentials;
const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: legacy.encryption }).contentPublicKeyFingerprint);

// Axios is the network boundary; cipher selection, opening, and CAS handling are real.
function accountKvHttp(initial: readonly { key: string; encoded: string }[],
    writePolicy: Readonly<{ accountScopedWriteV2At?: number; rotatedContentKeyFingerprint?: string; signingKeyFingerprint?: string }> = {}) {
    const rows = new Map(initial.map(row => [row.key, { value: row.encoded, version: 6 }]));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/currentness')) return { status: 200, data: { mode: 'e2ee', version: 1,
            signingKeyFingerprint: 'signing-current', contentKeyFingerprint: fingerprint, updatedAt: 1, ...writePolicy } };
        const key = decodeURIComponent(new URL(url).pathname.slice('/v1/kv/'.length));
        const row = rows.get(key);
        return row ? { status: 200, data: { key, ...row } } : { status: 404 };
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
        const mutations = (body as { mutations: { key: string; value: string; version: number }[] }).mutations;
        const errors = mutations.flatMap(row => row.version === (rows.get(row.key)?.version ?? -1) ? []
            : [{ key: row.key, error: 'version-mismatch', ...rows.get(row.key) }]);
        if (errors.length) return { status: 409, data: { success: false, errors } };
        return { status: 200, data: { success: true, results: mutations.map(row => {
            rows.set(row.key, { value: row.value, version: row.version + 1 });
            return { key: row.key, version: row.version + 1 };
        }) } };
    });
    const transport = (credentials: StoredCredentials, key: string) => createCliAccountKvJsonTransport({ credentials, key,
        serverBaseUrl: 'https://task-home.test', resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }) });
    return { rows, post, transport };
}

it('tells the keyless paired terminal to pair again when its Account becomes encrypted', async () => {
    await withTempDir('account-kv-terminal-relink-', async directory => {
        const serverId = 'terminal-relink-home';
        const undo = await installOwnAccountSignIn({ directory, serverId, accountId: 'owner', encryption: null });
        try {
            const credentials = await readStoredCredentialsForServerId(serverId);
            if (!credentials) throw new Error('Expected the stored terminal sign-in');
            const { transport } = accountKvHttp([]);
            const code = 'account_storage_currentness_unavailable';
            await expect(transport(credentials, 'setting').compareAndSet({}, -1)).rejects.toMatchObject({
                code, message: 'Pair this device again from a trusted device that has the current Account key.',
            });
            await expect(transport({ ...credentials, credentialProvenance: 'api_token' }, 'setting').compareAndSet({}, -1))
                .rejects.toMatchObject({ code, message: 'Account encryption material is unavailable' });
        } finally {
            undo();
        }
    });
});

it('opens a retained Account Task at its stored revision and refuses mismatched Todo content', async () => {
    accountKvHttp(legacyAccountKvVectors);
    const retained = legacyAccountKvVectors.find(row => row.key === 'todo.fx51-legacy')!;
    const ownerAccountId = 'todo-account';
    const taskId = 'fx51-legacy';
    vi.spyOn(axios, 'request').mockImplementation(async ({ method, url }) => {
        expect(method).toBe('GET');
        return { status: 200, data: { ownerAccountId, taskId: new URL(url!).pathname.split('/').at(-1),
            access: 'owner', version: 6, encryptionMode: 'e2ee', encryptedDataKey: null,
            content: { t: 'encrypted', c: retained.encoded } } };
    });
    const client = createCliTaskResourceClient({ credentials: legacy, accountId: ownerAccountId,
        serverBaseUrl: 'https://task-home.test', requireCurrent: () => undefined,
        resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }) });

    await expect(client.read({ ownerAccountId, taskId })).resolves.toMatchObject({
        resource: { taskId, version: 6 }, todo: retained.value, dataKey: null,
    });
    await expect(client.read({ ownerAccountId, taskId: 'different-task' }))
        .rejects.toMatchObject({ code: 'task_content_invalid' });
});

it('uses admitted currentness to write switched Account KV and still opens released rows', async () => {
    const http = accountKvHttp(legacyAccountKvVectors, { accountScopedWriteV2At: 1 });
    const key = 'todo.switched';
    const value = { title: 'Current Account ciphertext' };
    const transport = http.transport(legacy, key);
    await expect(transport.compareAndSet(value, -1)).resolves.toEqual({ success: true, version: 0 });
    const raw = decodeBase64(http.rows.get(key)!.value);
    let envelope: unknown;
    try { envelope = JSON.parse(new TextDecoder().decode(raw)); } catch { envelope = undefined; }
    expect(StoredJsonContentEnvelopeSchema.safeParse(envelope).success, 'persisted AES-v0 instead of the Account v2 envelope').toBe(true);
    expect(envelope).toMatchObject({ t: 'encrypted', c: expect.stringMatching(/^pqc2:/) });
    await expect(transport.read()).resolves.toEqual({ value, version: 0 });
    const released = legacyAccountKvVectors[0]!;
    await expect(http.transport(legacy, released.key).read()).resolves.toEqual({ value: released.value, version: 6 });
});

it('admits only the current content root on a rotated terminal and reads back its switched KV write', async () => {
    const contentRoot = new Uint8Array(32).fill(89);
    const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    secretKey.fill(0);
    const encryption = { type: 'rotatedContent' as const, contentRoot, recoveryLocator: new Uint8Array(32).fill(7) };
    const rotated = { token: 'token', encryption } satisfies StoredCredentials;
    const http = accountKvHttp([], { accountScopedWriteV2At: 940,
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) });
    const key = 'todo.rotated';
    const value = { title: 'Rotated Account ciphertext' };
    const transport = http.transport(rotated, key);
    const mismatched: StoredCredentials = { ...rotated, encryption: { ...rotated.encryption, contentRoot: secret } };
    await expect(http.transport(mismatched, key).compareAndSet(value, -1)).rejects
        .toMatchObject({ code: 'account_storage_currentness_unavailable' });
    expect(http.post).not.toHaveBeenCalled();
    await expect(transport.compareAndSet(value, -1)).resolves.toEqual({ success: true, version: 0 });
    await expect(transport.read()).resolves.toEqual({ value, version: 0 });
});

it('reseals a refreshed connected credential after re-pairing with only the rotated content root', async () => {
    const contentRoot = new Uint8Array(32).fill(89);
    const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    secretKey.fill(0);
    const credentials = { token: 'token', encryption: { type: 'rotatedContent' as const,
        contentRoot, recoveryLocator: new Uint8Array(32).fill(7) } };
    accountKvHttp([], { accountScopedWriteV2At: 940,
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) });
    const payload = { v: 1, values: { accessToken: 'replacement-credential' } };
    const envelope = await sealConnectedAccountCredentialForWrite({ credentials, payload, randomBytes: tweetnacl.randomBytes });
    expect(envelope).toMatchObject({ t: 'encrypted', c: expect.stringMatching(/^pqc2:/) });
    expect(openQualifiedConnectedAccountContentEnvelope({ accountMode: 'e2ee', kind: 'credential', envelope,
        material: { type: 'contentRoot', contentRoot } })).toEqual(payload);
});

it('opens pinned predecessor rows at their existing revisions without posting a mutation', async () => {
    const http = accountKvHttp(legacyAccountKvVectors);
    for (const row of legacyAccountKvVectors) {
        await expect(http.transport(legacy, row.key).read()).resolves.toEqual({ value: row.value, version: 6 });
        expect(http.rows.get(row.key)).toEqual({ value: row.encoded, version: 6 });
    }
    expect(http.post).not.toHaveBeenCalled();
});

it.each([
    { source: 'the current recovery binding', trustedHistory: true },
    { source: 'a mismatched recovery binding', trustedHistory: false },
])('opens a retained Account KV row only through authenticated history with $source', async ({ source, trustedHistory }) => {
    const recoverySecret = new Uint8Array(32).fill(89);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    secretKey.fill(0);
    const locator = tweetnacl.sign.keyPair.fromSeed(secret).publicKey;
    const scope = { homeId: 'srv_task_home', accountId: 'rotated-account', locator };
    const token = `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId, sid: source })).toString('base64url')}.sig`;
    const credentials: StoredCredentials = { token, encryption: { type: 'rotatedContent', contentRoot, recoveryLocator: locator } };
    const payload = { title: 'Retained under the predecessor key' };
    const encoded = encodeBase64(encrypt(machineKey, 'dataKey', payload));
    const { rows, post } = accountKvHttp([{ key: 'todo.retained', encoded }], { accountScopedWriteV2At: 940,
        signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(trustedHistory ? locator : new Uint8Array(32).fill(11)),
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
        expect(String(url)).toBe('https://task-home.test/v1/features/authenticated');
        expect(new Headers(options?.headers).get('authorization')).toBe(`Bearer ${token}`);
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: scope.homeId } } });
    });
    const capsule = sealAccountRecoveryHistoryV1({ scope, recoverySecret, legacyContentKey: machineKey, legacySecretboxKey: secret,
        predecessorContentRoots: [deriveAccountContentRootV2(secret)], randomBytes: tweetnacl.randomBytes });
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const wire = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
    const binding = { v: 2 as const, homeId: scope.homeId, accountId: scope.accountId, ed25519Pk: wire(locator),
        xWingDraft11Pk: wire(publicKey), mlDsa65Pk: wire(await deriveAccountMlDsa65PublicKey(signingSeed)),
        previousBindingDigest: wire(new Uint8Array(32).fill(5)), historyDigest: computeAccountRecoveryHistoryDigestV1(capsule),
        expectedPasswordRevision: null, passwordEnvelopeDigest: null };
    const possessionSignature = wire(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(binding),
        signingSeed, tweetnacl.randomBytes));
    post.mockImplementation(async (url, body, options) => {
        expect(url).toBe(`https://task-home.test${ACCOUNT_RECOVERY_HISTORY_PATH_V1}`);
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        expect(body).toEqual({ homeId: scope.homeId, accountId: scope.accountId, locator: wire(locator) });
        return { status: 200, data: { binding, possessionSignature, historyCapsule: wire(capsule) } };
    });
    const transport = createCliAccountKvJsonTransport({ credentials, key: 'todo.retained', serverBaseUrl: 'https://task-home.test',
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) });
    if (trustedHistory) await expect(transport.read()).resolves.toEqual({ value: payload, version: 6 });
    // Only the history read failed: the row itself isn't proven unreadable, and a later read can still open it.
    else await expect(transport.read()).rejects.toMatchObject({ code: 'account_kv_unavailable' });
    expect(rows.get('todo.retained')).toEqual({ value: encoded, version: 6 });
});

it('round trips a Task through a re-paired terminal using only rotated Account custody', async () => {
    const contentRoot = new Uint8Array(32).fill(89);
    const { publicKey, secretKey } = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
    secretKey.fill(0);
    accountKvHttp([], { accountScopedWriteV2At: 940,
        rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) });
    const { crypto } = createCliTaskResourceOptions({
        credentials: { token: 'token', encryption: {
            type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32).fill(7),
        } },
        accountId: 'rotated-account',
        serverBaseUrl: 'https://task-home.test',
        requireCurrent: () => {},
        resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }),
    });
    const task = { title: 'After rotation' };
    const sealed = await crypto.sealAccount(task);
    expect(sealed).toMatch(/^pqc2:/);
    expect(await crypto.openAccount(sealed)).toEqual({ value: task });
});

it('reads retained Task resources with one history borrow per Action and refreshes the owner\'s key copy before an edit', async () => {
    const homeId = 'srv_task_recovery';
    const accountId = 'task-recovery-account';
    const serverBaseUrl = 'https://task-recovery.test';
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const credentials = { token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot,
        recoveryLocator: account.locator } } as const satisfies StoredCredentials;
    const predecessor = { token, encryption: { type: 'legacy', secret: account.original } } as const;
    const { crypto } = createCliTaskResourceOptions({
        credentials, accountId, serverBaseUrl, requireCurrent: () => undefined,
        resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }),
    });
    const task = async (id: string, dataKey: Uint8Array, encryptedDataKey: string) => {
        const todo = createTodoItemV1({ id, title: `Title of ${id}` }, 1);
        return TaskResourceV1Schema.parse({ ownerAccountId: accountId, taskId: id, version: 1, access: 'owner',
            encryptionMode: 'e2ee', encryptedDataKey,
            content: { t: 'encrypted', k: 'task', c: await crypto.seal(todo, dataKey) } });
    };
    const recipient = await resolveVerifiedResourceRecipientV1({ ...account.currentness, homeId, accountId });
    const oldRecipient = await resolveVerifiedResourceRecipientV1({ ...account.originalCurrentness, homeId, accountId });
    if (!recipient || !oldRecipient) throw new Error('Expected the signed Task recipients');
    const currentKey = getRandomBytes(32);
    const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
        purpose: 'task', dataKey: currentKey, randomBytes: getRandomBytes });
    const current = await task('current', currentKey, envelope.encryptedDataKey);
    const oldBox = await createResourceDataKey({ credentials: predecessor, mode: 'e2ee', suite: 'legacy', purpose: 'task' });
    if (oldBox.mode !== 'e2ee') throw new Error('Expected the retained BOX Task key');
    const retained = [await task('retained-box', oldBox.dataKey, oldBox.dataEncryptionKey),
        ...await Promise.all(Array.from({ length: 19 }, async (_, index) => {
            const dataKey = getRandomBytes(32);
            const oldEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: oldRecipient },
                purpose: 'task', dataKey, randomBytes: getRandomBytes });
            return task(`retained-other-${index}`, dataKey, oldEnvelope.encryptedDataKey);
        }))];
    const ownerOnlyWriter = createAccountKvCipher({
        mode: 'e2ee', material: { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(account.original) },
        writePolicy: admitAccountWritePolicy(account.originalCurrentness),
        dataKeyCipher: key => ({
            seal: async value => encodeBase64(encrypt(key, 'dataKey', value)),
            open: async encoded => decryptResult(key, 'dataKey', decodeBase64(encoded)),
        }),
    });
    const ownerOnly = await Promise.all(['retained-owner-1', 'retained-owner-2'].map(async taskId =>
        TaskResourceV1Schema.parse({
            ownerAccountId: accountId, taskId, version: 1, access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: null,
            content: { t: 'encrypted', c: await ownerOnlyWriter.sealEncrypted(createTodoItemV1({ id: taskId, title: `Title of ${taskId}` }, 1)) },
        })));
    const taskRows = [current, ...retained, ...ownerOnly];
    const { post } = accountKvHttp([], account.currentness);
    let historyUnavailable = false;
    post.mockImplementation(async (url, body, options) => {
        expect(url).toBe(serverBaseUrl + ACCOUNT_RECOVERY_HISTORY_PATH_V1);
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        expect(body).toEqual({ homeId, accountId, locator: account.history.binding.ed25519Pk });
        return historyUnavailable ? { status: 503, data: { error: 'service_unavailable' } } : { status: 200, data: account.history };
    });
    const authenticatedHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
        expect(String(url)).toBe(serverBaseUrl + '/v1/features/authenticated');
        expect(new Headers(options?.headers).get('authorization')).toBe(`Bearer ${token}`);
        return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    });
    let count = 2;
    const request = vi.spyOn(axios, 'request').mockImplementation(async ({ method, url }) => {
        expect(method).toBe('GET');
        const path = new URL(url!).pathname;
        if (path === '/v1/tasks') return { status: 200, data: { tasks: retained.slice(0, count), selectionApplied: true } };
        return { status: 200, data: taskRows.find(row => path.endsWith(`/${row.taskId}`)) };
    });
    const deps = (requestCredentials: StoredCredentials) => createCliTasksActionDeps({
        credentials: requestCredentials, serverId: homeId,
    }, { homeAccountId: accountId, actionHomeId: homeId, todoHomeBaseUrl: serverBaseUrl, todoHomeServerId: homeId,
        resolveServerRequestHeaders: () => ({ Authorization: `Bearer ${requestCredentials.token}` }),
        readWorkflowActionReplayPolicy: async () => null, readDeps: () => ({}),
    }).internalTaskAction!;
    const read = deps(credentials);
    const context = { surface: 'cli', authority: 'present_user', serverId: homeId } as const;
    const readInput = { ownerAccountId: accountId, taskId: 'retained-other-0' };
    await expect(read({ context, actionId: 'tasks.internal.read', input: { ...readInput, taskId: 'current' } }))
        .resolves.toMatchObject({ status: 'applied', todo: { title: 'Title of current' } });
    expect(authenticatedHome).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();

    await expect(read({ context, actionId: 'tasks.internal.read', input: readInput }))
        .resolves.toMatchObject({ status: 'applied', todo: { title: 'Title of retained-other-0' } });
    expect(post).toHaveBeenCalledTimes(1);
    for (count of [2, 20]) {
        post.mockClear();
        const tasks = retained.slice(0, count).map(({ ownerAccountId, taskId }) => ({ ownerAccountId, taskId }));
        await expect(read({ context, actionId: 'tasks.internal.list', input: { selection: { kind: 'ids', tasks } } }))
            .resolves.toMatchObject({ status: 'ok', todos: tasks.map(({ taskId }) => ({ id: taskId, title: `Title of ${taskId}` })) });
        expect(post).toHaveBeenCalledTimes(1);
    }

    const historical = retained[1]!;
    const invalid = TaskResourceV1Schema.parse({ ...current, taskId: 'invalid' });
    post.mockClear();
    await expect(read({ context, actionId: 'tasks.internal.read', input: { ...readInput, taskId: ownerOnly[0]!.taskId } }))
        .resolves.toMatchObject({ status: 'applied', todo: { title: 'Title of retained-owner-1' } });
    expect(post).toHaveBeenCalledTimes(1);

    const mixed = [current, historical, ...ownerOnly, invalid];
    const mixedInput = { selection: { kind: 'ids',
        tasks: mixed.map(({ ownerAccountId, taskId }) => ({ ownerAccountId, taskId })) } };
    const listMixed = (signal?: AbortSignal) => {
        request.mockResolvedValueOnce({ status: 200, data: { tasks: mixed, selectionApplied: true } });
        post.mockClear();
        return read({ context, actionId: 'tasks.internal.list', input: mixedInput, signal });
    };
    historyUnavailable = true;
    const mixedResult = await listMixed();
    expect.soft(InternalTaskListOutputSchema.parse(mixedResult)).toMatchObject({
        status: 'ok', todos: [{ id: current.taskId, title: 'Title of current' }],
        unavailableTasks: [
            ...[historical, ...ownerOnly].map(({ taskId }) => ({ ownerAccountId: accountId, taskId,
                error: 'task_content_unavailable', reason: 'resource_encryption_material_unavailable' })),
            { ownerAccountId: accountId, taskId: invalid.taskId, error: 'task_content_unavailable',
                reason: 'task_content_invalid' },
        ],
    });
    expect.soft(post).toHaveBeenCalledTimes(1);

    historyUnavailable = false;
    await expect(listMixed()).resolves.toMatchObject({
        status: 'ok', todos: [current, historical, ...ownerOnly].map(({ taskId }) => ({ id: taskId, title: `Title of ${taskId}` })),
        unavailableTasks: [{ taskId: invalid.taskId, reason: 'task_content_invalid' }],
    });
    expect.soft(post).toHaveBeenCalledTimes(1);

    const releaseHistory = createDeferred();
    const historyRequested = createDeferred();
    const controller = new AbortController();
    post.mockImplementationOnce(async (_url, _body, options) => {
        expect(options?.signal).toBe(controller.signal);
        historyRequested.resolve();
        await releaseHistory.promise;
        return { status: 503, data: { error: 'service_unavailable' } };
    });
    const retired = listMixed(controller.signal);
    try {
        expect(await Promise.race([historyRequested.promise.then(() => 'requested'), retired.then(() => 'settled')])).toBe('requested');
        controller.abort();
    } finally { releaseHistory.resolve(); }
    await expect(retired).resolves.toMatchObject({ status: 'failed', reason: 'task_scope_mismatch' });

    post.mockClear();
    request.mockClear();
    const scoped = deps({ ...credentials, credentialProvenance: 'api_token' });
    await expect(scoped({ context, actionId: 'tasks.internal.read', input: readInput }))
        .resolves.toMatchObject({ status: 'failed', reason: 'resource_encryption_material_unavailable' });
    expect(post).not.toHaveBeenCalled();
    expect(request.mock.calls.every(([call]) => call.method === 'GET')).toBe(true);

    // An edit: the Home refuses the retained copy before writing, takes the owner's refreshed one, then the same edit.
    authenticatedHome.mockImplementation(async () =>
        Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    const editRetained = async (copyChangesFirst: boolean) => {
        const row = { ...retained[1]! };
        const calls: string[] = [];
        request.mockImplementation(async ({ method, url, data }) => {
            const path = new URL(url!).pathname;
            calls.push(`${method} ${path.split('/').slice(4).join('/')}`);
            if (path.endsWith('/recipients/census')) return { status: 200, data: { ownerAccountId: accountId, taskId: row.taskId, access: 'owner',
                encryptionMode: 'e2ee', dataEncryptionKey: row.encryptedDataKey, callerDataEncryptionKey: row.encryptedDataKey, recipients: [{
                    recipientAccountId: accountId, contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
                    signedXWingRecipient: account.currentness.signedXWingRecipient, recipientEd25519Pk: account.currentness.recipientEd25519Pk,
                    contentPublicKeyFingerprint: recipient.bindingFingerprint, encryptedDataKey: row.encryptedDataKey,
                    recipientContentPublicKeyFingerprint: oldRecipient.bindingFingerprint }] } };
            if (path.endsWith('/recipients/commit')) {
                const commit = TaskRecipientKeyEnvelopeCommitInputV1Schema.parse(data);
                const own = commit.recipientKeyEnvelopes[0]!;
                expect(commit.expectedDataEncryptionKey).toBe(row.encryptedDataKey);
                expect(own).toMatchObject({ recipientAccountId: accountId, recipientContentPublicKeyFingerprint: recipient.bindingFingerprint });
                row.encryptedDataKey = own.encryptedDataKey;
                return copyChangesFirst ? { status: 409, data: { error: 'task_data_key_changed' } }
                    : { status: 200, data: { appliedRecipientAccountIds: [accountId], skippedRecipientAccountIds: [] } };
            }
            if (method === 'PUT') return row.encryptedDataKey === retained[1]!.encryptedDataKey
                ? { status: 409, data: { error: 'task_content_unavailable' } }
                : { status: 200, data: { ...row, version: 2, content: TaskResourceMutateRequestV1Schema.parse(data).content } };
            return { status: 200, data: row };
        });
        await expect(read({ context, actionId: 'tasks.internal.edit', input: { ...readInput, expectedVersion: 1, fields: { title: 'New title' } } }))
            .resolves.toMatchObject({ status: 'applied', todo: { title: 'New title', version: 2 } });
        // The refreshed copy still holds the same Task key, now for the current recovery key alone.
        const reopened = await openResourceDataKey({ credentials, mode: 'e2ee', dataEncryptionKey: row.encryptedDataKey!, purpose: 'task' });
        expect(reopened).not.toHaveProperty('historical');
        const sealed = retained[1]!.content;
        if (sealed.t !== 'encrypted') throw new Error('Expected encrypted Task content');
        await expect(crypto.open(sealed.c, reopened.dataKey!)).resolves.toMatchObject({ title: 'Title of retained-other-0' });
        return calls;
    };
    expect(await editRetained(false)).toEqual(['GET retained-other-0', 'PUT retained-other-0', 'POST retained-other-0/recipients/census',
        'POST retained-other-0/recipients/commit', 'PUT retained-other-0']);
    // Another device refreshed it in between: the edit still goes through.
    expect((await editRetained(true)).at(-1)).toBe('PUT retained-other-0');
});

it('writes from recovery-secret credentials using the data key', async () => {
    const http = accountKvHttp([]);
    const row = legacyAccountKvVectors[0];
    await expect(http.transport(legacy, row.key).compareAndSet(row.value, -1)).resolves.toEqual({ success: true, version: 0 });
    await expect(http.transport(dataKey, row.key).read()).resolves.toEqual({ value: row.value, version: 0 });
});

it('keeps retained Machine outcomes encrypted across the existing Account KV writer and keyholding reader', async () => {
    const http = accountKvHttp([]);
    const failed = { kind: 'backup', serverId: 'home', machineId: 'machine', environmentId: 'environment',
        operationId: 'native-failure', state: 'failed', occurredAt: 100, errorCode: 'backup_failed' } as const;
    const transport = (credentials: StoredCredentials) => createCliAccountKvJsonCollectionTransport({ credentials,
        serverBaseUrl: 'https://task-home.test', resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }) });
    await retainMachineOutcomeSummary(transport(legacy), failed);
    const key = machineOutcomeSummaryAddress(failed).key;
    const stored = http.rows.get(key)!;
    expect(decryptResult(machineKey, 'dataKey', decodeBase64(stored.value)))
        .toEqual({ status: 'authenticated', value: { v: 1, outcomes: [failed] } });
    await expect(readMachineOutcomeSummaries(transport(dataKey), [key])).resolves.toEqual([failed]);
    await expect(readMachineOutcomeSummaries(transport({ token: 'token', encryption: null }), [key]))
        .rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
});

it('keeps legacy ciphertext intact when only data-key custody is available', async () => {
    const row = legacyAccountKvVectors[0];
    const http = accountKvHttp([row]);
    await expect(http.transport(dataKey, row.key).read()).rejects.toMatchObject({ code: 'account_kv_content_unreadable' });
    expect(http.rows.get(row.key)).toEqual({ value: row.encoded, version: 6 });
    expect(http.post).not.toHaveBeenCalled();
});

it('leaves plain Account rows keyless and unchanged on read', async () => {
    const value = { future: ['retained', false, null, 0] };
    const encoded = Buffer.from(JSON.stringify({ t: 'plain', v: value })).toString('base64');
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => url.endsWith('/currentness')
        ? { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } }
        : { status: 200, data: { key: 'workspace:plain', value: encoded, version: 4 } });
    const post = vi.spyOn(axios, 'post');
    const transport = createCliAccountKvJsonTransport({ credentials: { token: 'token', encryption: null }, key: 'workspace:plain',
        serverBaseUrl: 'https://plain-home.test', resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer token' }) });
    await expect(transport.read()).resolves.toEqual({ value, version: 4 });
    expect(post).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalled();
});
