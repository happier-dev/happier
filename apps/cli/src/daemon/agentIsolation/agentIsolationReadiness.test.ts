import { tailscaleOs as tailscale } from './agentIsolationTailscaleOs.testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { request as httpRequest } from 'node:http';
import { appendFile, chmod, mkdir, mkdtemp, open, readdir, readFile, rename, stat, symlink, writeFile, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { MachineAgentIsolationPreviewResultV1Schema, MachineAgentIsolationSetResultV1Schema, readMachineAgentIsolationPolicyV1,
  type MachineAgentIsolationStatusV1 } from '@happier-dev/protocol';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { RpcHandlerContext, RpcHandlerMap } from '@/api/rpc/types';
import { registerDaemonMachineAgentIsolationRpcHandlers } from '@/rpc/handlers/daemonMachineAgentIsolation';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations';
import { createAgentIsolationEffectsBoundary } from './agentIsolationEffects.testkit';
import { readAgentLaunchFrame } from './agentLaunchFrame';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createDeferred } from '@/testkit/async/deferred';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createDaemonAgentIsolationEffects } from './createDaemonAgentIsolationEffects';
import { createMachineAdminAccessObserver } from '@/machines/adminAccess/observeMachineAdminAccess';
import { execFileWithDeadline } from '@happier-dev/cli-common/process';
import { readAgentIsolationSnapshot } from './agentIsolationPolicy';
import { createAgentIsolationSessionContext } from './agentIsolationSessionContext';
import { selectHostRequesterExecutionIdentity, resolveHostRequesterAgentExecutionIdentity } from './agentIsolationLaunchPolicy';
import { prepareSessionMcpLocalTransport } from '@/mcp/runtime/sessionMcpLocalTransport';
import { authorizeResolvedProjectExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { materializeQualifiedConnectedAccountLaunchUses } from '@/daemon/connectedServices/materialize/materializeQualifiedConnectedAccountLaunchUses';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { observeAgentIsolationNativeReadiness, createAgentIsolationNativeReadinessQualification, type AgentIsolationReadinessSystem } from './agentIsolationReadiness';
import type { TrackedSession } from '@/daemon/types';
import { waitForExistingSessionExitIfStopRequested } from '@/daemon/sessions/waitForExistingSessionExitIfStopRequested';
import { logger } from '@/ui/logger';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { prepareRequesterNativeOperation } from './prepareNativeOperation';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { resolveAgentIsolationMemberCliRuntime, resolveAgentIsolationSharedLaunchCli } from './memberCliRuntime';

const nativeAccount = vi.hoisted(() => ({ home: '/var/lib/happier-agent' }));
// ACL commands are an OS boundary; the transport's exact ACL validation and
// real Unix socket lifecycle are not mocked.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: (...args: unknown[]) => {
    const [command] = args;
    if (command === 'getent') {
      return Reflect.apply(actual.execFile, undefined, [process.execPath,
        ['-e', 'process.stdout.write(process.argv[1])', `happier-agent:x:999:988::${nativeAccount.home}:/usr/sbin/nologin\n`], ...args.slice(2)]);
    }
    if (command !== 'setfacl') return Reflect.apply(actual.execFile, undefined, args);
    const callback = args.at(-1);
    if (typeof callback === 'function') callback(null, '', '');
    return undefined;
  } };
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); tailscale.mode = null; });

it.skipIf(process.platform !== 'linux')('cleans up a healthy root whose open overlaps a read-only sibling refusal', async () => {
  await withTempDir('isolation-readiness-parallel-roots-', async directory => {
    const healthy = join(directory, 'healthy');
    const readOnly = join(directory, 'read-only');
    await Promise.all([mkdir(healthy), mkdir(readOnly)]);
    const held = createDeferred<FileHandle>();
    const refused = createDeferred();
    const release = createDeferred();
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const makeScratch = vi.mocked(mkdtemp).mockImplementation(async (...args) => {
      if (!String(args[0]).startsWith(readOnly + '/')) return actual.mkdtemp(...args);
      await held.promise;
      refused.resolve();
      throw Object.assign(new Error('Read-only file system'), { code: 'EROFS' });
    });
    const openScratch = vi.mocked(open).mockImplementation(async (...args) => {
      const file = await actual.open(...args);
      if (String(args[0]).startsWith(healthy + '/.happier-isolation-probe-')) {
        held.resolve(file);
        await release.promise;
      }
      return file;
    });
    const system: AgentIsolationReadinessSystem = { run: async (_command, args) => ({
      stdout: args.includes('group')
        ? args.at(-1) === 'happier-agent' ? 'happier-agent:x:988:\n' : 'happier-workspace:x:1001:happier,happier-agent\n'
        : `happier-agent:x:999:988::${nativeAccount.home}:/usr/sbin/nologin\n`,
      stderr: '',
    }) };
    const result = observeAgentIsolationNativeReadiness({ installedCli: '/opt/happier/cli/current/happier',
      roots: [healthy, readOnly], privateRoots: [], system });
    let descriptor: FileHandle | undefined;
    try {
      descriptor = await Promise.race([held.promise, result.then(status => {
        throw new Error(`Native readiness ended before opening healthy scratch: ${JSON.stringify(status)}`);
      })]);
      await refused.promise;
      const settledBeforeRelease = await Promise.race([
        result.then(() => true),
        new Promise<false>(resolve => setTimeout(() => resolve(false), 100)),
      ]);
      release.resolve();
      await expect(result).resolves.toMatchObject({ status: { kind: 'unavailable', code: 'workspace_not_ready' }, workspacePath: readOnly });
      expect.soft(settledBeforeRelease).toBe(false);
      expect.soft(descriptor.fd).toBe(-1);
      expect(await readdir(healthy)).toEqual([]);
    } finally {
      release.resolve();
      makeScratch.mockRestore();
      openScratch.mockRestore();
      if (descriptor && descriptor.fd !== -1) await descriptor.close();
    }
  });
});

it.skipIf(process.platform !== 'linux')('reports unresolved probe cleanup without deleting a substituted path or losing cancellation', async () => {
  const warning = vi.spyOn(logger, 'warn');
  try {
  await withTempDir('isolation-readiness-cleanup-', async directory => {
    for (const cancel of [false, true]) {
      const workspace = join(directory, cancel ? 'cancelled' : 'unresolved');
      await mkdir(workspace);
      const controller = new AbortController();
      let replacement = '';
      const system: AgentIsolationReadinessSystem = { run: async (command, args, options) => {
        if (command === 'getent') return { stdout: args.includes('group')
          ? args.at(-1) === 'happier-agent' ? 'happier-agent:x:988:\n' : 'happier-workspace:x:1001:happier,happier-agent\n'
          : 'happier-agent:x:999:988::/var/lib/happier-agent:/usr/sbin/nologin\n', stderr: '' };
        if (!options?.inputBytes) throw new Error('Expected framed native probe');
        const frame = await readAgentLaunchFrame(Readable.from([options.inputBytes], { objectMode: false }));
        replacement = frame.args.at(-1)!;
        await rename(replacement, `${replacement}.held`);
        await mkdir(replacement);
        await writeFile(join(replacement, 'sentinel'), 'retained');
        if (cancel) controller.abort();
        throw Object.assign(new Error('Native probe refused'), { code: 76, stdout: Buffer.from('0\n') });
      } };
      const result = observeAgentIsolationNativeReadiness({ installedCli: '/opt/happier/cli/current/happier',
        roots: [workspace], privateRoots: [], system, signal: controller.signal });
      if (cancel) await expect(result).rejects.toMatchObject({ name: 'AbortError' });
      else await expect(result).resolves.toMatchObject({ status: { kind: 'unavailable', code: 'workspace_not_ready',
        probeFailure: { check: 'workspace', exitCode: 76 } }, workspacePath: workspace });
      expect(await readFile(join(replacement, 'sentinel'), 'utf8')).toBe('retained');
      expect(warning).toHaveBeenCalledWith(expect.any(String), {
        code: 'agent_isolation_probe_cleanup_failed', phase: 'workspace',
      });
      warning.mockClear();
    }
  });
  } finally { warning.mockRestore(); }
});

it.skipIf(process.platform !== 'linux').each([
  { initiallyAvailable: false, privateInstall: false, tailscaleMode: null, blockedBy: null },
  { initiallyAvailable: true, privateInstall: false, tailscaleMode: 'drwxr-x---.', blockedBy: null },
  { initiallyAvailable: true, privateInstall: true, tailscaleMode: null, blockedBy: null },
  { initiallyAvailable: true, privateInstall: false, tailscaleMode: 'drwxr-xr-x', blockedBy: 'local_admin_api_accessible' },
  { initiallyAvailable: true, privateInstall: false, tailscaleMode: 'drwxr-x---+', blockedBy: 'local_admin_api_containment_unavailable' },
  { initiallyAvailable: true, privateInstall: false, tailscaleMode: 'EACCES', blockedBy: 'local_admin_api_containment_unavailable' },
  { initiallyAvailable: true, privateInstall: false, tailscaleMode: 'notSocket', blockedBy: 'local_admin_api_containment_unavailable' },
])('settles through native qualification (available: $initiallyAvailable, private install: $privateInstall, Tailscale: $tailscaleMode)', async ({ initiallyAvailable, privateInstall, tailscaleMode, blockedBy }) => {
  tailscale.mode = tailscaleMode;
  await withTempDir('isolation-readiness-', async directory => {
    const workspace = join(directory, 'workspace');
    await mkdir(workspace);
    // The OS account's advertised home is a real admitted root. It must exist
    // just like the native user's home does in the daemon.
    nativeAccount.home = join(directory, 'native-home');
    await mkdir(nativeAccount.home, { mode: 0o700 });
    let enabled = false, metadataVersion = 1, current = true, probes = 0;
    const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
    let status: MachineAgentIsolationStatusV1 = { kind: 'disabled' };
    let failProbe = false, revokeDuringProbe = false, wrongChallenge = false, skipAnonymous = false, plantedLink = false, refuseCleanup = false;
    let missingNativeUser = false;
    let probeFailureCode = 72;
    const outside = join(directory, 'private-sentinel');
    await writeFile(outside, 'agent');
    const privateRoot = join(directory, 'daemon-private');
    await mkdir(privateRoot, { mode: 0o700 });
    const installedCli = privateInstall ? join(privateRoot, 'cli/current/happier') : '/opt/happier/cli/current/happier';
    if (privateInstall) {
      const version = join(privateRoot, 'cli/versions/carrying-cut');
      await mkdir(version, { recursive: true, mode: 0o755 });
      await writeFile(join(version, 'happier'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      await symlink('versions/carrying-cut', join(privateRoot, 'cli/current'));
    }
    const memberCliRuntime = privateInstall ? resolveAgentIsolationMemberCliRuntime(installedCli) : undefined;
    const runAsCli = memberCliRuntime?.executable ?? installedCli;
    const publications: MachineAgentIsolationStatusV1[] = [];
    const native = createAgentIsolationEffectsBoundary({ installationId: 'installation',
      installedCli, readRoots: () => [{ rootId: 'workspace', path: workspace }],
      readSessionsToReplace: () => trackedSessions.size, publishStatus: async value => { publications.push(value); status = value; } });
    vi.stubEnv('HAPPIER_FIRST_PARTY_INSTALL_HOME', privateInstall ? privateRoot : '/opt/happier');
    const production = createDaemonAgentIsolationEffects({ getMachineClient: () => null,
      adminAccess: { target: () => ({ serverId: 'home', machineId: 'machine', installationId: 'installation', custodianAccountId: 'owner' }),
        observer: createMachineAdminAccessObserver({ onChanged: async () => {} }) },
      readRoots: native.effects.readRoots, trackedSessions,
      protectedRoots: [privateRoot], privateRoots: [privateRoot] });
    expect(production.installedCli).toBe(installedCli);
    let qualificationEnabled = initiallyAvailable;
    let containmentReads = 0;
    const nativeReadiness = production.nativeReadiness && { ...production.nativeReadiness, system: {
      // Process/OS boundary only. The actual frame, finite readiness owner,
      // setup interpreter, metadata CAS and registered RPC handler stay real.
      run: async (command: string, args: readonly string[], options: Parameters<AgentIsolationReadinessSystem['run']>[2]) => {
        if (command === '/usr/bin/ls') {
          containmentReads++;
          expect(tailscale.mode).not.toBeNull();
          return { stdout: `${tailscale.mode} 2 0 ${process.getgid?.()} 60 /run/tailscale\nsrw-rw-rw- 1 0 0 0 /run/tailscale/tailscaled.sock\n`, stderr: '' };
        }
        if (command === 'getent' && missingNativeUser) throw Object.assign(new Error('Native user is absent'), { code: 2 });
        if (command === 'getent') return { stdout: args.includes('group') ? args.at(-1) === 'happier-agent' ? 'happier-agent:x:988:\n' : 'happier-workspace:x:1001:happier,happier-agent\n'
          : `happier-agent:x:999:988::${nativeAccount.home}:/usr/sbin/nologin\n`, stderr: '' };
        probes++;
        expect(command).toBe('sudo');
        // As on the sandbox guest, the shared UID cannot traverse the daemon's mode-0700 home.
        if (privateInstall && args[4] === installedCli) {
          throw Object.assign(new Error('sudo: unable to execute private daemon CLI'), { code: 1 });
        }
        expect(args).toEqual(['-n', '-u', 'happier-agent', '--', runAsCli, 'agent-launch']);
        const frame = await readAgentLaunchFrame(Readable.from([options.inputBytes!], { objectMode: false }));
        expect(frame.executable).toBe('/bin/sh');
        await execFileWithDeadline('/bin/sh', ['-n', '-c', frame.args[1]!], { encoding: 'utf8' });
        expect(frame.args.slice(9, 11)).toEqual(['1', privateRoot]);
        expect(frame.environment).not.toHaveProperty('HAPPIER_DAEMON_TOKEN');
        if (revokeDuringProbe) current = false;
        if (failProbe) throw Object.assign(new Error('Native probe refused'), { code: probeFailureCode });
        const socketPath = frame.args[7]!;
        const header = Buffer.from(frame.selectedMaterials.find(file => file.relativePath === 'files/headers')!.contentBase64, 'base64').toString('utf8').trim().slice('Authorization: '.length);
        for (const authorization of skipAnonymous ? [header] : [header, undefined]) await new Promise<void>((resolve, reject) => {
          const request = httpRequest({ socketPath, path: '/readiness', ...(authorization ? { headers: { authorization } } : {}) }, response => {
            response.resume(); response.once('end', resolve);
          });
          request.once('error', reject); request.end();
        });
        for (const path of frame.args.slice(11)) {
          // The simulated RunAs account shares only the Workspace group.
          const probeFile = await stat(join(path, 'daemon'));
          if (!(probeFile.mode & 0o020)) throw Object.assign(new Error('Workspace probe is not group writable'), { code: 76 });
          await appendFile(join(path, 'daemon'), 'agent');
          if (plantedLink) await symlink(outside, join(path, 'agent'));
          else await writeFile(join(path, 'agent'), 'agent');
        }
        if (refuseCleanup) await chmod(workspace, 0o555);
        // Replace sudo/native identity at the OS boundary, preserving the real
        // process capture: decoding arbitrary challenge bytes as UTF-8 must fail.
        const challenge = wrongChallenge ? Buffer.from('corrupted binary transport').toString('base64')
          : frame.selectedMaterials.find(file => file.relativePath === 'files/challenge')!.contentBase64;
        return execFileWithDeadline(process.execPath, ['-e',
          'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write(Buffer.from(process.argv[1], "base64")));',
          challenge], options);
      },
      // Native local transport setup is exercised separately below the same
      // OS boundary; this handler test has no Session/socket authority.
    } };
    const effects = { ...native.effects, memberCliRuntime, sharedCliRuntime: production.sharedCliRuntime,
      readSessionsToReplace: production.readSessionsToReplace,
      get nativeReadiness() { return qualificationEnabled ? nativeReadiness : undefined; } };
    const operations = createHostActionOperationRuntime({ serverId: 'home', machineId: 'machine',
      resolveAccountId: async () => 'owner' });
    const handlers: RpcHandlerMap = new Map();
    registerDaemonMachineAgentIsolationRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      target: () => ({ serverId: 'home', machineId: 'machine', installationId: 'installation', custodianAccountId: 'owner' }),
      read: () => ({ enabled, status }), effects,
      runActionOperation: operations.runActionOperation,
      captureMetadataPort: () => ({ read: async () => ({ status: 'ready', metadataVersion, metadata: { agentIsolation: { enabled } } }),
        compareAndSwap: async input => {
          const policy = readMachineAgentIsolationPolicyV1(input.metadata);
          if (policy.status !== 'ready') throw new Error('Invalid metadata boundary');
          enabled = policy.policy.enabled; metadataVersion++;
          return { status: 'applied', metadataVersion, metadata: { agentIsolation: { enabled } } }; } }),
    });
    const context: RpcHandlerContext = { signal: new AbortController().signal,
      machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => current, transportRequestId: 'readiness-operation' };
    const preview = () => handlers.get('machines.agentIsolation.preview')!({ machineId: 'machine', enabled: true }, context);
    let requestIndex = 0;
    const apply = async (afterReview?: () => void) => {
      const observed = MachineAgentIsolationPreviewResultV1Schema.parse(await preview());
      if (observed.kind !== 'ready') throw new Error('Preview unavailable');
      afterReview?.();
      const readsBeforeApply = containmentReads;
      const result = await handlers.get('machines.agentIsolation.set')!({ machineId: 'machine', enabled: true,
        expectedMetadataVersion: observed.metadataVersion, expectedPolicy: observed.policy,
        expectedPlanDigest: observed.plan.planDigest }, { ...context, transportRequestId: `readiness-operation-${++requestIndex}` });
      if (!blockedBy) expect(containmentReads - readsBeforeApply).toBe(tailscaleMode === null ? 0 : 1);
      return result;
    };
    if (blockedBy) {
      const refused = { kind: 'unavailable', code: blockedBy,
        prerequisite: { requiredFact: 'tailscale_local_admin_api', remedy: 'machines.agentIsolation.preview' } };
      tailscale.mode = null;
      if (tailscaleMode === 'notSocket') containmentReads = 0;
      const result = MachineAgentIsolationSetResultV1Schema.parse(await apply(() => { tailscale.mode = tailscaleMode; }));
      expect(result).toMatchObject({ kind: 'failed', code: 'unavailable', status: refused });
      if (result.kind !== 'failed' || !result.operationId) throw new Error('Expected the Apply receipt');
      const terminal = await operations.handlers.getV2({ operationId: result.operationId, waitForTerminal: true });
      expect(terminal).toMatchObject({ kind: 'found', operation: { state: 'failed' } });
      if (terminal.kind !== 'found') throw new Error('Expected the finished Inbox operation');
      expect(readActionOperationTerminalResultV1(terminal.operation)).toEqual({ ok: true, result });
      if (tailscaleMode === 'notSocket') expect(containmentReads).toBe(0);
      expect(enabled).toBe(false);
      expect(publications).toEqual([]);
      expect(probes).toBe(0);
      await expect(preview()).resolves.toMatchObject({ kind: 'unavailable', status: refused });
      return;
    }
    // A separate Session transport and the real selected-material projector
    // supply launch bytes; readiness's retired probe endpoint is never reused.
    const transport = await prepareSessionMcpLocalTransport({ agentUid: 999 });
    try {
    const materialized = await materializeQualifiedConnectedAccountLaunchUses({
      connectedAccountsOwner: createConnectedAccountPurposeBindingOwner({
        store: { read: async () => ({ v: 1, bindings: [] }), update: async () => { throw new Error('Unexpected binding update'); }, subscribe: () => ({ dispose() {} }) },
        selectTarget: async () => { throw new Error('Unexpected target selection'); },
        resolveTarget: async () => { throw new Error('Unexpected target resolution'); },
        materializeAccount: async () => { throw new Error('Unexpected materialization'); },
        projectTargetAccounts: async () => { throw new Error('Unexpected account projection'); },
        assertTargetAccountMaterializable: async () => { throw new Error('Unexpected account validation'); },
      }),
      snapshot: { purposes: [], bindings: [] }, signal: context.signal,
      agentLaunchTarget: { runtimeHome: join(directory, 'session-runtime') },
    });
    let material = materialized.agentLaunchMaterials;
    const machineContext = { read: () => ({ ...readAgentIsolationSnapshot({
      metadata: { status: 'ready', metadataVersion, metadata: { agentIsolation: { enabled } } },
      daemonState: { runtimeId: 'current-daemon', agentIsolation: status },
      runtimeId: 'current-daemon', platform: process.platform,
    }), workspaceRoots: [workspace] }) };
    Object.assign(machineContext, { qualifyNativeReadiness: createAgentIsolationNativeReadinessQualification({
      read: machineContext.read, effects,
    }) });
    // This registered global readiness path owns the existing shared account.
    // Member-native qualification is covered through its separate own-status owner.
    const ownerAgent = createAgentIsolationSessionContext({ machine: machineContext,
      managedHappierBinaryPath: resolveAgentIsolationSharedLaunchCli(effects), readMaterial: () => material,
      sessionRequester: { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' },
      sessionCustodianAccountId: 'owner', hostHomeServerIdentityId: 'home', sessionRequesterHomeServerIdentityId: 'home' });
    const input = { launch: { command: '/usr/bin/true', args: [], cwd: workspace,
        env: { HAPPIER_DAEMON_TOKEN: 'synthetic-custodian-secret' }, release() {} },
      agentNativeLaunch: true, sessionMcpContext: transport.localContext,
      signal: context.signal, assertCurrent() {} };
    const restrictedLaunch = () => authorizeResolvedProjectExecLaunchForHost({ ...input, agentIsolation: ownerAgent });
    const policyOffOwner = await restrictedLaunch();
    expect(policyOffOwner.command).toBe(input.launch.command);
    await policyOffOwner.release();
    const ownerIdentity = selectHostRequesterExecutionIdentity({ rpcContext: { ...context, callerAuthority: 'present_user' },
      hostHomeServerIdentityId: 'home' });
    const owner = await authorizeResolvedProjectExecLaunchForHost({ ...input, agentIsolation: machineContext,
      requesterIdentity: ownerIdentity, executionKind: 'person_break_glass' });
    expect(owner.command).toBe(input.launch.command);
    await owner.release();
    await expect(authorizeResolvedProjectExecLaunchForHost({ ...input, agentIsolation: ownerAgent,
      executionKind: 'person_break_glass' })).rejects.toMatchObject({ code: 'agent_isolation_unavailable', execLaunch: 'notStarted' });
    // Provisioning alone cannot advance launch admission: this is the actual
    // registered edge with the native qualification producer unavailable.
    if (!initiallyAvailable) {
      await expect(apply()).resolves.toMatchObject({ kind: 'accepted', status: { kind: 'unavailable',
        code: 'provisioning_unavailable', prerequisite: { requiredFact: 'native_readiness', remedy: 'machines.agentIsolation.preview' } } });
      expect(probes).toBe(0);
      await expect(restrictedLaunch()).rejects.toMatchObject({ code: 'agent_isolation_unavailable', execLaunch: 'notStarted' });
    }
    qualificationEnabled = true;
    // The existing recovery Preview can qualify previously unavailable setup;
    // initial setup qualifies after its actual elevated Apply instead.
    const previousUmask = process.umask(0o022);
    try {
      await expect(apply()).resolves.toMatchObject({ kind: initiallyAvailable ? 'accepted' : 'unchanged', status: { kind: 'effective' } });
    } finally { process.umask(previousUmask); }
    expect(status).toEqual({ kind: 'effective', platform: 'linux', agentUser: 'happier-agent' });
    expect(probes).toBe(1);
    const admitted = await restrictedLaunch();
    expect(admitted.command).toBe('sudo');
    expect(admitted.args).toEqual(['-n', '-u', 'happier-agent', '--', runAsCli, 'agent-launch']);
    const frame = await readAgentLaunchFrame(Readable.from([admitted.stdinPreamble!], { objectMode: false }));
    expect(frame.executable).toBe(input.launch.command);
    expect(frame.environment).not.toHaveProperty('HAPPIER_DAEMON_TOKEN');
    expect(frame.selectedMaterials.some(file => file.relativePath === '.happier/session-mcp.json')).toBe(true);
    await admitted.release();
    if (privateInstall) {
      expect(native.mutations.filter(step => step === 'member-cli-payload')).toEqual(['member-cli-payload']);
      // The OS fixture does not publish the actual protected generation. When
      // a successor needs qualification, the missing generation must fail closed.
      status = { kind: 'unavailable', code: 'provisioning_unavailable' };
      await expect(restrictedLaunch()).rejects.toMatchObject({ code: 'agent_isolation_unavailable',
        details: { reason: 'payload_not_accessible' }, execLaunch: 'notStarted' });
      expect(probes).toBe(1);
      return;
    }
    const terminal = await authorizeResolvedProjectExecLaunchForHost({ ...input, agentIsolation: ownerAgent, agentLaunchKind: 'terminal' });
    expect(terminal.command).toBe('sudo');
    await terminal.release();
    const service = await authorizeResolvedProjectExecLaunchForHost({ ...input, agentIsolation: ownerAgent, agentLaunchKind: 'managedService' });
    expect(service.command).toBe('sudo');
    await service.release();
    await expect(authorizeResolvedProjectExecLaunchForHost({ ...input, agentIsolation: ownerAgent, agentLaunchKind: 'attach' }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: { reason: 'agent_launch_kind_unavailable' }, execLaunch: 'notStarted' });
    const retainedMaterial = material;
    material = undefined;
    await expect(restrictedLaunch()).rejects.toMatchObject({ code: 'agent_isolation_unavailable', execLaunch: 'notStarted' });
    material = retainedMaterial;
    const settledPublications = publications.length;
    await expect(apply()).resolves.toMatchObject({ kind: 'unchanged', status: { kind: 'effective' } });
    expect(probes).toBe(1); expect(publications).toHaveLength(settledPublications);
    vi.useFakeTimers(); await vi.advanceTimersByTimeAsync(60_000); vi.useRealTimers();
    expect(probes).toBe(1);
    status = { kind: 'applying', phase: 'runtime_replacement' };
    trackedSessions.set(legacyPidSessionTrackingKey(12345), { trackingKey: legacyPidSessionTrackingKey(12345), pid: 12345, startedBy: 'daemon', happySessionId: 'stopping-session', stopRequestedAtMs: 1 });
    // Production census + registered Apply: requested stop is not actual exit.
    await expect(apply()).resolves.toMatchObject({ status: { kind: 'applying', phase: 'runtime_replacement' } });
    expect(probes).toBe(1);
    const pendingPublications = publications.length;
    const pendingMutations = native.mutations.length;
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(apply()).resolves.toMatchObject({ kind: 'unchanged', status: { kind: 'applying', phase: 'runtime_replacement' } });
    }
    expect(publications.length - pendingPublications).toBe(0);
    expect(native.mutations.length - pendingMutations).toBe(0);
    expect(probes).toBe(1);
    const waitForRetirement = (readRunState: Parameters<typeof waitForExistingSessionExitIfStopRequested>[0]['readRunState'],
      onExitObserved: NonNullable<Parameters<typeof waitForExistingSessionExitIfStopRequested>[0]['onExitObserved']>) =>
      waitForExistingSessionExitIfStopRequested({ sessionId: 'stopping-session', trackedSessionsByKey: trackedSessions,
        timeoutMs: 0, pollIntervalMs: 0, readRunState, onExitObserved });
    const retire = async (pid: number) => { trackedSessions.delete(legacyPidSessionTrackingKey(pid)); };
    for (const runState of ['stopped', 'servable'] as const) {
      // A paused runner or the OS owner's unknown/alive fallback retains custody.
      await waitForRetirement(async () => runState, retire);
      await expect(apply()).resolves.toMatchObject({ kind: 'unchanged', status: { kind: 'applying' } });
      expect(probes).toBe(1);
    }
    let finishRetirement!: () => void;
    const retiring = new Promise<void>(resolve => { finishRetirement = resolve; });
    let exitObserved = false;
    const retirement = waitForRetirement(async () => 'dead', async pid => {
      exitObserved = true; await retiring; await retire(pid);
    });
    await vi.waitFor(() => expect(exitObserved).toBe(true));
    await expect(apply()).resolves.toMatchObject({ kind: 'unchanged', status: { kind: 'applying' } });
    expect(probes).toBe(1);
    finishRetirement(); await retirement;
    await expect(apply()).resolves.toMatchObject({ kind: 'accepted', status: { kind: 'effective' } });
    expect(probes).toBe(2);
    status = { kind: 'applying', phase: 'runtime_replacement' }; wrongChallenge = true;
    await expect(apply()).resolves.toMatchObject({ status: { kind: 'unavailable', code: 'launch_probe_failed' } });
    wrongChallenge = false; skipAnonymous = true;
    await expect(apply()).resolves.toMatchObject({ status: { kind: 'unavailable', code: 'mcp_socket_access_unavailable' } });
    skipAnonymous = false;
    plantedLink = true;
    await expect(apply()).resolves.toMatchObject({ status: { kind: 'unavailable', code: 'workspace_not_ready' },
      workspacePath: workspace });
    expect(status).not.toHaveProperty('workspacePath');
    expect(await readFile(outside, 'utf8')).toBe('agent');
    plantedLink = false;
    refuseCleanup = true;
    const cleanupWarning = vi.spyOn(logger, 'warn');
    try {
      await expect(apply()).resolves.toMatchObject({ status: { kind: 'effective' } });
      expect(cleanupWarning).toHaveBeenCalledWith(expect.any(String), {
        code: 'agent_isolation_probe_cleanup_failed', phase: 'workspace',
      });
    } finally {
      refuseCleanup = false;
      cleanupWarning.mockRestore();
      await chmod(workspace, 0o755);
    }
    status = { kind: 'applying', phase: 'runtime_replacement' }; failProbe = true;
    await expect(apply()).resolves.toMatchObject({ status: { kind: 'unavailable', code: 'launch_probe_failed',
      probeFailure: { check: 'umask', exitCode: 72, identity: { username: 'happier-agent', uid: 999, gid: 988, home: nativeAccount.home, cwd: workspace } } } });
    expect(status.kind).toBe('unavailable');
    probeFailureCode = 74;
    await expect(apply()).resolves.toMatchObject({ status: { kind: 'unavailable', code: 'local_admin_api_accessible' } });
    await expect(restrictedLaunch()).rejects.toMatchObject({ code: 'agent_isolation_unavailable',
      details: { reason: 'local_admin_api_accessible' }, execLaunch: 'notStarted' });
    // A successor withdraws the predecessor's runtime publication, while the
    // reviewed shared native setup remains installed. First launch must demand
    // one real qualification, then subsequent calls consume that held fact.
    failProbe = false;
    status = { kind: 'unavailable', code: 'provisioning_unavailable' };
    trackedSessions.set(legacyPidSessionTrackingKey(54321), { trackingKey: legacyPidSessionTrackingKey(54321), pid: 54321, startedBy: 'daemon', happySessionId: 'retained-live-session' });
    const beforeSuccessorLaunch = probes;
    const [, successorLaunch] = await Promise.all([
      // Forbidding a member's setup doesn't forbid the check. Both starts share it.
      prepareRequesterNativeOperation({ requesterIdentity: resolveHostRequesterAgentExecutionIdentity(ownerIdentity),
        signal: context.signal, allowMemberPreparation: false,
        readMaterial: () => ({ materializationKey: 'background-folder', environment: {}, selectedMaterials: [] }) },
      { machine: machineContext, homeServerIdentityId: 'home', machineId: 'machine', installationId: 'installation',
        reloadController: pluginReloadController }),
      restrictedLaunch(),
    ]);
    expect(successorLaunch.command).toBe('sudo');
    await successorLaunch.release();
    expect(status).toMatchObject({ kind: 'effective', platform: 'linux', agentUser: 'happier-agent' });
    expect(probes - beforeSuccessorLaunch).toBe(1);
    const nextLaunch = await restrictedLaunch();
    await nextLaunch.release();
    expect(probes - beforeSuccessorLaunch).toBe(1);
    status = { kind: 'unavailable', code: 'provisioning_unavailable' };
    missingNativeUser = true;
    await expect(restrictedLaunch()).rejects.toMatchObject({ code: 'agent_isolation_unavailable',
      details: { reason: 'agent_user_missing' }, execLaunch: 'notStarted' });
    expect(status).toMatchObject({ kind: 'unavailable', code: 'agent_user_missing' });
    expect(probes - beforeSuccessorLaunch).toBe(1);
    missingNativeUser = false;
    trackedSessions.delete(legacyPidSessionTrackingKey(54321));
    // Restore the classified refusal entering the existing Apply cancellation
    // control; bare successor publication is qualified by Preview itself.
    status = { kind: 'unavailable', code: 'local_admin_api_accessible' };
    failProbe = false; revokeDuringProbe = true;
    // Accepted work finishes when access is withdrawn during it; the next request is refused.
    await expect(apply()).resolves.toMatchObject({ kind: 'accepted', status: { kind: 'effective' } });
    expect(current).toBe(false);
    await expect(apply()).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    } finally { await transport.retire(); }
  });
});

it.skipIf(process.platform !== 'linux')('probes native user and group identities concurrently during readiness qualification', async () => {
  let inFlight = 0;
  let peakInFlight = 0;
  const result = await observeAgentIsolationNativeReadiness({
    installedCli: '/opt/happier/cli/current/happier',
    roots: [],
    privateRoots: [],
    system: {
      run: async (_file, args) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        if (args.includes('passwd')) return { stdout: 'happier-agent:x:1001:1001::/var/lib/happier-agent:/usr/sbin/nologin\n', stderr: '' };
        if (args.includes('happier-agent')) return { stdout: 'happier-agent:x:1001:\n', stderr: '' };
        if (args.includes('happier-workspace')) return { stdout: '', stderr: '' };
        return { stdout: '', stderr: '' };
      },
    },
  });
  expect(result.status).toEqual({ kind: 'unavailable', code: 'agent_user_missing' });
  expect(peakInFlight, 'passwd + group getent lookups overlap concurrently').toBeGreaterThanOrEqual(2);
});
