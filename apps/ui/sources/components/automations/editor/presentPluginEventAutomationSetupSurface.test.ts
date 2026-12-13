import { describe, expect, it, vi } from 'vitest';

import {
    DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1Schema,
    PluginProjectionV2Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { publishDaemonMergedProjectionInputs } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { Modal } from '@/modal';

import {
    createPluginEventAutomationSetupSurfaceBinding,
    presentPluginEphemeralInputSurface,
    resolvePluginEphemeralInputSurfaceChrome,
} from './presentPluginEventAutomationSetupSurface';

function request(payload: unknown) {
    return {
        version: 1,
        requestId: 'request-setup-1',
        surface: { pluginId: 'acme.events', contributionId: 'repository-picker' },
        method: 'settleEphemeralInput',
        payload,
    } as never;
}

describe('createPluginEventAutomationSetupSurfaceBinding', () => {
    it('settles the exact ephemeral mount once with strict completed input', async () => {
        let settled = false;
        const settle = vi.fn(() => { settled = true; });
        const binding = createPluginEventAutomationSetupSurfaceBinding({
            isSettled: () => settled,
            settle,
        });
        const bundle = binding.createMountedHostApiHandlers?.({ isCurrent: () => true });
        const handler = bundle?.handlers.settleEphemeralInput;
        if (!handler) throw new Error('expected ephemeral settlement handler');

        await expect(Promise.resolve(handler(request({
            kind: 'completed',
            input: { repository: 'happier-dev/happier' },
        })))).resolves.toBeNull();
        expect(settle).toHaveBeenCalledExactlyOnceWith({
            kind: 'completed',
            input: { repository: 'happier-dev/happier' },
        });

        await expect(Promise.resolve(handler(request({ kind: 'cancelled' })))).resolves.toMatchObject({
            code: 'stale_surface',
        });
        expect(settle).toHaveBeenCalledOnce();
    });

    it('rejects malformed input and a retired mount without settling', async () => {
        const settle = vi.fn();
        const current = createPluginEventAutomationSetupSurfaceBinding({
            isSettled: () => false,
            settle,
        }).createMountedHostApiHandlers?.({ isCurrent: () => true });
        const retired = createPluginEventAutomationSetupSurfaceBinding({
            isSettled: () => false,
            settle,
        }).createMountedHostApiHandlers?.({ isCurrent: () => false });

        await expect(Promise.resolve(current?.handlers.settleEphemeralInput?.(request({
            kind: 'completed',
            input: undefined,
        })))).resolves.toMatchObject({ code: 'invalid_payload' });
        await expect(Promise.resolve(retired?.handlers.settleEphemeralInput?.(request({
            kind: 'cancelled',
        })))).resolves.toMatchObject({ code: 'stale_surface' });
        expect(settle).not.toHaveBeenCalled();
    });
});

it('returns a confirmed Home refusal to the open setup draft with its cause and recovery', async () => {
    const pluginId = 'acme.events';
    const machineId = 'machine-setup';
    const serverId = 'server-setup';
    const occurrenceId = 'setup-occurrence';
    const rendererIdentity = { pluginId, localId: 'repository-picker' };
    const surface = DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1Schema.parse({
        contribution: { pluginId, localId: 'setup' }, occurrenceId, projectionGeneration: 1,
        rendererChain: [rendererIdentity],
        selectedRenderer: {
            identity: rendererIdentity,
            renderer: { kind: 'hostedWeb', contributionId: rendererIdentity.localId, source: { kind: 'artifact', artifact: 'picker' }, requiredHostMethods: [] },
            availability: { state: 'available', reason: 'available', diagnostics: [] },
        },
        executionOrigin: { serverIdentityId: 'srv_setup', materializationRef: { pluginId, machineId, materializationId: 'setup-materialization' } },
        resourceCapability: { readable: true, dynamic: true },
        contributorTargetedContributions: { target: { pluginId, occurrenceId,
            sourceCustody: { kind: 'managed', immutableGenerationId: 'setup-generation', installSource: 'archive' } }, points: [] },
    });
    const projection = publishDaemonMergedProjectionInputs({
        projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {} }),
    });
    const signal = new AbortController();
    const show = vi.spyOn(Modal, 'show').mockReturnValue('setup-modal');
    const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
    try {
        const presented = presentPluginEphemeralInputSurface({
            surface, title: 'Add check', presentation: 'setup', machineId, serverId, holdUntilSettled: true,
            signal: signal.signal,
            watcherSelection: { getSnapshot: () => [], subscribe: () => () => {}, canChoose: () => false },
            projection: { ...projection, pluginProjectionById: { [pluginId]: {
                pluginId, title: 'Events', description: null, version: '1.0.0', enabled: true,
                generation: 1, generationLabel: null, status: null, provenance: null,
                diagnostics: [], actions: [], resources: [], editableSettingsGroups: [],
            } } },
            accountLifetime: { scope: { serverId, accountId: 'account-setup' }, isCurrent: () => true,
                onRetire: () => ({ dispose: () => {} }) },
        });
        const modal = show.mock.calls[0]?.[0];
        if (!modal || !('props' in modal)) throw new Error('Expected the setup draft to open');
        const onSettle: unknown = Reflect.get(modal.props, 'onSettle');
        if (typeof onSettle !== 'function') throw new Error('Expected setup input settlement');
        const input = { repository: 'happier-dev/happier' };
        const binding = createPluginEventAutomationSetupSurfaceBinding({ isSettled: () => false, settle: onSettle });
        const settle = binding.createMountedHostApiHandlers?.({ isCurrent: () => true })?.handlers.settleEphemeralInput;
        if (!settle) throw new Error('Expected a mounted setup input handler');
        const reply = settle(request({ kind: 'completed', input }));
        const settlement = await presented;
        if (settlement.kind !== 'completed' || !('hold' in settlement)) throw new Error('Expected the draft to remain open during Save');
        try {
            const failureCause = { phase: 'home.database.transaction', errorClass: 'HttpStatusError',
                errorCode: 'database_transaction_timeout', httpStatus: 503 } as const;
            expect(settlement.hold.refuse({ reason: 'Home rolled back the write.', failure: {
                status: 'error', errorCode: 'database_transaction_timeout', requestId: 'request-save', retryable: true,
                effectAttempted: false, failureCause, remediation: { kind: 'retry' },
            } })).toBe(true);
            await expect(reply).resolves.toMatchObject({
                code: 'database_transaction_timeout', requestId: 'request-save', retryable: true,
                effectAttempted: false, failureCause, remediation: { kind: 'retry' },
            });
            expect(settlement.input).toEqual(input);
            expect(hide).not.toHaveBeenCalled();
        } finally {
            settlement.hold.close();
        }
    } finally {
        signal.abort();
        show.mockRestore();
        hide.mockRestore();
    }
});

describe('resolvePluginEphemeralInputSurfaceChrome', () => {
    it('titles an automation setup surface with its event description at every width (RU2 residual)', () => {
        for (const phone of [false, true]) {
            const chrome = resolvePluginEphemeralInputSurfaceChrome({
                title: 'New pull request', description: 'Runs when a pull request opens.', presentation: 'setup', phone, footer: null,
            });
            expect(chrome.header).not.toBe('none');
            expect(chrome.title).toBe('New pull request');
            expect(chrome.subtitle).toBe('Runs when a pull request opens.');
        }
    });

    it('draws no second title band for an Action picker on a wide screen, and keeps the phone sheet band', () => {
        const wide = resolvePluginEphemeralInputSurfaceChrome({ title: 'Repository', presentation: 'picker', phone: false, footer: null });
        expect(wide.header).toBe('none');
        expect(wide.title).toBe('Repository');
        const phone = resolvePluginEphemeralInputSurfaceChrome({ title: 'Repository', presentation: 'picker', phone: true, footer: null });
        expect(phone.header).toBe('band');
    });
});
