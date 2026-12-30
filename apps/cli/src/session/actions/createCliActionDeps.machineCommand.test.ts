import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createActionExecutor } from '@happier-dev/protocol/actions';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { createTestWorkflowCoordinator, createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { createCoordinatorWorkspaceResolver } from '@/daemon/workflows/resolveWorkflowWorkspace';
import { createGitWorkflowWorkspaceTestDependencies } from '@/daemon/workflows/workflowWorkspace.testkit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { createCliActionDeps } from './createCliActionDeps';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function createLocalCommandDeps(managedActivity?: NonNullable<Parameters<typeof createInstalledFilesystemMachineFixture>[0]>['managedActivity']) {
    // The canonical installed fixture substitutes only Home HTTP. Keep the
    // actual local transport, receiver admission, identity selector and process.
    const f = await createInstalledFilesystemMachineFixture({ managedActivity });
    const deps = createCliActionDeps({
        token: 'unused-local-token', sessionId: 'cli-global', serverId: f.serverId, serverHttpBaseUrl: f.serverHttpBaseUrl, mode: 'plain', ctx: null,
        machineActionDirectTargetTransport: {
            machineId: f.machineId,
            invoke: (method, request, options) => f.machine.invokeLocalMachineAction(method, request, options),
        },
    });
    const context = { surface: 'cli', authority: 'present_user', serverId: f.serverId,
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: f.machineId,
            installationId: f.installation.installationId, role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => f.isHomeCurrent() } satisfies RpcActionExecutorContext;
    return { deps, context, machineId: f.machineId, admissionChecks: f.admissionChecks,
        invokeLocalMachineAction: f.machine.invokeLocalMachineAction.bind(f.machine) };
}

describe('CLI command Action host', () => {
    it('derives Workflow suffix capture from the canonical stored-envelope ceiling and retains capture evidence', async () => {
        const machineRpc = await import('@/session/transport/rpc/machineRpc');
        const rpc = vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ success: true, exitCode: 0,
            stdout: 'captured tail', stderr: '', stdoutTruncated: true });
        try {
            const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
            const deps = createCliActionDeps({ token: 'token', credentials, sessionId: 'cli-global', serverId: 'home',
                serverHttpBaseUrl: 'https://home.example.test', mode: 'plain', ctx: null });
            await expect(deps.machineCommandRun!({ command: 'fixed command' }, { surface: 'cli', authority: 'account_automation', serverId: 'home',
                actionCaller: { kind: 'workflowRun', runId: 'workflow', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
                externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
            })).resolves.toEqual({ exitCode: 0, stdout: 'captured tail', stderr: '', stdoutTruncated: true });
            expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({
                outputTailMaxBytes: MAX_AUTOMATION_STORED_ENVELOPE_UTF8_BYTES,
            }) }));
        } finally { rpc.mockRestore(); }
    });
    it.skipIf(process.platform === 'win32')('uses the existing local machine exec owner in the selected workspace with env-only values', async () => {
        const { deps, context, machineId, admissionChecks } = await createLocalCommandDeps();
        const admittedBefore = admissionChecks();
        const directory = await realpath(tmpdir());
        const value = '$(printf injected); "quoted" & literal';
        await expect(deps.machineCommandRun!({ command: 'printf "%s" "$HB_COMMAND_VALUE"; printf "%s" "$PWD" >&2', env: { HB_COMMAND_VALUE: value } }, {
            ...context,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
        })).resolves.toEqual({ exitCode: 0, stdout: value, stderr: directory });
        // The installed receiver verifies its original ingress once; the
        // transport must not send an already-admitted child through Home again.
        expect(admissionChecks() - admittedBefore).toBe(1);
    });

    it.skipIf(process.platform === 'win32').each([
        { exitCode: 0, successExitCodes: undefined, accepted: true },
        { exitCode: 1, successExitCodes: [1], accepted: true },
        { exitCode: 0, successExitCodes: [1], accepted: false },
    ])('applies accepted exit codes $successExitCodes to shell exit $exitCode', async ({ exitCode, successExitCodes, accepted }) => {
        const { deps, context, machineId } = await createLocalCommandDeps();
        const directory = await realpath(tmpdir());
        const result = await createActionExecutor(deps).execute('machines.command.run', {
            command: `printf captured; printf diagnostic >&2; exit ${exitCode}`,
            ...(successExitCodes === undefined ? {} : { successExitCodes }),
        }, { ...context, bypassApprovals: true,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory } },
        });
        const output = { exitCode, stdout: 'captured', stderr: 'diagnostic' };
        expect(result).toMatchObject(accepted
            ? { ok: true, result: output }
            : { ok: false, errorCode: 'command_failed', details: output });
    });

    it.each(['draining', 'shutting_down', 'missing cwd', 'exited'] as const)(
        'classifies an installed command that is %s with exit 1 accepted', async outcome => {
            const admissionDrain = createDaemonAdmissionDrain();
            const { deps, context, machineId } = await createLocalCommandDeps({
                activity: createManagedActivityInventory({ producers: [] }), admissionDrain,
            });
            if (outcome === 'draining') admissionDrain.beginRetainedDrain();
            if (outcome === 'shutting_down') admissionDrain.beginShutdown();
            const directory = await mkdtemp(join(tmpdir(), 'happier-shell-outcome-'));
            try {
                const result = await createActionExecutor(deps).execute('machines.command.run', {
                    command: 'exit 1', successExitCodes: [0, 1],
                }, { ...context, bypassApprovals: true,
                    externalActionTarget: { kind: 'machine', machineId,
                        project: { machineId, directory: outcome === 'missing cwd' ? join(directory, 'missing') : directory } },
                });
                if (outcome === 'exited') {
                    expect(result).toMatchObject({ ok: true, result: { exitCode: 1 } });
                } else {
                    expect(result).toMatchObject({ ok: false,
                        errorCode: outcome === 'missing cwd' ? 'command_failed' : `daemon_${outcome}` });
                }
            } finally { await rm(directory, { recursive: true, force: true }); }
        },
    );

    it.each(['machineId', 'installationId'] as const)('refuses a mismatched admitted %s at the installed receiver', async field => {
        const { context, invokeLocalMachineAction } = await createLocalCommandDeps();
        await expect(invokeLocalMachineAction(RPC_METHODS.BASH, { command: 'echo must-not-run' }, {
            rpcContext: { machineAdmission: { ...context.machineAdmission, [field]: 'different-target' },
                verifyMachineAdmissionCurrent: context.verifyMachineAdmissionCurrent, callerAuthority: context.authority },
        })).resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
    });

    it.skipIf(process.platform === 'win32')('retains a command failure and its output as Action failure details', async () => {
        const { deps, context, machineId } = await createLocalCommandDeps();
        await expect(deps.machineCommandRun!({ command: 'printf partial; printf refused >&2; exit 7' }, {
            ...context,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: process.cwd() } },
        })).resolves.toMatchObject({ ok: false, errorCode: 'command_failed', details: { exitCode: 7, stdout: 'partial', stderr: 'refused' } });
    });

    it.skipIf(process.platform === 'win32').each(['before', 'after', 'manual'] as const)(
        'settles a definitive shell failure for a %s check while retaining ordinary Workflow recovery', async phase => {
            const { deps, context, machineId } = await createLocalCommandDeps();
            const directory = await realpath(process.cwd());
            const projectWorkspace = { machineId, directory, checkoutRootPath: await realpath('../..') };
            const store = createInMemoryWorkflowCoordinatorStore();
            const coordinator = createTestWorkflowCoordinator({ store,
                resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace,
                    scm: createGitWorkflowWorkspaceTestDependencies() }),
                executeStep: async () => { throw new Error('Shell checks have no Agent step'); },
                action: { executor: createActionExecutor(deps),
                    buildContext: async () => ({ ...context, authority: 'account_automation', bypassApprovals: true,
                        externalActionTarget: { kind: 'machine', machineId, project: projectWorkspace } }),
                    observeRun: async () => { throw new Error('A finite command has no child Run'); } },
            });
            const automationCause = phase === 'manual' ? undefined : AutomationRunCauseSchema.parse({
                kind: 'trigger', triggerId: 'shell-check', triggerRevision: 1, triggerKind: 'action',
                occurrenceKey: 'A'.repeat(43), occurredAt: 1,
                evidence: { actionId: 'deployments.deploy', requestId: 'original-action', phase,
                    ...(phase === 'after' ? { status: 'succeeded' } : {}), machineId },
            });
            const run = { runId: 'shell-check-run',
                definition: { version: 1 as const, inputs: [], defaults: {}, blocks: [{ kind: 'action' as const,
                    id: 'check', actionId: 'machines.command.run', input: {
                        command: { kind: 'literal' as const, value: 'printf partial; printf refused >&2; exit 7' },
                    } }] }, inputs: {}, executionTarget: { kind: 'session' as const },
                authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
                ...(automationCause ? { automationCause } : {}),
            };
            const expected = { state: phase === 'before' ? 'failed' : 'interrupted', reason: 'command_failed' };
            expect(await coordinator.run(run)).toEqual(expected);
            expect(store.list().find(row => row.blockId === 'check')).toMatchObject({ lifecycle: 'failed',
                reason: 'command_failed', result: { exitCode: 7, stdout: 'partial', stderr: 'refused' } });
            // Reconstruction must reach the same settlement from the retained leaf.
            expect(await coordinator.run(run)).toEqual(expected);
        },
    );

    it('refuses an incomplete or mismatched machine workspace before running anything', async () => {
        const { deps, context, machineId } = await createLocalCommandDeps();
        await expect(deps.machineCommandRun!({ command: 'unused' }, { surface: 'cli', authority: 'present_user' }))
            .resolves.toMatchObject({ ok: false, errorCode: 'command_target_required' });
        await expect(deps.machineCommandRun!({ command: 'unused' }, { ...context,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId: 'other', directory: process.cwd() } },
        })).resolves.toMatchObject({ ok: false, errorCode: 'command_target_required' });
        await expect(deps.machineCommandRun!({ command: 'unused' }, { ...context, serverId: 'other',
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: process.cwd() } },
        })).resolves.toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    });

    it.each([
        ['a caller without a signature', undefined],
        ['a signed call that isn\'t a step of a Run made for this computer', {}],
    ])('runs nothing in a start folder that came with %s', async (_, signed) => {
        const { deps, context, machineId } = await createLocalCommandDeps();
        // Only the signature's kind is read before the refusal; nothing here reaches the Home.
        const authorization = signed && { binding: { authentication: { kind: 'account', tokenEpoch: 0 }, ...signed } } as never;
        await expect(deps.machineCommandRun!({ command: 'unused' }, { ...context,
            ...(authorization ? { externalActionExecutionAuthorization: authorization } : {}),
            externalActionTarget: { kind: 'machine', machineId }, workflowStartProject: { machineId, directory: process.cwd() },
        })).resolves.toMatchObject({ ok: false, errorCode: 'command_target_required' });
    });

    it('runs a step of a Run made for this computer only in a folder of this computer that its host added', async () => {
        const { deps, context, machineId } = await createLocalCommandDeps();
        const step = { ...context, externalActionExecutionAuthorization: { binding: { authentication: { kind: 'account', tokenEpoch: 0 },
            enrolledWorkflowRunStep: { runId: 'run', creationKey: 'workflow:run:step' } } } as never };
        const here = { machineId, directory: process.cwd() };
        for (const [target, workflowStartProject] of [
            [{ kind: 'machine' as const, machineId }, undefined],
            [{ kind: 'machine' as const, machineId }, { ...here, machineId: 'other' }],
            // A folder in the target didn't come from the Run.
            [{ kind: 'machine' as const, machineId, project: here }, undefined],
        ] as const) {
            await expect(deps.machineCommandRun!({ command: 'unused' }, { ...step, externalActionTarget: target, workflowStartProject }))
                .resolves.toMatchObject({ ok: false, errorCode: 'command_target_required' });
        }
    });

    it('runs nothing on a signature for another Action, although the computer admitted the step', async () => {
        const { deps, context, machineId } = await createLocalCommandDeps();
        const admitted = context.machineAdmission;
        await expect(deps.machineCommandRun!({ command: 'unused' }, { ...context,
            externalActionExecutionAuthorization: { token: 'signed', binding: { actionId: 'projects.sources.list', authentication: { kind: 'account', tokenEpoch: 0 },
                accountId: admitted.actorAccountId, custodianAccountId: admitted.custodianAccountId, machineId, installationId: admitted.installationId,
                target: { kind: 'machine', machineId }, enrolledWorkflowRunStep: { runId: 'run', creationKey: 'workflow:run:step' } } } as never,
            externalActionTarget: { kind: 'machine', machineId }, workflowStartProject: { machineId, directory: process.cwd() },
        })).rejects.toMatchObject({ code: 'not_authenticated' });
    });

    it('refuses an unauthenticated foreign machine rather than executing on the local machine', async () => {
        const { deps, context } = await createLocalCommandDeps();
        await expect(deps.machineCommandRun!({ command: 'unused' }, { ...context,
            externalActionTarget: { kind: 'machine', machineId: 'other', project: { machineId: 'other', directory: process.cwd() } },
        })).resolves.toMatchObject({ ok: false, errorCode: 'command_transport_unavailable' });
    });

    it('retains a typed native refusal instead of reporting an empty failed command', async () => {
        // Machine RPC is the boundary; keep the real command Action adapter.
        const machineRpc = await import('@/session/transport/rpc/machineRpc');
        vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ success: false,
            errorCode: 'agent_isolation_unavailable', error: 'Requester execution protection is unavailable' });
        const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
        const deps = createCliActionDeps({ token: 'token', credentials, sessionId: 'cli-global', serverId: 'home',
            serverHttpBaseUrl: 'https://home.invalid', mode: 'plain', ctx: null });
        await expect(deps.machineCommandRun!({ command: 'must not execute' }, { surface: 'cli', authority: 'present_user', serverId: 'home',
            externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
        })).resolves.toMatchObject({ ok: false, errorCode: 'agent_isolation_unavailable' });
    });

    it('uses the existing machine RPC lifetime without a subordinate acknowledgement deadline', async () => {
        // The remote machine transport is a network boundary; local command tests above keep its internal exec owner real.
        const machineRpc = await import('@/session/transport/rpc/machineRpc');
        const rpc = vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue({ success: true, exitCode: 0, stdout: 'finished', stderr: '' });
        try {
            const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
            const deps = createCliActionDeps({ token: 'token', credentials, sessionId: 'cli-global', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', mode: 'plain', ctx: null });
            const signal = new AbortController().signal;
            await expect(deps.machineCommandRun!({ command: 'fixed command', stdin: { phase: 'before', value: '$(printf injected)' }, env: { VALUE: 'data' } }, { surface: 'cli', authority: 'present_user', serverId: 'home', signal,
                externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
            })).resolves.toEqual({ exitCode: 0, stdout: 'finished', stderr: '' });
            expect(rpc).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'run-machine', method: RPC_METHODS.BASH,
                request: { command: 'fixed command', stdin: JSON.stringify({ phase: 'before', value: '$(printf injected)' }),
                    env: { VALUE: 'data' }, cwd: '/workspace', cwdMode: 'explicit', timeout: 0 }, timeoutMs: null, signal }));
            rpc.mockResolvedValueOnce({ success: false, exitCode: 0, stdout: 'partial', stderr: '', error: 'Command timed out' });
            await expect(deps.machineCommandRun!({ command: 'fixed command' }, { surface: 'cli', authority: 'present_user', serverId: 'home',
                externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
            })).resolves.toMatchObject({ ok: false, errorCode: 'command_failed', details: { exitCode: 0, stdout: 'partial', stderr: '' } });
            rpc.mockResolvedValueOnce({ success: true, exitCode: 0, stdout: '', stderr: '' });
            await expect(deps.machineCommandRun!({ command: 'fixed command' }, { surface: 'cli', authority: 'present_user', serverId: 'home',
                externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
            })).resolves.toEqual({ exitCode: 0, stdout: '', stderr: '' });
            rpc.mockResolvedValueOnce({ success: false, error: 'Path is not authorized' });
            await expect(deps.machineCommandRun!({ command: 'fixed command' }, { surface: 'cli', authority: 'present_user', serverId: 'home',
                externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
            })).resolves.toMatchObject({ ok: false, errorCode: 'command_failed', details: { exitCode: -1, stdout: '', stderr: '' } });
            // D1-FD1: forward successExitCodes and preserve accepted nonzero exits as success.
            rpc.mockResolvedValueOnce({ success: false, exitCode: 1, stdout: 'diff found', stderr: '', error: 'Command failed' });
            await expect(deps.machineCommandRun!({ command: 'git diff --exit-code', successExitCodes: [0, 1] }, {
                surface: 'cli', authority: 'present_user', serverId: 'home',
                externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
            })).resolves.toEqual({ exitCode: 1, stdout: 'diff found', stderr: '' });
            expect(rpc).toHaveBeenLastCalledWith(expect.objectContaining({
                machineId: 'run-machine',
                method: RPC_METHODS.BASH,
                request: expect.objectContaining({ command: 'git diff --exit-code', successExitCodes: [0, 1] }),
            }));
            rpc.mockResolvedValueOnce({ success: false, exitCode: 2, stdout: '', stderr: 'fatal', error: 'Command failed' });
            await expect(deps.machineCommandRun!({ command: 'git diff --exit-code', successExitCodes: [0, 1] }, {
                surface: 'cli', authority: 'present_user', serverId: 'home',
                externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
            })).resolves.toMatchObject({ ok: false, errorCode: 'command_failed', details: { exitCode: 2 } });
        } finally {
            rpc.mockRestore();
        }
    });

    it.each([null,
        { success: true, exitCode: 0, stdout: 17, stderr: '' },
        { success: true, exitCode: 0, stdout: null, stderr: '' },
        { success: true, exitCode: 0, stdout: '', stderr: null },
        { success: true, exitCode: 0, stdout: '' },
        { success: true, exitCode: 0 },
    ])(
        'keeps a malformed post-execution response uncertain (%j)', async (response) => {
            // The RPC can answer malformed data after executing the command; uncertainty belongs to the existing Action failure owner.
            const machineRpc = await import('@/session/transport/rpc/machineRpc');
            const rpc = vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue(response);
            try {
                const credentials = { token: 'token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
                const deps = createCliActionDeps({ token: 'token', credentials, sessionId: 'cli-global', serverId: 'home', serverHttpBaseUrl: 'https://home.invalid', mode: 'plain', ctx: null });
                await expect(deps.machineCommandRun!({ command: 'already executed' }, { surface: 'cli', authority: 'present_user', serverId: 'home',
                    externalActionTarget: { kind: 'machine', machineId: 'run-machine', project: { machineId: 'run-machine', directory: '/workspace' } },
                })).resolves.toMatchObject({ ok: false, errorCode: 'action_failed' });
            } finally {
                rpc.mockRestore();
            }
        },
    );
});
