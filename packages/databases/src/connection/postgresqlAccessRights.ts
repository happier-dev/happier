import { Client } from 'pg';
import { databaseConnectionUrlWithoutOptions, databaseTlsVerification, withDatabaseConnectionUrlOptions, type DatabaseTls } from '../connection.js';
import { postgresqlFailureCause } from '../postgresql/index.js';
import { POSTGRESQL_WORKBENCH_APPLICATION_NAME, postgresqlWorkbenchReadSql } from '../postgresql/workbenchIdentity.js';

export type PostgresqlAccessRightsConnection = Readonly<{ connectionString: string; tls?: DatabaseTls }>;

/** One right on one object. A row without a grantee only says that the object exists. */
type AccessRight = Readonly<{
    /** `ALTER DEFAULT PRIVILEGES ...` for rights on future objects, otherwise empty. */
    prefix: string;
    object: string;
    /** What holds the right: the object itself, or the schema for a default privilege. A new id means it was recreated. */
    holder: string;
    holderId: string;
    /** Row level security decides which rows a login with rights sees: all its policies as one text, or null without it. */
    rowPolicies: string | null;
    columns: string;
    grantee: string | null;
    privilege: string | null;
    grantable: boolean;
    /** An owner has its rights without a grant. */
    owned: boolean;
}>;

/** Missing access lists mean the built-in defaults, so both states are read as what logins may really do. */
const accessRights = postgresqlWorkbenchReadSql(`, namespaces AS (
        SELECT n.oid, n.nspname, n.nspowner, n.nspacl, pg_catalog.format('SCHEMA %I', n.nspname) AS object
        FROM pg_catalog.pg_namespace n WHERE n.nspname <> 'information_schema' AND pg_catalog.left(n.nspname, 3) <> 'pg_'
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
        UNION ALL SELECT '', object, object, oid, row_policies, '', relowner, COALESCE(relacl, pg_catalog.acldefault(kind, relowner)) FROM relations
        UNION ALL SELECT '', r.object, r.object, r.oid, r.row_policies, pg_catalog.format('(%I)', a.attname), r.relowner, a.attacl
            FROM relations r JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid WHERE a.attacl IS NOT NULL AND NOT a.attisdropped
        UNION ALL SELECT '', f.object, f.object, f.oid, NULL, '', f.proowner, COALESCE(f.proacl, pg_catalog.acldefault('f', f.proowner))
            -- PostgreSQL tells functions apart by argument types; argument names can differ between two states.
            FROM (SELECT p.oid, p.proowner, p.proacl, pg_catalog.format('%s %I.%I(%s)',
                CASE WHEN pg_catalog.current_setting('server_version_num')::int >= 110000 THEN 'ROUTINE' ELSE 'FUNCTION' END,
                n.nspname, p.proname, pg_catalog.oidvectortypes(p.proargtypes)) AS object
                FROM pg_catalog.pg_proc p JOIN namespaces n ON n.oid = p.pronamespace) f
        UNION ALL SELECT pg_catalog.format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I ', pg_catalog.pg_get_userbyid(d.defaclrole), n.nspname),
            CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' ELSE 'TYPES' END,
            n.object, n.oid, NULL, '', NULL, d.defaclacl
            FROM pg_catalog.pg_default_acl d JOIN namespaces n ON n.oid = d.defaclnamespace
    )
    SELECT e.prefix, e.object, e.holder, e.oid::text, e.row_policies, e.columns,
        CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.rolname) END, a.privilege_type,
        a.is_grantable, a.grantee = e.owner
    FROM entries e LEFT JOIN LATERAL pg_catalog.aclexplode(e.acl) a ON true LEFT JOIN pg_catalog.pg_roles g ON g.oid = a.grantee`);

const undefinedColumn = '42703';

async function withClient<T>(connection: PostgresqlAccessRightsConnection, effect: (client: Client) => Promise<T>): Promise<T> {
    const tls = connection.tls && databaseTlsVerification(connection.tls);
    const client = new Client({
        connectionString: withDatabaseConnectionUrlOptions(tls ? databaseConnectionUrlWithoutOptions(connection.connectionString)
            : connection.connectionString, { application_name: POSTGRESQL_WORKBENCH_APPLICATION_NAME }),
        ...(tls ? { ssl: { rejectUnauthorized: tls.verify, ...(tls.ca === undefined ? {} : { ca: tls.ca }) } } : {}),
    });
    // The running query reports a lost connection; without a listener it would end the process.
    client.on('error', () => {});
    try {
        await client.connect();
        return await effect(client);
    } finally { await client.end().catch(() => {}); }
}

async function readAccessRights(client: Client): Promise<AccessRight[]> {
    const { rows } = await client.query<[string, string, string, string, string | null, string, string | null, string | null, boolean | null, boolean | null]>(
        { text: accessRights, rowMode: 'array' });
    return rows.map(([prefix, object, holder, holderId, rowPolicies, columns, grantee, privilege, grantable, owned]) => ({
        prefix, object, holder, holderId, rowPolicies, columns, grantee, privilege, grantable: grantable === true, owned: owned === true }));
}

function rightKey(right: AccessRight): string {
    return JSON.stringify([right.prefix, right.object, right.columns, right.grantee, right.privilege]);
}

/** The statements that give recreated objects the rights of `kept`. Everything else stays as the database has it now. */
function accessRightChanges(kept: readonly AccessRight[], current: readonly AccessRight[]): Readonly<{ statements: string[]; tables: string[] }> {
    const keptHolders = new Map(kept.map(right => [right.holder, right]));
    const currentHolders = new Map(current.map(right => [right.holder, right]));
    const recreated = (holder: string) => {
        const [before, now] = [keptHolders.get(holder), currentHolders.get(holder)];
        return before !== undefined && now !== undefined && before.holderId !== now.holderId;
    };
    // Without its row level security a table would show these logins every row.
    const opened = new Set([...keptHolders].flatMap(([holder, before]) =>
        before.rowPolicies !== null && recreated(holder) && currentHolders.get(holder)!.rowPolicies === null ? [holder] : []));
    const owners = new Set(current.filter(right => right.owned).map(right => JSON.stringify([right.object, right.grantee])));
    const keptRights = new Map(kept.filter(right => !opened.has(right.holder)).map(right => [rightKey(right), right]));
    const currentRights = new Map(current.map(right => [rightKey(right), right]));
    const changes = new Map<string, { start: string; privileges: string[]; end: string }>();
    const add = (verb: 'GRANT' | 'REVOKE' | 'REVOKE GRANT OPTION FOR', right: AccessRight) => {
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
        if (!right.grantee || right.owned || !recreated(right.holder)) continue;
        const before = keptRights.get(key);
        if (!before) add('REVOKE', right);
        else if (right.grantable && !before.grantable) add('REVOKE GRANT OPTION FOR', right);
    }
    for (const [key, right] of keptRights) {
        if (!right.grantee || !recreated(right.holder) || owners.has(JSON.stringify([right.object, right.grantee]))) continue;
        const present = currentRights.get(key);
        if (!present || (right.grantable && !present.grantable)) add('GRANT', right);
    }
    // Policies belong to the restored state. Whether they are looser or stricter is for the person to judge.
    const otherPolicies = [...keptHolders].filter(([holder, before]) => recreated(holder)
        && currentHolders.get(holder)!.rowPolicies !== null && currentHolders.get(holder)!.rowPolicies !== before.rowPolicies);
    return { tables: [
            ...[...opened].filter(holder => kept.some(right => right.holder === holder && right.grantee && !right.owned))
                .map(table => `${table}: the backup has no row level security, so access was not given back`),
            ...otherPolicies.map(([table]) => `${table}: its row policies are now those of the backup`)],
        statements: [...changes.values()].map(({ start, privileges, end }) => `${start}${privileges.join(', ')}${end}`) };
}

/** Gives recreated objects their rights back and returns where access still differs afterwards. */
async function giveAccessRightsBack(client: Client, kept: readonly AccessRight[]): Promise<string[]> {
    const { statements, tables } = accessRightChanges(kept, await readAccessRights(client));
    const codes = new Map<string, string>();
    if (statements.length) {
        // One round trip and one transaction in the ordinary case. A refusal undoes it, so each statement then runs alone.
        await client.query(statements.join(';\n')).catch(async () => {
            for (const statement of statements) {
                await client.query(statement).catch(error => { codes.set(statement, postgresqlFailureCause(error).code); });
            }
        });
    }
    // PostgreSQL only warns when a login may not grant, so the rights themselves decide what is missing.
    const missing = statements.length ? accessRightChanges(kept, await readAccessRights(client)).statements : [];
    return [...tables, ...missing.filter(statement => codes.get(statement) !== undefinedColumn)
            .map(statement => `${statement}: ${codes.get(statement) ?? 'not permitted'}`)];
}

/**
 * Replacing a database's data from a backup recreates its objects without access rights. This reads what every login
 * may do just before, and gives exactly that back to each object that was recreated, whatever `replace` answered: a
 * restore that was undone recreated nothing. Rights are never taken from the backup. `refused` names where access differs.
 */
export async function keepPostgresqlAccessRights<T>(connection: PostgresqlAccessRightsConnection,
    replace: () => Promise<T>): Promise<Readonly<{ result: T; refused: readonly string[] }>> {
    const kept = await withClient(connection, readAccessRights);
    let refused: readonly string[] = [];
    let result: T;
    try { result = await replace(); }
    finally {
        refused = await withClient(connection, client => giveAccessRightsBack(client, kept)).catch(error => {
            // The restore has its own outcome. Name the logins that may have lost rights; a driver message can hold the server's address.
            const logins = new Set(kept.flatMap(right => right.grantee && !right.owned && right.grantee !== 'PUBLIC' ? [right.grantee] : []));
            return [...logins].map(login => `${login}: ${postgresqlFailureCause(error).code}`);
        });
    }
    return { result, refused };
}
