import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { logger } from '@/utils/logging/log';
import { readAccountPqModeConversionBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createAccountPqMigrationRecipient, createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createArtifact, createArtifactTx, deleteArtifact, updateArtifact, updateArtifactTx } from './artifactWriteService';

const plain = (value: unknown) => new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent(value)));
const plainKey = new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER));
const opaque = Uint8Array.of(2, 0, 9);

describe('Artifact writer (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;
    let actorUserId: string;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-artifact-writer-', initAuth: false, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'none', HAPPIER_DB_TX_MAX_RETRIES: '0' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });
    beforeEach(async () => { actorUserId = (await db.account.create({ data: { encryptionMode: 'plain' } })).id; });

    const content = () => ({ actorUserId, artifactId: randomUUID(), header: plain({ title: 'Title' }), body: plain({ body: 'Body' }), dataEncryptionKey: plainKey });
    const changes = () => db.accountChange.findMany({ where: { accountId: actorUserId }, select: { kind: true, entityId: true } });
    const read = (id: string) => db.artifact.findUniqueOrThrow({ where: { id } });

    it('lets a qualified transaction owner publish its one domain change instead of a generic Artifact change', async () => {
        expect(await inTx(tx => createArtifactTx(tx, { ...content(),
            markChanged: () => markAccountChanged(tx, { accountId: actorUserId, kind: 'account', entityId: 'qualified-fixture' }) })))
            .toMatchObject({ ok: true, didWrite: true });
        expect(await changes()).toEqual([{ kind: 'account', entityId: 'qualified-fixture' }]);
    });

    it('answers a repeated create without writing and refuses the id to another Account', async () => {
        const input = content();
        expect(await createArtifact(input)).toMatchObject({ ok: true, didWrite: true });
        const before = await db.account.findUniqueOrThrow({ where: { id: actorUserId }, select: { seq: true } });
        expect(await createArtifact(input)).toMatchObject({ ok: true, didWrite: false, artifact: { id: input.artifactId } });
        expect(await db.account.findUniqueOrThrow({ where: { id: actorUserId }, select: { seq: true } })).toEqual(before);

        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        expect(await createArtifact({ ...input, actorUserId: other.id })).toEqual({ ok: false, error: 'conflict' });
    });

    it('accepts only the representation matching the Account mode', async () => {
        const omittedValue = new TextEncoder().encode(JSON.stringify({ t: 'plain' }));
        for (const invalid of [{ header: opaque, body: opaque, dataEncryptionKey: opaque }, { header: omittedValue }]) {
            const input = { ...content(), ...invalid };
            expect(await createArtifact(input)).toEqual({ ok: false, error: 'invalid-params' });
            expect(await db.artifact.findUnique({ where: { id: input.artifactId } })).toBeNull();
        }
        const input = content();
        await createArtifact(input);
        const stored = await read(input.artifactId);
        for (const bytes of [opaque, omittedValue]) {
            expect(await updateArtifact({ actorUserId, artifactId: input.artifactId, header: { bytes, expectedVersion: 1 } }))
                .toEqual({ ok: false, error: 'invalid-params' });
        }
        expect(await read(input.artifactId)).toEqual(stored);
        // A plain row left in an E2EE Account is refused, not reinterpreted.
        await db.account.update({ where: { id: actorUserId }, data: { encryptionMode: 'e2ee' } });
        expect((await updateArtifact({ actorUserId, artifactId: input.artifactId, header: { bytes: plain({ title: 'New' }), expectedVersion: 1 } })).ok).toBe(false);
        expect((await deleteArtifact({ actorUserId, artifactId: input.artifactId })).ok).toBe(false);
        expect(await read(input.artifactId)).toEqual(stored);
    });

    it('updates under the expected versions and returns the current bytes to the write that lost', async () => {
        const input = content();
        await createArtifact(input);
        const write = (title: string) => updateArtifact({ actorUserId, artifactId: input.artifactId, header: { bytes: plain({ title }), expectedVersion: 1 } });
        const results = await Promise.all([write('First'), write('Second')]);
        expect(results.filter(result => result.ok)).toHaveLength(1);
        const winner = await read(input.artifactId);
        expect(winner).toMatchObject({ headerVersion: 2, bodyVersion: 1 });
        const lost = results.find(result => !result.ok);
        expect(lost).toMatchObject({ ok: false, error: 'version-mismatch', current: { headerVersion: 2, header: winner.header } });
    });

    it('names the place of an unexpected failure in the Home log without its message', async () => {
        const input = content();
        await createArtifact(input);
        const failingGuard = {
            async admitInTx() { throw new TypeError('private-title is not defined'); },
        };
        const diagnostic = vi.spyOn(logger, 'error');
        try {
            expect(await updateArtifact({ actorUserId, artifactId: input.artifactId, mutationGuard: failingGuard,
                header: { bytes: plain({ title: 'New' }), expectedVersion: 1 } })).toEqual({ ok: false, error: 'internal' });
            expect(await createArtifact({ ...content(), mutationGuard: failingGuard })).toEqual({ ok: false, error: 'internal' });
            for (const event of ['update', 'create']) {
                expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ module: 'artifact-write', event, errorClass: 'TypeError',
                    stackFrames: expect.arrayContaining([expect.objectContaining({ line: expect.any(Number) })]) }), expect.any(String));
            }
            expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private-title');
        } finally {
            diagnostic.mockRestore();
        }
    });

    it('requires the matching header version for a body-only write to the Account PQ head', async () => {
        const owner = await createAccountPqMigrationRecipient('plain', 61);
        const input = { ...content(), actorUserId: owner.id };
        expect(await createArtifact(input)).toMatchObject({ ok: true, didWrite: true });
        const app = createAuthenticatedTestApp();
        artifactsRoutes(app);
        try {
            const post = (body: string, expectedBodyVersion: number, expectedHeaderVersion?: number) => app.inject({
                method: 'POST', url: `/v1/artifacts/${input.artifactId}`, headers: { 'x-test-user-id': owner.id },
                payload: { body, expectedBodyVersion, ...(expectedHeaderVersion === undefined ? {} : { expectedHeaderVersion }) },
            });
            const plainWrite = await post(encodePlainArtifactStoredContent({ body: 'Plain edit' }), 1);
            expect(plainWrite.statusCode, plainWrite.body).toBe(200);
            expect(plainWrite.json()).toMatchObject({ success: true, bodyVersion: 2 });

            const dataKey = randomBytes(32);
            const binding = await inTx(tx => readAccountPqModeConversionBindingInTx(tx, owner.id, owner.enrollment));
            if (!binding) throw new Error('Missing fixture recipient');
            const { encryptedDataKey } = await sealAccountRecipientDataKey({
                recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(binding.binding) },
                purpose: 'artifact', dataKey, randomBytes,
            });
            const seal = async (value: unknown) => Buffer.from(await sealSessionDataKeyBundleV0(value, dataKey));
            // Model the committed head selected by the conversion test: a different header and key with the same body version.
            await db.account.update({ where: { id: owner.id }, data: { encryptionMode: 'e2ee' } });
            const encryptedHead = await db.artifact.update({ where: { id: input.artifactId }, data: {
                header: await seal({ title: 'Title' }), headerVersion: 2, body: await seal({ body: 'Plain edit' }),
                dataEncryptionKey: Buffer.from(encryptedDataKey, 'base64'), lastUpdateOperation: null,
            } });
            const sealedEdit = await seal({ body: 'Encrypted edit' });
            const encryptedEdit = sealedEdit.toString('base64');
            const selectedHead = { headerVersion: 2, bodyVersion: 2 };
            expect(await inTx(tx => updateArtifactTx(tx, {
                actorUserId: owner.id, artifactId: input.artifactId, body: { bytes: sealedEdit, expectedVersion: 2 },
            }, selectedHead))).toMatchObject({ ok: false, error: 'version-mismatch', current: selectedHead });
            for (const [body, basis] of [
                [encodePlainArtifactStoredContent({ body: 'Stale plain edit' }), undefined],
                [encodePlainArtifactStoredContent({ body: 'Stale plain edit' }), 1],
                [encryptedEdit, undefined],
            ] as const) {
                const stale = await post(body, 2, basis);
                expect(stale.statusCode, stale.body).toBe(200);
                expect(stale.json()).toMatchObject({ success: false, error: 'version-mismatch', currentBodyVersion: 2 });
                expect(await read(input.artifactId)).toEqual(encryptedHead);
            }
            const accepted = await post(encryptedEdit, 2, 2);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toMatchObject({ success: true, bodyVersion: 3 });
            const saved = await read(input.artifactId);
            expect([saved.headerVersion, saved.bodyVersion, Buffer.from(saved.body)]).toEqual([2, 3, Buffer.from(encryptedEdit, 'base64')]);
        } finally {
            await app.close();
        }
    });

    it('preserves a header-free body-only HTTP write on the retained legacy key envelope', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const dataKey = randomBytes(32);
        const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy',
            dataKey, recipientPublicKey: owner.contentPublicKey!, randomBytes });
        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
            header: await sealSessionDataKeyBundleV0({ title: 'Title' }, dataKey),
            body: await sealSessionDataKeyBundleV0({ body: 'Original' }, dataKey), dataEncryptionKey,
            headerVersion: 2, bodyVersion: 3,
        } });
        const app = createAuthenticatedTestApp();
        artifactsRoutes(app);
        try {
            const body = Buffer.from(await sealSessionDataKeyBundleV0({ body: 'Legacy edit' }, dataKey));
            const saved = await app.inject({ method: 'POST', url: `/v1/artifacts/${artifact.id}`,
                headers: { 'x-test-user-id': owner.id }, payload: { body: body.toString('base64'), expectedBodyVersion: 3 } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toMatchObject({ success: true, bodyVersion: 4 });
            const row = await read(artifact.id);
            expect([row.headerVersion, row.bodyVersion, Buffer.from(row.body)]).toEqual([2, 4, body]);
        } finally {
            await app.close();
        }
    });

    it('checks a linked Artifact reference after an independent header edit', async () => {
        const kind = DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1;
        const header = (title: string) => plain({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title });
        const input = { ...content(), kind, header: header('Original') };
        expect(await createArtifact(input)).toMatchObject({ ok: true, didWrite: true });
        const admittedReference = { headerVersion: 1, bodyVersion: 1 };

        const independent = await updateArtifact({ actorUserId, artifactId: input.artifactId,
            header: { bytes: header('Changed'), expectedVersion: admittedReference.headerVersion } });
        expect(independent).toMatchObject({ ok: true, header: { version: 2 } });
        const afterHeaderEdit = await read(input.artifactId);
        const write = { actorUserId, artifactId: input.artifactId, kind,
            body: { bytes: plain({ body: 'Replacement' }), expectedVersion: admittedReference.bodyVersion } };
        expect(await inTx(tx => updateArtifactTx(tx, write, admittedReference)))
            .toMatchObject({ ok: false, error: 'version-mismatch', current: { headerVersion: 2, bodyVersion: 1 } });
        expect(await read(input.artifactId)).toEqual(afterHeaderEdit);

        expect(await inTx(tx => updateArtifactTx(tx, write, { headerVersion: 2, bodyVersion: 1 })))
            .toMatchObject({ ok: true, body: { version: 2 } });
        expect(await read(input.artifactId)).toMatchObject({ kind, header: afterHeaderEdit.header, headerVersion: 2, bodyVersion: 2 });
    });

    it('deletes once', async () => {
        const input = content();
        await createArtifact(input);
        expect(await deleteArtifact({ actorUserId, artifactId: input.artifactId })).toMatchObject({ ok: true });
        expect(await db.artifact.findUnique({ where: { id: input.artifactId } })).toBeNull();
        expect(await changes()).toEqual([{ kind: 'artifact', entityId: input.artifactId }]);
        expect(await deleteArtifact({ actorUserId, artifactId: input.artifactId })).toEqual({ ok: false, error: 'not-found' });
    });

    it.each([
        { action: 'updateMany', retired: false, revisionChecked: false },
        { action: 'deleteMany', retired: true, revisionChecked: true },
    ])('reports storage failure with retirement committed: $retired', async ({ action, retired, revisionChecked }) => {
        const input = content();
        expect(await createArtifact(input)).toMatchObject({ ok: true, didWrite: true });
        const app = createAuthenticatedTestApp();
        artifactsRoutes(app);
        try {
            const url = `/v1/artifacts/${input.artifactId}`;
            const request = { method: 'DELETE' as const, url: revisionChecked ? `${url}/revision/1/1` : url,
                headers: { 'x-test-user-id': actorUserId } };
            const stopFault = observeSqliteRequests({ before: query => {
                if (query.model === 'Artifact' && query.action === action) {
                    throw Object.assign(new Error('Fixture transaction conflict'), { code: 'P2034' });
                }
            } });
            const failure = await app.inject(request).finally(stopFault);
            expect((await read(input.artifactId)).deletedAt).toEqual(retired ? expect.any(Date) : null);
            const visible = await app.inject({ method: 'GET', url, headers: request.headers });
            expect(visible.statusCode, visible.body).toBe(retired ? 404 : 200);
            expect(failure.statusCode, failure.body).toBe(503);
            const body = failure.json();
            const code = 'database_transaction_conflict_exhausted';
            expect(body).toEqual({ error: code, statusCode: 503, ...(retired ? { retired: true } : {}) });
            expect(readHomeDomainConfirmedRollbackV1(failure.statusCode, body)).toEqual(retired ? null : { code, details: body });
            const retry = await app.inject(request);
            expect(retry.statusCode, retry.body).toBe(200);
            expect(await db.artifact.findUnique({ where: { id: input.artifactId } })).toBeNull();
        } finally {
            await app.close();
        }
    });

    it.each(['ui', 'package-asset'] as const)('keeps a plugin %s archive out of the generic writer', async archive => {
        const input = content();
        await createArtifact(input);
        const release = await db.accountPluginRelease.create({ data: { accountId: actorUserId, pluginId: 'com.acme.assets', version: '1.0.0',
            archiveDigestSha256: '0'.repeat(64), normalizedManifest: {}, collectionContracts: {}, uiSlots: [],
            ...(archive === 'package-asset' ? { packageAssetArtifactId: input.artifactId } : {}) } });
        if (archive === 'ui') await db.accountPluginUiArtifact.create({ data: { releaseId: release.id, contributionId: 'panel', tier: 'web',
            platform: 'any', artifactId: input.artifactId, artifactDigest: '0'.repeat(64), compatibility: {} } });
        const stored = await read(input.artifactId);
        expect(await createArtifact(input)).toEqual({ ok: false, error: 'conflict' });
        expect(await updateArtifact({ actorUserId, artifactId: input.artifactId, header: { bytes: plain({ title: 'New' }), expectedVersion: 1 } }))
            .toEqual({ ok: false, error: 'not-found' });
        expect(await deleteArtifact({ actorUserId, artifactId: input.artifactId })).toEqual({ ok: false, error: 'not-found' });
        expect(await read(input.artifactId)).toEqual(stored);
    });

    describe('Account transition inventory over HTTP', () => {
        const inventory = async (accountId: string, query = '') => {
            const app = createAuthenticatedTestApp();
            artifactsRoutes(app);
            try {
                return await app.inject({ method: 'GET', url: `/v1/account/encryption/artifacts${query}`, headers: { 'x-test-user-id': accountId } });
            } finally { await app.close(); }
        };

        it('pages every Account-owned row with its complete retained history', async () => {
            const ids: string[] = [];
            for (let index = 0; index < 3; index += 1) {
                const input = content();
                await createArtifact(input);
                await db.artifactRevision.create({ data: { artifactId: input.artifactId, bodyVersion: 0, body: plain({ body: 'Retained' }) } });
                ids.push(input.artifactId);
            }
            const first = await inventory(actorUserId, '?limit=2');
            expect(first.statusCode, first.body).toBe(200);
            expect(first.json().items).toHaveLength(2);
            expect(first.json().items[0]).toMatchObject({ ownership: { kind: 'ordinary' },
                revisions: [{ bodyVersion: 0, body: encodePlainArtifactStoredContent({ body: 'Retained' }) }] });
            const next = await inventory(actorUserId, `?limit=2&afterId=${first.json().nextCursor}`);
            expect(next.json()).toMatchObject({ nextCursor: null });
            expect([...first.json().items, ...next.json().items].map((item: { id: string }) => item.id)).toEqual([...ids].sort());
            const other = await db.account.create({ data: { encryptionMode: 'plain' } });
            expect((await inventory(other.id)).json()).toMatchObject({ ownerAccountId: other.id, items: [] });
        });

        it.each(['head', 'history', 'mode', 'foreign-plugin'] as const)('refuses %s inconsistency without disclosing an inventory', async mismatch => {
            const input = content();
            await createArtifact(input);
            if (mismatch === 'head') await db.artifact.update({ where: { id: input.artifactId }, data: { header: opaque } });
            if (mismatch === 'history') await db.artifactRevision.create({ data: { artifactId: input.artifactId, bodyVersion: 0, body: opaque } });
            if (mismatch === 'mode') await db.account.update({ where: { id: actorUserId }, data: { encryptionMode: 'e2ee' } });
            if (mismatch === 'foreign-plugin') {
                const other = await db.account.create({ data: { encryptionMode: 'plain' } });
                await db.accountPluginRelease.create({ data: { accountId: other.id, pluginId: 'com.acme.archive', version: '1.0.0',
                    archiveDigestSha256: '0'.repeat(64), normalizedManifest: {}, collectionContracts: {}, uiSlots: [], packageAssetArtifactId: input.artifactId } });
            }
            const response = await inventory(actorUserId);
            expect(response.statusCode).toBe(503);
            expect(response.json()).toEqual({ error: 'artifact_content_unavailable' });
        });
    });
});
