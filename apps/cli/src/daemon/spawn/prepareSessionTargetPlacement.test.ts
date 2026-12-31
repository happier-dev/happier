import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createScmBackendRegistry } from '@/scm/registry';
import type { ScmBackend } from '@/scm/types';
import { createBareRemoteRepository, makeRequest, runGit } from '../../../../../packages/plugins/scm-git/src/operations/repositoryCloneOperations.test-support';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import type { ManagedSessionTargetRequest } from '@/machines/managed/acquire';
import { connectSessionTarget } from '@/subprocess/supervision/sessionTargetRelay';
import { computeWorkspaceSyncPolicyDigest, deriveSessionCreationTagV1 } from '@happier-dev/protocol';
import { completeSpawnActionResult } from '@happier-dev/protocol/actions/executor/resultProjection';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ScmRepositoryCloneOutput } from '@happier-dev/protocol/scm/repositoryClone';
import { createDeferred } from '@/testkit/async/deferred';
import { createTestGitScmBackendRegistry } from '@/testkit/scm/gitScmBackendRegistry';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { awaitSpawnedSessionId } from '@/session/services/awaitSpawnedSessionId';

import { createSessionHolderSocketPath } from '@/subprocess/supervision/sessionHolder';
import { resolveSessionTargetWorkspaceTransfer } from '@/daemon/sessions/sessionTargetWorkspaces';

import { deliverSessionTargetLaunch, observeSessionTargetRunnerExit, prepareSessionTargetPlacement, prepareSessionTargetWorkspace, projectSessionTargetLaunchFailure, readRetainedCopyPreviewFromLocal, resolveRetainedCopyPath, restoreSessionTargetRelay } from './prepareSessionTargetPlacement';
import { ManagedMachineControllerError } from '@happier-dev/cli-common/machines/managed';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveAgentCliManagedCommandPathForRuntime, type AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';

/**
 * The spawn owner places a Session on a managed target: the target's custody is
 * the managed driver (its own tests); here it is the provider boundary. The
 * placement lives exactly as long as the launch's resources: a failed spawn or
 * the Session's exit ends the authority and removes the relay.
 */
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

function fakeCustody() {
    const requests: ManagedSessionTargetRequest[] = [];
    return { requests, open: async (request: ManagedSessionTargetRequest) => {
        requests.push(request);
        return { id: 'managed:row-1', lifetime: request.lifetime, holderPath: '/g/.happier/holder/v/happier-session-holder', helperPath: '/g/h', socketDirectory: '/g/run',
            home: '/g', platform: { os: 'linux' as const, arch: 'x64' as const, home: '/g' },
            exec: async (command: string) => ({ status: 0, stdout: `ran:${command}`, stderr: '' }),
            putFile: async () => undefined,
            ensureWorkspaceRuntime: async () => ({ binaryPath: '/g/.happier/happier' }),
            openChannel: () => new PassThrough() };
    } };
}

function openShellChannel(argv: readonly string[], signal: AbortSignal): Duplex {
    const child = spawn(argv[0]!, argv.slice(1), { signal, stdio: ['pipe', 'pipe', 'ignore'] });
    const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
    child.once('error', error => channel.destroy(error));
    return channel;
}

type SessionTargetAgent = NonNullable<Parameters<typeof deliverSessionTargetLaunch>[0]['agent']>;

/**
 * The Session's Agent as the spawn's leased runtime registry holds it (catalog facts under `contributes`), with only the
 * members the launch step reads; the full registry needs a materialized plugin runtime this owner does not use.
 */
function leasedAgent(id: string, secretEntries: readonly string[], runtimeSpec?: object, sessions?: object): SessionTargetAgent {
    const sharing = { authIsolation: { mode: 'materialized_home', secretEntries } };
    const catalog = { contributes: { agentDefinitionsById: new Map(runtimeSpec ? [[id, { runtimeSpec,
        ...(sessions ? { richDefinition: { definition: { primary: 'sessions', capabilities: { sessions } } } } : {}) }]] : []), catalogEntriesById: {} },
        acquireAgentCatalogEntry: async (agentId: string) => agentId === id ? { getConnectedServiceStateSharingDescriptor: async () => sharing } : null };
    return { id, catalog: catalog as unknown as SessionTargetAgent['catalog'] };
}

/** The placement's Session-end steps as the placement runs them (latest first). */
function sessionEnd() {
    const steps: Array<() => Promise<void>> = [];
    return { onSessionEnd: (step: () => Promise<void>) => { steps.push(step); },
        end: async () => { for (const step of [...steps].reverse()) await step(); } };
}

describe('Session placement on a managed target at spawn', () => {
    const holderExecutable = resolveSessionHolderExecutablePath();
    const helperExecutable = resolveProcessCustodySupportExecutable('linux');
    it.skipIf(process.platform !== 'linux' || !holderExecutable || !helperExecutable)('places two native managed Git Sessions in distinct fresh checkout directories', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-native-clone-')); directories.push(root);
        const home = join(root, 'guest'); await mkdir(home);
        const source = join(root, 'controller-source'); await mkdir(source);
        const remote = createBareRemoteRepository(); directories.push(dirname(remote));
        const request = makeRequest(root, remote, 'repository');
        const destinations: string[] = [];
        const backend = {
            id: 'example.scm/git', kind: 'git',
            selection: { modeSelectionScores: { '.git': 100 }, preferenceAllowedModes: ['.git'] },
            detectRepo: async () => ({ isRepo: false, rootPath: null, mode: null }),
            repositoryClone: async ({ request: cloneRequest }: { request: { destinationParentPath: string; destinationDirectoryName: string } }) => {
                const destinationPath = join(cloneRequest.destinationParentPath, cloneRequest.destinationDirectoryName);
                // The Git owner refuses any folder that already exists, an empty one too.
                expect(existsSync(destinationPath)).toBe(false);
                runGit(cloneRequest.destinationParentPath, ['clone', remote, destinationPath]);
                destinations.push(destinationPath);
                // This boundary fixture returns the observed Git head; placement's real route verifies the requested branch.
                const snapshot = { branch: { head: 'main', detached: false,
                    headOid: runGit(destinationPath, ['rev-parse', 'HEAD']) } } as unknown as Extract<ScmRepositoryCloneOutput, { success: true }>['snapshot'];
                return { success: true as const, destinationPath, cloneProtocol: 'https' as const, cloneUrl: remote, snapshot };
            },
        } as unknown as ScmBackend;
        const registry = createScmBackendRegistry([backend]);
        const execFile = promisify(execFileCallback);
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home,
            holderPath: holderExecutable!, helperPath: helperExecutable!,
            exec: async (command: string, signal: AbortSignal) => {
                try { return { status: 0, ...await execFile('sh', ['-c', command], { signal }) }; }
                catch (error) { const result = error as { code?: number; stdout?: string; stderr?: string };
                    return { status: result.code ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; }
            }, openChannel: openShellChannel };
        const launch = (sessionKey: string, retainedGitCheckoutPath?: string) => deliverSessionTargetLaunch({ target, sessionKey, runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: source, targetRoot: source }, onSessionEnd() {},
            projectFiles: { requesterAccountId: 'owner', selection: { kind: 'git_clone', source: { provider: request.provider, repository: request.repository, protocol: 'https' },
                branch: 'main' }, activeServerDir: root, resolveScmRegistry: async () => registry,
                ...(retainedGitCheckoutPath ? { retainedGitCheckoutPath } : {}) } });
        const first = await launch('first-session');
        const second = await launch('second-session');
        expect(first.workspace?.targetRoot).not.toBe(second.workspace?.targetRoot);
        expect(destinations).toEqual([first.workspace?.targetRoot, second.workspace?.targetRoot]);

        // Reopening runs under another launch key. It goes on in the same folder, on the branch and with the files left there.
        const checkout = first.workspace!.targetRoot;
        runGit(checkout, ['switch', '-c', 'own-branch']);
        await writeFile(join(checkout, 'unsaved.txt'), 'not committed yet');
        const reopened = await launch('reopen-key', checkout);
        expect(reopened.workspace?.targetRoot).toBe(checkout);
        expect(await readFile(join(checkout, 'unsaved.txt'), 'utf8')).toBe('not committed yet');
        expect(runGit(checkout, ['branch', '--show-current'])).toBe('own-branch');
        expect(destinations).toHaveLength(2);

        // A folder that is gone is cloned again in its recorded place, so the next reopening finds it.
        await rm(checkout, { recursive: true });
        expect((await launch('later-key', checkout)).workspace?.targetRoot).toBe(checkout);
        expect(destinations).toHaveLength(3);

        // So is one the Agent emptied.
        await rm(checkout, { recursive: true });
        await mkdir(checkout);
        expect((await launch('emptied-key', checkout)).workspace?.targetRoot).toBe(checkout);
        expect(destinations).toHaveLength(4);
    });
    it.skipIf(process.platform !== 'linux' || !holderExecutable || !helperExecutable)('reuses a requester-bound native repository with separate Session worktrees', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-native-worktrees-')); directories.push(root);
        const home = join(root, 'guest'); await mkdir(home);
        const source = join(root, 'controller-source'); await mkdir(source);
        const remote = createBareRemoteRepository(); directories.push(dirname(remote));
        const request = makeRequest(root, remote, 'repository');
        const backend = {
            id: 'example.scm/git', kind: 'git',
            selection: { modeSelectionScores: { '.git': 100 }, preferenceAllowedModes: ['.git'] },
            detectRepo: async () => ({ isRepo: false, rootPath: null, mode: null }),
            // Plugin callback is the external boundary here; the SCM Git owner's own reuse behavior is tested separately.
            repositoryClone: async ({ request: cloneRequest }: { request: { destinationParentPath: string; destinationDirectoryName: string;
                managedCheckout?: { targetPath: string; sessionBranchName: string; branch: string } } }) => {
                const managed = cloneRequest.managedCheckout;
                expect(managed).toBeDefined();
                const repositoryRoot = join(cloneRequest.destinationParentPath, cloneRequest.destinationDirectoryName);
                const reused = existsSync(repositoryRoot);
                if (!reused) runGit(cloneRequest.destinationParentPath, ['clone', remote, repositoryRoot]);
                await mkdir(dirname(managed!.targetPath), { recursive: true });
                runGit(repositoryRoot, ['worktree', 'add', '-b', managed!.sessionBranchName, managed!.targetPath, managed!.branch]);
                return { success: true as const, destinationPath: managed!.targetPath, cloneProtocol: 'https' as const,
                    cloneUrl: remote, repositoryReused: reused, worktreeReused: false };
            },
        } as unknown as ScmBackend;
        const registry = createScmBackendRegistry([backend]);
        const execFile = promisify(execFileCallback);
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home,
            holderPath: holderExecutable!, helperPath: helperExecutable!,
            repositoryCacheRoot: join(home, '.happier', 'repositories'),
            exec: async (command: string, signal: AbortSignal) => {
                try { return { status: 0, ...await execFile('sh', ['-c', command], { signal }) }; }
                catch (error) { const result = error as { code?: number; stdout?: string; stderr?: string };
                    return { status: result.code ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; }
            }, openChannel: openShellChannel };
        const recordedCheckouts: string[] = [];
        const launch = (sessionKey: string) => deliverSessionTargetLaunch({ target, sessionKey, runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: source, targetRoot: source }, onSessionEnd() {},
            projectFiles: { requesterAccountId: 'owner', selection: { kind: 'git_clone', source: { provider: request.provider, repository: request.repository, protocol: 'https' },
                branch: 'main' }, activeServerDir: root, resolveScmRegistry: async () => registry,
                onManagedGitCheckout: path => recordedCheckouts.push(path) } });
        const first = await launch('first-session');
        const second = await launch('second-session');
        expect(first.workspace?.targetRoot).not.toBe(second.workspace?.targetRoot);
        expect(recordedCheckouts).toEqual([first.workspace?.targetRoot, second.workspace?.targetRoot]);
        expect(runGit(first.workspace!.targetRoot, ['rev-parse', '--git-common-dir']))
            .toBe(runGit(second.workspace!.targetRoot, ['rev-parse', '--git-common-dir']));
        expect((await readdir(target.repositoryCacheRoot)).length).toBe(1);
    });
    it('keeps No folder at the allocated guest directory without reading the controller folder', async () => {
        const target = await fakeCustody().open({} as ManagedSessionTargetRequest);
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'empty', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: '/offline-laptop/project', targetRoot: '/g/empty-session' }, onSessionEnd() {},
            projectFiles: { requesterAccountId: 'owner', selection: { kind: 'none' }, activeServerDir: '/unused',
                projectFilesSource: { target: { serverId: 'home', machineId: 'offline-laptop' }, directory: '/offline-laptop/project' } },
        });
        expect(launch.workspace).toEqual({ hostRoot: '/offline-laptop/project', targetRoot: '/g/empty-session' });
    });
    it.each([false, true])('retains normalized, redacted acquisition refusal evidence before a runner exists (typed %s)', async typed => {
        const credential = 'native-acquisition-token_123+/=';
        const message = 'The compute provider is temporarily unavailable: Bearer [REDACTED]; retry later';
        const failure = { ok: false as const, errorCode: 'provider_unavailable', error: `The compute provider is temporarily unavailable: Bearer ${credential}; retry later`,
            requestId: 'native-request', effectAttempted: false,
            failureCause: projectActionFailureCauseV1(Object.assign(new Error('unavailable'), { code: 'provider_unavailable', status: 503 }), 'machines.native.acquire') };
        const error = typed ? ManagedMachineControllerError.fromActionFailure(failure, 'machines.managed.acquire')
            : Object.assign(new Error(failure.error), { code: 'provider_unavailable' });
        const result = await prepareSessionTargetPlacement({ request: { managedId: 'managed' }, sessionKey: 'refused', requesterAccountId: 'owner',
            holderVersion: 'v', readTrustedCallerPid: () => null, runnerExit: Promise.resolve(),
            launchResourceScope: createProviderLaunchResourceScope({ onCleanupError: () => undefined }),
            openManagedSessionTarget: async () => { throw error; } });
        expect(result).toMatchObject({ ok: false, result: { errorMessage: message, errorDetail: { kind: 'launch_error', code: failure.errorCode,
            message,
            ...(typed ? { failureCause: { actionCause: failure.failureCause, requestId: 'native-request' } } : {}),
        } } });
        expect(JSON.stringify(result)).not.toContain(credential);
    });
    it('admits a confined controller Agent using only the admitted workspace holder', async () => {
        const custody = fakeCustody();
        const scope = createProviderLaunchResourceScope({ onCleanupError: () => undefined });
        const request = { managedId: 'managed' };
        const rootPath = '/guest/checkout';
        const controllerWorkspaceToolPolicy = { allowedTools: ['mcp__happier__workspace_files_exec'], unlistedTools: 'deny' as const };
        const guestExec = vi.fn(async () => ({ status: 0, stdout: '', stderr: '' }));
        const workspaceChannel = new PassThrough();
        const guestOpenChannel = vi.fn(() => workspaceChannel);
        try {
            const result = await prepareSessionTargetPlacement({ request, controllerWorkspace: { rootPath, toolPolicy: controllerWorkspaceToolPolicy },
                sessionKey: 'controller-prepare', requesterAccountId: 'owner', holderVersion: 'v',
                readTrustedCallerPid: () => process.pid, runnerExit: Promise.resolve(),
                launchResourceScope: scope, openManagedSessionTarget: async request => ({
                    ...(await custody.open(request)), exec: guestExec, openChannel: guestOpenChannel,
                }) });
            expect(result).toMatchObject({ ok: true, placement: { controllerWorkspace: {
                rootPath: '/guest/checkout', toolPolicy: controllerWorkspaceToolPolicy,
            } } });
            if (!result.ok) throw new Error(result.result.errorMessage);
            expect(custody.requests).toHaveLength(1);
            const target = connectSessionTarget(result.placement);
            await expect(target.exec('true')).rejects.toThrow();
            expect(guestExec).not.toHaveBeenCalled();
            const denied = target.openChannel([result.placement.holderPath, 'workspace', '--root', '/guest/sibling']);
            await once(denied, 'close');
            expect(guestOpenChannel).not.toHaveBeenCalled();
            const allowed = target.openChannel([result.placement.holderPath, 'workspace', '--root', rootPath]);
            await expect.poll(() => guestOpenChannel.mock.calls.length).toBe(1);
            allowed.destroy();
        } finally {
            workspaceChannel.destroy();
            await scope.release();
        }
    });
    it.each(['copy_once', 'sync'] as const)('retains the exact %s native workspace identity even when kept reuse has no baseline in memory', async kind => {
        const target = await fakeCustody().open({} as ManagedSessionTargetRequest);
        const sourceWorkspace = { serverId: 'home', machineId: 'original', workspaceId: 'source', rootPath: 'C:\\Users\\person\\project' };
        const targetWorkspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'native-workspace',
            managedId: 'row-1', controller: { machineId: 'controller', installationId: 'installation' }, rootPath: '/guest/kept' };
        const contentPolicyDigest = computeWorkspaceSyncPolicyDigest({ v: 1, selection: 'all_files',
            extraIncludePatterns: [], extraIgnorePatterns: [] });
        let retained: unknown;
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'kept', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: sourceWorkspace.rootPath, targetRoot: '/requested' }, onSessionEnd() {},
            projectFiles: { requesterAccountId: 'owner', activeServerDir: '/unused', projectFilesSourceWorkspace: sourceWorkspace,
                ...(kind === 'sync' ? { selection: { kind, mode: 'keep_synced' as const } } : {}),
                prepareSource: async () => ({ targetRootPath: targetWorkspace.rootPath, baseline: null, targetWorkspace, contentPolicyDigest }),
                prepareSync: async () => ({ relationshipId: 'existing-sync', targetWorkspace, contentPolicyDigest }),
                onWorkspaceSeed: (baseline, address, digest?: string) => { retained = { baseline, address, contentPolicyDigest: digest }; } } });
        expect(launch.workspace).toEqual({ hostRoot: sourceWorkspace.rootPath, targetRoot: targetWorkspace.rootPath });
        expect(retained).toEqual({ baseline: kind === 'copy_once' ? null : undefined, address: targetWorkspace, contentPolicyDigest });
    });

    it.each(['copy_once', 'sync'] as const)('delivers the reviewed content policy to the native %s Project child', async kind => {
        const target = await fakeCustody().open({} as ManagedSessionTargetRequest);
        const sourceWorkspace = { serverId: 'home', machineId: 'original', workspaceId: 'source', rootPath: '/original/project' };
        const fields = { v: 1 as const, selection: 'git_worktree' as const,
            extraIncludePatterns: ['.env.example'], extraIgnorePatterns: ['private/**'] };
        const contentPolicy = { ...fields, policyDigest: computeWorkspaceSyncPolicyDigest(fields) };
        // Reviewed Project SOURCE/TARGET calls are the remote transport boundary.
        const refused = Object.assign(new Error('Observed reviewed native Project request'), { code: 'observed_policy' });
        const inspect = async (request: { contentPolicy?: unknown }) => {
            expect(request.contentPolicy).toEqual(contentPolicy);
            throw refused;
        };
        await expect(deliverSessionTargetLaunch({ target, sessionKey: 'policy', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: sourceWorkspace.rootPath, targetRoot: sourceWorkspace.rootPath }, onSessionEnd() {},
            projectFiles: { requesterAccountId: 'owner', activeServerDir: '/unused', projectFilesSourceWorkspace: sourceWorkspace,
                selection: kind === 'sync' ? { kind, mode: 'keep_synced', contentPolicy } : { kind, contentPolicy },
                prepareSource: inspect, prepareSync: inspect } })).rejects.toBe(refused);
    });

    it.each(['ready', 'refused', 'cancelled'] as const)('settles an immutable CLI transfer alongside a %s Copy-once', async outcome => {
        const directory = await mkdtemp(join(tmpdir(), 'session-target-overlap-'));
        directories.push(directory);
        const agentCommand = join(directory, 'fixture-agent');
        // The guest transport sees an admitted Linux x64 executable. Only its header is needed here.
        const header = Buffer.alloc(20);
        header.writeUInt32BE(0x7f454c46);
        header[4] = 2;
        header[5] = 1;
        header.writeUInt16LE(62, 18);
        await writeFile(agentCommand, header);
        const admittedTarget = await fakeCustody().open({ lifetime: new AbortController().signal } as ManagedSessionTargetRequest);
        const cancellation = new AbortController();
        const refusal = Object.assign(new Error('Workspace copy stopped'), { code: 'target_bootstrap_required' });
        let releaseCli: (() => void) | undefined;
        let stagingSettled = false;
        let copySettled = false;
        const target = { ...admittedTarget,
            exec: async (command: string, signal?: AbortSignal) => {
                if (!(command.includes('/.happier/agent-cli/') && command.includes('echo present'))) return admittedTarget.exec(command);
                try {
                    await new Promise<void>((resolve, reject) => {
                        releaseCli = resolve;
                        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
                    });
                    return { status: 0, stdout: 'present', stderr: '' };
                } finally {
                    stagingSettled = true;
                }
            },
        };
        const sourceWorkspace = { serverId: 'home', workspaceId: 'source', machineId: 'source-host', rootPath: '/host/source' };
        const launch = deliverSessionTargetLaunch({ target, sessionKey: 'overlap', runnerEnvironment: {},
            agent: null, agentCommand, materializedRoot: null, requestAuthMaterializedRoot: null,
            workspace: { hostRoot: sourceWorkspace.rootPath, targetRoot: '/guest/source' }, onSessionEnd() {},
            signal: cancellation.signal,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: '/unused', projectFilesSourceWorkspace: sourceWorkspace,
                prepareSource: async () => {
                    await vi.waitFor(() => expect(releaseCli).toBeDefined(), { timeout: 5000 });
                    if (outcome === 'refused') throw refusal;
                    if (outcome === 'cancelled') {
                        cancellation.abort(refusal);
                        throw refusal;
                    }
                    copySettled = true;
                    return { targetRootPath: '/guest/copied', baseline: null };
                },
            },
        });
        if (outcome === 'ready') {
            let launchSettled = false;
            void launch.then(() => { launchSettled = true; }, () => { launchSettled = true; });
            await Promise.race([launch, vi.waitFor(() => expect(copySettled).toBe(true), { timeout: 5000 })]);
            expect(launchSettled).toBe(false);
            releaseCli!();
            await expect(launch).resolves.toMatchObject({ workspace: { targetRoot: '/guest/copied' },
                executables: { [agentCommand]: expect.stringContaining('/agent-cli/') } });
        } else {
            await expect(launch).rejects.toBe(refusal);
        }
        expect(stagingSettled).toBe(true);
    });

    it('refuses an admitted remote source without its transport instead of reading that path on the controller', async () => {
        const target = await fakeCustody().open({} as ManagedSessionTargetRequest);
        const sourceWorkspace = { serverId: 'home', machineId: 'original-machine', workspaceId: 'original-workspace',
            rootPath: '/original-machine/project-does-not-exist' };
        await expect(deliverSessionTargetLaunch({ target, sessionKey: 'remote-source', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: sourceWorkspace.rootPath, targetRoot: sourceWorkspace.rootPath }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: '/unused', projectFilesSourceWorkspace: sourceWorkspace,
                projectFilesSource: { target: { serverId: 'home', machineId: 'original-machine' }, directory: sourceWorkspace.rootPath } } }))
            .rejects.toMatchObject({ code: 'workspace_source_operation_unavailable' });
    });

    it.each([undefined, { kind: 'copy_once' }, { kind: 'sync', mode: 'keep_synced' }] as const)(
        'never copies the home folder when only the start folder names it (%j)', async selection => {
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), openChannel: () => { throw new Error('No files may leave'); } };
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'home-folder', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: homedir(), targetRoot: '/g/home-folder' }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', selection, activeServerDir: '/unused', resolveScmRegistry: async () => createScmBackendRegistry([]),
                prepareSync: async () => { throw new Error('No files may leave'); } } });
        expect(launch.workspace).toEqual({ hostRoot: homedir(), targetRoot: '/g/home-folder' });
    });

    it('resumes an older Session in the folder its home folder was copied to', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-older-')); directories.push(root);
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home: root,
            exec: async (command: string, signal: AbortSignal) => {
                try { return { status: 0, ...await promisify(execFileCallback)('sh', ['-c', command], { signal }) }; }
                catch (error) { const result = error as { code?: number; stdout?: string; stderr?: string };
                    return { status: result.code ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; }
            },
            openChannel: () => { throw new Error('No files may leave'); } };
        const copied = join(root, '.happier', 'workspaces', createHash('sha256').update(await realpath(homedir())).digest('hex'));
        await mkdir(copied, { recursive: true });
        await writeFile(join(copied, 'work.txt'), 'older work');
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'older', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: homedir(), targetRoot: homedir() }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: root, retainedCopyRoot: copied, resolveScmRegistry: async () => createScmBackendRegistry([]) } });
        expect(launch.workspace?.targetRoot).toBe(copied);
        expect(await readFile(join(copied, 'work.txt'), 'utf8')).toBe('older work');
    });

    it.each(['copy_once', 'sync'] as const)('goes on in the existing copy of a selected source without opening that source again (%s)', async kind => {
        const root = await mkdtemp(join(tmpdir(), 'stp-source-')); directories.push(root);
        const copied = join(root, 'accepted-copy'); await mkdir(copied); await writeFile(join(copied, 'work.txt'), 'unsaved');
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home: root,
            exec: async (command: string, signal: AbortSignal) => ({ status: 0, ...await promisify(execFileCallback)('sh', ['-c', command], { signal }) }),
            openChannel: () => { throw new Error('No files may leave'); } };
        // A reopened Session has no reviewed start, so its source can't be opened.
        const refused = async () => { throw Object.assign(new Error('credential_scope_denied'), { code: 'credential_scope_denied' }); };
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'reopened', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: root, targetRoot: root }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: root, selection: kind === 'sync' ? { kind, mode: 'keep_synced' } : { kind }, retainedCopyRoot: copied,
                projectFilesSourceWorkspace: { serverId: 'home', machineId: 'source', workspaceId: 'source', rootPath: '/source/project' },
                prepareSource: refused, prepareSync: refused, resolveScmRegistry: async () => createScmBackendRegistry([]) } });
        expect(launch.workspace).toEqual({ hostRoot: '/source/project', targetRoot: copied });
        expect(await readFile(join(copied, 'work.txt'), 'utf8')).toBe('unsaved');
    });

    it('selects different finite copy folders for different admitted requesters of the same source', async () => {
        // The guest filesystem boundary always reports a fresh directory. The test only observes
        // destination selection, without creating, inspecting, or reading another person's copy.
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)),
            exec: async () => ({ status: 0, stdout: 'copy', stderr: '' }) };
        const source = { serverId: 'home', machineId: 'source', workspaceId: 'project', rootPath: '/source/project' };
        const signal = new AbortController().signal;
        const select = async (requesterAccountId: string, sessionKey: string) => {
            const projectFiles = { requesterAccountId, activeServerDir: '/unused',
                selection: { kind: 'copy_once' as const }, projectFilesSourceWorkspace: source,
                prepareSource: async ({ targetRootPath }: { targetRootPath: string }) => ({ targetRootPath, baseline: null }) };
            const placed = await prepareSessionTargetWorkspace({ target, sessionKey,
                workspace: { hostRoot: source.rootPath, targetRoot: '/requested' }, projectFiles }, signal);
            return placed.workspace.targetRoot;
        };
        const first = await select('first-person', 'first-start');
        expect(await select('first-person', 'another-start')).toBe(first);
        expect(await select('second-person', 'second-start')).not.toBe(first);
    });

    it('starts a new Session in the work a kept sandbox already holds for the same folder', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-kept-')); directories.push(root);
        const sourceWorkspace = { serverId: 'home', machineId: 'source', workspaceId: 'source', rootPath: '/source/project' };
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home: root,
            exec: async (command: string, signal: AbortSignal) => ({ status: 0, ...await promisify(execFileCallback)('sh', ['-c', command], { signal }) }) };
        const copies: string[] = [];
        const start = async (sessionKey: string) => await deliverSessionTargetLaunch({ target, sessionKey, runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: sourceWorkspace.rootPath, targetRoot: '/requested' }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: root, selection: { kind: 'copy_once' }, projectFilesSourceWorkspace: sourceWorkspace,
                prepareSource: async ({ targetRootPath }) => {
                    copies.push(sessionKey);
                    await mkdir(targetRootPath, { recursive: true });
                    await writeFile(join(targetRootPath, 'work.txt'), 'from the computer');
                    return { targetRootPath, baseline: null };
                } } });
        const first = await start('first');
        await writeFile(join(first.workspace.targetRoot, 'work.txt'), 'edited in the sandbox');
        const second = await start('second');
        expect(second.workspace).toEqual(first.workspace);
        expect(copies).toEqual(['first']);
        expect(await readFile(join(second.workspace.targetRoot, 'work.txt'), 'utf8')).toBe('edited in the sandbox');
    });

    it.skipIf(process.platform !== 'linux' || !holderExecutable || !helperExecutable)('reports the retained copy and its local edits when an automatic start reuses it', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-kept-')); directories.push(root);
        const sourceRoot = join(root, 'source'); await mkdir(sourceRoot);
        runGit(sourceRoot, ['init', '-b', 'main']);
        runGit(sourceRoot, ['config', 'user.name', 'Placement test']);
        runGit(sourceRoot, ['config', 'user.email', 'placement@example.test']);
        await writeFile(join(sourceRoot, 'work.txt'), 'original work');
        runGit(sourceRoot, ['add', 'work.txt']);
        runGit(sourceRoot, ['commit', '-m', 'Initial source']);
        const sourceWorkspace = { serverId: 'home', machineId: 'source', workspaceId: 'source', rootPath: sourceRoot };
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home: root,
            holderPath: holderExecutable!, helperPath: helperExecutable!, openChannel: openShellChannel,
            exec: async (command: string, signal: AbortSignal) => ({ status: 0, ...await promisify(execFileCallback)('sh', ['-c', command], { signal }) }) };
        const copies: string[] = [];
        const start = async (sessionKey: string) => await deliverSessionTargetLaunch({ target, sessionKey, runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot: sourceWorkspace.rootPath, targetRoot: '/requested' }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: root, selection: { kind: 'copy_once' }, projectFilesSourceWorkspace: sourceWorkspace,
                resolveScmRegistry: async () => createTestGitScmBackendRegistry(),
                prepareSource: async ({ targetRootPath }) => {
                    copies.push(sessionKey);
                    await mkdir(dirname(targetRootPath), { recursive: true });
                    runGit(root, ['clone', sourceRoot, targetRootPath]);
                    return { targetRootPath, baseline: null };
                } } });
        const first = await start('first');
        expect(first.retainedCopy).toBeUndefined();
        const retainedRevision = runGit(first.workspace.targetRoot, ['rev-parse', 'HEAD']);
        await writeFile(join(sourceRoot, 'new-source.txt'), 'new on the origin');
        runGit(sourceRoot, ['add', 'new-source.txt']);
        runGit(sourceRoot, ['commit', '-m', 'Advance source']);
        const sourceRevision = runGit(sourceRoot, ['rev-parse', 'HEAD']);
        expect(sourceRevision).not.toBe(retainedRevision);
        await writeFile(join(first.workspace.targetRoot, 'work.txt'), 'edited in the sandbox');
        const facts = { folder: first.workspace.targetRoot, revision: retainedRevision, localChangeCount: 1,
            origin: null, seededAtMs: null, comparison: 'unknown' };
        const machineId = 'retained-copy-machine';
        const executionTarget = { serverId: 'home', machineId };
        const creationKey = 'second';
        const sessionId = 'retained-copy-session';
        const spawnNonce = 'retained-copy-spawn';
        const runtime = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => 'account' });
        const control = createDaemonControlApp({ machineId, getChildren: () => [], controlToken: 'fixture-token',
            onHappySessionWebhook: async () => undefined, requestShutdown() {}, stopSession: async () => ({ status: 'not_found' }),
            spawnSession: async () => {
                try {
                    // This fixture stands in for the native Agent after the real guest placement has admitted it.
                    const placed = await start(creationKey);
                    expect(placed.workspace).toEqual(first.workspace);
                    return { type: 'success', sessionId, retainedCopy: placed.retainedCopy };
                } catch (error) { return projectSessionTargetLaunchFailure(error); }
            },
        });
        const input = { executionTarget, creationKey, directory: { kind: 'path', path: sourceRoot },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
        const observe = () => runtime.runner.observe({
            actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, requestId: 'automatic-start', scope: { accountId: 'account', machineId },
            input,
            execute: async () => {
                const response = await control.inject({ method: 'POST', url: '/spawn-session',
                    headers: { 'x-happier-daemon-token': 'fixture-token' }, payload: { spawnNonce, directory: sourceRoot,
                        sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey }) } });
                const settled = await awaitSpawnedSessionId({ result: response.json(), spawnNonce,
                    resolveSpawnSessionByNonce: async () => { throw new Error('Start must return its terminal result'); } });
                return completeSpawnActionResult(settled.type === 'error' ? projectSessionSpawnFailure(settled) : {
                    type: 'success', disposition: 'rejoined', sessionId: settled.sessionId, executionTarget,
                    organizationPlacement: { folderId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
                    retainedCopy: settled.retainedCopy,
                });
            },
        });
        try {
            await expect(observe()).resolves.toMatchObject({ ok: true,
                result: { sessionId, retainedCopy: { ...facts, observedAtMs: expect.any(Number) } } });
        } finally { await control.close(); }
        expect(copies).toEqual(['first']);
        expect(await readFile(join(first.workspace.targetRoot, 'work.txt'), 'utf8')).toBe('edited in the sandbox');
        expect(runGit(first.workspace.targetRoot, ['rev-parse', 'HEAD'])).toBe(retainedRevision);
    });

    it('reads a requester-owned retained copy without creating or changing it', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-retained-preview-')); directories.push(root);
        const home = join(root, 'guest'); await mkdir(home);
        const source = join(root, 'source'); await mkdir(source);
        runGit(source, ['init', '-b', 'main']);
        runGit(source, ['config', 'user.name', 'Placement test']);
        runGit(source, ['config', 'user.email', 'placement@example.test']);
        await writeFile(join(source, 'work.txt'), 'source');
        runGit(source, ['add', 'work.txt']);
        runGit(source, ['commit', '-m', 'Initial source']);
        const sourceWorkspace = { serverId: 'home', machineId: 'source', workspaceId: 'source', rootPath: source };
        const copy = resolveRetainedCopyPath({ home, requesterAccountId: 'owner', sourceWorkspace });
        runGit(root, ['clone', source, copy]);
        await writeFile(join(copy, 'work.txt'), 'local edit');
        const copiedRevision = runGit(copy, ['rev-parse', 'HEAD']);
        await writeFile(join(source, 'new-base.txt'), 'only in the source');
        runGit(source, ['add', 'new-base.txt']);
        runGit(source, ['commit', '-m', 'Advance source']);
        expect(runGit(source, ['rev-parse', 'HEAD'])).not.toBe(copiedRevision);
        const before = await stat(copy);

        const result = await readRetainedCopyPreviewFromLocal({ home, requesterAccountId: 'owner', sourceWorkspace,
            registry: createTestGitScmBackendRegistry(), signal: new AbortController().signal });
        expect(result.kind).toBe('copy');
        if (result.kind === 'copy') {
            expect(result.retainedCopy.folder).toBe(copy);
            expect(result.retainedCopy.revision).toBe(copiedRevision);
            expect(result.retainedCopy.localChangeCount).toBe(1);
            expect(result.retainedCopy).toMatchObject({ origin: null, seededAtMs: null, comparison: 'unknown' });
        }
        expect((await stat(copy)).mtimeMs).toBe(before.mtimeMs);
        expect(await readFile(join(copy, 'work.txt'), 'utf8')).toBe('local edit');
        expect((await readRetainedCopyPreviewFromLocal({ home, requesterAccountId: 'other', sourceWorkspace,
            registry: createTestGitScmBackendRegistry(), signal: new AbortController().signal })).kind).toBe('none');
        const missing = await readRetainedCopyPreviewFromLocal({ home, requesterAccountId: 'owner',
            sourceWorkspace: { ...sourceWorkspace, rootPath: join(root, 'other-source') },
            registry: createTestGitScmBackendRegistry(), signal: new AbortController().signal });
        expect(missing.kind).toBe('none');
    });

    it('uses the controller machine identity for a managed retained-copy source', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-managed-retained-preview-')); directories.push(root);
        const home = join(root, 'guest'); await mkdir(home);
        const source = join(root, 'source'); await mkdir(source);
        runGit(source, ['init', '-b', 'main']);
        runGit(source, ['config', 'user.name', 'Placement test']);
        runGit(source, ['config', 'user.email', 'placement@example.test']);
        await writeFile(join(source, 'work.txt'), 'source');
        runGit(source, ['add', 'work.txt']);
        runGit(source, ['commit', '-m', 'Initial source']);
        const sourceWorkspace = {
            v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'source', managedId: 'managed-source',
            controller: { machineId: 'source-machine', installationId: 'installation' }, rootPath: source,
        };
        const copy = resolveRetainedCopyPath({ home, requesterAccountId: 'owner', sourceWorkspace });
        runGit(root, ['clone', source, copy]);
        await writeFile(join(copy, 'work.txt'), 'local edit');

        const result = await readRetainedCopyPreviewFromLocal({ home, requesterAccountId: 'owner', sourceWorkspace,
            registry: createTestGitScmBackendRegistry(), signal: new AbortController().signal });

        expect(result).toMatchObject({ kind: 'copy', retainedCopy: { folder: copy, localChangeCount: 1 } });
    });

    it('delivers the chosen project before launching and maps the Session to its materialized guest root', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-files-')); directories.push(root);
        const hostRoot = join(root, 'host');
        const home = join(root, 'guest');
        await mkdir(hostRoot); await mkdir(home);
        await writeFile(join(hostRoot, 'uncommitted.txt'), 'host sentinel');
        const execFile = promisify(execFileCallback);
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home,
            helperPath: resolveProcessCustodySupportExecutable()!,
            exec: async (command: string, signal: AbortSignal) => {
                try { const result = await execFile('sh', ['-c', command], { signal }); return { status: 0, ...result }; }
                catch (error) { const result = error as { code?: number; stdout?: string; stderr?: string };
                    return { status: result.code ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; }
            },
            openChannel: openShellChannel,
        };
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'project', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot, targetRoot: hostRoot }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: root, resolveScmRegistry: async () => createScmBackendRegistry([]) } });
        expect(launch.workspace?.targetRoot).toMatch(new RegExp(`^${home}/.happier/workspaces/`));
        expect(await readFile(join(launch.workspace!.targetRoot, 'uncommitted.txt'), 'utf8')).toBe('host sentinel');
    });

    it('keeps the target work on sync reconnect and starts transport only after initial materialization', async () => {
        const root = await mkdtemp(join(tmpdir(), 'stp-sync-')); directories.push(root);
        const hostRoot = join(root, 'host'); const home = join(root, 'guest');
        await mkdir(hostRoot); await mkdir(home);
        await writeFile(join(hostRoot, 'work.txt'), 'initial source');
        const execFile = promisify(execFileCallback);
        const target = { ...(await fakeCustody().open({} as ManagedSessionTargetRequest)), home,
            helperPath: resolveProcessCustodySupportExecutable()!,
            exec: async (command: string, signal: AbortSignal) => {
                try { return { status: 0, ...await execFile('sh', ['-c', command], { signal }) }; }
                catch (error) { const result = error as { code?: number; stdout?: string; stderr?: string };
                    return { status: result.code ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; }
            },
            openChannel: openShellChannel,
        };
        const start = () => deliverSessionTargetLaunch({ target, sessionKey: 'sync-project', runnerEnvironment: {},
            materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null, agent: null,
            workspace: { hostRoot, targetRoot: hostRoot }, onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', selection: { kind: 'sync', mode: 'keep_both_in_sync' }, activeServerDir: root,
                resolveScmRegistry: async () => createScmBackendRegistry([]),
                // The admitted endpoint transport is the boundary; real finite export runs above it.
                prepareSync: async (input: Readonly<{ sourceRootPath: string; targetRootPath: string }>) => {
                    expect(input.sourceRootPath).toBe(hostRoot);
                    expect(await readFile(join(input.targetRootPath, 'work.txt'), 'utf8')).toBe(expectedGuest);
                    return { relationshipId: 'transport-fixture' };
                } } });
        let expectedGuest = 'initial source';
        const launched = await start();
        await writeFile(join(launched.workspace!.targetRoot, 'work.txt'), 'existing sandbox edit');
        await writeFile(join(hostRoot, 'work.txt'), 'new host edit');
        expectedGuest = 'existing sandbox edit';
        await start();
        expect(await readFile(join(launched.workspace!.targetRoot, 'work.txt'), 'utf8')).toBe('existing sandbox edit');
    });

    it('opens the target under the requester, relays it to the runner, and ends it with the launch resources', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'stp-')); directories.push(directory);
        const custody = fakeCustody();
        const scope = createProviderLaunchResourceScope({ onCleanupError: () => undefined });
        const prepared = await prepareSessionTargetPlacement({ request: { managedId: 'row-1' }, sessionKey: 'spawn-1', requesterAccountId: 'owner',
            holderVersion: 'v', readTrustedCallerPid: () => process.pid, runnerExit: Promise.resolve(), openManagedSessionTarget: custody.open, launchResourceScope: scope, socketPath: join(directory, 'relay.sock') });
        expect(prepared).toMatchObject({ ok: true, placement: { id: 'managed:row-1', holderPath: '/g/.happier/holder/v/happier-session-holder',
            socketDirectory: '/g/run', relaySocketPath: join(directory, 'relay.sock') } });
        expect(custody.requests[0]).toMatchObject({ managedId: 'row-1', sessionId: 'spawn-1', requesterAccountId: 'owner' });
        if (!prepared.ok) throw new Error('unreachable');
        await expect(connectSessionTarget(prepared.placement).exec('true')).resolves.toMatchObject({ stdout: 'ran:true' });

        // The Session exits: its transferred launch resources retire, ending the placement.
        const onExit = scope.transfer();
        await onExit?.();
        await expect.poll(() => custody.requests[0]!.lifetime.aborted).toBe(true);
        await expect.poll(() => existsSync(join(directory, 'relay.sock'))).toBe(false);
    });

    it('a Stop retires the launch resources first; the target stays reachable until the runner has stopped its Agents and exited', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'stp-')); directories.push(directory);
        const custody = fakeCustody();
        const scope = createProviderLaunchResourceScope({ onCleanupError: () => undefined });
        let runnerExited!: () => void;
        const runnerExit = new Promise<void>(resolve => { runnerExited = resolve; });
        const prepared = await prepareSessionTargetPlacement({ request: { managedId: 'row-1' }, sessionKey: 'spawn-1', requesterAccountId: 'owner',
            holderVersion: 'v', readTrustedCallerPid: () => process.pid, runnerExit, openManagedSessionTarget: custody.open, launchResourceScope: scope,
            socketPath: join(directory, 'relay.sock') });
        if (!prepared.ok) throw new Error('unreachable');
        const endSteps: string[] = [];
        prepared.onSessionEnd(async () => { endSteps.push('remove-session-directory'); });

        // Stop: upstream authority retirement runs the transferred launch resources before the runner is signalled.
        await scope.transfer()?.();
        // The runner stops its target Agent through its holder: the relay still answers.
        await expect(connectSessionTarget(prepared.placement).exec('kill-agent')).resolves.toMatchObject({ stdout: 'ran:kill-agent' });
        expect(custody.requests[0]!.lifetime.aborted).toBe(false);
        expect(endSteps).toHaveLength(0);

        runnerExited();
        await expect.poll(() => custody.requests[0]!.lifetime.aborted).toBe(true);
        expect(endSteps).toEqual(['remove-session-directory']);
        await expect.poll(() => existsSync(join(directory, 'relay.sock'))).toBe(false);
    });

    it('a Session in the session host has no runner process: its target lives until the host ended that Session', async () => {
        let observed!: () => void;
        const hostedSession = hostedSessionFixture({ observed: new Promise<void>(resolve => { observed = resolve; }) });
        let exited = false;
        void observeSessionTargetRunnerExit({ hostedSession }).then(() => { exited = true; });
        await new Promise(resolve => setImmediate(resolve));
        expect(exited).toBe(false);
        observed();
        await expect.poll(() => exited).toBe(true);
        // A runner process: its exit; already exited or no process: now.
        const { spawn } = await import('node:child_process');
        const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 200)']);
        let childExited = false;
        void observeSessionTargetRunnerExit({ childProcess: child }).then(() => { childExited = true; });
        await new Promise(resolve => setImmediate(resolve));
        expect(childExited).toBe(false);
        await expect.poll(() => childExited, { timeout: 5_000 }).toBe(true);
        await expect(observeSessionTargetRunnerExit({})).resolves.toBeUndefined();
    });

    it('names the Session\'s guest directory with a plain key derived from any spawn key (Action nonces carry `:`)', async () => {
        const custody = fakeCustody();
        const directory = await mkdtemp(join(tmpdir(), 'stp-')); directories.push(directory);
        const scope = createProviderLaunchResourceScope({ onCleanupError: () => undefined });
        const prepared = await prepareSessionTargetPlacement({ request: { managedId: 'row-1' }, sessionKey: 'session.spawn_new.creation:9f/aa', requesterAccountId: 'owner',
            holderVersion: 'v', readTrustedCallerPid: () => process.pid, runnerExit: Promise.resolve(), openManagedSessionTarget: custody.open, launchResourceScope: scope, socketPath: join(directory, 'k.sock') });
        if (!prepared.ok) throw new Error('unreachable');
        expect(prepared.sessionKey).toMatch(/^[A-Za-z0-9._-]+$/u);
        expect(custody.requests[0]!.sessionId).toBe(prepared.sessionKey);
        await scope.retire();
    });

    it('refuses without a target custody owner and ends the authority when the spawn fails', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'stp-')); directories.push(directory);
        const scope = createProviderLaunchResourceScope({ onCleanupError: () => undefined });
        await expect(prepareSessionTargetPlacement({ request: { managedId: 'row-1' }, sessionKey: 'spawn-1', requesterAccountId: 'owner',
            holderVersion: 'v', readTrustedCallerPid: () => process.pid, runnerExit: Promise.resolve(), launchResourceScope: scope, socketPath: join(directory, 'r.sock') })).resolves.toMatchObject({ ok: false });

        const custody = fakeCustody();
        const failing = createProviderLaunchResourceScope({ onCleanupError: () => undefined });
        await prepareSessionTargetPlacement({ request: { managedId: 'row-1' }, sessionKey: 'spawn-2', requesterAccountId: 'owner',
            holderVersion: 'v', readTrustedCallerPid: () => process.pid, runnerExit: Promise.resolve(), openManagedSessionTarget: custody.open, launchResourceScope: failing, socketPath: join(directory, 'f.sock') });
        await failing.retire();
        expect(custody.requests[0]!.lifetime.aborted).toBe(true);
    });

    it.skipIf(process.platform === 'win32')('restores Files at the guest checkout after a controller restart', async () => {
        const custody = fakeCustody();
        const socketPath = createSessionHolderSocketPath();
        const sessionId = 'reattached-in-place';
        const release = await restoreSessionTargetRelay({ request: { managedId: 'row-1' }, sessionKey: 'reattach-native',
            requesterAccountId: 'owner', holderVersion: 'v', committedSessionId: sessionId, socketPath,
            openManagedSessionTarget: custody.open, readTrustedCallerPid: () => process.pid,
            workspace: { sessionId, primarySocketPath: '/guest/primary.sock',
                roots: { hostRoot: '/guest/project', targetRoot: '/guest/project' } } });
        try {
            expect(resolveSessionTargetWorkspaceTransfer(sessionId)?.workspace).toEqual({
                hostRoot: '/guest/project', targetRoot: '/guest/project',
            });
        } finally {
            release?.();
        }
        expect(resolveSessionTargetWorkspaceTransfer(sessionId)).toBeNull();
        await expect.poll(() => existsSync(socketPath)).toBe(false);
    });

    it.skipIf(process.platform === 'win32')('a restarted daemon serves a reattached runner\'s relay again at its holder-directory address, under its own authority', async () => {
        const custody = fakeCustody();
        const socketPath = createSessionHolderSocketPath();
        const request = { request: { managedId: 'row-1' }, sessionKey: 'reattach-cs1', requesterAccountId: 'owner', holderVersion: 'v',
            openManagedSessionTarget: custody.open, readTrustedCallerPid: () => process.pid };
        // An address outside this Machine's holder directory is never served (the runner reported it).
        await expect(restoreSessionTargetRelay({ ...request, socketPath: join(tmpdir(), 'elsewhere.sock') })).resolves.toBeNull();
        expect(custody.requests).toHaveLength(0);

        const sourceWorkspace = { serverId: 'home', workspaceId: 'source', machineId: 'original', rootPath: 'C:\\Users\\person\\project' };
        const targetWorkspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home', workspaceId: 'actual-native-workspace',
            managedId: 'row-1', controller: { machineId: 'controller', installationId: 'installation' }, rootPath: '/guest/project' };
        const baseline = { entries: [] };
        const placement = { id: 'managed:row-1', holderPath: '/h', socketDirectory: '/g/run', relaySocketPath: socketPath };
        const originalDaemon = spawn(process.execPath, ['-e',
            'require("node:net").createServer(socket => socket.end("original listener\\n")).listen(process.argv[1], () => process.send("listening"));',
            socketPath,
        ], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
        const exited = once(originalDaemon, 'exit');
        const restore = () => restoreSessionTargetRelay({ ...request, committedSessionId: 'reattached-project-files', socketPath,
            workspace: { sessionId: 'reattached-project-files', primarySocketPath: '/guest/primary.sock',
                roots: { hostRoot: sourceWorkspace.rootPath, targetRoot: targetWorkspace.rootPath },
                readBaseline: async () => baseline } });
        let release: Awaited<ReturnType<typeof restore>> = null;
        try {
            await once(originalDaemon, 'message');
            await stat(socketPath).then(entry => expect(entry.isSocket()).toBe(true));
            // An occupied live endpoint must remain bound to the existing listener.
            await expect(restore()).resolves.toBeNull();
            expect(existsSync(socketPath)).toBe(true);
        } finally {
            originalDaemon.kill('SIGKILL');
            await exited;
        }
        try {
            // SIGKILL leaves the real Unix socket entry after its listener ends.
            expect(existsSync(socketPath)).toBe(true);
            release = await restore();
            expect(release).toBeTypeOf('function');
            expect(custody.requests.at(-1)?.committedSessionId).toBe('reattached-project-files');
            expect(resolveSessionTargetWorkspaceTransfer('reattached-project-files')).toMatchObject({
                workspace: { hostRoot: sourceWorkspace.rootPath, targetRoot: targetWorkspace.rootPath }, baseline });
            await expect(connectSessionTarget(placement).exec('true')).resolves.toMatchObject({ stdout: 'ran:true' });
        } finally {
            release?.();
            await rm(socketPath, { force: true });
        }
        expect(resolveSessionTargetWorkspaceTransfer('reattached-project-files')).toBeNull();
        expect(custody.requests.every(request => request.lifetime.aborted)).toBe(true);
    });
});

describe('Session target launch step (credentials + Agent CLI into the target)', () => {
    const macho = (arch: 'x64' | 'arm64') => {
        const header = Buffer.alloc(64);
        header.writeUInt32LE(0xfeedfacf, 0);
        header.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4);
        return header;
    };
    async function localGuest() {
        const guest = await mkdtemp(join(tmpdir(), 'stl-guest-')); directories.push(guest);
        const { spawn } = await import('node:child_process');
        const { Duplex } = await import('node:stream');
        const { writeFile: writeFileAsync } = await import('node:fs/promises');
        const { resolveProcessCustodySupportExecutable } = await import('@/subprocess/supervision/processCustody');
        const helperPath = resolveProcessCustodySupportExecutable();
        if (!helperPath) throw new Error('The publicly prepared custody helper is required');
        const channels: string[][] = [];
        // A fixture guest at the provider boundary: like the real Session authority, nothing runs once its signal ended,
        // and a file put does not create parent directories (devcontainer/Coder `cat > path`).
        const target = { id: 'managed:row-1', holderPath: `${guest}/h`, helperPath, socketDirectory: `${guest}/run`, home: guest,
            platform: { os: 'linux' as const, arch: process.arch === 'arm64' ? 'arm64' as const : 'x64' as const, home: guest },
            exec: (command: string, signal?: AbortSignal) => new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
                if (signal?.aborted) { reject(Object.assign(new Error('authority ended'), { code: 'intent_changed' })); return; }
                const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
                let stdout = ''; let stderr = '';
                child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
                child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
                child.once('error', reject); child.once('close', status => resolve({ status: status ?? 1, stdout, stderr }));
            }),
            putFile: async (path: string, bytes: Uint8Array) => { await writeFileAsync(path, bytes); },
            openChannel: (argv: readonly string[]) => {
                channels.push([...argv]);
                const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
                const channel = Duplex.from({ readable: child.stdout!, writable: child.stdin! });
                child.once('close', () => channel.destroy());
                return channel;
            } };
        return { guest, target, channels };
    }
    it('reopens an implicit Git subfolder in the same recorded copy and directory', async () => {
        const { target: fixtureTarget } = await localGuest();
        const holderPath = resolveSessionHolderExecutablePath();
        expect(holderPath).toBeTruthy();
        const target = { ...fixtureTarget, holderPath: holderPath! };
        const repository = await mkdtemp(join(tmpdir(), 'stl-repository-')); directories.push(repository);
        const relativeDirectory = join('packages', 'a');
        const directory = join(repository, relativeDirectory);
        await mkdir(directory, { recursive: true });
        runGit(repository, ['init', '-b', 'main']);
        runGit(repository, ['config', 'user.name', 'Placement test']);
        runGit(repository, ['config', 'user.email', 'placement@example.test']);
        await writeFile(join(directory, 'tracked.txt'), 'from the repository');
        runGit(repository, ['add', '.']);
        runGit(repository, ['commit', '-m', 'Initial source']);
        const signal = new AbortController().signal;
        const open = async (retainedCopyRoot?: string) => {
            const projectFiles = { requesterAccountId: 'owner', activeServerDir: repository,
                resolveScmRegistry: async () => createTestGitScmBackendRegistry(), retainedCopyRoot };
            return await prepareSessionTargetWorkspace({ target, sessionKey: 'same-session',
                workspace: { hostRoot: directory, targetRoot: directory }, projectFiles }, signal);
        };
        const first = await open();
        expect(first.workspace.hostRoot).toBe(await realpath(repository));
        expect(first.directory).toBe(join(first.workspace.targetRoot, relativeDirectory));
        await writeFile(join(first.directory, 'unsaved.txt'), 'only in the copy');
        const reopened = await open(first.workspace.targetRoot);
        expect(reopened.workspace).toEqual(first.workspace);
        expect(reopened.directory).toBe(first.directory);
        expect(await readFile(join(reopened.directory, 'unsaved.txt'), 'utf8')).toBe('only in the copy');
    });

    async function agentHome() {
        const host = await mkdtemp(join(tmpdir(), 'stl-host-')); directories.push(host);
        const { mkdir: mkdirAsync, writeFile: writeFileAsync } = await import('node:fs/promises');
        const home = join(host, 'agent-home');
        await mkdirAsync(join(home, 'accounts', 'a1'), { recursive: true });
        await mkdirAsync(join(home, 'plugins', 'p'), { recursive: true });
        await writeFileAsync(join(home, 'auth.json'), 'fixture-credential');
        await writeFileAsync(join(home, 'accounts', 'a1', 'token.json'), 'fixture-account');
        await writeFileAsync(join(home, 'config.toml'), '[mcp_servers.x.env]\nTOKEN = "fixture-mcp-secret"');
        await writeFileAsync(join(home, 'hooks.json'), '{"hooks":[]}');
        await writeFileAsync(join(home, 'plugins', 'p', 'x.js'), '');
        return home;
    }

    it.each(['default', 'BSD sha256sum'] as const)('copies a matching Mach-O Agent CLI and replaces a corrupted copy (%s)', async (checksumTool) => {
        const { guest, target, channels } = await localGuest();
        const { writeFile, readFile } = await import('node:fs/promises');
        const command = join(guest, 'controller-agent');
        await writeFile(command, macho(target.platform.arch));
        const agentCliExecs: string[] = [];
        const input = { target: { ...target, platform: { ...target.platform, os: 'darwin' as const },
            exec: (command: string, signal?: AbortSignal) => {
                if (command.includes('/.happier/agent-cli/')) agentCliExecs.push(command);
                if (checksumTool === 'BSD sha256sum') {
                    // The macOS guest tool requires a manifest operand, including '-' for stdin.
                    command = `sha256sum() { if [ "$#" -eq 1 ] && [ "$1" = -c ]; then return 1; fi; shasum -a 256 "$@"; }; ${command}`;
                }
                return target.exec(command, signal);
            } },
            runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agent: null,
            agentCommand: command, workspace: { hostRoot: '/h', targetRoot: '/t' }, onSessionEnd: () => undefined };
        const launch = await deliverSessionTargetLaunch({ ...input, sessionKey: 'darwin-local' });
        const placed = launch.executables[command]!;
        expect(await readFile(placed)).toEqual(macho(target.platform.arch));
        expect(agentCliExecs.splice(0)).toHaveLength(2);
        expect(channels).toHaveLength(1);
        await writeFile(placed, 'corrupted');
        const retry = await deliverSessionTargetLaunch({ ...input, sessionKey: 'darwin-retry' });
        expect(retry.executables[command]).toBe(placed);
        expect(await readFile(placed)).toEqual(macho(target.platform.arch));
        expect(agentCliExecs).toHaveLength(2);
        expect(channels).toHaveLength(2);
    });

    it('asks the target for the helper programs that lie beside this Machine\'s own Agent CLI', async () => {
        const { guest, target } = await localGuest();
        const { mkdir: mkdirAsync, symlink, writeFile: writeFileAsync } = await import('node:fs/promises');
        const installed = join(guest, 'host', 'bin');
        await mkdirAsync(installed, { recursive: true });
        await writeFileAsync(join(installed, 'fakerel'), macho(target.platform.arch));
        await writeFileAsync(join(installed, 'fakerel-helper'), 'helper-bytes', { mode: 0o755 });
        await writeFileAsync(join(installed, 'unrelated'), 'not part of it');
        // Installers put only a link to the program on PATH.
        const command = join(guest, 'path-bin', 'fakerel');
        await mkdirAsync(dirname(command), { recursive: true });
        await symlink(join(installed, 'fakerel'), command);
        const runtimeSpec = { id: 'fakerel', title: 'Fake release CLI', binaryName: 'fakerel', knownUserBinDirSuffixes: null,
            sourcePreferenceDefault: 'system-first' as const, manualInstallKind: null, manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
            managedInstall: { kind: 'github_release_binary' as const, githubRepo: 'example/fakerel', releaseTag: 'v1', binaryName: 'fakerel',
                assetNameByPlatform: { darwin: { arm64: 'd-a', x64: 'd-x' }, win32: { arm64: 'w-a', x64: 'w-x' }, linux: { arm64: 'l-a', x64: 'l-x' } },
                archiveEntriesByPlatform: { win32: [], linux: [], darwin: ['bin/fakerel', 'bin/fakerel-helper', 'resources/not-installed-here']
                    .map(path => ({ archivePath: path, destinationPath: path })) } } };
        const asked: string[] = [];
        const launch = await deliverSessionTargetLaunch({ sessionKey: 'own-cli', runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null,
            // A target that already holds whatever files it is asked for.
            target: { ...target, platform: { ...target.platform, os: 'darwin' as const },
                exec: async (guestCommand: string) => {
                    if (!guestCommand.includes('/.happier/agent-cli/')) return { status: 0, stdout: '', stderr: '' };
                    asked.push(...[...guestCommand.matchAll(/[0-9a-f]{64} {2}(\S+)$/gmu)].map(match => match[1]!));
                    return { status: 0, stdout: 'present\n', stderr: '' };
                } },
            agent: leasedAgent('fakerel', [], runtimeSpec), agentCommand: command,
            workspace: { hostRoot: '/h', targetRoot: '/t' }, onSessionEnd: () => undefined });
        expect(asked).toEqual(['bin/fakerel', 'bin/fakerel-helper']);
        expect(launch.executables[command]).toMatch(/\/agent-cli\/[0-9a-f]{64}\/bin\/fakerel$/u);
    });

    it.each(['ready', 'mkdir refused', 'both refused'] as const)('overlaps warm Agent CLI verification with private home setup (%s)', async outcome => {
        const { guest, target, channels } = await localGuest();
        const command = join(guest, 'controller-agent');
        await writeFile(command, macho(target.platform.arch));
        const input = {
            target: { ...target, platform: { ...target.platform, os: 'darwin' as const } },
            runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agent: null,
            agentCommand: command, workspace: { hostRoot: '/h', targetRoot: '/t' },
        };
        const cold = await deliverSessionTargetLaunch({ ...input, sessionKey: 'warm-overlap-seed', onSessionEnd() {} });
        const placed = cold.executables[command]!;
        const home = join(guest, '.happier', 'sessions', 'warm-overlap', 'agent-home');
        const releaseMkdir = createDeferred();
        const calls = { mkdir: 0, verify: 0 };
        let verificationSettled = false;
        const ended = sessionEnd();
        const mkdirRefusal = Object.assign(new Error('Guest refused private directory creation'), { code: 'intent_changed' });
        const verifyRefusal = Object.assign(new Error('Guest refused Agent CLI verification'), { code: 'provider_unavailable' });
        const warm = deliverSessionTargetLaunch({ ...input, sessionKey: 'warm-overlap', onSessionEnd: ended.onSessionEnd,
            target: { ...input.target, exec: async (guestCommand, signal) => {
                if (guestCommand.includes(home)) {
                    calls.mkdir++;
                    await releaseMkdir.promise;
                    if (outcome !== 'ready') throw mkdirRefusal;
                }
                if (guestCommand.includes('/.happier/agent-cli/') && guestCommand.includes('echo present')) {
                    calls.verify++;
                    if (outcome === 'both refused') {
                        signal?.addEventListener('abort', () => { verificationSettled = true; }, { once: true });
                        throw verifyRefusal;
                    }
                }
                return target.exec(guestCommand, signal);
            } },
        });
        void warm.catch(() => undefined);
        try {
            // Serial setup cannot issue both guest effects while mkdir is held.
            await vi.waitFor(() => expect(calls).toEqual({ mkdir: 1, verify: 1 }));
            if (outcome === 'both refused') await vi.waitFor(() => expect(verificationSettled).toBe(true));
            expect(existsSync(home)).toBe(false);
            releaseMkdir.resolve();
            if (outcome === 'ready') {
                await expect(warm).resolves.toMatchObject({ executables: { [command]: placed } });
                expect((await stat(home)).mode & 0o777).toBe(0o700);
                expect((await stat(placed)).mode & 0o777).toBe(0o700);
            } else {
                await expect(warm).rejects.toBe(mkdirRefusal);
                expect(existsSync(home)).toBe(false);
            }
            expect(channels).toHaveLength(1); // The only upload belonged to the cold seed.
            expect(calls).toEqual({ mkdir: 1, verify: 1 });
        } finally {
            releaseMkdir.resolve();
            await warm.catch(() => undefined);
            await ended.end();
        }
    });

    it('keeps a Darwin Agent home live across runner exit without an external flock utility', async () => {
        const { guest, target } = await localGuest();
        const { spawn } = await import('node:child_process');
        const ended = sessionEnd();
        const launch = await deliverSessionTargetLaunch({ target: { ...target, platform: { ...target.platform, os: 'darwin' },
            exec: (command, signal) => command.includes('command -v flock')
                ? Promise.resolve({ status: 0, stdout: '', stderr: '' }) : target.exec(command, signal) },
            sessionKey: 'darwin-live', onSessionEnd: ended.onSessionEnd, agent: null,
            runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null,
            workspace: { hostRoot: '/h', targetRoot: '/t' } });
        const base = join(guest, '.happier', 'sessions', 'darwin-live');
        expect(launch.lockPath).toBe(join(base, '.live'));
        const agent = spawn(launch.lockExecutable!, ['file-lock', '-s', launch.lockPath!, '--', 'sh', '-c', 'printf "ready\\n"; read -r end'], { stdio: ['pipe', 'pipe', 'ignore'] });
        try {
            await new Promise<void>((resolve, reject) => { agent.once('error', reject); agent.stdout.once('data', () => resolve()); });
            await ended.end();
            expect(existsSync(base)).toBe(true);
            agent.stdin.end();
            await new Promise(resolve => agent.once('close', resolve));
            await ended.end();
            expect(existsSync(base)).toBe(false);
        } finally { agent.kill(); }
    });

    it('delivers only the provider-declared credential entries and the Agent CLI; the Session end removes them', async () => {
        const { guest, target, channels } = await localGuest();
        const home = await agentHome();
        const { readFile: readFileAsync, readdir: readdirAsync } = await import('node:fs/promises');
        const custody = { open: async (request: ManagedSessionTargetRequest) => ({ ...target, exec: (command: string) => target.exec(command, request.lifetime) }) };
        const scope = createProviderLaunchResourceScope({ onCleanupError: () => undefined });
        const placed = await prepareSessionTargetPlacement({ request: { managedId: 'row-1' }, sessionKey: 'spawn-1', requesterAccountId: 'owner',
            holderVersion: 'v', readTrustedCallerPid: () => process.pid, runnerExit: Promise.resolve(), openManagedSessionTarget: custody.open as never, launchResourceScope: scope, socketPath: join(guest, 'relay.sock') });
        if (!placed.ok) throw new Error('unreachable');
        const launch = await deliverSessionTargetLaunch({ target: { ...target, exec: (command: string) => target.exec(command, placed.signal) },
            sessionKey: 'spawn-1', onSessionEnd: placed.onSessionEnd, agent: leasedAgent('codex', ['auth.json', 'accounts']),
            runnerEnvironment: { CODEX_HOME: home, HAPPIER_CODEX_PROVIDER_API_KEY: 'selected-provider-secret',
                CONNECTED_AGENT_TOKEN: 'selected-account-secret', UNRELATED_PATH: '/usr/share', HAPPIER_X: '1',
                HAPPIER_TOKEN: 'host-account-secret', AMBIENT_API_KEY: 'unselected-secret' },
            providerEnvironmentKeys: ['CODEX_HOME', 'HAPPIER_CODEX_PROVIDER_API_KEY', 'CONNECTED_AGENT_TOKEN', 'UNSET_PROVIDER_KEY'],
            materializedRoot: home, requestAuthMaterializedRoot: null,
            agentCommand: process.execPath, workspace: { hostRoot: '/host/ws', targetRoot: '/workspaces/ws' } });
        const base = join(guest, '.happier', 'sessions', 'spawn-1');
        expect(launch.env).toEqual({ CODEX_HOME: join(base, 'agent-home') });
        expect(launch.providerEnvironmentKeys).toEqual(['HAPPIER_CODEX_PROVIDER_API_KEY', 'CONNECTED_AGENT_TOKEN', 'UNSET_PROVIDER_KEY']);
        expect(JSON.stringify(launch)).not.toContain('selected-provider-secret');
        expect(JSON.stringify(launch)).not.toContain('host-account-secret');
        expect((await readdirAsync(join(base, 'agent-home'))).sort()).toEqual(['accounts', 'auth.json']);
        await expect(readFileAsync(join(base, 'agent-home', 'accounts', 'a1', 'token.json'), 'utf8')).resolves.toBe('fixture-account');
        const placedCli = launch.executables[process.execPath]!;
        expect(placedCli).toMatch(new RegExp(`^${join(guest, '.happier', 'agent-cli')}/[0-9a-f]{64}/node$`));
        expect((await readFileAsync(placedCli)).equals(await readFileAsync(process.execPath))).toBe(true);
        expect(launch.lockPath).toBe(join(base, '.live'));

        // A second Session reuses the one CLI copy (same digest): no second transfer.
        const channelsAfterFirst = channels.length;
        const second = sessionEnd();
        const again = await deliverSessionTargetLaunch({ target, sessionKey: 'spawn-2', onSessionEnd: second.onSessionEnd, agent: null,
            runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: process.execPath,
            workspace: { hostRoot: '/h', targetRoot: '/t' } });
        expect(again.executables[process.execPath]).toBe(placedCli);
        expect(channels).toHaveLength(channelsAfterFirst);

        // The Session exits: its delivered files are removed while the authority is still live, then it ends.
        await scope.transfer()?.();
        await expect.poll(() => placed.signal.aborted).toBe(true);
        await expect(readdirAsync(base)).rejects.toMatchObject({ code: 'ENOENT' });
        await second.end();
        await expect(readdirAsync(join(guest, '.happier', 'sessions', 'spawn-2'))).rejects.toMatchObject({ code: 'ENOENT' });
    }, 60_000);

    it('sets up private Session directories in one guest exec and sweeps only ended Sessions', async () => {
        const { guest, target } = await localGuest();
        const home = join(guest, "guest's home");
        const sessions = join(home, '.happier', 'sessions');
        const exec = vi.fn(target.exec);
        const signal = new AbortController().signal;
        const first = sessionEnd();
        const second = sessionEnd();
        const start = (sessionKey: string, onSessionEnd: typeof first.onSessionEnd) => deliverSessionTargetLaunch({
            target: { ...target, home, platform: { ...target.platform, home }, exec }, sessionKey, onSessionEnd, signal,
            agent: null, runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null,
            workspace: { hostRoot: '/h', targetRoot: '/t' },
        });
        try {
            expect(existsSync(sessions)).toBe(false);
            await start('active-1', first.onSessionEnd);
            // Wait for active-1's async post-launch sweep to finish before creating fixture dirs.
            await Promise.all(exec.mock.results.map(r => r.value));
            const firstSetupCalls = exec.mock.calls.length;
            const activeHome = join(sessions, 'active-1', 'agent-home');
            expect((await stat(activeHome)).mode & 0o777).toBe(0o700);
            await writeFile(join(activeHome, 'kept'), 'active');
            await mkdir(join(sessions, 'crashed-1', 'agent-home'), { recursive: true });
            await mkdir(join(sessions, 'live-1', 'agent-home'), { recursive: true });
            const holder = spawn(target.helperPath, ['file-lock', '-s', join(sessions, 'live-1', '.live'), '--',
                'sh', '-c', 'printf "ready\\n"; read -r end'], { stdio: ['pipe', 'pipe', 'ignore'] });
            const closed = once(holder, 'close');
            try {
                await Promise.race([once(holder.stdout, 'data'), closed.then(() => { throw new Error('Lock holder exited before ready'); })]);
                await start('spawn-3', second.onSessionEnd);
                await expect.poll(async () => (await readdir(sessions)).sort()).toEqual(['active-1', 'live-1', 'spawn-3']);
                await expect(readFile(join(activeHome, 'kept'), 'utf8')).resolves.toBe('active');
                expect((await stat(join(sessions, 'spawn-3', 'agent-home'))).mode & 0o777).toBe(0o700);
                expect(exec.mock.calls.every(([, operationSignal]) => operationSignal === signal)).toBe(true);
                expect(firstSetupCalls).toBeLessThanOrEqual(2);
            } finally {
                holder.stdin.end();
                await closed;
            }
        } finally {
            await second.end();
            await first.end();
        }
    }, 60_000);

    it('refuses launch when the private Session directory cannot be created', async () => {
        const { guest, target } = await localGuest();
        const base = join(guest, '.happier', 'sessions', 'blocked-mkdir');
        await mkdir(base, { recursive: true });
        await writeFile(join(base, 'agent-home'), 'file blocks mkdir');
        const ended = sessionEnd();
        try {
            await expect(deliverSessionTargetLaunch({ target, sessionKey: 'blocked-mkdir', onSessionEnd: ended.onSessionEnd,
                agent: null, runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null,
                workspace: { hostRoot: '/h', targetRoot: '/t' } })).rejects.toMatchObject({ code: 'provider_unavailable' });
        } finally { await ended.end(); }
    });

    it('a runner crash keeps the Session\'s delivered home while its Agent still holds it (adoption); a later placement sweeps it once released', async () => {
        const { guest, target } = await localGuest();
        const home = await agentHome();
        const { readdir: readdirAsync } = await import('node:fs/promises');
        const { spawn } = await import('node:child_process');
        const ended = sessionEnd();
        const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'spawn-8', onSessionEnd: ended.onSessionEnd, agent: leasedAgent('codex', ['auth.json']),
            runnerEnvironment: { CODEX_HOME: home }, materializedRoot: home, requestAuthMaterializedRoot: null, agentCommand: null,
            workspace: { hostRoot: '/h', targetRoot: '/t' } });
        const base = join(guest, '.happier', 'sessions', 'spawn-8');
        // The Session's Agent runs under the shared `.live` lock (as the target launch starts it) and outlives its runner.
        const agent = spawn(launch.lockExecutable!, ['file-lock', '-s', launch.lockPath!, '--', 'sleep', '30'], { stdio: 'ignore', detached: true });
        try {
            await expect.poll(async () => (await readdirAsync(base)).includes('.live')).toBe(true);
            await ended.end();
            expect((await readdirAsync(join(base, 'agent-home')))).toEqual(['auth.json']);
        } finally { process.kill(-agent.pid!, 'SIGKILL'); }
        await new Promise(resolve => agent.once('close', resolve));
        await deliverSessionTargetLaunch({ target, sessionKey: 'spawn-9', onSessionEnd: () => undefined,
            agent: null, runnerEnvironment: {}, materializedRoot: null, requestAuthMaterializedRoot: null, agentCommand: null,
            workspace: { hostRoot: '/h', targetRoot: '/t' } });
        await expect.poll(() => readdirAsync(base).then(() => 'exists', (error: NodeJS.ErrnoException) => error.code)).toBe('ENOENT');
    }, 60_000);

    it.each(['linux', 'darwin'] as const)('installs the Agent CLI through its %s vendor recipe with the delivered login', async os => {
        const { guest, target: nativeTarget, channels } = await localGuest();
        const target = { ...nativeTarget, platform: { ...nativeTarget.platform, os } };
        const home = await agentHome();
        const { readFile: readFileAsync, writeFile: writeFileAsync } = await import('node:fs/promises');
        // This Machine's CLI is a launcher script (like Muse's), which no target can be handed.
        const launcher = join(await mkdtemp(join(tmpdir(), 'stl-l-')), 'fake-agent'); directories.push(dirname(launcher));
        await writeFileAsync(launcher, '#!/bin/sh\n');
        // The vendor recipe downloads with the Session's own login: it must see the delivered credential home.
        const recipe = 'test -f "$CODEX_HOME/auth.json" && mkdir -p "$HOME/.local/bin" && printf "#!/bin/sh\\n" > "$HOME/.local/bin/fake-agent" '
            + '&& chmod 700 "$HOME/.local/bin/fake-agent" && echo run >> "$HOME/recipe-runs"';
        const agentRuntime = { id: 'fake', title: 'Fake CLI', binaryName: 'fake-agent', knownUserBinDirSuffixes: ['.local/bin'],
            sourcePreferenceDefault: 'system-first' as const, managedInstall: null, manualInstallKind: 'vendor_recipe' as const,
            manualInstallRecipes: { [os]: [{ cmd: 'sh', args: ['-c', recipe] }] }, acceptsJavaScriptFileOverride: false };
        const base = { target, runnerEnvironment: { CODEX_HOME: home }, materializedRoot: home, agent: leasedAgent('fake', ['auth.json'], agentRuntime),
            requestAuthMaterializedRoot: null, agentCommand: launcher, workspace: { hostRoot: '/h', targetRoot: '/t' } };
        let finishCopy!: () => void;
        const copy = new Promise<void>(resolve => { finishCopy = resolve; });
        const copyStarted = vi.fn();
        const launch = deliverSessionTargetLaunch({ ...base, sessionKey: 'spawn-5',
            onSessionEnd: () => undefined,
            projectFiles: { requesterAccountId: 'owner', activeServerDir: '/unused',
                projectFilesSourceWorkspace: { serverId: 'home', workspaceId: 'source', machineId: 'source-host', rootPath: '/h' },
                prepareSource: async () => {
                    copyStarted();
                    await copy;
                    return { targetRootPath: '/guest/copied', baseline: null };
                },
            } });
        try {
            await vi.waitFor(() => expect(copyStarted).toHaveBeenCalledTimes(1));
            expect(existsSync(join(guest, 'recipe-runs'))).toBe(false);
        } finally {
            finishCopy();
        }
        const delivered = await launch;
        expect(delivered.executables[launcher]).toBe(join(guest, '.local', 'bin', 'fake-agent'));
        expect(channels.flat().join(' ')).not.toContain('CODEX_HOME=');
        expect(existsSync(join(guest, '.happier', 'sessions', 'spawn-5', 'install.environment'))).toBe(false);

        // Installed once per target: a later Session finds it and runs no recipe.
        const again = await deliverSessionTargetLaunch({ ...base, sessionKey: 'spawn-6',
            onSessionEnd: () => undefined });
        expect(again.executables[launcher]).toBe(join(guest, '.local', 'bin', 'fake-agent'));
        await expect(readFileAsync(join(guest, 'recipe-runs'), 'utf8')).resolves.toBe('run\n');

        // A recipe that cannot complete in the target (missing tool, failed download) is a typed refusal.
        const { guest: other, target: bare } = await localGuest();
        await expect(deliverSessionTargetLaunch({ ...base, target: { ...bare, platform: { ...bare.platform, os } }, sessionKey: 'spawn-7',
            agent: leasedAgent('fake', ['auth.json'], { ...agentRuntime, manualInstallRecipes: { [os]: [{ cmd: 'sh', args: ['-c', 'exit 3'] }] } }),
            onSessionEnd: () => undefined }))
            .rejects.toMatchObject({ code: 'agent_cli_target_unavailable' });
        expect(existsSync(join(other, '.local', 'bin', 'fake-agent'))).toBe(false);
    }, 60_000);

    it('visits only declared credential paths and delivers exactly their regular files', async () => {
        const { target } = await localGuest();
        const home = await agentHome();
        await Promise.all(Array.from({ length: 64 }, async (_, index) => {
            const directory = join(home, 'history', String(index));
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, 'turn.json'), '{}');
        }));
        await writeFile(join(home, 'CASE.json'), 'case-distinct file');
        const outside = join(dirname(home), 'outside');
        await mkdir(outside);
        await writeFile(join(outside, 'token.json'), 'must stay on the host');
        await symlink(outside, join(home, 'linked'), 'dir');
        await symlink(join(outside, 'token.json'), join(home, 'accounts', 'linked.json'), 'file');
        await symlink(join(outside, 'token.json'), join(home, 'linked.json'), 'file');

        const fs = await import('node:fs/promises');
        const reads = vi.spyOn(fs, 'readdir');
        const stats = vi.spyOn(fs, 'stat');
        const lstats = vi.spyOn(fs, 'lstat');
        const end = sessionEnd();
        try {
            const launch = await deliverSessionTargetLaunch({ target, sessionKey: 'declared-credentials',
                onSessionEnd: end.onSessionEnd, runnerEnvironment: {}, materializedRoot: home, requestAuthMaterializedRoot: null,
                agent: leasedAgent('codex', ['auth.json', 'accounts', 'accounts/a1/token.json', 'linked/token.json',
                    'linked.json', 'missing', 'case.json', '../outside/token.json', './config.toml', join(home, 'hooks.json')]),
                agentCommand: null, workspace: { hostRoot: '/h', targetRoot: '/t' } });
            const delivered = join(launch.runtimeHome!, 'agent-home');
            expect((await readdir(delivered)).sort()).toEqual(['accounts', 'auth.json']);
            expect(await readdir(join(delivered, 'accounts'))).toEqual(['a1']);
            expect(await readdir(join(delivered, 'accounts', 'a1'))).toEqual(['token.json']);
            await expect(readFile(join(delivered, 'auth.json'), 'utf8')).resolves.toBe('fixture-credential');
            await expect(readFile(join(delivered, 'accounts', 'a1', 'token.json'), 'utf8')).resolves.toBe('fixture-account');

            const homePaths = (calls: readonly (readonly unknown[])[]) => calls.map(([path]) => String(path))
                .filter(path => path === home || path.startsWith(`${home}/`)).map(path => path.slice(home.length + 1));
            expect({
                directoryReads: homePaths(reads.mock.calls).sort(),
                pathProbes: [...homePaths(stats.mock.calls), ...homePaths(lstats.mock.calls)].sort(),
            }).toEqual({
                directoryReads: ['', 'accounts', 'accounts/a1'],
                pathProbes: [],
            });
        } finally {
            reads.mockRestore();
            stats.mockRestore();
            lstats.mockRestore();
            await end.end();
        }
    });

    it.for([
        { os: 'linux', failure: null, samePlatform: false },
        { os: 'darwin', failure: null, samePlatform: false },
        { os: 'linux', failure: 'workspace', samePlatform: false },
        { os: 'linux', failure: 'release', samePlatform: false },
        { os: 'linux', failure: null, samePlatform: true },
    ] as const)('overlaps Copy once with a staged $os release ($samePlatform same platform, $failure failure)', { timeout: 60_000 }, async ({ os, failure, samePlatform }, context) => {
        if (samePlatform && process.platform !== 'linux') context.skip();
        const { guest, target, channels } = await localGuest();
        const { mkdir: mkdirAsync, readFile: readFileAsync, writeFile: writeFileAsync } = await import('node:fs/promises');
        const targetArch = samePlatform ? target.platform.arch : target.platform.arch === 'x64' ? 'arm64' as const : 'x64' as const;
        const elf = (arch: 'x64' | 'arm64') => { const header = Buffer.alloc(64); header.writeUInt32BE(0x7f454c46, 0); header[4] = 2; header[5] = 1; header.writeUInt16LE(arch === 'arm64' ? 0xb7 : 0x3e, 18); return header; };
        const binary = os === 'darwin' ? macho : elf;
        const hostCli = join(await mkdtemp(join(tmpdir(), 'stl-h-')), 'fakerel'); directories.push(dirname(hostCli));
        await writeFileAsync(hostCli, samePlatform ? '#!/bin/sh\n' : binary(target.platform.arch));
        const tools = await mkdtemp(join(tmpdir(), 'stl-tools-')); directories.push(tools);
        const archiveEntries = [
            { archivePath: 'bin/fakerel', destinationPath: 'bin/fakerel' },
            { archivePath: 'resources/helper', destinationPath: 'resources/helper' },
        ];
        const runtimeSpec = { id: 'fakerel', title: 'Fake release CLI', binaryName: 'fakerel', knownUserBinDirSuffixes: null,
            sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
            managedInstall: { kind: 'github_release_binary', githubRepo: 'example/fakerel', releaseTag: samePlatform ? undefined : 'v1', binaryName: 'fakerel',
                assetNameByPlatform: { darwin: { arm64: 'fakerel-aarch64-apple-darwin.tar.gz', x64: 'fakerel-x86_64-apple-darwin.tar.gz' }, win32: { arm64: 'w-a', x64: 'w-x' },
                    linux: { arm64: 'fakerel-aarch64-unknown-linux-musl.tar.gz', x64: 'fakerel-x86_64-unknown-linux-musl.tar.gz' } },
                archiveEntriesByPlatform: { win32: [], linux: archiveEntries, darwin: archiveEntries } } } satisfies AgentCliRuntimeDescriptor;
        // Only GitHub (release listing, asset download) is the boundary; selection, staging, promotion are the installer's own.
        const downloads: string[] = [];
        const downloadStarted = createDeferred<string>();
        const sourceStarted = createDeferred();
        const transferStarted = createDeferred();
        const downloadGate = createDeferred();
        const workspaceGate = createDeferred();
        const primaryFailure = Object.assign(new Error('preparation failed'), { code: 'workspace_source_operation_unavailable' });
        let workspaceSignal: AbortSignal | undefined;
        let downloadSignal: AbortSignal | undefined;
        async function waitForPreparation(gate: typeof workspaceGate, signal?: AbortSignal) {
            const abort = () => gate.reject(signal?.reason);
            signal?.throwIfAborted();
            signal?.addEventListener('abort', abort, { once: true });
            try { await gate.promise; } finally { signal?.removeEventListener('abort', abort); }
        }
        const assets = ['aarch64', 'x86_64'].map(arch => ({ name: `fakerel-${arch}-${os === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl'}.tar.gz`,
            browser_download_url: `https://example.test/${arch}`, digest: `sha256:${'c'.repeat(64)}` }));
        const agentCliInstall = { env: { ...process.env, HAPPIER_MANAGED_TOOLS_ROOT: tools },
            deps: {
                fetchGitHubReleaseByTag: async () => ({ assets }),
                fetchGitHubLatestRelease: async () => ({ tag_name: 'v2', assets }),
                downloadGitHubReleaseAsset: async (params: { url: string; destinationPath: string; signal?: AbortSignal }) => {
                    downloads.push(params.url);
                    await writeFileAsync(params.destinationPath, 'archive');
                    downloadSignal = params.signal;
                    downloadStarted.resolve(params.destinationPath);
                    await waitForPreparation(downloadGate, params.signal);
                },
                extractGitHubReleaseAsset: async (params: { outputDir?: string; archiveEntries?: ReadonlyArray<{ destinationPath: string }> }) => {
                    const arch = downloads.at(-1)!.endsWith('aarch64') ? 'arm64' : 'x64';
                    for (const entry of params.archiveEntries ?? []) {
                        const path = join(params.outputDir!, ...entry.destinationPath.split('/'));
                        await mkdirAsync(dirname(path), { recursive: true });
                        await writeFileAsync(path, entry.destinationPath === 'bin/fakerel' ? binary(arch) : 'helper-bytes', { mode: 0o755 });
                    }
                } } };
        const machineCommand = () => resolveAgentCliManagedCommandPathForRuntime(runtimeSpec, { processEnv: agentCliInstall.env });
        const incumbent = Buffer.concat([binary(target.platform.arch), Buffer.from('machine release v1')]);
        if (samePlatform) {
            await mkdirAsync(dirname(machineCommand()), { recursive: true });
            await writeFileAsync(machineCommand(), incumbent, { mode: 0o755 });
        }
        const base = { target: { ...target, platform: { ...target.platform, os, arch: targetArch } }, runnerEnvironment: {}, materializedRoot: null,
            agent: leasedAgent('fakerel', [], runtimeSpec), requestAuthMaterializedRoot: null, agentCommand: hostCli,
            workspace: { hostRoot: '/h', targetRoot: '/t' }, onSessionEnd: () => undefined, agentCliInstall };
        const source = { serverId: 'home', workspaceId: 'source', machineId: 'source-host', rootPath: '/host/source' };
        const pending = deliverSessionTargetLaunch({ ...base, sessionKey: 'spawn-20',
            target: { ...base.target, openChannel: argv => {
                transferStarted.resolve();
                return target.openChannel(argv);
            } },
            projectFiles: {
                requesterAccountId: 'owner',
                selection: { kind: 'copy_once' }, activeServerDir: '/unused', projectFilesSourceWorkspace: source,
                prepareSource: async ({ targetRootPath, signal }) => {
                    workspaceSignal = signal;
                    sourceStarted.resolve();
                    await waitForPreparation(workspaceGate, signal);
                    return { targetRootPath, baseline: null };
                },
            },
        });
        const settled = pending.catch(() => undefined);
        let archive: string;
        try {
            archive = await Promise.race([downloadStarted.promise, pending.then(() => { throw new Error('Expected a cold download'); })]);
            // The project files first ask the target whether it already holds them, so their work may start after the download.
            await Promise.race([sourceStarted.promise, pending.then(() => { throw new Error('Expected the project files to be prepared'); })]);
            expect(workspaceSignal).toBeDefined();
            expect(downloadSignal).toBe(workspaceSignal);

            if (failure === 'workspace') {
                workspaceGate.reject(primaryFailure);
                await expect(pending).rejects.toBe(primaryFailure);
                expect(downloadSignal?.reason).toBe(primaryFailure);
            } else if (failure === 'release') {
                downloadGate.reject(primaryFailure);
                await expect(pending).rejects.toMatchObject({ code: 'agent_cli_target_unavailable' });
                expect(workspaceSignal?.reason).toMatchObject({ code: 'agent_cli_target_unavailable' });
            }
            if (failure) {
                await expect(stat(dirname(archive))).rejects.toMatchObject({ code: 'ENOENT' });
                expect(channels).toHaveLength(0);
                return;
            }
            downloadGate.resolve();
            await Promise.race([transferStarted.promise, pending.then(() => { throw new Error('Expected a cold transfer'); })]);
        } finally {
            downloadGate.resolve();
            workspaceGate.resolve();
            await settled;
        }
        const launch = await pending;
        expect(launch.workspace?.hostRoot).toBe(source.rootPath);
        const placedCli = launch.executables[hostCli]!;
        expect(placedCli).toMatch(new RegExp(`^${join(guest, '.happier', 'agent-cli')}/[0-9a-f]{64}/bin/fakerel$`));
        expect(downloads).toEqual([`https://example.test/${targetArch === 'arm64' ? 'aarch64' : 'x86_64'}`]);
        expect((await readFileAsync(placedCli)).equals(binary(targetArch))).toBe(true);
        await expect(readFileAsync(join(dirname(dirname(placedCli)), 'resources', 'helper'), 'utf8')).resolves.toBe('helper-bytes');
        if (samePlatform) await expect(readFileAsync(machineCommand())).resolves.toEqual(incumbent);
        else expect(existsSync(join(tools, 'providers', 'fakerel'))).toBe(false);
        expect(existsSync(join(tools, 'targets', `${os}-${targetArch}`, 'providers', 'fakerel', ...(samePlatform ? [] : ['v1'])))).toBe(true);
        const transfers = channels.length;
        expect(transfers).toBe(2);

        // A later Session reuses both the staged release (no download) and the target's copy (no transfer).
        const again = await deliverSessionTargetLaunch({ ...base, sessionKey: 'spawn-21' });
        expect(again.executables[hostCli]).toBe(placedCli);
        expect(downloads).toHaveLength(1);
        expect(channels).toHaveLength(transfers);

        if (samePlatform) {
            const command = machineCommand();
            const direct = await deliverSessionTargetLaunch({ ...base, agentCommand: command, sessionKey: 'spawn-22' });
            await expect(readFileAsync(direct.executables[command]!)).resolves.toEqual(incumbent);
            expect(downloads).toHaveLength(1);
        }
    });

    it('reads the Agent\'s declared auth files and install recipe from the leased catalog; a nested auth path (Muse `muse/auth.json`) crosses alone', async () => {
        const { guest, target } = await localGuest();
        const commands: string[] = [];
        const { mkdir: mkdirAsync, readdir: readdirAsync, writeFile: writeFileAsync, readFile: readFileAsync } = await import('node:fs/promises');
        // The Session's materialized native home (Muse: XDG_CONFIG_HOME) with the auth file next to config that must not cross.
        const home = await mkdtemp(join(tmpdir(), 'stl-muse-')); directories.push(home);
        await mkdirAsync(join(home, 'muse'), { recursive: true });
        await writeFileAsync(join(home, 'muse', 'auth.json'), 'fixture-login');
        await writeFileAsync(join(home, 'muse', 'settings.json'), '{}');
        await writeFileAsync(join(home, 'muse', 'trust.json'), '{}');
        const launcher = join(await mkdtemp(join(tmpdir(), 'stl-l-')), 'fixture-muse'); directories.push(dirname(launcher));
        await writeFileAsync(launcher, '#!/bin/sh\n');
        // A fixture-only binary name: the fixture guest is this host, whose own PATH may hold a real `muse`.
        // Muse's installer downloads with the login: it only succeeds when the declared auth file reached the target.
        const recipe = 'test -n "$SELECTED_INSTALL_TOKEN" && test -f "$XDG_CONFIG_HOME/muse/auth.json" && mkdir -p "$HOME/.local/bin" && printf "#!/bin/sh\\n" > "$HOME/.local/bin/fixture-muse" '
            + '&& chmod 700 "$HOME/.local/bin/fixture-muse" && echo run >> "$HOME/recipe-runs"';
        const runtimeSpec = { id: 'muse', title: 'Muse CLI', binaryName: 'fixture-muse', knownUserBinDirSuffixes: ['.local/bin'],
            sourcePreferenceDefault: 'system-first' as const, managedInstall: null, manualInstallKind: 'vendor_recipe' as const,
            manualInstallRecipes: { linux: [{ cmd: 'sh', args: ['-c', recipe] }] }, acceptsJavaScriptFileOverride: false };
        const launch = await deliverSessionTargetLaunch({ target: { ...target, exec: (command, signal) => {
            commands.push(command); return target.exec(command, signal);
        } }, sessionKey: 'spawn-10', agent: leasedAgent('muse', ['muse/auth.json'], runtimeSpec),
            onSessionEnd: () => undefined,
            runnerEnvironment: { XDG_CONFIG_HOME: home, SELECTED_INSTALL_TOKEN: 'fixture-install-secret' },
            providerEnvironmentKeys: ['XDG_CONFIG_HOME', 'SELECTED_INSTALL_TOKEN'], materializedRoot: home, requestAuthMaterializedRoot: null,
            agentCommand: launcher, workspace: { hostRoot: '/h', targetRoot: '/t' } });
        const agentHome = join(guest, '.happier', 'sessions', 'spawn-10', 'agent-home');
        expect(launch.env).toEqual({ XDG_CONFIG_HOME: agentHome });
        expect((await readdirAsync(agentHome, { recursive: true })).sort()).toEqual(['muse', join('muse', 'auth.json')]);
        await expect(readFileAsync(join(agentHome, 'muse', 'auth.json'), 'utf8')).resolves.toBe('fixture-login');
        expect(launch.executables[launcher]).toBe(join(guest, '.local', 'bin', 'fixture-muse'));
        await expect(readFileAsync(join(guest, 'recipe-runs'), 'utf8')).resolves.toBe('run\n');
        expect(JSON.stringify(commands)).not.toContain('fixture-install-secret');
        expect(existsSync(join(guest, '.happier', 'sessions', 'spawn-10', 'install.environment'))).toBe(false);
    }, 60_000);

    it('refuses what a target cannot use: a loopback credential, an undeclared Agent home, a script or foreign-architecture CLI', async () => {
        const { target } = await localGuest();
        const base = { target, sessionKey: 'spawn-4', runnerEnvironment: {}, materializedRoot: null, agent: null, onSessionEnd: () => undefined,
            workspace: { hostRoot: '/h', targetRoot: '/t' } };
        // The two names of the workspace must not overlap: `/workspace/a/x` would be both a Session path and a target path.
        for (const workspace of [{ hostRoot: '/workspace/a', targetRoot: '/workspace' }, { hostRoot: '/srv', targetRoot: '/srv/ws' }]) {
            await expect(deliverSessionTargetLaunch({ ...base, workspace, requestAuthMaterializedRoot: null, agentCommand: process.execPath }))
                .rejects.toMatchObject({ code: 'workspace_root_unsafe' });
        }
        await expect(deliverSessionTargetLaunch({ ...base, requestAuthMaterializedRoot: '/host/request-auth', agentCommand: process.execPath }))
            .rejects.toMatchObject({ code: 'connected_service_target_unsupported' });
        await expect(deliverSessionTargetLaunch({ ...base, materializedRoot: await agentHome(), requestAuthMaterializedRoot: null, agentCommand: null }))
            .rejects.toMatchObject({ code: 'connected_service_target_unsupported' });
        const script = join(await mkdtemp(join(tmpdir(), 'stl-s-')), 'agent.sh'); directories.push(dirname(script));
        const { writeFile: writeFileAsync } = await import('node:fs/promises');
        await writeFileAsync(script, '#!/bin/sh\n');
        const scriptFailure = await deliverSessionTargetLaunch({ ...base, requestAuthMaterializedRoot: null, agentCommand: script })
            .then(() => { throw new Error('Expected target refusal'); }, error => error);
        expect(scriptFailure).toMatchObject({ code: 'agent_cli_target_unavailable' });
        expect(projectSessionTargetLaunchFailure(scriptFailure)).toMatchObject({ errorDetail: {
            code: 'agent_cli_target_unavailable', message: expect.stringContaining('target:'),
        } });
        await expect(deliverSessionTargetLaunch({ ...base, requestAuthMaterializedRoot: null, agentCommand: process.execPath,
            target: { ...target, platform: { ...target.platform, arch: target.platform.arch === 'x64' ? 'arm64' : 'x64' } } }))
            .rejects.toMatchObject({ code: 'agent_cli_target_unavailable' });
        // An Agent that can never run there is refused at once, not after the Project files were copied.
        await expect(deliverSessionTargetLaunch({ ...base, requestAuthMaterializedRoot: null, agentCommand: script,
            projectFiles: { requesterAccountId: 'owner', selection: { kind: 'copy_once' }, activeServerDir: '/unused',
                projectFilesSourceWorkspace: { serverId: 'home', workspaceId: 'source', machineId: 'source-host', rootPath: '/host/source' },
                prepareSource: async ({ signal }) => await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) } }))
            .rejects.toMatchObject({ code: 'agent_cli_target_unavailable' });
    });

    it.each([
        ['declares that it needs this computer, though its program could be copied', { sessionTarget: 'unsupported' }, process.execPath],
        ['is a script started by a native runtime', {}, null],
    ])('refuses before it touches the target when the Agent %s', async (_name, sessions, program) => {
        const { guest, target, channels } = await localGuest();
        const script = join(await mkdtemp(join(tmpdir(), 'stl-n-')), 'cli.js'); directories.push(dirname(script));
        await writeFile(script, '#!/usr/bin/env node\n');
        const prepareSource = vi.fn();
        await expect(deliverSessionTargetLaunch({ target, sessionKey: 'spawn-30', runnerEnvironment: {}, materializedRoot: null,
            requestAuthMaterializedRoot: null, onSessionEnd: () => undefined, workspace: { hostRoot: '/h', targetRoot: '/t' },
            agentCommand: process.execPath, agentProgram: program ?? script,
            agent: leasedAgent('fixture', [], { id: 'fixture', title: 'Fixture', binaryName: 'fixture', knownUserBinDirSuffixes: null,
                sourcePreferenceDefault: 'system-first', managedInstall: null, manualInstallKind: null, manualInstallRecipes: null,
                acceptsJavaScriptFileOverride: true }, sessions),
            projectFiles: { requesterAccountId: 'owner', selection: { kind: 'copy_once' }, activeServerDir: '/unused',
                projectFilesSourceWorkspace: { serverId: 'home', workspaceId: 'source', machineId: 'source-host', rootPath: '/host/source' },
                prepareSource } })).rejects.toMatchObject({ code: 'agent_cli_target_unavailable' });
        expect(prepareSource).not.toHaveBeenCalled();
        expect(channels).toHaveLength(0);
        expect(existsSync(join(guest, '.happier', 'sessions', 'spawn-30'))).toBe(false);
    });

    it('F8/A2: rejects same-length altered guest CLI binary on warm reuse and invalidates host stat-keyed digest when host file changes', async () => {
        const { target, channels } = await localGuest();
        const hostDir = await mkdtemp(join(tmpdir(), 'stl-a2-')); directories.push(hostDir);
        const command = join(hostDir, 'agent-bin');
        const elf = (fill: number, size = 128) => {
            const buf = Buffer.alloc(size, fill);
            buf.writeUInt32BE(0x7f454c46, 0);
            buf[4] = 2;
            buf[5] = 1;
            buf.writeUInt16LE(target.platform.arch === 'arm64' ? 0xb7 : 0x3e, 18);
            return buf;
        };
        const originalBytes = elf(1, 128);
        await writeFile(command, originalBytes);
        const base = {
            target,
            runnerEnvironment: {},
            materializedRoot: null,
            requestAuthMaterializedRoot: null,
            agent: null,
            agentCommand: command,
            workspace: { hostRoot: '/h', targetRoot: '/t' },
            onSessionEnd: () => undefined,
        };
        const first = await deliverSessionTargetLaunch({ ...base, sessionKey: 'a2-cold' });
        const placed = first.executables[command]!;
        const coldChannels = channels.length;

        // Warm reuse with intact guest bytes does not re-upload.
        const second = await deliverSessionTargetLaunch({ ...base, sessionKey: 'a2-warm' });
        expect(second.executables[command]).toBe(placed);
        expect(channels).toHaveLength(coldChannels);

        // F8: Mutate reused guest binary to different bytes of the EXACT SAME byte length (keeping +x).
        const tamperedSameLength = elf(9, originalBytes.length);
        expect(tamperedSameLength.length).toBe(originalBytes.length);
        await writeFile(placed, tamperedSameLength, { mode: 0o700 });

        const repaired = await deliverSessionTargetLaunch({ ...base, sessionKey: 'a2-f8-repaired' });
        expect(repaired.executables[command]).toBe(placed);
        expect(channels).toHaveLength(coldChannels + 1);
        expect(await readFile(placed)).toEqual(originalBytes);

        // Changing host binary size/mtime must invalidate the stat-keyed host digest cache.
        await writeFile(command, elf(2, 192));
        const third = await deliverSessionTargetLaunch({ ...base, sessionKey: 'a2-updated' });
        expect(third.executables[command]).not.toBe(placed);
        expect(channels).toHaveLength(coldChannels + 2);
    }, 60_000);

    it('A3: batches guest credential files into 1 tar channel call and runs ended-session sweep off the launch critical path', async () => {
        const { guest, target, channels } = await localGuest();
        const home = await agentHome();
        await mkdir(join(home, 'accounts', 'a2'), { recursive: true });
        await writeFile(join(home, 'accounts', 'a2', 'token.json'), 'fixture-account-2');
        const sessions = join(guest, '.happier', 'sessions');
        await mkdir(join(sessions, 'stale-ended', 'agent-home'), { recursive: true });

        const putFileCalls: string[] = [];
        let releaseSweep!: () => void;
        let sweepStarted = false;
        const sweepGate = new Promise<void>(resolve => { releaseSweep = resolve; });
        const trackedTarget = {
            ...target,
            putFile: async (path: string, bytes: Uint8Array) => {
                putFileCalls.push(path);
                await target.putFile(path, bytes);
            },
            exec: async (cmd: string, signal?: AbortSignal) => {
                if (cmd.includes('file-lock -n -x')) {
                    sweepStarted = true;
                    await sweepGate;
                }
                return target.exec(cmd, signal);
            },
        };
        const ended = sessionEnd();
        try {
            const launch = await deliverSessionTargetLaunch({
                target: trackedTarget,
                sessionKey: 'a3-batched',
                onSessionEnd: ended.onSessionEnd,
                agent: leasedAgent('codex', ['auth.json', 'accounts']),
                runnerEnvironment: { CODEX_HOME: home },
                materializedRoot: home,
                requestAuthMaterializedRoot: null,
                agentCommand: null,
                workspace: { hostRoot: '/h', targetRoot: '/t' },
            });
            // Batched tar stream over 1 openChannel: 0 serial putFile calls.
            expect(putFileCalls).toHaveLength(0);
            expect(channels).toHaveLength(1);
            const agentHomeGuest = join(sessions, 'a3-batched', 'agent-home');
            expect(launch.env).toEqual({ CODEX_HOME: agentHomeGuest });
            await expect(readFile(join(agentHomeGuest, 'auth.json'), 'utf8')).resolves.toBe('fixture-credential');
            await expect(readFile(join(agentHomeGuest, 'accounts', 'a1', 'token.json'), 'utf8')).resolves.toBe('fixture-account');
            await expect(readFile(join(agentHomeGuest, 'accounts', 'a2', 'token.json'), 'utf8')).resolves.toBe('fixture-account-2');
            expect((await stat(agentHomeGuest)).mode & 0o777).toBe(0o700);

            // Launch returned before the gated sweep finished; releasing the gate completes the sweep.
            await expect.poll(() => sweepStarted).toBe(true);
            expect(existsSync(join(sessions, 'stale-ended'))).toBe(true);
            releaseSweep();
            await expect.poll(() => existsSync(join(sessions, 'stale-ended'))).toBe(false);
        } finally {
            releaseSweep();
            await ended.end();
        }
    }, 60_000);

    it.each(['empty', 'archive', 'workspace failure', 'transfer failure'] as const)(
        'prepares guest Session files with scoped custody (%s)', async scenario => {
        const { target: guest, channels } = await localGuest();
        const directory = await mkdtemp(join(tmpdir(), 'session-target-sync-overlap-'));
        directories.push(directory);
        const agentCommand = join(directory, 'fixture-agent');
        const header = Buffer.alloc(20);
        header.writeUInt32BE(0x7f454c46);
        header[4] = 2;
        header[5] = 1;
        header.writeUInt16LE(guest.platform.arch === 'arm64' ? 183 : 62, 18);
        await writeFile(agentCommand, header);

        const archive = scenario === 'archive';
        const materializedRoot = archive ? await agentHome() : null;
        const ended = sessionEnd();
        const sessionRoot = join(guest.home, '.happier', 'sessions', 'sync-overlap');
        const mkdirEntered = createDeferred();
        const workspaceEntered = createDeferred<AbortSignal>();
        const transferEntered = createDeferred<AbortSignal>();
        const directoryResult = createDeferred();
        const workspaceResult = createDeferred();
        const transferResult = createDeferred();
        const failure = new Error('transfer or workspace failed');
        let cleanupBound = false;
        let settled = false;
        const launch = deliverSessionTargetLaunch({
            target: {
                ...guest,
                exec: async (command, signal) => {
                    if (command.includes('mkdir -p') && command.includes('agent-home')) {
                        mkdirEntered.resolve();
                        expect(cleanupBound).toBe(true);
                        await directoryResult.promise;
                        // The guest may already have issued mkdir when the host aborts.
                        const result = await guest.exec(command);
                        if (signal?.aborted) throw signal.reason;
                        return result;
                    }
                    if (command.includes('/.happier/agent-cli/') && command.includes('echo present')) {
                        transferEntered.resolve(signal!);
                        await transferResult.promise;
                        return { status: 0, stdout: 'present', stderr: '' };
                    }
                    return guest.exec(command, signal);
                },
            },
            sessionKey: 'sync-overlap',
            runnerEnvironment: {},
            agent: archive ? leasedAgent('fixture', ['auth.json']) : null,
            agentCommand,
            materializedRoot,
            requestAuthMaterializedRoot: null,
            workspace: { hostRoot: '/host/source', targetRoot: '/guest/source' },
            onSessionEnd: step => { ended.onSessionEnd(step); cleanupBound = true; },
            projectFiles: {
                requesterAccountId: 'owner',
                activeServerDir: '/unused',
                projectFilesSourceWorkspace: { serverId: 'home', workspaceId: 'source', machineId: 'source-host', rootPath: '/host/source' },
                selection: { kind: 'sync', mode: 'keep_synced' },
                prepareSync: async ({ signal }) => {
                    workspaceEntered.resolve(signal);
                    await workspaceResult.promise;
                    return { relationshipId: 'sync-1' };
                },
            },
        }).finally(() => { settled = true; });
        void launch.catch(() => {});
        try {
            const [workspaceSignal, transferSignal] = await Promise.all([workspaceEntered.promise, transferEntered.promise]);
            if (archive) {
                expect(channels).toEqual([]);
                expect(existsSync(sessionRoot)).toBe(false);
                expect(cleanupBound).toBe(false);
            } else {
                await vi.waitFor(() => expect(cleanupBound).toBe(true), { timeout: 500 });
                await mkdirEntered.promise;
            }
            if (scenario === 'workspace failure' || scenario === 'transfer failure') {
                const [failed, sibling] = scenario === 'workspace failure'
                    ? [workspaceResult, transferResult] : [transferResult, workspaceResult];
                failed.reject(failure);
                await vi.waitFor(() => expect(workspaceSignal.reason).toBe(failure));
                expect(transferSignal.reason).toBe(failure);
                sibling.reject(new Error('sibling also failed'));
                await new Promise(resolve => setImmediate(resolve));
                expect(settled).toBe(false);
                directoryResult.resolve();
                await expect(launch).rejects.toBe(failure);
                expect(existsSync(join(sessionRoot, 'agent-home'))).toBe(true);
            } else {
                workspaceResult.resolve();
                transferResult.resolve();
                directoryResult.resolve();
                await expect(launch).resolves.toMatchObject({
                    executables: { [agentCommand]: expect.stringContaining('/agent-cli/') },
                });
                expect((await stat(join(sessionRoot, 'agent-home'))).mode & 0o777).toBe(0o700);
                if (archive) {
                    expect(channels).toHaveLength(1);
                    expect(await readFile(join(sessionRoot, 'agent-home', 'auth.json'), 'utf8')).toBe('fixture-credential');
                }
            }
        } finally {
            workspaceResult.resolve();
            transferResult.resolve();
            directoryResult.resolve();
            await launch.catch(() => {});
            await ended.end();
        }
        expect(existsSync(sessionRoot)).toBe(false);
    });
});
