import { expect, it, onTestFinished, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () =>
    import('@/plugins/projection/registry/builtIn/locators.testkit'));
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

import { ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { EXECUTION_RUN_START_ACTION_ID_V1, SIDE_QUESTION_PROMOTE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { withSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { projectSessionAgentStartSelection } from '@/session/actions/agentStartSelectionRpc';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createEmptyActionAutomationPort } from '@/testkit/actionTransportDeps';
import { withAdmittedSessionRun, type AdmittedSessionRunFixture } from './testkit/admittedSessionRun.composed';

async function enqueuePersonMessage(fixture: AdmittedSessionRunFixture, runId: string, localId: string) {
    const response = await fetch(`${fixture.serverHttpBaseUrl}/v2/sessions/${fixture.session.sessionId}/execution-runs/${runId}/pending`, {
        method: 'POST', headers: { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, localId, targetMachineId: fixture.requesterWorkAttributionV1.machineId,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: localId },
                meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } } }),
    });
    expect(response.status, await response.text()).toBe(200);
}

function admittedRunActions(fixture: AdmittedSessionRunFixture) {
    const bridge = fixture.bridge;
    if (!bridge) throw new Error('Expected the attached Session Run owner');
    const context = {
        cwd: fixture.directory, sessionId: fixture.session.sessionId,
        ...fixture.requesterWorkAttributionV1,
        runtimeAccountId: fixture.requesterWorkAttributionV1.accountId,
        readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1,
        serverUrl: fixture.serverHttpBaseUrl,
        readPromptCredentials: async () => fixture.credentials,
        resolveAccountSettings: () => getActiveAccountSettingsSnapshot()?.rawSettings ?? null,
    };
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, context,
        isExecutionRunsEnabled: () => true,
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
    });
    return { actions, bridge, context };
}


it('offers the selected configured Agent’s default while the Session’s applied model is unavailable', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({
        directOwner: true,
        accountSettings: { providerDefaultModelSelectionsByAgentTargetKeyV1: {
            'agent:happier.agent.custom-acp/custom-acp:definition:previous-acp': { v: 1, updatedAt: 1, ref: {
                agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:previous-acp',
                providerConnectionId: null, modelId: 'saved-model',
            } },
        } },
        parentMetadata: { acpConfiguredBackendV1: { v: 1, backendId: 'current-acp', title: 'Current ACP', updatedAt: 2 } },
        runtimePluginIds: ['happier.agent.custom-acp'],
        acpCatalog(directory) {
            const script = writeAcpTestAgentScript({ dir: directory, fileName: 'handoff-acp.mjs', source: `
                import { appendFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
                let modelId = 'automatic';
                for await (const line of createInterface({ input: process.stdin })) {
                    const { id, method, params } = JSON.parse(line);
                    if (method === 'initialize') send({ id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: {} } });
                    else if (method === 'session/new') send({ id, result: { sessionId: 'handoff-thread', models: {
                        currentModelId: modelId, availableModels: [
                            { modelId: 'automatic', name: 'Automatic' }, { modelId: 'saved-model', name: 'Saved model' },
                            { modelId: 'explicit-model', name: 'Explicit model' },
                        ],
                    } } });
                    else if (method === 'session/set_model') {
                        modelId = params.modelId;
                        send({ id, result: {} });
                    }
                    else if (method === 'session/prompt') {
                        appendFileSync(${JSON.stringify(join(directory, 'handoff-models.jsonl'))}, JSON.stringify(modelId) + '\\n');
                        send({ method: 'session/update', params: { sessionId: params.sessionId, update: {
                            sessionUpdate: 'agent_message_chunk',
                            content: { type: 'text', text: JSON.stringify({ summary: 'The other Agent answered.', deliverables: [] }) },
                        } } });
                        send({ id, result: { stopReason: 'end_turn' } });
                    } else if (id != null) send({ id, result: {} });
                }
            ` });
            return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: ['current-acp', 'previous-acp'].map(id => ({
                id, name: id, title: id, launch: { kind: 'command', command: process.execPath, args: [script] }, env: {},
                capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
            })) });
        },
        run: async fixture => {
            const sessionId = fixture.session.sessionId;
            const { accountId } = fixture.requesterWorkAttributionV1;
            const { actions, bridge } = admittedRunActions(fixture);
            expect(fixture.session.getMetadataSnapshot()?.acpConfiguredBackendV1).toMatchObject({ backendId: 'current-acp' });
            const actionAutomationPort = createEmptyActionAutomationPort(accountId);
            onTestFinished(() => actionAutomationPort.dispose());
            const person = { surface: 'ui', authority: 'account_automation', actionCaller: { kind: 'host' },
                admittedSessionRunStarter: { sessionId, accountId }, actionAutomationPort,
                requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, defaultSessionId: sessionId } as const;
            const start = (backendId: string, childSelection?: 'agentDefault') => actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
                sessionId, intent: 'delegate', backendTarget: { kind: 'configuredAcpBackend', backendId },
                instructions: 'Hand off this task.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'request_response', ...(childSelection ? { childSelection } : {}),
            }, person);
            expect(await start('current-acp')).toMatchObject({
                ok: false, errorCode: 'execution_run_parent_selection_unavailable', details: { executionRunStart: { runCreation: 'noRunCreated' } },
            });
            expect(await start('previous-acp')).toMatchObject({
                ok: false, errorCode: 'execution_run_child_choice_required', details: {
                    executionRunStart: { runCreation: 'noRunCreated' },
                    childChoice: { agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:previous-acp', parentModelSelection: null, parentRouteCompatibility: 'incompatible' },
                },
            });

            const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
            const leadStart = (modelId?: string) => actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
                sessionId, intent: 'delegate', backendTarget: { kind: 'configuredAcpBackend', backendId: 'previous-acp' },
                instructions: 'Hand off this task.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'request_response', ...(modelId ? {
                    modelSelection: {
                        agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:previous-acp',
                        providerConnectionId: null, modelId,
                    },
                    connectedServices: 'native',
                } : {}),
            }, { surface: 'agent', authority: 'account_automation', actionCaller: caller,
                callerPermissionMode: 'read-only', defaultSessionId: sessionId,
                agentStartContext: { caller, baseline: { machineId: fixture.requesterWorkAttributionV1.machineId,
                    directory: fixture.directory, configuration: { agentTarget: {
                        kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'current-acp',
                    } } }, ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only' } });

            const retried = await start('previous-acp', 'agentDefault');
            if (!retried.ok) throw new Error(JSON.stringify(retried));
            const { runId } = ExecutionRunStartResponseSchema.parse(retried.result);
            await bridge.waitForTerminal(runId);
            expect(bridge.get(runId)).toMatchObject({ status: 'succeeded', summary: 'The other Agent answered.' });
            for (const modelId of [undefined, 'explicit-model']) {
                const child = await leadStart(modelId);
                if (!child.ok) throw new Error(JSON.stringify(child));
                const { runId: childId } = ExecutionRunStartResponseSchema.parse(child.result);
                await bridge.waitForTerminal(childId);
                expect(bridge.get(childId)).toMatchObject({ status: 'succeeded', launch: { modelId: modelId ?? 'saved-model' } });
            }
            const promptModels = (await readFile(join(fixture.directory, 'handoff-models.jsonl'), 'utf8'))
                .trim().split('\n').map(line => JSON.parse(line));
            expect(promptModels).toEqual(['saved-model', 'saved-model', 'explicit-model']);
        },
    });
});

it.each([true, false])('continues a settled side question on the same Custom ACP conversation (loadSession %s)', { timeout: 75_000 }, async loadSession => {
    const backendTarget = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'side-question' };
    const failureCause = {
        phase: 'session.model.readback', errorClass: 'Error', errorCode: 'provider_model_not_found', httpStatus: null,
    } as const;
    let applied = true;
    await withAdmittedSessionRun({
        directOwner: true, resume: true,
        runtimePluginIds: ['happier.agent.custom-acp'],
        readAppliedChildSelection: () => {
            if (!applied) return { status: 'unavailable', reason: 'validation_failed', failureCause };
            applied = false;
            return { status: 'applied', backendTarget, modelId: 'session-model', connectedServices: null };
        },
        acpCatalog(directory) {
            const script = writeAcpTestAgentScript({ dir: directory, fileName: 'side-question.mjs', source: `
                import { appendFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                const audit = ${JSON.stringify(join(directory, 'side-question-events.jsonl'))};
                const resumable = ${JSON.stringify(loadSession)};
                let sessionId;
                let modelId = 'agent-default';
                const models = () => ({ currentModelId: modelId, availableModels: [
                    { modelId: 'agent-default', name: 'Agent default' }, { modelId: 'session-model', name: 'Session model' },
                ] });
                const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
                for await (const line of createInterface({ input: process.stdin })) {
                    const { id, method, params } = JSON.parse(line);
                    if (method === 'initialize') send({ id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: resumable } } });
                    else if (method === 'session/new') {
                        sessionId = 'side-question-' + process.pid;
                        send({ id, result: { sessionId, models: models() } });
                    } else if (method === 'session/load' && resumable) {
                        sessionId = params.sessionId;
                        send({ id, result: { models: models() } });
                    } else if (method === 'session/set_model') {
                        modelId = params.modelId;
                        send({ id, result: {} });
                    } else if (method === 'session/prompt' && sessionId === params.sessionId) {
                        const text = params.prompt.filter(block => block.type === 'text').map(block => block.text).join(' ');
                        appendFileSync(audit, JSON.stringify({ sessionId, modelId, text }) + '\\n');
                        send({ method: 'session/update', params: { sessionId, update: {
                            sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here is why.' },
                        } } });
                        send({ id, result: { stopReason: 'end_turn' } });
                    } else if (id != null) send({ id, error: { code: -32601, message: 'Unexpected method' } });
                }
            ` });
            return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'side-question', name: 'side-question',
                title: 'Side question', launch: { kind: 'command', command: process.execPath, args: [script] }, env: {},
                capabilities: { supportsLoadSession: loadSession, supportsModes: 'no', supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
            }] });
        },
        run: async fixture => {
            const sessionId = fixture.session.sessionId;
            const { actions, bridge } = admittedRunActions(fixture);
            const person = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, defaultSessionId: sessionId } as const;
            const ask = (instructions: string) => actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
                sessionId, intent: 'side_question', instructions, permissionMode: 'read_only',
                retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
            }, person);
            const started = await ask('Why?');
            if (!started.ok) throw new Error(JSON.stringify(started));
            const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
            try {
                await bridge.waitForTerminal(runId);
                const answered = bridge.get(runId);
                expect(answered, JSON.stringify(answered?.error)).toMatchObject({
                    status: 'succeeded', summary: 'Here is why.', backendTarget: { backendId: 'side-question' },
                });
                await vi.waitFor(() => expect(bridge.getPublic(runId)?.lifecycle?.state)
                    .toBe(loadSession ? 'recoverable_with_input' : 'unavailable'));
                const refusedStart = await ask('This question must not reach an Agent.');
                expect(projectSessionAgentStartSelection(await bridge.readAppliedRunSelection(sessionId)))
                    .toEqual({ status: 'unavailable', reason: 'validation_failed', failureCause });
                expect(refusedStart).toMatchObject({ ok: false, errorCode: 'execution_run_parent_selection_unavailable',
                    failureCause, details: { executionRunStart: { runCreation: 'noRunCreated' } },
                });
                const auditPath = join(fixture.directory, 'side-question-events.jsonl');
                const first = (await readFile(auditPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
                expect(first).toEqual([{ sessionId: expect.any(String), modelId: 'session-model', text: expect.stringContaining('Why?') }]);
                const trackedSession = fixture.trackedSessions.find(tracked => tracked.happySessionId === sessionId)!;
                const capabilityHash = trackedSession.agentRuntimeDaemonServiceCapabilityHash;
                const promote = () => actions.execute('execution.run.action', {
                    sessionId, runId, actionId: SIDE_QUESTION_PROMOTE_ACTION_ID,
                }, person);
                if (!loadSession) {
                    const refused = await promote();
                    expect(refused, JSON.stringify(refused)).toMatchObject({
                        ok: false, errorCode: 'execution_run_not_allowed', error: 'Run is unavailable for new input',
                    });
                    expect(bridge.getPublic(runId)?.promoted).not.toBe(true);
                    return;
                }
                // The Session still serves its Run while the daemon cannot admit an executable snapshot.
                delete trackedSession.agentRuntimeDaemonServiceCapabilityHash;
                try {
                    const promoted = await promote();
                    expect(promoted, JSON.stringify(promoted)).toMatchObject({ ok: true, result: { ok: true, result: { runId, promoted: true } } });
                } finally {
                    trackedSession.agentRuntimeDaemonServiceCapabilityHash = capabilityHash;
                }
                const sent = await actions.execute('execution.run.send', {
                    sessionId, runId, message: 'Elaborate', localInputId: 'side-question-follow-up', resume: true,
                }, person);
                expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
                await bridge.waitForTerminal(runId);
                const events = (await readFile(auditPath, 'utf8'))
                    .trim().split('\n').map(line => JSON.parse(line));
                expect(events).toEqual([
                    ...first,
                    { sessionId: first[0]?.sessionId, modelId: 'session-model', text: expect.stringContaining('Elaborate') },
                ]);
            } finally {
                await bridge.stop(runId);
            }
        },
    });
});

it.each([false, true])('enforces the narrowed Session ceiling before a person’s attached Custom ACP prompt (mapped %s)', { timeout: 75_000 }, async mapped => {
    await withAdmittedSessionRun({
        parentRuntime: true, directOwner: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        parentMetadata: { permissionMode: 'safe-yolo', permissionModeUpdatedAt: 1 },
        runtimePluginIds: ['happier.agent.custom-acp'],
        acpCatalog(directory) {
            const script = writeAcpTestAgentScript({ dir: directory, fileName: 'agent-started-run.mjs', source: `
                import { appendFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                const sessionId = 'agent-started-run';
                let mode = 'workspace';
                const answer = (request, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
                for await (const line of createInterface({ input: process.stdin })) {
                    const request = JSON.parse(line);
                    appendFileSync(${JSON.stringify(join(directory, 'acp-methods.jsonl'))}, JSON.stringify(request.method) + '\\n');
                    if (request.method === 'initialize') answer(request, { protocolVersion: 1, authMethods: [] });
                    else if (request.method === 'session/new') answer(request, { sessionId, modes: {
                        currentModeId: mode, availableModes: [
                            { id: 'workspace', name: 'Workspace' }, { id: 'restricted', name: 'Restricted' },
                        ],
                    } });
                    else if (request.method === 'session/set_mode') {
                        mode = request.params.modeId;
                        answer(request, {});
                    } else if (request.method === 'session/prompt') {
                        appendFileSync(${JSON.stringify(join(directory, 'prompts.jsonl'))}, JSON.stringify({ mode, prompt: request.params.prompt }) + '\\n');
                        answer(request, { stopReason: 'end_turn' });
                    } else if (request.id != null) answer(request, {});
                }
            ` });
            return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'agent-started', name: 'agent-started',
                title: 'Agent started', launch: { kind: 'command', command: process.execPath, args: [script] }, env: {},
                runtime: { permissionModeMapping: { default: mapped ? 'restricted' : null, 'safe-yolo': 'workspace' } },
                capabilities: { supportsLoadSession: false, supportsModes: 'yes', supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
            }] });
        },
        run: async fixture => {
            const sessionId = fixture.session.sessionId;
            const { actions, bridge, context } = admittedRunActions(fixture);
            const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
            const rawStart = await actions.execute('execution.run.start', {
                sessionId, intent: 'delegate', backendTarget: { kind: 'configuredAcpBackend', backendId: 'agent-started' },
                instructions: 'Agent launch', permissionMode: 'workspace_write', retentionPolicy: 'resumable',
                runClass: 'long_lived', ioMode: 'streaming', modelSelection: null, connectedServices: null,
            }, { surface: 'agent', authority: 'account_automation', actionCaller: caller,
                callerPermissionMode: 'safe-yolo', defaultSessionId: sessionId,
                defaultSessionMachineId: context.machineId,
                agentStartContext: { caller, baseline: { machineId: context.machineId, directory: context.cwd },
                    ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' } });
            if (!rawStart.ok) throw new Error(JSON.stringify(rawStart));
            const { runId } = ExecutionRunStartResponseSchema.parse(rawStart.result);
            try {
                const auditPath = join(fixture.directory, 'prompts.jsonl');
                const readPrompts = async () => (await readFile(auditPath, 'utf8')).trim().split('\n')
                    .map(line => JSON.parse(line));
                await vi.waitFor(async () => expect(await readPrompts()).toMatchObject([
                    { mode: 'workspace', prompt: expect.arrayContaining([{ type: 'text', text: expect.stringContaining('Agent launch') }]) },
                ]), { timeout: 30_000 });
                await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: false }), { timeout: 30_000 });
                await fixture.session.updateMetadata(metadata => ({ ...metadata, permissionMode: 'default', permissionModeUpdatedAt: Date.now() }));
                await enqueuePersonMessage(fixture, runId, 'person-follow-up');
                if (mapped) {
                    await vi.waitFor(async () => expect((await readPrompts()).at(1)).toMatchObject({
                        mode: 'restricted', prompt: expect.arrayContaining([{ type: 'text', text: expect.stringContaining('person-follow-up') }]),
                    }));
                    await vi.waitFor(async () => expect(await fixture.session.readDurableProviderInputAcceptanceV1(
                        'person-follow-up', runId)).toBe('accepted'));
                } else {
                    await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ status: 'failed',
                        error: { code: 'execution_run_permission_intent_unsupported' } }));
                    expect(await readPrompts()).toHaveLength(1);
                }
            } catch (error) {
                const run = bridge.getPublic(runId);
                const methods = await readFile(join(fixture.directory, 'acp-methods.jsonl'), 'utf8').catch(() => '');
                console.error('Agent-started ACP witness', JSON.stringify({
                    status: run?.status, code: run?.error?.code,
                    turnInFlight: run?.turnInFlight, methods: methods.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)),
                }));
                throw error;
            } finally {
                await bridge.stop(runId);
            }
        },
    });
});

it('interrupts a working Custom ACP Run once when a person promotes its waiting input', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({
        parentRuntime: true, directOwner: true, resume: true, verifiedRunPendingSender: 'authenticatedAccount',
        runtimePluginIds: ['happier.agent.custom-acp'],
        acpCatalog(directory) {
            const script = writeAcpTestAgentScript({ dir: directory, fileName: 'interrupt-acp.mjs', source: `
                import { appendFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                const sessionId = 'interrupt-test-conversation';
                const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
                const log = event => appendFileSync(${JSON.stringify(join(directory, 'interrupt-events.jsonl'))}, JSON.stringify(event) + '\\n');
                const update = text => send({ method: 'session/update', params: { sessionId, update: {
                    sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
                } } });
                let incumbent;
                for await (const line of createInterface({ input: process.stdin })) {
                    const { id, method, params } = JSON.parse(line);
                    if (method === 'initialize') send({ id, result: { protocolVersion: 1, authMethods: [] } });
                    else if (method === 'session/new') send({ id, result: { sessionId } });
                    else if (method === 'session/prompt') {
                        if (params.prompt.some(block => block.text?.includes('wait-for-interrupt'))) {
                            incumbent = id;
                            update('working');
                            log({ kind: 'working', sessionId: params.sessionId });
                        } else {
                            const followUp = params.prompt.some(block => block.text?.includes('queued-replacement'));
                            if (followUp) log({ kind: 'replacement', sessionId: params.sessionId, incumbent: incumbent !== undefined });
                            update(followUp ? 'replacement answer' : 'ready');
                            send({ id, result: { stopReason: 'end_turn' } });
                        }
                    } else if (method === 'session/cancel') {
                        log({ kind: 'cancel', sessionId: params.sessionId });
                        if (params.sessionId === sessionId && incumbent !== undefined) {
                            send({ id: incumbent, result: { stopReason: 'cancelled' } });
                            incumbent = undefined;
                        }
                    } else if (id != null) send({ id, result: {} });
                }
            ` });
            return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'interrupt-acp', name: 'interrupt-acp', title: 'Interrupt ACP',
                launch: { kind: 'command', command: process.execPath, args: [script] }, env: {}, createdAt: 1, updatedAt: 1 }] });
        },
        run: async fixture => {
            const { actions, bridge, context } = admittedRunActions(fixture);
            const sessionId = fixture.session.sessionId;
            const launchOrigin = { kind: 'session' as const, sessionId, draftCorrelationId: 'interrupt-draft' };
            const started = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
                sessionId, intent: 'delegate', backendTarget: { kind: 'configuredAcpBackend', backendId: 'interrupt-acp' },
                permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
                launchOrigin, modelSelection: null, connectedServices: null,
            }, { surface: 'rpc', authority: 'present_user', runtimeAccountId: context.runtimeAccountId, executionRunLaunchOrigin: launchOrigin,
                rpcSessionAuthorization: { kind: 'session.write', authority: 'sessionOwner', sessionId } });
            if (!started.ok) throw new Error(JSON.stringify(started));
            const { runId } = ExecutionRunStartResponseSchema.parse(started.result);
            const acpSessionId = 'interrupt-test-conversation';
            const readEvents = async () => (await readFile(join(fixture.directory, 'interrupt-events.jsonl'), 'utf8'))
                .trim().split('\n').map(line => JSON.parse(line));
            try {
                await enqueuePersonMessage(fixture, runId, 'wait-for-interrupt');
                await vi.waitFor(async () => expect(await readEvents()).toEqual([{ kind: 'working', sessionId: acpSessionId }]), { timeout: 20_000 });
                expect(bridge.getPublic(runId)).toMatchObject({ status: 'running', turnInFlight: true });
                await enqueuePersonMessage(fixture, runId, 'queued-replacement');
                const pending = `${fixture.serverHttpBaseUrl}/v2/sessions/${sessionId}/execution-runs/${runId}/pending`;
                const headers = { authorization: `Bearer ${fixture.credentials.token}`, 'content-type': 'application/json' };
                const waiting = await fetch(pending, { headers });
                expect(await waiting.json()).toMatchObject({ pending: [{ localId: 'queued-replacement', deliveryStatus: { status: 'queued' } }] });
                const promoted = await fetch(`${pending}/queued-replacement/action`, {
                    method: 'PATCH', headers, body: JSON.stringify({ requestedAction: { v: 1, kind: 'send_now' } }),
                });
                expect(await promoted.json()).toMatchObject({ ok: true, didUpdate: true, recipient: { kind: 'execution_run', runId } });
                await vi.waitFor(() => expect(bridge.getPublic(runId)).toMatchObject({ turnInFlight: false,
                    inputTurns: { last: { state: 'completed', inputIds: ['queued-replacement'], result: { kind: 'text', value: 'replacement answer' } } },
                }), { timeout: 5_000 });
                expect(await readEvents()).toEqual([
                    { kind: 'working', sessionId: acpSessionId },
                    { kind: 'cancel', sessionId: acpSessionId },
                    { kind: 'replacement', sessionId: acpSessionId, incumbent: false },
                ]);
            } finally {
                await bridge.stop(runId);
            }
        },
    });
});

it.each(['fresh', 'continued'] as const)('hands an Agent the refusal of a tool outside its Run’s list and lets the %s turn go on', { timeout: 75_000 }, async phase => {
    await withAdmittedSessionRun({
        parentRuntime: true, directOwner: true, resume: true,
        parentMetadata: { permissionMode: 'default', permissionModeUpdatedAt: 1 },
        runtimePluginIds: ['happier.agent.custom-acp'],
        acpCatalog(directory) {
            const script = writeAcpTestAgentScript({ dir: directory, fileName: 'listed-run.mjs', source: `
                import { appendFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                const sessionId = 'listed-run';
                const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
                const log = value => appendFileSync(${JSON.stringify(join(directory, 'acp-events.jsonl'))}, JSON.stringify(value) + '\\n');
                const update = value => send({ method: 'session/update', params: { sessionId, update: value } });
                let turn = 0, prompt;
                for await (const line of createInterface({ input: process.stdin })) {
                    const message = JSON.parse(line);
                    if (message.method === undefined) {
                        log({ turn, outcome: message.result?.outcome });
                        update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-' + turn, status: 'failed' });
                        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ summary: 'done', deliverables: [] }) } });
                        send({ id: prompt, result: { stopReason: 'end_turn' } }); prompt = undefined;
                    } else if (message.method === 'initialize') send({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } });
                    else if (message.method === 'session/new') send({ id: message.id, result: { sessionId } });
                    else if (message.method === 'session/cancel') { if (prompt) log({ turn, cancelled: true }); }
                    else if (message.method === 'session/prompt') {
                        turn += 1; prompt = message.id;
                        const toolCall = { toolCallId: 'call-' + turn, title: 'bash', kind: 'execute', rawInput: { command: 'touch made' } };
                        update({ sessionUpdate: 'tool_call', status: 'pending', ...toolCall });
                        send({ id: 'ask-' + turn, method: 'session/request_permission', params: { sessionId, toolCall, options: [
                            { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
                            { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
                            { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
                        ] } });
                    } else if (message.id != null) send({ id: message.id, result: {} });
                }
            ` });
            return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'listed', name: 'listed', title: 'Listed',
                launch: { kind: 'command', command: process.execPath, args: [script] }, env: {},
                capabilities: { supportsLoadSession: true, supportsModes: 'no', supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
            }] });
        },
        run: async fixture => {
            const { actions, bridge } = admittedRunActions(fixture);
            const { runId } = await bridge.start({
                sessionId: fixture.session.sessionId, intent: 'delegate',
                backendTarget: { kind: 'configuredAcpBackend', backendId: 'listed' },
                instructions: 'Use bash', permissionMode: 'default', allowedTools: ['Read'], unlistedTools: 'deny',
                retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
                modelSelection: null, connectedServices: null,
            });
            await bridge.waitForTerminal(runId);
            if (phase === 'continued') {
                const sent = await actions.execute('execution.run.send', { sessionId: fixture.session.sessionId, runId,
                    message: 'Use bash again', resume: true, localInputId: 'again' }, { surface: 'cli', authority: 'present_user',
                    defaultSessionId: fixture.session.sessionId });
                expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
                await bridge.waitForTerminal(runId);
            }
            const readEvents = async () => (await readFile(join(fixture.directory, 'acp-events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
            const turns = phase === 'continued' ? 2 : 1;
            await vi.waitFor(async () => { const events = await readEvents(); expect(events.length, JSON.stringify(events)).toBeGreaterThanOrEqual(turns); }, { timeout: 30_000 });
            await bridge.waitForTerminal(runId);
            const events = await readEvents();
            expect({ events, status: bridge.getPublic(runId)?.status, error: bridge.getPublic(runId)?.error }).toEqual({
                events: Array.from({ length: turns }, () => ({ turn: 1, outcome: { outcome: 'selected', optionId: 'reject' } })),
                status: 'succeeded', error: undefined,
            });
        },
    });
});

it.each([
    { name: 'Delegate under Ask', asks: true, review: false, unavailable: true },
    { name: 'Delegate without Ask', asks: false, review: false, unavailable: false },
    { name: 'read-only Review under Ask without a mapping', asks: true, review: true, unavailable: true },
    { name: 'read-only Review without Ask or a mapping', asks: false, review: true, unavailable: false },
    { name: 'read-only Review under Ask with read-only offered', asks: true, review: true, unavailable: false, mode: 'observe' },
    { name: 'read-only Review under Ask with asking offered', asks: true, review: true, unavailable: false, mode: 'confirm' },
    { name: 'read-only Review under Ask with a declared but unoffered mode', asks: true, review: true, unavailable: true, mode: 'observe' },
])('opens an admitted Run: $name', { timeout: 75_000 }, async ({ asks, review, unavailable, mode }) => {
    const offered = unavailable ? undefined : mode;
    await withAdmittedSessionRun({
        parentRuntime: true, directOwner: true, resume: true,
        parentMetadata: { permissionMode: 'default', permissionModeUpdatedAt: 1 },
        runtimePluginIds: ['happier.agent.custom-acp'],
        acpCatalog(directory) {
            const script = writeAcpTestAgentScript({ dir: directory, fileName: 'no-ask-run.mjs', source: `
                import { writeFileSync } from 'node:fs';
                import { createInterface } from 'node:readline';
                const sessionId = 'no-ask-run';
                let currentModeId = 'write';
                const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
                for await (const line of createInterface({ input: process.stdin })) {
                    const { id, method } = JSON.parse(line);
                    if (method === 'initialize') send({ id, result: { protocolVersion: 1, authMethods: [] } });
                    else if (method === 'session/new') {
                        writeFileSync(${JSON.stringify(join(directory, 'native-run-opened'))}, sessionId);
                        const availableModes = ['write', ...${JSON.stringify(offered ? [offered] : [])}]
                            .map(modeId => ({ id: modeId, name: modeId }));
                        send({ id, result: { sessionId, modes: { currentModeId, availableModes } } });
                    } else if (method === 'session/set_mode') {
                        currentModeId = JSON.parse(line).params.modeId;
                        send({ id, result: {} });
                    } else if (method === 'session/prompt') {
                        writeFileSync(${JSON.stringify(join(directory, 'native-run-prompt-mode'))}, currentModeId);
                        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk',
                            content: { type: 'text', text: ${JSON.stringify(JSON.stringify(review ? { summary: 'done', findings: [] } : { summary: 'done', deliverables: [] }))} } } } });
                        send({ id, result: { stopReason: 'end_turn' } });
                    } else if (id != null) send({ id, result: {} });
                }
            ` });
            return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'no-ask', name: 'no-ask', title: 'No Ask',
                launch: { kind: 'command', command: process.execPath, args: [script] }, env: {},
                runtime: { permissionModeMapping: mode === 'observe' ? { 'read-only': mode }
                    : mode === 'confirm' ? { default: mode } : {} },
                capabilities: { supportsLoadSession: false, supportsModes: 'yes', supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
            }] });
        },
        run: async fixture => {
            const sessionId = fixture.session.sessionId;
            const { actions, bridge } = admittedRunActions(fixture);
            const backendTarget = { kind: 'configuredAcpBackend', backendId: 'no-ask' } as const;
            const start = { sessionId, backendTarget, instructions: 'Read the release notes',
                retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
                modelSelection: null, connectedServices: null } as const;
            let runId: string;
            if (review) {
                // An admitted Reviewer Role allows native workspace access so the trigger
                // policy is the constraint the ACP opening must apply.
                const reviewer = resolveRoleSelectionV1({
                    roleId: 'reviewer', defaultEngine: { agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:no-ask' },
                    runOverrides: [{ roleId: 'reviewer', workspaceWrites: 'allow' }],
                });
                if (!reviewer.ok) throw new Error(JSON.stringify(reviewer.refusal));
                ({ runId } = await bridge.start({ ...start, intent: 'review', permissionMode: 'read_only',
                    roleId: 'reviewer', resolvedRole: reviewer.selection, workspaceWrites: asks ? 'ask' : 'allow',
                    ...(asks ? { workflowTriggerAsk: true } : {}) }));
            } else {
                const started = await actions.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
                    ...start, intent: 'delegate', permissionMode: 'default',
                }, { surface: 'cli', authority: 'present_user', defaultSessionId: sessionId,
                    ...(asks ? { workflowTriggerAsk: true } : {}) });
                if (!started.ok) throw new Error(JSON.stringify(started));
                ({ runId } = ExecutionRunStartResponseSchema.parse(started.result));
            }
            await bridge.waitForTerminal(runId);
            const run = bridge.getPublic(runId);
            const observed = await readFile(join(fixture.directory, 'native-run-opened'), 'utf8').catch((error: NodeJS.ErrnoException) => {
                if (error.code === 'ENOENT') return null;
                throw error;
            });
            if (review) expect(run?.permissionMode).toBe('read_only');
            expect({ status: run?.status, observed, error: run?.error?.code }).toEqual(unavailable
                ? { status: 'failed', observed: mode ? 'no-ask-run' : null, error: 'acp_permission_intent_unsupported' }
                : { status: 'succeeded', observed: 'no-ask-run', error: undefined });
            if (unavailable) {
                await expect(readFile(join(fixture.directory, 'native-run-prompt-mode'))).rejects.toMatchObject({ code: 'ENOENT' });
            } else {
                await expect(readFile(join(fixture.directory, 'native-run-prompt-mode'), 'utf8')).resolves.toBe(offered ?? 'write');
            }
        },
    });
});

it('names the missing sign-in of an Agent that refuses to open a Run', { timeout: 75_000 }, async () => {
    await withAdmittedSessionRun({
        parentRuntime: true, directOwner: true, resume: true,
        parentMetadata: { permissionMode: 'default', permissionModeUpdatedAt: 1 },
        runtimePluginIds: ['happier.agent.custom-acp'],
        acpCatalog(directory) {
            // Droid 1.42.0 without credentials: initialize answers, session/new asks to sign in.
            const script = writeAcpTestAgentScript({ dir: directory, fileName: 'signed-out-run.mjs', source: `
                import { createInterface } from 'node:readline';
                const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
                for await (const line of createInterface({ input: process.stdin })) {
                    const request = JSON.parse(line);
                    if (request.method === 'initialize') send({ id: request.id, result: { protocolVersion: 1, authMethods: [
                        { id: 'device-pairing', name: 'Login' }, { id: 'factory-api-key', name: 'Factory API Key' },
                    ] } });
                    else if (request.method === 'session/new') send({ id: request.id, error: { code: -32000,
                        message: 'Authentication required: \\n\\nYour code: ABCD-EFGH\\n\\nClick the "Login" button to authenticate, or set a FACTORY_API_KEY environment variable.' } });
                    else if (request.id != null) send({ id: request.id, result: {} });
                }
            ` });
            return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'signed-out', name: 'signed-out',
                title: 'Signed out', launch: { kind: 'command', command: process.execPath, args: [script] }, env: {},
                runtime: { permissionModeMapping: {} },
                capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
                    supportsConfigOptions: 'unknown', promptImageSupport: 'no' }, createdAt: 1, updatedAt: 2,
            }] });
        },
        run: async fixture => {
            const sessionId = fixture.session.sessionId;
            const { actions, bridge, context } = admittedRunActions(fixture);
            const caller = { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } as const;
            const rawStart = await actions.execute('execution.run.start', {
                sessionId, intent: 'delegate', backendTarget: { kind: 'configuredAcpBackend', backendId: 'signed-out' },
                instructions: 'Write the release notes', permissionMode: 'workspace_write', retentionPolicy: 'ephemeral',
                runClass: 'bounded', ioMode: 'request_response', modelSelection: null, connectedServices: null,
            }, { surface: 'agent', authority: 'account_automation', actionCaller: caller,
                callerPermissionMode: 'safe-yolo', defaultSessionId: sessionId,
                defaultSessionMachineId: context.machineId,
                agentStartContext: { caller, baseline: { machineId: context.machineId, directory: context.cwd },
                    ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'safe-yolo' } });
            if (!rawStart.ok) throw new Error(JSON.stringify(rawStart));
            const { runId } = ExecutionRunStartResponseSchema.parse(rawStart.result);
            await bridge.waitForTerminal(runId);
            const run = bridge.getPublic(runId);
            expect(run).toMatchObject({ status: 'failed', error: {
                message: expect.stringContaining('Authentication required'),
                runtimeIssueV1: {
                    code: 'provider_endpoint_auth_required', source: 'auth_error', agentId: expect.any(String),
                    failureCause: { phase: 'authentication', failureReason: 'authentication_required' },
                },
            } });
            expect(JSON.stringify(run?.error)).not.toContain('ABCD-EFGH');
        },
    });
});
