import { PluginError } from '@happier-dev/plugin-sdk';
import { projectAgentModelInventoryLimit, type HomeCloudModelsListSelection } from '@happier-dev/protocol/actions/specs/agentCatalog';
import { AgentModelsProbeObservationSchema, CLOUD_MODEL_CATALOG_NOT_PUBLISHED } from '@happier-dev/protocol/capabilities';
import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { mintHomeCloudModelListSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { inTx } from '@/storage/inTx';

import { activateHomeCloudAgent } from './homeCloudAgentCatalog';
import { bindHomeCloudCredentialMaterializer } from './homeCloudCredentialMaterializer';
import { createHomeCloudInvocationServices } from './homeCloudInvocationServices';
import type { HomeCloudRequester } from './homeCloudRequester';

export function requireHomeCloudModelProbe(agent: NonNullable<Awaited<ReturnType<typeof activateHomeCloudAgent>>>) {
    const probe = agent.cloudModels;
    if (!probe || probe.kind === 'unpublished') {
        throw new PluginError({ code: CLOUD_MODEL_CATALOG_NOT_PUBLISHED, effectAttempted: false });
    }
    if (qualifiedPurposeKey(probe.purpose) !== qualifiedPurposeKey(agent.cloudPurpose)) {
        throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
    }
    return probe;
}

export async function readCloudModelInventory(
    probe: ReturnType<typeof requireHomeCloudModelProbe>,
    services: ReturnType<typeof createHomeCloudInvocationServices>,
    qualifiedId: string,
    signal: AbortSignal,
    limit?: number,
) {
    const availableModels = await probe.read({ http: services.services.http, signal });
    const probeObservation = AgentModelsProbeObservationSchema.parse({
        agentId: qualifiedId, source: 'dynamic', availableModels: services.protectProviderContent(availableModels),
        supportsFreeform: false, cacheable: false,
    });
    return projectAgentModelInventoryLimit({
        agentId: qualifiedId,
        source: 'dynamic',
        supportsFreeform: false,
        items: probeObservation.availableModels.map(({ id, name, description, searchRank }) => ({
            id, label: name, ...(searchRank !== undefined ? { searchRank } : {}),
            ...(description !== undefined ? { description } : {}),
        })),
        probeObservation,
    }, limit);
}

export async function readHomeCloudAgentModels(params: Readonly<{
    selection: HomeCloudModelsListSelection;
    requester: HomeCloudRequester;
    accountEncryptionMode: 'plain' | 'e2ee';
    limit?: number;
    signal: AbortSignal;
    reportCleanupFailure(error: unknown): void;
}>) {
    const { selection, requester, signal } = params;
    const { identity } = selection.agentTarget;
    const agent = await activateHomeCloudAgent(identity, signal, params.reportCleanupFailure);
    if (!agent) throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
    try {
        const probe = requireHomeCloudModelProbe(agent);
        const { account: ref } = agent.resolveCredentialBinding(selection.connectedServices);
        const admitted = await inTx(async tx => {
            const scope = await mintHomeCloudModelListSecretUseInTx(tx, {
                requesterAccountId: requester.accountId, requestId: requester.requestId, ref,
                accountEncryptionMode: params.accountEncryptionMode,
            });
            return scope.ok ? await readHostedWorkerMaterialInTx(tx, scope.value) : scope;
        }, { signal, transactionClass: 'home-cloud-model-list-credential' });
        if (!admitted.ok) throw new PluginError({ code: admitted.error, effectAttempted: false });
        const material = admitted.value;
        if (!('ref' in material)) throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
        const plugin = { id: agent.identity.pluginId, version: agent.identity.pluginVersion };
        const qualifiedId = buildQualifiedPluginContributionKey(identity);
        const occurrenceId = requester.requestId;
        const invocationServices = createHomeCloudInvocationServices({
            plugin, contribution: { id: agent.localId, qualifiedId }, occurrenceId, signal,
            logSink: { write() {} },
        });
        return await invocationServices.run({
            requester,
            signal,
            async materialize(purpose, request, options) {
                if (purpose !== agent.cloudPurpose.purpose || (options.expectedAccount
                    && !sameQualifiedConnectedAccountRef(ref, options.expectedAccount))) {
                    throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
                }
                const bind = bindHomeCloudCredentialMaterializer({
                    service: agent.credentialService,
                    runtime: agent.credential,
                    admission: material,
                    invocation: {
                        plugin, surface: 'agent', invokedAtMs: Date.now(), requestId: requester.requestId,
                        requesterAccount: { accountId: requester.accountId }, authority: requester.authentication.authority,
                    },
                    occurrenceId,
                    logger: invocationServices.services.logger,
                });
                return await bind(request, options);
            },
        }, () => readCloudModelInventory(probe, invocationServices, qualifiedId, signal, params.limit));
    } finally {
        await agent.dispose().catch(params.reportCleanupFailure);
    }
}
