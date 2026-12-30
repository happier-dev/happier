import { afterEach, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactListHttpResponse, createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { createUiDeploymentContentRecipientPorts } from '@/sync/api/deployments/deploymentContentRecipients';
import type { Artifact, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { getStorage } from '@/sync/domains/state/storage';
import { AccountEncryptionMaterialUnavailableError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';
import { decryptArtifactListItems, fetchArtifactDetailsFromApi } from '@/sync/engine/artifacts/syncArtifacts';
import { sync } from '@/sync/sync';

import { createUiArtifactAction } from './artifactActionDeps';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';

const ACCOUNT_ID = 'owner';
const secret = new Uint8Array(32).fill(42);
const relinkRefusal = { code: 're_link_required' };
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => { await dispose?.(); dispose = undefined; getStorage().setState(getStorage().getInitialState(), true); });

/** An App that was linked before the content root existed: it opens the earlier key form only. */
async function linkedWithoutContentRoot(): Promise<AuthCredentials> {
    const account = await Encryption.create(secret);
    return { token: createServedHomeAccountToken(ACCOUNT_ID, true), encryption: {
        publicKey: encodeBase64(account.contentDataKey), machineKey: encodeBase64(account.getContentPrivateKey()) } };
}

async function storedDoc(id: string, form: 'earlier' | 'current', index: number): Promise<Artifact> {
    const account = await Encryption.create(secret);
    const dataKey = new Uint8Array(32).fill(60 + index);
    const envelope = form === 'earlier'
        ? sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: account.contentDataKey, randomBytes: tweetnacl.randomBytes })
        : sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'other', dataKey, kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes,
            recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(secret)))).publicKey });
    const codec = new ArtifactEncryption(dataKey);
    return { id, ownerAccountId: ACCOUNT_ID, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none', kind: 'other', kindHint: 'markdown',
        header: await codec.encryptHeader({ kind: 'markdown', title: `Title ${id}` } as never), body: await codec.encryptBody({ body: `Text ${id}` }),
        dataEncryptionKey: encodeBase64(envelope), headerVersion: 1, bodyVersion: 1, seq: index, createdAt: index, updatedAt: index };
}

const storedDocs = () => Promise.all([storedDoc('first', 'earlier', 1), storedDoc('needs-relink', 'current', 2), storedDoc('last', 'earlier', 3)]);

function readBatch(rows: readonly Artifact[], body: unknown) {
    return createArtifactReadBatchHttpResponse(body, artifactId => {
        const row = rows.find(item => item.id === artifactId);
        return row ? { artifactId, ok: true, artifact: row, recipientCensus: { artifactId, ownerAccountId: row.ownerAccountId, access: row.access,
            encryptionMode: row.encryptionMode, dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey,
            provenanceDataEncryptionKey: null, callerProvenanceDataEncryptionKey: null, recipients: [] } }
            : { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
    });
}

async function openAccount() {
    const rows = await storedDocs();
    const writes: string[] = [];
    const served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl: 'https://relink-reads.test', accountId: ACCOUNT_ID, currentAccount: true, accountMode: 'e2ee',
        credentials: await linkedWithoutContentRoot(), encryptionCurrentness: () => createLegacyAccountEncryptionCurrentnessFixture({ secret }) }],
    route: request => {
        if (request.path === '/v1/artifacts/read') return readBatch(rows, request.body);
        if (request.path === '/v1/artifacts' && request.method === 'GET') return createArtifactListHttpResponse(request.url, rows);
        if (request.path.startsWith('/v1/artifacts/') && request.method === 'GET') {
            const row = rows.find(item => request.path === `/v1/artifacts/${item.id}`);
            if (row) return Response.json(row);
        } else if (request.path.startsWith('/v1/artifacts')) writes.push(`${request.method} ${request.path}`);
        return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, { method: request.method,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
    } });
    const account = await captureLazyActionAccountContext(served.homes.owner!.id);
    dispose = async () => { account.dispose(); await served.dispose(); };
    return { account, writes };
}

const IDS = ['first', 'needs-relink', 'last'];

it('refuses only the item that needs linking again when Artifacts are read by id', async () => {
    const { account } = await openAccount();
    expect(await account.readArtifactHeaders(IDS)).toMatchObject([
        { status: 'fulfilled', value: { title: 'Title first' } }, { status: 'rejected', reason: relinkRefusal }, { status: 'fulfilled', value: { title: 'Title last' } }]);
    expect(await account.readArtifactContents(IDS)).toMatchObject([
        { status: 'fulfilled', value: { body: 'Text first' } }, { status: 'rejected', reason: relinkRefusal }, { status: 'fulfilled', value: { body: 'Text last' } }]);
    // Neither read answers "not there" for it.
    await expect(account.readArtifactHeader('needs-relink')).rejects.toMatchObject(relinkRefusal);
    await expect(account.readArtifactContent('needs-relink')).rejects.toMatchObject(relinkRefusal);
});

it('lists the item that needs linking again as locked beside the others for an Agent', async () => {
    const { account } = await openAccount();
    const execute = createFrontDoorActionExecute(createActionExecutor(createActionExecutorBoundaryFixture({ artifactAction: createUiArtifactAction(account) })));
    const caller = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    expect(await execute('artifact.list', { limit: 10 }, caller)).toMatchObject({ ok: true, result: { items: [
        { artifactId: 'last', header: { title: 'Title last' } },
        { artifactId: 'needs-relink', availability: { kind: 'locked', reason: 'encryption_material_unavailable' } },
        { artifactId: 'first', header: { title: 'Title first' } }] } });
    // The search can't match a title it can't read, so it names the refusal instead of leaving the item out.
    expect(await execute('artifact.list', { limit: 10, search: 'Title' }, caller)).toMatchObject({ ok: false, errorCode: 're_link_required' });
    expect(await account.readOpenedArtifactListPage({ limit: 10 })).toMatchObject({ partial: true,
        items: [{ id: 'last', isDecrypted: true }, { id: 'needs-relink', isDecrypted: false }, { id: 'first', isDecrypted: true }] });
});

it('still fails a list as a whole for a reader that shows no locked rows', async () => {
    const { account } = await openAccount();
    await expect(account.workflowArtifacts.list({ limit: 10 })).rejects.toMatchObject(relinkRefusal);
    await expect(account.workflowArtifacts.list({ kinds: ['markdown'], includeBody: true })).rejects.toMatchObject(relinkRefusal);
});

it('still refuses a save of the locked item before anything is written', async () => {
    const { account, writes } = await openAccount();
    await expect(account.workflowArtifacts.update({ artifactId: 'needs-relink', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: 'markdown', title: 'Renamed' }, body: 'New text' })).rejects.toMatchObject(relinkRefusal);
    expect(writes).toEqual([]);
});

it('still refuses to share a whole Project Source while one of its items is locked', async () => {
    const { account, writes } = await openAccount();
    const ports = createUiDeploymentContentRecipientPorts(account, async () => { throw new Error('unused'); })({});
    await expect(ports!.prepareArtifactRecipients(IDS, {})).rejects.toMatchObject(relinkRefusal);
    expect(writes).toEqual([]);
});

it('still fails the read before an encryption change as a whole', async () => {
    const encryption = await createEncryptionFromAuthCredentials(await linkedWithoutContentRoot());
    await expect(decryptArtifactListItems({ artifacts: await storedDocs(), encryption, accountMode: 'e2ee', artifactDataKeys: new Map(), includeProvenance: false }))
        .rejects.toMatchObject(relinkRefusal);
});

/** The refresh after a change notice, as the App runs it for approvals and open items. */
async function refreshChanged(encryption: Encryption, ids: string[]) {
    const engine = sync as unknown as { credentials: AuthCredentials | null; encryption: Encryption | null };
    engine.credentials = await linkedWithoutContentRoot();
    engine.encryption = encryption;
    await sync.refreshArtifactsByIds(ids);
    return getStorage().getState().artifacts;
}

it('applies the other changed items and keeps the locked one visible', async () => {
    await openAccount();
    const row = await storedDoc('removed', 'earlier', 4);
    getStorage().getState().applyArtifacts([{ ...row, header: null, body: undefined, title: 'Title removed', isDecrypted: true } as DecryptedArtifact]);
    const held = await refreshChanged(await createEncryptionFromAuthCredentials(await linkedWithoutContentRoot()), [...IDS, 'removed']);
    expect(held).toMatchObject({ first: { title: 'Title first' }, last: { title: 'Title last' },
        'needs-relink': { isDecrypted: false, availability: { kind: 'locked', reason: 'decryption_failed' } } });
    expect(held.removed).toBeUndefined();
});

it('still fails every read as a whole when the Account key itself is unavailable', async () => {
    await openAccount();
    const failure = new AccountEncryptionMaterialUnavailableError('Account material could not be read');
    const encryption = Encryption.createForRotatedAccount({ readContentRoot: () => Promise.reject(failure) });
    await expect(refreshChanged(encryption, IDS)).rejects.toBe(failure);
    const rows = await storedDocs();
    await expect(fetchArtifactDetailsFromApi({ credentials: { token: 'app' } as AuthCredentials, artifactIds: IDS, encryption, artifactDataKeys: new Map(),
        request: async (_path, init) => readBatch(rows, JSON.parse(String(init?.body))) })).rejects.toBe(failure);
});
