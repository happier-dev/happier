import './composedWorkflowHarnessCases.composed.testkit';
import { machineId, step } from './composedWorkflowHarness.composed.testkit';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { workflowInvocationKey } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { createWorkflowProducerBinding } from './workflowScopeBinding';
import { createCoordinatorWorkspaceResolver, normalizeWorkflowProjectTarget, prepareWorkflowAcceptedWorkspaceTarget, resolveWorkflowWorkspace } from './resolveWorkflowWorkspace';


describe('composed Git workspace through the canonical SCM owner', () => {
  it('uses canonical path normalization and exercises shared plus revision-pinned worktree modes without force-removal', async () => {
    // Cross-platform path normalization stays with the canonical owner. No
    // test-only path helper is introduced here.
    await expect(prepareWorkflowAcceptedWorkspaceTarget({
      projectTarget: { machineId, directory: '~/repo/packages/app' },
      definition: { version: 1, inputs: [], defaults: {}, blocks: [step('only')] },
      env: { NODE_ENV: 'test', HOME: '/Users/alice' },
      platform: 'darwin',
      pathIsDirectory: async (path) => path === '/Users/alice/repo/packages/app',
      inspectLocation: async () => ({ inspection: { rootPath: '/Users/alice/repo' } }),
    })).resolves.toMatchObject({
      ok: true,
      workspaceTarget: { project: { directory: '/Users/alice/repo/packages/app', checkoutRootPath: '/Users/alice/repo' } },
    });
    expect(normalizeWorkflowProjectTarget({
      projectTarget: { machineId, directory: 'C:\\Users\\alice2\\repo' },
      env: { NODE_ENV: 'test', USERPROFILE: 'C:\\Users\\alice' },
      platform: 'win32',
    })).toMatchObject({ directory: 'C:\\Users\\alice2\\repo' });

    const execFileAsync = promisify(execFile);
    const root = await mkdtemp(join(tmpdir(), 'happier-composed-workspace-'));
    const git = createGitWorkflowWorkspaceTestDependencies();
    try {
      const directory = join(root, 'packages', 'app');
      await mkdir(directory, { recursive: true });
      await writeFile(join(root, 'README.md'), 'original\n', 'utf8');
      await writeFile(join(directory, 'index.ts'), 'export const fixture = true;\n', 'utf8');
      await execFileAsync('git', ['init', '--initial-branch=main'], { cwd: root });
      await execFileAsync('git', ['add', 'README.md', 'packages/app/index.ts'], { cwd: root });
      await execFileAsync('git', [
        '-c', 'user.name=Workflow Test',
        '-c', 'user.email=workflow-test@example.invalid',
        'commit', '-m', 'test: seed composed workspace',
      ], { cwd: root });
      const revision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: root })).stdout.trim();
      await writeFile(join(root, 'README.md'), 'unstaged-after-staged\n', 'utf8');
      await writeFile(join(root, 'untracked.txt'), 'untracked\n', 'utf8');
      const dirtyStatus = (await execFileAsync('git', ['status', '--short'], { cwd: root })).stdout;
      expect(dirtyStatus).not.toBe('');

      const projectWorkspace = { machineId, directory, checkoutRootPath: root };
      // Shared checkout reuses the exact dirty source through the real SCM
      // owner. There is no reset, merge, commit, or force-removal here.
      const shared = await resolveWorkflowWorkspace({
        selection: { kind: 'project_checkout' },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace,
        runId: 'run-composed-git',
        logicalInvocationRecordId: 'shared',
        deps: {},
      });
      expect(shared).toEqual({ ok: true, workspace: projectWorkspace });

      const created = await resolveWorkflowWorkspace({
        selection: { kind: 'new_worktree', source: { kind: 'workflow' } },
        defaultSelection: { kind: 'project_checkout' },
        projectWorkspace,
        runId: 'run-composed-git',
        logicalInvocationRecordId: 'isolated',
        deps: git,
      });
      expect(created).toMatchObject({
        ok: true,
        workspace: { machineId, checkout: { kind: 'git_worktree' } },
      });
      if (!created.ok) throw new Error(created.code);
      expect(created.workspace.checkoutRootPath).not.toBe(root);
      expect(created.workspace.directory).toBe(join(created.workspace.checkoutRootPath, 'packages', 'app'));
      // A workflow fork is committed-only: dirty and untracked source state
      // stays at the source and never enters the new worktree.
      expect(await readFile(join(created.workspace.checkoutRootPath, 'README.md'), 'utf8')).toBe('original\n');
      await expect(readFile(join(created.workspace.checkoutRootPath, 'untracked.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: created.workspace.checkoutRootPath })).stdout.trim()).toBe(revision);
      expect(await readFile(join(root, 'README.md'), 'utf8')).toBe('unstaged-after-staged\n');

      // The coordinator row-local resolver binds from-step scope through the
      // same durable store owner used by execution.
      const store = createInMemoryWorkflowCoordinatorStore();
      const sourceKey = workflowInvocationKey({ runId: 'run-composed-git', blockId: 'a', scope: [], attempt: 0 });
      await store.ensureIntent({ key: sourceKey, recordId: 'inv-a', runId: 'run-composed-git', blockKind: 'step', blockId: 'a', memberOrdinal: '0', path: { blockId: 'a', scope: [] }, attempt: 0, acceptedAtMs: 1, lifecycle: 'completed', workspace: { descriptor: projectWorkspace } });
      const targetKey = workflowInvocationKey({ runId: 'run-composed-git', blockId: 'b', scope: [], attempt: 0 });
      const target = await store.ensureIntent({ key: targetKey, recordId: 'inv-b', runId: 'run-composed-git', blockKind: 'step', blockId: 'b', memberOrdinal: '1', path: { blockId: 'b', scope: [] }, attempt: 0, acceptedAtMs: 2, lifecycle: 'admitting' });
      const resolver = createCoordinatorWorkspaceResolver({
        store,
        projectWorkspace,
        scm: { verifyRecordedWorkspace: async () => 'available' as const },
      });
      await expect(resolver({
        runId: 'run-composed-git',
        definition: { version: 1, inputs: [], defaults: {}, blocks: [step('b')] },
        step: { id: 'b', execution: { workspace: { kind: 'from_step', producer: { blockId: 'a', scope: { kind: 'current' } } } } },
        invocation: target,
        scope: [],
        producerBinding: createWorkflowProducerBinding({ runId: 'run-composed-git', store,
          frame: { scope: [], blocks: [step('a'), step('b')] } }),
      })).resolves.toMatchObject({ ok: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
