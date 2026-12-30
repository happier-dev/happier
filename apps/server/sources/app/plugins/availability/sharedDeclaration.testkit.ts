import { expect, it } from 'vitest';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest/v2';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { compactReleaseLessDeclarations, createReleaseLessDeclarationV1 } from './currentDeclaration';
import { applyPluginDeclarationWritesTx } from './declarationWriteRows';
import { createPluginAvailabilityOperations } from './operations';

export function sharedDeclarationStorageCases(label: string) {
    const operations = createPluginAvailabilityOperations({ resolveHostingCapability: () => ({ enabled: false }) });
    const manifest = (pluginId: string, version: string) => PluginManifestV2Schema.parse({
        schemaVersion: 2, id: pluginId, version, displayName: 'Shared declaration',
        engines: { happier: '^1.0.0' }, contributes: {}, metadata: { marker: 'full-manifest' },
    });
    const account = async () => (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
    const claim = (accountId: string, body: ReturnType<typeof manifest>) =>
        operations.claimCollectionWriters({ accountId, input: { manifest: body } });
    const usage = (pluginId: string) => db.accountPluginDeclarationBody.findMany({
        where: { pluginId }, select: { manifest: true, declarationDigest: true },
    });
    const shared = (pluginId: string) => {
        const prisma = getActivePrismaRuntime();
        const mysql = getDbProviderFromEnv(process.env, 'postgres') === 'mysql';
        const id = (name: string) => prisma.raw(mysql ? '`' + name + '`' : '"' + name + '"');
        return db.$queryRaw<{ declarationDigest: string }[]>(prisma.sql`
            SELECT ${id('declarationDigest')} FROM ${id('SharedPluginDeclarationBody')} WHERE ${id('pluginId')} = ${pluginId}
        `);
    };
    const read = (accountId: string, body: ReturnType<typeof manifest>) => {
        const { manifestDigestSha256: digest } = createReleaseLessDeclarationV1(body);
        return expect(operations.readIntent({ accountId, input: { pluginId: body.id, declarationDigests: [digest] } }))
            .resolves.toMatchObject({ declarationBodies: [{ declarationDigestSha256: digest, manifest: body }] });
    };

    it('shares reserved bodies while retaining Account usage and digest admission', async () => {
        const first = await account();
        const second = await account();
        const outsider = await account();
        const body = manifest(`happier.${label}-shared-declaration`, '1.0.0');
        const foreign = manifest(`example.${label}-local-declaration`, '1.0.0');
        const digest = createReleaseLessDeclarationV1(body).manifestDigestSha256;
        for (const owner of [first, second]) {
            await claim(owner, body);
            await claim(owner, foreign);
            await read(owner, body);
            await read(owner, foreign);
        }
        for (const manifestDigestSha256 of [digest, `sha256:${'0'.repeat(64)}`]) {
            await expect(operations.claimCollectionWriters({
                accountId: outsider, input: { pluginId: body.id, manifestDigestSha256 },
            })).rejects.toMatchObject({ code: 'plugin_declaration_not_found' });
        }
        expect(await usage(body.id)).toEqual(Array(2).fill({ manifest: {}, declarationDigest: digest }));
        expect(await shared(body.id)).toEqual([{ declarationDigest: digest }]);
        expect(await usage(foreign.id)).toHaveLength(2);
        expect((await usage(foreign.id)).map(row => row.manifest)).toEqual([foreign, foreign]);
        expect(await shared(foreign.id)).toEqual([]);

        const next = manifest(body.id, '2.0.0');
        const nextDigest = createReleaseLessDeclarationV1(next).manifestDigestSha256;
        await claim(first, next);
        await read(second, body);
        expect(await shared(body.id)).toContainEqual({ declarationDigest: digest });
        await claim(second, next);
        expect(await shared(body.id)).toEqual([{ declarationDigest: nextDigest }]);

        await db.account.deleteMany({ where: { id: { in: [first, second] } } });
        await claim(outsider, body);
        await read(outsider, body);
        expect(await shared(body.id)).toEqual([{ declarationDigest: digest }]);
    });

    it('keeps the declaration of a disabled plugin for when it is enabled again', async () => {
        const accountId = await account();
        const body = manifest(`happier.${label}-disabled`, '1.0.0');
        let { revision } = (await claim(accountId, body)).intent;
        for (const enabled of [false, true]) {
            const { intent } = await operations.setIntent({ accountId, input: { pluginId: body.id, enabled,
                desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: [], expectedRevision: revision } });
            revision = intent.revision;
        }
        await read(accountId, body);
    });

    it.each([2, 3])('reads a reserved V%i inline declaration and shares the next one', async version => {
        const owner = await account();
        const body = manifest(`happier.${label}-inline-v${version}`, '1.0.0');
        const declaration = createReleaseLessDeclarationV1(body);
        const inline = version === 2 ? { schemaVersion: 2, machines: [], legacyDeclaration: declaration }
            : compactReleaseLessDeclarations(declaration, body.id);
        await db.accountPluginIntent.create({ data: {
            accountId: owner, pluginId: body.id, desiredVersion: null, enabled: true,
            writableCollections: [], releaseLessDeclaration: JSON.parse(JSON.stringify(inline)),
        } });
        await read(owner, body);
        const next = manifest(body.id, '2.0.0');
        await claim(owner, next);
        await read(owner, next);
        expect((await usage(body.id)).map(row => row.manifest)).toEqual([{}]);
        expect(await shared(body.id)).toEqual([{ declarationDigest: createReleaseLessDeclarationV1(next).manifestDigestSha256 }]);
    });

    it('preserves a declaration claimed while another Account replaces its last use', async () => {
        const first = await account();
        const second = await account();
        const body = manifest(`happier.${label}-contended-declaration`, '1.0.0');
        const next = manifest(body.id, '2.0.0');
        await claim(first, body);
        await Promise.all([claim(first, next), claim(second, body)]);
        await read(first, next);
        await read(second, body);
        expect(await usage(body.id)).toHaveLength(2);
        expect(await shared(body.id)).toHaveLength(2);
    });

    it('keeps a body claimed after a serializable removal has begun', async () => {
        if (label === 'sqlite') return; // One writer at a time; the removal could not begin before the claim.
        const first = await account();
        const second = await account();
        const body = manifest(`happier.${label}-serializable-removal`, '1.0.0');
        const digest = createReleaseLessDeclarationV1(body).manifestDigestSha256;
        await claim(first, body);
        let claimed: Promise<unknown> | undefined;
        await inTx(async tx => {
            await tx.account.findUniqueOrThrow({ where: { id: first }, select: { id: true } });
            await (claimed ??= claim(second, body));
            await applyPluginDeclarationWritesTx(tx, first, [{ pluginId: body.id, clear: false, change: { inserted: [], retired: [digest] } }]);
        }, { isolationLevel: 'Serializable' });
        await db.account.delete({ where: { id: first } }); // Its intent still names the removed body.
        await read(second, body);
        expect(await usage(body.id)).toHaveLength(1);
    });
}
