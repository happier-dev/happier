import { describe, expect, it } from 'vitest';

import type {
    ConnectedServiceRegistryEntry,
} from '@/sync/domains/connectedServices/connectedServiceRegistry';

import { resolveVoiceConnectRecoveryTarget } from './resolveVoiceConnectRecoveryTarget';

const connectedServiceEntry: ConnectedServiceRegistryEntry = {
    serviceId: 'openai-codex',
    service: {
        pluginId: 'happier.agent.codex',
        localId: 'openai-codex',
    },
    connectCommand: 'happier connect acme.connected-accounts/codex-account',
    supportsOauth: true,
    executable: true,
};

const provider = {
    sourcePluginId: 'acme.voice-agent',
    connectedServicesBinding: {
        id: 'agentAccounts',
        title: 'Agent account',
        agent: 'worker',
        serviceIds: ['openai-codex'] as const,
    },
} as const;

const agentRuntime = {
    pluginId: 'acme.voice-agent',
    localId: 'worker',
};

const runtimeTarget = {
    serverId: 'server-selected',
    machineId: 'machine-selected',
};

const codexProvider = {
    sourcePluginId: 'happier.agent.codex',
    connectedServicesBinding: {
        id: 'agentAccounts',
        title: 'Agent account',
        agent: 'codex',
        serviceIds: ['openai-codex'] as const,
    },
} as const;

const codexAgentRuntime = {
    pluginId: 'happier.agent.codex',
    localId: 'codex',
};

describe('resolveVoiceConnectRecoveryTarget', () => {
    it('projects a provider-neutral selected profile through the qualified account owner', () => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime,
            bindingScope: 'global',
            runtimeTarget,
            provider,
            providerConfig: {
                agentAccounts: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'account-work',
                        },
                    },
                },
            },
            sessionMetadata: null,
            connectedServiceEntries: [connectedServiceEntry],
        })).toEqual({
            kind: 'exact',
            route: {
                pathname: '/(app)/settings/connected-services/account',
                params: {
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                    accountId: 'account-work',
                },
            },
        });
    });

    it('normalizes a released bare service binding before resolving the exact account route', () => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime: codexAgentRuntime,
            bindingScope: 'global',
            runtimeTarget,
            provider: codexProvider,
            providerConfig: {
                agentAccounts: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'account-work',
                        },
                    },
                },
            },
            sessionMetadata: null,
            connectedServiceEntries: [connectedServiceEntry],
        })).toEqual({
            kind: 'exact',
            route: {
                pathname: '/(app)/settings/connected-services/account',
                params: {
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                    accountId: 'account-work',
                },
            },
        });
    });

    it('projects a provider-neutral selected group through the qualified account owner', () => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime,
            bindingScope: 'global',
            runtimeTarget,
            provider,
            providerConfig: {
                agentAccounts: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': {
                            source: 'connected',
                            selection: 'group',
                            groupId: 'team-work',
                        },
                    },
                },
            },
            sessionMetadata: null,
            connectedServiceEntries: [connectedServiceEntry],
        })).toEqual({
            kind: 'exact',
            route: {
                pathname: '/(app)/settings/connected-services/account',
                params: {
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                    groupId: 'team-work',
                },
            },
        });
    });

    it.each([
        ['provider config is missing', null],
        ['binding field is missing', {}],
        ['binding is null', { agentAccounts: null }],
        ['binding is malformed', { agentAccounts: { v: 1, bindingsByServiceId: [] } }],
    ])('routes to the canonical Voice binding setup when %s', (_title, providerConfig) => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime,
            bindingScope: 'global',
            runtimeTarget,
            provider,
            providerConfig,
            sessionMetadata: null,
            connectedServiceEntries: [connectedServiceEntry],
        })).toEqual({ kind: 'provider_settings' });
    });

    it('does not reconstruct a direct binding from the Agent-owned current runtime descriptor', () => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime: codexAgentRuntime,
            runtimeTarget,
            provider: codexProvider,
            bindingScope: 'session',
            sessionMetadata: {
                runtimeDescriptorV1: {
                    v: 1,
                    agentId: 'codex',
                    provider: {
                        backendMode: 'appServer',
                        providerSessionId: 'thread-session',
                        home: 'connectedService',
                        connectedServiceId: 'openai-codex',
                        connectedServiceGroupId: 'team-session',
                        connectedServiceProfileId: 'account-session',
                    },
                },
            },
            providerConfig: {
                agentAccounts: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'account-global',
                        },
                    },
                },
            },
            connectedServiceEntries: [connectedServiceEntry],
        })).toEqual({ kind: 'unavailable' });
    });

    it.each([
        [{ source: 'connected', selection: 'profile', profileId: 'account-session' }, { accountId: 'account-session' }],
        [{ source: 'connected', selection: 'group', groupId: 'group-session' }, { groupId: 'group-session' }],
    ])('routes to the selected Session account or group from stored metadata', (selection, focus) => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime: codexAgentRuntime,
            bindingScope: 'session',
            runtimeTarget,
            provider: codexProvider,
            providerConfig: null,
            sessionMetadata: { connectedServices: {
                v: 2,
                bindingsByServiceId: { 'happier.agent.codex/openai-codex': selection },
            } },
            connectedServiceEntries: [connectedServiceEntry],
        })).toMatchObject({
            kind: 'exact',
            route: { params: { ...connectedServiceEntry.service, ...focus } },
        });
    });

    it('fails direct-session recovery closed when the exact session binding is unavailable', () => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime: codexAgentRuntime,
            runtimeTarget,
            provider: codexProvider,
            bindingScope: 'session',
            sessionMetadata: {
                runtimeDescriptorV1: {
                    v: 1,
                    agentId: 'codex',
                    provider: {
                        backendMode: 'appServer',
                        providerSessionId: 'thread-session',
                    },
                },
            },
            providerConfig: {
                agentAccounts: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'account-global',
                        },
                    },
                },
            },
            connectedServiceEntries: [connectedServiceEntry],
        })).toEqual({ kind: 'unavailable' });
    });

    it('keeps the selected account repair route available when execution is unavailable', () => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime,
            bindingScope: 'global',
            runtimeTarget,
            provider,
            providerConfig: {
                agentAccounts: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': { source: 'connected', profileId: 'account-work' },
                    },
                },
            },
            sessionMetadata: null,
            connectedServiceEntries: [{ ...connectedServiceEntry, executable: false }],
        })).toEqual({
            kind: 'exact',
            route: {
                pathname: '/(app)/settings/connected-services/account',
                params: {
                    pluginId: 'happier.agent.codex',
                    localId: 'openai-codex',
                    accountId: 'account-work',
                },
            },
        });
    });

    it.each([
        {
            title: 'selected runtime target is unavailable',
            agent: agentRuntime,
            runtime: null,
            entries: [connectedServiceEntry],
        },
        {
            title: 'binding Agent no longer matches the executable Agent',
            agent: { pluginId: 'acme.voice-agent', localId: 'other-worker' },
            runtime: runtimeTarget,
            entries: [connectedServiceEntry],
        },
    ])('fails closed when $title', ({ agent, runtime, entries }) => {
        expect(resolveVoiceConnectRecoveryTarget({
            agentRuntime: agent,
            bindingScope: 'global',
            runtimeTarget: runtime,
            provider,
            providerConfig: {
                agentAccounts: {
                    v: 1,
                    bindingsByServiceId: {
                        'openai-codex': {
                            source: 'connected',
                            profileId: 'account-work',
                        },
                    },
                },
            },
            sessionMetadata: null,
            connectedServiceEntries: entries,
        })).toEqual({ kind: 'unavailable' });
    });
});
