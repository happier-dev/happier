import { projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot } from '@happier-dev/cli-common/connectedAccounts';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { resolveNativeCloudSessionSource } from '@happier-dev/agent-session-host';
import { resolveHomeCloudBundledAgentId, type HomeCloudBundledAgentId } from '@happier-dev/agents/runtime/identity/routing';
import { createPluginRegistrationScope } from '@happier-dev/cli-common/plugins/registration';
import { captureStaticRegistrationMethod } from '@happier-dev/cli-common/plugins/registration/staticCapture';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { DefinedPlugin } from '@happier-dev/plugin-sdk';
import type { AgentRuntimeFactory, AgentRuntimeRegistrationOptions } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { derivePluginDaemonContributionRegistrationRights } from '@happier-dev/protocol/plugins/contributions/catalog';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';
import {
    buildQualifiedPluginContributionKey, qualifyPluginContributionReferenceV1, type PluginContributionIdentityV1,
} from '@happier-dev/protocol/plugins/contribution-identity';

// Package placement belongs to this Home host. Agent identity, credentials and
// Session construction still come from the corresponding plugin contribution.
type HomeCloudArtifact = Pick<DefinedPlugin, 'manifest' | 'activate'> & Readonly<{
    inputPictures?: AgentUiCloudDeclarationV1['inputPictures'];
}>;

const HOME_CLOUD_AGENT_ARTIFACTS: Record<HomeCloudBundledAgentId, () => Promise<HomeCloudArtifact>> = {
    cursor: async () => {
        const { CURSOR_PLUGIN, CURSOR_CLOUD_UI } = await import('@happier-dev/plugins-cursor/manifest');
        return { manifest: CURSOR_PLUGIN.manifest, activate: CURSOR_PLUGIN.activate, inputPictures: CURSOR_CLOUD_UI.inputPictures };
    },
    devin: async () => (await import('@happier-dev/plugins-devin/manifest')).DEVIN_PLUGIN,
    droid: async () => (await import('@happier-dev/plugins-droid/manifest')).DROID_PLUGIN,
};

async function readHomeCloudAgentArtifact(identity: PluginContributionIdentityV1) {
    const agentId = resolveHomeCloudBundledAgentId(identity);
    if (agentId === null) return null;
    const artifact = await HOME_CLOUD_AGENT_ARTIFACTS[agentId]();
    const admitted = ingestPluginManifestV2(artifact.manifest);
    if (!admitted.ok) return null;
    const { manifest } = admitted;
    const declaration = manifest.contributes.agents?.find(agent => agent.id === identity.localId);
    if (!declaration || !('primary' in declaration) || declaration.primary !== 'sessions'
        || !declaration.capabilities.sessions) return null;
    return { agentId, artifact, manifest, declaration, sessionCapabilities: declaration.capabilities.sessions };
}

export async function readHomeCloudAgentInputPictures(identity: PluginContributionIdentityV1) {
    return (await readHomeCloudAgentArtifact(identity))?.artifact.inputPictures;
}

export async function activateHomeCloudAgent(
    identity: PluginContributionIdentityV1,
    signal: AbortSignal,
    reportCleanupFailure: (error: unknown) => void,
) {
    const selected = await readHomeCloudAgentArtifact(identity);
    signal.throwIfAborted();
    if (!selected) return null;
    const { agentId, artifact, manifest, declaration, sessionCapabilities } = selected;
    const { activate } = artifact;
    const scope = createPluginRegistrationScope({
        pluginId: manifest.id,
        target: { realm: 'daemon' },
        rights: derivePluginDaemonContributionRegistrationRights(manifest.contributes),
        assertAvailable: () => signal.throwIfAborted(),
    });
    if (!('agents' in scope.api)) throw new TypeError('Expected the Agent registration entry for this artifact');
    let cleanup: Awaited<ReturnType<typeof activate>> = undefined;
    let disposing: Promise<void> | undefined;
    async function dispose(): Promise<void> {
        return disposing ??= (async () => {
            try {
                await scope.dispose();
            } catch (error) {
                if (typeof cleanup === 'function') await Promise.resolve().then(cleanup).catch(reportCleanupFailure);
                throw error;
            }
            if (typeof cleanup === 'function') await cleanup();
        })();
    }
    try {
        cleanup = await activate(scope.api);
        const registrations = scope.commit();
        const registration = registrations.find(item => item.family === 'agents' && item.localId === identity.localId);
        const rawFactory = registration?.family === 'agents' ? registration.value : undefined;
        if (typeof rawFactory !== 'object' || rawFactory === null) return await unavailable();
        const factory = captureStaticRegistrationMethod<AgentRuntimeFactory>(rawFactory, 'factory', 'Agent runtime factory', false);
        if (!factory) return await unavailable();
        const plugin = { id: manifest.id, version: manifest.version };
        const runtime = await factory({ plugin, agent: { id: agentId }, signal });
        const sessions = runtime.sessions;
        const cloudPurpose = sessions?.cloudCredentialPurpose;
        if (!sessions?.resolveCloudSourceDescriptor || !cloudPurpose
            || buildQualifiedPluginContributionKey(cloudPurpose.consumer) !== buildQualifiedPluginContributionKey(identity)) {
            return await unavailable();
        }
        const accountPurpose = declaration.connectedAccounts?.find(purpose => purpose.purpose === cloudPurpose.purpose
            && purpose.materializationKinds?.includes('httpHeaders'));
        if (!accountPurpose) return await unavailable();
        const credentialService = qualifyPluginContributionReferenceV1(accountPurpose.service, manifest.id);
        if (credentialService.pluginId !== manifest.id) return await unavailable();
        const credential = registrations.find(item => item.family === 'connectedAccountDescriptors'
            && item.localId === credentialService.localId)?.value;
        if (typeof credential !== 'object' || credential === null) return await unavailable();
        const materialize = captureStaticRegistrationMethod<ConnectedAccountRuntime['materialize']>(
            credential, 'materialize', 'Cloud Connected Account materialize', false,
        );
        const refresh = captureStaticRegistrationMethod<ConnectedAccountRuntime['refresh']>(
            credential, 'refresh', 'Cloud Connected Account refresh', false,
        );
        if (!materialize || !refresh) return await unavailable();
        return {
            identity: { pluginId: manifest.id, pluginVersion: manifest.version, agentId },
            localId: identity.localId,
            sessions,
            cloudModels: (rawFactory as AgentRuntimeRegistrationOptions).preflightSessionControls?.cloudModels,
            capabilities: { ...declaration.capabilities, sessions: sessionCapabilities },
            resolveCloudSource: (
                selection: Parameters<typeof resolveNativeCloudSessionSource>[1],
            ) => resolveNativeCloudSessionSource(sessions, selection),
            cloudPurpose,
            credentialService,
            resolveCredentialBinding(bindings?: ConnectedServiceBindingsV2) {
                const snapshot = projectConnectedServiceBindingsToQualifiedPurposeBindingSnapshot({
                    consumer: identity,
                    declarations: [accountPurpose],
                    bindings: bindings ?? { v: 2, bindingsByServiceId: {} },
                });
                const binding = snapshot.bindings.find(item => item.purpose.purpose === cloudPurpose.purpose);
                if (binding?.target.kind !== 'account' || snapshot.directMaterialOrigins?.length) {
                    throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
                }
                return { purpose: binding.purpose.purpose, account: binding.target.account };
            },
            credential: { materialize, refresh },
            dispose,
        };
    } catch (error) {
        await dispose().catch(reportCleanupFailure);
        throw error;
    }

    async function unavailable(): Promise<null> {
        await dispose().catch(reportCleanupFailure);
        return null;
    }
}
