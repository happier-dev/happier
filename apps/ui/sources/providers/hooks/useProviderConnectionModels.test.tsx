import * as React from 'react';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { OLLAMA_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/ollama/src/provider/contribution';
import { projectProviderModelGenerationSettings } from '@happier-dev/protocol/models/descriptor';

const describeProviderConnectionModels = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: Readonly<{ payload: unknown; signal?: AbortSignal }>) => describeProviderConnectionModels(request.payload, request.signal),
}));
const account = createProviderSettingsAccountHarness();
let serverId = '';
let otherServerId = '';
const machines = ['machine-a', 'machine-b'].map(id => createMachineFixture({ id, kind: 'persistent', activeAt: Date.now() }));

const { useProviderConnectionModels } = await import('./useProviderConnectionModels');
const { useFileEditorAiSuggestionSource } = await import('./useFileEditorAiSuggestionSource');
const { FilesEditorAiSuggestionsV1Schema } = await import('@happier-dev/protocol/account/settings/accountSettings');

describe('useProviderConnectionModels', () => {
    it('preserves an absent catalog, an observed empty catalog, and exact model capabilities', async () => {
        let resolveRead!: (value: unknown) => void;
        describeProviderConnectionModels.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
        const hook = await renderHook(() => useProviderConnectionModels({
            enabled: true, machineId: 'machine-a', serverId, connectionId: 'pc_a',
        }));
        await flushHookEffects();
        expect(hook.getCurrent().snapshot).toBeNull();
        await act(async () => {
            resolveRead({ status: 'success', connectionId: 'pc_a', connectionRevision: 1,
                manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent', catalogObserved: false, models: [],
                sourceCatalogs: [{ purpose: 'test-upstream', catalogObserved: false, models: [] }] });
        });
        expect(hook.getCurrent().snapshot).toMatchObject({ catalogObserved: false, models: [],
            sourceCatalogs: [{ purpose: 'test-upstream', catalogObserved: false, models: [] }] });
        describeProviderConnectionModels.mockResolvedValueOnce({ status: 'success', connectionId: 'pc_a', connectionRevision: 1,
            manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent', catalogObserved: true, models: [],
            sourceCatalogs: [{ purpose: 'test-upstream', catalogObserved: true, models: [] }] });
        await act(async () => { await hook.getCurrent().refresh(); });
        expect(hook.getCurrent().snapshot).toMatchObject({ catalogObserved: true, models: [],
            sourceCatalogs: [{ purpose: 'test-upstream', catalogObserved: true, models: [] }] });
        describeProviderConnectionModels.mockResolvedValueOnce({
            status: 'success', connectionId: 'pc_a', connectionRevision: 1,
            manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent',
            models: [{ id: 'restricted-model', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible',
                descriptor: { id: 'restricted-model', name: 'Restricted model', capabilities: { toolRoundTrips: 'unsupported' } } }],
        });
        await act(async () => { await hook.getCurrent().refresh(); });
        expect(hook.getCurrent().snapshot?.models[0]?.descriptor?.capabilities).toEqual({ toolRoundTrips: 'unsupported' });
        await hook.unmount();
    });

    it('reads both selected editor models from one exact catalog, with operation-specific admission and no substitution', async () => {
        const models = OLLAMA_PROVIDER_CONTRIBUTION.catalog.staticModels.map(model => ({
            id: model.id, source: 'static', stale: false, loadState: 'unknown', visibility: 'visible',
            descriptor: projectProviderModelGenerationSettings(model, { maxTokens: 512 }),
        }));
        describeProviderConnectionModels.mockResolvedValue({ status: 'success', connectionId: 'pc_a', connectionRevision: 1,
            manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent', models });
        const inline = models.find(model => model.descriptor.inlineCompletion)!.id;
        const next = models.find(model => model.descriptor.nextEdit)!.id;
        const settings = { ...FilesEditorAiSuggestionsV1Schema.parse({ enabled: true, nextEditEnabled: true, connectionId: 'pc_a', modelId: inline }), nextEditModelId: next };
        const hook = await renderHook((props: { modelId: string; nextEditModelId: string | null }) => useFileEditorAiSuggestionSource({
            settings: { ...settings, ...props }, machineId: 'machine-a', serverId,
        }), { initialProps: { modelId: inline, nextEditModelId: next as string | null } });
        await flushHookEffects();
        expect(hook.getCurrent().model?.id).toBe(inline);
        expect(hook.getCurrent().nextEditModel?.id).toBe(next);
        const descriptor = hook.getCurrent().nextEditModel;
        await hook.rerender({ modelId: inline, nextEditModelId: next });
        expect(hook.getCurrent().nextEditModel).toBe(descriptor);
        await hook.rerender({ modelId: next, nextEditModelId: null });
        expect(hook.getCurrent().model).toBeNull();
        expect(hook.getCurrent().nextEditModel?.id).toBe(next);
        await hook.rerender({ modelId: next, nextEditModelId: inline });
        expect(hook.getCurrent().nextEditModel).toBeNull();
        await hook.rerender({ modelId: inline, nextEditModelId: null });
        expect(hook.getCurrent().nextEditModel).toBeNull();
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(1);
    });
    it('supplies a stable exact editor model without a coding-Agent selection and retires it when disabled', async () => {
        describeProviderConnectionModels.mockResolvedValue({
            status: 'success', connectionId: 'pc_a', connectionRevision: 1,
            manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent',
            models: [{ id: 'base', source: 'static', stale: false, loadState: 'unknown', visibility: 'visible',
                descriptor: { id: 'base', name: 'FIM base', contextWindowTokens: 32768,
                    capabilities: { toolRoundTrips: 'unsupported' },
                    inlineCompletion: { operationId: 'fim', tokenAccounting: 'utf8-bytes', promptOverheadTokens: 0, outputTokens: 128 } } }],
        });
        const settings = FilesEditorAiSuggestionsV1Schema.parse({ enabled: true, connectionId: 'pc_a', modelId: 'base' });
        const hook = await renderHook((props: { enabled: boolean }) => useFileEditorAiSuggestionSource({
            settings: props.enabled ? settings : { ...settings, enabled: false }, machineId: 'machine-a', serverId,
        }), { initialProps: { enabled: true } });
        await flushHookEffects();
        expect(hook.getCurrent().model?.id).toBe('base');
        const model = hook.getCurrent().model;
        await hook.rerender({ enabled: true });
        expect(hook.getCurrent().model).toBe(model);
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(1);
        await hook.rerender({ enabled: false });
        expect(hook.getCurrent().model).toBeNull();
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(1);
    });
    it('settles a superseded non-replying read, retries, and cancels pending reads on blur and unmount', async () => {
        const cancelled: number[] = [];
        let invocation = 0;
        describeProviderConnectionModels.mockImplementation((_request: unknown, signal?: AbortSignal) => {
            const id = ++invocation;
            if (id === 2 || id === 4) return Promise.resolve({
                status: 'success', connectionId: 'pc_a', connectionRevision: id,
                manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent',
                models: [{ id: `model-${id}`, source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
            });
            // The machine transport never replies; only its caller's cancellation can settle it.
            return new Promise((_resolve, reject) => {
                signal?.addEventListener('abort', () => {
                    cancelled.push(id);
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                }, { once: true });
            });
        });
        const hook = await renderHook((props: { active: boolean }) => useProviderConnectionModels({
            enabled: true, open: props.active, machineId: 'machine-a', serverId, connectionId: 'pc_a',
        }), { initialProps: { active: true } });
        await flushHookEffects();
        expect(hook.getCurrent().loading).toBe(true);
        await act(async () => { await hook.getCurrent().refresh(); });
        expect(cancelled).toEqual([1]);
        expect(hook.getCurrent().models[0]?.id).toBe('model-2');
        expect(hook.getCurrent().loading).toBe(false);
        let pending: Promise<void> | undefined;
        await act(async () => { pending = hook.getCurrent().refresh(); });
        await hook.rerender({ active: false });
        await pending;
        expect(cancelled).toEqual([1, 3]);
        expect(hook.getCurrent().loading).toBe(false);
        await hook.rerender({ active: true });
        await flushHookEffects();
        expect(hook.getCurrent().models[0]?.id).toBe('model-4');
        await act(async () => { pending = hook.getCurrent().refresh(); });
        await hook.unmount();
        await pending;
        expect(cancelled).toEqual([1, 3, 5]);
    });

    it('issues no catalog request while inactive and preserves the last catalog on blur', async () => {
        describeProviderConnectionModels.mockResolvedValue({
            status: 'success', connectionId: 'pc_a', connectionRevision: 1,
            manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent',
            models: [{ id: 'model-a', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
        });
        const rendered = await renderHook((props: { active: boolean }) => useProviderConnectionModels({
            enabled: true, active: props.active, machineId: 'machine-a', serverId, connectionId: 'pc_a',
        }), { initialProps: { active: false } });
        await flushHookEffects();
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(0);
        await rendered.rerender({ active: true });
        await flushHookEffects();
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(1);
        const rows = rendered.getCurrent().models;
        expect(rows[0]?.id).toBe('model-a');
        const refresh = rendered.getCurrent().refresh;
        const refreshWithResult = rendered.getCurrent().refreshWithResult;
        await rendered.rerender({ active: false });
        await act(async () => { await refresh(); await refreshWithResult(); });
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(1);
        expect(rendered.getCurrent().models).toBe(rows);
        expect(rendered.getCurrent().refresh).toBe(refresh);
        expect(rendered.getCurrent().refreshWithResult).toBe(refreshWithResult);
        await rendered.rerender({ active: true });
        await flushHookEffects();
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(1);

        describeProviderConnectionModels.mockImplementationOnce((_request: unknown, signal?: AbortSignal) =>
            new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })));
        let pending: Promise<void> | undefined;
        await act(async () => { pending = refresh(); });
        expect(rendered.getCurrent().loading).toBe(true);
        await rendered.rerender({ active: false });
        await pending;
        await rendered.rerender({ active: true });
        await flushHookEffects();
        expect(rendered.getCurrent().loading).toBe(false);
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(3);
    });

    beforeEach(async () => {
        // Model reads use the real own/foreign Machine admission before the mocked RPC transport.
        serverId = (await account.restore({ machines })).serverId;
        otherServerId = await account.addHome({ name: 'Other Provider Home', serverUrl: 'https://provider-settings-other.test', accountId: 'account-a', active: false });
        await account.publishMachines(otherServerId, machines);
    });
    afterEach(async () => {
        describeProviderConnectionModels.mockReset();
        standardCleanup();
        await account.reset();
    });

    it('clears Account A catalog and starts one Account B read when routing ids stay equal', async () => {
        let resolveA!: (value: unknown) => void;
        let resolveB!: (value: unknown) => void;
        describeProviderConnectionModels
            .mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }))
            .mockImplementationOnce(() => new Promise((resolve) => { resolveB = resolve; }));
        const value: { current: ReturnType<typeof useProviderConnectionModels> | null } = { current: null };
        function Harness() {
            value.current = useProviderConnectionModels({
                enabled: true, machineId: 'machine-a', serverId, connectionId: 'pc_a',
            });
            return React.createElement('View');
        }
        const screen = await renderScreen(<Harness />);
        const refreshFromAccountA = value.current?.refresh;
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(1);

        await act(async () => {
            await account.restore({ accountId: 'account-b', machines });
            await screen.update(<Harness />);
        });

        expect(value.current?.models).toEqual([]);
        await act(async () => {});
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(2);

        await act(async () => {
            resolveA({
                status: 'success', connectionId: 'pc_a', connectionRevision: 1,
                manualModelPolicy: 'allowed', modelLoadAction: 'available',
                models: [{ id: 'a', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
            });
        });
        expect(value.current?.models).toEqual([]);

        await act(async () => {
            resolveB({
                status: 'success', connectionId: 'pc_a', connectionRevision: 2,
                manualModelPolicy: 'allowed', modelLoadAction: 'available',
                models: [{ id: 'b', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
            });
        });
        expect(value.current?.models[0]?.id).toBe('b');

        await act(async () => { await refreshFromAccountA?.(); });
        expect(describeProviderConnectionModels).toHaveBeenCalledTimes(2);
        expect(value.current?.models[0]?.id).toBe('b');
    });

    it('drops a delayed catalog from the previous machine', async () => {
        let resolveA!: (value: unknown) => void;
        describeProviderConnectionModels
            .mockImplementationOnce(() => new Promise((resolve) => { resolveA = resolve; }))
            .mockResolvedValueOnce({
                status: 'success', connectionId: 'pc_a', connectionRevision: 2, manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent',
                models: [{ id: 'b', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
            });
        const value: { current: ReturnType<typeof useProviderConnectionModels> | null } = { current: null };
        function Harness(props: { machineId: string }) {
            value.current = useProviderConnectionModels({ enabled: true, machineId: props.machineId, serverId, connectionId: 'pc_a' });
            return React.createElement('View');
        }
        const screen = await renderScreen(<Harness machineId="machine-a" />);
        await screen.update(<Harness machineId="machine-b" />);
        await act(async () => {});
        expect(value.current?.models[0]?.id).toBe('b');
        await act(async () => resolveA({
            status: 'success', connectionId: 'pc_a', connectionRevision: 1, manualModelPolicy: 'allowed', modelLoadAction: 'descriptor_absent',
            models: [{ id: 'a', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
        }));
        expect(value.current?.models[0]?.id).toBe('b');
    });

    it('never exposes a prior catalog during the render that changes machine, server, or connection', async () => {
        describeProviderConnectionModels
            .mockResolvedValueOnce({
                status: 'success', connectionId: 'pc_a', connectionRevision: 1,
                manualModelPolicy: 'allowed', modelLoadAction: 'available',
                models: [{ id: 'model-a', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
            })
            .mockImplementation(() => new Promise(() => undefined));
        const observations: Array<Readonly<{ scope: string; modelId: string | null }>> = [];
        function Harness(props: Readonly<{ machineId: string; serverId: string; connectionId: string }>) {
            const value = useProviderConnectionModels({ enabled: true, ...props });
            observations.push({
                scope: `${props.serverId}/${props.machineId}/${props.connectionId}`,
                modelId: value.models[0]?.id ?? null,
            });
            return React.createElement('View');
        }
        const screen = await renderScreen(
            <Harness machineId="machine-a" serverId={serverId} connectionId="pc_a" />,
        );
        expect(observations.at(-1)?.modelId).toBe('model-a');

        for (const next of [
            { machineId: 'machine-b', serverId, connectionId: 'pc_a' },
            { machineId: 'machine-b', serverId: otherServerId, connectionId: 'pc_a' },
            { machineId: 'machine-b', serverId: otherServerId, connectionId: 'pc_b' },
        ]) {
            const scope = `${next.serverId}/${next.machineId}/${next.connectionId}`;
            await screen.update(<Harness {...next} />);
            expect(observations.some((entry) => (
                entry.scope === scope && entry.modelId === 'model-a'
            ))).toBe(false);
        }
    });

    it('clears the last catalog when the machine/server scope changes', async () => {
        describeProviderConnectionModels
            .mockResolvedValueOnce({
                status: 'success', connectionId: 'pc_a', connectionRevision: 2, manualModelPolicy: 'allowed', modelLoadAction: 'available',
                models: [{ id: 'a', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
            })
            .mockRejectedValueOnce(new Error('offline'));
        const value: { current: ReturnType<typeof useProviderConnectionModels> | null } = { current: null };
        function Harness(props: { serverId: string }) {
            value.current = useProviderConnectionModels({
                enabled: true, machineId: 'machine-a', serverId: props.serverId, connectionId: 'pc_a',
            });
            return React.createElement('View');
        }
        const screen = await renderScreen(<Harness serverId={serverId} />);
        await act(async () => {});
        expect(value.current?.models).toHaveLength(1);
        expect(value.current?.modelLoadAction).toBe('available');
        await screen.update(<Harness serverId={otherServerId} />);
        await act(async () => {});
        expect(value.current).toMatchObject({ models: [], connectionRevision: null, manualModelPolicy: null, modelLoadAction: null, loading: false });
    });

    it('retains the last catalog when a same-scope refresh fails', async () => {
        describeProviderConnectionModels
            .mockResolvedValueOnce({
                status: 'success', connectionId: 'pc_a', connectionRevision: 2, manualModelPolicy: 'allowed', modelLoadAction: 'available',
                models: [{ id: 'a', source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible' }],
            })
            .mockRejectedValueOnce(new Error('offline'));
        const value: { current: ReturnType<typeof useProviderConnectionModels> | null } = { current: null };
        function Harness() {
            value.current = useProviderConnectionModels({ enabled: true, machineId: 'machine-a', serverId, connectionId: 'pc_a' });
            return React.createElement('View');
        }
        await renderScreen(<Harness />);
        await act(async () => {});
        await act(async () => { await value.current?.refresh(); });
        expect(value.current).toMatchObject({
            models: [{ id: 'a' }],
            connectionRevision: 2,
            error: createProviderErrorV1('machine_offline', {
                connectionId: 'pc_a',
                machineId: 'machine-a',
            }),
            loading: false,
        });
    });
});
