import type { IModal } from '@/modal';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type AlertButton = { text: string; style?: string; onPress?: () => void };

const alertAsyncMock = vi.hoisted(() => vi.fn<IModal['alertAsync']>(() => new Promise<void>(() => {})));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            alertAsync: alertAsyncMock,
        },
    }).module;
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});

const now = 1_000_000;

function busyModeChangeSession(overrides?: Record<string, unknown>) {
    return {
        thinking: true,
        thinkingAt: now,
        active: true,
        presence: 'online',
        agentStateVersion: 1,
        agentState: {
            controlledByUser: false,
            capabilities: { inFlightSteer: true },
        },
        pendingVersion: 0,
        pendingCount: 0,
        metadata: { permissionMode: 'default', flavor: 'claude' },
        permissionMode: 'plan',
        permissionModeUpdatedAt: now,
        ...overrides,
    } as any;
}

function baseOpts(overrides?: Record<string, unknown>) {
    return {
        session: busyModeChangeSession(),
        agentId: 'claude' as const,
        text: 'do the thing',
        configuredMode: 'agent_queue' as const,
        busySteerSendPolicy: 'steer_immediately' as const,
        permissionModeApplyTiming: 'current_turn' as const,
        nonSteerableSendPrompt: 'on' as const,
        nowMs: now,
        ...overrides,
    };
}

async function resolvePlan(overrides?: Record<string, unknown>) {
    const { resolveNonSteerableSendPlan } = await import('./nonSteerableSendPreflight');
    return resolveNonSteerableSendPlan(baseOpts(overrides) as any);
}

async function resolvePlanWithChoice(
    overrides: Record<string, unknown> | undefined,
    buttonText: string,
) {
    const { resolveNonSteerableSendPlan } = await import('./nonSteerableSendPreflight');
    const planPromise = resolveNonSteerableSendPlan(baseOpts(overrides) as any);
    await Promise.resolve();
    expect(alertAsyncMock).toHaveBeenCalledTimes(1);
    const buttons = alertAsyncMock.mock.calls[0]?.[2] as unknown as AlertButton[];
    const button = buttons.find((b) => b.text === buttonText);
    expect(button, `button ${buttonText} in ${buttons.map((b) => b.text).join(', ')}`).toBeTruthy();
    button?.onPress?.();
    return planPromise;
}

describe('resolveNonSteerableSendPlan (G4 busy-send preflight)', () => {
    beforeEach(() => {
        alertAsyncMock.mockClear();
    });

    it('proceeds silently when the prompt setting is off', async () => {
        const plan = await resolvePlan({ nonSteerableSendPrompt: 'off' });
        expect(plan).toEqual({ kind: 'proceed' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('queues for after the turn without asking when the person chose that once', async () => {
        const plan = await resolvePlan({ nonSteerableSendPrompt: 'queue_silently' });
        expect(plan).toEqual({ kind: 'proceed', explicitMode: 'server_pending' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('proceeds silently for force-immediate sends (explicit user intent)', async () => {
        const plan = await resolvePlan({ forceImmediate: true });
        expect(plan).toEqual({ kind: 'proceed' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('proceeds silently for explicit queue-to-pending intent', async () => {
        const plan = await resolvePlan({ explicitPendingIntent: true });
        expect(plan).toEqual({ kind: 'proceed' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('proceeds silently when the session is idle (no blocker)', async () => {
        const plan = await resolvePlan({
            session: busyModeChangeSession({ thinking: false, thinkingAt: 0 }),
        });
        expect(plan).toEqual({ kind: 'proceed' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('proceeds silently when the mode change is stale (pre-turn) — X2 freshness gate', async () => {
        const plan = await resolvePlan({
            session: busyModeChangeSession({ permissionModeUpdatedAt: now - 10 }),
        });
        expect(plan).toEqual({ kind: 'proceed' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('before the first answer, asks about a choice that differs from the published model', async () => {
        const plan = await resolvePlanWithChoice(
            {
                session: busyModeChangeSession({
                    permissionMode: 'default',
                    permissionModeUpdatedAt: now - 10,
                    metadata: {
                        flavor: 'claude',
                        modelSelectionIntentV1: {
                            v: 1,
                            updatedAt: 10,
                            selection: {
                                agentTargetKey: 'agent:happier.agent.claude/claude',
                                providerConnectionId: null,
                                modelId: 'claude-opus-4-7',
                            },
                        },
                        sessionModelsV1: {
                            v: 1,
                            agentId: 'claude',
                            updatedAt: 20,
                            currentModelId: 'claude-sonnet-4-6',
                            availableModels: [
                                { id: 'claude-opus-4-7', name: 'Fallback Opus 4.7' },
                                { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
                            ],
                        },
                    },
                }),
                currentRunnerProcessIdentity: null,
            },
            'agentInput.nonSteerableSend.queueForAfterTurn',
        );

        expect(plan).toEqual({ kind: 'proceed', explicitMode: 'server_pending' });
        expect(alertAsyncMock).toHaveBeenCalledTimes(1);
    });

    it('before the first answer, asks nothing about a choice that equals the published model', async () => {
        const plan = await resolvePlan(
            {
                session: busyModeChangeSession({
                    permissionMode: 'default',
                    permissionModeUpdatedAt: now - 10,
                    metadata: {
                        flavor: 'claude',
                        modelSelectionIntentV1: {
                            v: 1,
                            updatedAt: 10,
                            selection: {
                                agentTargetKey: 'agent:happier.agent.claude/claude',
                                providerConnectionId: null,
                                modelId: 'claude-opus-4-7',
                            },
                        },
                        sessionModelsV1: {
                            v: 1,
                            agentId: 'claude',
                            updatedAt: 20,
                            currentModelId: 'claude-opus-4-7',
                            availableModels: [
                                { id: 'claude-opus-4-7', name: 'Fallback Opus 4.7' },
                                { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
                            ],
                        },
                    },
                }),
                currentRunnerProcessIdentity: null,
            },
        );

        expect(plan).toEqual({ kind: 'proceed' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('admits steer when exact active selection matches the proposal on the current process', async () => {
        const currentRunnerProcessIdentity = {
            pid: 123,
            processStartTimeMs: 1_000,
        };
        const plan = await resolvePlan({
            session: busyModeChangeSession({
                permissionMode: 'default',
                permissionModeUpdatedAt: now - 10,
                metadata: {
                    flavor: 'claude',
                    modelSelectionIntentV1: {
                        v: 1,
                        updatedAt: 20,
                        selection: {
                            agentTargetKey: 'agent:happier.agent.claude/claude',
                            providerConnectionId: null,
                            modelId: 'claude-opus-4-7',
                        },
                    },
                    sessionModelsV1: {
                        v: 1,
                        agentId: 'claude',
                        updatedAt: 10,
                        currentModelId: 'claude-opus-4-7',
                        activeSelectionV1: {
                            v: 1,
                            selection: {
                                agentTargetKey: 'agent:happier.agent.claude/claude',
                                providerConnectionId: null,
                                modelId: 'claude-opus-4-7',
                            },
                            source: 'runtime_apply',
                            runner: currentRunnerProcessIdentity,
                        },
                        availableModels: [
                            { id: 'claude-opus-4-7', name: 'Opus 4.7' },
                        ],
                    },
                },
            }),
            currentRunnerProcessIdentity,
        });

        expect(plan).toEqual({ kind: 'proceed' });
        expect(alertAsyncMock).not.toHaveBeenCalled();
    });

    it('queue choice proceeds with no flags (decision layer queues honestly)', async () => {
        const plan = await resolvePlanWithChoice(undefined, 'agentInput.nonSteerableSend.queueForAfterTurn');
        expect(plan).toEqual({ kind: 'proceed', explicitMode: 'server_pending' });
    });

    it.each([
        ['a later turn that could take it', { permissionModeUpdatedAt: now - 10 }],
        ['a turn that ended', { thinking: false, thinkingAt: 0 }],
        ['a Session stopped meanwhile', { thinking: false, thinkingAt: 0, active: false, presence: 'offline' }],
    ])('keeps a chosen Queue queued through %s', async (_name, change) => {
        const plan = await resolvePlanWithChoice(undefined, 'agentInput.nonSteerableSend.queueForAfterTurn');
        if (plan.kind !== 'proceed') throw new Error('Expected the message to go on');
        const { decideSessionMessageDelivery } = await import('@/sync/domains/session/control/submitMode');
        expect(decideSessionMessageDelivery({ ...baseOpts(), session: busyModeChangeSession(change), explicitMode: plan.explicitMode }))
            .toMatchObject({ intent: 'explicit_pending', requestedAction: { kind: 'enqueue' } });
    });

    it('interrupt choice proceeds with explicit interrupt mode', async () => {
        const plan = await resolvePlanWithChoice(undefined, 'agentInput.nonSteerableSend.interruptAndSend');
        expect(plan).toEqual({ kind: 'proceed', explicitMode: 'interrupt' });
    });

    it('cancel choice cancels the send', async () => {
        const plan = await resolvePlanWithChoice(undefined, 'common.cancel');
        expect(plan).toEqual({ kind: 'cancelled' });
    });

    it('offers only Queue, Interrupt and Cancel for a mode change when the steer window is closed', async () => {
        await expect(resolvePlanWithChoice({
            session: busyModeChangeSession({
                agentState: {
                    controlledByUser: false,
                    capabilities: {
                        inFlightSteerSupported: true,
                        inFlightSteerAvailable: false,
                        inFlightConfigApplySupported: true,
                    },
                },
            }),
        }, 'common.cancel')).resolves.toEqual({ kind: 'cancelled' });
        const buttons = alertAsyncMock.mock.calls[0]?.[2];
        expect(buttons?.map((button) => button.text)).toEqual([
            'agentInput.nonSteerableSend.queueForAfterTurn',
            'agentInput.nonSteerableSend.interruptAndSend',
            'common.cancel',
        ]);
    });

    it('never offers apply-and-steer when the capability is not published (fail-closed)', async () => {
        await resolvePlanWithChoice(undefined, 'common.cancel');
        const buttons = alertAsyncMock.mock.calls[0]?.[2] as unknown as AlertButton[];
        expect(buttons.map((b) => b.text)).not.toContain('agentInput.nonSteerableSend.applySettingAndSteer');
        expect(buttons.map((b) => b.text)).not.toContain('agentInput.nonSteerableSend.applyNamedSettingAndSteer');
    });

    it('apply-and-steer choice carries the in-turn apply flag when the capability is published', async () => {
        const plan = await resolvePlanWithChoice(
            {
                session: busyModeChangeSession({
                    agentState: {
                        controlledByUser: false,
                        capabilities: { inFlightSteer: true, inFlightConfigApplySupported: true },
                    },
                }),
            },
            // The mode-change blocker provides setting/value labels, so the named variant is used.
            'agentInput.nonSteerableSend.applyNamedSettingAndSteer',
        );
        expect(plan).toEqual({ kind: 'proceed', applyConfigAndSteer: true });
    });

    it('steer-without-applying choice defers the config and rides the published mode', async () => {
        const plan = await resolvePlanWithChoice(undefined, 'agentInput.nonSteerableSend.steerWithoutApplying');
        expect(plan).toEqual({
            kind: 'proceed',
            steerWithoutConfig: true,
            steerWithoutConfigMetaOverrides: { permissionMode: 'default' },
        });
    });

    it('special commands offer only queue/interrupt/cancel', async () => {
        const plan = await resolvePlanWithChoice(
            { text: '/clear' },
            'agentInput.nonSteerableSend.queueForAfterTurn',
        );
        const [, message, buttons] = alertAsyncMock.mock.calls[0] as unknown as [string, string, AlertButton[]];
        expect(message).toBe('agentInput.nonSteerableSend.specialCommandMessage');
        expect(buttons.map((b) => b.text)).toEqual([
            'agentInput.nonSteerableSend.queueForAfterTurn',
            'agentInput.nonSteerableSend.interruptAndSend',
            'common.cancel',
        ]);
        expect(plan).toEqual({ kind: 'proceed', explicitMode: 'server_pending' });
    });

    it('resolves non-dialog preflight decisions synchronously without yielding a Promise', async () => {
        const mod = await import('./nonSteerableSendPreflight') as typeof import('./nonSteerableSendPreflight') & {
            resolveNonSteerableSendPlanSync: (opts: Parameters<typeof import('./nonSteerableSendPreflight').resolveNonSteerableSendPlan>[0]) => ReturnType<typeof import('./nonSteerableSendPreflight').resolveNonSteerableSendPlan> extends Promise<infer T> ? T | null : never;
        };
        expect(typeof mod.resolveNonSteerableSendPlanSync).toBe('function');
        expect(mod.resolveNonSteerableSendPlanSync(baseOpts({
            nonSteerableSendPrompt: 'off',
        }) as any)).toEqual({ kind: 'proceed' });

        expect(mod.resolveNonSteerableSendPlanSync(baseOpts({
            nonSteerableSendPrompt: 'queue_silently',
        }) as any)).toEqual({ kind: 'proceed', explicitMode: 'server_pending' });

        expect(mod.resolveNonSteerableSendPlanSync(baseOpts() as any)).toBeNull();
    });
});
