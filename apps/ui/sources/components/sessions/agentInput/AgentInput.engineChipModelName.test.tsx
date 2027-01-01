import * as React from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { teamCredentialCatalogEntryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createProviderModelProjectionFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { projectComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { resolveSessionComposerState } from '@/components/sessions/authoring/context/resolveSessionComposerState';
import { readSessionOptionValues } from '@/sync/domains/models/modelOptions';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';

// Native, font/theme and icon adapters are the platform boundaries; the chip's naming is real.
installAgentInputCommonModuleMocks();
vi.mock('expo-image', () => ({ Image: () => null }));
vi.mock('expo-crypto', async () => ({
    ...await import('@/platform/cryptoRandom.node'),
    ...await import('@/platform/randomUUID.node'),
}));

beforeAll(async () => { await import('./AgentInput'); }, 600_000);

const agentTargetKey = 'agent:happier.agent.codex/codex';
const defaultOnly = [{ value: 'default', label: 'Default', description: '' }];

function providerPresentation(failed: boolean) {
    return {
        agentTargetKey, declarationContext: { kind: 'account' as const }, nativeModels: [], providerGroups: [],
        hiddenNativeModelKeys: new Set<string>(), providerProjectionAuthoritative: false, providerProjectionFailed: failed,
        selected: { agentTargetKey, providerConnectionId: 'pc_work', modelId: 'openrouter/free' },
        fallbackLabel: 'Unavailable', fieldLabel: 'Model',
    };
}

async function composer(props: Readonly<Record<string, unknown>>) {
    const { AgentInput } = await import('./AgentInput');
    return <AgentInput value="" placeholder="Message" onChangeText={() => undefined}
        onSend={() => undefined} autocompleteKinds={[]} autocompleteSuggestions={async () => []} voiceAffordance="none"
        agentType="codex" permissionMode="default" onPermissionModeChange={() => undefined}
        onModelModeChange={() => undefined} agentPickerOptions={[{ key: 'codex', title: 'Codex', onSelect: () => undefined } as never]}
        modelMode="gpt-6-luna" modelOptionsOverride={defaultOnly} {...props} />;
}

function readChipName(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const chip = screen.findHostByTestId('agent-input-agent-chip');
    return chip?.props.accessibilityLabel ?? chip?.props['aria-label'];
}

async function chipName(props: Readonly<Record<string, unknown>>) {
    return readChipName(await renderScreen(await composer(props)));
}

describe('AgentInput engine chip model name', () => {
    it('names Cursor on the engine chip while the retained cloud Session uses the vendor default', async () => {
        const metadata = {
            path: '', host: '', flavor: 'cursor',
            runtimeDescriptorV1: { v: 1 as const, agentId: 'cursor', agent: { source: 'cloud' as const, providerSessionId: 'cursor-session' } },
        };
        const { modelMode } = resolveSessionComposerState({
            snapshot: { agentId: 'cursor', modelId: null, modelUpdatedAt: null, directory: '', permissionMode: 'default', profileId: null },
            session: createSessionFixture({ metadata }),
        });
        expect(await chipName({
            agentType: 'cursor',
            agentPickerOptions: [{ key: 'cursor', title: 'Cursor', onSelect: () => undefined }],
            modelMode, metadata,
        })).toBe('Cursor');
    });

    it('lets the catalog name the model when it holds it', async () => {
        expect(await chipName({
            modelOptionsOverride: [{ value: 'gpt-6-luna', label: 'GPT-6-Luna', description: '' }],
            modelOptionsOverrideProbe: { phase: 'loading', namesPending: true, retainedModelName: () => 'Older name' },
        })).toBe('GPT-6-Luna');
    });

    it.each([
        [undefined, 'high', false, 'GPT-6-Luna'],
        [undefined, 'high', true, 'GPT-6-Luna'],
        ['high', 'high', true, 'GPT-6-Luna · High'],
        ['low', 'high', true, 'GPT-6-Luna · High'],
        ['low', null, true, 'GPT-6-Luna'],
        ['low', null, false, 'GPT-6-Luna · Low'],
    ])('names the running effort for a chosen option (%s, applied=%s, active=%s)', async (chosenEffort, appliedEffort, sessionActive, label) => {
        const effort = { id: 'reasoning_effort', name: 'Reasoning effort', type: 'select', currentValue: 'low',
            options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] };
        expect(await chipName({
            modelOptionsOverride: [{ value: 'gpt-6-luna', label: 'GPT-6-Luna', description: '', modelOptions: [effort] }],
            metadata: {
                flavor: 'codex',
                sessionModelsV1: {
                    v: 1, agentId: 'codex', updatedAt: 0, currentModelId: 'gpt-6-luna',
                    availableModels: [{ id: 'gpt-6-luna', name: 'GPT-6-Luna', modelOptions: [{ ...effort, currentValue: appliedEffort }] }],
                },
            },
            onAcpConfigOptionChange: () => undefined,
            sessionActive,
            ...(chosenEffort === undefined ? {} : {
                acpConfigOptionOverridesOverride: { v: 1, overrides: { reasoning_effort: { value: chosenEffort, updatedAt: 1 } } },
            }),
        })).toBe(label);
    });

    it('shows the saved Connected Account effort in the chip and picker, including an in-place change', async () => {
        const { AgentInput } = await import('./AgentInput');
        const { SessionModelPicker } = await import('@/components/sessions/modelPicker/SessionModelPicker');
        const modelId = 'gpt-5.5';
        const purpose = { consumer: { pluginId: 'acme.gateway', localId: 'gateway' }, purpose: 'inference' };
        const selection = { source: 'connected_account' as const, purpose, endpointTemplateId: 'api', agentTargetKey, modelId };
        const binding = { purpose, target: { kind: 'account' as const, account: {
            service: { pluginId: 'acme.gateway', localId: 'accounts' }, accountId: 'chat2',
        } } };
        const effort = { id: 'reasoning_effort', name: 'Thinking', type: 'select' as const, currentValue: 'medium',
            options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] };
        const projection = createProviderModelProjectionFixture({ agentTargetKey, groups: [{
            connectionId: ProviderConnectionIdSchema.parse('connected-source:chat2'), providerName: 'Gateway', connectionName: 'Chat 2',
            connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1, authorization: { authorized: true },
            manualModelPolicy: 'allowed', supportsFreeformModelIds: false, suppressedConnectedServiceIds: [],
            connectedAccountTarget: binding.target, modelLoadAction: 'descriptor_absent',
            rows: [{ ref: selection, descriptor: { id: modelId, name: 'GPT-5.5', modelOptions: [effort] }, gatewaySlots: [binding],
                sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                compatibility: { result: { status: 'verified', selectedProtocol: 'openai-responses', evidence: {
                    sourceUrls: ['https://example.test'], verifiedAt: '2026-07-13',
                } }, compatibilityFingerprint: 'compatibility:v1:chat2', confirmed: true },
                endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible' }],
        }] });
        function Composer() {
            const [override, setOverride] = React.useState({ value: 'high', updatedAt: 20 });
            const composerOptionsInput = projectComposerOptionsInputV1({
                modelSelectionIntentV2: { v: 2, updatedAt: 20, ref: selection },
                sessionConfigOptionOverridesV1: { v: 1, updatedAt: override.updatedAt, overrides: { reasoning_effort: override } },
                sessionModelsV1: { v: 1, agentId: 'codex', updatedAt: 21, currentModelId: modelId,
                    availableModels: [{ id: modelId, name: 'GPT-5.5', modelOptions: [effort] }] },
            });
            return <AgentInput value="" placeholder="Message" onChangeText={() => undefined} onSend={() => undefined}
                autocompleteKinds={[]} autocompleteSuggestions={async () => []} voiceAffordance="none"
                agentType="codex" permissionMode="default" onPermissionModeChange={() => undefined}
                modelMode={modelId} onModelModeChange={() => undefined} onAcpConfigOptionChange={() => undefined}
                sessionActive composerOptionsInput={composerOptionsInput}
                modelContentOverride={<SessionModelPicker agentTargetKey={agentTargetKey} selected={selection}
                    selectedConnectedAccountBinding={binding} nativeModels={[]} providerGroups={projection.groups}
                    providerProtocols={['openai-responses']} providerProjectionAuthoritative onSelect={() => undefined}
                    modelOptionOverrides={readSessionOptionValues(composerOptionsInput)}
                    onSelectOptionControlValue={(_id, value) => setOverride({ value, updatedAt: 22 })} />} />;
        }
        const screen = await renderScreen(<Composer />);
        try {
            const chipId = 'agent-input-agent-chip';
            const effortOption = (value: string) => 'model-picker-overlay-selected-option-control-option:reasoning_effort:' + value;
            await screen.pressByTestIdAsync(chipId);
            expect(screen.findHostByTestId(effortOption('high'))?.props['aria-checked']).toBe(true);
            expect(screen.findHostByTestId(chipId)?.props.accessibilityLabel).toBe('GPT-5.5 · High');

            await screen.pressByTestIdAsync(effortOption('low'));
            expect(screen.findHostByTestId(effortOption('low'))?.props['aria-checked']).toBe(true);
            expect(screen.findHostByTestId(chipId)?.props.accessibilityLabel).toBe('GPT-5.5 · Low');
        } finally {
            await screen.unmount();
        }
    });

    it('shows the chosen Team effort in the Session chip as its catalog arrives', async () => {
        const { AgentInput } = await import('./AgentInput');
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const modelId = 'muse-spark-1.2';
        const effort = { id: 'reasoning_effort', name: 'Thinking', type: 'select' as const, currentValue: 'xhigh',
            options: [{ value: 'low', name: 'Low' }, { value: 'xhigh', name: 'XHigh' }] };
        const descriptor = { id: modelId, name: 'Muse Spark 1.2', modelOptions: [effort] };
        const resource = teamCredentialCatalogEntryFixture({ id: 'muse', displayName: 'Shared Muse' });
        const ref = { teamId: resource.teamId, resourceId: resource.id, expectedResourceRevision: resource.resourceRevision,
            deliveryMode: 'brokered' as const, agentTargetKey, modelId };
        const composerOptionsInput = projectComposerOptionsInputV1({
            modelSelectionIntentV2: { v: 2, updatedAt: 20, ref: { ...ref, source: 'team_resource' } },
            sessionConfigOptionOverridesV1: { v: 1, updatedAt: 20, overrides: { reasoning_effort: { value: 'low', updatedAt: 20 } } },
            sessionModelsV1: { v: 1, agentId: 'claude', updatedAt: 21, currentModelId: modelId, availableModels: [descriptor] },
        });
        const renderComposer = (catalogArrived: boolean) => <AgentInput value="" placeholder="Message"
            onChangeText={() => undefined} onSend={() => undefined}
            autocompleteKinds={[]} autocompleteSuggestions={async () => []} voiceAffordance="none"
            agentType="claude" permissionMode="default" onPermissionModeChange={() => undefined}
            modelMode={modelId} onModelModeChange={() => undefined} onAcpConfigOptionChange={() => undefined}
            sessionActive composerOptionsInput={composerOptionsInput}
            modelOptionsOverride={catalogArrived ? [{
                value: modelId, label: descriptor.name, description: '', modelOptions: descriptor.modelOptions,
            }] : []} />;
        const screen = await renderScreen(renderComposer(false));
        try {
            const chipId = 'agent-input-agent-chip';
            const beforeCatalog = screen.findHostByTestId(chipId)?.props.accessibilityLabel;
            await screen.update(renderComposer(true));
            expect({
                beforeCatalog, afterCatalog: screen.findHostByTestId(chipId)?.props.accessibilityLabel,
            }).toEqual({ beforeCatalog: 'Muse Spark 1.2 · Low', afterCatalog: 'Muse Spark 1.2 · Low' });
        } finally {
            await screen.unmount();
        }
    });

    it('uses a retained row before the current catalog has answered', async () => {
        expect(await chipName({
            modelOptionsOverrideProbe: { phase: 'loading', namesPending: true, retainedModelName: () => 'GPT-6-Luna' },
        })).toBe('GPT-6-Luna');
    });

    it('stays quiet on the Agent while the catalog has not answered and nothing retained names the model', async () => {
        const name = await chipName({
            modelOptionsOverrideProbe: { phase: 'loading', namesPending: true, retainedModelName: () => null },
        });
        expect(name).not.toBe('gpt-6-luna');
        expect(name).toBeTruthy();
    });

    it('shows the typed OpenCode model while waiting for a computer to discover models', async () => {
        expect(await chipName({
            agentType: 'opencode',
            agentPickerOptions: [{ key: 'opencode', title: 'OpenCode', onSelect: () => undefined }],
            modelMode: 'example/custom-model',
            modelOptionsOverrideProbe: { phase: 'idle', namesPending: true, retainedModelName: () => null },
        })).toBe('example/custom-model');
    });

    it('shows the id only when the settled catalog really does not know the model', async () => {
        expect(await chipName({
            modelOptionsOverrideProbe: { phase: 'idle', namesPending: false, retainedModelName: () => null },
        })).toBe('gpt-6-luna');
    });

    it('stays quiet on a Provider model while its projection has not answered', async () => {
        expect(await chipName({ modelPickerPresentation: providerPresentation(false), modelMode: 'openrouter/free' })).not.toBe('openrouter/free');
    });

    it('names a running Session\'s Provider model before the model list was ever opened', async () => {
        const presentation = { ...providerPresentation(false), providerProjectionOnDemand: true };
        expect(await chipName({ modelPickerPresentation: presentation, modelMode: 'openrouter/free' })).toBe('openrouter/free');
        expect(await chipName({ modelPickerPresentation: { ...presentation,
            boundProviderModel: { ref: presentation.selected, label: 'Free router' } }, modelMode: 'openrouter/free' })).toBe('Free router');
    });

    it('shows a Provider model\'s id when its projection failed', async () => {
        expect(await chipName({ modelPickerPresentation: providerPresentation(true), modelMode: 'openrouter/free' })).toBe('openrouter/free');
    });

    it('names the actually running CLI-default model, without replacing an explicit selection or presenting stale history as running', async () => {
        const runner = { pid: 42, processStartTimeMs: 10 };
        const modelOptionsOverride = [
            ...defaultOnly,
            { value: 'model-a', label: 'Model A', description: '' },
            { value: 'model-b', label: 'Model B', description: '' },
        ];
        const props = { sessionId: 'running-session', modelMode: 'default', modelOptionsOverride, sessionActive: true, currentRunnerProcessIdentity: runner };
        const observed = (modelId: string, updatedAt: number) => ({
            flavor: 'codex',
            sessionModelsV1: {
                v: 1, agentId: 'codex', updatedAt, currentModelId: modelId,
                activeSelectionV1: {
                    v: 1, source: 'runtime_readback',
                    selection: { agentTargetKey, providerConnectionId: null, modelId },
                    runner,
                },
                availableModels: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }],
            },
        });
        const screen = await renderScreen(await composer(props));
        expect(readChipName(screen)).toBe('Codex');
        const update = async (overrides: Readonly<Record<string, unknown>>, label: string) => {
            await screen.update(await composer({ ...props, ...overrides }));
            expect(readChipName(screen)).toBe(label);
        };
        await update({ metadata: observed('model-a', 11) }, 'Model A');
        await update({ metadata: observed('model-b', 12) }, 'Model B');
        await update({ metadata: observed('model-b', 12), modelMode: 'model-a' }, 'Model A');
        await update({ metadata: observed('model-b', 12), sessionActive: false }, 'Codex');
        await update({ metadata: observed('model-b', 12),
            currentRunnerProcessIdentity: { pid: 43, processStartTimeMs: 13 } }, 'Codex');
    });

    it.each([
        ['session', undefined, 'Model A'],
        ['session', 'low', 'Model A · High'],
        ['model', undefined, 'Model A'],
        ['model', 'low', 'Model A · High'],
    ])('names the running %s effort beside a running CLI-default model (chosen=%s)', async (scope, chosenEffort, label) => {
        const runner = { pid: 42, processStartTimeMs: 10 };
        const effort = { id: 'reasoning_effort', name: 'Reasoning effort', type: 'select', currentValue: 'high',
            options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] };
        expect(await chipName({
            sessionId: 'running-session', modelMode: 'default', sessionActive: true, currentRunnerProcessIdentity: runner,
            modelOptionsOverride: [...defaultOnly, { value: 'model-a', label: 'Model A', description: '' }],
            onAcpConfigOptionChange: () => undefined,
            metadata: {
                flavor: 'codex',
                sessionModelsV1: {
                    v: 1, agentId: 'codex', updatedAt: 11, currentModelId: 'model-a',
                    activeSelectionV1: {
                        v: 1, source: 'runtime_readback',
                        selection: { agentTargetKey, providerConnectionId: null, modelId: 'model-a' },
                        runner,
                    },
                    availableModels: [{ id: 'model-a', name: 'Model A',
                        ...(scope === 'model' ? { modelOptions: [effort] } : {}) }],
                },
                ...(scope === 'session' ? {
                    sessionConfigOptionsV1: { v: 1, agentId: 'codex', updatedAt: 11, configOptions: [effort] },
                } : {}),
                ...(chosenEffort === undefined ? {} : {
                    sessionConfigOptionOverridesV1: { v: 1, updatedAt: 12, overrides: { reasoning_effort: { value: chosenEffort, updatedAt: 12 } } },
                }),
            },
        })).toBe(label);
    });
});
