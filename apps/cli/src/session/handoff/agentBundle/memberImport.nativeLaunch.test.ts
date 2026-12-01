import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { readAgentIsolationSnapshot } from '@/daemon/agentIsolation/agentIsolationPolicy';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { prepareManagedSessionDirectoryRemovalAsMember } from '@/session/creation/memberSessionDirectoryRemoval';
import { withTempDir } from '@/testkit/fs/tempDir';
import { workspaceCheckoutNativeBoundary as boundary } from '@/workspaces/activation/workspaceCheckoutNative.testkit';
import { runWorkspaceEffectWorker } from '@/workspaces/activation/workspaceEffectWorker';
import { prepareMemberSessionHandoffImport } from './memberImport';

const memberCli = '/opt/happier-member/current/happier';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { workspaceCheckoutFilesystemBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
  return workspaceCheckoutFilesystemBoundary(actual);
});
vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  const { workspaceCheckoutFilesystemBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
  return workspaceCheckoutFilesystemBoundary(actual);
});
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { spawnWorkspaceCheckoutNativeBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
  return { ...actual, spawn: (command: string, args: readonly string[], options: import('node:child_process').SpawnOptions) => {
    if (![command, ...args].includes('sudo')) return actual.spawn(command, args, options);
    expect(args.slice(-2)).toEqual([memberCli, 'agent-launch']);
    return spawnWorkspaceCheckoutNativeBoundary(actual.spawn, options);
  } };
});
vi.mock('@happier-dev/cli-common/process', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/process')>();
  return { ...actual, execFileWithDeadline: async (...input: Parameters<typeof actual.execFileWithDeadline>) => {
    if (!input[2]?.inputBytes || input[1]?.at(-1) !== 'agent-launch') return actual.execFileWithDeadline(...input);
    const frame = await readAgentLaunchFrame(Readable.from([input[2].inputBytes], { objectMode: false }), undefined, true);
    expect(input[1].at(-2)).toBe(memberCli);
    if ('action' in frame && frame.action === 'resolve_cwd') {
      return { stdout: JSON.stringify({ status: 'resolved', cwd: frame.cwd, workspaceRoots: frame.workspaceRoots }), stderr: '' };
    }
    expect(frame).toMatchObject({ action: 'retire_operation' });
    return { stdout: '', stderr: '' };
  } };
});
afterEach(() => { boundary.reset(); vi.unstubAllEnvs(); });

function memberDaemon(backing: string) {
  const requester = { serverId: 'home', accountId: 'member', machineId: 'machine', installationId: 'installation' };
  const requesterIdentity = { kind: 'isolated' as const, homeServerIdentityId: 'home', requester, separationRequired: true };
  const identity = { ...deriveAgentIsolationMemberIdentity(requesterIdentity),
    agentUid: 2401, agentGid: 2401 };
  const { workspaceRoot } = identity;
  boundary.mounts = [{ path: workspaceRoot, backing, uid: identity.agentUid, gid: identity.agentGid, mode: 0o40770 }];
  const daemonObservation = { daemonIdentity: 'nonRoot' as const, daemonUid: 2400, daemonUsername: 'daemon', daemonPrimaryGroup: 'daemon' };
  const agentIsolation = {
    managedHappierBinaryPath: '/opt/happier/current/happier',
    memberManagedHappierBinaryPath: memberCli,
    read: () => ({ ...readAgentIsolationSnapshot({
      metadata: { status: 'ready', metadataVersion: 1, metadata: { agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } },
      daemonState: { runtimeId: 'runtime' },
      runtimeId: 'runtime', platform: 'linux',
    }), workspaceRoots: [] }),
    readMember: async () => ({ identity, daemonObservation }),
  };
  const nativeOperationRuntime = {
    prepareNativeOperation: (input: Parameters<typeof prepareRequesterNativeOperation>[0]) => prepareRequesterNativeOperation(input, {
      machine: agentIsolation, homeServerIdentityId: 'home', machineId: requester.machineId, installationId: requester.installationId,
    }),
    readMemberFolderOwner: async () => requesterIdentity,
  };
  const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'account_automation',
    verifyMachineAdmissionCurrent: async () => true,
    machineAdmission: { actorAccountId: 'member', custodianAccountId: 'custodian', machineId: requester.machineId,
      installationId: requester.installationId, role: 'use', encryptionMode: 'plain' } };
  boundary.launch = async (input, output) => {
    const frame = await readAgentLaunchFrame(input);
    expect(frame).toMatchObject({ executable: memberCli, args: ['workspace-effect'], nativeIdentity: { username: identity.username, agentUid: 2401 } });
    await runWorkspaceEffectWorker([], { input, output, signal: context.signal, currentDirectory: () => workspaceRoot });
  };
  return { context, agentIsolation, nativeOperationRuntime, workspaceRoot, resolveHostHomeServerIdentityId: async () => 'home' };
}

it.skipIf(process.platform !== 'linux')('runs handoff import inside the member child with only Machine policy on the daemon', async () => {
  const plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
  onTestFinished(() => plugins.dispose());
  await withTempDir('handoff-native-import-', async root => {
    const daemon = memberDaemon(root);
    const prepared = await prepareMemberSessionHandoffImport(daemon.context, daemon);
    const configDir = join(root, 'claude');
    // This worker runs in-process behind the native boundary fixture, so
    // isolate the plugin's native config writes in this test's temporary home.
    vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', configDir);
    await mkdir(join(root, 'target'));
    const targetPath = join(daemon.workspaceRoot, 'target');
    const transcript = '{"type":"assistant","text":"imported"}\n';
    const imported = await prepared!.import({
      bundle: { agentId: 'claude', remoteSessionId: 'native', transcriptBase64: Buffer.from(transcript).toString('base64') },
      targetPath, sessionStorageMode: 'persisted', signal: daemon.context.signal,
    });
    expect(imported).toMatchObject({ remoteSessionId: 'native', resume: { directory: targetPath, transcriptStorage: 'persisted' } });
    const source = imported.directSource;
    expect(source).toMatchObject({ kind: 'claudeConfig', configDir });
    if (source.kind !== 'claudeConfig' || typeof source.projectId !== 'string') throw new Error('Missing imported Claude project');
    await expect(readFile(join(configDir, 'projects', source.projectId, 'native.jsonl'), 'utf8')).resolves.toBe(transcript);
    expect(boundary.phases).toContain('native_spawn');
    expect(boundary.childFailure).toBeUndefined();
  });
});

it.skipIf(process.platform !== 'linux')('removes a Session allocation through its member with only Machine policy on the daemon', async () => {
  await withTempDir('member-native-removal-', async root => {
    const daemon = memberDaemon(root);
    const directory = join(daemon.workspaceRoot, 'allocation');
    await mkdir(directory);
    const filename = join(directory, 'owned');
    await writeFile(filename, 'owned bytes');
    const removal = await prepareManagedSessionDirectoryRemovalAsMember({
      nativeOperationRuntime: daemon.nativeOperationRuntime, ingress: daemon.context,
      operation: { signal: daemon.context.signal, operationProgress: { update() {} }, operationOwnerUpdate: { update() {} } }, directory,
      async prepareRemoval(reads) {
        expect(Buffer.from(await reads.readFile(filename)).toString()).toBe('owned bytes');
      },
    });
    try {
      await access(join(root, 'allocation'));
      await removal.remove();
      await expect(access(join(root, 'allocation'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(boundary.childFailure).toBeUndefined();
    } finally { await removal.dispose(); }
  });
});
