import { randomBytes } from 'node:crypto';
import { ActionExecuteFailureSchema, createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploymentBindingsSetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentManagedHostedPreviewCleanupV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_TELEMETRY_BINDINGS_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentEnvironmentTelemetrySetInputV1, DeploymentEnvironmentTelemetrySetSuccessV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { resolveDeploymentTelemetryCapabilitiesV1, type DeploymentTelemetryCollectorPinV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { readExecutorKeyPinFromMachineContentV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1, DATABASE_TELEMETRY_MACHINE_ROLE_CATALOG_V1, isMachineRoleActiveV1 } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { normalizeStrictJsonValue, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentTargetLinkContentV1, DeploymentTargetLinkHeaderV1, EnvironmentSecretBindingInputV1, EnvironmentVariableBindingInputV1 } from '@happier-dev/deployments/contracts/v1';
import { TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1, resolveTelemetryCollectorSelectionV1, supportsManagedTelemetryCollectorV1 } from '@happier-dev/deployments/telemetry';
import type { StoredCredentials } from '@/persistence';
import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resolveRequesterSavedSecretActionCustody } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createCliPersonalSavedSecretActionExecute } from '@/settings/secrets/personalSavedSecretActionHost';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createDeploymentTemplateGeneratedSecretForHost } from '../templates/generatedSecretForHost';
import { sameBindingIntent } from '../secrets/sameBindingIntent';
import { projectDeploymentException } from '../deploymentFailure';
import type { readDeploymentEnvironmentForHost } from '../readEnvironmentForHost';
import type { Machine } from '@/api/types';
import { readTelemetryCollectorDomainForHost, type PublicCollectorDomainInput } from '../targets/ownServer/domainRouteSelection';

type Environment = Pick<Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>, 'environment' | 'content'> & Readonly<{
    targetLinks: readonly DeploymentTargetLinkHeaderV1[];
}>;
type Host = Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    serverHttpBaseUrl: string;
    savedSecretOperationContext?: SavedSecretOperationContextV1;
    readEnvironment(request: { environmentId: string; context: ActionExecutorContext }): Promise<Environment>;
    readRuntimeTargetLinkContent?(link: DeploymentTargetLinkHeaderV1, context: ActionExecutorContext, environment: Pick<Environment['environment'], 'id' | 'owner'>):
        Promise<Pick<DeploymentTargetLinkContentV1, 'ownedTelemetryDestinations' | 'ownedVariables' | 'preparedNative' | 'providerEnvironment'> | null>;
    readProject(environment: Environment, context: ActionExecutorContext, readDefault: boolean): Promise<{ name: string; telemetryMachineId?: string }>;
    readMachine(machineId: string, context: ActionExecutorContext): Promise<{ metadata: Readonly<{ installationPublicKey?: string }> | null;
        installationPublicKey?: string | null; encryptionMode?: 'plain' | 'e2ee'; deploymentApp?: Machine['deploymentApp'] } | null>;
    publicCollectorDomain?: Readonly<{
        get(input: Parameters<PublicCollectorDomainInput['get']>[0], context: ActionExecutorContext): ReturnType<PublicCollectorDomainInput['get']>;
        open(id: string, context: ActionExecutorContext): ReturnType<PublicCollectorDomainInput['open']>;
    }>;
}>;
const refuse = (code: string, details?: unknown): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code,
    ...(details === undefined ? {} : { details }) }); };

/** Preparation only: one reviewed bindings child is the placement/content writer. */
export function createEnvironmentTelemetrySetForHost(host: Host) {
    return async (input: DeploymentEnvironmentTelemetrySetInputV1, context: ActionExecutorContext):
        Promise<DeploymentEnvironmentTelemetrySetSuccessV1 | ActionExecuteFailure> => {
        let createdSecret: Readonly<{
            ref: string;
            resourceRevision: number;
            credentials: StoredCredentials;
            operation: SavedSecretOperationContextV1 | undefined;
            signal: AbortSignal;
        }> | undefined;
        const deleteUnusedCreatedSecret = async (): Promise<Readonly<{ errorCode: string; error: string }> | undefined> => {
            if (!createdSecret) return undefined;
            const { ref: secretRef, resourceRevision, credentials, operation, signal } = createdSecret;
            createdSecret = undefined;
            try {
                const parsed = parseSavedSecretRefV1(secretRef);
                if (parsed.kind !== 'shared_resource') return { errorCode: 'deployment_invalid', error: 'deployment_invalid' };
                const baseUrl = operation?.serverHttpBaseUrl ?? host.serverHttpBaseUrl;
                return await runWithServerHttpBaseUrl(baseUrl, async () => {
                    const home = createAccountServerActionDeps({
                        token: credentials.token,
                        credentials,
                        ...(operation ? { isCredentialCurrent: () => operation.isCurrent(signal) } : {}),
                    }).homeDomainAction;
                    if (!home) return { errorCode: 'saved_secret_cleanup_unavailable', error: 'saved_secret_cleanup_unavailable' };
                    const executePersonal = createCliPersonalSavedSecretActionExecute({
                        credentials,
                        operationContext: operation,
                        serverHttpBaseUrl: baseUrl,
                        home,
                        onlyIfUnshared: true,
                    });
                    const deleted = await executePersonal({
                        actionId: 'secrets.delete',
                        input: { secretId: parsed.resourceId, expectedUpdatedAt: resourceRevision },
                        context: { surface: 'cli', signal },
                    });
                    const failed = ActionExecuteFailureSchema.safeParse(deleted);
                    return failed.success ? { errorCode: failed.data.errorCode, error: failed.data.error } : undefined;
                });
            } catch (cleanupError) {
                const projected = projectDeploymentException(cleanupError, { signal, phase: 'deployment.telemetry.set.cleanup' });
                return { errorCode: projected.errorCode, error: projected.error };
            }
        };
        const attachCleanupFailure = (
            failure: ActionExecuteFailure,
            cleanupFailure: Readonly<{ errorCode: string; error: string }> | undefined,
        ): ActionExecuteFailure => {
            if (!cleanupFailure) return failure;
            const existingDetails = failure.details !== null && typeof failure.details === 'object' && !Array.isArray(failure.details)
                ? failure.details as Record<string, unknown>
                : failure.details === undefined ? {} : { causeDetails: failure.details };
            return { ...failure, details: { ...existingDetails, cleanupFailure } };
        };
        try {
            if (input.serverId !== host.serverId) return refuse('server_scope_mismatch');
            const current = await host.readEnvironment({ environmentId: input.environmentId, context });
            if (!current.environment.capabilities.manageBindings) return refuse('deployment_access_denied');
            if (current.environment.revision !== input.expectedRevision) return refuse('deployment_conflict');
            const previousMachineId = current.environment.telemetryMachineId ?? null;
            const previousCapabilities = resolveDeploymentTelemetryCapabilitiesV1(current.content.telemetry);
            const capabilities = resolveDeploymentTelemetryCapabilitiesV1({ ...current.content.telemetry, ...input.capabilities });
            const capabilitiesChanged = !sameStrictJsonValue(capabilities, previousCapabilities);
            const runtimeLink = current.targetLinks.find(link => link.id === current.environment.runtimeTargetLinkId);
            const platformPlugin = runtimeLink?.source.kind === 'plugin';
            const worker = platformPlugin && runtimeLink.targetKind === 'cloudflare-workers';
            const readLinkContent = () => runtimeLink && host.readRuntimeTargetLinkContent?.(runtimeLink, context, current.environment);
            const usesProviderVariableOwnership = (content: Awaited<ReturnType<typeof readLinkContent>>) =>
                runtimeLink && readDeploymentManagedHostedPreviewCleanupV1(current.environment, runtimeLink, content ?? undefined);
            const success = (revision: number, eventsPublicKey?: string): DeploymentEnvironmentTelemetrySetSuccessV1 => ({ ok: true,
                environmentId: input.environmentId, revision, state: 'redeploy_required',
                ...(eventsPublicKey ? { eventsPublicKey } : {}) });
            const project = input.collector === null ? undefined : await host.readProject(current, context, input.collector === undefined && previousMachineId === null);
            const selection = resolveTelemetryCollectorSelectionV1({ environment: current.environment,
                targetLinks: current.targetLinks.map(targetLink => ({ targetLink })),
                collector: input.collector, rotate: input.rotate, projectDefaultMachineId: project?.telemetryMachineId });
            if (selection.kind === 'collector_required') return refuse('collector_required', selection);
            const machineId = selection.machineId;
            const sameCollector = previousMachineId !== null && machineId === previousMachineId;
            const existingEventsKey = current.content.eventsPublicKey;
            const eventsPublicKey = capabilities.events
                ? (!previousCapabilities.events || !existingEventsKey || input.rotate || previousMachineId === null
                    ? `pub_${randomBytes(32).toString('base64url')}` : undefined)
                : existingEventsKey ? null : undefined;
            if (previousMachineId !== null && previousMachineId !== machineId && !input.confirmDelete) {
                return refuse('telemetry_deletion_confirmation_required', { machineId: previousMachineId });
            }
            const owned = current.content.bindings.filter((binding): binding is Extract<typeof binding, { purpose: 'variable' }> =>
                binding.purpose === 'variable' && binding.managedBy === 'telemetry'
                && TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1.some(name => name === binding.name));
            let collectorPin: DeploymentTelemetryCollectorPinV1 | null = null;
            let exporterEndpoint: EnvironmentVariableBindingInputV1['source'] = { kind: 'deploymentFact', fact: 'telemetryEndpoint' };
            if (machineId !== null) {
                if (!supportsManagedTelemetryCollectorV1(runtimeLink)) return refuse('unsupported_action');
                const machine = await host.readMachine(machineId, context);
                if (!machine) return refuse('machine_unavailable', { role: 'telemetry', machineId });
                if (!isMachineRoleActiveV1(machine.metadata, DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1, DATABASE_TELEMETRY_MACHINE_ROLE_CATALOG_V1)) {
                    return refuse('telemetry_role_inactive', { machineId });
                }
                // Readers seal to the key Home delivers only when it matches this private pin. The collector's
                // own E2EE content is the source; plain content leaves the Home row key (owner-accepted).
                const contentPin = readExecutorKeyPinFromMachineContentV1({ machineId,
                    contentMode: machine.encryptionMode === 'e2ee' ? 'e2ee' : 'plain',
                    installationPublicKey: machine.metadata?.installationPublicKey });
                if (contentPin === null) return refuse('installation_key_unbound', { machineId, recovery: 'restart_daemon' });
                const rowKey = machine.installationPublicKey;
                const pin = contentPin ?? (rowKey ? { machineId,
                    installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(decodeBase64(rowKey, 'base64url')) } : undefined);
                if (!pin) return refuse('machine_unavailable', { role: 'telemetry', machineId });
                collectorPin = pin;
                if (worker || runtimeLink?.source.kind === 'plugin' && runtimeLink.targetKind === 'vercel') {
                    const selected = input.publicCollectorDomain;
                    if (!selected) {
                        // Capability-only updates and rotates carry the endpoint from the admitted collector binding into the existing CAS.
                        const retained = owned.find(binding => binding.phase === 'runtime' && binding.name === 'OTEL_EXPORTER_OTLP_ENDPOINT')?.source;
                        if (!sameCollector || retained?.kind !== 'value') return refuse('collector_public_domain_required');
                        exporterEndpoint = retained;
                    } else {
                        const { deploymentApp } = machine;
                        if (!deploymentApp || selected.environmentId !== deploymentApp.environmentId
                            || selected.targetLinkId !== deploymentApp.targetLinkId) return refuse('target_mismatch');
                        const domain = host.publicCollectorDomain ?? refuse('admission_unavailable');
                        const route = await readTelemetryCollectorDomainForHost({ kind: 'publicHttps', serverId: input.serverId,
                            ...selected, collector: { machineId, deploymentId: deploymentApp.deploymentId, controller: deploymentApp.controller },
                            signal: context.signal, get: operand => domain.get(operand, context), open: id => domain.open(id, context) });
                        if (route.kind !== 'ready') {
                            if (route.failure && 'errorCode' in route.failure) return route.failure;
                            return refuse(route.reason, route.state ? { state: route.state } : route.failureCause);
                        }
                        exporterEndpoint = { kind: 'value', value: route.endpoint };
                    }
                }
            }
            const pinChanged = !sameStrictJsonValue(current.content.telemetryCollector ?? null, collectorPin);
            const remove = owned.map(binding => ({ purpose: 'variable' as const, name: binding.name, phase: binding.phase }));
            if (machineId === null && previousMachineId === null && owned.length === 0
                && !capabilitiesChanged && !pinChanged && eventsPublicKey === undefined) {
                if (!platformPlugin) return success(input.expectedRevision);
                const linkContent = await readLinkContent();
                if (worker) {
                    if (linkContent && (linkContent.ownedTelemetryDestinations ?? []).length === 0) {
                        return success(input.expectedRevision);
                    }
                } else if (linkContent && !usesProviderVariableOwnership(linkContent) && !(linkContent.ownedVariables ?? []).some(variable =>
                    TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1.some(name => name === variable.key))) {
                    return success(input.expectedRevision);
                }
            }
            const set: EnvironmentSecretBindingInputV1[] = [];
            if (machineId !== null) {
                const headers = owned.find(binding => binding.name === 'OTEL_EXPORTER_OTLP_HEADERS');
                let secret = previousMachineId !== null && headers?.source.kind === 'secret' ? headers.source : undefined;
                if (!secret || input.rotate) {
                    const { credentials, operation } = resolveRequesterSavedSecretActionCustody({
                        authorization: context.externalActionExecutionAuthorization,
                        credentials: host.credentials, operationContext: host.savedSecretOperationContext });
                    const signal = context.signal ?? new AbortController().signal;
                    secret = await createDeploymentTemplateGeneratedSecretForHost({ name: `${current.content.name} telemetry`,
                        profile: { kind: 'base64url-32-bytes' }, audience: { accountGrants: [], teamGrants: [], groupGrants: [] },
                        expectedScopeKey: resolveAccountSettingsScopeKey(credentials), signal, readCredentials: async () => credentials,
                        operationContext: operation });
                    createdSecret = { ref: secret.ref, resourceRevision: secret.resourceRevision, credentials, operation, signal };
                }
                const values: Record<typeof TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1[number], EnvironmentVariableBindingInputV1['source']> = {
                    OTEL_EXPORTER_OTLP_ENDPOINT: exporterEndpoint,
                    OTEL_EXPORTER_OTLP_PROTOCOL: { kind: 'value', value: 'http/protobuf' },
                    OTEL_EXPORTER_OTLP_HEADERS: secret,
                    OTEL_SERVICE_NAME: { kind: 'value', value: `${project!.name}/${current.content.name}` },
                    OTEL_RESOURCE_ATTRIBUTES: { kind: 'value', value: `deployment.environment.name=${encodeURIComponent(current.content.name)}` },
                    OTEL_METRICS_EXPORTER: { kind: 'value', value: capabilities.metrics ? 'otlp' : 'none' },
                };
                for (const name of TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1) {
                    set.push({ purpose: 'variable', phase: 'runtime', name, managedBy: 'telemetry', source: values[name],
                        ...(name === 'OTEL_EXPORTER_OTLP_HEADERS' ? { valueFormat: 'otelAuthorizationHeader' as const } : {}) });
                }
                const existing = TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1.flatMap(name => owned.filter(binding =>
                    binding.name === name && binding.phase === 'runtime'));
                if (!worker && machineId === previousMachineId && !input.rotate && !capabilitiesChanged && !pinChanged && owned.length === set.length
                    && eventsPublicKey === undefined && sameBindingIntent(existing, set)) {
                    if (!platformPlugin) return success(input.expectedRevision);
                    const linkContent = await readLinkContent();
                    const ownedVariables = linkContent?.ownedVariables ?? [];
                    const acknowledged = linkContent && !usesProviderVariableOwnership(linkContent) && TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1.every(name =>
                        ownedVariables.some(variable => variable.key === name && variable.desiredRevision === current.environment.revision));
                    if (acknowledged) return success(input.expectedRevision);
                }
            }
            const child = context.hostReviewedChild ?? refuse('admission_unavailable');
            const replaced = new Set(set.filter(binding => binding.purpose === 'variable').map(binding => `${binding.phase}:${binding.name}`));
            const result = await child.invoke({ action: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, role: DEPLOYMENT_TELEMETRY_BINDINGS_CHILD_ROLE_V1,
                input: normalizeStrictJsonValue({ serverId: input.serverId, environmentId: input.environmentId,
                    expectedRevision: input.expectedRevision, telemetryMachineId: machineId, set,
                    ...(capabilitiesChanged || eventsPublicKey !== undefined ? { telemetry: capabilities } : {}),
                    ...(pinChanged ? { telemetryCollector: collectorPin } : {}),
                    ...(eventsPublicKey === undefined ? {} : { eventsPublicKey }),
                    remove: remove.filter(binding => !replaced.has(`${binding.phase}:${binding.name}`)) }) });
            if (!result.ok) return attachCleanupFailure(result, await deleteUnusedCreatedSecret());
            const saved = DeploymentBindingsSetResultV1Schema.parse(result.result);
            if (!saved.ok) return refuse(saved.error);
            createdSecret = undefined;
            if (!worker) {
                const providerFailure = saved.providerVariables?.failures[0];
                if (providerFailure) {
                    return refuse(providerFailure.code, {
                        revision: saved.revision,
                        providerVariables: saved.providerVariables,
                    });
                }
                return success(saved.revision, eventsPublicKey ?? undefined);
            }
            const destination = saved.providerVariables?.telemetryDestination;
            if (!destination) return refuse('deployment_content_unavailable', { revision: saved.revision });
            const firstFailure = destination.failures[0];
            if (firstFailure) return refuse(firstFailure.code, { revision: saved.revision, ...destination });
            const settled = success(saved.revision, eventsPublicKey ?? undefined);
            return destination.configured.length === 0
                ? settled
                : { ...settled, state: 'wrangler_required', destinations: destination.configured };
        } catch (error) {
            const projected = projectDeploymentException(error, { signal: context.signal, phase: 'deployment.telemetry.set' });
            return attachCleanupFailure(projected, await deleteUnusedCreatedSecret());
        }
    };
}
