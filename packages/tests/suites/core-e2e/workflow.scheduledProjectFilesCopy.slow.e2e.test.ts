// @happier-test-preparation host-native

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const features = {
  HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
  HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
  HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED: '1',
  HAPPIER_FEATURE_MACHINES_RPC_DIRECT_PEER__ENABLED: '1',
  HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
};
const dirs = createRunDirs({ runLabel: 'scheduled-project-files-copy' });

it.each(['plain', 'e2ee'] as const)('copies the current checkout for each %s schedule Run through Home', async mode => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const fixture = await startProjectDaemonFixture({
    testDir: dirs.testDir(`${mode}-${randomUUID()}`), dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
  });
  onTestFinished(() => fixture.stop());
  const admin = await fixture.createAccount('Home owner');
  await fixture.claimHomeOwner(admin);
  if (mode === 'plain') {
    const current = await admin.executeAsPerson('home.governance.get', {});
    if (!current.ok) throw new Error(current.errorCode);
    const home = HomeGovernanceProjectionV1Schema.parse(current.result);
    const policy = await admin.executeAsPerson('home.policy.set', {
      expectedRevision: home.policy.revision, confirmWidening: true,
      authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
    });
    if (!policy.ok) throw new Error(policy.errorCode);
  }
  const owner = mode === 'plain' ? await fixture.createAccount('Project owner', { encryptionMode: 'plain' }) : admin;
  const source = await fixture.enrollDaemon(owner, { env: features });
  const receiver = await fixture.enrollDaemon({ ...owner, name: 'Project receiver' }, { env: features });
  expect(source.target.machineId).not.toBe(receiver.target.machineId);
  const act = async (id: ActionId, input: unknown): Promise<unknown> => {
    const result = await owner.executeAsPerson(id, input);
    if (!result.ok) throw new Error(`${id} refused: ${result.errorCode}`);
    return result.result;
  };

  const sourceFile = join(source.workspaceDir, 'scheduled-copy.txt');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git(source.workspaceDir, 'init', '--initial-branch=main');
  await writeFile(sourceFile, 'initial tracked bytes');
  git(source.workspaceDir, 'add', 'scheduled-copy.txt');
  git(source.workspaceDir, '-c', 'user.name=Copy Test', '-c', 'user.email=copy@example.com', 'commit', '-m', 'Initial checkout');

  const firstBytes = 'first changed bytes';
  const secondBytes = 'second changed bytes';
  await writeFile(sourceFile, firstBytes);
  const report = join(receiver.workspaceDir, `checkout-${randomUUID()}`);
  const reportPath = `'${report.replaceAll("'", "'\\''")}'`;
  const { triggerId, set } = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
    project: { machineId: source.target.machineId, directory: source.workspaceDir, sessionPlacement: {
      kind: 'machine', target: receiver.target, projectFiles: { kind: 'copy_once' },
      projectFilesSource: { target: source.target, directory: source.workspaceDir },
    } },
    target: { kind: 'inline', definition: { version: 1, blocks: [{
      kind: 'action', id: 'check-received-checkout', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: `(pwd && git rev-parse --show-toplevel && git status --short) > ${reportPath}` } },
    }] } },
    trigger: { kind: 'schedule', enabled: true,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 30_000, timezone: null } },
  }));
  if (!triggerId) throw new Error('Save did not return the schedule trigger identity');
  const { automationId } = set;

  async function checkOccurrence(occurrence: number, bytes: string, previousRunId?: string) {
    let runId: string | undefined;
    await waitFor(async () => {
      const history = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId, triggerId }));
      if (history.runs.length < occurrence) return false;
      expect(history.runs).toHaveLength(occurrence);
      runId = history.runs.find(run => run.id !== previousRunId)?.id;
      return runId !== undefined;
    }, { timeoutMs: 120_000, intervalMs: 1_000, context: `the Home admits occurrence ${occurrence}`, failFast: true });
    if (!runId) throw new Error(`Scheduled Run ${occurrence} unavailable`);
    const settled = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
      runId, conditions: ['terminal', 'attention'], timeoutSeconds: 120,
    }));
    expect(settled, JSON.stringify(settled.run)).toMatchObject({
      observation: 'terminal', run: { id: runId, machineId: receiver.target.machineId, state: 'succeeded' },
    });
    const { origin } = settled.run;
    if (origin.kind !== 'automation' || origin.cause?.kind !== 'trigger' || origin.cause.triggerKind !== 'schedule') {
      throw new Error(`Run ${runId} did not come from a scheduled occurrence`);
    }
    expect(origin.automationId).toBe(automationId);
    expect(origin.cause.triggerId).toBe(triggerId);
    const [directory, gitRoot, gitStatus] = (await readFile(report, 'utf8')).trimEnd().split('\n');
    if (!directory) throw new Error('The scheduled command did not report its checkout');
    expect(directory).not.toBe(source.workspaceDir);
    expect(gitRoot).toBe(directory);
    expect(gitStatus).toContain('scheduled-copy.txt');
    expect(await readFile(join(directory, 'scheduled-copy.txt'), 'utf8')).toBe(bytes);
    return { directory, runId, scheduledFor: origin.cause.evidence.scheduledFor };
  }

  const first = await checkOccurrence(1, firstBytes);
  await writeFile(sourceFile, secondBytes);
  const sourceChangedAt = Date.now();
  const second = await checkOccurrence(2, secondBytes, first.runId);
  expect(second.scheduledFor).toBeGreaterThan(sourceChangedAt);
  expect(second.directory).not.toBe(first.directory);
  expect(await readFile(join(first.directory, 'scheduled-copy.txt'), 'utf8')).toBe(firstBytes);
}, 600_000);
