import { encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { logger } from "@/utils/logging/log";

import { db } from "@/storage/db";
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    encodePlainArtifactStoredContent,
    sealEncryptedDataKeyEnvelopeV1,
} from "@happier-dev/protocol";
import { ArtifactCreateHttpResponseV1Schema, ArtifactHttpReadV1Schema, ArtifactReadBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import {
    ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema,
} from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import tweetnacl from 'tweetnacl';
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { artifactsRoutes } from "./artifactsRoutes";
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1, encodeArtifactUploadFrameV1 } from '@happier-dev/transfers';
import { registerArtifactUploadRoutes } from './registerArtifactUploadRoutes';
import { artifactUpdateHandler } from '@/app/api/socket/artifactUpdateHandler';
import { createFakeSocket, getSocketHandler } from '../../testkit/socketHarness';
import { derivePrivateArtifactSourceIdV1, makeOwnedLibraryArtifactIdV1 } from '@happier-dev/protocol/artifacts/idScope';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { inReadSnapshot } from '@/storage/inTx';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { buildEncryptedArtifactCreateRequestForCliAccessKey } from '../../../../../../../packages/tests/src/testkit/artifactApi';
import { ASSIGNMENT_FIX_STARTER_KEY_V1, WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { WorkflowDefinitionArtifactBodyV1Schema, WorkflowDefinitionArtifactHeaderV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { initEncrypt } from '@/modules/encrypt';
import { randomUUID } from 'node:crypto';


const { emitUpdate, randomKeyNaked } =
    vi.hoisted(() => ({
        emitUpdate: vi.fn(),
        randomKeyNaked: vi.fn(() => "upd-id"),
    }));

// Keep the barrel and payload builders real: their import graph reaches the
// barrel again, so an async barrel mock would await its own unresolved factory.
vi.mock("@/app/events/connectionEventRouter", () => ({ eventRouter: { emitUpdate } }));

vi.mock("@/utils/keys/randomKeyNaked", () => ({ randomKeyNaked }));

describe("artifactsRoutes (AccountChange integration)", () => {
    let harness: LightSqliteHarness;
    const currentStoredContentHeaders = {
        "x-happier-account-stored-content-protocol": String(
            CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        ),
    };

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-artifacts-changes-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        harness.resetEnv();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.accountPluginUiArtifact.deleteMany(),
            () => db.accountPluginRelease.deleteMany(),
            () => db.artifact.deleteMany(),
            () => db.repeatKey.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedAccount() {
        return await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
    }

    async function seedArtifactWriter(
        mode: 'plain' | 'e2ee',
        purpose: Parameters<typeof sealAccountRecipientDataKey>[0]['purpose'] = 'artifact',
    ) {
        if (mode === 'plain') {
            const account = await db.account.create({ data: { encryptionMode: 'plain' } });
            return { id: account.id, tokenEpoch: account.tokenEpoch, createContent: async () => ({
                envelope: { dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER },
                encode: encodePlainArtifactStoredContent,
            }) };
        }
        const owner = await createRotatedE2eeAccount();
        try {
            const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId]));
            const recipient = recipients.get(owner.accountId)?.recipient;
            if (!recipient) throw new Error('Artifact fixture requires an enrolled Account recipient');
            return { id: owner.accountId, tokenEpoch: owner.tokenEpoch, createContent: async () => {
                const dataKey = tweetnacl.randomBytes(32);
                const wrapped = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
                    purpose, dataKey, randomBytes: tweetnacl.randomBytes });
                return {
                    envelope: { dataEncryptionKey: wrapped.encryptedDataKey,
                        expectedOwnerContentPublicKeyFingerprint: recipient.bindingFingerprint },
                    encode: async (value: unknown) => Buffer.from(await sealSessionDataKeyBundleV0(value, dataKey)).toString('base64'),
                };
            } };
        } finally {
            owner.retiredContent.secretKey.fill(0);
            owner.currentRecipient.secretKey.fill(0);
            owner.rotatedRoot.fill(0);
        }
    }

    const workflowAccountModes: readonly ('plain' | 'e2ee')[] = ['plain', 'e2ee'];
    it.each(workflowAccountModes)('accepts a new %s Workflow at its reserved Artifact ID after deletion', async mode => {
        const owner = await seedArtifactWriter(mode);
        const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === ASSIGNMENT_FIX_STARTER_KEY_V1);
        if (!starter) throw new Error('Artifact fixture requires the assignment Workflow');
        const source = JSON.stringify(['workflow-starter', owner.id, starter.key]);
        const id = mode === 'plain' ? derivePrivateArtifactSourceIdV1(source, null)
            : makeOwnedLibraryArtifactIdV1(tweetnacl.randomBytes(32), [owner.id, source]);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id, ...currentStoredContentHeaders };
            const url = `/v1/artifacts/${id}`;
            const create = async (title: string) => {
                const { envelope, encode } = await owner.createContent();
                const kind = WORKFLOW_DEFINITION_ARTIFACT_KIND_V1;
                const header = WorkflowDefinitionArtifactHeaderV1Schema.parse({
                    kind, definitionId: id, metadata: { title }, revision: { headerVersion: 1, bodyVersion: 1 },
                });
                return await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                    id, kind: deriveArtifactStoredKindV1(header), header: await encode(header),
                    body: await encode({ body: JSON.stringify(WorkflowDefinitionArtifactBodyV1Schema.parse({
                        kind, definition: starter.definition,
                    })) }),
                    ...envelope,
                } });
            };
            const first = await create('First');
            expect(first.statusCode, first.body).toBe(200);
            const deleted = await app.inject({ method: 'DELETE', url, headers });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(404);

            const attempts = await Promise.all([create('Replacement'), create('Other title')]);
            const receipts = attempts.map(response => {
                expect(response.statusCode, response.body).toBe(200);
                return ArtifactCreateHttpResponseV1Schema.parse(response.json());
            });
            expect(receipts.map(receipt => receipt.created).sort()).toEqual([false, true]);
            const replacement = await app.inject({ method: 'GET', url, headers });
            expect(replacement.statusCode, replacement.body).toBe(200);
            const artifact = ArtifactHttpReadV1Schema.parse(replacement.json());
            expect(artifact).toMatchObject({ id, headerVersion: 1, bodyVersion: 1 });
            for (const receipt of receipts) expect(receipt.header).toBe(artifact.header);
        });
    });

    it.each(['plain', 'e2ee'] as const)('batch reads selected %s details with the canonical recipient census and refuses foreign rows', async mode => {
        const owner = await db.account.create({ data: { name: 'Maya Rowan', username: 'different-handle', encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const outsider = await seedAccount();
        const ids = ['77777777-7777-4777-8777-777777777771', '77777777-7777-4777-8777-777777777772'];
        for (const id of ids) await db.artifact.create({ data: { id, accountId: owner.id,
            header: Buffer.from(mode === 'plain' ? encodePlainArtifactStoredContent({ title: id }) : 'opaque-header', mode === 'plain' ? 'base64' : 'utf8'),
            body: Buffer.from(mode === 'plain' ? encodePlainArtifactStoredContent({ body: id }) : 'opaque-body', mode === 'plain' ? 'base64' : 'utf8'),
            dataEncryptionKey: mode === 'plain' ? Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64')
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes })),
            headerVersion: 1, bodyVersion: 1, seq: 1 } });
        await withAuthenticatedTestApp(app => artifactsRoutes(app), async app => {
            const headers = { 'x-test-user-id': owner.id };
            const exact = await app.inject({ method: 'GET', url: `/v1/artifacts/${ids[0]}`, headers });
            expect(exact.statusCode).toBe(200);
            expect(exact.json()).toMatchObject({ ownerAccountId: owner.id, ownerDisplayName: 'Maya Rowan' });
            const selected = await app.inject({ method: 'POST', url: '/v1/artifacts/read', headers,
                payload: { artifactIds: [ids[0], ids[1], 'missing'] } });
            expect(selected.statusCode).toBe(200);
            expect(ArtifactReadBatchResponseV1Schema.parse(selected.json()).items).toEqual([
                { artifactId: ids[0], ok: true, artifact: exact.json(), recipientCensus: mode === 'plain' ? null : expect.any(Object) },
                { artifactId: ids[1], ok: true, artifact: expect.objectContaining({ id: ids[1] }),
                    recipientCensus: mode === 'plain' ? null : expect.any(Object) },
                { artifactId: 'missing', ok: false, error: 'artifact_not_found', status: 404, retryable: false },
            ]);
            if (mode === 'e2ee') {
                const census = await app.inject({ method: 'GET', url: `/v1/artifacts/${ids[0]}/access/recipients`, headers });
                expect(selected.json().items[0].recipientCensus).toEqual(census.json());
            }
            await db.account.update({ where: { id: owner.id }, data: { name: null, username: 'owner-handle' } });
            const unnamed = await app.inject({ method: 'GET', url: `/v1/artifacts/${ids[0]}`, headers });
            expect(unnamed.json().ownerDisplayName).toBe('owner-handle');
            await db.account.update({ where: { id: owner.id }, data: { username: null } });
            const unknown = await app.inject({ method: 'GET', url: `/v1/artifacts/${ids[0]}`, headers });
            expect(unknown.json().ownerDisplayName).toBeNull();
            const denied = await app.inject({ method: 'POST', url: '/v1/artifacts/read', headers: { 'x-test-user-id': outsider.id },
                payload: { artifactIds: ids } });
            expect(denied.statusCode).toBe(200);
            expect(denied.json().items).toEqual(ids.map(artifactId => ({ artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false })));
            const invalid = await app.inject({ method: 'POST', url: '/v1/artifacts/read', headers,
                payload: { artifactIds: [ids[0]], includeBody: true } });
            expect(invalid.statusCode).toBe(400);
        });
    });

    it.each(['plain', 'e2ee'] as const)('reads a retained %s inventory without database round trips growing per Artifact', async mode => {
        const owner = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        // The live failing batch had 500 documents; this is a workload, not a new product limit.
        const ids = Array.from({ length: 500 }, () => crypto.randomUUID());
        const key = mode === 'plain' ? Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64')
            : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes }));
        await db.artifact.createMany({ data: ids.map(id => ({ id, accountId: owner.id,
            header: Buffer.from(mode === 'plain' ? encodePlainArtifactStoredContent({ title: id }) : 'opaque-header', mode === 'plain' ? 'base64' : 'utf8'),
            body: Buffer.from(mode === 'plain' ? encodePlainArtifactStoredContent({ body: id }) : 'opaque-body', mode === 'plain' ? 'base64' : 'utf8'),
            dataEncryptionKey: key, headerVersion: 1, bodyVersion: 1, seq: 1 })) });
        let roundTrips = 0;
        const stopObserving = observeSqliteRequests({ before: () => { roundTrips += 1; } });
        try {
            await withAuthenticatedTestApp(app => artifactsRoutes(app), async app => {
                const read = async (artifactIds: string[]) => {
                    roundTrips = 0;
                    const response = await app.inject({ method: 'POST', url: '/v1/artifacts/read',
                        headers: { 'x-test-user-id': owner.id }, payload: { artifactIds } });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json().items).toHaveLength(artifactIds.length);
                    expect(response.json().items.every((item: { ok: boolean }) => item.ok)).toBe(true);
                    return roundTrips;
                };
                const single = await read(ids.slice(0, 1));
                expect(single).toBeGreaterThan(0);
                expect(await read(ids)).toBe(single);
            });
        } finally {
            stopObserving();
        }
    });

    // A batch read admits once inside its capture snapshot. Access, mode, key and census
    // changes take effect at the next request (owner ruling 2026-10-29), not mid-request.
    it.each(['grant', 'mode', 'recipient-key', 'census'] as const)('admits the next batch read against the current %s', async change => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const viewer = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const late = await db.account.create({ data: { id: `0-${crypto.randomUUID()}`,
            encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const id = crypto.randomUUID();
        const dataKey = tweetnacl.randomBytes(32);
        const wrap = (publicKey: Uint8Array) => new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey,
            recipientPublicKey: publicKey, randomBytes: tweetnacl.randomBytes }));
        await db.artifact.create({ data: { id, accountId: owner.id, header: Buffer.from('opaque header'), body: Buffer.from('opaque body'),
            dataEncryptionKey: wrap(owner.contentPublicKey!), headerVersion: 1, bodyVersion: 1 } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id } });
        const { computeContentPublicKeyFingerprint } = await import('@happier-dev/protocol');
        // Batch capture includes other recipients' envelopes. Admission must select the caller's tuple.
        await db.artifactKeyEnvelope.create({ data: { artifactId: id, recipientAccountId: late.id,
            encryptedDataKey: wrap(late.contentPublicKey!), recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(late.contentPublicKey!) } });
        await db.artifactKeyEnvelope.create({ data: { artifactId: id, recipientAccountId: viewer.id,
            encryptedDataKey: wrap(viewer.contentPublicKey!), recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(viewer.contentPublicKey!) } });
        await withAuthenticatedTestApp(app => artifactsRoutes(app), async app => {
            const request = () => app.inject({ method: 'POST', url: '/v1/artifacts/read',
                headers: { 'x-test-user-id': viewer.id }, payload: { artifactIds: [id] } });
            expect((await request()).json().items[0].ok).toBe(true);
            if (change === 'grant') await db.artifactGrant.deleteMany({ where: { principalKind: 'account', artifactId: id, accountId: viewer.id } });
            if (change === 'mode') await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'plain' } });
            if (change === 'recipient-key') await db.account.update({ where: { id: viewer.id }, data: createSignedAccountContentBinding() });
            if (change === 'census') await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: late.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
            const response = await request();
            expect(response.statusCode, response.body).toBe(200);
            if (change === 'census') {
                const [item] = response.json().items;
                expect(item.ok).toBe(true);
                expect(item.recipientCensus.recipients.map((recipient: { recipientAccountId: string }) => recipient.recipientAccountId))
                    .toContain(late.id);
                return;
            }
            expect(response.json().items).toEqual([{ artifactId: id, ok: false,
                error: change === 'grant' ? 'artifact_not_found' : 'artifact_content_unavailable',
                status: change === 'grant' ? 404 : 409, retryable: false }]);
        });
    });

    it('writes and edits a plain Team Artifact under its stable owner', async () => {
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = 'server_sealed';
        const creator = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Artifact collaborators' } });
        await db.teamMembership.createMany({ data: [creator, editor].map(account => ({
            teamId: team.id, accountId: account.id, role: 'admin',
        })) });
        const id = crypto.randomUUID();
        const owner = { kind: 'team', teamId: team.id };
        const header = encodePlainArtifactStoredContent({ title: 'Team note' });
        const body = encodePlainArtifactStoredContent({ body: 'Original' });
        const nextBody = encodePlainArtifactStoredContent({ body: 'Updated' });
        const auth = (accountId: string) => ({ 'x-test-user-id': accountId, ...currentStoredContentHeaders });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const create = (accountId: string, artifactId: string, ownership: typeof owner | undefined) => app.inject({
                method: 'POST', url: '/v1/artifacts', headers: auth(accountId),
                payload: { id: artifactId, ...(ownership && { owner: ownership }), header, body,
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER },
            });
            const personal = await create(editor.id, crypto.randomUUID(), undefined);
            expect(personal.statusCode, personal.body).toBe(200);
            const forbidden = await create(outsider.id, crypto.randomUUID(), owner);
            expect(forbidden.statusCode, forbidden.body).toBe(403);
            const written = await create(creator.id, id, owner);
            expect(written.statusCode, written.body).toBe(200);
            expect(written.json()).toMatchObject({ id, owner, body });
            const persisted = await db.artifact.findUniqueOrThrow({ where: { id },
                select: { accountId: true, ownerTeamId: true, teamEncryptionMode: true, body: true },
            });
            expect(persisted).toMatchObject({ accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'plain' });
            expect(JSON.parse(Buffer.from(persisted.body).toString('utf8'))).toMatchObject({ t: 'sealed_v1' });
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: creator.id } });
            await db.account.delete({ where: { id: creator.id } });
            const read = () => app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: auth(editor.id) });
            expect((await read()).json()).toMatchObject({ id, owner, body, bodyVersion: 1 });
            const update = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: auth(editor.id),
                payload: { body: nextBody, expectedBodyVersion: 1 } });
            expect(update.statusCode, update.body).toBe(200);
            expect((await read()).json()).toMatchObject({ id, owner, body: nextBody, bodyVersion: 2 });
            const history = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/revisions/1`, headers: auth(editor.id) });
            expect(history.statusCode, history.body).toBe(200);
            expect(history.json()).toMatchObject({ bodyVersion: 1, body });
            const removed = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}`, headers: auth(editor.id) });
            expect(removed.statusCode, removed.body).toBe(200);
            expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
        });
    });

    it('keeps an approval request with one Account: a Team can neither create nor turn an item into one', async () => {
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Release team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: 'admin' } });
        const headers = { 'x-test-user-id': manager.id, ...currentStoredContentHeaders };
        const ask = encodePlainArtifactStoredContent({ v: 1, kind: 'approval_request.v1', title: 'Delete the release', approvalStatus: 'open' });
        const body = encodePlainArtifactStoredContent({ body: 'Delete the release' });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const create = async (header: string, owner?: Readonly<{ kind: 'team'; teamId: string }>) => {
                const id = crypto.randomUUID();
                return { id, response: await app.inject({ method: 'POST', url: '/v1/artifacts', headers,
                    payload: { id, ...(owner && { owner }), header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } }) };
            };
            const owner = { kind: 'team' as const, teamId: team.id };
            expect((await create(ask)).response.statusCode).toBe(200);
            const refused = await create(ask, owner);
            expect(refused.response.statusCode, refused.response.body).toBe(403);
            expect(await db.artifact.findUnique({ where: { id: refused.id } })).toBeNull();
            const note = await create(encodePlainArtifactStoredContent({ title: 'Team note' }), owner);
            expect(note.response.statusCode, note.response.body).toBe(200);
            const turned = await app.inject({ method: 'POST', url: `/v1/artifacts/${note.id}`, headers,
                payload: { header: ask, expectedHeaderVersion: 1 } });
            expect(turned.statusCode, turned.body).toBe(403);
            expect((await db.artifact.findUniqueOrThrow({ where: { id: note.id } })).headerVersion).toBe(1);
        });
    });

    it('preserves exact-read refusal status and retry classification for owners and granted callers', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = '77777777-7777-4777-8777-777777777773';
        await db.artifact.create({ data: { id, accountId: owner.id,
            header: Buffer.from(encodePlainArtifactStoredContent({ title: 'Profile', kind: 'launch-profile.v1' }), 'base64'),
            body: Buffer.from('unreadable stored body'), dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
            headerVersion: 1, bodyVersion: 1, seq: 1 } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: recipient.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        await withAuthenticatedTestApp(app => artifactsRoutes(app), async app => {
            for (const caller of [owner, recipient]) {
                const headers = { 'x-test-user-id': caller.id };
                const exact = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers });
                expect(exact.statusCode).toBe(caller.id === owner.id ? 500 : 409);
                const batch = await app.inject({ method: 'POST', url: '/v1/artifacts/read', headers,
                    payload: { artifactIds: [id] } });
                expect(batch.statusCode).toBe(200);
                expect(batch.json().items).toEqual([{ artifactId: id, ok: false, error: 'artifact_content_unavailable',
                    status: exact.statusCode, retryable: caller.id === owner.id }]);
            }
        });
    });

    it.each(['plain', 'e2ee'] as const)('opens a shared %s Workflow for a Plain Account only when its content is readable', async mode => {
        const owner = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const recipient = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const header = { kind: 'workflow-definition.v1', definitionId: id,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' } };
        const body = { kind: header.kind, definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'review', document: { text: 'Review the draft', references: [], attachments: [] },
        }] } };
        const data = (value: unknown) => mode === 'plain' ? Buffer.from(encodePlainArtifactStoredContent(value), 'base64') : Buffer.from('opaque');
        await db.artifact.create({ data: { id, accountId: owner.id, kind: deriveArtifactStoredKindV1(header),
            header: data(header), body: data({ body: JSON.stringify(body) }), dataEncryptionKey: mode === 'plain'
                ? Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64')
                : new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes })),
            headerVersion: 1, bodyVersion: 1, seq: 1 } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: recipient.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const read = () => app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: { 'x-test-user-id': recipient.id } });
            const response = await read();
            if (mode === 'plain') {
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ encryptionMode: 'plain', ownerAccountId: owner.id, access: 'view',
                    header: data(header).toString('base64'), body: data({ body: JSON.stringify(body) }).toString('base64') });
            } else {
                expect(response.statusCode).toBe(409);
                expect(response.json()).toEqual({ error: 'recipient_key_unavailable', reason: 'plain_account' });
            }
            await db.artifactGrant.deleteMany({ where: { artifactId: id } });
            expect((await read()).statusCode).toBe(404);
        });
    });

    async function assertArtifactChange(accountId: string, artifactId: string, deleted = false, artifactKind?: string) {
        const [account, change] = await Promise.all([
            db.account.findUniqueOrThrow({ where: { id: accountId }, select: { seq: true } }),
            db.accountChange.findUniqueOrThrow({ where: {
                accountId_kind_entityId: { accountId, kind: "artifact", entityId: artifactId },
            } }),
        ]);
        expect(change).toMatchObject({ accountId, kind: "artifact", entityId: artifactId,
            artifactId: deleted ? null : artifactId, cursor: account.seq });
        expect(account.seq).toBeGreaterThan(0);
        expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({ userId: accountId,
            payload: expect.objectContaining({ seq: account.seq, body: {
                t: "account-change", changeKinds: ["artifact"], entityIds: [artifactId],
                ...(artifactKind === undefined ? {} : { artifactKinds: [artifactKind] }),
            } }),
            recipientFilter: { type: "account-stored-content-v3" },
        }));
        return account.seq;
    }

    it('creates Artifact content and provenance for the exact current Account recipient', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 231 });
        const foreign = await createRotatedE2eeAccount({ seed: 232 });
        const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId, foreign.accountId]));
        const current = recipients.get(owner.accountId)!.recipient;
        const id = crypto.randomUUID();
        const header = { title: 'Private note' };
        const contentKey = new Uint8Array(32).fill(71);
        const provenanceKey = new Uint8Array(32).fill(72);
        const encode = async (value: unknown, key: Uint8Array) =>
            Buffer.from(await sealSessionDataKeyBundleV0(value, key)).toString('base64');
        const ownerEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: current },
            purpose: 'artifact', dataKey: contentKey, randomBytes: tweetnacl.randomBytes });
        const privateEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: current },
            purpose: 'artifact-provenance', dataKey: provenanceKey, randomBytes: tweetnacl.randomBytes });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const payload = {
                id, kind: deriveArtifactStoredKindV1(header), header: await encode(header, contentKey),
                body: await encode({ body: 'Private note body' }, contentKey),
                dataEncryptionKey: ownerEnvelope.encryptedDataKey,
                provenance: encodeArtifactRevisionDetailsFrameV1('e2ee', { managers: { t: 'encrypted',
                    c: await encode({ v: 1, artifactId: id, bodyVersion: 1, part: 'managers', facts: {} }, provenanceKey) } }),
                provenanceDataEncryptionKey: privateEnvelope.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: current.bindingFingerprint,
            };
            const headers = { 'x-test-user-id': owner.accountId, ...currentStoredContentHeaders };
            const create = (override: Partial<typeof payload> = {}) => app.inject({ method: 'POST', url: '/v1/artifacts',
                headers, payload: { ...payload, ...override } });
            const written = await create();
            expect(written.statusCode, written.body).toBe(200);
            const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json()).toMatchObject({ dataEncryptionKey: ownerEnvelope.encryptedDataKey,
                provenanceDataEncryptionKey: privateEnvelope.encryptedDataKey });
            const refusedId = crypto.randomUUID();
            const stale = await create({ id: refusedId,
                expectedOwnerContentPublicKeyFingerprint: recipients.get(foreign.accountId)!.recipient.bindingFingerprint });
            expect(stale.statusCode, stale.body).toBe(400);
            expect(await db.artifact.findUnique({ where: { id: refusedId } })).toBeNull();
        });
    });

    it('admits the Composer approval fixture sealed to the current Account recipient', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 230 });
        const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [owner.accountId]));
        const current = recipients.get(owner.accountId)!.recipient;
        const id = crypto.randomUUID();
        const fixture = {
            artifactId: id,
            cliAccessKey: { token: 'fixture', encryption: {
                publicKey: Buffer.from(owner.retiredContent.publicKey).toString('base64'),
                machineKey: Buffer.from(owner.retiredContent.secretKey).toString('base64'),
            } },
            accountRecipient: { recipient: current, kem: await loadXWingDraft11() },
            headerJson: { v: 1, kind: 'approval_request.v1', title: 'Set session title',
                approvalStatus: 'open', actionId: 'session.title.set' },
            bodyJson: { body: JSON.stringify({ v: 1, status: 'open', actionId: 'session.title.set' }) },
        };
        try {
            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const headers = { 'x-test-user-id': owner.accountId };
                const legacyPayload = buildEncryptedArtifactCreateRequestForCliAccessKey({ ...fixture, accountRecipient: undefined });
                const refused = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: legacyPayload });
                expect(refused.statusCode, refused.body).toBe(400);
                expect(refused.json()).toEqual({ error: 'Invalid parameters' });
                expect(await db.artifact.findUnique({ where: { id } })).toBeNull();

                const payload = buildEncryptedArtifactCreateRequestForCliAccessKey(fixture);
                const written = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload });
                expect(written.statusCode, written.body).toBe(200);
                expect(written.json()).toMatchObject({ id });
                expect(await db.artifact.findUnique({ where: { id } })).not.toBeNull();
            });
        } finally {
            owner.retiredContent.secretKey.fill(0);
            owner.currentRecipient.secretKey.fill(0);
            owner.rotatedRoot.fill(0);
        }
    });

    it.each(['http', 'socket'] as const)('announces the same kind that a read returns for a new encrypted Inbox notice created over %s', async transport => {
        const account = await seedArtifactWriter('e2ee', 'account-notice');
        const id = randomUUID();
        const content = AccountNoticeArtifactBodyV1Schema.parse({
            v: 1, type: 'update', resolved: false, body: 'A new result is ready',
            source: { kind: 'host', topic: 'notify_me', actionRequestId: id },
        });
        const header = AccountNoticeArtifactHeaderV1Schema.parse({
            ...content, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, title: 'Result ready', status: 'open',
        });
        const { envelope, encode } = await account.createContent();
        const payload = {
            id, kind: deriveArtifactStoredKindV1(header), header: await encode(header),
            body: await encode({ body: JSON.stringify(content) }), ...envelope,
        };
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': account.id, ...currentStoredContentHeaders };
            if (transport === 'http') {
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload });
                expect(created.statusCode).toBe(200);
                expect(created.json()).toMatchObject({ id, created: true });
            } else {
                const socket = createFakeSocket({ data: { userId: account.id, authTokenKind: 'account',
                    authAuthority: 'present_user', tokenEpoch: account.tokenEpoch } });
                artifactUpdateHandler(account.id, socket as unknown as Parameters<typeof artifactUpdateHandler>[1]);
                const ack = vi.fn();
                await getSocketHandler(socket, 'artifact-create')(payload, ack);
                expect(ack).toHaveBeenCalledWith(expect.objectContaining({ result: 'success', created: true }));
            }

            const events = emitUpdate.mock.calls
                .filter(([event]) => event.payload.body.t === 'new-artifact' && event.payload.body.artifactId === id);
            expect(events).toHaveLength(1);
            const announcement = events[0]![0];
            expect(announcement).toMatchObject({ userId: account.id, recipientFilter: { type: 'user-scoped-only' } });

            const read = await app.inject({ method: 'POST', url: '/v1/artifacts/read', headers,
                payload: { artifactIds: [id] } });
            expect(read.statusCode).toBe(200);
            const row = ArtifactReadBatchResponseV1Schema.parse(read.json()).items[0];
            if (!row?.ok) throw new Error('Expected to read the new notice');
            expect(row.artifact.kindHint).toBe(ACCOUNT_NOTICE_ARTIFACT_KIND_V1);
            expect(UpdateContainerSchema.parse(announcement.payload).body).toHaveProperty('kindHint', row.artifact.kindHint);
        });
    });

    // Q1 theme delivery: inactive clients receive the existing bodyless change,
    // while the writer's acknowledgement and ordinary document events stay intact.
    it.each([
        ['plain', 'http'], ['e2ee', 'http'], ['plain', 'socket'], ['e2ee', 'socket'],
    ] as const)('publishes bodyless theme changes over %s Account %s mutations without changing document delivery', async (mode, transport) => {
        const account = await seedArtifactWriter(mode);
        const socket = createFakeSocket({ data: { userId: account.id, authTokenKind: 'account',
            authAuthority: 'present_user', tokenEpoch: account.tokenEpoch } });
        artifactUpdateHandler(account.id, socket as unknown as Parameters<typeof artifactUpdateHandler>[1]);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            for (const kind of ['theme_profile.v1', 'ordinary-document.v1']) {
                const id = crypto.randomUUID();
                const header = { title: 'Saved item', kind };
                const { encode, envelope } = await account.createContent();
                const payload = { id, kind: deriveArtifactStoredKindV1(header), header: await encode(header),
                    body: await encode({ body: 'private CSS content' }), ...envelope };
                emitUpdate.mockClear();
                if (transport === 'http') {
                    const response = await app.inject({ method: 'POST', url: '/v1/artifacts',
                        headers: { 'x-test-user-id': account.id }, payload });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ id, headerVersion: 1, bodyVersion: 1 });
                } else {
                    const callback = vi.fn();
                    await getSocketHandler(socket, 'artifact-create')(payload, callback);
                    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ result: 'success',
                        artifact: expect.objectContaining({ id, headerVersion: 1, bodyVersion: 1 }) }));
                }
                await assertArtifactChange(account.id, id, false, payload.kind);
                const legacyEvents = () => emitUpdate.mock.calls.filter(([event]) =>
                    event.payload.body.t === 'new-artifact' || event.payload.body.t === 'update-artifact');
                expect(legacyEvents()).toHaveLength(kind === 'theme_profile.v1' ? 0 : 1);

                emitUpdate.mockClear();
                const body = await encode({ body: 'revised private CSS content' });
                // A body-only update must consume the admitted stored kind.
                if (transport === 'http') {
                    const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`,
                        headers: { 'x-test-user-id': account.id }, payload: { body, expectedHeaderVersion: 1, expectedBodyVersion: 1 } });
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ success: true, bodyVersion: 2 });
                } else {
                    const callback = vi.fn();
                    await getSocketHandler(socket, 'artifact-update')({ artifactId: id, expectedHeaderVersion: 1,
                        body: { data: body, expectedVersion: 1 } }, callback);
                    expect(callback).toHaveBeenCalledWith(expect.objectContaining({ result: 'success',
                        body: { data: body, version: 2 } }));
                }
                await assertArtifactChange(account.id, id, false, payload.kind);
                expect(legacyEvents()).toHaveLength(kind === 'theme_profile.v1' ? 0 : 1);
                const stored = await db.artifact.findUniqueOrThrow({ where: { id } });
                expect(stored.bodyVersion).toBe(2);
            }
        });
    });

    it("bounds artifact listing with an explicit limit query", async () => {
        const account = await seedAccount();
        for (const index of [1, 2, 3]) {
            await db.artifact.create({
                data: {
                    id: `44444444-4444-4444-8444-44444444444${index}`,
                    accountId: account.id,
                    header: Buffer.from(`head-${index}`),
                    headerVersion: 1,
                    body: Buffer.from(`body-${index}`),
                    bodyVersion: 1,
                    dataEncryptionKey: Buffer.from(`key-${index}`),
                    seq: index,
                },
            });
        }

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "GET",
                    url: "/v1/artifacts?limit=2",
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toHaveLength(2);
                expect(res.json()[0]).not.toHaveProperty('body');
                const full = await app.inject({
                    method: 'GET', url: '/v1/artifacts?limit=2&includeBody=true',
                    headers: { 'x-test-user-id': account.id },
                });
                expect(full.statusCode).toBe(200);
                expect(full.json()).toHaveLength(2);
                expect(full.json()[0]).toMatchObject({ bodyVersion: 1, body: expect.any(String) });
            },
        );
    });

    it("pages Artifact headers with an opaque keyset cursor", async () => {
        const account = await seedAccount();
        for (const index of [1, 2, 3]) {
            await db.artifact.create({ data: {
                id: `66666666-6666-4666-8666-66666666666${index}`, accountId: account.id,
                header: Buffer.from(`head-${index}`), headerVersion: 1, body: Buffer.from(`body-${index}`),
                bodyVersion: 1, dataEncryptionKey: Buffer.from(`key-${index}`), seq: index,
            } });
        }
        await withAuthenticatedTestApp((app) => artifactsRoutes(app as any), async (app) => {
            const first = await app.inject({ method: "GET", url: "/v1/artifacts?limit=2", headers: { "x-test-user-id": account.id } });
            const rows = first.json();
            const cursor = Buffer.from(JSON.stringify({ updatedAt: rows[1].updatedAt, id: rows[1].id })).toString("base64url");
            const second = await app.inject({ method: "GET", url: `/v1/artifacts?limit=2&cursor=${cursor}`, headers: { "x-test-user-id": account.id } });
            expect(second.statusCode).toBe(200);
            expect(second.json()).toHaveLength(1);
            expect(new Set([...rows, ...second.json()].map((row) => row.id)).size).toBe(3);
        });
    });

    it("uses a bounded default when artifact listing omits limit", async () => {
        const account = await seedAccount();
        for (let index = 0; index < 550; index += 1) {
            await db.artifact.create({
                data: {
                    id: `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`,
                    accountId: account.id,
                    header: Buffer.from(`head-${index}`),
                    headerVersion: 1,
                    body: Buffer.from(`body-${index}`),
                    bodyVersion: 1,
                    dataEncryptionKey: Buffer.from(`key-${index}`),
                    seq: index,
                },
            });
        }

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "GET",
                    url: "/v1/artifacts",
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toHaveLength(500);
            },
        );
    });

    it("keeps either classified plugin archive out of generic Artifact list and direct-read surfaces", async () => {
        const account = await seedAccount();
        const documentArtifactId = "c1111111-1111-4111-8111-111111111111";
        const pluginUiArtifactId = "c2222222-2222-4222-8222-222222222222";
        const packageAssetArtifactId = "c3333333-3333-4333-8333-333333333333";
        const pluginId = "com.acme.fixture";

        await db.artifact.createMany({
            data: [
                {
                    id: documentArtifactId,
                    accountId: account.id,
                    header: Buffer.from("document-header"),
                    headerVersion: 1,
                    body: Buffer.from("document-body"),
                    bodyVersion: 1,
                    dataEncryptionKey: Buffer.from("document-key"),
                    seq: 0,
                },
                {
                    id: pluginUiArtifactId,
                    accountId: account.id,
                    header: Buffer.from("plugin-ui-header"),
                    headerVersion: 1,
                    body: Buffer.from("plugin-ui-body"),
                    bodyVersion: 1,
                    dataEncryptionKey: Buffer.from("plugin-ui-key"),
                    seq: 0,
                },
                {
                    id: packageAssetArtifactId,
                    accountId: account.id,
                    header: Buffer.from("plugin-package-header"),
                    headerVersion: 1,
                    body: Buffer.from("plugin-package-body"),
                    bodyVersion: 1,
                    dataEncryptionKey: Buffer.from("plugin-package-key"),
                    seq: 0,
                },
            ],
        });
        const release = await db.accountPluginRelease.create({
            data: {
                accountId: account.id,
                pluginId,
                version: "1.2.3",
                archiveDigestSha256: `sha256:${"a".repeat(64)}`,
                normalizedManifest: {},
                collectionContracts: [],
                uiSlots: [],
                // This row intentionally models a pre-package-asset release; the
                // nullable descriptor is retained for legacy classification tests.
                packageAssetArchive: null,
                packageAssetArtifactId,
            },
            select: { id: true },
        });
        await db.accountPluginUiArtifact.create({
            data: {
                releaseId: release.id,
                contributionId: "main",
                tier: "hostedWeb",
                platform: "web",
                artifactId: pluginUiArtifactId,
                artifactDigest: `sha256:${"b".repeat(64)}`,
                compatibility: {},
            },
        });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const listed = await app.inject({
                    method: "GET",
                    url: "/v1/artifacts",
                    headers: { "x-test-user-id": account.id },
                });
                expect(listed.statusCode).toBe(200);
                expect(listed.json().map((artifact: { id: string }) => artifact.id))
                    .toEqual([documentArtifactId]);

                const directRead = await app.inject({
                    method: "GET",
                    url: `/v1/artifacts/${pluginUiArtifactId}`,
                    headers: { "x-test-user-id": account.id },
                });
                expect(directRead.statusCode).toBe(404);
                expect(directRead.json()).toEqual({ error: "Artifact not found" });

                const packageDirectRead = await app.inject({
                    method: "GET",
                    url: `/v1/artifacts/${packageAssetArtifactId}`,
                    headers: { "x-test-user-id": account.id },
                });
                expect(packageDirectRead.statusCode).toBe(404);
                expect(packageDirectRead.json()).toEqual({ error: "Artifact not found" });
            },
        );
    });

    it("marks artifact create, publishes once and acknowledges new versus existing records", async () => {
        const account = await seedArtifactWriter('e2ee');
        const artifactId = "11111111-1111-4111-8111-111111111111";
        const { encode, envelope } = await account.createContent();
        const original = { id: artifactId, header: await encode({ title: 'Original' }),
            body: await encode({ body: 'Original artifact' }), ...envelope };
        const replacement = { ...original, header: await encode({ title: 'Replacement' }),
            body: await encode({ body: 'Replacement artifact' }) };

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "POST",
                    url: "/v1/artifacts",
                    headers: { "x-test-user-id": account.id, "content-type": "application/json" },
                    payload: original,
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual(
                    expect.objectContaining({
                        id: artifactId,
                        created: true,
                        headerVersion: 1,
                        bodyVersion: 1,
                    }),
                );

                const socket = createFakeSocket({ data: { userId: account.id, authTokenKind: 'account',
                    authAuthority: 'present_user', tokenEpoch: account.tokenEpoch } });
                artifactUpdateHandler(account.id, socket as unknown as Parameters<typeof artifactUpdateHandler>[1]);
                const retry = vi.fn();
                await getSocketHandler(socket, 'artifact-create')(replacement, retry);
                expect(retry).toHaveBeenCalledWith(expect.objectContaining({ result: 'success', created: false,
                    artifact: expect.objectContaining({ id: artifactId, body: original.body }) }));

                const repeated = await app.inject({ method: 'POST', url: '/v1/artifacts',
                    headers: { 'x-test-user-id': account.id }, payload: replacement });
                expect(repeated.statusCode, repeated.body).toBe(200);
                expect(repeated.json()).toMatchObject({ id: artifactId, created: false,
                    body: original.body, bodyVersion: 1 });
            },
        );

        const stored = await db.artifact.findUnique({
            where: { id: artifactId },
            select: { accountId: true, headerVersion: true, bodyVersion: true },
        });
        expect(stored).toEqual({
            accountId: account.id,
            headerVersion: 1,
            bodyVersion: 1,
        });
        const cursor = await assertArtifactChange(account.id, artifactId);
        expect(emitUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: account.id,
                payload: expect.objectContaining({
                    seq: cursor,
                    body: expect.objectContaining({ t: "new-artifact", artifactId }),
                }),
            }),
        );
    });

    it('retries source-addressed saves under the same ID and separates Accounts', async () => {
        await withAuthenticatedTestApp(app => artifactsRoutes(app), async app => {
            const save = async (account: Awaited<ReturnType<typeof createRotatedE2eeAccount>>, title: string) => {
                const artifactId = makeOwnedLibraryArtifactIdV1(account.retiredContent.secretKey, [account.accountId, 'daily-notes']);
                const dataKey = tweetnacl.randomBytes(32);
                const key = sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'library-item', artifactId,
                    dataKey, contentRoot: account.rotatedRoot, randomBytes: tweetnacl.randomBytes });
                const encode = async (value: unknown) => Buffer.from(await sealSessionDataKeyBundleV0(value, dataKey)).toString('base64');
                const body = await encode({ body: title });
                const recipients = await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [account.accountId]));
                const recipient = recipients.get(account.accountId)?.recipient;
                if (!recipient) throw new Error('Artifact fixture requires an enrolled Account recipient');
                const result = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': account.accountId },
                    payload: { id: artifactId, header: await encode({ v: 1, title, kind: 'memory_doc.v1' }), body,
                        kind: deriveArtifactStoredKindV1({ kind: 'memory_doc.v1' }), dataEncryptionKey: Buffer.from(key).toString('base64'),
                        expectedOwnerContentPublicKeyFingerprint: recipient.bindingFingerprint } });
                expect(result.statusCode, result.body).toBe(200);
                return { body, artifactId, result };
            };
            const first = await createRotatedE2eeAccount();
            const second = await createRotatedE2eeAccount();
            for (const account of [first, second]) onTestFinished(() => {
                account.retiredContent.secretKey.fill(0);
                account.rotatedRoot.fill(0);
                account.currentRecipient.secretKey.fill(0);
            });
            const { artifactId, body } = await save(first, 'Original');
            const retry = await save(first, 'Retry');
            expect(retry.result.json()).toMatchObject({ id: artifactId, created: false, body, bodyVersion: 1 });
            const separate = await save(second, 'Another Account');
            expect(separate.artifactId).not.toBe(artifactId);
            expect(separate.result.json()).toMatchObject({ id: separate.artifactId, created: true });
        });
    });

    it.each(['plain', 'e2ee'] as const)('refuses a mismatched binary upload at initialization for a %s Account before mutation', async mode => {
        const account = mode === 'e2ee' ? await seedAccount() : await db.account.create({
            data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true },
        });
        const artifactId = '77777777-7777-4777-8777-777777777777';
        const frame = encodeArtifactUploadFrameV1({ kind: 'create', artifactId,
            blobId: '88888888-8888-4888-8888-888888888888', header: '', body: '', dataEncryptionKey: '' },
        mode === 'plain' ? { t: 'encrypted', c: 'AQ==' } : { t: 'plain', v: 'AQ==' });
        await withAuthenticatedTestApp(app => registerArtifactUploadRoutes(app), async app => {
            const warnings = vi.spyOn(logger, 'warn');
            onTestFinished(() => { warnings.mockRestore(); });
            const uploadEntries = () => warnings.mock.calls.map(([entry]): unknown => entry).filter(entry =>
                typeof entry === 'object' && entry !== null && 'module' in entry && entry.module === 'artifact-upload');
            const response = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                headers: { 'x-test-user-id': account.id, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.from(frame) });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: 'artifact_account_mode_mismatch' });
            // The host logs the closed refusal once; never content bytes.
            expect(uploadEntries()).toEqual([expect.objectContaining({ statusCode: 400, error: 'artifact_account_mode_mismatch',
                failureCause: expect.objectContaining({ phase: 'artifact.upload' }) })]);
            expect(JSON.stringify(uploadEntries())).not.toContain('AQ==');
            warnings.mockClear();
            const truncated = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                headers: { 'x-test-user-id': account.id, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.from('not an upload frame') });
            expect(truncated.statusCode).toBe(400);
            expect(truncated.json()).toEqual({ error: 'artifact_upload_failed' });
            expect(uploadEntries()).toEqual([expect.objectContaining({ statusCode: 400, error: 'artifact_upload_failed',
                failureCause: expect.objectContaining({ phase: 'artifact.upload' }) })]);
        });
        await expect(db.artifact.findUnique({ where: { id: artifactId } })).resolves.toBeNull();
        expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(0);
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it("rejects an encrypted Artifact for a plain account before mutation", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const artifactId = "66666666-6666-4666-8666-666666666666";

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "POST",
                    url: "/v1/artifacts",
                    headers: { "x-test-user-id": account.id, "content-type": "application/json" },
                    payload: {
                        id: artifactId,
                        header: Buffer.from("encrypted-head").toString("base64"),
                        body: Buffer.from("encrypted-body").toString("base64"),
                        dataEncryptionKey: Buffer.from("encrypted-key").toString("base64"),
                    },
                });

                expect(res.statusCode).toBe(400);
                expect(res.json()).toEqual({ error: "Invalid parameters" });
            },
        );

        await expect(db.artifact.findUnique({ where: { id: artifactId } })).resolves.toBeNull();
        expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(0);
        expect(emitUpdate).not.toHaveBeenCalled();
    });

    it("seals a plain Artifact at rest while preserving the canonical wire representation", async () => {
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = "server_sealed";
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const artifactId = "77777777-7777-4777-8777-777777777777";
        const header = encodePlainArtifactStoredContent({ title: "plain" });
        const updatedHeader = encodePlainArtifactStoredContent({ title: "updated" });
        const body = encodePlainArtifactStoredContent({ body: "value" });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const created = await app.inject({
                    method: "POST",
                    url: "/v1/artifacts",
                    headers: {
                        "x-test-user-id": account.id,
                        "content-type": "application/json",
                        ...currentStoredContentHeaders,
                    },
                    payload: {
                        id: artifactId,
                        header,
                        body,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    },
                });
                expect(created.statusCode).toBe(200);
                expect(created.json()).toMatchObject({
                    id: artifactId,
                    header,
                    body,
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                });

                const updated = await app.inject({
                    method: "POST",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: {
                        "x-test-user-id": account.id,
                        "content-type": "application/json",
                        ...currentStoredContentHeaders,
                    },
                    payload: {
                        header: updatedHeader,
                        expectedHeaderVersion: 1,
                    },
                });
                expect(updated.statusCode).toBe(200);
                expect(updated.json()).toEqual({ success: true, headerVersion: 2 });

                const staleUpdate = await app.inject({
                    method: "POST",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: {
                        "x-test-user-id": account.id,
                        "content-type": "application/json",
                        ...currentStoredContentHeaders,
                    },
                    payload: {
                        header,
                        expectedHeaderVersion: 1,
                    },
                });
                expect(staleUpdate.statusCode).toBe(200);
                expect(staleUpdate.json()).toEqual({
                    success: false,
                    error: "version-mismatch",
                    currentHeaderVersion: 2,
                    currentHeader: updatedHeader,
                });

                const listed = await app.inject({
                    method: "GET",
                    url: "/v1/artifacts",
                    headers: {
                        "x-test-user-id": account.id,
                        ...currentStoredContentHeaders,
                    },
                });
                expect(listed.statusCode).toBe(200);
                expect(listed.json()).toEqual([
                    expect.objectContaining({
                        id: artifactId,
                        header: updatedHeader,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    }),
                ]);

                const listedWithBody = await app.inject({ method: 'GET', url: '/v1/artifacts?includeBody=true',
                    headers: { 'x-test-user-id': account.id } });
                expect(listedWithBody.statusCode).toBe(200);
                expect(listedWithBody.json()[0]).toMatchObject({ id: artifactId, header: updatedHeader, body, bodyVersion: 1 });

                const read = await app.inject({
                    method: "GET",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: {
                        "x-test-user-id": account.id,
                        ...currentStoredContentHeaders,
                    },
                });
                expect(read.statusCode).toBe(200);
                expect(read.json()).toMatchObject({
                    id: artifactId,
                    header: updatedHeader,
                    body,
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                });
            },
        );

        const stored = await db.artifact.findUniqueOrThrow({
            where: { id: artifactId },
            select: { header: true, body: true },
        });
        const storedHeader = new TextDecoder().decode(stored.header);
        const storedBody = new TextDecoder().decode(stored.body);
        expect(storedHeader).not.toBe(new TextDecoder().decode(Buffer.from(updatedHeader, "base64")));
        expect(storedBody).not.toBe(new TextDecoder().decode(Buffer.from(body, "base64")));
        expect(JSON.parse(storedHeader)).toMatchObject({ t: "sealed_v1", c: expect.any(String) });
        expect(JSON.parse(storedBody)).toMatchObject({ t: "sealed_v1", c: expect.any(String) });
    });

    it("honors direct-plain Artifact storage policy without changing the wire envelope", async () => {
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = "none";
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const artifactId = "88888888-8888-4888-8888-888888888888";
        const header = encodePlainArtifactStoredContent({ title: "direct" });
        const body = encodePlainArtifactStoredContent({ body: "direct" });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const created = await app.inject({
                    method: "POST",
                    url: "/v1/artifacts",
                    headers: {
                        "x-test-user-id": account.id,
                        "content-type": "application/json",
                        ...currentStoredContentHeaders,
                    },
                    payload: {
                        id: artifactId,
                        header,
                        body,
                        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    },
                });
                expect(created.statusCode).toBe(200);
                expect(created.json()).toMatchObject({ header, body });
            },
        );

        const stored = await db.artifact.findUniqueOrThrow({
            where: { id: artifactId },
            select: { header: true, body: true },
        });
        expect(Buffer.from(stored.header).toString("base64")).toBe(header);
        expect(Buffer.from(stored.body).toString("base64")).toBe(body);
    });

    it('serves a non-retryable refusal to the owner after a sealed Document loses its storage key', async () => {
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = 'server_sealed';
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        const master = randomUUID();
        const headers = { 'x-test-user-id': account.id, ...currentStoredContentHeaders };
        try {
            await initEncrypt(master, { active: { id: 'before', secret: randomUUID() }, previous: [] });
            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const url = `/v1/artifacts/${artifactId}`;
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                    id: artifactId,
                    header: encodePlainArtifactStoredContent({ v: 1, title: 'Family document', kind: 'document.v1' }),
                    body: encodePlainArtifactStoredContent({ body: 'Family notes' }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                } });
                expect(created.statusCode).toBe(200);
                expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(200);
                await initEncrypt(master, { active: { id: 'after', secret: randomUUID() }, previous: [] });

                const exact = await app.inject({ method: 'GET', url, headers });
                expect(exact.statusCode).toBe(409);
                expect(exact.json()).toEqual({ error: 'artifact_content_unavailable' });
                const batch = await app.inject({ method: 'POST', url: '/v1/artifacts/read', headers, payload: { artifactIds: [artifactId] } });
                expect(batch.json().items).toEqual([{ artifactId, ok: false, error: 'artifact_content_unavailable',
                    status: 409, retryable: false }]);
            });
        } finally {
            await initEncrypt();
        }
    });

    it("fails closed instead of exposing malformed sealed plain Artifact bytes", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const artifactId = "99999999-9999-4999-8999-999999999999";
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: account.id,
                header: Buffer.from(JSON.stringify({ t: "sealed_v1", c: "not-valid-ciphertext" })),
                headerVersion: 1,
                body: Buffer.from(encodePlainArtifactStoredContent({ body: "legacy" }), "base64"),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
                seq: 0,
            },
        });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const read = await app.inject({
                    method: "GET",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: {
                        "x-test-user-id": account.id,
                        ...currentStoredContentHeaders,
                    },
                });
                expect(read.statusCode).toBe(500);
                expect(read.json()).toEqual({ error: "Failed to get artifact" });
            },
        );
    });

    it("fails closed when persisted plain Artifact content disagrees with the Account mode", async () => {
        const account = await seedAccount();
        const artifactId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        const header = encodePlainArtifactStoredContent({ title: "must-not-leak" });
        const body = encodePlainArtifactStoredContent({ body: "must-not-leak" });
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: account.id,
                header: Buffer.from(header, "base64"),
                headerVersion: 1,
                body: Buffer.from(body, "base64"),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
                seq: 0,
            },
        });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const read = await app.inject({
                    method: "GET",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: {
                        "x-test-user-id": account.id,
                        ...currentStoredContentHeaders,
                    },
                });

                expect(read.statusCode).toBe(500);
                expect(read.json()).toEqual({ error: "Failed to get artifact" });
                expect(read.body).not.toContain(header);
                expect(read.body).not.toContain(body);
                expect(read.body).not.toContain("must-not-leak");
                for (const suffix of ['', '?includeBody=true']) {
                    const list = await app.inject({ method: 'GET', url: '/v1/artifacts' + suffix,
                        headers: { 'x-test-user-id': account.id } });
                    expect(list.statusCode).toBe(200);
                    const rows = list.json();
                    expect(rows).toEqual([expect.objectContaining({ id: artifactId,
                        availability: { kind: 'locked', reason: 'encryption_material_unavailable' } })]);
                    expect(rows[0]).not.toHaveProperty('header');
                    expect(rows[0]).not.toHaveProperty('body');
                    expect(rows[0]).not.toHaveProperty('dataEncryptionKey');
                }
            },
        );
    });

    it('tells a person whose key has not arrived that a shared encrypted item is locked, without private content', async () => {
        const owner = await seedAccount();
        const recipient = await seedAccount();
        const stranger = await seedAccount();
        const artifactId = '66666666-6666-4666-8666-666666666601';
        const { contentPublicKey } = await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { contentPublicKey: true } });
        await db.artifact.create({ data: { id: artifactId, accountId: owner.id, header: Buffer.from('private-header'), headerVersion: 1,
            body: Buffer.from('private-body'), bodyVersion: 1, seq: 1,
            dataEncryptionKey: new Uint8Array(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: contentPublicKey!, randomBytes: tweetnacl.randomBytes })) } });
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: recipient.id, accessLevel: 'view',
            createdByAccountId: owner.id } });
        await withAuthenticatedTestApp(app => artifactsRoutes(app), async app => {
            const read = async (accountId: string) => (await app.inject({ method: 'POST', url: '/v1/artifacts/read',
                headers: { 'x-test-user-id': accountId }, payload: { artifactIds: [artifactId], projection: 'headers' } })).json().items[0];
            const locked = await read(recipient.id);
            expect(locked).toMatchObject({ artifactId, ok: true, artifact: { id: artifactId, access: 'view',
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } });
            for (const field of ['header', 'body', 'dataEncryptionKey']) expect(locked.artifact).not.toHaveProperty(field);
            expect(await read(stranger.id)).toMatchObject({ artifactId, ok: false, error: 'artifact_not_found' });
        });
    });

    it("serves the current plain Artifact lifecycle without a component-version declaration", async () => {
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = "none";
        const account = await db.account.create({ data: { encryptionMode: "plain" }, select: { id: true } });
        const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        const header = encodePlainArtifactStoredContent({ title: "plain" });
        const body = encodePlainArtifactStoredContent({ body: "value" });
        const headers = { "x-test-user-id": account.id };
        const payload = { id, header, body, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            for (let invocation = 0; invocation < 2; invocation += 1) {
                const created = await app.inject({ method: "POST", url: "/v1/artifacts", headers, payload });
                expect(created.statusCode).toBe(200);
                expect.soft(created.json(), invocation === 0 ? 'fresh create acknowledgement' : 'same-ID create acknowledgement')
                    .toMatchObject({ id, header, body, ownerAccountId: account.id,
                        access: "owner", encryptionMode: "plain", publicAudience: "none" });
            }
            const list = await app.inject({ method: "GET", url: "/v1/artifacts", headers });
            expect(list.statusCode).toBe(200);
            expect(list.json()).toEqual([expect.objectContaining({ id, header, encryptionMode: "plain" })]);
            const detail = await app.inject({ method: "GET", url: "/v1/artifacts/" + id, headers });
            expect(detail.statusCode).toBe(200);
            expect(detail.json()).toMatchObject({ id, header, body });
            const stale = await app.inject({ method: "POST", url: "/v1/artifacts/" + id, headers,
                payload: { header, expectedHeaderVersion: 0 } });
            expect(stale.statusCode).toBe(200);
            expect(stale.json()).toMatchObject({ success: false, error: "version-mismatch", currentHeaderVersion: 1 });
            const updated = await app.inject({ method: "POST", url: "/v1/artifacts/" + id, headers,
                payload: { header, expectedHeaderVersion: 1 } });
            expect(updated.statusCode).toBe(200);
            const deleted = await app.inject({ method: "DELETE", url: "/v1/artifacts/" + id + "/revision/2/1", headers });
            expect(deleted.statusCode).toBe(200);
        });
        expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
    });

    it("marks artifact update and emits update-artifact using returned cursor", async () => {
        const account = await seedAccount();
        const artifactId = "22222222-2222-4222-8222-222222222222";
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: account.id,
                header: Buffer.from("head-old"),
                headerVersion: 1,
                body: Buffer.from("body-old"),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from("key"),
                seq: 7,
            },
        });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "POST",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: { "x-test-user-id": account.id, "content-type": "application/json" },
                    payload: {
                        header: Buffer.from("head-new").toString("base64"),
                        expectedHeaderVersion: 1,
                    },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({ success: true, headerVersion: 2 });
            },
        );

        const stored = await db.artifact.findUnique({
            where: { id: artifactId },
            select: { header: true, headerVersion: true, seq: true },
        });
        expect(stored?.headerVersion).toBe(2);
        expect(stored?.seq).toBe(8);
        expect(stored?.header).toEqual(Uint8Array.from(Buffer.from("head-new")));
        const cursor = await assertArtifactChange(account.id, artifactId);
        expect(emitUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: account.id,
                payload: expect.objectContaining({
                    seq: cursor,
                    body: expect.objectContaining({ t: "update-artifact", artifactId,
                        header: { value: Buffer.from("head-new").toString("base64"), version: 2 } }),
                }),
            }),
        );
    });

    it('publishes the acknowledged Artifact content revision and keeps deletion unqualified', async () => {
        const writer = await seedArtifactWriter('plain');
        const { envelope, encode } = await writer.createContent();
        const id = crypto.randomUUID();
        const headers = { 'x-test-user-id': writer.id, ...currentStoredContentHeaders };
        const header = { title: 'Before saving', kind: 'note.v1' };
        const readChange = () => db.accountChange.findUniqueOrThrow({ where: {
            accountId_kind_entityId: { accountId: writer.id, kind: 'artifact', entityId: id },
        } });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers,
                payload: { id, ...envelope, kind: deriveArtifactStoredKindV1(header),
                    header: await encode(header), body: await encode({ body: 'Before saving' }) } });
            expect(created.statusCode, created.body).toBe(200);
            const createdChange = await readChange();

            const saved = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers,
                payload: { header: await encode({ ...header, title: 'Saved' }), expectedHeaderVersion: 1,
                    body: await encode({ body: 'Saved' }), expectedBodyVersion: 1 } });
            expect(saved.statusCode, saved.body).toBe(200);
            const { success, headerVersion, bodyVersion } = saved.json();
            expect({ success, headerVersion, bodyVersion }).toEqual({ success: true, headerVersion: 2, bodyVersion: 2 });

            const edited = await readChange();
            expect(edited.cursor).toBeGreaterThan(createdChange.cursor);
            expect(edited.artifactId).toBe(id);

            const deleted = await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}/revision/2/2`, headers });
            expect(deleted.statusCode, deleted.body).toBe(200);
            const removed = await readChange();
            expect(removed.cursor).toBeGreaterThan(edited.cursor);
            expect(removed.artifactId).toBeNull();
            expect(removed.hint).not.toHaveProperty('artifactContentRevision');
            expect(edited.hint).toHaveProperty('artifactContentRevision', { headerVersion, bodyVersion });
        });
    });

    it("atomically refuses stale deletion revisions and deletes at the matching revision", async () => {
        const account = await seedAccount();
        const id = "77777777-7777-4777-8777-777777777777";
        await db.artifact.create({ data: { id, accountId: account.id, header: Buffer.from("header"), headerVersion: 2,
            body: Buffer.from("body"), bodyVersion: 4, dataEncryptionKey: Buffer.from("key"), seq: 1 } });
        const beforeCursor = await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } });
        await withAuthenticatedTestApp((app) => artifactsRoutes(app as any), async (app) => {
            const stale = await app.inject({ method: "DELETE", url: `/v1/artifacts/${id}/revision/2/3`,
                headers: { "x-test-user-id": account.id } });
            expect(stale.statusCode).toBe(409);
            expect(await db.artifact.findUnique({ where: { id } })).not.toBeNull();
            expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(0);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).toEqual(beforeCursor);
            expect(emitUpdate).not.toHaveBeenCalled();
            const deleted = await app.inject({ method: "DELETE", url: `/v1/artifacts/${id}/revision/2/4`,
                headers: { "x-test-user-id": account.id } });
            expect(deleted.statusCode).toBe(200);
            expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
            const cursor = await assertArtifactChange(account.id, id, true);
            expect(cursor).toBe(beforeCursor.seq + 1);
        });
    });

    it("marks artifact delete and emits delete-artifact using returned cursor", async () => {
        const account = await seedAccount();
        const artifactId = "33333333-3333-4333-8333-333333333333";
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: account.id,
                header: Buffer.from("head"),
                headerVersion: 1,
                body: Buffer.from("body"),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from("key"),
                seq: 3,
            },
        });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const res = await app.inject({
                    method: "DELETE",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: { "x-test-user-id": account.id },
                });

                expect(res.statusCode).toBe(200);
                expect(res.json()).toEqual({ success: true });
            },
        );

        const stored = await db.artifact.findUnique({
            where: { id: artifactId },
            select: { id: true },
        });
        expect(stored).toBeNull();
        const cursor = await assertArtifactChange(account.id, artifactId, true);
        expect(emitUpdate).toHaveBeenCalledWith(
            expect.objectContaining({
                userId: account.id,
                payload: expect.objectContaining({
                    seq: cursor,
                    body: { t: "delete-artifact", artifactId },
                }),
            }),
        );
    });

    it("preserves a plaintext-marked Artifact when HTTP delete finds an E2EE Account", async () => {
        const account = await seedAccount();
        const artifactId = "99999999-9999-4999-8999-999999999999";
        await db.artifact.create({
            data: {
                id: artifactId,
                accountId: account.id,
                header: Buffer.from(
                    encodePlainArtifactStoredContent({ title: "plain" }),
                    "base64",
                ),
                headerVersion: 1,
                body: Buffer.from(
                    encodePlainArtifactStoredContent({ body: "plain" }),
                    "base64",
                ),
                bodyVersion: 1,
                dataEncryptionKey: Buffer.from(
                    ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    "base64",
                ),
                seq: 3,
            },
        });

        await withAuthenticatedTestApp(
            (app) => artifactsRoutes(app as any),
            async (app) => {
                const response = await app.inject({
                    method: "DELETE",
                    url: `/v1/artifacts/${artifactId}`,
                    headers: {
                        "x-test-user-id": account.id,
                        ...currentStoredContentHeaders,
                    },
                });
                expect(response.statusCode).toBe(500);
                expect(response.json()).toEqual({
                    error: "Failed to delete artifact",
                });
            },
        );

        await expect(db.artifact.findUnique({ where: { id: artifactId } }))
            .resolves.toMatchObject({ id: artifactId });
        expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(0);
        expect(emitUpdate).not.toHaveBeenCalled();
    });

});
