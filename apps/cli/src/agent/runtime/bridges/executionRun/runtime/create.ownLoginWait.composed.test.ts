import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import type {
    AgentExecutionRunConversationEventV1, AgentExecutionRunConversationRuntimeV1, AgentExecutionRunOpenRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { findCatalogEntry } from '@/agent/catalog/registry';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import type { CreateCliExecutionRunBackendParams } from '@/agent/runtime/registry/engineRegistryTypes';
import { reloadConfiguration } from '@/configuration';
import { hasPersistedExecutionRunRecoveryWait } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import {
    buildOpenCodeProviderErrorIssue, projectOpenCodeRuntimeIssueDiagnostic,
} from '../../../../../../../../packages/plugins/opencode/src/agent/runtime/server/openCodeRuntimeEvents';

import type { ExecutionRunHostRuntimeEvent } from '../executionRunHostRuntime';
import { createNativeAgentExecutionRunHostRuntime } from '../nativeAgentExecutionRun';
import { createExecutionRunRuntime } from './create';

it.each([
    { mode: 'auto_wait', failure: 'dated', action: 'resume' },
    { mode: 'auto_wait', preference: 'ask', failure: 'dated', action: 'fail' },
    { mode: 'ask', preference: 'wait', failure: 'dated', action: 'resume' },
    { mode: 'auto_wait', failure: 'dated', action: 'repeat' },
    { mode: 'auto_wait', failure: 'dated', action: 'stop' },
    { mode: 'auto_wait', failure: 'dated', action: 'dispose' },
    { mode: 'ask', failure: 'dated', action: 'fail' },
    { mode: 'auto_wait', failure: 'untimed', action: 'fail' },
    { mode: 'auto_wait', failure: 'wallet', action: 'fail' },
    { mode: 'auto_wait', failure: 'signed out', action: 'fail' },
] as const)('handles an own-sign-in Run with $mode and $failure ($action)', async test => {
    const { mode, failure, action } = test;
    const preference = 'preference' in test ? test.preference : undefined;
    const directory = await mkdtemp(join(tmpdir(), 'happier-run-own-sign-in-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_LOG_LEVEL', 'silent');
    reloadConfiguration();
    let resetAtMs: number;
    const message = failure === 'wallet' ? 'Your credit balance is too low to access the Anthropic API.'
        : failure === 'signed out' ? 'Incorrect API key provided.' : 'Usage limit reached';
    const error = { name: 'APIError', data: {
        message,
        statusCode: failure === 'wallet' ? 400 : failure === 'signed out' ? 401 : 429,
        responseBody: JSON.stringify({ error: {
            code: failure === 'wallet' ? 'invalid_request_error' : failure === 'signed out' ? 'invalid_api_key' : '1308',
            message,
        } }),
    } };
    const opens: AgentExecutionRunOpenRequest[] = [];
    const prompts: string[] = [];
    const sentAtMs: number[] = [];
    const sendRepeatRefusal = Promise.withResolvers<() => void>();
    const openRun = async (request: AgentExecutionRunOpenRequest): Promise<AgentExecutionRunConversationRuntimeV1> => {
        opens.push(request);
        let emit: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
            watch(listener) {
                emit = listener;
                listener({ kind: 'provider-session-id', providerSessionId: 'native-thread' });
                return { dispose() { emit = undefined; } };
            },
            async send(input) {
                prompts.push(input.input.text ?? '');
                sentAtMs.push(Date.now());
                const turnId = input.delivery.turnId;
                emit?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
                emit?.({ kind: 'turn-start', turnId, startedBy: 'host' });
                const refuse = () => {
                    const diagnostic = projectOpenCodeRuntimeIssueDiagnostic(buildOpenCodeProviderErrorIssue({
                        code: 'opencode_provider_session_error', occurredAt: Date.now(),
                        error: failure === 'dated' ? { ...error, data: { ...error.data,
                            responseHeaders: { 'x-ratelimit-reset': new Date(resetAtMs).toISOString() },
                        } } : error,
                    }));
                    emit?.({ kind: 'turn-failed', turnId, diagnostic });
                };
                if (prompts.length === 1) {
                    refuse();
                } else if (action === 'repeat') {
                    sendRepeatRefusal.resolve(refuse);
                } else {
                    emit?.({ kind: 'turn-complete', turnId });
                }
                return { status: 'admitted' };
            },
            async dispose() {},
        };
    };
    const agentId = 'opencode';
    const runId = `own-sign-in-${mode}-${failure.replace(' ', '-')}-${action}`;
    const resolution = {
        backendId: agentId, agentId, provenance: 'first_party', backend: { id: agentId, agentId },
        agent: { id: agentId, provenance: 'first_party', catalogEntry: findCatalogEntry(agentId) },
        engineAdapter: { runtimeCore: { createExecutionRunBackend(options: CreateCliExecutionRunBackendParams) {
            return createNativeAgentExecutionRunHostRuntime({
                runtime: { sessions: { open: createFixtureConversationOpener(openRun) } }, openRun, options,
                supportsResume: true,
                lease: { pluginId: 'happier.agent.opencode', pluginVersion: '1.0.0', agentId, localAgentId: agentId,
                    occurrenceId: runId, isCurrent: () => true },
            });
        } } },
        executionSurfaces: {}, diagnostics: [],
    };
    const host = createExecutionRunRuntime({
        launchAuthority: 'installed_account', cwd: directory, scope: 'detached', runId, backendId: agentId,
        permissionMode: 'read_only', start: { intent: 'agent', runClass: 'long_lived', retentionPolicy: 'resumable' },
        accountSettings: { usageLimitRecoverySettingsV1: { v: 1, mode } },
        ...(preference ? { usageLimitRecoveryPreference: preference } : {}),
        engineRegistry: { resolveForBackendId: async () => resolution,
            contributions: { agentDefinitionsById: new Map(), providersByContributionKey: new Map() },
        } as unknown as ResolvedCliEngineRegistry,
    });
    const events: ExecutionRunHostRuntimeEvent[] = [];
    const waiting = Promise.withResolvers<ExecutionRunHostRuntimeEvent>();
    const waitingAgain = Promise.withResolvers<ExecutionRunHostRuntimeEvent>();
    const waitEnded = Promise.withResolvers<void>();
    const unsubscribe = host.subscribeRuntimeEvents?.(event => {
        events.push(event);
        if (event.kind === 'recovery-waiting') {
            const progress = events.some(previous => previous.kind === 'recovery-wait-ended') ? waitingAgain : waiting;
            progress.resolve(event);
        }
        if (event.kind === 'recovery-wait-ended') waitEnded.resolve();
    });
    try {
        const { runtimeId } = await host.provisionRuntime();
        resetAtMs = Date.now() + 1_500;
        await host.deliverInput(runtimeId, { text: 'Start work once' }, { localId: 'original-input' });
        // A provider's failed-turn event precedes the host's decision to wait or fail the Run.
        const settled = host.waitForTurnCompletion!().then(
            () => ({ kind: 'completed' }),
            (error: unknown) => ({ kind: 'failed', error }),
        );
        if (action === 'fail') {
            expect(await settled).toMatchObject({ kind: 'failed' });
            expect(events.findLast(event => event.kind === 'turn-failed')).toMatchObject({ kind: 'turn-failed',
                diagnostic: failure === 'signed out'
                    ? { details: { failureCause: { failureReason: 'authentication_required' } } }
                    : { message: expect.stringContaining(message) } });
            expect(prompts).toEqual(['Start work once']);
            expect(events.some(event => event.kind === 'recovery-waiting')).toBe(false);
            return;
        }
        expect(await Promise.race([waiting.promise, settled])).toMatchObject({ kind: 'recovery-waiting', reason: 'usage_limit', recovery: {
            nextCheckAtMs: resetAtMs, selectedAuth: { kind: 'native' },
        } });
        expect(prompts).toEqual(['Start work once']);
        expect(hasPersistedExecutionRunRecoveryWait(runId)).toBe(true);
        if (action === 'stop') {
            await host.cancel(runtimeId);
            await waitEnded.promise;
            await settled;
            await delay(Math.max(0, resetAtMs - Date.now()));
            expect(events.some(event => event.kind === 'recovery-released')).toBe(false);
            expect(opens).toHaveLength(1);
            expect(prompts).toEqual(['Start work once']);
            return;
        }
        if (action === 'dispose') {
            await host.dispose();
            expect(hasPersistedExecutionRunRecoveryWait(runId, true)).toBe(true);
            return;
        }
        if (action === 'repeat') {
            await waitEnded.promise;
            const refuse = await sendRepeatRefusal.promise;
            refuse();
        }
        expect(await Promise.race([settled, waitingAgain.promise])).toMatchObject({
            kind: action === 'repeat' ? 'failed' : 'completed',
        });
        expect(events.filter(event => event.kind === 'recovery-released')).toHaveLength(1);
        expect(sentAtMs[1]).toBeGreaterThanOrEqual(resetAtMs);
        expect(opens).toMatchObject([{ kind: 'create' }, { kind: 'resume', checkpointId: 'native-thread' }]);
        expect(prompts).toEqual(['Start work once', 'Usage limits are lifted. Continue where you left off.']);
    } finally {
        unsubscribe?.();
        await host.dispose();
        vi.unstubAllEnvs();
        reloadConfiguration();
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
});
