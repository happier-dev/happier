import { expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, PROJECT_SCRIPT_FAILED_HOST_EVENT_V1, BackupOutcomeEventV1ProtocolSchema, MachinePressureEventV1ProtocolSchema,
    type HostEventEnvelope } from '@happier-dev/plugin-sdk/events';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { createMachineOutcomeEventSourceAdapter, machineOutcomeEvents } from './machineOutcomeEvents.js';
import { PLUGIN_MANIFEST } from './manifest.js';

const pluginId = 'happier.machine.services';
const source = { v: 1 as const, serverId: 'home', machineId: 'machine', environmentId: 'environment' };
it('delivers native worktree completion without a configured Event trigger', async () => {
    let listener: ((event: HostEventEnvelope<typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1>) => void | Promise<void>) | undefined;
    const execute = vi.fn(async () => ({ results: [] }));
    // Authenticated host delivery and Action transport are the external boundaries.
    const host = { subscribe(target: { eventId: string }, callback: typeof listener) {
        if (target.eventId === MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1) listener = callback;
        return { dispose() {} };
    } } as unknown as BackgroundServiceContext['services']['events']['host'];
    const context = { signal: new AbortController().signal, services: { actions: { execute } } } as unknown as BackgroundServiceContext;
    const adapter = createMachineOutcomeEventSourceAdapter(host, () => 200, context);
    const subscription = adapter.subscribeWake!(async () => {});
    try {
        await listener?.({ eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' }, payload: {
            kind: 'worktreeRemoved', serverId: 'home', occurredAt: 100, removal: { originRunId: 'origin-run',
                workspace: null, project: null, machineId: 'machine', operationId: 'retire', worktreePath: '/worktree',
                outcome: 'removed', removalKind: 'retired',
            },
        } });
        expect(execute).toHaveBeenCalledWith('automation.event.admit', expect.objectContaining({
            eventRef: { pluginId, localId: 'worktree-removed' }, definitions: [], occurredAt: 100, originRunId: 'origin-run',
            subjectContexts: [{ role: 'context', subject: { kind: 'machine', serverId: 'home', machineId: 'machine' } }],
        }), { signal: context.signal });
    } finally { subscription.dispose(); }
});
function definition(event: string): PluginCheckpointedEventSourceDefinitionV1 {
    return { automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'watch', triggerRevision: 1,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222', eventRef: { pluginId, localId: event },
        sourceInstanceId: event, sourceContractVersion: 1, sourceConfig: source,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { pluginId, machineId: 'machine', materializationId: 'installed' } },
        filter: null, maximumObservationAgeMs: null };
}
it('admits a failed Project Script Run as native Action completion without an Event trigger', async () => {
    type Event = HostEventEnvelope<typeof PROJECT_SCRIPT_FAILED_HOST_EVENT_V1>;
    let listener: ((event: Event) => void | Promise<void>) | undefined;
    const execute = vi.fn(async () => ({ results: [] }));
    const context = { signal: new AbortController().signal, services: { actions: { execute } } } as unknown as BackgroundServiceContext;
    const host = { subscribe(target: { eventId: string }, callback: typeof listener) {
        if (target.eventId === PROJECT_SCRIPT_FAILED_HOST_EVENT_V1) listener = callback;
        return { dispose() {} };
    } } as unknown as BackgroundServiceContext['services']['events']['host'];
    const subscription = createMachineOutcomeEventSourceAdapter(host, () => 200, context).subscribeWake!(async () => {});
    try {
        expect(listener).toBeDefined();
        await listener?.({ eventId: PROJECT_SCRIPT_FAILED_HOST_EVENT_V1, scope: { kind: 'account' }, payload: {
            kind: 'projectScriptFailed', serverId: 'home', machineId: 'machine', occurredAt: 100,
            settlement: { project: { serverId: 'home', projectId: 'project' }, operationId: 'operation',
                originRunId: 'origin-run', errorCode: 'project_command_step_failed' },
        } });
        expect(execute).toHaveBeenCalledExactlyOnceWith('automation.event.admit', expect.objectContaining({
            eventRef: { pluginId, localId: 'project-script-failed' }, definitions: [], occurredAt: 100,
            originRunId: 'origin-run',
            subjectContexts: [
                { role: 'context', subject: { kind: 'machine', serverId: 'home', machineId: 'machine' } },
                { role: 'context', subject: { kind: 'project', serverId: 'home', projectKey: 'project' } },
            ],
        }), { signal: context.signal });
        expect(machineOutcomeEvents['project-script-failed']?.declaration.automation).toMatchObject({
            completesActionIds: ['projects.script.run'], completionOutcome: 'failed',
        });
    } finally { subscription.dispose(); }
});

it('offers settled machine events and their setup Actions through the existing When catalog', () => {
    for (const [localId, completionOutcome] of [['project-setup-finished', 'succeeded'], ['project-setup-failed', 'failed']] as const) {
        const event = PLUGIN_MANIFEST.contributes.events?.find(row => row.id === localId);
        expect(event && 'automation' in event && event.automation).toMatchObject({ completionOutcome });
    }
    for (const localId of ['backup-failed', 'backup-succeeded', 'machine-pressure-changed', 'worktree-removed']) {
        const event = PLUGIN_MANIFEST.contributes.events?.find(row => row.id === localId);
        expect(event?.kind).toBe('event');
        expect(event && 'automation' in event && event.automation).toMatchObject({ eligible: true,
            source: { setupActionRef: { pluginId, localId: localId + '/setup' }, supportedObservationTransports: ['checkpointedPull'] } });
        expect(PLUGIN_MANIFEST.contributes.actions?.find(row => row.id === localId + '/setup')).toBeDefined();
    }
});
it.each([true, false])('projects a successful removal with Workspace association %s as the exact original worktree fact without requiring a backup Environment', async associated => {
    let listener: ((event: HostEventEnvelope<typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1>) => void | Promise<void>) | undefined;
    // The authenticated host transport is the boundary; delivery and source matching remain real.
    const host = { subscribe(target: { eventId: string }, callback: typeof listener) { if (target.eventId === MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1) listener = callback; return { dispose() {} }; } } as unknown as BackgroundServiceContext['services']['events']['host'];
    const adapter = createMachineOutcomeEventSourceAdapter(host, () => 200);
    const selected = { ...definition('worktree-removed'), sourceConfig: { v: 1, serverId: 'home', machineId: 'machine' } };
    const decoded = adapter.decode(selected);
    expect(decoded).not.toBeNull();
    if (!decoded) throw new Error('Expected valid removal source');
    const context = { signal: new AbortController().signal } as BackgroundServiceContext;
    const observe = () => adapter.observe({ context, definition: selected, definitions: [selected], source: decoded, isCurrent: async () => true });
    await observe();
    const wakes: string[] = [];
    adapter.subscribeWake!(async sourceId => { if (sourceId) wakes.push(sourceId); });
    const removal = {
        workspace: associated ? { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/original' } : null,
        project: null, machineId: 'machine', operationId: 'retire', worktreePath: '/original',
        outcome: 'removed' as const, removalKind: 'retired' as const,
    };
    await listener?.({ eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' },
        payload: { kind: 'worktreeRemoved', serverId: 'home', occurredAt: 100, removal } });
    const observed = await observe();
    expect(wakes).toEqual(['worktree-removed']);
    expect(observed.observations).toHaveLength(1);
    expect(observed.observations[0]).toMatchObject({ occurredAt: 100, payload: removal });
});
it.each([true, false].flatMap(associated => [false, true].map(nativeUnavailable => ({ associated, nativeUnavailable }))))('retains the original worktree Event with Workspace association $associated and native admission unavailable $nativeUnavailable', async ({ associated, nativeUnavailable }) => {
    let listener: ((event: HostEventEnvelope<typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1>) => void | Promise<void>) | undefined;
    // The authenticated host transport is the boundary; delivery and source matching remain real.
    const host = { subscribe(target: { eventId: string }, callback: typeof listener) {
        if (target.eventId === MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1) listener = callback;
        return { dispose() {} };
    } } as unknown as BackgroundServiceContext['services']['events']['host'];
    const context = { signal: new AbortController().signal, services: { actions: {
        // SDK Actions reject with PluginError; host ActionExecuteFailure envelopes do not cross this boundary.
        execute: async () => { throw new PluginError({ code: 'automation_event_host_evidence_unavailable' }); },
    } } } as unknown as BackgroundServiceContext;
    const adapter = createMachineOutcomeEventSourceAdapter(host, () => 200, nativeUnavailable ? context : undefined);
    const selected = { ...definition('worktree-removed'), sourceConfig: { v: 1, serverId: 'home', machineId: 'machine' } };
    const decoded = adapter.decode(selected);
    expect(decoded).not.toBeNull();
    if (!decoded) throw new Error('Expected valid removal source');
    const observe = () => adapter.observe({ context, definition: selected, definitions: [selected], source: decoded, isCurrent: async () => true });
    await observe();
    const wakes: string[] = [];
    adapter.subscribeWake!(async sourceId => { if (sourceId) wakes.push(sourceId); });
    const originalPath = associated ? '/original' : '/physical-without-workspace';
    const removal = {
        workspace: associated ? { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: originalPath } : null,
        project: associated ? { serverId: 'home', projectId: 'accepted-project' } : null, machineId: 'machine', operationId: 'retire', worktreePath: originalPath,
        outcome: 'removed' as const, removalKind: 'retired' as const,
    };
    const delivered = listener?.({ eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' },
        payload: { kind: 'worktreeRemoved', serverId: 'home', occurredAt: 100, removal } });
    if (nativeUnavailable) await expect(delivered).rejects.toMatchObject({ code: 'automation_event_host_evidence_unavailable' });
    else await delivered;
    const observed = await observe();
    expect(wakes).toEqual(['worktree-removed']);
    expect(observed.observations).toHaveLength(1);
    expect(observed.observations[0]).toMatchObject({ occurredAt: 100 });
    expect(observed.observations[0]!.payload).toEqual(removal);
    expect(observed.observations[0]!.subjectContexts).toEqual([
        { role: 'context', subject: { kind: 'machine', serverId: 'home', machineId: 'machine' } },
        ...(associated ? [{ role: 'context', subject: { kind: 'project', serverId: 'home', projectKey: 'accepted-project' } }] : []),
    ]);
    if (!associated) expect(observed.observations[0]!.payload).toMatchObject({
        workspace: null, project: null, worktreePath: '/physical-without-workspace',
    });
});
it('projects each matched settled run and pressure transition once, retains arrivals during admission, and has zero idle reads', async () => {
    let listener: ((event: HostEventEnvelope<typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1>) => void | Promise<void>) | undefined;
    let disposed = false;
    // Authenticated host-event transport is the boundary; the adapter and schemas remain real.
    const host = { subscribe(target: { eventId: string }, callback: typeof listener) { if (target.eventId === MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1) listener = callback; return { dispose() { disposed = true; } }; } } as unknown as BackgroundServiceContext['services']['events']['host'];
    const adapter = createMachineOutcomeEventSourceAdapter(host, () => 200);
    const definitions = ['backup-failed', 'backup-succeeded', 'machine-pressure-changed', 'worktree-removed'].map(definition);
    // The retained-outcome Action transport supplies the empty initial snapshot; the summary reader stays real.
    const context = { signal: new AbortController().signal, services: { actions: {
        execute: async () => ({ status: 'ready', outcomes: [], unavailableMachineIds: [] }),
    } } } as unknown as BackgroundServiceContext;
    const observe = async (definition: PluginCheckpointedEventSourceDefinitionV1) => {
        const decoded = adapter.decode(definition);
        if (!decoded) throw new Error('Expected valid source');
        return adapter.observe({ context, definition, definitions, source: decoded, isCurrent: async () => true });
    };
    const save = async (definition: PluginCheckpointedEventSourceDefinitionV1, page: Awaited<ReturnType<typeof observe>>) => {
        if (!page.checkpoint) throw new Error('Expected admission checkpoint');
        await adapter.save({ context, definition, definitions, source, isCurrent: async () => true, checkpoint: page.checkpoint });
    };
    const wakes: string[] = [];
    const subscription = adapter.subscribeWake!(async sourceId => { if (sourceId) wakes.push(sourceId); });
    for (const row of definitions) expect((await observe(row)).observations).toEqual([]);
    const emit = async (payload: HostEventEnvelope<typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1>['payload']) =>
        listener?.({ eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' }, payload });
    const backup = BackupOutcomeEventV1ProtocolSchema.parse({ kind: 'backup', serverId: 'home', machineId: 'machine',
        environmentId: 'environment', operationId: 'failed-run', state: 'failed', occurredAt: 99, errorCode: 'backup_failed' });
    await emit({ ...backup, machineId: 'other' });
    await emit({ ...backup, environmentId: 'other' });
    expect(wakes).toEqual([]);
    await emit(backup);
    await emit({ ...backup, operationId: 'good-run', state: 'succeeded', errorCode: null });
    for (const rule of ['memory', 'cpu', 'disk'] as const) {
        for (const state of ['fired', 'recovered'] as const) await emit(MachinePressureEventV1ProtocolSchema.parse({
            kind: 'pressure', serverId: 'home', machineId: 'machine', since: 100,
            episode: { kind: 'alert', rule, state, at: state === 'fired' ? 102 : 103, ...(rule === 'disk' ? { volumeId: 'root' } : {}) },
        }));
    }
    const failed = await observe(definitions[0]);
    expect(failed.observations.map(row => row.payload)).toEqual([backup]);
    await emit({ ...backup, operationId: 'next-run', occurredAt: 104 });
    await save(definitions[0], failed);
    const next = await observe(definitions[0]);
    expect(next.observations.map(row => row.payload)).toEqual([{ ...backup, operationId: 'next-run', occurredAt: 104 }]);
    const succeeded = await observe(definitions[1]);
    const pressure = await observe(definitions[2]);
    expect(succeeded.observations).toHaveLength(1);
    expect(pressure.observations).toHaveLength(6);
    expect(new Set(pressure.observations.map(row => row.occurrenceId)).size).toBe(6);
    for (const [index, page] of [[0, next], [1, succeeded], [2, pressure]] as const) {
        await save(definitions[index], page);
        const idle = await observe(definitions[index]);
        expect(idle.observations).toEqual([]);
        expect(idle.nextEligibleAt).toBeNull();
    }
    await adapter.retire!({ context, definitions: [], revision: 'removed', isCurrent: async () => true });
    const before = wakes.length;
    await emit(backup);
    expect(wakes).toHaveLength(before);
    subscription.dispose();
    expect(disposed).toBe(true);
});

it('keeps settled Guard and quota identities stable across replay and projects changed credential reasons separately', async () => {
    let listener: ((event: HostEventEnvelope<typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1>) => void | Promise<void>) | undefined;
    // Only authenticated host transport is replaced; projection and checkpointing stay real.
    const host = { subscribe(target: { eventId: string }, callback: typeof listener) {
        if (target.eventId === MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1) listener = callback;
        return { dispose() {} };
    } } as unknown as BackgroundServiceContext['services']['events']['host'];
    const adapter = createMachineOutcomeEventSourceAdapter(host, () => 900);
    const definitions = ['guard-stopped', 'connected-account-quota-changed', 'connected-account-credential-attention'].map(event => ({
        ...definition(event), sourceConfig: { v: 1, serverId: 'home', machineId: 'machine' },
    }));
    const context = { signal: new AbortController().signal } as BackgroundServiceContext;
    const observe = async (selected: PluginCheckpointedEventSourceDefinitionV1) => {
        const decoded = adapter.decode(selected);
        expect(decoded).not.toBeNull();
        if (!decoded) throw new Error(`Expected native source ${selected.eventRef.localId}`);
        return adapter.observe({ context, definition: selected, definitions, source: decoded, isCurrent: async () => true });
    };
    for (const selected of definitions) expect((await observe(selected)).observations).toEqual([]);
    adapter.subscribeWake!(async () => {});
    const emit = async (payload: HostEventEnvelope<typeof MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1>['payload']) =>
        listener?.({ eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' }, payload });
    const guard = { kind: 'guard_stop', serverId: 'home', machineId: 'machine', sessionId: 'session',
        at: 100, settledAt: 110, rule: 'idle_sessions' } as const;
    await emit(guard); await emit(guard);
    const quota = { kind: 'connected_service_quota', serverId: 'home', machineId: 'machine',
        serviceId: 'happier.agent.claude/claude-subscription', groupId: 'group', profileId: 'profile',
        phase: 'blocked', cycleId: 'cycle', issueFingerprint: 'issue', occurredAt: 200, limitCategory: 'usage_limit' } as const;
    await emit(quota); await emit({ ...quota, occurredAt: 800 });
    const credential = { kind: 'credential_health', serverId: 'home', machineId: 'machine',
        account: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'profile' },
        status: 'needs_reauth', reason: 'invalid_grant', occurredAt: 300 } as const;
    await emit(credential); await emit(credential);
    await emit({ ...credential, reason: 'missing_refresh_token', occurredAt: 400 });
    const [guardPage, quotaPage, credentialPage] = await Promise.all(definitions.map(observe));
    expect(guardPage!.observations.map(row => row.payload)).toEqual([guard, guard]);
    expect(guardPage!.observations[0]).toMatchObject({ subjectContexts: [
        { role: 'context', subject: { kind: 'machine', serverId: 'home', machineId: 'machine' } },
        { role: 'context', subject: { kind: 'session', serverId: 'home', sessionId: 'session' } },
    ] });
    expect(new Set(guardPage!.observations.map(row => row.occurrenceId)).size).toBe(1);
    expect(quotaPage!.observations).toHaveLength(2);
    expect(new Set(quotaPage!.observations.map(row => row.occurrenceId)).size).toBe(1);
    expect(credentialPage!.observations).toHaveLength(3);
    expect(new Set(credentialPage!.observations.map(row => row.occurrenceId)).size).toBe(2);
    expect(credentialPage!.observations[0]!.payload).toEqual(credential);
});
