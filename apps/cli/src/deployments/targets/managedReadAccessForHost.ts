import { DatabaseReadRoleError, databaseConnectionUrlWithoutOptions, generateDatabaseReadRoleName, parseDatabaseConnectionUrl,
    withDatabaseConnectionLogin, type DatabaseReadRolePlan, type DatabaseReadRoleSetupResult,
    type DatabaseReadRoleVerificationResult, type DatabaseTls } from '@happier-dev/databases';
import type { DeploymentDatabaseEndpointV1 } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type {
    DatabaseOperationInputV1, DatabaseOperationResultV1, DatabaseReadAccessCreateInputV1, DatabaseReadAccessSetupResultV1,
} from '@happier-dev/plugin-sdk/database';

type Engine = 'postgresql' | 'mysql';
type ConnectionAddress = ReturnType<typeof parseDatabaseConnectionUrl>;
type Secret = Readonly<{ ref: string; resourceRevision: number }>;
type Role = 'readOnlyPassword' | 'write';
type Configured = Extract<DatabaseReadAccessSetupResultV1, { status: 'configured' }>;
type Connection = Readonly<{
    engine: Engine;
    execute(input: DatabaseOperationInputV1, signal?: AbortSignal): Promise<DatabaseOperationResultV1>;
    close(): Promise<void>;
    verifyReadRole(signal?: AbortSignal): Promise<DatabaseReadRoleVerificationResult>;
    prepareReadRole(role: string, signal?: AbortSignal): Promise<DatabaseReadRolePlan>;
    setupReadRole(plan: DatabaseReadRolePlan, signal?: AbortSignal): Promise<DatabaseReadRoleSetupResult>;
}>;

type Ports = Readonly<{
    engine: Engine;
    database: string;
    signal: AbortSignal;
    readEndpoint(): Promise<DeploymentDatabaseEndpointV1>;
    prepareBinding(role: Role): (() => Promise<string | undefined>) | undefined;
    readSavedSecret(secret: Secret): Promise<string>;
    saveSecret(value: string, role: string): Promise<Secret>;
    setBinding(secret: Secret): Promise<void>;
    open(engine: Engine, privateUrl: string, tls: DatabaseTls, signal: AbortSignal, access: 'read' | 'write'): Promise<Connection>;
}>;

const refuse = (code: string): never => { throw new PluginError({ code }); };
const bindingRequired = (role: Role) => role === 'write' ? 'write_connection_setup_required' : 'read_role_setup_required';

/** The provider's declared trust selects the driver mode for every login on this endpoint. */
function declaredTls(endpoint: DeploymentDatabaseEndpointV1): DatabaseTls {
    if (endpoint.trust === 'encrypted_unverified') return { trust: 'encrypted_unverified' };
    return endpoint.ca ? { ca: endpoint.ca } : {};
}

function portFor(target: ConnectionAddress): number {
    return target.port ?? (target.engine === 'postgresql' ? 5432 : 3306);
}

function parse(value: string, code: string): ConnectionAddress {
    try { return parseDatabaseConnectionUrl(value); }
    catch { return refuse(code); }
}

function matchesDatabase(supplied: ConnectionAddress, address: ConnectionAddress): boolean {
    return supplied.engine === address.engine && supplied.database === address.database;
}

function matchesEndpoint(supplied: ConnectionAddress, address: ConnectionAddress): boolean {
    return matchesDatabase(supplied, address) && supplied.hostname.toLowerCase() === address.hostname.toLowerCase()
        && portFor(supplied) === portFor(address);
}

/** The managed attachment selects one endpoint and the existing role binding owns all credential custody. */
export function createManagedReadAccessForHost(ports: Ports) {
    const endpointFailure = (error: unknown): never => {
        ports.signal.throwIfAborted();
        // Keep the provider's typed reason and avoid exposing details from native failures.
        if (isPluginError(error)) throw error;
        return refuse('database_connection_unavailable');
    };
    const readEndpoint = async () => {
        const endpoint = await ports.readEndpoint().catch(endpointFailure);
        const address = parse(endpoint.connectionString, 'target_mismatch');
        if (address.engine !== ports.engine || address.database !== ports.database || !address.hostname
            || address.username || address.password) return refuse('target_mismatch');
        const tls = declaredTls(endpoint);
        return { tls, address, loginUsernameSuffix: endpoint.loginUsernameSuffix,
            readSupersededConnectionString: endpoint.readSupersededConnectionString,
            connectionString: databaseConnectionUrlWithoutOptions(endpoint.connectionString),
            reported: tls.trust === 'encrypted_unverified' ? { endpointTrust: tls.trust } : {} };
    };
    const open = async (selected: Awaited<ReturnType<typeof readEndpoint>>, supplied: ConnectionAddress, role: Role,
        source: 'binding' | 'attachment') => {
        const unavailable = role === 'write' ? 'database_connection_unavailable' : 'read_role_invalid';
        const { address, connectionString, loginUsernameSuffix, tls } = selected;
        if (!matchesEndpoint(supplied, address)) {
            if (source === 'binding' && supplied.username && supplied.password && matchesDatabase(supplied, address)
                && selected.readSupersededConnectionString) {
                const previous = parse(await selected.readSupersededConnectionString().catch(endpointFailure), 'target_mismatch');
                if (previous.hostname && !previous.username && !previous.password && matchesEndpoint(supplied, previous)) {
                    return refuse(bindingRequired(role));
                }
            }
            return refuse('target_mismatch');
        }
        const { username, password } = supplied;
        if (loginUsernameSuffix) {
            const separator = username?.indexOf('.') ?? -1;
            if (!username || separator < 1 || username.slice(separator) !== loginUsernameSuffix || username.includes('\0')) {
                return refuse('target_mismatch');
            }
        }
        if (!username || !password) return refuse(unavailable);
        try {
            return await ports.open(ports.engine, withDatabaseConnectionLogin(connectionString, username, password),
                tls, ports.signal, role === 'readOnlyPassword' ? 'read' : 'write');
        } catch {
            ports.signal.throwIfAborted();
            return refuse(unavailable);
        }
    };
    const checked = async (selected: Awaited<ReturnType<typeof readEndpoint>>, login: ConnectionAddress,
        source: 'binding' | 'attachment') => {
        const connection = await open(selected, login, 'readOnlyPassword', source);
        try {
            const result = await connection.verifyReadRole(ports.signal);
            if (result.ok) return connection;
        } catch {
            // Native database exceptions may contain login material.
        }
        await connection.close().catch(() => {});
        ports.signal.throwIfAborted();
        return refuse('read_role_invalid');
    };
    const openBound = async (role: Role) => {
        const missingBinding = bindingRequired(role);
        const readBinding = ports.prepareBinding(role);
        if (!readBinding) return refuse(missingBinding);
        const binding = readBinding();
        const endpoint = readEndpoint();
        // The binding retains refusal priority even if endpoint discovery fails first.
        void endpoint.catch(() => {});
        const login = await binding;
        if (!login) return refuse(missingBinding);
        const selected = await endpoint;
        const supplied = parse(login, role === 'write' ? 'database_connection_unavailable' : 'read_role_invalid');
        const connection = role === 'write' ? await open(selected, supplied, 'write', 'binding') : await checked(selected, supplied, 'binding');
        return { connection, reported: selected.reported };
    };

    return {
        openRead: () => openBound('readOnlyPassword'),
        /** Workbench writes reach the same declared endpoint and trust; only the login's credentials are used. */
        openWrite: () => openBound('write'),
        async attach(secret: Secret): Promise<Configured> {
            const selected = await readEndpoint();
            const login = parse(await ports.readSavedSecret(secret), 'read_role_invalid');
            const connection = await checked(selected, login, 'attachment');
            await connection.close().catch(() => {});
            await ports.setBinding(secret);
            return { ok: true, status: 'configured', ...selected.reported };
        },
        async create(request: Omit<Extract<DatabaseReadAccessCreateInputV1, { mode: 'preview' }>, 'target'>
            | Omit<Extract<DatabaseReadAccessCreateInputV1, { mode: 'apply' }>, 'target'>): Promise<DatabaseReadAccessSetupResultV1> {
            const selected = await readEndpoint();
            const login = await ports.prepareBinding('write')?.();
            if (!login) return refuse(bindingRequired('write'));
            const writer = await open(selected, parse(login, 'database_connection_unavailable'), 'write', 'binding');
            const role = request.mode === 'preview' ? generateDatabaseReadRoleName() : request.role;
            let password: string;
            try {
                if (request.mode === 'preview') {
                    const plan = await writer.prepareReadRole(role, ports.signal);
                    return { ok: true, status: 'review', role: plan.role, statements: plan.statements, ...selected.reported };
                }
                const setup = await writer.setupReadRole({ engine: ports.engine, database: ports.database,
                    role, statements: request.statements }, ports.signal);
                if (!setup.ok) return refuse(setup.code);
                password = setup.password;
            } catch (error) {
                ports.signal.throwIfAborted();
                if (isPluginError(error)) throw error;
                if (error instanceof DatabaseReadRoleError) return refuse(error.failure.code);
                return refuse('database_read_role_setup_failed');
            } finally {
                await writer.close().catch(() => {});
            }
            let saved: Secret | undefined;
            try {
                const username = role + (selected.loginUsernameSuffix ?? '');
                saved = await ports.saveSecret(withDatabaseConnectionLogin(selected.connectionString, username, password), role);
                await ports.setBinding(saved);
            } catch (error) {
                ports.signal.throwIfAborted();
                // The role (and, once saved, its Saved Secret) exist. Name that secret so the person binds it
                // with "Use existing read-only login"; the binding owner's typed cause passes through.
                const inner = isPluginError(error) ? error.data : undefined;
                throw new PluginError({ code: 'database_read_role_binding_failed',
                    details: { role, ...(saved ? { savedSecretRef: saved.ref, resourceRevision: saved.resourceRevision } : {}) },
                    ...(inner?.failureCause ? { failureCause: inner.failureCause }
                        : inner ? { failureCause: { phase: 'database.read_access.binding', errorClass: 'Error' as const,
                            errorCode: inner.code, httpStatus: null } } : {}),
                    message: 'The read-only login was created, but Workbench could not finish setting it up.', effectAttempted: true });
            }
            return { ok: true, status: 'configured', ...selected.reported };
        },
    };
}
