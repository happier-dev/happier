import { RunnerDaemonManagedProviderBootstrapV1Schema } from './agentRuntimeDaemonPluginServicesProtocol';

export function managedProviderBootstrap(
    activationOccurrenceId: string,
) {
    const bootstrap = RunnerDaemonManagedProviderBootstrapV1Schema.parse({
        v: 1,
        scope: {
            v: 1,
            sessionId: 'session-1',
            runtimeBindingBasis: {
                v: 1,
                agentTargetKey: 'fixture.agent',
                connectionId: 'provider-connection-1',
                contributionKey: 'provider.plugin/gateway',
                runtimeCredentialTransport: null,
                prepared: { v: 1, materialization: 'spawnEnv' },
                adapterVersion: 1,
                agentSupport: {
                    acceptsProtocols: ['anthropic'],
                    required: { streaming: true },
                    credentialSupport: {
                        supportsNoAuth: true,
                        apiKeyTransports: [],
                    },
                    authIsolation: {
                        suppressConnectedServiceIds: [],
                        ownedEnvKeys: [],
                    },
                    materialization: 'spawnEnv',
                    applyPolicy: 'restart_session',
                    supportsFreeformModelIds: true,
                },
                deployment: {
                    kind: 'managedLocal',
                    implementationIdentity: {
                        pluginId: 'provider.plugin',
                        localId: 'gateway',
                    },
                    managedRuntime: {
                        kind: 'managed',
                        dependencies: [],
                        endpointTemplateIds: ['messages'],
                        connectedAccounts: [],
                        requestAuthUses: [],
                    },
                    purposeBindings: { v: 1, bindings: [] },
                },
                endpoint: {
                    endpointTemplateId: 'messages',
                    protocol: 'anthropic',
                    publicHeaders: {},
                },
                credentialAuthorization: {
                    connectionSecurityFingerprint: 'connection-security',
                    grantFingerprint: 'grant',
                },
            },
            pluginId: 'provider.plugin',
            providerLocalId: 'gateway',
            occurrenceId:
                `occurrence:provider.plugin:${activationOccurrenceId}`,
            sourceCustody: {
                kind: 'managed',
                immutableGenerationId:
                    `provider-generation-${activationOccurrenceId}`,
                installSource: 'npm',
            },
            manifestAuthority: 'external',
            operationClaimId:
                `session-provider-claim-${activationOccurrenceId}`,
        },
        requestAuth: null,
        providerPluginHardRevocationRevisionAtAdmission: 3,
    });
    return { ...bootstrap, scope: bootstrap.scope };
}
