import { DatabaseReadRoleError, bindManagedDatabaseLogin, generateDatabaseReadRoleName, matchesManagedDatabaseEndpoint,
    parseManagedConnectionUrl, readManagedDatabaseEndpoint,
    withDatabaseConnectionLogin, type DatabaseReadRolePlan, type DatabaseReadRoleSetupResult,
    type DatabaseReadRoleVerificationResult, type DatabaseTls } from '@happier-dev/databases';
import type { DeploymentDatabaseEndpointV1 } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type {
    DatabaseOperationInputV1, DatabaseOperationResultV1, DatabaseReadAccessCreateInputV1, DatabaseReadAccessSetupResultV1,
} from '@happier-dev/plugin-sdk/database';

type Engine = 'postgresql' | 'mysql';
type ConnectionAddress = ReturnType<typeof parseManagedConnectionUrl>;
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
        return { ...readManagedDatabaseEndpoint(endpoint, ports), readSupersededConnectionString: endpoint.readSupersededConnectionString };
    };
    const open = async (selected: Awaited<ReturnType<typeof readEndpoint>>, supplied: ConnectionAddress, role: Role,
        source: 'binding' | 'attachment') => {
        const unavailable = role === 'write' ? 'database_connection_unavailable' : 'read_role_invalid';
        if (source === 'binding' && supplied.username && supplied.password && supplied.engine === selected.address.engine
            && supplied.database === selected.address.database && !matchesManagedDatabaseEndpoint(supplied, selected.address)) {
            // This project's login at the endpoint's other port: the transaction pooler an application uses.
            if (selected.loginUsernameSuffix && supplied.username.endsWith(selected.loginUsernameSuffix)
                && supplied.hostname.toLowerCase() === selected.address.hostname.toLowerCase()) return refuse(bindingRequired(role));
            if (!selected.readSupersededConnectionString) return refuse('target_mismatch');
            const previous = parseManagedConnectionUrl(await selected.readSupersededConnectionString().catch(endpointFailure), 'target_mismatch');
            if (previous.hostname && !previous.username && !previous.password && matchesManagedDatabaseEndpoint(supplied, previous)) {
                return refuse(bindingRequired(role));
            }
        }
        const { connectionString, tls } = bindManagedDatabaseLogin(selected, supplied, unavailable);
        try {
            return await ports.open(ports.engine, connectionString,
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
        const supplied = parseManagedConnectionUrl(login, role === 'write' ? 'database_connection_unavailable' : 'read_role_invalid');
        const connection = role === 'write' ? await open(selected, supplied, 'write', 'binding') : await checked(selected, supplied, 'binding');
        return { connection, reported: selected.reported };
    };

    return {
        readEndpoint,
        openRead: () => openBound('readOnlyPassword'),
        /** Workbench writes reach the same declared endpoint and trust; only the login's credentials are used. */
        openWrite: () => openBound('write'),
        async attach(secret: Secret): Promise<Configured> {
            const selected = await readEndpoint();
            const login = parseManagedConnectionUrl(await ports.readSavedSecret(secret), 'read_role_invalid');
            const connection = await checked(selected, login, 'attachment');
            await connection.close().catch(() => {});
            await ports.setBinding(secret);
            return { ok: true, status: 'configured', ...selected.reported };
        },
        async create(request: Readonly<{ mode: DatabaseReadAccessCreateInputV1['mode'] }>
            | Omit<Extract<DatabaseReadAccessCreateInputV1, { role: string }>, 'target'>): Promise<DatabaseReadAccessSetupResultV1> {
            const selected = await readEndpoint();
            const login = await ports.prepareBinding('write')?.();
            if (!login) return refuse(bindingRequired('write'));
            const writer = await open(selected, parseManagedConnectionUrl(login, 'database_connection_unavailable'), 'write', 'binding');
            const role = 'role' in request ? request.role : generateDatabaseReadRoleName();
            let setup: Extract<DatabaseReadRoleSetupResult, { ok: true }>;
            try {
                const plan = 'role' in request
                    ? { engine: ports.engine, database: ports.database, role, statements: request.statements }
                    : await writer.prepareReadRole(role, ports.signal);
                if (request.mode === 'preview') {
                    return { ok: true, status: 'review', role: plan.role, statements: plan.statements, ...selected.reported };
                }
                const result = await writer.setupReadRole(plan, ports.signal);
                if (!result.ok) return refuse(result.code);
                setup = result;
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
                saved = await ports.saveSecret(withDatabaseConnectionLogin(selected.connectionString, username, setup.password), role);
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
            return { ok: true, status: 'configured', ...selected.reported,
                ...(setup.omittedSchemas ? { omittedSchemas: setup.omittedSchemas } : {}) };
        },
    };
}
