import { isReservedHappierPluginId } from '@happier-dev/protocol/plugins/plugin-id';

import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { PluginDeclarationChange } from './currentDeclaration';

export type PluginDeclarationWrite = Readonly<{
    pluginId: string;
    change: Pick<PluginDeclarationChange, 'inserted' | 'retired'> | undefined;
    clear: boolean;
}>;

/** Call after creating the intents or winning their revision CAS, in the same transaction. */
export async function applyPluginDeclarationWritesTx(
    tx: Tx,
    accountId: string,
    writes: readonly PluginDeclarationWrite[],
): Promise<void> {
    if (writes.length === 0) return;
    const prisma = getActivePrismaRuntime();
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const name = (identifier: string) => prisma.raw(provider === 'mysql' ? `\`${identifier}\`` : `"${identifier}"`);
    const table = name('AccountPluginDeclarationBody');
    const sharedTable = name('SharedPluginDeclarationBody');
    const accountColumn = name('accountId');
    const pluginColumn = name('pluginId');
    const digestColumn = name('declarationDigest');
    const manifestColumn = name('manifest');
    const sameDigest = prisma.sql`u.${pluginColumn} = s.${pluginColumn} AND u.${digestColumn} = s.${digestColumn}`;
    const unused = prisma.sql`NOT EXISTS (SELECT 1 FROM ${table} u WHERE ${sameDigest})`;
    const json = (text: string) => provider === 'sqlite' ? prisma.sql`json(${text})`
        : provider === 'mysql' ? prisma.sql`CAST(${text} AS JSON)` : prisma.sql`CAST(${text} AS jsonb)`;
    const reserved = writes.filter(({ pluginId }) => isReservedHappierPluginId(pluginId));
    const reservedIds = new Set(reserved.map(({ pluginId }) => pluginId));

    type SharedKey = { pluginId: string; declarationDigest: string };
    const locked: SharedKey[] = [];
    if (provider !== 'sqlite') {
        // Serialize on the body before dropping this Account's usage. Also pick up
        // orphaned bodies from Account FK cascades when this plugin is next written.
        for (const ids of portableQueryChunks({ values: [...reservedIds].sort(), bindingsPerValue: 1, fixedBindings: 1 })) {
            const keys = await tx.$queryRaw<SharedKey[]>(prisma.sql`
                SELECT s.${pluginColumn}, s.${digestColumn} FROM ${sharedTable} s
                WHERE s.${pluginColumn} IN (${prisma.join([...ids])})
                    AND (${unused} OR EXISTS (SELECT 1 FROM ${table} u WHERE ${sameDigest} AND u.${accountColumn} = ${accountId}))
                ORDER BY s.${pluginColumn}, s.${digestColumn} FOR UPDATE
            `);
            for (const key of keys) locked.push(key);
        }
    }

    const collect = (entries: readonly PluginDeclarationWrite[]) => entries.flatMap(({ pluginId, change }) =>
        (change?.inserted ?? []).map(body => ({ ...body, pluginId })));
    const byKey = collect(reserved).sort((a, b) => a.pluginId < b.pluginId ? -1 : a.pluginId > b.pluginId ? 1
        : a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0);
    // The existing body's row must really be updated: a serializable removal that began earlier then
    // replays instead of deleting a body this Account has just begun to use. The JSON isn't rewritten.
    const sharedConflict = provider === 'mysql'
        ? prisma.sql`ON DUPLICATE KEY UPDATE ${digestColumn} = ${digestColumn}`
        : provider === 'postgres' || provider === 'pglite'
            ? prisma.sql`ON CONFLICT (${pluginColumn}, ${digestColumn}) DO UPDATE SET ${pluginColumn} = EXCLUDED.${pluginColumn}`
            : prisma.sql`ON CONFLICT (${pluginColumn}, ${digestColumn}) DO NOTHING`;
    // The Home computed each digest from this manifest. A digest named by the claimant must never get here:
    // the body is shared by every Account.
    for (const bodies of portableQueryChunks({ values: byKey, bindingsPerValue: 3 })) {
        const values = bodies.map(({ pluginId, digest, manifestText }) => prisma.sql`(${pluginId}, ${digest}, ${json(manifestText)})`);
        await tx.$executeRaw(prisma.sql`INSERT INTO ${sharedTable}
            (${pluginColumn}, ${digestColumn}, ${manifestColumn}) VALUES ${prisma.join(values)} ${sharedConflict}`);
    }

    const onConflict = provider === 'mysql'
        ? prisma.sql`ON DUPLICATE KEY UPDATE ${digestColumn} = ${digestColumn}`
        : prisma.sql`ON CONFLICT (${accountColumn}, ${pluginColumn}, ${digestColumn}) DO NOTHING`;
    for (const bodies of portableQueryChunks({ values: collect(writes), bindingsPerValue: 4 })) {
        const values = bodies.map(({ pluginId, digest, manifestText }) =>
            prisma.sql`(${accountId}, ${pluginId}, ${digest}, ${json(reservedIds.has(pluginId) ? '{}' : manifestText)})`);
        await tx.$executeRaw(prisma.sql`INSERT INTO ${table}
            (${accountColumn}, ${pluginColumn}, ${digestColumn}, ${manifestColumn}) VALUES ${prisma.join(values)} ${onConflict}`);
    }
    const cleared = writes.filter(({ clear }) => clear).map(({ pluginId }) => pluginId);
    for (const ids of portableQueryChunks({ values: cleared, bindingsPerValue: 1, fixedBindings: 1 })) {
        await tx.accountPluginDeclarationBody.deleteMany({ where: { accountId, pluginId: { in: [...ids] } } });
    }
    const retired = writes.flatMap(({ pluginId, change }) => (change?.retired ?? [])
        .map(declarationDigest => ({ pluginId, declarationDigest })));
    for (const bodies of portableQueryChunks({ values: retired, bindingsPerValue: 2, fixedBindings: 1 })) {
        await tx.accountPluginDeclarationBody.deleteMany({ where: { accountId, OR: [...bodies] } });
    }

    if (provider === 'sqlite') {
        // The SQLite writer already owns the write transaction.
        for (const ids of portableQueryChunks({ values: [...reservedIds], bindingsPerValue: 1 })) {
            await tx.$executeRaw(prisma.sql`DELETE FROM ${sharedTable} AS s
                WHERE s.${pluginColumn} IN (${prisma.join([...ids])}) AND ${unused}`);
        }
    } else {
        const from = provider === 'mysql' ? prisma.sql`DELETE s FROM ${sharedTable} s` : prisma.sql`DELETE FROM ${sharedTable} s`;
        for (const keys of portableQueryChunks({ values: locked, bindingsPerValue: 2 })) {
            const pairs = keys.map(({ pluginId, declarationDigest }) => prisma.sql`(${pluginId}, ${declarationDigest})`);
            // A new statement sees usage committed before the lock was acquired.
            await tx.$executeRaw(prisma.sql`${from}
                WHERE (s.${pluginColumn}, s.${digestColumn}) IN (${prisma.join(pairs)}) AND ${unused}`);
        }
    }
}
