import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { deriveArtifactStoredKindV1, PROMPT_DOC_ARTIFACT_KIND_V2 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { workflowDefinitionArtifactSharingAdapterV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1, SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { makeOwnedSavedSecretIdV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import type { SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import type { ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { deriveSavedSecretOwnerKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { makeOwnedLibraryArtifactIdV1 } from '@happier-dev/protocol/artifacts/idScope';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRotatedRecoveryAccountFixture } from '@/dev/testkit/fixtures/rotatedRecoveryAccount';
import { createArtifactStoreBoundary, projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import type { Artifact, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { captureSessionReactionAccountLifetime, clearSessionMessageReactions, publishSessionMessagePageReactions,
    readSessionMessageReactions, readSessionMessageReactionState } from '@/sync/api/session/sessionMessageReactions';
import { buildNewSessionFromSocketUpdate } from '@/sync/engine/sessions/syncSessions';
import { getSavedSecretCatalogSnapshot, resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { decryptArtifactListItems, fetchAndApplyArtifactChanges, fetchAndApplyArtifactsList, resolveArtifactDataKey } from '@/sync/engine/artifacts/syncArtifacts';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { readHomeTransportFailure } from '@/sync/http/client';
import { ArtifactEncryption } from './artifactEncryption';
import { Encryption } from './encryption';
import { resolveScopedAccountEncryption } from './scopedAccountEncryption';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { readApprovalProfileCatalog } = await import('@/sync/engine/settings/approvalProfileCatalog');

afterEach(() => {
    resetRuntimeFetch();
    invalidateAccountEncryptionModeCache();
    clearSessionMessageReactions();
});

const accountId = 'catalog-reader';
const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
const workflowKind = workflowDefinitionArtifactSharingAdapterV1.kind;
const profile = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    profile: { name: 'Earlier approvals', actions: {}, unlistedDefault: 'off' } } satisfies Parameters<typeof buildApprovalProfileArtifactHeaderV1>[0];

async function withCatalog(name: string, rotated: boolean, read: (fixture: Awaited<ReturnType<typeof catalogFixture>>) => Promise<void>) {
    const locks = installWebLockManagerMock();
    try {
        const fixture = await catalogFixture(name, rotated);
        try { await read(fixture); } finally { await fixture.dispose(); }
    } finally { locks.restore(); }
}

async function catalogFixture(name: string, rotated: boolean) {
    const url = `https://catalog-${name}.example.test`;
    const previousSecret = new Uint8Array(32).fill(54);
    const currentSecret = rotated ? new Uint8Array(32).fill(55) : previousSecret;
    const recovery = rotated ? await createRotatedRecoveryAccountFixture({ homeId, accountId, previousSecret, currentSecret }) : null;
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(currentSecret, 'base64url'),
        ...(recovery ? { recoveryLocator: recovery.recoveryLocator, legacyContentKey: recovery.legacyContentKey } : {}) };
    const previous = await Encryption.create(previousSecret);
    const foreign = await Encryption.create(new Uint8Array(32).fill(56));
    const build = async (id: string, seq: number, header: Readonly<Record<string, unknown>>, body: string,
        writer = previous): Promise<Artifact> => {
        const dataKey = new Uint8Array(32).fill(seq);
        const artifact = new ArtifactEncryption(dataKey);
        return {
            id, ownerAccountId: accountId, access: 'owner', publicAudience: 'none', encryptionMode: 'e2ee',
            ...projectArtifactStoredKind(deriveArtifactStoredKindV1(header)),
            dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })),
            header: await artifact.encryptHeader(header),
            body: await artifact.encryptBody({ body }),
            headerVersion: 1, bodyVersion: 1, seq, createdAt: seq, updatedAt: seq,
        };
    };
    const rows = await Promise.all([
        build('older-workflow', 5, { kind: workflowKind, title: 'Earlier workflow' }, ''),
        build('older-document-a', 4, { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Earlier notes A' }, ''),
        build('unavailable-document', 3, { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Unavailable notes' }, '', foreign),
        build('older-document-b', 2, { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Earlier notes B' }, ''),
        build('older-profile', 1, buildApprovalProfileArtifactHeaderV1(profile), JSON.stringify(profile)),
    ]);
    if (name === 'rotated' || name === 'unchanged') {
        // Fill the Home's first physical page so the consumer must open a second page.
        const firstDocument = rows.find(row => row.id === 'older-document-a')!;
        for (let index = 0; index < ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 - 2; index++) {
            rows.push({ ...firstDocument, id: `document-${index}` });
        }
    }
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'e2ee' });
    for (const row of rows) artifacts.replaceStoredRow(row);
    const secretResources: SavedSecretResourceMaterialV1[] = [];
    const requests: string[] = [];
    const currentness = recovery?.currentness ?? createLegacyAccountEncryptionCurrentnessFixture({ secret: previousSecret });
    const request = async (path: string, init?: RequestInit): Promise<Response> => {
        const requestUrl = new URL(path, url);
        requests.push(requestUrl.pathname);
        if (requestUrl.pathname === SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.list']) {
            return Response.json({ resources: secretResources.map(({ entry }) => entry) });
        }
        if (requestUrl.pathname === SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1) return Response.json({ resources: secretResources });
        if (requestUrl.pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee' });
        if (requestUrl.pathname === '/v1/account/encryption/currentness') return Response.json(currentness);
        if (requestUrl.pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1 && recovery) {
            const historyRead = requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1).length;
            if (name === 'outage' && historyRead === 1) return new Response(null, { status: 503 });
            if ((name === 'outage' && historyRead === 2) || (name === 'saved-secret-detail' && historyRead === 1)) {
                throw new TypeError('Network request failed');
            }
            return Response.json(recovery.historyResponse);
        }
        return await artifacts.handle(requestUrl.href, init) ?? new Response(null, { status: 404 });
    };
    setRuntimeFetch((input, init) => request(String(input), init));
    const home = await adoptHomeProfile({ source: 'manual', descriptor: { v: 1, revision: 1, homeServerIdentityId: homeId,
        canonicalServerUrl: url, endpoints: [{ kind: 'https', url }] } });
    const stored = await TokenStorage.setCredentialsForServerUrlWithRollback(url, { serverId: home.id }, credentials);
    if (!stored) throw new Error('Could not establish the catalog sign-in');
    return { request, requests, credentials, home, url, previous, secretResources, rows, dispose: () => stored.rollback() };
}

it('lists an earlier Workflow title on first open with the replacement key', async () => {
    await withCatalog('workflow', true, async ({ home, requests }) => {
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const result = await account.workflowArtifacts.list({ kind: workflowKind });
            expect(result.items.map(item => item.header.title)).toEqual(['Earlier workflow']);
            expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
        } finally { account.dispose(); }
    });
});

it.each([{ name: 'rotated', rotated: true, reads: 1 }, { name: 'unchanged', rotated: false, reads: 0 }])(
    'lists earlier Document titles on multiple pages with $reads history requests after $name sign-in',
    async ({ name, rotated, reads }) => {
        await withCatalog(name, rotated, async ({ request, requests, credentials, home, url }) => {
            const encryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
            if (!encryption) throw new Error('Expected the signed-in Account reader');
            const rows = new Map<string, DecryptedArtifact>();
            const readList = () => fetchAndApplyArtifactsList({
                credentials, request, encryption, artifactDataKeys: new Map(),
                kinds: [PROMPT_DOC_ARTIFACT_KIND_V2],
                applyArtifacts: artifacts => artifacts.forEach(row => rows.set(row.id, row)),
            });
            await readList();
            expect(rows.get('older-document-a')).toMatchObject({ title: 'Earlier notes A', isDecrypted: true });
            expect(rows.get('older-document-b')).toMatchObject({ title: 'Earlier notes B', isDecrypted: true });
            expect(rows.get('unavailable-document')).toMatchObject({ isDecrypted: false });
            expect(requests.filter(path => path === '/v1/artifacts').length).toBeGreaterThan(1);
            // The one unavailable envelope must not cause another Home read on refresh.
            await readList();
            expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(reads);
        });
    },
);

it('opens earlier Documents on the next read after the history could not be fetched', async () => {
    await withCatalog('outage', true, async ({ request, requests, credentials, home, url }) => {
        const encryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
        if (!encryption) throw new Error('Expected the signed-in Account reader');
        const rows = new Map<string, DecryptedArtifact>();
        // The whole list keeps a device checkpoint; an unchanged Home must still open the rows it left locked.
        const readList = () => fetchAndApplyArtifactsList({
            credentials, encryption, artifactDataKeys: new Map(), inventoryScope: { serverId: home.id, accountId },
            request: async (path, init) => path === '/v2/cursor'
                ? new Response(JSON.stringify({ cursor: 10, changesFloor: 0 })) : await request(path, init),
            applyArtifacts: artifacts => artifacts.forEach(row => rows.set(row.id, row)),
        });
        await expect(readList()).rejects.toMatchObject({ code: 'encryption-material-unavailable' });
        expect(rows.get('older-document-a')).toMatchObject({ isDecrypted: false });
        // A read by id has no later walk of its own: it fails and leaves the shown row for its caller to ask again.
        await expect(fetchAndApplyArtifactChanges({ credentials, encryption, request, artifactIds: ['older-document-a'],
            artifactDataKeys: new Map(), getCurrentArtifacts: () => Object.fromEntries(rows),
            applyArtifacts: () => { throw new Error('must not publish'); }, deleteArtifact: () => undefined,
        })).rejects.toSatisfy(error => readHomeTransportFailure(error) !== null);
        await readList();
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(3);
        expect(rows.get('older-document-a')).toMatchObject({ title: 'Earlier notes A', isDecrypted: true });
    });
});

it('preserves the history failure while opening an earlier item without an own key copy', async () => {
    await withCatalog('outage', true, async ({ rows, previous, requests, credentials, home, url }) => {
        const encryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
        const root = (await previous.copyCurrentAccountContentRoot())!;
        const artifacts = [83, 84].map(marker => ({
            ...rows[1]!, id: makeOwnedLibraryArtifactIdV1(root, length => new Uint8Array(length).fill(marker)),
        }));
        const unavailable = vi.fn<(error: unknown, id: string) => void>();
        const list = await decryptArtifactListItems({ artifacts, credentials, encryption, artifactDataKeys: new Map(),
            onUnavailable: unavailable });
        expect(list.map(row => row.isDecrypted)).toEqual([false, false]);
        expect(unavailable.mock.calls).toEqual(artifacts.map(artifact => [
            expect.objectContaining({ code: 'encryption-material-unavailable' }), artifact.id,
        ]));
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);

        await expect(resolveArtifactDataKey({ artifact: artifacts[0]!, credentials, encryption, artifactDataKeys: new Map() }))
            .rejects.toSatisfy(error => readHomeTransportFailure(error) !== null);
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(2);
    });
});

it.each([{ name: 'outage', rotated: true }, { name: 'ordinary-secret', rotated: false }])(
    'reads marked Saved Secrets with $name history', async ({ name, rotated }) => {
        await withCatalog(name, rotated, async ({ previous, secretResources, requests, home, credentials, url }) => {
            const encryption = (await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials }))!;
            const root = (await previous.copyCurrentAccountContentRoot())!;
            const previousKey = deriveSavedSecretOwnerKeyV1(root);
            const currentKey = (await encryption.readSavedSecretOwnerKeys(undefined, false))[0]!;
            const row = (key: Uint8Array, value: string, marker: number) => {
                const resourceId = makeOwnedSavedSecretIdV1(key, length => new Uint8Array(length).fill(marker));
                const ref = formatSharedSavedSecretRefV1(resourceId);
                return { resourceId, encryptionMode: 'plain', entry: {
                    ref, source: 'shared_resource', relationship: 'owner', name: value, kind: 'apiKey', encryptionMode: 'plain',
                    owner: null, accessSources: [{ kind: 'account' }], audience: null, ownerAccountId: accountId, revision: 1,
                    materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
                }, recipientEnvelope: null, storedContent: sealSavedSecretResourceStoredContentV1({
                    resourceId, mode: 'plain', ownerKeys: [key], content: { v: 1, name: value, kind: 'apiKey', value },
                }) } satisfies SavedSecretResourceMaterialV1;
            };
            const old = row(previousKey, 'Earlier saved key', 81);
            const anotherOld = row(previousKey, 'Second saved key', 82);
            const current = row(currentKey, 'Current saved key', 83);
            const other = row(new Uint8Array(32).fill(84), 'Other saved key', 84);
            secretResources.push(current, ...(rotated ? [old, anotherOld] : [other]));
            const scope = { serverId: home.id, accountId };
            const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
            const historyReads = () => requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1).length;
            const material = () => getSavedSecretCatalogSnapshot(scope)?.materializedSecrets.map(item => item.id);
            await refreshSavedSecretCatalog(scope);

            if (!rotated) {
                expect(material()).toEqual([current.entry.ref, other.entry.ref]);
                expect(historyReads()).toBe(0);
                return;
            }

            expect(material()).toEqual([current.entry.ref]);
            for (const resource of [old, anotherOld]) {
                expect(getSavedSecretCatalogSnapshot(scope)?.materialErrors?.[resource.entry.ref])
                    .toMatchObject({ code: 'encryption-material-unavailable', retryable: true });
            }
            expect(historyReads()).toBe(1);

            await refreshSavedSecretCatalog(scope);
            expect(material()).toEqual([current.entry.ref]);
            expect(getSavedSecretCatalogSnapshot(scope)?.materialErrors?.[old.entry.ref])
                .toMatchObject({ code: 'server_unreachable', retryable: true });
            expect(historyReads()).toBe(2);

            await refreshSavedSecretCatalog(scope);
            expect(material()).toEqual([current.entry.ref, old.entry.ref, anotherOld.entry.ref]);
            expect(historyReads()).toBe(3);
        });
    },
);

it('projects an older encrypted Saved Secret as unavailable in the metadata catalog until history recovers', async () => {
    await withCatalog('saved-secret-detail', true, async ({ previous, secretResources, home, credentials, url, requests }) => {
        const encryption = (await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials }))!;
        const previousKey = deriveSavedSecretOwnerKeyV1((await previous.copyCurrentAccountContentRoot())!);
        const currentRoot = (await encryption.copyCurrentAccountContentRoot())!;
        const currentKey = deriveSavedSecretOwnerKeyV1(currentRoot);
        const publicKey = await deriveAccountXWingDraft11PublicKey(currentRoot);
        const recipient = { recipientAccountId: accountId, publicKey, bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) };
        const row = async (ownerKey: Uint8Array, name: string, marker: number) => {
            const randomBytes = (length: number) => new Uint8Array(length).fill(marker);
            const resourceId = makeOwnedSavedSecretIdV1(ownerKey, randomBytes);
            const ref = formatSharedSavedSecretRefV1(resourceId);
            const resourceDataKey = new Uint8Array(32).fill(marker);
            const { encryptedDataKey, recipientContentPublicKeyFingerprint } = await sealAccountRecipientDataKey({
                recipient: { kind: 'other', recipient }, purpose: 'saved-secret', dataKey: resourceDataKey, randomBytes,
            });
            return {
                resourceId, encryptionMode: 'e2ee', entry: {
                    ref, source: 'shared_resource', relationship: 'owner', name: null, kind: 'apiKey', encryptionMode: 'e2ee',
                    owner: null, accessSources: [{ kind: 'account' }], audience: null, ownerAccountId: accountId, revision: 1,
                    materialStatus: 'ready',
                    capabilities: { use: true, reveal: true, rename: true, rotate: true, manageAccess: true, delete: true },
                },
                recipientEnvelope: { encryptedDataKey, recipientContentPublicKeyFingerprint },
                storedContent: sealSavedSecretResourceStoredContentV1({
                    resourceId, mode: 'e2ee', resourceDataKey, ownerKeys: [ownerKey], randomBytes,
                    content: { v: 1, name, kind: 'apiKey', value: 'fixture-value' },
                }),
            } satisfies SavedSecretResourceMaterialV1;
        };
        const old = await row(previousKey, 'Earlier saved key', 81);
        const current = await row(currentKey, 'Current saved key', 83);
        secretResources.push(old, current);

        const scope = { serverId: home.id, accountId };
        const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        const read = (ref: string) => resolveSavedSecretReference(scope, [], ref, { includeMaterial: false });
        const refresh = () => refreshSavedSecretCatalog(scope, { includeMaterial: false });
        await refresh();

        expect(read(current.entry.ref)).toMatchObject({ status: 'ready', entry: {
            name: 'Current saved key', capabilities: { reveal: true, rotate: true },
        }, secret: null });
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
        expect(read(old.entry.ref)).toMatchObject({ status: 'temporarily_unavailable', entry: {
            materialStatus: 'temporarily_unavailable', name: null,
            capabilities: { use: false, reveal: false, rename: false, rotate: false, delete: true },
        }, errorCause: { code: 'server_unreachable', retryable: true } });

        await refresh();

        expect(read(old.entry.ref)).toMatchObject({ status: 'ready', entry: {
            name: 'Earlier saved key', capabilities: { reveal: true, rotate: true },
        }, errorCause: null, secret: null });
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(2);
    });
});

it('loads the earlier approval profile in Actions Settings on first open with the replacement key', async () => {
    await withCatalog('profile', true, async ({ home, requests }) => {
        const account = await captureLazyActionAccountContext(home.id);
        try {
            const rows = await readApprovalProfileCatalog(account);
            expect(rows.map(row => row.profile.name)).toEqual(['Earlier approvals']);
            expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
        } finally { account.dispose(); }
    });
});


it('opens an earlier Session on socket arrival and a saved secret through the same recovery reader', async () => {
    await withCatalog('live-session-secret', true, async ({ previous, secretResources, requests, credentials, home, url }) => {
        const encryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
        if (!encryption) throw new Error('Expected the signed-in Account reader');
        const sessionId = 'earlier-session';
        const sessionKey = new Uint8Array(32).fill(61);
        await previous.initializeSessions(new Map([[sessionId, sessionKey]]));
        const writer = previous.getSessionEncryption(sessionId)!;
        const earlierName = 'Earlier terminal';
        const session = await buildNewSessionFromSocketUpdate({
            encryption, sourceServerId: home.id, updateSeq: 2, updateCreatedAt: 1,
            updateBody: { t: 'new-session', id: sessionId, encryptionMode: 'e2ee', metadataVersion: 1,
                metadata: await writer.encryptMetadata({ name: earlierName, path: '/earlier', host: 'older-computer' }),
                agentState: null, agentStateVersion: 1,
                dataEncryptionKey: encodeBase64(await previous.encryptEncryptionKey(sessionKey, { suite: 'legacy', purpose: 'session' })) },
        });
        expect.soft(session?.metadata).toMatchObject({ name: earlierName, path: '/earlier' });

        const resourceId = 'earlier-key';
        const name = 'Earlier saved key';
        const ref = formatSharedSavedSecretRefV1(resourceId);
        const key = new Uint8Array(32).fill(62);
        secretResources.push({
            resourceId, encryptionMode: 'e2ee', entry: {
                ref, source: 'shared_resource', relationship: 'owner', name, kind: 'apiKey', encryptionMode: 'e2ee',
                owner: null,
                accessSources: [{ kind: 'account' }], audience: null, ownerAccountId: accountId, revision: 1,
                materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
            },
            recipientEnvelope: { encryptedDataKey: encodeBase64(await previous.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'saved-secret' })),
                recipientContentPublicKeyFingerprint: 'fixture-fingerprint' },
            storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey: key,
                content: { v: 1, name, kind: 'apiKey', value: 'earlier-test-value' }, randomBytes: length => new Uint8Array(length).fill(63) }),
        });
        const scope = { serverId: home.id, accountId };
        const { refreshSavedSecretCatalog } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
        await refreshSavedSecretCatalog(scope);
        expect(getSavedSecretCatalogSnapshot(scope)?.materializedSecrets).toMatchObject([
            { id: ref, name, encryptedValue: { value: 'earlier-test-value' } },
        ]);
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(1);
    });
});

it('keeps projected historical reactions through a failed Home read and opens them on the next successful page', async () => {
    await withCatalog('outage', true, async ({ previous, requests, credentials, home, url }) => {
        const encryption = await resolveScopedAccountEncryption({ serverId: home.id, serverUrl: url, credentials });
        if (!encryption) throw new Error('Expected the signed-in Account reader');
        const sessionId = 'legacy-session';
        const targetId = 'earlier-message';
        const actorId = accountId;
        const reaction = { kind: 'unicode', emoji: '👍' } as const;
        await previous.initializeSessions(new Map([[sessionId, null]]));
        await encryption.initializeSessions(new Map([[sessionId, null]]));
        const original = previous.getSessionEncryption(sessionId)!;
        const historical = encryption.getSessionEncryption(sessionId)!;
        const sealed = await original.sealMessageReaction(targetId, actorId, reaction);
        if (!sealed) throw new Error('Expected a sealed reaction');
        const fact: ReactionFactV1 = { ...sealed, targetKind: 'session_message', targetId, actorId };
        const page = [{ id: targetId, reactions: [fact] }];
        const scope = { serverId: home.id, accountId };
        const lifetime = captureSessionReactionAccountLifetime(scope, credentials)!;
        await publishSessionMessagePageReactions(lifetime, sessionId, page, original);
        const first = readSessionMessageReactions(scope, sessionId, targetId);
        expect(first).toMatchObject([{ actorId, reaction }]);

        for (let attempt = 0; attempt < 2; attempt++) {
            await publishSessionMessagePageReactions(lifetime, sessionId, page, historical);
            expect(readSessionMessageReactionState(scope, sessionId, targetId)).toEqual({
                reactions: first, availability: 'encrypted_content_unavailable',
            });
            expect(readSessionMessageReactions(scope, sessionId, targetId)).toBe(first);
        }
        await publishSessionMessagePageReactions(lifetime, sessionId, page, historical);
        expect(readSessionMessageReactionState(scope, sessionId, targetId)).toEqual({ reactions: first, availability: 'ready' });
        expect(requests.filter(path => path === ACCOUNT_RECOVERY_HISTORY_PATH_V1)).toHaveLength(3);
        await publishSessionMessagePageReactions(lifetime, sessionId, [{ id: targetId, reactions: [] }], historical);
        expect(readSessionMessageReactions(scope, sessionId, targetId)).toEqual([]);
    });
});
