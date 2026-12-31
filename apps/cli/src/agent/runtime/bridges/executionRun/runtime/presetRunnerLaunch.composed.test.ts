import { readFile } from 'node:fs/promises';
import { createIsolatedFakeClaudeControlShim } from '../../../../../../../../packages/tests/src/testkit/fakeClaude';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, withSessionInputRequestV1 } from '@happier-dev/protocol';
import { writeFakeCodexAppServerScript } from '../../../../../../../../packages/tests/src/testkit/codexAppServerRemoteHarness';

import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { withTempDir } from '@/testkit/fs/tempDir';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { AGENT_CLI_MISSING_PREVIEW } from '@/packagedRuntime/managedTools/agentCliNotFoundError';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { OTHER_DEVICE_HEADER, withAdmittedSessionRun } from '../testkit/admittedSessionRun.composed';
import { readPresetHomeAnswers } from '../testkit/presetHome';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';

const presetId = '0a131fe9-995f-4c61-98f6-d410e49645e9';

it.skipIf(process.platform === 'win32').each([
    { agentId: 'codex', report: true, program: 'preset', kept: false },
    { agentId: 'codex', report: false, program: 'preset', kept: true },
    { agentId: 'codex', report: true, program: 'missing', kept: false },
    { agentId: 'codex', report: true, program: 'not_installed', kept: false },
    { agentId: 'claude', report: false, program: 'preset', kept: false },
    { agentId: 'claude', report: true, program: 'preset', kept: false },
] as const)('uses the $program program for a $agentId Session handoff (Report $report, kept $kept)', { timeout: 60_000 }, async ({ agentId, report, program, kept }) => {
    await withTempDir('run-preset-', async directory => {
        const marker = join(directory, 'started');
        const requestLogPath = join(directory, 'vendor.jsonl');
        const vendor = agentId === 'codex'
            ? await writeFakeCodexAppServerScript({
                dir: directory, requestLogPath,
                assistantReply: kept ? JSON.stringify({ summary: 'Preset Run answered', deliverables: [] }) : 'Preset Run answered',
            })
            : (await createIsolatedFakeClaudeControlShim({
                testDir: directory, captureEnvironmentKeys: [], logFullStdin: false,
            })).executablePath;
        const overrideKey = agentId === 'codex' ? 'HAPPIER_CODEX_PATH' : 'HAPPIER_CLAUDE_PATH';
        const startMarker = `printf '%s\\n'`;

        const executable = (name: string) => {
            writeExecutableShimSync({ dir: directory, fileName: name, contents: `#!/bin/sh
${agentId === 'codex'
    ? `if [ "$1" = "app-server" ]; then ${startMarker} "${name}" >> "${marker}"; fi`
    : `case " $* " in *" stream-json "*|*"=stream-json "*) ${startMarker} "${name}" >> "${marker}";; esac`}
exec "${process.execPath}" "${vendor}" "$@"
` });
            return join(directory, name);
        };
        const defaultName = `default-${agentId}`;
        const presetName = `preset-${agentId}`;
        const defaultProgram = executable(defaultName);
        const presetProgram = program === 'missing' ? join(directory, 'missing-codex') : executable(presetName);
        let presetRevision = 2;
        await withAdmittedSessionRun({
            directOwner: true,
            parentActive: true,
            ...(kept ? { parentRuntime: true, resume: true } : {}),
            runtimePluginIds: [`happier.agent.${agentId}`],
            verifiedRunPendingSender: 'authenticatedAccount',
            nativeToolEnvironment: program === 'not_installed'
                ? { PATH: join(directory, 'host-bin'), HOME: directory, USERPROFILE: directory, HAPPIER_CODEX_PATH: '', HAPPIER_CODEX_HOME: directory }
                : { [overrideKey]: defaultProgram, HAPPIER_CODEX_HOME: directory, CLAUDE_CONFIG_DIR: directory },
            registerArtifactHome(home) {
                home.addHook('preValidation', async (request, reply) => request.url.startsWith('/v1/artifacts?')
                    && request.url.includes('launch-profile') ? reply.send(artifactListResponse(request.url, [])) : undefined);
                const variables = program === 'not_installed' ? [{ name: 'PATH', value: directory }]
                    : [{ name: overrideKey, value: presetProgram }];
                for (const path of Object.keys(readPresetHomeAnswers(presetId, variables))) {
                    home.get(path, async () => readPresetHomeAnswers(presetId, variables, undefined, presetRevision)[path]);
                }
            },
            async run({ session, bridge, requesterWorkAttributionV1, serverHttpBaseUrl, credentials }) {
                if (!bridge) throw new Error('Missing Session Run bridge');
                const { machineId, serverId, accountId } = requesterWorkAttributionV1;
                const authorization = { kind: 'session.write', sessionId: session.sessionId, authority: 'sessionOwner' } as const;
                const person = { verifiedPeerAuthority: 'present_user',
                    admissionResult: { ok: true, localSessionAuthorization: authorization } } as const;
                const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: session.sessionId,
                    localMachineId: machineId, encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy', logger() {},
                    authorizeRequest: () => person.admissionResult });
                registerExecutionRunActionRpcHandlers(rpc, {
                    executor: createExecutionRunRpcActionExecutor({
                        manager: bridge,
                        context: { sessionId: session.sessionId, cwd: directory, machineId, serverId, runtimeAccountId: accountId },
                        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
                        isExecutionRunsEnabled: () => true,
                    }), defaultSessionId: session.sessionId, machineId, serverId, runtimeAccountId: accountId,
                });
                const start = async (launchProfileId?: string, keep = false) => {
                    const input = {
                        sessionId: session.sessionId,
                        backendTarget: { kind: 'agent', identity: { pluginId: `happier.agent.${agentId}`, localId: agentId } },
                        intent: 'delegate', permissionMode: 'workspace_write',
                        ...(keep ? { launchOrigin: { kind: 'session', sessionId: session.sessionId, draftCorrelationId: 'kept-run-draft' } }
                            : { instructions: 'Reply with a marker', launchOrigin: { kind: 'external' } }),
                        modelSelection: null, connectedServices: null,
                        retentionPolicy: keep ? 'resumable' : 'ephemeral',
                        runClass: keep ? 'long_lived' : 'bounded', ioMode: keep ? 'streaming' : 'request_response',
                        notifyParentOnCompletion: report, ...(launchProfileId ? { launchProfileId, launchProfileRevision: { record: 99 } } : {}),
                    };
                    const response = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START_PROVIDER_SAFE_V1,
                        { runId: null, resume: false, start: input }, person);
                    expect(response).toMatchObject({ runId: expect.any(String) });
                    const { runId } = ExecutionRunStartResponseSchema.parse(response);
                    return runId;
                };
                const read = async (runId: string) => ExecutionRunGetResponseSchema.parse(await rpc.invokeLocal(
                    SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId }, person)).run;
                const waitForAnswer = (runId: string) => vi.waitFor(async () => {
                    const run = await read(runId);
                    if (agentId === 'codex' && !kept) {
                        expect(run, JSON.stringify(run)).toMatchObject({
                            status: 'succeeded',
                        });
                    } else {
                        expect(run?.status, JSON.stringify(run)).toMatch(/^(failed|succeeded)$/);
                    }
                }, { timeout: 10_000 });

                if (program === 'not_installed') {
                    const runId = await start(presetId);
                    await vi.waitFor(async () => expect(await read(runId)).toMatchObject({
                        status: 'failed',
                        error: {
                            code: 'agent_cli_missing',
                            runtimeIssueV1: {
                                agentId: 'codex', code: 'agent_cli_missing', source: 'dependency_failure',
                                failureCause: { providerErrorMessage: AGENT_CLI_MISSING_PREVIEW },
                            },
                        },
                    }), { timeout: 10_000 });
                    expect((await read(runId))?.error?.runtimeIssueV1?.failureCause?.actionCause)
                        .not.toMatchObject({ nativeErrorReason: 'profile_program_path_missing' });
                    return;
                }
                const controlRunId = await start();
                await waitForAnswer(controlRunId);
                expect(await readFile(marker, 'utf8').catch(() => ''), JSON.stringify(await read(controlRunId))).toBe(`${defaultName}\n`);

                const unsubscribe = session.subscribeExecutionRunPendingTarget(id => bridge.reconcilePendingExecutionRunTarget(id));
                const runId = await start(presetId, kept);
                try {
                    if (program === 'missing') {
                        await vi.waitFor(async () => expect(await read(runId)).toMatchObject({
                            status: 'failed', error: {
                                code: 'agent_cli_missing',
                                runtimeIssueV1: {
                                    agentId: 'codex', code: 'agent_cli_missing', source: 'dependency_failure',
                                    failureCause: {
                                        actionCause: { nativeErrorReason: 'profile_program_path_missing' },
                                        providerErrorMessage: expect.stringContaining('The program chosen for Codex is missing'),
                                    },
                                },
                            },
                        }), { timeout: 10_000 });
                        const message = (await read(runId))?.error?.message;
                        expect(message).toContain('The program chosen for Codex is missing or cannot be run on this computer');
                        expect(message).not.toMatch(/REDACTED|Chosen path/);
                        expect(message).not.toContain(presetProgram);
                        expect(message).toContain('Correct the path in the settings of this Agent, or clear it');
                        expect(await readFile(marker, 'utf8')).toBe(`${defaultName}\n`);
                        return;
                    }

                    if (kept) {
                        for (const [localId, text] of [['first', 'Reply with the first marker'], ['second', 'Now answer the second marker']] as const) {
                            const pending = await fetch(`${serverHttpBaseUrl}/v2/sessions/${session.sessionId}/execution-runs/${runId}/pending`, {
                                method: 'POST',
                                headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json', [OTHER_DEVICE_HEADER]: '1' },
                                body: JSON.stringify({ v: 1, localId, targetMachineId: machineId, requestedAction: { v: 1, kind: 'enqueue' },
                                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text },
                                        meta: withSessionInputRequestV1({}, { v: 1, producer: 'happierApp', caller: { kind: 'host' }, permission: {} }) } },
                                }),
                            });
                            expect(pending.status, await pending.text()).toBe(200);
                            await vi.waitFor(async () => {
                                const run = await read(runId);
                                expect(run?.inputTurns?.last, JSON.stringify(run)).toMatchObject({ inputIds: [localId], state: 'completed' });
                            }, { timeout: 10_000 });
                            expect(await readFile(requestLogPath, 'utf8')).toContain(text);
                        }
                        expect((await read(runId))?.status).toBe('running');
                    } else {
                        await waitForAnswer(runId);
                    }
                    expect(await readFile(marker, 'utf8')).toBe(`${defaultName}\n${presetName}\n`);
                    if (agentId === 'codex' && !kept) {
                        presetRevision = 3;
                        const second = await start(presetId);
                        await waitForAnswer(second);
                        for (const [id, record] of [[runId, 2], [second, 3]] as const) {
                            await vi.waitFor(async () => expect(await readRetainedExecutionRunRecord(id)).toMatchObject({
                                state: { launchProfileId: presetId, launchProfileRevision: { record } },
                            }));
                        }
                    }
                } finally {
                    unsubscribe();
                    if (kept) await bridge.stop(runId);
                }
            },
        });
    });
});
