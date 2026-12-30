import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountReadContext, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ConnectedAccountMaterializationRequest } from '@happier-dev/protocol/connect/connected-account-purposes';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { acquireHostedQualifiedCredential, type HostedQualifiedCredentialInvocation } from '@/app/account/connectedAccounts/hostedQualifiedConnectedAccount';
import { readOwnedHomeCloudCredentialSecretValuesInTx,
    type HostedWorkerConnectedAccountResult } from '@/app/account/savedSecrets/savedSecretResourceService';
import { inReadSnapshot } from '@/storage/inTx';

/** Bind the admitted Saved Secret owner's exact qualified account to the registered service. */
export function bindHomeCloudCredentialMaterializer(params: Readonly<{
    service: PluginContributionIdentityV1;
    runtime: Pick<ConnectedAccountRuntime, 'materialize' | 'refresh'>;
    admission: Extract<HostedWorkerConnectedAccountResult, { ok: true }>['value'];
    invocation: Pick<PluginInvocationContext, 'plugin' | 'surface' | 'invokedAtMs'
        | 'agentCaller' | 'authority' | 'session'>
        & Required<Pick<PluginInvocationContext, 'requestId' | 'requesterAccount'>>;
    occurrenceId: string;
    logger?: PluginInvocationContext['services']['logger'];
}>) {
    const { ref, ownerAccountId, cloudSessionCredential } = params.admission;
    const serviceKey = buildQualifiedPluginContributionKey(params.service);
    if (serviceKey !== buildQualifiedPluginContributionKey(ref.service)) {
        throw new PluginError({ code: 'cloud_credential_missing', effectAttempted: false });
    }

    return async (request: ConnectedAccountMaterializationRequest, options: Readonly<{
        signal: AbortSignal; registerSecret(value: string): void;
    }>) => {
        const baseServices = createUnavailablePluginServices({ bindings: { logger: params.logger } });
        const createContext = (input: HostedQualifiedCredentialInvocation): ConnectedAccountReadContext => {
            const configuration = input.configuration;
            return {
                ...params.invocation,
                contribution: { id: params.service.localId, qualifiedId: serviceKey },
                account: ref,
                configuration: {
                    ...configuration,
                    async getSecret(...args) {
                        const value = await configuration.getSecret(...args);
                        if (value) options.registerSecret(value);
                        return value;
                    },
                },
                credentials: {
                    async get(key, requested) {
                        (requested?.signal ?? input.signal).throwIfAborted();
                        const value = Object.hasOwn(input.credentialValues, key) ? input.credentialValues[key] : null;
                        if (value) options.registerSecret(value);
                        return value;
                    },
                },
                services: { ...baseServices, http: { ...baseServices.http, ...input.http } },
                signal: input.signal,
            };
        };
        const jobId = params.invocation.requestId;
        const result = await acquireHostedQualifiedCredential({
            ownerAccountId, ref, jobId, refreshOwnerId: `hosted-cloud:${params.occurrenceId}`, signal: options.signal,
            cloudSessionCredential: cloudSessionCredential ?? null,
            readReferencedSecrets: references => inReadSnapshot(tx =>
                readOwnedHomeCloudCredentialSecretValuesInTx(tx, { ownerAccountId, references }), { signal: options.signal }),
            async materialize(input) {
                const material = await params.runtime.materialize(request, createContext(input), { signal: input.signal });
                if (material.kind === 'httpHeaders') {
                    for (const value of Object.values(material.headers)) options.registerSecret(value);
                }
                return material;
            },
            refresh(input) {
                return params.runtime.refresh({
                    ...createContext(input),
                    operation: { operationId: jobId, configurationRevision: input.configuration.revision },
                    stagedCredentials: input.stagedCredentials,
                }, { signal: input.signal });
            },
        });
        if (!result.ok) {
            const data = 'pluginError' in result ? result.pluginError.data : { code: result.error };
            throw new PluginError({ ...data, effectAttempted: false });
        }
        return result.value;
    };
}
