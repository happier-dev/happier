import { describe, expect, it } from 'vitest';

import {
    getModelOptionsForAgentType,
    getModelOptionsForModes,
    getModelOptionsForSession,
    computeOfferedModelOptionControls,
    computeSessionModelConfigOptionControls,
    getSelectableModelIdsForSession,
    hasDynamicModelListForSession,
    supportsFreeformModelSelectionForSession,
    isModelSelectableForSession,
    readObservedSessionModelOption,
    resolveCanonicalNativeModelSelectionRef,
    resolveSessionModelLabel,
} from './modelOptions';
import { findModelOptionForEffectiveModelId } from './modelOptions';
import type { Metadata } from '@happier-dev/session-core/state';
import { buildBackendTargetKeyV2} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/selection/v1';
import { buildAgentUniverseBackendTargetKey } from '@/agents/catalog/agentUniverse';
import { projectComposerOptionsInputV1 } from '@happier-dev/protocol/embed';

function withMetadata(overrides: Partial<Metadata>): Metadata {
    return {
        path: '/tmp/project',
        host: 'localhost',
        ...overrides,
    };
}

describe('modelOptions', () => {
    it('offers OpenCode effort only for an identified model that advertises it', () => {
        const modelId = 'local/probe';
        const effort = { id: 'reasoning_effort', name: 'Effort', type: 'select' as const, currentValue: null,
            options: [{ value: 'high', name: 'High' }] };
        const modelOptions = getModelOptionsForSession('opencode', null, {
            preflight: { supportsFreeform: false, availableModels: [{ id: modelId, name: 'Probe', modelOptions: [effort] }] },
        });
        const offered = (id: string) => computeOfferedModelOptionControls({
            providerId: 'opencode', modelOptions, modelId: id, optionValues: { reasoning_effort: 'high' },
        });
        expect(offered('default')).toBeNull();
        expect(offered(modelId)).toMatchObject([{ option: { id: 'reasoning_effort' }, effectiveValue: 'high' }]);

        const metadata = withMetadata({
            sessionModelsV1: { v: 1, agentId: 'opencode', updatedAt: 1, currentModelId: 'default',
                availableModels: [{ id: modelId, name: 'Probe', modelOptions: [effort] }] },
        });
        expect(computeSessionModelConfigOptionControls({ agentId: 'opencode', metadata, modelId: 'default' })).toBeNull();
        expect(computeSessionModelConfigOptionControls({ agentId: 'opencode', metadata, modelId }))
            .toMatchObject([{ option: { id: 'reasoning_effort' } }]);
    });

    it('offers the active model’s explicit effort choices before the runtime reports a selected value', () => {
        const effort = {
            id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: null,
            options: [{ value: 'minimal', name: 'Minimal' }, { value: 'low', name: 'Low' }],
        };
        const metadata = projectComposerOptionsInputV1({
            sessionModelsV1: {
                v: 1, agentId: 'muse', updatedAt: 1, currentModelId: 'meta/muse-spark-1.3',
                availableModels: [{ id: 'meta/muse-spark-1.3', name: 'Spark', modelOptions: [effort] }],
            },
        });
        const control = computeSessionModelConfigOptionControls({ agentId: 'muse', metadata, modelId: 'meta/muse-spark-1.3' })?.[0];
        expect(control?.option).toMatchObject(effort);
        expect(control?.effectiveValue).toBeNull();
        expect(control?.isPending).toBe(false);
    });

    it.each([true, false])('keeps global override rules on projected selected-model controls (on=%s)', on => {
        const thinking = { id: 'thinking', name: 'Thinking', type: 'select', currentValue: 'medium',
            options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] };
        const metadata = projectComposerOptionsInputV1({
            sessionModelsV1: { v: 1, agentId: 'codex', updatedAt: 1, currentModelId: 'selected',
                availableModels: [{ id: 'selected', name: 'Selected', modelOptions: [thinking] }] },
            sessionConfigOptionsV1: { v: 1, agentId: 'codex', updatedAt: 1, configOptions: [thinking,
                { id: 'automatic', name: 'Automatic', type: 'boolean', currentValue: String(on),
                    overridesWhenOn: { optionIds: ['thinking'], forcedValue: 'medium' } }] },
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 2, overrides: { thinking: { updatedAt: 2, value: 'high' } } },
        });
        const controls = computeSessionModelConfigOptionControls({ agentId: 'codex', metadata, modelId: 'selected' });
        expect(controls).toHaveLength(1);
        expect(controls?.[0]).toMatchObject({ option: { id: 'thinking' }, effectiveValue: 'high',
            ...(on ? { disabled: true, disabledByOptionName: 'Automatic', overriddenEffectiveValue: 'medium' } : {}) });
        if (!on) expect(controls?.[0]?.disabled).not.toBe(true);
    });
    it('uses only the selected model options and their published valid overrides', () => {
        const metadata = withMetadata({
            sessionModelsV1: {
                v: 1, agentId: 'codex', updatedAt: 1, currentModelId: 'small', availableModels: [
                    { id: 'small', name: 'Small', modelOptions: [{ id: 'thinking', name: 'Thinking', type: 'select', currentValue: 'low',
                        options: [{ value: 'low', name: 'Low' }] }] },
                    { id: 'large', name: 'Large', modelOptions: [{ id: 'thinking', name: 'Thinking', type: 'select', currentValue: 'medium',
                        options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] },
                ],
            },
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 2, overrides: { thinking: { updatedAt: 2, value: 'high' } } },
        });
        const small = computeSessionModelConfigOptionControls({ agentId: 'codex', metadata, modelId: 'small' });
        expect(small).toMatchObject([{ option: { id: 'thinking', options: [{ value: 'low' }] }, effectiveValue: 'low' }]);
        expect(small?.[0]?.requestedValue).toBeUndefined();
        expect(computeSessionModelConfigOptionControls({ agentId: 'codex', metadata, modelId: 'large' }))
            .toMatchObject([{ option: { id: 'thinking' }, requestedValue: 'high', effectiveValue: 'high', isPending: true }]);
        expect(computeSessionModelConfigOptionControls({ agentId: 'codex', metadata, modelId: 'absent' })).toBeNull();
    });
    it('retains the stored model intent resolved through a backend routing reference in the Work autopsy', () => {
        const metadata = withMetadata({ modelSelectionIntentV1: {
            v: 1, updatedAt: 5, selection: {
                agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'retained-model',
            },
        } });
        expect(getModelOptionsForSession('claude', metadata).map(option => option.value)).toContain('retained-model');
    });

    it('reads an unresolved configured Agent container without assigning its retained model intent', () => {
        const metadata = withMetadata({
            modelSelectionIntentV1: { v: 1, updatedAt: 5, selection: {
                agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'foreign',
            } },
        });
        const context = { preflight: { availableModels: [{ id: 'native', name: 'Native' }], supportsFreeform: false } };
        expect(getModelOptionsForSession('custom-acp', metadata, context).map(option => option.value))
            .toEqual(['default', 'native']);
    });

    it('builds the model picker for a session whose stored selection targets another Agent key', () => {
        // The engine popover rebuilt this list and a stale `backend:codex`
        // selection threw into the React tree. It is read as absent instead.
        const metadata = withMetadata({
            modelSelectionIntentV1: {
                v: 1,
                updatedAt: 5,
                selection: { agentTargetKey: 'backend:codex', providerConnectionId: null, modelId: 'gpt-stale' },
            },
        } as Partial<Metadata>);
        const context = {
            preflight: { availableModels: [{ id: 'fresh', name: 'Fresh' }], supportsFreeform: false },
            preflightUpdatedAt: 20,
        };
        expect(getModelOptionsForSession('codex', metadata, context).map((option) => option.value)).toEqual(['default', 'fresh']);
    });

    it('uses one fresh catalog for display, freeform policy and selection admission', () => {
        const metadata = withMetadata({ sessionModelsV1: {
            v: 1, agentId: 'codex', updatedAt: 10, currentModelId: 'old',
            availableModels: [{ id: 'old', name: 'Old' }],
        } });
        const context = {
            preflight: { availableModels: [{ id: 'fresh', name: 'Fresh' }], supportsFreeform: false },
            preflightUpdatedAt: 20,
        };
        expect(getModelOptionsForSession('codex', metadata, context).map((option) => option.value)).toEqual(['default', 'fresh']);
        expect(isModelSelectableForSession('codex', metadata, 'fresh', context)).toBe(true);
        expect(isModelSelectableForSession('codex', metadata, 'old', context)).toBe(false);
        expect(supportsFreeformModelSelectionForSession('pi', null, context)).toBe(false);
        expect(isModelSelectableForSession('pi', null, 'unlisted', context)).toBe(false);
    });

    it('resolves observation freshness and preserves requested selection without resurrecting membership', () => {
        const metadata = withMetadata({ sessionModelsV1: {
            v: 1, agentId: 'claude', updatedAt: 30, currentModelId: 'applied', availableModels: [],
        } });
        const context = {
            preflight: { availableModels: [{ id: 'old', name: 'Old' }], supportsFreeform: true },
            preflightUpdatedAt: 20,
            selectedModelId: 'requested',
        };
        expect(hasDynamicModelListForSession('claude', metadata)).toBe(true);
        expect(getModelOptionsForSession('claude', metadata, context).map((option) => option.value)).toEqual(['default', 'requested']);
        expect(getModelOptionsForSession('claude', metadata, { ...context, preflightUpdatedAt: null }).map((option) => option.value)).toEqual(['default', 'requested']);
        expect(getModelOptionsForSession('claude', null, { ...context, preflightUpdatedAt: null }).map((option) => option.value)).toEqual(['default', 'old', 'requested']);
        expect(getModelOptionsForSession('claude', withMetadata({ sessionModelsV1: { ...metadata.sessionModelsV1!, updatedAt: 0 } })).length).toBeGreaterThan(1);
    });

    it('keeps discovery isolated to its exact target including configured backends', () => {
        const context = {
            preflight: { availableModels: [{ id: 'foreign', name: 'Foreign' }], supportsFreeform: true },
            preflightUpdatedAt: 20,
            currentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'mine', configuredBackendId: 'mine', sourceKind: 'configured' }),
            preflightTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: 'other', configuredBackendId: 'other', sourceKind: 'configured' }),
        };
        expect(getModelOptionsForSession('codex', null, context).map((option) => option.value)).toEqual(['default']);
        expect(isModelSelectableForSession('codex', null, 'foreign', context)).toBe(false);
        const matchingTarget = { ...context, preflightTargetKey: context.currentTargetKey };
        expect(getModelOptionsForSession('codex', null, matchingTarget).map((option) => option.value)).toEqual(['default', 'foreign']);
        expect(isModelSelectableForSession('codex', null, 'foreign', matchingTarget)).toBe(true);
    });

    it('builds generic options for unknown modes', () => {
        const out = getModelOptionsForModes(['gpt-5-low', 'default']);
        expect(out.map((o) => o.value)).toEqual(['gpt-5-low', 'default']);
        expect(out[0].label).toBe('gpt-5-low');
        expect(out[0].description).toBe('');
    });

    it('returns options for agents with configurable model selection', () => {
        const options = getModelOptionsForAgentType('gemini');
        expect(options.map((o) => o.value)).toEqual([
            'default',
            'gemini-2.5-pro',
            'gemini-2.5-flash',
            'gemini-2.5-flash-lite',
            'gemini-3-flash-preview',
            'gemini-3-pro-preview',
            'gemini-3.1-pro-preview',
        ]);
        expect(options.find((option) => option.value === 'gemini-3.1-pro-preview')).toMatchObject({
            value: 'gemini-3.1-pro-preview',
            label: 'Gemini 3.1 Pro Preview',
            description: expect.any(String),
        });
    });

    it('returns a default-only option for selection-capable agents without static lists', () => {
        expect(getModelOptionsForAgentType('qwen').map((o) => o.value)).toEqual(['default']);
        expect(getModelOptionsForAgentType('kimi').map((o) => o.value)).toEqual(['default']);
    });

    it('returns default-only static options for codex so preflight can provide account-specific models', () => {
        expect(getModelOptionsForAgentType('codex').map((o) => o.value)).toEqual(['default']);
    });

    it('includes a curated static list for Claude while still allowing freeform models', () => {
        const options = getModelOptionsForAgentType('claude');
        const values = options.map((o) => o.value);
        expect(values[0]).toBe('default');
        expect(values.length).toBeGreaterThan(1);
        expect(options.find((option) => option.value === 'claude-opus-4-8')).toMatchObject({
            value: 'claude-opus-4-8',
            label: 'Opus 4.8',
            description: expect.any(String),
            modelOptions: expect.arrayContaining([
                expect.objectContaining({
                    id: 'reasoning_effort',
                    currentValue: 'high',
                    options: expect.arrayContaining([
                        expect.objectContaining({ value: 'xhigh' }),
                    ]),
                }),
            ]),
        });
        expect(options.find((option) => option.value === 'claude-opus-4-7')).toMatchObject({
            value: 'claude-opus-4-7',
            label: 'Opus 4.7',
            description: expect.any(String),
            modelOptions: expect.arrayContaining([
                expect.objectContaining({
                    id: 'reasoning_effort',
                    currentValue: 'xhigh',
                    options: expect.arrayContaining([
                        expect.objectContaining({ value: 'xhigh' }),
                    ]),
                }),
            ]),
        });
        expect(options.find((option) => option.value === 'claude-sonnet-4-6')?.extendedContextModelId)
            .toBe('claude-sonnet-4-6[1m]');
    });

    it('prefers ACP session models when present', () => {
        const out = getModelOptionsForSession(
            'opencode',
            withMetadata({
                sessionModelsV1: {
                    v: 1,
                    agentId: 'opencode',
                    updatedAt: 1,
                    currentModelId: 'model-a',
                    availableModels: [
                        { id: 'model-a', name: 'Model A' },
                        { id: 'model-b', name: 'Model B', description: 'Accurate' },
                    ],
                },
            }),
        );

        expect(out.map((o) => o.value)).toEqual(['default', 'model-a', 'model-b']);
        expect(out[1]?.label).toBe('Model A');
        expect(out[2]?.description).toBe('Accurate');
    });

    it('preserves dynamic session model ids, labels, and descriptions from metadata', () => {
        const out = getModelOptionsForSession(
            'codex',
            withMetadata({
                sessionModelsV1: {
                    v: 1,
                    agentId: 'codex',
                    updatedAt: 1,
                    currentModelId: 'gpt-5.4',
                    availableModels: [
                        {
                            id: 'gpt-5.4',
                            name: 'GPT-5.4',
                            description: 'Latest frontier coding model.',
                        },
                    ],
                },
            }),
        );

        expect(out[1]).toEqual({
            value: 'gpt-5.4',
            label: 'GPT-5.4',
            description: 'Latest frontier coding model.',
        });
    });

    it('projects dynamic models for an external Agent without falling back to a bundled catalog', () => {
        const out = getModelOptionsForSession(
            'acme.agent',
            withMetadata({
                sessionModelsV1: {
                    v: 1,
                    agentId: 'acme.agent',
                    updatedAt: 1,
                    currentModelId: 'acme-pro',
                    availableModels: [{ id: 'acme-pro', name: 'Acme Pro', description: 'Plugin-provided.' }],
                },
            }),
        );

        expect(out).toEqual([
            { value: 'default', label: expect.any(String), description: '' },
            { value: 'acme-pro', label: 'Acme Pro', description: 'Plugin-provided.' },
        ]);
        expect(isModelSelectableForSession('acme.agent', withMetadata({
            sessionModelsV1: {
                v: 1,
                agentId: 'acme.agent',
                updatedAt: 1,
                currentModelId: 'acme-pro',
                availableModels: [{ id: 'acme-pro', name: 'Acme Pro' }],
            },
        }), 'acme-pro')).toBe(true);
    });

    it('uses authoritative session membership and capabilities for a probe-enabled Agent', () => {
        const out = getModelOptionsForSession(
            'claude',
            withMetadata({
                sessionModelsV1: {
                    v: 1,
                    agentId: 'claude',
                    updatedAt: 1,
                    currentModelId: 'claude-opus-4-6',
                    availableModels: [
                        { id: 'claude-opus-4-6', name: 'Opus 4.6 (From Session)' },
                        { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6 (From Session)' },
                    ],
                },
            }),
        );

        expect(out.map((option) => option.value)).toEqual([
            'default',
            'claude-opus-4-6',
            'claude-sonnet-4-6',
        ]);
        expect(out.find((option) => option.value === 'claude-opus-4-6')).toMatchObject({
            label: 'Opus 4.6 (From Session)',
        });
        expect(out.find((option) => option.value === 'claude-sonnet-4-6')).toMatchObject({
            label: 'Sonnet 4.6 (From Session)',
        });
    });

    it('names the model id on in-session rows a duplicate label would otherwise make indistinguishable', () => {
        const out = getModelOptionsForSession(
            'claude',
            withMetadata({
                sessionModelsV1: {
                    v: 1,
                    agentId: 'claude',
                    updatedAt: 1,
                    currentModelId: 'claude-opus-4-5-20251101',
                    availableModels: [
                        { id: 'claude-opus-4-5-20251101', name: 'Opus 4.5' },
                        { id: 'claude-opus-4-5', name: 'Opus 4.5' },
                        { id: 'claude-opus-4-6', name: 'Opus 4.6' },
                    ],
                },
            } as unknown as Partial<Metadata>),
        );

        const pinned = out.find((option) => option.value === 'claude-opus-4-5-20251101');
        const alias = out.find((option) => option.value === 'claude-opus-4-5');
        expect(pinned?.label).toBe('Opus 4.5');
        expect(alias?.label).toBe('Opus 4.5');
        expect(pinned?.description).toBe('claude-opus-4-5-20251101');
        expect(alias?.description).toBe('claude-opus-4-5');
        expect(out.find((option) => option.value === 'claude-opus-4-6')?.description)
            .not.toBe('claude-opus-4-6');
    });

    it('treats ACP session models as selectable', () => {
        const metadata = withMetadata({
            sessionModelsV1: {
                v: 1,
                agentId: 'opencode',
                updatedAt: 1,
                currentModelId: 'model-a',
                availableModels: [{ id: 'model-a', name: 'Model A' }],
            },
        });

        expect(isModelSelectableForSession('opencode', metadata, 'model-a')).toBe(true);
        expect(isModelSelectableForSession('opencode', metadata, 'default')).toBe(true);
        // Some providers accept custom model IDs even when a dynamic list is available.
        expect(isModelSelectableForSession('opencode', metadata, 'not-a-model')).toBe(true);
    });

    it('treats static and Gemini-prefixed Gemini models as selectable', () => {
        expect(isModelSelectableForSession('gemini', null, 'gemini-2.5-pro')).toBe(true);
        expect(isModelSelectableForSession('gemini', null, 'models/gemini-3.5-flash')).toBe(true);
        expect(isModelSelectableForSession('gemini', null, 'publishers/google/models/gemini-3.5-flash')).toBe(true);
        expect(isModelSelectableForSession('gemini', null, 'default')).toBe(true);
        expect(isModelSelectableForSession('gemini', null, 'model-a')).toBe(false);
        expect(isModelSelectableForSession('gemini', null, 'gpt-5.5')).toBe(false);
        expect(isModelSelectableForSession('gemini', null, '   ')).toBe(false);
    });

    it('treats Claude models as freeform-selectable when configured', () => {
        expect(isModelSelectableForSession('claude', null, 'claude-3.5-sonnet')).toBe(true);
        expect(isModelSelectableForSession('claude', null, 'default')).toBe(true);
        expect(isModelSelectableForSession('claude', null, '   ')).toBe(false);
    });

    it('adds metadata override model into options for freeform providers when not in static list', () => {
        const out = getModelOptionsForSession(
            'claude',
            withMetadata({
                modelOverrideV1: { v: 1, updatedAt: 100, modelId: 'claude-custom-model' },
            }),
        );

        expect(out.some((option) => option.value === 'claude-custom-model')).toBe(true);
    });

    it('adds a canonical provider-bound selection into options without reading the legacy override field', () => {
        const out = getModelOptionsForSession(
            'claude',
            withMetadata({
                modelSelectionIntentV1: SessionModelSelectionIntentV1Schema.parse({
                    v: 1,
                    updatedAt: 101,
                    selection: {
                        agentTargetKey: buildAgentUniverseBackendTargetKey('claude'),
                        providerConnectionId: 'pc_01J00000000000000000000000',
                        modelId: 'provider-custom-model',
                    },
                }),
            }),
        );

        expect(out.some((option) => option.value === 'provider-custom-model')).toBe(true);
    });

    it('appends a selected custom model after the authoritative dynamic catalog', () => {
        const sessionModelsV1 = {
            v: 1 as const,
            agentId: 'claude',
            updatedAt: 1,
            currentModelId: 'claude-sonnet-4-6',
            availableModels: [
                { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6 (From Session)' },
            ],
        };
        const baselineValues = getModelOptionsForSession(
            'claude',
            withMetadata({ sessionModelsV1 }),
        ).map((option) => option.value);
        const out = getModelOptionsForSession('claude', withMetadata({
            sessionModelsV1,
            modelOverrideV1: { v: 1, updatedAt: 100, modelId: 'claude-custom-model' },
        }));

        expect(out.map((option) => option.value)).toEqual([
            ...baselineValues,
            'claude-custom-model',
        ]);
    });

    it('lists no row of the Agent’s own for a model that runs through a Provider', () => {
        const metadata = withMetadata({
            sessionModelsV1: { v: 1, agentId: 'opencode', updatedAt: 1, currentModelId: 'big-pickle',
                availableModels: [{ id: 'big-pickle', name: 'Big Pickle' }] },
            modelSelectionIntentV1: SessionModelSelectionIntentV1Schema.parse({ v: 1, updatedAt: 100, selection: {
                agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: 'pc_local', modelId: 'local-model' } }),
        });
        const values = (context: Parameters<typeof getModelOptionsForSession>[2]) =>
            getModelOptionsForSession('opencode', metadata, context).map((option) => option.value);
        expect(values({ selectedModelId: null })).toEqual(['default', 'big-pickle']);
        // A model of the Agent's own that its catalog no longer lists stays visible while it is selected.
        expect(values({ selectedModelId: 'own-unlisted' })).toEqual(['default', 'big-pickle', 'own-unlisted']);
    });

    it('derives selectable ids from the same authoritative session model policy', () => {
        const metadata = withMetadata({
            sessionModelsV1: {
                v: 1,
                agentId: 'gemini',
                updatedAt: 1,
                currentModelId: 'gemini-2.5-flash',
                availableModels: [
                    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash (From Session)' },
                ],
            },
            modelOverrideV1: { v: 1, updatedAt: 100, modelId: 'gemini-custom-model' },
        });

        expect(getSelectableModelIdsForSession('claude', metadata))
            .toEqual(getModelOptionsForSession('claude', metadata).map((option) => option.value));
    });

    it('adds metadata override model into options for Gemini when freeform is enabled', () => {
        const out = getModelOptionsForSession(
            'gemini',
            withMetadata({
                modelOverrideV1: { v: 1, updatedAt: 100, modelId: 'gemini-custom-model' },
            }),
        );

        expect(out.some((option) => option.value === 'gemini-custom-model')).toBe(true);
    });

    it('preserves explicit requested intent independently of custom-model admission rules', () => {
        const out = getModelOptionsForSession(
            'gemini',
            withMetadata({
                modelOverrideV1: { v: 1, updatedAt: 100, modelId: 'gpt-5.5' },
            }),
        );

        expect(out.some((option) => option.value === 'gpt-5.5')).toBe(true);
        expect(isModelSelectableForSession('gemini', null, 'gpt-5.5')).toBe(false);
    });

    it('falls back to static options when dynamic list provider does not match agent', () => {
        const out = getModelOptionsForSession(
            'opencode',
            withMetadata({
                sessionModelsV1: {
                    v: 1,
                    agentId: 'claude',
                    updatedAt: 1,
                    currentModelId: 'model-a',
                    availableModels: [{ id: 'model-a', name: 'Model A' }],
                },
            }),
        );

        expect(out.map((option) => option.value)).toEqual(['default']);
    });

    it('detects dynamic list support only for matching provider metadata', () => {
        expect(
            hasDynamicModelListForSession(
                'opencode',
                withMetadata({
                    sessionModelsV1: {
                        v: 1,
                        agentId: 'opencode',
                        updatedAt: 1,
                        currentModelId: 'model-a',
                        availableModels: [{ id: 'model-a', name: 'Model A' }],
                    },
                }),
            ),
        ).toBe(true);

        expect(
            hasDynamicModelListForSession(
                'opencode',
                withMetadata({
                    sessionModelsV1: {
                        v: 1,
                        agentId: 'gemini',
                        updatedAt: 1,
                        currentModelId: 'model-a',
                        availableModels: [{ id: 'model-a', name: 'Model A' }],
                    },
                }),
            ),
        ).toBe(false);
    });

    it.each([
        ['claude', true],
        ['gemini', false],
    ] as const)('recognizes the bundled %s Agent dynamic model policy', (agentId, supported) => {
        expect(
            hasDynamicModelListForSession(
                agentId,
                withMetadata({
                    sessionModelsV1: {
                        v: 1,
                        agentId,
                        updatedAt: 1,
                        currentModelId: 'model-a',
                        availableModels: [{ id: 'model-a', name: 'Model A' }],
                    },
                }),
            ),
        ).toBe(supported);
    });

    it('uses live session models for a bundled agent with no static model facts', () => {
        const metadata = withMetadata({
            sessionModelsV1: {
                v: 1,
                agentId: 'antigravity',
                updatedAt: 1,
                currentModelId: 'negotiated-model',
                availableModels: [{ id: 'negotiated-model', name: 'Negotiated model' }],
            },
        });

        expect(hasDynamicModelListForSession('antigravity', metadata)).toBe(true);
        expect(getModelOptionsForSession('antigravity', metadata)).toEqual([
            expect.objectContaining({ value: 'default' }),
            expect.objectContaining({ value: 'negotiated-model', label: 'Negotiated model' }),
        ]);
    });

    it('falls back to legacy ACP session models when canonical key is absent', () => {
        const out = getModelOptionsForSession(
            'opencode',
            withMetadata({
                acpSessionModelsV1: {
                    v: 1,
                    agentId: 'opencode',
                    updatedAt: 1,
                    currentModelId: 'model-a',
                    availableModels: [{ id: 'model-a', name: 'Model A' }],
                },
            }),
        );

        expect(out.map((o) => o.value)).toEqual(['default', 'model-a']);
    });
});

describe('findModelOptionForEffectiveModelId', () => {
    const options = [
        { value: 'default', label: 'Default', description: '' },
        {
            value: 'claude-sonnet-4-6',
            label: 'Sonnet 4.6',
            description: 'Balanced',
            extendedContextModelId: 'claude-sonnet-4-6[1m]',
        },
        { value: 'claude-fable-5', label: 'Fable 5', description: 'Newest' },
    ] as any;

    it('matches an exact model id', () => {
        expect(findModelOptionForEffectiveModelId(options, 'claude-fable-5')?.value).toBe('claude-fable-5');
    });

    it('matches an explicitly declared extended-context id to its base model option', () => {
        expect(findModelOptionForEffectiveModelId(options, 'claude-sonnet-4-6[1m]')?.value).toBe('claude-sonnet-4-6');
    });

    it('does not infer undeclared bracket variants', () => {
        expect(findModelOptionForEffectiveModelId(options, 'claude-fable-5[preview]')).toBeNull();
    });

    it('matches an unqualified model id only when one provider-qualified option owns it', () => {
        const qualifiedOptions = [
            ...options,
            { value: 'openai-codex/gpt-5.6-luna', label: 'Luna', description: 'Codex' },
        ];

        expect(findModelOptionForEffectiveModelId(qualifiedOptions, 'gpt-5.6-luna')?.value)
            .toBe('openai-codex/gpt-5.6-luna');

        const ambiguous = [
            ...qualifiedOptions,
            { value: 'openai/gpt-5.6-luna', label: 'Luna', description: 'OpenAI' },
        ];
        expect(findModelOptionForEffectiveModelId(ambiguous, 'gpt-5.6-luna')).toBeNull();
    });

    it('returns null when nothing matches', () => {
        expect(findModelOptionForEffectiveModelId(options, 'gpt-5')).toBeNull();
        expect(findModelOptionForEffectiveModelId(options, 'private-custom-model')).toBeNull();
        expect(findModelOptionForEffectiveModelId(options, '')).toBeNull();
    });
});

describe('resolveCanonicalNativeModelSelectionRef', () => {
    it('projects only a unique native alias and preserves ambiguous and Provider-bound identities', () => {
        const options = [
            { value: 'openai-codex/gpt-5.6-luna' },
            { value: 'openai/gpt-shared' },
            { value: 'openai-codex/gpt-shared' },
        ];
        const nativeAlias = {
            agentTargetKey: 'agent:happier.agent.pi/pi',
            providerConnectionId: null,
            modelId: 'gpt-5.6-luna',
        };
        expect(resolveCanonicalNativeModelSelectionRef(options, nativeAlias)).toEqual({
            ...nativeAlias,
            modelId: 'openai-codex/gpt-5.6-luna',
        });

        const ambiguous = { ...nativeAlias, modelId: 'gpt-shared' };
        expect(resolveCanonicalNativeModelSelectionRef(options, ambiguous)).toBe(ambiguous);

        const providerBound = {
            ...nativeAlias,
            providerConnectionId: 'pc_openai',
        };
        expect(resolveCanonicalNativeModelSelectionRef(options, providerBound)).toBe(providerBound);
    });
});

describe('readObservedSessionModelOption', () => {
    it('gives the running model the same settings whether or not the Agent offers a list', () => {
        const model = { id: 'running', name: 'Running', modelOptions: [
            { id: 'fast', name: 'Fast', type: 'boolean', currentValue: true },
        ] };
        const catalog = { v: 1 as const, agentId: 'codex', updatedAt: 1, currentModelId: 'running' };
        const offered = getModelOptionsForSession('codex', withMetadata({ sessionModelsV1: { ...catalog, availableModels: [model] } }));
        const observed = readObservedSessionModelOption('codex',
            withMetadata({ sessionModelsV1: { ...catalog, availableModels: [], currentModel: model } }), 'running');

        expect(observed?.modelOptions).toEqual([{ id: 'fast', name: 'Fast', type: 'boolean', currentValue: 'true' }]);
        expect(observed?.modelOptions).toEqual(offered.find(option => option.value === 'running')?.modelOptions);
    });
});

describe('resolveSessionModelLabel', () => {
    it('names an Agent model by its catalog title and says nothing for an id the catalog does not know', () => {
        const metadata = withMetadata({});
        expect(resolveSessionModelLabel('claude', metadata, 'claude-haiku-4-5')).toBe('Haiku 4.5');
        expect(resolveSessionModelLabel('claude', metadata, 'not-a-catalog-model')).toBeNull();
    });
});
