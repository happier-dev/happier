import { createHash, createHmac, pbkdf2, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseFailureCauseV1 } from '@happier-dev/plugin-sdk/database';
import { mysqlGrantDatabaseName, quoteMysqlIdentifier } from './mysql/operations.js';
import { quotePostgresqlIdentifier } from './postgresql/identifiers.js';

export type DatabaseReadRolePlan = Readonly<{
    engine: 'postgresql' | 'mysql';
    database: string;
    role: string;
    statements: readonly string[];
}>;

export type DatabaseReadRoleFailure = Readonly<{
    ok: false;
    status: 'failed' | 'cancelled' | 'outcome_unknown';
    code: string;
    cause?: DatabaseFailureCauseV1;
}>;

/** The password is returned only to the binding owner for private storage. */
export type DatabaseReadRoleSetupResult = Readonly<{ ok: true; password: string; omittedSchemas?: readonly string[] }> | DatabaseReadRoleFailure;
export type DatabaseReadRoleLogin = Readonly<{ username: string; password: string }>;
export type DatabaseReadRoleExactSetupResult = Readonly<{ ok: true; omittedSchemas?: readonly string[] }>
    | (DatabaseReadRoleFailure & Readonly<{ effectAttempted?: false }>);
export type DatabaseReadRoleVerificationResult = Readonly<{ ok: true }> | DatabaseReadRoleFailure;

type DatabaseReadRoleRetirementOptions = Readonly<{ remove?: true }>;

export type DatabaseReadRoleConnection = Readonly<{
    prepareReadRole(role: string, signal?: AbortSignal): Promise<DatabaseReadRolePlan>;
    setupReadRole(plan: DatabaseReadRolePlan, signal?: AbortSignal): Promise<DatabaseReadRoleSetupResult>;
    /** Creates or verifies the binding owner's private login without returning its credentials. */
    setupExactReadRole(plan: DatabaseReadRolePlan, login: DatabaseReadRoleLogin, signal?: AbortSignal): Promise<DatabaseReadRoleExactSetupResult>;
    verifyReadRole(signal?: AbortSignal): Promise<DatabaseReadRoleVerificationResult>;
    /** Retires a managed login for new connections. MySQL removes it when a fresh password must be set on replacement. */
    retireReadRole(role: string, signal?: AbortSignal, options?: DatabaseReadRoleRetirementOptions): Promise<DatabaseReadRoleVerificationResult>;
}>;

type PlanInput = Readonly<{ database: string; role: string }> & (
    Readonly<{ engine: 'postgresql'; schemas: readonly string[] }>
    | Readonly<{ engine: 'mysql'; partialRevokes: boolean }>
);

const passwordPlaceholder = '<generated password>';
const passwordSetting = 'happier.read_role_password';
const deriveKeys = promisify(pbkdf2);
const readRolePrefix = 'happier_ro_';
const readRoleRandomBytes = 8;
const readRoleName = new RegExp(`^${readRolePrefix}[a-f0-9]{${readRoleRandomBytes * 2}}$`, 'u');

export function validDatabaseReadRolePassword(password: string): boolean {
    // The App's base64url password can be quoted safely in MySQL account syntax and cannot be changed by SCRAM SASLprep.
    return /^[A-Za-z0-9_-]+$/u.test(password);
}

export function generateDatabaseReadRoleName(): string {
    return `${readRolePrefix}${randomBytes(readRoleRandomBytes).toString('hex')}`;
}

export class DatabaseReadRoleError extends Error {
    constructor(readonly failure: DatabaseReadRoleFailure) {
        super(failure.code);
        this.name = 'DatabaseReadRoleError';
    }
}

export function readRoleFailure(code: string, status: DatabaseReadRoleFailure['status'] = 'failed', cause?: DatabaseFailureCauseV1): DatabaseReadRoleFailure {
    return { ok: false, code, status, ...(cause ? { cause: {
        source: cause.source,
        code: /^[0-9A-Z_]+$/u.test(cause.code) ? cause.code : 'action_failed',
        // Native errors can carry SQL, connection details and generated authentication data.
        message: 'The database read role operation failed',
    } } : {}) };
}

export function mysqlReadRoleAccount(role: string): string {
    // Used only for a role accepted by the planner.
    return `'${role}'@'%'`;
}

export function mysqlReadRoleDatabase(database: string, partialRevokes: boolean): string {
    return quoteMysqlIdentifier(mysqlGrantDatabaseName(database, partialRevokes));
}

export function planDatabaseReadRoleSetup(input: PlanInput): DatabaseReadRolePlan {
    const { engine, database, role } = input;
    if (!readRoleName.test(role)) throw new Error('Invalid database read role name');
    if (!database || database.includes('\0')) throw new Error('Invalid database name');
    if (engine === 'mysql') {
        const account = mysqlReadRoleAccount(role);
        const grantDatabase = mysqlReadRoleDatabase(database, input.partialRevokes);
        return { engine, database, role, statements: [
            `CREATE USER ${account} IDENTIFIED BY RANDOM PASSWORD REQUIRE SSL ACCOUNT LOCK`,
            `GRANT SELECT, SHOW VIEW ON ${grantDatabase}.* TO ${account}`,
            `ALTER USER ${account} ACCOUNT UNLOCK`,
        ] };
    }
    const account = quotePostgresqlIdentifier(role);
    const schemas = [...new Set(input.schemas)].sort();
    return { engine, database, role, statements: [
        `CREATE ROLE ${account} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${passwordPlaceholder}`,
        `GRANT CONNECT ON DATABASE ${quotePostgresqlIdentifier(database)} TO ${account}`,
        ...schemas.flatMap(schema => {
            if (!schema || schema.includes('\0')) throw new Error('Invalid database schema name');
            const identifier = quotePostgresqlIdentifier(schema);
            return [`GRANT USAGE ON SCHEMA ${identifier} TO ${account}`, `GRANT SELECT ON ALL TABLES IN SCHEMA ${identifier} TO ${account}`,
                // Tables this login's creator adds later, as MySQL's database-wide grant already includes.
                `ALTER DEFAULT PRIVILEGES IN SCHEMA ${identifier} GRANT SELECT ON TABLES TO ${account}`];
        }),
        `ALTER ROLE ${account} SET default_transaction_read_only = on`,
    ] };
}

/** Only a role this owner named can be retired. Disable it in place where exact setup can replace its password. */
export function planDatabaseReadRoleRetirement(engine: DatabaseReadRolePlan['engine'], role: string,
    options?: DatabaseReadRoleRetirementOptions): string {
    if (!readRoleName.test(role)) throw new DatabaseReadRoleError(readRoleFailure('database_read_role_invalid'));
    if (engine === 'postgresql') return `ALTER ROLE ${quotePostgresqlIdentifier(role)} NOLOGIN`;
    const account = mysqlReadRoleAccount(role);
    return options?.remove === true ? `DROP USER IF EXISTS ${account}` : `ALTER USER ${account} ACCOUNT LOCK`;
}

// Used only for a role accepted by the planner and verified to have its intended grants.
export function postgresqlReadRoleRestoration(role: string): string {
    return `ALTER ROLE ${quotePostgresqlIdentifier(role)} LOGIN PASSWORD ${passwordPlaceholder}`;
}

export function matchesDatabaseReadRolePlan(reviewed: DatabaseReadRolePlan, current: DatabaseReadRolePlan): boolean {
    return reviewed.engine === current.engine && reviewed.database === current.database && reviewed.role === current.role
        && reviewed.statements.length === current.statements.length
        && current.statements.every((statement, index) => statement === reviewed.statements[index]);
}

export async function postgresqlReadRolePassword(serverVerified: boolean, password = randomBytes(32).toString('base64url')): Promise<Readonly<{
    password: string;
    /** Runs before `statement`, in its transaction. */
    prepare?: Readonly<{ text: string; values: string[] }>;
    statement(reviewed: string): string;
}>> {
    // Neon refuses a password that arrives as a verifier, so a verified server hashes it itself.
    // Bound rather than written into CREATE ROLE, whose text pg_stat_statements keeps.
    if (serverVerified) return {
        password,
        prepare: { text: `SELECT pg_catalog.set_config('password_encryption', 'scram-sha-256', true), pg_catalog.set_config('${passwordSetting}', $1, true)`, values: [password] },
        // Re-raise the SQLSTATE without the expanded CREATE or ALTER statement in its error context.
        statement: reviewed => `DO $happier$ BEGIN EXECUTE pg_catalog.format($create$${
            reviewed.replace(passwordPlaceholder, '%L')}$create$, pg_catalog.current_setting('${passwordSetting}'));
            EXCEPTION WHEN query_canceled OR assert_failure OR OTHERS THEN
                RAISE EXCEPTION USING ERRCODE = SQLSTATE, MESSAGE = 'Could not set up the database read role';
            END $happier$`,
    };
    // A server whose identity isn't verified only ever receives the verifier.
    // Base64url is ASCII, so applying SCRAM's SASLprep normalization would leave the password unchanged.
    const salt = randomBytes(16);
    const iterations = 4096;
    const salted = await deriveKeys(password, salt, iterations, 32, 'sha256');
    const clientKey = createHmac('sha256', salted).update('Client Key').digest();
    const storedKey = createHash('sha256').update(clientKey).digest('base64');
    const serverKey = createHmac('sha256', salted).update('Server Key').digest('base64');
    const verifier = `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey}:${serverKey}`;
    return { password, statement: reviewed => reviewed.replace(passwordPlaceholder, () => `'${verifier}'`) };
}
