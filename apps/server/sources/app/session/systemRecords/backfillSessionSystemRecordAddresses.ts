import type { Prisma } from "@prisma/client";
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { SESSION_SYSTEM_RECORD_VERSION_MAX } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRevision';

import { deriveSessionSystemRecordAddressKeys } from "./sessionSystemRecordAddressKeys";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import {
    getDbProviderFromEnv,
    resolveDbSqlDialect,
    type DbProvider,
} from "@/config/databaseProvider";
import { loadDefaultPrismaClientModule } from "@/storage/prismaClientConstruction";

export const SESSION_SYSTEM_RECORD_BACKFILL_PAGE_MAX = 500;

const sql = loadDefaultPrismaClientModule().Prisma;

type BackfillClient = Pick<Prisma.TransactionClient, "sessionSystemRecord" | "$queryRawUnsafe">
    & Partial<Pick<Prisma.TransactionClient, "$executeRawUnsafe">>;
type SessionSystemRecordAuditClient = Pick<Prisma.TransactionClient, "sessionSystemRecord">;

type ExpandedAddressRow = Readonly<{
    id: string;
    namespace: string;
    localId: string;
}>;

async function readExpandedAddressRows(params: Readonly<{
    db: BackfillClient;
    provider: DbProvider;
    afterId?: string;
    limit: number;
}>): Promise<readonly ExpandedAddressRow[]> {
    const quote = params.provider === "mysql" ? "`" : '"';
    const bind = resolveDbSqlDialect(params.provider) === "postgres"
        ? (index: number) => `$${index}`
        : () => "?";
    const afterClause = params.afterId === undefined
        ? ""
        : `AND ${quote}id${quote} > ${bind(1)}`;
    const values = params.afterId === undefined
        ? [params.limit]
        : [params.afterId, params.limit];
    const limitPlaceholder = bind(values.length);
    const query = `
        SELECT ${quote}id${quote}, ${quote}namespace${quote}, ${quote}localId${quote}
        FROM ${quote}SessionSystemRecord${quote}
        WHERE (
            ${quote}ownerKind${quote} IS NULL
            OR ${quote}namespaceAddressKey${quote} IS NULL
            OR ${quote}recordAddressKey${quote} IS NULL
        )
        ${afterClause}
        ORDER BY ${quote}id${quote} ASC
        LIMIT ${limitPlaceholder}
    `;
    return await params.db.$queryRawUnsafe<ExpandedAddressRow[]>(query, ...values);
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
    if (left.byteLength !== right.byteLength) return false;
    return left.every((value, index) => value === right[index]);
}

export async function backfillSessionSystemRecordAddressesPage(params: Readonly<{
    db: BackfillClient;
    provider?: DbProvider;
    afterId?: string;
    limit?: number;
}>): Promise<Readonly<{ processed: number; updated: number; nextAfterId: string | null }>> {
    const limit = Math.max(1, Math.min(SESSION_SYSTEM_RECORD_BACKFILL_PAGE_MAX, Math.floor(params.limit ?? 100)));
    const provider = params.provider ?? getDbProviderFromEnv(process.env, "postgres");
    const rows = await readExpandedAddressRows({
        db: params.db,
        provider,
        ...(params.afterId === undefined ? {} : { afterId: params.afterId }),
        limit,
    });

    let updated = 0;
    if (rows.length > 1 && typeof params.db.$executeRawUnsafe === "function") {
        const prepared = rows.map((row) => ({
            id: row.id,
            keys: deriveSessionSystemRecordAddressKeys({
                ownerKind: "host",
                pluginId: null,
                namespace: row.namespace,
                localId: row.localId,
            }),
        }));
        const quote = provider === "mysql" ? "`" : '"';
        const dialect = resolveDbSqlDialect(provider);
        const identifier = (name: string) => sql.raw(`${quote}${name}${quote}`);
        const table = identifier("SessionSystemRecord");
        const idCol = identifier("id");
        const ownerKindCol = identifier("ownerKind");
        const pluginIdCol = identifier("pluginId");
        const namespaceKeyCol = identifier("namespaceAddressKey");
        const recordKeyCol = identifier("recordAddressKey");
        const versionCol = identifier("version");
        const updatedAtCol = identifier("updatedAt");
        const now = new Date();
        for (const chunk of portableQueryChunks({ values: prepared, bindingsPerValue: 5, fixedBindings: 3 })) {
            const nsCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.id} THEN ${item.keys.namespaceAddressKey}`),
                " ",
            );
            const recCases = sql.join(
                chunk.map((item) => sql.sql`WHEN ${item.id} THEN ${item.keys.recordAddressKey}`),
                " ",
            );
            const idList = sql.join(chunk.map((item) => sql.sql`${item.id}`));
            const statement = sql.sql`
                UPDATE ${table}
                SET ${ownerKindCol} = ${"host"},
                    ${pluginIdCol} = NULL,
                    ${namespaceKeyCol} = CASE ${idCol} ${nsCases} ELSE ${namespaceKeyCol} END,
                    ${recordKeyCol} = CASE ${idCol} ${recCases} ELSE ${recordKeyCol} END,
                    ${versionCol} = 1,
                    ${updatedAtCol} = ${now}
                WHERE ${idCol} IN (${idList})
            `;
            // Generated clients can use different Sql classes. Send the dialect's
            // statement and bound values through the transaction we were given.
            updated += Number(await params.db.$executeRawUnsafe(
                dialect === "postgres" ? statement.text : statement.sql,
                ...statement.values,
            ));
        }
    } else {
        for (const row of rows) {
            const keys = deriveSessionSystemRecordAddressKeys({
                ownerKind: "host",
                pluginId: null,
                namespace: row.namespace,
                localId: row.localId,
            });
            const result = await params.db.sessionSystemRecord.updateMany({
                where: { id: row.id },
                data: {
                    ownerKind: "host",
                    pluginId: null,
                    namespaceAddressKey: keys.namespaceAddressKey,
                    recordAddressKey: keys.recordAddressKey,
                    version: 1,
                },
            });
            updated += result.count;
        }
    }

    return {
        processed: rows.length,
        updated,
        nextAfterId: rows.length === limit ? rows.at(-1)?.id ?? null : null,
    };
}

export async function auditSessionSystemRecordAddressesPage(params: Readonly<{
    db: SessionSystemRecordAuditClient;
    afterId?: string;
    limit?: number;
}>): Promise<Readonly<{
    processed: number;
    nullRows: number;
    mismatchedRows: number;
    nextAfterId: string | null;
}>> {
    const limit = Math.max(1, Math.min(SESSION_SYSTEM_RECORD_BACKFILL_PAGE_MAX, Math.floor(params.limit ?? 100)));
    const rows = await params.db.sessionSystemRecord.findMany({
        where: params.afterId ? { id: { gt: params.afterId } } : undefined,
        orderBy: { id: "asc" },
        take: limit,
        select: {
            id: true,
            ownerKind: true,
            pluginId: true,
            namespace: true,
            localId: true,
            namespaceAddressKey: true,
            recordAddressKey: true,
            version: true,
        },
    });

    let nullRows = 0;
    let mismatchedRows = 0;
    for (const row of rows) {
        if (
            row.ownerKind === null
            || row.namespaceAddressKey === null
            || row.recordAddressKey === null
        ) {
            nullRows += 1;
            continue;
        }
        if (row.ownerKind !== "host" && row.ownerKind !== "plugin") {
            mismatchedRows += 1;
            continue;
        }
        const parsedPluginId = row.ownerKind === "plugin"
            ? PluginIdSchema.safeParse(row.pluginId)
            : null;
        if (
            (row.ownerKind === "host" && row.pluginId !== null)
            || (
                row.ownerKind === "plugin"
                && (!parsedPluginId?.success || parsedPluginId.data !== row.pluginId)
            )
            || !Number.isInteger(row.version)
            || row.version < 1
            || row.version > SESSION_SYSTEM_RECORD_VERSION_MAX
        ) {
            mismatchedRows += 1;
            continue;
        }
        const expected = deriveSessionSystemRecordAddressKeys({
            ownerKind: row.ownerKind,
            pluginId: row.pluginId,
            namespace: row.namespace,
            localId: row.localId,
        });
        if (
            !bytesEqual(row.namespaceAddressKey, expected.namespaceAddressKey)
            || !bytesEqual(row.recordAddressKey, expected.recordAddressKey)
        ) {
            mismatchedRows += 1;
        }
    }

    return {
        processed: rows.length,
        nullRows,
        mismatchedRows,
        nextAfterId: rows.length === limit ? rows.at(-1)?.id ?? null : null,
    };
}
