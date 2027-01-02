import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { dispatchCli } from '@/cli/dispatch';
import { SESSION_MCP_CONTEXT_FILE_ENV, supportsSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import { startHappyServer } from '@/mcp/startHappyServer';
import * as persistence from '@/persistence';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
    withAuggieEngine, withCodeBuddyEngine, withCodexAcpEngine, withCopilotEngine, withCursorEngine,
    withDevinEngine, withFxEngine, withGrokEngine, withKiloEngine, withOhMyPiEngine, withOpenCodeAcpEngine,
} from '@/testkit/engines/acp';
import { withClaudeEngine } from '@/testkit/engines/claude';
import { withCodexEngine } from '@/testkit/engines/codex';
import { createRunParentSession, startRun } from '@/testkit/engines/host';
import { withMuseEngine } from '@/testkit/engines/muse';
import { withOpenCodeEngine } from '@/testkit/engines/opencode';
import { withPiEngine } from '@/testkit/engines/pi';
import type { SimulatedEngine } from '@/testkit/engines/types';

import { withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';

const unexpectedAccountOperation = async () => { throw new Error('The fixture Home has no Connected Accounts'); };
const emptyConnectedAccounts: StablePluginConnectedAccountsOwner = {
    getBinding: async () => null,
    requestSelection: unexpectedAccountOperation,
    materialize: unexpectedAccountOperation,
    listAccounts: unexpectedAccountOperation,
    materializeListedAccount: unexpectedAccountOperation,
    watch: () => ({ dispose() {} }),
};

it.each([
    { agentId: 'codebuddy', withEngine: withCodeBuddyEngine, modes: ['default', 'auto', 'dontAsk'], launchMode: 'auto', nextMode: 'default', starter: 'agent' },
    { agentId: 'codebuddy', withEngine: withCodeBuddyEngine, modes: ['default', 'auto', 'dontAsk'], launchMode: 'auto', nextMode: 'auto', starter: 'person' },
    { agentId: 'devin', withEngine: withDevinEngine, modes: ['ask', 'smart', 'bypass'], launchMode: 'smart', nextMode: 'ask', starter: 'agent' },
    { agentId: 'grok', withEngine: withGrokEngine, modes: undefined, launchMode: undefined, nextMode: undefined, starter: 'agent' },
])('uses $nextMode on the follow-up to an attached $agentId Run started by the $starter', { timeout: 75_000 },
    async ({ agentId, withEngine, modes, launchMode, nextMode, starter }) => {
        await withEngine(async engine => {
            const executable = engine.writePreflightExecutable(agentId);
            const pluginId = `happier.agent.${agentId}`;
            // The wire fixture has an isolated environment. The Session fixture publishes
            // its runner handoff into the environment supplied to this Session.
            await runAddedHostedSession({ environment: process.env, workingDirectory: engine.cwd,
                end: code => { throw new Error(`Fixture Session exited with ${code}`); },
            }, () => withAdmittedSessionRun({
                parentRuntime: true, directOwner: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
                parentPermissionMode: 'safe-yolo',
                parentMetadata: { permissionMode: 'safe-yolo', permissionModeUpdatedAt: 1 },
                runtimePluginIds: [pluginId],
                runtimeConnectedAccounts: emptyConnectedAccounts,
                nativeToolEnvironment: { PATH: [engine.cwd, process.env.PATH].filter(Boolean).join(delimiter),
                    [`HAPPIER_${agentId.toUpperCase()}_PATH`]: executable },
                run: async fixture => {
                    const { session, bridge, credentials, requesterWorkAttributionV1: attribution } = fixture;
                    if (!bridge) throw new Error('Expected the attached Session Run owner');
                    const { sessionId } = session;
                    const actions = createExecutionRunRpcActionExecutor({
                        manager: bridge,
                        context: {
                            ...attribution, cwd: fixture.directory, sessionId, runtimeAccountId: attribution.accountId,
                            readRequesterWorkAttributionV1: async () => attribution,
                            serverUrl: fixture.serverHttpBaseUrl, readPromptCredentials: async () => credentials,
                            resolveAccountSettings: () => getActiveAccountSettingsSnapshot()?.rawSettings ?? null,
                        },
                        isExecutionRunsEnabled: () => true,
                        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
                    });
                    const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
                    const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: 'person-launch' } as const;
                    const started = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
                        sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: { pluginId, localId: agentId } },
                        ...(starter === 'agent' ? { instructions: 'agent-launch' } : { launchOrigin }),
                        permissionMode: 'workspace_write', retentionPolicy: 'resumable',
                        runClass: 'long_lived', ioMode: 'streaming', modelSelection: null, connectedServices: null,
                    }, starter === 'agent' ? {
                        surface: 'agent', authority: 'account_automation', actionCaller: caller,
                        callerPermissionMode: 'safe-yolo', defaultSessionId: sessionId, defaultSessionMachineId: attribution.machineId,
                        agentStartContext: { caller, baseline: { machineId: attribution.machineId, directory: fixture.directory },
                            ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' },
                    } : {
                        surface: 'rpc', authority: 'present_user', runtimeAccountId: attribution.accountId,
                        executionRunLaunchOrigin: launchOrigin,
                        rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId },
                    });
                    if (!started.ok) throw new Error(JSON.stringify(started));
                    const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
                    const enqueuePersonMessage = async (localId: string) => {
                        const response = await fetch(`${fixture.serverHttpBaseUrl}/v2/sessions/${sessionId}/execution-runs/${runId}/pending`, {
                            method: 'POST',
                            headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' },
                            body: JSON.stringify({ v: 1, localId, targetMachineId: attribution.machineId,
                                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId },
                                    meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } },
                            }),
                        });
                        expect(response.status, await response.text()).toBe(200);
                    };
                    try {
                        const { vendor } = engine;
                        const waitForPrompt = (index: number) => vi.waitFor(() => {
                            expect(vendor.prompts[index], JSON.stringify(bridge.getPublic(runId)?.error)).toBeDefined();
                            return vendor.prompts[index]!;
                        }, { timeout: 10_000 });
                        if (starter === 'person') await enqueuePersonMessage('person-launch');
                        const first = await waitForPrompt(0);
                        expect(first.text).toContain(`${starter}-launch`);
                        expect(first.mode).toBe(launchMode);
                        await vendor.say('Ready');
                        await vendor.finishTurn();
                        await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }));
                        await session.updateMetadata(metadata => ({ ...metadata, permissionMode: 'default', permissionModeUpdatedAt: Date.now() }));

                        const localId = 'person-follow-up';
                        await enqueuePersonMessage(localId);
                        const next = await waitForPrompt(1);
                        expect(next).toMatchObject({ text: expect.stringContaining(localId), conversation: first.conversation });
                        await vendor.say('Follow-up answered');
                        await vendor.finishTurn();
                        expect(next.mode).toBe(nextMode);
                        await vi.waitFor(async () => expect(await session.readDurableProviderInputAcceptanceV1(localId, runId)).toBe('accepted'));
                    } finally {
                        await bridge.stop(runId);
                    }
                },
            }));
        }, undefined, modes);
    });

type CrossSessionSendCase = Readonly<{ senderMode: 'default' | 'yolo'; runMode: 'default' | 'yolo' }>;

async function observeAgentRunSend(crossSession?: CrossSessionSendCase) {
    await withCodeBuddyEngine(async engine => {
        const executable = engine.writePreflightExecutable('codebuddy');
        const pluginId = 'happier.agent.codebuddy';
        await runAddedHostedSession({
            environment: process.env, workingDirectory: engine.cwd,
            end: code => { throw new Error(`Fixture Session exited with ${code}`); },
        }, () => withAdmittedSessionRun({
            parentRuntime: true, nativeParentTurn: true, directOwner: true, parentActive: true, resume: true,
            verifiedRunPendingSender: 'authenticatedAccount',
            advertiseStoredContentCompatibility: true,
            parentMetadata: { permissionMode: 'yolo', permissionModeUpdatedAt: 1 },
            ...(crossSession ? { sendingSession: { id: 'sending-session', permissionMode: crossSession.senderMode } } : {}),
            runtimePluginIds: [pluginId],
            runtimeConnectedAccounts: emptyConnectedAccounts,
            nativeToolEnvironment: { PATH: [engine.cwd, process.env.PATH].filter(Boolean).join(delimiter),
                HAPPIER_CODEBUDDY_PATH: executable },
            run: async fixture => {
                const { session, bridge, credentials, requesterWorkAttributionV1: attribution } = fixture;
                if (!bridge) throw new Error('Expected the attached Session Run owner');
                const { sessionId } = session;
                const actions = createExecutionRunRpcActionExecutor({
                    manager: bridge,
                    context: {
                        ...attribution, cwd: fixture.directory, sessionId, runtimeAccountId: attribution.accountId,
                        readRequesterWorkAttributionV1: async () => attribution,
                        serverUrl: fixture.serverHttpBaseUrl, readPromptCredentials: async () => credentials,
                        resolveAccountSettings: () => getActiveAccountSettingsSnapshot()?.rawSettings ?? null,
                    },
                    isExecutionRunsEnabled: () => true,
                    policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
                });
                const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: 'owner-launch' } as const;
                const started = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
                    sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: { pluginId, localId: 'codebuddy' } },
                    launchOrigin, permissionMode: crossSession?.runMode ?? 'yolo', retentionPolicy: 'resumable',
                    runClass: 'long_lived', ioMode: 'streaming', modelSelection: null, connectedServices: null,
                }, {
                    surface: 'rpc', authority: 'present_user', runtimeAccountId: attribution.accountId,
                    executionRunLaunchOrigin: launchOrigin,
                    rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId },
                });
                if (!started.ok) throw new Error(JSON.stringify(started));
                const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
                const { vendor } = engine;
                const readStoredCredentials = persistence.readStoredCredentials;
                expect(Boolean(await readStoredCredentials())).toBe(true);
                using signIn = vi.spyOn(persistence, 'readStoredCredentials');
                const dispatchRunSend = async (text: string) => {
                    const argv = ['session', 'run', 'send', sessionId, runId, text, '--json'];
                    const savedExitCode = process.exitCode;
                    const output = captureConsoleJsonOutput();
                    try {
                        await dispatchCli({ args: argv, rawArgv: argv, terminalRuntime: null });
                        return output.json();
                    } finally {
                        output.restore();
                        process.exitCode = savedExitCode;
                    }
                };
                const finishPrompt = async (text: string, index: number, mode: string) => {
                    const prompt = await vi.waitFor(() => {
                        expect(vendor.prompts[index], JSON.stringify(bridge.getPublic(runId)?.error)).toBeDefined();
                        return vendor.prompts[index]!;
                    }, { timeout: 10_000 });
                    expect(prompt).toMatchObject({
                        text: expect.stringContaining(text), mode, conversation: vendor.prompts[0]!.conversation,
                    });
                    await vendor.say('Done');
                    await vendor.finishTurn();
                    await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }));
                };

                const send = async (text: string, index: number, mode: string) => {
                    const result = await dispatchRunSend(text);
                    expect(result, JSON.stringify({ text, result })).toMatchObject({
                        ok: true, kind: 'session_run_send', data: { sent: true },
                    });
                    await finishPrompt(text, index, mode);
                };

                vi.stubEnv('HAPPIER_SESSION_ID', undefined);
                vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, undefined);
                try {
                    expect(fixture.parentMcpSession.getPermissionMode?.()).toBe('yolo');
                    await send('Open the helper', 0, crossSession?.runMode === 'default' ? 'default' : 'bypassPermissions');
                    if (!crossSession) expect(signIn).toHaveBeenCalled();
                    if (crossSession) {
                        await fixture.withSendingSession(async sender => {
                            const sourceSessionId = sender.mcpSession.sessionId;
                            expect(sourceSessionId).not.toBe(sessionId);
                            expect(sender.mcpSession.getPermissionMode?.()).toBe(crossSession.senderMode);
                            const localId = randomUUID();
                            const { accountId, serverId } = attribution;
                            await sender.submitNativePrompt('Continue in the sending Session.', localId, undefined, {
                                causalPermissionAuthority: {
                                    kind: 'admittedSessionInputV1', admittedPermissionCeiling: crossSession.senderMode,
                                },
                                actionRequestAttributionV1: {
                                    requestRef: localId, requester: { accountId, serverId },
                                    persona: { sessionId: sourceSessionId, serverId }, origin: null,
                                },
                                agentStartCaller: { kind: 'session', sessionId: sourceSessionId, starterDepth: 0, turnDepth: 0 },
                            });
                            expect(sender.mcpSession.getActiveTurnAdmissionWitness?.()).toMatchObject({
                                causalPermissionAuthority: { admittedPermissionCeiling: crossSession.senderMode },
                                actionRequestAttributionV1: {
                                    requester: { accountId, serverId }, persona: { sessionId: sourceSessionId, serverId },
                                },
                            });
                            const server = await startHappyServer(sender.mcpSession, {
                                localTransport: { agentUid: process.getuid!() },
                                credentials, pluginRuntimeRegistryLease: fixture.admittedRuntime.lease,
                                accountSettings: accountSettingsParse({}),
                            });
                            try {
                                const contextFile = join(fixture.directory, 'sending-session-mcp-context.json');
                                await writeFile(contextFile, JSON.stringify(server.localContext), { mode: 0o600 });
                                // A command in an Agent's shell reads its Session from its own process environment.
                                vi.stubEnv('HAPPIER_SESSION_ID', sourceSessionId);
                                vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);
                                signIn.mockClear();
                                await send('From the sending Session shell', 1, 'default');
                                const toolText = 'From the built-in message tool';
                                const tool = await callSessionMcpTool({
                                    source: 'happier', toolName: 'action_execute',
                                    args: { actionId: 'session.message.send', input: { sessionId, recipient: { kind: 'execution_run', runId }, message: toolText } },
                                });
                                expect(tool, JSON.stringify(tool)).toMatchObject({ ok: true });
                                await finishPrompt(toolText, 2, 'default');
                                expect(signIn).not.toHaveBeenCalled();
                            } finally {
                                await server.stop();
                                sender.completeCurrentTurn();
                            }
                        });
                        return;
                    }
                    await fixture.setLeadPermissionMode('default');
                    await vi.waitFor(() => expect(session.getMetadataSnapshot()?.permissionMode).toBe('default'));
                    await vi.waitFor(() => expect(fixture.parentMcpSession.getPermissionMode?.()).toBe('default'));
                    await fixture.submitAdmittedLeadPrompt('Continue in Default.');
                    expect(fixture.parentMcpSession.getActiveTurnAdmissionWitness?.()).toMatchObject({
                        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
                    });
                    await send('From my terminal after narrowing the parent', 1, 'bypassPermissions');

                    const server = await startHappyServer(fixture.parentMcpSession, {
                        localTransport: { agentUid: process.getuid!() },
                        credentials,
                        pluginRuntimeRegistryLease: fixture.admittedRuntime.lease,
                        accountSettings: accountSettingsParse({}),
                    });
                    try {
                        const contextFile = join(fixture.directory, 'run-send-session-context.json');
                        await writeFile(contextFile, JSON.stringify(server.localContext), { mode: 0o600 });
                        vi.stubEnv('HAPPIER_SESSION_ID', sessionId);
                        vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);
                        signIn.mockClear();
                        signIn.mockResolvedValue(null);
                        await send('From the Agent shell without a sign-in', 2, 'default');
                        expect(signIn).not.toHaveBeenCalled();
                        signIn.mockImplementation(readStoredCredentials);
                        await send('From the Agent shell with the owner signed in', 3, 'default');
                        expect(signIn).not.toHaveBeenCalled();
                    } finally {
                        await server.stop();
                    }
                } finally {
                    await bridge.stop(runId);
                }
            },
        }));
    }, undefined, ['default', 'bypassPermissions']);
}

it.skipIf(!supportsSessionMcpLocalTransport())('uses the live Session ceiling for run send from an Agent shell, even with a stored sign-in', { timeout: 75_000 }, async () => {
    await observeAgentRunSend();
});

it.skipIf(!supportsSessionMcpLocalTransport()).each([
    { senderMode: 'default', runMode: 'yolo' },
    { senderMode: 'yolo', runMode: 'default' },
] as const)('delivers Run input across Sessions with sender $senderMode and Run $runMode', { timeout: 75_000 }, async modes => {
    await observeAgentRunSend(modes);
});

type PolicyObservation = Readonly<{ mode?: string | null; launch?: unknown; readOnly?: boolean; approval?: unknown }>;
type Engine = Parameters<Parameters<typeof withAuggieEngine>[0]>[0];
type PermissionMode = 'default' | 'safe-yolo' | 'yolo';
type Observation = Readonly<{ initial: PolicyObservation; refusal?: string; followUp?: PolicyObservation }>;

async function observeFollowUp<T extends SimulatedEngine>(
    engine: T, scope: 'detached' | 'attached', launch: PermissionMode, next: PermissionMode,
    readPolicy: (engine: T) => PolicyObservation,
): Promise<Observation> {
    const parent = scope === 'attached' ? createRunParentSession(engine) : undefined;
    if (parent) await parent.session.updateMetadata(metadata => ({ ...metadata, permissionMode: launch }));
    const run = await startRun(engine, 'First prompt', {
        attached: parent, delegatedByParent: !!parent, permissionMode: launch, ioMode: 'streaming',
    });
    try {
        await vi.waitFor(() => expect(engine.vendor.prompts[0]?.text, JSON.stringify(run.readRun()?.error))
            .toContain('First prompt'), { timeout: 12_000 });
        const first = engine.vendor.prompts[0]!;
        const initial = readPolicy(engine);
        await engine.vendor.say('Ready');
        await engine.vendor.finishTurn();
        await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }));
        if (parent) await parent.session.updateMetadata(metadata => ({ ...metadata, permissionMode: next }));
        const sent = await run.sendAdmittedInput('Follow-up prompt', next);
        if (!sent.ok) {
            expect(engine.vendor.prompts).toHaveLength(1);
            return { initial, refusal: sent.errorCode };
        }
        await vi.waitFor(() => expect(engine.vendor.prompts[1]).toMatchObject({
            text: expect.stringContaining('Follow-up prompt'), conversation: first.conversation,
        }), { timeout: 12_000 });
        const followUp = readPolicy(engine);
        await engine.vendor.say('Answered');
        await engine.vendor.finishTurn();
        await vi.waitFor(() => expect(run.readRun()).toMatchObject({ status: 'running', turnInFlight: false }));
        return { initial, followUp };
    } finally {
        await run.dispose();
    }
}

const readAcpPolicy = (engine: Engine): PolicyObservation => ({
    mode: engine.vendor.prompts.at(-1)?.mode,
    launch: engine.readLaunchArguments(),
});

it.each(['attached', 'detached'] as const)('keeps read-only on the first input of the %s Auggie review under a Plan ceiling', { timeout: 45_000 }, scope =>
    withAuggieEngine(async engine => {
        const parent = scope === 'attached' ? createRunParentSession(engine) : undefined;
        if (parent) await parent.session.updateMetadata(metadata => ({ ...metadata, permissionMode: 'plan' }));
        const run = await startRun(engine, 'Inspect recent changes', {
            attached: parent, bounded: true, review: true, permissionMode: 'read_only',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'plan' },
        });
        try {
            await vi.waitFor(() => expect(engine.vendor.prompts[0], JSON.stringify(run.readRun()?.error))
                .toMatchObject({ text: expect.stringContaining('Inspect recent changes') }), { timeout: 10_000 });
            expect(engine.readLaunchArguments()[0]).toEqual(expect.arrayContaining(['--permission', 'save-file:deny']));
            await engine.vendor.say('Reviewed');
            await engine.vendor.finishTurn();
        } finally {
            await run.dispose();
        }
    }));

it.each([
    { launch: 'read_only', expected: 'dontAsk' },
    { launch: 'yolo', expected: 'plan' },
] as const)('uses $expected on the first input to a CodeBuddy $launch Run under a Plan ceiling', { timeout: 45_000 }, ({ launch, expected }) =>
    withCodeBuddyEngine(async engine => {
        const run = await startRun(engine, 'Inspect recent changes', {
            bounded: true, permissionMode: launch,
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'plan' },
        });
        try {
            await vi.waitFor(() => expect(engine.vendor.prompts[0], JSON.stringify(run.readRun()?.error))
                .toMatchObject({ text: expect.stringContaining('Inspect recent changes'), mode: expected }), { timeout: 10_000 });
            await engine.vendor.say('Reviewed');
            await engine.vendor.finishTurn();
        } finally {
            await run.dispose();
        }
    }, undefined, ['default', 'dontAsk', 'plan', 'bypassPermissions']));

it.each([
    { name: 'Auggie', withEngine: withAuggieEngine, launch: 'safe-yolo', args: ['--permission', 'save-file:allow'] },
    { name: 'Kilo', withEngine: withKiloEngine, launch: 'safe-yolo',
        readPolicy: (engine: Engine): PolicyObservation => ({ mode: engine.vendor.prompts.at(-1)?.mode,
            launch: JSON.parse(engine.readLaunchEnvironment().KILO_PERMISSION) }),
        policy: { launch: { edit: 'allow', bash: 'ask' } } },
    { name: 'OpenCode ACP', withEngine: withOpenCodeAcpEngine, launch: 'safe-yolo',
        readPolicy: (engine: Engine): PolicyObservation => ({ launch: JSON.parse(engine.readLaunchEnvironment().OPENCODE_CONFIG_CONTENT).permission }),
        policy: { launch: { edit: 'allow', bash: 'ask' } } },
    { name: 'Oh My Pi', withEngine: withOhMyPiEngine, launch: 'safe-yolo', args: ['--approval-mode', 'write'] },
    { name: 'Codex ACP', withEngine: withCodexAcpEngine, launch: 'safe-yolo',
        args: ['approval_policy="on-request"', 'sandbox_mode="workspace-write"'] },
    { name: 'Cursor', withEngine: withCursorEngine, launch: 'safe-yolo', args: ['--force', '--sandbox', 'enabled'] },
    { name: 'Copilot', withEngine: withCopilotEngine, launch: 'yolo', args: ['--yolo'] },
    { name: 'Grok', withEngine: withGrokEngine, launch: 'yolo', args: ['--permission-mode', 'bypassPermissions'] },
] as const)('uses the same Default fallback for both $name Runs', { timeout: 75_000 }, async ({ name, withEngine, launch, ...row }) => {
    const readPolicy = 'readPolicy' in row ? row.readPolicy : readAcpPolicy;
    const observations: Observation[] = [];
    for (const scope of ['detached', 'attached'] as const) {
        await withEngine(async engine => {
            observations.push(await observeFollowUp(engine, scope, launch, 'default', readPolicy));
        });
    }
    const [detached, attached] = observations;
    const expectedPolicy = 'policy' in row ? row.policy : { launch: [expect.arrayContaining([...row.args])] };
    expect(detached?.initial).toMatchObject(expectedPolicy);
    expect(attached?.initial).toMatchObject(expectedPolicy);
    expect(detached?.refusal, JSON.stringify({ name, detached, attached })).toBe('execution_run_permission_intent_unsupported');
    expect(attached, JSON.stringify({ name, detached, attached })).toEqual(detached);
});

it.each(['default', 'safe-yolo'] as const)('delivers an unchanged %s Cursor input to both Runs', { timeout: 75_000 }, async launch => {
    for (const scope of ['detached', 'attached'] as const) {
        await withCursorEngine(async engine => {
            const result = await observeFollowUp(engine, scope, launch, launch, readAcpPolicy);
            expect(result.initial.launch).toEqual(launch === 'safe-yolo'
                ? [expect.arrayContaining(['--force', '--sandbox', 'enabled'])] : [expect.not.arrayContaining(['--force'])]);
            expect(result.followUp).toEqual(result.initial);
        });
    }
});

const readWorkspacePolicy = (engine: SimulatedEngine): PolicyObservation => ({
    readOnly: engine.vendor.prompts.at(-1)?.readOnlyWorkspace,
});

async function expectTurnParity<T extends SimulatedEngine>(
    withEngine: (run: (engine: T) => Promise<void>) => Promise<void>,
    readPolicy: (engine: T) => PolicyObservation,
) {
    const observations: Observation[] = [];
    for (const scope of ['detached', 'attached'] as const) {
        await withEngine(async engine => {
            observations.push(await observeFollowUp(engine, scope, 'yolo', 'default', readPolicy));
        });
    }
    const [detached, attached] = observations;
    expect(attached, JSON.stringify({ detached, attached })).toEqual(detached);
    return detached;
}

it('uses the same input approval and sandbox policy for both Codex App Server Runs', { timeout: 75_000 }, async () => {
    const result = await expectTurnParity(withCodexEngine, engine => {
        const turn = engine.vendor.permissionRequests('turn/start').at(-1);
        return { approval: turn?.approvalPolicy, launch: turn?.permissions ?? turn?.sandboxPolicy };
    });
    expect(result).toMatchObject({
        initial: { approval: 'never', launch: { type: 'dangerFullAccess' } },
        followUp: { approval: 'untrusted', launch: { type: 'workspaceWrite' } },
    });
});

it('uses the same input approval mode for both Claude Runs', { timeout: 75_000 }, async () => {
    const result = await expectTurnParity(withClaudeEngine, engine => ({ mode: engine.vendor.readEffectivePermissionMode() }));
    expect(result).toMatchObject({ initial: { mode: 'bypassPermissions' }, followUp: { mode: 'default' } });
});

it('uses the same tool policy for both Pi Runs', { timeout: 75_000 }, async () => {
    const result = await expectTurnParity(
        run => withPiEngine(run, false, undefined, true),
        engine => ({ launch: engine.vendor.modelToolLists.at(-1) }),
    );
    expect(result?.initial.launch).toEqual(expect.arrayContaining(['read', 'edit', 'write']));
    expect(result?.followUp).toEqual(result?.initial);
});

it('uses the same launch permission boundary for both OpenCode server Runs', { timeout: 75_000 }, async () => {
    const result = await expectTurnParity(withOpenCodeEngine, readWorkspacePolicy);
    expect(result?.refusal).toBe('opencode_permission_intent_update_requires_provider_restart');
});

it('uses the same input approval profile for both Muse Runs', { timeout: 75_000 }, async () => {
    const result = await expectTurnParity(withMuseEngine, engine => ({ mode: engine.vendor.readPermissionProfile() }));
    expect(result).toMatchObject({ initial: { mode: ':unrestricted' }, followUp: { mode: ':ask-me' } });
});

it('keeps the existing FX launch profile for a Default input to the attached Run', { timeout: 75_000 }, async () => {
    await withFxEngine(async engine => {
        const detached = await observeFollowUp(engine, 'detached', 'yolo', 'default', readAcpPolicy);
        expect(detached).toMatchObject({ initial: { launch: [expect.arrayContaining(['--permission-mode', 'auto'])] },
            refusal: 'execution_run_permission_intent_unsupported' });
    });
    await withFxEngine(async engine => {
        const attached = await observeFollowUp(engine, 'attached', 'yolo', 'default', readAcpPolicy);
        expect(attached.initial.launch).toEqual([expect.arrayContaining(['--permission-mode', 'auto'])]);
        expect(attached.followUp).toEqual(attached.initial);
    });
});
