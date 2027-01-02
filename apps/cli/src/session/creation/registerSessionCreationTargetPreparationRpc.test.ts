import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
  SessionCreationTargetPreparationRequestV1Schema, SessionCreationTargetPreparationResultV1Schema,
  type ActionExecutorContext, type SessionCreationTargetPreparationRequestV1,
} from '@happier-dev/protocol';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { deriveSessionCreationTagV1, deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { prepareSessionCreationTarget } from './prepareSessionCreationTarget';
import { registerSessionCreationTargetPreparationRpc } from './registerSessionCreationTargetPreparationRpc';

describe('registerSessionCreationTargetPreparationRpc', () => {
  it('prepares the selected Machine folder for a Workflow Session and carries a target refusal through', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-workflow-target-folder-'));
    const executionTarget = { serverId: 'workflow-home', machineId: 'receiving-machine' };
    const receivingHome = join(root, 'receiving-home');
    const receivingServerDir = join(root, 'receiving-server');
    const receivingFolder = join(receivingHome, 'project');
    const rpc = new RpcHandlerManager({ scopePrefix: executionTarget.machineId, encryptionMode: 'plain', logger() {} });
    registerSessionCreationTargetPreparationRpc({
      rpcHandlerManager: rpc,
      prepare: input => prepareSessionCreationTarget({
        ...input, env: { ...process.env, HOME: receivingHome, USERPROFILE: receivingHome }, activeServerDir: receivingServerDir,
      }),
      onDirectoryPreflightRefused: () => {},
    });
    // The test replaces the socket hop only. Both receiving RPCs and the
    // target filesystem/managed-directory owners below the hop stay real.
    const remoteRpc = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async call => {
      if (call.machineId !== executionTarget.machineId) throw new Error('RPC went to the wrong Machine');
      return await rpc.invokeLocal(call.method, call.request, { signal: call.signal });
    });
    const creationKey = 'workflow:away:step';
    const sessionCreationTag = deriveWorkflowSessionCreationTag(executionTarget.serverId, 'away-run', creationKey);
    const credentials = { token: 'test-token', encryption: null, credentialProvenance: 'stored_session' as const };
    const deps = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'workflow-lead',
      mode: 'plain', ctx: null, serverId: executionTarget.serverId, serverHttpBaseUrl: 'https://home.test' });
    const prepare = (directory: SessionCreationTargetPreparationRequestV1['directory']) =>
      deps.prepareSessionSpawnTarget({ executionTarget, directory, sessionCreationTag });
    try {
      await mkdir(receivingFolder, { recursive: true });
      await writeFile(join(receivingHome, 'file'), 'not a directory');
      await expect(prepare({ kind: 'path', path: '~/project' })).resolves.toEqual({
        ok: true, preparedTarget: { ok: true, directory: receivingFolder, directoryKind: 'path',
          directoryCreationRequired: false, checkout: null },
      });
      await expect(prepare({ kind: 'path', path: '~/file' })).resolves.toMatchObject({
        ok: false, result: { type: 'error', retryable: false, launchError: { code: 'workspace_not_directory' } },
      });
      const managed = await prepare({ kind: 'managed' });
      expect(managed).toMatchObject({ ok: true, preparedTarget: { ok: true, directoryKind: 'managed',
        directoryCreationRequired: false, checkout: null } });
      if (!managed.ok || !managed.preparedTarget) throw new Error('Missing target-owned managed folder');
      expect(dirname(managed.preparedTarget.directory)).toBe(join(receivingServerDir, 'session-directories'));
      expect(basename(managed.preparedTarget.directory)).toMatch(/^[a-f0-9]{64}$/);
      await expect(access(managed.preparedTarget.directory)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(prepare({ kind: 'managed' })).resolves.toEqual(managed);

      const preflightRecordedFolder = (
        directory: SessionCreationTargetPreparationRequestV1['directory'],
        workflowSessionStartDirectory: string,
      ) => {
        const input = SessionSpawnNewInputV2Schema.parse({ creationKey, executionTarget, directory,
          organizationPlacement: { folderId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
        const context = {
          surface: 'agent', authority: 'account_automation', serverId: executionTarget.serverId,
          workflowSessionStartDirectory,
          actionCaller: { kind: 'workflowRun', runId: 'away-run',
            authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
        } satisfies ActionExecutorContext & { workflowSessionStartDirectory: string };
        return deps.sessionSpawnNewDirectoryApprovalPreflight!({ input, context });
      };
      const targetChanged = { type: 'error',
        result: { type: 'error', code: 'target_unavailable', retryable: false } };
      await expect(preflightRecordedFolder({ kind: 'managed' }, receivingFolder)).resolves.toEqual(targetChanged);
      await expect(preflightRecordedFolder({ kind: 'managed' }, managed.preparedTarget.directory)).resolves.toMatchObject({
        type: 'not_required', preparedTarget: managed.preparedTarget,
      });
      await expect(preflightRecordedFolder({ kind: 'path', path: '~/project' },
        managed.preparedTarget.directory)).resolves.toEqual(targetChanged);
      await expect(preflightRecordedFolder({ kind: 'path', path: '~/project' }, receivingFolder)).resolves.toMatchObject({
        type: 'not_required', preparedTarget: { directory: receivingFolder },
      });
      await expect(deps.prepareSessionSpawnTarget({
        executionTarget: { ...executionTarget, serverId: 'other-home' },
        directory: { kind: 'managed' },
        sessionCreationTag,
      })).resolves.toEqual({ ok: false, result: { type: 'error', code: 'target_unavailable', retryable: false } });
    } finally { remoteRpc.mockRestore(); await rm(root, { recursive: true, force: true }); }
  });
  it.each(['returned', 'thrown'] as const)('reports a %s folder custody refusal as offline only during final shutdown', async mode => {
    let shuttingDown = false;
    let stopDuringRead = false;
    const custodyFailure = Object.assign(new Error('Filesystem identity unavailable'), {
      code: 'filesystem_identity_custody_unavailable',
    });
    const admission = createFilesystemEffectAdmission({
      resolveHostIdentity: async () => {
        if (stopDuringRead) shuttingDown = true;
        throw custodyFailure;
      },
      ...(mode === 'thrown' ? { executeNativeRpc: async () => { throw new Error('Custody must be admitted first'); } } : {}),
    });
    const rpc = new RpcHandlerManager({ scopePrefix: 'target-machine', encryptionMode: 'plain', logger() {} });
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc, directoryPreflightAdmission: admission,
      isDaemonShuttingDown: () => shuttingDown });
    const preflight = () => rpc.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
      { directory: { kind: 'path', path: tmpdir() } });
    if (mode === 'thrown') await expect(preflight()).rejects.toBe(custodyFailure);
    else await expect(preflight()).resolves.toMatchObject({ errorCode: custodyFailure.code });

    stopDuringRead = true;
    await expect(preflight()).resolves.toMatchObject({ errorCode: 'machine_offline', effectAttempted: false });
  });

  it('keeps materializing preparation private while permitting a shared directory read', async () => {
    // Home admission is the substituted boundary; the registered read-only
    // preparation owner still decides which directory requests are permitted.
    const rpc = new RpcHandlerManager({ scopePrefix: 'guest', encryptionMode: 'plain', logger() {},
      authorizeRequest: async () => ({ ok: true }) });
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc });
    const controller = new AbortController();
    const machineAdmission = { actorAccountId: 'requester', custodianAccountId: 'owner', machineId: 'guest',
      installationId: 'install', role: 'use', encryptionMode: 'plain' } as const;
    const invoke = (input: unknown) => rpc.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, input,
      { signal: controller.signal, rpcContext: { machineAdmission } });
    const sessionCreationTag = deriveSessionCreationTagV1({ callerCreationNamespace: 'owner', creationKey: 'managed' });
    for (const input of [{ directory: { kind: 'managed' }, sessionCreationTag },
      { directory: { kind: 'path', path: tmpdir() }, checkoutCreationDraft: { kind: 'git_worktree', displayName: 'private', baseRef: null } }]) {
      await expect(invoke(input)).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    }
    expect(await invoke({ directory: { kind: 'path', path: tmpdir() } })).toMatchObject({ ok: true, directoryCreationRequired: false });
    expect(await rpc.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, { directory: { kind: 'managed' }, sessionCreationTag },
      { rpcContext: { machineAdmission: { ...machineAdmission, actorAccountId: 'owner', role: 'manage' } } }))
      .toMatchObject({ ok: true, directoryKind: 'managed' });
  });
  it('binds the narrow preparation contract to the target daemon and forwards cancellation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-test-clean-preparation-'));
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'target-machine', encryptionMode: 'plain', logger() {} });
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager });
    const request = SessionCreationTargetPreparationRequestV1Schema.parse({ directory: { kind: 'path', path: directory } });
    const controller = new AbortController();
    try {
      const result = await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, request,
        { signal: controller.signal });
      expect(SessionCreationTargetPreparationResultV1Schema.parse(result)).toEqual({
        ok: true, directory, directoryKind: 'path', directoryCreationRequired: false, checkout: null,
      });
      // Check the actual cancellation outcome, rather than a collaborator call.
      const reason = new Error('Caller cancelled preparation');
      controller.abort(reason);
      await expect(rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE, request,
        { signal: controller.signal })).rejects.toBe(reason);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
