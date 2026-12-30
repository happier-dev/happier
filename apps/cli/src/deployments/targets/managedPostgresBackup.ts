import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { parseDatabaseConnectionUrl } from '@happier-dev/databases';
import {
    confirmDeploymentRestoreV1,
    isManagedPostgresqlDataLinkV1,
    prepareDeploymentRestoreV1,
    resolveDeploymentRestoreCaptureV1,
    type DeploymentBackupNativeResultV1,
    type DeploymentRestoreManagedPostgresDestinationV1,
    type DeploymentRestoreNativeRequestV1,
    type DeploymentRestoreNativeResultV1,
    type DeploymentRestoreResultV1,
    type ResticAccessV1,
    type ResticRequestV1,
} from '@happier-dev/deployments';
import type {
    DeploymentBackupConfigurationV1,
    DeploymentEnvironmentDetailV1,
} from '@happier-dev/deployments/contracts/v1';
import { readDeploymentBackupManagedTargetLinkIdV1, type DeploymentBackupActionResultV1, type DeploymentPostgresBackupScopeV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { requireOpenedDeploymentEnvironmentForHost } from '../readEnvironmentForHost';
import {
    DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1,
    DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1,
    DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readCredentialRedactionValues } from '@/plugins/runtime/invocation/services/credentialRedactionValues';
import {
    type NativeServiceCommandCaptureForHost,
    admitServiceCommandStreamForHost,
    executeAdmittedServiceCommand,
} from '@/daemon/local/services/launch/serviceCommand';
import { admitServiceCommandContainerForHost } from '@/daemon/local/services/launch/serviceCommandContainer';
import { withNativeBackupRepositoryForHost } from '@/daemon/local/services/launch/nativeResticCommand';
import { readInstallationIdentityIfExistsSync, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { configuration as cliConfiguration } from '@/configuration';
import { createManagedDataRoleSecretReaderForHost, readManagedDataRoleBinding } from '../secrets/createManagedDataRoleSecretReaderForHost';
import { readManagedBackupRepositoryAdmissionForHost } from '../secrets/readEnvironmentSecretLaunchAdmissionForHost';
import { bindManagedDatabaseLogin, databaseTlsVerification, matchesManagedDatabaseEndpoint, parseManagedConnectionUrl, readManagedDatabaseEndpoint,
    type DatabaseTls } from '@happier-dev/databases/connection';
import type { WithManagedDataEndpointForHost } from './createDeploymentDatabasesServiceForHost';
import type { DeploymentTargetRoleAdmissionHost } from './admitDeploymentTargetRoleForHost';
import { executeOwnServerBackupOperationForHost, readOwnServerBackupPruneNoopForHost,
    type AdmittedBackupExecutionForHost } from './ownServer/backup';
import {
    prepareOwnServerBackupRepositoryOperandsForHost,
    type DeploymentBackupDestinationRegistryForHost,
} from './ownServer/backupDestination';
import { OwnServerRestorePreparationForHostSchema } from './ownServer/restorePreparation';
import { resolveOwnServerDeploymentIdentityForHost } from './ownServer/paths';
import { createOwnServerNativeRuntime } from './ownServer/nativeRuntime';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import type {
    OwnServerBackupRequestForHost,
    OwnServerRestoreRequestForHost,
    OwnServerRestoreResultForHost,
} from './ownServer/ownServerDeploymentTarget';

export type ManagedPostgresConnectionForHost = Readonly<{
    connectionString: string;
    tls?: DatabaseTls;
    postgresScope?: DeploymentPostgresBackupScopeV1;
}>;

export type ManagedPostgresBackupRepositorySession = Readonly<{
    access: ResticAccessV1;
    signal: AbortSignal;
    executeRestic(request: ResticRequestV1): Promise<DeploymentBackupNativeResultV1>;
    executePgDumpToRestic(input: Readonly<{
        connection: ManagedPostgresConnectionForHost;
        argv: readonly string[];
        env: Readonly<Record<string, string>>;
        secretValues: readonly string[];
        pgPassLine: Uint8Array;
        resticRequest: ResticRequestV1;
    }>): Promise<DeploymentBackupNativeResultV1>;
    executeResticToPgRestore(input: Readonly<{
        connection: ManagedPostgresConnectionForHost;
        argv: readonly string[];
        env: Readonly<Record<string, string>>;
        secretValues: readonly string[];
        pgPassLine: Uint8Array;
        resticRequest: ResticRequestV1;
    }>): Promise<DeploymentRestoreNativeResultV1>;
}>;

export type ManagedPostgresBackupPortForHost = Readonly<{
    resolveConnection(input: Readonly<{
        environment: DeploymentEnvironmentDetailV1;
        targetLinkId: string;
        database?: string;
        access: 'read' | 'write';
        includeBackupScope?: boolean;
        context: ActionExecutorContext;
        signal: AbortSignal;
    }>): Promise<ManagedPostgresConnectionForHost>;
    withRepository<T>(input: Readonly<{
        environment: DeploymentEnvironmentDetailV1;
        targetLinkId: string;
        configuration: DeploymentBackupConfigurationV1;
        operationId: string;
        operationKind: string;
        vaultOperation: 'read' | 'backup' | 'prune';
        repository?: Pick<ResticAccessV1, 'repository' | 's3'>;
        /** Opened inside another repository session of the same operation, which already holds the project. */
        nested?: true;
        context: ActionExecutorContext;
        signal: AbortSignal;
    }>, effect: (session: ManagedPostgresBackupRepositorySession) => Promise<T>): Promise<T>;
}>;

function refuse(code: string): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

/** Use literal names in pg_dump's psql patterns. argv is passed straight to the native producer. */
function logicalArchiveArgs(scope: DeploymentPostgresBackupScopeV1 | undefined): readonly string[] {
    const argv = ['-Fc', '--no-owner', '--no-acl'];
    if (!scope) return argv;
    const pattern = (name: string) => `"${name.replaceAll('"', '""')}"`;
    return [...argv, ...scope.includedSchemas.map(name => `--schema=${pattern(name)}`),
        ...scope.includedExtensions.map(name => `--extension=${pattern(name)}`)];
}

async function captureManagedPostgresArchive(session: ManagedPostgresBackupRepositorySession,
    connection: ManagedPostgresConnectionForHost, pg: Awaited<ReturnType<typeof prepareManagedPostgresLibpqEnv>>,
    resticRequest: ResticRequestV1): Promise<DeploymentBackupNativeResultV1> {
    const result = await session.executePgDumpToRestic({ connection, argv: logicalArchiveArgs(connection.postgresScope),
        env: pg.env, secretValues: pg.secretValues, pgPassLine: pg.pgPassLine, resticRequest });
    return result.kind === 'completed' && connection.postgresScope ? { ...result, postgresScope: connection.postgresScope } : result;
}

/** Separate libpq connection parameters from the password sent through attached stdin. */
export async function prepareManagedPostgresLibpqEnv(connection: ManagedPostgresConnectionForHost): Promise<Readonly<{
    database: string;
    env: Readonly<Record<string, string>>;
    secretValues: readonly string[];
    pgPassLine: Uint8Array;
    dispose(): Promise<void>;
}>> {
    let parsed: ReturnType<typeof parseDatabaseConnectionUrl>;
    try {
        parsed = parseDatabaseConnectionUrl(connection.connectionString);
    } catch {
        throw new PluginError({ code: 'database_connection_unavailable', message: 'The managed PostgreSQL connection URL is invalid' });
    }
    if (parsed.engine !== 'postgresql' || !parsed.hostname || !parsed.database || !parsed.username || !parsed.password) {
        throw new PluginError({ code: 'database_connection_unavailable', message: 'The managed PostgreSQL connection is incomplete' });
    }
    const port = String(parsed.port ?? 5432);
    const fields = [parsed.hostname, port, parsed.database, parsed.username, parsed.password];
    if (fields.some(field => /[\r\n\0]/u.test(field))) {
        throw new PluginError({ code: 'database_connection_unavailable', message: 'The managed PostgreSQL connection cannot be encoded for libpq' });
    }
    const passFields = fields.map(field => field.replace(/[\\:]|^\*$/gu, '\\$&'));
    const passLine = passFields.join(':');
    // The declared trust (D44) selects libpq's mode; TLS is required in both.
    const tls = databaseTlsVerification(connection.tls ?? {});
    const sslMode = tls.verify ? 'verify-full' : 'require';
    let caDir: string | undefined;
    let caPath: string | undefined;
    const caBundle = tls.ca ?? (tls.verify ? `${rootCertificates.join('\n')}\n` : undefined);
    if (caBundle) {
        const tmpBase = join(cliConfiguration.happyHomeDir, 'tmp', 'deployment-pg-ca');
        await mkdir(tmpBase, { recursive: true, mode: 0o700 });
        caDir = await mkdtemp(join(tmpBase, 'ca-'));
        caPath = join(caDir, 'root.crt');
        await writeFile(caPath, caBundle, { mode: 0o600 });
    }
    const env: Record<string, string> = {
        PGHOST: parsed.hostname,
        PGPORT: port,
        PGUSER: parsed.username,
        PGDATABASE: parsed.database,
        PGSSLMODE: sslMode,
        ...(caPath ? { PGSSLROOTCERT: caPath } : {}),
    };
    const secretValues = [...new Set([
        connection.connectionString,
        parsed.password,
        passFields[4]!,
        passLine,
        encodeURIComponent(parsed.password),
        ...readCredentialRedactionValues({ rawCredential: connection.connectionString }),
        ...readCredentialRedactionValues({ rawCredential: parsed.password }),
    ].filter(value => value.length > 0))];
    const pgPassLine = Buffer.from(`${passLine}\n`, 'utf8');
    return {
        database: parsed.database,
        env,
        secretValues,
        pgPassLine,
        async dispose() {
            if (caDir) await rm(caDir, { recursive: true, force: true });
        },
    };
}

export const MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH = '/run/happier/pg/root.crt';

export async function resolveManagedPostgresClientImage(
    connection: ManagedPostgresConnectionForHost,
    signal: AbortSignal,
): Promise<string> {
    const { openPostgresqlConnection } = await import('@happier-dev/databases/connection/postgresql');
    const native = await openPostgresqlConnection(connection.connectionString, signal, { tls: connection.tls ?? {} }).catch(() => {
        signal.throwIfAborted();
        throw new PluginError({ code: 'database_connection_unavailable' });
    });
    try {
        const version = /^([1-9]\d*)(?:\.(\d+))?(?:\.\d+)*$/u.exec(native.engineVersion ?? '');
        if (!version) throw new PluginError({ code: 'unsupported_action', message: 'PostgreSQL did not report a valid server version' });
        const [, major, minor] = version;
        return `postgres:${Number(major) < 10 && minor !== undefined ? `${major}.${minor}` : major}`;
    } finally {
        await settleDeploymentCleanup('managed_postgres_version_connection', () => native.close(), 'deployment.backup.cleanup');
    }
}

export function buildManagedPostgresContainerEnv(env: Readonly<Record<string, string>>): Readonly<{
    containerEnv: Readonly<Record<string, string>>;
    caMount?: Readonly<{ hostPath: string; containerPath: string }>;
}> {
    const caHostPath = env.PGSSLROOTCERT;
    if (caHostPath) {
        return {
            containerEnv: { ...env, PGSSLROOTCERT: MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH },
            caMount: { hostPath: caHostPath, containerPath: MANAGED_POSTGRES_CUSTOM_CA_CONTAINER_PATH },
        };
    }
    return { containerEnv: { ...env } };
}

const managedPostgresPasswordDirectory = '/run/happier-pg';

// The password file lives on the client container's tmpfs. The shell reads
// one line and leaves stdin positioned at the first byte of a possible custom archive.
const runManagedPostgresClient = String.raw`umask 077
IFS= read -r passline || exit 1
PGPASSFILE=$(mktemp ${managedPostgresPasswordDirectory}/pgpass.XXXXXX) || exit 1
printf '%s\n' "$passline" > "$PGPASSFILE" || exit 1
unset passline
export PGPASSFILE
if [ "$1" = pg_restore ]; then
    shift
    # A schema that is already there stays, with its owner, its access rights and what was added later.
    # The list puts a schema's owner right behind its name, and both may contain spaces. The script names them apart.
    # Line breaks in a name are spaces in both.
    # Selecting entries reads the archive twice, so it is kept in this container until it exits.
    scratch=$(mktemp -d) || exit 1
    cat > "$scratch/archive" || exit 1
    pg_restore --list "$scratch/archive" > "$scratch/contents" || exit 1
    psql --no-password -XqAt --dbname=postgresql:/// -v ON_ERROR_STOP=1 -c "SELECT pg_catalog.translate(nspname, E'\n\r', '  ') FROM pg_catalog.pg_namespace" > "$scratch/schemas" || exit 1
    awk '/^[0-9]+; [0-9]+ [0-9]+ SCHEMA - /' "$scratch/contents" > "$scratch/listed" || exit 1
    pg_restore --verbose --clean --use-list="$scratch/listed" --file="$scratch/named" "$scratch/archive" 2> /dev/null || exit 1
    awk 'FILENAME == ARGV[1] { present[$0]; next }
        FILENAME == ARGV[2] {
            if (sub(/^-- TOC entry /, "")) id = $1
            else if (sub(/^-- Name: /, "") && sub(/; Type: SCHEMA; Schema: .*/, "") && $0 in present) kept[id]
            next
        }
        { split($0, entry, ";"); if (!(entry[1] in kept && /^[0-9]+; [0-9]+ [0-9]+ SCHEMA - /)) print }' "$scratch/schemas" "$scratch/named" "$scratch/contents" > "$scratch/restore" || exit 1
    exec pg_restore --use-list="$scratch/restore" "$@" -- "$scratch/archive"
fi
exec "$@"`;

export function buildManagedPostgresDockerClientArgs(input: Readonly<{
    name: string;
    image: string;
    toolName: 'pg_dump' | 'pg_restore';
    argv: readonly string[];
    envNames: readonly string[];
    caMount?: Readonly<{ hostPath: string; containerPath: string }>;
}>): readonly string[] {
    return [
        'create', '--rm', '--init', '--interactive', '--name', input.name,
        '--tmpfs', `${managedPostgresPasswordDirectory}:mode=0700`,
        ...input.envNames.flatMap(name => ['--env', name]),
        ...(input.caMount
            ? ['--mount', `type=bind,source=${input.caMount.hostPath},target=${input.caMount.containerPath},readonly`]
            : []),
        input.image, 'sh', '-c', runManagedPostgresClient, 'happier-postgres-client',
        input.toolName, '--no-password', ...input.argv,
    ];
}
function admitManagedPostgresLink(
    environment: DeploymentEnvironmentDetailV1,
    targetLinkId: string,
    machineId: string,
) {
    const linkRow = environment.targetLinks.find(row => row.targetLink.id === targetLinkId);
    if (!linkRow) refuse('target_mismatch');
    if (environment.environment.controllerMachineId !== machineId) refuse('target_mismatch');
    if (!isManagedPostgresqlDataLinkV1(linkRow)) refuse('unsupported_action');
    return linkRow;
}

function readManagedBackupConfiguration(
    configuration: DeploymentBackupConfigurationV1 | Readonly<{ notNeeded: unknown }> | undefined,
    environmentId: string,
    targetLinkId: string,
): DeploymentBackupConfigurationV1 {
    if (!configuration || 'notNeeded' in configuration) refuse('backup_required');
    if (configuration.ownership.environmentId !== environmentId) refuse('target_mismatch');
    if (readDeploymentBackupManagedTargetLinkIdV1(configuration.sources) !== targetLinkId) refuse('unsupported_action');
    return configuration;
}

/** Managed data links share the ordinary backup repository and manifest owners. */
export async function executeManagedPostgresBackupForHost(input: Readonly<{
    hostMachineId: string;
    environment: DeploymentEnvironmentDetailV1;
    request: OwnServerBackupRequestForHost;
    port: ManagedPostgresBackupPortForHost;
    signal: AbortSignal;
    executeAdmittedBackup(admitted: AdmittedBackupExecutionForHost): Promise<DeploymentBackupActionResultV1>;
}>): Promise<DeploymentBackupActionResultV1> {
    const { environment, request, port, signal } = input;
    const { input: actionInput, context } = request;
    if (actionInput.machineId !== input.hostMachineId) refuse('target_mismatch');
    admitManagedPostgresLink(environment, actionInput.targetLinkId, input.hostMachineId);

    const capture = request.actionId === DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1 ? request.capture : undefined;
    const configuration = readManagedBackupConfiguration(
        capture?.configuration ?? requireOpenedDeploymentEnvironmentForHost(environment).content.backup,
        actionInput.environmentId, actionInput.targetLinkId);
    if (configuration.configRevision !== actionInput.configRevision
        || (request.actionId === DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1
            && !isDeepStrictEqual(request.input.retention, configuration.retention))) refuse('stale_input');

    const operationId = context.operationAcceptance?.operationId
        ?? (request.actionId === 'deployments.backups.inventory' ? context.actionRequestId : undefined);
    if (!operationId) refuse('operation_unavailable');

    const noop = readOwnServerBackupPruneNoopForHost(request, configuration);
    if (noop) return noop;
    const isRun = request.actionId === DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1;
    const vaultOperation = request.actionId === DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1 ? 'prune'
        : isRun ? 'backup' : 'read';

    const connection = isRun
        ? await port.resolveConnection({ environment, targetLinkId: actionInput.targetLinkId, access: 'read',
            includeBackupScope: true, context, signal })
        : undefined;
    const pg = connection ? await prepareManagedPostgresLibpqEnv(connection) : undefined;
    try {
        return await port.withRepository({
            environment, targetLinkId: actionInput.targetLinkId, configuration, operationId, operationKind: request.actionId, vaultOperation,
            ...(capture ? { repository: capture.repository } : {}), context, signal,
        }, async session => {
            const executeBackup = async (resticRequest: ResticRequestV1, source?: DeploymentBackupConfigurationV1['sources'][number]) => {
                if (!source) return session.executeRestic(resticRequest);
                if (!connection || !pg || source.kind !== 'dump' || source.service !== actionInput.targetLinkId) refuse('unsupported_action');
                return captureManagedPostgresArchive(session, connection, pg, resticRequest);
            };
            const operands = pg
                ? {
                    configuration,
                    data: [{ engine: 'postgres' as const, service: actionInput.targetLinkId, logicalBackup: { adapter: 'postgres-v1' as const } }],
                    destinations: [{
                        environmentId: actionInput.environmentId,
                        service: actionInput.targetLinkId,
                        adapter: 'postgres-v1' as const,
                        database: pg.database,
                    }],
                }
                : { configuration };
            return await input.executeAdmittedBackup({
                configuration, operationId, signal: session.signal,
                execute: () => executeOwnServerBackupOperationForHost(
                    request,
                    { access: session.access, signal: session.signal, executeBackup },
                    operands as Parameters<typeof executeOwnServerBackupOperationForHost>[2],
                    operationId,
                ),
            });
        });
    } finally {
        await settleDeploymentCleanup('managed_postgres_ca_cleanup', () => pg?.dispose(), 'deployment.backup.cleanup');
    }
}

/** Shared managed PostgreSQL restore handler (prepare + confirm through the same Restic destination). */
export async function executeManagedPostgresRestoreForHost(input: Readonly<{
    hostMachineId: string;
    environment: DeploymentEnvironmentDetailV1;
    request: OwnServerRestoreRequestForHost;
    port: ManagedPostgresBackupPortForHost;
    signal: AbortSignal;
    settleConfirm(admitted: Readonly<{ operationId: string; configRevision: number }>,
        execute: () => Promise<DeploymentRestoreResultV1>): Promise<DeploymentRestoreResultV1>;
}>): Promise<OwnServerRestoreResultForHost> {
    const { environment, request, port, signal } = input;
    const { input: actionInput, context } = request;
    if (actionInput.machineId !== input.hostMachineId) refuse('target_mismatch');
    admitManagedPostgresLink(environment, actionInput.targetLinkId, input.hostMachineId);

    if (actionInput.mode === 'recover' || actionInput.source.kind !== 'repository'
        || actionInput.source.origin || (actionInput.destination && (actionInput.destination.kind !== 'database'
            || actionInput.destination.service !== actionInput.targetLinkId))) refuse('unsupported_action');
    const source = actionInput.source;
    const retained = request.prepared;
    const destinationConfiguration = readManagedBackupConfiguration(
        requireOpenedDeploymentEnvironmentForHost(environment).content.backup,
        actionInput.environmentId, actionInput.targetLinkId);
    if (actionInput.mode === 'confirm' && (!retained || !('configuration' in retained)
        || retained.prepared.destination.adapter !== 'managed-postgres-v1'
        || retained.prepared.destination.targetLinkId !== actionInput.targetLinkId)) refuse('stale_input');
    const sourceConfiguration = readManagedBackupConfiguration(
        (retained && 'configuration' in retained ? retained.configuration : request.backup?.capture?.configuration)
            ?? destinationConfiguration, actionInput.environmentId, actionInput.targetLinkId);
    const operationId = context.operationAcceptance?.operationId;
    if (!operationId) refuse('operation_unavailable');

    const explicitDatabase = actionInput.mode === 'confirm'
        ? request.prepared?.prepared.destination.adapter === 'managed-postgres-v1'
            ? request.prepared.prepared.destination.database
            : undefined
        : actionInput.destination?.kind === 'database'
            ? actionInput.destination.database
            : request.backup?.capture?.target && 'database' in request.backup.capture.target
                ? request.backup.capture.target.database : undefined;
    const connection = await port.resolveConnection({
        environment,
        targetLinkId: actionInput.targetLinkId,
        ...(explicitDatabase ? { database: explicitDatabase } : {}),
        access: actionInput.mode === 'confirm' ? 'write' : 'read',
        includeBackupScope: actionInput.mode === 'confirm',
        context,
        signal,
    });
    const pg = await prepareManagedPostgresLibpqEnv(connection);
    try {
        if (actionInput.mode === 'prepare') {
            const destination: DeploymentRestoreManagedPostgresDestinationV1 = {
                adapter: 'managed-postgres-v1',
                environmentId: actionInput.environmentId,
                revision: environment.environment.revision,
                service: actionInput.targetLinkId,
                targetLinkId: actionInput.targetLinkId,
                database: pg.database,
                hasMeaningfulData: true,
            };
            return await port.withRepository({
                environment, targetLinkId: actionInput.targetLinkId, configuration: sourceConfiguration, operationId, operationKind: 'deployments.backups.restore',
                vaultOperation: 'read',
                ...(request.backup?.capture ? { repository: request.backup.capture.repository } : {}),
                context, signal,
            }, async sourceSession => {
                const resolved = resolveDeploymentRestoreCaptureV1({
                    environmentId: actionInput.environmentId,
                    restoreBackupId: source.snapshotId,
                    destination,
                    ...(request.backup?.capture
                        ? { capture: request.backup.capture }
                        : request.backup?.manifest
                            ? {
                                manifest: request.backup.manifest,
                                configuration: sourceConfiguration,
                                repository: { repository: sourceSession.access.repository, ...(sourceSession.access.s3 ? { s3: sourceSession.access.s3 } : {}) },
                            }
                            : refuse('backup_required') as never),
                });
                if (resolved.kind === 'refused') refuse(resolved.code);
                const capture = resolved.capture;
                const prepared = await prepareDeploymentRestoreV1({
                    operationId,
                    source: capture.source,
                    sourceFormat: capture.sourceFormat,
                    destination,
                    access: sourceSession.access,
                    signal: sourceSession.signal,
                    execute: async (req: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> => {
                        if (req.kind === 'restic') {
                            const resticResult = await sourceSession.executeRestic(req.request);
                            if (resticResult.kind === 'completed') {
                                const { producer: _producer, ...rest } = resticResult;
                                return rest;
                            }
                            return resticResult;
                        }
                        return refuse('unsupported_action');
                    },
                });
                return {
                    kind: 'prepared' as const,
                    ...OwnServerRestorePreparationForHostSchema.parse({
                        prepared: { ...prepared, repository: capture.repository },
                        configuration: capture.configuration,
                    }),
                };
            });
        }

        // mode === 'confirm'
        if (!retained || !('configuration' in retained)
            || retained.prepared.destination.adapter !== 'managed-postgres-v1') refuse('stale_input');
        const destination = retained.prepared.destination;
        const repositoryInput = { environment, targetLinkId: actionInput.targetLinkId, operationId,
            operationKind: 'deployments.backups.restore', context, signal };
        // The recorded repository is only read. The safety copy goes where this Environment's backups go now.
        const confirm = () => port.withRepository({
            ...repositoryInput,
            configuration: sourceConfiguration,
            vaultOperation: 'read',
            repository: retained.prepared.repository,
        }, session => port.withRepository({
            ...repositoryInput,
            configuration: destinationConfiguration,
            vaultOperation: 'backup',
            nested: true,
        }, async safetySession => confirmDeploymentRestoreV1({
            prepare: retained.prepared,
            source: retained.prepared.source,
            sourceFormat: retained.prepared.sourceFormat,
            destination,
            access: session.access,
            signal: session.signal,
            runProtectedStage: effect => effect(),
            safetyBackup: {
                environmentId: destination.environmentId,
                configuration: destinationConfiguration,
                data: [{ engine: 'postgres', service: actionInput.targetLinkId, logicalBackup: { adapter: 'postgres-v1' } }],
                restoreTargets: [{ service: actionInput.targetLinkId, adapter: 'postgres-v1', database: pg.database }],
                access: safetySession.access,
                signal: safetySession.signal,
                async execute(resticRequest, source) {
                    if (!source) return safetySession.executeRestic(resticRequest);
                    if (source.kind !== 'dump' || source.service !== actionInput.targetLinkId) refuse('unsupported_action');
                    return captureManagedPostgresArchive(safetySession, connection, pg, resticRequest);
                },
            },
            execute: async (req: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> => {
                if (req.kind === 'restic') {
                    const resticResult = await session.executeRestic(req.request);
                    if (resticResult.kind === 'completed') {
                        const { producer: _producer, ...rest } = resticResult;
                        return rest;
                    }
                    return resticResult;
                }
                if (req.kind === 'managedPostgresRestore') {
                    return session.executeResticToPgRestore({
                        connection,
                        argv: [
                            '--no-owner', '--no-acl', '--clean', '--if-exists', '--exit-on-error', '--single-transaction',
                            '--dbname=postgresql:///',
                        ],
                        env: pg.env,
                        secretValues: pg.secretValues,
                        pgPassLine: pg.pgPassLine,
                        resticRequest: req.producer,
                    });
                }
                return refuse('unsupported_action');
            },
        })));
        return await input.settleConfirm({ operationId, configRevision: sourceConfiguration.configRevision }, confirm);
    } finally {
        await settleDeploymentCleanup('managed_postgres_ca_cleanup', () => pg.dispose(), 'deployment.restore.cleanup');
    }
}

/** The archive carries no access rights, so every login keeps what it could do just before the import. */
export async function restoreManagedPostgresArchive(connection: ManagedPostgresConnectionForHost,
    admit: () => Promise<ReturnType<typeof admitServiceCommandStreamForHost>>): Promise<DeploymentRestoreNativeResultV1> {
    try {
        const { keepPostgresqlAccessRights } = await import('@happier-dev/databases/connection/postgresql');
        const { result, refused } = await keepPostgresqlAccessRights(connection,
            async (): Promise<Exclude<DeploymentRestoreNativeResultV1, Readonly<{ kind: 'health' | 'unavailable' }>>> => {
            try { return await executeAdmittedServiceCommand(await admit()); }
            catch (error) { return { kind: 'interrupted', error }; }
        });
        return refused.length ? { ...result, accessNotRestored: refused } : result;
    } catch (error) {
        // Only reading the rights beforehand can fail here: the import has not begun.
        return { kind: 'interrupted', error, databaseUnchanged: true };
    }
}

/** Production daemon wiring reusing the existing deploymentDatabases secret reader and native Restic repository owner. */
export function createManagedPostgresBackupPortForHost(host: Pick<DeploymentTargetRoleAdmissionHost,
    'credentials' | 'serverId' | 'serverHttpBaseUrl' | 'machineId' | 'installationId'> & Readonly<{
        acquirePluginRuntimeRegistryLease?(): Promise<Readonly<{
            registry: DeploymentBackupDestinationRegistryForHost & Readonly<{ withManagedDataEndpoint?: WithManagedDataEndpointForHost }>;
            release(): Promise<void> | void;
        }>>;
    }>): ManagedPostgresBackupPortForHost {
    return {
        async resolveConnection({ environment, targetLinkId, database: explicitDatabase, access, includeBackupScope = false, context, signal }) {
            const openedBindings = requireOpenedDeploymentEnvironmentForHost(environment).content.bindings;
            const hasWrite = readManagedDataRoleBinding(openedBindings, targetLinkId, 'write') !== undefined;
            const hasReadOnly = readManagedDataRoleBinding(openedBindings, targetLinkId, 'readOnlyPassword') !== undefined;
            if (!hasWrite && (access === 'write' || !hasReadOnly)) {
                throw new PluginError({
                    code: 'write_connection_setup_required',
                    message: 'Link a managed PostgreSQL direct connection before running backup or restore',
                });
            }
            const role: 'write' | 'readOnlyPassword' = hasWrite ? 'write' : 'readOnlyPassword';
            const reader = createManagedDataRoleSecretReaderForHost({
                host,
                environment,
                query: { targetLinkId, expectedRevision: environment.environment.revision },
                context,
                access: role === 'write' ? 'write' : 'read',
                engine: 'postgresql',
                ...(explicitDatabase ? { database: explicitDatabase } : {}),
            });
            const value = await reader({ role, signal });
            let database = explicitDatabase;
            if (role === 'readOnlyPassword') {
                // A secret holding only a password isn't a direct connection string.
                let parsed: ReturnType<typeof parseDatabaseConnectionUrl>;
                try {
                    parsed = parseDatabaseConnectionUrl(value);
                } catch {
                    throw new PluginError({
                        code: 'write_connection_setup_required',
                        message: 'Portable backup requires a direct PostgreSQL connection URL',
                    });
                }
                if (parsed.engine !== 'postgresql' || !parsed.database
                    || (explicitDatabase !== undefined && parsed.database !== explicitDatabase)) {
                    throw new PluginError({ code: 'target_mismatch' });
                }
                if (!parsed.hostname || !parsed.username || !parsed.password) {
                    throw new PluginError({ code: 'write_connection_setup_required' });
                }
                database = parsed.database;
            }
            const lease = await host.acquirePluginRuntimeRegistryLease?.();
            try {
                if (lease?.registry.withManagedDataEndpoint) {
                    const selectedDatabase = database ?? parseDatabaseConnectionUrl(value).database;
                    const connection = await lease.registry.withManagedDataEndpoint<ManagedPostgresConnectionForHost | undefined>({
                        environment, targetLinkId, database: selectedDatabase, includeBackupScope, context, signal,
                    }, async (endpoint, readBackupScope) => {
                        const target = { engine: 'postgresql', database: selectedDatabase } as const;
                        const selected = endpoint && readManagedDatabaseEndpoint(endpoint, target);
                        const login = parseManagedConnectionUrl(value, 'write_connection_setup_required');
                        if (selected && matchesManagedDatabaseEndpoint(login, selected.address)) {
                            const connection = bindManagedDatabaseLogin(selected, login, 'write_connection_setup_required');
                            return readBackupScope ? { ...connection, postgresScope: await readBackupScope() } : connection;
                        }
                        if (!readBackupScope) return undefined;
                        // Project scope also applies to the provider's retained direct address. That login
                        // keeps verified TLS, independent of the current endpoint's declared trust.
                        const alternate = await endpoint?.readSupersededConnectionString?.();
                        const alternateAddress = alternate && readManagedDatabaseEndpoint({ connectionString: alternate }, target).address;
                        if (!alternateAddress || !matchesManagedDatabaseEndpoint(login, alternateAddress)) {
                            throw new PluginError({
                                code: 'target_mismatch',
                                details: { reason: 'write_connection_setup_required' },
                            });
                        }
                        return { connectionString: value, tls: { trust: 'verified' }, postgresScope: await readBackupScope() };
                    });
                    if (connection) return connection;
                }
                return { connectionString: value, tls: { trust: 'verified' } };
            } finally {
                await settleDeploymentCleanup('managed_postgres_endpoint_registry_lease', () => lease?.release(), 'deployment.backup.cleanup');
            }
        },
        async withRepository({ environment, targetLinkId, configuration, operationId, operationKind, vaultOperation, repository, nested, context, signal }, effect) {
            const installation = readInstallationIdentityIfExistsSync();
            if (!installation || installation.installationId !== host.installationId || !host.acquirePluginRuntimeRegistryLease) refuse('unsupported_action');
            let lease: Awaited<ReturnType<NonNullable<typeof host.acquirePluginRuntimeRegistryLease>>> | undefined;
            let cwd: string | undefined;
            let native: ReturnType<typeof createOwnServerNativeRuntime> | undefined;
            let seed: Uint8Array | undefined;
            let admission: Awaited<ReturnType<typeof readManagedBackupRepositoryAdmissionForHost>> | undefined;
            try {
                lease = await host.acquirePluginRuntimeRegistryLease();
                const tmpBase = join(cliConfiguration.happyHomeDir, 'tmp', 'deployment-managed-backup');
                await mkdir(tmpBase, { recursive: true, mode: 0o700 });
                cwd = await mkdtemp(join(tmpBase, 'repo-'));
                // The native owner must still stop and remove its admitted containers after a caller aborts.
                native = createOwnServerNativeRuntime({ cwd, signal, nativeIoSignal: new AbortController().signal,
                    isCurrent: () => !signal.aborted });
                seed = await readOrCreateInstallationXWingSeed(installation);
                const repositoryAdmission = admission = await readManagedBackupRepositoryAdmissionForHost({
                    credentials: host.credentials, serverId: host.serverId, serverHttpBaseUrl: host.serverHttpBaseUrl,
                    environmentId: environment.environment.id, environment, expectedRevision: environment.environment.revision,
                    machineId: host.machineId, installationId: installation.installationId, targetLinkId, context, signal,
                });
                const resolvedCwd = cwd;
                const resolvedNative = native;
                const resolvedSeed = seed;
                const resolvedLease = lease;
                const identity = await resolveOwnServerDeploymentIdentityForHost({
                    happierHomeDir: cliConfiguration.happyHomeDir,
                    serverId: host.serverId,
                    environmentId: environment.environment.id,
                });
                const admitContainerPgTool = async (
                    connection: ManagedPostgresConnectionForHost,
                    toolName: 'pg_dump' | 'pg_restore',
                    argv: readonly string[],
                    env: Readonly<Record<string, string>>,
                    secretValues: readonly string[],
                    opContext: NativeServiceCommandCaptureForHost['context'],
                    input: { stdin: Uint8Array } | { stdinPreamble: Uint8Array },
                ) => {
                    const image = await resolveManagedPostgresClientImage(connection, signal);
                    const name = `happier-postgres-${randomUUID()}`;
                    const { containerEnv, caMount } = buildManagedPostgresContainerEnv(env);
                    return admitServiceCommandContainerForHost({
                        cwd: resolvedCwd, name, context: opContext, signal, env: containerEnv, secretValues, ...input,
                        createArgs: buildManagedPostgresDockerClientArgs({
                            name, image, toolName, argv, envNames: Object.keys(containerEnv), caMount,
                        }),
                        assertCurrent: async () => { signal.throwIfAborted(); },
                    }, { exec: resolvedNative.exec, io: resolvedNative.nativeIo });
                };
                return await withNativeBackupRepositoryForHost({
                    cwd: resolvedCwd,
                    directory: resolvedCwd,
                    environmentInstanceId: identity.environmentInstanceId,
                    projectName: identity.projectName,
                    operation: { operationId, kind: operationKind, signal },
                    ...(nested ? { keys: [] } : {}),
                    runtime: { exec: resolvedNative.exec, nativeIo: resolvedNative.nativeIo, settleNative: resolvedNative.settleNative },
                    prepareDestination: async nativeSignal => {
                        const operands = await prepareOwnServerBackupRepositoryOperandsForHost({
                            registry: resolvedLease.registry,
                            configuration,
                            vaultHost: { credentials: host.credentials, serverHttpBaseUrl: host.serverHttpBaseUrl },
                            vaultOperation,
                            context,
                            signal: nativeSignal,
                            isCurrent: () => !nativeSignal.aborted,
                            preparation: {
                                environmentId: environment.environment.id,
                                machineId: host.machineId,
                                installationId: installation.installationId,
                                installationXWingSeed: resolvedSeed,
                                bindings: requireOpenedDeploymentEnvironmentForHost(environment).content.bindings,
                                grants: repositoryAdmission.grants, requiredGrantAnchor: repositoryAdmission.requiredGrantAnchor,
                                assertCurrent: async () => {
                                    nativeSignal.throwIfAborted();
                                    await repositoryAdmission.assertCurrent();
                                },
                            },
                        });
                        if (!repository) return operands;
                        return {
                            ...operands,
                            readAccess() {
                                const current = operands.readAccess();
                                return { ...current, repository: repository.repository, ...(repository.s3 ? { s3: repository.s3 } : {}) };
                            },
                        };
                    },
                }, async repo => effect({
                    access: repo.access,
                    signal: repo.signal,
                    executeRestic: req => repo.execute(req),
                    async executePgDumpToRestic({ connection, argv, env, secretValues, pgPassLine, resticRequest }) {
                        if (!repo.admitRestic || !repo.nativeContext) refuse('unsupported_action');
                        const producer = await admitContainerPgTool(connection, 'pg_dump', argv, env, secretValues, repo.nativeContext, { stdin: pgPassLine });
                        const consumer = await repo.admitRestic(resticRequest);
                        return executeAdmittedServiceCommand(admitServiceCommandStreamForHost({ producer, consumer }));
                    },
                    async executeResticToPgRestore({ connection, argv, env, secretValues, pgPassLine, resticRequest }) {
                        if (!repo.admitRestic || !repo.nativeContext) refuse('unsupported_action');
                        const { admitRestic, nativeContext } = repo;
                        return restoreManagedPostgresArchive(connection, async () => admitServiceCommandStreamForHost({
                            producer: await admitRestic(resticRequest),
                            consumer: await admitContainerPgTool(connection, 'pg_restore', argv, env, secretValues, nativeContext, { stdinPreamble: pgPassLine }),
                        }));
                    },
                }));
            } finally {
                seed?.fill(0);
                await settleDeploymentCleanup('managed_postgres_settle_native', () => native?.settleNative(), 'deployment.backup.cleanup');
                await settleDeploymentCleanup('managed_postgres_repository_admission', () => admission?.release?.(), 'deployment.backup.cleanup');
                await settleDeploymentCleanup('managed_postgres_registry_lease', () => lease?.release(), 'deployment.backup.cleanup');
                await settleDeploymentCleanup('managed_postgres_scratch_dir', cwd ? () => rm(cwd!, { recursive: true, force: true }) : undefined, 'deployment.backup.cleanup');
            }
        },
    };
}
