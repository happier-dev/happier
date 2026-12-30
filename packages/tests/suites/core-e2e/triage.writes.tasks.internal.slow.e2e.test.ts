import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { internalTaskLocalRefV1, INTERNAL_TASK_SOURCE_V1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1,
  TriageStartEntrySessionResultV1Schema } from '../../../plugins/triage/src/actions/entrySessionProtocol';
import { TRIAGE_APP_PAGE_LOCAL_ID_V1 } from '../../../plugins/triage/src/composer/openEntryDetails';
import { INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1 } from '../../../plugins/triage/src/internalTasks/configuration';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
  InternalTaskListOutputSchema,
  InternalTaskMutationOutputSchema,
  InternalTaskReadOutputSchema,
  TaskResourceV1Schema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import { describe, expect, it, onTestFinished } from 'vitest';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchMessagesPage } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

// QB: QB-60, QB-36 / U: U-TASKS-T4, U-TASKS-T5, U-TASKS-T8, U-TASKS-T9
const run = createRunDirs({ runLabel: 'triage-writes-tasks-internal' });

it('takes a ready Task through the Triage Action and delivers its first Session message', async () => {
  // The source CLI resolves Triage attachments through the compiled Account runtime graph.
  const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: repoRootDir(), workspaceNames: ['plugins-triage'] }))
    .toMatchObject({ pluginFailures: [] });
  await takeInternalTask(false);
});
it('keeps an older Task editor’s extensions through the App and daemon', () => takeInternalTask(true));

async function takeInternalTask(olderEditor: boolean) {
  const testDir = run.testDir(olderEditor ? 'take-older-edited-task' : 'take-internal-task');
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', ...(olderEditor ? {
    daemonAuthentication: 'existing-terminal', serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  } : {}) });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('task-owner', olderEditor ? { encryptionMode: 'plain' } : undefined);
  await home.claimHomeOwner(owner);
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
    captureEnvironmentKeys: [], logFullStdin: true, scenario: 'delegate-json' });
  const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });
  const action = { pluginId: INTERNAL_TASK_SOURCE_V1.pluginId, localId: TRIAGE_START_ENTRY_SESSION_ACTION_LOCAL_ID_V1 };
  const person = await connectUiPersonActionClient({ ...home.personActionConnection, accountSecret: owner.auth.accountSigningSeed,
    ...(olderEditor ? { accountEncryptionMode: 'plain' } : {}),
    presentedMachineAction: { action, target: { serverIdentityId: home.serverId, machineId: machine.target.machineId } } });
  onTestFinished(() => person.close());
  await waitFor(() => person.isAccountReady() && person.isMachineControlReady(machine.target.machineId));
  await person.waitForPluginAccountAvailability();
  await waitFor(person.isPresentedMachineActionReady);
  const invoke = async (id: ActionId, input: unknown) => {
    const result = await person.executeConfirmed(id, input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: person.serverId });
    if (!result.ok) throw new Error(`Action ${id} refused: ${JSON.stringify(result)}`);
    return result.result;
  };
  const title = 'Take this Task from Triage';
  const created = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.create', {
    fields: { title, ...(olderEditor ? { notes: 'Clear me' } : {}) },
  }));
  if (created.status !== 'applied' || created.todo.version === undefined) throw new Error('Task version unavailable');
  let expectedVersion = created.todo.version;
  const taskUrl = new URL(`/v1/tasks/${created.scope.accountId}/${created.todo.id}`, home.server.baseUrl);
  const headers = { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json',
    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
  const readStored = async () => {
    const response = await fetch(taskUrl, { headers });
    expect(response.status).toBe(200);
    return TaskResourceV1Schema.parse(await response.json());
  };
  const existingLink = { url: 'https://example.com' };
  const addedLink = { url: 'https://example.org' };
  const newerLink = { ...existingLink, futureLabel: 'keep' };
  const newerFields = {
    discussion: { serverId: home.serverId, discussionId: randomUUID() },
    futureDiscussion: { id: 'later-editor-thread' },
  };
  if (olderEditor) {
    const initial = await readStored();
    if (initial.content.t !== 'plain') throw new Error('Expected the Plain Task');
    const seeded = await fetch(taskUrl, { method: 'PUT', headers, body: JSON.stringify({
      expectedVersion: initial.version, content: {
        t: 'plain', v: { ...initial.content.v as object, ...newerFields, links: [newerLink] },
      },
    }) });
    expect(seeded.status).toBe(200);
    const newer = TaskResourceV1Schema.parse(await seeded.json());
    const edited = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.edit', {
      taskId: created.todo.id, expectedVersion: newer.version, fields: { notes: null, links: [existingLink, addedLink] },
    }));
    if (edited.status !== 'applied' || edited.todo.version === undefined) throw new Error('Older editor did not write the Task');
    expect(edited.todo).not.toHaveProperty('futureDiscussion');
    expect(edited.todo.links).toEqual([existingLink, addedLink]);
    expectedVersion = edited.todo.version;
  }
  const entryRef = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(created.todo.id) };
  const { sourceInstanceId } = INTERNAL_TASK_ACCOUNT_DATA_INSTANCE_V1;
  const display = { scopeLabel: 'Tasks', locator: { v: 1, displayPath: title, routingToken: created.todo.id } };
  const text = 'Start work on this Task.';
  const result = TriageStartEntrySessionResultV1Schema.parse(await person.pressInOwnPage(TRIAGE_APP_PAGE_LOCAL_ID_V1, {
    v: 1, workspaceMode: 'reference_only', entryRef, sourceInstanceId, display,
    destination: { kind: 'new', creationKey: randomUUID(),
      spawn: { executionTarget: machine.target,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      materialization: { kind: 'referenceOnly', directory: machine.workspaceDir } },
    finalOpen: 'suppressed', take: { expectedVersion },
    ...(olderEditor ? {} : {
      delivery: { kind: 'send', text, idempotencyKey: randomUUID(), attachments: [{ entryRef, sourceInstanceId, display, title }] },
    }),
  }));
  expect(result, JSON.stringify(result)).toMatchObject({ type: 'linked', sessionId: expect.any(String) });
  if (result.type !== 'linked') throw new Error('Triage Start did not finish');
  const claimed = InternalTaskReadOutputSchema.parse(await invoke('tasks.internal.read', { taskId: created.todo.id }));
  expect(claimed).toMatchObject({ status: 'applied', todo: { attemptBinding: { sessionId: result.sessionId } } });
  if (olderEditor) {
    const reopened = await readStored();
    expect(reopened.content).toMatchObject({ t: 'plain', v: newerFields });
    if (reopened.content.t !== 'plain') throw new Error('Expected the reopened Plain Task');
    expect(reopened.content.v).toHaveProperty('links', [newerLink, addedLink]);
    expect(reopened.content.v).not.toHaveProperty('notes');
    return;
  }
  await waitForFakeClaudeUserText(agent.logPath, prompt => prompt.includes(text));
  const transcript = await fetchMessagesPage({ baseUrl: home.server.baseUrl, token: owner.auth.token,
    sessionId: result.sessionId, afterSeq: 0, role: 'user' });
  expect(transcript.messages).toHaveLength(1);
}

describe('Triage writes: internal Tasks through the Account Action boundary', () => {
  it('creates, edits, transitions, reads and lists one real Account Task', async () => {
    const testDir = run.testDir('internal-tasks');
    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite' });
    onTestFinished(() => home.stop());
    const owner = await home.createAccount('task-owner');
    await home.claimHomeOwner(owner);
    const machine = await home.enrollDaemon(owner);
    const client = await connectUiPersonActionClient({
      ...home.personActionConnection,
      accountSecret: owner.auth.accountSigningSeed,
    });
    onTestFinished(() => client.close());
    await waitFor(() => client.isAccountReady() && client.isMachineControlReady(machine.target.machineId));
    await client.waitForPluginAccountAvailability();

    async function invoke(actionId: ActionId, input: unknown) {
      const result = await client.executeConfirmed(actionId, input, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: client.serverId,
      });
      if (!result.ok) throw new Error(`Action ${actionId} refused (${result.errorCode})`);
      return result.result;
    }

    const title = `Internal Task ${randomUUID()}`;
    const notes = `Task notes ${randomUUID()}`;
    const created = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.create', {
      fields: { title, notes },
    }));
    expect(created.status).toBe('applied');
    if (created.status !== 'applied') throw new Error('Task creation was not applied');

    const editedTitle = `${title} edited`;
    const edited = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.edit', {
      scope: created.scope,
      taskId: created.todo.id,
      fields: { title: editedTitle, notes: `${notes} edited` },
    }));
    expect(edited).toMatchObject({ status: 'applied', todo: { id: created.todo.id, title: editedTitle } });

    const transitioned = InternalTaskMutationOutputSchema.parse(await invoke('tasks.internal.transition', {
      scope: created.scope,
      taskId: created.todo.id,
      state: 'completed',
    }));
    expect(transitioned).toMatchObject({ status: 'applied', todo: { id: created.todo.id, state: 'completed' } });

    const read = InternalTaskReadOutputSchema.parse(await invoke('tasks.internal.read', {
      taskId: created.todo.id,
      ownerAccountId: created.scope.accountId,
    }));
    expect(read).toMatchObject({ status: 'applied', todo: { id: created.todo.id, title: editedTitle, state: 'completed' } });

    const list = InternalTaskListOutputSchema.parse(await invoke('tasks.internal.list', {}));
    expect(list).toMatchObject({ status: 'ok', scope: created.scope });
    if (list.status !== 'ok') throw new Error('Task list was not available');
    expect(list.todos.some(todo => todo.id === created.todo.id && todo.state === 'completed')).toBe(true);
    expect(list.completedOrder).toContain(created.todo.id);
  });

});
