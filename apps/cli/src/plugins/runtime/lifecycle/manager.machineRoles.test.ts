import { describe, expect, it, vi } from 'vitest';

import type { PluginApi, PluginInvocationContext } from '@happier-dev/plugin-sdk';

import { ingestCanonicalPluginManifest } from '@/plugins/manifest/ingest';
import type { ResolvedContributionRegistry, ResolvedPluginEnablement } from '@/plugins/projection/registry/types';
import { createPluginInvocationHostPolicyResolver } from '../hostAccess/resolve';
import { createPluginInvocationServiceBinding, createUnavailablePluginInvocationServiceBinding } from '../invocation/services/factory';
import { createPluginInvocationPluginEventsService, createStablePluginEventsBroker } from '../invocation/services/events';
import { createUnavailablePluginServices } from '../invocation/services/unavailable';
import type { TargetInvocationServiceOwner } from './contributions/targetHooks';
import { activatePluginRuntimeRegistry } from './manager';

const pluginId = 'acme.intake-channel';
const enabled = { machineEnabled: true, accountEnabled: true, enabled: true } as const;
let generation = 0;

function createIntakeRegistry(enablement: ResolvedPluginEnablement): ResolvedContributionRegistry {
    const ingested = ingestCanonicalPluginManifest({
        schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Intake channel',
        engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' },
        contributes: {
            backgroundServices: [{ id: 'poll-supervisor' }],
            notificationChannels: [{ id: 'alerts', title: 'Intake channel alerts', kind: 'plugin' }],
            machineRoles: [{ id: 'intake', title: 'Intake channel', description: 'Polls the channel on this Machine.',
                partOf: 'intake', backgroundServices: ['poll-supervisor'] }],
        },
    }, { sourceProvenance: 'registryCustodied' });
    if (!ingested.ok) throw new Error(ingested.diagnostics.map(item => item.message).join('\n'));
    return {
        agents: [], actions: [], resources: [],
        activationTargets: [{
            provenance: 'first_party', source: { kind: 'bundled' }, pluginId,
            manifestPath: '/virtual/happier.plugin.json', daemonEntryPath: '/virtual/daemon.mjs',
            sourceSpec: { kind: 'package', locator: '@happier-dev/plugins-intake-channel', trustPolicy: 'bundled_trusted', installPolicy: 'copy' },
            activationEvents: [], manifest: ingested.manifest,
        }],
        catalogEntriesById: Object.freeze({}),
        agentDefinitionsById: new Map(),
        pluginDiagnosticsByPluginId: Object.freeze({}),
        pluginEnablementById: Object.freeze({ [pluginId]: enablement }),
    } as unknown as ResolvedContributionRegistry;
}

async function activateWithCounts(enablement: ResolvedPluginEnablement, reloadPluginIds?: readonly string[]) {
    const resolvePolicy = createPluginInvocationHostPolicyResolver({
        createServiceBinding: (generation, id) => createPluginInvocationServiceBinding(generation, id),
    });
    const invocationServices = {
        createOrdinaryServiceBinding: () => createUnavailablePluginInvocationServiceBinding('1', 'intake-ordinary'),
        resolveInvocationHostPolicy: (target, context) => resolvePolicy(target, context),
        createServices: () => createUnavailablePluginServices(),
    } satisfies TargetInvocationServiceOwner;
    const counts = { entryLoads: 0, serviceRuns: 0 };
    // The alert transport (a chat API in production) is the system boundary.
    const transport = { sent: [] as unknown[] };
    // A supervisor runs until the host aborts it, as a real one does.
    const supervisor = vi.fn(async (context: { signal?: AbortSignal }) => {
        counts.serviceRuns += 1;
        await new Promise<void>(resolve => {
            if (!context.signal || context.signal.aborted) resolve();
            else context.signal.addEventListener('abort', () => resolve(), { once: true });
        });
    });
    // A fresh generation per case: the host caches an activated module per generation.
    generation += 1;
    const registry = await activatePluginRuntimeRegistry({
        contributes: createIntakeRegistry(enablement), generation, invocationServices,
        adoptActivationComponent: vi.fn(),
        // A reload re-activates the changed plugins it names.
        ...(reloadPluginIds ? { pluginIds: reloadPluginIds } : {}),
        resolveActivationSource: () => ({
            kind: 'bundled', moduleId: '@happier-dev/plugins-intake-channel/daemon',
            load: async () => {
                counts.entryLoads += 1;
                return { activate(api: {
                    backgroundServices: { register(id: string, value: typeof supervisor): void };
                    notifications: { registerChannel(id: string, sender: (request: unknown) => Promise<{ ok: true }>): void };
                }) {
                    api.backgroundServices.register('poll-supervisor', supervisor);
                    api.notifications.registerChannel('alerts', async request => { transport.sent.push(request); return { ok: true }; });
                } };
            },
        }),
    });
    registry.startAdoptedBackgroundServices();
    const loadsAtStartup = counts.entryLoads;
    return { registry, counts, transport, loadsAtStartup };
}

async function sendAlert(registry: Awaited<ReturnType<typeof activateWithCounts>>['registry']) {
    await registry.activateContributionsOnDemand([{ pluginId, family: 'notificationChannels', localId: 'alerts' }]);
    const channel = registry.targetRegistrations.find(entry => entry.pluginId === pluginId
        && entry.registration.family === 'notificationChannels' && entry.registration.localId === 'alerts');
    if (!channel) throw new Error('alert channel is not registered');
    await (channel.registration.value as unknown as (request: unknown) => Promise<unknown>)({ title: 'Deploy failed' });
}

describe('plugin Machine roles at the activation owner', () => {
    it('with its role off, the role service never runs and nothing activates automatically, but an alert still sends', async () => {
        const { registry, counts, transport, loadsAtStartup } = await activateWithCounts({
            ...enabled, inactiveMachineRoleIds: [`${pluginId}/intake`],
        });
        try {
            expect(loadsAtStartup).toBe(0);
            await sendAlert(registry);
            registry.startAdoptedBackgroundServices();
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(transport.sent).toEqual([{ title: 'Deploy failed' }]);
            expect(counts).toEqual({ entryLoads: 1, serviceRuns: 0 });
        } finally {
            await registry.dispose();
        }
    });

    it('a reload after the role turned off does not re-activate the plugin', async () => {
        const { registry, counts } = await activateWithCounts({ ...enabled, inactiveMachineRoleIds: [`${pluginId}/intake`] }, [pluginId]);
        try {
            expect(counts).toEqual({ entryLoads: 0, serviceRuns: 0 });
        } finally {
            await registry.dispose();
        }
    });

    it('delivers an Action event from the current publisher after an unrelated role is turned off', async () => {
        const publisher = 'acme.publisher';
        const subscriber = 'acme.subscriber';
        const roleOff = { ...enabled, inactiveMachineRoleIds: [`${pluginId}/intake`] };
        const initial = createIntakeRegistry(enabled);
        const roleTarget = initial.activationTargets[0];
        const makeTarget = (id: string, version: string, contributes: Record<string, unknown>) => {
            const ingested = ingestCanonicalPluginManifest({
                schemaVersion: 2, id, version, displayName: id, engines: { happier: '^0.3.0' },
                runtime: { apiVersion: 1 }, entrypoints: { daemon: './daemon.mjs' }, contributes,
            }, { sourceProvenance: 'registryCustodied' });
            if (!ingested.ok) throw new Error(JSON.stringify(ingested.diagnostics));
            return { ...roleTarget, pluginId: id, manifest: ingested.manifest };
        };
        const action = { id: 'run', title: 'Run', scopes: ['session'], surfaces: ['cli'],
            execution: { target: 'daemon' }, placementBindings: ['primary'], dangerLevel: 'safe' };
        const publication = (id: string) => ({ id, kind: 'event', title: 'Changed' });
        const oldPublisher = makeTarget(publisher, '1.0.0', { events: [publication('before')], actions: [action] });
        const newPublisher = makeTarget(publisher, '2.0.0', { events: [publication('after')], actions: [action] });
        const listener = makeTarget(subscriber, '1.0.0', { actions: [action] });
        const build = (
            target: typeof oldPublisher, pluginIds: readonly string[],
            retainedRegistries: Parameters<typeof activatePluginRuntimeRegistry>[0]['retainedRegistries'] = [],
        ) => activatePluginRuntimeRegistry({
            contributes: { ...initial, activationTargets: [target, listener, roleTarget],
                pluginEnablementById: { [publisher]: enabled, [subscriber]: enabled, [pluginId]: roleOff } },
            generation: ++generation,
            pluginIds,
            retainedRegistries,
            // The component owns only its own registrations.
            activationComponentMode: pluginIds[0] !== pluginId,
            adoptActivationComponent: vi.fn(),
            resolveActivationSource: entry => ({
                kind: 'bundled', moduleId: `${entry.pluginId}/daemon`,
                load: async () => ({ activate(api: PluginApi) {
                    if (entry.pluginId === publisher) {
                        api.actions.register('run', async (_input, context) => {
                            await context.services.events.plugin.emit('after', { value: 1 });
                        });
                    } else {
                        api.actions.register('run', () => {});
                    }
                } }),
            }),
        });
        const oldListener = await build(oldPublisher, [subscriber]);
        const replacement = await build(newPublisher, [publisher]);
        const composed = await build(newPublisher, [pluginId], [replacement, oldListener]);
        const broker = createStablePluginEventsBroker();
        const controller = new AbortController();
        const events = (id: string) => createPluginInvocationPluginEventsService({
            broker, declarationsByPluginId: composed.eventDeclarationsByPluginId, activePluginIds: composed.activatedPluginIds,
            seed: { plugin: { id, version: '2.0.0' }, contribution: { id: 'run', qualifiedId: `${id}/actions/run` },
                occurrenceId: '1', correlationId: id, surface: 'cli', signal: controller.signal, isOccurrenceCurrent: () => true },
        });
        const received: unknown[] = [];
        const subscription = broker.subscribe({
            ref: { pluginId: publisher, localId: 'after' },
            identity: { pluginId: subscriber, pluginVersion: '1.0.0', contributionId: 'run',
                contributionQualifiedId: `${subscriber}/actions/run`, occurrenceId: '1', correlationId: subscriber, surface: 'cli' },
            isCurrent: () => !controller.signal.aborted,
            listener: event => { received.push(event.payload); },
        });
        try {
            const registration = composed.targetRegistrations.find(entry =>
                entry.pluginId === publisher && entry.registration.family === 'actions')?.registration;
            if (registration?.family !== 'actions' || typeof registration.value !== 'function') throw new Error('Action unavailable');
            const handler = registration.value as Parameters<PluginApi['actions']['register']>[1];
            const unavailable = createUnavailablePluginServices();
            const context = { services: { ...unavailable, events: { ...unavailable.events, plugin: events(publisher) } } };
            await handler({}, context as PluginInvocationContext);
            await vi.waitFor(() => expect(received).toEqual([{ value: 1 }]));
        } finally {
            controller.abort();
            await subscription.dispose();
            await composed.dispose();
            await replacement.dispose();
            await oldListener.dispose();
        }
    });

    it('with its role on, the entry loads at startup and the role service runs', async () => {
        const { registry, counts, loadsAtStartup } = await activateWithCounts(enabled);
        try {
            expect(loadsAtStartup).toBe(1);
            await vi.waitFor(() => expect(counts.serviceRuns).toBe(1));
            expect(counts.entryLoads).toBe(1);
        } finally {
            await registry.dispose();
        }
    });
});
