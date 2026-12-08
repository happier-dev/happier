import { getActivePrismaRuntime, getDbProviderFromEnv } from "./prisma";

export function storageSql() {
    const sql = getActivePrismaRuntime();
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const mysql = provider === "mysql";
    const identifier = (value: string) => sql.raw(mysql ? `\`${value}\`` : `"${value}"`);
    const bytes = (column: string, alias?: "r") => sql.sql`${sql.raw(provider === "sqlite" ? "LENGTH" : "OCTET_LENGTH")}(${sql.raw(alias ? `${alias}.` : "")}${identifier(column)})`;
    const textBytes = (column: string) => provider === 'sqlite'
        ? sql.sql`LENGTH(CAST(${identifier(column)} AS BLOB))`
        : bytes(column);
    return { sql, identifier, bytes, textBytes, mysql };
}

export function storedDateTimestamp(date: Date | bigint | number | string): number {
    return new Date(typeof date === 'bigint' ? Number(date) : date).getTime();
}
