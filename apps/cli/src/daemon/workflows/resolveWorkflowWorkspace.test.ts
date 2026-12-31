import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { convertLegacyAutomationRecipeToInlineWorkflowV1 } from '@happier-dev/protocol/automations/automationLegacyWorkflowV1';
import { createTestWorkflowCoordinator as createWorkflowCoordinator } from './workflowCoordinator.testkit';
import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { WorkflowBlock, WorkflowDefinitionV1, WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { WorkflowProjectTargetV1Schema, WorkflowAcceptedWorkspaceTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import {  WorkflowRuntimeInterruption, workflowInvocationKey } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import {
  createCoordinatorWorkspaceResolver,
  prepareWorkflowAcceptedWorkspaceTarget,
  resolveWorkflowWorkspace,
  restoreRecordedWorkflowWorkspace,
  verifyWorkflowWorkspaceCurrentness,
  type WorkflowWorkspaceCreationIntent,
  type WorkflowWorkspaceDescriptor,
} from './resolveWorkflowWorkspace';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { captureScmComparison, deleteCapturedScmComparison } from '@/scm/comparisons/captureScmComparison';
import { currentWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';

describe('recorded Workflow workspace restoration', () => {
  it('accepts only the intact dirty recorded Git worktree and refuses deletion or same-path replacement', async () => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      let creationIntent: WorkflowWorkspaceCreationIntent | undefined;
      const created = await resolveWorkflowWorkspace({
        selection: { kind: 'new_worktree', source: { kind: 'workflow' } },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace: {
          machineId: 'machine-1',
          directory: fixture.projectDirectory,
          checkoutRootPath: fixture.root,
        },
        runId: 'run-restore',
        logicalInvocationRecordId: 'step',
        deps: {
          ...git,
          persistCreationIntent: async (intent) => { creationIntent = intent; },
        },
      });
      if (!created.ok || !creationIntent) throw new Error('Git test fixture did not materialize a Workflow worktree');
      const workspace = { creationIntent, descriptor: created.workspace };
      await writeFile(join(created.workspace.checkoutRootPath, 'staged.txt'), 'staged\n', 'utf8');
      await execFileAsync('git', ['add', 'staged.txt'], { cwd: created.workspace.checkoutRootPath });
      await writeFile(join(created.workspace.checkoutRootPath, 'unstaged.txt'), 'unstaged\n', 'utf8');
      await writeFile(join(created.workspace.checkoutRootPath, 'untracked.txt'), 'untracked\n', 'utf8');
      const dirtyStatus = (await execFileAsync('git', ['status', '--short'], { cwd: created.workspace.checkoutRootPath })).stdout;

      await expect(restoreRecordedWorkflowWorkspace({
        workspace,
        verify: git.verifyRecordedWorkspace,
      })).resolves.toEqual({ ok: true });
      expect((await execFileAsync('git', ['status', '--short'], { cwd: created.workspace.checkoutRootPath })).stdout).toBe(dirtyStatus);

      // The agent may rename its branch while preserving the exact recorded
      // path, repository identity, and dirty contents. Recovery intentionally
      // does not require branch-name equality.
      await execFileAsync('git', ['branch', '-m', 'renamed-after-recording'], { cwd: created.workspace.checkoutRootPath });
      await expect(restoreRecordedWorkflowWorkspace({
        workspace,
        verify: git.verifyRecordedWorkspace,
      })).resolves.toEqual({ ok: true });
      expect((await execFileAsync('git', ['status', '--short'], { cwd: created.workspace.checkoutRootPath })).stdout).toBe(dirtyStatus);

      await rm(created.workspace.checkoutRootPath, { recursive: true, force: true });
      await expect(restoreRecordedWorkflowWorkspace({ workspace, verify: git.verifyRecordedWorkspace })).resolves.toEqual({
        ok: false,
        code: 'workflow_workspace_restore_unavailable',
      });

      await mkdir(created.workspace.checkoutRootPath, { recursive: true });
      await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: created.workspace.checkoutRootPath });
      await writeFile(join(created.workspace.checkoutRootPath, 'replacement.txt'), 'replacement\n', 'utf8');
      await expect(restoreRecordedWorkflowWorkspace({ workspace, verify: git.verifyRecordedWorkspace })).resolves.toEqual({
        ok: false,
        code: 'workflow_workspace_restore_unavailable',
      });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});

const project: WorkflowWorkspaceDescriptor = {
  machineId: 'machine-1', directory: '/repo/packages/app', checkoutRootPath: '/repo', workspaceRefId: 'workspace-1',
};

const execFileAsync = promisify(execFile);
const noProducerBinding = { resolve: async () => undefined };

async function createTemporaryGitProject() {
  const root = await mkdtemp(join(tmpdir(), 'happier-workflow-workspace-'));
  const projectDirectory = join(root, 'packages', 'app');
  await mkdir(projectDirectory, { recursive: true });
  await writeFile(join(root, 'README.md'), 'original\n', 'utf8');
  await writeFile(join(projectDirectory, 'index.ts'), 'export const fixture = true;\n', 'utf8');
  await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: root });
  await execFileAsync('git', ['add', 'README.md', 'packages/app/index.ts'], { cwd: root });
  await execFileAsync('git', [
    '-c', 'user.name=Workflow Test',
    '-c', 'user.email=workflow-test@example.invalid',
    'commit', '-m', 'test: seed workflow workspace',
  ], { cwd: root });
  const revision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
  await writeFile(join(root, 'README.md'), 'staged\n', 'utf8');
  await execFileAsync('git', ['add', 'README.md'], { cwd: root });
  await writeFile(join(root, 'README.md'), 'unstaged-after-staged\n', 'utf8');
  await writeFile(join(root, 'untracked.txt'), 'untracked\n', 'utf8');
  const dirtyStatus = (await execFileAsync('git', ['status', '--short'], { cwd: root })).stdout;
  return { root, projectDirectory, revision, dirtyStatus };
}

describe('resolveWorkflowWorkspace', () => {
  it('carries a refused repository account to the Run as its own workspace code', async () => {
    const fixture = await createTemporaryGitProject();
    try {
      const expectedHeadSha = 'f'.repeat(40);
      const result = await resolveWorkflowWorkspace({
        selection: { kind: 'new_worktree', source: { kind: 'original' } },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace: { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root },
        runId: 'td10-refused',
        logicalInvocationRecordId: 'child-workflow',
        expectedHeadSha,
        deps: {
          ...createGitWorkflowWorkspaceTestDependencies(),
          fetchExpectedHead: async () => ({ ok: false, code: 'REMOTE_AUTH_REQUIRED' }),
        },
      });
      expect(result).toEqual({ ok: false, code: 'REMOTE_AUTH_REQUIRED' });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('pins a saved checkout to a private GitLab merge request update missing from its object database', async () => {
    const saved = await createTemporaryGitProject();
    const source = await createTemporaryGitProject();
    try {
      // TD.10 used a same-project MR update on an existing checkout, with a different committed head.
      await writeFile(join(source.root, 'review.txt'), 'new merge request revision\n');
      await execFileAsync('git', ['add', 'review.txt'], { cwd: source.root });
      await execFileAsync('git', [
        '-c', 'user.name=Workflow Test', '-c', 'user.email=workflow-test@example.invalid',
        'commit', '-m', 'update merge request !2',
      ], { cwd: source.root });
      const head = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: source.root })).stdout.trim();
      await expect(execFileAsync('git', ['cat-file', '-e', head], { cwd: saved.root })).rejects.toThrow();
      const deps = {
        ...createGitWorkflowWorkspaceTestDependencies(),
        // Stand in for the selected Account's forge transport with a real Git object transfer.
        async fetchExpectedHead({ sourcePath, expectedHeadSha }: { sourcePath: string; expectedHeadSha: string }) {
          await execFileAsync('git', ['fetch', '--no-write-fetch-head', '--', source.root, expectedHeadSha], { cwd: sourcePath });
          return true as const;
        },
      };
      const result = await resolveWorkflowWorkspace({
        selection: { kind: 'new_worktree', source: { kind: 'original' } },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace: { machineId: 'machine-1', directory: saved.projectDirectory, checkoutRootPath: saved.root },
        runId: 'td10-run',
        logicalInvocationRecordId: 'child-workflow',
        expectedHeadSha: head,
        deps,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.code);
      expect(await deps.inspectCommittedRevision(result.workspace.checkoutRootPath)).toBe(head);
      expect(await deps.inspectCommittedRevision(saved.root)).toBe(saved.revision);
    } finally {
      await Promise.all([saved.root, source.root].map(root => rm(root, { recursive: true, force: true })));
    }
  });

  it.each(['step', 'workflow'] as const)('keeps commits when a PR-triggered worktree forks from the %s workspace', async kind => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    const projectWorkspace = { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root };
    const shared = {
      defaultSelection: { kind: 'project_checkout' as const },
      projectWorkspace,
      runId: 'pr-run',
      expectedHeadSha: fixture.revision,
    };
    try {
      let creationIntent: WorkflowWorkspaceCreationIntent | undefined;
      const prepared = await resolveWorkflowWorkspace({
        ...shared,
        selection: { kind: 'new_worktree', source: { kind: 'original' } },
        logicalInvocationRecordId: 'producer',
        deps: {
          ...git,
          persistCreationIntent: async (intent) => { creationIntent = intent; },
        },
      });
      if (!prepared.ok) throw new Error(`Could not prepare producer worktree: ${prepared.code}`);
      if (!creationIntent) throw new Error('Producer worktree did not record its creation intent');
      const cwd = prepared.workspace.checkoutRootPath;
      await writeFile(join(cwd, 'producer.txt'), 'producer output\n');
      await execFileAsync('git', ['add', 'producer.txt'], { cwd });
      await execFileAsync('git', [
        '-c', 'user.name=Workflow Test', '-c', 'user.email=workflow-test@example.invalid',
        'commit', '-m', 'test: commit producer output',
      ], { cwd });
      const producerRevision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim();
      const source = { descriptor: prepared.workspace, creationIntent };
      const fork = await resolveWorkflowWorkspace({
        ...shared,
        selection: { kind: 'new_worktree', source: kind === 'step'
          ? { kind, producer: { blockId: 'producer', scope: { kind: 'current' } } }
          : { kind } },
        logicalInvocationRecordId: 'consumer',
        workflowWorkspace: kind === 'workflow' ? source : undefined,
        deps: { ...git, resolveProducerWorkspace: async () => source },
      });
      if (!fork.ok) throw new Error(`Could not fork producer worktree: ${fork.code}`);
      expect((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: fork.workspace.checkoutRootPath })).stdout.trim())
        .toBe(producerRevision);
      expect(await readFile(join(fork.workspace.checkoutRootPath, 'producer.txt'), 'utf8')).toBe('producer output\n');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('opens the exact experiment comparison in the Project after both Workflow checkouts are removed', async () => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    const projectWorkspace = { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root };
    async function build(logicalInvocationRecordId: string, baseRevision: string, content: string) {
      const result = await resolveWorkflowWorkspace({
        selection: {
          kind: 'new_worktree',
          source: { kind: 'original' },
          baseRevision: {
            kind: 'result',
            producer: { blockId: 'what-counts-now', scope: { kind: 'current' } },
            path: ['baseRevision'],
            optional: true,
          },
        },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace,
        originalCommittedRevision: fixture.revision,
        runId: 'experiment',
        logicalInvocationRecordId,
        deps: { ...git, resolveBaseRevision: async () => baseRevision },
      });
      if (!result.ok) throw new Error(`Could not materialize experiment builder: ${result.code}`);
      const cwd = result.workspace.checkoutRootPath;
      const path = 'packages/app/index.ts';
      await writeFile(join(cwd, path), content);
      await execFileAsync('git', ['add', '--', path], { cwd });
      await execFileAsync('git', [
        '-c', 'user.name=Workflow Test', '-c', 'user.email=workflow-test@example.invalid',
        'commit', '-m', logicalInvocationRecordId,
      ], { cwd });
      const revision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim();
      return { cwd, revision };
    }

    try {
      const base = await build('first-try', fixture.revision, 'export const fixture = 1;\n');
      const head = await build('second-try', base.revision, 'export const fixture = 2;\n');
      for (const { cwd, revision } of [head, base]) {
        await execFileAsync('git', ['worktree', 'remove', cwd], { cwd: fixture.root });
        await expect(stat(cwd)).rejects.toMatchObject({ code: 'ENOENT' });
        const refs = await execFileAsync('git', [
          'for-each-ref', '--format=%(refname)', '--points-at', revision, 'refs/heads',
        ], { cwd: fixture.root });
        expect(refs.stdout.trim()).toMatch(/^refs\/heads\//);
      }
      await runWithScmAccountScope('experiment-review', () => git.runWithRuntime(async () => {
        const cwd = fixture.projectDirectory;
        const source = { kind: 'revisionRange' as const, baseOid: base.revision, headOid: head.revision };
        const { comparison } = await captureScmComparison({ cwd, source });
        try {
          expect(comparison).toMatchObject({
            source,
            endpoints: { before: base.revision, after: head.revision },
            inventory: { files: [expect.objectContaining({ path: 'packages/app/index.ts' })] },
          });
        } finally {
          await deleteCapturedScmComparison({ cwd, comparisonId: comparison.id });
        }
      }));
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each(['/participant-only/repo', 'C:\\Users\\participant\\repo'])
  ('retains an authorized remote Session cwd without coordinator filesystem inspection (%s)', async directory => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const runId = 'remote-participant';
    const key = workflowInvocationKey({ runId, blockId: 'opinion', scope: [], attempt: 0 });
    const invocation = await store.ensureIntent({ key, recordId: 'opinion-record', runId, blockId: 'opinion',
      blockKind: 'step', path: { blockId: 'opinion', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { workspace: { kind: 'new_worktree', source: { kind: 'workflow' } } }, blocks: [] };
    const localFilesystem = async (): Promise<never> => { throw new Error('Remote Session paths must not reach the coordinator filesystem'); };
    const resolve = createCoordinatorWorkspaceResolver({ store, projectWorkspace: project, scm: {
      inspectLocation: localFilesystem, verifyRecordedWorkspace: localFilesystem,
      inspectCommittedRevision: localFilesystem, realizeWorktree: localFilesystem,
    } });
    const conversationWorkspace = { machineId: 'participant-machine', directory };
    const request = { runId, definition, step: { id: 'opinion' }, invocation, scope: [],
      producerBinding: noProducerBinding, conversationWorkspace, useConversationWorkspace: true,
      conversationBinding: { kind: 'existing_session' as const, sessionId: 'participant', machineId: conversationWorkspace.machineId } };
    const expected = { ok: true, workspace: { ...conversationWorkspace, checkoutRootPath: directory } };
    expect(await resolve(request)).toEqual(expected);
    const recorded = await store.read(key);
    if (!recorded) throw new Error('Missing retained Session workspace');
    expect(recorded.workspace?.descriptor).toEqual(expected.workspace);
    expect(await resolve({ ...request, invocation: recorded })).toEqual(expected);
    expect(await resolve({ ...request, invocation: recorded, conversationWorkspace: { ...conversationWorkspace, machineId: 'another-machine' } }))
      .toEqual({ ok: false, code: 'conversation_workspace_mismatch' });
    expect(await resolve({ ...request, step: { id: 'opinion', execution: { workspace: { kind: 'new_worktree', source: { kind: 'workflow' } } } } }))
      .toEqual({ ok: false, code: 'conversation_workspace_mismatch' });
    expect(await resolveWorkflowWorkspace({ selection: { kind: 'inherit' }, defaultSelection: { kind: 'project_checkout' },
      projectWorkspace: project, inheritedWorkspace: { descriptor: expected.workspace }, runId, logicalInvocationRecordId: 'unbound', deps: {} }))
      .toEqual({ ok: false, code: 'workspace_conflict' });
  });

  it('records a fresh Session destination before dispatch and preserves it when reclaimed', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const runId = 'fresh-remote-session';
    const key = workflowInvocationKey({ runId, blockId: 'worker', scope: [], attempt: 0 });
    const invocation = await store.ensureIntent({ key, recordId: 'worker-record', runId, blockId: 'worker',
      blockKind: 'step', path: { blockId: 'worker', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [] };
    const resolve = createCoordinatorWorkspaceResolver({ store, projectWorkspace: project, scm: {
      verifyRecordedWorkspace: async workspace => workspace.machineId === project.machineId ? 'available' : 'missing',
    } });
    const freshSessionWorkspace = { machineId: 'pool-machine', directory: '/pool/work' };
    const request = { runId, definition, step: { id: 'worker' }, invocation, scope: [],
      producerBinding: noProducerBinding, freshSessionWorkspace };
    const expected = { ok: true, workspace: { ...freshSessionWorkspace, checkoutRootPath: '/pool/work' } };
    expect(await resolve(request)).toEqual(expected);
    const recorded = await store.read(key);
    if (!recorded) throw new Error('Missing retained remote Session workspace');
    expect(recorded.workspace).toEqual({ descriptor: expected.workspace, sessionCreationKey: 'workflow:fresh-remote-session:worker-record' });
    expect(await resolve({ ...request, invocation: recorded, freshSessionWorkspace: undefined })).toEqual(expected);
  });

  it('refuses a selected base revision absent from the Git checkout before creating a worktree', async () => {
    const fixture = await createTemporaryGitProject();
    try {
      const scm = createGitWorkflowWorkspaceTestDependencies();
      const namesBefore = (await readdir(fixture.root)).sort();
      const worktreesBefore = (await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout;
      const unavailableRevision = 'e'.repeat(fixture.revision.length);

      await expect(resolveWorkflowWorkspace({
        selection: {
          kind: 'new_worktree',
          source: { kind: 'original' },
          baseRevision: {
            kind: 'result',
            producer: { blockId: 'selected-version', scope: { kind: 'current' } },
            path: ['revision'],
          },
        },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace: { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root },
        originalCommittedRevision: fixture.revision,
        runId: 'confirmed-workspace',
        logicalInvocationRecordId: 'confirmation',
        deps: { ...scm, resolveBaseRevision: async () => unavailableRevision },
      })).resolves.toEqual({ ok: false, code: 'committed_revision_unavailable' });
      expect((await readdir(fixture.root)).sort()).toEqual(namesBefore);
      expect((await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout)
        .toBe(worktreesBefore);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('starts a saved named worktree in two scheduled occurrences with separate Git checkouts', async () => {
    const fixture = await createTemporaryGitProject();
    const scm = createGitWorkflowWorkspaceTestDependencies();
    const machineId = 'machine-1';
    const automationId = 'daily-automation';
    const triggerId = 'daily-trigger';
    try {
      const converted = convertLegacyAutomationRecipeToInlineWorkflowV1({ machineId, legacyTemplate: {
        targetType: 'new_session',
        template: { directory: fixture.projectDirectory, agent: 'claude', prompt: 'Check the project',
          checkoutCreationDraft: { kind: 'git_worktree', displayName: 'daily-check', baseRef: 'main' } },
      } });
      if (converted.kind !== 'available') throw new Error(converted.reason);
      const { definition, executionTarget } = converted;
      const prepared = await prepareWorkflowAcceptedWorkspaceTarget({ definition,
        projectTarget: { machineId, directory: converted.project.directory }, inspectLocation: scm.inspectLocation });
      if (!prepared.ok) throw new Error(prepared.code);
      const start = async (runId: string, scheduledFor: number) => {
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
          occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }),
          occurredAt: scheduledFor, evidence: { scheduledFor } });
        const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
          context: { source: { kind: 'automation', automationId }, actionCaller: { kind: 'automationRun', runId, automationId, cause },
            inputs: {}, machineId, executionTarget, workspaceTarget: prepared.workspaceTarget,
            origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
          admission: { kind: 'trigger', workDepth: 0, admitLeaf: async () => ({ ok: true, stamped: { workDepth: 1 } }) },
          effects: { resolveTargetAvailability: async () => true } });
        if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
        expect(accepted.snapshot.startedBy).toBe('trigger');
        const { workspaceTarget } = accepted.snapshot;
        const store = createInMemoryWorkflowCoordinatorStore();
        // This is the root row supplied by the Home's accepted-Run response.
        const root = { blockId: '$root', scope: [] };
        const rootKey = workflowInvocationKey({ runId, ...root, attempt: 0 });
        const rootId = `${runId}-root`;
        await store.ensureIntent({ key: rootKey, recordId: rootId, runId,
          blockId: root.blockId, blockKind: 'root', path: root,
          attempt: 0, acceptedAtMs: scheduledFor, lifecycle: 'running' });
        let checkout: WorkflowWorkspaceDescriptor | undefined;
        const coordinator = createWorkflowCoordinator({ store, rootInvocationRecordId: rootId, resolveWorkspace: createCoordinatorWorkspaceResolver({
          store, projectWorkspace: workspaceTarget.project, originalCommittedRevision: workspaceTarget.originalCommittedRevision, scm,
        }), executeStep: async params => {
          checkout = params.workspace;
          await params.beforeInputAdmission();
          await params.onInputAccepted({ kind: 'session', sessionId: runId, localInputId: 'schedule-input' });
          return { kind: 'completed', result: 'done' };
        } });
        await expect(coordinator.run({ ...accepted.snapshot, runId, automationCause: cause })).resolves.toEqual({ state: 'succeeded' });
        if (!checkout?.checkout) throw new Error('Scheduled Run had no Git checkout');
        return { branchName: checkout.checkout.branchName, path: checkout.checkoutRootPath };
      };
      const first = await start('daily-first', 1_714_000_000_000);
      expect(first).toEqual({ branchName: 'daily-check', path: join(fixture.root, '.dev', 'worktree', 'daily-check') });
      const edits = join(first.path, 'daily-edits.txt');
      await writeFile(edits, 'first occurrence edits');
      const next = await start('daily-second', 1_714_000_060_000);
      expect(next.branchName).toMatch(/^daily-check-[a-f0-9]{8}$/);
      expect(next.path).toBe(join(fixture.root, '.dev', 'worktree', next.branchName));
      expect(await scm.inspectCommittedRevision(next.path)).toBe(fixture.revision);
      await expect(readFile(join(next.path, 'daily-edits.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(edits, 'utf8')).toBe('first occurrence edits');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('keeps the chosen name and base ref, and gives every Run its own worktree that a Retry finds again', async () => {
    const fixture = await createTemporaryGitProject();
    try {
      const git = createGitWorkflowWorkspaceTestDependencies();
      const request = {
        selection: { kind: 'new_worktree' as const, source: { kind: 'workflow' as const }, displayName: 'daily-check', baseRef: 'main' },
        defaultSelection: { kind: 'project_checkout' as const },
        projectWorkspace: { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root },
        logicalInvocationRecordId: 'prompt',
      };
      let intent: WorkflowWorkspaceCreationIntent | undefined;
      const result = await resolveWorkflowWorkspace({
        ...request, runId: 'monday', deps: { ...git, persistCreationIntent: async value => { intent = value; } },
      });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.code);
      const unsaved = join(result.workspace.checkoutRootPath, 'monday.txt');
      await writeFile(unsaved, 'not committed');
      expect(result.workspace.checkout?.branchName).toBe('daily-check');
      const mondayIntent = intent!;
      const tuesday = await resolveWorkflowWorkspace({
        ...request, runId: 'tuesday', deps: { ...git, persistCreationIntent: async value => { intent = value; } },
      });
      if (!tuesday.ok) throw new Error(tuesday.code);
      expect(tuesday.workspace.checkoutRootPath).not.toBe(result.workspace.checkoutRootPath);
      await expect(readFile(join(tuesday.workspace.checkoutRootPath, 'monday.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
      const retry = await resolveWorkflowWorkspace({ ...request, runId: 'monday',
        recorded: { creationIntent: mondayIntent, workspace: result.workspace }, deps: git });
      expect(retry).toMatchObject({ ok: true, workspace: { checkoutRootPath: result.workspace.checkoutRootPath } });
      const fallbackRetry = await resolveWorkflowWorkspace({ ...request, runId: 'tuesday', recorded: { creationIntent: intent! }, deps: git });
      expect(fallbackRetry).toEqual(tuesday);
      expect(await readFile(unsaved, 'utf8')).toBe('not committed');
      expect(intent).toMatchObject({ displayName: expect.stringMatching(/^daily-check-[a-z0-9]+$/u), baseRef: 'main' });
      expect((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: result.workspace.checkoutRootPath })).stdout.trim())
        .toBe(fixture.revision);
      expect((await execFileAsync('git', ['status', '--short', '--', 'README.md', 'untracked.txt', 'packages/app/index.ts'], { cwd: fixture.root })).stdout)
        .toBe(fixture.dirtyStatus);
      expect((await execFileAsync('git', ['show', ':README.md'], { cwd: fixture.root })).stdout).toBe('staged\n');
      expect(await readFile(join(fixture.root, 'README.md'), 'utf8')).toBe('unstaged-after-staged\n');
      expect(await readFile(join(fixture.root, 'untracked.txt'), 'utf8')).toBe('untracked\n');
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('finds original-revision workspace selections through deeply nested authored blocks', async () => {
    let block: WorkflowBlock = { kind: 'wait', id: 'original',
      document: { text: 'Continue', references: [], attachments: [] },
      execution: { workspace: { kind: 'new_worktree', source: { kind: 'original' } } } };
    for (let depth = 0; depth < 12_000; depth += 1) {
      block = { kind: 'if', id: `branch-${depth}`,
        when: { kind: 'exists', value: { kind: 'literal', value: true } },
        then: [block], otherwise: [] };
    }
    const prepare = (committedRevision?: string) => prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: '/repo' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [block] },
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: '/repo', ...(committedRevision ? { committedRevision } : {}) } }),
    });
    await expect(prepare()).resolves.toEqual({ ok: false, code: 'committed_revision_unavailable' });
    await expect(prepare('a'.repeat(40))).resolves.toMatchObject({ ok: true,
      workspaceTarget: { originalCommittedRevision: 'a'.repeat(40) },
    });
  });
  it.each<Extract<WorkflowBlock, { kind: 'action' | 'wait' | 'workflow' }>>([
    { kind: 'action', id: 'action', actionId: 'session.goal.set', input: {} },
    { kind: 'wait', id: 'wait', document: { text: 'Continue', references: [], attachments: [] } },
    { kind: 'workflow', id: 'workflow', workflowRef: 'builtin:child', input: {} },
  ])('prepares the authored $kind workspace without treating the leaf as a Loop', async (leaf) => {
    const prepare = (block: typeof leaf, committedRevision?: string) => prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: '/repo' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [block] },
      // Filesystem existence and SCM inspection are the genuine boundaries.
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: '/repo', ...(committedRevision ? { committedRevision } : {}) } }),
    });
    await expect(prepare(leaf)).resolves.toEqual({ ok: true,
      workspaceTarget: { project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } },
    });
    const authoredOriginal = { ...leaf, execution: { workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } } } };
    await expect(prepare(authoredOriginal)).resolves.toEqual({ ok: false, code: 'committed_revision_unavailable' });
    await expect(prepare(authoredOriginal, 'a'.repeat(40))).resolves.toMatchObject({ ok: true,
      workspaceTarget: { originalCommittedRevision: 'a'.repeat(40) },
    });
  });

  it('carries generated producer provenance through dirty reuse, committed fork and recorded rejoin', async () => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const projectWorkspace = { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root };
      const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [] };
      const producer = { blockId: 'a', scope: { kind: 'current' as const } };
      const invocation = async (id: string) => {
        const key = workflowInvocationKey({ runId: 'run-pair', blockId: id, scope: [], attempt: 0 });
        return await store.ensureIntent({ key, recordId: `inv-${id}`, runId: 'run-pair', blockId: id,
          blockKind: 'step', path: { blockId: id, scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
      };
      const step = (id: string, workspace: Parameters<typeof resolveWorkflowWorkspace>[0]['selection']) => ({
        kind: 'step' as const, id, document: { text: id, references: [], attachments: [] }, input: [],
        result: { kind: 'text' as const }, execution: { workspace },
      });
      const resolve = createCoordinatorWorkspaceResolver({ store, projectWorkspace, scm: git });
      const a = await invocation('a');
      const created = await resolve({ runId: 'run-pair', definition, step: step('a', { kind: 'new_worktree', source: { kind: 'workflow' } }), invocation: a, scope: [], producerBinding: noProducerBinding });
      if (!created.ok) throw new Error(created.code);
      await writeFile(join(created.workspace.checkoutRootPath, 'README.md'), 'committed A\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: created.workspace.checkoutRootPath });
      await execFileAsync('git', ['-c', 'user.name=Workflow Test', '-c', 'user.email=workflow-test@example.invalid', 'commit', '-m', 'test: advance producer'], { cwd: created.workspace.checkoutRootPath });
      const sourceRevision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: created.workspace.checkoutRootPath })).stdout.trim();
      await writeFile(join(created.workspace.checkoutRootPath, 'README.md'), 'staged A\n');
      await execFileAsync('git', ['add', 'README.md'], { cwd: created.workspace.checkoutRootPath });
      await writeFile(join(created.workspace.checkoutRootPath, 'README.md'), 'unstaged A\n');
      await writeFile(join(created.workspace.checkoutRootPath, 'untracked-A.txt'), 'untracked A\n');
      const userPaths = ['README.md', 'untracked-A.txt'];
      const dirtyStatus = (await execFileAsync('git', ['status', '--short', '--', ...userPaths], { cwd: created.workspace.checkoutRootPath })).stdout;
      const stagedDiff = (await execFileAsync('git', ['diff', '--cached'], { cwd: created.workspace.checkoutRootPath })).stdout;
      const unstagedDiff = (await execFileAsync('git', ['diff'], { cwd: created.workspace.checkoutRootPath })).stdout;
      const producerBinding = { resolve: async () => await store.read(a.key) };
      const b = await invocation('b');
      const reused = await resolve({ runId: 'run-pair', definition, step: step('b', { kind: 'from_step', producer }), invocation: b, scope: [], producerBinding });
      expect(reused).toMatchObject({ ok: true, workspace: { directory: created.workspace.directory, sourceInvocation: { invocationRecordId: a.recordId } } });
      if (!reused.ok) throw new Error(reused.code);
      expect(store.records.get(b.key)?.workspace?.creationIntent).toEqual(store.records.get(a.key)?.workspace?.creationIntent);
      expect(await readFile(join(reused.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('unstaged A\n');
      expect(await readFile(join(reused.workspace.checkoutRootPath, 'untracked-A.txt'), 'utf8')).toBe('untracked A\n');
      const d = await invocation('d');
      const sessionBound = await resolve({
        runId: 'run-pair', definition,
        step: { ...step('d', { kind: 'inherit' }), execution: { conversation: { kind: 'from_step', producer } } },
        invocation: d, scope: [], producerBinding, useConversationWorkspace: true,
        conversationWorkspace: { machineId: 'machine-1', directory: created.workspace.directory },
      });
      expect(sessionBound).toEqual(reused);
      expect(store.records.get(d.key)?.workspace).toEqual(store.records.get(b.key)?.workspace);
      const c = await invocation('c');
      const forked = await resolve({ runId: 'run-pair', definition, step: step('c', { kind: 'new_worktree', source: { kind: 'step', producer } }), invocation: c, scope: [], producerBinding });
      expect(forked).toMatchObject({ ok: true, workspace: { sourceInvocation: { invocationRecordId: a.recordId } } });
      if (!forked.ok) throw new Error(forked.code);
      expect(await readFile(join(forked.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('committed A\n');
      await expect(readFile(join(forked.workspace.checkoutRootPath, 'untracked-A.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(store.records.get(c.key)?.workspace?.creationIntent?.baseRef).toBe(sourceRevision);
      const reopened = createInMemoryWorkflowCoordinatorStore();
      for (const record of store.records.values()) await reopened.ensureIntent({ ...record, blockKind: 'step' });
      const worktreesBeforeRejoin = (await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout;
      const rejoin = createCoordinatorWorkspaceResolver({ store: reopened, projectWorkspace, scm: git });
      for (const target of [b, c, d]) {
        const recorded = await reopened.read(target.key);
        if (!recorded) throw new Error('Missing recorded test row');
        const result = await rejoin({ runId: 'run-pair', definition, step: step(target.blockId, { kind: 'from_step', producer }), invocation: recorded, scope: [], producerBinding });
        expect(result).toEqual({ ok: true, workspace: recorded.workspace?.descriptor });
      }
      expect((await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout).toBe(worktreesBeforeRejoin);
      // SCM places a fork under the producer's .dev directory. Preserve the
      // user's work rather than requiring the generated directory to be absent.
      expect((await execFileAsync('git', ['status', '--short', '--', ...userPaths], { cwd: created.workspace.checkoutRootPath })).stdout).toBe(dirtyStatus);
      expect((await execFileAsync('git', ['diff', '--cached'], { cwd: created.workspace.checkoutRootPath })).stdout).toBe(stagedDiff);
      expect((await execFileAsync('git', ['diff'], { cwd: created.workspace.checkoutRootPath })).stdout).toBe(unstagedDiff);
      expect(await readFile(join(created.workspace.checkoutRootPath, 'untracked-A.txt'), 'utf8')).toBe('untracked A\n');
      await rm(forked.workspace.checkoutRootPath, { recursive: true, force: true });
      const missing = await reopened.read(c.key);
      if (!missing) throw new Error('Missing recorded test row');
      expect(await rejoin({ runId: 'run-pair', definition, step: step('c', { kind: 'from_step', producer }), invocation: missing, scope: [], producerBinding })).toEqual({ ok: false, code: 'workspace_unavailable' });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each([
    { kind: 'machine', target: { serverId: 'server-1', machineId: 'machine-1' } },
    { kind: 'machine', target: { serverId: 'server-1', machineId: 'machine-1' }, configuredSandbox: {
      kind: 'sandbox', configuredSandboxId: 'development', lifecycle: 'shared-kept',
      provisioner: { pluginId: 'happier.machine.test', localId: 'sandbox' }, presetId: 'development',
    } },
    { kind: 'preset', homeId: 'home-1', presetId: 'cloud-development' },
  ] as const)('retains saved Session placement in the accepted Workflow host context ($kind)', async sessionPlacement => {
    const selected = { machineId: 'machine-1', directory: '/repo', sessionPlacement };
    const prepared = await prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: WorkflowProjectTargetV1Schema.parse(selected), definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      pathIsDirectory: async () => true, inspectLocation: async () => null,
    });
    expect(prepared).toEqual({ ok: true, workspaceTarget: {
      project: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' }, sessionPlacement,
    } });
    if (prepared.ok) expect(WorkflowAcceptedWorkspaceTargetV1Schema.parse(prepared.workspaceTarget)).toEqual(prepared.workspaceTarget);
  });

  it('freezes the authored repository and branch for a source-less preset Workflow child', async () => {
    const projectFiles = { kind: 'git_clone' as const, source: { provider: {
      id: 'happier.scm.forge.github/github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com',
    }, repository: { nameWithOwner: 'acme/web' }, protocol: 'https' as const }, branch: 'release' };
    const sessionPlacement = { kind: 'preset' as const, homeId: 'home-1', presetId: 'cloud', projectFiles };
    const prepared = await prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: WorkflowProjectTargetV1Schema.parse({ machineId: 'controller', directory: '~', sessionPlacement }),
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      env: { HOME: '/controller/home' }, platform: 'linux', pathIsDirectory: async () => true,
      inspectLocation: async () => null,
    });
    expect(prepared).toMatchObject({ ok: true, workspaceTarget: { projectFiles,
      project: { machineId: 'controller', directory: '/controller/home' } } });
    if (prepared.ok) expect(WorkflowAcceptedWorkspaceTargetV1Schema.parse(prepared.workspaceTarget)).toEqual(prepared.workspaceTarget);
  });

  it.each([
    { name: 'an Agent without a folder', block: 'agent', expected: '/srv/requester' },
    { name: 'an Agent where nobody has their own user', block: 'agent', shared: true, expected: '/home/daemon' },
    { name: 'an Agent in a folder of the computer', block: 'agent', directory: '~/web', expected: '/home/daemon/web' },
    { name: 'an Agent in the home, chosen by path', block: 'agent', directory: '/home/daemon', expected: '/home/daemon' },
    { name: 'an Agent in the empty directory made for it', block: 'agent', directory: '/made', withoutFolder: true, expected: '/srv/requester' },
    { name: 'the same where nobody has their own user', block: 'agent', directory: '/made', withoutFolder: true, shared: true, expected: '/made' },
    { name: 'a command without a folder', block: 'command', expected: '/srv/requester' },
    { name: 'a message, which needs no user', block: 'message', expected: '/home/daemon' },
  ] as const)('works where the requester can work: $name', async row => {
    const asked: string[] = [];
    const blocks = { agent: [{ kind: 'step', id: 'work' }], command: [{ kind: 'action', id: 'work', actionId: 'machines.command.run', input: {} }],
      message: [{ kind: 'action', id: 'work', actionId: 'session.message.send', input: {} }] }[row.block] as unknown as WorkflowBlock[];
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: ('directory' in row ? row.directory : undefined) ?? '~' },
      withoutFolder: 'withoutFolder' in row,
      definition: { version: 1, inputs: [], defaults: {}, blocks },
      env: { HOME: '/home/daemon' }, platform: 'linux', pathIsDirectory: async () => true, inspectLocation: async () => null,
      resolveRequesterFolder: async work => { asked.push(work); return 'shared' in row ? undefined : '/srv/requester'; },
    })).resolves.toMatchObject({ ok: true, workspaceTarget: { project: { directory: row.expected, checkoutRootPath: row.expected } } });
    expect(asked).toEqual('directory' in row && !('withoutFolder' in row) || row.block === 'message' ? [] : [row.block]);
  });

  it('says why when the requester\'s user is not ready', async () => {
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: '~' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'work' }] as unknown as WorkflowBlock[] },
      env: { HOME: '/home/daemon' }, platform: 'linux', pathIsDirectory: async () => true, inspectLocation: async () => null,
      resolveRequesterFolder: async () => { throw Object.assign(new Error('not ready'), { code: 'agent_isolation_unavailable' }); },
    })).resolves.toEqual({ ok: false, code: 'agent_isolation_unavailable' });
  });

  it('brings no repository to the requester\'s folder when nobody chose one', async () => {
    const prepare = (projectFiles: Record<string, unknown>) => prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: '~',
        sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'cloud', projectFiles } as never },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'work' }] as unknown as WorkflowBlock[] },
      env: { HOME: '/home/daemon' }, platform: 'linux', pathIsDirectory: async () => true, inspectLocation: async () => null,
      resolveRequesterFolder: async () => '/srv/requester',
    });
    await expect(prepare({ kind: 'git_clone' })).resolves.toMatchObject({ ok: true, workspaceTarget: { projectFiles: { kind: 'none' } } });
    const chosen = { kind: 'git_clone', source: { chosen: true }, branch: 'main' };
    await expect(prepare(chosen)).resolves.toMatchObject({ ok: true, workspaceTarget: { projectFiles: chosen } });
  });

  it.each(['missing', 'admission_unavailable', 'managed_target_access_unavailable'] as const)(
    'refuses an admitted in-place address when guest custody is %s before reading files', async denial => {
    const workspace = {
      v: 2, kind: 'managed', serverId: 'server-1', workspaceId: 'guest-ref', managedId: 'guest-id',
      controller: { machineId: 'machine-1', installationId: 'controller-installation' }, rootPath: '/repo',
    } as const;
    const pathIsDirectory = vi.fn(async () => true);
    const inspectLocation = vi.fn(async () => ({ inspection: { rootPath: workspace.rootPath } }));
    const result = await prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: workspace.rootPath,
        sessionPlacement: { kind: 'in_place', workspace } },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      currentServerId: workspace.serverId, accountId: 'requester-account',
      resolveWorkspaceRef: () => ({
        v: 2, kind: 'managed', serverId: workspace.serverId, id: workspace.workspaceId,
        managedId: workspace.managedId, controller: workspace.controller, rootPath: workspace.rootPath,
        createdAtMs: 1,
      }),
      restoreManagedWorkspaceSource: async () => {
        if (denial === 'missing') return null;
        throw Object.assign(new Error(denial), { code: denial });
      },
      pathIsDirectory, inspectLocation,
    });
    expect(result).toEqual({ ok: false, code: 'workspace_unavailable' });
    expect(pathIsDirectory).not.toHaveBeenCalled();
    expect(inspectLocation).not.toHaveBeenCalled();
  });

  it('refuses in-place placement for a detached Run before opening the admitted workspace', async () => {
    const restoreManagedWorkspaceSource = vi.fn(async () => null);
    const workspace = {
      v: 2, kind: 'managed', serverId: 'server-1', workspaceId: 'guest-ref', managedId: 'guest-id',
      controller: { machineId: 'machine-1', installationId: 'controller-installation' }, rootPath: '/repo',
    } as const;
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: workspace.rootPath,
        sessionPlacement: { kind: 'in_place', workspace } },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      executionTargetKind: 'detached_run', currentServerId: workspace.serverId, accountId: 'requester-account',
      resolveWorkspaceRef: () => ({
        v: 2, kind: 'managed', serverId: workspace.serverId, id: workspace.workspaceId,
        managedId: workspace.managedId, controller: workspace.controller, rootPath: workspace.rootPath,
        createdAtMs: 1,
      }),
      restoreManagedWorkspaceSource,
    })).resolves.toEqual({ ok: false, code: 'workflow_in_place_not_available' });
    expect(restoreManagedWorkspaceSource).not.toHaveBeenCalled();
  });

  it.each(['defaults', 'end cleanup'] as const)('freezes the original committed revision before admission from %s', async (source) => {
    const workspace = { kind: 'new_worktree', source: { kind: 'original' } } as const;
    const inspectLocation = vi.fn(async () => ({
      inspection: {
        rootPath: '/repo',
        committedRevision: 'a'.repeat(40),
      },
    }));
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: '/repo/packages/app', workspaceRefId: 'workspace-1' },
      definition: {
        version: 1,
        inputs: [],
        defaults: source === 'defaults' ? { workspace } : {},
        blocks: [],
        ...(source === 'end cleanup' ? { alwaysAtEnd: [{ kind: 'step', id: 'cleanup',
          document: { text: 'Cleanup', references: [], attachments: [] }, input: [], result: { kind: 'text' },
          execution: { workspace } }] } : {}),
      },
      pathIsDirectory: async () => true,
      inspectLocation,
      currentServerId: 'server-1',
      resolveWorkspaceRef: () => ({
        id: 'workspace-1', serverId: 'server-1', machineId: 'machine-1', rootPath: '/repo', createdAtMs: 1,
      }),
    })).resolves.toEqual({
      ok: true,
      workspaceTarget: {
        project,
        originalCommittedRevision: 'a'.repeat(40),
      },
    });
    expect(inspectLocation).toHaveBeenCalledWith({ candidatePath: '/repo/packages/app' });
  });

  it('prepares an accepted plain directory for a first Wait-only Run without a Session or repository', async () => {
    const root = await mkdtemp(join(tmpdir(), 'workflow-plain-start-'));
    try {
      const directory = join(root, 'nested');
      await mkdir(directory);
      const scm = createGitWorkflowWorkspaceTestDependencies();
      const prepare = (selectedDirectory: string) => prepareWorkflowAcceptedWorkspaceTarget({
        projectTarget: { machineId: 'machine-1', directory: selectedDirectory, workspaceRefId: 'workspace-1' },
        definition: { version: 1, inputs: [], defaults: {}, blocks: [
          { kind: 'wait', id: 'review', document: { text: 'Wait', references: [], attachments: [] } },
        ] },
        currentServerId: 'server-1',
        resolveWorkspaceRef: () => ({ id: 'workspace-1', serverId: 'server-1', machineId: 'machine-1',
          rootPath: root, createdAtMs: 1 }),
        inspectLocation: scm.inspectLocation,
      });
      for (const selectedDirectory of [root, directory]) {
        await expect(prepare(selectedDirectory)).resolves.toEqual({ ok: true, workspaceTarget: { project: {
          machineId: 'machine-1', directory: selectedDirectory, checkoutRootPath: root, workspaceRefId: 'workspace-1',
        } } });
      }
      await expect(prepare(tmpdir())).resolves.toEqual({ ok: false, code: 'workspace_conflict' });
      await expect(prepare(join(root, 'missing'))).resolves.toEqual({ ok: false, code: 'workspace_unavailable' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('requires a committed revision only when the accepted workflow forks from original', async () => {
    const prepare = (definition: Parameters<typeof prepareWorkflowAcceptedWorkspaceTarget>[0]['definition']) => (
      prepareWorkflowAcceptedWorkspaceTarget({
        projectTarget: { machineId: 'machine-1', directory: '/repo/packages/app' },
        definition,
        pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }),
      })
    );

    await expect(prepare({
      version: 1,
      inputs: [],
      defaults: { workspace: { kind: 'new_worktree', source: { kind: 'original' } } },
      blocks: [],
    })).resolves.toEqual({ ok: false, code: 'committed_revision_unavailable' });

    await expect(prepare({
      version: 1,
      inputs: [],
      defaults: { workspace: { kind: 'project_checkout' } },
      blocks: [],
    })).resolves.toEqual({
      ok: true,
      workspaceTarget: {
        project: {
          machineId: 'machine-1',
          directory: '/repo/packages/app',
          checkoutRootPath: '/repo',
        },
      },
    });
  });

  it('rejects a stale Account workspace identity before accepting the project target', async () => {
    const inspectLocation = vi.fn(async () => ({
      inspection: { rootPath: '/repo', committedRevision: 'a'.repeat(40) },
    }));
    const resolveWorkspaceRef = vi.fn(() => ({
      id: 'workspace-1',
      serverId: 'server-1',
      machineId: 'machine-2',
      rootPath: '/repo',
      createdAtMs: 1,
    }));

    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: '/repo/packages/app', workspaceRefId: 'workspace-1' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      currentServerId: 'server-1',
      pathIsDirectory: async () => true,
      inspectLocation,
      resolveWorkspaceRef,
    })).resolves.toEqual({ ok: false, code: 'workspace_conflict' });
    expect(resolveWorkspaceRef).toHaveBeenCalledWith('workspace-1');
  });

  it('admits a repository start by the Machine and absolute checkout directory', async () => {
    const workspaceRef = { id: 'workspace-1', serverId: 'server-1', machineId: 'machine-1', rootPath: '/repo', createdAtMs: 1 };
    const input = {
      projectTarget: { machineId: 'machine-1', directory: '/repo/packages/app' },
      currentServerId: 'server-1',
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }),
      readRepositoryWorkspaceRefs: async () => [
        { ...workspaceRef, id: 'different-machine', machineId: 'machine-2' },
        workspaceRef,
      ],
      definition: { version: 1 as const, inputs: [], defaults: {}, blocks: [] },
    };

    await expect(prepareWorkflowAcceptedWorkspaceTarget(input)).resolves.toEqual({
      ok: true,
      workspaceTarget: { project: { ...input.projectTarget, checkoutRootPath: '/repo', workspaceRefId: 'workspace-1' } },
    });
    await expect(prepareWorkflowAcceptedWorkspaceTarget({ ...input,
      readRepositoryWorkspaceRefs: async () => [],
    })).resolves.toEqual({ ok: false, code: 'workspace_unavailable' });
  });

  it('rejects an Account workspace identity whose canonical root differs from the inspected checkout', async () => {
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: '/repo/packages/app', workspaceRefId: 'workspace-1' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      currentServerId: 'server-1',
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }),
      resolveWorkspaceRef: () => ({
        id: 'workspace-1', serverId: 'server-1', machineId: 'machine-1',
        rootPath: '/other-repo', createdAtMs: 1,
      }),
    })).resolves.toEqual({ ok: false, code: 'workspace_conflict' });
  });

  it.each([
    {
      name: 'Windows drive and mixed separators',
      platform: 'win32' as const,
      env: { USERPROFILE: 'C:\\Users\\alice' },
      directory: '~\\repo/packages\\app',
      rootPath: 'C:\\Users\\alice\\repo',
      expectedDirectory: 'C:\\Users\\alice\\repo\\packages\\app',
    },
    {
      name: 'Windows UNC path',
      platform: 'win32' as const,
      env: {},
      directory: '\\\\server\\share\\repo\\packages\\app',
      rootPath: '\\\\server\\share\\repo',
      expectedDirectory: '\\\\server\\share\\repo\\packages\\app',
    },
    {
      name: 'POSIX home-relative nested path',
      platform: 'darwin' as const,
      env: { HOME: '/Users/alice' },
      directory: '~/repo/packages/app',
      rootPath: '/Users/alice/repo',
      expectedDirectory: '/Users/alice/repo/packages/app',
    },
  ])('uses canonical target path handling for $name', async ({ platform, env, directory, rootPath, expectedDirectory }) => {
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      env: { ...env, NODE_ENV: 'test' },
      platform,
      pathIsDirectory: async (path) => path === expectedDirectory,
      inspectLocation: async ({ candidatePath }) => ({ inspection: { rootPath: candidatePath === expectedDirectory ? rootPath : '/wrong' } }),
    })).resolves.toEqual({
      ok: true,
      workspaceTarget: { project: { machineId: 'machine-1', directory: expectedDirectory, checkoutRootPath: rootPath } },
    });
  });

  it('does not treat a sibling-prefixed Windows home as the selected home', async () => {
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId: 'machine-1', directory: 'C:\\Users\\alice2\\repo' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      env: { NODE_ENV: 'test', USERPROFILE: 'C:\\Users\\alice' },
      platform: 'win32',
      pathIsDirectory: async (path) => path === 'C:\\Users\\alice2\\repo',
      inspectLocation: async () => ({ inspection: { rootPath: 'C:\\Users\\alice2\\repo' } }),
    })).resolves.toEqual({
      ok: true,
      workspaceTarget: { project: { machineId: 'machine-1', directory: 'C:\\Users\\alice2\\repo', checkoutRootPath: 'C:\\Users\\alice2\\repo' } },
    });
  });

  it('resolves inherit to the stable workflow default and from-step to the exact scoped invocation', async () => {
    const prior = { machineId: 'machine-1', directory: '/repo/.dev/worktree/a', checkoutRootPath: '/repo/.dev/worktree/a' };
    const resolveProducerWorkspace = vi.fn(async () => ({ descriptor: prior }));
    const deps = { resolveProducerWorkspace };

    await expect(resolveWorkflowWorkspace({ selection: { kind: 'inherit' }, defaultSelection: { kind: 'project_checkout' }, projectWorkspace: project, runId: 'run-1', logicalInvocationRecordId: 'inv-b', deps })).resolves.toEqual({ ok: true, workspace: project });
    await expect(resolveWorkflowWorkspace({ selection: { kind: 'from_step', producer: { blockId: 'a', scope: { kind: 'current' } } }, defaultSelection: { kind: 'project_checkout' }, projectWorkspace: project, runId: 'run-1', logicalInvocationRecordId: 'inv-b', deps })).resolves.toEqual({ ok: true, workspace: prior });
    expect(resolveProducerWorkspace).toHaveBeenCalledWith({ blockId: 'a', scope: { kind: 'current' } });
  });

  it('persists one revision-pinned creation intent before SCM materialization and rejoins it on retry', async () => {
    const persistCreationIntent = vi.fn(async (_intent: WorkflowWorkspaceCreationIntent) => undefined);
    const persistWorkspace = vi.fn(async () => undefined);
    const realizeWorktree = vi.fn(async () => ({ directory: '/repo/.dev/worktree/workflow-run-1-inv-a/packages/app', checkoutRootPath: '/repo/.dev/worktree/workflow-run-1-inv-a', branchName: 'workflow-run-1-inv-a' }));
    const deps = {
      inspectCommittedRevision: vi.fn(async () => 'a'.repeat(40)),
      realizeWorktree,
      persistCreationIntent,
      persistWorkspace,
    };
    const base = { selection: { kind: 'new_worktree', source: { kind: 'workflow' } } as const, defaultSelection: { kind: 'project_checkout' } as const, projectWorkspace: project, runId: 'run-1', logicalInvocationRecordId: 'inv-a', deps };

    const first = await resolveWorkflowWorkspace(base);
    expect(first.ok).toBe(true);
    expect(persistCreationIntent).toHaveBeenCalledBefore(realizeWorktree);
    expect(realizeWorktree).toHaveBeenCalledWith(expect.objectContaining({ baseRef: 'a'.repeat(40), displayName: 'workflow-run-1-inv-a' }));

    const recordedIntent = persistCreationIntent.mock.calls[0]![0];
    await resolveWorkflowWorkspace({ ...base, recorded: { creationIntent: recordedIntent } });
    expect(deps.inspectCommittedRevision).toHaveBeenCalledTimes(1);
    expect(realizeWorktree).toHaveBeenLastCalledWith(recordedIntent);
  });

  it('returns typed preflight and unavailable outcomes before filesystem effects', async () => {
    const realizeWorktree = vi.fn();
    await expect(resolveWorkflowWorkspace({
      selection: { kind: 'new_worktree', source: { kind: 'original' } }, defaultSelection: { kind: 'project_checkout' }, projectWorkspace: project,
      conversationWorkspace: { machineId: project.machineId, directory: '/other' }, runId: 'run-1', logicalInvocationRecordId: 'inv-a',
      deps: { realizeWorktree },
    })).resolves.toEqual({ ok: false, code: 'conversation_workspace_mismatch' });
    expect(realizeWorktree).not.toHaveBeenCalled();

    await expect(resolveWorkflowWorkspace({
      selection: { kind: 'inherit' }, defaultSelection: { kind: 'project_checkout' }, projectWorkspace: project, runId: 'run-1', logicalInvocationRecordId: 'inv-a',
      recorded: { workspace: project }, deps: { verifyRecordedWorkspace: async () => 'missing' },
    })).resolves.toEqual({ ok: false, code: 'workspace_unavailable' });

    const producer = { ...project, directory: '/worktrees/producer/packages/app', checkoutRootPath: '/worktrees/producer' };
    await expect(resolveWorkflowWorkspace({
      selection: { kind: 'from_step', producer: { blockId: 'a', scope: { kind: 'current' } } },
      defaultSelection: { kind: 'project_checkout' }, projectWorkspace: project,
      runId: 'run-1', logicalInvocationRecordId: 'inv-a',
      deps: {
        resolveProducerWorkspace: async () => ({ descriptor: producer }),
        verifyRecordedWorkspace: async (workspace) => workspace === producer ? 'conflict' : 'available',
      },
    })).resolves.toEqual({ ok: false, code: 'workspace_conflict' });

    await expect(resolveWorkflowWorkspace({
      selection: { kind: 'inherit' }, defaultSelection: { kind: 'project_checkout' }, projectWorkspace: project,
      runId: 'run-1', logicalInvocationRecordId: 'inv-a',
      deps: { verifyRecordedWorkspace: async () => 'missing' },
    })).resolves.toEqual({ ok: false, code: 'workspace_unavailable' });

    await expect(resolveWorkflowWorkspace({
      selection: { kind: 'inherit' }, defaultSelection: { kind: 'project_checkout' }, projectWorkspace: project,
      conversationWorkspace: { machineId: project.machineId, directory: '/other' }, runId: 'run-1', logicalInvocationRecordId: 'inv-a',
      recorded: { workspace: project }, deps: { verifyRecordedWorkspace: async () => 'available' },
    })).resolves.toEqual({ ok: false, code: 'conversation_workspace_mismatch' });
  });

  it('checks an accepted project against the current canonical SCM root before first use', async () => {
    await expect(verifyWorkflowWorkspaceCurrentness(project, {
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: '/different-checkout' } }),
    })).resolves.toBe('conflict');

    const ordinaryDirectory = { machineId: 'machine-1', directory: '/plain', checkoutRootPath: '/plain' };
    await expect(verifyWorkflowWorkspaceCurrentness(ordinaryDirectory, {
      pathIsDirectory: async () => true,
      inspectLocation: async () => null,
    })).resolves.toBe('available');
  });

  it('re-enters the admitted guest for a retained Workflow checkout instead of the same-path controller directory', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'workflow-retained-source-'));
    try {
      const controllerDirectory = join(scratch, 'controller');
      const guestDirectory = join(scratch, 'guest');
      await mkdir(controllerDirectory);
      const projectWorkspace = { ...project, directory: controllerDirectory, checkoutRootPath: controllerDirectory };
      const workspaceSource: WorkspaceSource = { ...currentWorkspaceSource(), kind: 'target', id: 'retained-guest',
        stat: (path) => stat(path === controllerDirectory ? guestDirectory : path) };
      const store = createInMemoryWorkflowCoordinatorStore();
      const runId = 'retained-guest-run';
      const key = workflowInvocationKey({ runId, blockId: 'inspect', scope: [], attempt: 0 });
      const invocation = await store.ensureIntent({ key, recordId: 'retained-guest-inspection', runId, blockId: 'inspect',
        blockKind: 'step', path: { blockId: 'inspect', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting',
        workspace: { descriptor: projectWorkspace } });
      const admitted = { workspaceSource };
      const resolve = createCoordinatorWorkspaceResolver({ store, projectWorkspace, ...admitted,
        scm: createGitWorkflowWorkspaceTestDependencies() });
      const request = { runId, definition: { version: 1 as const, inputs: [], defaults: {}, blocks: [] },
        step: { id: 'inspect' }, invocation, scope: [], producerBinding: { resolve: async () => { throw new Error('This step binds no producer'); } } };
      await expect(resolve(request)).resolves.toEqual({ ok: false, code: 'workspace_unavailable' });
      await mkdir(guestDirectory);
      await expect(resolve(request)).resolves.toEqual({ ok: true, workspace: projectWorkspace });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('binds exact producer scope and row-local creation progress through the coordinator store', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const sourceKey = workflowInvocationKey({ runId: 'run-1', blockId: 'a', scope: [], attempt: 0 });
    await store.ensureIntent({ key: sourceKey, recordId: 'inv-a', runId: 'run-1', blockId: 'a', blockKind: 'step', path: { blockId: 'a', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'completed', workspace: { descriptor: project } });
    const targetKey = workflowInvocationKey({ runId: 'run-1', blockId: 'b', scope: [], attempt: 0 });
    const target = await store.ensureIntent({ key: targetKey, recordId: 'inv-b', runId: 'run-1', blockId: 'b', blockKind: 'step', path: { blockId: 'b', scope: [] }, attempt: 0, acceptedAtMs: 2, lifecycle: 'admitting' });
    const resolver = createCoordinatorWorkspaceResolver({
      store,
      projectWorkspace: project,
      scm: { verifyRecordedWorkspace: async () => 'available' },
    });
    const result = await resolver({
      runId: 'run-1',
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      step: { id: 'b', execution: { workspace: { kind: 'from_step', producer: { blockId: 'a', scope: { kind: 'current' } } } } },
      invocation: target,
      scope: [],
      producerBinding: { resolve: async () => await store.read(sourceKey) },
    });
    expect(result).toEqual({ ok: true, workspace: { ...project, sourceInvocation: { producer: { blockId: 'a', scope: { kind: 'current' } }, invocationRecordId: 'inv-a' } } });
    expect(store.records.get(targetKey)?.workspace?.descriptor).toEqual(result.ok ? result.workspace : undefined);
  });

  it('uses the latest producer attempt instead of reopening attempt zero', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const oldWorkspace = { ...project, directory: '/repo-old', checkoutRootPath: '/repo-old' };
    for (const [attempt, descriptor] of [[0, oldWorkspace], [1, project]] as const) {
      const key = workflowInvocationKey({ runId: 'run-1', blockId: 'a', scope: [], attempt });
      await store.ensureIntent({ key, recordId: `inv-a-${attempt}`, runId: 'run-1', blockId: 'a', blockKind: 'step', path: { blockId: 'a', scope: [] }, attempt, acceptedAtMs: attempt, lifecycle: 'completed', workspace: { descriptor } });
    }
    const targetKey = workflowInvocationKey({ runId: 'run-1', blockId: 'b', scope: [], attempt: 0 });
    const target = await store.ensureIntent({ key: targetKey, recordId: 'inv-b', runId: 'run-1', blockId: 'b', blockKind: 'step', path: { blockId: 'b', scope: [] }, attempt: 0, acceptedAtMs: 2, lifecycle: 'admitting' });
    const resolver = createCoordinatorWorkspaceResolver({
      store,
      projectWorkspace: project,
      scm: { verifyRecordedWorkspace: async () => 'available' },
    });
    const result = await resolver({
      runId: 'run-1',
      definition: { version: 1, inputs: [], defaults: {}, blocks: [] },
      step: { id: 'b', execution: { workspace: { kind: 'from_step', producer: { blockId: 'a', scope: { kind: 'current' } } } } },
      invocation: target,
      scope: [],
      producerBinding: { resolve: async () => await store.read(workflowInvocationKey({ runId: 'run-1', blockId: 'a', scope: [], attempt: 1 })) },
    });
    expect(result).toEqual({ ok: true, workspace: { ...project, sourceInvocation: { producer: { blockId: 'a', scope: { kind: 'current' } }, invocationRecordId: 'inv-a-1' } } });
  });

  it('materializes one workflow-default worktree correspondence shared by inheriting steps', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const rootKey = workflowInvocationKey({ runId: 'run-1', blockId: '$root', scope: [], attempt: 0 });
    await store.ensureIntent({ key: rootKey, recordId: 'root-1', runId: 'run-1', blockId: '$root', blockKind: 'root', path: { blockId: '$root', scope: [] }, attempt: 0, acceptedAtMs: 0, lifecycle: 'running' });
    const realizeWorktree = vi.fn(async () => ({ directory: '/worktrees/shared/packages/app', checkoutRootPath: '/worktrees/shared', branchName: 'shared' }));
    const resolver = createCoordinatorWorkspaceResolver({
      store,
      projectWorkspace: project,
      originalCommittedRevision: 'a'.repeat(40),
      scm: { realizeWorktree, verifyRecordedWorkspace: async () => 'available' },
    });
    const definition = { version: 1 as const, inputs: [], defaults: { workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } } }, blocks: [] };
    const resolveStep = async (id: string) => {
      const key = workflowInvocationKey({ runId: 'run-1', blockId: id, scope: [], attempt: 0 });
      const invocation = await store.ensureIntent({ key, recordId: `inv-${id}`, runId: 'run-1', blockId: id, blockKind: 'step', path: { blockId: id, scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
      return await resolver({
        runId: 'run-1', definition,
        step: { id },
        invocation, scope: [], producerBinding: noProducerBinding,
      });
    };
    const first = await resolveStep('a');
    const second = await resolveStep('b');
    expect(first).toEqual(second);
    expect(realizeWorktree).toHaveBeenCalledTimes(1);
    expect(store.records.get(rootKey)?.workspace?.descriptor).toEqual(first.ok ? first.workspace : undefined);
    for (const id of ['a', 'b']) {
      const key = workflowInvocationKey({ runId: 'run-1', blockId: id, scope: [], attempt: 0 });
      expect(store.records.get(key)?.workspace).toEqual(store.records.get(rootKey)?.workspace);
    }
  });

  it('uses a continued session cwd for inherited workspace before materializing a workflow default', async () => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const key = workflowInvocationKey({ runId: 'run-session-cwd', blockId: 'bound', scope: [], attempt: 0 });
      const invocation = await store.ensureIntent({ key, recordId: 'bound', runId: 'run-session-cwd', blockId: 'bound',
        blockKind: 'step', path: { blockId: 'bound', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
      const resolver = createCoordinatorWorkspaceResolver({
        store, scm: git,
        projectWorkspace: { machineId: 'machine-1', directory: fixture.root, checkoutRootPath: fixture.root },
        originalCommittedRevision: fixture.revision,
      });
      const result = await resolver({
        runId: 'run-session-cwd',
        definition: { version: 1, inputs: [], defaults: { workspace: { kind: 'new_worktree', source: { kind: 'original' } } }, blocks: [] },
        step: { id: 'bound', execution: { conversation: { kind: 'existing_session', sessionId: 'existing', machineId: 'machine-1' } } },
        invocation, scope: [], producerBinding: noProducerBinding, useConversationWorkspace: true,
        conversationWorkspace: { machineId: 'machine-1', directory: fixture.projectDirectory },
      });
      expect(result).toEqual({ ok: true, workspace: { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: await realpath(fixture.root) } });
      expect(store.records.get(key)?.workspace?.descriptor).toEqual(result.ok ? result.workspace : undefined);
      expect((await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout.match(/^worktree /gm)).toHaveLength(1);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reuses and forks a generated workflow default with its real SCM provenance', async () => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const rootKey = workflowInvocationKey({ runId: 'run-default-pair', blockId: '$root', scope: [], attempt: 0 });
      await store.ensureIntent({ key: rootKey, recordId: 'default-root', runId: 'run-default-pair', blockId: '$root', blockKind: 'root', path: { blockId: '$root', scope: [] }, attempt: 0, acceptedAtMs: 0, lifecycle: 'running' });
      const resolve = createCoordinatorWorkspaceResolver({ store, scm: git, originalCommittedRevision: fixture.revision,
        projectWorkspace: { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root } });
      const definition = { version: 1 as const, inputs: [], defaults: { workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } } }, blocks: [] };
      const resolveStep = async (id: string, workspace?: Parameters<typeof resolveWorkflowWorkspace>[0]['selection']) => {
        const key = workflowInvocationKey({ runId: 'run-default-pair', blockId: id, scope: [], attempt: 0 });
        const invocation = await store.ensureIntent({ key, recordId: id, runId: 'run-default-pair', blockId: id, blockKind: 'step', path: { blockId: id, scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
        return await resolve({ runId: 'run-default-pair', definition, invocation, scope: [], producerBinding: noProducerBinding,
          step: { id, ...(workspace ? { execution: { workspace } } : {}) } });
      };
      const inherited = await resolveStep('a');
      if (!inherited.ok) throw new Error(inherited.code);
      await writeFile(join(inherited.workspace.checkoutRootPath, 'README.md'), 'dirty default\n');
      expect(await resolveStep('b')).toEqual(inherited);
      const forked = await resolveStep('c', { kind: 'new_worktree', source: { kind: 'workflow' } });
      expect(forked.ok).toBe(true);
      if (!forked.ok) throw new Error(forked.code);
      expect(await readFile(join(forked.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('original\n');
      expect(await readFile(join(inherited.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('dirty default\n');
      for (const id of ['a', 'b']) {
        const key = workflowInvocationKey({ runId: 'run-default-pair', blockId: id, scope: [], attempt: 0 });
        expect(store.records.get(key)?.workspace).toEqual(store.records.get(rootKey)?.workspace);
      }
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('retains a shared conversation source pair through inherited workspace reuse and rejoin', async () => {
    const fixture = await createTemporaryGitProject();
    const scm = createGitWorkflowWorkspaceTestDependencies();
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const runId = 'run-shared-pair';
      const projectWorkspace = { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root };
      const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [] };
      const intent = async (id: string, blockKind: 'step' | 'parallel') => await store.ensureIntent({
        key: workflowInvocationKey({ runId, blockId: id, scope: [], attempt: 0 }),
        recordId: id, runId, blockId: id, blockKind, path: { blockId: id, scope: [] },
        attempt: 0, acceptedAtMs: 1, lifecycle: 'running',
      });
      const source = await intent('source', 'step');
      const resolver = createCoordinatorWorkspaceResolver({ store, projectWorkspace, scm });
      const created = await resolver({ runId, definition, step: { id: source.blockId,
        execution: { workspace: { kind: 'new_worktree', source: { kind: 'workflow' } } } },
        invocation: source, scope: [], producerBinding: noProducerBinding });
      if (!created.ok) throw new Error(created.code);
      await writeFile(join(created.workspace.checkoutRootPath, 'README.md'), 'dirty shared source\n');
      const owner = await intent('branch-owner', 'parallel');
      await store.commitFact({ key: owner.key, lifecycle: 'running',
        sharedConversationInvocationRecordId: { session: source.recordId } });
      const consumer = await intent('consumer', 'step');
      const params = { runId, definition, step: { id: consumer.blockId }, invocation: consumer,
        scope: [], producerBinding: noProducerBinding, useConversationWorkspace: true,
        conversationWorkspace: { machineId: 'machine-1', directory: created.workspace.directory },
        conversationBinding: { kind: 'shared' as const, scopeOwnerKey: owner.recordId,
          targetClass: 'session' as const },
      };
      expect(await resolver(params)).toEqual(created);
      expect(store.records.get(consumer.key)?.workspace).toEqual(store.records.get(source.key)?.workspace);
      const recorded = await store.read(consumer.key);
      if (!recorded) throw new Error('Missing recorded consumer');
      const worktrees = (await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout;
      const rejoin = createCoordinatorWorkspaceResolver({ store, projectWorkspace, scm });
      expect(await rejoin({ ...params, invocation: recorded })).toEqual(created);
      expect(await readFile(join(created.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('dirty shared source\n');
      expect((await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout).toBe(worktrees);
      await rm(created.workspace.checkoutRootPath, { recursive: true, force: true });
      expect(await rejoin({ ...params, invocation: recorded })).toEqual({ ok: false, code: 'workspace_unavailable' });
      await mkdir(created.workspace.directory, { recursive: true });
      await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: created.workspace.checkoutRootPath });
      expect(await rejoin({ ...params, invocation: recorded })).toEqual({ ok: false, code: 'workspace_conflict' });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('uses the parent admission commit for a saved child that opens an original worktree', async () => {
    const fixture = await createTemporaryGitProject();
    const scm = createGitWorkflowWorkspaceTestDependencies();
    const store = createInMemoryWorkflowCoordinatorStore();
    const machineId = 'machine-1';
    const childRef = '00000000-0000-4000-8000-000000000001';
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
      blocks: [{ kind: 'workflow', id: 'child', workflowRef: childRef, input: {} }] };
    const child: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
      workspace: { kind: 'new_worktree', source: { kind: 'original' } },
    }, blocks: [{ kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] },
      input: [], result: { kind: 'text' } }] };
    try {
      const prepared = await prepareWorkflowAcceptedWorkspaceTarget({ definition,
        projectTarget: { machineId, directory: fixture.projectDirectory }, inspectLocation: scm.inspectLocation });
      if (!prepared.ok) throw new Error(prepared.code);
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition,
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: prepared.workspaceTarget, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
          readWorkflowDefinition: async () => ({ sourceKey: childRef, definition: child }) } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));

      await execFileAsync('git', ['-c', 'user.name=Workflow Test', '-c', 'user.email=workflow-test@example.invalid',
        'commit', '-m', 'test: advance source HEAD'], { cwd: fixture.root });
      expect(await scm.inspectCommittedRevision(fixture.root)).not.toBe(fixture.revision);

      const { snapshot } = accepted;
      let worktree: string | undefined;
      const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: createCoordinatorWorkspaceResolver({
        store, projectWorkspace: snapshot.workspaceTarget.project,
        originalCommittedRevision: snapshot.workspaceTarget.originalCommittedRevision, scm,
      }), executeStep: async (params) => {
        worktree = params.workspace.checkoutRootPath;
        await params.beforeInputAdmission();
        await params.onInputAccepted({ kind: 'session', sessionId: 'child-session', localInputId: 'child-input' });
        return { kind: 'completed', result: 'done' };
      } });
      await expect(coordinator.run({ ...snapshot, runId: 'run-child-original' })).resolves.toEqual({ state: 'succeeded' });
      expect(worktree).toBeDefined();
      expect(worktree).not.toBe(fixture.root);
      expect(await scm.inspectCommittedRevision(worktree!)).toBe(fixture.revision);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each(['project', 'generated'] as const)('materializes each child generated default relative to its selected $0 project and rejoins its frame', async (selectedProject) => {
    const fixture = await createTemporaryGitProject();
    const scm = createGitWorkflowWorkspaceTestDependencies();
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const runId = 'run-child-workspace';
      const projectWorkspace = { machineId: 'machine-1', directory: fixture.projectDirectory, checkoutRootPath: fixture.root };
      const childRef = 'builtin:workspace-child';
      const leaf = (id: string) => ({ kind: 'step' as const, id,
        document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
      const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } };
      const child: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: { agentTarget,
        workspace: { kind: 'new_worktree', source: { kind: 'workflow' } } }, blocks: [leaf('a'), leaf('b')] };
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
        blocks: [...['first', 'second'].map((id) => ({ kind: 'workflow' as const, id, workflowRef: childRef, input: {},
          ...(selectedProject === 'generated' ? { execution: { workspace: {
            kind: 'new_worktree' as const, source: { kind: 'workflow' as const },
          } } } : {}) })), { ...leaf('producer-consumer'), input: [{ kind: 'workspace',
            producer: { blockId: 'first', scope: { kind: 'current' } }, field: 'directory' }], execution: { agentTarget, workspace: {
            kind: 'from_step', producer: { blockId: 'first', scope: { kind: 'current' } },
          } } }] };
      const executionTarget = { kind: 'session' as const };
      const materializedLeaves: WorkflowMaterializedLeafV1[] = [
        ...['first', 'second'].map((blockId) => ({ authoredWorkspace: selectedProject === 'generated'
          ? { kind: 'new_worktree' as const, source: { kind: 'workflow' as const } } : { kind: 'inherit' as const }, sourceKey: '$root', blockId, kind: 'workflow' as const,
          childRef, selection: {}, executionTarget })),
        ...['a', 'b'].map((blockId) => ({ authoredWorkspace: { kind: 'inherit' as const }, sourceKey: childRef, blockId, kind: 'step' as const,
          selection: { agentTarget, workspace: child.defaults.workspace }, executionTarget })),
        { authoredWorkspace: { kind: 'from_step', producer: { blockId: 'first', scope: { kind: 'current' } } },
          sourceKey: '$root', blockId: 'producer-consumer', kind: 'step',
          selection: { agentTarget, workspace: { kind: 'from_step',
            producer: { blockId: 'first', scope: { kind: 'current' } } } }, executionTarget },
      ];
      const options = { runId, definition, frozenChildren: { [childRef]: child }, materializedLeaves,
        inputs: {}, executionTarget, authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const } };
      let interrupted = false;
      const observed: WorkflowWorkspaceDescriptor[] = [];
      let producerInput: readonly unknown[] | undefined;
      const coordinator = () => createWorkflowCoordinator({ store,
        resolveWorkspace: createCoordinatorWorkspaceResolver({ store, projectWorkspace, scm }),
        // Agent admission/observation is the process boundary; frame and SCM behavior stays real.
        executeStep: async (params) => {
          if (params.step.id === 'b' && !interrupted) {
            interrupted = true;
            throw new WorkflowRuntimeInterruption();
          }
          observed.push(params.workspace);
          if (params.step.id === 'producer-consumer') producerInput = params.input.values;
          await params.beforeInputAdmission();
          await params.onInputAccepted({ kind: 'session', sessionId: `session-${params.invocationRecordId}`,
            localInputId: `input-${params.invocationRecordId}` });
          return { kind: 'completed', result: params.step.id };
        },
      });
      await expect(coordinator().run(options)).rejects.toBeInstanceOf(WorkflowRuntimeInterruption);
      expect(observed[0]?.checkoutRootPath).not.toBe(fixture.root);
      expect(observed[0]?.directory).toBe(join(observed[0]!.checkoutRootPath, 'packages', 'app'));
      await writeFile(join(observed[0]!.checkoutRootPath, 'README.md'), 'dirty child default\n');
      const firstFrame = store.list().find((row) => row.blockId === 'first');
      if (firstFrame?.container?.kind !== 'body') throw new Error('Missing first frame');
      const firstProject = firstFrame.container.frameProjectWorkspace;
      if (!firstProject?.descriptor) throw new Error('Missing selected frame project');
      await store.commitFact({ key: firstFrame.key, lifecycle: 'pending' });
      const before = (await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout;
      expect(await coordinator().run(options)).toEqual({ state: 'succeeded' });
      expect(observed[1]).toEqual(observed[0]);
      expect(observed[2]?.checkoutRootPath).not.toBe(observed[0]?.checkoutRootPath);
      expect(observed[3]).toEqual(observed[2]);
      expect(observed[4]).toEqual({ ...firstProject.descriptor, sourceInvocation: {
        producer: { blockId: 'first', scope: { kind: 'current' } }, invocationRecordId: firstFrame.recordId,
      } });
      expect(producerInput).toEqual([firstProject.descriptor.directory]);
      expect(await readFile(join(observed[0]!.checkoutRootPath, 'README.md'), 'utf8')).toBe('dirty child default\n');
      const frames = store.list().filter((row) => row.blockKind === 'workflow');
      expect(frames).toHaveLength(2);
      for (const frame of frames) {
        expect(frame.container).toMatchObject({ kind: 'body', nextBlockOrdinal: '2' });
        if (frame.container?.kind !== 'body') throw new Error('Missing frame container');
        const selected = frame.container.frameProjectWorkspace;
        if (frame.blockId === 'first') expect(selected).toEqual(firstProject);
        expect(selected?.descriptor?.checkoutRootPath === fixture.root).toBe(selectedProject === 'project');
        expect(frame.workspace?.creationIntent?.sourceDirectory).toBe(selected?.descriptor?.directory);
        if (selectedProject === 'generated') {
          expect(frame.workspace?.creationIntent?.displayName).not.toBe(selected?.creationIntent?.displayName);
        }
        expect(frame.workspace?.descriptor?.checkoutRootPath).not.toBe(selected?.descriptor?.checkoutRootPath);
        expect(frame.workspace?.descriptor?.checkoutRootPath).not.toBe(fixture.root);
      }
      const after = (await execFileAsync('git', ['worktree', 'list', '--porcelain'], { cwd: fixture.root })).stdout;
      for (const worktree of before.trim().split('\n\n')) expect(after).toContain(worktree);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('materializes an explicit workflow-sourced worktree from the current shared default checkout', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const rootKey = workflowInvocationKey({ runId: 'run-1', blockId: '$root', scope: [], attempt: 0 });
    await store.ensureIntent({ key: rootKey, recordId: 'root-1', runId: 'run-1', blockId: '$root', blockKind: 'root', path: { blockId: '$root', scope: [] }, attempt: 0, acceptedAtMs: 0, lifecycle: 'running' });
    const targetKey = workflowInvocationKey({ runId: 'run-1', blockId: 'child', scope: [], attempt: 0 });
    const target = await store.ensureIntent({ key: targetKey, recordId: 'inv-child', runId: 'run-1', blockId: 'child', blockKind: 'step', path: { blockId: 'child', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
    const realizeWorktree = vi.fn(async (intent) => intent.displayName === 'workflow-run-1-root-1'
      ? { directory: '/worktrees/default/packages/app', checkoutRootPath: '/worktrees/default', branchName: 'default' }
      : { directory: '/worktrees/child/packages/app', checkoutRootPath: '/worktrees/child', branchName: 'child' });
    const inspectCommittedRevision = vi.fn(async (directory: string) => directory === '/worktrees/default'
      ? 'b'.repeat(40)
      : null);
    const resolver = createCoordinatorWorkspaceResolver({
      store,
      projectWorkspace: project,
      originalCommittedRevision: 'a'.repeat(40),
      scm: { inspectCommittedRevision, realizeWorktree, verifyRecordedWorkspace: async () => 'available' },
    });
    const definition = { version: 1 as const, inputs: [], defaults: { workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } } }, blocks: [] };
    const result = await resolver({
      runId: 'run-1', definition,
      step: { id: 'child', execution: { workspace: { kind: 'new_worktree', source: { kind: 'workflow' } } } },
      invocation: target, scope: [], producerBinding: noProducerBinding,
    });

    expect(result).toEqual({ ok: true, workspace: { machineId: 'machine-1', directory: '/worktrees/child/packages/app', checkoutRootPath: '/worktrees/child', checkout: { kind: 'git_worktree', branchName: 'child' } } });
    expect(inspectCommittedRevision).toHaveBeenCalledWith('/worktrees/default');
    expect(realizeWorktree).toHaveBeenNthCalledWith(2, expect.objectContaining({
      sourceDirectory: '/worktrees/default/packages/app', baseRef: 'b'.repeat(40), displayName: 'workflow-run-1-inv-child',
    }));
  });

  it('preserves the exact source invocation when a new worktree forks from a repeated producer', async () => {
    const sourceInvocation = {
      producer: {
        blockId: 'analyze',
        scope: { kind: 'previous_iteration' as const, loopBlockId: 'items' },
      },
      invocationRecordId: 'inv-analyze-iteration-7',
    };
    const result = await resolveWorkflowWorkspace({
      selection: { kind: 'new_worktree', source: { kind: 'step', producer: sourceInvocation.producer } },
      defaultSelection: { kind: 'project_checkout' },
      projectWorkspace: project,
      runId: 'run-1',
      logicalInvocationRecordId: 'inv-child',
      deps: {
        resolveProducerWorkspace: async () => ({ descriptor: { ...project, sourceInvocation } }),
        verifyRecordedWorkspace: async () => 'available',
        inspectCommittedRevision: async () => 'a'.repeat(40),
        realizeWorktree: async () => ({
          directory: '/worktrees/child', checkoutRootPath: '/worktrees/child', branchName: 'child',
        }),
      },
    });

    expect(result).toEqual({
      ok: true,
      workspace: {
        machineId: 'machine-1',
        directory: '/worktrees/child',
        checkoutRootPath: '/worktrees/child',
        sourceInvocation,
        checkout: { kind: 'git_worktree', branchName: 'child' },
      },
    });
  });

  it('rejoins one invocation-qualified shared worktree when sibling first-use calls overlap', async () => {
    const store = createInMemoryWorkflowCoordinatorStore();
    const rootKey = workflowInvocationKey({ runId: 'run-1', blockId: '$root', scope: [], attempt: 0 });
    await store.ensureIntent({ key: rootKey, recordId: 'root-1', runId: 'run-1', blockId: '$root', blockKind: 'root', path: { blockId: '$root', scope: [] }, attempt: 0, acceptedAtMs: 0, lifecycle: 'running' });
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const realizeWorktree = vi.fn(async (_intent: WorkflowWorkspaceCreationIntent) => {
      if (realizeWorktree.mock.calls.length === 1) {
        releaseFirst();
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
      } else {
        await firstStarted;
      }
      return { directory: '/worktrees/shared/packages/app', checkoutRootPath: '/worktrees/shared', branchName: 'workflow-run-1-root-1' };
    });
    const resolver = createCoordinatorWorkspaceResolver({
      store,
      projectWorkspace: project,
      originalCommittedRevision: 'a'.repeat(40),
      scm: { realizeWorktree, verifyRecordedWorkspace: async () => 'available' },
    });
    const definition = { version: 1 as const, inputs: [], defaults: { workspace: { kind: 'new_worktree' as const, source: { kind: 'original' as const } } }, blocks: [] };
    const invocation = async (id: string) => {
      const key = workflowInvocationKey({ runId: 'run-1', blockId: id, scope: [], attempt: 0 });
      return await store.ensureIntent({ key, recordId: `inv-${id}`, runId: 'run-1', blockId: id, blockKind: 'step', path: { blockId: id, scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting' });
    };
    const [a, b] = await Promise.all([invocation('a'), invocation('b')]);
    const step = (id: string) => ({ kind: 'step' as const, id, document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' as const } });
    const [first, second] = await Promise.all([
      resolver({ runId: 'run-1', definition, step: step('a'), invocation: a, scope: [], producerBinding: noProducerBinding }),
      resolver({ runId: 'run-1', definition, step: step('b'), invocation: b, scope: [], producerBinding: noProducerBinding }),
    ]);

    expect(first).toEqual(second);
    expect(realizeWorktree.mock.calls.every(([intent]) => intent.displayName === 'workflow-run-1-root-1')).toBe(true);
    expect(store.records.get(rootKey)?.workspace?.descriptor).toEqual(first.ok ? first.workspace : undefined);
  });

  it('keeps project-checkout work shared and materializes an isolated revision-pinned Git worktree through the canonical SCM owner', async () => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      const projectWorkspace: WorkflowWorkspaceDescriptor = {
        machineId: 'machine-1',
        directory: fixture.projectDirectory,
        checkoutRootPath: fixture.root,
      };

      const shared = await resolveWorkflowWorkspace({
        selection: { kind: 'project_checkout' },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace,
        runId: 'run-real-git',
        logicalInvocationRecordId: 'shared',
        deps: {},
      });
      expect(shared).toEqual({ ok: true, workspace: projectWorkspace });

      const creationIntents: unknown[] = [];
      const created = await resolveWorkflowWorkspace({
        selection: { kind: 'new_worktree', source: { kind: 'workflow' } },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace,
        runId: 'run-real-git',
        logicalInvocationRecordId: 'isolated',
        deps: {
          ...git,
          persistCreationIntent: async (intent) => { creationIntents.push(intent); },
        },
      });

      expect(created).toMatchObject({
        ok: true,
        workspace: {
          machineId: 'machine-1',
          checkout: { kind: 'git_worktree', branchName: 'workflow-run-real-git-isolated' },
        },
      });
      if (!created.ok) throw new Error(created.code);
      expect(created.workspace.checkoutRootPath).not.toBe(fixture.root);
      expect(created.workspace.directory).toBe(join(created.workspace.checkoutRootPath, 'packages', 'app'));
      expect(await readFile(join(created.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('original\n');
      await expect(readFile(join(created.workspace.checkoutRootPath, 'untracked.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: created.workspace.checkoutRootPath })).stdout.trim())
        .toBe(fixture.revision);
      expect(await readFile(join(fixture.root, 'README.md'), 'utf8')).toBe('unstaged-after-staged\n');
      expect(await readFile(join(fixture.root, 'untracked.txt'), 'utf8')).toBe('untracked\n');
      const currentStatus = (await execFileAsync('git', ['status', '--short'], { cwd: fixture.root })).stdout;
      for (const originalEntry of fixture.dirtyStatus.trim().split('\n')) {
        expect(currentStatus).toContain(originalEntry);
      }
      expect(creationIntents).toEqual([{
        kind: 'git_worktree',
        sourceDirectory: fixture.projectDirectory,
        baseRef: fixture.revision,
        displayName: 'workflow-run-real-git-isolated',
        branchMode: 'new',
      }]);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('verifies a real SCM workspace once per Run claim with a stat guard and re-verifies on stat change, abort, or reclaim', async () => {
    const fixture = await createTemporaryGitProject();
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      const store = createInMemoryWorkflowCoordinatorStore();
      const runId = 'run-claim-scm-memo';
      const projectWorkspace: WorkflowWorkspaceDescriptor = {
        machineId: 'machine-1',
        directory: fixture.projectDirectory,
        checkoutRootPath: fixture.root,
      };
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [] };
      const verifySpy = vi.fn(git.verifyRecordedWorkspace);
      const claimAbort = new AbortController();
      const resolver = createCoordinatorWorkspaceResolver({
        store,
        projectWorkspace,
        signal: claimAbort.signal,
        scm: { ...git, verifyRecordedWorkspace: verifySpy },
      });

      const resolveStep = async (blockId: string, activeResolver = resolver) => {
        const key = workflowInvocationKey({ runId, blockId, scope: [], attempt: 0 });
        const invocation = await store.ensureIntent({
          key, recordId: `inv-${blockId}`, runId, blockId, blockKind: 'step',
          path: { blockId, scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'admitting',
        });
        return await activeResolver({
          runId, definition, step: { id: blockId }, invocation, scope: [], producerBinding: noProducerBinding,
        });
      };

      // 1. Multi-step Run claim verifies SCM workspace once (sequential + parallel concurrent steps).
      expect(await resolveStep('step-1')).toEqual({ ok: true, workspace: projectWorkspace });
      expect(await resolveStep('step-2')).toEqual({ ok: true, workspace: projectWorkspace });
      expect(await resolveStep('step-3')).toEqual({ ok: true, workspace: projectWorkspace });
      const concurrent = await Promise.all([resolveStep('par-1'), resolveStep('par-2'), resolveStep('par-3')]);
      expect(concurrent).toEqual(Array(3).fill({ ok: true, workspace: projectWorkspace }));
      expect(verifySpy).toHaveBeenCalledTimes(1);

      // 2. Directory stat change (e.g. mtime/ctime change) invalidates the stat guard and re-verifies.
      const beforeStat = await stat(fixture.projectDirectory);
      const nextTime = new Date(beforeStat.mtimeMs + 5_000);
      await utimes(fixture.projectDirectory, nextTime, nextTime);
      expect(await resolveStep('step-after-utimes')).toEqual({ ok: true, workspace: projectWorkspace });
      expect(verifySpy).toHaveBeenCalledTimes(2);
      // Subsequent step with the new steady stat reuses the updated verification.
      expect(await resolveStep('step-after-utimes-2')).toEqual({ ok: true, workspace: projectWorkspace });
      expect(verifySpy).toHaveBeenCalledTimes(2);

      // 3. Reclaim (new Run claim resolver) re-verifies the workspace from scratch.
      const reclaimedResolver = createCoordinatorWorkspaceResolver({
        store,
        projectWorkspace,
        signal: new AbortController().signal,
        scm: { ...git, verifyRecordedWorkspace: verifySpy },
      });
      expect(await resolveStep('step-reclaimed', reclaimedResolver)).toEqual({ ok: true, workspace: projectWorkspace });
      expect(verifySpy).toHaveBeenCalledTimes(3);

      // 4. Aborting the original claim signal drops its claim-scoped cache immediately (never a TTL cache).
      claimAbort.abort();
      expect(await resolveStep('step-after-abort')).toEqual({ ok: true, workspace: projectWorkspace });
      expect(verifySpy).toHaveBeenCalledTimes(4);

      // 5. Removing .git inside the checkout root triggers a stat-guard miss and fails closed with workspace_conflict / re-verification.
      await rm(join(fixture.root, '.git'), { recursive: true, force: true });
      expect(await resolveStep('step-after-git-removed', reclaimedResolver)).toEqual({ ok: true, workspace: projectWorkspace });
      expect(verifySpy).toHaveBeenCalledTimes(5);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });
});
