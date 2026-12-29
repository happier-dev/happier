import {
    resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata,
} from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { PluginError } from '@happier-dev/plugin-sdk';
import {
    readAgentSessionCloudLaunchV1, type AgentSessionCloudLaunchV1,
} from '@happier-dev/protocol/runtime';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionSpawnNewHomeActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';

import {
    readOwnedHomeCloudBrokerCredentialConsentInTx, readOwnedHomeCloudCredentialSelectionInTx,
} from '@/app/account/savedSecrets/savedSecretResourceService';
import { inReadSnapshot } from '@/storage/inTx';

import { activateHomeCloudAgent } from './homeCloudAgentCatalog';

type HomeCloudLaunchSelection = Pick<SessionSpawnNewHomeActionInputV2, 'agentTarget' | 'configuration' | 'connectedServices'>;

/** Capture new launch selection before birth. Open supplies the retained selection instead. */
export function readHomeCloudStartSelection(input: HomeCloudLaunchSelection) {
    const launch = readAgentSessionCloudLaunchV1(input.configuration);
    return launch ? {
        identity: input.agentTarget.identity,
        selection: { kind: 'new', launch } as const,
        connectedServices: input.connectedServices,
    } : null;
}

/**
 * Resolve a reopened Agent only from the Session's admitted, persisted owner envelope.
 * Without a Turn, no message is known to have reached the vendor, so the next one may create the conversation.
 * After a Turn, a missing vendor id means a conversation nobody can name any more: never replace it silently.
 */
export function readRetainedHomeCloudSelection(ownerMetadata: SessionOwnerMetadataV1, hasTurn: boolean) {
    const nativeSession = ownerMetadata.nativeSession;
    const descriptor = nativeSession?.runtimeDescriptorV1;
    if (!descriptor || descriptor.agent.source !== 'cloud') return null;
    const agentId = resolveAgentIdFromSessionMetadata(nativeSession);
    const target = agentId ? resolveAgentExecutionTargetFromSessionMetadata(nativeSession, agentId) : null;
    const providerSessionId = agentId ? resolveVendorResumeIdFromSessionMetadata(agentId, nativeSession) : null;
    if (!target || (!providerSessionId && hasTurn)) return null;
    return {
        identity: target.identity,
        selection: { kind: 'retained' as const, descriptor, providerSessionId: providerSessionId ?? undefined },
        connectedServices: ownerMetadata.connectedServices?.connectedServices,
        brokerStartOperationId: ownerMetadata.runtime?.cloudBrokerStartOperationId,
    };
}

/** Activate the declared factory and resolve its admitted selection without opening vendor material. */
export async function prepareAdmittedHomeCloudRuntime(params: Readonly<{
    identity: PluginContributionIdentityV1;
    selection: Readonly<{ kind: 'new'; launch: AgentSessionCloudLaunchV1 }>
        | Readonly<{ kind: 'retained'; descriptor: RuntimeDescriptorV1; providerSessionId: string | undefined }>;
    connectedServices: ConnectedServiceBindingsV2 | undefined;
    ownerAccountId: string;
    accountEncryptionMode?: 'plain' | 'e2ee';
    brokerStartOperationId?: string;
    startingOnBroker?: boolean;
    continuingAdmittedBrokerWork?: true;
    signal: AbortSignal;
    reportCleanupFailure(error: unknown): void;
}>) {
    const { ownerAccountId, signal } = params;
    signal.throwIfAborted();
    const agent = await activateHomeCloudAgent(params.identity, signal, params.reportCleanupFailure);
    if (!agent) throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
    try {
        const { selection } = params;
        const descriptor = selection.kind === 'retained'
            ? selection.descriptor : agent.resolveCloudSource(selection.launch)?.descriptor;
        if (!descriptor || descriptor.agent.source !== 'cloud') {
            throw new PluginError({ code: 'target_unavailable', effectAttempted: false });
        }
        const binding = agent.resolveCredentialBinding(params.connectedServices);
        const ref = binding.account;
        const credentialSelection = params.brokerStartOperationId ? undefined : await inReadSnapshot(tx => readOwnedHomeCloudCredentialSelectionInTx(tx, {
            ownerAccountId, ref, accountEncryptionMode: params.accountEncryptionMode,
        }), { transactionClass: 'home-cloud-session-selection', singleStatementRead: params.accountEncryptionMode !== 'e2ee' });
        if (credentialSelection && 'error' in credentialSelection) {
            throw new PluginError({ code: credentialSelection.error, effectAttempted: false });
        }
        // A fresh Start or Open needs the current Allow. Work already admitted can continue.
        const allowed = params.brokerStartOperationId
            ? params.continuingAdmittedBrokerWork || await inReadSnapshot(tx => readOwnedHomeCloudBrokerCredentialConsentInTx(tx, {
                ownerAccountId, ref,
            }), { signal, transactionClass: 'home-cloud-session-selection' })
            : Boolean(credentialSelection);
        signal.throwIfAborted();
        if (!allowed) throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
        return {
            agent,
            descriptor,
            providerSessionId: selection.kind === 'retained' ? selection.providerSessionId
                : selection.launch.kind === 'resume' ? selection.launch.providerSessionId : undefined,
            connectedAccounts: [binding],
            credentialSelection,
            brokerStartOperationId: params.brokerStartOperationId,
            startingOnBroker: params.startingOnBroker === true,
        };
    } catch (error) {
        await agent.dispose().catch(params.reportCleanupFailure);
        throw error;
    }
}
