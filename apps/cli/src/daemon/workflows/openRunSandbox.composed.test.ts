import { execFile as execFileCallback, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import {
  admitAgentStartV1,
  computeWorkspaceSyncPolicyDigest,
  AutomationRunCauseSchema,
  AutomationTriggerIdSchema,
  createActionExecutor,
  DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
  deriveAutomationOccurrenceKeyV1,
  deriveWorkflowSessionInputLocalIdV2,
} from '@happier-dev/protocol';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { buildWorkflowActionContext } from './daemonRuntime';
import { openWorkflowRunSandbox } from './openRunSandbox';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const accountId = 'account-1';
const machineId = 'machine-1';
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;

const onlyStep = {
  kind: 'step' as const, id: 'work', document: { text: 'work', references: [], attachments: [] },
  input: [], result: { kind: 'text' as const },
};

const productionMaterializationHost: NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveMaterializationHost']> = async ({ runId, workDepth, directory }) => ({
  effects: { resolveTargetAvailability: async () => true },
  admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
    caller: { kind: 'originless', runId, runDepth: workDepth }, baseline: { machineId, directory },
    ledSubtreeSessionIds: [], roles: facts.role ? { [facts.role.roleId]: facts.role } : {},
    workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling,
  }),
});

const sandboxHolder = resolveSessionHolderExecutablePath();
const sandboxHelper = resolveProcessCustodySupportExecutable('linux');
it.skipIf(process.platform !== 'linux' || !sandboxHolder || !sandboxHelper).each([
  { start: 'manual', source: 'local' },
  { start: 'schedule', source: 'local' },
  { start: 'manual', source: 'remote' },
  { start: 'schedule', source: 'remote' },
  { start: 'manual', source: 'authored folder' },
  { start: 'schedule', source: 'authored folder' },
  { start: 'manual', source: 'no file choice' },
  { start: 'schedule', source: 'no file choice' },
  { start: 'manual', source: 'nested checkout' },
  { start: 'manual', source: 'nested content-only checkout' },
] as const)('opens a saved Sandbox Copy once for a $start start with $source', async ({ start, source: sourceKind }) => {
  const local = sourceKind !== 'remote';
  const contentOnly = sourceKind === 'nested content-only checkout';
  const nested = sourceKind === 'nested checkout' || contentOnly;
  const root = await mkdtemp(join(await realpath(tmpdir()), 'workflow-sandbox-copy-'));
  const lifetime = new AbortController();
  let plugins: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  try {
    if (local) plugins = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: {
      pluginIds: [agentTarget.identity.pluginId, ...(nested ? ['happier.scm.backend.git'] : [])],
    } });
    const guest = join(root, 'guest');
    const source = join(root, 'source');
    await Promise.all([mkdir(guest), mkdir(source)]);
    await writeFile(join(source, 'uncommitted.txt'), 'from the captured Project folder');
    await writeFile(join(guest, 'uncommitted.txt'), 'different guest home content');
    const execFile = promisify(execFileCallback);
    const projectDirectory = nested ? join(source, 'packages', 'app') : source;
    if (nested) {
      await mkdir(projectDirectory, { recursive: true });
      await writeFile(join(projectDirectory, 'relative.txt'), 'nested Project file');
      await writeFile(join(projectDirectory, 'nested-only.txt'), 'only in the selected folder');
      await writeFile(join(source, 'relative.txt'), 'different repository-root file');
      await execFile('git', ['init', '-q', source]);
      await execFile('git', ['-C', source, 'add', '.']);
      await execFile('git', ['-C', source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
        '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Project fixture']);
    }
    const managedId = 'sandbox-on-controller';
    // Provider transport uses an isolated local guest directory. The opener builds and copies the real archive.
    type SandboxAdapter = Parameters<typeof openWorkflowRunSandbox>[1]['adapter'];
    const adapter = {
      acquireRunSandbox: vi.fn<SandboxAdapter['acquireRunSandbox']>(async ({ prepareProjectFiles }) => {
        await prepareProjectFiles?.({ kind: 'none' });
        return managedId;
      }),
      openSessionTarget: async ({ lifetime: signal }) => ({
        id: managedId, lifetime: signal, home: guest, platform: { os: 'linux', arch: 'x64', home: guest },
        holderPath: sandboxHolder!, helperPath: sandboxHelper!, socketDirectory: join(guest, 'run'),
        exec: async (command, signal) => {
          try { return { status: 0, ...await execFile('sh', ['-c', command], { signal }) }; }
          catch (error) {
            const result = error as { code?: number; stdout?: string; stderr?: string };
            return { status: result.code ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
          }
        },
        openChannel: (argv, signal) => {
          const child = spawn(argv[0]!, argv.slice(1), { signal, stdio: ['pipe', 'pipe', 'ignore'] });
          const channel = Duplex.from({ readable: child.stdout, writable: child.stdin });
          child.once('error', error => channel.destroy(error));
          return channel;
        },
        putFile: async () => { throw new Error('unexpected provider file write'); },
        ensureWorkspaceRuntime: async () => { throw new Error('unexpected guest runtime install'); },
      }),
    } satisfies SandboxAdapter;
    const accountCurrentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const automationId = 'saved-sandbox';
    const triggerId = AutomationTriggerIdSchema.parse('11111111-1111-4111-8111-111111111111');
    const evidence = { v: 1, kind: 'schedule', scheduledFor: 1 } as const;
    const automationCause = AutomationRunCauseSchema.parse(start === 'manual' ? { kind: 'manual', invokedAt: 1 } : {
      kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1, occurredAt: 1, evidence: { scheduledFor: 1 },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
    });
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId,
      origin: { kind: 'automation', automationId, cause: automationCause } });
    const copyScheduledProjectFiles = vi.fn(async () => { throw new Error('unexpected remote Project files copy'); });
    const startedIn: string[] = [];
    const actions = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: {
      'session.spawn_new': ['cli'], 'machines.command.run': ['cli'],
    } });
    const coordinate = createProductionWorkflowRunCoordinator({
      token: 'token', accountId, machineId, storage, copyScheduledProjectFiles,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness }),
      isAcceptedAuthorizationCurrent: async () => true,
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      resolveMaterializationHost: productionMaterializationHost,
      openRunSandbox: request => openWorkflowRunSandbox({ ...request, requesterAccountId: accountId, requesterCredentials: { token: 'token', encryption: null } }, {
        serverId: 'server-1', installationId: 'sandbox-controller', machineId, adapter,
        signal: lifetime.signal, activeServerDir: root, readMachineMetadata: () => undefined,
        holder: { version: 'test', resolveArtifacts: async () => { throw new Error('unexpected holder install'); } },
      }),
      execution: {
        credentials: { token: 'token', encryption: null },
        serverId: 'server-1',
        machineAdmissionTransport: async () => { throw new Error('unexpected Machine input RPC'); },
        resolveExistingSessionConversation: async () => { throw new Error('unexpected existing Session'); },
        detachedRun: {
          actionExecutor: createActionExecutor({}),
          buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }),
        },
        sessionInput: {
          enqueue: async request => ({ status: 'accepted', localId: deriveWorkflowSessionInputLocalIdV2(request.workflow) }),
          observe: async ({ sessionId, localId }) => ({
            ok: true, sessionId, localId, result: { kind: 'final_text', text: 'Sandbox Agent completed' },
          }),
        },
        sessionStartup: async ({ request, actionAdmission }) => {
          expect(request.managedTargetPlacement).toMatchObject({ managedId });
          const workspaceRoot = request.managedTargetPlacement!.workspaceRoot;
          expect(actionAdmission?.input).toMatchObject({ managedTargetPlacement: { managedId, workspaceRoot } });
          expect(workspaceRoot.startsWith(join(guest, '.happier', 'workspaces') + '/')).toBe(true);
          if (contentOnly) {
            expect(request.directory).toBe(workspaceRoot);
            expect(actionAdmission?.input).toMatchObject({ directory: { kind: 'path', path: workspaceRoot } });
            expect(await readFile(join(workspaceRoot, 'relative.txt'), 'utf8')).toBe('nested Project file');
            expect(await readFile(join(workspaceRoot, 'nested-only.txt'), 'utf8')).toBe('only in the selected folder');
            await expect(readFile(join(workspaceRoot, 'uncommitted.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
          } else {
            expect(await readFile(join(workspaceRoot, 'uncommitted.txt'), 'utf8')).toBe('from the captured Project folder');
          }
          if (nested && !contentOnly) {
            const cwd = join(workspaceRoot, 'packages', 'app');
            expect(request.directory).toBe(cwd);
            expect(actionAdmission?.input).toMatchObject({ directory: { kind: 'path', path: cwd } });
            expect((await execFile('git', ['-C', cwd, 'rev-parse', '--show-toplevel'])).stdout.trim()).toBe(workspaceRoot);
          }
          startedIn.push(workspaceRoot);
          return { sessionId: 'sandbox-agent' };
        },
        action: { executor: createActionExecutor({ readActionsSettings: () => actions }),
          buildContext: async execution => execution.sessionStartup ? buildWorkflowActionContext(execution)
            : { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' },
          observeRun: async () => { throw new Error('unexpected child Run'); } },
      },
      onCommittedTransition: () => {},
    });
    const target = { serverId: 'server-1', machineId };
    const policy = { v: 1 as const, selection: 'git_worktree' as const, contentOnly: true as const,
      extraIncludePatterns: [], extraIgnorePatterns: [] };
    const projectFiles = { kind: 'copy_once', ...(contentOnly
      ? { contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) } } : {}) };
    const result = await coordinate({ runId, attempt: 0, expectedRevision: 0, accountCurrentness,
      automationId, automationCause, causeWorkDepth: 0,
      definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        executionTarget: { kind: 'session' },
        workspace: { directory: sourceKind === 'authored folder' || sourceKind === 'no file choice' ? source : root, sessionPlacement: { kind: 'machine', target,
          configuredSandbox: { kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
            provisioner: { pluginId: 'happier.machine.test', localId: 'sandbox' }, presetId: 'development' },
          ...(sourceKind === 'no file choice' ? {} : { projectFiles }),
          ...(sourceKind !== 'authored folder' ? {
            projectFilesSource: { target: { ...target, machineId: local ? machineId : 'remote-machine' }, directory: projectDirectory },
          } : {}),
        } },
        inlineDefinition: { version: 1, inputs: [], blocks: [onlyStep, ...(nested ? [{
          kind: 'code', id: 'check-file', input: [], code: `
            const { readFile } = await import('node:fs/promises');
            if (await readFile('relative.txt', 'utf8') !== 'nested Project file') throw new Error('Wrong Project file');
            return { outcome: 'continue' };
          `,
        }] : [])], defaults: {
          agentTarget,
        } },
      } }),
    });
    if (local) {
      expect(result, JSON.stringify(result)).toMatchObject({ state: 'succeeded' });
      expect(startedIn).toHaveLength(1);
    } else {
      expect(result).toMatchObject({ state: 'failed', admission: 'refused', reason: 'project_files_copy_unavailable' });
      expect(storage.rows()).toEqual([]);
      expect(adapter.acquireRunSandbox).not.toHaveBeenCalled();
    }
    expect(copyScheduledProjectFiles).not.toHaveBeenCalled();
  } finally {
    lifetime.abort();
    try { await plugins?.dispose(); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
});
