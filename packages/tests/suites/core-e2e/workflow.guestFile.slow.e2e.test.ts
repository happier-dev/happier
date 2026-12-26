// @happier-test-preparation host-native

import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import {
  WorkflowActionOutputSchemasV1, WorkflowInvocationListResultV1Schema, WorkflowRepositoryDefinitionGetResultV1Schema,
  WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const FEATURES = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const [NAMED, CHILD] = ['.happier/workflows/review.yaml', '.happier/workflows/child.yaml'];
const file = (block: string) => `kind: happier.workflow\nversion: 1\ndefinition:\n  version: 1\n  blocks:\n    - { ${block} }\n`;
const pause = (text: string) => file(`kind: wait, id: review, document: { text: ${text}, references: [], attachments: [] }`);
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Execute = Parameters<Parameters<Person['withPersonActionClient']>[0]>[0];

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

  const { machineId } = machine.target;
  const act = async (execute: Execute, actionId: ActionId, input: unknown, context?: Parameters<Execute>[2]) => {
    const settled = await execute(actionId, input, context);
    if (!settled.ok) throw new Error(`${actionId} refused: ${settled.errorCode}`);
    return settled.result;
  };
  const workflow = `repo:${NAMED}`;
  const question = 'What should happen next?';

  // The guest's App shows the review that computer sends back, and the guest agrees.
  const [first, second] = await guest.withPersonActionClient(async execute => {
    const opened = OpenProjectResultV1Schema.parse(await act(execute, 'projects.open', { ...machine.target,
      source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } },
    { externalActionTarget: { kind: 'machine', machineId } }));
    if (opened.kind !== 'opened') throw new Error(`Could not open the folder (${opened.kind})`);
    const folder = opened.workspace.workspaceId;
    const onFolder = (actionId: ActionId, input: unknown) => act(execute, actionId, input, {
      externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir, workspaceRefId: folder } },
    });
    const consent = async () => WorkflowRepositoryDefinitionGetResultV1Schema.parse(await onFolder('workflow.definition.get', { workflow })).consent;
    /** Presses Start; the Run stops at the pause of the file it runs. */
    const start = async () => {
      const { run } = WorkflowRunStartResultV1Schema.parse(await onFolder('workflow.run.start', { runId: randomUUID(), source: { kind: 'repo', workflow } }));
      expect(await onFolder('workflow.run.wait', { runId: run.id, timeoutSeconds: 180, conditions: ['terminal', 'attention'] }))
        .toMatchObject({ observation: 'needs_attention' });
      return JSON.stringify(WorkflowRunGetResultV1Schema.parse(await onFolder('workflow.run.get', { runId: run.id })).authoredDefinition);
    };

    expect(await consent()).toBe('review_required');
    const listFiles = async () => WorkflowActionOutputSchemasV1['workflow.definition.list'].parse(
      await onFolder('workflow.definition.list', { repositoryOnly: true })).repoWorkflows;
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

    await save(NAMED, `kind: happier.workflow
version: 1
definition:
  version: 1
  inputs: [{ name: topic, valueType: string, required: true }]
  blocks:
    - { kind: wait, id: review, document: { text: "${question}", references: [], attachments: [] }, result: { kind: text } }
`);
    const startHeld = async (topic: string) => {
      const { run } = WorkflowRunStartResultV1Schema.parse(await onFolder('workflow.run.start', {
        runId: randomUUID(), source: { kind: 'repo', workflow }, inputs: { topic },
      }));
      expect(await onFolder('workflow.run.wait', { runId: run.id, timeoutSeconds: 180, conditions: ['terminal', 'attention'] }))
        .toMatchObject({ observation: 'needs_attention', run: { id: run.id } });
      await waitFor(async () => {
        const { run: current } = WorkflowRunGetResultV1Schema.parse(await onFolder('workflow.run.get', { runId: run.id }));
        return current.state === 'waiting_for_review';
      }, { context: `Run ${run.id} settles the authored Wait before the guest signs out`, failFast: true });
      return { runId: run.id, topic };
    };
    return [await startHeld('Review the outline'), await startHeld('Review the draft')] as const;
  }, { confirmation: 'presented' });

  expect(first.runId).not.toBe(second.runId);
  // The new client discovers the Runs and reads the review addresses from storage.
  await guest.withPersonActionClient(async execute => {
    const runList = WorkflowRunListResultV1Schema.parse(await act(execute, 'workflow.run.list', {}));
    expect(runList.runs).toEqual(expect.arrayContaining([first, second].map(({ runId }) =>
      expect.objectContaining({ id: runId, state: 'waiting_for_review' }))));
    const open = async ({ runId, topic }: typeof first) => {
      const { run, authoredDefinition, acceptedContext } = WorkflowRunGetResultV1Schema.parse(
        await act(execute, 'workflow.run.get', { runId }));
      expect(run).toMatchObject({ id: runId, state: 'waiting_for_review' });
      expect(acceptedContext.inputs).toEqual({ topic });
      expect(authoredDefinition.blocks).toMatchObject([{ id: 'review', document: { text: question } }]);
      const history = WorkflowInvocationListResultV1Schema.parse(
        await act(execute, 'workflow.run.invocations.list', { runId, includeContent: true }));
      const gate = history.invocationDetails?.find(row => row.index.lifecycle === 'waiting_for_review');
      if (!gate) throw new Error(`Run ${runId} has no review to answer`);
      return gate.index;
    };
    const answer = async (runId: string, gate: Awaited<ReturnType<typeof open>>, value: string) => {
      await act(execute, 'workflow.run.invocations.complete_review', { runId, invocation: { recordId: gate.id },
        expectedContentRevision: gate.contentRevision, mode: 'use_result', value });
      expect(await act(execute, 'workflow.run.wait', { runId, timeoutSeconds: 180, conditions: ['terminal'] }))
        .toMatchObject({ observation: 'terminal', run: { id: runId, state: 'succeeded' } });
    };
    const firstGate = await open(first);
    const secondGate = await open(second);
    await answer(first.runId, firstGate, 'Outline accepted');
    expect(await open(second)).toEqual(secondGate);
    await answer(second.runId, secondGate, 'Draft accepted');
  });
}, 900_000);
