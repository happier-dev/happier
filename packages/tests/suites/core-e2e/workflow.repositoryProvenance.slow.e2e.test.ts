import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const dirs = createRunDirs({ runLabel: 'repository-run-provenance' });
const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const path = '.happier/workflows/check.yaml';
const workflow = `repo:${path}`;

function result(outcome: ActionExecuteResult) {
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.result;
}

it.each(['plain', 'e2ee'] as const)('retains the repository file, branch and checkout in %s Run history', async mode => {
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(postgres.stop);
  const home = await startProjectDaemonFixture({
    testDir: dirs.testDir(mode), dbProvider: 'postgres', personActionSurface: 'coreAction',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...features, DATABASE_URL: postgres.homeDatabaseUrl,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'required_e2ee' },
  });
  onTestFinished(home.stop);
  const owner = await home.createAccount('Workflow author', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  await home.claimHomeOwner(owner);
  const computer = await home.enrollDaemon(owner, { env: features });
  const machineId = computer.target.machineId;
  const target = { kind: 'machine', machineId } as const;
  const expected = new Map<string, unknown>();

  await owner.withPersonActionClient(async act => {
    for (const project of ['first', 'second']) {
      const directory = join(computer.workspaceDir, project);
      await initGitRepo({ repoDir: directory });
      await mkdir(join(directory, '.happier/workflows'), { recursive: true });
      const opened = OpenProjectResultV1Schema.parse(result(await act('projects.open', { ...computer.target,
        source: { kind: 'folder', path: directory }, materialization: { kind: 'attach' } },
      { externalActionTarget: target })));
      if (opened.kind !== 'opened') throw new Error(`Project did not open: ${opened.kind}`);
      const { workspaceId: workspaceRefId } = opened.workspace;
      const checkout = { workspace: opened.workspace, projectKey: opened.facts?.projectKey ?? workspaceRefId };
      const context = { externalActionTarget: { ...target, project: { machineId, directory, workspaceRefId } } };
      for (const branch of ['qa-source-first', 'qa-source-second', null]) {
        if (branch) execGit(directory, ['switch', '-c', branch]);
        else execGit(directory, ['switch', '--detach', 'HEAD']);
        const yaml = await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1,
          title: `${project} ${branch}`, definition: { version: 1, blocks: [{ kind: 'wait', id: 'check',
            document: { text: 'Ready to check', references: [], attachments: [] } }] } });
        await writeFile(join(directory, path), yaml);
        const digest = createHash('sha256').update(yaml).digest('hex');
        result(await act('workflow.definition.update', { workflow, yaml, expectedHash: digest }, context));
        execGit(directory, ['add', path]);
        execGit(directory, ['commit', '-m', 'Save the check']);
        const started = WorkflowRunStartResultV1Schema.parse(result(await act('workflow.run.start', {
          runId: randomUUID(), source: { kind: 'repo', workflow },
        }, context)));
        expected.set(started.run.id, { workflow, path, digest, branch, checkout });
      }
    }

    const listed = WorkflowRunListResultV1Schema.parse(result(await act('workflow.run.list', {}, { externalActionTarget: target })));
    expect(listed.runs).toHaveLength(expected.size);
    for (const row of listed.runs) expect(row).toMatchObject({ sourceWorkflow: expected.get(row.id) });
  });

  const rows = await postgres.sql(new URL(postgres.homeDatabaseUrl).pathname.slice(1),
    `SELECT row_to_json(run) FROM "AutomationRun" run WHERE id IN (${[...expected.keys()].map(id => `'${id}'`).join(',')});`);
  expect(rows.split('\n')).toHaveLength(expected.size);
  if (mode === 'plain') {
    expect(rows).toContain(path);
    expect(rows).toContain('qa-source-first');
  } else {
    expect(rows).not.toContain(path);
    expect(rows).not.toContain('qa-source-first');
    expect(rows).not.toContain('qa-source-second');
  }
});
