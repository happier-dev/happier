import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => `t:${key}`,
    });
});

import { getResolvedBackendCatalogEntries } from './getResolvedBackendCatalogEntries';

describe('getResolvedBackendCatalogEntries', () => {
    it('orders by stable target keys, retaining unlisted order and a re-enabled provider position', () => {
        const backendOrderTargetKeys = ['agent:kiro', 'agent:codex', 'agent:claude'];
        const resolve = (enabledAgentIds: Array<'claude' | 'codex' | 'kiro' | 'gemini'>) =>
            getResolvedBackendCatalogEntries({ enabledAgentIds, backendOrderTargetKeys, acpCatalogSettingsV1: { v: 2, backends: [] } })
                .map((entry) => entry.targetKey);
        expect(resolve(['claude', 'codex', 'gemini'])).toEqual(['agent:codex', 'agent:claude', 'agent:gemini']);
        expect(resolve(['claude', 'codex', 'gemini', 'kiro'])).toEqual(['agent:kiro', 'agent:codex', 'agent:claude', 'agent:gemini']);
        expect(backendOrderTargetKeys).toEqual(['agent:kiro', 'agent:codex', 'agent:claude']);
    });

    it('returns built-in agents followed by configured ACP backends without surfacing the custom ACP container backend', () => {
        const entries = getResolvedBackendCatalogEntries({
            enabledAgentIds: ['claude', 'customAcp'],
            acpCatalogSettingsV1: {
                v: 2,
                backends: [
                    {
                        id: 'review-bot',
                        name: 'review-bot',
                        title: 'Review Bot',
                        description: 'Custom review backend',
                        command: 'kiro-cli',
                        args: ['acp', '--agent', 'review'],
                        env: {},
                        transportProfile: 'generic',
                        defaultMode: 'plan',
                        defaultModel: 'sonnet',
                        capabilities: {
                            supportsLoadSession: false,
                            supportsModes: 'unknown',
                            supportsModels: 'unknown',
                            supportsConfigOptions: 'unknown',
                            promptImageSupport: 'unknown',
                        },
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
            },
        });

        expect(entries).toEqual([
            expect.objectContaining({
                target: { kind: 'builtInAgent', agentId: 'claude' },
                targetKey: 'agent:claude',
                family: 'builtInAgent',
                providerAgentId: 'claude',
                iconAgentId: 'claude',
                title: 't:agentInput.agent.claude',
            }),
            expect.objectContaining({
                target: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
                targetKey: 'acpBackend:review-bot',
                family: 'configuredAcpBackend',
                providerAgentId: 'customAcp',
                iconAgentId: 'customAcp',
                title: 'Review Bot',
                subtitle: 'review-bot',
            }),
        ]);
    });

    it('omits configured ACP backends disabled by target key', () => {
        const entries = getResolvedBackendCatalogEntries({
            enabledAgentIds: ['claude', 'customAcp'],
            backendEnabledByTargetKey: {
                'acpBackend:review-bot': false,
            },
            acpCatalogSettingsV1: {
                v: 2,
                backends: [
                    {
                        id: 'review-bot',
                        name: 'review-bot',
                        title: 'Review Bot',
                        description: 'Custom review backend',
                        command: 'kiro-cli',
                        args: ['acp', '--agent', 'review'],
                        env: {},
                        transportProfile: 'generic',
                        defaultMode: 'plan',
                        defaultModel: 'sonnet',
                        capabilities: {
                            supportsLoadSession: false,
                            supportsModes: 'unknown',
                            supportsModels: 'unknown',
                            supportsConfigOptions: 'unknown',
                            promptImageSupport: 'unknown',
                        },
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
            },
        });

        expect(entries.map((entry) => entry.targetKey)).toEqual(['agent:claude']);
    });

    it('orders configured ACP backends with built-ins when sentinel collapsing is enabled', () => {
        const entries = getResolvedBackendCatalogEntries({
            enabledAgentIds: ['claude', 'customAcp'],
            collapseConfiguredBackendProviderSentinels: true,
            backendOrderTargetKeys: ['acpBackend:review-bot', 'agent:claude'],
            acpCatalogSettingsV1: {
                v: 2,
                backends: [
                    {
                        id: 'review-bot',
                        name: 'review-bot',
                        title: 'Review Bot',
                        description: 'Custom review backend',
                        command: 'kiro-cli',
                        args: ['acp', '--agent', 'review'],
                        env: {},
                        transportProfile: 'generic',
                        defaultMode: 'plan',
                        defaultModel: 'sonnet',
                        capabilities: {
                            supportsLoadSession: false,
                            supportsModes: 'unknown',
                            supportsModels: 'unknown',
                            supportsConfigOptions: 'unknown',
                            promptImageSupport: 'unknown',
                        },
                        createdAt: 1,
                        updatedAt: 1,
                    },
                ],
            },
        });

        expect(entries.map((entry) => entry.targetKey)).toEqual(['acpBackend:review-bot', 'agent:claude']);
        expect(entries[0]).toEqual(expect.objectContaining({
            family: 'configuredAcpBackend',
            providerAgentId: 'customAcp',
        }));
    });
});
