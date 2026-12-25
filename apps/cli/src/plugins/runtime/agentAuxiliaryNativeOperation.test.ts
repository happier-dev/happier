import { expect, it, vi } from 'vitest';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import * as processBoundary from '@happier-dev/cli-common/process';
import { withTempDir } from '@/testkit/fs/tempDir';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { createUnixAgentIdentityLaunch } from '@/daemon/agentIsolation/unixAgentIdentityAdapter';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { executeAgentLaunchPayload } from '@/daemon/agentIsolation/agentLaunchShim';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createMachineIsolationReadinessSignal } from '@/daemon/agentIsolation/sessionPreparation';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { prepareAgentAuxiliaryNativeOperation } from './agentAuxiliaryNativeOperation';

it('returns undefined when startup unread isolation policy settles to disabled (daemon placement)', async () => {
  const requester = { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };
  let snapshot: ReturnType<Parameters<typeof prepareAgentAuxiliaryNativeOperation>[0]['machine']['read']> = {
    enabled: true,
    status: { kind: 'unavailable', code: 'metadata_unavailable' },
    workspaceRoots: [],
  };
  const readiness = createMachineIsolationReadinessSignal({
    read: () => snapshot,
    isUnread: current => current?.status.kind === 'unavailable' && current.status.code === 'metadata_unavailable',
  });
  const readMember = vi.fn();
  const qualifyNativeReadiness = vi.fn();
  const machine = {
    read: () => snapshot,
    awaitReadable: readiness.awaitReadable,
    readMember,
    qualifyNativeReadiness,
  };

  const pending = prepareAgentAuxiliaryNativeOperation({
    machine,
    requester,
    correlationId: 'aux-startup-disabled',
    signal: new AbortController().signal,
  });

  snapshot = { enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] };
  readiness.notifyChanged();

  await expect(pending).resolves.toBeUndefined();
  expect(readMember).not.toHaveBeenCalled();
  expect(qualifyNativeReadiness).not.toHaveBeenCalled();
});

it('returns undefined without error when isolation policy is already disabled (daemon placement)', async () => {
  const requester = { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };
  const readMember = vi.fn();
  const machine = {
    read: () => ({ enabled: false, status: { kind: 'disabled' as const }, workspaceRoots: [] }),
    readMember,
  };

  await expect(prepareAgentAuxiliaryNativeOperation({
    machine,
    requester,
    correlationId: 'aux-disabled',
    signal: new AbortController().signal,
  })).resolves.toBeUndefined();
  expect(readMember).not.toHaveBeenCalled();
});

it('fails closed when isolation policy remains unread (metadata_unavailable)', async () => {
  const requester = { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };
  const unread = {
    enabled: true,
    status: { kind: 'unavailable' as const, code: 'metadata_unavailable' as const },
    workspaceRoots: [],
  };
  const readiness = createMachineIsolationReadinessSignal({
    read: () => unread,
    isUnread: current => current.status.kind === 'unavailable' && current.status.code === 'metadata_unavailable',
  });
  readiness.close();

  const refusal = await prepareAgentAuxiliaryNativeOperation({
    machine: { read: () => unread, awaitReadable: readiness.awaitReadable },
    requester,
    correlationId: 'aux-unread',
    signal: new AbortController().signal,
  }).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(PluginError);
  expect(refusal).toMatchObject({ code: 'agent_isolation_unavailable', retryable: true, details: { reason: 'metadata_unavailable' } });
});

it('fails closed when isolation policy snapshot is absent (undefined)', async () => {
  const requester = { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' };

  await expect(prepareAgentAuxiliaryNativeOperation({
    machine: { read: () => undefined },
    requester,
    correlationId: 'aux-absent',
    signal: new AbortController().signal,
  })).rejects.toMatchObject({
    code: 'agent_isolation_unavailable',
  });
});

it('keeps prepareRequesterNativeOperation fail-closed when separationRequired is true and placement is daemon', async () => {
  const requester = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };

  await expect(prepareRequesterNativeOperation({
    requesterIdentity: { kind: 'isolated', requester, separationRequired: true },
    signal: new AbortController().signal,
    readMaterial: () => ({ materializationKey: 'k', selectedMaterials: [], environment: {} }),
  }, {
    machine: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    homeServerIdentityId: 'home',
    machineId: 'machine',
    installationId: 'installation',
  })).rejects.toMatchObject({
    code: 'agent_isolation_unavailable',
  });
});

it.skipIf(process.platform !== 'linux')('retains member native defaults across independently admitted finite reads and retires every operation runtime', async () => {
  await withTempDir('auxiliary-member-native-', async home => {
    const requester = { serverId: 'home', accountId: 'member', machineId: 'machine', installationId: 'installation' };
    const identity = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'home', requester }), agentUid: 2401, agentGid: 2401 };
    let reads = 0, retirements = 0;
    const native = vi.spyOn(processBoundary, 'execFileWithDeadline').mockImplementation(async (...args) => {
      expect(args[0]).toBe('sudo');
      expect(args[1]).toEqual(['-n', '-u', identity.username, '--', '/managed/happier', 'agent-launch']);
      const frame = await readAgentLaunchFrame(Readable.from([args[2]!.inputBytes!], { objectMode: false }), undefined, true);
      if (!('action' in frame) || frame.action !== 'retire_operation') throw new Error('Unexpected OS command');
      expect(frame.nativeIdentity).toMatchObject({ home: identity.home, agentUid: identity.agentUid });
      await executeAgentLaunchPayload({ ...frame, runtimeHome: frame.runtimeHome.replace(identity.home, home) }, {
        agentHome: home, input: Readable.from([]), stdout: new PassThrough(), stderr: new PassThrough() });
      retirements++;
      return { stdout: '', stderr: '' };
    });
    const machine = { managedHappierBinaryPath: '/managed/happier',
      read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1' as const,
        status: { kind: 'effective' as const, platform: 'linux' as const, agentUser: 'happier-agent' as const }, workspaceRoots: [] }),
      async readMember() { reads++; return { identity, daemonObservation: { daemonIdentity: 'nonRoot' as const,
        daemonUid: 1001, daemonUsername: 'happier', daemonPrimaryGroup: 'happier' } }; },
      async prepareMember() { throw new Error('Existing member must not be re-prepared for a native page'); },
    };
    const sources: string[] = [], runtimes: string[] = [];
    try {
      for (let index = 0; index < 2; index++) {
        const operation = await prepareAgentAuxiliaryNativeOperation({ machine, requester, correlationId: `read-${index}`, signal: new AbortController().signal });
        expect(operation).toBeDefined();
        try {
          const snapshot = operation!.agentIsolation.read()!;
          expect(snapshot.memberIdentity).toEqual(identity);
          expect(snapshot.localTransport).toEqual({ agentUid: 2401, agentGid: 2401 });
          const selected = snapshot.launch!;
          runtimes.push(selected.runtimeHome);
          const dispatch = createUnixAgentIdentityLaunch({ ...selected, environment: selected.environment ?? {}, executable: process.execPath,
            args: ['-e', 'process.stdout.write(process.env.XDG_DATA_HOME)'], cwd: identity.workspaceRoot,
            memberIdentity: identity });
          const frame = await readAgentLaunchFrame(Readable.from([dispatch.stdinPreamble], { objectMode: false }));
          const output = new PassThrough(); let source = '';
          output.on('data', chunk => { source += String(chunk); });
          // Only OS identity/path mapping is substituted; the native child,
          // material framing, launch shim and retirement use real processes/disk.
          expect(await executeAgentLaunchPayload({ ...frame, cwd: home,
            runtimeHome: frame.runtimeHome.replace(identity.home, home) }, {
              agentHome: home, input: Readable.from([]), stdout: output, stderr: new PassThrough() })).toEqual({ code: 0, signal: null });
          sources.push(source);
        } finally { await operation!.dispose(); }
        expect(retirements).toBe(index + 1);
      }
      expect(sources).toEqual([join(identity.home, '.local/share'), join(identity.home, '.local/share')]);
      expect(new Set(runtimes).size).toBe(2);
      expect(reads).toBe(2);
      expect(await readdir(join(home, 'runtime/operations'))).toEqual([]);
    } finally { native.mockRestore(); }
  });
});
