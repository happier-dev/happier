import type { DeploymentDatabaseEndpointV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';

/** Wrap a scheduled driver operation at the host's native effect boundary. */
export type DatabaseConnectionOperationRunner = (
    execute: () => Promise<DatabaseOperationResultV1>,
    signal?: AbortSignal,
) => Promise<DatabaseOperationResultV1>;

export type DatabaseConnection = Readonly<{
    engine: 'postgresql' | 'mysql' | 'sqlite';
    hostname: string;
    port?: number;
    database: string;
    username?: string;
    password?: string;
    options: Readonly<Record<string, string>>;
}>;

export class DatabaseConnectionUrlError extends Error {
    readonly code = 'invalid_database_connection_url';
    constructor() { super('The database connection URL is invalid'); this.name = 'DatabaseConnectionUrlError'; }
}

const engines = { 'postgres:': 'postgresql', 'postgresql:': 'postgresql', 'mysql:': 'mysql', 'mariadb:': 'mysql',
    'sqlite:': 'sqlite', 'file:': 'sqlite' } as const;

/** Parse a connection address before selecting the engine that owns its scheme. */
export function databaseConnectionUrl(input: string): URL {
    try { return new URL(input); } catch { throw new DatabaseConnectionUrlError(); }
}

/** Scheme selection shares the dialect URL boundary; it never publishes credentials. */
export function databaseConnectionScheme(input: string | URL): string {
    return (typeof input === 'string' ? databaseConnectionUrl(input) : input).protocol.slice(0, -1);
}

/** Builtin association only; contributed schemes come from the enabled plugin catalogue. */
export function builtinDatabaseConnectionEngine(input: string | URL): DatabaseConnection['engine'] | undefined {
    const protocol = (typeof input === 'string' ? databaseConnectionUrl(input) : input).protocol;
    return Object.hasOwn(engines, protocol) ? engines[protocol as keyof typeof engines] : undefined;
}

function readConnectionUrl(input: string | URL): { url: URL; connection: DatabaseConnection } {
    try {
        const url = typeof input === 'string' ? databaseConnectionUrl(input) : input;
        const engine = builtinDatabaseConnectionEngine(url);
        if (!engine) throw new DatabaseConnectionUrlError();
        const database = engine === 'sqlite' ? url.pathname : url.pathname.replace(/^\//, '');
        const connection = { engine, hostname: url.hostname, ...(url.port ? { port: Number(url.port) } : {}),
            // Match pg-connection-string: reserved URI escapes remain part of the PostgreSQL database name.
            database: engine === 'postgresql' ? decodeURI(database) : decodeURIComponent(database),
            ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
            ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
            options: Object.fromEntries(url.searchParams),
        };
        return { url, connection };
    } catch { throw new DatabaseConnectionUrlError(); }
}

/** Private connection material; callers publish only the separately masked URL. */
export function parseDatabaseConnectionUrl(input: string | URL): DatabaseConnection {
    return readConnectionUrl(input).connection;
}

/** A server on the computer that opens the connection: nothing travels a network. */
export function isLoopbackDatabaseHost(input: string | URL): boolean {
    return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(parseDatabaseConnectionUrl(input).hostname.toLowerCase());
}

/** What a built-in address takes from the computer it opens on, beyond the network: a database file, a local
 * socket, or the certificate files and saved passwords the drivers read as the user they run as. */
export function databaseConnectionComputerUse(input: string | URL): 'file' | 'local' | undefined {
    const { engine, hostname, password, options } = parseDatabaseConnectionUrl(input);
    if (engine === 'sqlite') return 'file';
    if (engine === 'mysql') return options.socketPath === undefined ? undefined : 'local';
    const host = options.host || decodeURIComponent(hostname);
    return !host || host.includes('/') || !(options.password || password)
        || ['sslcert', 'sslkey', 'sslrootcert'].some(name => options[name]) ? 'local' : undefined;
}

/** Private native-adapter material; the platform owns conversion of this file URL to a path. */
export function sqliteDatabaseFileUrl(input: string): string {
    const { url, connection } = readConnectionUrl(input);
    if (connection.engine !== 'sqlite' || !url.pathname.startsWith('/')) throw new DatabaseConnectionUrlError();
    try {
        return new URL(`file:${url.href.slice(url.protocol.length)}`).toString();
    } catch { throw new DatabaseConnectionUrlError(); }
}

export function maskDatabaseConnectionUrl(input: string): string {
    const { url } = readConnectionUrl(input);
    url.username = ''; url.password = ''; url.hash = '';
    const names = [...url.searchParams.keys()];
    url.search = '';
    for (const name of names) url.searchParams.append(name, '[redacted]');
    return url.toString();
}

/** Private driver adapter material; never publish this credential-bearing URL. */
export function withDatabaseConnectionUrlOptions(input: string, overrides: Readonly<Record<string, string | null>>): string {
    const { url } = readConnectionUrl(input);
    for (const [name, value] of Object.entries(overrides)) {
        if (value === null) url.searchParams.delete(name);
        else url.searchParams.set(name, value);
    }
    return url.toString();
}

/** TLS is mandatory in both modes and URL options never relax it. `verified` (the default)
 * authenticates the certificate chain and server name. `encrypted_unverified` encrypts the
 * channel without authenticating the server; only a provider's declared endpoint selects it. */
export type DatabaseTls = Readonly<{ trust?: 'verified'; ca?: string } | { trust: 'encrypted_unverified' }>;

/** Driver options for the one declared mode; no caller retries a refused mode with another. */
export function databaseTlsVerification(tls: DatabaseTls): Readonly<{ verify: boolean; ca?: string }> {
    if (tls.trust === 'encrypted_unverified') return { verify: false };
    return tls.ca === undefined ? { verify: true } : { verify: true, ca: tls.ca };
}

/** Explicit TLS verification owns driver options; keep only the address and login in the URI. */
export function databaseConnectionUrlWithoutOptions(input: string): string {
    const { url } = readConnectionUrl(input);
    url.search = '';
    url.hash = '';
    return url.toString();
}

/** Replace the login with private material encoded once for the native driver. */
export function withDatabaseConnectionLogin(input: string, username: string, password: string): string {
    const { url } = readConnectionUrl(input);
    url.username = encodeURIComponent(username);
    url.password = encodeURIComponent(password);
    url.searchParams.delete('user');
    url.searchParams.delete('password');
    return url.toString();
}

type ManagedDatabaseEngine = 'postgresql' | 'mysql';

const refuse = (code: string): never => { throw new PluginError({ code }); };

/** The provider's declared trust selects the driver mode for every login on this endpoint. */
function declaredTls(endpoint: DeploymentDatabaseEndpointV1): DatabaseTls {
    if (endpoint.trust === 'encrypted_unverified') return { trust: 'encrypted_unverified' };
    return endpoint.ca ? { ca: endpoint.ca } : {};
}

function portFor(target: ReturnType<typeof parseDatabaseConnectionUrl>): number {
    return target.port ?? (target.engine === 'postgresql' ? 5432 : 3306);
}

type ManagedConnectionAddress = ReturnType<typeof parseDatabaseConnectionUrl>;

export function matchesManagedDatabaseEndpoint(supplied: ManagedConnectionAddress, address: ManagedConnectionAddress): boolean {
    return supplied.engine === address.engine && supplied.database === address.database
        && supplied.hostname.toLowerCase() === address.hostname.toLowerCase() && portFor(supplied) === portFor(address);
}

export function parseManagedConnectionUrl(value: string, code: string): ManagedConnectionAddress {
    try { return parseDatabaseConnectionUrl(value); }
    catch { return refuse(code); }
}

export function readManagedDatabaseEndpoint(endpoint: DeploymentDatabaseEndpointV1, target?: Readonly<{ engine: ManagedDatabaseEngine; database: string }>) {
    const address = parseManagedConnectionUrl(endpoint.connectionString, 'target_mismatch');
    if (address.engine === 'sqlite' || (target && (address.engine !== target.engine || address.database !== target.database))
        || !address.hostname
        || address.username || address.password) return refuse('target_mismatch');
    const tls = declaredTls(endpoint);
    const connectionString = databaseConnectionUrlWithoutOptions(endpoint.connectionString);
    return { tls, address, loginUsernameSuffix: endpoint.loginUsernameSuffix, connectionString,
        endpoint: { ...tls, connectionString, ...(endpoint.loginUsernameSuffix ? { loginUsernameSuffix: endpoint.loginUsernameSuffix } : {}) },
        reported: tls.trust === 'encrypted_unverified' ? { endpointTrust: tls.trust } : {} };
}

export function bindManagedDatabaseLogin(selected: ReturnType<typeof readManagedDatabaseEndpoint>, login: string | ManagedConnectionAddress, unavailable: string) {
    const supplied = typeof login === 'string' ? parseManagedConnectionUrl(login, unavailable) : login;
    const { address, connectionString, loginUsernameSuffix, tls } = selected;
    if (!matchesManagedDatabaseEndpoint(supplied, address)) return refuse('target_mismatch');
    const { username, password } = supplied;
    if (loginUsernameSuffix) {
        const separator = username?.indexOf('.') ?? -1;
        if (!username || separator < 1 || username.slice(separator) !== loginUsernameSuffix || username.includes('\0')) {
            return refuse('target_mismatch');
        }
    }
    if (!username || !password) return refuse(unavailable);
    return { connectionString: withDatabaseConnectionLogin(connectionString, username, password), tls };
}
