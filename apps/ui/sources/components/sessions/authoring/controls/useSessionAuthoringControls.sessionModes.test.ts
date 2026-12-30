import { MetadataSchema } from '@happier-dev/session-core/state';
import { describe, expect, it } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { useSessionAuthoringControls, type SessionAuthoringControlsInput } from './useSessionAuthoringControls';

const modeOptions = [
    { id: 'default', name: 'Native Default' },
    { id: 'plan', name: 'Plan' },
    { id: 'auto', name: 'Auto' },
    { id: 'dontAsk', name: "Don't ask" },
];

function modeInput(extra: Partial<SessionAuthoringControlsInput> = {}): SessionAuthoringControlsInput {
    return {
        // An Agent whose Mode picker lists its native approval levels as well.
        agentId: 'devin',
        canChangeModel: false,
        canChangeSessionMode: true,
        canChangeConfigOption: false,
        ...extra,
    };
}

describe('useSessionAuthoringControls session modes', () => {
    it('shows how to leave Codex Plan while the running Session reports it', async () => {
        const hook = await renderHook((state: { agentId: string; currentModeId: string; requestedModeId: string }) =>
            useSessionAuthoringControls(modeInput({
                agentId: state.agentId,
                sessionId: 'running-session',
                sessionActive: true,
                metadata: MetadataSchema.parse({
                    path: '/tmp', host: 'test-host', flavor: state.agentId,
                    sessionModesV2: {
                        v: 2, agentId: state.agentId, updatedAt: 1, currentModeId: state.currentModeId,
                        availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }],
                    },
                    sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: state.requestedModeId },
                }),
            })), { initialProps: { agentId: 'codex', currentModeId: 'plan', requestedModeId: 'plan' } });
        const plan = () => hook.getCurrent().sessionModePickerOptions.find(option => option.id === 'plan');
        expect(plan()?.subtitle).toBe('Plan mode is on until you choose Default.');
        await hook.rerender({ agentId: 'codex', currentModeId: 'default', requestedModeId: 'plan' });
        expect(plan()?.subtitle).toBeUndefined();
        await hook.rerender({ agentId: 'devin', currentModeId: 'plan', requestedModeId: 'plan' });
        expect(plan()?.subtitle).toBeUndefined();
        await hook.unmount();
    });

    it('uses the Session model title when a composer option only retains the raw id', async () => {
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            agentId: 'claude',
            modelMode: 'claude-haiku-4-5',
            modelOptionsOverride: [{ value: 'claude-haiku-4-5', label: 'claude-haiku-4-5', description: '' }],
        })));
        expect(hook.getCurrent().selectedModelLabel).toBe('Haiku 4.5');
        await hook.unmount();
    });

    it('uses the observed pinned-model title and preserves an explicit composer title', async () => {
        const modelId = 'claude-haiku-4-5-20251001';
        const hook = await renderHook((label: string) => useSessionAuthoringControls(modeInput({
            agentId: 'claude', modelMode: modelId,
            metadata: { path: '/tmp', host: 'test-host', flavor: 'claude', sessionModelsV1: {
                v: 1, agentId: 'claude', updatedAt: 1, currentModelId: modelId,
                availableModels: [{ id: modelId, name: 'Haiku 4.5' }],
            } },
            modelOptionsOverride: [{ value: modelId, label, description: '' }],
        })), { initialProps: modelId });
        expect(hook.getCurrent().selectedModelLabel).toBe('Haiku 4.5');
        await hook.rerender('Work model');
        expect(hook.getCurrent().selectedModelLabel).toBe('Work model');
        await hook.unmount();
    });

    it('shows one reported effort control and the title when only the running model is known', async () => {
        const modelId = 'vendor/current-model';
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            agentId: 'pi',
            canChangeModel: true,
            canChangeConfigOption: true,
            sessionActive: true,
            modelMode: modelId,
            metadata: MetadataSchema.parse({
                path: '/tmp', host: 'test-host', flavor: 'pi',
                sessionModelsV1: { v: 1, agentId: 'pi', updatedAt: 0, currentModelId: modelId, availableModels: [], currentModel: {
                    id: modelId, name: 'Current model', modelOptions: [{
                        id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: 'high',
                        options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }],
                    }],
                } },
                sessionConfigOptionsV1: { v: 1, agentId: 'pi', updatedAt: 1, configOptions: [{
                    id: 'reasoning_effort', name: 'Effort', type: 'select', currentValue: 'high',
                    options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }, { value: 'max', name: 'Max' }],
                }] },
                sessionConfigOptionOverridesV1: { v: 1, updatedAt: 2, overrides: {
                    reasoning_effort: { value: 'low', updatedAt: 2 },
                } },
            }),
        })));
        expect(hook.getCurrent().acpConfigOptionControls).toBeNull();
        expect(hook.getCurrent().selectedEffortLabel).toBe('High');
        expect(hook.getCurrent().selectedModelLabel).toBe('Current model');
        expect(hook.getCurrent().selectedModelOptionControls?.[0]?.isPending).toBe(true);
        expect(hook.getCurrent().modelOptions.map(option => option.value)).toEqual(['default']);
        await hook.unmount();
    });

    it('offers the shared permission choices in a running Session of an Agent added from the registry', async () => {
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            agentId: 'custom-acp', permissionMode: 'yolo',
            metadata: MetadataSchema.parse({ path: '/tmp', host: 'test-host', flavor: 'happier.agent.custom-acp/custom-acp', permissionMode: 'yolo' }),
        })));
        expect(hook.getCurrent().permissionModeOptions.map(option => option.value)).toEqual(['default', 'read-only', 'safe-yolo', 'yolo']);
        await hook.unmount();
    });

    it('renders unresolved retained Agent targets without claiming an applied model', async () => {
        for (const agentId of ['custom-acp', '', 'bad:target']) {
            const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
                agentId,
                canChangeModel: true,
                modelOptionsOverride: [{ value: 'default', label: 'Default', description: '' }],
            })));
            expect(hook.getCurrent().effectiveModelPolicy.appliedModelId).toBeNull();
            expect(hook.getCurrent().effectiveModelPolicy.selectedModelId).toBe('default');
            await hook.unmount();
        }
    });

    it.each([null, 'default'] as const)('distinguishes preflight unset from native Default (%s)', async (modeId) => {
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            acpSessionModeOptionsOverride: modeOptions,
            acpSessionModeSelectedIdOverride: modeId,
        })));
        expect(hook.getCurrent().sessionModeChipControl?.selectedId).toBe(modeId ?? '');
        expect(hook.getCurrent().sessionModePickerOptions.map((option) => option.id))
            .toEqual(['', 'default', 'plan', 'auto', 'dontAsk']);
        await hook.unmount();
    });

    it('leaves the approval levels of an Agent that separates them to the permission control', async () => {
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            agentId: 'codebuddy', acpSessionModeOptionsOverride: modeOptions, acpSessionModeSelectedIdOverride: 'dontAsk',
        })));
        expect(hook.getCurrent().sessionModePickerOptions.map((option) => option.id)).toEqual(['', 'plan']);
        expect(hook.getCurrent().sessionModeChipControl?.selectedId).toBe('');
        await hook.unmount();
    });

    it('offers an approving mode of a new Session only while the chosen permission mode allows it', async () => {
        const input = (permissionMode: 'yolo' | 'read-only') => modeInput({
            agentId: 'fx', permissionMode, acpSessionModeSelectedIdOverride: 'full-access',
            acpSessionModeOptionsOverride: [{ id: 'auto', name: 'Auto' }, { id: 'full-access', name: 'Full access' }],
        });
        const hook = await renderHook((permissionMode: 'yolo' | 'read-only') => useSessionAuthoringControls(input(permissionMode)),
            { initialProps: 'yolo' });
        expect(hook.getCurrent()).toMatchObject({ shouldRenderSessionModeChip: true, sessionModeChipControl: { selectedId: 'full-access' } });
        await hook.rerender('read-only');
        expect(hook.getCurrent()).toMatchObject({ shouldRenderSessionModeChip: false, sessionModeChipControl: { selectedId: '' } });
        await hook.unmount();
    });

    it.each([null, 'default'] as const)('selects live override intent independently of reported mode (%s)', async (modeId) => {
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            metadata: {
                path: '/tmp', host: 'test-host', flavor: 'devin',
                sessionModesV2: {
                    v: 2, agentId: 'devin', updatedAt: 1, currentModeId: 'auto',
                    availableModes: modeOptions,
                },
                sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId },
            },
        })));
        expect(hook.getCurrent().sessionModeChipControl?.selectedId).toBe(modeId ?? '');
        expect(hook.getCurrent().sessionModeChipControl?.label).toBe(modeId === null ? 'Auto' : 'Native Default');
        expect(hook.getCurrent().effectivePermissionPolicy.nativeModeLabel).toBe('Auto');
        await hook.unmount();
    });

    it('opens a picker over the same mapped choices instead of cycling', async () => {
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            acpSessionModeOptionsOverride: modeOptions.slice(0, 2),
            acpSessionModeSelectedIdOverride: 'plan',
        })));
        expect(hook.getCurrent().sessionModeChipInteraction).toMatchObject({
            kind: 'picker', selectableOptionIds: ['', 'default', 'plan'],
        });
        await hook.unmount();
    });

    it('selects the existing default clear sentinel when the live provider has no native default', async () => {
        const hook = await renderHook(() => useSessionAuthoringControls(modeInput({
            agentId: 'opencode',
            metadata: {
                path: '/tmp', host: 'test-host', flavor: 'opencode',
                sessionModesV2: {
                    v: 2, agentId: 'opencode', updatedAt: 1, currentModeId: 'build',
                    availableModes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }],
                },
                sessionModeOverrideV1: { v: 1, updatedAt: 2, modeId: null },
            },
        })));
        expect(hook.getCurrent().sessionModeChipControl?.selectedId).toBe('default');
        expect(hook.getCurrent().sessionModeChipControl?.label).toBe('Build');
        expect(hook.getCurrent().sessionModeChipInteraction).toMatchObject({ kind: 'picker', selectableOptionIds: ['default', 'build', 'plan'] });
        await hook.unmount();
    });
});
