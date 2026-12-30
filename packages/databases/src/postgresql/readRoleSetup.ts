import type { PostgresqlCompiledStatement } from './operations.js';
import { postgresqlWorkbenchReadSql } from './workbenchIdentity.js';
import { postgresqlUserSchemaPredicate } from './schemaVisibility.js';

const readRoleRelationKinds = "('r', 'p', 'v', 'm', 'f')";

// PUBLIC's rights need no grant: a login that owns the tables in `public` rarely owns the schema.
// The Workbench prefix opens the WITH list this statement continues.
export const postgresqlReadRoleScope: PostgresqlCompiledStatement = {
    text: postgresqlWorkbenchReadSql(`, user_schema AS (
            SELECT n.oid, n.nspname, relations.present, pg_catalog.has_schema_privilege(n.oid, 'USAGE') AND relations.readable AS readable,
                (pg_catalog.has_schema_privilege(n.oid, 'USAGE WITH GRANT OPTION') OR pg_catalog.has_schema_privilege('public', n.oid, 'USAGE'))
                    AND relations.grantable AS grantable
            FROM pg_catalog.pg_namespace n
            CROSS JOIN LATERAL (
                SELECT count(*) > 0 AS present,
                    COALESCE(pg_catalog.bool_or(pg_catalog.has_table_privilege(c.oid, 'SELECT')), false) AS readable,
                    COALESCE(pg_catalog.bool_and(pg_catalog.has_table_privilege(c.oid, 'SELECT WITH GRANT OPTION')
                        OR pg_catalog.has_table_privilege('public', c.oid, 'SELECT')), true) AS grantable
                FROM pg_catalog.pg_class c WHERE c.relnamespace = n.oid AND c.relkind IN ${readRoleRelationKinds}
            ) relations
            WHERE ${postgresqlUserSchemaPredicate('n.nspname')}
        )
        SELECT pg_catalog.current_database() AS database, s.nspname,
            (SELECT COALESCE(pg_catalog.bool_or(u.readable), false)
                AND NOT COALESCE(pg_catalog.bool_or(u.present AND u.grantable), false) FROM user_schema u) AS nothing_to_share,
            NOT s.grantable AS omitted
        FROM (VALUES (1)) AS database_scope(present)
        LEFT JOIN user_schema s ON s.grantable OR s.readable`),
    values: [],
};

// The verified-provider path binds the password in a SELECT. Reject configurations that can log that bind.
export const postgresqlReadRolePasswordLogging: PostgresqlCompiledStatement = {
    text: `SELECT COALESCE(pg_catalog.current_setting('pgaudit.log_parameter', true), 'off') = 'off'
        AND (pg_catalog.current_setting('log_parameter_max_length', true) = '0'
            OR (pg_catalog.current_setting('log_statement') <> 'all'
                AND pg_catalog.current_setting('log_min_duration_statement') = '-1'
                AND COALESCE(pg_catalog.current_setting('log_min_duration_sample', true), '-1') = '-1'
                AND COALESCE(pg_catalog.current_setting('log_transaction_sample_rate', true), '0')::numeric = 0))`,
    values: [],
};

/** Check the named role's effective rights including PUBLIC, without switching roles.
 * Members can activate other roles, so they require a dedicated direct-grant login. */
export function postgresqlReadRoleProof(role: string | null, schemas: readonly string[] | null,
    { database, enabled = true }: Readonly<{ database?: string; enabled?: boolean }> = {}): PostgresqlCompiledStatement {
    return {
        text: postgresqlWorkbenchReadSql(`SELECT r.rolcanlogin = ${enabled} AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
            AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid)
            AND pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CONNECT')
            AND NOT pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CREATE, CONNECT WITH GRANT OPTION')
            AND NOT EXISTS (
                SELECT FROM pg_catalog.pg_namespace n
                WHERE pg_catalog.has_schema_privilege(r.oid, n.oid, 'CREATE, USAGE WITH GRANT OPTION')
            )
            AND NOT EXISTS (
                SELECT FROM pg_catalog.pg_class c
                -- The built-in pg_settings view grants PUBLIC updates to session settings only.
                WHERE (c.oid <> 'pg_catalog.pg_settings'::pg_catalog.regclass AND c.relkind IN ${readRoleRelationKinds} AND (
                    c.relowner = r.oid OR pg_catalog.has_table_privilege(r.oid, c.oid, 'DELETE, TRUNCATE, TRIGGER')
                    OR pg_catalog.has_any_column_privilege(r.oid, c.oid, 'INSERT, UPDATE, REFERENCES, SELECT WITH GRANT OPTION')
                    OR EXISTS (SELECT FROM pg_catalog.aclexplode(c.relacl) a
                        WHERE a.grantee IN (0, r.oid) AND a.privilege_type = 'MAINTAIN')
                )) OR (c.relkind = 'S' AND pg_catalog.has_sequence_privilege(r.oid, c.oid, 'USAGE, UPDATE, SELECT WITH GRANT OPTION'))
            )
            AND NOT EXISTS (
                SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
                WHERE p.proowner = r.oid OR (p.prosecdef AND ${postgresqlUserSchemaPredicate('n.nspname')}
                    AND pg_catalog.has_schema_privilege(r.oid, n.oid, 'USAGE')
                    AND pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE'))
            )
            AND NOT EXISTS (
                SELECT FROM pg_catalog.jsonb_array_elements_text($2::jsonb) AS scope(name)
                LEFT JOIN pg_catalog.pg_namespace n ON n.nspname::text = scope.name
                WHERE n.oid IS NULL OR NOT pg_catalog.has_schema_privilege(r.oid, n.oid, 'USAGE')
                    OR EXISTS (SELECT FROM pg_catalog.pg_class c WHERE c.relnamespace = n.oid
                        AND c.relkind IN ${readRoleRelationKinds}
                        AND NOT pg_catalog.has_table_privilege(r.oid, c.oid, 'SELECT'))
            )
            FROM pg_catalog.pg_roles r WHERE r.rolname = COALESCE($1, current_user)
            ${database === undefined ? '' : 'AND r.rolname = current_user AND r.rolname = session_user AND pg_catalog.current_database() = $3'}`),
        values: [role, schemas ? JSON.stringify(schemas) : null, ...(database === undefined ? [] : [database])],
    };
}
