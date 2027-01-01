import { delimiter } from 'node:path';
import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import type { StablePluginConnectedAccountsOwner } from '@/plugins/runtime/invocation/services/connectedAccounts';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { withCodeBuddyEngine, withDevinEngine, withGrokEngine } from '@/testkit/engines/acp';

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
