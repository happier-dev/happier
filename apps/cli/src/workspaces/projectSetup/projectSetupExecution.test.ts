import { getHostWorktreePortsOwner } from '@/workspaces/execution/worktreePorts';
import { createProjectDotenvPreparation } from './projectDotenv';
import { prepareProjectLaunchEnvironment } from './projectLaunchEnvironment';
import axios from 'axios';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { prepareProjectOpenReceiptPersistence } from '@/daemon/actionOperations/projectOpenReceiptPersistence';
import type { ActionOperationOwnerUpdate } from '@/daemon/actionOperations/actionOperationTypes';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import type { PtyProcess, PtyProvider, PtySpawnParams, PtyExitEvent } from '@/terminal/pty/provider';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createProjectSetupSuccessStore } from './projectSetupSuccess';
import { reviewProjectSetupEffect, type ProjectSetupPreparationInput } from './projectSetupPreparation';
import { assertReviewedProjectDefinitionInputs, executeProjectSetup, projectBaseEnvironment, type ProjectSetupExecutionInput } from './projectSetupExecution';
import { createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import { currentWorkspaceSource, runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { ProjectCommandAttachmentV1Schema } from '@happier-dev/protocol/actions/operations/v1';

import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createActionPurposeBindingAdmission } from '@/daemon/connectedServices/purposeBindings/teamDirectMaterialAdmission';
import { prepareFiniteConnectedAccountProcessEnvironment } from '@/daemon/connectedServices/materialize/processConnectedAccountEnvironment';
// Entry callers cannot supply consent carried by an already admitted executor.
expectTypeOf<ProjectSetupPreparationInput>().not.toHaveProperty('admittedConsent');
expectTypeOf<ProjectSetupExecutionInput['preparation']>().not.toHaveProperty('admittedConsent');

// The OS PTY and process-tree stop are system boundaries. Preparation, trust,
// completion storage and terminal custody stay real.
class ObservedPty implements PtyProcess {
    readonly pid = 12345;
    readonly ownedProcessGroupId = 12345;
    private readonly exits = new Set<(event: PtyExitEvent) => void>();
    write() { throw new Error('finite command must not use interactive input'); }
    resize() {}
    kill() {}
    onData() { return { dispose() {} }; }
    onExit(listener: (event: PtyExitEvent) => void) { this.exits.add(listener); return { dispose: () => this.exits.delete(listener) }; }
    exit(exitCode: number) { for (const listener of this.exits) listener({ exitCode, signal: 0 }); }
}

describe('finite Project setup execution', () => {
    const roots: string[] = [];
    const managers: Array<ReturnType<typeof createTerminalPtySessionManager>> = [];
    afterEach(async () => {
        managers.splice(0).forEach(manager => manager.dispose());
        vi.restoreAllMocks();
        await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
    });

    async function fixture(commands: string[], teardown: string[] = []) {
        const root = await mkdtemp(join(tmpdir(), 'happier-finite-setup-'));
        roots.push(root);
        await mkdir(join(root, '.happier'));
        const manifest = { version: 1, workspace: { setup: commands.map(command => ({ kind: 'command', command })), teardown: teardown.map(command => ({ kind: 'command', command })) } };
        await writeFile(join(root, '.happier/project.json'), JSON.stringify(manifest));
        const workspace = { id: 'workspace', serverId: 'home', machineId: 'machine', rootPath: root, projectKey: 'project', createdAtMs: 1 };
        const preparation: ProjectSetupPreparationInput = {
            acceptedSetup: { kind: 'ready' },
            workspace, projectAssociation: { workspace, project: { serverId: 'home', projectId: 'project' } },
            requester: { credentials: { token: 'requester', encryption: null }, serverHttpBaseUrl: 'https://requester.example' },
            purpose: 'setup', platform: { os: 'linux', arch: 'x64' }, successHomeDir: join(root, 'completed'),
            nativeIo: { resolveTool: async () => null },
        };
        const review = await reviewProjectSetupEffect(preparation);
        if (review.kind !== 'reviewed') throw new Error(review.code);
        let trustDigest: string | null = review.plan.reviewedEffectDigest;
        vi.spyOn(axios, 'get').mockImplementation(async (_url, options) => {
            expect(options?.headers?.Authorization).toBe('Bearer requester');
            return { status: 200, data: { mode: 'plain', updatedAt: 1, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null } };
        });
        vi.spyOn(axios, 'post').mockImplementation(async (_url, _body, options) => {
            expect(options?.headers?.Authorization).toBe('Bearer requester');
            return { status: 200, data: trustDigest === null ? { status: 'absent' } : { status: 'present', revision: 1, content: { t: 'plain', v: {
                project: preparation.projectAssociation.project, reviewedEffectDigest: trustDigest, approvedAtMs: 1,
            } } } };
        });
        const spawned: Array<{ launch: PtySpawnParams; pty: ObservedPty }> = [];
        const ptyProvider: PtyProvider = { spawn(launch) { const pty = new ObservedPty(); spawned.push({ launch, pty }); return pty; } };
        let stopped = 0;
        let stopUnconfirmed = false;
        const manager = createTerminalPtySessionManager({ ptyProvider, env: { SHELL: '/bin/bash' },
            probeProcessGroup: () => 'absent',
            stopProcessTree: async () => { stopped++; if (stopUnconfirmed) throw Object.assign(new Error('termination incomplete'), { code: 'plugin_exec_termination_incomplete' }); },
            config: { bufferMaxBytes: 100000, bufferMaxEvents: 1000,
                urlParseBufferLimit: 32768, maxWriteChunkBytes: 16384, defaultCols: 80, defaultRows: 24 },
        });
        managers.push(manager);
        const updates: ActionOperationOwnerUpdate[] = [];
        const store = createProjectSetupSuccessStore({ homeDir: preparation.successHomeDir! });
        const target = { serverId: 'home', machineId: 'machine', workspaceRefId: 'workspace' };
        let invocation = 0;
        const start = (overrides: Partial<typeof preparation> & { skipForInvocation?: boolean } = {},
            executionOverrides: Partial<ProjectSetupExecutionInput> = {}) => {
            const controller = new AbortController();
            const execution = (async () => {
                const outcome = await executeProjectSetup({ preparation: { ...preparation, ...overrides }, requesterAccountId: 'requester-account',
                    operation: { actionRequestId: `operation-${++invocation}`, signal: controller.signal, operationProgress: { update() {} },
                        operationOwnerUpdate: { update: update => updates.push(update) } },
                    terminalSessions: manager, platform: 'linux', hostEnvironment: { SHELL: '/bin/bash', PUBLIC: 'value' },
                    environmentIo: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }),
                    ...executionOverrides });
                return outcome;
            })();
            return { execution, completion: execution.then(outcome => outcome.result), cancel: () => controller.abort() };
        };
        return { root, preparation, plan: review.plan, spawned, updates, store, target, start, manager,
            stopped: () => stopped, unconfirmedStop: () => { stopUnconfirmed = true; }, trust: (digest: string | null) => { trustDigest = digest; } };
    }

    it('composes private defaults and assigned ports beneath deliberate config while excluding plaintext secret inheritance', async () => {
        const f = await fixture([]);
        await writeFile(join(f.root, '.env'), 'DATABASE_URL=private-dotenv-sentinel\nPORT=3000\n');
        const requirements = [{ name: 'TOKEN', kind: 'secret' as const, required: true },
            { name: 'DATABASE_URL', kind: 'config' as const, required: true }, { name: 'PORT', kind: 'config' as const, required: false }];
        const prepared = await prepareProjectLaunchEnvironment({ workspace: f.plan.workspace, requirements,
            originalEnvironment: { TOKEN: 'must-not-inherit', PORT: 'host', HAPPIER_WORKTREE_PORT: 'stale', KEEP: 'host' },
            runtimeEnvironment: { HAPPIER_WORKTREE_PORT: '42000', PORT: '42000' }, projectEnvironment: { PORT: '43000', CUSTOM: '$literal' } });
        if (prepared.kind !== 'prepared') throw new Error(prepared.code);
        const plan = { ...f.plan,
            preparedLaunchInput: prepared.launchInput,
        };
        expect(projectBaseEnvironment({ hostEnvironment: { TOKEN: 'late-secret', PORT: 'late-host' } }, plan))
            .toEqual({ PORT: '43000', HAPPIER_WORKTREE_PORT: '42000', KEEP: 'host', DATABASE_URL: 'private-dotenv-sentinel', CUSTOM: '$literal' });
        expect(JSON.stringify(plan.reviewedEffect)).not.toContain('private-dotenv-sentinel');
    });

    it('consumes prepared service replacements without recomposing their original host or private inputs', async () => {
        const f = await fixture([]);
        const plan = { ...f.plan, privateConfigEnvironment: { URL: 'original-private' },
            preparedLaunchInput: { environment: { URL: 'prepared-proxy', PORT: '42000' },
                originalEnvironment: { URL: 'original-host' }, provenance: [], serviceDiagnostics: [] } };
        expect(projectBaseEnvironment({ hostEnvironment: { URL: 'original-host', UNREVIEWED: 'absent' } }, plan))
            .toEqual({ URL: 'prepared-proxy', PORT: '42000' });
    });

    it('assigns runtime ports before required config readiness and consumes the retained private snapshot at setup launch', async () => {
        const f = await fixture(['echo setup']);
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1,
            workspace: { setup: [{ kind: 'command', command: 'echo setup' }], teardown: [] },
            worktreePorts: { enabled: true, slots: 1 }, environmentVariables: [
                { name: 'HAPPIER_WORKTREE_PORT', kind: 'config', required: true },
                { name: 'PRIVATE_CONFIG', kind: 'config', required: true },
            ] }));
        await writeFile(join(f.root, '.env.local'), 'PRIVATE_CONFIG=retained-private-sentinel\n');
        const originalEnvironment = { SHELL: '/bin/bash', KEEP: 'captured-host', REMOVE: 'remove-me' };
        const dotenvPreparation = createProjectDotenvPreparation(f.root, originalEnvironment);
        const review = await reviewProjectSetupEffect({ ...f.preparation, originalEnvironment, dotenvPreparation,
            runtimeEnvironment: { HAPPIER_WORKTREE_PORT: '42000', PORT: '42000' } });
        if (review.kind !== 'reviewed') throw new Error(review.code);
        f.trust(review.plan.reviewedEffectDigest);
        await writeFile(join(f.root, '.env.local'), 'PRIVATE_CONFIG=late-file-must-not-win\n');
        const run = f.start({ originalEnvironment, dotenvPreparation, invocationEnvironment: { REMOVE: undefined } });
        let settled = false;
        void run.completion.finally(() => { settled = true; });
        try {
            await expect.poll(() => f.spawned.length || settled).toBeTruthy();
            expect(f.spawned).toHaveLength(1);
            const env = f.spawned[0]!.launch.options.env;
            expect(env).toMatchObject({ KEEP: 'captured-host', PRIVATE_CONFIG: 'retained-private-sentinel' });
            expect(Number(env?.HAPPIER_WORKTREE_PORT)).toBeGreaterThan(0);
            expect(env?.PORT).toBe(env?.HAPPIER_WORKTREE_PORT);
            expect(env).not.toHaveProperty('REMOVE');
            f.spawned[0]!.pty.exit(0);
            expect(await run.completion).toMatchObject({ ok: true });
        } finally {
            for (const child of f.spawned) child.pty.exit(0);
            await getHostWorktreePortsOwner().release({ rootPath: f.root });
        }
    });

    it('reads one set of workspace facts when review and the native adapter echo the same file', async () => {
        const f = await fixture([]);
        const content = 'reviewed configuration';
        const file = 'setup.config';
        await writeFile(join(f.root, file), content);
        const source = currentWorkspaceSource();
        const readFile = vi.fn(source.readFile);
        const realpath = vi.fn(source.realpath);
        const review = [{ file, digest: createHash('sha256').update(content).digest('hex') }];
        const verify = (adapterContent: string) => runWithWorkspaceSource({ ...source, readFile, realpath },
            () => assertReviewedProjectDefinitionInputs(f.root, review, [{ file, content }, { file, content: adapterContent }]));

        await expect(verify(content)).resolves.toBeUndefined();
        expect(readFile).toHaveBeenCalledTimes(1);
        expect(realpath).toHaveBeenCalledTimes(2);
        await expect(verify('changed during adapter resolution')).rejects.toMatchObject({ code: 'project_setup_effect_changed' });
    });

    it('retains a declared broker refusal at Project setup without spawning a native fallback', async () => {
        const f = await fixture(['gh auth status']);
        const consumer = { pluginId: 'example.github', localId: 'gh' };
        const service = { pluginId: 'example.github', localId: 'account' };
        const purpose = { consumer, purpose: 'cli' };
        const account = createForegroundPurposeOwnerFixture({ consumer, service, purpose: 'cli',
            materializeAccount: async () => { throw new Error('Brokered selection cannot acquire direct credentials'); } });
        await account.store.update(() => ({ v: 1, bindings: [], teamResourceSelections: [{ purpose, teamId: 'team',
            selection: { source: 'team_resource', resourceId: 'resource', deliveryMode: 'brokered' } }] }));
        const work = f.start({}, { produceProcessEnvironment: async (environment, signal) => {
            const admitted = await prepareFiniteConnectedAccountProcessEnvironment({
                runtime: { ...account.owner, owner: account.owner,
                    admitActionPurposeBindings: createActionPurposeBindingAdmission({ activatePurposeBindings: account.owner.activatePurposeBindings }) },
                declarations: [{ consumer, declarations: [], brokeredUnavailableCode: 'github_cli_team_brokered_unavailable', snapshot: {
                    purposes: [purpose], authorizedPurposes: [{ purpose, serviceRefs: [service] }], fileMaterializationPurposes: [],
                    environmentUses: [{ purpose, serviceRefs: [service], environmentKey: 'GH_TOKEN' }],
                } }], subject: { kind: 'action_operation', operationId: 'project-setup', actionId: 'projects.prepare',
                    pluginVersion: '0.3.0', isCurrent: () => true }, signal });
            try { return await admitted.produce(environment, signal); } finally { admitted.dispose(); }
        } });
        await expect(work.completion).resolves.toMatchObject({ ok: false, errorCode: 'github_cli_team_brokered_unavailable',
            details: { details: { reason: 'github_cli_team_brokered_unavailable' } } });
        expect(f.spawned).toHaveLength(0);
    });

    it('refuses trusted setup commands when the held Agent isolation authority is unavailable', async () => {
        const f = await fixture(['echo must-not-run']);
        const run = f.start({}, { agentIsolation: { read: () => ({ enabled: true,
            status: { kind: 'unavailable', code: 'provisioning_unavailable' }, workspaceRoots: [f.root] }) } });
        let settled = false;
        const result = run.completion.then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
        await expect.poll(() => f.spawned.length || settled).toBeTruthy();
        for (const child of f.spawned) child.pty.exit(0);
        expect(await result).toMatchObject({ value: { ok: false, errorCode: 'workspace_exec_isolation_unavailable' } });
        expect(f.spawned).toEqual([]);
    });

    it('keeps invocation skip distinct from completion without any executable work', async () => {
        const f = await fixture(['echo setup']);
        const skipped = await f.start({ skipForInvocation: true }).execution;
        expect(skipped).toMatchObject({ kind: 'no_launch', result: {
            ok: true, result: { kind: 'skippedForInvocation', reviewedEffectDigest: f.plan.reviewedEffectDigest },
        } });
        expect(skipped).not.toHaveProperty('setupSettlement');
        expect(f.spawned).toEqual([]);
        expect(f.updates).toEqual([]);
        expect(await f.store.read(f.target)).toBeNull();
    });

    it('exposes one accepted setup settlement for confirmed processes and none for reused preparation', async () => {
        const f = await fixture(['echo setup']);
        const first = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        f.spawned[0]!.pty.exit(3);
        expect(await first.execution).toMatchObject({ kind: 'process_settled', setupSettlement: {
            workspace: f.preparation.workspace, project: f.preparation.projectAssociation.project,
            operationId: 'operation-1', outcome: 'failed', errorCode: 'project_setup_step_failed',
        } });
        const retry = f.start();
        await expect.poll(() => f.spawned.length).toBe(2);
        f.spawned[1]!.pty.exit(0);
        expect(await retry.execution).toMatchObject({ kind: 'process_settled', setupSettlement: {
            workspace: f.preparation.workspace, project: f.preparation.projectAssociation.project,
            operationId: 'operation-2', outcome: 'finished',
        } });
        expect(await f.start().execution).not.toHaveProperty('setupSettlement');
        expect(f.spawned).toHaveLength(2);
    });

    it('retains the admitted operation Workflow cause in the redacted setup settlement', async () => {
        const f = await fixture(['echo setup']);
        const run = f.start({}, { operation: { signal: new AbortController().signal,
            operationProgress: { update() {} }, operationOwnerUpdate: { update() {} },
            operationAcceptance: { operationId: 'workflow-setup',
                actionId: 'projects.prepare', originRunId: 'admitted-run', accept() {} } } });
        await expect.poll(() => f.spawned.length).toBe(1);
        f.spawned[0]!.pty.exit(0);
        expect(await run.execution).toMatchObject({ kind: 'process_settled', setupSettlement: {
            operationId: 'workflow-setup', outcome: 'finished', originRunId: 'admitted-run',
        } });
    });

    it('emits no setup settlement for no-launch setup under the 18:47Z owner ruling', async () => {
        const f = await fixture([]);
        expect(await f.start().execution).toMatchObject({ kind: 'no_launch', result: { ok: true } });
        expect(await f.start().execution).not.toHaveProperty('setupSettlement');
        expect(await f.store.read(f.target)).toBeNull();
        expect(f.spawned).toEqual([]);
    });

    it('does not classify a settled teardown process as setup settlement', async () => {
        const f = await fixture([], ['echo teardown']);
        const run = f.start({ purpose: 'teardown' });
        await expect.poll(() => f.spawned.length).toBe(1);
        f.spawned[0]!.pty.exit(0);
        expect(await run.execution).toMatchObject({ kind: 'process_settled', result: { ok: true } });
        expect(await run.execution).not.toHaveProperty('setupSettlement');
    });

    it('publishes the qualified attachment before launch and records completion only after every ordered zero exit', async () => {
        const f = await fixture(['echo first', 'echo second']);
        const sourceWorkspace = { serverId: 'source-home', machineId: 'source-machine', workspaceId: 'selected-source', rootPath: '/source' };
        const script = { name: 'checked', source: { kind: 'native', tool: 'make', file: 'Makefile', target: 'check' } } as const;
        const run = f.start({}, { sourceWorkspace, script });
        await expect.poll(() => f.spawned.length).toBe(1);
        expect(f.updates[0]).toMatchObject({ domainRef: { kind: 'projectCommand', sourceWorkspace, script } });
        expect(f.updates[0]?.domainRef).toMatchObject({ steps: [
            { index: 0, source: { kind: 'command', command: 'echo first' }, state: 'pending' },
            { index: 1, source: { kind: 'command', command: 'echo second' }, state: 'pending' },
        ] });
        expect(f.updates[0]?.state).toBeUndefined();
        expect(f.updates[0]?.domainRef).not.toHaveProperty('terminalId');
        expect(f.updates.at(-1)).toMatchObject({ state: 'running', domainRef: { kind: 'projectCommand', purpose: 'setup', serverId: 'home', machineId: 'machine', workspaceRefId: 'workspace', cwd: f.root, terminalId: expect.any(String) } });
        expect(f.updates.at(-1)?.domainRef).not.toHaveProperty('exitCode');
        expect(f.spawned[0]!.launch).toMatchObject({ file: '/bin/bash', args: ['-c', 'echo first'] });
        expect(await f.store.read(f.target)).toBeNull();
        f.spawned[0]!.pty.exit(0);
        await expect.poll(() => f.spawned.length).toBe(2);
        expect(await f.store.read(f.target)).toMatchObject({ confirmedCommandCount: 1 });
        f.spawned[1]!.pty.exit(0);
        expect(await run.completion).toMatchObject({ ok: true, result: { kind: 'success', reviewedEffectDigest: f.plan.reviewedEffectDigest } });
        expect(f.updates.findLast(update => update.progress)?.progress).toMatchObject({ phase: 'setup', current: 2, total: 2 });
        expect(await f.store.matches(f.target, f.plan.successBasis)).toBe(true);
        expect((await run.execution).kind).toBe('process_settled');
        expect(await f.start().completion).toMatchObject({ ok: true, result: { kind: 'success' } });
        expect(f.spawned.length).toBe(2);
        for (const update of f.updates.filter(update => update.domainRef)) {
            expect(update.domainRef).toMatchObject({ sourceWorkspace, script });
        }
        expect(f.updates.at(-1)).toMatchObject({ domainRef: { purpose: 'setup', sourceWorkspace, script, exitCode: 0 } });
        expect(f.updates.at(-1)?.domainRef).toMatchObject({ steps: [
            { index: 0, state: 'succeeded' }, { index: 1, state: 'succeeded' },
        ] });
        expect(ProjectCommandAttachmentV1Schema.parse(f.updates.at(-1)?.domainRef).steps).toMatchObject([
            { index: 0, state: 'succeeded', terminalId: expect.any(String), exitCode: 0 },
            { index: 1, state: 'succeeded', terminalId: expect.any(String), exitCode: 0 },
        ]);
    });

    it.each([1, 3])('reads remembered consent once at admission for %i commands', async commandCount => {
        const f = await fixture(Array.from({ length: commandCount }, (_, step) => `echo step-${step}`));
        const source = currentWorkspaceSource();
        const reads: string[] = [];
        const run = runWithWorkspaceSource({ ...source, readFile: path => {
            reads.push(path);
            return source.readFile(path);
        } }, () => f.start());
        const manifestReads = () => reads.filter(path => path === join(f.root, '.happier/project.json')).length;
        let admissionManifestReads = 0;
        for (let step = 0; step < commandCount; step++) {
            await expect.poll(() => f.spawned.length).toBe(step + 1);
            if (step === 0) admissionManifestReads = manifestReads();
            f.spawned[step]!.pty.exit(0);
        }
        expect(await run.completion).toMatchObject({ ok: true });
        expect(await f.store.matches(f.target, f.plan.successBasis)).toBe(true);
        const grantReads = vi.mocked(axios.post).mock.calls.filter(([url]) => url.endsWith('/read'));
        expect(grantReads).toHaveLength(1);
        expect(admissionManifestReads).toBeGreaterThan(0);
        expect(manifestReads()).toBe(admissionManifestReads);
    });

    it('reads each next literal command input once immediately before launch', async () => {
        const f = await fixture(['echo first', 'node setup.js', 'node setup.js']);
        const inputPath = join(f.root, 'setup.js');
        await writeFile(inputPath, 'console.log("reviewed")');
        const review = await reviewProjectSetupEffect(f.preparation);
        if (review.kind !== 'reviewed') throw new Error(review.code);
        f.trust(review.plan.reviewedEffectDigest);
        const source = currentWorkspaceSource();
        let inputReads = 0;
        const run = runWithWorkspaceSource({ ...source, readFile: path => {
            if (path === inputPath) inputReads++;
            return source.readFile(path);
        } }, () => f.start());
        await expect.poll(() => f.spawned.length).toBe(1);
        const admissionReads = inputReads;
        for (const step of [1, 2]) {
            f.spawned[step - 1]!.pty.exit(0);
            await expect.poll(() => f.spawned.length).toBe(step + 1);
            expect(inputReads - admissionReads).toBe(step);
        }
        f.spawned[2]!.pty.exit(0);
        expect(await run.completion).toMatchObject({ ok: true });
    });

    it('retries only the confirmed suffix after a command fails', async () => {
        const f = await fixture(['echo first', 'echo second']);
        const run = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        f.spawned[0]!.pty.exit(0);
        await expect.poll(() => f.spawned.length).toBe(2);
        f.spawned[1]!.pty.exit(7);
        expect(await run.completion).toMatchObject({ ok: false, errorCode: 'project_setup_step_failed' });
        expect(await f.store.matches(f.target, f.plan.successBasis)).toBe(false);

        const retry = f.start();
        await expect.poll(() => f.spawned.length).toBe(3);
        const retriedCommand = f.spawned[2]!.launch.args;
        retry.cancel();
        f.spawned[2]!.pty.exit(0);
        await retry.completion;
        expect(retriedCommand).toEqual(['-c', 'echo second']);
    });

    it('settles a tracked setup when its process exits but the checkpoint cannot be confirmed', async () => {
        const f = await fixture(['echo effect']);
        const admission = createProjectWorkerAdmission({ machineId: f.target.machineId, admissionDrain: createDaemonAdmissionDrain(),
            readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, metadataVersion: 1, source: 'stored' }),
        });
        const scope = { accountId: 'requester-account', machineId: f.target.machineId };
        const persistence = { directory: join(f.root, 'receipts'), keyPath: join(f.root, 'receipt-key'),
            accountId: scope.accountId, machineId: scope.machineId };
        const operations = createActionOperationStore({ projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence(persistence) });
        const spec = getActionSpec('projects.prepare');
        const runner = createActionOperationRunner({ store: operations, generateOperationId: () => 'setup',
            resolveAction: () => ({ actionId: spec.id, title: spec.title, operation: spec.operation }),
        });
        const setupStarted = Promise.withResolvers<ReturnType<typeof f.start>>();
        const request = { workspaceRefId: f.target.workspaceRefId, signal: new AbortController().signal, accept() {} };
        const first = runner.observe({ actionId: spec.id, scope, requestId: 'setup-request', response: 'terminal',
            execute: context => admission.execute({ ...request, operationId: 'setup', signal: context.signal, run: () => {
                const run = f.start({}, { sourceWorkspace: { serverId: f.target.serverId, machineId: scope.machineId,
                    workspaceId: f.target.workspaceRefId, rootPath: f.root },
                    operation: { actionRequestId: context.actionRequestId, signal: context.signal,
                        operationProgress: { update: context.updateProgress }, operationOwnerUpdate: { update: context.publishOwnerUpdate },
                        operationAcceptance: context.operationAcceptance,
                    } });
                setupStarted.resolve(run);
                return run.execution;
            } }),
        });
        const run = await setupStarted.promise;
        await expect.poll(() => f.spawned.length).toBe(1);

        const nextAccepted = Promise.withResolvers<void>();
        let nextStarted = false;
        const next = admission.execute({ ...request, operationId: 'next', accept: () => nextAccepted.resolve(),
            run: async () => {
                nextStarted = true;
                return { kind: 'no_launch', result: { ok: true, result: 'next worker ran' } };
            },
        });
        await nextAccepted.promise;
        expect(await admission.load()).toMatchObject({ running: 1, queued: 1 });
        await mkdir(f.preparation.successHomeDir!, { recursive: true });
        await writeFile(join(f.preparation.successHomeDir!, 'project-setup'), 'blocked storage');

        f.spawned[0]!.pty.exit(0);
        const settled = await run.execution;
        expect(settled.kind).toBe('process_settled');
        expect(settled.result).toMatchObject({ ok: false, errorCode: 'project_setup_success_unavailable' });
        expect(settled).not.toHaveProperty('setupSettlement');
        expect(f.spawned).toHaveLength(1);
        await expect.poll(() => nextStarted).toBe(true);
        await expect(first).resolves.toEqual(settled.result);
        const published = operations.get(scope, 'setup');
        const cancel = runner.cancel(scope, 'setup');
        const reopened = createActionOperationStore({ projectOpenReceiptPersistence: await prepareProjectOpenReceiptPersistence(persistence) });
        const recovered = reopened.get(scope, 'setup');
        expect(published?.state).toBe('failed');
        expect(published?.settledAt).toEqual(expect.any(Number));
        expect(published).toMatchObject({
            domainRef: { kind: 'projectCommand', purpose: 'setup', steps: [expect.objectContaining({ state: 'succeeded' })] },
            error: { errorCode: 'project_setup_success_unavailable' },
        });
        expect(cancel.kind).toBe('already_settled');
        expect(recovered).toEqual(published);
        await expect(next).resolves.toEqual({ ok: true, result: 'next worker ran' });
        expect(await admission.load()).toMatchObject({ running: 0, queued: 0 });
    });

    it('finishes admitted commands after consent withdrawal and refuses the next invocation needing setup', async () => {
        const f = await fixture(['echo first', 'echo second']);
        const run = f.start();
        let settled = false;
        const completion = run.completion.finally(() => { settled = true; });
        await expect.poll(() => f.spawned.length).toBe(1);
        f.trust(null);
        f.spawned[0]!.pty.exit(0);
        await expect.poll(() => f.spawned.length === 2 || settled).toBe(true);
        f.spawned[1]?.pty.exit(0);
        expect(await completion).toMatchObject({ ok: true, result: { kind: 'success' } });
        expect(await f.store.matches(f.target, f.plan.successBasis)).toBe(true);
        // A completed target has no setup effects to authorize. Invalidate its
        // completion to exercise the next invocation that needs executable work.
        await f.store.invalidate(f.target);
        expect(await f.start().completion).toMatchObject({ ok: false, errorCode: 'project_setup_consent_required' });
        expect(f.spawned).toHaveLength(2);
    });

    it('invalidates prior completion before a failing explicit teardown and never launches its second step', async () => {
        const f = await fixture(['echo setup'], ['echo teardown', 'echo must-not-run']);
        await f.store.recordCompletion(f.target, { v: 1, workspaceRefId: 'workspace', completedAtMs: 1, ...f.plan.successBasis });
        const review = await reviewProjectSetupEffect({ ...f.preparation, purpose: 'teardown' });
        if (review.kind !== 'reviewed') throw new Error(review.code);
        f.trust(review.plan.reviewedEffectDigest);
        const run = f.start({ purpose: 'teardown' });
        await expect.poll(() => f.spawned.length).toBe(1);
        expect(await f.store.read(f.target)).toBeNull();
        f.spawned[0]!.pty.exit(7);
        expect(await run.completion).toMatchObject({ ok: false, errorCode: 'project_setup_step_failed', details: { exitCode: 7, step: 0 } });
        expect(f.updates.at(-1)).toMatchObject({ domainRef: { purpose: 'teardown', exitCode: 7 } });
        expect(f.updates.at(-1)?.domainRef).not.toHaveProperty('script');
        expect(f.spawned.length).toBe(1);
        expect(await f.store.read(f.target)).toBeNull();
    });

    it('invalidates completion on explicit teardown even when no teardown hooks are declared', async () => {
        const f = await fixture(['echo setup']);
        await f.store.recordCompletion(f.target, { v: 1, workspaceRefId: 'workspace', completedAtMs: 1, ...f.plan.successBasis });
        expect(await f.start({ purpose: 'teardown' }).execution).toMatchObject({ kind: 'no_launch', result: {
            ok: true, result: { kind: 'notRequired' },
        } });
        expect(await f.store.read(f.target)).toBeNull();
        expect(f.spawned).toEqual([]);
    });

    it('keeps cancellation pending until observed exit and preserves output attachment without success', async () => {
        const f = await fixture(['echo first', 'echo second']);
        const run = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        run.cancel();
        await expect.poll(() => f.stopped()).toBe(1);
        expect(f.updates.at(-1)?.state).not.toBe('cancelled');
        expect(await f.store.read(f.target)).toBeNull();
        f.spawned[0]!.pty.exit(0);
        expect(await run.completion).toMatchObject({ ok: false, errorCode: 'cancelled' });
        expect(f.spawned.length).toBe(1);
        expect((await run.execution).kind).toBe('process_settled');
        expect(f.updates.at(-1)).toMatchObject({ domainRef: { terminalId: expect.any(String) } });
    });

    it('refuses changed inputs before the next command even with admitted consent', async () => {
        const f = await fixture(['echo first', 'node second.js']);
        await writeFile(join(f.root, 'second.js'), 'console.log("reviewed")');
        const review = await reviewProjectSetupEffect(f.preparation);
        if (review.kind !== 'reviewed') throw new Error(review.code);
        f.trust(review.plan.reviewedEffectDigest);
        const run = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        await writeFile(join(f.root, 'second.js'), 'console.log("changed")');
        f.spawned[0]!.pty.exit(0);
        expect(await run.completion).toMatchObject({ ok: false, errorCode: 'project_setup_effect_changed' });
        expect(f.spawned).toHaveLength(1);
        expect(await f.store.read(f.target)).toMatchObject({ confirmedCommandCount: 1 });
    });

    it('records the admitted completion without a final review and requires review for new bytes next time', async () => {
        const f = await fixture(['echo setup']);
        const run = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1, workspace: { setup: [{ kind: 'command', command: 'echo changed' }] } }));
        f.spawned[0]!.pty.exit(0);
        expect(await run.completion).toMatchObject({ ok: true, result: { kind: 'success', reviewedEffectDigest: f.plan.reviewedEffectDigest } });
        expect(await f.store.matches(f.target, f.plan.successBasis)).toBe(true);
        const pending = await executeProjectSetup({ preparation: f.preparation, requesterAccountId: 'requester-account',
            operation: { signal: new AbortController().signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
            terminalSessions: managers[0]!, environmentIo: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }) });
        expect(pending).toMatchObject({ kind: 'no_launch', result: { ok: false, errorCode: 'project_setup_consent_required', details: { kind: 'pendingApproval' } } });
        expect(JSON.stringify(pending)).not.toContain('secretEnvironment');
        expect(f.spawned.length).toBe(1);
        expect(await executeProjectSetup({ preparation: { ...f.preparation, skipForInvocation: true }, requesterAccountId: 'requester-account',
            operation: { signal: new AbortController().signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } },
            terminalSessions: managers[0]!, environmentIo: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }) }))
            .toMatchObject({ kind: 'no_launch', result: { ok: true, result: { kind: 'skippedForInvocation' } } });
        expect(await f.store.matches(f.target, f.plan.successBasis)).toBe(true);
        const review = await reviewProjectSetupEffect(f.preparation);
        if (review.kind !== 'reviewed') throw new Error(review.code);
        f.trust(review.plan.reviewedEffectDigest);
        const next = f.start();
        await expect.poll(() => f.spawned.length).toBe(2);
        expect(f.spawned[1]!.launch.args).toEqual(['-c', 'echo changed']);
        f.spawned[1]!.pty.exit(0);
        expect(await next.completion).toMatchObject({ ok: true });
        expect(await f.store.matches(f.target, review.plan.successBasis)).toBe(true);
    });

    it('reports lost exit observation as uncertain, preserving no completion and never replaying', async () => {
        const f = await fixture(['echo first', 'echo second']);
        const run = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        f.manager.dispose();
        expect(await run.execution).toMatchObject({ kind: 'outcome_uncertain', result: { ok: false, errorCode: 'outcome_uncertain' } });
        expect(await run.execution).not.toHaveProperty('setupSettlement');
        expect(await f.store.read(f.target)).toBeNull();
        expect(f.spawned.length).toBe(1);
    });

    it('publishes unconfirmed tree stop without treating root exit as completed cancellation', async () => {
        const f = await fixture(['echo setup']);
        const run = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        f.unconfirmedStop();
        run.cancel();
        await expect.poll(() => f.stopped()).toBe(1);
        await expect.poll(() => f.updates.at(-1)).toMatchObject({ observation: { kind: 'stop_unconfirmed' } });
        f.spawned[0]!.pty.exit(0);
        expect(await f.store.read(f.target)).toBeNull();
        f.manager.dispose();
        expect(await run.execution).toMatchObject({ kind: 'outcome_uncertain', result: { ok: false, errorCode: 'stop_unconfirmed' } });
        expect(await run.execution).not.toHaveProperty('setupSettlement');
    });

    it('launches an unchanged Latin-1 Makefile and refuses a later byte change', async () => {
        const f = await fixture([]);
        const makefile = join(f.root, 'Makefile');
        const definition = '# café\nprepare:\n\tprintf prepare\nsetup:\n\tprintf setup\n';
        await writeFile(makefile, Buffer.from(definition, 'latin1'));
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1, workspace: { setup: [
            { kind: 'native', tool: 'make', file: 'Makefile', target: 'prepare' },
            { kind: 'native', tool: 'make', file: 'Makefile', target: 'setup' },
        ] } }));
        const nativeIo = { resolveTool: async () => ({ executablePath: '/managed/make', version: '1' }) };
        const review = await reviewProjectSetupEffect({ ...f.preparation, nativeIo });
        if (review.kind !== 'reviewed') throw new Error(review.code);
        f.trust(review.plan.reviewedEffectDigest);

        const run = f.start({ nativeIo });
        let result: Awaited<typeof run.completion> | undefined;
        void run.completion.then(outcome => { result = outcome; });
        await expect.poll(() => result ?? f.spawned[0]?.launch.args)
            .toEqual(['-f', makefile, 'prepare']);

        // Both comment bytes decode to the same replacement character in UTF-8.
        await writeFile(makefile, Buffer.from(definition.replace('é', 'è'), 'latin1'));
        f.spawned[0]!.pty.exit(0);
        await expect(run.completion).resolves.toMatchObject({ ok: false, errorCode: 'project_setup_effect_changed' });
        expect(f.spawned).toHaveLength(1);
    });

    it('launches native resolver tuples directly and retries only the unconfirmed suffix', async () => {
        const f = await fixture([]);
        const makefile = join(f.root, 'Makefile');
        const sharedInput = join(f.root, 'setup-input.txt');
        await writeFile(sharedInput, 'retained setup configuration');
        await writeFile(makefile, 'prepare:\n\tprintf prepare\nsetup:\n\tprintf setup\n');
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1, workspace: { setupInputs: ['setup-input.txt'], setup: [
            { kind: 'native', tool: 'make', file: 'Makefile', target: 'prepare' },
            { kind: 'native', tool: 'make', file: 'Makefile', target: 'setup' },
        ] } }));
        const nativeIo = { resolveTool: async () => ({ executablePath: '/managed/make', version: '1' }) };
        const reviewed = await reviewProjectSetupEffect({ ...f.preparation, nativeIo });
        if (reviewed.kind !== 'reviewed') throw new Error(reviewed.code);
        f.trust(reviewed.plan.reviewedEffectDigest);
        const source = currentWorkspaceSource();
        const reads: string[] = [];
        const start = () => runWithWorkspaceSource({ ...source, readFile: path => {
            reads.push(path);
            return source.readFile(path);
        } }, () => f.start({ nativeIo }));
        const run = start();
        await expect.poll(() => f.spawned.length).toBe(1);
        const readsAtFirstLaunch = reads.length;
        expect(f.spawned[0]?.launch).toMatchObject({ file: '/managed/make', args: ['-f', makefile, 'prepare'] });
        f.spawned[0]!.pty.exit(0);
        await expect.poll(() => f.spawned.length).toBe(2);
        const stepReads = reads.slice(readsAtFirstLaunch);
        expect({
            shared: stepReads.filter(path => path === sharedInput).length,
            executable: stepReads.filter(path => path === makefile).length,
        }).toEqual({ shared: 1, executable: 1 });
        expect(f.spawned[1]?.launch).toMatchObject({ file: '/managed/make', args: ['-f', makefile, 'setup'] });
        f.spawned[1]!.pty.exit(7);
        expect(await run.completion).toMatchObject({ ok: false, errorCode: 'project_setup_step_failed' });
        expect(await f.store.read(f.target)).toMatchObject({ confirmedCommandCount: 1 });

        const retry = start();
        await expect.poll(() => f.spawned.length).toBe(3);
        expect(f.spawned[2]?.launch).toMatchObject({ file: '/managed/make', args: ['-f', makefile, 'setup'] });
        f.spawned[2]!.pty.exit(0);
        expect(await retry.execution).toMatchObject({ kind: 'process_settled', result: { ok: true } });
        expect(f.spawned).toHaveLength(3);
        expect(vi.mocked(axios.post).mock.calls.filter(([url]) => url.endsWith('/read'))).toHaveLength(2);
        expect(await f.store.matches(f.target, reviewed.plan.successBasis)).toBe(true);
    });

    it('refuses native environment evaluation under the held Agent isolation authority before the helper effect', async () => {
        const f = await fixture([]);
        await writeFile(join(f.root, 'mise.toml'), '[env]\nNATIVE_VALUE = "prepared"\n');
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1,
            toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' } }));
        const nativeIo = { resolveTool: async () => ({ executablePath: process.execPath, version: '2026.10.4' }) };
        const reviewed = await reviewProjectSetupEffect({ ...f.preparation, nativeIo });
        if (reviewed.kind !== 'reviewed') throw new Error(reviewed.code);
        f.trust(reviewed.plan.reviewedEffectDigest);
        const marker = join(f.root, 'must-not-evaluate');
        const agentIsolation = { read: () => ({ enabled: true,
            status: { kind: 'unavailable' as const, code: 'provisioning_unavailable' as const }, workspaceRoots: [f.root] }) };
        const environmentIo = createProjectNativeToolchainIoForHost(Object.assign({ resolveTool: async () => ({
            executablePath: process.execPath, version: '2026.10.4', args: ['-e',
                `require('node:fs').writeFileSync(${JSON.stringify(marker)},'evaluated');process.stdout.write('NATIVE_VALUE=prepared\\0');`, '--'],
        }) }, { agentIsolation }));
        expect(await f.start({ nativeIo }, { environmentIo, agentIsolation }).completion)
            .toMatchObject({ ok: false, errorCode: 'workspace_exec_isolation_unavailable' });
        await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await f.store.read(f.target)).toBeNull();
        expect(f.spawned).toEqual([]);
    });

    it('produces a selected environment even when there are no declared setup steps', async () => {
        const f = await fixture([]);
        await writeFile(join(f.root, 'mise.toml'), '[env]\nNATIVE_VALUE = "prepared"\n');
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1,
            toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' } }));
        const nativeIo = { resolveTool: async () => ({ executablePath: process.execPath, version: '2026.10.4' }) };
        const reviewed = await reviewProjectSetupEffect({ ...f.preparation, nativeIo });
        if (reviewed.kind !== 'reviewed') throw new Error(reviewed.code);
        f.trust(reviewed.plan.reviewedEffectDigest);
        const observedEnvironment = join(f.root, 'native-environment-path');
        const environmentIo = createProjectNativeToolchainIoForHost({ resolveTool: async () => ({
            executablePath: process.execPath, version: '2026.10.4', args: ['-e',
                `require('node:fs').writeFileSync(${JSON.stringify(observedEnvironment)},process.env.MISE_OVERRIDE_CONFIG_FILENAMES);process.stdout.write('NATIVE_VALUE=prepared\\0');`, '--'],
        }) });
        const run = f.start({ nativeIo }, { environmentIo });
        expect(await run.completion).toMatchObject({ ok: true, result: { kind: 'success' } });
        expect(await readFile(observedEnvironment, 'utf8')).toBe(join(f.root, 'mise.toml'));
        expect(await f.store.matches(f.target, reviewed.plan.successBasis)).toBe(true);
        expect(f.spawned).toEqual([]);
    });

    it('rechecks requester admission at the actual built-in person helper after awaited tool resolution', async () => {
        const f = await fixture([]);
        await writeFile(join(f.root, 'mise.toml'), '[env]\nNATIVE_VALUE = "prepared"\n');
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1,
            toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' } }));
        const nativeIo = { resolveTool: async () => ({ executablePath: process.execPath, version: '2026.10.4' }) };
        const reviewed = await reviewProjectSetupEffect({ ...f.preparation, nativeIo });
        if (reviewed.kind !== 'reviewed') throw new Error(reviewed.code);
        f.trust(reviewed.plan.reviewedEffectDigest);
        const marker = join(f.root, 'person-helper-ran');
        let requesterCurrent = true;
        let pauseResolution = false;
        let entered!: () => void;
        let resume!: () => void;
        const paused = new Promise<void>(resolve => { entered = resolve; });
        const resumed = new Promise<void>(resolve => { resume = resolve; });
        // Managed/system tool resolution is the external boundary; native
        // preparation, final launch authorization and process custody stay real.
        const environmentIo = createProjectNativeToolchainIoForHost({ async resolveTool() {
            if (pauseResolution) { entered(); await resumed; }
            return { executablePath: process.execPath, version: '2026.10.4', args: ['-e',
                `require('node:fs').writeFileSync(${JSON.stringify(marker)},'evaluated');process.stdout.write('NATIVE_VALUE=prepared\\0');`, '--'] };
        } });
        const execution: Partial<ProjectSetupExecutionInput> = { environmentIo, executionKind: 'person_break_glass',
            requesterIdentity: { kind: 'owner_person', requester: { serverId: 'home', accountId: 'owner',
                machineId: 'machine', installationId: 'installation' } },
            agentIsolation: { read: () => ({ enabled: true,
                status: { kind: 'unavailable', code: 'provisioning_unavailable' }, workspaceRoots: [f.root] }) },
            async beforeNativeEffect() {
                if (!requesterCurrent) throw Object.assign(new Error('Requester retired'), { code: 'requester_retired' });
            },
        };
        expect(await f.start({ nativeIo }, execution).completion).toMatchObject({ ok: true });
        expect(await readFile(marker, 'utf8')).toBe('evaluated');
        await rm(marker);
        await f.store.invalidate(f.target);
        pauseResolution = true;
        const waiting = f.start({ nativeIo }, execution).completion;
        expect(await Promise.race([paused.then(() => 'paused'), waiting.then(() => 'settled')])).toBe('paused');
        requesterCurrent = false;
        resume();
        expect(await waiting).toMatchObject({ ok: false });
        await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await f.store.read(f.target)).toBeNull();
        expect(f.spawned).toEqual([]);
    });

    it('does not record environment-only completion when reviewed configuration changes during native evaluation', async () => {
        const f = await fixture([]);
        const config = join(f.root, 'mise.toml');
        await writeFile(config, '[env]\nNATIVE_VALUE = "prepared"\n');
        await writeFile(join(f.root, '.happier/project.json'), JSON.stringify({ version: 1,
            toolchain: { kind: 'toolchain', tool: 'mise', configPath: 'mise.toml' } }));
        const nativeIo = { resolveTool: async () => ({ executablePath: process.execPath, version: '2026.10.4' }) };
        const reviewed = await reviewProjectSetupEffect({ ...f.preparation, nativeIo });
        if (reviewed.kind !== 'reviewed') throw new Error(reviewed.code);
        f.trust(reviewed.plan.reviewedEffectDigest);
        const environmentIo = createProjectNativeToolchainIoForHost({ resolveTool: async () => ({
            executablePath: process.execPath, version: '2026.10.4', args: ['-e',
                `require('node:fs').writeFileSync(${JSON.stringify(config)},${JSON.stringify('[env]\nNATIVE_VALUE = "changed"\n')});process.stdout.write('NATIVE_VALUE=prepared\\0');`, '--'],
        }) });
        const run = f.start({ nativeIo }, { environmentIo });
        expect(await run.execution).toMatchObject({ kind: 'no_launch', result: {
            ok: false, errorCode: 'project_setup_effect_changed',
        } });
        expect(await f.store.read(f.target)).toBeNull();
        expect(f.spawned).toEqual([]);
    });


    it('exposes one accepted setup settlement for confirmed processes and none for reused preparation', async () => {
        const f = await fixture(['echo setup']);
        const first = f.start();
        await expect.poll(() => f.spawned.length).toBe(1);
        f.spawned[0]!.pty.exit(3);
        expect(await first.execution).toMatchObject({ kind: 'process_settled', setupSettlement: {
            workspace: f.preparation.workspace, project: f.preparation.projectAssociation.project,
            operationId: 'operation-1', outcome: 'failed', errorCode: 'project_setup_step_failed',
        } });
        const retry = f.start();
        await expect.poll(() => f.spawned.length).toBe(2);
        f.spawned[1]!.pty.exit(0);
        expect(await retry.execution).toMatchObject({ kind: 'process_settled', setupSettlement: {
            workspace: f.preparation.workspace, project: f.preparation.projectAssociation.project,
            operationId: 'operation-2', outcome: 'finished',
        } });
        expect(await f.start().execution).not.toHaveProperty('setupSettlement');
        expect(f.spawned).toHaveLength(2);
    });

    it('emits no setup settlement for no-launch setup under the 18:47Z owner ruling', async () => {
        const f = await fixture([]);
        expect(await f.start().execution).toMatchObject({ kind: 'no_launch', result: { ok: true } });
        expect(await f.start().execution).not.toHaveProperty('setupSettlement');
        expect(await f.store.read(f.target)).toBeNull();
        expect(f.spawned).toEqual([]);
    });

    it('does not classify a settled teardown process as setup settlement', async () => {
        const f = await fixture([], ['echo teardown']);
        const run = f.start({ purpose: 'teardown' });
        await expect.poll(() => f.spawned.length).toBe(1);
        f.spawned[0]!.pty.exit(0);
        expect(await run.execution).toMatchObject({ kind: 'process_settled', result: { ok: true } });
        expect(await run.execution).not.toHaveProperty('setupSettlement');
    });
});
