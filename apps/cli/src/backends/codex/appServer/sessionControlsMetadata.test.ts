import { describe, expect, it, vi } from 'vitest';

import {
    SESSION_CONFIG_OPTIONS_STATE_KEY,
    SESSION_MODELS_STATE_KEY,
    SESSION_MODES_STATE_KEY,
} from '@happier-dev/agents';

import {
    publishCodexAppServerSessionControlsMetadata,
    publishCodexAppServerRuntimeModelContextWindowMetadata,
    readCodexAppServerSessionControls,
    resolveCodexAppServerCollaborationModeSelection,
} from './sessionControlsMetadata';

type MutableMetadata = Record<string, unknown>;

function createSessionHarness(initialMetadata: MutableMetadata = {}): Readonly<{
    session: { updateMetadata: ReturnType<typeof vi.fn> };
    getMetadata: () => MutableMetadata;
}> {
    let metadata: MutableMetadata = { ...initialMetadata };
    return {
        session: {
            updateMetadata: vi.fn((updater: (current: MutableMetadata) => MutableMetadata) => {
                metadata = updater(metadata);
            }),
        },
        getMetadata: () => metadata,
    };
}

describe('publishCodexAppServerSessionControlsMetadata', () => {
    it('drops a completed projection when its runtime attachment is no longer current', async () => {
        let resolveModels!: (value: unknown) => void;
        const models = new Promise<unknown>((resolve) => {
            resolveModels = resolve;
        });
        const client = {
            request: async (method: string) => {
                if (method === 'collaborationMode/list') return [];
                if (method === 'model/list') return await models;
                throw new Error(`Unexpected method: ${method}`);
            },
        };
        const { session } = createSessionHarness();
        let isCurrent = true;

        const publication = publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            shouldPublish: () => isCurrent,
        });
        isCurrent = false;
        resolveModels([]);
        await publication;

        expect(session.updateMetadata).not.toHaveBeenCalled();
    });

    it('still publishes model-scoped options when collaborationMode/list is unavailable', async () => {
        const client = {
            request: async (method: string) => {
                if (method === 'collaborationMode/list') {
                    throw new Error('collaborationMode/list requires experimentalApi capability');
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.4',
                                displayName: 'gpt-5.4',
                                description: 'Latest frontier agentic coding model.',
                                isDefault: true,
                                supportedReasoningEfforts: [
                                    { reasoningEffort: 'low', description: 'Fast responses with lighter reasoning' },
                                    { reasoningEffort: 'medium', description: 'Balances speed and reasoning depth for everyday tasks' },
                                    { reasoningEffort: 'high', description: 'Greater reasoning depth for complex problems' },
                                ],
                                defaultReasoningEffort: 'medium',
                            },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            },
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 1000,
            authMethod: null,
            currentModelId: 'gpt-5.4',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 1000,
            currentModelId: 'gpt-5.4',
            availableModels: [
                {
                    id: 'gpt-5.4',
                    name: 'GPT 5.4',
                    description: 'Latest frontier agentic coding model.',
                    modelOptions: [
                        {
                            id: 'reasoning_effort',
                            name: 'Thinking',
                            type: 'select',
                            currentValue: 'medium',
                            options: [
                                { value: 'low', name: 'Low', description: 'Fast responses with lighter reasoning' },
                                { value: 'medium', name: 'Medium', description: 'Balances speed and reasoning depth for everyday tasks' },
                                { value: 'high', name: 'High', description: 'Greater reasoning depth for complex problems' },
                            ],
                        },
                    ],
                },
            ],
        });
    });

    it('preserves model context window metadata from model/list when provided', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return {
                        data: [{ name: 'Default', mode: 'default', reasoning_effort: null }],
                    };
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.4',
                                displayName: 'GPT-5.4',
                                contextWindow: 400_000,
                                isDefault: true,
                                additionalSpeedTiers: ['fast'],
                            },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 778,
            authMethod: 'oauth_cli',
            currentModelId: 'gpt-5.4',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 778,
            currentModelId: 'gpt-5.4',
            availableModels: [
                {
                    id: 'gpt-5.4',
                    name: 'GPT 5.4',
                    contextWindowTokens: 400_000,
                    modelOptions: [
                        {
                            id: 'service_tier',
                            name: 'Speed',
                            type: 'select',
                            currentValue: 'standard',
                            options: [
                                { value: 'standard', name: 'Standard' },
                                { value: 'fast', name: 'Fast' },
                            ],
                        },
                    ],
                },
            ],
        });
    });

    it('includes Speed for GPT 5.5 when Codex app-server auth supports it', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return { data: [] };
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.5',
                                displayName: 'GPT-5.5',
                                isDefault: true,
                                additionalSpeedTiers: ['fast'],
                            },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 779,
            authMethod: 'oauth_cli',
            currentModelId: 'gpt-5.5',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toMatchObject({
            availableModels: [
                {
                    id: 'gpt-5.5',
                    modelOptions: [
                        {
                            id: 'service_tier',
                            name: 'Speed',
                            currentValue: 'standard',
                        },
                    ],
                },
            ],
        });
    });

    it('includes Speed for GPT 5.6 Sol when model/list advertises the Fast service tier', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return { data: [] };
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.6-sol',
                                displayName: 'GPT-5.6-Sol',
                                isDefault: true,
                                serviceTiers: [
                                    {
                                        id: 'priority',
                                        name: 'Fast',
                                        description: '1.5x speed, increased usage',
                                    },
                                ],
                            },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 780,
            authMethod: 'oauth_cli',
            currentModelId: 'gpt-5.6-sol',
            currentServiceTier: 'priority',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toMatchObject({
            availableModels: [
                {
                    id: 'gpt-5.6-sol',
                    modelOptions: [
                        {
                            id: 'service_tier',
                            name: 'Speed',
                            currentValue: 'fast',
                        },
                    ],
                },
            ],
        });
    });

    it('accepts snake_case reasoning effort fields from model/list', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return {
                        data: [{ name: 'Default', mode: 'default', reasoning_effort: null }],
                    };
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.4',
                                displayName: 'GPT-5.4',
                                isDefault: true,
                                additional_speed_tiers: ['fast'],
                                supported_reasoning_efforts: [
                                    { reasoning_effort: 'medium', description: 'Balanced' },
                                    { reasoning_effort: 'high', description: 'Deep' },
                                ],
                                default_reasoning_effort: 'high',
                            },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 777,
            authMethod: 'oauth_cli',
            currentModelId: 'gpt-5.4',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 777,
            currentModelId: 'gpt-5.4',
            availableModels: [
                {
                    id: 'gpt-5.4',
                    name: 'GPT 5.4',
                    modelOptions: [
                        {
                            id: 'reasoning_effort',
                            name: 'Thinking',
                            type: 'select',
                            currentValue: 'high',
                            options: [
                                { value: 'medium', name: 'Medium', description: 'Balanced' },
                                { value: 'high', name: 'High', description: 'Deep' },
                            ],
                        },
                        {
                            id: 'service_tier',
                            name: 'Speed',
                            type: 'select',
                            currentValue: 'standard',
                            options: [
                                { value: 'standard', name: 'Standard' },
                                { value: 'fast', name: 'Fast' },
                            ],
                        },
                    ],
                },
            ],
        });
    });

    it('accepts JSON-RPC result wrappers from model/list', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return {
                        result: {
                            data: [{ name: 'Default', mode: 'default', reasoning_effort: null }],
                        },
                    };
                }
                if (method === 'model/list') {
                    return {
                        result: {
                            data: [
                                {
                                    id: 'gpt-5.4',
                                    displayName: 'GPT-5.4',
                                    isDefault: true,
                                    additionalSpeedTiers: ['fast'],
                                    supported_reasoning_efforts: [
                                        { reasoning_effort: 'medium', description: 'Balanced' },
                                        { reasoning_effort: 'high', description: 'Deep' },
                                    ],
                                    default_reasoning_effort: 'high',
                                },
                            ],
                        },
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 778,
            authMethod: 'oauth_cli',
            currentModelId: 'gpt-5.4',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 778,
            currentModelId: 'gpt-5.4',
            availableModels: [
                {
                    id: 'gpt-5.4',
                    name: 'GPT 5.4',
                    modelOptions: [
                        {
                            id: 'reasoning_effort',
                            name: 'Thinking',
                            type: 'select',
                            currentValue: 'high',
                            options: [
                                { value: 'medium', name: 'Medium', description: 'Balanced' },
                                { value: 'high', name: 'High', description: 'Deep' },
                            ],
                        },
                        {
                            id: 'service_tier',
                            name: 'Speed',
                            type: 'select',
                            currentValue: 'standard',
                            options: [
                                { value: 'standard', name: 'Standard' },
                                { value: 'fast', name: 'Fast' },
                            ],
                        },
                    ],
                },
            ],
        });
    });

    it('publishes generic session modes and rich model metadata with model-scoped options', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return {
                        data: [
                            { name: 'Default', mode: 'default', reasoning_effort: null },
                            { name: 'Plan', mode: 'plan', reasoning_effort: 'medium' },
                        ],
                    };
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.4',
                                displayName: 'GPT-5.4',
                                description: 'Latest default',
                                isDefault: true,
                                serviceTiers: [{ id: 'priority', name: 'Fast' }],
                                supportedReasoningEfforts: [
                                    { reasoningEffort: 'low', description: 'Fast responses with lighter reasoning' },
                                    { reasoningEffort: 'medium', description: 'Balances speed and reasoning depth for everyday tasks' },
                                    { reasoningEffort: 'high', description: 'Greater reasoning depth for complex problems' },
                                    { reasoningEffort: 'xhigh', description: 'Extra high reasoning depth for complex problems' },
                                    { reasoningEffort: 'max', description: 'Maximum reasoning depth for hardest problems' },
                                ],
                                defaultReasoningEffort: 'medium',
                            },
                            {
                                id: 'gpt-4.1',
                                displayName: 'GPT-4.1',
                                supportedReasoningEfforts: [
                                    { reasoningEffort: 'low', description: 'Fast responses with lighter reasoning' },
                                    { reasoningEffort: 'medium', description: 'Balances speed and reasoning depth for everyday tasks' },
                                ],
                                defaultReasoningEffort: 'low',
                            },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 123,
            authMethod: 'oauth_cli',
            currentModeId: 'plan',
            currentModelId: 'gpt-5.4',
            currentServiceTier: 'fast',
        });

        expect(client.request).toHaveBeenCalledTimes(2);
        expect(client.request).toHaveBeenCalledWith('collaborationMode/list', {});
        expect(client.request).toHaveBeenCalledWith('model/list', {});
        expect(getMetadata()).toMatchObject({
            [SESSION_MODES_STATE_KEY]: {
                v: 1,
                provider: 'codex',
                updatedAt: 123,
                currentModeId: 'plan',
                availableModes: [
                    { id: 'default', name: 'Default' },
                    { id: 'plan', name: 'Plan', description: 'Think first' },
                ],
            },
            [SESSION_MODELS_STATE_KEY]: {
                v: 1,
                provider: 'codex',
                updatedAt: 123,
                currentModelId: 'gpt-5.4',
                availableModels: [
                    {
                        id: 'gpt-5.4',
                        name: 'GPT 5.4',
                        description: 'Latest default',
                        modelOptions: [
                            {
                                id: 'reasoning_effort',
                                name: 'Thinking',
                                type: 'select',
                                currentValue: 'medium',
                                options: [
                                    { value: 'low', name: 'Low' },
                                    { value: 'medium', name: 'Medium' },
                                    { value: 'high', name: 'High' },
                                    { value: 'xhigh', name: 'XHigh' },
                                    { value: 'max', name: 'Max' },
                                ],
                            },
                            {
                                id: 'service_tier',
                                name: 'Speed',
                                type: 'select',
                                currentValue: 'fast',
                                options: [
                                    { value: 'standard', name: 'Standard' },
                                    { value: 'fast', name: 'Fast' },
                                ],
                            },
                        ],
                    },
                    {
                        id: 'gpt-4.1',
                        name: 'GPT 4.1',
                        modelOptions: [
                            {
                                id: 'reasoning_effort',
                                name: 'Thinking',
                                type: 'select',
                                currentValue: 'low',
                                options: [
                                    { value: 'low', name: 'Low' },
                                    { value: 'medium', name: 'Medium' },
                                ],
                            },
                        ],
                    },
                ],
            },
            [SESSION_CONFIG_OPTIONS_STATE_KEY]: {
                v: 1,
                provider: 'codex',
                updatedAt: 123,
                configOptions: [],
            },
        });
    });

    it('omits Fast model options when the current auth is ineligible', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return [{ name: 'Default', mode: 'default', reasoning_effort: null }];
                }
                if (method === 'model/list') {
                    return [{
                        id: 'gpt-5.4',
                        displayName: 'GPT-5.4',
                        isDefault: true,
                        serviceTiers: [{ id: 'priority', name: 'Fast' }],
                        supportedReasoningEfforts: [
                            { reasoningEffort: 'low', description: 'Fast responses with lighter reasoning' },
                            { reasoningEffort: 'medium', description: 'Balances speed and reasoning depth for everyday tasks' },
                            { reasoningEffort: 'high', description: 'Greater reasoning depth for complex problems' },
                        ],
                        defaultReasoningEffort: 'medium',
                    }];
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness({
            [SESSION_CONFIG_OPTIONS_STATE_KEY]: {
                v: 1,
                provider: 'codex',
                updatedAt: 1,
                configOptions: [{ id: 'service_tier', name: 'Speed', type: 'select', currentValue: 'fast' }],
            },
        });

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 456,
            authMethod: 'api_key_env',
            currentModelId: 'gpt-5.4',
            currentServiceTier: 'fast',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 456,
            currentModelId: 'gpt-5.4',
            availableModels: [{
                id: 'gpt-5.4',
                name: 'GPT 5.4',
                modelOptions: [{
                    id: 'reasoning_effort',
                    name: 'Thinking',
                    type: 'select',
                    currentValue: 'medium',
                    options: [
                        { value: 'low', name: 'Low', description: 'Fast responses with lighter reasoning' },
                        { value: 'medium', name: 'Medium', description: 'Balances speed and reasoning depth for everyday tasks' },
                        { value: 'high', name: 'High', description: 'Greater reasoning depth for complex problems' },
                    ],
                }],
            }],
        });
        expect(getMetadata()[SESSION_CONFIG_OPTIONS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 456,
            configOptions: [],
        });
    });

    it('clears model membership after a successful empty model list while retaining failed mode observations', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return { items: [{ name: 'Missing mode' }] };
                }
                if (method === 'model/list') {
                    return { data: [] };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const seedMetadata = {
            [SESSION_MODES_STATE_KEY]: {
                v: 1,
                provider: 'codex',
                updatedAt: 1,
                currentModeId: 'default',
                availableModes: [{ id: 'default', name: 'Default' }],
            },
            [SESSION_MODELS_STATE_KEY]: {
                v: 1,
                provider: 'codex',
                updatedAt: 1,
                currentModelId: 'gpt-5.4',
                availableModels: [{ id: 'gpt-5.4', name: 'GPT 5.4' }],
            },
            [SESSION_CONFIG_OPTIONS_STATE_KEY]: {
                v: 1,
                provider: 'codex',
                updatedAt: 1,
                configOptions: [{ id: 'some', name: 'Some', type: 'string', currentValue: 'x' }],
            },
        };
        const { session, getMetadata } = createSessionHarness(seedMetadata);

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 789,
            authMethod: 'oauth_cli',
        });

        expect(getMetadata()[SESSION_MODES_STATE_KEY]).toEqual(seedMetadata[SESSION_MODES_STATE_KEY]);
        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toMatchObject({ updatedAt: 789, availableModels: [] });
        expect(getMetadata()[SESSION_CONFIG_OPTIONS_STATE_KEY]).toMatchObject({ updatedAt: 789, configOptions: [] });
    });

    it.each(['rejected', 'malformed'] as const)('distinguishes a %s model observation from successful empty discovery', async (failure) => {
        const previous = { v: 1, provider: 'codex', updatedAt: 10, currentModelId: 'known', availableModels: [{ id: 'known', name: 'Known' }] };
        const { session, getMetadata } = createSessionHarness({ [SESSION_MODELS_STATE_KEY]: previous });
        const client = { request: async (method: string) => {
            if (method !== 'model/list') return [];
            if (failure === 'rejected') throw new Error('provider unavailable');
            return { unexpected: [] };
        } };
        expect(await readCodexAppServerSessionControls({ client })).toMatchObject({ modelsObserved: false });
        await publishCodexAppServerSessionControlsMetadata({ client, session, updatedAt: 50 });
        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual(previous);
    });

    it('does not renew catalog freshness when current model telemetry changes', async () => {
        const previous = { v: 1, provider: 'codex', updatedAt: 10, currentModelId: 'known', availableModels: [{ id: 'known', name: 'Known' }] };
        const { session, getMetadata } = createSessionHarness({ [SESSION_MODELS_STATE_KEY]: previous });
        await publishCodexAppServerRuntimeModelContextWindowMetadata({ session, updatedAt: 50, currentModelId: 'known', contextWindowTokens: 100000 });
        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toMatchObject({ updatedAt: 10, currentModelId: 'known', availableModels: [{ id: 'known', contextWindowTokens: 100000 }] });
    });

    it('prefers the provider default mode id when the collaboration mode list omits explicit current markers', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return {
                        data: [
                            { id: 'plan', name: 'Plan', mode: 'plan' },
                            { id: 'default', name: 'Default', mode: 'default' },
                        ],
                    };
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.4',
                                displayName: 'GPT-5.4',
                                isDefault: true,
                                serviceTiers: [{ id: 'priority', name: 'Fast' }],
                            },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 900,
            authMethod: 'oauth_cli',
            currentModeId: null,
            currentModelId: 'gpt-5.4',
        });

        expect(getMetadata()[SESSION_MODES_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 900,
            currentModeId: 'default',
            availableModes: [
                { id: 'plan', name: 'Plan', description: 'Think first' },
                { id: 'default', name: 'Default' },
            ],
        });
        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 900,
            currentModelId: 'gpt-5.4',
            availableModels: [
                {
                    id: 'gpt-5.4',
                    name: 'GPT 5.4',
                    modelOptions: [
                        {
                            id: 'service_tier',
                            name: 'Speed',
                            type: 'select',
                            currentValue: 'standard',
                            options: [
                                { value: 'standard', name: 'Standard' },
                                { value: 'fast', name: 'Fast' },
                            ],
                        },
                    ],
                },
            ],
        });
    });

    it('normalizes Codex app-server model display names into user-facing labels', async () => {
        const client = {
            request: vi.fn(async (method: string) => {
                if (method === 'collaborationMode/list') {
                    return {
                        data: [
                            { id: 'default', name: 'Default', mode: 'default' },
                        ],
                    };
                }
                if (method === 'model/list') {
                    return {
                        data: [
                            {
                                id: 'gpt-5.4',
                                displayName: 'gpt-5.4',
                                isDefault: true,
                                serviceTiers: [{ id: 'priority', name: 'Fast' }],
                            },
                            { id: 'gpt-5.4-mini', displayName: 'GPT-5.4-Mini' },
                            { id: 'gpt-5.3-codex', displayName: 'gpt-5.3-codex' },
                        ],
                    };
                }
                throw new Error(`Unexpected method: ${method}`);
            }),
        };
        const { session, getMetadata } = createSessionHarness();

        await publishCodexAppServerSessionControlsMetadata({
            client,
            session,
            provider: 'codex',
            updatedAt: 901,
            authMethod: 'oauth_cli',
            currentModeId: null,
            currentModelId: 'gpt-5.4',
        });

        expect(getMetadata()[SESSION_MODELS_STATE_KEY]).toEqual({
            v: 1,
            provider: 'codex',
            updatedAt: 901,
            currentModelId: 'gpt-5.4',
            availableModels: [
                {
                    id: 'gpt-5.4',
                    name: 'GPT 5.4',
                    modelOptions: [
                        {
                            id: 'service_tier',
                            name: 'Speed',
                            type: 'select',
                            currentValue: 'standard',
                            options: [
                                { value: 'standard', name: 'Standard' },
                                { value: 'fast', name: 'Fast' },
                            ],
                        },
                    ],
                },
                {
                    id: 'gpt-5.4-mini',
                    name: 'GPT 5.4 Mini',
                },
                {
                    id: 'gpt-5.3-codex',
                    name: 'GPT 5.3 Codex',
                },
            ],
        });
    });

    it('resolves collaboration mode selection with the provider default model when currentModelId is missing', () => {
        const selection = resolveCodexAppServerCollaborationModeSelection({
            modesResponse: {
                data: [
                    { name: 'Plan', mode: 'plan', reasoning_effort: 'medium', model: null },
                    { name: 'Default', mode: 'default', reasoning_effort: null, model: null },
                ],
            },
            modelsResponse: {
                data: [
                    { id: 'gpt-5.4', displayName: 'GPT-5.4', isDefault: true },
                    { id: 'gpt-5.4-mini', displayName: 'GPT-5.4 Mini' },
                ],
            },
            modeId: 'plan',
            currentModelId: null,
        });

        expect(selection).toEqual({
            modeId: 'plan',
            payload: {
                mode: 'plan',
                settings: {
                    model: 'gpt-5.4',
                    reasoning_effort: 'medium',
                    developer_instructions: null,
                },
            },
        });
    });
});
