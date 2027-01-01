import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

const loggerInfoMock = vi.fn();
const loggerWarnMock = vi.fn();
const loggerDebugMock = vi.fn();
const OPENAI_CODEX_ACCOUNT_SERVICE_ID = 'happier.agent.codex/openai-codex';
const ANTHROPIC_ACCOUNT_SERVICE_ID = 'happier.agent.claude/claude-subscription';

vi.mock('@/ui/logger', () => ({
    logger: {
        info: (...args: unknown[]) => loggerInfoMock(...args),
        warn: (...args: unknown[]) => loggerWarnMock(...args),
        debug: (...args: unknown[]) => loggerDebugMock(...args),
    },
}));

import {
    ExecutionRunConnectedServicesError,
    resolveExecutionRunConnectedServicesSelection,
    resolveExecutionRunConnectedServicesEnv,
} from './connectedServicesEnv';
import { ConnectedServiceSpawnNoEligibleMemberError } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { ConnectedServiceRunMaterializationFailureResponseSchema, ConnectedServiceRunMaterializeRequestSchema, ConnectedServiceRunRuntimeAuthRefreshRequestSchema,
    type ConnectedServiceRunRejectedStartRequest, type ConnectedServiceRunRejectedStartResult } from '@/daemon/connectedServices/runs/materializeContract';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import { resolveAdmittedActionCliCommand } from '@/cli/commandRegistry';
import { runCompiledActionCliCommand } from '@/cli/actions/executeCommand';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from '@/agent/tools/happierTools/dispatchBuiltInHappierTool';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { projectActionWorkflowSelectionInputV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { resolveSessionSpawnConnectedServicesDefaultsPayload } from '@/session/services/spawnConnectedServicesDefaults';
import { resolveExecutionRunChildSelection } from './openInputs';
import { findCatalogEntry } from '@/agent/catalog/registry';
import { projectExecutionRunError } from '../errors';
import { toVoiceAgentStartError } from '@/agent/voice/agent/voiceAgentStartError';
import { redactTranscriptSecrets, runInExecutionRunTranscriptSecretScope, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

const CONNECTED_BINDINGS = {
    v: 2,
    bindingsByServiceId: {
        [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: {
            source: 'connected',
            selection: 'profile',
            profileId: 'profile_1',
        },
    },
} as const;

const NATIVE_BINDINGS = {
    v: 2,
    bindingsByServiceId: {
        [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: { source: 'native' },
    },
} as const;

const CREDENTIALS = { token: 'token_1' } as never;

const MATERIALIZED_ENV_VALUE = '/materialized/run_1/codex-home';
const ACTIVATION_ID = '11111111-1111-4111-8111-111111111111';
const REGISTRATION = {
    v: 2 as const,
    activationId: ACTIVATION_ID,
    runKey: 'run_1',
    agentId: 'codex',
    materializationKey: 'run_1',
    connectedServicesBindings: CONNECTED_BINDINGS,
    connectedServiceSelectionsEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: '{"v":1}' },
    sessionDirectory: '/tmp/project',
    materializedRoot: '/materialized/run_1',
};

function createDeps(overrides: Partial<{
    requestMaterialization: Mock;
    release: Mock;
    readCredentials: Mock;
    resolveSessionSpawnDefaults: Mock;
    recoverRejectedStart: Mock;
    recoverRuntimeFailure: Mock;
    refreshRuntimeAuth: Mock;
}> = {}) {
    const requestMaterialization = overrides.requestMaterialization ?? vi.fn(async () => ({
        ok: true as const,
        result: {
            activationId: ACTIVATION_ID,
            env: { CODEX_HOME: MATERIALIZED_ENV_VALUE },
            connectedServicesBindings: CONNECTED_BINDINGS,
            registration: REGISTRATION,
        },
    }));
    const release = overrides.release ?? vi.fn(async () => ({ ok: true as const, released: true }));
    const readCredentials = overrides.readCredentials ?? vi.fn(async () => CREDENTIALS);
    const resolveSessionSpawnDefaults = overrides.resolveSessionSpawnDefaults ?? vi.fn(async () => null);
    return { requestMaterialization, release, readCredentials, resolveSessionSpawnDefaults,
        ...(overrides.recoverRuntimeFailure ? { recoverRuntimeFailure: overrides.recoverRuntimeFailure } : {}),
        ...(overrides.refreshRuntimeAuth ? { refreshRuntimeAuth: overrides.refreshRuntimeAuth } : {}),
        ...(overrides.recoverRejectedStart ? { recoverRejectedStart: overrides.recoverRejectedStart } : {}), runnerPid: 777 };
}

describe('resolveExecutionRunConnectedServicesEnv', () => {
    it.each([
        { actionId: 'subagents.delegate.start', selection: 'profile', modelId: 'named-model' },
        { actionId: 'subagents.delegate.start', selection: 'profile' },
        { actionId: 'subagents.delegate.start', selection: 'service' },
        { actionId: 'subagents.delegate.start', selection: 'profile', override: true },
        { actionId: 'subagents.plan.start', selection: 'profile', modelId: 'named-model' },
    ] as const)('keeps Run model selection with the account choice (%j)', async row => {
        const target = { kind: 'builtInAgent', agentId: 'codex' } as const;
        const key = 'agent:happier.agent.codex/codex';
        const namedModel = 'modelId' in row ? row.modelId : undefined;
        const override = 'override' in row;
        const reasoningEffort = { optionId: 'reasoning_effort', value: 'high' };
        const parent = { status: 'applied' as const, backendTarget: target, modelId: 'lead-model',
            connectedServices: null, reasoningEffort };
        const namedAccount = (profileId: string) => 'cs:' + OPENAI_CODEX_ACCOUNT_SERVICE_ID + ':profile:' + profileId;
        const deps = createDeps({ resolveSessionSpawnDefaults: vi.fn(async () => ({ connectedServices: CONNECTED_BINDINGS })) });
        const launches: unknown[] = [];
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            spawnConnectedServicesList: async () => { throw new Error('Named services and accounts need no account list'); },
            executionRunStart: async (_sessionId, raw) => {
                const input = ExecutionRunStartRequestSchema.parse(raw);
                const selection = resolveExecutionRunChildSelection({ ...input, backendTarget: input.backendTarget ?? target,
                    lifecycle: 'attached', parent });
                const account = await resolveExecutionRunConnectedServicesSelection({
                    launchAuthority: 'installed_account', backendId: 'codex', backendSourceKind: 'built_in',
                    agentCatalogEntry: findCatalogEntry('codex'), connectedServices: selection.connectedServices,
                    connectedServicesDefaultServiceIds: input.connectedServicesDefaultServiceIds, deps,
                });
                launches.push({ modelId: selection.modelId, reasoningEffort: selection.reasoningEffort,
                    binding: account?.bindings.bindingsByServiceId[OPENAI_CODEX_ACCOUNT_SERVICE_ID] });
                return { runId: 'run_' + launches.length, callId: 'call_' + launches.length, sidechainId: 'call_' + launches.length };
            },
        });
        const result = await executor.execute(row.actionId, {
            sessionId: 's1', instructions: 'Investigate the change.', backendTargetKeys: override ? ['agent:codex', key] : [key],
            connectedServices: row.selection === 'service' ? 'openai-codex' : namedAccount('work'),
            ...(namedModel ? { modelId: namedModel } : {}),
            ...(override ? { connectedServicesByBackendTargetKey: { [key]: namedAccount('override') } } : {}),
        }, { surface: 'ui' });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { results: override
            ? [{ ok: true }, { ok: true }] : [{ ok: true }] } });
        const chosen = { modelId: namedModel ?? 'lead-model', reasoningEffort: namedModel ? undefined : reasoningEffort };
        const expectedBinding = row.selection === 'service' ? CONNECTED_BINDINGS.bindingsByServiceId[OPENAI_CODEX_ACCOUNT_SERVICE_ID]
            : { source: 'connected', selection: 'profile', profileId: 'work' };
        expect(launches).toHaveLength(override ? 2 : 1);
        expect(launches).toEqual(expect.arrayContaining([
            { ...chosen, binding: expectedBinding },
            ...(override ? [{ ...chosen, binding: { source: 'connected', selection: 'profile', profileId: 'override' } }] : []),
        ]));
    });

    it('refuses a named default for a Run with no requester credential instead of opening the installed Account', async () => {
        const deps = createDeps({
            resolveSessionSpawnDefaults: vi.fn(async () => ({ connectedServices: CONNECTED_BINDINGS })),
        });
        const launch = { launchAuthority: 'requester' } as const;
        await expect(resolveExecutionRunConnectedServicesSelection({
            ...launch, backendId: 'codex', backendSourceKind: 'built_in', agentCatalogEntry: findCatalogEntry('codex'),
            connectedServicesDefaultServiceIds: [OPENAI_CODEX_ACCOUNT_SERVICE_ID], deps,
        })).rejects.toBeInstanceOf(ExecutionRunConnectedServicesError);
        expect(deps.readCredentials).not.toHaveBeenCalled();
    });

    it.each([
        ['action', false], ['tool', false], ['cli', false],
        ['action', true], ['tool', true], ['cli', true],
    ] as const)('carries a named Account default from %s to the Run host (stored=%s)', async (surface, stored) => {
        const backendId = stored ? 'pi' : 'codex';
        const guest = { token: 'requester-account', encryption: null };
        const cliCredentials = { token: 'hap_v1_test', encryption: null };
        const defaultBinding = { source: 'connected', selection: 'group', groupId: 'requester-pool' } as const;
        const resolveSessionSpawnDefaults = vi.fn(async ({ credentials }: { credentials: typeof guest }) => {
            if (credentials === guest && !stored) return null;
            return { connectedServices: { v: 2, bindingsByServiceId: {
                [ANTHROPIC_ACCOUNT_SERVICE_ID]: defaultBinding,
                [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: CONNECTED_BINDINGS.bindingsByServiceId[OPENAI_CODEX_ACCOUNT_SERVICE_ID],
            } } };
        });
        const deps = createDeps({ resolveSessionSpawnDefaults });
        const operationContext = createInvocationSavedSecretOperationContextV1({
            credentials: guest, snapshot: null, settingsWithheld: true, serverHttpBaseUrl: 'https://requester.example.test',
            isCurrent: async () => true,
        });
        // The Agent launch boundary can use the computer's native sign-in when no environment is selected.
        const startNative = vi.fn();
        const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async (_sessionId, raw) => {
            const input = ExecutionRunStartRequestSchema.parse(raw);
            const host = { launchAuthority: 'requester', runId: 'run_1', backendId,
                backendSourceKind: 'built_in', agentCatalogEntry: findCatalogEntry(backendId), deps } as const;
            const resolvedSelection = await resolveExecutionRunConnectedServicesSelection({
                ...host, operationContext, connectedServices: input.connectedServices,
                connectedServicesDefaultServiceIds: input.connectedServicesDefaultServiceIds,
            });
            const opened = await resolveExecutionRunConnectedServicesEnv({ ...host, resolvedSelection, cwd: '/tmp/project' });
            if (!opened) startNative();
            await opened?.cleanup();
            return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
        });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), executionRunStart });
        const input = {
            sessionId: 's1', intent: 'delegate', backendTarget: { kind: 'backend', backendId, sourceKind: 'built_in' },
            instructions: 'Investigate.', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            connectedServices: stored ? ['openai-codex:profile:explicit-pin', 'claude-subscription'] : 'openai-codex',
        };
        let result: unknown;
        if (surface === 'action') {
            result = await executor.execute('execution.run.start', input, { surface: 'ui' });
        } else if (surface === 'tool') {
            const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
                'execution.run.start': { toolExposureModes: { mcp: 'direct' } },
            } });
            const { executeActionByToolName } = createActionToolExecutorBridge({ executor, surface: 'mcp', actionsSettings });
            result = await dispatchBuiltInHappierTool({
                toolName: 'execution_run_start', args: input, sessionId: 's1', surface: 'mcp', actionsSettings,
                deps: { changeTitle: async () => ({ success: true }), executeActionByToolName },
            });
        } else {
            await seedTestServerProfile({ id: 'cloud', homeId: 'srv_run_account_fixture', serverUrl: 'https://requester.example.test' });
            const path = ['session', 'run', 'start'];
            const command = await resolveAdmittedActionCliCommand(path);
            if (!command) throw new Error('Missing Run start command');
            const output = captureConsoleJsonOutput();
            try {
                await runCompiledActionCliCommand({
                    command, argv: [...path, '--input-json', JSON.stringify(input), '--json'],
                    deps: {
                        readCredentialsFn: async () => cliCredentials,
                        hasSessionMcpContextFn: () => false,
                        createExecutorFn: () => ({ execute: executor.execute,
                            resolveSessionTarget: async sessionId => ({ ok: true, sessionId }),
                        }),
                    },
                });
                result = output.json();
            } finally {
                output.restore();
                process.exitCode = undefined;
            }
        }
        expect(executionRunStart, JSON.stringify(result)).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ ok: stored });
        expect(startNative).not.toHaveBeenCalled();
        expect(deps.readCredentials).not.toHaveBeenCalled();
        expect(resolveSessionSpawnDefaults).toHaveBeenCalledWith(expect.objectContaining({ credentials: guest }));
        if (stored) {
            expect(deps.requestMaterialization).toHaveBeenCalledWith(expect.objectContaining({
                connectedServices: { v: 2, bindingsByServiceId: {
                    [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: { source: 'connected', selection: 'profile', profileId: 'explicit-pin' },
                    [ANTHROPIC_ACCOUNT_SERVICE_ID]: defaultBinding,
                } },
            }), expect.anything());
        } else {
            await expect(executionRunStart.mock.results[0]?.value)
                .rejects.toBeInstanceOf(ExecutionRunConnectedServicesError);
            expect(deps.requestMaterialization).not.toHaveBeenCalled();
        }
    });

    it('releases a successful late response when its Run was cancelled before admission', async () => {
        const controller = new AbortController();
        const deps = createDeps();
        const request = deps.requestMaterialization.getMockImplementation()!;
        deps.requestMaterialization.mockImplementation(async (...args) => {
            const response = await request(...args);
            controller.abort();
            return response;
        });
        await expect(resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account', runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in', cwd: '/tmp/project', connectedServices: CONNECTED_BINDINGS,
            signal: controller.signal, deps,
        })).rejects.toMatchObject({ name: 'AbortError' });
        expect(deps.release).toHaveBeenCalledWith({ runId: 'run_1', runnerPid: 777, activationId: ACTIVATION_ID });
        expect(loggerInfoMock).not.toHaveBeenCalledWith('[EXECUTION RUN] connected services: materialized', expect.anything());
    });

    it('recovers the exact Run activation then rematerializes retained native state without prior release', async () => {
        const recoverRuntimeFailure = vi.fn(async () => ({ status: 'continue' as const, input: 'Continue where you left off', rematerialize: true }));
        const deps = createDeps({ recoverRuntimeFailure });
        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS, cwd: '/tmp/project', deps,
        });
        const signal = new AbortController().signal;
        const diagnostic = { code: 'provider_capacity', severity: 'error' as const };
        const decision = await resolved?.recoverRuntimeFailure({ diagnostic, providerSessionId: 'native-original', interruptedOriginId: 'run-turn-1', signal });
        expect(decision).toEqual({ status: 'continue', input: 'Continue where you left off', rematerialize: true });
        expect(recoverRuntimeFailure).toHaveBeenCalledWith({
            runId: 'run_1', runnerPid: 777, activationId: ACTIVATION_ID,
            nativeResumeId: 'native-original', interruptedOriginId: 'run-turn-1', diagnostic, registration: REGISTRATION,
        }, { signal });
        await resolved?.rematerializeForRecovery('native-original');
        expect(deps.requestMaterialization).toHaveBeenLastCalledWith(expect.objectContaining({
            runId: 'run_1', recovery: { activationId: ACTIVATION_ID, nativeResumeId: 'native-original' },
        }), expect.anything());
        expect(deps.release).not.toHaveBeenCalled();
    });
    it.each([false, true])('materializes an attached parent pool without Account-default reads (explicit model=%s)', async explicitModel => {
        const parentPool = { v: 2 as const, bindingsByServiceId: {
            [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: { source: 'connected' as const, selection: 'group' as const,
                groupId: 'pool-X', profileId: 'parent-member' },
        } };
        const selected = resolveExecutionRunChildSelection({
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, lifecycle: 'attached',
            ...(explicitModel ? { modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex',
                providerConnectionId: null, modelId: 'child-model' } } : {}),
            parent: { status: 'applied', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                modelId: 'parent-model', connectedServices: parentPool },
        });
        const deps = createDeps({ resolveSessionSpawnDefaults: vi.fn(async () => ({
            connectedServices: { v: 2, bindingsByServiceId: { [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: {
                source: 'connected', selection: 'group', groupId: 'pool-Y',
            } } }, connectedServicesUpdatedAt: 1,
        })) });
        await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in', cwd: '/tmp/project',
            connectedServices: selected.connectedServices, modelId: selected.modelId, deps,
        });
        expect(deps.requestMaterialization).toHaveBeenCalledWith(expect.objectContaining({
            modelId: explicitModel ? 'child-model' : 'parent-model', connectedServices: { v: 2, bindingsByServiceId: {
                [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: { source: 'connected', selection: 'group', groupId: 'pool-X' },
            } },
        }), expect.anything());
        expect(deps.requestMaterialization).toHaveBeenCalledTimes(1);
        expect(deps.resolveSessionSpawnDefaults).not.toHaveBeenCalled();
        expect(deps.readCredentials).not.toHaveBeenCalled();
    });
    it.each(['attached', 'retained'] as const)('preserves an existing Team-brokered binding through %s open and native resume', async (lifecycle) => {
        const teamBindings = { v: 2 as const, bindingsByServiceId: {
            [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: { source: 'team_resource' as const,
                resourceId: 'retained-team-resource', deliveryMode: 'brokered' as const },
        } };
        const selected = resolveExecutionRunChildSelection({
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, lifecycle,
            modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex',
                providerConnectionId: null, modelId: 'team-model' },
            connectedServices: teamBindings,
            parent: { status: 'applied', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                modelId: 'new-parent-model', connectedServices: CONNECTED_BINDINGS },
        });
        expect(selected.connectedServices).toEqual(teamBindings);
        const deps = createDeps();
        // Substitute only daemon-control transport. Parse what the runner sends with the
        // daemon's actual ingress schema; activationId is added by that transport.
        deps.requestMaterialization.mockImplementation(async request => {
            const admitted = ConnectedServiceRunMaterializeRequestSchema.parse({ ...request, activationId: ACTIVATION_ID });
            expect(admitted.connectedServices).toEqual(teamBindings);
            return { ok: true as const, result: { activationId: ACTIVATION_ID,
                env: { CODEX_HOME: MATERIALIZED_ENV_VALUE }, connectedServicesBindings: admitted.connectedServices,
                registration: { ...REGISTRATION, connectedServicesBindings: admitted.connectedServices },
            } };
        });
        const opened = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in', cwd: '/tmp/project',
            connectedServices: selected.connectedServices, modelId: selected.modelId, deps,
        });
        expect(opened).toMatchObject({ connectedServicesBindings: teamBindings,
            env: { CODEX_HOME: MATERIALIZED_ENV_VALUE } });
        if (!opened) throw new Error('Expected Team-brokered open');
        const resumed = await opened.rematerializeForRecovery('retained-native-session');
        expect(resumed.connectedServicesBindings).toEqual(teamBindings);
        expect(deps.requestMaterialization).toHaveBeenLastCalledWith(expect.objectContaining({
            modelId: 'team-model', connectedServices: teamBindings,
            recovery: { activationId: ACTIVATION_ID, nativeResumeId: 'retained-native-session' },
        }), expect.anything());
        expect(deps.resolveSessionSpawnDefaults).not.toHaveBeenCalled();
        expect(deps.readCredentials).not.toHaveBeenCalled();
        await resumed.cleanup();
    });

    it.each([false, true])('preserves the admitted Workflow review choice through materialization (native=%s)', async (native) => {
        const selection = native ? null : {
            v: 2 as const, bindingsByServiceId: { [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: {
                source: 'connected' as const, selection: 'group' as const, groupId: 'pool-X',
            } },
        };
        // Only daemon-control and credential storage boundaries are substituted. The action,
        // receiver schema, selection/default owner and environment composer remain real.
        const deps = { ...createDeps(), resolveSessionSpawnDefaults: resolveSessionSpawnConnectedServicesDefaultsPayload };
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            // The Session's place crosses the Machine transport; Review admission stays real.
            sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, createdAt: 1, updatedAt: 1,
                active: true, activeAt: 1, encryption: null, path: '/tmp/project', machineId: 'machine_1' } }),
            reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
            executionRunStart: async (_sessionId, raw) => {
                const input = ExecutionRunStartRequestSchema.parse(raw);
                await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
                    runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in', cwd: '/tmp/project',
                    connectedServices: input.connectedServices,
                    connectedServicesDefaultServiceIds: input.connectedServicesDefaultServiceIds,
                    deps,
                });
                return { runId: 'run_1', callId: 'call_1', sidechainId: 'call_1' };
            },
        });
        const input = projectActionWorkflowSelectionInputV1('review.start', {
            sessionId: 's1', reviewers: [{ kind: 'engine', engineId: 'codex' }], instructions: 'Review.',
            scope: 'repository', reviewRound: { reviewId: 'workflow-review', roundOrdinal: 1 },
        }, { connectedServices: selection });
        const started = await executor.execute('review.start', input, { surface: 'ui' });
        expect(started, JSON.stringify(started)).toMatchObject({
            ok: true, result: { results: [{ ok: true }] },
        });
        if (native) expect(deps.requestMaterialization).not.toHaveBeenCalled();
        else expect(deps.requestMaterialization).toHaveBeenCalledWith(expect.objectContaining({ connectedServices: selection }), expect.anything());
        expect(deps.readCredentials).not.toHaveBeenCalled();
    });

    it('cannot replace the host-bound Run activation with caller-supplied scope during auth refresh', async () => {
        const refreshRuntimeAuth = vi.fn(async (raw: unknown) => {
            const request = ConnectedServiceRunRuntimeAuthRefreshRequestSchema.parse(raw);
            return request.runId === 'run_1' && request.runnerPid === 777 && request.activationId === ACTIVATION_ID
                ? { status: 'refreshed' as const, result: { accessToken: 'access-only' } }
                : { status: 'unavailable' as const, reason: 'wrong_activation' };
        });
        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS, cwd: '/tmp/project',
            deps: { ...createDeps(), refreshRuntimeAuth },
        });
        const callerRequest = { runId: 'parent-session', runnerPid: 1,
            activationId: '22222222-2222-4222-8222-222222222222',
            serviceId: OPENAI_CODEX_ACCOUNT_SERVICE_ID, refreshAttemptId: 'attempt',
            selection: { kind: 'profile', serviceId: OPENAI_CODEX_ACCOUNT_SERVICE_ID, profileId: 'profile_1' },
            expectedCredentialRevision: 'csr_abcdefghijklmnopqrstuv' };
        await expect(resolved?.refreshRuntimeAuth(callerRequest, { timeoutMs: 120_000 }))
            .resolves.toEqual({ status: 'refreshed', result: { accessToken: 'access-only' } });
    });
    it('binds rejected-start recovery to its exact Run activation and requested model', async () => {
        const classification = {
            serviceId: OPENAI_CODEX_ACCOUNT_SERVICE_ID, profileId: 'profile_1', groupId: 'pool', groupGeneration: 1,
            kind: 'plan' as const, source: 'structured_provider_error' as const,
            limitCategory: 'plan_invalid' as const, quotaScope: 'model' as const, providerLimitId: 'gpt-6.1-sol',
            resetsAtMs: null, planType: null, rateLimits: null,
        };
        const recoverRejectedStart = vi.fn(async (_request: ConnectedServiceRunRejectedStartRequest): Promise<ConnectedServiceRunRejectedStartResult> => ({ ok: true, retry: true }));
        const deps = createDeps({ recoverRejectedStart });
        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS, cwd: '/tmp/project', modelId: 'gpt-6.1-sol', deps,
        });
        expect(deps.requestMaterialization).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'gpt-6.1-sol' }), expect.anything());
        await expect(resolved?.recoverRejectedStart(classification)).resolves.toBe(true);
        expect(recoverRejectedStart).toHaveBeenCalledWith({
            runId: 'run_1', runnerPid: 777, activationId: ACTIVATION_ID, modelId: 'gpt-6.1-sol', classification,
        });
        recoverRejectedStart.mockResolvedValueOnce({ ok: false, errorCode: 'connected_service_run_model_unavailable' });
        await expect(resolved?.recoverRejectedStart(classification)).rejects.toMatchObject({
            executionRunErrorCode: 'connected_service_run_model_unavailable', message: expect.stringContaining('gpt-6.1-sol'),
        });
    });
    beforeEach(() => {
        loggerInfoMock.mockClear();
        loggerWarnMock.mockClear();
        loggerDebugMock.mockClear();
    });

    it('resolves a session default before materialization so Provider authorization can suppress competing native auth', async () => {
        const deps = createDeps({
            resolveSessionSpawnDefaults: vi.fn(async () => ({
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: {
                        [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'default_profile',
                        },
                    },
                },
                connectedServicesUpdatedAt: 123,
            })),
        });

        await expect(resolveExecutionRunConnectedServicesSelection({ launchAuthority: 'installed_account',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            deps,
        })).resolves.toEqual({
            bindings: {
                v: 1,
                bindingsByServiceId: {
                    [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'default_profile',
                    },
                },
            },
            source: 'session_default',
            hadCredentials: true,
        });
        expect(deps.requestMaterialization).not.toHaveBeenCalled();
    });

    it('retains the unsupported Team service and selected backend as a non-retryable Run refusal', async () => {
        const deps = createDeps();
        const serviceId = 'happier.agent.muse/muse-account';
        const localError = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: { v: 2, bindingsByServiceId: {
                [serviceId]: { source: 'team_resource', resourceId: 'private-resource', deliveryMode: 'brokered' },
            } },
            cwd: '/tmp/project',
            deps,
        }).then(() => null, (error: unknown) => error);

        expect(localError).toBeInstanceOf(ExecutionRunConnectedServicesError);
        expect(localError).toHaveProperty('message', expect.stringContaining(serviceId));
        expect(localError).toHaveProperty('message', expect.stringContaining('codex'));

        const result = projectExecutionRunError(toVoiceAgentStartError(localError, 'codex', 'Voice startup failed'));

        expect(result).toMatchObject({
            code: 'connected_service_binding_unsupported',
            runtimeIssueV1: { failureCause: {
                code: 'connected_service_binding_unsupported', retryable: false,
            } },
        });
        // A Run read is scoped to its requester, so it says which service to remove.
        expect(result.runtimeIssueV1?.failureCause).toHaveProperty('providerErrorMessage', expect.stringContaining(serviceId));
        expect(JSON.stringify(result)).not.toContain('private-resource');
        expect(deps.requestMaterialization).not.toHaveBeenCalled();
        expect(loggerWarnMock).toHaveBeenCalledExactlyOnceWith('[EXECUTION RUN] Connected Services selection refused', {
            code: 'connected_service_binding_unsupported', stage: 'connected_services_selection', runId: 'run_1',
        });
    });

    it('materializes an explicit connected selection through the daemon bridge', async () => {
        const deps = createDeps();

        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps,
        });

        expect(resolved?.env).toEqual({ CODEX_HOME: MATERIALIZED_ENV_VALUE });
        expect(resolved?.registration).toEqual(REGISTRATION);
        expect(deps.requestMaterialization).toHaveBeenCalledWith({
            runId: 'run_1',
            runnerPid: 777,
            agentId: 'codex',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
        }, expect.anything());
        // QA2-F02: explicit selections never consult the session defaulting owner.
        expect(deps.resolveSessionSpawnDefaults).not.toHaveBeenCalled();
    });

    it('keeps the materialized credential out of what this Run writes, in the Run\'s own scope only', async () => {
        // The daemon returns the credential collector's secret set; `native` and ids are not in it.
        const deps = createDeps({ requestMaterialization: vi.fn(async () => ({ ok: true as const, result: {
            activationId: ACTIVATION_ID, env: { CODEX_HOME: MATERIALIZED_ENV_VALUE, OPENAI_API_KEY: 'codex-access-secret' },
            secretValues: ['codex-access-secret'], connectedServicesBindings: CONNECTED_BINDINGS, registration: REGISTRATION,
        } })) });
        const runSecrets = new Map<string, number>();
        const resolved = await runInExecutionRunTranscriptSecretScope(runSecrets, () => resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS, cwd: '/tmp/project', deps,
        }));
        const echo = 'native token codex-access-secret';
        expect(runInExecutionRunTranscriptSecretScope(runSecrets, () => redactTranscriptSecrets(echo)))
            .toBe(`native token ${TRANSCRIPT_SECRET_REDACTED}`);
        expect(runInExecutionRunTranscriptSecretScope(new Map(), () => redactTranscriptSecrets(echo))).toBe(echo);
        expect(redactTranscriptSecrets(echo)).toBe(echo);
        await resolved?.cleanup();
    });

    it('logs the selected pool member through the selection parser without logging credential environment values', async () => {
        const deps = createDeps({
            requestMaterialization: vi.fn(async () => ({
                ok: true as const,
                result: {
                    activationId: ACTIVATION_ID,
                    env: {
                        CODEX_HOME: MATERIALIZED_ENV_VALUE,
                        ACCESS_TOKEN: 'secret-never-log',
                        HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
                            kind: 'group',
                            serviceId: OPENAI_CODEX_ACCOUNT_SERVICE_ID,
                            groupId: 'happier',
                            activeProfileId: 'account-work',
                            fallbackProfileId: 'account-work',
                            generation: 3,
                            policy: { privateValue: 'private-never-log' },
                        }]),
                    },
                    connectedServicesBindings: CONNECTED_BINDINGS,
                    registration: REGISTRATION,
                },
            })),
        });
        await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS, cwd: '/tmp/project', deps,
        });
        const context = loggerInfoMock.mock.calls.find(([message]) => message === '[EXECUTION RUN] connected services: materialized')?.[1];
        expect(context).toMatchObject({ selectedMembers: [{
            serviceId: OPENAI_CODEX_ACCOUNT_SERVICE_ID,
            groupId: 'happier', profileId: 'account-work', label: 'account-work',
        }] });
        expect(JSON.stringify(context)).not.toContain('secret-never-log');
        expect(JSON.stringify(context)).not.toContain('private-never-log');
        expect(JSON.stringify(context)).not.toContain(MATERIALIZED_ENV_VALUE);
    });

    it('QA2-F02: defaults through the SESSION spawn-defaulting owner (credentials-bootstrapped), never a runner settings snapshot', async () => {
        const deps = createDeps({
            resolveSessionSpawnDefaults: vi.fn(async () => ({
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: {
                        [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: {
                            source: 'connected',
                            selection: 'profile',
                            profileId: 'default_profile',
                        },
                    },
                },
                connectedServicesUpdatedAt: 123,
            })),
        });

        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            cwd: '/tmp/project',
            deps,
        });

        expect(resolved?.env.CODEX_HOME).toBe(MATERIALIZED_ENV_VALUE);
        expect(deps.readCredentials).toHaveBeenCalledTimes(1);
        expect(deps.resolveSessionSpawnDefaults).toHaveBeenCalledWith({
            agentId: 'codex',
            catalogEntry: findCatalogEntry('codex'),
            credentials: CREDENTIALS,
        });
        const requested = deps.requestMaterialization.mock.calls[0]?.[0] as {
            connectedServices: { bindingsByServiceId: Record<string, unknown> };
        };
        expect(requested.connectedServices.bindingsByServiceId[OPENAI_CODEX_ACCOUNT_SERVICE_ID]).toEqual({
            source: 'connected',
            selection: 'profile',
            profileId: 'default_profile',
        });
    });

    it('RO-F5: resolves a bare per-service default and merges it UNDER an explicit pin for another service', async () => {
        const deps = createDeps({
            resolveSessionSpawnDefaults: vi.fn(async () => ({
                connectedServices: {
                    v: 1,
                    bindingsByServiceId: {
                        [ANTHROPIC_ACCOUNT_SERVICE_ID]: {
                            source: 'connected',
                            selection: 'group',
                            groupId: 'team',
                        },
                    },
                },
                connectedServicesUpdatedAt: 1,
            })),
        });

        await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'pi', agentCatalogEntry: findCatalogEntry('pi'),
            backendSourceKind: 'built_in',
            connectedServices: {
                v: 2,
                bindingsByServiceId: {
                    [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: {
                        source: 'connected',
                        selection: 'profile',
                        profileId: 'explicit_pin',
                    },
                },
            },
            connectedServicesDefaultServiceIds: [ANTHROPIC_ACCOUNT_SERVICE_ID],
            cwd: '/tmp/project',
            deps,
        });

        const requested = deps.requestMaterialization.mock.calls[0]?.[0] as {
            connectedServices: { bindingsByServiceId: Record<string, unknown> };
        };
        // Explicit pin is preserved verbatim; the bare default is resolved and merged in alongside it.
        expect(requested.connectedServices.bindingsByServiceId[OPENAI_CODEX_ACCOUNT_SERVICE_ID]).toEqual({
            source: 'connected',
            selection: 'profile',
            profileId: 'explicit_pin',
        });
        expect(requested.connectedServices.bindingsByServiceId[ANTHROPIC_ACCOUNT_SERVICE_ID]).toEqual({
            source: 'connected',
            selection: 'group',
            groupId: 'team',
        });
    });

    it('accepts a current Team resource binding from the shared Session default owner', async () => {
        const teamBinding = {
            source: 'team_resource' as const,
            resourceId: 'resource-a',
            deliveryMode: 'brokered' as const,
        };
        const deps = createDeps({
            resolveSessionSpawnDefaults: vi.fn(async () => ({
                connectedServices: {
                    v: 2,
                    bindingsByServiceId: {
                        [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: teamBinding,
                    },
                },
                connectedServicesUpdatedAt: 1,
            })),
        });

        await expect(resolveExecutionRunConnectedServicesSelection({ launchAuthority: 'installed_account',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServicesDefaultServiceIds: [OPENAI_CODEX_ACCOUNT_SERVICE_ID],
            deps,
        })).resolves.toMatchObject({
            bindings: {
                bindingsByServiceId: {
                    [OPENAI_CODEX_ACCOUNT_SERVICE_ID]: teamBinding,
                },
            },
            source: 'session_default',
        });
    });

    it('RO-F5: a bare per-service default with no stored connected default fails closed', async () => {
        const deps = createDeps({
            // Session defaulting yields nothing for the requested service.
            resolveSessionSpawnDefaults: vi.fn(async () => null),
        });
        await expect(resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServicesDefaultServiceIds: [OPENAI_CODEX_ACCOUNT_SERVICE_ID],
            cwd: '/tmp/project',
            deps,
        })).rejects.toBeInstanceOf(ExecutionRunConnectedServicesError);
        expect(deps.requestMaterialization).not.toHaveBeenCalled();
    });

    it('returns null without a bridge call when no connected selection applies', async () => {
        const deps = createDeps();

        // No explicit selection, session owner resolves no defaults.
        expect(await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            cwd: '/tmp/project',
            deps,
        })).toBeNull();

        // Explicitly native selection.
        expect(await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_2',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: NATIVE_BINDINGS,
            cwd: '/tmp/project',
            deps,
        })).toBeNull();

        // Explicit opt-out (null) suppresses defaulting entirely.
        expect(await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_3',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: null,
            cwd: '/tmp/project',
            deps,
        })).toBeNull();

        // Non-built-in backends never default into connected services.
        expect(await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_4',
            backendId: 'my-configured-acp', agentCatalogEntry: findCatalogEntry('my-configured-acp'),
            backendSourceKind: 'configured',
            cwd: '/tmp/project',
            deps,
        })).toBeNull();

        expect(deps.requestMaterialization).not.toHaveBeenCalled();
    });

    it('proceeds native (null) without credentials and logs the decision', async () => {
        const deps = createDeps({ readCredentials: vi.fn(async () => null) });

        expect(await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            cwd: '/tmp/project',
            deps,
        })).toBeNull();

        expect(deps.resolveSessionSpawnDefaults).not.toHaveBeenCalled();
        expect(loggerInfoMock).toHaveBeenCalledWith(
            expect.stringContaining('proceeding native'),
            expect.objectContaining({ agentId: 'codex', reason: 'no_connected_selection' }),
        );
    });

    it('carries the pool reset time from daemon refusal to the Run issue', async () => {
        const resetAtMs = 1_794_056_400_000;
        const failure = new ConnectedServiceSpawnNoEligibleMemberError(
            [{ profileId: 'profile_1', reason: 'quota_exhausted', retryAtMs: resetAtMs }],
            OPENAI_CODEX_ACCOUNT_SERVICE_ID,
            resetAtMs,
        );
        const deps = createDeps({
            requestMaterialization: vi.fn(async () => ConnectedServiceRunMaterializationFailureResponseSchema.parse({
                ok: false,
                errorCode: failure.code,
                failureCause: failure.failureCause,
            })),
        });
        const error = await resolveExecutionRunConnectedServicesEnv({
            launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex',
            agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps,
        }).catch((failure: unknown) => failure);

        expect(projectExecutionRunError(error)).toMatchObject({
            code: 'usage_limit',
            runtimeIssueV1: {
                source: 'usage_limit',
                usageLimit: { resetAtMs },
            },
        });
    });

    it('fails closed when the daemon bridge rejects or is unreachable', async () => {
        const rejecting = createDeps({
            requestMaterialization: vi.fn(async () => ({
                ok: false as const,
                errorCode: 'connected_service_run_materialization_blocked',
                errorMessage: 'credential expired',
            })),
        });
        await expect(resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps: rejecting,
        })).rejects.toBeInstanceOf(ExecutionRunConnectedServicesError);

        const unreachable = createDeps({
            requestMaterialization: vi.fn(async () => ({ error: 'No daemon running, no state file found' })),
        });
        await expect(resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps: unreachable,
        })).rejects.toBeInstanceOf(ExecutionRunConnectedServicesError);
    });

    it('fails closed when an explicit connected selection targets a non-catalog backend', async () => {
        const deps = createDeps();
        await expect(resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'my-configured-acp', agentCatalogEntry: findCatalogEntry('my-configured-acp'),
            backendSourceKind: 'configured',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps,
        })).rejects.toBeInstanceOf(ExecutionRunConnectedServicesError);
        expect(deps.requestMaterialization).not.toHaveBeenCalled();
    });

    it('cleanup releases the run materialization exactly once', async () => {
        const deps = createDeps();
        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps,
        });

        await resolved?.cleanup();
        await resolved?.cleanup();
        expect(deps.release).toHaveBeenCalledTimes(1);
        expect(deps.release).toHaveBeenCalledWith({
            runId: 'run_1',
            runnerPid: 777,
            activationId: ACTIVATION_ID,
        });
    });

    it('shares concurrent cleanup and retries after a failed release', async () => {
        let unblockFirst!: () => void;
        const firstAttempt = new Promise<void>((resolve) => { unblockFirst = resolve; });
        const release = vi.fn()
            .mockImplementationOnce(async () => {
                await firstAttempt;
                throw new Error('daemon unavailable');
            })
            .mockResolvedValueOnce({ ok: true as const, released: true });
        const deps = createDeps({ release });
        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps,
        });

        const first = resolved!.cleanup();
        const concurrent = resolved!.cleanup();
        expect(release).toHaveBeenCalledTimes(1);
        unblockFirst();
        await expect(first).rejects.toThrow('daemon unavailable');
        await expect(concurrent).rejects.toThrow('daemon unavailable');

        await resolved!.cleanup();
        expect(release).toHaveBeenCalledTimes(2);
    });

    it('retains cleanup for retry when the daemon reports cleanup did not complete', async () => {
        const release = vi.fn()
            .mockResolvedValueOnce({ ok: false as const, errorCode: 'connected_service_run_cleanup_failed' })
            .mockResolvedValueOnce({ ok: true as const, released: true });
        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1',
            backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
            backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS,
            cwd: '/tmp/project',
            deps: createDeps({ release }),
        });

        await expect(resolved!.cleanup()).rejects.toMatchObject({
            executionRunErrorCode: 'connected_service_run_cleanup_failed',
        });
        await resolved!.cleanup();
        expect(release).toHaveBeenCalledTimes(2);
    });

    it('finishes cleanup when its exact activation was already released or superseded', async () => {
        const release = vi.fn(async () => ({ ok: true as const, released: false }));
        const resolved = await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
            runId: 'run_1', backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'), backendSourceKind: 'built_in',
            connectedServices: CONNECTED_BINDINGS, cwd: '/tmp/project', deps: createDeps({ release }),
        });
        await expect(resolved!.cleanup()).resolves.toBeUndefined();
        await expect(resolved!.cleanup()).resolves.toBeUndefined();
        expect(release).toHaveBeenCalledWith({ runId: 'run_1', runnerPid: 777, activationId: ACTIVATION_ID });
        expect(release).toHaveBeenCalledTimes(1);
    });

    describe('QA2-F03 decision logging (one line per run start; values never logged)', () => {
        it('logs the materialized decision with env-key NAMES only (no values, no bindings payloads)', async () => {
            const deps = createDeps();
            await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
                runId: 'run_1',
                backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
                backendSourceKind: 'built_in',
                connectedServices: CONNECTED_BINDINGS,
                cwd: '/tmp/project',
                deps,
            });

            expect(loggerInfoMock).toHaveBeenCalledTimes(1);
            const [message, payload] = loggerInfoMock.mock.calls[0] as [string, Record<string, unknown>];
            expect(message).toContain('materialized');
            expect(payload).toMatchObject({
                agentId: 'codex',
                runId: 'run_1',
                source: 'explicit',
                envKeys: ['CODEX_HOME'],
            });
            // Env VALUES must never reach any log payload.
            const serialized = JSON.stringify(loggerInfoMock.mock.calls) + JSON.stringify(loggerWarnMock.mock.calls);
            expect(serialized).not.toContain(MATERIALIZED_ENV_VALUE);
        });

        it('logs the native decision once when no selection resolves', async () => {
            const deps = createDeps();
            await resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
                runId: 'run_1',
                backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
                backendSourceKind: 'built_in',
                cwd: '/tmp/project',
                deps,
            });

            expect(loggerInfoMock).toHaveBeenCalledTimes(1);
            const [message, payload] = loggerInfoMock.mock.calls[0] as [string, Record<string, unknown>];
            expect(message).toContain('proceeding native');
            expect(payload).toMatchObject({ agentId: 'codex', runId: 'run_1' });
        });

        it('logs a fail-closed warn (no secrets) when materialization fails', async () => {
            const deps = createDeps({
                requestMaterialization: vi.fn(async () => ({
                    ok: false as const,
                    errorCode: 'connected_service_run_materialization_blocked',
                    errorMessage: 'credential expired',
                })),
            });
            await expect(resolveExecutionRunConnectedServicesEnv({ launchAuthority: 'installed_account',
                runId: 'run_1',
                backendId: 'codex', agentCatalogEntry: findCatalogEntry('codex'),
                backendSourceKind: 'built_in',
                connectedServices: CONNECTED_BINDINGS,
                cwd: '/tmp/project',
                deps,
            })).rejects.toBeInstanceOf(ExecutionRunConnectedServicesError);

            expect(loggerWarnMock).toHaveBeenCalledWith(
                expect.stringContaining('failing run start closed'),
                expect.objectContaining({ agentId: 'codex', runId: 'run_1' }),
            );
        });
    });
});
