import * as filesystem from 'node:fs/promises';
import * as nativeProcess from '@happier-dev/cli-common/process';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { withTempDir } from '@/testkit/fs/tempDir';
import { authorizePluginExecLaunchForHost, authorizeResolvedProjectExecLaunchForHost,
    createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { admitAgentIsolationLaunchForHost, createMemberProjectAccess, type HostAgentIsolationLaunchSnapshot,
    type HostRequesterExecutionIdentity } from './agentIsolationLaunchPolicy';
import { createAgentIsolationSessionContext } from './agentIsolationSessionContext';
import { logger } from '@/ui/logger';
import { deriveAgentIsolationMemberIdentity } from './provisioning';
import { readAgentLaunchFrame, type AgentLaunchCwdResolution } from './agentLaunchFrame';
import { resolveAgentLaunchCwd } from './agentLaunchShim';
import { createIsolatedWorkerWorkspaceAccessReconciler } from './reconcileIsolatedWorkerWorkspaceAccess';

vi.mock('node:fs/promises', async importOriginal => {
    const actual = await importOriginal<typeof filesystem>();
    return { ...actual, realpath: vi.fn(actual.realpath) };
});

vi.mock('@happier-dev/cli-common/process', async importOriginal => {
    const actual = await importOriginal<typeof nativeProcess>();
    return { ...actual, execFileWithDeadline: vi.fn(actual.execFileWithDeadline) };
});

it.skipIf(process.platform !== 'linux')('admits a shared-agent Session with its prepared native home before any Project exists', async () => {
    await withTempDir('shared-session-native-home-', async home => {
        const requester = { serverId: 'home', accountId: 'member', machineId: 'machine', installationId: 'installation' };
        const material = { runtimeHome: join(home, 'runtime'), environment: {}, selectedMaterials: [] };
        const context = createAgentIsolationSessionContext({
            machine: { read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] }) },
            managedHappierBinaryPath: '/managed/happier', sessionRequester: requester,
            sessionRequesterHomeServerIdentityId: 'home', hostHomeServerIdentityId: 'home',
            sessionCustodianAccountId: 'owner', readMaterial: () => material,
        });
        const launch = await authorizeResolvedProjectExecLaunchForHost({
            launch: { command: '/bin/echo', args: ['ready'], cwd: home, env: {} },
            agentIsolation: context, agentNativeLaunch: true,
            sessionMcpContext: { v: 1, socketPath: join(home, 'mcp.sock'), bearerToken: 'synthetic-session-token' },
            mcpLaunchMaterial: { ...material, nativeIdentity: { home, agentUid: 2401, agentGid: 2401 } },
            signal: new AbortController().signal, assertCurrent() {},
        });
        try {
            expect(launch).toMatchObject({ command: 'sudo', cwd: home, launcherCwd: process.cwd() });
            expect(launch.args).toEqual(['-n', '-u', 'happier-agent', '--', '/managed/happier', 'agent-launch']);
        } finally { await launch.release(); }
    });
});

afterEach(() => {
    vi.mocked(filesystem.realpath).mockReset();
    vi.mocked(nativeProcess.execFileWithDeadline).mockReset();
    vi.restoreAllMocks();
});

it.each([
    ['material', 'session_launch_material_missing'],
    ['binary', 'managed_binary_missing'],
    ['mcp', 'session_mcp_context_missing'],
] as const)('names the missing %s operand without exposing Session content', async (missing, cause) => {
    const context = createAgentIsolationSessionContext({
        machine: { read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [] }) },
        managedHappierBinaryPath: missing === 'binary' ? undefined : '/managed/happier',
        readMaterial: () => missing === 'material' ? undefined : { runtimeHome: '/member/runtime', environment: {}, selectedMaterials: [] },
    });
    await expect(context.prepareLaunch!({ agentNativeLaunch: true,
        ...(missing === 'mcp' ? {} : { sessionMcpContext: { v: 1, socketPath: '/private/mcp.sock', bearerToken: 'private-token' } }),
    })).rejects.toMatchObject({ code: 'agent_isolation_unavailable',
        details: { cause, phase: 'native_execution_preparation' } });
});

const requester: HostRequesterExecutionIdentity = { kind: 'isolated', separationRequired: true,
    requester: { serverId: 'home', accountId: 'member', machineId: 'machine', installationId: 'installation' } };
const snapshot = (root: string): HostAgentIsolationLaunchSnapshot => ({ enabled: true,
    status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [root], localTransport: { agentUid: 2401 },
    launch: { managedHappierBinaryPath: '/managed/happier', runtimeHome: '/member/runtime',
        selectedEnvironmentKeys: [], selectedMaterials: [] } });

it.skipIf(process.platform !== 'linux')('admits a member-private cwd through request Exec and refuses an older RunAs helper without host fallback', async () => {
    const memberIdentity = { ...deriveAgentIsolationMemberIdentity({ ...requester, homeServerIdentityId: 'home' }),
        agentUid: 2401, agentGid: 2401 };
    const root = join(memberIdentity.home, 'work');
    const cwd = join(root, 'alias');
    const canonicalCwd = join(root, 'repo');
    const runtimeHome = join(memberIdentity.home, 'runtime');
    const { realpath } = await vi.importActual<typeof filesystem>('node:fs/promises');
    const lookup = vi.mocked(filesystem.realpath).mockImplementation(path => {
        if (String(path).startsWith(memberIdentity.home + '/')) {
            return Promise.reject(Object.assign(new Error('daemon cannot traverse home'), { code: 'EACCES' }));
        }
        return realpath(path);
    });
    const { execFileWithDeadline: run } = await vi.importActual<typeof nativeProcess>('@happier-dev/cli-common/process');
    let helperRefusal: string | undefined;
    vi.mocked(nativeProcess.execFileWithDeadline).mockImplementation(async (command, args, options) => {
        if (!args.includes('/managed/happier') || !options?.inputBytes) return run(command, args, options);
        const request = await readAgentLaunchFrame(Readable.from([Buffer.from(options.inputBytes)], { objectMode: false }), undefined, true);
        expect(request).toMatchObject({ action: 'resolve_cwd', cwd, workspaceRoots: [root],
            nativeIdentity: { username: memberIdentity.username, agentUid: 2401, agentGid: 2401, home: memberIdentity.home } });
        expect(options.cwd).toBe(process.cwd());
        if (helperRefusal) throw Object.assign(new Error('Command failed: sudo'), { code: 1, stderr: helperRefusal + '\n' });
        return { stdout: JSON.stringify({ status: 'resolved', cwd: canonicalCwd, workspaceRoots: [root] }), stderr: '' };
    });
    const service = createStablePluginExecService({
        signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        resolveExecutable: async () => ({ command: '/bin/pwd' }), resolvePath: async () => cwd,
        agentIsolation: { requesterIdentity: requester, read: () => {
            const held = snapshot(root);
            return { ...held, memberIdentity, launch: { ...held.launch!, runtimeHome } };
        } },
    });
    const request = { executable: { kind: 'systemTool' as const, id: 'pwd' }, cwd };
    const launch = await authorizePluginExecLaunchForHost(service, request, { agentIsolation: null });
    try {
        expect(launch).toMatchObject({ command: 'sudo', cwd: canonicalCwd, launcherCwd: process.cwd() });
        const frame = await readAgentLaunchFrame(Readable.from([Buffer.from(launch.stdinPreamble!)], { objectMode: false }));
        expect(frame.cwd).toBe(canonicalCwd);
    } finally { await launch.release(); }
    for (const reason of ['agent_launch_frame_invalid', 'agent_launch_identity_unavailable']) {
        helperRefusal = reason;
        await expect(authorizePluginExecLaunchForHost(service, request, { agentIsolation: null })).rejects.toMatchObject({
            code: 'agent_isolation_unavailable', details: { reason: 'launch_probe_failed' },
        });
    }
    expect(lookup.mock.calls.filter(([path]) => path === cwd || path === root)).toEqual([]);
});

it.skipIf(process.platform !== 'linux')('identifies the exact workspace admission branch and checked cwd in file diagnostics', async () => {
    await withTempDir('workspace-refusal-diagnostics-', async cwd => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        await expect(admitAgentIsolationLaunchForHost({ cwd, requesterIdentity: requester, agentNativeLaunch: true,
            context: { read: () => ({ ...snapshot(cwd), workspaceRoots: [] }) } }))
            .rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' } });
        expect(diagnostic).toHaveBeenCalledWith('[P11] Workspace admission refused', expect.objectContaining({
            branch: 'workspace_roots_empty', cwd, requestedCwd: cwd,
            ...(process.geteuid ? { effectiveUid: process.geteuid() } : {}),
        }));
    });
});

it('allows anonymous host work with an explicit cwd and no enrolled workspace roots', async () => {
    await withTempDir('host-exec-no-enrolled-roots-', async cwd => {
        const context = { read: () => ({ ...snapshot(cwd), memberProvisioning: 'linuxUsersV1' as const, workspaceRoots: [] }) };
        await expect(admitAgentIsolationLaunchForHost({ context, cwd, requestedCwd: cwd })).resolves.toBeUndefined();
    });
});

it.skipIf(process.platform !== 'linux').each([
    ['requester identity', { requesterIdentity: requester }, 'agent_isolation_unavailable'],
    ['Agent native launch', { agentNativeLaunch: true }, 'agent_isolation_unavailable'],
    ['explicit launch kind', { agentLaunchKind: 'workspaceExec' as const }, 'workspace_exec_isolation_unavailable'],
    ['managed Provider', { hostNativeLaunch: 'managedProvider' as const }, 'workspace_exec_isolation_unavailable'],
] as const)('refuses %s with an explicit cwd and no enrolled workspace roots', async (_label, qualification, code) => {
    await withTempDir('qualified-exec-no-enrolled-roots-', async cwd => {
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        const context = { read: () => ({ ...snapshot(cwd), workspaceRoots: [] }) };
        await expect(admitAgentIsolationLaunchForHost({ context, cwd, ...qualification }))
            .rejects.toMatchObject({ code, details: { reason: 'workspace_not_ready' } });
        expect(diagnostic).toHaveBeenCalledWith('[P11] Workspace admission refused', expect.objectContaining({
            branch: 'workspace_roots_empty',
        }));
    });
});

it.skipIf(process.platform !== 'linux')('walks member roots only after preparation creates the admitted workspace', async () => {
    await withTempDir('member-admitted-roots-', async root => {
        const cwd = join(root, 'workspace');
        const prepared = snapshot(cwd);
        const admitted = await admitAgentIsolationLaunchForHost({ cwd, requesterIdentity: requester, agentNativeLaunch: true,
            context: { read: () => ({ ...prepared, workspaceRoots: [] }), async prepareLaunch() {
                await filesystem.mkdir(cwd);
                return { read: () => prepared };
            } } });
        expect(admitted).toMatchObject({ cwd, snapshot: { localTransport: { agentUid: 2401 } } });
    });
});

it.skipIf(process.platform !== 'linux')('resolves one requester and walks each path once; withdrawal applies at the next admission', async () => {
    await withTempDir('member-admitted-once-', async cwd => {
        const held = snapshot(cwd);
        let current: HostRequesterExecutionIdentity = requester;
        let requesterReads = 0;
        const paths = vi.mocked(filesystem.realpath);
        paths.mockClear();
        const context = { read: () => held,
            async resolveRequesterIdentity() { requesterReads++; return current; },
            async prepareLaunch() {
                current = { kind: 'unknown', reason: 'requester_authority_unavailable' };
                return { read: () => held };
            } };
        await expect(admitAgentIsolationLaunchForHost({ cwd, agentNativeLaunch: true, context })).resolves.toMatchObject({ cwd });
        expect(requesterReads).toBe(1);
        expect(paths.mock.calls.filter(([path]) => path === cwd)).toHaveLength(2);
        await expect(admitAgentIsolationLaunchForHost({ cwd, agentNativeLaunch: true, context }))
            .rejects.toMatchObject({ code: 'agent_isolation_unavailable' });
        expect(requesterReads).toBe(2);
    });
});

it.skipIf(process.platform !== 'linux')('consumes an already verified requester without invoking its resolver again', async () => {
    await withTempDir('member-held-requester-', async cwd => {
        let requesterReads = 0;
        await expect(admitAgentIsolationLaunchForHost({ cwd, requesterIdentity: requester,
            context: { read: () => snapshot(cwd), async resolveRequesterIdentity() {
                requesterReads++; return { kind: 'unknown', reason: 'requester_authority_unavailable' };
            } } })).resolves.toMatchObject({ cwd });
        expect(requesterReads).toBe(0);
    });
});

it.skipIf(process.platform !== 'linux')('resolves requester custody once through the production Exec tuple finalizer', async () => {
    await withTempDir('member-exec-admission-', async cwd => {
        const resolveRequesterIdentity = vi.fn(async () => requester);
        const held = snapshot(cwd);
        let status: HostAgentIsolationLaunchSnapshot['status'] = { kind: 'unavailable', code: 'launch_probe_failed' };
        const qualifyNativeReadiness = vi.fn(async () => { status = held.status; });
        const launch = await authorizeResolvedProjectExecLaunchForHost({
            launch: { command: '/bin/echo', args: ['ready'], cwd, env: {} },
            agentIsolation: { read: () => ({ ...held, status }), resolveRequesterIdentity, qualifyNativeReadiness,
                async prepareLaunch() { return { read: () => held }; } },
            signal: new AbortController().signal, assertCurrent() {},
        });
        try {
            expect(launch).toMatchObject({ command: 'sudo' });
            expect([resolveRequesterIdentity.mock.calls.length, qualifyNativeReadiness.mock.calls.length]).toEqual([1, 1]);
        } finally { await launch.release(); }
    });
});

it.skipIf(process.platform !== 'linux')('skips deleted unrelated historical workspaceRoots while failing closed on missing or escaped target roots', async () => {
    await withTempDir('member-historical-roots-', async root => {
        const activeRoot = join(root, 'active-copy');
        const outsideDir = join(root, 'outside');
        const deletedHistoricalRoot = join(root, 'deleted-historical-copy');
        const escapeLink = join(activeRoot, 'escape-link');
        await filesystem.mkdir(activeRoot);
        await filesystem.mkdir(outsideDir);
        await filesystem.symlink(outsideDir, escapeLink);
        const base = snapshot(activeRoot);
        const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});

        // (a) A deleted unrelated historical root must not brick a valid cwd inside another admitted root.
        await expect(admitAgentIsolationLaunchForHost({
            cwd: activeRoot, requesterIdentity: requester, agentLaunchKind: 'exec',
            context: { read: () => ({ ...base, workspaceRoots: [deletedHistoricalRoot, activeRoot] }) },
        })).resolves.toMatchObject({ cwd: activeRoot });

        // (b.1) A missing target root that matches requestedCwd still fails closed with root_unavailable.
        diagnostic.mockClear();
        await expect(admitAgentIsolationLaunchForHost({
            cwd: activeRoot, requestedCwd: join(deletedHistoricalRoot, 'sub'),
            requesterIdentity: requester, agentLaunchKind: 'exec',
            context: { read: () => ({ ...base, workspaceRoots: [deletedHistoricalRoot, activeRoot] }) },
        })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' } });
        expect(diagnostic).toHaveBeenCalledWith('[P11] Workspace admission refused', expect.objectContaining({
            branch: 'root_unavailable', root: deletedHistoricalRoot,
        }));

        // (b.2) When all configured roots are missing, admission still fails closed with root_unavailable.
        diagnostic.mockClear();
        await expect(admitAgentIsolationLaunchForHost({
            cwd: activeRoot, requesterIdentity: requester, agentLaunchKind: 'exec',
            context: { read: () => ({ ...base, workspaceRoots: [deletedHistoricalRoot] }) },
        })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' } });
        expect(diagnostic).toHaveBeenCalledWith('[P11] Workspace admission refused', expect.objectContaining({
            branch: 'root_unavailable', root: deletedHistoricalRoot,
        }));

        // (b.3) A symlink-escaped cwd inside a valid root still fails closed with root_escape.
        diagnostic.mockClear();
        await expect(admitAgentIsolationLaunchForHost({
            cwd: escapeLink, requesterIdentity: requester, agentLaunchKind: 'exec',
            context: { read: () => ({ ...base, workspaceRoots: [deletedHistoricalRoot, activeRoot] }) },
        })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' } });
        expect(diagnostic).toHaveBeenCalledWith('[P11] Workspace admission refused', expect.objectContaining({
            branch: 'root_escape', root: activeRoot,
        }));

        // (c) A deleted unrelated root changes nothing for a cwd outside every registered root.
        for (const workspaceRoots of [[activeRoot], [deletedHistoricalRoot, activeRoot]]) {
            await expect(admitAgentIsolationLaunchForHost({
                cwd: outsideDir, requesterIdentity: requester, agentLaunchKind: 'exec',
                context: { read: () => ({ ...base, workspaceRoots }) },
            })).resolves.toMatchObject({ cwd: outsideDir });
        }

        // (d) A registered root that exists but cannot be read may be somebody's Workspace, so it still refuses.
        const lockedParent = join(root, 'locked');
        const unreadableRoot = join(lockedParent, 'copy');
        await filesystem.mkdir(unreadableRoot, { recursive: true });
        await filesystem.chmod(lockedParent, 0o000);
        try {
            await expect(admitAgentIsolationLaunchForHost({
                cwd: outsideDir, requesterIdentity: requester, agentLaunchKind: 'exec',
                context: { read: () => ({ ...base, workspaceRoots: [unreadableRoot, activeRoot] }) },
            })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' } });
        } finally { await filesystem.chmod(lockedParent, 0o755); }

        // (e) Host work outside every root is no Workspace start, whether the roots are deleted or none is registered.
        for (const workspaceRoots of [[], [deletedHistoricalRoot]]) {
            await expect(admitAgentIsolationLaunchForHost({
                cwd: outsideDir, context: { read: () => ({ ...base, workspaceRoots }) },
            })).resolves.toBeUndefined();
        }
    });
});

it.skipIf(process.platform !== 'linux')('skips resolve_cwd RunAs spawn for a daemon-traversable external cwd while still enforcing symlink root confinement', async () => {
    await withTempDir('member-direct-cwd-', async root => {
        await filesystem.chmod(root, 0o755);
        const inside = join(root, 'sub');
        await filesystem.mkdir(inside, { mode: 0o755 });
        const outside = await filesystem.mkdtemp(join(root, '..', 'member-outside-'));
        await filesystem.chmod(outside, 0o755);
        const escapeLink = join(root, 'escape-link');
        await filesystem.symlink(outside, escapeLink);
        const memberIdentity = {
            ...deriveAgentIsolationMemberIdentity({ ...requester, homeServerIdentityId: 'home' }),
            // Match current uid/gid so 0700 TMPDIR ancestors (e.g. remote runners) remain member-traversable.
            agentUid: process.getuid?.() ?? 2401,
            agentGid: process.getgid?.() ?? 2401,
        };
        const execSpy = vi.mocked(nativeProcess.execFileWithDeadline);
        execSpy.mockClear();
        try {
            const admitted = await admitAgentIsolationLaunchForHost({
                cwd: inside,
                requestedCwd: inside,
                requesterIdentity: requester,
                agentLaunchKind: 'workspaceExec',
                context: {
                    requesterIdentity: requester,
                    read: () => ({
                        ...snapshot(root),
                        memberIdentity,
                        launch: { ...snapshot(root).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op1') },
                    }),
                },
            });
            expect(admitted?.cwd).toBe(await filesystem.realpath(inside));
            // External daemon-traversable cwd requires zero resolve_cwd agent-launch spawns.
            expect(execSpy).not.toHaveBeenCalled();

            // The member's own copy was deleted; another member-visible Workspace still admits.
            await expect(admitAgentIsolationLaunchForHost({
                cwd: inside, requesterIdentity: requester, agentLaunchKind: 'workspaceExec',
                context: { requesterIdentity: requester, read: () => ({ ...snapshot(root), memberIdentity,
                    workspaceRoots: [join(memberIdentity.workspaceRoot, 'deleted-copy'), root],
                    launch: { ...snapshot(root).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op3') } }) },
            })).resolves.toMatchObject({ cwd: await filesystem.realpath(inside) });
            expect(execSpy).not.toHaveBeenCalled();

            await expect(admitAgentIsolationLaunchForHost({
                cwd: escapeLink,
                requestedCwd: escapeLink,
                requesterIdentity: requester,
                agentLaunchKind: 'workspaceExec',
                context: {
                    requesterIdentity: requester,
                    read: () => ({
                        ...snapshot(root),
                        memberIdentity,
                        launch: { ...snapshot(root).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op2') },
                    }),
                },
            })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' } });
            expect(execSpy).not.toHaveBeenCalled();
        } finally {
            await filesystem.rm(outside, { recursive: true, force: true });
        }
    });
});

it.skipIf(process.platform !== 'linux')('falls back to resolve_cwd when any ancestor of an external cwd lacks member traverse permission', async () => {
    await withTempDir('member-restricted-ancestor-', async root => {
        const restrictedParent = join(root, 'private-parent');
        const leaf = join(restrictedParent, 'leaf');
        await filesystem.chmod(root, 0o755);
        await filesystem.mkdir(restrictedParent, { mode: 0o700 });
        await filesystem.mkdir(leaf, { mode: 0o755 });
        const canonicalLeaf = await filesystem.realpath(leaf);
        const memberIdentity = {
            ...deriveAgentIsolationMemberIdentity({ ...requester, homeServerIdentityId: 'home' }),
            agentUid: (process.getuid?.() ?? 2401) + 1,
            agentGid: (process.getgid?.() ?? 2401) + 1,
        };
        const execSpy = vi.mocked(nativeProcess.execFileWithDeadline).mockImplementation(async () => ({
            stdout: JSON.stringify({ status: 'resolved', cwd: canonicalLeaf, workspaceRoots: [] }),
            stderr: '',
        }));
        const admitted = await admitAgentIsolationLaunchForHost({
            cwd: leaf,
            requestedCwd: leaf,
            requesterIdentity: requester,
            agentLaunchKind: 'workspaceExec',
            context: {
                requesterIdentity: requester,
                read: () => ({
                    ...snapshot(root),
                    memberIdentity,
                    launch: { ...snapshot(root).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op-ancestor') },
                }),
            },
        });
        expect(admitted?.cwd).toBe(canonicalLeaf);
        // Must NOT skip resolve_cwd when a 0700 ancestor sits above a 0755 leaf.
        expect(execSpy).toHaveBeenCalledTimes(1);
    });
});

it.skipIf(process.platform !== 'linux')('skips member-proven deleted historical roots under member.home without invoking daemon realpath', async () => {
    const memberIdentity = {
        ...deriveAgentIsolationMemberIdentity({ ...requester, homeServerIdentityId: 'home' }),
        agentUid: 2401,
        agentGid: 2401,
    };
    const deletedRoot = join(memberIdentity.home, 'deleted-historical');
    const activeRoot = join(memberIdentity.home, 'active-work');
    const activeCwd = join(activeRoot, 'repo');
    const { realpath } = await vi.importActual<typeof filesystem>('node:fs/promises');
    const realpathSpy = vi.mocked(filesystem.realpath).mockImplementation(path => {
        if (String(path).startsWith(memberIdentity.home + '/')) {
            return Promise.reject(Object.assign(new Error('daemon cannot traverse 0700 member home'), { code: 'EACCES' }));
        }
        return realpath(path);
    });
    vi.mocked(nativeProcess.execFileWithDeadline).mockImplementation(async () => ({
        stdout: JSON.stringify({ status: 'resolved', cwd: activeCwd, workspaceRoots: [null, activeRoot] }),
        stderr: '',
    }));
    const admitted = await admitAgentIsolationLaunchForHost({
        cwd: activeCwd,
        requestedCwd: activeCwd,
        requesterIdentity: requester,
        agentLaunchKind: 'workspaceExec',
        context: {
            requesterIdentity: requester,
            read: () => ({
                ...snapshot(activeRoot),
                workspaceRoots: [deletedRoot, activeRoot],
                memberIdentity,
                launch: { ...snapshot(activeRoot).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op-null-root') },
            }),
        },
    });
    expect(admitted?.cwd).toBe(activeCwd);
    expect(realpathSpy.mock.calls.filter(([p]) => String(p) === deletedRoot)).toEqual([]);
});

it.skipIf(process.platform !== 'linux')('skips resolve_cwd for reconciled 0o700+ACL worker copy and falls back fail-closed on ctime change, foreign member, symlink escape, or reconciler disposal', async () => {
    await withTempDir('member-acl-worker-copy-', async baseDir => {
        const parentDir = join(baseDir, 'daemon-private-parent');
        const copyRoot = join(parentDir, 'worker-copy');
        const subDir = join(copyRoot, 'packages');
        const outsideDir = join(baseDir, 'outside');
        const escapeLink = join(copyRoot, 'escape-link');
        await filesystem.chmod(baseDir, 0o755);
        await filesystem.mkdir(parentDir, { mode: 0o700 });
        await filesystem.mkdir(copyRoot, { mode: 0o700 });
        await filesystem.mkdir(subDir, { mode: 0o700 });
        await filesystem.mkdir(outsideDir, { mode: 0o755 });
        await filesystem.symlink(outsideDir, escapeLink);

        const ownUid = process.getuid?.() ?? 1000;
        const memberUid = ownUid + 101;
        const otherMemberUid = ownUid + 102;
        const memberIdentity = {
            ...deriveAgentIsolationMemberIdentity({ ...requester, homeServerIdentityId: 'home' }),
            agentUid: memberUid,
            agentGid: memberUid,
        };
        const otherMemberIdentity = {
            ...memberIdentity,
            agentUid: otherMemberUid,
            agentGid: otherMemberUid,
        };
        const canonicalSubDir = await filesystem.realpath(subDir);
        const execSpy = vi.mocked(nativeProcess.execFileWithDeadline).mockImplementation(async () => ({
            stdout: JSON.stringify({ status: 'resolved', cwd: canonicalSubDir, workspaceRoots: [] }),
            stderr: '',
        }));
        const reconciler = createIsolatedWorkerWorkspaceAccessReconciler({
            platform: 'linux',
            ownUid,
            // Synthetic setfacl boundary: confirms the reconciler records post-grant ctimeNs for both ancestors and subdirs.
            runSetfacl: async () => undefined,
        });
        try {
            await reconciler.reconcile({
                rootPath: copyRoot,
                snapshot: { enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective' } },
                isCustodianRequester: true,
                resolveOwnerMemberUid: async () => memberUid,
            });
            execSpy.mockClear();

            // 1. Reconciled 0o700 ancestor + 0o700 copyRoot + 0o700 subDir admits with ZERO resolve_cwd spawns!
            const admitted = await admitAgentIsolationLaunchForHost({
                cwd: subDir,
                requestedCwd: subDir,
                requesterIdentity: requester,
                agentLaunchKind: 'workspaceExec',
                context: {
                    requesterIdentity: requester,
                    read: () => ({
                        ...snapshot(copyRoot),
                        memberIdentity,
                        launch: { ...snapshot(copyRoot).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op-acl-1') },
                    }),
                },
            });
            expect(admitted?.cwd).toBe(canonicalSubDir);
            expect(execSpy).not.toHaveBeenCalled();

            // 2. Symlink escape inside the reconciled 0o700 copy STILL fails closed with root_escape and 0 spawns.
            await expect(admitAgentIsolationLaunchForHost({
                cwd: escapeLink,
                requestedCwd: escapeLink,
                requesterIdentity: requester,
                agentLaunchKind: 'workspaceExec',
                context: {
                    requesterIdentity: requester,
                    read: () => ({
                        ...snapshot(copyRoot),
                        memberIdentity,
                        launch: { ...snapshot(copyRoot).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op-acl-escape') },
                    }),
                },
            })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' } });
            expect(execSpy).not.toHaveBeenCalled();

            // 3. A different member UID cannot borrow memberUid's ACL proof -> falls back to resolve_cwd.
            execSpy.mockClear();
            await admitAgentIsolationLaunchForHost({
                cwd: subDir,
                requestedCwd: subDir,
                requesterIdentity: requester,
                agentLaunchKind: 'workspaceExec',
                context: {
                    requesterIdentity: requester,
                    read: () => ({
                        ...snapshot(copyRoot),
                        memberIdentity: otherMemberIdentity,
                        launch: { ...snapshot(copyRoot).launch!, runtimeHome: join(otherMemberIdentity.home, 'runtime/operations/op-acl-foreign') },
                    }),
                },
            });
            expect(execSpy).toHaveBeenCalledTimes(1);

            // 4. Changing permissions on the ancestor bumps ctimeNs -> invalidates ACL proof -> falls back to resolve_cwd.
            execSpy.mockClear();
            await new Promise<void>(resolveTimer => setTimeout(resolveTimer, 20));
            await filesystem.chmod(parentDir, 0o710);
            await filesystem.chmod(parentDir, 0o700);
            await admitAgentIsolationLaunchForHost({
                cwd: subDir,
                requestedCwd: subDir,
                requesterIdentity: requester,
                agentLaunchKind: 'workspaceExec',
                context: {
                    requesterIdentity: requester,
                    read: () => ({
                        ...snapshot(copyRoot),
                        memberIdentity,
                        launch: { ...snapshot(copyRoot).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op-acl-ctime') },
                    }),
                },
            });
            expect(execSpy).toHaveBeenCalledTimes(1);
            // 5. A reconciled 0o600 directory (owner lacks execute/traverse bit) NEVER enters the traverse ACL proof map
            //    and falls back fail-closed to RunAs resolve_cwd.
            const noExecDir = join(copyRoot, 'no-exec-dir');
            await filesystem.mkdir(noExecDir, { mode: 0o600 });
            try {
                await reconciler.reconcile({
                    rootPath: copyRoot,
                    snapshot: { enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective' } },
                    isCustodianRequester: true,
                    resolveOwnerMemberUid: async () => memberUid,
                });
                const noExecStat = await filesystem.stat(noExecDir, { bigint: true });
                const { hasVerifiedIsolatedWorkerDirectoryTraverseAcl } = await import('./reconcileIsolatedWorkerWorkspaceAccess');
                expect(hasVerifiedIsolatedWorkerDirectoryTraverseAcl({
                    uid: memberUid,
                    dev: noExecStat.dev,
                    ino: noExecStat.ino,
                    ctimeNs: noExecStat.ctimeNs,
                })).toBe(false);
                execSpy.mockClear();
                const canonicalNoExecDir = await filesystem.realpath(noExecDir);
                execSpy.mockImplementationOnce(async () => ({
                    stdout: JSON.stringify({ status: 'resolved', cwd: canonicalNoExecDir, workspaceRoots: [] }),
                    stderr: '',
                }));
                await admitAgentIsolationLaunchForHost({
                    cwd: noExecDir,
                    requestedCwd: noExecDir,
                    requesterIdentity: requester,
                    agentLaunchKind: 'workspaceExec',
                    context: {
                        requesterIdentity: requester,
                        read: () => ({
                            ...snapshot(copyRoot),
                            memberIdentity,
                            launch: { ...snapshot(copyRoot).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op-acl-no-exec') },
                        }),
                    },
                });
                expect(execSpy).toHaveBeenCalledTimes(1);
            } finally {
                await filesystem.chmod(noExecDir, 0o700).catch(() => undefined);
            }
        } finally {
            reconciler.dispose();
        }
    });
});

it.skipIf(process.platform !== 'linux')('admits a member whose own copies are all deleted while another Workspace remains', async () => {
    await withTempDir('member-deleted-copies-', async root => {
        const { realpath, stat } = await vi.importActual<typeof filesystem>('node:fs/promises');
        const memberIdentity = { ...deriveAgentIsolationMemberIdentity({ ...requester, homeServerIdentityId: 'home' }),
            agentUid: 2401, agentGid: 2401 };
        const deletedCopy = join(memberIdentity.workspaceRoot, 'deleted-copy');
        // Only the other OS user's file system is constructed; its answer and the daemon's reading of it stay real.
        vi.mocked(nativeProcess.execFileWithDeadline).mockImplementation(async (_command, _args, options) => {
            const frame = await readAgentLaunchFrame(Readable.from([Buffer.from(options!.inputBytes!)], { objectMode: false }), undefined, true) as unknown as AgentLaunchCwdResolution;
            return { stderr: '', stdout: JSON.stringify(await resolveAgentLaunchCwd(frame, new AbortController().signal, {
                realpath: (async (path: string) => path === memberIdentity.home ? path : await realpath(path)) as typeof realpath,
                stat: (async () => await stat(root)) as unknown as typeof stat, access: async () => undefined })) };
        });
        const context = { requesterIdentity: requester, read: () => ({ ...snapshot(root), memberIdentity,
            workspaceRoots: [deletedCopy, root],
            launch: { ...snapshot(root).launch!, runtimeHome: join(memberIdentity.home, 'runtime/operations/op-deleted') } }) };
        await expect(admitAgentIsolationLaunchForHost({ cwd: memberIdentity.home, requesterIdentity: requester,
            agentLaunchKind: 'exec', context })).resolves.toMatchObject({ cwd: memberIdentity.home });
        const access = await createMemberProjectAccess({ context, requesterIdentity: requester, agentLaunchKind: 'exec' })!(new AbortController().signal);
        await expect(access.resolvePaths(memberIdentity.home, deletedCopy)).resolves.toBeNull();
    });
});
