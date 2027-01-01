import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor, TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema,
  projectExternalActionReviewCommentPublicationEnvelopeSelectionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowRunSummaryV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { ReviewCommentPublicationTransportRequestV1Schema } from '@happier-dev/protocol/reviews/comments/publicationTransport';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareEnrolledRunAction } from '@/daemon/workflows/heldWorkflowAction';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowApprovedOperationReader } from '@/daemon/workflows/workflowApprovedOperation';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createPluginInvocationActionsService, type PluginActionsServiceSeed } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/manifest';
import { GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_FIXTURE_REPOSITORY_ID, GITHUB_REPOSITORY_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { publishGithubPullRequestReviewAction } from '../../../../../packages/plugins/scm-github/src/triage/mutationOperations';
import { CONFIGURED_ACCOUNT, configuredInstance, json, OBSERVED_BASE, OBSERVED_HEAD, PULL_REQUEST_PATH, PULL_REQUEST_REF, pullRequestBody,
  REPOSITORY_KEY, REPOSITORY_PATH } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubMutation.test-support';
import { createStubGithubTransport, readRecordedJsonBody } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support';
import { createDaemonExternalActionContributedApprovalReplay } from './createDaemonExternalActionContributedInvoker';
import { createExternalActionRuntime } from './externalActionRuntime.testkit';

const localId = GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview;
const actionId = formatQualifiedPluginActionId({ pluginId: GITHUB_PLUGIN_ID, localId });

afterEach(() => {
  vi.unstubAllGlobals();
  resetInMemoryAccountSettingsContextForTests();
});

type Verdict = 'comment' | 'approve' | 'requestChanges';

function publicationInput(verdict: Verdict) {
  return { v: 1, instance: configuredInstance(), localRef: PULL_REQUEST_REF, routingToken: REPOSITORY_KEY,
    publicationPlan: { target: { providerId: 'github', configuredAccountId: CONFIGURED_ACCOUNT.accountId, subtarget: null,
      entryRef: { sourceId: `${GITHUB_PLUGIN_ID}/github-forge`, kindId: PULL_REQUEST_REF.kindId,
        collisionScope: PULL_REQUEST_REF.collisionScope, entryId: PULL_REQUEST_REF.entryId } },
      baseRevision: OBSERVED_BASE, headRevision: OBSERVED_HEAD, entries: [], verdict: { kind: verdict, body: 'Two things to look at.' } } };
}

const RUN_ID = '52bd37c4-99c6-41cf-90a5-3a1be2b1e031';
type StoredStart = 'by hand' | 'by a trigger' | 'by an Agent the owner said yes to';

/** The widest API token there is, deciding included. */
const tokenContext = { surface: 'api', authority: 'account_automation', actionCaller: { kind: 'host' }, externalActionCredential: {
  accountId: 'owner', principalId: 'principal', credentialId: 'credential', grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true } } } as const;

const namedPublishToken = { ...tokenContext, externalActionCredential: { ...tokenContext.externalActionCredential,
  grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } } } } as const;

/** The Run as its computer stored it, at the publish step the owner wrote. The step's context and its consent come from here. */
async function storePublishRun(start: StoredStart, verdict: Verdict) {
  const input = JSON.parse(JSON.stringify(publicationInput(verdict)));
  const definition = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'publish', actionId,
    input: Object.fromEntries(Object.entries(input).map(([key, value]) => [key, { kind: 'literal', value }])) }] };
  const definitionId = 'bd7ee83d-32c2-4eb1-9d35-efcf5212ef98';
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const savedBy = { kind: 'person', accountId: 'owner' };
  const accepted = WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', authoredDefinition: definition, definition,
    materializedLeaves: [{ sourceKey: '$root', blockId: 'publish', kind: 'action', selection: {}, authoredWorkspace: { kind: 'inherit' },
      executionTarget: { kind: 'detached_run' }, actionId, actionInput: input,
      actionContract: { inputSchema: { type: 'object' }, outputSchema: {}, secretInputPaths: [] } }],
    frozenChildren: {}, workDepth: 0, metadata: null, inputs: {}, machineId: 'machine-local', executionTarget: { kind: 'detached_run' },
    workspaceTarget: { project: { machineId: 'machine-local', directory: '/repo', checkoutRootPath: '/repo' } },
    source: start === 'by a trigger' ? { kind: 'automation', automationId: 'on-push', definitionId, revision, savedBy }
      : { kind: 'saved', definitionId, revision, savedBy },
    origin: { kind: 'direct', ...(start === 'by an Agent the owner said yes to' ? { startApprovedBy: { accountId: 'owner' },
      actionRequestAttributionV1: { requestRef: 'message', requester: { serverId: 'srv_home', accountId: 'owner' },
        persona: { serverId: 'srv_home', sessionId: 'asking-session' }, origin: null } }
      : { ...(start === 'by hand' ? { actionPolicy: { surface: 'ui', authority: 'present_user' } } : {}),
        authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'srv_home', accountId: 'owner' } } }) },
    // The review of an approved start names its steps, this one among them.
    ...(start === 'by an Agent the owner said yes to' ? { approvedOperation: { parent: { actionId: 'workflow.run.start', input: {} },
      approvedBy: { accountId: 'owner' }, steps: [{ actionId, input }] } } : {}),
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } });
  const triggerId = 'every-night';
  const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1,
    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: 2_000 } }),
    occurredAt: 2_000, evidence: { scheduledFor: 2_000 } });
  const storage = createWorkflowRunStorageTestkit({ runId: RUN_ID, accountId: 'owner', machineId: 'machine-local', state: 'running',
    origin: { kind: 'direct' }, keyCensus: createPlainWorkflowRunKeyCensusFixture({ runId: RUN_ID, accountId: 'owner' }),
    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'owner', runId: RUN_ID }, acceptedSnapshot: accepted })) });
  const actionRequestId = `${RUN_ID}/publish-step/0`;
  const content = (execution?: object) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: 'owner', runId: RUN_ID, recordId: 'publish-step', sequence: '1',
      parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'action', invocationPath: { blockId: 'publish', scope: [] }, attempt: '0',
      logicalInvocationRecordId: 'publish-step', ...(execution ? { execution } : {}) } as never }));
  await storage.execute({ operation: 'invocations.admit', runId: RUN_ID, parentAttempt: 0, expectedRevision: 0, checkpointEnvelope: '{}',
    invocations: [{ id: 'publish-step', sequence: '1', parentRecordId: 'root', memberOrdinal: '0', contentEnvelope: content() }] });
  await storage.execute({ operation: 'invocations.fact', runId: RUN_ID, invocationId: 'publish-step', invocationAttempt: '0',
    expectedContentRevision: '0', expectedLifecycle: 'pending', lifecycle: 'admitting',
    contentEnvelope: content({ kind: 'action', actionId, actionRequestId, localInputId: 'local', input }) });
  const reader = createWorkflowApprovedOperationReader({ nativeAccountId: 'owner', resolveEncryption: async () => ({ witness: { mode: 'plain' } }),
    // Run storage is the boundary; it returns the Run's own admitted origin.
    storage: { execute: async (request, options) => {
      const result = await storage.execute(request, options);
      return start === 'by a trigger' && request.operation === 'get' && result && typeof result === 'object' && 'run' in result ? { ...result,
        run: { ...WorkflowRunSummaryV1Schema.parse(result.run), origin: { kind: 'automation', automationId: 'on-push', cause } } } : result;
    } } });
  return { reader, context: { ...buildWorkflowActionContext({ runId: RUN_ID, source: accepted.source, sourceKey: '$root',
    authorization: accepted.authorization, ...(accepted.origin ? { origin: accepted.origin } : {}),
    ...(start === 'by a trigger' ? { automationId: 'on-push', automationCause: cause } : {}) }), actionRequestId } };
}

/**
 * Runs the real GitHub publish step with the step context of a Run that a schedule started. The Run's starter, trigger and
 * saved version are written here, so how a trigger hands them to its step isn't covered. `approvedBy` is the answer the
 * daemon hands over when it runs the approved step again; storing the question and waiting for it isn't covered.
 */
async function publishFromWorkflow(input: Readonly<{ verdict: Verdict; savedBy?: string; requester?: string; approvedBy?: 'person' | 'automaticChecks' | 'nobody';
  /** The person set the trigger to ask before a Run that somebody outside can start changes something. */
  triggerAsks?: true;
  /** Next to the saved Allow, an Ask first for the same Action. */
  savedAsk?: true;
  /** The Run comes from its own stored record, with default settings, and its question is stored and answered. */
  stored?: Readonly<{ start: StoredStart; answer?: 'approve' | 'reject'; answeredWith?: 'token' }>;
  /** An API token with the named grant calls the publish Action itself. */
  token?: true;
  enrolled?: true | 'full guest' }>) {
  let outcome: Readonly<{ result: unknown; stored?: Readonly<{ asked: string | null; writesBeforeAnswer: number; decided?: unknown }>; questions: unknown[]; claims: unknown[]; claimResults: unknown[]; reviews: unknown[]; writes: number }> | undefined;
  // Unless the test answers the step's question, the person saved Allow for the publish Action in their Workflows.
  const settings = accountSettingsParse({ actionsSettingsV1: {
    v: 1,
    ...((input.approvedBy && input.approvedBy !== 'nobody') || input.stored || input.token ? {} : {
      approvalWaivedSurfaces: { [actionId]: ['agent'] },
      ...(input.savedAsk ? { actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } } : {}),
    }),
  } });
  await withConfiguredDaemonTestHome({ prefix: 'workflow-review-publication-', env: { HAPPIER_ACCOUNT_SETTINGS_MODE: 'auto' } }, async () => {
    const home = 'https://workflow-review-publication.example.invalid';
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    await updateMachineRegistration(() => ({ machineId: 'machine-local' }));
    const machineId = 'machine-local';
    const installation = input.enrolled ? await readOrCreateInstallationIdentity() : undefined;
    const pressedRequester = input.enrolled === 'full guest' ? 'guest' : 'owner';
    const restricted = input.enrolled === 'full guest' ? credentials : installation ? { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner', sid: 'installed',
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      restrictedMachine: { v: 1, homeId: 'srv_home', machineId, installationId: installation.installationId },
    })).toString('base64url')}.signature`, encryption: null } : undefined;
    const actionInput = publicationInput(input.verdict);
    const publication = { action: { pluginId: GITHUB_PLUGIN_ID, localId }, input: { ...actionInput,
      publicationPlan: { ...actionInput.publicationPlan, entries: input.enrolled ? [{
        happierCommentId: 'selected-comment', expectedServerRevision: 1, placement: 'summary',
        anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
        body: 'Check the failure path.',
      }] : [] } } };
    const creationKey = `workflow:${RUN_ID}:publish-step`;
    const app = Fastify();
    const socket = await createRequesterCurrentnessSocketHarness();
    const features = registerAccountHomeHttp(app, { accountId: 'owner', serverId: 'srv_home', settings });
    registerPlainArtifactRoutes(app, 'owner');
    app.get('/v1/account/security', async () => ({ v: 1, encryptionMode: 'plain', nativeEmail: null,
      password: { status: 'not_enrolled', revision: null } }));
    if (restricted && installation) app.post(bindExternalActionExecutionAuthorizationHttpPathV1('action.invoke'), async request => {
      const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.body);
      expect(request.headers.authorization).toBe(`Bearer ${restricted.token}`);
      expect(request.headers[PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]).toEqual(expect.any(String));
      expect(body).toMatchObject({ machineId, enrolledWorkflowRunStep: { runId: RUN_ID, creationKey },
        envelope: { v: 1, requestId: creationKey, input: publication } });
      return { v: 1, token: 'home-signed-publish-step', binding: { actionId: 'action.invoke', contributedActionId: actionId,
        authentication: { kind: 'account', tokenEpoch: 0 }, accountId: pressedRequester, custodianAccountId: 'owner',
        accountEncryptionMode: 'plain', admittedMachineRole: 'use', serverIdentityId: 'srv_home',
        machineId, installationId: installation.installationId, requestId: creationKey, target: { kind: 'machine', machineId },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope), restrictedTarget: true,
        enrolledWorkflowRunStep: { runId: RUN_ID, creationKey, pressed: true },
        reviewCommentPublicationSelection: projectExternalActionReviewCommentPublicationEnvelopeSelectionV1({ actionId: 'action.invoke', envelope: body.envelope }),
      } };
    });
    const claims: unknown[] = [];
    const claimResults: unknown[] = [];
    app.post('/v1/reviews/comments/publication/claim', async (request, reply) => {
      if (input.enrolled && request.headers.authorization !== `Bearer ${credentials.token}`) {
        return reply.code(401).send({ error: 'invalid_token', reason: 'verification_purpose' });
      }
      const claim = ReviewCommentPublicationTransportRequestV1Schema.parse(request.body);
      claims.push(claim);
      const entries = claim.entries.map(({ happierCommentId, publicationCorrelationId }) => ({ happierCommentId, publicationCorrelationId }));
      const disposition = claim.settlement ? 'reconcile' : 'dispatch';
      const instruction = claim.settlement ? 'confirmed' : 'dispatch';
      return { disposition, dispatchToken: claim.settlement ? null : 'dispatch-token', publicationPlanId: claim.publicationPlanId,
        entries, verdict: claim.verdict, instructions: { entries: entries.map(() => instruction), verdict: claim.verdict ? instruction : null },
        priorResult: claim.settlement?.result ?? null };
    });
    const restoreHttp = installAxiosFastifyAdapter({ app, origin: home });
    vi.stubGlobal('fetch', async () => Response.json(features));
    const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
      serverId: 'home', serverIdentityId: 'srv_home', serverApiUrl: home, machineId: 'machine-local', pluginActionExecutionOwner: 'current_process',
      actionsSettingsProvider: createActionSettingsProvider({ getAccountSettings: () => settings }) });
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
        if (path === REPOSITORY_PATH || path === `/repositories/${GITHUB_FIXTURE_REPOSITORY_ID}`) return json(GITHUB_REPOSITORY_RESPONSE);
        return json([]);
      },
    });
    const runtime = createExternalActionRuntime('global', GITHUB_PLUGIN_ID, undefined, undefined, undefined, value => { seed = value; },
      undefined, 'writesRemote', undefined, { localId, surfaces: ['agent'],
        run: async value => await publishGithubPullRequestReviewAction(value, github.context) as unknown as JsonValue });
    const lease: PluginRuntimeRegistryLease = { registry: runtime, source: 'committed', durableRevision: 1, release: async () => {} };
    const questions: unknown[] = [];
    const run = input.stored ? await storePublishRun(input.stored.start, input.verdict) : undefined;
    let question: TargetActionApprovalRequestV1 | null = null;
    const readQuestion = async () => question;
    const workflows = createActionExecutor({ ...(run ? {
      readApprovedOperation: async request => request.runId ? await run.reader({ ...request, runId: request.runId }) : null,
      approvalsGet: readQuestion,
      targetActionApprovalReplay: createDaemonExternalActionContributedApprovalReplay({ credentials, acquireRuntimeRegistryLease: async () => lease,
        isApprovalExecutionOriginCurrent: async () => true,
        targetActionApprovals: { targetActionApprovalsGet: readQuestion, targetActionApprovalsUpdate: async ({ request }) => {
          question = TargetActionApprovalRequestV1Schema.parse(request);
          return { ok: true };
        } } }),
    } : {}), invokeContributedAction: createCommittedContributedActionInvoker({
      acquireRuntimeRegistryLease: async () => lease,
      ...(run ? { requestCurrentIntent: createTargetActionCurrentIntentAdapter({ read: readQuestion,
        create: async request => { question = request; return { artifactId: 'publish-question' }; } }) } : {}),
      ...(input.approvedBy ? { requestCurrentIntent: async ({ action, fingerprint }) => {
        questions.push({ action: action.qualifiedId, verdict: (action.input as { publicationPlan: { verdict: unknown } }).publicationPlan.verdict });
        if (input.approvedBy === 'nobody') return { status: 'unavailable', code: 'approval_rejected' };
        return { status: 'approved', fingerprint, artifactId: 'publish-question', personReviewed: input.approvedBy === 'person' };
      } } : {}) }) });
    const requester = input.requester ?? 'owner';
    const context = run?.context ?? buildWorkflowActionContext({ runId: input.enrolled ? RUN_ID : 'run-1', sourceKey: '$root',
      source: { kind: 'saved', definitionId: 'publish-review', revision: 1, savedBy: { accountId: input.savedBy ?? requester } } as never,
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } as never,
      origin: { authenticatedStarterV1: { requestRef: 'start', requester: { serverId: 'srv_home', accountId: requester } },
        ...(input.triggerAsks ? { actionPolicy: { approvalProfileId: 'builtin:external_restricted', approvalProfileSource: 'trigger' } } : {}) } as never,
      automationId: 'on-push', automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'schedule',
        triggerRevision: 1, occurredAt: 2_000, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 2_000 } }),
    }, { serverId: 'srv_home', accountId: requester, installationId: 'installation-1', machineId: 'machine-local' } as never);
    try {
      publishAccountActionSettings(credentials.token, settings.actionsSettingsV1);
      // A token's call reaches the computer through its own host, so it goes through the real one here.
      const executionContext = { ...(input.token ? namedPublishToken : context), serverId: run ? 'server-external' : 'home',
        serverIdentityId: 'srv_home', runtimeAccountId: 'owner', executionRunTargetMachineId: machineId };
      let result;
      if (restricted && installation) {
        const prepared = await prepareEnrolledRunAction({ credentials: restricted, runId: RUN_ID, machineId,
          serverId: 'home', serverIdentityId: 'srv_home', serverHttpBaseUrl: home,
          admission: { pressed: { runId: RUN_ID, accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } },
            machineAdmission: { actorAccountId: pressedRequester, custodianAccountId: 'owner', machineId,
              installationId: installation.installationId, role: 'use', encryptionMode: 'plain' },
            verifyMachineAdmissionCurrent: async () => true },
          isAcceptedStep: (key, stepAction) => key === creationKey && stepAction === 'action.invoke',
          prepare: signed => workflows.prepare('action.invoke', publication, signed),
        }, 'action.invoke', publication, { ...executionContext, executionRunWorkflowRunId: RUN_ID,
          actionRequestId: creationKey, workflowSessionInput: { purpose: 'invocation', runId: RUN_ID, invocationRecordId: 'publish-step' },
          signExternalActionApprovalInput: ({ authorization, ...request }) => signExternalActionApprovalInputV1({
            ...request, authorizationToken: authorization.token, privateKey: installation.privateKey,
          }),
        }, {
          actionRecordId: 'publish-step',
          trackPreparation: async prepare => await prepare(),
          read: async () => undefined,
          ask: async () => { throw new Error('The saved Allow should not open a Workflow approval'); },
        });
        if (!prepared) throw new Error('The Run did not use its enrolled computer');
        result = prepared.kind === 'ready' ? await prepared.invocation.run() : prepared.result;
      } else {
        result = await (input.token ? executor : workflows).execute('action.invoke', publication, executionContext);
      }
      const countWrites = () => github.requests.filter(request => request.method !== 'GET').length;
      const answer = async () => {
        const open = await readQuestion();
        const asked = open?.summary ?? null;
        const writesBeforeAnswer = countWrites();
        if (!open || !input.stored?.answer) return { asked, writesBeforeAnswer };
        return { asked, writesBeforeAnswer, decided: await workflows.execute('approval.request.decide',
          { artifactId: 'publish-question', decision: input.stored.answer },
          { ...(input.stored.answeredWith === 'token' ? tokenContext : { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }), serverIdentityId: 'srv_home', runtimeAccountId: 'owner' }) };
      };
      const stored = run ? await answer() : undefined;
      outcome = { result, ...(stored ? { stored } : {}), questions, claims, claimResults, reviews, writes: countWrites() };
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

it('publishes the admitted Workflow Run step on a Restricted installation', async () => {
  const { result, claims, claimResults, reviews, writes } = await publishFromWorkflow({ verdict: 'comment', enrolled: true });
  expect(result, JSON.stringify([result, claimResults])).toMatchObject({ ok: true, result: { kind: 'settled',
    publication: { entries: [{ happierCommentId: 'selected-comment', outcome: { kind: 'published', externalRef: '991' } }] } } });
  expect(claims).toHaveLength(2);
  expect(reviews).toEqual([expect.objectContaining({ event: 'COMMENT', body: expect.stringContaining('Check the failure path.') })]);
  expect(writes).toBe(1);
});

it('carries a Restricted guest’s admitted Workflow step on a Full installation without using the owner’s Review access', async () => {
  const { result, claims, reviews, writes } = await publishFromWorkflow({ verdict: 'comment', enrolled: 'full guest', requester: 'guest' });
  expect(result).toMatchObject({ ok: false, errorCode: 'review_comment_account_custody_denied' });
  expect({ claims, reviews, writes }).toEqual({ claims: [], reviews: [], writes: 0 });
});

it.each([['approve', 'APPROVE'], ['requestChanges', 'REQUEST_CHANGES']] as const)('sends the verdict %s once, unasked, when the person saved Allow for it', async (verdict, event) => {
  const { result, claimResults, reviews, writes } = await publishFromWorkflow({ verdict });
  expect(result, JSON.stringify([result, claimResults])).toMatchObject({ ok: true, result: { kind: 'settled',
    publication: { verdict: { outcome: { kind: 'published', externalRef: '991' } } } } });
  expect(reviews).toEqual([expect.objectContaining({ event, commit_id: OBSERVED_HEAD })]);
  expect(writes).toBe(1);
});

it.each([
  ['its trigger asks because somebody outside can start it', { triggerAsks: true }],
  ['the same Action also has Ask first', { savedAsk: true }],
] as const)('asks despite a saved Allow when %s', async (_reason, setup) => {
  const { result, questions, claims, writes } = await publishFromWorkflow({ verdict: 'approve', approvedBy: 'nobody', ...setup });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: false });
  expect({ questions, claims, writes }).toEqual({ questions: [{ action: actionId, verdict: expect.objectContaining({ kind: 'approve' }) }], claims: [], writes: 0 });
});

it.each([
  ['another person\'s Workflow version', { savedBy: 'somebody-else' }],
  ['a requester without the publishing sign-in', { requester: 'guest' }],
] as const)('sends no verdict for %s, also with a saved Allow', async (_reason, setup) => {
  const { result, claims, writes } = await publishFromWorkflow({ verdict: 'approve', ...setup });
  expect(result, JSON.stringify(result)).not.toMatchObject({ result: { kind: 'settled' } });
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

describe('with default settings', () => {
  it.each(['by hand', 'by a trigger', 'by an Agent the owner said yes to'] as const)('asks before a Run started %s approves, and sends it once after the yes', async start => {
    const { result, stored, reviews, writes } = await publishFromWorkflow({ verdict: 'approve', stored: { start, answer: 'approve' } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'publish-question' } });
    expect(stored).toMatchObject({ asked: 'Write', writesBeforeAnswer: 0 });
    expect(reviews, JSON.stringify(stored)).toEqual([expect.objectContaining({ event: 'APPROVE', commit_id: OBSERVED_HEAD })]);
    expect(writes).toBe(1);
  });

  it('sends nothing after a no', async () => {
    const { stored, claims, writes } = await publishFromWorkflow({ verdict: 'requestChanges', stored: { start: 'by hand', answer: 'reject' } });
    expect(stored).toMatchObject({ asked: 'Write', decided: { ok: true } });
    expect({ claims, writes }).toEqual({ claims: [], writes: 0 });
  });

  it('keeps an API token from answering a question about a verdict', async () => {
    const answered = await publishFromWorkflow({ verdict: 'approve', stored: { start: 'by hand', answer: 'approve', answeredWith: 'token' } });
    expect(answered.stored).toMatchObject({ asked: 'Write', decided: { ok: false, errorCode: 'present_user_required' } });
    expect(answered.writes).toBe(0);
  });

  it.each(['approve', 'requestChanges'] as const)('refuses %s even with the named publish grant', async verdict => {
    const { result, claims, writes } = await publishFromWorkflow({ verdict, token: true });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect({ claims, writes }).toEqual({ claims: [], writes: 0 });
  });

  it.each(['by hand', 'by a trigger'] as const)('publishes a comment from a Run started %s without a question', async start => {
    const { result, stored, reviews } = await publishFromWorkflow({ verdict: 'comment', stored: { start } });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'settled' } });
    expect(stored).toMatchObject({ asked: null });
    expect(reviews).toEqual([expect.objectContaining({ event: 'COMMENT' })]);
  });
});
