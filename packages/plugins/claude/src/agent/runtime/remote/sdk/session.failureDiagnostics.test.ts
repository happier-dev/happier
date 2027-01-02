import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { openFiniteAgentConversation } from '../../../../../../../plugin-sdk/src/testing/agentExecutionRunContract.test-support.js';
import { assertAgentExecutionRunConversationContract } from '../../../../../../../plugin-sdk/src/testing/agentExecutionRunContract.test-support.js';
import { describe, expect, it, vi } from 'vitest';

import { classifyPrimarySessionRuntimeIssue } from '../../../../../../../../apps/cli/src/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue.js';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../../../../../../../../apps/cli/src/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate.js';
import {
    ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry,
    type ConnectedServiceAuthGroupSwitchState,
} from '../../../../../../../../apps/cli/src/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator.js';
import { handleConnectedServiceRuntimeAuthFailure } from '../../../../../../../../apps/cli/src/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure.js';
import { classifySelectedConnectedServiceRuntimeFailure } from '../../../../../../../../apps/cli/src/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification.js';
import {
    createDetachedClaudeExec,
    createEventsFixture,
    createPluginContextFixture,
    createSdkExecFixture,
    createSessionHooksFixture,
    createTerminalHostFixture,
} from '../../engine.testkit.js';
import { createClaudeAgentSdkTurnOperations } from './session.js';
import { createClaudeAgentRuntime, createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import type { AgentExecutionRunEvent, AgentExecutionRunRuntimeContextV1, AgentSessionRuntimeContext, AgentSessionRuntimeEvent, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';

describe('Claude SDK turn failure diagnostics', () => {
    it.each([
        {
            label: 'a structured HTTP 401 retry',
            message: { type: 'system', subtype: 'api_retry', error: 'authentication_failed',
                timestamp: '2026-01-03T03:01:00.000Z',
                error_status: 401, attempt: 1, max_retries: 10, retry_delay_ms: 526 },
            cause: { httpStatus: 401, providerErrorCode: 'authentication_failed' },
        },
        {
            label: 'the native authentication type on an HTTP 401',
            message: { type: 'assistant', error: 'authentication_failed', api_error_type: 'authentication_error',
                timestamp: '2026-01-03T03:01:00.000Z',
                api_error_status: 401, message: { role: 'assistant', content: [{ type: 'text', text: 'Invalid key' }] } },
            cause: { httpStatus: 401, providerErrorCode: 'authentication_failed' },
        },
        {
            label: 'the SDK assistant error for a bodiless 403',
            message: { type: 'assistant', error: 'authentication_failed', api_error_status: 403,
                message: { role: 'assistant', content: [{ type: 'text',
                    text: 'Failed to authenticate. API Error: 403 status code (no body)' }] } },
            cause: { httpStatus: 403, providerErrorCode: 'authentication_failed' },
        },
    ])('settles a bound Provider turn with a typed diagnostic on $label', async ({ message, cause }) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const sessionId = 'flash-auth-session';
        const turnId = 'flash-auth-turn';
        const native = createClaudeNativeSessionRuntimeFromOperations(createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {}, happierSessionId: sessionId, permissionMode: 'default',
            initialModelId: 'deepseek-v4-flash', providerModel: { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
            publishTranscriptMessages: true,
        }), { kind: 'create', sessionId, cwd: '/tmp/claude-diagnostics' }, {
            services: { exec: exec.service, logger: ctx.logger }, session: { services: {
                activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() }, models: { bind: () => ({ dispose() {} }) },
            } },
        } as unknown as AgentSessionRuntimeContext);
        const terminal: AgentSessionRuntimeEvent[] = [];
        const transcript: AgentSessionRuntimeEvent[] = [];
        native.watch(event => {
            if (event.kind === 'turn-failed' || event.kind === 'turn-complete') terminal.push(event);
            if (event.kind === 'transcript-message-committed') transcript.push(event);
        });
        try {
            await expect(native.send({ inputIds: ['flash-input'], input: { text: 'prompt' },
                delivery: { kind: 'newTurn', turnId } })).resolves.toEqual({ status: 'admitted' });

            await exec.emit(message);

            // The process remains open and emits no result.
            await vi.waitFor(() => expect(terminal).toEqual([
                expect.objectContaining({ kind: 'turn-failed', turnId, diagnostic: expect.objectContaining({
                    code: 'claude_authentication_failed',
                    details: expect.objectContaining({
                        source: 'auth_error',
                        occurredAt: 'timestamp' in message ? Date.parse(message.timestamp!) : null,
                        failureCause: expect.objectContaining({
                            phase: 'authentication', failureReason: 'authentication_required',
                            ...cause,
                        }),
                    }),
                }) }),
            ]));
            expect(transcript).toEqual([]);
        } finally { await native.dispose(); }
    });

    it.each([
        { code: 'long_context_credits_required',
            text: 'API Error: Usage credits required for 1M context \u00b7 turn on usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message (they take effect in a new session)' },
        { code: 'model_requires_usage_credits', text: 'Fable 5.2 requires usage credits. Switch to another model to continue.' },
    ])('settles $code as a plain turn failure with Claude’s explanation', async ({ code, text }) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {}, happierSessionId: 'claude-credits', permissionMode: 'default',
        });
        const issues: unknown[] = [];
        operations.subscribeProviderEvents(event => { if (event.kind === 'turn-failed') issues.push(event.issue); });
        try {
            operations.beginProviderTurn('credits-turn');
            await operations.sendProviderTurnPrompt('prompt');
            const completion = operations.waitForProviderTurnCompletion().catch(() => undefined);
            const refusal = { api_error: code, api_error_type: 'rate_limit_error', api_error_status: 429 };
            await exec.emit({ ...refusal, type: 'assistant', error: 'rate_limit', is_api_error_message: true,
                parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text }] } });
            await exec.emit({ ...refusal, type: 'result', subtype: 'success', is_error: true, result: text });
            await completion;
            expect(issues).toEqual([expect.objectContaining({
                source: 'agent_session_error',
                failureCause: expect.objectContaining({ phase: 'turn', failureReason: 'unclassified_provider_error',
                    providerErrorMessage: text }),
            })]);
            expect(issues[0]).not.toHaveProperty('usageLimit');
        } finally { await operations.disposeProviderSession(); }
    });

    it('offers recovery when the reopened Claude conversation is absent', async () => {
        const exec = createSdkExecFixture({ acknowledgePrompts: false });
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
            exec: exec.service,
        });
        const sessionId = 'resume-session';
        const providerSessionId = '00000000-0000-4000-8000-000000000001';
        const native = createClaudeNativeSessionRuntimeFromOperations(createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {}, happierSessionId: sessionId,
            initialProviderSessionId: providerSessionId, permissionMode: 'default',
        }), { kind: 'resume', sessionId, cwd: '/tmp/claude-diagnostics' }, {
            services: { exec: exec.service, logger: ctx.logger }, session: { services: {
                activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() }, models: { bind: () => ({ dispose() {} }) },
            } },
        } as unknown as AgentSessionRuntimeContext);
        try {
            const sending = native.send({ inputIds: ['input'], input: { text: 'continue' },
                delivery: { kind: 'newTurn', turnId: 'resumed-turn' } });
            await vi.waitFor(() => expect(exec.spawnClient.mock.calls[0]?.[0].launch.args).toContain(providerSessionId));
            // Claude Code 2.1.358 sends this result first and exits after it.
            await exec.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0,
                session_id: providerSessionId, errors: [`No conversation found with session ID: ${providerSessionId}`] });
            await exec.exitWith({ exitCode: 1, signal: null,
                stderr: `No conversation found with session ID: ${providerSessionId}\n` });

            await expect(sending).resolves.toMatchObject({ status: 'rejected', retryable: false,
                diagnostic: { code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' } });
            expect(JSON.stringify(await sending)).not.toContain(providerSessionId);
        } finally { await native.dispose(); }
    });

    it('preserves the machine sign-in diagnostic when a bounded Run cannot submit its first prompt', async () => {
        const sdk = createSdkExecFixture({ acknowledgePrompts: false });
        const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
        const exec = createDetachedClaudeExec(sdk);
        const context = {
            services: { exec, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, interactions: {} },
            signal: new AbortController().signal,
            executionRun: { id: 'signed-out-run', services: {} },
        } as unknown as AgentExecutionRunRuntimeContextV1;
        const runtime = await createClaudeAgentRuntime({
            plugin: { id: 'happier.agent.claude', version: '0.0.0' }, agent: { id: 'claude' }, signal: context.signal,
        });
        const opening = openFiniteAgentConversation(runtime.sessions.open, {
            kind: 'create', runId: 'signed-out-run', cwd: '/tmp/claude-diagnostics',
            profile: { pluginId: 'happier.agent.claude', localId: 'default' }, input: { text: 'prompt' }, localInputId: 'input-run',
            launchEnvironment: { values: {}, unset: [] },
        }, context);
        await vi.waitFor(() => expect(sdk.spawnClient).toHaveBeenCalledOnce());
        await sdk.emit({ type: 'assistant', error: 'authentication_failed', session_id: 'signed-out-native',
            message: { role: 'assistant', content: [{ type: 'text', text: 'Not logged in' }] } });
        const execution = await opening;
        const events: AgentExecutionRunEvent[] = [];
        execution.watch(event => events.push(event));
        try {
            expect(events.find(event => event.kind === 'run-failed')).toMatchObject({
                diagnostic: { code: 'provider_endpoint_auth_required', details: {
                    source: 'auth_error',
                    failureCause: { phase: 'authentication', failureReason: 'authentication_required' },
                } },
            });
        } finally { await execution.dispose(); }
    });

    it('publishes the Claude organization refusal on a native SDK Session turn', async () => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const sessionId = 'organization-policy-session';
        const turnId = 'organization-policy-turn';
        const native = createClaudeNativeSessionRuntimeFromOperations(createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {}, happierSessionId: sessionId, permissionMode: 'default',
        }), { kind: 'create', sessionId, cwd: '/tmp/claude-diagnostics' }, {
            services: { exec: exec.service, logger: ctx.logger }, session: { services: {
                activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() }, models: { bind: () => ({ dispose() {} }) },
            } },
        } as unknown as AgentSessionRuntimeContext);
        const events: AgentSessionRuntimeEvent[] = [];
        native.watch(event => events.push(event));
        try {
            await native.send({ inputIds: ['input'], input: { text: 'prompt' }, delivery: { kind: 'newTurn', turnId } });
            await exec.emit({ type: 'assistant', error: 'oauth_org_not_allowed',
                api_error_status: 403, api_error_type: 'permission_error',
                message: { role: 'assistant', content: [{ type: 'text', text: 'OAuth authentication is currently not allowed for this organization.' }] } });
            const failedTurn = () => events.find(event => event.kind === 'turn-failed');
            await vi.waitFor(() => expect(failedTurn()).toBeDefined());
            expect(failedTurn()).toMatchObject({
                turnId, diagnostic: {
                    code: 'claude_oauth_org_not_allowed',
                    details: { runtimeAuthClassification: { kind: 'plan', limitCategory: 'plan_invalid' } },
                },
            });
            // Claude follows the typed assistant refusal with an idless generic error result.
            await exec.emit({ type: 'result', subtype: 'success', is_error: true,
                api_error_status: 403, api_error_type: 'permission_error' });
            await native.dispose();
            expect(events.filter(event => event.kind === 'turn-failed' || event.kind === 'turn-complete')).toEqual([failedTurn()]);
        } finally { await native.dispose(); }
    });

    it.each([
        { ending: 'assistant', providerErrorCode: 'no_providers_available', httpStatus: 403 },
        { ending: 'result', providerErrorCode: 'no_providers_available', httpStatus: 403 },
        { ending: 'assistant', providerErrorCode: 'not_found_error', httpStatus: 404 },
        { ending: 'result', providerErrorCode: 'not_found_error', httpStatus: 404 },
    ])('preserves structured $providerErrorCode carried by the native $ending', async ({ ending, providerErrorCode, httpStatus }) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {}, happierSessionId: 'vercel-diagnostics', permissionMode: 'default',
            initialModelId: 'claude-haiku-4-5', providerModel: { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5' },
            publishTranscriptMessages: true,
        });
        const issues: unknown[] = [];
        const transcriptMessages: unknown[] = [];
        const unsubscribe = operations.subscribeProviderEvents(event => {
            if (event.kind === 'turn-failed') issues.push(event.issue);
            if (event.kind === 'transcript-agent-message-committed') transcriptMessages.push(event.body);
        });
        const sessionId = 'a4d429e6-cfda-4a80-aa12-d68028f27817';
        const providerText = 'API Error: ' + httpStatus + ' This model is not offered. Authorization: Bearer sk-live-secret';
        const gatewayRefusal = { api_error_type: providerErrorCode, api_error_status: httpStatus, session_id: sessionId };
        try {
            operations.beginProviderTurn('vercel-turn');
            await operations.sendProviderTurnPrompt('prompt');
            const completion = expect(operations.waitForProviderTurnCompletion()).rejects.toThrow();
            await exec.emit({ type: 'system', subtype: 'init', session_id: sessionId });
            // Claude Code 2.1.353 provides the vendor type independently from its wrapper error.
            if (ending === 'assistant') {
                await exec.emit({
                    ...gatewayRefusal, type: 'assistant', error: 'authentication_failed', is_api_error_message: true,
                    parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: providerText }] },
                });
            }
            await exec.emit({
                ...gatewayRefusal, type: 'result', subtype: 'success', is_error: true, result: providerText,
            });
            await completion;

            expect(issues).toEqual([expect.objectContaining({
                code: 'claude_' + providerErrorCode,
                source: 'agent_session_error',
                failureCause: {
                    phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus, providerErrorCode,
                    providerErrorMessage: expect.stringContaining('This model is not offered.'),
                },
            })]);
            expect(JSON.stringify(transcriptMessages)).not.toContain('This model is not offered.');
            expect(JSON.stringify({ issues, transcriptMessages })).not.toContain('sk-live-secret');
        } finally {
            unsubscribe();
            await operations.disposeProviderSession();
        }
    });

    it.each(['empty-credit', 'empty-credit after allowance', 'manual switch after invalid request', 'other billing'] as const)('handles Claude %s with a two-account pool', async billing => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const sessionId = 'claude-billing-session';
        const cwd = '/tmp/claude-diagnostics';
        const manualSwitch = billing === 'manual switch after invalid request';
        const policy = { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: !manualSwitch } as const;
        const selection = { kind: 'group', serviceId: 'happier.agent.claude/anthropic', groupId: 'api-pool',
            activeProfileId: 'primary', fallbackProfileId: 'backup', generation: 1,
            credentialRevision: 'csr_abcdefghijklmnopqrstuv', policy } as const;
        const launchEnv = {
            HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([selection]),
            HAPPIER_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_JSON: JSON.stringify(['ANTHROPIC_API_KEY']),
            ANTHROPIC_API_KEY: 'fixture-key',
        };
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: cwd, launchEnv, happierSessionId: sessionId, permissionMode: 'default',
        });
        const native = createClaudeNativeSessionRuntimeFromOperations(operations, {
            kind: 'create', sessionId, cwd, launchEnvironment: { values: launchEnv, unset: [] },
        }, {
            session: { services: { activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) } } },
        } as unknown as AgentSessionRuntimeContext);
        const events: AgentSessionRuntimeEvent[] = [];
        native.watch(event => events.push(event));
        let state: ConnectedServiceAuthGroupSwitchState = {
            serviceId: selection.serviceId, groupId: selection.groupId, activeProfileId: selection.activeProfileId,
            generation: selection.generation, policy,
            members: [
                { profileId: 'primary', priority: 1, createdAtMs: 1, enabled: true },
                { profileId: 'backup', priority: 2, createdAtMs: 2, enabled: true },
            ],
            memberStatesByProfileId: new Map(),
        };
        const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
            leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry<string>(),
            nowMs: Date.now,
            loadState: async () => state,
            commitSwitch: async ({ toProfileId }) => state = { ...state, activeProfileId: toProfileId, generation: 2 },
            applyGeneration: async () => ({ ok: true }),
        });
        try {
            await native.send({ inputIds: ['input'], input: { text: 'prompt' },
                delivery: { kind: 'newTurn', turnId: 'billing-turn' } });
            if (billing === 'empty-credit after allowance') {
                await exec.emit({ type: 'rate_limit_event', rate_limit_info: {
                    status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.ceil(Date.now() / 1000) + 60,
                } });
            }
            // Recorded from Claude Code for an API account without credit.
            const refusal = { api_error_status: 400, api_error_type: 'invalid_request_error' };
            const text = billing === 'other billing' ? null : billing === 'empty-credit after allowance'
                ? 'Credit balance is too low \u00b7 Add funds: clau.de/add-funds'
                : manualSwitch ? 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
                : 'Credit balance is too low';
            await exec.emit({ ...refusal, type: 'assistant', error: manualSwitch ? 'invalid_request' : 'billing_error',
                is_api_error_message: true, parent_tool_use_id: null,
                message: { role: 'assistant', content: text ? [{ type: 'text', text }] : [] } });
            await exec.emit({ ...refusal, type: 'result', subtype: 'success', is_error: true, ...(text ? { result: text } : {}) });
            const diagnostic = await vi.waitFor(() => {
                const failure = events.find(event => event.kind === 'turn-failed');
                expect(failure?.diagnostic).toBeDefined();
                return failure?.diagnostic;
            });
            const classification = classifySelectedConnectedServiceRuntimeFailure(diagnostic, [selection], [selection.serviceId]);
            if (manualSwitch) {
                const sessionIssue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: diagnostic,
                    provider: 'claude', occurredAt: 1 });
                expect(sessionIssue).toMatchObject({
                    source: 'usage_limit',
                    failureCause: { httpStatus: 400, providerErrorCode: 'billing_error' },
                    usageLimit: {
                        resetAtMs: null, recoveryDecision: 'manual_intervention', recoverability: 'switch_account',
                        connectedService: { serviceId: selection.serviceId, groupId: selection.groupId, profileId: 'primary' },
                    },
                });
                expect(await handleConnectedServiceRuntimeAuthFailure({ selection, classification, switchCoordinator })).toMatchObject({
                    status: 'switch_attempted', result: { status: 'no_eligible_member' },
                });
                expect(state.activeProfileId).toBe('primary');
            }
            const result = await handleConnectedServiceRuntimeAuthFailure({ selection, classification, switchCoordinator,
                ...(manualSwitch ? { requestedSwitch: true } : {}) });
            if (billing !== 'other billing') {
                expect(classification).toMatchObject({
                    kind: 'usage_limit', quotaScope: 'account', resetsAtMs: null, providerLimitId: null,
                });
                expect(result).toMatchObject({ status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'backup' } });
                expect(state.activeProfileId).toBe('backup');
            } else {
                expect(result.status).toBe('not_classified');
                expect(state.activeProfileId).toBe('primary');
                expect(diagnostic).toMatchObject({ code: 'claude_billing_error', details: {
                    failureCause: { httpStatus: 400, providerErrorCode: 'invalid_request_error' },
                } });
            }
        } finally {
            await native.dispose();
        }
    });

    it.each([
        { terminal: 'assistant', skewMs: -10_000 }, { terminal: 'assistant', skewMs: 20_000 },
        { terminal: 'result', skewMs: -60_000 }, { terminal: 'result', skewMs: 60_000 },
    ])('carries the recorded Claude SDK allowance into a terminal $terminal failure at $skewMs ms', async ({ terminal, skewMs }) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {}, happierSessionId: 'claude-allowance-session', permissionMode: 'default',
        });
        const issues: unknown[] = [];
        operations.subscribeProviderEvents(event => { if (event.kind === 'turn-failed') issues.push(event.issue); });
        const resetAtMs = Date.parse('2026-12-29T08:13:00Z');
        const resetsAt = resetAtMs / 1000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(resetAtMs + skewMs);
        const refusal = "You've hit your 5-hour limit · resets 9:13am (Europe/Amsterdam)";
        try {
            operations.beginProviderTurn('allowance-turn');
            await operations.sendProviderTurnPrompt('prompt');
            const completion = expect(operations.waitForProviderTurnCompletion()).rejects.toThrow();
            // Recorded native sequences: anthropics/claude-code#57096 and a second public report of the same frames.
            await exec.emit({ type: 'rate_limit_event', rate_limit_info: {
                status: 'rejected', rateLimitType: 'five_hour', resetsAt,
                overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false,
            } });
            if (terminal === 'assistant') {
                await exec.emit({ type: 'assistant', error: 'rate_limit', isApiErrorMessage: true, apiErrorStatus: 429,
                    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: refusal }] } });
            }
            await exec.emit({ type: 'result', subtype: 'success', is_error: true, api_error_status: 429,
                result: refusal, session_id: 'native-allowance' });
            await completion;
            expect(issues).toEqual([expect.objectContaining({ usageLimit: expect.objectContaining({
                limitCategory: 'usage_limit', quotaScope: 'account', providerLimitId: 'five_hour',
                resetAtMs, retryAfterMs: Math.max(0, -skewMs),
            }) })]);
        } finally {
            clock.mockRestore();
            await operations.disposeProviderSession();
        }
    });

    it.each([
        ['quota result', 'queued', { kind: 'rejected_before_effect', code: 'native_steer_requires_turn_admission' }],
        ['quota assistant', 'saved', { kind: 'accepted' }],
        ['quota result', 'other uuid', { kind: 'effect_may_have_occurred' }],
        ['sign-in assistant', 'queued', { kind: 'rejected_before_effect', code: 'native_steer_requires_turn_admission' }],
        ['sign-in result', 'queued', { kind: 'rejected_before_effect', code: 'native_steer_requires_turn_admission' }],
        ['sign-in assistant', 'other uuid', { kind: 'effect_may_have_occurred' }],
    ] as const)('settles a steer after a %s refusal with a %s receipt', async (refusal, receipt, expected) => {
        const directory = await mkdtemp(join(tmpdir(), 'claude-allowance-'));
        const sessionId = 'claude-allowance-session';
        const path = join(directory, sessionId + '.jsonl');
        await writeFile(path, '');
        const hooks = createSessionHooksFixture();
        const saveUser = (uuid: string, content: string) => appendFile(path, JSON.stringify({
            type: 'user', uuid, sessionId, message: { role: 'user', content },
        }) + '\n');
        const exec = createSdkExecFixture({ providerExitOwnership: 'direct', acknowledgePrompts: false });
        let releaseExit!: () => void;
        const exit = new Promise<void>(resolve => { releaseExit = resolve; });
        const spawn = exec.spawnClient.getMockImplementation()!;
        exec.spawnClient.mockImplementation(async (...args) => {
            const handle = await spawn(...args);
            return { ...handle, async dispose() {
                await exit;
                if (receipt !== 'queued') {
                    const uuid = userRecord('queued steer')!.uuid;
                    await exec.emit({ type: 'command_lifecycle', state: 'started', command_uuid: uuid });
                    await saveUser(receipt === 'saved' ? uuid : 'other', 'queued steer');
                }
                await exec.exitWith({ exitCode: null, signal: 'SIGTERM' });
            } };
        });
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service, sessionHooks: hooks.service });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory, enableSessionResumability: true, launchEnv: {}, happierSessionId: 'claude-allowance-session', permissionMode: 'default',
        });
        const userRecord = (content: string) => exec.written.find((record): record is { uuid: string } =>
            record !== null && typeof record === 'object' && 'uuid' in record && typeof record.uuid === 'string'
            && 'message' in record && JSON.stringify(record.message).includes(content));
        try {
            operations.beginProviderTurn('allowance-turn');
            const prompt = operations.sendProviderTurnPrompt('first prompt');
            await vi.waitFor(() => expect(userRecord('first prompt')).toBeDefined());
            const first = userRecord('first prompt')!.uuid;
            await exec.emit({ type: 'command_lifecycle', state: 'started', command_uuid: first });
            await expect(prompt).resolves.toMatchObject({ kind: 'accepted' });

            const receive = hooks.service.startServer.mock.calls.at(-1)?.[0].onSessionHook;
            if (!receive) throw new Error('Missing Claude session hook');
            await receive(sessionId, { hook_event_name: 'SessionStart', session_id: sessionId, source: 'startup', transcript_path: path });
            await exec.emitSessionHook(sessionId, { hook_event_name: 'UserPromptSubmit', session_id: sessionId, prompt: 'first prompt' });
            await saveUser(first, 'first prompt');
            const steer = operations.steerProviderTurn('queued steer');
            await vi.waitFor(() => expect(userRecord('queued steer')).toBeDefined());
            await exec.emit({ type: 'command_lifecycle', state: 'queued', command_uuid: userRecord('queued steer')!.uuid });
            const quota = refusal.startsWith('quota');
            if (quota) await exec.emit({ type: 'rate_limit_event', rate_limit_info: {
                status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor(Date.now() / 1000) + 3600,
            } });
            let failure: unknown;
            const completion = operations.waitForProviderTurnCompletion().catch(error => { failure = error; });
            const text = quota ? "You've hit your 5-hour limit" : 'Failed to authenticate. API Error: 401 OAuth token has expired.';
            if (refusal.endsWith('assistant')) {
                await exec.emit({ type: 'assistant', error: quota ? 'rate_limit' : 'authentication_failed',
                    isApiErrorMessage: true, apiErrorStatus: quota ? 429 : 401,
                    message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text }] } });
            } else {
                await exec.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: quota ? 429 : 401,
                    errors: [text], user_message_uuids: [first], queued_turn_count: 1 });
            }
            // The person sees the failure even while Claude is still draining the steer receipts.
            await vi.waitFor(() => expect(failure).toBeInstanceOf(Error));
            await completion;
            releaseExit();
            await expect(steer).resolves.toMatchObject(expected);
        } finally {
            releaseExit();
            await operations.disposeProviderSession();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it.each([false, true])('keeps a plain SDK 429 out of account quota (configured Provider: %s)', async configuredProvider => {
        const exec = createSdkExecFixture();
        const snapshots: unknown[] = [];
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
            exec: exec.service,
            accountUsage: { async recordSnapshot(input) { snapshots.push(input.snapshot); return { status: 'recorded' }; } },
        });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-unnamed-rejection', launchEnv: {}, happierSessionId: 'rate-rejection', permissionMode: 'default',
            publishTranscriptMessages: true,
            ...(configuredProvider ? { providerModel: { id: 'configured-model', name: 'Configured model' } } : {}),
        });
        const issues: unknown[] = [];
        const replies: unknown[] = [];
        operations.subscribeProviderEvents(event => {
            if (event.kind === 'turn-failed') issues.push(event.issue);
            if (event.kind === 'transcript-agent-message-committed') replies.push(event.body);
        });
        try {
            operations.beginProviderTurn('rate-rejection-turn');
            await operations.sendProviderTurnPrompt('prompt');
            const completion = expect(operations.waitForProviderTurnCompletion()).rejects.toThrow();
            await exec.emit({ type: 'assistant', error: 'rate_limit', is_api_error_message: true,
                api_error_type: 'rate_limit_error', api_error_status: 429,
                headers: { 'Retry-After': '2' }, message: { role: 'assistant', content: [{ type: 'text', text: 'Too many requests' }] } });
            await completion;
            expect(snapshots).toEqual([]);
            // The failed turn says it; the same refusal is not also Claude's answer.
            expect(replies).toEqual([]);
            expect(issues).toEqual([expect.objectContaining({
                source: configuredProvider ? 'agent_session_error' : 'agent_status_error',
                ...(configuredProvider ? { code: 'provider_endpoint_rate_limited' } : { sanitizedPreview: 'Too many requests. Try again shortly.' }),
                failureCause: expect.objectContaining({ failureReason: 'rate_limit' }),
                usageLimit: expect.objectContaining({ limitCategory: 'rate_limit', quotaScope: 'unknown', utilization: null, resetAtMs: null, retryAfterMs: 2000 }) })]);
            expect(issues[0]).not.toHaveProperty('usageLimit.allWindows');
        } finally { await operations.disposeProviderSession(); }
    });
    it.each([true, false])('publishes a safe MCP startup failure when the process exits (prompt acknowledged: %s)', async acknowledgePrompts => {
        const exec = createSdkExecFixture({ acknowledgePrompts });
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {}, permissionMode: 'default',
        });
        const issues: unknown[] = [];
        operations.subscribeProviderEvents(event => { if (event.kind === 'turn-failed') issues.push(event.issue); });
        const path = '/tmp/claude-fixture/payload.json';
        const code = 'plugin_mcp_preparation_unavailable';
        try {
            operations.beginProviderTurn('mcp-startup-turn');
            const submission = operations.sendProviderTurnPrompt('prompt');
            await vi.waitFor(() => expect(exec.written).toContainEqual(expect.objectContaining({ type: 'user' })));
            if (acknowledgePrompts) await expect(submission).resolves.toMatchObject({ kind: 'accepted' });
            await exec.exitWith({ exitCode: 1, signal: null,
                stderr: `Error: Invalid MCP configuration:\nMCP config file not found: ${path}` });
            const outcome = await submission;
            if (!acknowledgePrompts) expect(outcome).toMatchObject({ kind: 'effect_may_have_occurred', code });
            await vi.waitFor(() => expect(issues).toHaveLength(1));
            expect(JSON.stringify({ outcome, issues })).not.toContain(path);
            expect(issues[0]).toMatchObject({ code, failureCause: { phase: 'client_start' } });
        } finally {
            await operations.disposeProviderSession();
        }
    });

    it.each(['assistant', 'result'] as const)('retains measured request windows through %s and sidechain failures, then clears them on the next request', async (kind) => {
        const exec = createSdkExecFixture();
        const snapshots: unknown[] = [];
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
            exec: exec.service,
            accountUsage: { async recordSnapshot(input) { snapshots.push(input.snapshot); return { status: 'recorded' }; } },
        });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-window-evidence', launchEnv: {}, happierSessionId: 'window-session', permissionMode: 'default',
        });
        const issues: unknown[] = [];
        operations.subscribeProviderEvents(event => { if (event.kind === 'turn-failed') issues.push(event.issue); });
        const failure = (sidechain = false) => ({
            ...(kind === 'assistant' || sidechain
                ? { type: 'assistant', error: 'rate_limit_error', isApiErrorMessage: true,
                    message: { role: 'assistant', content: [{ type: 'text', text: 'Usage limit reached' }] } }
                : { type: 'result', subtype: 'error_during_execution', is_error: true, apiErrorStatus: 429,
                    error: 'rate_limit_error', errors: ['Usage limit reached'] }),
            ...(sidechain ? { parent_tool_use_id: 'quota-child' } : {}),
            quotaLimits: { providerLimitId: 'five_hour', utilization: 95, resetAtMs: 1_790_378_600_000 },
        });
        try {
            operations.beginProviderTurn('window-turn');
            await operations.sendProviderTurnPrompt('prompt');
            await exec.emit({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour',
                unifiedWindows: { five_hour: { utilization: 1 }, seven_day: { utilization: 0.2, resetsAt: 1_790_378_500 }, seven_day_fable: { utilization: 0.612 } } } });
            await exec.emit({ type: 'rate_limit_event', isReplay: true, rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour',
                unifiedWindows: { five_hour: { utilization: 0.12 }, seven_day: { utilization: 0.99 } } } });
            await exec.emit(failure(true));
            await vi.waitFor(() => expect(snapshots).toHaveLength(2));
            expect(issues).toEqual([]);
            const completion = expect(operations.waitForProviderTurnCompletion()).rejects.toThrow();
            await exec.emit(failure());
            await completion;
            await vi.waitFor(() => expect(snapshots).toHaveLength(3));
            expect(snapshots.slice(1)).toEqual([expect.objectContaining({ meters: [
                expect.objectContaining({ meterId: 'five_hour', utilizationPct: 100, resetAtMs: 1_790_378_600_000 }),
                expect.objectContaining({ meterId: 'seven_day', utilizationPct: 20, resetAtMs: 1_790_378_500_000 }),
                expect.objectContaining({ meterId: 'seven_day_fable', utilizationPct: 61.2 }),
            ] }), expect.objectContaining({ meters: [
                expect.objectContaining({ meterId: 'five_hour', utilizationPct: 100, resetAtMs: 1_790_378_600_000 }),
                expect.objectContaining({ meterId: 'seven_day', utilizationPct: 20, resetAtMs: 1_790_378_500_000 }),
                expect.objectContaining({ meterId: 'seven_day_fable', utilizationPct: 61.2 }),
            ] })]);
            expect(issues).toEqual([expect.objectContaining({ usageLimit: expect.objectContaining({
                utilization: 100, resetAtMs: 1_790_378_600_000,
                allWindows: [
                    expect.objectContaining({ meterId: 'five_hour', scope: '5-hour', remainingPct: 0, resetAtMs: 1_790_378_600_000 }),
                    expect.objectContaining({ meterId: 'seven_day', scope: 'Weekly', remainingPct: 80, resetAtMs: 1_790_378_500_000 }),
                    expect.objectContaining({ meterId: 'seven_day_fable', scope: 'Weekly (Fable)', remainingPct: 38.8 }),
                ],
            }) })]);
            operations.beginProviderTurn('next-window-turn');
            await operations.sendProviderTurnPrompt('next prompt');
            const nextCompletion = expect(operations.waitForProviderTurnCompletion()).rejects.toThrow();
            await exec.processes.at(-1)!.emit(failure());
            await nextCompletion;
            expect(issues.at(-1)).toMatchObject({ usageLimit: { utilization: 95, allWindows: [
                expect.objectContaining({ meterId: 'five_hour', remainingPct: 5 }),
            ] } });
        } finally { await operations.disposeProviderSession(); }
    });

    it.each(['primary-assistant', 'primary-result', 'availability', 'sidechain'] as const)(
        'keeps %s quota evidence eligible only until a primary SDK failure owns recovery', async (kind) => {
            const exec = createSdkExecFixture();
            const observations: unknown[] = [];
            const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
                exec: exec.service,
                accountUsage: { async recordSnapshot(input) { observations.push(input); return { status: 'recorded' }; } },
            });
            const operations = createClaudeAgentSdkTurnOperations({
                ctx, directory: '/tmp/claude-quota', launchEnv: {}, happierSessionId: 'quota-session', permissionMode: 'default',
            });
            try {
                operations.beginProviderTurn('quota-turn');
                await operations.sendProviderTurnPrompt('prompt');
                await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledOnce());
                const primary = kind.startsWith('primary-');
                const failure = primary ? expect(operations.waitForProviderTurnCompletion()).rejects.toThrow() : null;
                await exec.emit(kind === 'availability'
                    ? { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', utilization: 1 } }
                    : kind === 'primary-result'
                        ? { type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 'native-quota',
                            apiErrorStatus: 429, error: 'rate_limit_error', errors: ['Usage limit reached'] }
                        : { type: 'assistant', error: 'rate_limit_error', isApiErrorMessage: true,
                            ...(kind === 'sidechain' ? { parent_tool_use_id: 'sidechain-tool' } : {}),
                            message: { role: 'assistant', content: [{ type: 'text', text: 'Usage limit reached' }] } });
                await vi.waitFor(() => expect(observations).toHaveLength(1));
                if (primary) {
                    await failure;
                    expect(observations[0]).toHaveProperty('policyDisposition', 'evidence_only');
                } else {
                    expect(observations[0]).not.toHaveProperty('policyDisposition');
                    await exec.emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'native-quota', result: 'done' });
                    await operations.waitForProviderTurnCompletion();
                }
            } finally { await operations.disposeProviderSession(); }
        },
    );

    it('keeps the lead process running after a helper reaches its own quota', async () => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-quota', launchEnv: {}, happierSessionId: 'quota-session', permissionMode: 'default',
        });
        try {
            operations.beginProviderTurn('lead-first-turn');
            await expect(operations.sendProviderTurnPrompt('first prompt')).resolves.toMatchObject({ kind: 'accepted' });
            await exec.emit({ type: 'assistant', error: 'rate_limit_error', apiErrorStatus: 429, isApiErrorMessage: true,
                parent_tool_use_id: 'helper-tool', session_id: 'native-lead',
                message: { role: 'assistant', content: [{ type: 'text', text: 'Usage limit reached' }] } });
            await exec.emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'native-lead', result: 'lead finished the first turn' });
            await operations.waitForProviderTurnCompletion();
            operations.beginProviderTurn('lead-next-turn');
            await expect(operations.sendProviderTurnPrompt('next prompt')).resolves.toMatchObject({ kind: 'accepted' });
            await exec.emit({ type: 'result', subtype: 'success', is_error: false, session_id: 'native-lead', result: 'lead finished the next turn' });
            await operations.waitForProviderTurnCompletion();
            expect(exec.spawnClient).toHaveBeenCalledOnce();
        } finally { await operations.disposeProviderSession(); }
    });

    it('runs finite and consecutive retained turns through Claude stream-json', async () => {
        const signal = new AbortController().signal;
        const runtime = createClaudeAgentRuntime({ plugin: { id: 'happier.agent.claude', version: '0.0.0' },
            agent: { id: 'claude' }, signal });
        await assertAgentExecutionRunConversationContract(request => {
            const sdk = createSdkExecFixture();
            const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
            let turn = 0;
            const exec = createDetachedClaudeExec(sdk, async value => {
                if (!value || typeof value !== 'object' || Reflect.get(value, 'type') !== 'user') return;
                const text = `native reply ${++turn}`;
                await sdk.emit({ type: 'assistant', uuid: `assistant-${turn}`, session_id: 'native-claude-contract',
                    message: { id: `message-${turn}`, role: 'assistant', content: [{ type: 'text', text }] } });
                await sdk.emit({ type: 'result', uuid: `result-${turn}`, subtype: 'success', is_error: false,
                    session_id: 'native-claude-contract', result: text });
            });
            return runtime.sessions.open(request, {
                services: { exec, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, interactions: {} },
                signal, scope: { kind: 'execution_run', executionRunId: request.runId },
                executionRun: { id: request.runId, services: {} },
            } as AgentExecutionRunRuntimeContextV1);
        }, kind => ({
            signal,
            request: { kind: 'create', runId: `claude-${kind}`, cwd: '/tmp/claude-diagnostics',
                profile: { pluginId: 'happier.agent.claude', localId: 'claude' }, input: { text: 'first input' },
            },
        }), ({ input, output }) => {
            expect(output).toBe(`native reply ${input === 'first input' ? 1 : 2}`);
        });
    });

    it.each([
        { kind: 'create', model: 'claude-opus-5-5' },
        { kind: 'resume', model: 'claude-opus-5-5' },
        { kind: 'create', model: 'muse-spark-1.2', requested: 'low', expected: 'low', provider: true },
        { kind: 'create', model: 'muse-spark-1.2', requested: 'max', provider: true },
    ] as const)('passes the admitted effort to Claude on SDK Session and Run $kind for $model ($requested)', async row => {
        const { kind, model } = row;
        const requested = 'requested' in row ? row.requested : undefined;
        const expected = 'expected' in row ? row.expected : undefined;
        const terminal = createTerminalHostFixture();
        const boundary = createPluginContextFixture(terminal.service, createEventsFixture().service, { enabledFeatures: [] });
        const signal = new AbortController().signal;
        const runtime = createClaudeAgentRuntime({ plugin: { id: 'happier.agent.claude', version: '0.0.0' },
            agent: { id: 'claude' }, signal });
        const providerSessionId = 'native-checkpoint';
        const cwd = '/tmp/claude-diagnostics';
        const configuration = AgentSessionConfigurationSnapshotV1Schema.parse({
            mode: { value: null, updatedAtMs: 1 }, model: { value: model, updatedAtMs: 1 },
            permissionIntent: { value: 'default', updatedAtMs: 1 },
            options: requested === undefined ? {} : { reasoning_effort: { value: requested, updatedAtMs: 1 } },
        });
        const providerBinding = 'provider' in row ? {
            connectionId: 'pc_selected_claude',
            model: {
                id: model, name: 'Muse Spark 1.2',
                capabilities: { reasoningControls: 'supported' as const },
                modelOptions: [{
                    id: 'reasoning_effort', name: 'Thinking', type: 'select' as const, currentValue: 'xhigh',
                    options: [{ value: 'low', name: 'Low' }, { value: 'xhigh', name: 'XHigh' }],
                }],
            },
            upstream: { protocol: 'anthropic' as const, normalizedUrl: null, credential: 'apiKey' as const },
            materialization: { v: 1 as const, kind: 'spawnEnv' as const },
        } : undefined;
        const services = (exec: ReturnType<typeof createDetachedClaudeExec>) => ({
            exec, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, interactions: {},
        });
        const sessionExec = createDetachedClaudeExec(createSdkExecFixture());
        const runExec = createDetachedClaudeExec(createSdkExecFixture());
        const sessionLaunch = vi.spyOn(sessionExec.clients, 'spawn');
        const runLaunch = vi.spyOn(runExec.clients, 'spawn');
        const sessionId = 'claude-effort-session';
        const runId = 'claude-effort-run';
        const session = await runtime.sessions.open({
            ...(kind === 'resume' ? { kind, providerSessionId } : { kind }), sessionId, cwd, configuration, providerBinding,
        }, {
            signal, services: services(sessionExec), session: { id: sessionId, services: {
                features: boundary.features, terminalHost: terminal.service, sessionHooks: boundary.agentRuntime.sessionHooks,
                transcripts: boundary.agentRuntime.transcripts, accountUsage: boundary.agentRuntime.accountUsage,
                workflowActivity: boundary.sessions.current.workflowActivity, models: { bind: () => ({ dispose() {} }) },
                activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
            } },
            workState: { publisher: () => ({ publish: async () => undefined }) },
        } as unknown as AgentSessionRuntimeContext);
        try {
            const conversation = await runtime.sessions.open({
                ...(kind === 'resume' ? { kind, checkpointId: providerSessionId } : { kind, input: { text: 'first input' } }),
                runId, cwd, profile: { pluginId: 'happier.agent.claude', localId: 'claude' }, configuration, providerBinding,
            }, {
                signal, services: services(runExec), scope: { kind: 'execution_run', executionRunId: runId },
                executionRun: { id: runId, services: {} },
            } as AgentExecutionRunRuntimeContextV1);
            try {
                const input: AgentSessionSendRequest = { inputIds: ['input'], input: { text: 'first input' },
                    delivery: { kind: 'newTurn', turnId: 'turn' } };
                await expect(session.send(input)).resolves.toMatchObject({ status: 'admitted' });
                await expect(conversation.send(input)).resolves.toMatchObject({ status: 'admitted' });
                await vi.waitFor(() => {
                    expect(sessionLaunch).toHaveBeenCalledOnce();
                    expect(runLaunch).toHaveBeenCalledOnce();
                });
                const selectedArgs = (args: readonly string[]) => args.flatMap((arg, index) =>
                    arg === '--model' || arg === '--effort' || arg === '--resume' ? [arg, args[index + 1]] : []);
                const sessionArgs = selectedArgs(sessionLaunch.mock.calls[0]![0].launch.args ?? []);
                const runArgs = selectedArgs(runLaunch.mock.calls[0]![0].launch.args ?? []);
                expect(sessionArgs).toContain('--model');
                expect(sessionArgs).toContain(model);
                const effortArgs = sessionArgs.flatMap((arg, index) => arg === '--effort' ? [sessionArgs[index + 1]] : []);
                expect(effortArgs).toEqual(expected === undefined ? [] : [expected]);
                expect(runArgs).toEqual(sessionArgs);
            } finally { await conversation.dispose(); }
        } finally { await session.dispose(); }
    });

    it.each([
        { model: 'claude-opus-5-5', resume: false, requested: undefined, expected: null },
        { model: 'claude-opus-5-5[1m]', resume: true, requested: undefined, expected: null },
        { model: 'claude-opus-5-5', resume: true, requested: 'high', expected: 'high' },
        { model: 'claude-opus-5', resume: false, requested: 'medium', expected: 'medium' },
        { model: 'claude-haiku-4-5', resume: false, requested: undefined, expected: null },
        { model: 'custom-opus-4-7-preview', resume: false, requested: undefined, expected: null },
        { model: 'opus', resume: false, requested: undefined, expected: null },
        { model: 'claude-opus-4-7', resume: false, requested: undefined, expected: null },
        { model: 'claude-opus-5-5', resume: false, requested: undefined, expected: null, route: 'ultracode' },
        { model: 'claude-opus-5-5', resume: false, requested: undefined, expected: null, route: 'gateway' },
        { model: 'claude-opus-5-5', resume: false, requested: undefined, expected: null, route: 'old-cli' },
    ])('passes native Run effort to $model on resume=$resume with selection $requested ($route)', async ({ model, resume, requested, expected, route }) => {
        const sdk = createSdkExecFixture();
        const exec = createDetachedClaudeExec(sdk, undefined, route === 'old-cli' ? '' : '--effort <level>');
        const spy = vi.spyOn(exec.clients, 'spawn');
        const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
        const signal = new AbortController().signal;
        const runtime = createClaudeAgentRuntime({ plugin: { id: 'happier.agent.claude', version: '0.0.0' },
            agent: { id: 'claude' }, signal });
        const runId = 'claude-effort';
        const conversation = await runtime.sessions.open({
            ...(resume ? { kind: 'resume', checkpointId: 'native-checkpoint' } as const
                : { kind: 'create', input: { text: 'first input' } } as const),
            runId, cwd: '/tmp/claude-diagnostics', profile: { pluginId: 'happier.agent.claude', localId: 'claude' },
            ...(route === 'gateway' ? { providerBinding: {
                connectionId: 'pc_selected_claude', model: { id: model, name: 'Gateway model' },
                upstream: { protocol: 'anthropic', normalizedUrl: null, credential: 'apiKey' as const },
                materialization: { v: 1 as const, kind: 'spawnEnv' as const },
            } } : {}),
            configuration: AgentSessionConfigurationSnapshotV1Schema.parse({
                mode: { value: null, updatedAtMs: 1 }, model: { value: model, updatedAtMs: 1 },
                permissionIntent: { value: 'default', updatedAtMs: 1 },
                options: requested ? { reasoning_effort: { value: requested, updatedAtMs: 1 } } :
                    route === 'ultracode' ? { ultracode: { value: true, updatedAtMs: 1 } } : {},
            }),
        }, {
            services: { exec, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, interactions: {} },
            signal, scope: { kind: 'execution_run', executionRunId: runId }, executionRun: { id: runId, services: {} },
        } as unknown as AgentExecutionRunRuntimeContextV1);
        try {
            await conversation.send({ inputIds: ['input'], input: { text: 'first input' },
                delivery: { kind: 'newTurn', turnId: 'turn' } });
            await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
            const args: readonly string[] = spy.mock.calls[0]![0].launch.args ?? [];
            const values = (name: string) => args.flatMap((arg, index) => arg === name ? [args[index + 1]] : []);
            expect(values('--model')).toEqual([model]);
            expect(values('--resume')).toEqual(resume ? ['native-checkpoint'] : []);
            expect(values('--effort')).toEqual(expected ? [expected] : []);
        } finally { await conversation.dispose(); }
    });

    it('sends the selected Claude Fast speed on a retained text Run', async () => {
        const model = 'claude-opus-5-5';
        const sdk = createSdkExecFixture({ initializeModels: [{ value: model, supportsFastMode: true }] });
        const exec = createDetachedClaudeExec(sdk);
        const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
        const signal = new AbortController().signal;
        const runtime = createClaudeAgentRuntime({
            plugin: { id: 'happier.agent.claude', version: '0.0.0' }, agent: { id: 'claude' }, signal,
        });
        const runId = 'claude-retained-speed';
        const conversation = await runtime.sessions.open({
            kind: 'create', runId, cwd: '/tmp/claude-diagnostics',
            profile: { pluginId: 'happier.agent.claude', localId: 'claude' }, input: { text: 'explain changes' },
            backgroundTask: 'retained',
            configuration: AgentSessionConfigurationSnapshotV1Schema.parse({
                mode: { value: null, updatedAtMs: 1 }, model: { value: model, updatedAtMs: 1 },
                permissionIntent: { value: 'read-only', updatedAtMs: 1 },
                allowedTools: [], unlistedTools: 'deny',
                options: { service_tier: { value: 'fast', updatedAtMs: 1 } },
            }),
        }, {
            services: { exec, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, interactions: {} },
            signal, scope: { kind: 'execution_run', executionRunId: runId }, executionRun: { id: runId, services: {} },
        } as unknown as AgentExecutionRunRuntimeContextV1);
        try {
            await conversation.send({ inputIds: ['input'], input: { text: 'explain changes' },
                delivery: { kind: 'newTurn', turnId: 'turn' } });
            await vi.waitFor(() => expect(sdk.written).toContainEqual(expect.objectContaining({ type: 'user' })));
            expect(sdk.written).toContainEqual(expect.objectContaining({
                type: 'control_request', request: { subtype: 'apply_flag_settings', settings: { fastMode: true } },
            }));
        } finally { await conversation.dispose(); }
    });

    it.each([
        {
            failure: { type: 'result', subtype: 'error_during_execution', is_error: true,
                apiErrorStatus: 429, error: 'rate_limit_error', retry_after_ms: 1500, errors: ['Provider failed'] },
            expected: { kind: 'rate_limit', retryAfterMs: 1500 },
        },
        {
            failure: { type: 'assistant', error: 'oauth_org_not_allowed',
                api_error_status: 403, api_error_type: 'permission_error',
                message: { role: 'assistant', content: [{ type: 'text', text: 'OAuth authentication is currently not allowed for this organization.' }] } },
            expected: { kind: 'plan', limitCategory: 'plan_invalid' },
        },
        {
            failure: { type: 'assistant', error: 'authentication_failed',
                message: { role: 'assistant', content: [{ type: 'text', text: 'OAuth token has expired' }] } },
            expected: { kind: 'auth_expired', limitCategory: 'auth_invalid' },
        },
    ])('retains the admitted Anthropic service through a native Execution Run $expected.kind failure', async ({ failure, expected }) => {
        const sdk = createSdkExecFixture();
        const boundary = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
        const exec = createDetachedClaudeExec(sdk);
        const context = {
            services: { exec, logger: boundary.logger, settings: boundary.settings, storage: boundary.storage, interactions: {} },
            signal: new AbortController().signal,
            executionRun: { id: 'source-qualified-run', services: {} },
        } as unknown as AgentExecutionRunRuntimeContextV1;
        const runtime = await createClaudeAgentRuntime({ plugin: { id: 'happier.agent.claude', version: '0.0.0' }, agent: { id: 'claude' }, signal: context.signal });
        const execution = await openFiniteAgentConversation(runtime.sessions.open, {
            kind: 'create', runId: 'source-qualified-run', cwd: '/tmp/claude-diagnostics',
            profile: { pluginId: 'happier.agent.claude', localId: 'default' }, input: { text: 'prompt' }, localInputId: 'input-run',
            launchEnvironment: { values: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([
                { kind: 'profile', serviceId: 'happier.agent.claude/anthropic', profileId: 'admitted-launch-member', credentialRevision: 'csr_abcdefghijklmnopqrstuv' },
            ]) }, unset: [] },
        }, context);
        const events: AgentExecutionRunEvent[] = [];
        execution.watch(event => events.push(event));
        try {
            await vi.waitFor(() => expect(sdk.spawnClient).toHaveBeenCalledOnce());
            await sdk.emit({ ...failure, session_id: 'native-run' });
            const failedRun = () => events.find(event => event.kind === 'run-failed');
            await vi.waitFor(() => expect(failedRun()).toBeDefined());
            expect(failedRun()).toMatchObject({
                diagnostic: { details: { runtimeAuthClassification: {
                    serviceId: 'happier.agent.claude/anthropic', profileId: null, groupId: null, ...expected,
                } } },
            });
            expect(events.every(event => event.runId === 'source-qualified-run' && !('sessionId' in event))).toBe(true);
        } finally { await execution.dispose(); }
    });

    it('settles consecutive RUN89 weekly limit assistant rows before any tool or result', async () => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {},
            happierSessionId: 'weekly-limit-session', permissionMode: 'default',
        });
        const native = createClaudeNativeSessionRuntimeFromOperations(operations,
            { kind: 'create', sessionId: 'weekly-limit-session', cwd: '/tmp/claude-diagnostics' },
            { services: { exec: exec.service, logger: ctx.logger }, session: { services: {
                activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() }, models: { bind: () => ({ dispose() {} }) },
            } } } as unknown as AgentSessionRuntimeContext);
        const events: AgentSessionRuntimeEvent[] = [];
        native.watch(event => events.push(event));
        try {
            for (const attempt of [1, 2]) {
                const turnId = `weekly-turn-${attempt}`;
                await expect(native.send({ inputIds: [`weekly-input-${attempt}`], input: { text: 'prompt' },
                    delivery: { kind: 'newTurn', turnId } })).resolves.toEqual({ status: 'admitted' });
                await exec.processes.at(-1)!.emit({ type: 'assistant', uuid: `weekly-assistant-${attempt}`, isApiErrorMessage: true,
                    isSidechain: false, error: 'rate_limit', message: { role: 'assistant', stop_reason: 'stop_sequence',
                        content: [{ type: 'text', text: "You've hit your weekly limit · resets Nov 9, 4pm (Europe/Amsterdam)" }] } });
                await vi.waitFor(() => expect(events.filter(event => event.kind === 'turn-failed' && event.turnId === turnId)).toEqual([
                    expect.objectContaining({ turnId, diagnostic: expect.objectContaining({
                        code: 'claude_rate_limit', details: expect.objectContaining({ source: 'agent_session_error',
                            runtimeAuthClassification: expect.objectContaining({ kind: 'usage_limit', limitCategory: 'usage_limit',
                                serviceId: 'happier.agent.claude/claude-subscription', source: 'structured_provider_error' }),
                            usageLimit: expect.objectContaining({ limitCategory: 'usage_limit' }) }),
                    }) }),
                ]));
                expect(events.filter(event => event.kind === 'turn-complete' || event.kind === 'tool-call')).toEqual([]);
            }
        } finally { await native.dispose('session_closed'); }
    });

    it.each([
        { category: 'capacity', status: 529, error: 'overloaded_error', quotaScope: 'provider', serviceId: 'happier.agent.claude/claude-subscription' },
        { category: 'rate_limit', status: 429, error: 'rate_limit_error', quotaScope: 'unknown', serviceId: 'happier.agent.claude/claude-subscription' },
        { category: 'capacity', status: 529, error: 'overloaded_error', quotaScope: 'provider', serviceId: 'happier.agent.claude/anthropic' },
        { category: 'rate_limit', status: 429, error: 'rate_limit_error', quotaScope: 'unknown', serviceId: 'happier.agent.claude/anthropic' },
    ] as const)('retains sanitized $category evidence for $serviceId through the SDK and native runtime', async ({ category, status, error, quotaScope, serviceId }) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const launchEnv = { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([
            { kind: 'profile', serviceId, profileId: 'admitted-launch-member', credentialRevision: 'csr_abcdefghijklmnopqrstuv' },
        ]) };
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv,
            happierSessionId: 'diagnostic-session', permissionMode: 'default',
        });
        // External host services are the boundary; both SDK and native event owners remain real.
        const context = {
            services: { exec: exec.service, logger: ctx.logger },
            session: { services: { activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() }, models: { bind: () => ({ dispose() {} }) } } },
        } as unknown as AgentSessionRuntimeContext;
        const native = createClaudeNativeSessionRuntimeFromOperations(operations,
            { kind: 'create', sessionId: 'diagnostic-session', cwd: '/tmp/claude-diagnostics',
                launchEnvironment: { values: launchEnv, unset: [] } }, context);
        const events: AgentSessionRuntimeEvent[] = [];
        native.watch(event => events.push(event));
        try {
            await native.send({ inputIds: ['input-limit'], input: { text: 'prompt' }, delivery: { kind: 'newTurn', turnId: 'host-limit-turn' } });
            await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledOnce());
            await exec.emit({ type: 'result', subtype: 'error_during_execution', is_error: true,
                session_id: 'native-diagnostic', apiErrorStatus: status, error, retry_after_ms: 1500,
                errors: ['Provider failed'], privateRawField: 'PRIVATE_PROVIDER_FIELD' });
            await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
                kind: 'turn-failed', turnId: 'host-limit-turn', diagnostic: expect.objectContaining({
                    details: expect.objectContaining({
                        runtimeAuthClassification: expect.objectContaining({
                            kind: category, limitCategory: category, quotaScope, retryAfterMs: 1500,
                            serviceId, profileId: null, groupId: null,
                            source: 'structured_provider_error',
                        }),
                        usageLimit: expect.objectContaining({
                            limitCategory: category, quotaScope, retryAfterMs: 1500,
                        }),
                    }),
                }),
            })));
            expect(JSON.stringify(events)).not.toContain('PRIVATE_PROVIDER_FIELD');
        } finally { await native.dispose('session_closed'); }
    });
    it.each(['result', 'success-subtype-error', 'provider', 'exit', 'unknown-provider', 'unknown-result', 'signal'] as const)('logs the %s cause without provider text or credentials', async (ending) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
            exec: exec.service,
        });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {},
            happierSessionId: 'diagnostic-session', permissionMode: 'default',
        });
        const privateText = 'private prompt and provider response';
        const secret = 'synthetic-credential-do-not-log';
        try {
            operations.beginProviderTurn('diagnostic-turn');
            await operations.sendProviderTurnPrompt(privateText);
            await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledOnce());
            const failed = expect(operations.waitForProviderTurnCompletion()).rejects.toThrow();
            const exited = ending === 'exit' || ending === 'signal';
            if (exited) {
                await exec.exitWith({ exitCode: ending === 'exit' ? 1 : null, signal: ending === 'signal' ? 'SIGTERM' : null,
                    stderr: `${ending === 'exit' ? 'No conversation found with session ID: private-native-id\n' : ''}${privateText}\nANTHROPIC_AUTH_TOKEN=${secret}` });
            } else if (ending === 'provider' || ending === 'unknown-provider') {
                await exec.emit({ type: 'assistant', error: ending === 'provider' ? 'authentication_failed' : `${privateText} ${secret}`, isApiErrorMessage: true,
                    message: { role: 'assistant', content: [{ type: 'text', text: `${privateText} ${secret}` }] } });
            } else {
                const subtype = ending === 'result' ? 'error_during_execution'
                    : ending === 'success-subtype-error' ? 'success' : `${privateText} ${secret}`;
                await exec.emit({ type: 'result', subtype, is_error: true,
                    session_id: 'native-diagnostic', result: `${privateText} ${secret}` });
            }
            await failed;
            expect(ctx.logger.warn).toHaveBeenCalledWith('[ClaudeAgentSdk] Turn failed', expect.objectContaining({
                sessionId: 'diagnostic-session', turnId: 'diagnostic-turn',
                code: exited ? 'claude_sdk_stream_error'
                    : ending === 'provider' ? 'provider_endpoint_auth_required'
                        : ending === 'result' || ending === 'success-subtype-error' ? 'claude_error_during_execution'
                            : 'Unrecognized failure code (details redacted)',
                sdkResultSubtype: ending === 'result' ? 'error_during_execution'
                    : ending === 'success-subtype-error' ? 'success'
                        : ending === 'unknown-result' ? 'Unrecognized result subtype (details redacted)' : null,
                processExitObserved: exited,
                exitCode: ending === 'exit' ? 1 : null, signal: ending === 'signal' ? 'SIGTERM' : null,
                stderrSummary: ending === 'exit' ? 'Native resume state not found (details redacted)'
                    : ending === 'signal' ? 'Native stderr present (details redacted)' : null,
            }));
            const logs = JSON.stringify(vi.mocked(ctx.logger.warn).mock.calls);
            expect(logs).not.toContain(privateText);
            expect(logs).not.toContain(secret);
            expect(logs).not.toContain(secret.replaceAll('-', '_'));
            expect(logs).not.toContain('private-native-id');
        } finally {
            await operations.disposeProviderSession();
        }
    });

    it.each(['success', 'cancelled'] as const)('does not label a %s turn as failed', async (ending) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
            exec: exec.service,
        });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-diagnostics', launchEnv: {},
            happierSessionId: 'diagnostic-session', permissionMode: 'default',
        });
        try {
            operations.beginProviderTurn('diagnostic-turn');
            await operations.sendProviderTurnPrompt('private prompt');
            await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledOnce());
            if (ending === 'cancelled') {
                await operations.cancelProviderTurn();
            } else {
                await exec.emit({ type: 'result', subtype: 'success', is_error: false,
                    session_id: 'native-diagnostic', result: 'private response', num_turns: 1,
                    total_cost_usd: 0, duration_ms: 1, duration_api_ms: 1 });
            }
            await operations.waitForProviderTurnCompletion();
            await operations.disposeProviderSession();
            expect(ctx.logger.warn).not.toHaveBeenCalledWith('[ClaudeAgentSdk] Turn failed', expect.anything());
        } finally {
            await operations.disposeProviderSession();
        }
    });
});


it.each(['proven', 'unavailable', 'profile', 'rekey'] as const)('retains the dispatched native identity through a home switch and chronological organization evidence (%s)', async (identityMode) => {
  const exec = createSdkExecFixture();
  const base = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {exec: exec.service});
  let accountId = 'issued-account';
  let profileId = 'issued-profile';
  let generation = 4;
  const readFiles = vi.fn(async (_fileIds: readonly string[]) => {
    if (identityMode === 'unavailable' && _fileIds.includes('.happier-claude-connected-service-home.json')) throw new Error('synthetic metadata unavailable');
    return {
    '.claude.json': new TextEncoder().encode(JSON.stringify({oauthAccount: {accountUuid: accountId, organizationUuid: 'issued-org'}})),
    '.happier-claude-connected-service-home.json': new TextEncoder().encode(JSON.stringify({v: 1, serviceId: 'claude-subscription',
      credentialProfileId: profileId, credentialCreatedAt: 1, groupId: 'pool', generation, credentialRevision: 'csr_abcdefghijklmnopqrstuv'})),
  }; });
  const ctx = {...base, agentRuntime: {...base.agentRuntime, nativeHome: {readFiles}}};
  const launchEnv = {HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([identityMode === 'profile'
    ? {kind: 'profile', serviceId: 'claude-subscription', profileId: 'launch-profile', credentialRevision: 'csr_abcdefghijklmnopqrstuv'}
    : {kind: 'group', serviceId: 'claude-subscription', groupId: 'pool', activeProfileId: 'launch-profile', fallbackProfileId: 'launch-profile', generation: 3, credentialRevision: 'csr_abcdefghijklmnopqrstuv'}])};
  const operations = createClaudeAgentSdkTurnOperations({ctx, directory: '/tmp/issued-test', launchEnv, happierSessionId: 'issued-session', permissionMode: 'default'});
  const context = {services: {exec: exec.service, logger: ctx.logger}, session: {services: {activeInput: {bind: () => ({dispose() {}}), publishStatus: vi.fn()}, models: {bind: () => ({dispose() {}})}}}} as unknown as AgentSessionRuntimeContext;
  const native = createClaudeNativeSessionRuntimeFromOperations(operations, {kind: 'create', sessionId: 'issued-session', cwd: '/tmp/issued-test', launchEnvironment: {values: launchEnv, unset: []}}, context);
  const events: AgentSessionRuntimeEvent[] = [];
  native.watch(event => events.push(event));
  const observe = async (organizationUuid: string, timestamp: number, phase?: 'initial_replay', extra = {}) => native.observeSourceTranscript?.({
    providerSessionId: 'native-issued', sourceId: 'source-issued', phase,
    row: {type: 'attachment', attachment: {type: 'credential_org', organizationUuid}, sessionId: 'native-issued', timestamp, ...extra},
  });
  try {
    await observe('earlier-org', Date.now() - 1000, 'initial_replay');
    expect(events.filter(event => event.kind === 'connected-account-identity-observed')).toEqual([]);
    expect(readFiles).not.toHaveBeenCalled();
    await native.send({inputIds: ['issued-input'], input: {text: 'prompt'}, delivery: {kind: 'newTurn', turnId: 'issued-turn'}});
    await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledOnce());
    expect(readFiles).toHaveBeenCalledWith(['.claude.json', '.credentials.json', '.happier-claude-connected-service-home.json']);
    accountId = 'later-account'; profileId = 'later-profile'; generation = 5;
    const sentAtMs = Date.now();
    await observe('proof-org', sentAtMs + 1000, 'initial_replay');
    await observe('future-org', sentAtMs + 3000);
    await observe('foreign-org', sentAtMs + 1500, undefined, {sessionId: 'foreign'});
    await observe('sidechain-org', sentAtMs + 1600, undefined, {isSidechain: true});
    await observe('future-org', sentAtMs + 4000);
    expect(events.filter(event => event.kind === 'connected-account-identity-observed')).toMatchObject(identityMode === 'profile' ? [] : [
      {nativeSessionId: 'native-issued', providerOrganizationId: 'future-org'},
      {nativeSessionId: 'native-issued', providerOrganizationId: 'future-org'},
    ]);
    expect(readFiles.mock.calls.filter(([files]) => files.includes('.happier-claude-connected-service-home.json'))).toHaveLength(1);
    if (identityMode === 'rekey') await exec.emit({type: 'system', subtype: 'init', session_id: 'native-next'});
    const reportedOrganizationId = identityMode === 'rekey' ? null : 'proof-org';
    await exec.emit({type: 'assistant', timestamp: sentAtMs + 2000, error: 'rate_limit_error', isApiErrorMessage: true,
      message: {role: 'assistant', content: [{type: 'text', text: 'Usage limit reached'}]}});
    await exec.emit({type: 'result', subtype: 'error_during_execution', is_error: true, session_id: identityMode === 'rekey' ? 'native-next' : 'native-issued', errors: ['Usage limit reached']});
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({kind: 'turn-failed', diagnostic: expect.objectContaining({details: expect.objectContaining({
      runtimeAuthClassification: expect.objectContaining(identityMode !== 'unavailable' ? {profileId: 'issued-profile', groupGeneration: 4,
        sourceProviderAccountId: 'issued-account', sourceProviderOrganizationId: 'issued-org', providerReportedOrganizationId: reportedOrganizationId} : {profileId: null, sourceProviderAccountId: null, sourceProviderOrganizationId: null, providerReportedOrganizationId: reportedOrganizationId}),
    })})})));
    expect(readFiles.mock.calls.filter(([files]) => files.includes('.happier-claude-connected-service-home.json'))).toHaveLength(1);
  } finally {await native.dispose('session_closed');}
});
