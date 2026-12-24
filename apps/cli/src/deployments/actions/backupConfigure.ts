import type { ActionExecutorContext, EnvironmentSecretBindingV1, EnvironmentSecretBindingInputV1 } from '@happier-dev/protocol';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { deriveActionInputHints } from '@happier-dev/protocol/actions/schemaInputHints';
import { normalizeInputHintsText } from '@happier-dev/protocol/inputs/inputFields';
import { seedInputByFieldHints } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { hasPresentUserActionConsentV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { environmentSecretBindingIdentityV1, isSettledEnvironmentSecretBindingV1, type DeploymentBackupConfigurationV1, type DeploymentEnvironmentBackupV1 } from '@happier-dev/deployments/contracts/v1';
import { prepareDeploymentBackupConfigurationV1, prepareDeploymentBackupNotNeededV1 } from '@happier-dev/deployments';
import { resolveSshKnownHostTrust } from '@happier-dev/cli-common/systemTasks';
import type { DeploymentBackupConfigurationNativeInputForHost, DeploymentBackupConfigurationNativeResultForHost } from '../targets/ownServer/backupConfigurationNative';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import type { DeploymentBackupConfigureInputV1, DeploymentBackupConfigureResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';
import { readDeploymentBackupManagedTargetLinkIdV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import type { ResolvedDeploymentCreationDefaultsV1, DeploymentCreationDefaultsV1 } from '@happier-dev/protocol/projects/deploymentCreationDefaultsV1';
import type { readDeploymentEnvironmentForHost } from '../readEnvironmentForHost';
import type { BackupAnotherMachinePreparation } from '../backups/anotherMachineForHost';
import type { DeploymentBackupAnotherMachineSetupV1 } from '@happier-dev/protocol/deployments/deploymentBackupAnotherMachineV1';
import { projectDeploymentException, projectDeploymentFailure } from '../deploymentFailure';
import { settleDeploymentCleanup } from '../settleDeploymentCleanup';

export type DeploymentBackupConfigurationEnvironmentForHost = Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>;

type Registry = Pick<ResolvedExecutablePluginRuntimeRegistry, 'readPluginOccurrenceId'> & Readonly<{
    contributes: Pick<ResolvedExecutablePluginRuntimeRegistry['contributes'], 'backupDestinations'>;
}>;
export type DeploymentBackupConfigureHost<TRegistry extends Registry = Registry> = Readonly<{
    serverId: string;
    readEnvironment(request: Readonly<{ environmentId: string; context: ActionExecutorContext }>): Promise<DeploymentBackupConfigurationEnvironmentForHost>;
    readManagedBackupLink?(environment: DeploymentBackupConfigurationEnvironmentForHost, targetLinkId: string,
        context: ActionExecutorContext): Promise<boolean>;
    acquirePluginRuntimeRegistryLease(): Promise<Readonly<{ registry: TRegistry; release(): Promise<void> }>>;
    executeNative(request: DeploymentBackupConfigurationNativeInputForHost, registry: TRegistry): Promise<DeploymentBackupConfigurationNativeResultForHost>;
    resolveCreationDefaults(environment: DeploymentBackupConfigurationEnvironmentForHost, explicit: DeploymentCreationDefaultsV1,
        context: ActionExecutorContext): Promise<ResolvedDeploymentCreationDefaultsV1>;
    readActiveBackupAutomationIds(environment: DeploymentBackupConfigurationEnvironmentForHost, context: ActionExecutorContext): Promise<readonly string[]>;
    saveBackup(request: Readonly<{ environment: DeploymentBackupConfigurationEnvironmentForHost; backup: DeploymentEnvironmentBackupV1;
        context: ActionExecutorContext }>): Promise<Readonly<{ ok: true; environmentId: string; revision: number }> | ActionExecuteFailure>;
    prepareAnotherMachine?(setup: DeploymentBackupAnotherMachineSetupV1, context: ActionExecutorContext,
        environment: DeploymentBackupConfigurationEnvironmentForHost): Promise<BackupAnotherMachinePreparation>;
    saveBackupBindings?(request: Readonly<{ environmentId: string; expectedRevision: number;
        bindings: NonNullable<Extract<DeploymentBackupConfigureInputV1, { intent: 'save' }>['backupBindings']>;
        context: ActionExecutorContext }>): Promise<Readonly<{ ok: true; revision: number }> | ActionExecuteFailure>;
}>;

function withBackupBindings<TBinding extends EnvironmentSecretBindingInputV1>(environment: DeploymentBackupConfigurationEnvironmentForHost, bindings: readonly TBinding[]) {
    const candidate = new Map<string, EnvironmentSecretBindingV1 | TBinding>(environment.content.bindings.map(binding => [environmentSecretBindingIdentityV1(binding), binding]));
    for (const binding of bindings) candidate.set(environmentSecretBindingIdentityV1(binding), binding);
    return { ...environment, content: { ...environment.content, bindings: [...candidate.values()] } };
}

function makesTheSameCopies(saved: DeploymentBackupConfigurationV1,
    next: Pick<DeploymentBackupConfigurationV1, 'destinationRef' | 'config' | 'sources' | 'ownership'>): boolean {
    const copies = ({ destinationRef, config, sources, ownership }: typeof next) => ({ destinationRef, config, sources, ownership });
    return sameStrictJsonValue(copies(saved), copies(next));
}

type Destination = Pick<DeploymentBackupConfigurationV1, 'destinationRef' | 'config'>;

function isSameDestination(definition: Registry['contributes']['backupDestinations'][number]['definition'],
    saved: Destination, next: Destination): boolean {
    const inputHints = deriveActionInputHints(definition.configSchema, definition.fieldHints
        && normalizeInputHintsText(definition.fieldHints, text => typeof text === 'string' ? text : text.fallback));
    const place = ({ destinationRef, config }: Destination) => ({ destinationRef, config: seedInputByFieldHints({ inputHints }, config) });
    return sameStrictJsonValue(place(saved), place(next));
}

/** Configuration owns the only backup-leaf mutation and settles native proof before publishing it. */
export function createDeploymentBackupConfigureActionForHost<TRegistry extends Registry>(host: DeploymentBackupConfigureHost<TRegistry>) {
    return async (input: DeploymentBackupConfigureInputV1, context: ActionExecutorContext): Promise<DeploymentBackupConfigureResultV1 | ActionExecuteFailure> => {
        let settledSetup: Pick<Extract<DeploymentBackupConfigureResultV1, { kind: 'tested' }>, 'destinationSetup' | 'setupOperation'> | undefined;
        let nativeEffectAttempted = false;
        const retainSetupFailure = (result: ActionExecuteFailure): ActionExecuteFailure => {
            if (!settledSetup && !nativeEffectAttempted) return result;
            return { ...result, effectAttempted: true, ...(settledSetup ? { details: {
                ...(result.details && typeof result.details === 'object' && !Array.isArray(result.details) ? result.details : {}),
                ...settledSetup } } : {}) };
        };
        const failure = (code: string) => retainSetupFailure(projectDeploymentFailure(code));
        try {
            if (input.serverId !== host.serverId) return failure('server_scope_mismatch');
            if ('termsAcceptance' in input && input.termsAcceptance && !('previewProof' in input.termsAcceptance)
                && !hasPresentUserActionConsentV1(DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, input, context)) {
                return failure('present_user_required');
            }
            const environment = await host.readEnvironment({ environmentId: input.environmentId, context });
            if (environment.environment.id !== input.environmentId || environment.environment.revision !== input.expectedRevision) {
                return failure('deployment_conflict');
            }
            const current = environment.content.backup;
            if (input.intent === 'markNotNeeded') {
                const prepared = prepareDeploymentBackupNotNeededV1({ currentBackup: environment.content.backup,
                    activeAutomationIds: await host.readActiveBackupAutomationIds(environment, context) });
                if (!prepared.ok) return failure(prepared.code);
                const saved = await host.saveBackup({ environment, backup: prepared.backup, context });
                return saved.ok ? { kind: 'notNeeded', environmentId: saved.environmentId, revision: saved.revision } : saved;
            }
            if (input.intent === 'rekeyAndSave') {
                if (!current || 'notNeeded' in current) return failure('backup_required');
                if (!host.saveBackupBindings) return failure('source_unavailable');
                const managedTargetLinkId = readDeploymentBackupManagedTargetLinkIdV1(current.sources);
                if (managedTargetLinkId && !await host.readManagedBackupLink?.(environment, managedTargetLinkId, context))
                    return failure('invalid_backup_sources');
                const bindings = [{ purpose: 'backupDestination' as const, configKey: 'destination' as const,
                    role: 'repositoryPassword' as const, ...(managedTargetLinkId ? { managedTargetLinkId } : {}),
                    source: { kind: 'secret' as const, ...input.replacement } }];
                const lease = await host.acquirePluginRuntimeRegistryLease();
                try {
                    nativeEffectAttempted = true;
                    const native = await host.executeNative({ environment: withBackupBindings(environment, bindings),
                        previousEnvironment: environment, configuration: current, intent: input.intent, context }, lease.registry);
                    if (native.test.kind !== 'reachable') return { kind: 'tested', test: native.test };
                    const saved = await host.saveBackupBindings({ environmentId: input.environmentId,
                        expectedRevision: input.expectedRevision, bindings, context });
                    if (!saved.ok) return { ...saved, effectAttempted: true, details: {
                        ...(saved.details && typeof saved.details === 'object' && !Array.isArray(saved.details) ? saved.details : {}),
                        environmentId: input.environmentId, revision: input.expectedRevision, backupBindings: bindings } };
                    return { kind: 'configured', environmentId: input.environmentId, revision: saved.revision, configuration: current };
                } finally { await settleDeploymentCleanup('plugin_runtime_registry_lease', () => lease.release(), 'deployment.backup_configure.cleanup'); }
            }
            let configuration = input.configuration;
            const managedTargetLinkId = readDeploymentBackupManagedTargetLinkIdV1(configuration.sources);
            if (configuration.sources.some(source => source.kind === 'dump' && source.managedTargetLinkId !== undefined)
                && (!managedTargetLinkId || input.destinationSetup
                    || !await host.readManagedBackupLink?.(environment, managedTargetLinkId, context)))
                return failure('invalid_backup_sources');
            let bindings = input.backupBindings ?? [];
            if (input.destinationSetup) {
                if (!host.prepareAnotherMachine) return failure('source_unavailable');
                const setup = await host.prepareAnotherMachine(input.destinationSetup, context, environment);
                const destinationSetup = { ...input.destinationSetup,
                    ...(setup.senderIdentity ? { senderIdentity: setup.senderIdentity } : {}) };
                if (setup.status === 'partial') return { kind: 'setupIncomplete', destinationSetup,
                    errorCode: setup.errorCode, ...(setup.setupOperation ? { setupOperation: setup.setupOperation } : {}) };
                settledSetup = { destinationSetup, setupOperation: setup.setupOperation };
                const existingPin = configuration.config.hostKey;
                if (typeof existingPin === 'string' && resolveSshKnownHostTrust({ scannedHostKeyLine: setup.config.hostKey,
                    trustedHostKey: existingPin }).status !== 'trusted') return { kind: 'setupIncomplete', destinationSetup,
                    errorCode: 'trusted_host_key_mismatch', setupOperation: setup.setupOperation };
                configuration = { ...configuration, config: { ...configuration.config, ...setup.config } };
                bindings = [...bindings.filter(binding => binding.role !== 'sshPrivateKey'
                    && !(binding.role === 'repositoryPassword' && setup.senderIdentity.repositoryPassword)),
                    { purpose: 'backupDestination', configKey: 'destination', role: 'sshPrivateKey', source: setup.senderIdentity.sshPrivateKey },
                    ...(setup.senderIdentity.repositoryPassword ? [{ purpose: 'backupDestination' as const,
                        configKey: 'destination' as const, role: 'repositoryPassword' as const, source: setup.senderIdentity.repositoryPassword }] : [])];
            }
            const creationDefaults = !current || 'notNeeded' in current ? await host.resolveCreationDefaults(environment, {
                ...input.explicit, backupDestination: configuration.destinationRef,
                ...(configuration.retention ? { backupRetention: configuration.retention } : {}),
            }, context) : undefined;
            const review = creationDefaults ? { creationDefaults } : undefined;
            const selectedRetention = configuration.retention ?? (current && !('notNeeded' in current) ? current.retention
                : creationDefaults?.values.backupRetention);
            if (!managedTargetLinkId && bindings.some(binding => binding.managedTargetLinkId !== undefined)) {
                return failure('invalid_backup_sources');
            }
            const candidateEnvironment = withBackupBindings(environment, bindings);
            const lease = await host.acquirePluginRuntimeRegistryLease();
            try {
                const descriptor = lease.registry.contributes.backupDestinations.find(entry =>
                    entry.identity.pluginId === configuration.destinationRef.pluginId && entry.identity.localId === configuration.destinationRef.localId);
                if (!descriptor) return failure('destination_changed');
                const occurrenceId = lease.registry.readPluginOccurrenceId(configuration.destinationRef.pluginId);
                if (!occurrenceId) return failure('destination_changed');
                // A form writes out the defaults a saved destination left unsaid. That is still the same place, so the
                // words its copies carry stay.
                if (current && !('notNeeded' in current) && isSameDestination(descriptor.definition, current, configuration)) {
                    configuration = { ...configuration, config: current.config };
                }
                const prepared = prepareDeploymentBackupConfigurationV1({ environmentId: input.environmentId,
                    configuration: { ...configuration, ...(selectedRetention ? { retention: selectedRetention } : {}),
                        // The revision says which copies belong together, so only another place or other data starts a new one.
                        ...(current && !('notNeeded' in current) ? { configRevision: current.configRevision
                            + (makesTheSameCopies(current, configuration) ? 0 : 1) } : {}) },
                    data: environment.content.template?.data, bindings: candidateEnvironment.content.bindings.filter(binding =>
                        binding.purpose !== 'backupDestination' || managedTargetLinkId || binding.managedTargetLinkId === undefined),
                    destination: { ref: descriptor.identity,
                        occurrenceId, descriptor: descriptor.definition } });
                if (!prepared.ok) return 'reason' in prepared
                    ? retainSetupFailure({ ...projectDeploymentFailure(prepared.code), error: prepared.message,
                        details: { reason: prepared.reason, remedy: prepared.remedy } }) : failure(prepared.code);
                if (prepared.bindingState === 'needsBinding') return { kind: 'needsBinding', configuration: prepared.configuration,
                    missingRoles: prepared.missingRoles, ...settledSetup, ...(review ? { review } : {}) };
                // Explicitly saving refreshes each selected credential, including ones kept from the existing setup.
                if (managedTargetLinkId) {
                    const selected = new Set(prepared.configuration.credentialBindings.map(environmentSecretBindingIdentityV1));
                    bindings = candidateEnvironment.content.bindings.flatMap(binding => binding.purpose === 'backupDestination'
                        && selected.has(environmentSecretBindingIdentityV1(binding)) ? [{ ...binding, managedTargetLinkId }] : []);
                }
                const nativeEnvironment = withBackupBindings(environment, bindings);
                nativeEffectAttempted = input.intent === 'initializeAndSave';
                const native = await host.executeNative({ environment: { ...nativeEnvironment, content: { ...nativeEnvironment.content,
                    bindings: nativeEnvironment.content.bindings.filter(isSettledEnvironmentSecretBindingV1) } }, configuration: prepared.configuration,
                    intent: input.intent, termsAcceptance: input.termsAcceptance, context }, lease.registry);
                const nativeReview = { ...review, ...(native.capacity ? { capacity: native.capacity } : {}) };
                if (input.intent === 'test' || native.test.kind !== 'reachable') return { kind: 'tested', test: native.test,
                    ...settledSetup, ...(Object.keys(nativeReview).length ? { review: nativeReview } : {}) };
                const saved = await host.saveBackup({ environment, backup: prepared.configuration, context });
                if (!saved.ok) return retainSetupFailure(input.intent === 'initializeAndSave' ? { ...saved, effectAttempted: true } : saved);
                let revision = saved.revision;
                if (bindings.length) {
                    const bound = host.saveBackupBindings ? await host.saveBackupBindings({ environmentId: saved.environmentId,
                        expectedRevision: revision, bindings, context }) : failure('source_unavailable');
                    if (!bound.ok) return retainSetupFailure({ ...bound, effectAttempted: true, details: {
                        ...(bound.details && typeof bound.details === 'object' && !Array.isArray(bound.details) ? bound.details : {}),
                        environmentId: saved.environmentId, revision, backupBindings: bindings } });
                    revision = bound.revision;
                }
                return { kind: 'configured', environmentId: saved.environmentId, revision,
                    configuration: prepared.configuration, ...settledSetup,
                    ...(Object.keys(nativeReview).length ? { review: nativeReview } : {}) };
            } finally { await settleDeploymentCleanup('plugin_runtime_registry_lease', () => lease.release(), 'deployment.backup_configure.cleanup'); }
        } catch (error) {
            return retainSetupFailure(projectDeploymentException(error, { signal: context.signal }));
        }
    };
}
