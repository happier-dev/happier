import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ReviewCommentPublicationTransportRequestV1Schema } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createPluginInvocationActionsService, type PluginActionsServiceSeed } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/manifest';
import { GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_REPOSITORY_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { publishGithubPullRequestReviewAction } from '../../../../../packages/plugins/scm-github/src/triage/mutationOperations';
import { CONFIGURED_ACCOUNT, configuredInstance, json, OBSERVED_BASE, OBSERVED_HEAD, PULL_REQUEST_PATH, PULL_REQUEST_REF, pullRequestBody,
  REPOSITORY_KEY, REPOSITORY_PATH } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubMutation.test-support';
import { createStubGithubTransport, readRecordedJsonBody } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

const localId = GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview;
const actionId = formatQualifiedPluginActionId({ pluginId: GITHUB_PLUGIN_ID, localId });

afterEach(() => {
  vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests();
});

type Verdict = 'comment' | 'approve' | 'requestChanges';

/**
 * Runs the real GitHub publish step with the step context of a Run that a schedule started. The Run's starter, trigger and
 * saved version are written here, so how a trigger hands them to its step isn't covered. `approvedBy` is the answer the
 * daemon hands over when it runs the approved step again; storing the question and waiting for it isn't covered.
 */
async function publishFromWorkflow(input: Readonly<{ verdict: Verdict; savedBy?: string; requester?: string; approvedBy?: 'person' | 'automaticChecks' }>) {
  let outcome: Readonly<{ result: unknown; questions: unknown[]; claims: unknown[]; claimResults: unknown[]; reviews: unknown[]; writes: number }> | undefined;
  // Unless the test answers the step's question, the person switched that question off for their Workflows.
  await withConfiguredDaemonTestHome({ prefix: 'workflow-review-publication-', env: { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto',
    HAPPIER_ACTIONS_SETTINGS_V1: JSON.stringify({ v: 1, ...(input.approvedBy ? {} : { approvalWaivedSurfaces: { [actionId]: ['agent'] } }) }) } }, async () => {
    const home = 'https://workflow-review-publication.example.invalid';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    await updateMachineRegistration(() => ({ machineId: 'machine-local' }));
    const app = Fastify();
    const socket = await createRequesterCurrentnessSocketHarness();
    const settings = accountSettingsParse({});
    const features = registerAccountHomeHttp(app, { accountId: 'owner', serverId: 'srv_home', settings });
    registerPlainArtifactRoutes(app, 'owner');
    app.get('/v1/account/security', async () => ({ v: 1, encryptionMode: 'plain', nativeEmail: null,
      password: { status: 'not_enrolled', revision: null } }));
    const claims: unknown[] = [];
    const claimResults: unknown[] = [];
    app.post('/v1/reviews/comments/publication/claim', async request => {
      const claim = ReviewCommentPublicationTransportRequestV1Schema.parse(request.body);
      claims.push(claim);
      return { disposition: 'dispatch', dispatchToken: 'dispatch-token', publicationPlanId: claim.publicationPlanId, entries: [],
        verdict: claim.verdict, instructions: { entries: [], verdict: 'dispatch' }, priorResult: null };
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    vi.stubGlobal('fetch', async () => Response.json(features));
    const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
      serverId: 'home', serverIdentityId: 'srv_home', serverApiUrl: home, machineId: 'machine-local', pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: createActionSettingsProvider({ getAccountSettings: () => settings, allowEnvironmentOverride: false }) });
    const materialization = createPluginActionCallerMaterializationFixture(GITHUB_PLUGIN_ID, { machineId: 'machine-local' });
    const reviews: unknown[] = [];
    let seed: PluginActionsServiceSeed | undefined;
    // GitHub itself and the Home's HTTP are the only stand-ins; the step, its claim and the publisher are real.
    const github = createStubGithubTransport({
      executeAction: async (action, actionInput) => {
        if (!seed || typeof action !== 'string') throw new Error('Expected a built-in Action from the admitted publish step');
        const claimed = await createPluginInvocationActionsService({
          seed: { ...seed, resolveCurrentPluginMaterializationRef: materialization.resolveCurrentPluginMaterializationRef },
          actionExecutor: executor, invokeContributedAction: async () => { throw new Error('Unexpected contributed child'); },
        }).execute(action as 'reviews.comments.claimPublicationDispatch', actionInput as never);
        claimResults.push(claimed);
        return claimed;
      },
      respond: request => {
        const path = new URL(request.url).pathname;
        if (request.method === 'POST' && path === `${PULL_REQUEST_PATH}/reviews`) {
          const body = readRecordedJsonBody(request) as Readonly<{ body: string; event: string }>;
          reviews.push(body);
          return json({ id: 991, commit_id: OBSERVED_HEAD, state: body.event === 'APPROVE' ? 'APPROVED' : 'COMMENTED', body: body.body,
            user: { login: 'octocat' }, submitted_at: '2026-08-13T10:00:00Z' });
        }
        if (request.method !== 'GET') return undefined;
        if (path === PULL_REQUEST_PATH) return json(pullRequestBody());
        if (path === REPOSITORY_PATH) return json(GITHUB_REPOSITORY_RESPONSE);
        return json([]);
      },
    });
    const runtime = createExternalActionRuntime('global', GITHUB_PLUGIN_ID, undefined, undefined, undefined, value => { seed = value; },
      undefined, 'writesRemote', undefined, { localId, surfaces: ['agent'],
        run: async value => await publishGithubPullRequestReviewAction(value, github.context) as unknown as JsonValue });
    const lease: PluginRuntimeRegistryLease = { registry: runtime, source: 'committed', durableRevision: 1, release: async () => {} };
    const questions: unknown[] = [];
    const workflows = createActionExecutor({ invokeContributedAction: createCommittedContributedActionInvoker({
      acquireRuntimeRegistryLease: async () => lease,
      ...(input.approvedBy ? { requestCurrentIntent: async ({ action, fingerprint }) => {
        questions.push({ action: action.qualifiedId, verdict: (action.input as { publicationPlan: { verdict: unknown } }).publicationPlan.verdict });
        return { status: 'approved', fingerprint, artifactId: 'publish-question', personReviewed: input.approvedBy === 'person' };
      } } : {}) }) });
    const requester = input.requester ?? 'owner';
    const context = buildWorkflowActionContext({ runId: 'run-1', sourceKey: '$root',
      source: { kind: 'saved', definitionId: 'publish-review', revision: 1, savedBy: { accountId: input.savedBy ?? requester } } as never,
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } as never,
      origin: { authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'srv_home', accountId: requester } } } as never,
      automationId: 'on-push', automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule',
        triggerRevision: 1, occurredAt: 2_000, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 2_000 } }),
    }, { serverId: 'srv_home', accountId: requester, installationId: 'installation-1', machineId: 'machine-local' } as never);
    try {
      const result = await workflows.execute('action.invoke', { action: { pluginId: GITHUB_PLUGIN_ID, localId }, input: {
        v: 1, instance: configuredInstance(), localRef: PULL_REQUEST_REF, routingToken: REPOSITORY_KEY,
        publicationPlan: { target: { providerId: 'github', configuredAccountId: CONFIGURED_ACCOUNT.accountId, subtarget: null,
          entryRef: { sourceId: `${GITHUB_PLUGIN_ID}/github-forge`, kindId: PULL_REQUEST_REF.kindId,
            collisionScope: PULL_REQUEST_REF.collisionScope, entryId: PULL_REQUEST_REF.entryId } },
          baseRevision: OBSERVED_BASE, headRevision: OBSERVED_HEAD, entries: [], verdict: { kind: input.verdict, body: 'Two things to look at.' } },
      } }, { ...context, serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'owner', executionRunTargetMachineId: 'machine-local' });
      outcome = { result, questions, claims, claimResults, reviews, writes: github.requests.filter(request => request.method !== 'GET').length };
    } finally {
      await runtime.dispose();
      restoreHttp();
      await socket.close();
      await app.close();
    }
  });
  if (!outcome) throw new Error('The publish step did not settle');
  return outcome;
}

it('publishes a Review as a comment from the owner\'s own triggered Workflow', async () => {
  const { result, claims, reviews } = await publishFromWorkflow({ verdict: 'comment' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'settled',
    publication: { verdict: { outcome: { kind: 'published', externalRef: '991' } } } } });
  // The first claim asks for the dispatch, the second one records what GitHub answered.
  expect(claims).toHaveLength(2);
  expect(reviews).toEqual([expect.objectContaining({ event: 'COMMENT', commit_id: OBSERVED_HEAD })]);
});

it.each(['approve', 'requestChanges'] as const)('leaves the verdict %s to a present person', async verdict => {
  const { result, claims, writes } = await publishFromWorkflow({ verdict });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
  expect({ claims, writes }).toEqual({ claims: [], writes: 0 });
});

it('sends the approval once when the person says yes to the step\'s question', async () => {
  const { result, questions, reviews, writes } = await publishFromWorkflow({ verdict: 'approve', approvedBy: 'person' });
  expect(questions).toEqual([{ action: actionId, verdict: expect.objectContaining({ kind: 'approve' }) }]);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'settled',
    publication: { verdict: { outcome: { kind: 'published', externalRef: '991' } } } } });
  expect(reviews).toEqual([expect.objectContaining({ event: 'APPROVE', commit_id: OBSERVED_HEAD })]);
  expect(writes).toBe(1);
});

it('does not take automatic checks for the person\'s yes', async () => {
  const { result, questions, writes } = await publishFromWorkflow({ verdict: 'approve', approvedBy: 'automaticChecks' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: false });
  expect({ questions: questions.length, writes }).toEqual({ questions: 1, writes: 0 });
});

it('still asks before another person\'s Workflow version publishes', async () => {
  const { claimResults, claims, writes } = await publishFromWorkflow({ verdict: 'comment', savedBy: 'somebody-else' });
  expect(claimResults).toEqual([expect.objectContaining({ kind: 'approval_request_created' })]);
  expect({ claims, writes }).toEqual({ claims: [], writes: 0 });
});

it('refuses a requester who does not own the publishing sign-in', async () => {
  const { result, claims, writes } = await publishFromWorkflow({ verdict: 'comment', requester: 'guest' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
  expect({ claims, writes }).toEqual({ claims: [], writes: 0 });
});
