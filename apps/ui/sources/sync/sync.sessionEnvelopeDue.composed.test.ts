import { ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { buildEmbedParentGrantV1 } from '@happier-dev/protocol/embed';
import { createApiTokenEmbedSessionRecipientV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ResourceCurrentAccountRecipientV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { removeAccountFromShareStatementV1, type ShareStatementV1 } from '@happier-dev/protocol/teams/shareStatementV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { computeSessionKeyDigestV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import {
    createSessionEmbedRecipientContextV1,
    PatchSessionDataKeyEnvelopeRequestV1Schema,
    SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1,
} from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { expect, it } from 'vitest';

import { DEFAULT_EMBED_DRAFT } from '@/components/settings/embeds/embedDraft';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createOwnMachineReadResponseFixture, createOwnMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { waitForNetworkResponseForTests } from '@/dev/testkit/mocks/runtimeFetch';

import { ACCOUNT_ID, ACCOUNT_TOKEN, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';

const NOTHING_DUE = { items: [], embeds: [], nextCursor: null };

/** A signed, sealable person. */
async function createReadyPerson(homeId: string, accountId: string): Promise<ResourceCurrentAccountRecipientV1> {
    const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId, accountId,
        recoverySecret: new Uint8Array(32).fill(91), randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) });
    return { recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk, signedXWingRecipient };
}

it('resumes after retention recovery while one due read is pending and preserves a later reconnect', async () => {
    const observed: string[] = [];
    const releaseRecoveryDue = createDeferred<void>();
    let changesFloor = 0;
    let holdRecoveryDue = false;
    await restoreTestAccount({
        accountMode: 'e2ee',
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(71), 'base64url') },
        connectedSocket: true,
        physicalRequest: (url, init) => {
            const request = new URL(url);
            if (request.pathname === '/v2/sessions/data-key/envelopes/due') {
                observed.push('due');
                const ready = holdRecoveryDue ? releaseRecoveryDue.promise : Promise.resolve();
                return waitForNetworkResponseForTests(ready.then(() => jsonResponse(NOTHING_DUE)), init?.signal);
            }
            if (request.pathname === '/v2/cursor') {
                return Promise.resolve(jsonResponse({ cursor: changesFloor, changesFloor }));
            }
            if (request.pathname === '/v2/changes') {
                if (Number(request.searchParams.get('after')) < changesFloor) {
                    observed.push('expired');
                    return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: changesFloor }, { status: 410 }));
                }
                return Promise.resolve(jsonResponse({ changes: [], nextCursor: changesFloor }));
            }
            return undefined;
        },
    });
    if (!syncRuntime) throw new Error('Expected restored Sync');
    const runtime = syncRuntime;
    await runtime.resumeSync('changes-catch-up');
    await waitForHomeGovernance(() => expect(observed).toEqual(['due']));

    changesFloor = 5;
    holdRecoveryDue = true;
    const recovered = Promise.all([runtime.resumeSync('changes-catch-up'), runtime.resumeSync('socket-reconnect')]);
    void recovered.catch(() => {});
    try {
        await waitForHomeGovernance(() => expect(observed).toEqual(['due', 'expired', 'due']));
        await recovered;
        await runtime.resumeSync('changes-catch-up');
        expect(observed).toEqual(['due', 'expired', 'due']);
        // This reconnect completes after recovery, while its earlier worklist is still outstanding.
        await runtime.resumeSync('socket-reconnect');
        expect(observed).toEqual(['due', 'expired', 'due']);
    } finally {
        holdRecoveryDue = false;
        releaseRecoveryDue.resolve();
    }

    await waitForHomeGovernance(() => expect(observed).toEqual(['due', 'expired', 'due', 'due']));
});

it('reads the due list once on a start with nothing to catch up on, and again after that read fails', async () => {
    let failing = true;
    let reads = 0;
    await restoreTestAccount({
        accountMode: 'e2ee',
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(new Uint8Array(32).fill(72), 'base64url') },
        connectedSocket: true,
        physicalRequest: url => {
            if (new URL(url).pathname !== SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) return undefined;
            reads += 1;
            return Promise.resolve(failing ? Response.json({ error: 'internal' }, { status: 500 }) : jsonResponse(NOTHING_DUE));
        },
    });
    // Nothing in this test asks for a catch-up before the first read.
    await waitForHomeGovernance(() => expect(reads).toBe(1));
    if (!syncRuntime) throw new Error('Expected restored Sync');
    failing = false;
    await waitForHomeGovernance(async () => {
        await syncRuntime!.resumeSync('changes-catch-up');
        expect(reads).toBe(2);
    });
    await syncRuntime.resumeSync('changes-catch-up');
    expect(reads).toBe(2);
});

it('delivers on return only to proved Embeds and named people, once per due grant', async () => {
    const [{ Encryption }, { createSessionCreateOrLoad }] = await Promise.all([
        import('./encryption/encryption'), import('./domains/session/hostedSystemSession'),
    ]);
    const serverIdentityId = 'srv_embed_due_fixture';
    const secret = new Uint8Array(32).fill(81);
    const contentRoot = deriveAccountContentRootV2(secret);
    const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
    const writer = await Encryption.create(secret);
    const createSession = async (sessionId: string, fill: number, machineId: string | null,
        statement?: ShareStatementV1, includeOwnerMetadata = true, sealedKey: Uint8Array | null = new Uint8Array(32).fill(fill), converted = false) => {
        const dataKey = new Uint8Array(32).fill(fill);
        await writer.initializeSessions(new Map([[sessionId, dataKey]]));
        const detail = V2SessionByIdResponseSchema.parse({ session: {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }),
            encryptionMode: 'e2ee', metadataLayoutVersion: 1, agentState: null,
            metadata: await writer.getSessionEncryption(sessionId)!.encryptRaw({ v: 1, ...(statement ? { teamShareStatementV1: statement } : {}) }),
            ...(includeOwnerMetadata ? { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: { v: 1, ...(machineId ? { workspace: { machineId } } : {}),
                    ...(sealedKey ? { ...(converted ? {} : { sessionId }), sessionKeyDigest: computeSessionKeyDigestV1(sessionId, sealedKey) } : {}) },
                material: { type: 'legacy', secret }, randomBytes,
            }) } : {}),
            dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { suite: 'self', purpose: 'session' })),
        } });
        return { dataKey, detail };
    };
    const created = await createSessionCreateOrLoad({
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') },
        accountMode: 'e2ee', encryption: writer, ownDevicesOnly: true,
        accountOwnerContent: { material: { type: 'legacy', secret },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) },
        tag: 'laptop-session', metadata: { machineId: 'laptop' }, randomBytes,
        assertCurrent() {},
        async request(_path, init) {
            const body = JSON.parse(String(init.body)) as {
                preparedFinalSessionId?: string; sharedMetadata: { ciphertext: string };
                ownerMetadata: unknown; dataEncryptionKey: string;
            };
            const id = body.preparedFinalSessionId ?? 'on-chosen-machine';
            return Response.json({ created: true, session: {
                ...createPlainSessionCurrentProjectionRecordFixture({ id }),
                encryptionMode: 'e2ee', metadataLayoutVersion: 1, agentState: null,
                metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata,
                dataEncryptionKey: body.dataEncryptionKey,
            } });
        },
    });
    const machineSessionId = created.session.id;
    const machineDataKey = await writer.decryptEncryptionKey(created.session.dataEncryptionKey!, { dataKeyPurpose: 'session' });
    expect(machineDataKey).not.toBeNull();
    const person = await createReadyPerson(serverIdentityId, 'person');
    const sharedWithPerson = { v: 1, teamIds: [], accountIds: ['person'] } satisfies ShareStatementV1;
    const sessions = new Map([
        ['chosen', await createSession('chosen', 11, null)],
        [machineSessionId, { dataKey: machineDataKey, detail: { session: created.session } }],
        ['legacy-machine', await createSession('legacy-machine', 12, 'laptop', undefined, true, null)],
        ['chosen-without-owner', await createSession('chosen-without-owner', 21, null, undefined, false)],
        ['other-key', await createSession('other-key', 17, 'laptop', undefined, true, machineDataKey!)],
        // A Session converted from 0.2 names its own key and nothing more.
        ['converted', await createSession('converted', 18, 'laptop', undefined, true, new Uint8Array(32).fill(18), true)],
        ['converted-other-key', await createSession('converted-other-key', 19, 'laptop', undefined, true, machineDataKey!, true)],
        ['converted-elsewhere', await createSession('converted-elsewhere', 20, 'desktop', undefined, true, new Uint8Array(32).fill(20), true)],
        ['child-no-owner', await createSession('child-no-owner', 16, 'laptop', undefined, false)],
        ['private', await createSession('private', 13, 'desktop')],
        ['shared-with-person', await createSession('shared-with-person', 14, 'desktop', sharedWithPerson)],
        ['withdrawn', await createSession('withdrawn', 15, 'desktop', removeAccountFromShareStatementV1(sharedWithPerson, 'person') ?? undefined)],
    ]);
    const targets = { sessions: ['chosen', 'chosen-without-owner'], machines: ['laptop'] };
    const createEmbed = async (embedTokenId: string, fill: number) => {
        const recipient = await createApiTokenEmbedSessionRecipientV1(new Uint8Array(32).fill(fill));
        return { recipient, embedTokenId, recipientPublicKey: encodeBase64(recipient.publicKey, 'base64url') };
    };
    const owned = await createEmbed('73493223-0cea-4f4b-b70e-0725b2b42532', 83);
    const unproven = await createEmbed('73493223-0cea-4f4b-b70e-0725b2b42533', 84);
    const widened = await createEmbed('73493223-0cea-4f4b-b70e-0725b2b42534', 85);
    const prove = (embed: typeof owned) => signEmbedSessionRecipientBindingV2({ contentRoot, payload: {
        v: 2, homeId: serverIdentityId, accountId: ACCOUNT_ID, tokenId: embed.embedTokenId,
        recipientPublicKey: embed.recipientPublicKey, proofPublicKey: encodeBase64(new Uint8Array(32).fill(8), 'base64url'),
        grant: { ...API_TOKEN_FULL_GRANT_V1, targets, followsApprovalSettings: true }, expiresAt: null, computers: [],
    } });
    const listEmbed = (embed: typeof owned, binding: string, listedTargets: typeof targets | null) =>
        ({ embedTokenId: embed.embedTokenId, recipientPublicKey: embed.recipientPublicKey, binding, targets: listedTargets });
    const due = (sessionId: string, { embedTokenId, recipientPublicKey }: typeof owned) =>
        ({ sessionId, recipient: { kind: 'embed', embedTokenId, recipientPublicKey } });
    const page = {
        items: [
            due('chosen', owned),
            due('chosen-without-owner', owned),
            due(machineSessionId, owned),
            due('legacy-machine', owned),
            due('other-key', owned),
            due('converted', owned),
            due('converted-other-key', owned),
            due('converted-elsewhere', owned),
            due('child-no-owner', owned),
            due('private', owned),
            // A key the binding doesn't cover, under the owner's Embed ID and under another one.
            due('chosen', { ...owned, recipientPublicKey: unproven.recipientPublicKey }),
            due('chosen', unproven),
            // A real key and proof, listed with other targets than the proven ones.
            due('private', widened),
            ...['private', 'shared-with-person', 'withdrawn'].map(sessionId => ({ sessionId, recipient: { kind: 'account', directGrantId: `grant-${sessionId}`,
                accountId: 'person', currentRecipient: person } })),
        ],
        embeds: [listEmbed(owned, prove(owned), targets), listEmbed(unproven, prove(owned), targets), listEmbed(widened, prove(widened), null)],
        nextCursor: null,
    };
    const deliveries: Array<Readonly<{ sessionId: string; body: unknown }>> = [];
    let started = false;
    let dueReads = 0;
    await restoreTestAccount({
        serverIdentityId, accountMode: 'e2ee', connectedSocket: true,
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') },
        physicalRequest: (url, init) => {
            const { pathname } = new URL(url);
            if (pathname === SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) {
                if (!started) return Promise.resolve(jsonResponse(NOTHING_DUE));
                dueReads += 1;
                return Promise.resolve(jsonResponse({
                    ...page, items: page.items.filter(item => !deliveries.some(delivery => delivery.sessionId === item.sessionId)),
                }));
            }
            const delivered = /^\/v2\/sessions\/([^/]+)\/data-key\/envelopes$/u.exec(pathname);
            if (delivered && init?.method === 'PATCH') {
                deliveries.push({ sessionId: delivered[1]!, body: JSON.parse(String(init.body)) });
                return Promise.resolve(jsonResponse({ appliedCount: 1 }));
            }
            return undefined;
        },
        runtimeRequest: path => {
            const session = sessions.get(path.slice('/v2/sessions/'.length));
            return session ? jsonResponse(session.detail) : undefined;
        },
    });
    if (!syncRuntime) throw new Error('Expected restored Sync');
    await syncRuntime.resumeSync('changes-catch-up');
    started = true;
    await syncRuntime.resumeSync('socket-reconnect');
    await waitForHomeGovernance(() => expect(deliveries.length).toBeGreaterThanOrEqual(2));
    await flushHookEffects({ cycles: 20, turns: 5 });
    expect(deliveries.map(({ sessionId }) => sessionId).sort()).toEqual(['chosen', 'converted', machineSessionId, 'shared-with-person'].sort());
    const kem = await loadXWingDraft11();
    for (const { sessionId, body } of deliveries) {
        const delivery = PatchSessionDataKeyEnvelopeRequestV1Schema.parse(body);
        if (sessionId === 'shared-with-person') {
            expect(delivery.delivery).toEqual({ kind: 'account', directGrantId: 'grant-shared-with-person' });
            expect('entries' in delivery && delivery.entries.map(entry => entry.recipientAccountId)).toEqual(['person']);
            continue;
        }
        expect(delivery.delivery).toEqual({ kind: 'embed', embedTokenId: owned.embedTokenId, recipientPublicKey: owned.recipientPublicKey });
        if (!('encryptedDataKey' in delivery)) throw new Error('Expected exact Embed recipient material');
        expect(openEncryptedDataKeyEnvelopeV1({
            envelope: decodeBase64(delivery.encryptedDataKey), purpose: 'session', recipient: owned.recipient, kem,
            context: createSessionEmbedRecipientContextV1({ serverIdentityId, accountId: ACCOUNT_ID, sessionId, tokenId: owned.embedTokenId }),
        })).toEqual(sessions.get(sessionId)!.dataKey);
    }
    await syncRuntime.resumeSync('socket-reconnect');
    await waitForHomeGovernance(() => expect(dueReads).toBe(2));
    await flushHookEffects({ cycles: 20, turns: 5 });
    expect(deliveries).toHaveLength(4);
});

it.each([
    { embed: false, failure: null },
    { embed: true, failure: null },
    { embed: true, failure: 'census' },
    { embed: true, failure: 'statement' },
])('delivers current grants and renews the computer statement (Embed: $embed, failure: $failure)', async ({ embed, failure }) => {
    const [{ Encryption }, { updateCurrentAccountApiToken }] = await Promise.all([import('./encryption/encryption'), import('./api/account/apiTokens')]);
    const serverIdentityId = 'srv_limited_token_fixture';
    const tokenId = '8746a868-aaa3-4f91-bb19-ebf18fa36392';
    const secret = new Uint8Array(32).fill(87);
    const contentRoot = deriveAccountContentRootV2(secret);
    const expected = { homeId: serverIdentityId, accountId: ACCOUNT_ID, tokenId };
    const publicKey = encodeBase64((await createApiTokenEmbedSessionRecipientV1(new Uint8Array(32).fill(88))).publicKey, 'base64url');
    const storedGrant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.message.send'] },
        targets: { sessions: ['chosen'], machines: ['laptop'] }, permissionModes: ['default' as const] };
    const laptop = await createOwnMachineRowFixture({ ...expected, contentRoot, machineId: 'laptop', fill: 61 });
    const added = await createOwnMachineRowFixture({ ...expected, contentRoot, machineId: 'added-later', fill: 62 });
    const computer = ({ id: machineId, installationId, installationXWingPublicKey }: typeof laptop) => ({ machineId, installationId, installationXWingPublicKey });
    const stated = (grant: typeof storedGrant) => embed ? { ...grant, followsApprovalSettings: true as const } : grant;
    let stored = { grant: storedGrant, binding: signEmbedSessionRecipientBindingV2({ contentRoot, payload: { v: 2, ...expected,
        recipientPublicKey: publicKey, proofPublicKey: encodeBase64(new Uint8Array(32).fill(9), 'base64url'), grant: stated(storedGrant), expiresAt: null,
        computers: [computer(laptop)] } }) };
    const writer = await Encryption.create(secret);
    const person = await createReadyPerson(serverIdentityId, 'person');
    const shareStatement = { v: 1, teamIds: [], accountIds: ['person'] } satisfies ShareStatementV1;
    const directGrantId = 'grant-shared-with-person';
    const createDetail = async (sessionId: string, fill: number, statement?: ShareStatementV1) => {
        const dataKey = new Uint8Array(32).fill(fill);
        await writer.initializeSessions(new Map([[sessionId, dataKey]]));
        return V2SessionByIdResponseSchema.parse({ session: { ...createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }),
            encryptionMode: 'e2ee', metadataLayoutVersion: 1, agentState: null,
            metadata: await writer.getSessionEncryption(sessionId)!.encryptRaw({ v: 1, ...(statement ? { teamShareStatementV1: statement } : {}) }),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: { v: 1, sessionId, sessionKeyDigest: computeSessionKeyDigestV1(sessionId, dataKey),
                    workspace: { machineId: 'laptop' } }, material: { type: 'legacy', secret },
                randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) }),
            dataEncryptionKey: encodeBase64(await writer.encryptEncryptionKey(dataKey, { suite: 'self', purpose: 'session' })) } });
    };
    const sessions = new Map([
        ['chosen', await createDetail('chosen', 31)],
        ['same-computer', await createDetail('same-computer', 32)],
        ['shared-with-person', await createDetail('shared-with-person', 33, shareStatement)],
        ['withdrawn', await createDetail('withdrawn', 34, removeAccountFromShareStatementV1(shareStatement, 'person') ?? undefined)],
    ]);
    const readToken = () => ({
        tokenId, grant: stored.grant, label: { content: { t: 'plain', v: 'Script' }, recipientEnvelope: null },
        embedConfig: embed ? DEFAULT_EMBED_DRAFT.config : null, displayPrefix: 'hap_v1_8746a868', createdAt: '2026-12-20T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
        parentTokenId: null, activeChildCount: 0, hasEncryptionAccess: true, hasUnattendedTeamAccess: false,
        embedSessionRecipient: { publicKey, binding: stored.binding },
    });
    const deliveries: string[] = [];
    const directKeys: string[] = [];
    const updates: unknown[] = [];
    let passFailure = failure;
    let failed = false;
    const unavailable = () => {
        failed = true;
        return Promise.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
    };
    let started = false;
    await restoreTestAccount({
        serverIdentityId, accountMode: 'e2ee', connectedSocket: true,
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') },
        physicalRequest: (url, init) => {
            const { pathname } = new URL(url);
            if (started && pathname === '/v1/machines' && passFailure === 'census') return unavailable();
            const machines = started ? createOwnMachineReadResponseFixture([laptop, added], url, init) : null;
            if (machines) return Promise.resolve(machines);
            if (pathname === SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) {
                const recipient = { kind: 'embed', embedTokenId: tokenId, recipientPublicKey: publicKey };
                return Promise.resolve(jsonResponse(started ? {
                    items: [
                        ...['shared-with-person', 'withdrawn'].filter(id => !deliveries.includes(id)).map(sessionId => ({
                            sessionId, recipient: { kind: 'account', directGrantId, accountId: 'person', currentRecipient: person },
                        })),
                        ...['chosen', 'same-computer'].filter(id => !deliveries.includes(id)).map(sessionId => ({ sessionId, recipient })),
                    ],
                    embeds: [{ embedTokenId: tokenId, recipientPublicKey: publicKey, binding: stored.binding, targets: stored.grant.targets }], nextCursor: null,
                } : NOTHING_DUE));
            }
            const delivered = /^\/v2\/sessions\/([^/]+)\/data-key\/envelopes$/u.exec(pathname);
            if (delivered && init?.method === 'PATCH') {
                const { entries } = PatchSessionDataKeyEnvelopeRequestV1Schema.parse(JSON.parse(String(init.body))) as {
                    entries?: Array<{ encryptedDataKey: string }>;
                };
                if (delivered[1] === 'shared-with-person' && entries) directKeys.push(entries[0]!.encryptedDataKey);
                deliveries.push(delivered[1]!);
                return Promise.resolve(jsonResponse({ appliedCount: 1 }));
            }
            if (pathname === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) return Promise.resolve(jsonResponse({ tokens: [readToken()] }));
            if (pathname === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as { grant?: typeof storedGrant; embedSessionRecipientBinding?: string };
                if (passFailure === 'statement') return unavailable();
                updates.push(body);
                // The Home refuses new rules without a new statement.
                if (body.embedSessionRecipientBinding === undefined) return Promise.resolve(Response.json({ error: 'embed_session_binding_required' }, { status: 409 }));
                stored = { grant: body.grant ?? stored.grant, binding: body.embedSessionRecipientBinding };
                return Promise.resolve(jsonResponse({ apiToken: readToken() }));
            }
            return undefined;
        },
        runtimeRequest: path => {
            const session = sessions.get(path.slice('/v2/sessions/'.length));
            return session ? jsonResponse(session) : undefined;
        },
    });
    if (!syncRuntime) throw new Error('Expected restored Sync');
    await syncRuntime.resumeSync('changes-catch-up');
    started = true;
    await syncRuntime.resumeSync('socket-reconnect');
    if (failure) {
        await waitForHomeGovernance(() => expect(failed).toBe(true));
        await waitForHomeGovernance(() => expect(deliveries).toEqual(['shared-with-person']));
        // Let the first pass settle before the ordinary change catch-up consumes pending work.
        await flushHookEffects({ cycles: 20, turns: 5 });
        expect(deliveries).toEqual(['shared-with-person']);
        expect(updates).toEqual([]);
        passFailure = null;
        await syncRuntime.resumeSync('changes-catch-up');
    }
    const delivered = embed ? ['chosen', 'same-computer', 'shared-with-person'] : ['chosen', 'shared-with-person'];
    await waitForHomeGovernance(() => expect([...deliveries].sort()).toEqual(delivered));
    expect(directKeys).toHaveLength(1);
    const viewer = await Encryption.create(new Uint8Array(32).fill(91));
    // Open the delivered envelope as the reader, then open the Session's shared metadata with it.
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { deriveAccountXWingSeedV1 } = await import('@happier-dev/protocol/crypto/keyDerivation');
    const viewerKey = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(new Uint8Array(32).fill(91))));
    const key = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(directKeys[0]!), purpose: 'session', recipient: viewerKey, kem: await loadXWingDraft11() });
    expect(key).not.toBeNull();
    if (!key) throw new Error('The reader could not open the delivered key');
    await viewer.initializeSessions(new Map([['shared-with-person', key]]));
    const metadata = sessions.get('shared-with-person')!.session.metadata;
    if (typeof metadata !== 'string') throw new Error('Expected encrypted Session metadata');
    expect(await viewer.getSessionEncryption('shared-with-person')!.decryptRaw(metadata)).toMatchObject({ teamShareStatementV1: shareStatement });
    await waitForHomeGovernance(() => expect(updates).toEqual([{ tokenId, embedSessionRecipientBinding: stored.binding }]));
    const read = () => verifyEmbedSessionRecipientBindingV2({ binding: stored.binding, expected, contentRoot });
    expect(read()).toMatchObject({ grant: stated(storedGrant), computers: [computer(added), computer(laptop)] });
    await flushHookEffects({ cycles: 20, turns: 5 });
    // Another Session on the same computer isn't handed out to a limited token, and unchanged computers write nothing.
    await syncRuntime.resumeSync('socket-reconnect');
    await flushHookEffects({ cycles: 20, turns: 5 });
    expect([...deliveries].sort()).toEqual(delivered);
    expect(updates).toHaveLength(1);

    const grant = { ...storedGrant, targets: { sessions: [], machines: ['laptop'] }, permissionModes: ['default' as const, 'plan' as const] };
    await expect(updateCurrentAccountApiToken({ tokenId, grant })).resolves.toMatchObject({ apiToken: { tokenId, grant } });
    expect(read()).toMatchObject({ grant: stated(grant), computers: [computer(laptop)] });
});

it('renews the proof for a changed Embed scope, then runs the due pass without waiting for a reconnect', async () => {
    const { updateCurrentAccountApiToken } = await import('./api/account/apiTokens');
    const serverIdentityId = 'srv_embed_scope_fixture';
    const tokenId = '8746a868-aaa3-4f91-bb19-ebf18fa36391';
    const secret = new Uint8Array(32).fill(84);
    const contentRoot = deriveAccountContentRootV2(secret);
    const config = DEFAULT_EMBED_DRAFT.config;
    const buildGrant = (sessionId: string) => buildEmbedParentGrantV1({ ...DEFAULT_EMBED_DRAFT.access,
        sites: ['https://embed.example'], targets: { sessions: [sessionId], machines: [] },
    }, config);
    const storedGrant = buildGrant('previous-session');
    const grant = buildGrant('selected-session');
    const publicKey = encodeBase64((await createApiTokenEmbedSessionRecipientV1(new Uint8Array(32).fill(86))).publicKey, 'base64url');
    const expected = { homeId: serverIdentityId, accountId: ACCOUNT_ID, tokenId };
    let stored = { grant: storedGrant, binding: signEmbedSessionRecipientBindingV2({ contentRoot, payload: {
        v: 2, ...expected, recipientPublicKey: publicKey, proofPublicKey: encodeBase64(new Uint8Array(32).fill(8), 'base64url'),
        grant: { ...storedGrant, followsApprovalSettings: true }, expiresAt: null, computers: [],
    } }) };
    const readToken = () => ({
        tokenId, grant: stored.grant, label: { content: { t: 'plain', v: 'Example embed' }, recipientEnvelope: null },
        embedConfig: config, displayPrefix: 'hap_v1_8746a868', createdAt: '2026-12-20T12:00:00.000Z',
        lastUsedAt: null, expiresAt: null, parentTokenId: null, activeChildCount: 0,
        hasEncryptionAccess: true, hasUnattendedTeamAccess: false, embedSessionRecipient: { publicKey, binding: stored.binding },
    });
    const observed: string[] = [];
    await restoreTestAccount({
        serverIdentityId, accountMode: 'e2ee', connectedSocket: true,
        credentials: { token: ACCOUNT_TOKEN, secret: encodeBase64(secret, 'base64url') },
        physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            if (path === SESSION_DATA_KEY_ENVELOPE_DUE_PATH_V1) {
                observed.push('due');
                return Promise.resolve(jsonResponse(NOTHING_DUE));
            }
            if (path === '/v1/machines') return Promise.resolve(jsonResponse([]));
            if (path === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1) return Promise.resolve(jsonResponse({ tokens: [readToken()] }));
            if (path === ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as { grant: typeof grant; embedSessionRecipientBinding?: string };
                // The Home refuses new targets without a new proof.
                if (body.embedSessionRecipientBinding === undefined) {
                    observed.push('refused');
                    return Promise.resolve(Response.json({ error: 'embed_session_binding_required' }, { status: 409 }));
                }
                observed.push('saved');
                stored = { grant: body.grant, binding: body.embedSessionRecipientBinding };
                return Promise.resolve(jsonResponse({ apiToken: readToken() }));
            }
            return undefined;
        },
    });
    if (!syncRuntime) throw new Error('Expected restored Sync');
    await syncRuntime.resumeSync('changes-catch-up');
    await waitForHomeGovernance(() => expect(observed).toEqual(['due']));

    await expect(updateCurrentAccountApiToken({ tokenId, grant })).resolves.toMatchObject({ apiToken: { tokenId, grant } });
    expect(verifyEmbedSessionRecipientBindingV2({ binding: stored.binding, expected, contentRoot }))
        .toMatchObject({ grant: { ...grant, followsApprovalSettings: true } });
    await waitForHomeGovernance(() => expect(observed).toEqual(['due', 'refused', 'saved', 'due']));
});
