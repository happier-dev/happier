import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { PluginDeclarationChange } from './currentDeclaration';

export type PluginDeclarationWrite = Readonly<{
    pluginId: string;
    change: PluginDeclarationChange | undefined;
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
    const accountColumn = name('accountId');
    const pluginColumn = name('pluginId');
    const digestColumn = name('declarationDigest');
    // A retained body can already hold this immutable digest during an inline-to-split write.
    // MySQL's only unique key on this table is the same three-column primary key.
    const onConflict = provider === 'mysql'
        ? prisma.sql`ON DUPLICATE KEY UPDATE ${digestColumn} = ${digestColumn}`
        : prisma.sql`ON CONFLICT (${accountColumn}, ${pluginColumn}, ${digestColumn}) DO NOTHING`;

    const inserted = writes.flatMap(({ pluginId, change }) => (change?.inserted ?? [])
        .map(body => ({ ...body, pluginId })));
    for (const bodies of portableQueryChunks({ values: inserted, bindingsPerValue: 4, fixedBindings: 0 })) {
        const values = bodies.map(({ pluginId, digest, manifestText }) => {
            const body = provider === 'sqlite' ? prisma.sql`json(${manifestText})`
                : provider === 'mysql' ? prisma.sql`CAST(${manifestText} AS JSON)`
                : prisma.sql`CAST(${manifestText} AS jsonb)`;
            return prisma.sql`(${accountId}, ${pluginId}, ${digest}, ${body})`;
        });
        await tx.$executeRaw(prisma.sql`INSERT INTO ${table}
            (${accountColumn}, ${pluginColumn}, ${digestColumn}, ${name('manifest')}) VALUES ${prisma.join(values)} ${onConflict}`);
    }
    for (const { pluginId, clear } of writes) {
        if (clear) await tx.$executeRaw(prisma.sql`DELETE FROM ${table} WHERE ${accountColumn} = ${accountId} AND ${pluginColumn} = ${pluginId}`);
    }
    const retired = writes.flatMap(({ pluginId, change }) => (change?.retired ?? [])
        .map(declarationDigest => ({ pluginId, declarationDigest })));
    for (const bodies of portableQueryChunks({ values: retired, bindingsPerValue: 2, fixedBindings: 1 })) {
        await tx.accountPluginDeclarationBody.deleteMany({ where: { accountId, OR: [...bodies] } });
    }
}
