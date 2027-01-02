import { createNativeFilesystemMemberFixture as fixture, nativeFilesystemMemberBoundary, assertNativeInvocation, resetNativeFilesystemMemberBoundary } from './filesystemMemberReceiver.testkit';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod/mini';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveAgentCliManagedCommandPathForRuntime } from '@happier-dev/cli-common/agents/resolution';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import { readAgentIsolationMemberBindingForAccount } from '@/daemon/agentIsolation/memberBindings';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { configuration } from '@/configuration';
import { resolveAgentCliRuntimeSpecForLookupId } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { logger } from '@/ui/logger';

const nativeOs = nativeFilesystemMemberBoundary();

afterEach(resetNativeFilesystemMemberBoundary);

async function admittedOwnerAgentFileContext(f: Awaited<ReturnType<typeof createInstalledFilesystemMachineFixture>>): Promise<RpcHandlerContext> {
  const sessionId = 'owner-agent-files';
  expect(f.bootstrap.getBoundSessionId()).toBe(sessionId);
  const context: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'account_automation',
    requesterSessionBootstrap: f.bootstrap,
    machineAdmission: { actorAccountId: f.bootstrap.attribution.accountId, custodianAccountId: 'requester',
      machineId: f.machineId, installationId: f.installation.installationId, role: 'manage', encryptionMode: 'plain' },
    verifyMachineAdmissionCurrent: () => f.bootstrap.isCurrent(),
    localActionContext: { authority: 'account_automation', surface: 'mcp', actionRequestId: 'owner-agent-file-read',
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } };
  const selected = selectHostRequesterExecutionIdentity({ rpcContext: context,
    hostHomeServerIdentityId: f.homeServerIdentityId, hostCustodianAccountId: 'requester',
    hostExecutionTarget: { machineId: f.machineId, installationId: f.installation.installationId },
    sessionRequester: f.bootstrap.attribution, sessionRequesterHomeServerIdentityId: f.bootstrap.homeServerIdentityId,
    sessionCustodianAccountId: 'requester' });
  expect(selected).toEqual({ kind: 'isolated', requester: f.bootstrap.attribution, separationRequired: false });
  return context;
}

async function installCliProbe(f: Awaited<ReturnType<typeof fixture>>, agent: 'claude' | 'codex' = 'claude') {
  const bin = join(f.directory, 'cli-bin');
  const ownerMarker = join(f.directory, 'owner-cli-probe');
  const memberMarker = join(f.directory, 'member-cli-probe');
  const install = async (path: string) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '#!/bin/sh\n'
      + `if [ "$HOME" = ${safeBashSingleQuote(f.identity.home)} ]; then\n`
      + `  printf 'probe\\n' >> ${safeBashSingleQuote(memberMarker)}\n  echo '2.3.4'\n`
      + `else\n  printf 'probe\\n' >> ${safeBashSingleQuote(ownerMarker)}\n  echo '1.2.3'\nfi\n`, { mode: 0o700 });
  };
  await install(join(bin, agent));
  const environment = createEnvKeyScope(['PATH', 'HAPPIER_CLAUDE_PATH', 'HAPPIER_CODEX_PATH']);
  environment.patch({ PATH: `${bin}:${process.env.PATH ?? ''}`, HAPPIER_CLAUDE_PATH: undefined, HAPPIER_CODEX_PATH: undefined });
  onTestFinished(() => environment.restore());
  return { ownerMarker, memberMarker, install, request: {
    requests: [{ id: `cli.${agent}`, params: { bypassCache: true, verifyVersion: true } }],
  } };
}

async function installSharedCodexProbe(f: Awaited<ReturnType<typeof fixture>>) {
  const probe = await installCliProbe(f, 'codex');
  const environment = createEnvKeyScope(['HAPPIER_FIRST_PARTY_INSTALL_HOME', 'HAPPIER_MANAGED_TOOLS_ROOT']);
  const installEnvironment = { HAPPIER_FIRST_PARTY_INSTALL_HOME: join(f.directory, 'public-install'), HAPPIER_MANAGED_TOOLS_ROOT: undefined };
  environment.patch(installEnvironment);
  onTestFinished(() => environment.restore());
  await probe.install(resolveAgentCliManagedCommandPathForRuntime(resolveAgentCliRuntimeSpecForLookupId('codex'), {
    processEnv: installEnvironment,
  }));
  return probe;
}

const workspaceAccessDenied = {
  ok: false,
  code: 'invalid_directory',
  launchError: {
    kind: 'launch_error',
    code: 'workspace_access_denied',
    failureCause: {
      code: 'workspace_access_denied',
      failureReason: 'workspace_preparation_failed',
      phase: 'workspace',
    },
    message: expect.any(String),
  },
};

describe.skipIf(process.platform !== 'linux')('installed Machine filesystem native member receiver (simulated UIDs and RunAs)', () => {
  it('retains a shared Use requesters refused folder and worker UID in the daemon log', async () => {
    const f = await fixture({ legacy: true });
    const warnings = vi.spyOn(logger, 'warnLocalFile');
    expect(await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path: f.foreign } })).toEqual(workspaceAccessDenied);
    expect(warnings).toHaveBeenCalledWith('[sessionCreation] Directory preflight refused', expect.objectContaining({
      branch: 'directory_readiness', directoryKind: 'path', requestedDirectory: f.foreign,
      directory: f.foreign, effectiveUid: 2402, transportRequestId: 'filesystem-native-1',
    }));
    assertNativeInvocation(f, true);
  }, 120_000);
  it('keeps a fresh owners reviewed-member background folder status read-only', async () => {
    const f = await fixture({ accountId: 'requester', coldPolicy: 'reviewedMember', startupFailure: true });
    const result = await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path: '~' } }, 'requester', 'manage');
    expect(f.preparation?.mutations).toEqual([]);
    expect(result).toMatchObject({ code: 'member_not_prepared' });
    expect(f.children).toEqual([]);
    expect(await readAgentIsolationMemberBindingForAccount({ activeServerDir: configuration.activeServerDir,
      homeServerIdentityId: f.homeServerIdentityId, machineId: f.machineId, installationId: f.installation.installationId }, 'requester')).toBeNull();
  }, 120_000);
  it('rejects preparation intent for a fresh owners managed request before native setup', async () => {
    const f = await fixture({ accountId: 'requester', coldPolicy: 'reviewedMember', startupFailure: true });
    const result = await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'managed' }, prepareAgentIsolationMember: true }, 'requester', 'manage');
    expect(f.preparation?.mutations).toEqual([]);
    expect(f.children).toEqual([]);
    expect(result).not.toMatchObject({ ok: true });
  }, 120_000);
  it('prepares a fresh owners member before a deliberate Session folder preflight', async () => {
    const f = await fixture({ accountId: 'requester', coldPolicy: 'reviewedMember', startupFailure: true });
    const scope = { activeServerDir: configuration.activeServerDir, homeServerIdentityId: f.homeServerIdentityId,
      machineId: f.machineId, installationId: f.installation.installationId };
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'requester')).toBeNull();
    const prepared = await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path: '~' }, prepareAgentIsolationMember: true }, 'requester', 'manage');
    // The genuine OS child exits at the boundary; internal preparation must
    // already have committed the selected binding before that child starts.
    expect(prepared).toMatchObject({ errorCode: 'filesystem_identity_custody_unavailable' });
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'requester'))
      .toMatchObject({ username: f.identity.username, uid: 2401 });
    expect(f.preparation?.mutations).toContain('agent-account');
    expect(f.runAsUsers).toEqual([f.identity.username]);
  }, 120_000);
  it.each([false, true])('preflights the owners Agent directory as its member (denied=%s)', async denied => {
    const f = await fixture({ accountId: 'requester' });
    const result = await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path: denied ? f.foreign : '~' } }, 'requester');
    expect(result).toEqual(denied ? workspaceAccessDenied : {
      ok: true, directory: f.identity.home, directoryKind: 'path', directoryCreationRequired: false, checkout: null,
    });
    assertNativeInvocation(f);
  }, 120_000);
  it.each(['request', 'trace'] as const)('preflights a Use grantee session directory in its native member home (%s correlation)', async correlation => {
    const f = await fixture();
    expect(await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path: '~' } }, 'member-a', 'use', correlation)).toEqual({
      ok: true, directory: f.identity.home, directoryKind: 'path', directoryCreationRequired: false, checkout: null,
    });
    expect(await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE,
      { directory: { kind: 'path', path: '~' } }, 'member-a', 'use')).toMatchObject({ errorCode: 'agent_isolation_unavailable' });
    assertNativeInvocation(f);
  }, 120_000);
  it('detects managed Codex from the public install home as a Use member without borrowing daemon home', async () => {
    const f = await fixture();
    const probe = await installSharedCodexProbe(f);
    await expect(f.invoke(RPC_METHODS.CAPABILITIES_DETECT, probe.request, 'member-a', 'use'))
      .resolves.toMatchObject({ results: { 'cli.codex': { ok: true, data: { available: true, version: '2.3.4' } } } });
    expect(await readFile(probe.ownerMarker, 'utf8').catch(() => '')).toBe('');
    expect(await readFile(probe.memberMarker, 'utf8')).not.toBe('');
    assertNativeInvocation(f);
  }, 120_000);
  it('keeps the member setup owners typed refusal in native preparation', async () => {
    const f = await fixture({ coldPolicy: 'managed' });
    if (!f.preparation) throw new Error('Missing member preparation boundary');
    f.machine.registerMachineAgentIsolationRoutes(f.preparation.effects);
    // The installed Machine has no published member policy. Its real setup
    // owner refuses before any native mutation; preserve that decided result.
    const requesterIdentity = { kind: 'isolated' as const, separationRequired: true,
      requester: f.identity.requester, homeServerIdentityId: f.homeServerIdentityId };
    await expect(f.machine.prepareAgentIsolationMember({ requesterIdentity, signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: 'agent_isolation_unavailable', details: {
        reason: 'member_setup_required', phase: 'native_execution_preparation', outcome: 'not_applied', reasonCode: 'denied',
      } });
    expect(f.preparation.mutations).toEqual([]);
  }, 120_000);

  it('browses as a cold shared member without setting up a user or listing as the owner', async () => {
    const f = await fixture({ coldPolicy: 'managed' });
    f.machine.setRPCHandlers({ spawnSession: async () => { throw new Error('No Session spawn expected'); },
      stopSession: async () => true, requestShutdown() {} }, { externalActionIngressOwner: {
      receivingCustody: testAccountActionCustody, currentServerId: f.serverId, executor: createActionExecutor({}),
      resolveTarget: async () => ({ kind: 'machine', machineId: f.machineId }),
    } });
    const execute = f.machine.createFilesystemActionExecutor(f.serverId);
    const browse = (accountId: string, role: 'manage' | 'use') => execute({
      actionId: FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory,
      input: { path: f.foreign, includeFiles: true },
      context: { surface: 'rpc', authority: 'present_user', serverId: f.serverId,
        serverIdentityId: f.homeServerIdentityId, runtimeAccountId: accountId, actionRequestId: 'folder-picker',
        externalActionTarget: { kind: 'machine', machineId: f.machineId },
        machineAdmission: { actorAccountId: accountId, custodianAccountId: 'requester', machineId: f.machineId,
          installationId: f.installation.installationId, role, encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: () => f.bootstrap.isCurrent(),
      },
    });
    const scope = { activeServerDir: configuration.activeServerDir, homeServerIdentityId: f.homeServerIdentityId,
      machineId: f.machineId, installationId: f.installation.installationId };
    expect(JSON.stringify(await browse('requester', 'manage'))).toContain('private.dat');
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'member-a')).toBeNull();

    const result = await browse('member-a', 'use').catch((error: unknown) => error);
    expect({ result, mutations: f.preparation?.mutations, runAsUsers: f.runAsUsers,
      binding: await readAgentIsolationMemberBindingForAccount(scope, 'member-a') }).toMatchObject({
      result: { code: 'member_not_prepared' }, mutations: [], runAsUsers: [], binding: null,
    });
    expect(JSON.stringify(result)).not.toContain('private.dat');
  }, 120_000);

  it('refuses Home folder listings for an unprepared Use member before native setup', async () => {
    const f = await fixture({ coldPolicy: 'managed' });
    const input = { path: f.foreign, includeFiles: true };
    const scope = { activeServerDir: configuration.activeServerDir, homeServerIdentityId: f.homeServerIdentityId,
      machineId: f.machineId, installationId: f.installation.installationId };
    expect(await f.invokeFromHome(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, input, 'requester', 'manage'))
      .toMatchObject({ ok: true, entries: [expect.objectContaining({ name: 'private.dat' })] });

    for (const [method, request] of [
      [RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, input],
      [RPC_METHODS.DAEMON_FILESYSTEM_LIST_ROOTS, {}],
    ] as const) {
      const result = await f.invokeFromHome(method, request);
      expect(result).toMatchObject({ name: 'PluginError', code: 'member_not_prepared' });
      expect(JSON.stringify(result)).not.toContain('private.dat');
    }
    expect(f.preparation?.mutations).toEqual([]);
    expect(f.runAsUsers).toEqual([]);
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'member-a')).toBeNull();
  }, 120_000);

  it('lists the prepared Use member’s folder under that member’s OS user from Home', async () => {
    const f = await fixture();
    await expect(f.invokeFromHome(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, {
      path: f.identity.home, includeFiles: true,
    })).resolves.toMatchObject({
      ok: true, entries: expect.arrayContaining([expect.objectContaining({ name: 'owned.dat', type: 'file' })]),
    });
    assertNativeInvocation(f);
  }, 120_000);

  it('keeps Home folder listings on the daemon filesystem when isolation is off', async () => {
    const f = await createInstalledFilesystemMachineFixture({ agentIsolation: {
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
    } });
    await writeFile(join(f.directory, 'daemon-folder.dat'), 'allowed file');
    const spawn = vi.fn(() => undefined);
    nativeOs.spawn = spawn;
    await expect(f.invoke(RPC_METHODS.DAEMON_FILESYSTEM_LIST_DIRECTORY, { path: f.directory, includeFiles: true },
      { actorAccountId: 'member-a', role: 'use' })).resolves.toMatchObject({
      ok: true, entries: expect.arrayContaining([expect.objectContaining({ name: 'daemon-folder.dat', type: 'file' })]),
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('reads models in the member home after a deliberate Use grantee start', async () => {
    const f = await fixture({ coldPolicy: 'managed' });
    const scope = { activeServerDir: configuration.activeServerDir, homeServerIdentityId: f.homeServerIdentityId,
      machineId: f.machineId, installationId: f.installation.installationId };
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'member-a')).toBeNull();
    const modelRequest = { id: 'cli.codex', method: 'probeModels', params: {} };
    expect(await f.invoke(RPC_METHODS.CAPABILITIES_INVOKE, modelRequest, 'member-a', 'use'))
      .toMatchObject({ ok: true, result: { source: 'static', cacheable: false, availableModels: [expect.objectContaining({ id: 'default' })] } });
    expect(f.preparation?.mutations).toEqual([]);
    expect(f.runAsUsers).toEqual([]);
    expect(await f.invokeFromHome(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path: '~' }, prepareAgentIsolationMember: true }, 'member-a', 'use'))
      .toMatchObject({ ok: true, directory: f.identity.home });
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'member-a'))
      .toMatchObject({ username: f.identity.username, uid: 2401 });
    const result = await f.invoke(RPC_METHODS.CAPABILITIES_INVOKE, modelRequest, 'member-a', 'use');
    expect(result).toMatchObject({ ok: true });
    expect(f.runAsUsers).toEqual([f.identity.username, f.identity.username]);
  }, 120_000);

  it.each(['managed', 'legacy'] as const)('keeps first-use Codex detection read-only for a Use grantee (%s)', async policy => {
    const f = await fixture({ coldPolicy: policy });
    const probe = await installCliProbe(f, 'codex');
    const scope = { activeServerDir: configuration.activeServerDir, homeServerIdentityId: f.homeServerIdentityId,
      machineId: f.machineId, installationId: f.installation.installationId };
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'member-a')).toBeNull();
    const result = await f.invoke(RPC_METHODS.CAPABILITIES_DETECT, probe.request, 'member-a', 'use');
    if (policy === 'legacy') {
      expect(result).toMatchObject({ code: 'agent_isolation_unavailable' });
    } else {
      expect(result).toMatchObject({ protocolVersion: 1, results: { 'cli.codex': {
        ok: true, data: { available: false, version: null, preparation: 'member_not_prepared', install: { executionScope: 'member' } },
      } } });
    }
    expect(f.preparation.mutations).toEqual([]);
    expect(nativeOs.readinessProbes).toBe(0);
    expect(f.runAsUsers).toEqual([]);
    expect(await readAgentIsolationMemberBindingForAccount(scope, 'member-a')).toBeNull();
    expect(await readFile(probe.memberMarker, 'utf8').catch(() => '')).toBe('');
    expect(await readFile(probe.ownerMarker, 'utf8').catch(() => '')).toBe('');
  }, 120_000);

  it.each(['launcher-exit', 'cleanup-refused'] as const)('settles native Codex discovery after %s', async failure => {
    const f = await fixture(failure === 'launcher-exit' ? { startupFailure: true } : { cleanupRefused: true });
    const probe = await installCliProbe(f, 'codex');
    const kill = process.kill.bind(process);
    let refused = false;
    // Sudo's root-owned launcher is a genuine OS signal boundary. Ingress,
    // member preparation, framing and channel handling remain real.
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (failure === 'cleanup-refused' && signal && signal !== 0 && f.children.some(child => child.pid === pid)) {
        refused = true;
        throw Object.assign(new Error('Constructed run-as signal refusal'), { code: 'EPERM' });
      }
      return kill(pid, signal);
    });
    try {
      // A cleanup that can't be confirmed is reported beside the refusal, never in its place.
      await expect(f.invoke(RPC_METHODS.CAPABILITIES_DETECT, probe.request, 'member-a', 'use'))
        .resolves.toMatchObject({ errorCode: 'filesystem_identity_custody_unavailable' });
      expect(refused).toBe(failure === 'cleanup-refused');
      expect(f.runAsUsers).toEqual([f.identity.username]);
      expect(await readFile(probe.ownerMarker, 'utf8').catch(() => '')).toBe('');
    } finally {
      for (const child of f.children) if (child.exitCode === null && child.signalCode === null) {
        const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
        child.kill('SIGKILL'); await closed;
      }
    }
  });

  it('settles successful member Codex discovery through EOF without signalling the run-as launcher', async () => {
    // Procfs reports the native run-as principal, not the daemon's. Keep the
    // real census/refusal owner rather than replacing its decision or signals.
    const f = await fixture({ foreignLauncher: true });
    const probe = await installSharedCodexProbe(f);
    await expect(f.invoke(RPC_METHODS.CAPABILITIES_DETECT, probe.request, 'member-a', 'use'))
      .resolves.toMatchObject({ protocolVersion: 1, results: { 'cli.codex': {
        ok: true, data: { available: true, version: '2.3.4' },
      } } });
    expect(await readFile(probe.memberMarker, 'utf8')).not.toBe('');
    expect(await readFile(probe.ownerMarker, 'utf8').catch(() => '')).toBe('');
    assertNativeInvocation(f);
    expect(f.children.map(child => ({ code: child.exitCode, signal: child.signalCode })))
      .toEqual([{ code: 0, signal: null }]);
  }, 120_000);

  it('keeps a cold member read-only when listing Codex modes', async () => {
    const f = await fixture({ coldPolicy: 'managed' });
    nativeOs.readinessFailure = true;
    expect(await f.invoke(RPC_METHODS.CAPABILITIES_INVOKE,
      { id: 'cli.codex', method: 'probeModes', params: {} }, 'member-a', 'use'))
      .toEqual({ ok: true, result: { agentId: 'codex', source: 'static', availableModes: [] } });
    expect(f.preparation.mutations).toEqual([]);
    expect(nativeOs.readinessProbes).toBe(0);
    expect(f.runAsUsers).toEqual([]);
  }, 120_000);

  it.each(['owner', 'member'] as const)('detects the admitted %s CLI in its Agent home without probing the daemon PATH', async placement => {
    const accountId = placement === 'owner' ? 'requester' : 'member-a';
    const f = await fixture({ accountId });
    const probe = await installCliProbe(f);
    await probe.install(join(f.member, '.local', 'bin', 'claude'));
    // The production cli.claude definition owns private_read + process. This
    // drives its real snapshot/version probe, not a test capability or service.
    const result = await f.invoke(RPC_METHODS.CAPABILITIES_DETECT, probe.request, accountId,
      placement === 'owner' ? 'manage' : 'use');
    const detection = z.object({ results: z.object({ 'cli.claude': z.object({
      error: z.optional(z.object({ code: z.optional(z.string()), message: z.string() })),
    }) }) }).parse(result).results['cli.claude'];
    expect(detection.error).toBeUndefined();
    expect(result).toMatchObject({ protocolVersion: 1, results: { 'cli.claude': {
      ok: true, data: { available: true, version: '2.3.4' },
    } } });
    expect(await readFile(probe.memberMarker, 'utf8')).not.toBe('');
    expect(await readFile(probe.ownerMarker, 'utf8').catch(() => '')).toBe('');
    assertNativeInvocation(f);
  }, 120_000);

  it.each(['unknown', 'foreign'] as const)('refuses %s Machine custody before a capability probe payload', async custody => {
    const f = await fixture();
    const probe = await installCliProbe(f);
    await expect(f.receive({ method: `machine:${RPC_METHODS.CAPABILITIES_DETECT}`, params: probe.request,
      requestId: `capability-${custody}`, callerAuthority: 'present_user',
      ...(custody === 'foreign' ? { machineAdmission: { actorAccountId: 'member-a', custodianAccountId: 'neighbor',
        machineId: f.machineId, installationId: f.installation.installationId, role: 'manage' as const,
        encryptionMode: 'plain' as const } } : {}),
    })).resolves.toMatchObject({ errorCode: custody === 'foreign'
      ? 'RPC_FORBIDDEN' : 'filesystem_identity_custody_unavailable' });
    expect(f.runAsUsers).toHaveLength(0);
    expect(await readFile(probe.ownerMarker, 'utf8').catch(() => '')).toBe('');
    expect(await readFile(probe.memberMarker, 'utf8').catch(() => '')).toBe('');
  }, 120_000);

  it('keeps admitted owner and Use requests on the daemon file path when isolation is off', async () => {
    const f = await createInstalledFilesystemMachineFixture({ boundSessionId: 'owner-agent-files', agentIsolation: {
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
    } });
    const context = await admittedOwnerAgentFileContext(f);
    const path = join(f.directory, 'owner-agent.dat');
    const bytes = Buffer.from([0, 255, 128, 7]);
    await writeFile(path, bytes);
    let nativeSpawns = 0;
    nativeOs.spawn = () => { nativeSpawns++; throw new Error('Disabled isolation cannot launch a native filesystem process'); };
    const before = f.admissionChecks();
    // This is the installed MCP/control-plane delegation route. Its real
    // Session bootstrap remains host-private through the receiving authorizer.
    await expect(f.rpcHandlerManager.invokeLocal(RPC_METHODS.READ_FILE, { path }, {
      signal: context.signal, rpcContext: context, localActionContext: context.localActionContext,
    })).resolves.toMatchObject({ success: true, content: bytes.toString('base64') });
    expect(f.admissionChecks() - before).toBe(1);
    expect(nativeSpawns).toBe(0);
    await expect(f.invoke(RPC_METHODS.READ_FILE, { path }, { actorAccountId: 'member-a', callerAuthority: 'present_user', role: 'use' }))
      .resolves.toMatchObject({ success: true, content: bytes.toString('base64') });
    expect(nativeSpawns).toBe(0);
    expect(await readFile(path)).toEqual(bytes);
  });

  describe.each(['legacy', 'linuxUsersV1'] as const)('admitted owner Agent %s file placement', mode => {
    it.each(['own binary bytes', 'foreign refusal'] as const)('preserves %s without borrowing daemon-private rights', async contract => {
      const f = await fixture({ accountId: 'requester', legacy: mode === 'legacy' });
      const context = await admittedOwnerAgentFileContext(f);
      const before = f.admissionChecks();
      const path = contract === 'own binary bytes' ? join(f.member, 'owned.dat') : join(f.foreign, 'private.dat');
      const result = await f.rpcHandlerManager.invokeLocal(RPC_METHODS.READ_FILE, { path }, {
        signal: context.signal, rpcContext: context, localActionContext: { ...context.localActionContext,
          actionRequestId: `owner-agent-${mode}-${contract}` },
      });
      expect(f.admissionChecks() - before).toBe(1);
      expect(result).toMatchObject(contract === 'own binary bytes' ? { success: true,
        content: Buffer.from([0, 255, 1, 254]).toString('base64') } : { success: false, error: 'constructed native EACCES' });
      assertNativeInvocation(f, mode === 'legacy');
    }, 120_000);
  });

  it('keeps owner reads useful and sends registered member binary reads through the exact native frame', async () => {
    const f = await fixture();
    await expect(f.invoke(RPC_METHODS.READ_FILE, { path: join(f.member, 'owned.dat') }, 'requester'))
      .resolves.toMatchObject({ success: true, content: Buffer.from([0, 255, 1, 254]).toString('base64') });
    expect(f.frames).toHaveLength(0);
    await expect(f.invoke(RPC_METHODS.READ_FILE, { path: join(f.member, 'owned.dat') }))
      .resolves.toMatchObject({ success: true, content: Buffer.from([0, 255, 1, 254]).toString('base64') });
    assertNativeInvocation(f);
  }, 120_000);

  it('lists member-owned files before the daemon has published shared-user readiness', async () => {
    const f = await fixture({ coldPolicy: 'managed' });
    await expect(f.invoke(RPC_METHODS.LIST_DIRECTORY, { path: f.member }))
      .resolves.toMatchObject({ success: true,
        entries: expect.arrayContaining([expect.objectContaining({ name: 'owned.dat', type: 'file' })]) });
    assertNativeInvocation(f);
  }, 120_000);

  it.each([false, true])('denies foreign private bytes through the registered native receiver (legacy=%s)', async legacy => {
    const f = await fixture({ legacy });
    await expect(f.invoke(RPC_METHODS.READ_FILE, { path: join(f.foreign, 'private.dat') }))
      .resolves.toMatchObject({ success: false, error: 'constructed native EACCES' });
    assertNativeInvocation(f, legacy);
  }, 120_000);

  it('retains one native process across registered upload phases with one admission per RPC and local copied-ID refusal', async () => {
    const f = await fixture();
    const bytes = Buffer.from([0, 255, 128, 1]);
    const result = await f.invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT,
      { path: join(f.member, 'uploaded.dat'), sizeBytes: bytes.length, overwrite: false });
    expect(result).toMatchObject({ success: true });
    const opened = z.object({ success: z.literal(true), uploadId: z.string() }).parse(result);
    expect(f.frames).toHaveLength(1);
    const chunk = { uploadId: opened.uploadId, index: 0, contentBase64: bytes.toString('base64') };
    await expect(f.invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, chunk, 'member-b'))
      .resolves.toMatchObject({ success: false, errorCode: 'FILESYSTEM_TRANSFER_SCOPE_MISMATCH' });
    await expect(f.invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK, chunk)).resolves.toMatchObject({ success: true });
    expect(f.frames).toHaveLength(1);
    expect(f.children[0]?.exitCode).toBeNull();
    await expect(f.invoke(RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE, { uploadId: opened.uploadId })).resolves.toMatchObject({ success: true });
    expect(await readFile(join(f.member, 'uploaded.dat'))).toEqual(bytes);
    expect(f.frames).toHaveLength(1);
    expect(f.children.every(child => child.exitCode !== null || child.signalCode !== null)).toBe(true);
  }, 120_000);
});
