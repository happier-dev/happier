import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    ConnectedServiceSwitchDeferralConflictError,
    createConnectedServiceSwitchDeferralQueue,
    type ConnectedServiceSwitchTarget,
} from './connectedServiceSwitchDeferralQueue';

function target(overrides: Partial<ConnectedServiceSwitchTarget> = {}): ConnectedServiceSwitchTarget {
    return {
        serviceId: 'openai-codex',
        profileId: 'primary',
        groupId: 'main',
        generation: 5,
        ...overrides,
    };
}

describe('connectedServiceSwitchDeferralQueue', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    it('does not announce a deferred account as ready when the switch is refused', async () => {
        const refused = { ok: false, errorCode: 'restart_failed' };
        const notices: unknown[] = [];
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent: (_sessionId, event) => { notices.push(event); },
        });
        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });

        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch: async () => refused,
        });
        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });

        await expect(pending).resolves.toEqual(refused);
        expect(notices).toEqual([
            expect.objectContaining({ type: 'connected_service_account_switch_deferred' }),
        ]);
    });

    it('defers restart_resume until assistant-message-end when the session is mid-turn', async () => {
        const emitSessionEvent = vi.fn();
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });

        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        expect(runSwitch).not.toHaveBeenCalled();
        expect(emitSessionEvent).toHaveBeenCalledWith('sess_1', expect.objectContaining({
            type: 'connected_service_account_switch_deferred',
            policy: 'defer_until_turn_boundary',
            awaitingBoundary: true,
        }));

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        await pending;

        expect(runSwitch).toHaveBeenCalledTimes(1);
        expect(emitSessionEvent).toHaveBeenCalledWith('sess_1', expect.objectContaining({
            type: 'connected_service_account_switch_deferral_completed',
            reason: 'completed_at_boundary',
        }));
    });

    it('defers automatic restarts while resumed provider work has an active task marker', async () => {
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'task_started' });

        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        expect(runSwitch).not.toHaveBeenCalled();

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        await pending;

        expect(runSwitch).toHaveBeenCalledTimes(1);
    });

    it('exposes current turn in-flight state for continuation eligibility', () => {
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
        });

        expect(queue.isTurnInFlight('sess_1')).toBe(false);

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        expect(queue.isTurnInFlight('sess_1')).toBe(true);

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        expect(queue.isTurnInFlight('sess_1')).toBe(false);
    });

    it('records an exact null prompt witness as idle without changing ordinary prompt semantics', () => {
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'task_started' });
        expect(queue.isTurnInFlight('sess_1')).toBe(true);

        queue.recordTurnLifecycleEvent({
            sessionId: 'sess_1',
            event: 'prompt_or_steer',
            activeTurnIdWitness: 'turn_1',
        });
        expect(queue.isTurnInFlight('sess_1')).toBe(true);

        queue.recordTurnLifecycleEvent({
            sessionId: 'sess_1',
            event: 'prompt_or_steer',
            activeTurnIdWitness: null,
        });
        expect(queue.isTurnInFlight('sess_1')).toBe(false);
    });

    it('exposes lifecycle evidence so recovery can distinguish first-prompt retry from mid-turn continuation', () => {
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
        });

        expect(queue.getTurnLifecycleState('sess_1')).toEqual({
            inFlight: false,
            lastEvent: null,
            hasProviderActivityThisTurn: false,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        expect(queue.getTurnLifecycleState('sess_1')).toEqual({
            inFlight: true,
            lastEvent: 'prompt_or_steer',
            hasProviderActivityThisTurn: false,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'task_started' });
        expect(queue.getTurnLifecycleState('sess_1')).toEqual({
            inFlight: true,
            lastEvent: 'task_started',
            hasProviderActivityThisTurn: true,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        expect(queue.getTurnLifecycleState('sess_1')).toEqual({
            inFlight: false,
            lastEvent: 'assistant_message_end',
            hasProviderActivityThisTurn: true,
        });
    });

    it('keeps a long turn live until its real boundary and applies the deferred switch once', async () => {
        let finishSwitch!: () => void;
        let executionSignal: AbortSignal | undefined;
        const runSwitch = vi.fn((signal?: AbortSignal) => {
            executionSignal = signal;
            return new Promise<void>((resolve) => { finishSwitch = resolve; });
        });
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        vi.advanceTimersByTime(61_000);
        expect(runSwitch).not.toHaveBeenCalled();
        expect(queue.isTurnInFlight('sess_1')).toBe(true);

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        vi.advanceTimersByTime(61_000);
        expect(executionSignal?.aborted).toBe(false);
        finishSwitch();
        await pending;
        expect(runSwitch).toHaveBeenCalledTimes(1);
    });

    it('applies the chosen account when the person stops the live turn', async () => {
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false });
        queue.recordTurnLifecycleEvent({ sessionId: 'stopped', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({ sessionId: 'stopped', policy: 'defer_until_turn_boundary',
            source: 'manual', requestIdentity: 'switch-request', target: target(), runSwitch });
        const outcome = pending.then(() => 'applied', (error: unknown) =>
            error instanceof ConnectedServiceSwitchDeferralConflictError ? error.code : 'unknown');
        queue.recordTurnLifecycleEvent({ sessionId: 'stopped', event: 'turn_cancelled' });
        expect(await outcome).toBe('applied');
        expect(runSwitch).toHaveBeenCalledTimes(1);
    });

    it('applies the selected automatic account after the user stops the live turn', async () => {
        const events: unknown[] = [];
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent: (_sessionId, event) => { events.push(event); },
        });
        const selected = target({ profileId: 'b', generation: 3 });
        queue.recordTurnLifecycleEvent({ sessionId: 'stopped', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({
            sessionId: 'stopped', policy: 'defer_until_turn_boundary',
            source: 'automatic', requestIdentity: 'runner', target: selected, runSwitch: async () => selected,
        });
        const outcome = pending.catch((error: unknown) =>
            error instanceof ConnectedServiceSwitchDeferralConflictError ? error.code : error);
        expect(events).toContainEqual(expect.objectContaining({ type: 'connected_service_account_switch_deferred' }));

        queue.recordTurnLifecycleEvent({ sessionId: 'stopped', event: 'turn_cancelled' });

        expect(await outcome).toEqual(selected);
        expect(events).toContainEqual(expect.objectContaining({
            type: 'connected_service_account_switch_deferral_completed', reason: 'completed_at_boundary',
        }));
    });

    it('runs a deferred switch only once when two terminal events arrive while runSwitch is in flight', async () => {
        let releaseRunSwitch: () => void = () => {};
        const runSwitch = vi.fn(() => new Promise<void>((resolve) => {
            releaseRunSwitch = resolve;
        }));
        const emitSessionEvent = vi.fn();
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        // Two terminal turn events land back-to-back within the window where runSwitch is awaited but
        // has not yet settled the pending. The executing flag must be claimed synchronously at entry so
        // the second event is a no-op — otherwise runSwitch (a SIGTERM/restart signal) fires twice and
        // the completion event is double-emitted.
        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'turn_cancelled' });

        expect(runSwitch).toHaveBeenCalledTimes(1);

        releaseRunSwitch();
        await pending;

        expect(runSwitch).toHaveBeenCalledTimes(1);
        const completedEvents = emitSessionEvent.mock.calls.filter(
            ([, event]) => (event as { type?: string }).type === 'connected_service_account_switch_deferral_completed',
        );
        expect(completedEvents).toHaveLength(1);
    });





    it('does not record a forced-boundary interruption when the switch runs at a clean boundary', async () => {
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
        });

        // Mid-turn request defers; the turn then completes normally BEFORE the timeout would fire, so
        // the switch runs at a clean boundary — no live turn was interrupted.
        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });
        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        await pending;

        expect(runSwitch).toHaveBeenCalledTimes(1);
        expect(queue.getTurnLifecycleState('sess_1')).toMatchObject({
            inFlight: false, lastEvent: 'assistant_message_end',
        });
    });

    it('bypasses deferral when HAPPIER_CONNECTED_SERVICES_DISABLE_TURN_DEFERRAL is enabled', async () => {
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: true,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        await queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        expect(runSwitch).toHaveBeenCalledTimes(1);
    });



    it('exposes the canonical turn lifecycle state for policy callers', () => {
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
        });

        expect(queue.getTurnLifecycleState('sess_1')).toEqual({
            inFlight: false,
            lastEvent: null,
            hasProviderActivityThisTurn: false,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        expect(queue.getTurnLifecycleState('sess_1')).toEqual({
            inFlight: true,
            lastEvent: 'prompt_or_steer',
            hasProviderActivityThisTurn: false,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        expect(queue.getTurnLifecycleState('sess_1')).toEqual({
            inFlight: false,
            lastEvent: 'assistant_message_end',
            hasProviderActivityThisTurn: false,
        });
    });

    it('keeps the switch for another live caller when a coalesced caller cancels', async () => {
        const queue = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false });
        const sessionId = 'sess_1';
        const receipt = { ok: true, action: 'restart_requested' };
        const runSwitch = vi.fn(async () => receipt);
        const input = { sessionId, policy: 'defer_until_turn_boundary', source: 'manual', requestIdentity: 'switch-request', target: target(), runSwitch } as const;
        queue.recordTurnLifecycleEvent({ sessionId, event: 'task_started' });
        const caller = new AbortController();
        const cancelled = queue.requestSwitch({ ...input, signal: caller.signal });
        const remaining = queue.requestSwitch(input);
        const cancellation = expect(cancelled).rejects.toMatchObject({ code: 'switch_cancelled' });
        caller.abort();
        queue.recordTurnLifecycleEvent({ sessionId, event: 'assistant_message_end' });
        await cancellation;
        await expect(remaining).resolves.toEqual(receipt);
        expect(runSwitch).toHaveBeenCalledOnce();
    });

    it('coalesces same-target requests, cancels superseded requests, and rejects older generations', async () => {
        const emitSessionEvent = vi.fn();
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });

        const first = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'runner',
            target: target({ generation: 5 }),
            runSwitch,
        });
        const coalesced = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'runner',
            target: target({ generation: 5 }),
            runSwitch,
        });
        const replacedByNewerGeneration = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'runner',
            target: target({ profileId: 'backup', generation: 6 }),
            runSwitch,
        });

        await expect(queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'runner',
            target: target({ profileId: 'older', generation: 4 }),
            runSwitch,
        })).rejects.toMatchObject({ code: 'group_generation_conflict' });

        const replacedByManual = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'manual-request',
            target: target({ profileId: 'manual', generation: 6 }),
            runSwitch,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        await expect(first).rejects.toMatchObject({ code: 'switch_cancelled' });
        await expect(coalesced).rejects.toMatchObject({ code: 'switch_cancelled' });
        await expect(replacedByNewerGeneration).rejects.toMatchObject({ code: 'switch_cancelled' });
        await expect(replacedByManual).resolves.toBeUndefined();

        expect(runSwitch).toHaveBeenCalledTimes(1);
        const notices = emitSessionEvent.mock.calls.map(([, event]) => event);
        const waiting = notices.find(event => event.type === 'connected_service_account_switch_deferred');
        const superseded = notices.filter(event => event.type === 'connected_service_account_switch_deferral_superseded');
        const cancelled = notices.filter(event => event.type === 'connected_service_account_switch_deferral_completed'
            && event.reason === 'switch_cancelled');
        expect(superseded).toHaveLength(2);
        expect(cancelled.map(event => event.occurrenceId)).toEqual(superseded.map(event => event.occurrenceId));
        expect(superseded[0]?.occurrenceId).toBe(waiting?.occurrenceId);
        expect(superseded[1]?.occurrenceId).not.toBe(waiting?.occurrenceId);
    });

    it('names the account a person chose last as the newest notice while it waits', async () => {
        const events: { type: string; toProfileId?: string; occurrenceId: string }[] = [];
        const queue = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false,
            emitSessionEvent: (_, event) => { events.push(event as (typeof events)[number]); } });
        const sessionId = 'sess_1';
        queue.recordTurnLifecycleEvent({ sessionId, event: 'task_started' });
        const choose = (profileId: string, held: boolean) => queue.requestSwitch({
            sessionId, policy: 'defer_until_turn_boundary', source: 'manual', requestIdentity: profileId, target: target({ profileId }),
            announcedSwitch: { serviceId: 'openai-codex', groupId: null, toProfileId: profileId },
            runSwitch: async () => ({ ok: true }),
            ...(held ? { runnerHold: { receipt: { ok: true }, credentialRevision: profileId, keepOnShutdown: async () => ({ ok: true }),
                onSettledAfterAcknowledgement: async () => {}, run: () => new Promise(() => {}) } } : {}),
        }).catch(() => undefined);
        void choose('first', false);
        expect(events.at(-1)).toMatchObject({ type: 'connected_service_account_switch_deferred', toProfileId: 'first' });
        void choose('second', true);
        expect(events.at(-1)).toMatchObject({ type: 'connected_service_account_switch_deferral_superseded', toProfileId: 'second' });
        // The computer already holds the runner for this Session; only the account changes.
        void choose('third', true);
        expect(events.at(-1)).toMatchObject({ type: 'connected_service_account_switch_deferral_superseded', toProfileId: 'third' });
        expect(new Set(events.filter(event => event.type.endsWith('superseded')).map(event => event.occurrenceId)).size).toBe(2);
        await queue.cancelAll('daemon_shutdown');
        expect(events.at(-1)?.type).toBe('connected_service_account_switch_deferral_completed');
    });

    it('defers quota pre-turn switchUntilIdle and runs before the next forwardable turn when idle is reached', async () => {
        const emitSessionEvent = vi.fn();
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });

        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_idle',
            source: 'automatic',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        expect(runSwitch).not.toHaveBeenCalled();
        expect(emitSessionEvent).toHaveBeenCalledWith('sess_1', expect.objectContaining({
            type: 'connected_service_account_switch_deferred',
            policy: 'defer_until_idle',
            awaitingBoundary: false,
        }));

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        expect(runSwitch).not.toHaveBeenCalled();

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        await pending;
        expect(runSwitch).toHaveBeenCalledTimes(1);
    });

    it('settles a pending switch on session_restarting without emitting a cancelled/terminated event', async () => {
        const emitSessionEvent = vi.fn();
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        queue.cancelSession('sess_1', 'session_restarting');
        await expect(pending).resolves.toBeUndefined();
        expect(runSwitch).not.toHaveBeenCalled();
        expect(emitSessionEvent).not.toHaveBeenCalledWith(
            'sess_1',
            expect.objectContaining({ type: 'connected_service_account_switch_deferral_completed' }),
        );
    });

    it('cancels pending switches on session termination and daemon shutdown with completion reasons', async () => {
        const emitSessionEvent = vi.fn();
        const runSwitch = vi.fn(async () => {});
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'switch-request',
            target: target(),
            runSwitch,
        });

        queue.cancelSession('sess_1', 'session_terminated');
        await expect(pending).rejects.toBeInstanceOf(ConnectedServiceSwitchDeferralConflictError);
        expect(runSwitch).not.toHaveBeenCalled();

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_2', event: 'prompt_or_steer' });
        const pendingSecond = queue.requestSwitch({
            sessionId: 'sess_2',
            policy: 'defer_until_turn_boundary',
            source: 'automatic',
            requestIdentity: 'second-request',
            target: target({ serviceId: 'anthropic' }),
            runSwitch,
        });
        queue.cancelAll('daemon_shutdown');
        await expect(pendingSecond).rejects.toBeInstanceOf(ConnectedServiceSwitchDeferralConflictError);

        expect(emitSessionEvent).toHaveBeenCalledWith('sess_1', expect.objectContaining({
            type: 'connected_service_account_switch_deferral_completed',
            reason: 'session_terminated',
        }));
        expect(emitSessionEvent).toHaveBeenCalledWith('sess_2', expect.objectContaining({
            type: 'connected_service_account_switch_deferral_completed',
            reason: 'daemon_shutdown',
        }));
    });
    it('preserves the receipt when the caller cancels after signaling and completion-event admission fails', async () => {
        // POST-EFFECT SETTLEMENT: runSwitch has already emitted the irreversible restart signal. A
        // failure while ADMITTING the completion transcript event is missing evidence, not an
        // un-happened switch, so the deferred caller must never see it as a rollback-safe rejection.
        const caller = new AbortController();
        const receipt = { ok: true, action: 'restart_requested' };
        const emitSessionEvent = vi.fn(async (_sessionId: string, event: unknown) => {
            if ((event as { type?: string }).type === 'connected_service_account_switch_deferral_completed') {
                caller.abort();
                throw new Error('transcript_admission_failed');
            }
        });
        const runSwitch = vi.fn(async () => receipt);
        const queue = createConnectedServiceSwitchDeferralQueue({
            disableDeferral: false,
            emitSessionEvent,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'prompt_or_steer' });
        const pending = queue.requestSwitch({
            sessionId: 'sess_1',
            policy: 'defer_until_turn_boundary',
            source: 'manual',
            requestIdentity: 'switch-request',
            target: target(),
            signal: caller.signal,
            runSwitch,
        });

        queue.recordTurnLifecycleEvent({ sessionId: 'sess_1', event: 'assistant_message_end' });
        await expect(pending).resolves.toEqual(receipt);
        expect(runSwitch).toHaveBeenCalledTimes(1);
    });

    it.each(['ends with the replaced runner', 'meets a restart that already holds the runner'] as const)(
        'applies the later of two resting account choices when its runner check %s', async (timing) => {
            const queue = createConnectedServiceSwitchDeferralQueue({ disableDeferral: false });
            const secondAsked = Promise.withResolvers<void>();
            const secondAnswer = Promise.withResolvers<null>();
            const firstSignaled = Promise.withResolvers<void>();
            const runnerHeld = timing === 'meets a restart that already holds the runner';
            const applied: string[] = [];
            const choose = (profileId: string, prepare: (signal: AbortSignal) => Promise<null>, canStart = true) => queue.requestSwitch({
                sessionId: 'sess_1', source: 'manual', policy: 'defer_until_turn_boundary', requestIdentity: profileId,
                target: target({ profileId }),
                runnerHold: {
                    receipt: { ok: true, profileId }, credentialRevision: profileId,
                    keepOnShutdown: async () => ({ ok: true }), onSettledAfterAcknowledgement: async () => {},
                    run: async () => { throw new Error('A resting choice uses the ordinary switch'); },
                    probe: { canStart: () => canStart, prepare },
                },
                runSwitch: async () => {
                    if (profileId === 'first') {
                        await firstSignaled.promise;
                        // The planned restart announces itself as its signal goes out.
                        await queue.cancelSession('sess_1', 'session_restarting');
                    }
                    applied.push(profileId);
                    return { ok: true, profileId };
                },
            });
            const first = choose('first', async () => null);
            await vi.waitFor(() => expect(queue.hasRunnerHeldSwitch('sess_1')).toBe(false));
            await new Promise<void>(resolve => { process.nextTick(resolve); });
            const asked = vi.fn(async (signal: AbortSignal) => {
                secondAsked.resolve();
                signal.addEventListener('abort', () => secondAnswer.resolve(null), { once: true });
                return await secondAnswer.promise;
            });
            const second = choose('second', asked, !runnerHeld);
            if (!runnerHeld) await secondAsked.promise;
            firstSignaled.resolve();
            await expect(first).resolves.toEqual({ ok: true, profileId: 'first' });
            secondAnswer.resolve(null);
            await expect(second).resolves.toEqual({ ok: true, profileId: 'second' });
            expect(applied).toContain('second');
            expect(asked).toHaveBeenCalledTimes(runnerHeld ? 0 : 1);
        });
});
