import { describe, expect, expectTypeOf, it } from 'vitest';

import {
    createPluginEventAutomationSetupResultV1JsonSchema as canonicalCreatePluginEventAutomationSetupResultV1JsonSchema,
    PluginEventAutomationSetupResultV1Schema as canonicalPluginEventAutomationSetupResultV1Schema,
} from '@happier-dev/protocol/automations/event-setup-result';
import {
    PluginEventAutomationHistoryGapResetActionInputV1JsonSchema as canonicalPluginEventAutomationHistoryGapResetActionInputV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionInputV1Schema as canonicalPluginEventAutomationHistoryGapResetActionInputV1Schema,
    PluginEventAutomationHistoryGapResetActionResultV1JsonSchema as canonicalPluginEventAutomationHistoryGapResetActionResultV1JsonSchema,
    PluginEventAutomationHistoryGapResetActionResultV1Schema as canonicalPluginEventAutomationHistoryGapResetActionResultV1Schema,
} from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import type {
    PluginEventAutomationSetupResultV1 as CanonicalPluginEventAutomationSetupResultV1,
} from '@happier-dev/protocol/automations/event-setup-result';
import type {
    PluginEventAutomationHistoryGapResetActionInputV1 as CanonicalPluginEventAutomationHistoryGapResetActionInputV1,
    PluginEventAutomationHistoryGapResetActionResultV1 as CanonicalPluginEventAutomationHistoryGapResetActionResultV1,
} from '@happier-dev/protocol/automations/event-history-gap-reset-action';
import * as publicEvents from './events/index.js';
import { definePlugin } from './definePlugin.js';
import type {
    EventSubscriptionTarget,
    HostEventEnvelope,
    HostEventId,
    HostEventPayloadById,
    HostEventScopeById,
    HostEventTarget,
} from './events.js';
import type { EventSubscriptionTargetV1 } from '@happier-dev/protocol';
import type {
    AutomationRunStateChangedHostEventV1,
    HostEventEnvelope as ProtocolHostEventEnvelope,
    HostEventTarget as ProtocolHostEventTarget,
} from '@happier-dev/protocol';
import type {
    PluginEventAutomationHistoryGapResetActionInputV1,
    PluginEventAutomationHistoryGapResetActionResultV1,
    PluginEventAutomationSetupResultV1,
    PluginEventDispositionV1,
    PluginEventObservationV1,
    PluginEventSourceConnectionStatusV1,
} from './events/index.js';
import type { PluginInvocationContext } from './invocation.js';
import { PluginError } from './errors.js';

function sourceDefinition(triggerId: string) {
    return {
        automationId: '11111111-1111-4111-8111-111111111111',
        triggerId,
        triggerRevision: 1,
        eventRef: { pluginId: 'com.example.events', localId: 'message-received' },
        sourceInstanceId: `source:${triggerId}`,
        sourceSelectorId: '22222222-2222-4222-8222-222222222222',
        sourceContractVersion: 1,
        sourceConfig: { v: 1 },
        observationTransport: {
            kind: 'checkpointedPull' as const,
            watcherMaterializationRef: {
                pluginId: 'com.example.events',
                machineId: 'machine-1',
                materializationId: 'materialization-1',
            },
        },
        filter: null,
        maximumObservationAgeMs: null,
    };
}

describe('EventsService contract', () => {
    it('settles a typed admission refusal with its safe cause instead of losing it', async () => {
        const reports: unknown[] = [];
        const context = {
            signal: new AbortController().signal,
            services: { actions: { async execute(actionId: string, input: unknown) {
                if (actionId === 'automation.event.sources.list') return {
                    kind: 'page', revision: '1', definitions: [sourceDefinition('trigger-1')], nextCursor: null,
                };
                if (actionId === 'automation.event.admit') throw new PluginError({
                    code: 'verification_purpose', retryable: false,
                    message: 'Private admission diagnostic', details: { private: 'never-publish' },
                });
                if (actionId === 'automation.event.source.status.report') { reports.push(input); return {}; }
                throw new Error(`Unexpected Action ${actionId}`);
            } } },
        } as unknown as PluginInvocationContext;
        await expect(publicEvents.admitCheckpointedPluginEventObservationV1({
            eventRef: sourceDefinition('trigger-1').eventRef, sourceInstanceId: 'source:trigger-1',
            sourceContractVersion: 1, occurrenceId: 'occurrence-1', occurredAt: 1,
            observationReceivedAt: 1, observedDelta: 1, payload: {},
        }, context)).resolves.toEqual({ kind: 'unsettled', failure: { code: 'verification_purpose', retryable: false } });
        expect(reports).toContainEqual(expect.objectContaining({ kind: 'source', state: 'attention',
            code: 'verification_purpose', nextRetryAt: null, observedDelta: 1, admittedDelta: 0 }));
        expect(JSON.stringify(reports)).not.toContain('Private admission diagnostic');
        expect(JSON.stringify(reports)).not.toContain('never-publish');
    });

    it.each(['checkpointedPull', 'socket', 'durablePush'] as const)(
        'projects a missing computer according to the %s delivery contract',
        async transport => {
            const source = sourceDefinition('trigger-1');
            const webhookEndpointId = 'wh_ep_AAECAwQFBgcICQoLDA0ODw';
            const observationTransport = transport === 'durablePush' ? {
                kind: transport, webhookEndpointId,
                endpointMaterializationRef: source.observationTransport.watcherMaterializationRef, observationStartsAt: 0,
            }
                : { ...source.observationTransport, kind: transport };
            const reports: unknown[] = [];
            const context = {
                signal: new AbortController().signal,
                services: { actions: { async execute(actionId: string, input: unknown) {
                    if (actionId === 'automation.event.sources.list') return {
                        kind: 'page', revision: '1', definitions: [{ ...source, observationTransport }], nextCursor: null,
                    };
                    if (actionId === 'automation.event.admit') return {
                        results: [{ kind: 'blocked', reason: 'noEnabledAssignment', checkpointSafe: false }],
                    };
                    if (actionId === 'automation.event.source.status.report') { reports.push(input); return {}; }
                    throw new Error(`Unexpected Action ${actionId}`);
                } } },
            } as unknown as PluginInvocationContext;
            const observation = {
                eventRef: source.eventRef, sourceInstanceId: source.sourceInstanceId, sourceContractVersion: 1,
                occurrenceId: 'occurrence-1', occurredAt: 1, observationReceivedAt: 1,
                observedDelta: 1 as const, payload: {},
            };
            const disposition = transport === 'durablePush'
                ? await publicEvents.admitDurablePushPluginEventObservationV1(observation, context, webhookEndpointId)
                : transport === 'socket' ? await publicEvents.admitSessionSocketPluginEventObservationV1(observation, context)
                    : await publicEvents.admitCheckpointedPluginEventObservationV1(observation, context);
            expect(disposition.kind).toBe(transport === 'durablePush' ? 'checkpointSafe' : 'unsettled');
            expect(reports).toContainEqual(expect.objectContaining(transport === 'durablePush'
                ? { kind: 'source', state: 'observing', code: 'none', lastDispositionAt: 1, admittedDelta: 0, skippedDelta: 1 }
                : { kind: 'source', state: 'attention', code: 'admissionUnavailable', lastDispositionAt: null, admittedDelta: 0, skippedDelta: 0 }));
        },
    );

    it('names the refusal when the current definitions cannot be read', async () => {
        const context = {
            signal: new AbortController().signal,
            services: { actions: { async execute() {
                throw new PluginError({ code: 'automation_event_requester_unavailable', retryable: false,
                    message: 'Private catalog diagnostic' });
            } } },
        } as unknown as PluginInvocationContext;
        const observation = { eventRef: sourceDefinition('trigger-1').eventRef, sourceContractVersion: 1 };
        const buildObservation = () => { throw new Error('An unread catalog has nothing to observe'); };
        const refused = { kind: 'unsettled', failure: { code: 'automation_event_requester_unavailable', retryable: false } };
        await expect(publicEvents.admitCheckpointedPluginEventObservationForSourcesV1({
            ...observation, sourceInstanceIds: ['source:trigger-1'], buildObservation,
        }, context)).resolves.toEqual(refused);
        await expect(publicEvents.admitDurablePushPluginEventObservationForSourcesV1(
            () => null, context, 'webhook-1',
        )).resolves.toEqual(refused);
    });

    it('retains an author-declared durable-push webhook reference through the public manifest', () => {
        const sourceConfigSchema = { type: 'object' as const, additionalProperties: false, properties: {
            delivery: { type: 'object' as const, additionalProperties: false, properties: { endpointId: { type: 'string' as const } } },
        } };
        const plugin = definePlugin({ id: 'com.example.events', version: '1.0.0',
            actions: {
                setup: { title: 'Set up source', execution: { target: 'daemon' }, surfaces: ['plugin'], dangerLevel: 'safe',
                    resultSchema: publicEvents.createPluginEventAutomationSetupResultV1JsonSchema(1, sourceConfigSchema),
                    run: async () => null },
                receive: { title: 'Receive delivery', execution: { target: 'daemon' }, surfaces: ['plugin'], dangerLevel: 'safe', run: async () => null },
            },
            webhooks: { delivery: { title: 'Delivery', verifier: { kind: 'github_hmac_sha256_v1', routing: 'accountEndpoint' }, handlerAction: { localId: 'receive' } } },
            events: { changed: { declaration: { kind: 'event', title: 'Changed', payloadSchema: { type: 'object' },
                automation: { v: 1, eligible: true, source: { sourceContractVersion: 1,
                    supportedObservationTransports: ['checkpointedPull', 'durablePush'], sourceConfigSchema,
                    webhookContributionRef: { pluginId: 'com.example.events', localId: 'delivery' },
                    setupActionRef: { pluginId: 'com.example.events', localId: 'setup' },
                } },
            } } },
        });
        expect(plugin.manifest.contributes.events?.[0]).toMatchObject({ automation: { source: {
            webhookContributionRef: { pluginId: 'com.example.events', localId: 'delivery' },
            supportedObservationTransports: ['checkpointedPull', 'durablePush'],
        } } });
    });

    it('keeps typed plugin and Host Event namespaces distinct', () => {
        expectTypeOf<'@happier/runtime/turn-complete'>().toMatchTypeOf<HostEventId>();
        expectTypeOf<HostEventPayloadById['@happier/runtime/turn-complete']>()
            .toMatchTypeOf<Readonly<{ kind: 'turn-complete'; sessionId: string }>>();
        expectTypeOf<HostEventScopeById['@happier/runtime/turn-complete']>()
            .toEqualTypeOf<Readonly<{ kind: 'current-session' }> | Readonly<{ kind: 'session'; sessionId: string }>>();
        expectTypeOf<HostEventEnvelope<'@happier/runtime/turn-complete'>['payload']>()
            .toEqualTypeOf<HostEventPayloadById['@happier/runtime/turn-complete']>();
        expectTypeOf<HostEventEnvelope<'@happier/runtime/turn-complete'>['scope']>()
            .toEqualTypeOf<Readonly<{ kind: 'session'; sessionId: string }>>();
        expectTypeOf<'@happier/automation/run-state-changed'>().toMatchTypeOf<HostEventId>();
        expectTypeOf<HostEventScopeById['@happier/automation/run-state-changed']>()
            .toEqualTypeOf<Readonly<{ kind: 'account' }>>();
        expectTypeOf<HostEventEnvelope<'@happier/automation/run-state-changed'>['payload']>()
            .toEqualTypeOf<AutomationRunStateChangedHostEventV1>();
        expectTypeOf<HostEventEnvelope<'@happier/automation/run-state-changed'>['scope']>()
            .toEqualTypeOf<Readonly<{ kind: 'account' }>>();
        expectTypeOf<HostEventTarget>().toEqualTypeOf<ProtocolHostEventTarget>();
        expectTypeOf<HostEventEnvelope>().toEqualTypeOf<ProtocolHostEventEnvelope>();
        expectTypeOf<Readonly<{
            eventId: '@happier/runtime/turn-complete';
            scope: Readonly<{ kind: 'account' }>;
        }>>().not.toMatchTypeOf<HostEventTarget>();
        expect(true).toBe(true);
    });

    it('uses the exact Protocol subscription target shape', () => {
        expectTypeOf<EventSubscriptionTarget>().toEqualTypeOf<EventSubscriptionTargetV1>();
        expectTypeOf<EventSubscriptionTargetV1>().toEqualTypeOf<EventSubscriptionTarget>();
        expect(true).toBe(true);
    });

    it('projects the canonical Automation source setup result through the public Event surface', () => {
        expect(publicEvents.PluginEventAutomationSetupResultV1Schema)
            .toBe(canonicalPluginEventAutomationSetupResultV1Schema);
        expect(publicEvents.createPluginEventAutomationSetupResultV1JsonSchema)
            .toBe(canonicalCreatePluginEventAutomationSetupResultV1JsonSchema);
        expectTypeOf<PluginEventAutomationSetupResultV1>()
            .toEqualTypeOf<CanonicalPluginEventAutomationSetupResultV1>();
    });

    it('exposes one provider-neutral checkpointed Event admission bridge', () => {
        expect(publicEvents.admitCheckpointedPluginEventObservationV1).toBeTypeOf('function');
        expectTypeOf<Parameters<typeof publicEvents.admitCheckpointedPluginEventObservationV1>[0]>()
            .toEqualTypeOf<PluginEventObservationV1>();
        expectTypeOf<Awaited<ReturnType<typeof publicEvents.admitCheckpointedPluginEventObservationV1>>>()
            .toEqualTypeOf<PluginEventDispositionV1>();
    });

    it('exposes the truthful session-socket Event admission bridge with the same observation contract', () => {
        expect(publicEvents.admitSessionSocketPluginEventObservationV1).toBeTypeOf('function');
        expectTypeOf<Parameters<typeof publicEvents.admitSessionSocketPluginEventObservationV1>[0]>()
            .toEqualTypeOf<PluginEventObservationV1>();
        expectTypeOf<Awaited<ReturnType<typeof publicEvents.admitSessionSocketPluginEventObservationV1>>>()
            .toEqualTypeOf<PluginEventDispositionV1>();
    });

    it('projects idle connection readiness and history gaps through the same complete source scan and status owner', async () => {
        const reports: unknown[] = [];
        const context = {
            signal: new AbortController().signal,
            services: {
                actions: {
                    execute: async (actionId: string, input: unknown) => {
                        if (actionId === 'automation.event.sources.list') {
                            return {
                                kind: 'page',
                                revision: '7',
                                definitions: [
                                    {
                                        automationId: '11111111-1111-4111-8111-111111111111',
                                        triggerId: 'trigger-1',
                                        triggerRevision: 2,
                                        eventRef: { pluginId: 'com.example.channels', localId: 'message' },
                                        sourceInstanceId: 'provider:connection:one:source:one',
                                        sourceSelectorId: '22222222-2222-4222-8222-222222222222',
                                        sourceContractVersion: 1,
                                        sourceConfig: { v: 1 },
                                        observationTransport: {
                                            kind: 'socket',
                                            watcherMaterializationRef: {
                                                pluginId: 'com.example.channels',
                                                machineId: 'machine-1',
                                                materializationId: 'materialization-1',
                                            },
                                        },
                                        filter: null,
                                        maximumObservationAgeMs: null,
                                    },
                                    {
                                        automationId: '33333333-3333-4333-8333-333333333333',
                                        triggerId: 'trigger-2',
                                        triggerRevision: 3,
                                        eventRef: { pluginId: 'com.example.channels', localId: 'message' },
                                        sourceInstanceId: 'provider:connection:two:source:two',
                                        sourceSelectorId: '44444444-4444-4444-8444-444444444444',
                                        sourceContractVersion: 1,
                                        sourceConfig: { v: 1 },
                                        observationTransport: {
                                            kind: 'socket',
                                            watcherMaterializationRef: {
                                                pluginId: 'com.example.channels',
                                                machineId: 'machine-1',
                                                materializationId: 'materialization-1',
                                            },
                                        },
                                        filter: null,
                                        maximumObservationAgeMs: null,
                                    },
                                ],
                                nextCursor: null,
                            };
                        }
                        if (actionId === 'automation.event.source.status.report') {
                            reports.push(input);
                            return {};
                        }
                        throw new Error(`unexpected Action ${actionId}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const input = {
            eventRef: { pluginId: 'com.example.channels', localId: 'message' },
            sourceContractVersion: 1,
            sourceInstanceIdPrefix: 'provider:connection:one:',
            scope: { kind: 'socket' as const },
        };

        await publicEvents.projectPluginEventSourceConnectionStatusV1({
            ...input,
            status: 'ready',
        }, context);
        await publicEvents.projectPluginEventSourceConnectionStatusV1({
            ...input,
            status: 'historyGap',
        }, context);

        expectTypeOf<PluginEventSourceConnectionStatusV1>()
            .toEqualTypeOf<'ready' | 'reconnecting' | 'historyGap'>();
        expect(reports).toEqual([
            {
                kind: 'catalogReconciliation',
                scope: { kind: 'socket' },
                observedRevision: '7',
                adoptedRevision: '7',
                state: 'current',
                scanStartedAt: null,
                nextRetryAt: null,
            },
            expect.objectContaining({
                kind: 'source',
                triggerId: 'trigger-1',
                state: 'observing',
                code: 'none',
                observedDelta: 0,
                admittedDelta: 0,
                skippedDelta: 0,
            }),
            {
                kind: 'catalogReconciliation',
                scope: { kind: 'socket' },
                observedRevision: '7',
                adoptedRevision: '7',
                state: 'current',
                scanStartedAt: null,
                nextRetryAt: null,
            },
            expect.objectContaining({
                kind: 'source',
                triggerId: 'trigger-1',
                state: 'attention',
                code: 'historyGap',
                observedDelta: 0,
                admittedDelta: 0,
                skippedDelta: 0,
            }),
        ]);
        for (const report of reports.filter((candidate) => (
            typeof candidate === 'object'
            && candidate !== null
            && 'kind' in candidate
            && candidate.kind === 'source'
        ))) {
            expect(report).not.toHaveProperty('lastObservedAt');
            expect(report).not.toHaveProperty('lastDispositionAt');
        }
    });

    it('rejects an empty source-list continuation before following its cursor', async () => {
        const actionIds: string[] = [];
        const context = {
            signal: new AbortController().signal,
            services: {
                actions: {
                    execute: async (actionId: string) => {
                        actionIds.push(actionId);
                        if (actionId === 'automation.event.sources.list') {
                            return {
                                kind: 'page',
                                revision: '7',
                                definitions: [],
                                nextCursor: 'page-2',
                            };
                        }
                        throw new Error(`unexpected Action ${actionId}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        await expect(publicEvents.admitCheckpointedPluginEventObservationV1({
            eventRef: { pluginId: 'com.example.events', localId: 'message-received' },
            sourceInstanceId: 'source-1',
            sourceContractVersion: 1,
            occurrenceId: 'occurrence-1',
            occurredAt: 1,
            observationReceivedAt: 1,
            observedDelta: 1,
            payload: {},
        }, context)).resolves.toEqual({ kind: 'unsettled' });
        expect(actionIds).toEqual(['automation.event.sources.list']);
    });

    it('publishes checkpointed pull status only for a source with a matching definition', async () => {
        const definition = sourceDefinition('trigger-1');
        const reports: unknown[] = [];
        let armed = false;
        let admissions = 0;
        const context = {
            signal: new AbortController().signal,
            services: { actions: { async execute(actionId: string, input: unknown) {
                if (actionId === 'automation.event.sources.list') return {
                    kind: 'page', revision: armed ? '2' : '1', definitions: armed ? [definition] : [], nextCursor: null,
                };
                if (actionId === 'automation.event.admit') {
                    admissions++;
                    return { results: [{ kind: 'admitted', runId: 'run-1', checkpointSafe: true }] };
                }
                if (actionId === 'automation.event.source.status.report') { reports.push(input); return {}; }
                throw new Error(`Unexpected Action ${actionId}`);
            } } },
        } as unknown as PluginInvocationContext;
        const observe = (occurrenceId: string) => publicEvents.admitCheckpointedPluginEventObservationV1({
            eventRef: definition.eventRef, sourceInstanceId: definition.sourceInstanceId, sourceContractVersion: 1,
            occurrenceId, occurredAt: 1, observationReceivedAt: 1, observedDelta: 1, payload: {},
        }, context);

        await expect(observe('unarmed-1')).resolves.toEqual({ kind: 'checkpointSafe' });
        await expect(observe('unarmed-2')).resolves.toEqual({ kind: 'checkpointSafe' });
        expect(admissions).toBe(0);
        expect(reports).toHaveLength(0);

        armed = true;
        await expect(observe('armed')).resolves.toMatchObject({ kind: 'checkpointSafe' });
        expect(admissions).toBe(1);
        expect(reports).toEqual([
            expect.objectContaining({ kind: 'catalogReconciliation', state: 'current', adoptedRevision: '2' }),
            expect.objectContaining({ kind: 'source', triggerId: definition.triggerId, admittedDelta: 1 }),
        ]);
    });

    it('keeps an observation unsettled when host Action policy defers admission for approval', async () => {
        const reports: unknown[] = [];
        const context = {
            signal: new AbortController().signal,
            services: {
                actions: {
                    execute: async (actionId: string, input: unknown) => {
                        if (actionId === 'automation.event.sources.list') {
                            return {
                                kind: 'page',
                                revision: '7',
                                definitions: [sourceDefinition('trigger-1')],
                                nextCursor: null,
                            };
                        }
                        if (actionId === 'automation.event.admit') {
                            return {
                                kind: 'approval_request_created',
                                artifactId: 'artifact-1',
                                actionId: 'action-1',
                            };
                        }
                        if (actionId === 'automation.event.source.status.report') {
                            reports.push(input);
                            return {};
                        }
                        throw new Error(`unexpected Action ${actionId}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        await expect(publicEvents.admitCheckpointedPluginEventObservationV1({
            eventRef: { pluginId: 'com.example.events', localId: 'message-received' },
            sourceInstanceId: 'source:trigger-1',
            sourceContractVersion: 1,
            occurrenceId: 'occurrence-1',
            occurredAt: 1,
            observationReceivedAt: 1,
            observedDelta: 1,
            payload: {},
        }, context)).resolves.toEqual({ kind: 'unsettled', failure: { code: 'admissionUnavailable' } });
        expect(reports).toContainEqual(expect.objectContaining({
            kind: 'source',
            triggerId: 'trigger-1',
            state: 'attention',
            code: 'admissionUnavailable',
            observedDelta: 1,
            admittedDelta: 0,
            skippedDelta: 0,
        }));
    });

    it.each([
        ['an empty continuation', [
            { kind: 'page', revision: '7', definitions: [], nextCursor: 'page-2' },
        ]],
        ['a revision-drifting continuation', [
            {
                kind: 'page',
                revision: '7',
                definitions: [sourceDefinition('trigger-1')],
                nextCursor: 'page-2',
            },
            {
                kind: 'page',
                revision: '8',
                definitions: [sourceDefinition('trigger-2')],
                nextCursor: null,
            },
        ]],
        ['a repeated continuation cursor', [
            {
                kind: 'page',
                revision: '7',
                definitions: [sourceDefinition('trigger-1')],
                nextCursor: 'page-2',
            },
            {
                kind: 'page',
                revision: '7',
                definitions: [sourceDefinition('trigger-2')],
                nextCursor: 'page-2',
            },
        ]],
    ])('publishes no connection status for %s', async (_name, pages) => {
        const reports: unknown[] = [];
        let pageIndex = 0;
        const context = {
            signal: new AbortController().signal,
            services: {
                actions: {
                    execute: async (actionId: string, input: unknown) => {
                        if (actionId === 'automation.event.sources.list') {
                            const page = pages[pageIndex++];
                            if (page === undefined) throw new Error('unexpected additional source-list page');
                            return page;
                        }
                        if (actionId === 'automation.event.source.status.report') {
                            reports.push(input);
                            return {};
                        }
                        throw new Error(`unexpected Action ${actionId}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        await publicEvents.projectPluginEventSourceConnectionStatusV1({
            eventRef: { pluginId: 'com.example.events', localId: 'message-received' },
            sourceContractVersion: 1,
            sourceInstanceIdPrefix: 'source:',
            scope: { kind: 'checkpointedPull' },
            status: 'ready',
        }, context);

        expect(reports).toEqual([]);
    });

    it('admits the source list through the canonical Protocol result schema before catalog side effects', async () => {
        const actionIds: string[] = [];
        const context = {
            signal: new AbortController().signal,
            services: {
                actions: {
                    execute: async (actionId: string) => {
                        actionIds.push(actionId);
                        if (actionId === 'automation.event.sources.list') {
                            return {
                                kind: 'page',
                                revision: '7',
                                definitions: [],
                                nextCursor: null,
                                unexpected: true,
                            };
                        }
                        throw new Error(`unexpected Action ${actionId}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        await expect(publicEvents.admitCheckpointedPluginEventObservationV1({
            eventRef: { pluginId: 'com.example.events', localId: 'message-received' },
            sourceInstanceId: 'source-1',
            sourceContractVersion: 1,
            occurrenceId: 'occurrence-1',
            occurredAt: 1,
            observationReceivedAt: 1,
            observedDelta: 1,
            payload: {},
        }, context)).resolves.toEqual({ kind: 'unsettled' });
        expect(actionIds).toEqual(['automation.event.sources.list']);
    });
    it('projects the canonical host-filled history-gap recovery Action contract through the public Event surface', () => {
        expect(publicEvents.PluginEventAutomationHistoryGapResetActionInputV1JsonSchema)
            .toBe(canonicalPluginEventAutomationHistoryGapResetActionInputV1JsonSchema);
        expect(publicEvents.PluginEventAutomationHistoryGapResetActionInputV1Schema)
            .toBe(canonicalPluginEventAutomationHistoryGapResetActionInputV1Schema);
        expect(publicEvents.PluginEventAutomationHistoryGapResetActionResultV1JsonSchema)
            .toBe(canonicalPluginEventAutomationHistoryGapResetActionResultV1JsonSchema);
        expect(publicEvents.PluginEventAutomationHistoryGapResetActionResultV1Schema)
            .toBe(canonicalPluginEventAutomationHistoryGapResetActionResultV1Schema);
        expectTypeOf<PluginEventAutomationHistoryGapResetActionInputV1>()
            .toEqualTypeOf<CanonicalPluginEventAutomationHistoryGapResetActionInputV1>();
        expectTypeOf<PluginEventAutomationHistoryGapResetActionResultV1>()
            .toEqualTypeOf<CanonicalPluginEventAutomationHistoryGapResetActionResultV1>();
    });

    it('queries a pair of exact sources in one catalog call and skips building payload when empty', async () => {
        const listRequests: unknown[] = [];
        const admitRequests: unknown[] = [];
        const reports: unknown[] = [];
        let matchedDefinitions: ReturnType<typeof sourceDefinition>[] = [];
        let buildCount = 0;

        const context = {
            signal: new AbortController().signal,
            services: {
                actions: {
                    async execute(actionId: string, input: unknown) {
                        if (actionId === 'automation.event.sources.list') {
                            listRequests.push(input);
                            return { kind: 'page', revision: '9', definitions: matchedDefinitions, nextCursor: null };
                        }
                        if (actionId === 'automation.event.admit') {
                            admitRequests.push(input);
                            return {
                                results: matchedDefinitions.map((_, index) => ({
                                    kind: 'admitted',
                                    runId: `run-${index + 1}`,
                                    checkpointSafe: true,
                                })),
                            };
                        }
                        if (actionId === 'automation.event.source.status.report') {
                            reports.push(input);
                            return {};
                        }
                        throw new Error(`Unexpected Action ${actionId}`);
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const eventRef = { pluginId: 'com.example.events', localId: 'message-received' };
        const buildObservation = () => {
            buildCount += 1;
            return {
                occurrenceId: 'occurrence-1',
                occurredAt: 100,
                observationReceivedAt: 101,
                observedDelta: 1 as const,
                payload: { built: true },
            };
        };

        await expect(publicEvents.admitCheckpointedPluginEventObservationForSourcesV1({
            eventRef,
            sourceInstanceIds: ['source:machine', 'source:database', 'source:machine'],
            sourceContractVersion: 2,
            buildObservation,
        }, context)).resolves.toEqual({ kind: 'checkpointSafe' });

        expect(listRequests).toEqual([{
            transport: { kind: 'checkpointedPull' },
            source: {
                eventRef,
                sourceInstanceIds: ['source:machine', 'source:database'],
                sourceContractVersion: 2,
            },
        }]);
        expect(buildCount).toBe(0);
        expect(admitRequests).toHaveLength(0);
        expect(reports).toHaveLength(0);

        const machineDef = { ...sourceDefinition('trigger-machine'), sourceInstanceId: 'source:machine', sourceContractVersion: 2 };
        const dbDef = { ...sourceDefinition('trigger-db'), sourceInstanceId: 'source:database', sourceContractVersion: 2 };
        matchedDefinitions = [machineDef, dbDef];

        const disposition = await publicEvents.admitCheckpointedPluginEventObservationForSourcesV1({
            eventRef,
            sourceInstanceIds: ['source:machine', 'source:database'],
            sourceContractVersion: 2,
            buildObservation,
        }, context);

        expect(disposition.kind).toBe('checkpointSafe');
        expect(disposition.admissions?.map(entry => entry.observation.sourceInstanceId)).toEqual([
            'source:machine',
            'source:database',
        ]);
        expect(listRequests).toHaveLength(2);
        expect(buildCount).toBe(1);
        expect(admitRequests).toEqual([expect.objectContaining({
            eventRef,
            occurrenceId: 'occurrence-1',
            payload: { built: true },
            definitions: [
                expect.objectContaining({ triggerId: 'trigger-machine' }),
                expect.objectContaining({ triggerId: 'trigger-db' }),
            ],
        })]);
    });
});
