import { resolveDbSqlDialect, type DbSqlDialect } from "@/config/databaseProvider";
import { getDbProviderFromEnv, prismaRuntime } from "./prisma";

export function storageSql() {
    // Maintenance commands build statements for their own client, without a running server's database.
    const sql = prismaRuntime;
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const mysql = provider === "mysql";
    const identifier = (value: string) => sql.raw(mysql ? `\`${value}\`` : `"${value}"`);
    const bytes = (column: string, alias?: "a" | "r") => sql.sql`${sql.raw(provider === "sqlite" ? "LENGTH" : "OCTET_LENGTH")}(${sql.raw(alias ? `${alias}.` : "")}${identifier(column)})`;
    const textBytes = (column: string) => provider === 'sqlite'
        ? sql.sql`LENGTH(CAST(${identifier(column)} AS BLOB))`
        : bytes(column);
    return { sql, identifier, bytes, textBytes, mysql, dialect: resolveDbSqlDialect(provider) };
}

/** Bind each selector set once. MySQL uses the same collation as the destination expression. */
export function sqlTextSetSubquery(dialect: DbSqlDialect, ids: readonly string[],
    mysqlCollation: 'utf8mb4_unicode_ci' | 'utf8mb4_bin' | 'binary') {
    const input = JSON.stringify(ids);
    if (dialect === 'postgres') return prismaRuntime.sql`SELECT jsonb_array_elements_text(${input}::jsonb)`;
    if (dialect === 'mysql') {
        const value = mysqlCollation === 'binary' ? prismaRuntime.raw('CAST(JSON_UNQUOTE(selector.value) AS BINARY)')
            : prismaRuntime.sql`JSON_UNQUOTE(selector.value) COLLATE ${prismaRuntime.raw(mysqlCollation)}`;
        return prismaRuntime.sql`SELECT ${value} FROM JSON_TABLE(${input}, '$[*]' COLUMNS (value JSON PATH '$')) AS selector`;
    }
    return prismaRuntime.sql`SELECT value FROM json_each(${input})`;
}

/** Bind a UTC instant for comparison with a Prisma DateTime column. */
export function sqlTimestampParam(
    sql: ReturnType<typeof storageSql>['sql'],
    dialect: ReturnType<typeof storageSql>['dialect'],
    date: Date,
) {
    if (dialect === 'postgres') return sql.sql`CAST(${date.toISOString()} AS TIMESTAMP)`;
    if (dialect === 'sqlite') return sql.sql`${date.getTime()}`;
    return sql.sql`${date}`;
}

/** Convert a SQLite UTC text DateTime to the millisecond form Prisma stores. */
export function sqliteDateTimeMilliseconds(value: ReturnType<typeof prismaRuntime.sql>) {
    return prismaRuntime.sql`CAST(round((julianday(${value}) - 2440587.5) * 86400000) AS INTEGER)`;
}

export function storedDateTimestamp(date: Date | bigint | number | string): number {
    return new Date(typeof date === 'bigint' ? Number(date) : date).getTime();
}
