import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { DeploymentTargetRoleInputSchemasV1, DeploymentTargetVariablesReadResultV1Schema,
    DeploymentTargetVariablesSyncResultV1Schema, type DeploymentTargetVariablesSyncInputV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DeploymentObservationGetResultV1Schema, DeploymentObservationGetInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { environmentSecretBindingIdentityV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { readDeploymentManagedHostedPreviewCleanupV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import { normalizeStrictJsonValue, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1, usesOwnTelemetryCollectorV1 } from '@happier-dev/deployments/telemetry';
import { isDeploymentVariableCustodyRefusalV1 } from '@happier-dev/deployment-protocol/v1';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { createContributedDeploymentTargetForHost } from './contributedDeploymentTargetForHost';
import type { PreparePlatformBindingsForHost } from '../secrets/prepareDeploymentBindingsForHost';

const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
type Host = Readonly<{
    withTargetRole: ReturnType<typeof createContributedDeploymentTargetForHost>['withTargetRole'];
    readEnvironment(request: Readonly<{ environmentId: string; context: ActionExecutorContext }>): Promise<DeploymentEnvironmentDetailV1>;
}>;

/** Variables spend the existing reviewed Action child and same Environment/Link custody. */
export function createPlatformVariablesForHost(host: Host) {
    const sync: PreparePlatformBindingsForHost = async request => {
        const environment: DeploymentEnvironmentDetailV1 = { environment: request.environment.environment,
            content: request.previousContent, targetLinks: request.environment.targetLinks.map((targetLink: DeploymentEnvironmentDetailV1['targetLinks'][number]['targetLink']) => ({ targetLink,
                ...(targetLink.id === request.targetLink.id ? { content: request.linkContent } : {}) })) };
        return host.withTargetRole({ environmentId: environment.environment.id, targetLinkId: request.targetLink.id,
            context: request.context }, environment, 'variables.sync', async scope => {
                const child = request.context.hostReviewedChild ?? refuse('action_forbidden');
                const keepTheirs = new Set('providerVariables' in request.input ? request.input.providerVariables?.keepTheirs ?? [] : []);
                const ownCollector = usesOwnTelemetryCollectorV1(keepTheirs);
                const previousManaged = new Set(request.previousContent.bindings.flatMap(binding => binding.purpose === 'variable'
                    && binding.managedBy === 'telemetry' ? [binding.name] : []));
                const worker = request.targetLink.targetKind === 'cloudflare-workers';
                const ownedDestinations = request.linkContent.ownedTelemetryDestinations ?? [];
                const selectedCollector = 'telemetryMachineId' in request.input ? request.input.telemetryMachineId : undefined;
                const exporterHeader = request.content.bindings.find((binding): binding is Extract<
                    (typeof request.content.bindings)[number], { purpose: 'variable' }
                > => binding.purpose === 'variable'
                    && binding.managedBy === 'telemetry' && binding.name === 'OTEL_EXPORTER_OTLP_HEADERS'
                    && binding.valueFormat === 'otelAuthorizationHeader');
                const acknowledge = async () => {
                    if (!selectedCollector || exporterHeader?.source.kind !== 'secret' || !request.acknowledgeTelemetryBearer) return;
                    try {
                        return { telemetryMachineId: selectedCollector,
                            telemetryTokenHash: await request.acknowledgeTelemetryBearer(exporterHeader.source) };
                    } catch (error) {
                        if (request.context.signal?.aborted) throw error;
                        const failure = normalizeActionExecutorThrownError(error, 'deployment.provider.variables.custody');
                        const errorCode = failure.errorCode === 'client_required' ? 'secret_use_client_required' : failure.errorCode;
                        if (!isDeploymentVariableCustodyRefusalV1(errorCode)) throw error;
                        throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode,
                            details: { key: exporterHeader.name }, effectAttempted: false });
                    }
                };
                let telemetryDestination: DeploymentTargetVariablesSyncInputV1['telemetryDestination'];
                let bearer: Extract<NonNullable<DeploymentTargetVariablesSyncInputV1['telemetryDestination']>,
                    { decision: 'activate' }>['bearer'] | undefined;
                if (worker && 'telemetryMachineId' in request.input && request.input.telemetryMachineId !== undefined) {
                    if (request.input.telemetryMachineId === null) {
                        telemetryDestination = { decision: 'remove', owned: ownedDestinations };
                    } else {
                        // The reviewed telemetry parent already admitted the exact public collector Domain.
                        const endpoint = request.content.bindings.find(binding => binding.purpose === 'variable'
                            && binding.managedBy === 'telemetry' && binding.name === 'OTEL_EXPORTER_OTLP_ENDPOINT');
                        if (endpoint?.source.kind !== 'value' || exporterHeader?.source.kind !== 'secret')
                            return refuse('deployment_content_unavailable');
                        telemetryDestination = { decision: 'allocate', collectorUrl: endpoint.source.value, owned: ownedDestinations };
                        bearer = exporterHeader.source;
                    }
                }
                const desired = request.content.bindings.filter((binding): binding is Extract<(typeof request.content.bindings)[number], { purpose: 'variable' }> => {
                    if (binding.purpose !== 'variable') return false;
                    const isTelemetryExportKey = binding.managedBy === 'telemetry'
                        && TELEMETRY_EXPORT_ENVIRONMENT_KEYS_V1.some(name => name === binding.name);
                    if (worker && (telemetryDestination || ownedDestinations.length > 0) && isTelemetryExportKey) return false;
                    if (!ownCollector || !isTelemetryExportKey) return true;
                    // An existing caller-authored header remains theirs; only a
                    // previously managed value may be removed with its provenance.
                    if (!previousManaged.has(binding.name)) keepTheirs.add(binding.name);
                    return false;
                });
                const preview = readDeploymentManagedHostedPreviewCleanupV1(environment.environment, request.targetLink, request.linkContent);
                const { ownedVariables: previousOwned, ...linkContent } = request.linkContent;
                const owned = preview ? [] : previousOwned ?? [];
                const managedPreviewUnchangedKeys = new Set<string>();
                if (preview) {
                    const previous = new Map(request.previousContent.bindings.map(binding =>
                        [environmentSecretBindingIdentityV1(binding), binding]));
                    const changed = new Set(desired.filter(binding => !sameStrictJsonValue(
                        previous.get(environmentSecretBindingIdentityV1(binding)), binding)).map(binding => binding.name));
                    for (const binding of desired) {
                        if (!changed.has(binding.name)) managedPreviewUnchangedKeys.add(binding.name);
                    }
                }
                const input = DeploymentTargetRoleInputSchemasV1['variables.sync'].parse({ ...scope.common,
                    ...(preview ? { managedPreviewEnvironmentId: preview.environmentId,
                        managedPreviewUnchangedKeys: [...managedPreviewUnchangedKeys] } : {}),
                    owned, desiredRevision: request.input.expectedRevision + 1, set: desired,
                    remove: owned.filter(row => !desired.some(binding => binding.name === row.key)).map(row => row.key),
                    useOurs: 'providerVariables' in request.input ? request.input.providerVariables?.useOurs ?? [] : [],
                    keepTheirs: [...keepTheirs], ...(telemetryDestination ? { telemetryDestination } : {}) });
                await scope.admit(input, 'preparation');
                const invoke = async (syncInput: DeploymentTargetVariablesSyncInputV1) => {
                    const invoked = await child.invoke({ action: scope.action, role: 'variables.sync',
                        input: normalizeStrictJsonValue(syncInput) });
                    if (!invoked.ok) throw createActionExecuteFailureError(invoked);
                    return DeploymentTargetVariablesSyncResultV1Schema.parse(invoked.result);
                };
                const exporterKeys = ['OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_HEADERS'];
                const sendsVercelExporter = request.targetLink.targetKind === 'vercel' && !ownCollector
                    && exporterKeys.every(key => !keepTheirs.has(key)
                        && desired.some(binding => binding.name === key && binding.managedBy === 'telemetry'));
                const allocation = input.telemetryDestination;
                const acknowledgement = sendsVercelExporter || allocation?.decision === 'allocate' ? await acknowledge() : undefined;
                const result = await invoke(input);
                const refusal = result.failures.find(failure => isDeploymentVariableCustodyRefusalV1(failure.code));
                if (refusal) throw createActionExecuteFailureError({ ok: false, errorCode: refusal.code, error: refusal.code,
                    details: { key: refusal.key }, effectAttempted: false });
                const destination = result.telemetryDestination;
                const providerVariables = { v: 1 as const, variables: result.variables, failures: result.failures, persisted: false,
                    ...(destination ? { telemetryDestination: destination } : {}) };
                const vercelExporterAcknowledged = sendsVercelExporter && exporterKeys.every(key =>
                    (preview ? result.variables.some(variable => variable.key === key && variable.owned)
                        : result.owned.some(owned => owned.key === key && owned.desiredRevision === input.desiredRevision))
                    && !result.failures.some(failure => failure.key === key));
                const afterCommit = allocation?.decision === 'allocate' && bearer && destination?.owned.length
                    ? { collectorUrl: allocation.collectorUrl, bearer, owned: destination.owned }
                    : undefined;
                // Home stages the Workers digest with the disabled allocation. The
                // same digest becomes the provider ACK only after both PATCHes succeed.
                const telemetrySyncAcknowledgement = vercelExporterAcknowledged || afterCommit ? acknowledgement : undefined;
                return { linkContent: { ...linkContent, ...(preview ? {} : { ownedVariables: result.owned }),
                    ...(destination ? { ownedTelemetryDestinations: destination.owned } : {}) }, providerVariables,
                    ...(telemetrySyncAcknowledgement ? { telemetrySyncAcknowledgement } : {}),
                    ...(afterCommit && destination ? { async completeProviderVariables() {
                        const activated = await invoke({ ...input, owned: result.owned, set: [], remove: [], useOurs: [], keepTheirs: [],
                            telemetryDestination: { decision: 'activate', ...afterCommit } });
                        if (!activated.telemetryDestination) return refuse('deployment_content_unavailable');
                        const failures = [...destination.failures, ...activated.telemetryDestination.failures];
                        const configured = activated.telemetryDestination.configured;
                        const activatedAcknowledgement = failures.length === 0 && (['traces', 'logs'] as const).every(type =>
                            configured.some(row => row.type === type)) ? telemetrySyncAcknowledgement : undefined;
                        return { providerVariables: { ...providerVariables, telemetryDestination: {
                            owned: destination.owned, configured, failures,
                        } }, ...(activatedAcknowledgement ? { telemetrySyncAcknowledgement: activatedAcknowledgement } : {}) };
                    } } : {}) };
            });
    };
    async function prepareRead(request: Readonly<{ input: ReturnType<typeof DeploymentObservationGetInputV1Schema.parse>; context: ActionExecutorContext }>) {
        if (request.input.variables !== true) return null;
        if (request.input.deploymentId !== undefined) return refuse('deployment_invalid');
        const environment = await host.readEnvironment({ environmentId: request.input.environmentId, context: request.context });
        const row = environment.targetLinks.find(row => row.targetLink.id === request.input.targetLinkId);
        if (!row) return refuse('target_mismatch');
        if (row.targetLink.source.kind !== 'plugin') return refuse('unsupported_action');
        return host.withTargetRole({ environmentId: environment.environment.id, targetLinkId: row.targetLink.id,
            context: request.context }, environment, 'variables.read', async scope => {
                const preview = readDeploymentManagedHostedPreviewCleanupV1(environment.environment, row.targetLink, row.content);
                const ownedTelemetryDestinations = row.content?.ownedTelemetryDestinations;
                const input = DeploymentTargetRoleInputSchemasV1['variables.read'].parse({ ...scope.common,
                    ...(preview ? { managedPreviewEnvironmentId: preview.environmentId } : {}),
                    owned: preview ? [] : row.content?.ownedVariables ?? [],
                    ...(ownedTelemetryDestinations?.length ? { ownedTelemetryDestinations } : {}) });
                await scope.admit(input, 'execution');
                return { children: [{ action: scope.action, role: 'variables.read', input: normalizeStrictJsonValue(input) }],
                    executeAdmittedAction: async ({ context }: Readonly<{ context: ActionExecutorContext }>) => {
                        if (!context.hostReviewedChild) return refuse('action_forbidden');
                        const invoked = await context.hostReviewedChild.invoke({ action: scope.action, role: 'variables.read',
                            input: normalizeStrictJsonValue(input) });
                        if (!invoked.ok) return invoked;
                        return { ok: true as const, result: normalizeStrictJsonValue(DeploymentObservationGetResultV1Schema.parse({
                            ok: true, environment: environment.environment, targetLink: row.targetLink,
                            credentialPrincipal: row.content?.credentialPrincipal,
                            providerVariables: DeploymentTargetVariablesReadResultV1Schema.parse(invoked.result) })) };
                    } };
            });
    }
    return { sync, prepareRead };
}
