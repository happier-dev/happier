// @happier-test-preparation host-native

import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowActionOutputSchemasV1, WorkflowRepositoryDefinitionGetResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';

const FEATURES = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const [NAMED, CHILD] = ['.happier/workflows/review.yaml', '.happier/workflows/child.yaml'];
const file = (block: string) => `kind: happier.workflow\nversion: 1\ndefinition:\n  version: 1\n  blocks:\n    - { ${block} }\n`;
const pause = (text: string) => file(`kind: wait, id: review, document: { text: ${text}, references: [], attachments: [] }`);
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

it("starts an encrypted guest's Workflow file on somebody else's computer once they agree to it", async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const fixture = await startProjectDaemonFixture({ testDir: createRunDirs({ runLabel: 'core' }).testDir(`guest-workflow-file-${randomUUID()}`),
    dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: FEATURES });
  onTestFinished(() => fixture.stop());
  const [owner, guest] = [await fixture.createAccount('owner'), await fixture.createAccount('guest')];
  const accountIdOf = (person: Person) => {
    const accountId = readAccountIdFromToken(person.credentials.token);
    if (!accountId) throw new Error('Fixture credential omitted its Account');
    return accountId;
  };
  const accept = async (actionId: ActionId, input: unknown) => {
    const settled = await owner.executeAsPerson(actionId, input);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  await fixture.claimHomeOwner(owner);
  const team = TeamSummaryV1Schema.parse(await accept('teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept('teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' });
  const machine = await fixture.enrollDaemon(owner, { env: FEATURES });
  await accept('machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } });
  await accept('machines.access.prepareKeys', machine.target);
  const save = async (path: string, yaml: string) => {
    await mkdir(dirname(join(machine.workspaceDir, path)), { recursive: true });
    await writeFile(join(machine.workspaceDir, path), yaml);
  };
  await save(NAMED, pause('First version'));

  // The guest's App shows the review that computer sends back, and the guest agrees.
  await guest.withPersonActionClient(async execute => {
    const { machineId } = machine.target;
    const act = async (actionId: ActionId, input: unknown, workspaceRefId?: string) => {
      const settled = await execute(actionId, input, { externalActionTarget: { kind: 'machine', machineId,
        ...(workspaceRefId ? { project: { machineId, directory: machine.workspaceDir, workspaceRefId } } : {}) } });
      if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
      return settled.result;
    };
    const opened = OpenProjectResultV1Schema.parse(await act('projects.open', { ...machine.target,
      source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } }));
    if (opened.kind !== 'opened') throw new Error(`Could not open the folder (${opened.kind})`);
    const folder = opened.workspace.workspaceId;
    const workflow = `repo:${NAMED}`;
    const consent = async () => WorkflowRepositoryDefinitionGetResultV1Schema.parse(await act('workflow.definition.get', { workflow }, folder)).consent;
    /** Presses Start; the Run stops at the pause of the file it runs. */
    const start = async () => {
      const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', { runId: randomUUID(), source: { kind: 'repo', workflow } }, folder));
      expect(await act('workflow.run.wait', { runId: run.id, timeoutSeconds: 180, conditions: ['terminal', 'attention'] }, folder))
        .toMatchObject({ observation: 'needs_attention' });
      return JSON.stringify(WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: run.id }, folder)).authoredDefinition);
    };

    expect(await consent()).toBe('review_required');
    const listFiles = async () => WorkflowActionOutputSchemasV1['workflow.definition.list'].parse(
      await act('workflow.definition.list', { repositoryOnly: true }, folder)).repoWorkflows;
    expect(await listFiles()).toEqual([expect.objectContaining({ workflow, path: NAMED, status: 'available' })]);
    expect(await start()).toContain('First version');
    expect(await consent()).toBe('trusted');
    expect(await start()).toContain('First version');

    // Another version of the file is a new question.
    await save(NAMED, pause('Second version'));
    expect(await consent()).not.toBe('trusted');
    expect(await start()).toContain('Second version');

    // A file that starts a second one, which the start itself doesn't name.
    await save(CHILD, pause('Second file'));
    await save(NAMED, file(`kind: workflow, id: child, workflowRef: 'repo:${CHILD}', input: {}`));
    expect(await listFiles()).toEqual(expect.arrayContaining([NAMED, CHILD].map(path =>
      expect.objectContaining({ workflow: `repo:${path}`, path, status: 'available' }))));
    expect(await start()).toContain(CHILD);
    expect(await start()).toContain(CHILD);
  }, { confirmation: 'presented' });
}, 900_000);
