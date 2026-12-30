import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, open, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { SESSION_WORKSPACE_RETURN_APPLY_ACTION_ID_V1, SESSION_WORKSPACE_RETURN_CAPTURE_ACTION_ID_V1,
  SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionWorkspaceReturnActionIdsV1';
import { SessionWorkspaceReturnCaptureResultV1Schema, SessionWorkspaceReturnPreviewV1Schema } from '@happier-dev/protocol/actions/specs/session/projectFilesReturn';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { RpcHandlerMap } from '@/api/rpc/types';
import { configuration } from '@/configuration';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { registerSessionWorkspaceReturnRpcHandlers } from '@/rpc/handlers/sessionWorkspaceReturn';
import { registerSessionTargetWorkspace, resolveSessionTargetWorkspace, resolveSessionTargetWorkspaceTransfer } from '@/daemon/sessions/sessionTargetWorkspaces';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createHolderWorkspaceSource } from '@/workspaces/source/holderWorkspaceSource';
import { CONFINED_WORKER_MAX_BODY_BYTES } from '@/workspaces/source/confinedWorkerClient';
import { openSessionHolderWorkspaceChannel } from '@/subprocess/supervision/sessionHolder';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { scanWorkspaceManifest } from '@/scm/workspace/workspaceExportPackaging/scanWorkspaceManifest';
import { readStoredScmComparison, resolveStoredScmComparisonPath as unscopedResolveStoredScmComparisonPath, resolveStoredScmComparisonEndpointsPath } from '@/scm/comparisons/comparisonStorage';
import { deleteCapturedScmComparison as unscopedDeleteCapturedScmComparison, prepareCapturedScmComparisonInvestigation as unscopedPrepareCapturedScmComparisonInvestigation, readCapturedScmComparison as unscopedReadCapturedScmComparison } from '@/scm/comparisons/captureScmComparison';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { spawnSessionHolderChild, type SessionHolderChild } from '@/subprocess/supervision/sessionHolder';
import { applyManagedWorkspaceReturn as unscopedApplyManagedWorkspaceReturn, captureManagedWorkspaceReturnStage,
  prepareManagedWorkspaceReturn as unscopedPrepareManagedWorkspaceReturn, prepareManagedWorkspaceReturnFromStage as unscopedPrepareManagedWorkspaceReturnFromStage,
  projectManagedWorkspaceReturnFailure } from './managedWorkspaceReturn';
import { prepareEnrolledWorkspaceReturn, prepareEnrolledWorkspaceReturnChildren } from './enrolledWorkspaceReturn';
import { observeWorkspaceSyncEntryAtRoot } from './workspaceSyncFileRead';
import { materializeLocalWorkspaceSyncSeed } from './workspaceSyncSeedTransfer';

import { runWithScmAccountScope } from '@/scm/accountScope';

function withAccount<Args extends readonly unknown[], Result>(effect: (...args: Args) => Result) {
  return (...args: Args): Result => runWithScmAccountScope('workspace-return-test-account', () => effect(...args));
}
const prepareManagedWorkspaceReturn = withAccount(unscopedPrepareManagedWorkspaceReturn);
const prepareManagedWorkspaceReturnFromStage = withAccount(unscopedPrepareManagedWorkspaceReturnFromStage);
const applyManagedWorkspaceReturn = withAccount(unscopedApplyManagedWorkspaceReturn);
const resolveStoredScmComparisonPath = withAccount(unscopedResolveStoredScmComparisonPath);
const readCapturedScmComparison = withAccount(unscopedReadCapturedScmComparison);
const prepareCapturedScmComparisonInvestigation = withAccount(unscopedPrepareCapturedScmComparisonInvestigation);
const deleteCapturedScmComparison = withAccount(unscopedDeleteCapturedScmComparison);

const holderPath = resolveSessionHolderExecutablePath();
const helperPath = process.env.HAPPIER_TEST_WORKSPACE_HELPER ?? resolveProcessCustodySupportExecutable('linux');

it('reviews only the child effects when a deleted sandbox directory must keep a host edit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hreturn-reviewed-directory-'));
  try {
    const hostRoot = join(directory, 'host');
    const stageRoot = join(directory, 'staged');
    const sessionId = 'returned-directory-with-host-edit';
    const registration = createGitScmBackendRuntimeRegistration();
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({ definition: { id: 'git', kind: 'git' },
      qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration })]);
    await mkdir(join(hostRoot, 'tree'), { recursive: true });
    await mkdir(stageRoot);
    await writeFile(join(hostRoot, 'tree', 'edited.txt'), 'copied file');
    await writeFile(join(hostRoot, 'tree', 'safe.txt'), 'also copied');
    const baseline = await scanWorkspaceManifest({ workspaceRoot: hostRoot, safeFilterPolicy: { excludeAdministrativePaths: false } });
    await writeFile(join(hostRoot, 'tree', 'edited.txt'), 'person edit');

    const preview = await prepareManagedWorkspaceReturnFromStage({
      sessionId, activeServerDir: directory, hostRoot, stageRoot, registry, baseline,
    });
    const [group] = preview.paths;
    expect(group?.path).toBe('tree');
    expect(group?.conflicts).toEqual([{ path: 'tree/edited.txt', code: 'both_changed' }]);
    expect(group?.files.map(file => file.path)).toEqual(['tree/edited.txt', 'tree/safe.txt']);
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['tree'] }))
      .resolves.toEqual({ appliedPaths: ['tree/safe.txt'], conflicts: group?.conflicts });
    await expect(readFile(join(hostRoot, 'tree', 'safe.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(hostRoot, 'tree', 'edited.txt'), 'utf8')).resolves.toBe('person edit');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === 'win32')('does not turn older peer exclusions into reviewed deletions', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hreturn-legacy-exclusions-'));
  try {
    const hostRoot = join(directory, 'host');
    const stageRoot = join(directory, 'staged');
    const sessionId = 'returned-directory-excluded-by-older-peer';
    await mkdir(join(hostRoot, ' leading'), { recursive: true });
    await mkdir(stageRoot);
    await writeFile(join(hostRoot, ' leading', 'nested'), 'preserve omitted contents');
    await writeFile(join(hostRoot, 'notes '), 'preserve omitted file');
    await writeFile(join(hostRoot, 'notes'), 'original');
    await writeFile(join(stageRoot, 'notes'), 'changed');
    const baseline = await scanWorkspaceManifest({ workspaceRoot: hostRoot,
      safeFilterPolicy: { excludeAdministrativePaths: false } });

    // An older fallback sender reports the excluded folder itself without walking it.
    const preview = await prepareManagedWorkspaceReturnFromStage({
      sessionId, activeServerDir: directory, hostRoot, stageRoot, registry: createScmBackendRegistry([]),
      baseline, excludedPaths: [' leading', 'notes '],
    });
    expect(preview.paths.flatMap(group => group.files.map(file => file.path))).toEqual(['notes']);
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['notes'] }))
      .resolves.toEqual({ appliedPaths: ['notes'], conflicts: [] });
    await expect(readFile(join(hostRoot, ' leading', 'nested'), 'utf8')).resolves.toBe('preserve omitted contents');
    await expect(readFile(join(hostRoot, 'notes '), 'utf8')).resolves.toBe('preserve omitted file');
    await expect(readFile(join(hostRoot, 'notes'), 'utf8')).resolves.toBe('changed');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

describe.skipIf(process.platform !== 'linux' || !holderPath || !helperPath)('managed workspace reviewed return', () => {
  let directory: string;
  let hostRoot: string;
  let targetRoot: string;
  let agent: SessionHolderChild;
  let lifetime: AbortController;
  let recordBaseline: () => Promise<void>;
  const sessionId = `return-${Date.now()}`;
  const registration = createGitScmBackendRuntimeRegistration();
  const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({ definition: { id: 'git', kind: 'git' },
    qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration })]);

  beforeEach(async () => {
    lifetime = new AbortController();
    directory = await mkdtemp(join(tmpdir(), 'hreturn-'));
    hostRoot = join(directory, 'host');
    targetRoot = join(directory, 'target');
    await mkdir(hostRoot);
    await mkdir(targetRoot);
    const target = {
      id: sessionId, lifetime: lifetime.signal, holderPath: holderPath!, helperPath: helperPath!, socketDirectory: directory,
      exec: (command: string) => new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = ''; let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk.toString(); });
        child.stderr.on('data', chunk => { stderr += chunk.toString(); });
        child.once('error', reject);
        child.once('close', status => resolve({ status: status ?? 1, stdout, stderr }));
      }),
      openChannel: (argv: readonly string[]) => {
        const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
        const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
        child.once('close', () => channel.destroy());
        return channel;
      },
    };
    const primarySocketPath = join(directory, 'h.sock');
    agent = spawnSessionHolderChild({ executablePath: holderPath!, socketPath: primarySocketPath,
      command: 'sleep', args: ['600'], cwd: targetRoot, target });
    await new Promise<void>((resolve, reject) => { agent.once('spawn', resolve); agent.once('error', reject); });
    registerSessionTargetWorkspace({ sessionId, lifetime: lifetime.signal, primarySocketPath, target,
      workspace: { hostRoot, targetRoot } });
    recordBaseline = async () => registerSessionTargetWorkspace({ sessionId, lifetime: lifetime.signal, primarySocketPath, target,
      workspace: { hostRoot, targetRoot }, baseline: await scanWorkspaceManifest({ workspaceRoot: hostRoot,
        safeFilterPolicy: { excludeAdministrativePaths: false } }) });
  });

  afterEach(async () => {
    lifetime.abort();
    await agent?.terminateGroup({ graceMs: 100 });
    await rm(directory, { recursive: true, force: true });
  });

  it.each(['managed RPC', 'enrolled managed', 'enrolled copy'] as const)('preserves unreadable files during Return through %s', async entryPoint => {
    const omitted = 'tree/blocked/old.txt';
    const deleted = 'tree/deleted.txt';
    const blocked = join(targetRoot, 'tree', 'blocked');
    await mkdir(join(hostRoot, 'tree', 'blocked'), { recursive: true });
    await mkdir(blocked, { recursive: true });
    await writeFile(join(hostRoot, omitted), 'keep these bytes');
    await writeFile(join(targetRoot, omitted), 'keep these bytes');
    await writeFile(join(hostRoot, deleted), 'really deleted');
    await writeFile(join(hostRoot, 'readable.txt'), 'readable');
    await writeFile(join(targetRoot, 'readable.txt'), 'readable');
    await recordBaseline();
    const baseline = await scanWorkspaceManifest({ workspaceRoot: hostRoot, safeFilterPolicy: { excludeAdministrativePaths: false } });

    const sourceWorkspace = { serverId: 'home', machineId: 'original', workspaceId: 'host', rootPath: hostRoot };
    const copiedWorkspace = { serverId: 'home', machineId: 'sandbox', workspaceId: 'copy', rootPath: targetRoot };
    const targetWorkspace = entryPoint === 'enrolled copy' ? copiedWorkspace
      : { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'copy', rootPath: targetRoot, managedId: 'guest',
        controller: { machineId: 'sandbox', installationId: 'installation' } };
    const handlers: RpcHandlerMap = new Map();
    const captureRoot = join(directory, 'capture');
    registerSessionWorkspaceReturnRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      captureSessionWorkspaceReturn: async request => {
        const captured = await captureManagedWorkspaceReturnStage({
          sessionId: request.sessionId, activeServerDir: directory, stageRoot: captureRoot, registry,
        });
        return { workspace: { ...copiedWorkspace, workspaceId: 'capture', rootPath: captured.stageRoot },
          ...(captured.baseline ? { baseline: captured.baseline } : {}),
          ...(captured.excludedPaths ? { excludedPaths: captured.excludedPaths } : {}) };
      },
    });
    const invokeRpc = withAccount(async (method: string, input: unknown): Promise<unknown> => handlers.get(method)!(input));
    const serverDir = configuration.activeServerDir;
    const runtime = entryPoint === 'managed RPC' ? await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController, runtimeOptions: { pluginIds: [] },
    }) : undefined;
    await chmod(blocked, 0o000);
    try {
      await expect(readdir(blocked)).rejects.toMatchObject({ code: 'EACCES' });
      Reflect.set(configuration, 'activeServerDir', directory);
      const request = { sessionId, machineId: sourceWorkspace.machineId };
      const captureRequest = { sessionId, machineId: copiedWorkspace.machineId };
      if (entryPoint !== 'enrolled copy') {
        const source = resolveSessionTargetWorkspaceTransfer(sessionId)!.source;
        await expect(source.readdir(join(targetRoot, 'tree'))).resolves.toMatchObject([{ name: 'blocked' }]);
        await expect(source.readdir(blocked)).rejects.toMatchObject({ code: 'workspace_root_unsafe' });
      }
      let rawPreview: unknown;
      if (entryPoint === 'managed RPC') {
        rawPreview = await invokeRpc(SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1, request);
      } else {
        const prepared = await prepareEnrolledWorkspaceReturnChildren({ ...request, activeServerDir: directory, actionRequestId: 'return-request',
          readRequesterWorkspaceScope: async () => ({ kind: 'available', homeDir: directory, workspaceRoot: null }),
          metadata: { sessionCreationCorrespondenceV1: { v: 1,
            sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'created' }), recipe: {
              execution: { machineId: 'sandbox', directory: { kind: 'path', path: targetRoot } },
              organization: { folderId: null, tagIds: [] }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
              modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null, configuration: null,
              connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
              agentSessionStartupInstructionsMarkerV1: null, checkout: null, projectFilesOrigin: { sourceWorkspace, targetWorkspace, baseline },
            } } } });
        if (!prepared) throw new Error('Expected enrolled Return to prepare its child requests');
        rawPreview = await withAccount(prepareEnrolledWorkspaceReturn)({ sessionId, activeServerDir: directory, prepared, registry,
          // Keep the child transport local while running the capture, copy, review and apply owners.
          invokeReviewedChild: async child => {
            if (child.action === SESSION_WORKSPACE_RETURN_CAPTURE_ACTION_ID_V1) {
              expect(child.input).toEqual(captureRequest);
              const captured = await invokeRpc(SESSION_WORKSPACE_RETURN_CAPTURE_ACTION_ID_V1, captureRequest);
              const parsed = SessionWorkspaceReturnCaptureResultV1Schema.safeParse(captured);
              if (parsed.success) return { ok: true, result: parsed.data };
              expect(captured).toMatchObject({ ok: false, errorCode: 'workspace_root_unsafe' });
              return { ok: false, errorCode: 'workspace_root_unsafe', error: 'workspace_root_unsafe' };
            }
            const open = OpenProjectInputV1Schema.parse(child.input);
            if (open.materialization.kind === 'attach') return { ok: true, result: {
              kind: 'opened', directory: hostRoot, workspace: sourceWorkspace, setup: 'notRequired',
            } };
            if (open.materialization.kind !== 'sync' || open.materialization.workspaceAction.kind !== 'copy_once'
              || open.source.kind !== 'workspace' || !open.source.checkout) throw new Error('Expected a reviewed workspace copy');
            const copied = await materializeLocalWorkspaceSyncSeed({
              operationId: 'test-return', activeServerDir: directory, sourcePath: open.source.checkout.rootPath,
              targetPath: prepared.targetPath, registry, workspaceTransfer: {
                includeIgnoredMode: 'exclude', ignoredIncludeGlobs: [],
                contentOnly: open.materialization.workspaceAction.contentPolicy.contentOnly,
                exclusionCandidates: open.materialization.workspaceAction.exclusionCandidates,
              },
            });
            await copied.commit();
            if (entryPoint === 'enrolled copy') expect.soft(copied.excludedPaths ?? []).toContain(omitted);
            return { ok: true, result: { kind: 'opened', directory: prepared.targetPath,
              workspace: { ...sourceWorkspace, workspaceId: 'stage', rootPath: prepared.targetPath }, setup: 'notRequired',
              ...(copied.excludedPaths ? { copyOnceExcludedPaths: copied.excludedPaths } : {}) } };
          },
        });
      }
      if (entryPoint !== 'enrolled copy') {
        expect(rawPreview).toMatchObject({ ok: false, errorCode: 'workspace_root_unsafe' });
        await expect(readFile(join(hostRoot, omitted), 'utf8')).resolves.toBe('keep these bytes');
        await expect(readFile(join(hostRoot, deleted), 'utf8')).resolves.toBe('really deleted');
        return;
      }
      const parsed = SessionWorkspaceReturnPreviewV1Schema.safeParse(rawPreview);
      if (!parsed.success) throw new Error(`Review failed: ${JSON.stringify(rawPreview)}`);
      const preview = parsed.data;
      expect.soft(preview.paths.flatMap(group => group.files.map(file => file.path))).toEqual([deleted]);
      await expect.soft(invokeRpc(SESSION_WORKSPACE_RETURN_APPLY_ACTION_ID_V1, { ...request, returnId: preview.returnId, paths: ['tree'] }))
        .resolves.toMatchObject({ appliedPaths: expect.arrayContaining([deleted]), conflicts: [] });
      await expect(readFile(join(hostRoot, deleted))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(join(hostRoot, omitted), 'utf8')).resolves.toBe('keep these bytes');
    } finally {
      Reflect.set(configuration, 'activeServerDir', serverDir);
      await chmod(blocked, 0o700);
      await runtime?.dispose();
    }
  });

  it('returns a complete file larger than the confined worker frame', async () => {
    const file = 'large.bin';
    const targetPath = join(targetRoot, file);
    const fixture = await open(targetPath, 'w');
    try {
      await fixture.write(Buffer.from([0x81, 0x82]), 0, 2, 0);
      await fixture.write(Buffer.from([0xfe]), 0, 1, CONFINED_WORKER_MAX_BODY_BYTES + 1);
    } finally { await fixture.close(); }
    await recordBaseline();

    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.paths.flatMap(group => group.files)).toEqual([
      expect.objectContaining({ path: file, changeKind: 'added', binary: true }),
    ]);
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: [file] }))
      .resolves.toEqual({ appliedPaths: [file], conflicts: [] });
    const target = await observeWorkspaceSyncEntryAtRoot({ rootPath: targetRoot, relativePath: file });
    expect(target).toMatchObject({ kind: 'file', size: CONFINED_WORKER_MAX_BODY_BYTES + 2 });
    await expect(observeWorkspaceSyncEntryAtRoot({ rootPath: hostRoot, relativePath: file })).resolves.toEqual(target);
  });

  it('reviews complete text, binary, additions, deletions and symlinks, then applies only accepted subtrees without stopping the Session', async () => {
    runScmExecutable(hostRoot, 'git', ['init', '-q']);
    await writeFile(join(hostRoot, '.git', 'sentinel'), 'host metadata');
    await mkdir(join(hostRoot, 'tree'));
    await mkdir(join(targetRoot, 'tree'));
    await writeFile(join(hostRoot, 'tree', 'old.txt'), 'deleted\n');
    await writeFile(join(hostRoot, 'tree', 'changed.txt'), 'before\n');
    await writeFile(join(targetRoot, 'tree', 'changed.txt'), 'after\n');
    await writeFile(join(targetRoot, 'tree', 'added.txt'), 'new\n');
    await writeFile(join(targetRoot, 'tree', 'image.bin'), Buffer.from([0, 255, 7]));
    await symlink('added.txt', join(targetRoot, 'tree', 'link'));
    await writeFile(join(hostRoot, 'leave.txt'), 'host only');
    await writeFile(join(targetRoot, 'leave.txt'), 'target only');
    await writeFile(join(hostRoot, 'remove.txt'), 'removed in target');
    await recordBaseline();

    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    const retained = await readStoredScmComparison(resolveStoredScmComparisonPath({ activeServerDir: directory,
      sessionId, comparisonId: preview.returnId }));
    expect(retained.comparison.inventory.files.some(file => file.path === 'tree/image.bin')).toBe(true);
    expect(retained.comparison.repository.rootPath).toBe(hostRoot);
    expect(preview.paths.map(entry => entry.path)).toEqual(['leave.txt', 'remove.txt', 'tree']);
    const files = preview.paths.find(entry => entry.path === 'tree')!.files;
    expect(files.map(file => [file.path, file.changeKind])).toEqual([
      ['tree/added.txt', 'added'], ['tree/changed.txt', 'modified'], ['tree/image.bin', 'added'],
      ['tree/link', 'added'], ['tree/old.txt', 'deleted'],
    ]);
    expect(files.find(file => file.path.endsWith('changed.txt'))?.evidence).toMatchObject({ state: 'available',
      unifiedDiff: expect.stringContaining('-before\n+after\n') });
    expect(files.find(file => file.path.endsWith('image.bin'))).toMatchObject({ binary: true });
    expect(files.find(file => file.path.endsWith('link'))?.evidence).toMatchObject({ state: 'available', unifiedDiff: expect.stringContaining('+added.txt') });
    expect(await readFile(join(hostRoot, 'tree', 'changed.txt'), 'utf8')).toBe('before\n');
    // Later target edits must not replace the captured bytes the person reviewed.
    await writeFile(join(targetRoot, 'tree', 'changed.txt'), 'later target edit\n');
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['remove.txt', 'tree'] }))
      .resolves.toMatchObject({ appliedPaths: ['remove.txt', 'tree/added.txt', 'tree/changed.txt', 'tree/image.bin', 'tree/link', 'tree/old.txt'], conflicts: [] });
    await expect(readFile(join(hostRoot, 'remove.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(hostRoot, 'tree', 'changed.txt'), 'utf8')).toBe('after\n');
    expect(await readFile(join(hostRoot, 'tree', 'image.bin'))).toEqual(Buffer.from([0, 255, 7]));
    expect(await readlink(join(hostRoot, 'tree', 'link'))).toBe('added.txt');
    await expect(readFile(join(hostRoot, 'tree', 'old.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(hostRoot, 'leave.txt'), 'utf8')).toBe('host only');
    expect(await readFile(join(hostRoot, '.git', 'sentinel'), 'utf8')).toBe('host metadata');
    await expect(agent.request({ op: 'status' })).resolves.toMatchObject({ ok: true, exit: null });
    // The same target holder remains available for another finite operation.
    await expect(prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry })).resolves.toMatchObject({ sessionId });
  });

  it('rejects changed host preimages and an unreviewed path', async () => {
    await mkdir(join(hostRoot, 'changing'));
    await mkdir(join(targetRoot, 'changing'));
    await writeFile(join(hostRoot, 'changing', 'file.txt'), 'before');
    await writeFile(join(targetRoot, 'changing', 'file.txt'), 'after');
    await recordBaseline();
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['.git'] }))
      .rejects.toMatchObject({ code: 'invalid_request' });
    await writeFile(join(hostRoot, 'changing', 'file.txt'), 'new host edit');
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['changing'] }))
      .rejects.toMatchObject({ code: 'conflict_changed' });
    expect(await readFile(join(hostRoot, 'changing', 'file.txt'), 'utf8')).toBe('new host edit');
  });

  it('preserves nested Git metadata while returning an independent file in the same directory', async () => {
    await mkdir(join(hostRoot, 'nested', '.git'), { recursive: true });
    await writeFile(join(hostRoot, 'nested', '.git', 'keep'), 'metadata');
    await mkdir(join(targetRoot, 'nested'));
    await writeFile(join(targetRoot, 'nested', 'new.txt'), 'new');
    await recordBaseline();
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    await applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['nested'] });
    expect(await readFile(join(hostRoot, 'nested', 'new.txt'), 'utf8')).toBe('new');
    expect(await readFile(join(hostRoot, 'nested', '.git', 'keep'), 'utf8')).toBe('metadata');
  });

  it('keeps a both-changed host file and retains the complete sandbox version for review', async () => {
    await mkdir(join(hostRoot, 'tree'));
    await mkdir(join(targetRoot, 'tree'));
    await writeFile(join(hostRoot, 'tree', 'both.txt'), 'initial\n');
    await writeFile(join(hostRoot, 'tree', 'agent.txt'), 'initial agent\n');
    await recordBaseline();
    await writeFile(join(hostRoot, 'tree', 'both.txt'), 'person edit\n');
    await writeFile(join(targetRoot, 'tree', 'both.txt'), 'sandbox edit\n');
    await writeFile(join(targetRoot, 'tree', 'agent.txt'), 'agent edit\n');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.paths[0]?.conflicts).toEqual([{ path: 'tree/both.txt', code: 'both_changed' }]);
    expect(preview.paths[0]?.files.find(file => file.path.endsWith('both.txt'))?.evidence).toMatchObject({ state: 'available',
      unifiedDiff: expect.stringContaining('+sandbox edit\n') });
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['tree'] }))
      .resolves.toMatchObject({ appliedPaths: ['tree/agent.txt'], conflicts: [{ path: 'tree/both.txt', code: 'both_changed' }] });
    expect(await readFile(join(hostRoot, 'tree', 'both.txt'), 'utf8')).toBe('person edit\n');
    expect(await readFile(join(hostRoot, 'tree', 'agent.txt'), 'utf8')).toBe('agent edit\n');
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['tree/both.txt'],
      replaceConflictPaths: ['tree/both.txt'] })).resolves.toMatchObject({ appliedPaths: ['tree/both.txt'], conflicts: [] });
    expect(await readFile(join(hostRoot, 'tree', 'both.txt'), 'utf8')).toBe('sandbox edit\n');
  });

  it('never returns sandbox hooks or configuration to the host', async () => {
    runScmExecutable(hostRoot, 'git', ['init', '-q']);
    runScmExecutable(hostRoot, 'git', ['config', 'return-test.owner', 'host']);
    const hostConfig = await readFile(join(hostRoot, '.git', 'config'), 'utf8');
    await recordBaseline();
    runScmExecutable(targetRoot, 'git', ['init', '-q']);
    runScmExecutable(targetRoot, 'git', ['config', 'return-test.owner', 'sandbox']);
    await writeFile(join(targetRoot, '.git', 'hooks', 'pre-commit'), 'sandbox hook');
    await writeFile(join(targetRoot, 'returned.txt'), 'reviewed bytes');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.paths.map(entry => entry.path)).toEqual(['returned.txt']);
    await applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['returned.txt'] });
    expect(await readFile(join(hostRoot, '.git', 'config'), 'utf8')).toBe(hostConfig);
    await expect(readFile(join(hostRoot, '.git', 'hooks', 'pre-commit'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves host-only edits beside a changed sandbox file in the same subtree', async () => {
    await mkdir(join(hostRoot, 'tree'));
    await mkdir(join(targetRoot, 'tree'));
    await writeFile(join(hostRoot, 'tree', 'local.txt'), 'initial local');
    await writeFile(join(hostRoot, 'tree', 'agent.txt'), 'initial agent');
    await recordBaseline();
    await writeFile(join(hostRoot, 'tree', 'local.txt'), 'person edit');
    await writeFile(join(targetRoot, 'tree', 'local.txt'), 'initial local');
    await writeFile(join(targetRoot, 'tree', 'agent.txt'), 'agent edit');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.paths[0]?.conflicts).toEqual([]);
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['tree'] }))
      .resolves.toMatchObject({ appliedPaths: ['tree/agent.txt'], conflicts: [] });
    expect(await readFile(join(hostRoot, 'tree', 'local.txt'), 'utf8')).toBe('person edit');
    expect(await readFile(join(hostRoot, 'tree', 'agent.txt'), 'utf8')).toBe('agent edit');
  });

  it('offers the complete review without automatic apply when the original baseline is unavailable', async () => {
    await writeFile(join(hostRoot, 'file.txt'), 'host\n');
    await writeFile(join(targetRoot, 'file.txt'), 'sandbox\n');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.applyUnavailableReason).toBe('baseline_unavailable');
    expect(preview.paths[0]?.files[0]?.evidence).toMatchObject({ state: 'available', unifiedDiff: expect.stringContaining('+sandbox\n') });
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['file.txt'] }))
      .rejects.toMatchObject({ code: 'baseline_unavailable' });
    expect(await readFile(join(hostRoot, 'file.txt'), 'utf8')).toBe('host\n');
  });

  it('excludes ignored host files from a review without a copied baseline', async () => {
    const registration = createGitScmBackendRuntimeRegistration();
    const gitRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({ definition: { id: 'git', kind: 'git' },
      qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration })]);
    runScmExecutable(hostRoot, 'git', ['init', '-q']);
    await writeFile(join(hostRoot, '.gitignore'), 'ignored.txt\nnode_modules/\n');
    await writeFile(join(targetRoot, '.gitignore'), 'ignored.txt\nnode_modules/\n');
    await writeFile(join(hostRoot, 'ignored.txt'), 'person ignored bytes');
    await mkdir(join(hostRoot, 'node_modules', 'package'), { recursive: true });
    await writeFile(join(hostRoot, 'node_modules', 'package', 'cache.bin'), Buffer.alloc(128 * 1024, 0x7f));
    await writeFile(join(targetRoot, 'file.txt'), 'sandbox');
    // The real OS refuses reading either ignored payload, so filtering after
    // copying/hashing cannot satisfy this capture contract.
    await chmod(join(hostRoot, 'ignored.txt'), 0o000);
    await chmod(join(hostRoot, 'node_modules'), 0o000);
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry: gitRegistry })
      .finally(async () => {
        await chmod(join(hostRoot, 'ignored.txt'), 0o600);
        await chmod(join(hostRoot, 'node_modules'), 0o700);
      });
    expect(preview.paths.flatMap(group => group.files.map(file => file.path))).toEqual(['file.txt']);
    expect(preview.applyUnavailableReason).toBe('baseline_unavailable');
    expect(await readFile(join(hostRoot, 'ignored.txt'), 'utf8')).toBe('person ignored bytes');
    const endpoints = resolveStoredScmComparisonEndpointsPath(resolveStoredScmComparisonPath({ activeServerDir: directory,
      sessionId, comparisonId: preview.returnId }));
    await expect(readFile(join(endpoints, 'before', 'ignored.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(endpoints, 'before', 'node_modules', 'package', 'cache.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serves retained native review through the existing comparison reader and deletes its raw endpoints with that comparison', async () => {
    await writeFile(join(hostRoot, 'file.txt'), 'host\n');
    await writeFile(join(targetRoot, 'file.txt'), 'sandbox\n');
    const preview = await prepareManagedWorkspaceReturnFromStage({ sessionId, hostRoot, stageRoot: targetRoot,
      activeServerDir: configuration.activeServerDir, registry });
    const selector = { cwd: hostRoot, sessionId, comparisonId: preview.returnId, source: { kind: 'workingTree' as const } };
    try {
      const captured = await readCapturedScmComparison(selector);
      expect(captured.comparison.inventory.files[0]?.evidence).toMatchObject({ unifiedDiff: expect.stringContaining('+sandbox\n') });
      const endpoints = await prepareCapturedScmComparisonInvestigation({ ...selector, directory: join(directory, 'investigation') });
      expect(await readFile(join(endpoints.beforeDirectory, 'file.txt'), 'utf8')).toBe('host\n');
      expect(await readFile(join(endpoints.afterDirectory, 'file.txt'), 'utf8')).toBe('sandbox\n');
      await expect(runWithWorkspaceSource(resolveSessionTargetWorkspace({ sessionId })!, () =>
        prepareCapturedScmComparisonInvestigation({ ...selector, directory: join(targetRoot, 'investigation') })))
        .rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
      await deleteCapturedScmComparison(selector);
      await expect(readFile(join(endpoints.afterDirectory, 'file.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await deleteCapturedScmComparison(selector).catch(() => {});
    }
  });

  it('preserves an ignored host sibling when the sandbox deletes the user files in its directory', async () => {
    const registration = createGitScmBackendRuntimeRegistration();
    const gitRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({ definition: { id: 'git', kind: 'git' },
      qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration })]);
    runScmExecutable(hostRoot, 'git', ['init', '-q']);
    await writeFile(join(hostRoot, '.gitignore'), 'tree/ignored.txt\n');
    await writeFile(join(targetRoot, '.gitignore'), 'tree/ignored.txt\n');
    await mkdir(join(hostRoot, 'tree'));
    await writeFile(join(hostRoot, 'tree', 'user.txt'), 'copied user file');
    await recordBaseline();
    await writeFile(join(hostRoot, 'tree', 'ignored.txt'), 'person ignored bytes');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry: gitRegistry });
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['tree'] }))
      .resolves.toMatchObject({ appliedPaths: ['tree/user.txt'], conflicts: [] });
    expect(await readFile(join(hostRoot, 'tree', 'ignored.txt'), 'utf8')).toBe('person ignored bytes');
    await expect(readFile(join(hostRoot, 'tree', 'user.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([{ originallyIgnored: false, relativePath: 'local.env' }, { originallyIgnored: true, relativePath: 'local.env' }, { originallyIgnored: false, relativePath: 'tree/local.env' }])('does not interpret an ignored sandbox file as a deletion from the copied base ($relativePath, originally ignored: $originallyIgnored)', async ({ originallyIgnored, relativePath }) => {
    runScmExecutable(hostRoot, 'git', ['init', '-q']);
    runScmExecutable(targetRoot, 'git', ['init', '-q']);
    await writeFile(join(hostRoot, '.gitignore'), originallyIgnored ? `${relativePath}\n` : '');
    await mkdir(dirname(join(hostRoot, relativePath)), { recursive: true });
    await writeFile(join(hostRoot, relativePath), 'copied local values');
    await recordBaseline();
    await writeFile(join(targetRoot, '.gitignore'), `${relativePath}\n`);
    await mkdir(dirname(join(targetRoot, relativePath)), { recursive: true });
    await writeFile(join(targetRoot, relativePath), 'sandbox local values');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.paths.map(group => group.path)).toEqual(originallyIgnored ? [] : ['.gitignore']);
    if (!originallyIgnored) await applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['.gitignore'] });
    expect(await readFile(join(hostRoot, relativePath), 'utf8')).toBe('copied local values');
  });

  it('preserves a host file when the sandbox ignores and removes its copied path', async () => {
    runScmExecutable(hostRoot, 'git', ['init', '-q']);
    runScmExecutable(targetRoot, 'git', ['init', '-q']);
    await writeFile(join(hostRoot, '.gitignore'), '');
    await writeFile(join(hostRoot, 'local.env'), 'copied local values');
    await writeFile(join(targetRoot, 'local.env'), 'copied local values');
    await recordBaseline();
    await writeFile(join(targetRoot, '.gitignore'), 'local.env\n');
    await rm(join(targetRoot, 'local.env'));
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.paths.map(group => group.path)).toEqual(['.gitignore']);
    await applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['.gitignore'] });
    expect(await readFile(join(hostRoot, 'local.env'), 'utf8')).toBe('copied local values');
  });

  it('refuses a structural replacement that would remove host Git metadata', async () => {
    await mkdir(join(hostRoot, 'nested', '.git'), { recursive: true });
    await writeFile(join(hostRoot, 'nested', '.git', 'config'), 'person repository config');
    await writeFile(join(hostRoot, 'nested', 'user.txt'), 'copied file');
    await recordBaseline();
    await writeFile(join(targetRoot, 'nested'), 'sandbox replacement');
    await expect(prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry }))
      .rejects.toMatchObject({ code: 'workspace_file_unsupported', details: { path: 'nested/.git' } });
    expect(await readFile(join(hostRoot, 'nested', '.git', 'config'), 'utf8')).toBe('person repository config');
  });

  it('adds a sandbox file beside an existing ignored-only host directory without replacing that directory', async () => {
    const registration = createGitScmBackendRuntimeRegistration();
    const gitRegistry = createScmBackendRegistry([createRegisteredScmBackendAdapter({ definition: { id: 'git', kind: 'git' },
      qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration })]);
    runScmExecutable(hostRoot, 'git', ['init', '-q']);
    await writeFile(join(hostRoot, '.gitignore'), 'tree/ignored.txt\n');
    await writeFile(join(targetRoot, '.gitignore'), 'tree/ignored.txt\n');
    await recordBaseline();
    await mkdir(join(hostRoot, 'tree'));
    await writeFile(join(hostRoot, 'tree', 'ignored.txt'), 'person ignored bytes');
    await mkdir(join(targetRoot, 'tree'));
    await writeFile(join(targetRoot, 'tree', 'user.txt'), 'sandbox user file');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry: gitRegistry });
    await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['tree'] }))
      .resolves.toMatchObject({ appliedPaths: ['tree/user.txt'], conflicts: [] });
    expect(await readFile(join(hostRoot, 'tree', 'ignored.txt'), 'utf8')).toBe('person ignored bytes');
    expect(await readFile(join(hostRoot, 'tree', 'user.txt'), 'utf8')).toBe('sandbox user file');
  });

  it('reviews a directory replacing a link without capturing files through that link', async () => {
    const protectedDirectory = join(hostRoot, 'person-files');
    await mkdir(protectedDirectory);
    await writeFile(join(protectedDirectory, 'notes.txt'), 'person notes\n');
    await symlink('person-files', join(hostRoot, 'link'));
    await mkdir(join(targetRoot, 'link'));
    await writeFile(join(targetRoot, 'link', 'notes.txt'), 'Session notes\n');

    const baseline = await scanWorkspaceManifest({ workspaceRoot: hostRoot, safeFilterPolicy: { excludeAdministrativePaths: false } });
    const preview = await prepareManagedWorkspaceReturnFromStage({
      sessionId, activeServerDir: directory, hostRoot, stageRoot: targetRoot, registry, baseline,
    });
    expect(preview.paths.find(group => group.path === 'link')?.files).toContainEqual(expect.objectContaining({
      path: 'link/notes.txt', changeKind: 'added',
      evidence: { state: 'available', unifiedDiff: expect.stringContaining('+Session notes\n') },
    }));
    await expect(readFile(join(protectedDirectory, 'notes.txt'), 'utf8')).resolves.toBe('person notes\n');
  });

  it('reports files already applied if retaining the remaining review fails', async () => {
    await writeFile(join(hostRoot, 'file.txt'), 'copied');
    await recordBaseline();
    await writeFile(join(targetRoot, 'file.txt'), 'sandbox');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    const storageDirectory = dirname(resolveStoredScmComparisonPath({ activeServerDir: directory, sessionId, comparisonId: preview.returnId }));
    await chmod(storageDirectory, 0o500);
    try {
      await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['file.txt'] }))
        .rejects.toMatchObject({ details: { appliedPaths: ['file.txt'] } });
      expect(await readFile(join(hostRoot, 'file.txt'), 'utf8')).toBe('sandbox');
    } finally { await chmod(storageDirectory, 0o700); }
  });

  it('preserves the conditional-write failure and applied paths when review retention also fails', async () => {
    await writeFile(join(hostRoot, 'first.txt'), 'copied first');
    await writeFile(join(hostRoot, 'second.txt'), 'copied second');
    await recordBaseline();
    await writeFile(join(targetRoot, 'first.txt'), 'sandbox first');
    await writeFile(join(targetRoot, 'second.txt'), 'sandbox second');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    await writeFile(join(hostRoot, 'second.txt'), 'person later edit');
    const storageDirectory = dirname(resolveStoredScmComparisonPath({ activeServerDir: directory, sessionId, comparisonId: preview.returnId }));
    await chmod(storageDirectory, 0o500);
    try {
      await expect(applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId,
        paths: ['first.txt', 'second.txt'] })).rejects.toMatchObject({ code: 'conflict_changed',
        details: { appliedPaths: ['first.txt'], path: 'second.txt' } });
      expect(await readFile(join(hostRoot, 'first.txt'), 'utf8')).toBe('sandbox first');
      expect(await readFile(join(hostRoot, 'second.txt'), 'utf8')).toBe('person later edit');
    } finally { await chmod(storageDirectory, 0o700); }
  });

  it('retains a UTF-8 byte-order mark change in the complete review evidence', async () => {
    await writeFile(join(hostRoot, 'file.txt'), '\uFEFFsame text\n');
    await recordBaseline();
    await writeFile(join(targetRoot, 'file.txt'), 'same text\n');
    const preview = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry });
    expect(preview.paths[0]?.files[0]?.evidence).toMatchObject({ state: 'available',
      unifiedDiff: expect.stringContaining('-\uFEFFsame text\n+same text\n') });
    await applyManagedWorkspaceReturn({ sessionId, activeServerDir: directory, returnId: preview.returnId, paths: ['file.txt'] });
    expect(await readFile(join(hostRoot, 'file.txt'))).toEqual(Buffer.from('same text\n'));
  });

  it('exposes the canonical nested-repository refusal path in the return Action failure', async () => {
    await mkdir(join(targetRoot, 'nested'));
    runScmExecutable(join(targetRoot, 'nested'), 'git', ['init', '-q']);
    await writeFile(join(targetRoot, 'nested', 'file.txt'), 'sandbox repository file');
    const failure = await prepareManagedWorkspaceReturn({ sessionId, activeServerDir: directory, registry })
      .catch(error => {
        if (!(error instanceof Error) || !('code' in error)) throw error;
        expect(error).toMatchObject({ code: 'workspace_file_unsupported', path: 'nested' });
        return projectManagedWorkspaceReturnFailure(error, 'workspace.return.prepare');
      });
    expect(failure).toMatchObject({ ok: false, errorCode: 'workspace_file_unsupported',
      error: expect.stringContaining('nested'), details: { appliedPaths: [], path: 'nested' } });
  });

  it('captures only O(K) changed host paths via atomic captureLeaf without scanning the full remote tree', async () => {
    await mkdir(join(hostRoot, 'pkg'), { recursive: true });
    await mkdir(join(targetRoot, 'pkg'), { recursive: true });
    for (let i = 0; i < 40; i++) {
      await writeFile(join(hostRoot, 'pkg', `file-${i}.txt`), `unchanged-${i}\n`);
      await writeFile(join(targetRoot, 'pkg', `file-${i}.txt`), `unchanged-${i}\n`);
    }
    const baseline = await scanWorkspaceManifest({ workspaceRoot: hostRoot, safeFilterPolicy: { excludeAdministrativePaths: false } });
    // Target edits only K=2 files; host also edits one of them to verify both_changed detection.
    await writeFile(join(targetRoot, 'pkg', 'file-3.txt'), 'target-clean-edit\n');
    await writeFile(join(targetRoot, 'pkg', 'file-17.txt'), 'target-conflict-edit\n');
    await writeFile(join(hostRoot, 'pkg', 'file-17.txt'), 'host-conflict-edit\n');

    const child = spawn(holderPath!, ['workspace', '--root', hostRoot], { stdio: ['pipe', 'pipe', 'ignore'] });
    const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
    const rawHolder = openSessionHolderWorkspaceChannel(channel);
    let helperSpawns = 0;
    const spiedHolder = new Proxy(rawHolder, {
      get(target, prop, receiver) {
        if (prop === 'spawnStream') {
          return (req: Parameters<typeof rawHolder.spawnStream>[0]) => {
            helperSpawns++;
            return rawHolder.spawnStream(req);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const baseSource = createHolderWorkspaceSource({
      id: 'remote-host-test',
      rootPath: hostRoot,
      holder: spiedHolder,
      helperPath: helperPath!,
    });
    let readdirCalls = 0;
    let lstatCalls = 0;
    let observeCalls = 0;
    let openCalls = 0;
    let captureLeafCalls = 0;
    const spiedSource: WorkspaceSource = {
      ...baseSource,
      readdir: async (p) => { readdirCalls++; return baseSource.readdir(p); },
      lstat: async (p) => { lstatCalls++; return baseSource.lstat(p); },
      ...(baseSource.observeSyncEntry ? { observeSyncEntry: async (p) => { observeCalls++; return baseSource.observeSyncEntry!(p); } } : {}),
      open: async (p, opts) => { openCalls++; return baseSource.open(p, opts); },
      ...(baseSource.captureLeaf ? { captureLeaf: async (p) => { captureLeafCalls++; return baseSource.captureLeaf!(p); } } : {}),
    };
    const remoteWorkspace = {
      v: 2 as const,
      kind: 'managed' as const,
      serverId: 'home',
      workspaceId: 'remote-host-ws',
      managedId: 'remote-host-managed',
      rootPath: hostRoot,
      controller: { machineId: 'controller-1', installationId: 'install-1' },
    };

    try {
      const preview = await prepareManagedWorkspaceReturnFromStage({
        sessionId,
        activeServerDir: directory,
        hostRoot,
        stageRoot: targetRoot,
        baseline,
        registry,
        original: { workspace: remoteWorkspace, source: spiedSource },
      });
      // O(K) cost contract: zero full-tree remote scans, zero per-file lstat/observe/open chatter.
      expect(readdirCalls).toBe(0);
      expect(lstatCalls).toBe(0);
      expect(observeCalls).toBe(0);
      expect(openCalls).toBe(0);
      expect(captureLeafCalls).toBeGreaterThan(0);
      expect(captureLeafCalls).toBeLessThanOrEqual(4);
      expect(helperSpawns).toBeLessThanOrEqual(4);
      // Correctness contract: exact diffs + both_changed conflict preserved.
      const files = preview.paths.flatMap(group => group.files);
      expect(files.map(file => file.path)).toEqual(['pkg/file-17.txt', 'pkg/file-3.txt']);
      expect(preview.paths.flatMap(group => group.conflicts)).toEqual([{ path: 'pkg/file-17.txt', code: 'both_changed' }]);
    } finally {
      channel.end();
      child.kill();
    }
  });
});
