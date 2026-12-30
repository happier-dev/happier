import { postgresqlWorkbenchReadSql } from './workbenchIdentity.js';
import { postgresqlUserSchemaPredicate } from './schemaVisibility.js';

/** One right on one object. A row without a grantee only says that the object exists. */
export type PostgresqlAccessRightV1 = Readonly<{
    /** `ALTER DEFAULT PRIVILEGES ...` for rights on future objects, otherwise empty. */
    prefix: string;
    object: string;
    /** What holds the right: the object itself, or the schema or login for a default privilege. A new id means it was recreated. */
    holder: string;
    holderId: string;
    /** Row level security decides which rows a login with rights sees: all its policies as one text, or null without it. */
    rowPolicies: string | null;
    columns: string;
    grantee: string | null;
    privilege: string | null;
    grantable: boolean;
    /** An owner has its rights without a grant. */
    owner: string | null;
}>;

/** The holder of the open database's own rights: a restored database has another name until it is put in place. */
const databaseHolder = 'DATABASE';

/**
 * What every login may do in the open database, read by `readPostgresqlAccessRights`.
 * Missing access lists mean the built-in defaults, so both states are read as what logins may really do.
 */
export const postgresqlAccessRightsSql = postgresqlWorkbenchReadSql(`, namespaces AS (
        SELECT n.oid, n.nspname, n.nspowner, n.nspacl, pg_catalog.format('SCHEMA %I', n.nspname) AS object
        FROM pg_catalog.pg_namespace n WHERE ${postgresqlUserSchemaPredicate('n.nspname')}
    ), databases AS (
        SELECT oid, datdba, datacl, pg_catalog.format('DATABASE %I', datname) AS object
        FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()
    ), relations AS (
        SELECT c.oid, c.relowner, c.relacl, CASE WHEN c.relrowsecurity THEN pg_catalog.concat(c.relforcerowsecurity,
                (SELECT pg_catalog.json_agg(pg_catalog.json_build_array(p.polname, p.polcmd, p.polpermissive,
                    ARRAY(SELECT CASE WHEN role = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(role)::text END
                        FROM pg_catalog.unnest(p.polroles) AS role ORDER BY 1),
                    pg_catalog.pg_get_expr(p.polqual, p.polrelid), pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid)) ORDER BY p.polname)
                    FROM pg_catalog.pg_policy p WHERE p.polrelid = c.oid)) END AS row_policies, CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char" AS kind,
            pg_catalog.format('%s %I.%I', CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, n.nspname, c.relname) AS object
        FROM pg_catalog.pg_class c JOIN namespaces n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ), entries AS (
        SELECT '' AS prefix, object, object AS holder, oid, NULL AS row_policies, '' AS columns, nspowner AS owner,
            COALESCE(nspacl, pg_catalog.acldefault('n', nspowner)) AS acl FROM namespaces
        UNION ALL SELECT '', object, 'DATABASE', oid, NULL, '', datdba, COALESCE(datacl, pg_catalog.acldefault('d', datdba)) FROM databases
        UNION ALL SELECT '', object, object, oid, row_policies, '', relowner, COALESCE(relacl, pg_catalog.acldefault(kind, relowner)) FROM relations
        UNION ALL SELECT '', r.object, r.object, r.oid, r.row_policies, pg_catalog.format('(%I)', a.attname), r.relowner, a.attacl
            FROM relations r JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid WHERE a.attacl IS NOT NULL AND NOT a.attisdropped
        UNION ALL SELECT '', f.object, f.object, f.oid, NULL, '', f.proowner, COALESCE(f.proacl, pg_catalog.acldefault('f', f.proowner))
            -- PostgreSQL tells functions apart by argument types; argument names can differ between two states.
            FROM (SELECT p.oid, p.proowner, p.proacl, pg_catalog.format('%s %I.%I(%s)',
                CASE WHEN pg_catalog.current_setting('server_version_num')::int >= 110000 THEN 'ROUTINE' ELSE 'FUNCTION' END,
                n.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes)) AS object
                FROM pg_catalog.pg_proc p JOIN namespaces n ON n.oid = p.pronamespace) f
        UNION ALL SELECT '', t.object, t.object, t.oid, NULL, '', t.typowner, COALESCE(t.typacl, pg_catalog.acldefault('T', t.typowner))
            FROM (SELECT t.oid, t.typowner, t.typacl, pg_catalog.format('TYPE %I.%I', n.nspname, t.typname) AS object
                FROM pg_catalog.pg_type t JOIN namespaces n ON n.oid = t.typnamespace
                LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
                LEFT JOIN pg_catalog.pg_type element ON element.oid = t.typelem AND element.typarray = t.oid
                -- Skip generated row, array and multirange types. Standalone composites are grantable.
                WHERE t.typisdefined AND (t.typrelid = 0 OR c.relkind = 'c') AND element.oid IS NULL AND t.typtype <> 'm') t
        UNION ALL SELECT pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I ', pg_catalog.pg_get_userbyid(d.defaclrole), n.nspname),
            CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' ELSE 'TYPES' END,
            n.object, n.oid, NULL, '', NULL, d.defaclacl
            FROM pg_catalog.pg_default_acl d JOIN namespaces n ON n.oid = d.defaclnamespace
        -- Defaults for the whole database replace the built-in ones, so every login is read with the ones that count for it.
        UNION ALL SELECT pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I ', r.rolname), t.objects,
            pg_catalog.format('DEFAULTS %I', r.rolname), b.oid, NULL, '', r.oid, COALESCE(d.defaclacl, pg_catalog.acldefault(t.kind, r.oid))
            FROM databases b CROSS JOIN pg_catalog.pg_roles r
            CROSS JOIN (VALUES ('r'::"char", 'r'::"char", 'TABLES'), ('S', 's', 'SEQUENCES'), ('f', 'f', 'FUNCTIONS'), ('T', 'T', 'TYPES'))
                AS t(objtype, kind, objects)
            LEFT JOIN pg_catalog.pg_default_acl d ON d.defaclrole = r.oid AND d.defaclnamespace = 0 AND d.defaclobjtype = t.objtype
            WHERE pg_catalog.left(r.rolname, 3) <> 'pg_'
    )
    SELECT e.prefix, e.object, e.holder,
        -- Two databases give the objects of their common template, such as the public schema, the same id.
        pg_catalog.format('%s/%s', (SELECT oid FROM databases), e.oid) AS "holderId", e.row_policies AS "rowPolicies", e.columns,
        CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.rolname) END AS grantee, a.is_grantable AS grantable,
        pg_catalog.quote_ident(o.rolname) AS owner, pg_catalog.json_agg(a.privilege_type) AS privileges
    FROM entries e LEFT JOIN LATERAL pg_catalog.aclexplode(e.acl) a ON true LEFT JOIN pg_catalog.pg_roles g ON g.oid = a.grantee
        LEFT JOIN pg_catalog.pg_roles o ON o.oid = e.owner
    -- Two people may have granted one right, one of them with grant option: that one is read last and counts.
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 8`);

export type PostgresqlAccessRightRow = Omit<PostgresqlAccessRightV1, 'privilege' | 'grantable'>
    & Readonly<{ grantable: boolean | null; privileges: readonly (string | null)[] }>;

export function readPostgresqlAccessRights(rows: readonly PostgresqlAccessRightRow[]): PostgresqlAccessRightV1[] {
    return rows.flatMap(({ privileges, grantable, ...row }) => privileges.map(privilege => ({ ...row, privilege, grantable: grantable === true })));
}

function rightKey(right: PostgresqlAccessRightV1): string {
    return JSON.stringify([right.prefix, right.object, right.columns, right.grantee, right.privilege]);
}

/** The statements that give recreated objects the rights of `kept`. Everything else stays as the database has it now. */
export function postgresqlAccessRightChanges(before: readonly PostgresqlAccessRightV1[], current: readonly PostgresqlAccessRightV1[]):
    Readonly<{ statements: string[]; tables: string[] }> {
    const database = current.find(right => right.holder === databaseHolder)?.object;
    const kept = before.map(right => right.holder === databaseHolder && database ? { ...right, object: database } : right);
    const keptHolders = new Map(kept.map(right => [right.holder, right]));
    const currentHolders = new Map(current.map(right => [right.holder, right]));
    const recreated = (holder: string) => {
        const [earlier, now] = [keptHolders.get(holder), currentHolders.get(holder)];
        return earlier !== undefined && now !== undefined && earlier.holderId !== now.holderId;
    };
    // Without its row level security a table would show these logins every row.
    const opened = new Set([...keptHolders].flatMap(([holder, earlier]) =>
        earlier.rowPolicies !== null && recreated(holder) && currentHolders.get(holder)!.rowPolicies === null ? [holder] : []));
    const owners = new Set(current.map(right => JSON.stringify([right.prefix, right.object, right.owner])));
    // Row level security never bound the table's owner, unless it was forced.
    const withheld = (right: PostgresqlAccessRightV1) => opened.has(right.holder)
        && (right.grantee !== right.owner || right.rowPolicies?.startsWith('t') === true);
    const keptRights = new Map(kept.filter(right => !withheld(right)).map(right => [rightKey(right), right]));
    const currentRights = new Map(current.map(right => [rightKey(right), right]));
    const changes = new Map<string, { start: string; privileges: string[]; end: string }>();
    const add = (verb: 'GRANT' | 'REVOKE' | 'REVOKE GRANT OPTION FOR', right: PostgresqlAccessRightV1) => {
        const start = `${right.prefix}${verb} `;
        const end = ` ON ${right.object} ${verb === 'GRANT' ? 'TO' : 'FROM'} ${right.grantee}${verb === 'GRANT' && right.grantable ? ' WITH GRANT OPTION' : ''}`;
        // One column per statement: a column the restored table lacks must not cost the others their rights.
        const key = `${start}${right.columns}${end}`;
        const change = changes.get(key) ?? { start, privileges: [], end };
        change.privileges.push(`${right.privilege}${right.columns && ` ${right.columns}`}`);
        changes.set(key, change);
    };
    // Revoking a right on a table also takes it from the table's columns, so grants come last.
    for (const [key, right] of currentRights) {
        if (!right.grantee || right.grantee === right.owner || !recreated(right.holder)) continue;
        const earlier = keptRights.get(key);
        if (!earlier) add('REVOKE', right);
        else if (right.grantable && !earlier.grantable) add('REVOKE GRANT OPTION FOR', right);
    }
    for (const [key, right] of keptRights) {
        if (!right.grantee || !recreated(right.holder) || owners.has(JSON.stringify([right.prefix, right.object, right.grantee]))) continue;
        const present = currentRights.get(key);
        if (!present || (right.grantable && !present.grantable)) add('GRANT', right);
    }
    // Policies belong to the restored state. Whether they are looser or stricter is for the person to judge.
    const otherPolicies = [...keptHolders].filter(([holder, earlier]) => recreated(holder)
        && currentHolders.get(holder)!.rowPolicies !== null && currentHolders.get(holder)!.rowPolicies !== earlier.rowPolicies);
    return { tables: [
            ...[...opened].filter(holder => kept.some(right => right.holder === holder && right.grantee && withheld(right)
                && !owners.has(JSON.stringify([right.prefix, right.object, right.grantee]))))
                .map(table => `${table}: the backup has no row level security, so access was not given back`),
            ...otherPolicies.map(([table]) => `${table}: its row policies are now those of the backup`)],
        statements: [...changes.values()].map(({ start, privileges, end }) => `${start}${privileges.join(', ')}${end}`) };
}

const undefinedColumn = '42703';

/**
 * Where access still differs once the statements ran, one table or right per line. PostgreSQL only warns when a login
 * may not grant, so the rights themselves decide what is missing; `codes` holds what it answered to a refused statement.
 */
export function postgresqlAccessNotReturned(before: readonly PostgresqlAccessRightV1[], current: readonly PostgresqlAccessRightV1[],
    codes: ReadonlyMap<string, string>): string[] {
    const { statements, tables } = postgresqlAccessRightChanges(before, current);
    return [...tables, ...statements.filter(statement => codes.get(statement) !== undefinedColumn)
        .map(statement => `${statement}: ${codes.get(statement) ?? 'not permitted'}`)];
}
