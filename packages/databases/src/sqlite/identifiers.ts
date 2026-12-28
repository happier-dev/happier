export const SQLITE_INTERNAL_OBJECT_NAME_GLOB = 'sqlite_*';

export function quoteSqliteIdentifier(value: string): string {
    return `"${value.replaceAll('"', '""')}"`;
}
