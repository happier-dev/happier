import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MetadataSchema, type Metadata } from '@happier-dev/session-core/state';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';

import { readSessionConfigOptionsState, readSessionModelsState, readSessionModesState } from './readSessionControlMetadata';
import { useRunningAgentControlCatalog } from './useRunningAgentControlCatalog';

type CatalogInput = Parameters<typeof useRunningAgentControlCatalog>[0];
const renderCatalog = renderHook<ReturnType<typeof useRunningAgentControlCatalog>, CatalogInput>;

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', () => ({ sessionRpcWithServerAccountScope: rpc }));

const ownerMetadata: Metadata = { path: '/workspace', host: 'member' };
const initial = {
    scope: { serverId: 'home', accountId: 'member' },
    sessionId: 'member-session',
    active: true,
    ownerMetadata,
    composerOptionsInput: ownerMetadata,
} satisfies CatalogInput;

const initialCatalog = {
    sessionModelsV1: { v: 1, agentId: 'private-agent', updatedAt: 1, currentModelId: 'small',
        availableModels: [{ id: 'small', name: 'Private small' }, { id: 'large', name: 'Private large' }] },
    sessionModesV2: { v: 2, agentId: 'private-agent', updatedAt: 1, currentModeId: 'ask',
        availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'write', name: 'Write' }] },
    sessionConfigOptionsV1: { v: 1, agentId: 'private-agent', updatedAt: 1, configOptions: [
        { id: 'speed', name: 'Speed', type: 'select', currentValue: 'slow',
            options: [{ value: 'slow', name: 'Slow' }, { value: 'fast', name: 'Fast' }] },
    ] },
} as const;
const ended = { turnStatus: 'completed', turnStatusObservedAt: 1 } as const;

afterEach(() => {
    standardCleanup();
    rpc.mockReset();
});

describe('private running Agent controls', () => {
    it('opens, reads once for simultaneous causes, updates at turn end and drops choices when stopped', async () => {
        rpc.mockResolvedValue(initialCatalog);
        const subject = await renderCatalog(useRunningAgentControlCatalog, { initialProps: { ...initial, ...ended } });
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(rpc).toHaveBeenCalledWith(expect.objectContaining({
            scope: initial.scope, sessionId: initial.sessionId, payload: {},
            method: SESSION_RPC_METHODS.SESSION_AGENT_CONTROL_CATALOG_READ_V1,
        }));
        expect(readSessionModelsState(subject.getCurrent().composerOptionsInput)?.availableModels[1]?.name).toBe('Private large');
        expect(readSessionModelsState(subject.getCurrent().presentationMetadata)?.currentModelId).toBe('small');
        expect(readSessionModesState(subject.getCurrent().presentationMetadata)?.availableModes?.[1]?.name).toBe('Write');

        const updatedCatalog = { ...initialCatalog, sessionConfigOptionsV1: {
            ...initialCatalog.sessionConfigOptionsV1,
            configOptions: [{ ...initialCatalog.sessionConfigOptionsV1.configOptions[0], currentValue: 'fast' }],
        } };
        rpc.mockResolvedValue(updatedCatalog);
        await subject.rerender({ ...initial, turnStatus: 'in_progress', turnStatusObservedAt: 2 });
        expect(readSessionConfigOptionsState(subject.getCurrent().presentationMetadata)?.configOptions[0]?.currentValue).toBe('slow');
        await subject.rerender({ ...initial, turnStatus: 'completed', turnStatusObservedAt: 3 });
        expect(readSessionConfigOptionsState(subject.getCurrent().presentationMetadata)?.configOptions[0]?.currentValue).toBe('fast');

        rpc.mockResolvedValue({ ...updatedCatalog, sessionModelsV1: {
            ...updatedCatalog.sessionModelsV1, currentModelId: 'large',
        } });
        await act(async () => {
            subject.getCurrent().refreshOnControlOpen();
            subject.getCurrent().refreshOnControlOpen();
        });
        expect(readSessionModelsState(subject.getCurrent().presentationMetadata)?.currentModelId).toBe('large');

        rpc.mockResolvedValue(null);
        await act(async () => subject.getCurrent().refreshOnControlOpen());
        await subject.rerender({ ...initial, active: false });
        await act(async () => subject.getCurrent().refreshOnControlOpen());
        expect(readSessionModelsState(subject.getCurrent().composerOptionsInput)).toMatchObject({ currentModelId: 'large', currentModel: { id: 'large', name: 'Private large' }, availableModels: [] });
        expect(readSessionModesState(subject.getCurrent().presentationMetadata)).toMatchObject({ currentModeId: 'ask', availableModes: [] });
        const stoppedOption = readSessionConfigOptionsState(subject.getCurrent().presentationMetadata)?.configOptions[0];
        expect(stoppedOption?.currentValue).toBe('fast');
        expect(stoppedOption?.options).toBeUndefined();
        expect(subject.getCurrent().readOnlyConfigOptions).toBe(true);

        await subject.unmount();
        rpc.mockResolvedValue(updatedCatalog);
        const reopened = await renderCatalog(useRunningAgentControlCatalog, { initialProps: initial });
        expect(reopened.getCurrent().composerOptionsInput?.sessionConfigOptionsV1?.configOptions[0]?.currentValue).toBe('fast');
    });

    it('shows the Agent’s applied choices for each accepted input before the turn ends', async () => {
        rpc.mockResolvedValue(initialCatalog);
        const subject = await renderCatalog(useRunningAgentControlCatalog, { initialProps: initial });
        const readChoices = () => {
            const { presentationMetadata } = subject.getCurrent();
            return {
                model: readSessionModelsState(presentationMetadata)?.currentModelId,
                mode: readSessionModesState(presentationMetadata)?.currentModeId,
                speed: readSessionConfigOptionsState(presentationMetadata)?.configOptions[0]?.currentValue,
            };
        };
        expect(readChoices()).toEqual({ model: 'small', mode: 'ask', speed: 'slow' });

        const appliedCatalog = {
            ...initialCatalog,
            sessionModelsV1: { ...initialCatalog.sessionModelsV1, currentModelId: 'large' },
            sessionModesV2: { ...initialCatalog.sessionModesV2, currentModeId: 'write' },
            sessionConfigOptionsV1: {
                ...initialCatalog.sessionConfigOptionsV1,
                configOptions: [{ ...initialCatalog.sessionConfigOptionsV1.configOptions[0], currentValue: 'fast' }],
            },
        };
        rpc.mockResolvedValue(appliedCatalog);
        await subject.rerender({ ...initial, turnStatus: 'in_progress', turnStatusObservedAt: 2,
            turnInputId: 'member-input' });
        expect(readChoices()).toEqual({ model: 'large', mode: 'write', speed: 'fast' });

        rpc.mockResolvedValue(initialCatalog);
        await subject.rerender({ ...initial, turnStatus: 'in_progress', turnStatusObservedAt: 3,
            turnInputId: 'other-input' });
        expect(readChoices()).toEqual({ model: 'small', mode: 'ask', speed: 'slow' });
    });

    it('uses the owner metadata without calling the computer', async () => {
        const owner = MetadataSchema.parse(JSON.stringify({ ...ownerMetadata, ...initialCatalog }));
        const subject = await renderCatalog(useRunningAgentControlCatalog, {
            initialProps: { ...initial, ...ended, turnInputId: 'accepted-input', ownerMetadata: owner, composerOptionsInput: null },
        });
        await act(async () => subject.getCurrent().refreshOnControlOpen());
        expect(rpc).not.toHaveBeenCalled();
        expect(readSessionConfigOptionsState(subject.getCurrent().presentationMetadata)?.configOptions[0]?.name).toBe('Speed');
    });

    it('keeps the existing presentation when an older computer lacks the method', async () => {
        rpc.mockRejectedValue(Object.assign(new Error('RPC method not available'), { errorCode: 'RPC_METHOD_NOT_AVAILABLE' }));
        const subject = await renderCatalog(useRunningAgentControlCatalog, { initialProps: initial });
        expect(subject.getCurrent().composerOptionsInput).toBe(ownerMetadata);
        expect(subject.getCurrent().presentationMetadata).toBe(ownerMetadata);
    });
});
