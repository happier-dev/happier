import { Client } from 'pg';
import { databaseConnectionUrlWithoutOptions, databaseTlsVerification, withDatabaseConnectionUrlOptions, type DatabaseTls } from '../connection.js';
import { postgresqlFailureCause } from '../postgresql/index.js';
import { postgresqlAccessNotReturned, postgresqlAccessRightChanges, postgresqlAccessRightsSql, readPostgresqlAccessRights,
    type PostgresqlAccessRightRow, type PostgresqlAccessRightV1 } from '../postgresql/accessRights.js';
import { POSTGRESQL_WORKBENCH_APPLICATION_NAME } from '../postgresql/workbenchIdentity.js';

export type PostgresqlAccessRightsConnection = Readonly<{ connectionString: string; tls?: DatabaseTls }>;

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

async function readAccessRights(client: Client): Promise<PostgresqlAccessRightV1[]> {
    return readPostgresqlAccessRights((await client.query<PostgresqlAccessRightRow>(postgresqlAccessRightsSql)).rows);
}

/** Gives recreated objects their rights back and returns where access still differs afterwards. */
async function giveAccessRightsBack(client: Client, kept: readonly PostgresqlAccessRightV1[]): Promise<string[]> {
    const current = await readAccessRights(client);
    const { statements } = postgresqlAccessRightChanges(kept, current);
    const codes = new Map<string, string>();
    if (statements.length) {
        // One round trip and one transaction in the ordinary case. A refusal undoes it, so each statement then runs alone.
        await client.query(statements.join(';\n')).catch(async () => {
            for (const statement of statements) {
                await client.query(statement).catch(error => { codes.set(statement, postgresqlFailureCause(error).code); });
            }
        });
    }
    return postgresqlAccessNotReturned(kept, statements.length ? await readAccessRights(client) : current, codes);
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
            const logins = new Set(kept.flatMap(right => right.grantee && right.grantee !== right.owner && right.grantee !== 'PUBLIC' ? [right.grantee] : []));
            return [...logins].map(login => `${login}: ${postgresqlFailureCause(error).code}`);
        });
    }
    return { result, refused };
}
