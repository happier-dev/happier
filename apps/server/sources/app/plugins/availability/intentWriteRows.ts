import type { PluginCollectionContractRefV1 } from '@happier-dev/protocol/plugins/data/collectionContractRefV1';
import type { PluginAccountPluginIntentV1 } from '@happier-dev/protocol/plugins/availability/v1';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';

/**
 * Persist the admitted intent CAS without making Prisma walk and encode every
 * Machine manifest under the Account lock. The caller captures declaration JSON
 * before admission; dialect differences here are storage encoding only.
 */
export async function updateIntentRow(tx: Tx, input: Readonly<{
    accountId: string;
    pluginId: string;
    revision: bigint;
    desiredVersion: string | null;
    enabled: boolean;
    projectScope: PluginAccountPluginIntentV1['projectScope'];
    offlineUiHosting: 'disabled' | 'enabled';
    writableCollections: readonly PluginCollectionContractRefV1[];
    releaseLessDeclarationText?: string | null;
}>): Promise<number> {
    const prisma = getActivePrismaRuntime();
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const identifier = (name: string) => prisma.raw(provider === 'mysql' ? `\`${name}\`` : `"${name}"`);
    const json = (text: string | null) => provider === 'sqlite' ? prisma.sql`${text}`
        : prisma.sql`CAST(${text} AS ${prisma.raw(provider === 'mysql' ? 'JSON' : 'JSONB')})`;
    return await tx.$executeRaw(prisma.sql`
        UPDATE ${identifier('AccountPluginIntent')}
        SET ${identifier('desiredVersion')} = ${input.desiredVersion},
            ${identifier('enabled')} = ${input.enabled},
            ${identifier('projectScope')} = ${json(input.projectScope === undefined ? null : JSON.stringify(input.projectScope))},
            ${identifier('offlineUiHosting')} = ${input.offlineUiHosting},
            ${identifier('writableCollections')} = ${json(JSON.stringify(input.writableCollections))},
            ${input.releaseLessDeclarationText === undefined ? prisma.empty
                : prisma.sql`${identifier('releaseLessDeclaration')} = ${json(input.releaseLessDeclarationText)},`}
            ${identifier('revision')} = ${identifier('revision')} + 1,
            ${identifier('updatedAt')} = ${new Date()}
        WHERE ${identifier('accountId')} = ${input.accountId}
            AND ${identifier('pluginId')} = ${input.pluginId}
            AND ${identifier('revision')} = ${input.revision}
    `);
}

/** Replace only the declaration references of many intents, each at its read revision. Returns the rows written. */
export async function updateIntentDeclarationReferences(tx: Tx, accountId: string,
    writes: readonly Readonly<{ pluginId: string; revision: bigint; referenceText: string | null }>[],
): Promise<number> {
    const prisma = getActivePrismaRuntime();
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const identifier = (name: string) => prisma.raw(provider === 'mysql' ? `\`${name}\`` : `"${name}"`);
    const json = (text: string | null) => provider === 'sqlite' ? prisma.sql`${text}`
        : prisma.sql`CAST(${text} AS ${prisma.raw(provider === 'mysql' ? 'JSON' : 'JSONB')})`;
    let updated = 0;
    for (const chunk of portableQueryChunks({ values: writes, bindingsPerValue: 4, fixedBindings: 2 })) {
        updated += await tx.$executeRaw(prisma.sql`
            UPDATE ${identifier('AccountPluginIntent')}
            SET ${identifier('releaseLessDeclaration')} = CASE ${identifier('pluginId')} ${prisma.join(chunk.map(write =>
                prisma.sql`WHEN ${write.pluginId} THEN ${json(write.referenceText)}`), ' ')} END,
                ${identifier('revision')} = ${identifier('revision')} + 1,
                ${identifier('updatedAt')} = ${new Date()}
            WHERE ${identifier('accountId')} = ${accountId} AND (${prisma.join(chunk.map(write =>
                prisma.sql`(${identifier('pluginId')} = ${write.pluginId} AND ${identifier('revision')} = ${write.revision})`), ' OR ')})
        `);
    }
    return updated;
}
