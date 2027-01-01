import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, chmod, copyFile, cp, mkdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { constants } from 'node:fs';
import { createServer } from 'node:http';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createNativeInactiveCatalogAdapter } from '@/agent/catalog/nativeInactiveSessionControlAdapters';
import { commonRouteParams } from '@/agent/catalog/nativeInactiveSessionControlAdapters.testkit';
import { createAgentIsolationOperationContext } from './agentIsolationSessionContext';
import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { prepareSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import { withTempDir } from '@/testkit/fs/tempDir';
import { observeAgentIsolationMemberNativeIdentity } from './agentIsolationNativeIdentity';
import { observeAgentIsolationMemberLaunchReadiness } from './agentIsolationReadiness';
import { buildAgentIsolationProvisioningSteps, deriveAgentIsolationMemberIdentity, type AgentIsolationMemberRequester } from './provisioning';
import { createUnixAgentIdentityLaunch } from './unixAgentIdentityAdapter';
import { resolveMemberRunnableAgentCliLaunch } from '@/plugins/runtime/exec/system/tools/agentCliBinding';
import { resolveAgentCliManagedCommandPathForRuntime, type AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import { managedJavaScriptRuntimeBinPath } from '@happier-dev/cli-common/agents/managedJavaScriptRuntime';
import { buildMemberAgentInstallEnvironment } from '@/capabilities/installJobs/memberInstallEnvironment';
import { authorizeResolvedProjectExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { readScmAsMember } from '@/scm/rpc/memberScmRead';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { logger } from '@/ui/logger';
import { resolveConnectedServiceMaterializedRootDir } from '@/daemon/connectedServices/materialize/resolveConnectedServiceMaterializedRootDir';
import { cleanupSessionResources, type SpawnResourceCleanupByKey } from '@/daemon/sessions/cleanupSessionResources';
import { createSessionSecretRequestTargetResolver, projectSessionCommandSecretCustody } from '@/daemon/sessions/sessionSecretRequests';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { prepareRequesterNativeOperation } from './prepareNativeOperation';

const execute = promisify(execFile);
const sudoBinary = '/usr/bin/sudo';

// Explicit opt-in: this fixture creates and removes its own Linux accounts and
// exact sudoers rules. It needs a non-root runner, sudo -n, useradd and setfacl.
describe.skipIf(process.platform !== 'linux' || process.env.HAPPIER_RUN_REAL_UID_INTEGRATION !== '1')('real Linux member preflight → RunAs → MCP', () => {
    beforeAll(async () => {
        expect(process.getuid?.()).toBeGreaterThan(0);
        // The isolated PATH includes setfacl. Use sudo by its absolute path.
        await execute(sudoBinary, ['-n', 'true']);
        await execute('setfacl', ['--version']);
    });

    it.each([
        { name: 'admits a member-private repository and refuses unsearchable and escaping paths', privateCwd: true },
        { name: 'runs the isolated owner under its own UID and denies another person with the same MCP bearer', privateCwd: false },
    ])('$name', async ({ privateCwd }) => {
        await withTempDir('realuid-', async directory => {
            await chmod(directory, 0o755);
            // The runner's Node may live below a private directory. Give the
            // fixture UIDs an executable inside the fixture's public tree.
            const nodeExecutable = join(directory, 'node');
            await copyFile(process.execPath, nodeExecutable);
            await chmod(nodeExecutable, 0o755);
            // Preserve the runtime asset owner's package layout. RunAs members
            // cannot load its process-tree owner from the private source tree.
            await mkdir(join(directory, 'dist'), { mode: 0o755 });
            await mkdir(join(directory, 'scripts'), { mode: 0o755 });
            const processTree = join(directory, 'scripts', 'process_tree.cjs');
            await copyFile(resolve('scripts/process_tree.cjs'), processTree);
            await chmod(processTree, 0o644);
            await cp(dirname(createRequire(import.meta.url).resolve('qrcode-terminal/package.json')),
                join(directory, 'node_modules', 'qrcode-terminal'), { recursive: true });
            const child = join(directory, 'dist', 'child.mjs');
            await build({ entryPoints: [resolve('src/testkit/process/agentIsolationRealUidChild.ts')],
                outfile: child, bundle: true, platform: 'node', format: 'esm', target: 'node22',
                // Preserve optional native binaries and the QR renderer's legacy
                // CommonJS syntax outside the ESM bundle.
                external: ['*.node', 'qrcode-terminal'], banner: { js: "import { createRequire as realUidCreateRequire } from 'node:module'; const require = realUidCreateRequire(import.meta.url);" },
                conditions: ['happier-source'], tsconfig: resolve('tsconfig.json'), logLevel: 'silent' });
            const binary = join(directory, 'happier');
            await writeFile(binary, `#!/bin/sh\nexec '${nodeExecutable}' '${child}' "$@"\n`, { mode: 0o755 });
            const daemonHome = join(directory, 'daemon-home');
            await mkdir(daemonHome, { mode: 0o700 });
            const daemonPrivate = join(daemonHome, 'control');
            await writeFile(daemonPrivate, 'daemon-private', { mode: 0o600 });
            const installationId = randomUUID();
            const requesters = ['owner', 'other-person'].map(accountId => ({ kind: 'isolated' as const,
                separationRequired: accountId !== 'owner', homeServerIdentityId: 'real-uid-home',
                requester: { accountId, installationId, machineId: 'real-uid-machine', serverId: 'real-uid-profile' },
            } satisfies AgentIsolationMemberRequester));
            const members = requesters.map(deriveAgentIsolationMemberIdentity);
            const users: string[] = [];
            const rules: string[] = [];
            const workspaceRoots: string[] = [];
            const workspaceTraversal: Array<{ username: string; path: string }> = [];
            const sudo = (args: string[]) => execute(sudoBinary, ['-n', '--', ...args]);
            try {
                // Do not change permissions/ownership of any existing shared root.
                await sudo(['mkdir', '-p', '-m', '0711', '/var/lib/happier/members']);
                for (const [index, member] of members.entries()) {
                    await sudo(['useradd', '--system', '--user-group', '--no-create-home', '--home-dir', member.home,
                        '--shell', '/usr/sbin/nologin', '--comment', member.ownershipMarker, member.username]);
                    users.push(member.username);
                    await sudo(['install', '-d', '-m', '0700', '-o', member.username, '-g', member.primaryGroup, member.home]);
                    await sudo(['mkdir', '-p', '-m', '0711', dirname(member.workspaceRoot)]);
                    await sudo(['install', '-d', '-m', '0700', '-o', member.username, '-g', member.primaryGroup, member.workspaceRoot]);
                    workspaceRoots.push(member.workspaceRoot);
                    await execute(sudoBinary, ['-n', '-u', member.username, '--', '/bin/sh', '-c',
                        'umask 077; printf member-private > "$HOME/private"']);
                    const steps = buildAgentIsolationProvisioningSteps({ daemonUsername: userInfo().username,
                        daemonPrimaryGroup: userInfo().username, binaryPath: binary, requesterIdentity: requesters[index] });
                    const traversal = steps.find(step => step.id === 'member-workspace-traversal');
                    if (traversal?.kind !== 'pathTraversal') throw new Error('Workspace traversal step missing');
                    await sudo(['/usr/bin/setfacl', '-n', '-m', `u:${member.username}:--x`, traversal.path]);
                    workspaceTraversal.push({ username: member.username, path: traversal.path });
                    const rule = steps.find(step => step.id === 'agent-runas');
                    if (rule?.kind !== 'file' || rule.content?.kind !== 'literal') throw new Error('RunAs rule missing');
                    const source = join(directory, `rule-${index}`);
                    await writeFile(source, rule.content.value, { mode: 0o600 });
                    rules.push(rule.path);
                    await sudo(['install', '-m', '0440', '-o', 'root', '-g', 'root', source, rule.path]);
                    await sudo(['visudo', '-cf', rule.path]);
                }
                const identities = await Promise.all(members.map(member => observeAgentIsolationMemberNativeIdentity(member, {})));
                expect(new Set([process.getuid!(), ...identities.map(identity => identity.agentUid)]).size).toBe(3);
                for (const [index, member] of members.entries()) {
                    const { stdout } = await execute(sudoBinary, ['-n', '-u', member.username, '--',
                        nodeExecutable, '-p', 'process.getuid()']);
                    expect(Number(stdout.trim())).toBe(identities[index]!.agentUid);
                }
                expect((await stat(daemonHome)).mode & 0o777).toBe(0o700);
                for (const identity of identities) {
                    expect((await stat(identity.home)).mode & 0o777).toBe(0o700);
                    let launchFailure: unknown;
                    const readiness = await observeAgentIsolationMemberLaunchReadiness({ installedCli: binary, memberIdentity: identity,
                        system: { run: async (...args) => {
                            try { return await execFileWithDeadline(...args); }
                            catch (error) {
                                // This finite preflight has no MCP context or secret materials.
                                launchFailure = error && typeof error === 'object' ? Reflect.get(error, 'stderr') : undefined;
                                throw error;
                            }
                        } } });
                    expect(readiness.kind, `${JSON.stringify(readiness)} ${String(launchFailure ?? '')}`).toBe('member_native_ready');
                }
                const owner = identities[0]!;
                const other = identities[1]!;
                if (privateCwd) {
                    const requester = requesters[1]!;
                    const asMember = (args: string[]) => execute(sudoBinary, ['-n', '-u', other.username, '--', ...args]);
                    const repo = join(other.home, 'repo');
                    await asMember(['git', 'init', '--quiet', repo]);
                    expect((await asMember(['realpath', repo])).stdout.trim()).toBe(repo);
                    await expect(realpath(repo)).rejects.toMatchObject({ code: 'EACCES' });
                    const outside = join(directory, 'outside');
                    await mkdir(outside, { mode: 0o755 });
                    const escape = join(repo, 'escape');
                    await asMember(['ln', '-s', outside, escape]);
                    await asMember(['/usr/bin/test', '-x', escape]);
                    expect((await asMember(['realpath', escape])).stdout.trim()).toBe(outside);
                    const denied = join(repo, 'unsearchable');
                    await asMember(['mkdir', '-m', '000', denied]);
                    // realpath alone does not check search permission on the final directory.
                    expect((await asMember(['realpath', denied])).stdout.trim()).toBe(denied);
                    await expect(asMember(['/usr/bin/test', '-x', denied])).rejects.toMatchObject({ code: 1 });
                    const signal = new AbortController().signal;
                    const material = { materializationKey: 'private-cwd', environment: {}, selectedMaterials: [
                        { relativePath: 'fixture-marker', contentBase64: Buffer.from('marker').toString('base64') },
                    ] };
                    const agentIsolation = createAgentIsolationOperationContext({
                        requesterIdentity: requester, memberIdentity: other, managedHappierBinaryPath: binary, signal,
                        machine: { read: () => ({ enabled: true, status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [repo] }) },
                        readMaterial: () => material,
                    });
                    const authorize = (cwd: string) => authorizeResolvedProjectExecLaunchForHost({
                        agentIsolation, agentLaunchKind: 'workspaceExec', signal, assertCurrent() {},
                        launch: { command: nodeExecutable, args: ['-e', 'console.log(JSON.stringify({ uid: process.getuid(), cwd: process.cwd() }))'],
                            cwd, env: {} },
                    });
                    const launch = await authorize(repo);
                    try {
                        expect(launch).toMatchObject({ cwd: repo, launcherCwd: process.cwd() });
                        const observed = await execFileWithDeadline(launch.command, launch.args,
                            { cwd: launch.launcherCwd, env: launch.env, inputBytes: launch.stdinPreamble });
                        expect(JSON.parse(String(observed.stdout))).toEqual({ uid: other.agentUid, cwd: repo });
                    } finally { await launch.release(); }
                    const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
                    try {
                        for (const [cwd, branch] of [[denied, 'cwd_unavailable'], [escape, 'root_escape']] as const) {
                            await expect(authorize(cwd)).rejects.toMatchObject({
                                code: 'agent_isolation_unavailable', details: { reason: 'workspace_not_ready' }, execLaunch: 'notStarted',
                            });
                            expect(diagnostic).toHaveBeenCalledWith('[P11] Workspace admission refused', expect.objectContaining({ branch, cwd }));
                        }
                    } finally { diagnostic.mockRestore(); }
                    await asMember(['/usr/bin/test', '!', '-e', join(agentIsolation.read()!.launch!.runtimeHome, 'fixture-marker')]);
                    await expect(readScmAsMember({
                        agentIsolation, requesterIdentity: requester, workspaceRoot: repo, root: outside,
                        method: RPC_METHODS.SCM_HISTORY_ENTRIES, input: { cwd: outside }, signal,
                    })).resolves.toMatchObject({ success: false, errorCode: 'INVALID_PATH' });

                    const sessionId = 'isolated-command-secret';
                    const stateRoot = resolveConnectedServiceMaterializedRootDir({ baseDir: other.home,
                        agentId: 'codex', materializationKey: sessionId });
                    const snapshot = { enabled: true, memberProvisioning: 'linuxUsersV1' as const,
                        status: { kind: 'effective' as const, platform: 'linux' as const }, workspaceRoots: [other.workspaceRoot] };
                    const native = { kind: 'member' as const, requesterIdentity: requester, snapshot, identity: other };
                    const accountId = requester.requester.accountId;
                    expect(projectSessionCommandSecretCustody({ accountId, daemonAccountId: 'custodian',
                        native, nativeStateRoot: daemonHome })).toBeUndefined();
                    const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: process.pid,
                        startedBy: 'daemon', happySessionId: sessionId, commandSecretCustody: projectSessionCommandSecretCustody({
                            accountId, daemonAccountId: 'custodian', native, nativeStateRoot: stateRoot }) };
                    const cleanup: SpawnResourceCleanupByKey = new Map();
                    const value = `real-uid-session-secret-${randomUUID()}`;
                    let transcriptProtected = false;
                    const resolve = createSessionSecretRequestTargetResolver({
                        trackedSessions: new Map([[tracked.trackingKey, tracked]]), cleanup, isQuiescing: () => false,
                        machineId: () => requester.requester.machineId, daemonAccountId: 'custodian',
                        prepareNativeOperation: input => prepareRequesterNativeOperation(input, {
                            machine: { read: () => snapshot, managedHappierBinaryPath: binary, memberManagedHappierBinaryPath: binary },
                            homeServerIdentityId: requester.homeServerIdentityId, machineId: requester.requester.machineId, installationId,
                        }),
                        registerTranscriptSecrets: async input => {
                            transcriptProtected = input.sessionId === sessionId && input.values.length === 1 && input.values[0] === value;
                        },
                    });
                    expect(resolve({ accountId: 'custodian', sessionId })).toBeNull();
                    expect(resolve({ accountId: requesters[0]!.requester.accountId, sessionId })).toBeNull();
                    const target = resolve({ accountId, sessionId });
                    if (!target) throw new Error('Expected the admitted Session');
                    try {
                        const result = await target.deliver({ variable: 'API_TOKEN', value, signal });
                        expect(result).toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
                        expect(transcriptProtected).toBe(true);
                        expect(JSON.stringify(result).includes(value)).toBe(false);
                        const delivered = result.ok ? result.result : null;
                        if (!delivered || typeof delivered !== 'object' || !('locator' in delivered)
                            || typeof delivered.locator !== 'string') throw new Error('Expected a file locator');
                        const { locator } = delivered;
                        expect(dirname(dirname(locator))).toBe(stateRoot);
                        const read = [nodeExecutable, '-e', `const { readFileSync, statSync } = require('node:fs');
const { createHash } = require('node:crypto');
try { const path = process.argv[1]; const bytes = readFileSync(path); console.log(JSON.stringify({ reader: process.getuid(),
owner: statSync(path).uid, mode: statSync(path).mode & 0o777, digest: createHash('sha256').update(bytes).digest('hex') })); }
catch (error) { console.log(JSON.stringify({ code: error.code })); }`, locator];
                        expect(JSON.parse((await asMember(read)).stdout)).toEqual({ reader: other.agentUid, owner: other.agentUid,
                            mode: 0o600, digest: createHash('sha256').update(value).digest('hex') });
                        await expect(readFile(locator)).rejects.toMatchObject({ code: 'EACCES' });
                        const crossMember = await execute(sudoBinary, ['-n', '-u', owner.username, '--', ...read]);
                        expect(JSON.parse(crossMember.stdout)).toEqual({ code: 'EACCES' });
                        await expect(cleanupSessionResources({ trackingKey: tracked.trackingKey,
                            spawnResourceCleanupByKey: cleanup, sessionAttachCleanupByKey: new Map() })).resolves.toBe(true);
                        expect(JSON.parse((await asMember(read)).stdout)).toEqual({ code: 'ENOENT' });
                    } finally {
                        await cleanup.get(tracked.trackingKey)?.();
                    }
                    return;
                }

                const sharedTools = join(directory, 'shared-tools');
                const sharedEnvironment = { HOME: daemonHome, PATH: '/owner/private/bin',
                    HAPPIER_HOME_DIR: daemonHome, HAPPIER_MANAGED_TOOLS_ROOT: sharedTools };
                const descriptor: AgentCliRuntimeDescriptor = { id: 'fixture-member', title: 'Member Fixture', binaryName: 'fixture-member',
                    knownUserBinDirSuffixes: ['.local/bin'], sourcePreferenceDefault: 'managed-first',
                    manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
                    managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/member', binaryName: 'fixture-member' } };
                const sharedCommand = resolveAgentCliManagedCommandPathForRuntime(descriptor, { processEnv: sharedEnvironment });
                const localCommand = resolveAgentCliManagedCommandPathForRuntime(descriptor, { processEnv: buildMemberAgentInstallEnvironment(owner.home) });
                const vendorCommand = join(owner.home, '.local/bin/fixture-member');
                await mkdir(dirname(sharedCommand), { recursive: true });
                await writeFile(sharedCommand, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
                const resolveMember = () => resolveMemberRunnableAgentCliLaunch({ agentId: descriptor.id, runtimeSpec: descriptor,
                    processEnv: { ...sharedEnvironment, HAPPIER_FIXTURE_MEMBER_PATH: daemonPrivate },
                    memberLaunch: { memberIdentity: owner, managedHappierBinaryPath: binary,
                        runtimeHome: join(owner.home, 'runtime', 'resolve-fixture'), signal: new AbortController().signal } });
                expect((await resolveMember()).resolvedPath).toBe(sharedCommand);
                await sudo(['install', '-d', '-m', '0755', '-o', owner.username, '-g', owner.primaryGroup, dirname(localCommand)]);
                await sudo(['install', '-m', '0755', '-o', owner.username, '-g', owner.primaryGroup, sharedCommand, localCommand]);
                await expect(access(localCommand, constants.X_OK)).rejects.toMatchObject({ code: 'EACCES' });
                expect((await resolveMember()).resolvedPath).toBe(localCommand);
                await sudo(['install', '-d', '-m', '0755', '-o', owner.username, '-g', owner.primaryGroup, dirname(vendorCommand)]);
                await sudo(['install', '-m', '0755', '-o', owner.username, '-g', owner.primaryGroup, sharedCommand, vendorCommand]);
                await expect(access(vendorCommand, constants.X_OK)).rejects.toMatchObject({ code: 'EACCES' });
                expect((await resolveMember()).resolvedPath).toBe(vendorCommand);

                // Native JS fixtures use the same explicitly public managed
                // runtime fallback as a member's real installed JavaScript CLI.
                const runtimeWrapper = managedJavaScriptRuntimeBinPath(sharedEnvironment);
                const sharedNode = join(dirname(runtimeWrapper), '..', 'runtime', 'bin', 'node');
                await mkdir(dirname(runtimeWrapper), { recursive: true });
                await mkdir(dirname(sharedNode), { recursive: true });
                await symlink(nodeExecutable, sharedNode);
                await writeFile(runtimeWrapper, `#!/bin/sh\nexec '${nodeExecutable}' "$@"\n`, { mode: 0o755 });
                const native = join(directory, 'codex.cjs');
                const observationsPath = join(directory, 'native-uids');
                await writeFile(observationsPath, '');
                await chmod(observationsPath, 0o666);
                await writeFile(native, `#!${nodeExecutable}
const fs = require('node:fs');
fs.appendFileSync(process.env.FIXTURE_UID_OBSERVATIONS, JSON.stringify({uid:process.getuid(), args:process.argv.slice(2)})+'\\n');
if (process.argv.includes('--version')) { console.log('codex-cli 0.162.1'); process.exit(0); }
if (process.argv[2] === 'features' && process.argv[3] === 'list') process.exit(0);
const denied = p => { try { fs.readFileSync(p); return false; } catch (e) { if(e.code === 'EACCES') return true; throw e; } };
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
 const m=JSON.parse(line); if(m.id === undefined) return;
 const result = m.method === 'plugin/list' ? [{ id:'plugin://fixture', installed:true, enabled:true,
 name:JSON.stringify({uid:process.getuid(), own:fs.readFileSync(process.env.OWN_PRIVATE,'utf8'),
 daemonDenied:denied(process.env.DAEMON_PRIVATE), otherDenied:denied(process.env.OTHER_PRIVATE)}) }] : {};
 console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));
});`, { mode: 0o755 });
                const memberCodex = join(owner.home, '.local/bin/codex');
                await sudo(['install', '-m', '0755', '-o', owner.username, '-g', owner.primaryGroup, native, memberCodex]);
                vi.stubEnv('HAPPIER_CODEX_PATH', native);
                vi.stubEnv('HAPPIER_JS_RUNTIME_PATH', nodeExecutable);
                vi.stubEnv('HAPPIER_MANAGED_TOOLS_ROOT', sharedTools);
                const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
                try {
                    const material = { materializationKey: randomUUID(), environment: {
                        PATH: '/usr/bin:/bin', OWN_PRIVATE: join(owner.home, 'private'),
                        HAPPIER_CODEX_PATH: native, HAPPIER_JS_RUNTIME_PATH: nodeExecutable,
                        HAPPIER_MANAGED_TOOLS_ROOT: sharedTools,
                        FIXTURE_UID_OBSERVATIONS: observationsPath,
                        DAEMON_PRIVATE: daemonPrivate, OTHER_PRIVATE: join(other.home, 'private'),
                    }, selectedMaterials: [] };
                    const nativeOperation = createAgentIsolationOperationContext({
                        machine: { read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1',
                            status: { kind: 'effective', platform: 'linux' }, workspaceRoots: [directory] }) },
                        managedHappierBinaryPath: binary, requesterIdentity: requesters[0]!, memberIdentity: owner,
                        signal: new AbortController().signal, readMaterial: () => material,
                    });
                    const adapter = createNativeInactiveCatalogAdapter({ agentId: 'codex',
                        native: { vendorPlugins: true, skills: false }, dependencies: {
                            acquireRuntimeRegistryLease: async () => {
                                const lease = runtime.controller.tryAcquireRuntimeRegistry();
                                if (!lease) throw new Error('Fixture runtime unavailable');
                                return lease;
                            },
                            resolveLaunchScope: async () => ({ environment: material.environment, connectedAccounts: [],
                                nativeOperation, async assertCurrent() {}, async dispose() {} }),
                        } });
                    const invocationLogs = vi.spyOn(logger, 'appendPluginInvocationLogRecord');
                    const calls = invocationLogs.mock.calls;
                    const result = await (async () => {
                        try {
                            return await adapter.listVendorPlugins!({ ...commonRouteParams('member-inactive'),
                                cwd: directory, sessionMachineId: 'machine-local' });
                        } finally {
                            invocationLogs.mockRestore();
                        }
                    })();
                    const startup = calls.flatMap(([record]) => {
                        if (record.message !== 'Codex startup phase' && record.message !== 'codex_catalog_read_failed') return [];
                        if (!record.fields || typeof record.fields !== 'object') return [];
                        const { phase, errorClass, errorCode, httpStatus } = record.fields as Record<string, unknown>;
                        return [{ phase, errorClass, errorCode, httpStatus }];
                    });
                    expect(result, JSON.stringify({ result, startup }))
                        .toMatchObject({ vendorPlugins: [expect.objectContaining({
                        name: JSON.stringify({ uid: owner.agentUid, own: 'member-private', daemonDenied: true, otherDenied: true }),
                    })] });
                    const observations = (await readFile(observationsPath, 'utf8')).trim().split('\n')
                        .map(line => JSON.parse(line) as { uid: number; args: string[] });
                    const catalogProcesses = observations.filter(({ args }) => args[0] === 'app-server');
                    expect(new Set(catalogProcesses.map(({ uid }) => uid)), JSON.stringify(observations))
                        .toEqual(new Set([owner.agentUid]));
                    // The host probes version and realtime support independently of the catalog process.
                    for (const { uid, args } of observations) {
                        if (uid === owner.agentUid) continue;
                        expect(uid).toBe(process.getuid!());
                        expect([['features', 'list'], ['--version']]).toContainEqual(args);
                    }
                    expect(() => createAgentIsolationOperationContext({
                        machine: { read: () => nativeOperation.read() }, managedHappierBinaryPath: binary,
                        requesterIdentity: requesters[1]!, memberIdentity: owner,
                        signal: new AbortController().signal, readMaterial: () => material,
                    })).toThrowError('Execution material belongs to a different requester');
                } finally { await runtime.dispose(); vi.unstubAllEnvs(); }
                // The production transport selects a public parent for a different
                // UID; the daemon Home must remain private and non-traversable.
                const transport = await prepareSessionMcpLocalTransport({ agentUid: owner.agentUid });
                let initialized = 0;
                let listed = 0;
                const server = createServer(async (request, response) => {
                    if (!transport.authenticate(request.headers.authorization)) { response.writeHead(401); response.end(); return; }
                    if (request.method !== 'POST') { response.writeHead(405); response.end(); return; }
                    const chunks: Buffer[] = [];
                    for await (const chunk of request) chunks.push(Buffer.from(chunk));
                    const message = JSON.parse(Buffer.concat(chunks).toString()) as {
                        id?: number; method: string; params?: { protocolVersion?: string };
                    };
                    if (message.id === undefined) { response.writeHead(202); response.end(); return; }
                    if (message.method === 'initialize') initialized += 1;
                    if (message.method === 'tools/list') listed += 1;
                    response.writeHead(200, { 'content-type': 'application/json' });
                    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: message.method === 'initialize'
                        ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} },
                            serverInfo: { name: 'real-uid-fixture', version: '1' } } : { tools: [] } }));
                });
                try {
                    await transport.listen(server);
                    for (const identity of [owner, other]) {
                        const launch = createUnixAgentIdentityLaunch({ managedHappierBinaryPath: binary,
                            memberIdentity: identity, executable: nodeExecutable, args: [child, 'mcp-probe'],
                            cwd: identity.home, runtimeHome: join(identity.home, 'runtime', 'session'),
                            environment: { PATH: '/usr/bin:/bin', FIXTURE_DAEMON_PRIVATE: daemonPrivate,
                                FIXTURE_OTHER_PRIVATE: join(identity === owner ? other.home : owner.home, 'private') },
                            selectedEnvironmentKeys: ['FIXTURE_DAEMON_PRIVATE', 'FIXTURE_OTHER_PRIVATE'],
                            selectedMaterials: [], sessionMcpContext: transport.localContext });
                        const result = await execFileWithDeadline(launch.command, launch.args,
                            { env: launch.env, inputBytes: launch.stdinPreamble });
                        const observation: unknown = JSON.parse(String(result.stdout));
                        expect(observation, JSON.stringify(observation)).toMatchObject({ uid: identity.agentUid, homeMode: 0o700,
                            daemonPrivate: true, otherMemberPrivate: true, connected: identity === owner });
                        expect(observation).toMatchObject(identity === owner ? { server: 'real-uid-fixture', tools: [] }
                            : { code: 'mcp_socket_access_unavailable' });
                    }
                    // Only the selected owner reaches the MCP parser/catalog.
                    expect({ initialized, listed }).toEqual({ initialized: 1, listed: 1 });
                } finally {
                    server.closeAllConnections();
                    await new Promise<void>(resolve => server.close(() => resolve()));
                    await transport.retire();
                }
            } finally {
                for (const rule of rules.reverse()) await sudo(['rm', '-f', '--', rule]);
                for (const root of workspaceRoots.reverse()) await sudo(['rmdir', '--', root]);
                for (const { username, path } of workspaceTraversal.reverse()) await sudo(['/usr/bin/setfacl', '-n', '-x', `u:${username}`, path]);
                for (const username of users.reverse()) await sudo(['userdel', '--remove', username]);
            }
        }, '/tmp');
    });
});
