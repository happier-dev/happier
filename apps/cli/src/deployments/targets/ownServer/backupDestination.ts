import { randomUUID } from 'node:crypto';
import type { DeploymentBackupRestoreCaptureV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentPreMigrationBackupReviewV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { readDeploymentBackupManagedTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { PluginError, BackupDestinationOpenV1ProtocolSchema, type BackupDestinationOpenV1, type BackupDestinationOpenInputV1 } from '@happier-dev/plugin-sdk';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { ActionApprovalRequestCreatedResultSchema, createActionExecuteFailureError, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import { readPluginActionFailureAuthorPayload } from '@happier-dev/protocol/plugins/actions/invocation';
import { environmentSecretBindingIdentityV1, type DeploymentBackupConfigurationV1, type DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupRunInputV1, DeploymentRestoreDatabaseDestinationV1, DeploymentRestoreDestinationV1 } from '@happier-dev/deployments';
import { createDeploymentDumpBackupSourceV1, createDeploymentVolumeBackupSourceIdV1, readSQLiteRuntimeAvailabilityV1 } from '@happier-dev/deployments';
import { readStoragePathCapacity } from '@/storage/pathCapacity';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createDeploymentBackupEnvironmentForHost, prepareDeploymentBackupEnvironmentForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { StoragePathCapacityV1Schema, type StoragePathCapacityV1 } from '@happier-dev/protocol/storage/storageV1';
import { readExternalActionBindingAuthority } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { dispatchOriginalAccountAction, projectChildExternalActionRequesterInvocation } from '@/api/externalActionExecutionAuthorization';
import type { DeploymentBackupConfigurationNativeHost } from './backupConfigurationNative';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { readInstallationIdentityIfExistsSync, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { readRequesterAccountActionContext, readRequesterAccountActionTransportContext, resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readSavedSecretMaterializerForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { assertDeploymentSecretInvocationCurrent } from '@/deployments/secrets/readEnvironmentSecretLaunchAdmissionForHost';
import { prepareEnvironmentSecretBindings } from '@/deployments/secrets/environmentSecretBindingService';
import { isBackupVaultDestinationRefV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readBackupVaultAccessForHost } from '@/deployments/backups/vaultAccess';
import type { BackupVaultTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import { configuration as cliConfiguration } from '@/configuration';


export type OwnServerDatabaseUsernameForHost = Readonly<{ username: string; secretValues: readonly string[] }>;

/** Database connection operands use the service's admitted runtime grant and
 * masking custody. They never enter the captured restore wire model. */
export function createOwnServerDatabaseUsernameReaderForHost(input: Readonly<{
    data: NonNullable<DeploymentEnvironmentContentV1['template']>['data'];
    preparation: Pick<Parameters<typeof prepareEnvironmentSecretBindingsForLaunch>[0],
        'environmentId' | 'machineId' | 'installationId' | 'installationXWingSeed' | 'bindings' | 'grants' | 'assertCurrent' | 'resolveNonSecret'>;
}>): (service: string) => Promise<OwnServerDatabaseUsernameForHost | undefined> {
    return async service => {
        const logical = input.data?.find(data => data.service === service)?.logicalBackup;
        if (logical?.adapter !== 'postgres-v1' || !logical.username) return undefined;
        const binding = input.preparation.bindings.find(binding => binding.purpose === 'variable'
            && binding.phase === 'runtime' && binding.name === logical.username);
        if (!binding || binding.purpose !== 'variable') throw new PluginError({
            code: 'secret_missing', message: 'The configured database username binding is unavailable' });
        const { environmentId, machineId, installationId, installationXWingSeed, grants, assertCurrent, resolveNonSecret } = input.preparation;
        const prepared = await prepareEnvironmentSecretBindingsForLaunch({ environmentId, machineId, installationId,
            installationXWingSeed, grants, assertCurrent, resolveNonSecret, phase: 'runtime', bindings: [binding] });
        try { return { username: prepared.env[binding.name]!, secretValues: [...prepared.secretValues] }; }
        finally { prepared.dispose(); }
    };
}

export type DeploymentBackupDestinationRegistryForHost = Pick<ResolvedExecutablePluginRuntimeRegistry,
    'targetActionInvocations' | 'activateContributionsOnDemand'> & Readonly<{
        contributes: Pick<ResolvedExecutablePluginRuntimeRegistry['contributes'], 'backupDestinations'>;
    }>;

type VaultHost = Readonly<{ credentials: StoredCredentials; serverHttpBaseUrl: string }>;

function vaultRequester(input: Readonly<{ context: ActionExecutorContext; vaultHost: VaultHost }>) {
    const admitted = readRequesterAccountActionTransportContext(input.context.externalActionExecutionAuthorization);
    if (input.context.externalActionExecutionAuthorization && !admitted) return refuse('backup_required');
    const credentials = admitted?.credentials ?? input.vaultHost.credentials;
    const accountId = readAccountIdFromToken(credentials.token);
    if (!accountId || accountId !== input.context.runtimeAccountId) return refuse('backup_required');
    return { accountId, token: credentials.token, serverHttpBaseUrl: admitted?.serverHttpBaseUrl ?? input.vaultHost.serverHttpBaseUrl };
}

const refuse = (code: 'backup_required' | 'stale_input' | 'unsupported_action', phase?: string): never => {
    throw new PluginError({ code, message: 'The configured backup destination is unavailable',
        ...(phase ? { failureCause: readActionFailureCauseV1({ phase: phase, errorClass: 'Error', errorCode: code, httpStatus: null }) } : {}) });
};

/** Open the captured destination through its ordinary installed Action. No
 * storage-provider parsing or credential value crosses this host seam. */
export async function openDeploymentBackupDestinationForHost(input: Readonly<{
    registry: DeploymentBackupDestinationRegistryForHost;
    configuration: DeploymentBackupConfigurationV1;
    context: ActionExecutorContext;
    signal: AbortSignal;
    vaultHost?: VaultHost;
    vaultOperation?: 'read' | 'backup' | 'prune';
    materializeVaultPassword?: boolean;
    termsAcceptance?: BackupVaultTermsAcceptance;
}>): Promise<BackupDestinationOpenV1 & Readonly<{ backupVaultCredentials?: Readonly<{
    repositoryPassword: string; accessKeyId: string; secretAccessKey: string; readOnly?: true;
}> }>> {
    input.signal.throwIfAborted();
    const { configuration, registry } = input;
    const ref = configuration.destinationRef;
    const descriptor = registry.contributes.backupDestinations.find(entry =>
        entry.identity.pluginId === ref.pluginId && entry.identity.localId === ref.localId);
    if (!descriptor) return refuse('backup_required', 'deployment.backup.destination.descriptor');
    const requester = isBackupVaultDestinationRefV1(ref) && input.vaultHost
        ? vaultRequester({ context: input.context, vaultHost: input.vaultHost }) : undefined;
    const custody = requester ? createVaultRepositoryPasswordCustody({ homeDir: cliConfiguration.happyHomeDir,
        keyFile: cliConfiguration.deviceLocalSecretKeyFile }) : undefined;
    const openVault = requester ? (requestedBytes: number, operation?: 'prune') =>
        readBackupVaultAccessForHost({ ...requester, requestedBytes, operation,
            termsAcceptance: input.termsAcceptance, signal: input.signal }) : undefined;
    const vaultOperation = input.vaultOperation ?? 'read';
    const admittedPassword = requester && custody && openVault && vaultOperation === 'backup'
        ? await custody.readForRepository(requester.accountId, async () => (await openVault(0)).usageBytes > 0)
        : requester && custody && vaultOperation === 'prune' ? await custody.read(requester.accountId) : undefined;
    const vaultAccess = await openVault?.(vaultOperation === 'backup' ? 1 : 0, vaultOperation === 'prune' ? 'prune' : undefined);
    if (isBackupVaultDestinationRefV1(ref) && !vaultAccess) return refuse('backup_required');
    const action = descriptor.definition.actions.open;
    await registry.activateContributionsOnDemand([{ ...action, family: 'actions' }]);
    const result = await registry.targetActionInvocations.invoke({ ...action,
        input: { config: vaultAccess?.config ?? configuration.config, credentialRoles: configuration.credentialBindings.map(binding => binding.role),
            ownershipPrefix: configuration.ownership.prefix } satisfies BackupDestinationOpenInputV1,
        surface: 'plugin', requiredReadOnly: true, signal: input.signal, approvalContext: input.context,
        // The repository URL is a native restic operand; output paths redact it.
        hostConsumesExecutedValue: true,
    });
    if (result.status !== 'executed') {
        const reason = result.status === 'deferred' ? 'approval_required' : result.code;
        const authoredCause = result.status === 'failed' ? readPluginActionFailureAuthorPayload(result.data).failureCause : undefined;
        throw new PluginError({ code: 'backup_required',
            message: 'The configured backup destination Action did not open', details: { reason },
            failureCause: authoredCause ?? readActionFailureCauseV1({ phase: 'deployment.backup.destination.open', errorClass: 'Error', errorCode: reason, httpStatus: null }) });
    }
    const opened = BackupDestinationOpenV1ProtocolSchema.safeParse(result.value);
    if (!opened.success) return refuse('unsupported_action');
    if (opened.data.credentialBindings.length !== configuration.credentialBindings.length
        || opened.data.credentialBindings.some(binding =>
            !configuration.credentialBindings.some(configured =>
                environmentSecretBindingIdentityV1(configured) === environmentSecretBindingIdentityV1(binding)))) return refuse('backup_required');
    const backupVaultCredentials = requester && custody && vaultAccess && input.materializeVaultPassword !== false ? {
        repositoryPassword: admittedPassword ?? await custody.read(requester.accountId),
        accessKeyId: vaultAccess.accessKeyId, secretAccessKey: vaultAccess.secretAccessKey,
        ...(vaultOperation === 'read' ? { readOnly: true as const } : {}),
    } : undefined;
    return { ...opened.data, ...(backupVaultCredentials ? { backupVaultCredentials } : {}) };
}

export type OwnServerPreMigrationBackupOperandsForHost = OwnServerBackupRunOperandsForHost & Readonly<{
    destination: Pick<DeploymentRestoreDatabaseDestinationV1, 'environmentId' | 'service' | 'adapter' | 'database'>;
}>;

type OwnServerBackupOperandsForHost = OwnServerBackupRepositoryOperandsForHost | OwnServerBackupRunOperandsForHost
    | OwnServerPreMigrationBackupOperandsForHost;
/** Operands that also borrow database custody, which their holder disposes. */
export function hasOwnServerBackupDataOperands(operands: OwnServerBackupOperandsForHost):
    operands is OwnServerBackupRunOperandsForHost | OwnServerPreMigrationBackupOperandsForHost {
    return 'data' in operands;
}
/** The safety copy a restore takes: exactly the data that is replaced, whatever the backup setup saves otherwise.
 * So a setup changed since the backup, or another service's trouble, can't redirect or stop it. */
export function selectRestoreSafetyBackupForHost(configuration: DeploymentBackupConfigurationV1,
    destination: Exclude<DeploymentRestoreDestinationV1, { adapter: 'managed-postgres-v1' }>):
    Required<Pick<DeploymentBackupRunInputV1, 'environmentId' | 'configuration' | 'data' | 'restoreTargets'>> {
    const { environmentId, service } = destination;
    const saves = (source: DeploymentBackupConfigurationV1['sources'][number], volume?: string) => source.service === service
        && (volume === undefined ? source.kind === 'dump' : source.kind === 'volume' && source.volume === volume);
    if (destination.adapter === 'volume-v1') {
        const { adapter, volume } = destination;
        return { environmentId, configuration: { ...configuration, sources: [configuration.sources.find(source => saves(source, volume))
            ?? { kind: 'volume', sourceId: createDeploymentVolumeBackupSourceIdV1(service, volume), service, volume, consistency: 'stopDuringCopy' }] },
            data: [], restoreTargets: [{ service, adapter, volume }] };
    }
    const target = destination.adapter === 'sqlite-v1' ? { service, adapter: destination.adapter, path: destination.path }
        : { service, adapter: destination.adapter, database: destination.database };
    return { environmentId, configuration: { ...configuration, sources: [configuration.sources.find(source => saves(source))
        ?? createDeploymentDumpBackupSourceV1(service)] },
        data: [{ service, engine: destination.adapter === 'sqlite-v1' ? 'sqlite' : destination.adapter === 'mongo-v1' ? 'mongo'
            : destination.adapter === 'mysql-v1' ? destination.family : 'postgres',
            logicalBackup: 'path' in target ? { adapter: target.adapter, path: target.path } : { adapter: target.adapter } }],
        restoreTargets: [target] };
}

type BackupDestinationPreparation = Readonly<{
    registry: DeploymentBackupDestinationRegistryForHost;
    configuration: DeploymentEnvironmentContentV1['backup'];
    preparation: Omit<Parameters<typeof prepareDeploymentBackupEnvironmentForHost>[0]['preparation'], 'backupDestinationUses'>;
    context: ActionExecutorContext;
    signal: AbortSignal;
    isCurrent(): boolean;
    vaultHost?: VaultHost;
    vaultOperation?: 'read' | 'backup' | 'prune';
    termsAcceptance?: BackupVaultTermsAcceptance;
}>;

async function captureBackupDestination(input: BackupDestinationPreparation) {
    const configuration = input.configuration;
    if (!configuration || 'notNeeded' in configuration) return refuse('backup_required');
    if (configuration.ownership.environmentId !== input.preparation.environmentId) return refuse('stale_input');
    const managedTargetLinkId = readDeploymentBackupManagedTargetLinkIdV1(configuration.sources);
    const opened = await openDeploymentBackupDestinationForHost({ ...input, configuration,
        vaultOperation: input.vaultOperation ?? 'backup' });
    const backupVaultCredentials = opened.backupVaultCredentials;
    const uses = opened.credentialBindings.map(identity => {
        const row = input.preparation.bindings.find(binding => binding.purpose === 'backupDestination'
            && binding.managedTargetLinkId === managedTargetLinkId
            && environmentSecretBindingIdentityV1(binding) === environmentSecretBindingIdentityV1(identity));
        if (!row || row.purpose !== 'backupDestination') throw new PluginError({
            code: 'secret_missing', message: 'The configured destination binding is unavailable' });
        return row;
    });
    return { configuration, opened, backupVaultCredentials, preparation: { ...input.preparation, backupDestinationUses: uses } };
}

export type OwnServerBackupRepositoryOperandsForHost = ReturnType<typeof createDeploymentBackupEnvironmentForHost> & Readonly<{
    configuration: DeploymentBackupConfigurationV1;
}>;

/** Inventory, verify and retention need destination custody only, never a database binding. */
export async function prepareOwnServerBackupRepositoryOperandsForHost(input: BackupDestinationPreparation): Promise<OwnServerBackupRepositoryOperandsForHost> {
    const { configuration, opened, preparation, backupVaultCredentials } = await captureBackupDestination(input);
    return { ...createDeploymentBackupEnvironmentForHost({ ...opened, preparation,
        backupVaultCredentials, signal: input.signal, isCurrent: input.isCurrent }), configuration };
}

/** Invocation-only author custody for an unsaved destination. The binding owner
 * selects and seals its exact uses; these controller seals are never persisted. */
export function createPrepareDeploymentBackupConfigurationDestinationForHost(host: Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    serverHttpBaseUrl: string;
    machineId: string;
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    authorCustody?: ReturnType<typeof resolveRequesterSavedSecretActionCustody>;
    /** The configure coordinator retains the same descriptor lease through save. */
    registry?: DeploymentBackupDestinationRegistryForHost;
    acquirePluginRuntimeRegistryLease?(): Promise<Readonly<{
        registry: DeploymentBackupDestinationRegistryForHost;
        release(): Promise<void> | void;
    }>>;
}>): DeploymentBackupConfigurationNativeHost['prepareDestination'] {
    return async input => {
        input.signal.throwIfAborted();
        const { operation, credentials } = host.authorCustody ?? resolveRequesterSavedSecretActionCustody({
            authorization: input.context.externalActionExecutionAuthorization,
            credentials: host.credentials, operationContext: host.savedSecretOperationContext,
        });
        if (input.environment.environment.controllerMachineId !== host.machineId) throw new PluginError({
            code: 'target_mismatch', message: 'Backup configuration belongs to its Environment controller' });
        await assertDeploymentSecretInvocationCurrent(input.context, input.signal);
        const identity = readInstallationIdentityIfExistsSync();
        if (!identity) throw new PluginError({ code: 'secret_missing', message: 'The controller installation is unavailable' });
        const privateSeed = await readOrCreateInstallationXWingSeed(identity);
        // The controller seals its own backup credentials to its `machine-secret-grant` recipient.
        const recipient = await createXWingDraft11Recipient(privateSeed);
        recipient.secretKey.fill(0);
        const controller = new AbortController();
        const signal = controller.signal;
        const onAbort = () => controller.abort(input.signal.reason);
        input.signal.addEventListener('abort', onAbort, { once: true });
        if (input.signal.aborted) onAbort();
        let lease: Awaited<ReturnType<NonNullable<typeof host.acquirePluginRuntimeRegistryLease>>> | undefined;
        let releasing: Promise<void> | undefined;
        const release = () => releasing ??= (async () => {
            controller.abort();
            input.signal.removeEventListener('abort', onAbort);
            privateSeed.fill(0);
            await lease?.release();
        })();
        const assertCurrent = async () => { signal.throwIfAborted(); };
        try {
            const registry = host.registry ?? (lease = await host.acquirePluginRuntimeRegistryLease?.())?.registry;
            if (!registry) return refuse('backup_required');
            const captured = await captureBackupDestination({ registry, configuration: input.configuration,
                vaultHost: { credentials: host.credentials, serverHttpBaseUrl: host.serverHttpBaseUrl },
                termsAcceptance: input.termsAcceptance,
                context: input.context, signal, isCurrent: () => !signal.aborted,
                preparation: { environmentId: input.environment.environment.id, machineId: host.machineId,
                    installationId: identity.installationId, installationXWingSeed: privateSeed,
                    bindings: input.environment.content.bindings, grants: [], assertCurrent } });
            // Configure executes on the controller; local repository capacity
            // belongs to the linked runtime Machine's Storage owner.
            const authorization = input.context.externalActionExecutionAuthorization;
            let capacity: StoragePathCapacityV1 | undefined;
            if (captured.opened.local) {
                const { selectDeploymentRuntimeTargetLinkV1, selectDeploymentSingleDataMachineV1 } = await import('@happier-dev/deployments');
                const runtimeMachine = selectDeploymentSingleDataMachineV1(selectDeploymentRuntimeTargetLinkV1({
                    environment: input.environment.environment,
                    targetLinks: input.environment.targetLinks.map(targetLink => ({ targetLink })),
                }));
                if (!runtimeMachine) {
                    capacity = { status: 'unknown', path: captured.opened.local.path,
                        reason: input.environment.environment.runtimeTargetLinkId ? 'runtime_capacity_unavailable' : 'runtime_machine_not_linked' };
                } else if (runtimeMachine.machineId === host.machineId) {
                    capacity = runtimeMachine.installationId === identity.installationId
                        ? await readStoragePathCapacity(captured.opened.local.path, { readVolumes: () => [], allowMissingPath: true })
                        : { status: 'unknown', path: captured.opened.local.path, reason: 'runtime_capacity_unavailable' };
                } else {
                    const requester = authorization ? readRequesterAccountActionTransportContext(authorization) : null;
                    if (authorization && !requester) {
                        capacity = { status: 'unknown', path: captured.opened.local.path, reason: 'runtime_capacity_unavailable' };
                    } else {
                        const fullRequester = authorization ? readRequesterAccountActionContext(authorization) : null;
                        const authority = authorization
                            ? readExternalActionBindingAuthority(authorization.binding, input.context.authority)
                            : (input.context.authority ?? 'account_automation');
                        const baseInvocation = authorization
                            ? projectChildExternalActionRequesterInvocation({
                                retainedInvocation: fullRequester?.invocation,
                                fallbackContext: input.context,
                                authority,
                            })
                            : undefined;
                        const invocation = {
                            ...(baseInvocation ?? { caller: { kind: 'host' as const }, surface: 'cli' as const, authority }),
                            refuseOnApprovalRequired: true as const,
                        };
                        const targetServerId = authorization?.binding.serverIdentityId ?? host.serverId;
                        try {
                            const dispatched = await dispatchOriginalAccountAction({
                                actionId: 'machines.storage.path.capacity.get',
                                input: {
                                    serverId: targetServerId,
                                    machineId: runtimeMachine.machineId,
                                    path: captured.opened.local.path,
                                },
                                target: { kind: 'machine', machineId: runtimeMachine.machineId },
                                requestId: randomUUID(),
                                credentials: requester?.credentials ?? credentials,
                                serverHttpBaseUrl: requester?.serverHttpBaseUrl ?? host.serverHttpBaseUrl,
                                serverIdentityId: targetServerId,
                                authority,
                                invocation,
                                ...(requester?.isCurrent ? { isCurrent: requester.isCurrent } : {}),
                                signal,
                            });
                            signal.throwIfAborted();
                            if (dispatched.ok) {
                                if (ActionApprovalRequestCreatedResultSchema.safeParse(dispatched.result).success) {
                                    capacity = { status: 'unknown', path: captured.opened.local.path, reason: 'approval_required' };
                                } else {
                                    const parsed = StoragePathCapacityV1Schema.safeParse(dispatched.result);
                                    capacity = parsed.success
                                        ? parsed.data
                                        : { status: 'unknown', path: captured.opened.local.path, reason: 'runtime_capacity_unavailable' };
                                }
                            } else {
                                capacity = { status: 'unknown', path: captured.opened.local.path,
                                    reason: dispatched.errorCode || 'runtime_capacity_unavailable' };
                            }
                        } catch (error) {
                            if (signal.aborted) throw error;
                            capacity = { status: 'unknown', path: captured.opened.local.path, reason: 'runtime_capacity_unavailable' };
                        }
                    }
                }
            }
            const accountId = authorization?.binding.accountId ?? readAccountIdFromToken(credentials.token);
            const issuer = { homeId: authorization?.binding.serverIdentityId ?? host.serverId, accountId };
            const installation = { machineId: host.machineId, installationId: identity.installationId,
                publicKey: decodeBase64(identity.publicKey, 'base64url'), xWingPublicKey: recipient.publicKey };
            const managedTargetLinkId = readDeploymentBackupManagedTargetLinkIdV1(input.configuration.sources);
            const prepared = captured.backupVaultCredentials ? { grants: [] } : await prepareEnvironmentSecretBindings({ issuer, environmentId: input.environment.environment.id,
                ...(input.environment.content?.secretAnchor ? { secretAnchor: input.environment.content.secretAnchor } : {}),
                bindings: captured.preparation.backupDestinationUses, previousBindings: [], existingGrants: [],
                runtimeInstallations: [installation],
                ...(managedTargetLinkId ? { managedBackupInstallations: new Map([[managedTargetLinkId, installation]]) } : {}),
                assertCurrent,
                materializer: async () => {
                    if (!operation) throw new PluginError({ code: 'client_required', message: 'Backup credential author custody is unavailable' });
                    const snapshot = operation.readSnapshot();
                    if (!snapshot?.scopeKey) throw new PluginError({ code: 'client_required', message: 'Backup credential author custody is unavailable' });
                    return (await readSavedSecretMaterializerForOperation({ expectedScopeKey: snapshot.scopeKey,
                        operationContext: operation, signal, references: captured.preparation.backupDestinationUses.flatMap(binding =>
                            binding.source.kind === 'secret' ? [{ ref: binding.source.ref, revision: binding.source.resourceRevision }] : []) })).materializer;
                } });
            return { ...createDeploymentBackupEnvironmentForHost({ ...captured.opened, signal,
                backupVaultCredentials: captured.backupVaultCredentials,
                isCurrent: () => !signal.aborted, preparation: { ...captured.preparation, grants: prepared.grants } }), release,
                ...(capacity ? { capacity } : {}) };
        } catch (error) {
            await settleDeploymentCleanup('backup_destination_release', release, 'deployment.backup.cleanup');
            throw error;
        }
    };
}

export type OwnServerBackupRunOperandsForHost = Awaited<ReturnType<typeof prepareDeploymentBackupEnvironmentForHost>> & Readonly<{
    configuration: DeploymentBackupConfigurationV1;
    data: NonNullable<DeploymentBackupRunInputV1['data']>;
    destinations: readonly (DeploymentBackupRestoreCaptureV1['target'] & Readonly<{ environmentId: string }>)[];
}>;

/** Resolve each configured logical source from the captured template once. P42
 * resolves the selected variable bindings together under the same custody. */
export async function prepareOwnServerBackupRunOperandsForHost(input: BackupDestinationPreparation & Readonly<{
    data: NonNullable<DeploymentEnvironmentContentV1['template']>['data'];
}>): Promise<OwnServerBackupRepositoryOperandsForHost | OwnServerBackupRunOperandsForHost> {
    const configuration = input.configuration;
    if (!configuration || 'notNeeded' in configuration) return refuse('backup_required');
    const dumps = configuration.sources.filter(source => source.kind === 'dump');
    if (!dumps.length) return prepareOwnServerBackupRepositoryOperandsForHost(input);
    const selected = dumps.map(source => {
        const data = input.data?.find(row => row.service === source.service);
        if (!data?.logicalBackup || data.logicalBackup.adapter !== 'postgres-v1' && data.logicalBackup.adapter !== 'sqlite-v1'
            && data.logicalBackup.adapter !== 'mysql-v1' && data.logicalBackup.adapter !== 'mongo-v1')
            return refuse('unsupported_action');
        if (data.logicalBackup.adapter === 'sqlite-v1') {
            if (!data.logicalBackup.path) return refuse('unsupported_action');
            const availability = readSQLiteRuntimeAvailabilityV1();
            if (!availability.ok) throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: availability.code, error: availability.message }), { cause: {
                ok: false, errorCode: availability.code, error: availability.message, effectAttempted: false,
                details: { reason: availability.reason, remedy: availability.remedy },
            } });
            return { data, path: data.logicalBackup.path };
        }
        const databaseKey = data.logicalBackup.database;
        const binding = input.preparation.bindings.find(binding => binding.purpose === 'variable'
            && binding.phase === 'runtime' && binding.name === databaseKey);
        // A database that isn't deployed has no value yet. The run names it as not running and still saves the others.
        return { data, binding: binding?.purpose === 'variable' ? binding : undefined };
    });
    const { opened, preparation, backupVaultCredentials } = await captureBackupDestination(input);
    const databaseBindings = [...new Map(selected.flatMap(row => row.binding ? [[row.binding.name, row.binding] as const] : [])).values()];
    const prepared = await prepareDeploymentBackupEnvironmentForHost({ ...opened, databaseBindings, backupVaultCredentials,
        signal: input.signal, isCurrent: input.isCurrent, preparation });
    return { ...prepared, configuration, data: selected.map(row => row.data), destinations: selected.flatMap(row => !row.path && !row.binding ? [] : [{
        environmentId: input.preparation.environmentId, service: row.data.service,
        ...(row.path ? { adapter: 'sqlite-v1' as const, path: row.path }
            : { adapter: row.data.logicalBackup!.adapter === 'mysql-v1' ? 'mysql-v1' as const
                : row.data.logicalBackup!.adapter === 'mongo-v1' ? 'mongo-v1' as const : 'postgres-v1' as const,
                database: prepared.databases.get(row.binding!.name)! }),
    }]) };
}

/** The one database a failed migration can be undone in: the first PostgreSQL one the backup setup names. */
function selectPreMigrationBackupSource(configuration: DeploymentBackupConfigurationV1,
    data: NonNullable<DeploymentEnvironmentContentV1['template']>['data']) {
    return configuration.sources.find(source => source.kind === 'dump'
        && data?.find(row => row.service === source.service)?.logicalBackup?.adapter === 'postgres-v1');
}

/** Canonical P45 pre-migration backup owner & support check using non-secret Environment metadata only.
 * Never opens the destination, reads vault credentials, or widens protected binding access. */
export function resolveOwnServerPreMigrationBackupReview(input: Readonly<{
    environmentId: string;
    configuration: DeploymentEnvironmentContentV1['backup'];
    data?: NonNullable<DeploymentEnvironmentContentV1['template']>['data'];
    bindings: readonly DeploymentEnvironmentContentV1['bindings'][number][];
    backupBeforeMigration: boolean;
    hasServingDeployment: boolean;
}>): DeploymentPreMigrationBackupReviewV1 {
    const configuration = input.configuration;
    const owner = (() => {
        if (!configuration) return { ok: false as const, reason: 'no_backup_configuration' as const };
        if ('notNeeded' in configuration) return { ok: false as const, reason: 'backup_not_needed' as const };
        if (configuration.ownership.environmentId !== input.environmentId) return { ok: false as const, reason: 'unsupported_data_owner' as const };
        const source = selectPreMigrationBackupSource(configuration, input.data);
        if (!source) return { ok: false as const, reason: 'unsupported_data_owner' as const };
        const data = input.data?.find(row => row.service === source.service);
        if (data?.logicalBackup?.adapter !== 'postgres-v1'
            || configuration.sources.filter(entry => entry.kind === 'dump' && entry.service === source.service).length !== 1) {
            return { ok: false as const, reason: 'unsupported_data_owner' as const };
        }
        const databaseKey = data.logicalBackup.database;
        const hasDatabaseBinding = databaseKey !== undefined && input.bindings.some(binding =>
            binding.purpose === 'variable' && binding.phase === 'runtime' && binding.name === databaseKey);
        const hasDestinationBindings = configuration.credentialBindings.every(identity =>
            input.bindings.some(binding => binding.purpose === 'backupDestination'
                && environmentSecretBindingIdentityV1(binding) === environmentSecretBindingIdentityV1(identity)));
        if (!hasDatabaseBinding || !hasDestinationBindings) return { ok: false as const, reason: 'missing_binding' as const };
        return { ok: true as const, service: source.service, adapter: 'postgres-v1' as const };
    })();
    if (!input.backupBeforeMigration) {
        return { status: 'disabled', ...(owner.ok ? { service: owner.service } : {}) };
    }
    if (!owner.ok) return { status: 'unavailable', reason: owner.reason };
    if (!input.hasServingDeployment) return { status: 'unavailable', reason: 'no_serving_deployment' };
    return { status: 'available', service: owner.service, adapter: owner.adapter };
}

/** P41's current PostgreSQL migration receipt consumes the same selected-source
 * resolution; it does not open or resolve a second destination. */
export async function prepareOwnServerPreMigrationBackupOperandsForHost(input: BackupDestinationPreparation & Readonly<{
    data: NonNullable<DeploymentEnvironmentContentV1['template']>['data'];
}>): Promise<OwnServerPreMigrationBackupOperandsForHost> {
    const prepared = await prepareOwnServerBackupRunOperandsForHost(input);
    try {
        if (!('destinations' in prepared)) return refuse('unsupported_action');
        const source = selectPreMigrationBackupSource(prepared.configuration, input.data);
        if (!source) return refuse('unsupported_action');
        const destination = prepared.destinations.find(target => target.service === source.service);
        if (!destination) throw new PluginError({ code: 'secret_missing', message: 'The configured database binding is unavailable' });
        if (destination.adapter !== 'postgres-v1') return refuse('unsupported_action');
        return { ...prepared, destination };
    } catch (error) {
        if ('dispose' in prepared) {
            await settleDeploymentCleanup('pre_migration_backup_operands', () => prepared.dispose(), 'deployment.backup.cleanup');
        }
        throw error;
    }
}

/** The public database field remains literal. SQLite's declared service path is
 * the native operand; neither callers nor source ids choose another file. */
export function resolveOwnServerDatabaseRestoreTargetForHost(data: NonNullable<DeploymentEnvironmentContentV1['template']>['data'],
    selected: Readonly<{ service: string; database: string }>): Extract<DeploymentBackupRestoreCaptureV1['target'], { adapter: 'postgres-v1' | 'sqlite-v1' | 'mongo-v1' }> {
    const logical = data?.find(row => row.service === selected.service)?.logicalBackup;
    if (logical?.adapter === 'sqlite-v1') {
        if (!logical.path || selected.database !== logical.path) return refuse('stale_input');
        return { adapter: 'sqlite-v1', service: selected.service, path: logical.path };
    }
    if (logical?.adapter === 'mongo-v1') {
        return { adapter: 'mongo-v1', service: selected.service, database: selected.database };
    }
    if (logical?.adapter !== 'postgres-v1') return refuse('unsupported_action');
    return { adapter: 'postgres-v1', service: selected.service, database: selected.database };
}
