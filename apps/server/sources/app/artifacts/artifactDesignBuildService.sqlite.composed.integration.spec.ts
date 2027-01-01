import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { BinaryBlobStoredContentV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DESIGN_WORK_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { artifactKeyFields } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { resolveLocalPrivateFilesDir } from '@/storage/privateFiles/privateFilesLocal';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { appendArtifactDesignBuild, listArtifactDesignBuilds } from './artifactDesignBuildService';
import { createArtifact } from './artifactWriteService';

const quotaBytes = 8 * 1024;
let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'aaw-built-save-append-', initAuth: true, initEncrypt: true, initFiles: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed',
            HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: String(quotaBytes) },
    });
}, 180_000);
afterAll(async () => { await harness?.close(); });

function preparedView(name: string, bytesForPicture = (kind: string) => Buffer.from(name + kind)) {
    const image = (kind: string) => {
        const bytes = bytesForPicture(kind);
        const blobId = randomUUID();
        return {
            reference: { blobId, width: 1, height: 1, mime: 'image/png', sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex') },
            blob: { blobId, content: { t: 'plain' as const, v: encodeBase64(bytes) } },
        };
    };
    const { reference, blob: referenceBlob } = image('reference');
    const { reference: built, blob: builtBlob } = image('built');
    return { requestId: randomUUID(), manifest: { t: 'plain' as const, v: {
        author: { name, kind: 'person' }, views: [{ reference, built }],
    } }, blobs: [referenceBlob, builtBlob] };
}

it('numbers concurrent appends once, replays a saved request, and opens retained manifests', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const artifactId = randomUUID();
    const stored = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    expect(await createArtifact({
        artifactId, actorUserId: owner.id, header: stored({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Ledger' }),
        body: stored({ body: 'work' }), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    })).toMatchObject({ ok: true });

    const source = { actorAccountId: owner.id, artifactId };
    const admitSourcesInTx = async () => ({ admittedSourceAudiences: [[{ kind: 'account' as const, accountId: owner.id }]] });
    const a = { ...source, ...preparedView('First'), admitSourcesInTx };
    const b = { ...source, ...preparedView('Second'), admitSourcesInTx };
    const saved = await Promise.all([appendArtifactDesignBuild(a), appendArtifactDesignBuild(b)]);
    expect(saved).toEqual(expect.arrayContaining([{ ok: true, number: 1 }, { ok: true, number: 2 }]));
    expect(await appendArtifactDesignBuild(a)).toEqual(saved[0]);

    expect(await db.artifactDesignBuild.count({ where: { artifactId } })).toBe(2);
    expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(4);
    const rows = await db.artifactDesignBuild.findMany({ where: { artifactId }, orderBy: { number: 'asc' } });
    expect(rows.map(row => row.number)).toEqual([1, 2]);
    for (const row of rows) {
        expect(Buffer.from(row.manifest).toString('utf8')).not.toContain('author');
        expect(row.storedSizeBytes).toBe(BigInt(row.manifest.byteLength));
    }
    expect(await listArtifactDesignBuilds(source)).toMatchObject({ ok: true, builds: [
        { number: 2, manifest: saved[1]?.ok && saved[1].number === 2 ? b.manifest : a.manifest },
        { number: 1, manifest: saved[0]?.ok && saved[0].number === 1 ? a.manifest : b.manifest },
    ] });
});

it.each(['account', 'team'] as const)('leaves no Build, Blob, or private file after %s quota refusal', async kind => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const createTeamOwner = async (): Promise<PrincipalRefV1> => {
        const team = await db.team.create({ data: { name: randomUUID() } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: 'owner' } });
        return { kind: 'team', teamId: team.id };
    };
    const owner = kind === 'team' ? await createTeamOwner() : { kind: 'account' as const, accountId: account.id };
    const authentication = createPresentUserSessionAccessAuthentication();
    const artifactId = randomUUID();
    const stored = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    expect(await createArtifact({
        artifactId, actorUserId: account.id, authentication,
        ...(owner.kind === 'team' ? { owner } : {}),
        header: stored({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Quota example' }),
        body: stored({ body: 'work' }), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    })).toMatchObject({ ok: true });
    const input = {
        actorAccountId: account.id, artifactId, authentication,
        admitSourcesInTx: async () => ({ admittedSourceAudiences: [[owner]] }),
        ...preparedView('Quota example', kind => Buffer.alloc(quotaBytes, kind)),
    };

    const privateFiles = async () => (await readdir(resolveLocalPrivateFilesDir(), { recursive: true, withFileTypes: true })
        .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
            return [];
        })).filter(entry => entry.isFile()).map(entry => entry.name).sort();
    const filesBefore = await privateFiles();
    expect(await appendArtifactDesignBuild(input)).toMatchObject({ ok: false, error: 'quota_exceeded', budget: 'account' });
    expect(await db.artifactDesignBuild.count({ where: { artifactId } })).toBe(0);
    expect(await db.artifactBlob.count({ where: { artifactId } })).toBe(0);
    expect(await db.uploadedFile.count({ where: { accountId: account.id } })).toBe(0);
    expect(await privateFiles()).toEqual(filesBefore);
});

type DesignBuilds = NonNullable<PluginAccountActionContext['services']['designBuilds']>;
type PublicBuildActions = Readonly<{
    designBuildActions: Readonly<Record<string, { run(input: JsonValue, context: PluginAccountActionContext): JsonValue | Promise<JsonValue> }>>;
}>;
type BuildIds = Readonly<{ DESIGN_ACTION_IDS: Readonly<Record<'builtAccept' | 'builtRead' | 'builtDelete' | 'builtSave', string>> }>;
type EnrolledAccount = Awaited<ReturnType<typeof createEnrolledE2eeFixtureAccount>>;
type EncryptedCliCredentials = { token: string; encryption: EnrolledAccount['cliEncryption']; credentialProvenance: 'stored_session' };
type CliBuilds = Readonly<{
    createCredentialedAccountArtifactStore(credentials: EncryptedCliCredentials | { token: string; encryption: null; credentialProvenance: 'stored_session' },
        options: { serverIdentityId: string }): { bindDesignBuilds(options: {
            signal: AbortSignal; verifyHome(serverId: string): Promise<void>; readOriginalImage(): Promise<never>;
        }): DesignBuilds & Required<Pick<DesignBuilds, 'readPicture'>> };
    runWithServerHttpBaseUrl<T>(url: string, run: () => Promise<T>): Promise<T>;
}>;

// The server runner resolves each workspace's source aliases at runtime.
const load = async (path: string): Promise<object> => await import(path) as object;

async function reopenSavedPair(
    designArtifactRef: { kind: 'artifact'; serverId: string; artifactId: string },
    number: number,
    read: (number: number, projection: 'manifest') => Promise<JsonValue>,
) {
    const pair = await load('../../../../../packages/plugins/design/src/artifacts/designBuildPairModel.ts') as
        typeof import('../../../../../packages/plugins/design/src/artifacts/designBuildPairModel.js');
    return pair.loadDesignBuildPairModel({ designArtifactRef, number }, {
        readBuild: input => read(input.number, input.projection),
        async canOpenDesign() { throw new Error('Expected to open the two saved Build manifests'); },
    });
}

it('saves and reopens a Build answer in an encrypted Account while Home sees ciphertext', async () => {
    const owner = await createEnrolledE2eeFixtureAccount();
    const artifactId = randomUUID();
    const serverId = owner.homeId;
    const designArtifactRef = { kind: 'artifact', serverId, artifactId } as const;
    const token = await auth.createToken(owner.id, undefined,
        { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
    const credentials: EncryptedCliCredentials = {
        token, encryption: owner.cliEncryption, credentialProvenance: 'stored_session',
    };
    const [actions, ids, store, home, crypto, binary] = await Promise.all([
        load('../../../../../packages/plugins/design/src/actions/designBuildActions.ts') as Promise<PublicBuildActions>,
        load('../../../../../packages/plugins/design/src/actions/designActionIds.ts') as Promise<BuildIds>,
        load('../../../../cli/src/api/artifacts/accountArtifactStore.ts'),
        load('../../../../cli/src/api/client/serverHttpBaseUrl.ts'),
        load('../../../../cli/src/api/encryption.ts') as Promise<{ encryptWithDataKey(value: unknown, key: Uint8Array): Uint8Array }>,
        load('../../../../cli/src/api/encryption/resourceBinaryContent.ts') as Promise<{ sealResourceBinaryContent(
            key: { mode: 'e2ee'; dataKey: Uint8Array }, bytes: Uint8Array,
        ): Promise<BinaryBlobStoredContentV1> }>,
    ]);
    const cli = Object.assign({}, store, home) as CliBuilds;
    const dataKey = randomBytes(32);
    const seal = (value: unknown) => crypto.encryptWithDataKey(value, dataKey);
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Design' };
    expect(await createArtifact({
        artifactId, actorUserId: owner.id, kind: deriveArtifactStoredKindV1(header),
        header: seal(header), body: seal({ body: 'work' }),
        ...await artifactKeyFields('e2ee', owner.id, dataKey),
    })).toMatchObject({ ok: true });
    const append = async (title: string) => {
        const prepared = preparedView(title);
        const blobs = await Promise.all(prepared.blobs.map(async blob => ({
            blobId: blob.blobId, content: await binary.sealResourceBinaryContent({ mode: 'e2ee', dataKey }, decodeBase64(blob.content.v)),
        })));
        return await appendArtifactDesignBuild({
            actorAccountId: owner.id, artifactId, requestId: prepared.requestId, blobs,
            admitSourcesInTx: async () => ({ admittedSourceAudiences: [[{ kind: 'account', accountId: owner.id }]] }),
            manifest: { t: 'encrypted', c: encodeBase64(seal({
                v: 1, design: designArtifactRef, author: { accountId: owner.id, kind: 'person' },
                selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
                views: prepared.manifest.v.views.map(pictures => ({
                    ...pictures, id: 'view', frameId: 'heading', viewportId: 'phone', modeId: 'light',
                })),
            })) },
        });
    };
    expect(await append('Encrypted Build')).toEqual({ ok: true, number: 1 });
    expect(await append('Next encrypted Build')).toEqual({ ok: true, number: 2 });

    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        artifactsRoutes(app);
        featuresRoutes(app);
        registerAccountEncryptionRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const open = () => {
            const designBuilds = cli.createCredentialedAccountArtifactStore(credentials, { serverIdentityId: serverId }).bindDesignBuilds({
                signal: AbortSignal.timeout(30_000),
                async verifyHome(requested) { expect(requested).toBe(serverId); },
                async readOriginalImage() { throw new Error('No Session images in this decision journey'); },
            });
            const context = { services: { designBuilds } } as PluginAccountActionContext;
            return (id: string, input: Readonly<Record<string, JsonValue>> = {}) =>
                cli.runWithServerHttpBaseUrl(origin, async () => actions.designBuildActions[id]!.run(
                    { designArtifactRef, number: 1, ...input }, context));
        };
        const { builtAccept, builtRead, builtDelete } = ids.DESIGN_ACTION_IDS;
        const words = 'Only this Account can read this answer';
        const repair = { kind: 'repair', at: 1, sessionId: 'repair-session',
            drawing: { viewId: 'view', words, strokes: [[{ x: 0.1, y: 0.2 }]],
                place: { x: 0.1, y: 0.2, width: 0, height: 0 } } };
        await expect(open()(builtAccept, { update: repair })).resolves.toMatchObject({ repairs: [repair] });
        await expect(open()(builtRead)).resolves.toMatchObject({ number: 1, repairs: [repair] });

        const response = await app.inject({
            method: 'GET', url: `/v1/artifacts/${artifactId}/design-builds/1?includeDecisions=true`,
            headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ decisionSnapshot: { version: 1, decisions: { t: 'encrypted', c: expect.any(String) } } });
        expect(response.body).not.toContain(words);

        await expect(open()(builtDelete)).resolves.toEqual({ number: 1 });
        const reopened = open();
        await expect(reopenSavedPair(designArtifactRef, 2, (number, projection) => reopened(builtRead, { number, projection })))
            .resolves.toMatchObject({ kind: 'ready', cards: [{ state: 'first', current: { number: 2, view: { id: 'view' } } }] });
    } finally { await app.close(); }
});

it('opens, accepts and reopens decisions with the requesting Account, refusing viewers and stale or deleted pairs', async () => {
    const makeAccount = () => db.account.create({ data: { encryptionMode: 'plain' } });
    const [owner, editor, viewer] = await Promise.all([makeAccount(), makeAccount(), makeAccount()]);
    const artifactId = randomUUID();
    const serverId = await getOrCreateServerIdentityId(process.env);
    const designArtifactRef = { kind: 'artifact', serverId, artifactId } as const;
    const stored = (value: unknown) => decodeBase64(encodePlainArtifactStoredContent(value));
    expect(await createArtifact({
        artifactId, actorUserId: owner.id, header: stored({ kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Reviewed pairs' }),
        body: stored({ body: 'work' }), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    })).toMatchObject({ ok: true });

    const sourceReaders = [owner, editor, viewer].map(account => ({ kind: 'account' as const, accountId: account.id }));
    const append = (name: string, observationId: string | null, text: string, sessionId?: string) => {
        const { manifest, ...prepared } = preparedView(name);
        return appendArtifactDesignBuild({
            ...prepared, actorAccountId: owner.id, artifactId,
            admitSourcesInTx: async () => ({ admittedSourceAudiences: [sourceReaders] }),
            manifest: { t: 'plain', v: {
                v: 1, design: designArtifactRef, author: { accountId: owner.id, kind: 'person' },
                ...(sessionId ? { sessionId } : {}),
                selection: { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } },
                views: manifest.v.views.map(pictures => ({ ...pictures, id: 'view', frameId: 'ledger', viewportId: 'phone', modeId: 'light' })),
                observations: observationId ? [
                    { id: observationId, number: 1, text, viewId: 'view', continuity: { placeId: 'header', conditionId: 'wrap' } },
                    { id: 'spacing', number: 2, text: 'Can we improve the spacing?', viewId: 'view' },
                ] : [],
            } },
        });
    };
    expect(await append('First', 'first', 'Keep the earlier wrap')).toEqual({ ok: true, number: 1 });
    expect(await append('Second', 'next', 'The wrap has changed')).toEqual({ ok: true, number: 2 });
    await db.artifactGrant.createMany({ data: [
        { artifactId, principalKind: 'account', accountId: editor.id, accessLevel: 'edit', createdByAccountId: owner.id },
        { artifactId, principalKind: 'account', accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id },
    ] });

    const app = createAuthenticatedTestApp({ authentication: 'real' });
    // Synchronize the two devices at the transport, after both have read the original version.
    let concurrentWrites: { arrived: number; ready: Promise<void>; release(): void } | undefined;
    app.addHook('onRequest', async request => {
        const gate = concurrentWrites;
        if (!gate || request.method !== 'PUT' || !request.url.endsWith('/2/decisions')) return;
        if (++gate.arrived === 2) gate.release();
        await gate.ready;
    });
    try {
        artifactsRoutes(app);
        featuresRoutes(app);
        registerAccountEncryptionRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const [actions, ids, store, home] = await Promise.all([
            load('../../../../../packages/plugins/design/src/actions/designBuildActions.ts') as Promise<PublicBuildActions>,
            load('../../../../../packages/plugins/design/src/actions/designActionIds.ts') as Promise<BuildIds>,
            load('../../../../cli/src/api/artifacts/accountArtifactStore.ts'),
            load('../../../../cli/src/api/client/serverHttpBaseUrl.ts'),
        ]);
        const cli = Object.assign({}, store, home) as CliBuilds;
        const { builtAccept, builtRead, builtDelete, builtSave } = ids.DESIGN_ACTION_IDS;
        expect(actions.designBuildActions[builtAccept]).toBeDefined();
        const openDevice = async (accountId: string) => {
            const token = await auth.createToken(accountId, undefined,
                { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
            const designBuilds = cli.createCredentialedAccountArtifactStore(
                { token, encryption: null, credentialProvenance: 'stored_session' }, { serverIdentityId: serverId }).bindDesignBuilds({
                signal: AbortSignal.timeout(30_000),
                async verifyHome(requested) { expect(requested).toBe(serverId); },
                async readOriginalImage() { throw new Error('No Session images in this decision journey'); },
            });
            // The Action invocation boundary supplies the requester's bound service.
            const context = { services: { designBuilds } } as PluginAccountActionContext;
            return (id: string, number: number | undefined, input: Readonly<Record<string, JsonValue>> = {}) =>
                cli.runWithServerHttpBaseUrl(origin, async () => actions.designBuildActions[id]!.run(
                    { designArtifactRef, ...(number === undefined ? {} : { number }), ...input }, context));
        };
        const [ownerDevice, editorDevice, viewerDevice] = await Promise.all([openDevice(owner.id), openDevice(editor.id), openDevice(viewer.id)]);
        await expect(viewerDevice(builtAccept, 1, { observationId: 'first' })).rejects.toMatchObject({ code: 'artifact_view_only' });
        await expect(editorDevice(builtAccept, 1, { observationId: 'first' })).resolves.toMatchObject({
            decisions: { first: { state: 'accepted', fromBuild: 1, note: 'Keep the earlier wrap' } },
        });
        const sealed = await db.artifactDesignBuild.findUniqueOrThrow({ where: { artifactId_number: { artifactId, number: 1 } } });
        expect(sealed).toMatchObject({ decisionVersion: 1, decisions: expect.any(Uint8Array) });
        const decisionBytes = 'decisions' in sealed && sealed.decisions instanceof Uint8Array
            ? sealed.decisions : new Uint8Array(0);
        expect(Buffer.from(decisionBytes).toString('utf8')).not.toContain('accepted');
        expect(sealed.storedSizeBytes).toBe(BigInt(sealed.manifest.byteLength + decisionBytes.byteLength));

        const secondAccount = await openDevice(viewer.id);
        await expect(secondAccount(builtRead, 2)).resolves.toMatchObject({
            decisions: { next: { state: 'to_confirm', fromBuild: 1, note: 'Keep the earlier wrap' } },
        });
        await expect(editorDevice(builtAccept, 2, { observationId: 'next', accepted: false })).resolves.toMatchObject({ decisions: {} });
        const reopened = await secondAccount(builtRead, 2);
        expect(reopened).toHaveProperty('decisions', {});

        let release!: () => void;
        const ready = new Promise<void>(resolve => { release = resolve; });
        concurrentWrites = { arrived: 0, ready, release };
        const updates = await Promise.allSettled([
            editorDevice(builtAccept, 2, { observationId: 'next' }),
            ownerDevice(builtAccept, 2, { observationId: 'spacing' }),
        ]);
        concurrentWrites = undefined;
        const [saved] = updates.filter(result => result.status === 'fulfilled');
        expect(updates.filter(result => result.status === 'rejected')).toEqual([
            expect.objectContaining({ reason: expect.objectContaining({ code: 'artifact_design_build_decisions_conflict' }) }),
        ]);
        expect(await secondAccount(builtRead, 2)).toHaveProperty('decisions', saved?.value && typeof saved.value === 'object'
            && 'decisions' in saved.value ? saved.value.decisions : null);

        // Model one unreadable historical decision while the selected Build and PNG remain intact.
        await db.artifactDesignBuild.update({
            where: { artifactId_number: { artifactId, number: 1 } },
            data: { decisions: Buffer.from('unreadable') },
        });
        await expect(secondAccount(builtRead, 2, { picture: { viewId: 'view', kind: 'built' } })).resolves.toMatchObject({
            number: 2, picture: { data: encodeBase64(Buffer.from('Secondbuilt')), mime: 'image/png' },
        });
        await expect(secondAccount(builtRead, 2)).resolves.toMatchObject({ number: 2, decisionsIncomplete: true });
        await expect(editorDevice(builtAccept, 2, { observationId: 'next' })).resolves.toMatchObject({
            decisions: { next: { state: 'accepted', fromBuild: 2 } }, decisionsIncomplete: true,
        });

        const token = await auth.createToken(owner.id, undefined,
            { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const current = await db.artifactDesignBuild.findUniqueOrThrow({ where: { artifactId_number: { artifactId, number: 2 } } });
        const invalid = await app.inject({
            method: 'PUT', url: `/v1/artifacts/${artifactId}/design-builds/2/decisions`,
            headers: { authorization: `Bearer ${token}` },
            payload: { expectedVersion: current.decisionVersion, decisions: { t: 'plain', v: { v: 1, decisions: { next: 'unknown' } } } },
        });
        expect(invalid.statusCode).toBe(503);
        expect(invalid.json()).toEqual({ error: 'artifact_content_unavailable' });
        await expect(secondAccount(builtRead, 2)).resolves.toMatchObject({
            decisions: { next: { state: 'accepted', fromBuild: 2 } },
        });

        const repair = { kind: 'repair', sessionId: 'repair-session', at: Date.now(),
            drawing: { viewId: 'view', words: 'Align the label', strokes: [[{ x: 0.1, y: 0.2 }]],
                place: { x: 0.1, y: 0.2, width: 0, height: 0 } } };
        const failure = { title: 'The app did not start', reason: 'Missing simulator', viewIds: ['view'] };
        const selection = { kind: 'revision', revision: { headerVersion: 1, bodyVersion: 1 } };
        const view = { id: 'view', frameId: 'ledger', viewportId: 'phone', modeId: 'light' };
        const failedLook = { ...failure, kind: 'failedLook', sessionId: repair.sessionId,
            at: expect.any(Number), targets: { selection, views: [view] } };
        await expect(viewerDevice(builtAccept, 2, { update: repair })).rejects.toMatchObject({ code: 'artifact_view_only' });
        await expect(editorDevice(builtAccept, 2, { update: repair })).resolves.toMatchObject({ repairs: [repair] });
        const failedSave = { requestId: randomUUID(), sessionId: repair.sessionId, selection, failedLook: failure,
            views: [{ ...view, missing: { reference: 'Unavailable', built: 'Missing simulator' } }] };
        await expect(viewerDevice(builtSave, undefined, failedSave)).rejects.toMatchObject({ code: 'artifact_view_only' });
        await expect(editorDevice(builtSave, undefined, failedSave)).resolves.toEqual({ number: 2, failedLook: failure });
        expect(await append('Third', null, '', repair.sessionId)).toEqual({ ok: true, number: 3 });
        await expect(secondAccount(builtRead, 2)).resolves.toMatchObject({
            decisions: { next: { state: 'accepted', fromBuild: 2 } }, failedLook,
            rightSinceByObservation: { next: 3 }, repairs: [{ ...repair, rightSinceBuild: 3 }],
        });
        expect(await secondAccount(builtRead, 3)).not.toHaveProperty('failedLook');
        await expect(editorDevice(builtAccept, 2, { update: repair, remove: true })).resolves.toMatchObject({ repairs: [], failedLook });
        await expect(secondAccount(builtRead, 2)).resolves.toMatchObject({ repairs: [] });

        await expect(ownerDevice(builtDelete, 1)).resolves.toEqual({ number: 1 });
        await expect(editorDevice(builtAccept, 1, { observationId: 'first' })).rejects.toMatchObject({ code: 'artifact_design_build_deleted' });
        await expect(secondAccount(builtRead, 1)).rejects.toMatchObject({ code: 'artifact_design_build_deleted' });

        await expect(reopenSavedPair(designArtifactRef, 2, (number, projection) => secondAccount(builtRead, number, { projection })))
            .resolves.toMatchObject({ kind: 'ready', cards: [{ state: 'first', current: { number: 2, view: { id: 'view' } } }] });
        const outsider = await openDevice((await makeAccount()).id);
        await expect(reopenSavedPair(designArtifactRef, 2, (number, projection) => outsider(builtRead, number, { projection })))
            .resolves.toEqual({ kind: 'unavailable' });
        await expect(ownerDevice(builtDelete, 2)).resolves.toEqual({ number: 2 });
        await expect(reopenSavedPair(designArtifactRef, 2, (number, projection) => secondAccount(builtRead, number, { projection })))
            .resolves.toEqual({ kind: 'unavailable' });
    } finally {
        concurrentWrites?.release();
        await app.close();
    }
}, 30_000);
