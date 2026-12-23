import { PluginError } from '@happier-dev/plugin-sdk';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { mintHomeCloudSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerMaterialInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import { inTx } from '@/storage/inTx';

import type { activateHomeCloudAgent } from './homeCloudAgentCatalog';
import { bindHomeCloudCredentialMaterializer } from './homeCloudCredentialMaterializer';
import type { HomeCloudInvocation } from './homeCloudInvocationServices';

type ActivatedCloudAgent = NonNullable<Awaited<ReturnType<typeof activateHomeCloudAgent>>>;

/** Prepare the capability the shared HTTP adapter consumes on first vendor I/O in this admitted effect. */
export function createAdmittedHomeCloudInvocation(params: Readonly<{
    agent: ActivatedCloudAgent;
    publisher: HomeSessionPublisherAuthority;
    credentialSelection: Parameters<typeof mintHomeCloudSecretUseInTx>[1]['selection'];
    onCredentialRenewed(pin: { resourceId: string; revision: number }): void;
    requester: HomeCloudInvocation['requester'];
    signal: AbortSignal;
    occurrenceId: string;
    logger: Parameters<typeof bindHomeCloudCredentialMaterializer>[0]['logger'];
}>): HomeCloudInvocation {
    const { agent, publisher, requester, signal, credentialSelection, occurrenceId, logger } = params;
    const invokedAtMs = Date.now();

    async function acquireMaterializer() {
        const admitted = await inTx(async tx => {
            const scope = await mintHomeCloudSecretUseInTx(tx, {
                publisher, requesterAccountId: requester.accountId, requestId: requester.requestId, selection: credentialSelection,
            });
            return scope.ok ? await readHostedWorkerMaterialInTx(tx, scope.value) : scope;
        }, { signal, transactionClass: 'home-cloud-session-credential' });
        if (!admitted.ok) throw new PluginError({ code: admitted.error, effectAttempted: false });
        if (!('ref' in admitted.value)) throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
        const { resourceId, revision } = admitted.value;
        if (resourceId !== credentialSelection.resourceId || revision !== credentialSelection.revision) {
            params.onCredentialRenewed({ resourceId, revision });
        }
        return bindHomeCloudCredentialMaterializer({
            service: agent.credentialService,
            runtime: agent.credential,
            admission: admitted.value,
            invocation: {
                plugin: { id: agent.identity.pluginId, version: agent.identity.pluginVersion },
                surface: 'agent',
                invokedAtMs,
                session: { id: publisher.sessionId },
                requestId: requester.requestId,
                requesterAccount: { accountId: requester.accountId },
                agentCaller: requester.sessionActionOrigin !== undefined,
                authority: requester.authentication.authority,
            },
            occurrenceId,
            logger,
        });
    }

    let materializer: ReturnType<typeof acquireMaterializer> | undefined;
    return {
        requester,
        signal,
        async materialize(purpose, request, options) {
            options.signal.throwIfAborted();
            if (purpose !== agent.cloudPurpose.purpose || (options.expectedAccount
                && !sameQualifiedConnectedAccountRef(credentialSelection.ref, options.expectedAccount))) {
                throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
            }
            const bind = await (materializer ??= acquireMaterializer());
            return await bind(request, options);
        },
    };
}
