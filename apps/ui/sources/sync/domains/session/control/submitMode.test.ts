import { resolveSessionComposerSendActions } from './submitMode';
import { describe, expect, it } from 'vitest';
import { supportsAgentInFlightSteer } from '@happier-dev/agents';

import {
    getSessionBusySendBehaviorSettings,
    resolveSessionBusySendBehavior,
} from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import {
    decideSessionMessageDelivery,
    supportsInFlightSteerUserMessage,
    type BusySteerSendPolicy,
    type MessageSendMode,
} from './submitMode';

const now = 1_000_000;
const idle = {
    active: true,
    presence: 'online',
    agentStateVersion: 1,
    pendingVersion: 0,
    pendingCount: 0,
    metadata: {},
    thinking: false,
} as any;
const steerable = {
    ...idle,
    thinking: true,
    thinkingAt: now,
    agentState: { capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: true } },
} as any;

describe('decideSessionMessageDelivery row actions', () => {
    it('offers active steering for a catalog-capable Claude Session when the host publishes availability', () => {
        expect(supportsAgentInFlightSteer('claude')).toBe(true);
        const busy = {
            ...idle,
            pendingVersion: 2,
            metadata: { flavor: 'claude', version: '999.0.0' },
            thinking: true,
            thinkingAt: now,
        };
        const ready = {
            ...busy,
            agentState: { capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: true } },
        };
        const withdrawn = {
            ...busy,
            agentState: { capabilities: { inFlightSteer: true, inFlightSteerSupported: true, inFlightSteerAvailable: false } },
        };
        const ended = { ...ready, thinking: false, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now };
        const legacy = { ...busy, agentState: { capabilities: { inFlightSteer: true } } };

        expect(supportsInFlightSteerUserMessage({ session: busy })).toBe(false);
        expect(supportsInFlightSteerUserMessage({ session: withdrawn })).toBe(true);
        for (const [phase, session, available] of [
            ['busy before publication', busy, false],
            ['ready', ready, true],
            ['withdrawn', withdrawn, false],
            ['incumbent ended', ended, false],
            ['legacy live publication', legacy, true],
        ] as const) {
            const options = { session, configuredMode: 'server_pending' as const, nowMs: now };
            expect(resolveSessionComposerSendActions(options).modes.includes('agent_queue'), phase).toBe(available);
            expect(decideSessionMessageDelivery(options).requestedAction, phase).toEqual({
                v: 1,
                kind: available ? 'steer_if_active' : 'enqueue',
            });
        }
    });

    it('offers busy steering to a running Session before its live presence is observed (fresh client)', () => {
        const fresh = { ...steerable, presence: undefined, pendingVersion: 2, metadata: { version: '999.0.0' } };
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: fresh, nowMs: now }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'steer_if_active' } });
        expect(resolveSessionComposerSendActions({ session: fresh, configuredMode: 'agent_queue', nowMs: now }).modes)
            .toContain('agent_queue');
        // An observed detach keeps the offline path.
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: { ...fresh, presence: 0 }, nowMs: now }))
            .toMatchObject({ reason: 'offline_pending' });
    });

    it('treats an active online runtime with unchanged empty AgentState as ready for ordinary input', () => {
        expect(decideSessionMessageDelivery({
            configuredMode: 'agent_queue',
            session: { ...idle, agentStateVersion: 0, agentState: {} },
            nowMs: now,
        })).toMatchObject({
            mode: 'server_pending',
            reason: 'configured_pending',
            requestedAction: { v: 1, kind: 'enqueue' },
        });
    });

    it('derives the alternate send from the saved busy-turn policy and queue availability', () => {
        const session = { ...steerable, pendingVersion: 2, metadata: { version: '999.0.0' } };
        expect(resolveSessionComposerSendActions({ session, configuredMode: 'server_pending', busySteerSendPolicy: 'server_pending', nowMs: now }))
            .toMatchObject({ alternateMode: 'agent_queue', modes: ['agent_queue', 'server_pending', 'interrupt'] });
        expect(resolveSessionComposerSendActions({ session, configuredMode: 'server_pending', busySteerSendPolicy: 'steer_immediately', nowMs: now }))
            .toMatchObject({ alternateMode: 'server_pending' });
        expect(resolveSessionComposerSendActions({ session: { ...session, metadata: { version: '0.0.1' } }, configuredMode: 'agent_queue', busySteerSendPolicy: 'steer_immediately', nowMs: now }))
            .toMatchObject({ alternateMode: 'agent_queue', modes: ['agent_queue'] });
    });

    it('preserves an explicit steer choice across the foreground ready boundary without interrupting', () => {
        const session = steerable;
        const options = { configuredMode: 'interrupt' as const, explicitMode: 'agent_queue' as const,
            busySteerSendPolicy: 'server_pending' as const, session, nowMs: now };
        expect(decideSessionMessageDelivery(options)).toMatchObject({
            mode: 'server_pending', requestedAction: { v: 1, kind: 'steer_now' },
        });
        expect(decideSessionMessageDelivery({ ...options, session: { ...session, thinking: false } })).toMatchObject({
            mode: 'server_pending', requestedAction: { v: 1, kind: 'steer_now' },
        });
        expect(decideSessionMessageDelivery({ ...options, text: '/clear' })).toMatchObject({
            mode: 'server_pending', requestedAction: { v: 1, kind: 'enqueue' },
        });
    });

    it.each([
        { ...idle, active: false },
        { ...idle, presence: 'offline' },
    ])('preserves explicit steering when the runtime needs activation: %j', (session) => {
        expect(decideSessionMessageDelivery({
            configuredMode: 'server_pending', explicitMode: 'agent_queue', session, nowMs: now,
        })).toMatchObject({ mode: 'server_pending', requestedAction: { v: 1, kind: 'steer_now' } });
        expect(decideSessionMessageDelivery({
            configuredMode: 'agent_queue', explicitMode: 'server_pending', session, nowMs: now,
        })).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
    });

    it('keeps ordinary idle input durable with the enqueue action', () => {
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: idle, nowMs: now })).toMatchObject({
            mode: 'server_pending',
            requestedAction: { v: 1, kind: 'enqueue' },
        });
    });

    it.each(['agent_queue', 'server_pending'] as const)('honors busy steering with %s only when the live capability is available', (configuredMode) => {
        expect(decideSessionMessageDelivery({ configuredMode, session: steerable, nowMs: now })).toMatchObject({
            requestedAction: { v: 1, kind: 'steer_if_active' },
        });
        expect(decideSessionMessageDelivery({
            configuredMode,
            session: { ...steerable, agentState: { capabilities: { inFlightSteerSupported: true, inFlightSteerAvailable: false } } },
            nowMs: now,
        })).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({
            configuredMode,
            explicitMode: 'server_pending',
            session: steerable,
            nowMs: now,
        })).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({
            configuredMode,
            busySteerSendPolicy: 'server_pending',
            session: steerable,
            nowMs: now,
        })).toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
    });

    it('maps force-immediate and interrupt to explicit urgent actions', () => {
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: steerable, nowMs: now, forceImmediate: true }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'steer_now' } });
        expect(decideSessionMessageDelivery({ configuredMode: 'interrupt', session: idle, nowMs: now }))
            .toMatchObject({ mode: 'server_pending', requestedAction: { v: 1, kind: 'send_now' } });
    });

    it('defaults inactive sessions to an enqueue row without durable activation', () => {
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: { ...idle, active: false }, nowMs: now }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
    });

    it('keeps inactive and offline ordinary input FIFO unless explicitly immediate', () => {
        const inactive = { ...idle, active: false, presence: 0 };
        const offline = { ...idle, presence: 0 };

        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: inactive, nowMs: now }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: inactive, nowMs: now, sessionInactiveResumePolicy: 'when_available' }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: inactive, nowMs: now, sessionInactiveResumePolicy: 'manual' }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: offline, nowMs: now, sessionInactiveResumePolicy: 'when_available' }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: offline, nowMs: now, sessionInactiveResumePolicy: 'online_only' }))
            .toMatchObject({ requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', explicitMode: 'server_pending', session: offline, nowMs: now }))
            .toMatchObject({ reason: 'offline_pending', requestedAction: { v: 1, kind: 'enqueue' } });
        expect(decideSessionMessageDelivery({ configuredMode: 'agent_queue', session: { ...steerable, presence: 0 }, nowMs: now }))
            .toMatchObject({ reason: 'offline_pending', requestedAction: { v: 1, kind: 'enqueue' } });
    });
});

describe('busy-send choice over the two stored send keys', () => {
    const modes: readonly MessageSendMode[] = ['agent_queue', 'server_pending', 'interrupt'];
    const policies: readonly BusySteerSendPolicy[] = ['steer_immediately', 'server_pending'];
    // Every pair a person's Account can already hold, and the one answer the page shows for it.
    const storedPairs = [
        ['agent_queue', 'steer_immediately', 'add_to_turn'],
        ['server_pending', 'steer_immediately', 'add_to_turn'],
        ['agent_queue', 'server_pending', 'wait_for_turn'],
        ['server_pending', 'server_pending', 'wait_for_turn'],
        ['interrupt', 'steer_immediately', 'interrupt'],
        ['interrupt', 'server_pending', 'interrupt'],
    ] as const;
    const sessions = {
        busySteerable: { ...steerable, pendingVersion: 2, metadata: { version: '999.0.0' } },
        busyUnsteerable: { ...idle, thinking: true, thinkingAt: now, pendingVersion: 2, metadata: { version: '999.0.0' } },
        idle: { ...idle, pendingVersion: 2, metadata: { version: '999.0.0' } },
        offline: { ...idle, presence: 0, pendingVersion: 2, metadata: { version: '999.0.0' } },
        inactive: { ...idle, active: false, pendingVersion: 2, metadata: { version: '999.0.0' } },
        oldCli: { ...steerable, pendingVersion: 2, metadata: { version: '0.0.1' } },
        pendingUnknown: { ...steerable, pendingVersion: undefined },
    } as const;

    it('covers every pair the stored settings can hold', () => {
        expect(storedPairs.map(([mode, policy]) => [mode, policy]).sort())
            .toEqual(modes.flatMap(mode => policies.map(policy => [mode, policy])).sort());
    });

    it.each(storedPairs)('shows %s + %s as %s and sends exactly as the page would write it back', (mode, policy, behavior) => {
        expect(resolveSessionBusySendBehavior({ messageSendMode: mode, busySteerSendPolicy: policy })).toBe(behavior);
        const written = getSessionBusySendBehaviorSettings(behavior);
        const rewritten = {
            configuredMode: written.sessionMessageSendMode ?? mode,
            busySteerSendPolicy: written.sessionBusySteerSendPolicy ?? policy,
        };
        for (const [name, session] of Object.entries(sessions)) {
            for (const explicitMode of [undefined, ...modes]) {
                for (const text of ['please continue', '/clear']) {
                    for (const forceImmediate of [false, true]) {
                        const common = { explicitMode, forceImmediate, text, session: session as never, nowMs: now };
                        const before = decideSessionMessageDelivery({ configuredMode: mode, busySteerSendPolicy: policy, ...common });
                        const after = decideSessionMessageDelivery({ ...rewritten, ...common });
                        const outcome = (decision: typeof before) => ({
                            mode: decision.mode, intent: decision.intent, requestedAction: decision.requestedAction,
                            directBypassReason: decision.directBypassReason, nonSteerablePayloadReason: decision.nonSteerablePayloadReason,
                        });
                        expect(outcome(after), `${name} explicit=${explicitMode} text=${text} force=${forceImmediate}`).toEqual(outcome(before));
                    }
                }
            }
        }
    });

    it('sends one answer from every pair: steer into the busy turn, hold in Pending, or stop and send', () => {
        const send = (mode: MessageSendMode, policy: BusySteerSendPolicy) => decideSessionMessageDelivery({
            configuredMode: mode, busySteerSendPolicy: policy, session: sessions.busySteerable as never, nowMs: now,
        }).requestedAction?.kind;
        expect(storedPairs.map(([mode, policy]) => send(mode, policy))).toEqual([
            'steer_if_active', 'steer_if_active', 'enqueue', 'enqueue', 'send_now', 'send_now',
        ]);
    });
});
