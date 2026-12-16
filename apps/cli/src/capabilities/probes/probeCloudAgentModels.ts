import { randomUUID } from 'node:crypto';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { AgentModelsProbeObservationSchema, CLOUD_MODEL_CATALOG_NOT_PUBLISHED } from '@happier-dev/protocol/capabilities';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { prepareRequesterOperationMaterial, reportRequesterMaterialCleanupFailure } from '@/daemon/connectedServices/purposeBindings/requesterOperationMaterial';
import { resolveAgentSpawnPurposeDeclarations } from '@/daemon/connectedServices/requestAuth/agentPurposeDeclarations';
import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot } from '@/daemon/connectedServices/requestAuth/firstPartyConnectedAccountRequestAuthAdapter';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import type { CliProbeDependencies, CliProbeRequestContext } from './agentPreflight';
import type { CloudModelProbeRuntimeTarget } from './resolveModelProbeRuntimeTarget';

export async function probeCloudAgentModels(input: Readonly<{
    agentId: string;
    modelTarget: CloudModelProbeRuntimeTarget;
    cwd: string;
    dependencies: CliProbeDependencies;
    context: CliProbeRequestContext;
}>) {
    const { dependencies, context, agentId, modelTarget } = input;
    const { agentRegistrySnapshot, agentRuntimeCacheKey, createAgentInvocationServices, isAgentRegistryCurrent } = dependencies;
    const probe = dependencies.agentCatalogEntry?.cloudModels;
    const signal = context.signal;
    if (!probe || !agentRegistrySnapshot || !agentRuntimeCacheKey || !createAgentInvocationServices || !isAgentRegistryCurrent || !signal) {
        throw new PluginError({ code: 'cloud_model_catalog_unavailable', message: 'The selected Agent has no available Cloud model catalog.' });
    }
    if (probe.kind === 'unpublished') {
        signal.throwIfAborted();
        return AgentModelsProbeObservationSchema.parse({
            agentId,
            source: 'static',
            availableModels: [],
            supportsFreeform: true,
            refreshError: false,
            failureCause: {
                phase: 'client_start',
                code: CLOUD_MODEL_CATALOG_NOT_PUBLISHED,
                failureReason: 'unknown',
                retryable: false,
            },
        });
    }
    const declarations = resolveAgentSpawnPurposeDeclarations({ agentId, contributions: agentRegistrySnapshot,
        catalogEntry: dependencies.agentCatalogEntry });
    const purposeKey = qualifiedPurposeKey(probe.purpose);
    const scope = declarations?.snapshot.authorizedPurposes.find(entry => qualifiedPurposeKey(entry.purpose) === purposeKey);
    const consumer = declarations?.consumer;
    const target = agentRegistrySnapshot.activationTargets.find(entry => entry.pluginId === consumer?.pluginId);
    const purpose = declarations?.declarations.find(entry => entry.purpose === probe.purpose.purpose);
    if (!scope || !purpose || !consumer || !target) throw new PluginError({ code: 'cloud_model_catalog_unavailable' });

    const requester = context.cloudModelAdmission?.requester;
    if (!requester) throw new PluginError({ code: 'requester_account_context_unavailable', effectAttempted: false });
    const selection = modelTarget.connectedServices;
    const explicitChoice = selection && scope.serviceRefs
        .map(service => selection.bindingsByServiceId[buildQualifiedPluginContributionKey(service)])
        .find(choice => choice !== undefined);
    if (explicitChoice?.source === 'team_resource') {
        throw new PluginError({ code: 'team_credential_session_admission_required', effectAttempted: false });
    }
    const operation = await prepareRequesterOperationMaterial({ requesterAccount: requester, reloadController: pluginReloadController, signal });
    try {
        const { purposes } = await operation.readRuntime(signal);
        const bindings = selection && explicitChoice
            ? projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({
                consumer, declarations: [purpose], bindings: selection,
            }).bindings
            : await purposes.resolveCurrentSessionPurposeBindingSnapshot({ authorizedPurposes: [scope], signal }).then(selected => {
                if (selected.teamResourceSelections.length) {
                    throw new PluginError({ code: 'team_credential_session_admission_required', effectAttempted: false });
                }
                return selected.bindings;
            });
        if (!bindings.length) throw new PluginError({ code: 'credential_unavailable', effectAttempted: false });
        const occurrenceId = agentRuntimeCacheKey;
        const correlationId = randomUUID();
        const lease = purposes.activatePurposeBindings({
            subject: { kind: 'agent_catalog_observation', operationId: correlationId, consumer,
                isCurrent: () => !signal.aborted && isAgentRegistryCurrent() },
            purposes: [scope.purpose], bindings,
        });
        try {
            const services = await createAgentInvocationServices({ pluginId: consumer.pluginId, pluginVersion: target.manifest.version,
                agentId, occurrenceId, correlationId, cwd: input.cwd, exactPurposeBindingSubjectId: lease.subjectId,
                connectedAccountsOwner: purposes.owner, signal, isOccurrenceCurrent: isAgentRegistryCurrent });
            const availableModels = await probe.read({ http: services.http, signal });
            signal.throwIfAborted();
            return AgentModelsProbeObservationSchema.parse({ agentId, source: 'dynamic', availableModels, supportsFreeform: false });
        } finally {
            try { lease.dispose(); }
            catch { reportRequesterMaterialCleanupFailure(correlationId); }
        }
    } finally {
        await operation.dispose().catch(() => undefined);
    }
}
