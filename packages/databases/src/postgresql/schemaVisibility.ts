export function postgresqlUserSchemaPredicate(column: 'nspname' | 'n.nspname'): string {
    return `${column} <> 'information_schema' AND pg_catalog.left(${column}, 3) <> 'pg_'`;
}
