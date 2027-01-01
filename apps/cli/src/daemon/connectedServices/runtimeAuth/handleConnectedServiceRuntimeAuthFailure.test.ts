import '@/testkit/async/mockNodeTimers';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, type ConnectedServiceAuthGroupMemberRuntimeState } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import {
    ConnectedServiceAuthGroupSwitchCoordinator,
    InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
    type ConnectedServiceAuthGroupSwitchState,
} from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema, type QualifiedConnectedAccountGroupV4, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { projectProviderAccountUsageSnapshotToAuthGroupRuntimeState } from '../accountGroups/quotas/projection';
import { buildConnectedServiceAuthGroupObservedFailureMemberState } from '../accountGroups/runtimeState/buildConnectedServiceAuthGroupObservedFailureMemberState';
import { recordClaudeRuntimeProviderAccountUsageSnapshot } from '../../../../../../packages/plugins/claude/src/agent/runtime/accountUsage';
import { projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { createCodexAppServerTurnFailure } from '@happier-dev/plugins-codex/agent/runtime/appServer/turns/failure';
import { classifyClaudeConnectedServiceRuntimeAuthFailure } from '../../../../../../packages/plugins/claude/src/agent/auth/services/runtime/failure';
import { classifyCodexConnectedServiceAuthFailure } from '../../../../../../packages/plugins/codex/src/agent/auth/services/runtime/auth/failure';
import { readCodexOpenAiApiKeyOperationIdentity } from '../../../../../../packages/plugins/codex/src/agent/runtime/appServer/connectedServiceRuntimeIdentity';
import {
    HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
    serializeConnectedServiceChildSelectionValues,
} from '../connectedServiceChildEnvironment';
import { classifySelectedConnectedServiceRuntimeFailure } from './sanitizeConnectedServiceRuntimeFailureClassification';
import { projectTemporaryThrottleRecoveryMetadata } from './projection/temporaryThrottleRecoveryMetadata';
import { handleConnectedServiceRuntimeAuthFailure, recoverConnectedServiceRuntimeFailure } from './handleConnectedServiceRuntimeAuthFailure';
import { handleConnectedServiceRuntimeAuthFailureForSession } from './handleConnectedServiceRuntimeAuthFailureForSession';
import { RuntimeAuthRecoveryScheduler } from './RuntimeAuthRecoveryScheduler';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from './temporaryThrottleRetryScheduler';
import { createProviderAccountUsageStore } from '../accountUsage/store';

describe('handleConnectedServiceRuntimeAuthFailure', () => {
    it('continues the interrupted Session once on the selected OpenAI key after its HTTP throttle', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const serviceId = 'happier.voice.openai/openai';
        const selection = { kind: 'profile', serviceId, profileId: 'primary', credentialRevision: 'csr_abcdefghijklmnopqrstuv' } as const;
        const identity = readCodexOpenAiApiKeyOperationIdentity({
            [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([selection]) ?? undefined,
        });
        const failure = createCodexAppServerTurnFailure({
            value: { turn: { status: 'failed', error: {
                codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
                message: 'unexpected status 429 Too Many Requests: {"error":{"code":"rate_limit_exceeded","type":"tokens","message":"Rate limit reached for gpt-5.5 on tokens per min (TPM). Please try again in 11s."}}',
            } } },
            sourceAccountIdentity: identity,
        });
        const classification = classifySelectedConnectedServiceRuntimeFailure(failure, [selection], [serviceId]);
        const resumedProfiles: Array<string | null> = [];
        const intents = new Map<string, unknown>();
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            nowMs: Date.now,
            store: {
                read: key => intents.get(key) ?? null,
                readAll: () => [...intents],
                write: (key, intent) => { intents.set(key, intent); },
                remove: key => { intents.delete(key); },
            },
            resume: async intent => {
                resumedProfiles.push(intent.profileId);
                return { status: 'continued' };
            },
        });
        const sessionId = 'selected-key-session';
        try {
            expect(classification).toMatchObject({
                connectedServiceRecovery: 'available', profileId: selection.profileId, groupId: null,
                expectedCredentialRevision: selection.credentialRevision,
            });
            if (!classification) throw new Error('Expected the provider throttle classification');
            await expect(handleConnectedServiceRuntimeAuthFailure({
                sessionId, classification, selection, switchesThisTurn: 0, switchCoordinator: null,
                temporaryThrottleRecovery: { enable: timing => scheduler.enable({
                    ...timing, continuation: { interruptedOriginId: 'throttled-turn', resumePromptMode: 'standard',
                        customResumePrompt: null, recoveryKind: 'temporary_throttle' },
                }) },
            })).resolves.toMatchObject({ status: 'temporary_retry_armed', profileId: 'primary', groupId: null, retryAtMs: 12_000 });
            await vi.advanceTimersByTimeAsync(10_999);
            expect(resumedProfiles).toEqual([]);
            await vi.advanceTimersByTimeAsync(1);
            await scheduler.wake({ sessionId, reason: 'timer' });
            expect(resumedProfiles).toEqual(['primary']);
        } finally {
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    it.each([
        ['without a saved choice', undefined],
        ['with legacy Ask', 'legacy_ask'],
    ] as const)('continues a pinned Run %s only when the original provider Retry-After has elapsed', async (
        _scenario, usageLimitRecoveryPreference,
    ) => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const intents = new Map<string, unknown>();
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            nowMs: Date.now,
            store: {
                read: key => intents.get(key) ?? null,
                readAll: () => [...intents],
                write: (key, intent) => { intents.set(key, intent); },
                remove: key => { intents.delete(key); },
            },
            resume: async () => ({ status: 'continued' }),
        });
        const controller = new AbortController();
        const onRecoveryWaiting = vi.fn();
        const serviceId = 'happier.agent.codex/openai-codex';
        let continuedAtMs: number | null = null;
        const pending = recoverConnectedServiceRuntimeFailure({
            scope: { kind: 'run', runId: 'pinned-quota-run' },
            selection: { kind: 'profile', serviceId, profileId: 'primary' },
            classification: {
                kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account',
                serviceId, profileId: 'primary', groupId: null, resetsAtMs: null, retryAfterMs: 1_200_000,
                planType: null, rateLimits: null, source: 'structured_provider_error',
                ...(usageLimitRecoveryPreference ? { usageLimitRecoveryPreference } : {}),
            },
            temporaryThrottleScheduler: scheduler,
            switchCoordinator: null,
            continuation: { interruptedOriginId: 'turn', resumePromptMode: 'standard', customResumePrompt: null, recoveryKind: 'usage_limit' },
            signal: controller.signal,
            isCurrent: () => true,
            nowMs: Date.now,
            onRecoveryWaiting,
        }).then(result => { continuedAtMs = Date.now(); return result; });
        try {
            vi.setSystemTime(6_000);
            await vi.advanceTimersByTimeAsync(0);
            expect(onRecoveryWaiting).toHaveBeenCalledWith(expect.objectContaining({ status: 'waiting', nextCheckAtMs: 1_201_000 }));
            await vi.advanceTimersByTimeAsync(1_200_999 - Date.now());
            expect(continuedAtMs).toBeNull();
            await vi.advanceTimersByTimeAsync(1);
            expect(continuedAtMs).toBe(1_201_000);
            await expect(pending).resolves.toMatchObject({ status: 'continue', rematerialize: true });
        } finally {
            controller.abort();
            await pending;
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    it('parks an admitted Ask Run through a Codex reset and resumes on a move by another job', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const serviceId = 'happier.agent.codex/openai-codex';
        const groupId = 'pool';
        const profileId = 'primary';
        const nextProfileId = 'replacement';
        const scope = { kind: 'run', runId: 'fixed-ask-run' } as const;
        let current: ConnectedServiceAuthGroupSwitchState = {
            serviceId, groupId, activeProfileId: profileId, generation: 1,
            policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true, recoveryMode: 'switch_or_wait' },
            members: [profileId, nextProfileId].map((id, priority) => ({ profileId: id, priority, enabled: true, createdAtMs: 1 })),
            memberStatesByProfileId: new Map(),
        };
        const accountStore = createProviderAccountUsageStore();
        const intents = new Map<string, unknown>();
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            nowMs: Date.now,
            store: { read: key => intents.get(key) ?? null, write: (key, intent) => { intents.set(key, intent); } },
            resume: async () => { throw new Error('A parked Run must not use a timer'); },
        });
        const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
            nowMs: Date.now, leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
            loadState: async () => current,
            commitSwitch: async ({ toProfileId }) => {
                current = { ...current, activeProfileId: toProfileId, generation: current.generation + 1 };
                return current;
            },
            applyGeneration: async () => ({ ok: true }),
        });
        const classification = classifyCodexConnectedServiceAuthFailure({ serviceId, profileId, groupId, providerErrorPath: true,
            error: { error: { type: 'usage_limit_reached', codexErrorInfo: 'rateLimitExceeded',
                message: 'The usage limit has been reached', plan_type: 'plus', resets_at: 20 } },
        });
        const cut = new AbortController();
        const waiting = Promise.withResolvers<SessionUsageLimitRecoveryV1>();
        const selection = { kind: 'group', serviceId, groupId, activeProfileId: profileId } as const;
        if (!classification) throw new Error('Expected the Codex refusal');
        const pending = recoverConnectedServiceRuntimeFailure({
            scope, selection, classification: { ...classification, usageLimitRecoveryPreference: 'ask' },
            switchCoordinator: coordinator, temporaryThrottleScheduler: scheduler,
            continuation: { interruptedOriginId: 'turn', resumePromptMode: 'custom', customResumePrompt: 'Keep working.', recoveryKind: 'usage_limit' },
            signal: cut.signal, isCurrent: () => !cut.signal.aborted, nowMs: Date.now,
            onRecoveryWaiting: waiting.resolve,
            quotaWake: { store: accountStore, isCurrent: () => !cut.signal.aborted,
                readGroup: async () => ({ generation: current.generation, activeConnectedAccountId: current.activeProfileId }) as QualifiedConnectedAccountGroupV4 },
        });
        try {
            await expect(Promise.race([pending, waiting.promise])).resolves.toMatchObject({ status: 'waiting', nextCheckAtMs: null });
            await vi.advanceTimersByTimeAsync(60_000);
            expect(current).toMatchObject({ activeProfileId: profileId, generation: 1 });
            await expect(handleConnectedServiceRuntimeAuthFailure({
                selection, classification: { ...classification, usageLimitRecoveryPreference: 'switch_then_wait' },
                switchCoordinator: coordinator, requestedSwitch: true,
            })).resolves.toMatchObject({ status: 'switch_attempted', result: { status: 'switched', activeProfileId: nextProfileId } });
            await scheduler.wakeMatchingPoolRecoveries({ store: accountStore, serviceId, groupId });
            await expect(pending).resolves.toEqual({ status: 'continue', input: 'Keep working.', rematerialize: true });
        } finally {
            cut.abort();
            await pending;
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    const recoveryCases = [
        ...[
            'happier.agent.claude/claude-subscription',
            'happier.agent.codex/openai-codex',
        ].flatMap(serviceId => [
            ...[0, 900, 3_000, 20_000, 60_000].map(lateByMs => ({ serviceId, lateByMs, recoveryMode: 'switch_or_wait' as const })),
            { serviceId, lateByMs: 3_000, recoveryMode: 'wait_until_reset' as const },
            ...[0, 3_000, 20_000].map(lateByMs => ({ serviceId, lateByMs, recoveryMode: 'direct' as const })),
            ...(['cannot_check', 'unavailable', 'reconnect_required'] as const).map(firstQuotaAnswer => ({
                serviceId, lateByMs: 3_000, recoveryMode: 'direct' as const, firstQuotaAnswer,
            })),
        ]),
        ...[20_000, 60_000].map(lateByMs => ({
            serviceId: 'happier.agent.claude/claude-subscription', lateByMs, recoveryMode: 'switch_or_wait' as const,
            refusalSnapshot: true,
        })),
        {
            serviceId: 'happier.agent.claude/claude-subscription', lateByMs: 60_000, recoveryMode: 'switch_or_wait' as const,
            refusalSnapshot: true, textOnlyRepeat: true,
        },
        {
            serviceId: 'happier.agent.claude/claude-subscription', lateByMs: 60_000, recoveryMode: 'switch_or_wait' as const,
            refusalSnapshot: true, session: true,
        },
    ].map(scenario => ({
        consumer: 'session' in scenario ? 'Session' : 'Run',
        refusalSnapshot: false,
        textOnlyRepeat: false,
        firstQuotaAnswer: undefined,
        ...scenario,
    }));

    it.each(recoveryCases)('recovers a $consumer in $recoveryMode when $serviceId restores quota $lateByMs ms after reset (refusal snapshot: $refusalSnapshot, text-only repeat: $textOnlyRepeat)', async ({
        serviceId, lateByMs, recoveryMode, refusalSnapshot, textOnlyRepeat, consumer, firstQuotaAnswer
    }) => {
        vi.useFakeTimers();
        const resetAtMs = Date.parse('2026-12-29T08:13:00Z');
        const startedAtMs = resetAtMs - 2_000;
        vi.setSystemTime(startedAtMs);
        const availableAtMs = resetAtMs + lateByMs;
        const backupResetAtMs = Date.parse('2026-12-29T09:40:00Z');
        const profileId = 'second';
        const groupId = 'pool';
        const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
        const scope = { kind: 'run', runId: 'waiting-run' } as const;
        const direct = recoveryMode === 'direct';
        const selection = direct ? { kind: 'profile', serviceId, profileId } as const
            : { kind: 'group', serviceId, groupId, activeProfileId: profileId } as const;
        const memberStates = new Map<string, ConnectedServiceAuthGroupMemberRuntimeState>([
            ['first', { providerResetsAtMs: backupResetAtMs, quotaExhaustedUntilMs: backupResetAtMs }],
        ]);
        const readings: string[][] = [];
        const providerLimitId = refusalSnapshot ? 'five_hour' : 'allowance';
        const meter = (remainingPct: number, reset: number) => ({
            meterId: providerLimitId, limitCategory: 'usage_limit' as const, remainingPct, resetAtMs: reset, providerLimitId,
        });
        memberStates.set(profileId, { quotaSnapshot: {
            capturedAtMs: Date.now(), staleAfterMs: 300_000, effectiveRemainingPercent: 0, meters: [meter(0, resetAtMs)],
        } });
        const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
            nowMs: Date.now,
            leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
            loadState: async () => ({ serviceId, groupId, activeProfileId: profileId, generation: 1, credentialRevision,
                policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true,
                    recoveryMode: direct ? 'switch_or_wait' : recoveryMode, preTurnProbeMode: 'always_for_group' },
                members: ['first', profileId].map((id, priority) => ({ profileId: id, priority, enabled: true, createdAtMs: 1 })),
                memberStatesByProfileId: memberStates,
            }),
            recordObservedFailureState: async input => {
                const existing = memberStates.get(profileId);
                const { autoDisabledReason, ...observed } = buildConnectedServiceAuthGroupObservedFailureMemberState({
                    ...input,
                    existing: existing ?? {},
                    cooldownMs: input.loaded.policy.cooldownMs,
                    observedAtMs: input.replayedFailureObservedAtMs ?? Date.now(),
                    planType: input.planType,
                });
                memberStates.set(profileId, { ...existing, ...observed, autoDisabledReason: autoDisabledReason ?? undefined });
            },
            probeQuotaSnapshotsForGroup: async ({ profileIds }) => {
                readings.push([...profileIds]);
                // A just-reopened native process can report a refusal before the next usage reading.
                if (profileIds.includes(profileId) && (!refusalSnapshot || consumer === 'Session' || Date.now() >= availableAtMs)) {
                    await new Promise<void>(resolve => setTimeout(resolve, 1));
                    const remainingPercent = Date.now() >= availableAtMs ? 100 : 0;
                    memberStates.set(profileId, { ...memberStates.get(profileId), quotaSnapshot: {
                        capturedAtMs: Date.now(), staleAfterMs: 300_000, effectiveRemainingPercent: remainingPercent,
                        meters: [meter(remainingPercent, resetAtMs)],
                    } });
                }
                return { status: 'complete', requestedProfileCount: profileIds.length, completedProfileCount: profileIds.length };
            },
            commitSwitch: async () => { throw new Error('The backup is still exhausted'); },
            applyGeneration: async () => ({ ok: true, mode: 'restart_resume' }),
        });
        const claudeRefusal = {
            type: 'assistant', error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429,
            headers: {
                'anthropic-ratelimit-unified-status': 'rejected',
                'anthropic-ratelimit-unified-representative-claim': 'five_hour',
                'anthropic-ratelimit-unified-reset': String(resetAtMs / 1000),
                'anthropic-ratelimit-unified-5h-reset': String(resetAtMs / 1000),
            },
            message: { role: 'assistant', content: [{ type: 'text',
                text: "You've hit your 5-hour limit · resets 9:13am (Europe/Amsterdam)" }] },
        };
        const { headers: _structuredReset, ...textRefusal } = claudeRefusal;
        const recordRefusalSnapshot = async (sessionId: string, evidence = textOnlyRepeat ? textRefusal : claudeRefusal) => {
            await recordClaudeRuntimeProviderAccountUsageSnapshot({
                sessionId, evidence,
                ctx: {
                    logger: { debug: () => {}, warn: () => {} },
                    // The host supplies the selected identity when it accepts the provider observation.
                    agentRuntime: { accountUsage: { async recordSnapshot({ snapshot }) {
                        const runtimeState = projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(
                            ProviderAccountUsageSnapshotV1Schema.parse({
                                ...snapshot, recordId: buildProviderAccountUsageRecordId(snapshot.recordKey),
                            }),
                        );
                        memberStates.set(profileId, { ...memberStates.get(profileId), ...runtimeState });
                        return { status: 'recorded' };
                    } } },
                },
            });
            expect(memberStates.get(profileId)?.quotaSnapshot).toMatchObject({
                capturedAtMs: Date.now(), effectiveRemainingPercent: null,
                meters: [expect.objectContaining({ isExhausted: true, resetAtMs })],
            });
        };
        if (consumer === 'Session') {
            const sessionId = 'waiting-claude-session';
            const key = { sessionId, serviceId, groupId, profileId };
            const continueAfterRuntimeAuthSwitch = vi.fn(async () => {});
            const handle = (input: Pick<Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0],
                'classification' | 'recoveryInvocationSource'>) => handleConnectedServiceRuntimeAuthFailureForSession({
                ...input, sessionId, nowMs: Date.now, switchCoordinator: coordinator, continueAfterRuntimeAuthSwitch,
                getChildren: () => [{ trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: sessionId }],
                resolveRegisteredRuntimeAuthFailureSource: async () => ({ serviceId, groupId, profileId, generation: 1, credentialRevision }),
            });
            const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: Date.now, jitterMs: () => 0, recover: handle });
            const report = async (reportId: string) => {
                const classification = classifyClaudeConnectedServiceRuntimeAuthFailure({ ...key, error: claudeRefusal });
                if (!classification) throw new Error('Expected the native account refusal');
                const { attemptId } = await scheduler.beginClassifiedFailure({ sessionId, reportId, classification });
                const result = await handle({ classification });
                return await scheduler.settleResultByKey({ ...key, expectedAttemptId: attemptId ?? undefined, result,
                    classificationResetsAtMs: classification.resetsAtMs, classificationFailureKind: classification.kind });
            };
            try {
                expect(await report('claude-initial-refusal')).toMatchObject({ status: 'waiting', nextRetryAtMs: resetAtMs });
                // A reopened vendor process refuses again three seconds into the new window.
                vi.setSystemTime(resetAtMs + 3_000);
                await recordRefusalSnapshot(sessionId);
                expect(await report('claude-repeat-refusal')).toMatchObject({ status: 'waiting', nextRetryAtMs: resetAtMs + 6_000 });
                await vi.advanceTimersByTimeAsync(120_000);
                expect(continueAfterRuntimeAuthSwitch).toHaveBeenCalledOnce();
            } finally {
                scheduler.dispose();
                vi.useRealTimers();
            }
            return;
        }
        const intents = new Map<string, unknown>();
        const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            nowMs: Date.now, jitterMs: () => 0,
            store: { read: key => intents.get(key) ?? null, write: (key, intent) => { intents.set(key, intent); } },
            resume: async () => { throw new Error('The Run owns delivery of its continuation'); },
        });
        const controller = new AbortController();
        const attempts: number[] = [];
        const waits: number[] = [];
        const quotaChecks: number[] = [];
        const work = (async () => {
            do {
                attempts.push(Date.now());
                if (Date.now() >= availableAtMs) return 'accepted';
                const identity = { serviceId, profileId, groupId: direct ? null : groupId };
                const resetSeconds = resetAtMs / 1000;
                if (refusalSnapshot && attempts.length > 1) {
                    if (attempts.length === 2) await new Promise<void>(resolve => setTimeout(resolve, 3_000));
                    await recordRefusalSnapshot(scope.runId);
                }
                const classification = serviceId === 'happier.agent.claude/claude-subscription'
                    ? classifyClaudeConnectedServiceRuntimeAuthFailure({
                        ...identity, error: textOnlyRepeat && attempts.length > 1 ? textRefusal : claudeRefusal,
                    })
                    : classifyCodexConnectedServiceAuthFailure({ ...identity, providerErrorPath: true, error: { error: {
                        type: 'usage_limit_reached', codexErrorInfo: 'rateLimitExceeded', message: 'The usage limit has been reached',
                        plan_type: 'plus', resets_at: resetSeconds,
                    } } });
                if (!classification || classification.quotaScope !== 'account') throw new Error('Expected the native account refusal');
                const result = await recoverConnectedServiceRuntimeFailure({
                    scope, selection, switchCoordinator: direct ? null : coordinator, temporaryThrottleScheduler: scheduler,
                    classification,
                    ...(direct ? { checkAccountLimit: async () => {
                        quotaChecks.push(Date.now() - resetAtMs);
                        if (quotaChecks.length === 1 && firstQuotaAnswer) return firstQuotaAnswer;
                        return Date.now() >= availableAtMs ? 'ready' as const : 'waiting' as const;
                    } } : {}),
                    continuation: { interruptedOriginId: `provider-turn-${attempts.length}`, resumePromptMode: 'standard',
                        customResumePrompt: null, recoveryKind: 'usage_limit' },
                    signal: controller.signal, isCurrent: () => !controller.signal.aborted, nowMs: Date.now,
                    onRecoveryWaiting: recovery => { if (recovery.nextCheckAtMs !== null) waits.push(recovery.nextCheckAtMs); },
                });
                if (result.status === 'failed') return result.reason;
            } while (!controller.signal.aborted);
            return 'cancelled';
        })();
        try {
            await vi.advanceTimersByTimeAsync(2_000);
            expect(waits[0]).toBe(resetAtMs);
            if (firstQuotaAnswer === 'reconnect_required') {
                await expect(work).resolves.toBe('reconnect_required');
                expect(attempts).toEqual([startedAtMs]);
                return;
            }
            const triesAtReset = !direct || lateByMs === 0 || firstQuotaAnswer !== undefined;
            expect(attempts.slice(0, 2)).toEqual(triesAtReset ? [startedAtMs, resetAtMs] : [startedAtMs]);
            if (recoveryMode === 'wait_until_reset') {
                expect(readings).toEqual([[profileId]]);
            }
            await vi.advanceTimersByTimeAsync(120_000);
            if (refusalSnapshot) {
                const expectedOffsets = lateByMs === 20_000 ? [0, 6_000, 12_000, 24_000] : [0, 6_000, 12_000, 24_000, 48_000, 96_000];
                expect(waits.map(atMs => atMs - resetAtMs)).toEqual(expectedOffsets);
                expect(attempts.filter(atMs => atMs >= availableAtMs)).toHaveLength(1);
            }
            expect(attempts.at(-1), JSON.stringify({ lateByMs, waits, attempts })).toBeGreaterThanOrEqual(availableAtMs);
            await expect(work).resolves.toBe('accepted');
            if (direct) {
                const offsets = [0, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000];
                const look = offsets.findIndex(offset => offset >= lateByMs);
                expect(quotaChecks).toEqual(offsets.slice(0, look + 1));
                expect(attempts).toEqual([startedAtMs, ...(firstQuotaAnswer ? [resetAtMs] : []), resetAtMs + offsets[look]!]);
            } else if (lateByMs === 0) expect(waits).toEqual([resetAtMs]);
            else {
                expect(memberStates.get(profileId)?.providerResetsAtMs).toBe(resetAtMs);
                expect(waits[1]).toBeGreaterThan(resetAtMs);
                expect(Math.max(...waits)).toBeLessThan(backupResetAtMs);
            }
        } finally {
            controller.abort();
            await work;
            scheduler.dispose();
            vi.useRealTimers();
        }
    });

    const earlierAccountRefusalCases = (['Session', 'Run'] as const).flatMap(consumer =>
        (['readable', 'unreadable'] as const).flatMap(usage =>
            ['elapsed', 'future'].map(reset => ({ consumer, usage, reset })),
        ),
    );

    it.each(earlierAccountRefusalCases)('recovers a $consumer after an earlier account refusal with $usage usage and an $reset reset', async ({
        consumer, usage, reset,
    }) => {
        vi.useFakeTimers();
        const serviceId = 'happier.agent.claude/claude-subscription';
        const groupId = 'pool';
        const sessionId = 'pool-session';
        const priorResetAtMs = Date.parse('2026-12-29T08:13:00Z');
        const currentResetAtMs = priorResetAtMs + 600_000;
        const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
        vi.setSystemTime(priorResetAtMs - 90_000);
        const memberStates = new Map<string, ConnectedServiceAuthGroupMemberRuntimeState>();
        let current: ConnectedServiceAuthGroupSwitchState = {
            serviceId, groupId, activeProfileId: 'earlier', generation: 1, credentialRevision,
            policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true,
                recoveryMode: 'switch_or_wait' },
            members: ['earlier', 'later'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
            memberStatesByProfileId: memberStates,
        };
        const transitions: string[] = [];
        const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
            nowMs: Date.now,
            leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
            loadState: async () => current,
            recordObservedFailureState: async input => {
                if (!input.observedProfileId) throw new Error('Expected the refused member');
                const existing = memberStates.get(input.observedProfileId) ?? {};
                const { autoDisabledReason, ...observed } = buildConnectedServiceAuthGroupObservedFailureMemberState({
                    ...input, existing, cooldownMs: input.loaded.policy.cooldownMs, planType: input.planType,
                    observedAtMs: input.replayedFailureObservedAtMs ?? Date.now(),
                });
                memberStates.set(input.observedProfileId, { ...existing, ...observed, autoDisabledReason: autoDisabledReason ?? undefined });
            },
            commitSwitch: async ({ toProfileId }) => {
                current = { ...current, activeProfileId: toProfileId, generation: current.generation + 1 };
                return current;
            },
            applyGeneration: async ({ activeProfileId }) => {
                if (activeProfileId) transitions.push(activeProfileId);
                return { ok: true, mode: 'hot_apply' };
            },
        });
        const refusal = (resetAtMs: number) => ({
            type: 'assistant', error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429,
            headers: {
                'anthropic-ratelimit-unified-status': 'rejected',
                'anthropic-ratelimit-unified-representative-claim': 'five_hour',
                'anthropic-ratelimit-unified-reset': String(resetAtMs / 1000),
                'anthropic-ratelimit-unified-5h-reset': String(resetAtMs / 1000),
            },
        });
        const tracked = { trackingKey: legacyPidSessionTrackingKey(124), pid: 124, startedBy: 'daemon' as const, happySessionId: sessionId };
        const continuations: string[] = [];
        const onSessionFailure = (input: Pick<Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0],
            'classification' | 'recoveryInvocationSource'>) => handleConnectedServiceRuntimeAuthFailureForSession({
            ...input, sessionId, nowMs: Date.now, switchCoordinator: coordinator, getChildren: () => [tracked],
            resolveRegisteredRuntimeAuthFailureSource: async () => {
                if (current.activeProfileId === null) return null;
                return { serviceId, groupId, profileId: current.activeProfileId, generation: current.generation, credentialRevision };
            },
            continueAfterRuntimeAuthSwitch: async input => { continuations.push(input.activeProfileId); },
        });
        const sessionScheduler = new RuntimeAuthRecoveryScheduler({
            nowMs: Date.now, jitterMs: () => 0, recover: onSessionFailure,
        });
        const intents = new Map<string, unknown>();
        const runScheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
            nowMs: Date.now, jitterMs: () => 0,
            store: { read: key => intents.get(key) ?? null, write: (key, intent) => { intents.set(key, intent); } },
            resume: async () => { throw new Error('The Run owns delivery of its continuation'); },
        });
        const report = async (profileId: string, resetsAtMs: number) => {
            const classification = classifyClaudeConnectedServiceRuntimeAuthFailure({
                serviceId, groupId, profileId, error: refusal(resetsAtMs),
            });
            if (!classification) throw new Error('Expected the provider refusal');
            if (consumer === 'Session') {
                const { attemptId } = await sessionScheduler.beginClassifiedFailure({ sessionId, reportId: profileId, classification });
                const result = await onSessionFailure({ classification });
                const waiting = await sessionScheduler.settleResultByKey({
                    sessionId, serviceId, groupId, profileId, expectedAttemptId: attemptId ?? undefined, result,
                    classificationResetsAtMs: classification.resetsAtMs, classificationFailureKind: classification.kind,
                });
                return waiting?.status === 'waiting'
                    ? { status: 'waiting', retryAtMs: waiting.nextRetryAtMs } : result;
            }
            const controller = new AbortController();
            let didWait: (value: { status: 'waiting'; retryAtMs: number | null }) => void = () => {};
            const waiting = new Promise<{ status: 'waiting'; retryAtMs: number | null }>(resolve => { didWait = resolve; });
            const recovery = recoverConnectedServiceRuntimeFailure({
                scope: { kind: 'run', runId: 'pool-run' },
                selection: { kind: 'group', serviceId, groupId, activeProfileId: profileId },
                classification, switchCoordinator: coordinator, temporaryThrottleScheduler: runScheduler,
                continuation: { interruptedOriginId: profileId, resumePromptMode: 'standard', customResumePrompt: null,
                    recoveryKind: 'usage_limit' },
                signal: controller.signal, isCurrent: () => !controller.signal.aborted, nowMs: Date.now,
                onRecoveryWaiting: recovery => didWait({ status: 'waiting', retryAtMs: recovery.nextCheckAtMs }),
            });
            try {
                return await Promise.race([recovery, waiting]);
            } finally {
                controller.abort();
                await recovery;
            }
        };
        const switchedTo = (profileId: string) => consumer === 'Session'
            ? { status: 'switch_attempted', result: { status: 'switched', activeProfileId: profileId } }
            : { status: 'continue', rematerialize: true };
        try {
            await recordClaudeRuntimeProviderAccountUsageSnapshot({
                sessionId,
                evidence: usage === 'readable' ? { type: 'rate_limit_event', rate_limit_info: {
                    status: 'rejected', rateLimitType: 'five_hour', utilization: 1, resetsAt: priorResetAtMs / 1000,
                } } : refusal(priorResetAtMs),
                ctx: {
                    logger: { debug: () => {}, warn: () => {} },
                    agentRuntime: { accountUsage: { async recordSnapshot({ snapshot }) {
                        const runtimeState = projectProviderAccountUsageSnapshotToAuthGroupRuntimeState(
                            ProviderAccountUsageSnapshotV1Schema.parse({
                                ...snapshot, recordId: buildProviderAccountUsageRecordId(snapshot.recordKey),
                            }),
                        );
                        if (!runtimeState) throw new Error('Expected the earlier account usage to project');
                        memberStates.set('earlier', runtimeState);
                        return { status: 'recorded' };
                    } } },
                },
            });
            expect(memberStates.get('earlier')?.quotaSnapshot?.meters).toEqual([
                expect.objectContaining({ remainingPct: usage === 'readable' ? 0 : null, resetAtMs: priorResetAtMs }),
            ]);
            expect(await report('earlier', priorResetAtMs)).toMatchObject(switchedTo('later'));
            expect(memberStates.get('earlier')?.quotaExhaustedUntilMs).toBe(priorResetAtMs);

            vi.setSystemTime(reset === 'elapsed' ? priorResetAtMs + 60_000 : priorResetAtMs - 1_000);
            if (reset === 'elapsed') {
                expect(await report('later', currentResetAtMs)).toMatchObject(switchedTo('earlier'));
                expect(transitions).toEqual(['later', 'earlier']);
                if (consumer === 'Session') expect(continuations).toEqual(['later', 'earlier']);
            } else {
                expect(await report('later', currentResetAtMs)).toEqual({ status: 'waiting', retryAtMs: priorResetAtMs });
                expect(transitions).toEqual(['later']);
                if (consumer === 'Session') expect(continuations).toEqual(['later']);
            }
            expect(memberStates.get('later')?.quotaExhaustedUntilMs).toBe(currentResetAtMs);
        } finally {
            sessionScheduler.dispose();
            runScheduler.dispose();
            vi.useRealTimers();
        }
    });

    it.each(['plan', 'usage_limit', 'rate_limit'] as const)('leaves model-scoped %s to model recovery', async kind => {
        expect(await handleConnectedServiceRuntimeAuthFailure({
            classification: { kind, serviceId: 'happier.agent.codex/openai-codex', profileId: 'primary',
                groupId: 'pool', quotaScope: 'model', resetsAtMs: null, planType: null,
                rateLimits: null, source: 'structured_provider_error' },
            selection: { kind: 'group', serviceId: 'happier.agent.codex/openai-codex', groupId: 'pool', activeProfileId: 'primary' },
            switchesThisTurn: 0,
            switchCoordinator: null,
        })).toEqual({ status: 'not_classified' });
    });
    it('requires profile action for a single connected profile selection instead of attempting a group switch', async () => {
        const switchAfterClassifiedFailure = vi.fn();

        await expect(handleConnectedServiceRuntimeAuthFailure({
            selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'profile_1' },
            classification: {
                kind: 'usage_limit',
                limitCategory: 'usage_limit',
                serviceId: 'openai-codex',
                profileId: 'profile_1',
                groupId: 'group_1',
                resetsAtMs: null,
                retryAfterMs: 60_000,
                quotaScope: 'account',
                providerLimitId: 'weekly',
                action: { kind: 'open_url', url: 'https://chatgpt.com/codex/settings/usage' },
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
            },
            switchesThisTurn: 0,
            switchCoordinator: { switchAfterClassifiedFailure },
        })).resolves.toEqual({
            status: 'recovery_action_required',
            action: {
                kind: 'profile_action_required',
                serviceId: 'openai-codex',
                profileId: 'profile_1',
                groupId: 'group_1',
                reason: 'usage_limit',
            },
        });

        expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    });

    it('requires reconnect for credential failures on a single connected profile selection', async () => {
        const switchAfterClassifiedFailure = vi.fn();

        await expect(handleConnectedServiceRuntimeAuthFailure({
            selection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'profile_1' },
            classification: {
                kind: 'auth_expired',
                limitCategory: 'auth_invalid',
                serviceId: 'openai-codex',
                profileId: 'profile_1',
                groupId: 'group_1',
                resetsAtMs: null,
                retryAfterMs: null,
                quotaScope: 'account',
                providerLimitId: null,
                action: null,
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
            },
            switchesThisTurn: 0,
            switchCoordinator: { switchAfterClassifiedFailure },
        })).resolves.toEqual({
            status: 'recovery_action_required',
            action: {
                kind: 'reconnect_profile',
                serviceId: 'openai-codex',
                profileId: 'profile_1',
                groupId: 'group_1',
                reason: 'auth_expired',
            },
        });

        expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    });

    it('prefers group switching when the provider classifies the failure as requiring shared state', async () => {
        const switchAfterClassifiedFailure = vi.fn(async () => ({
            status: 'switched' as const,
            activeProfileId: 'backup',
            generation: 2,
        }));

        await expect(handleConnectedServiceRuntimeAuthFailure({
            selection: {
                kind: 'group',
                serviceId: 'openai-codex',
                groupId: 'group_1',
                activeProfileId: 'primary',
            },
            classification: {
                kind: 'usage_limit',
                limitCategory: 'usage_limit',
                serviceId: 'openai-codex',
                profileId: 'primary',
                groupId: 'group_1',
                resetsAtMs: null,
                retryAfterMs: 60_000,
                quotaScope: 'account',
                providerLimitId: 'weekly',
                action: null,
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
                recoveryAction: { kind: 'provider_state_sharing_required' },
            },
            switchCoordinator: { switchAfterClassifiedFailure },
        })).resolves.toEqual({
            status: 'switch_attempted',
            result: {
                status: 'switched',
                activeProfileId: 'backup',
                generation: 2,
            },
        });

        expect(switchAfterClassifiedFailure).toHaveBeenCalledWith({
            serviceId: 'openai-codex',
            groupId: 'group_1',
            reason: 'usage_limit',
            observedProfileId: 'primary',
            retryAfterMs: 60_000,
            resetsAtMs: null,
            limitCategory: 'usage_limit',
            quotaScope: 'account',
            providerLimitId: 'weekly',
            action: null,
            planType: null,
        });
    });

    it('switches matching group selections through the coordinator', async () => {
        const switchAfterClassifiedFailure = vi.fn(async () => ({
            status: 'switched' as const,
            activeProfileId: 'backup',
            generation: 2,
        }));

        await expect(handleConnectedServiceRuntimeAuthFailure({
            selection: {
                kind: 'group',
                serviceId: 'openai-codex',
                groupId: 'group_1',
                activeProfileId: 'primary',
            },
            classification: {
                kind: 'usage_limit',
                limitCategory: 'usage_limit',
                serviceId: 'openai-codex',
                profileId: 'primary',
                groupId: 'group_1',
                resetsAtMs: null,
                retryAfterMs: 60_000,
                quotaScope: 'account',
                providerLimitId: 'weekly',
                action: { kind: 'open_url', url: 'https://chatgpt.com/codex/settings/usage' },
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
            },
            switchesThisTurn: 1,
            switchCoordinator: { switchAfterClassifiedFailure },
        })).resolves.toEqual({
            status: 'switch_attempted',
            result: { status: 'switched', activeProfileId: 'backup', generation: 2 },
        });
        expect(switchAfterClassifiedFailure).toHaveBeenCalledWith({
            serviceId: 'openai-codex',
            groupId: 'group_1',
            reason: 'usage_limit',
            observedProfileId: 'primary',
            retryAfterMs: 60_000,
            resetsAtMs: null,
            limitCategory: 'usage_limit',
            quotaScope: 'account',
            providerLimitId: 'weekly',
            action: { kind: 'open_url', url: 'https://chatgpt.com/codex/settings/usage' },
            planType: null,
        });
    });

    it('degrades temporary throttles to scheduler-unavailable without switching accounts when retry scheduling is absent', async () => {
        const switchAfterClassifiedFailure = vi.fn(async () => ({
            status: 'switched' as const,
            activeProfileId: 'backup',
            generation: 2,
        }));

        await expect(handleConnectedServiceRuntimeAuthFailure({
            sessionId: 'sess_1',
            selection: {
                kind: 'group',
                serviceId: 'openai-codex',
                groupId: 'group_1',
                activeProfileId: 'primary',
            },
            classification: {
                kind: 'temporary_throttle',
                limitCategory: 'rate_limit',
                serviceId: 'openai-codex',
                profileId: 'primary',
                groupId: 'group_1',
                resetsAtMs: null,
                retryAfterMs: 2_500,
                quotaScope: 'provider',
                providerLimitId: 'temporary_provider_throttle',
                action: null,
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
            },
            switchesThisTurn: 1,
            switchCoordinator: { switchAfterClassifiedFailure },
        })).resolves.toEqual({
            status: 'temporary_retry_unavailable',
            sessionId: 'sess_1',
            serviceId: 'openai-codex',
            profileId: 'primary',
            groupId: 'group_1',
            attemptCount: 0,
            maxAttempts: 0,
            reason: 'scheduler_unavailable',
            retryAfterMs: 2_500,
            retryAtMs: null,
            resetAtMs: null,
        });

        expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    });

    it('arms temporary throttles through the scheduler without switching accounts', async () => {
        const switchAfterClassifiedFailure = vi.fn();
        const enable = vi.fn(async () => ({
            status: 'waiting',
            nextRetryAtMs: 12_500,
            attemptCount: 0,
            maxAttempts: 3,
        }));

        await expect(handleConnectedServiceRuntimeAuthFailure({
            sessionId: 'sess_1',
            selection: {
                kind: 'group',
                serviceId: 'openai-codex',
                groupId: 'group_1',
                activeProfileId: 'primary',
            },
            classification: {
                kind: 'temporary_throttle',
                limitCategory: 'rate_limit',
                serviceId: 'openai-codex',
                profileId: 'primary',
                groupId: 'group_1',
                resetsAtMs: 12_500,
                retryAfterMs: 2_500,
                quotaScope: 'provider',
                providerLimitId: 'temporary_provider_throttle',
                action: null,
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
            },
            switchesThisTurn: 1,
            switchCoordinator: { switchAfterClassifiedFailure },
            temporaryThrottleRecovery: { enable },
        })).resolves.toMatchObject({
            status: 'temporary_retry_armed',
            sessionId: 'sess_1',
            serviceId: 'openai-codex',
            profileId: 'primary',
            groupId: 'group_1',
            attemptCount: 0,
            maxAttempts: 3,
            retryAfterMs: 2_500,
            retryAtMs: 12_500,
            resetAtMs: 12_500,
        });

        expect(enable).toHaveBeenCalledWith({
            sessionId: 'sess_1',
            serviceId: 'openai-codex',
            profileId: 'primary',
            groupId: 'group_1',
            issueFingerprint: expect.stringMatching(/^temporary-throttle:/),
            retryAfterMs: 2_500,
            resetAtMs: 12_500,
        });
        expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    });

    it('tells readers of the Session about a retry without naming the account or its pool', async () => {
        const retryId = async (profileId: string, groupId: string) => {
            const enable = vi.fn(async (_input: { issueFingerprint: string }) => ({ status: 'waiting', nextRetryAtMs: 12_500, attemptCount: 0, maxAttempts: 0 }));
            await handleConnectedServiceRuntimeAuthFailure({
                sessionId: 'sess_1',
                selection: { kind: 'group', serviceId: 'openai-codex', groupId, activeProfileId: profileId },
                classification: { kind: 'temporary_throttle', serviceId: 'openai-codex', profileId, groupId, resetsAtMs: null,
                    retryAfterMs: 2_500, planType: null, rateLimits: null, source: 'structured_provider_error' },
                switchCoordinator: null,
                temporaryThrottleRecovery: { enable },
            });
            return enable.mock.calls[0]![0].issueFingerprint;
        };
        const issueFingerprint = await retryId('work-account', 'team-pool');
        const shared = projectSessionSharedMetadataV1({ metadata: projectTemporaryThrottleRecoveryMetadata({}, {
            status: 'waiting', issueFingerprint, armedAtMs: 1_000, serviceId: 'openai-codex', profileId: 'work-account',
            groupId: 'team-pool', nextRetryAtMs: 12_500, resetAtMs: null, attemptCount: 0, maxAttempts: 0, lastError: null,
            continuation: null,
        }, null) });
        expect(shared).toMatchObject({ usageLimitWaitV1: { status: 'waiting', issueFingerprint, nextCheckAtMs: 12_500 } });
        expect(JSON.stringify(shared)).not.toMatch(/work-account|team-pool/);
        // The same failure is the same wait; another account's is not.
        expect(await retryId('work-account', 'team-pool')).toBe(issueFingerprint);
        expect(await retryId('second-account', 'team-pool')).not.toBe(issueFingerprint);
    });

    it('maps unsupported temporary-throttle schedulers to typed unavailable recovery', async () => {
        const switchAfterClassifiedFailure = vi.fn();
        const enable = vi.fn(async () => ({
            status: 'unsupported',
            nextRetryAtMs: null,
            attemptCount: 0,
            maxAttempts: 0,
        }));

        await expect(handleConnectedServiceRuntimeAuthFailure({
            sessionId: 'sess_1',
            selection: {
                kind: 'group',
                serviceId: 'openai-codex',
                groupId: 'group_1',
                activeProfileId: 'primary',
            },
            classification: {
                kind: 'temporary_throttle',
                limitCategory: 'rate_limit',
                serviceId: 'openai-codex',
                profileId: 'primary',
                groupId: 'group_1',
                resetsAtMs: 12_500,
                retryAfterMs: 2_500,
                quotaScope: 'provider',
                providerLimitId: 'temporary_provider_throttle',
                action: null,
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
            },
            switchesThisTurn: 1,
            switchCoordinator: { switchAfterClassifiedFailure },
            temporaryThrottleRecovery: { enable },
        })).resolves.toEqual({
            status: 'temporary_retry_unavailable',
            sessionId: 'sess_1',
            serviceId: 'openai-codex',
            profileId: 'primary',
            groupId: 'group_1',
            attemptCount: 0,
            maxAttempts: 0,
            reason: 'scheduler_unavailable',
            retryAfterMs: 2_500,
            retryAtMs: null,
            resetAtMs: 12_500,
        });
        expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    });

    it('honors policy temporary-retry for provider-scoped rate limits instead of falling through to group switching', async () => {
        const switchAfterClassifiedFailure = vi.fn();
        const enable = vi.fn(async () => ({
            status: 'waiting',
            nextRetryAtMs: 12_500,
            attemptCount: 0,
            maxAttempts: 3,
        }));

        await expect(handleConnectedServiceRuntimeAuthFailure({
            sessionId: 'sess_1',
            selection: {
                kind: 'group',
                serviceId: 'openai-codex',
                groupId: 'group_1',
                activeProfileId: 'primary',
            },
            classification: {
                kind: 'rate_limit',
                limitCategory: 'rate_limit',
                serviceId: 'openai-codex',
                profileId: 'primary',
                groupId: 'group_1',
                resetsAtMs: 12_500,
                retryAfterMs: 2_500,
                quotaScope: 'provider',
                providerLimitId: 'provider_rate_limit',
                action: null,
                planType: null,
                rateLimits: null,
                source: 'structured_provider_error',
            },
            switchesThisTurn: 1,
            switchCoordinator: { switchAfterClassifiedFailure },
            temporaryThrottleRecovery: { enable },
        })).resolves.toMatchObject({
            status: 'temporary_retry_armed',
            retryAfterMs: 2_500,
            retryAtMs: 12_500,
        });

        expect(enable).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'sess_1',
            issueFingerprint: expect.stringMatching(/^temporary-retry:rate_limit:/),
        }));
        expect(switchAfterClassifiedFailure).not.toHaveBeenCalled();
    });
});
