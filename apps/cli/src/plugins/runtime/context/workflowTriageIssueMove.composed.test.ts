import { type PluginServices } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { TASK_RETURNED_EVENT_REF_V1 } from '@happier-dev/plugin-sdk/events';
import type { TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import { expect, it } from 'vitest';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { projectWorkflowTriggerEventInvocationBinding, withWorkflowStepAdmissionWitness,
  type WorkflowApprovalReplayAdmission } from '@/daemon/workflows/workflowActionAdmission';
import { createTargetActionExecutor, type TargetActionCurrentIntentRequest,
  type TargetActionCurrentIntentResult } from '@/plugins/runtime/invocation/actionExecutor';
import { createUnavailablePluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';

import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../../../packages/plugins/scm-github/src/triage/contribution.js';
import { encodeGithubTriageConfiguration } from '../../../../../../packages/plugins/scm-github/src/triage/configuration.js';
import { transitionGithubIssueAction } from '../../../../../../packages/plugins/scm-github/src/triage/mutationOperations.js';
import { getGithubTriageEntry } from '../../../../../../packages/plugins/scm-github/src/triage/operations.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT, readRecordedJsonBody } from '../../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support.js';
import { GITHUB_AUTHENTICATED_USER_RESPONSE, GITHUB_ISSUE_RESPONSE, GITHUB_OTHER_REPOSITORY_RESPONSE } from '../../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses.js';
import { GITLAB_TRIAGE_ACTION_DECLARATIONS, GITLAB_TRIAGE_ACTION_IDS, GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../../../packages/plugins/scm-gitlab/src/triage/contribution.js';
import { transitionGitlabIssueTask } from '../../../../../../packages/plugins/scm-gitlab/src/triage/mutations/issueState.js';
import { getGitlabSourceEntryAction } from '../../../../../../packages/plugins/scm-gitlab/src/triage/operations.js';
import { createStubGitlabTransport, gitlabTestConfiguredInstance, GITLAB_TEST_COLLISION_SCOPE } from '../../../../../../packages/plugins/scm-gitlab/src/triage/testkit/gitlabTriage.test-support.js';
import { createTriageTransitionTaskActionHandler } from '../../../../../../packages/plugins/triage/src/actions/tasks.js';
import { CORPUS_SESSION_LINKS_COLLECTION_ID, CORPUS_SOURCE_INSTANCES_COLLECTION_ID,
  CORPUS_SOURCE_INSTANCE_LIFECYCLE, CORPUS_USER_MARKS_COLLECTION_ID } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids.js';
import { toCorpusStoredValue } from '../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../../../../../../packages/plugins/triage/src/corpus/testkit/corpusCollections.test-support.js';

function github() {
  const repository = '/repos/octo-org/example-tools';
  const issue = repository + '/issues/7';
  let closed = false;
  const transport = createStubGithubTransport({ binding: null, respond(request) {
    const path = new URL(request.url).pathname;
    const ok = (body: unknown) => ({ status: 200, body });
    if (path === '/') return ok({ current_user_url: 'https://api.github.com/user' });
    if (path === '/user') return { ...ok(GITHUB_AUTHENTICATED_USER_RESPONSE), headers: { 'x-oauth-scopes': 'repo' } };
    if (path === '/user/repos' || path === '/orgs/octo-org/repos') return ok([GITHUB_OTHER_REPOSITORY_RESPONSE]);
    if (path === '/search/repositories') return ok({ total_count: 1, items: [GITHUB_OTHER_REPOSITORY_RESPONSE] });
    if (path === repository || path === '/repositories/8815') return ok(GITHUB_OTHER_REPOSITORY_RESPONSE);
    if (path === issue && request.method === 'PATCH') closed = true;
    if (path === issue || path === '/repositories/8815/issues/7') return ok(closed
      ? { ...GITHUB_ISSUE_RESPONSE, state: 'closed', state_reason: 'completed' } : GITHUB_ISSUE_RESPONSE);
    if (path === issue + '/comments' || path === issue + '/timeline' || path === '/user/orgs' || path === '/notifications') return ok([]);
    return { status: 404, body: { message: 'Unknown fixture route' } };
  } });
  const token = encodeGithubTriageConfiguration({ v: 1, selection: { kind: 'selected', unitIds: ['octo-org/example-tools'] } });
  if (token === null) throw new Error('Invalid GitHub test configuration');
  const source = { pluginId: 'happier.github', localId: 'github-forge' };
  const configured: TriageConfiguredSourceInstanceV1 = {
    v: 1, instance: { source, sourceInstanceId: '9d6f0b2a-3c41-4d7e-9a52-8c1f4b7d2e03' },
    binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
    localInstanceKey: 'github.com', configuration: { v: 1, token },
  };
  return {
    configured, descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
    localRef: { kindId: 'issue', collisionScope: 'github:8815', entryId: '7' },
    transitionId: 'completed',
    get: (input: unknown) => getGithubTriageEntry(input, transport.context),
    transition: (input: unknown) => transitionGithubIssueAction(input, transport.context),
    wrote: () => closed,
    assertWrite() {
      const writes = transport.requests.filter(request => request.method === 'PATCH');
      expect(writes.map(request => [new URL(request.url).pathname, readRecordedJsonBody(request)]))
        .toEqual([[issue, { state: 'closed', state_reason: 'completed' }]]);
    },
  };
}

function gitlab() {
  const issue = '/api/v4/projects/group%2Fproject/issues/42';
  let closed = false;
  const transport = createStubGitlabTransport({ respond(request) {
    const path = new URL(request.url).pathname;
    if (path === '/api/v4/user') return { status: 200, body: { id: 8, username: 'owner' } };
    if (path === issue && request.method === 'PUT') closed = true;
    if (path !== issue && path !== '/api/v4/projects/3/issues/42') return undefined;
    return { status: 200, body: { id: 9911, iid: 42, project_id: 3, title: 'The returned Task',
      state: closed ? 'closed' : 'opened', updated_at: '2026-08-12T09:00:00.000Z',
      web_url: 'https://gitlab.com/group/project/-/issues/42', references: { full: 'group/project#42' } } };
  } });
  return {
    configured: gitlabTestConfiguredInstance(), descriptor: GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1,
    localRef: { kindId: 'issue', collisionScope: GITLAB_TEST_COLLISION_SCOPE, entryId: '42' },
    transitionId: 'completed',
    get: (input: unknown) => getGitlabSourceEntryAction(input, transport.context as PluginAccountActionContext),
    transition: (input: unknown) => transitionGitlabIssueTask(input, transport.context as PluginAccountActionContext),
    wrote: () => closed,
    assertWrite() {
      const writes = transport.requests.filter(request => request.method === 'PUT');
      expect(writes.map(request => [new URL(request.url).pathname, JSON.parse(request.body ?? 'null')]))
        .toEqual([[issue, { state_event: 'close' }]]);
    },
  };
}

function runWorkflowTransition(
  provider: ReturnType<typeof github> | ReturnType<typeof gitlab>,
  transition = provider.transition,
) {
    const { configured, descriptor, localRef, get, transitionId } = provider;
    const { source, sourceInstanceId } = configured.instance;
    const entryRef = { source, ...localRef };
    const storage = createTestkitCorpusCollections();
    storage.control.sourceInstances.seed(toCorpusStoredValue({
      instanceTag: 'a'.repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
      lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured,
    }));
    const operations = { get: {}, transition: {} };
    const services = {
      storage: { account: { collection: ({ id }: { id: string }) => {
        if (id === CORPUS_SOURCE_INSTANCES_COLLECTION_ID) return storage.collections.sourceInstances;
        if (id === CORPUS_SESSION_LINKS_COLLECTION_ID) return storage.collections.sessionLinks;
        if (id === CORPUS_USER_MARKS_COLLECTION_ID) return storage.collections.userMarks;
        throw new Error(`Unexpected collection ${id}`);
      } } },
      targetedContributions: { observeForSelf: () => ({
        readCurrent: async () => ({ contributions: [{
          contributor: { pluginId: source.pluginId, contributionId: source.localId }, descriptor, operations,
        }] }), dispose() {},
      }) },
      actions: { executeAdmittedTargetedOperation: async (operation: unknown, input: unknown) => {
        if (operation === operations.get) return get(input);
        if (operation === operations.transition) return transition(input);
        throw new Error('Unexpected targeted Action');
      } },
    } as unknown as PluginServices;
    const caller = { kind: 'automationRun', automationId: 'auto', runId: 'run', cause: {
      kind: 'trigger', triggerKind: 'pluginEvent', triggerId: 'trigger', triggerRevision: 1,
      occurrenceKey: 'return', occurredAt: 1,
      evidence: { eventRef: TASK_RETURNED_EVENT_REF_V1, sourceSelectorId: 'source' },
    } } as const;
    const witness = {
      kind: 'approval_replay_automation', runId: caller.runId, actionRequestId: 'move-returned-issue', caller,
      admission: {
        run: { origin: { kind: 'automation', automationId: caller.automationId, cause: caller.cause } },
        accepted: { triggerEventValues: [{ event: TASK_RETURNED_EVENT_REF_V1, path: ['about'], value: entryRef }] },
      },
    } as WorkflowApprovalReplayAdmission;
    const admitted = withWorkflowStepAdmissionWitness({ actionRequestId: witness.actionRequestId }, witness);
    const context: PluginAccountActionContext = {
      ...({ surface: 'cli', signal: new AbortController().signal, invokedAtMs: Date.now() } as PluginAccountActionContext),
      services, caller, ...projectWorkflowTriggerEventInvocationBinding(admitted, caller),
    };
    return createTriageTransitionTaskActionHandler()({ v: 1, sourceInstanceId, entryRef, transitionId }, context);
}

it.each([['GitHub', github], ['GitLab', gitlab]] as const)(
  'moves the returned issue on %s using the locator supplied by the source', async (_title, createProvider) => {
    const provider = createProvider();
    const result = await runWorkflowTransition(provider);
    expect(result, JSON.stringify(result)).toMatchObject({ kind: 'applied', observation: { localRef: provider.localRef } });
    provider.assertWrite();
  });

it('holds the Workflow’s Triage move at the source Action approval and then closes the issue once', async () => {
  const provider = gitlab();
  const declaration = GITLAB_TRIAGE_ACTION_DECLARATIONS.find(action => action.id === GITLAB_TRIAGE_ACTION_IDS.transition);
  if (!declaration) throw new Error('GitLab transition Action unavailable');
  const { pluginId } = provider.configured.instance.source;
  const occurrenceId = 'installed-gitlab';
  const ask = Promise.withResolvers<TargetActionCurrentIntentRequest>();
  const decide = Promise.withResolvers<TargetActionCurrentIntentResult>();
  const run = runWorkflowTransition(provider, async input => {
    const target = createTargetActionExecutor({
      resolve: () => ({
        qualifiedId: `${pluginId}/actions/${declaration.id}`,
        pluginId, localId: declaration.id, occurrenceId,
        sourceCustody: { kind: 'development', registeredRootId: 'gitlab' },
        dangerLevel: declaration.dangerLevel, scopes: declaration.scopes, surfaces: declaration.surfaces,
        approvalRequiredByActionSettings: true,
        hostAccess: [], input, policyFingerprint: 'b'.repeat(64),
      }),
      resolveAuthorizationFacts: () => ({
        generation: { targetGeneration: occurrenceId, appliedGeneration: occurrenceId, desiredGeneration: occurrenceId },
        resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
      }),
      resolveHostBinding: async action => ({
        action, serviceBinding: createUnavailablePluginInvocationServiceBinding(occurrenceId, 'gitlab-test-binding'),
      }),
      requestCurrentIntent: request => { ask.resolve(request); return decide.promise; },
      invoke: async admitted => ({ status: 'executed', value: await provider.transition(admitted.input) }),
    });
    const result = await target.execute({ pluginId, localId: declaration.id,
      input: projectNativeJsonValueForTransport(input), surface: 'plugin', invocationAuthority: 'account_automation' });
    if (result.status !== 'executed') throw new Error(JSON.stringify(result));
    return result.value;
  });
  try {
    const held = await Promise.race([ask.promise, run]);
    if (!('action' in held)) throw new Error(`The source did not request approval: ${JSON.stringify(held)}`);
    expect(held.action).toMatchObject({ pluginId, localId: declaration.id, input: { localRef: provider.localRef } });
    expect(provider.wrote()).toBe(false);
    decide.resolve({ status: 'approved', fingerprint: held.fingerprint });
    expect(await run).toMatchObject({ kind: 'applied', observation: { localRef: provider.localRef } });
    provider.assertWrite();
  } finally {
    decide.resolve({ status: 'rejected', code: 'plugin_action_current_intent_rejected' });
    await run;
  }
});
