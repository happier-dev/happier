import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { resolveLocalPrivateFilesDir } from '@/storage/privateFiles/privateFilesLocal';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { appendArtifactDesignBuild, listArtifactDesignBuilds } from './artifactDesignBuildService';
import { createArtifact } from './artifactWriteService';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'aaw-built-save-append-', initEncrypt: true, initFiles: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: 'server_sealed',
            HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: '4096' },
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
        ...preparedView('Quota example', kind => Buffer.alloc(4096, kind)),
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
