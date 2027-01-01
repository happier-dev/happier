import { describe, expect, it } from 'vitest';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { resolveBuiltinWorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { resolveWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionResolverV1';
import { input, literal, result } from '@happier-dev/protocol/workflows/builtins/definitionParts';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { buildApprovalExecutionOriginV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { ApprovalRequestV2Schema, SessionAgentSpawnPolicyV1StrictSchema } from '@happier-dev/protocol';
import { compileActionInputJsonSchema } from '@happier-dev/protocol/actions/actionInputJsonSchemaValidation';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { ActionDefinitionV1Schema } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { isApprovalRequiredByActionsSettings } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { normalizeActionsSettingsV1, setActionApprovalOverride, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createPluginActionInvocation, pluginActionDeclarationRequiresConfirmationForInput } from '@happier-dev/protocol/plugins/actions/invocation';
import { freezeWorkflowActionContractV1, projectActionDefinitionForExternalDiscovery } from '@happier-dev/protocol/actions/actionCatalog';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { materializeWorkflowAcceptedSnapshotV1, type WorkflowMaterializationAdmissionV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { createPullRequestReviewWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/pullRequestReview';
import { reviewReviewerIdsForStartV1, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { SCM_HOSTING_PULL_REQUEST_LIFECYCLE_ACTIONS_V1 } from '@happier-dev/protocol/scm/pullRequestLifecycleActionsV1';
import { createWorkflowAccountRunActionOwner, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createWorkflowActionAdmissionReader, projectAutomationInvocationCaller, projectWorkflowTriggerEventInvocationBinding,
  withWorkflowStepAdmissionWitness, type WorkflowApprovalReplayAdmission } from './workflowActionAdmission';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '../externalActions/daemonExternalActionTargetResolver';
import { createCommittedContributedActionSchemaReader, projectDaemonContributedActionDefinition } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { projectContributedActionFailure } from '@/plugins/runtime/invocation/actions/contributedActionFailure';
import { createTargetActionExecutor, type TargetActionCurrentIntentRequest, type TargetActionCurrentIntentResult } from '@/plugins/runtime/invocation/actionExecutor';
import { createUnavailablePluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/triage/src/manifest';
import { TriagePreparePullRequestReviewInputV1Schema, TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1 } from '../../../../../packages/plugins/triage/src/actions/entrySessionProtocol';
import { createTriagePullRequestReviewActionTestkit, TESTKIT_OBSERVED_REVISION } from '../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support';
import { parseGithubResourceUrl } from '../../../../../packages/plugins/scm-github/src/triage/locator';
import { normalizeGithubRepositoryEventForAutomation } from '../../../../../packages/plugins/scm-github/src/observations/githubRepositoryEventNormalization';
import { capturedRepositoryPullRequestEvent } from '../../../../../packages/plugins/scm-github/src/observations/testkit/githubRepositoryPullRequestEvent.fixture';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineProtocolJsonValue } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_MANIFEST as GITHUB_MANIFEST } from '../../../../../packages/plugins/scm-github/src/manifest';
import { activate as activateGithub, activateAccount as activateGithubAccount } from '../../../../../packages/plugins/scm-github/src/activate';
import { GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution';
import { GITHUB_FIXTURE_REPOSITORY_ID, GITHUB_REPOSITORY_RESPONSE } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { CONFIGURED_ACCOUNT, configuredInstance, json, PULL_REQUEST_PATH, PULL_REQUEST_REF, pullRequestBody,
  REPOSITORY_KEY, REPOSITORY_PATH } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubMutation.test-support';
import { createStubGithubTransport, readRecordedJsonBody } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '../../../../../packages/plugins/scm-github/src/githubAutomationEvents';
import { createWorkflowCoordinator, WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createInMemoryWorkflowCoordinatorStore } from './workflowCoordinator.testkit';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createProductionWorkflowRunCoordinator } from './production';
import { createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { observeWorkflowInvocationRecoveryEvidence } from './invocationRecoveryObserver';
import preManualPrEvent from './pullRequestReviewEvent.preManual.fixture.json';

const event = { pluginId: 'example.forge', localId: 'pull-request' };
const workspace = { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' };
const automationId = 'scheduled-pr-review';
const pluginEventCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: 'forge-1', triggerRevision: 1,
  triggerKind: 'pluginEvent', occurredAt: 1_714_000_000_000, occurrenceKey: 'A'.repeat(43),
  evidence: { eventRef: event, sourceSelectorId: '9d5af559-2c82-4c22-b6a0-ecabce38a631' } });

async function createPrWorkflow(options?: Readonly<{ baseRules?: Record<string, unknown>; standardReview?: Record<string, unknown>;
  withoutSelectedWorkspace?: boolean; manual?: boolean; missingRepository?: boolean; repositoryConnected?: () => boolean;
  observationFailure?: NonNullable<Parameters<typeof createTriagePullRequestReviewActionTestkit>[0]>['observationFailure'];
  replacePrepareOccurrence?: Readonly<{ baseSha: string; headSha: string }>;
  publication?: Readonly<{
    definition: ReturnType<typeof projectDaemonContributedActionDefinition>;
    invoke: (input: unknown) => Promise<unknown>;
  }>;
  prepareApproval?: Readonly<{
    request: (request: TargetActionCurrentIntentRequest) => Promise<TargetActionCurrentIntentResult>;
    observe: () => Promise<ActionExecuteResult>;
    policy?: ActionsSettingsV1;
  }>;
}>) {
  const reviews: unknown[] = [];
  const preparations: unknown[] = [];
  const preparationResults: unknown[] = [];
  const approvalReplayContexts: ActionExecutorContext[] = [];
  const source = await createTriagePullRequestReviewActionTestkit({
    baseRules: options?.baseRules,
    ...(options?.manual ? { manualCheckout: {
      ...(options.missingRepository ? {} : { repository: 'example/repository' }), prState: 'closed',
    } } : {}),
    repositoryConnected: options?.repositoryConnected,
    observationFailure: options?.observationFailure,
    resolveManualResourceNumber: resource => {
      const route = parseGithubResourceUrl(resource);
      return route?.kindId === 'pull-request' && route.owner === 'example' && route.name === 'repository' ? route.number : undefined;
    },
    executeReview: async raw => {
      reviews.push(raw);
      const input = ReviewStartInputSchema.parse(raw);
      return { intent: 'review', sessionId: input.sessionId,
        results: reviewReviewerIdsForStartV1(input).map(key => ({ key, ok: true, result: { runId: `run-${key}` } })) };
    },
  });
  const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
  const definitions = manifest.contributes.actions.map(action => options?.manual
    ? projectDaemonContributedActionDefinition(manifest, action) : ActionDefinitionV1Schema.parse({
    kindVersion: 1, id: `${PLUGIN_MANIFEST.id}/actions/${action.id}`, title: resolvePluginLocalizedStringV2Text(action.title),
    description: null, safety: action.dangerLevel === 'safe' ? 'safe' : 'danger', placements: [], slash: null, bindings: null, examples: null,
    surfaces: { agent: true }, inputHints: null, inputSchema: action.inputSchema, outputSchema: action.resultSchema,
  }));
  const publication = options?.publication;
  if (publication) definitions.push(publication.definition);
  const list = () => definitions;
  const prepareDeclaration = manifest.contributes.actions.find(action => action.id === 'entries/prepare-pull-request-review-v1')!;
  const prepareActionId = `${PLUGIN_MANIFEST.id}/actions/${prepareDeclaration.id}`;
  const prepareInvocation = createPluginActionInvocation({ pluginId: manifest.id, localId: prepareDeclaration.id,
    declaration: prepareDeclaration, inputSchema: prepareDeclaration.inputSchema,
    occurrenceSignal: new AbortController().signal, isCurrent: () => true });
  const createPrepareTarget = (input: ReturnType<typeof projectNativeJsonValueForTransport>,
    requestCurrentIntent: (request: TargetActionCurrentIntentRequest) => Promise<TargetActionCurrentIntentResult>,
    policy: ActionsSettingsV1 = normalizeActionsSettingsV1(undefined),
    invocationContext?: Parameters<typeof source.invoke>[2]) =>
    createTargetActionExecutor({
      resolve: () => ({
        qualifiedId: prepareActionId,
        pluginId: PLUGIN_MANIFEST.id, localId: prepareDeclaration.id, occurrenceId: 'triage-1',
        sourceCustody: { kind: 'development', registeredRootId: 'triage' },
        dangerLevel: prepareDeclaration.dangerLevel, scopes: prepareDeclaration.scopes, surfaces: prepareDeclaration.surfaces,
        confirmation: prepareDeclaration.confirmation, confirmationWhen: prepareDeclaration.confirmationWhen,
        approvalRequiredByActionSettings: isApprovalRequiredByActionsSettings(prepareActionId, policy, { surface: 'agent' },
          'danger', pluginActionDeclarationRequiresConfirmationForInput(prepareDeclaration, 'agent', input, 'account_automation')),
        hostAccess: [], input, policyFingerprint: 'b'.repeat(64),
      }),
      resolveAuthorizationFacts: () => ({
        generation: { targetGeneration: 'triage-1', appliedGeneration: 'triage-1', desiredGeneration: 'triage-1' },
        resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
      }),
      resolveHostBinding: async action => ({
        action, serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'triage-test-binding'),
      }),
      requestCurrentIntent,
      invoke: async admitted => ({ status: 'executed', value: await source.invoke(admitted.localId,
        projectNativeJsonValueForTransport(admitted.input), invocationContext) }),
    });
  const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
    resolveSessionReference: async ({ sessionId }) => sessionId
      ? { kind: 'unique', address: { serverId: 'server-a', sessionId } } : { kind: 'none' },
    listContributedActionDefinitions: list, readContributedActionSchemas: createCommittedContributedActionSchemaReader(list),
    invokeContributedAction: async request => {
      let input = projectNativeJsonValueForTransport(request.input);
      if (publication && request.action.pluginId === GITHUB_MANIFEST.id
        && request.action.localId === GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview) {
        return { ok: true, result: await publication.invoke(input) };
      }
      const caller = projectAutomationInvocationCaller(request.context.actionCaller);
      if (request.action.localId === prepareDeclaration.id) {
        if (options?.replacePrepareOccurrence) {
          const operand = TriagePreparePullRequestReviewInputV1Schema.parse(input);
          if ('kind' in operand || operand.reviewTarget.comparisonSource.kind !== 'pullRequest') throw new Error('Expected lifecycle Prepare');
          const { baseSha, headSha } = options.replacePrepareOccurrence;
          input = projectNativeJsonValueForTransport({ ...operand, expectedHeadSha: headSha, reviewTarget: { ...operand.reviewTarget, occurrenceNativeRevision: headSha,
            comparisonSource: { ...operand.reviewTarget.comparisonSource, locator: {
              ...operand.reviewTarget.comparisonSource.locator, baseOid: baseSha, headOid: headSha,
            } } } });
        }
        const admitted = prepareInvocation.prepare(input);
        if (admitted.kind === 'settled') {
          return projectContributedActionFailure({ errorCode: admitted.result.code, error: admitted.result.message,
            actionHandlerInvocation: 'notStarted' });
        }
        preparations.push(input);
        if (options?.prepareApproval) {
          approvalReplayContexts.push(request.context);
          const execution = await createPrepareTarget(input, options.prepareApproval.request, options.prepareApproval.policy).execute({
            pluginId: PLUGIN_MANIFEST.id, localId: prepareDeclaration.id, input, surface: 'agent', invocationAuthority: 'account_automation',
          });
          if (execution.status !== 'deferred') throw new Error(`Expected deferred Prepare, received ${execution.status}`);
          return { ok: true, result: { kind: 'approval_request_created', artifactId: execution.artifactId,
            actionId: `${PLUGIN_MANIFEST.id}/actions/${prepareDeclaration.id}` } };
        }
      }
      try {
        const result = await source.invoke(request.action.localId, input, {
          ...(caller ? { caller } : {}),
          ...projectWorkflowTriggerEventInvocationBinding(request.context, caller),
        });
        if (request.action.localId === prepareDeclaration.id) preparationResults.push(result);
        return { ok: true, result };
      } catch (error) {
        if (!isPluginError(error)) throw error;
        return projectContributedActionFailure({
          errorCode: error.code, error: error.message, data: projectNativeJsonValueForTransport(error.data),
        });
      }
    } });
  const action = { executor, buildContext: async (params: Parameters<typeof buildWorkflowActionContext>[0]) => buildWorkflowActionContext(params),
    ...(options?.prepareApproval ? { observeApproval: options.prepareApproval.observe } : {}),
    observeRun: async () => { throw new Error('Triage returns the admitted Review'); } };
  let workspaceReads = 0;
  const newRun = () => {
    // Production binds a coordinator store and its frontier to one Workflow Run.
    const store = createInMemoryWorkflowCoordinatorStore();
    const coordinator = createWorkflowCoordinator({ store,
      executeStep: async () => { throw new Error('Review engines belong to the Review Action'); },
      resolveWorkspace: async () => { workspaceReads++; return { ok: true, workspace }; },
      action });
    return { store, coordinator };
  };
  const definition = createPullRequestReviewWorkflowV1(event);
  const { v: _version, reviewTarget, ...savedInputs } = source.savedInput;
  const { workspace: _selectedWorkspace, ...unplacedRequest } = savedInputs.request;
  const inputs = Object.fromEntries(Object.entries({ ...savedInputs,
    ...(options?.withoutSelectedWorkspace ? { request: unplacedRequest } : {}),
    quickReview: { reviewers: [{ kind: 'engine', engineId: 'engine-a' }], instructions: 'Quick composition' },
    standardReview: options?.standardReview ?? { reviewers: [{ kind: 'engine', engineId: 'engine-a' }, { kind: 'engine', engineId: 'engine-b' }], instructions: 'Standard composition' },
  }).map(([key, value]) => [key, projectNativeJsonValueForTransport(value)]));
  const address = { serverId: 'server-a', sessionId: source.savedInput.sessionId };
  const materialize = async (runId: string, admission: WorkflowMaterializationAdmissionV1, workflow = definition,
    runInputs = inputs, originSessionId?: string, scheduled = false, pluginEvent = false,
    catalogSource?: Readonly<{ kind: 'catalog'; ref: string; version: number | string }>, triggerAsksBeforeChanges = false) => {
    const scheduledFor = 1_714_000_000_000;
    const cause = pluginEvent ? pluginEventCause : AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: 'schedule-1', triggerKind: 'schedule',
      triggerRevision: 1, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: 'schedule-1',
        evidence: { v: 1, kind: 'schedule', scheduledFor } }), occurredAt: scheduledFor, evidence: { scheduledFor } });
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: workflow,
      context: { source: catalogSource ?? (scheduled || pluginEvent ? { kind: 'automation', automationId } : { kind: 'inline' }),
        inputs: runInputs, machineId: workspace.machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
        origin: { kind: 'direct', ...(originSessionId ? { originSessionId } : {}),
          ...(triggerAsksBeforeChanges ? { actionPolicy: { authority: 'account_automation' as const,
            approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, approvalProfileSource: 'trigger' as const,
          } } : {}) },
        ...(scheduled || pluginEvent ? { actionCaller: { kind: 'automationRun', runId, automationId, cause } } : {}),
        authorization: { principal: { kind: 'host' } } },
      admission,
      effects: { resolveTargetAvailability: async () => true,
        resolveSessionTarget: async () => ({ address, machineId: workspace.machineId }),
        admitSessionAuthority: async () => true,
        readActionContract: async id => {
          const action = definitions.find(item => item.id === id);
          return action ? freezeWorkflowActionContractV1(action) : null;
        } } });
    if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
    return { ...accepted.snapshot, runId, ...(scheduled ? { automationCause: cause } : {}) };
  };
  const admitted = async (runId: string, authorAssociation: string, headSha = TESTKIT_OBSERVED_REVISION.headSha, number = 17,
    action: typeof SCM_HOSTING_PULL_REQUEST_LIFECYCLE_ACTIONS_V1[number] = 'opened', catalog = false,
    baseSha?: string, automation = false, historical = false,
    authoredWorkflow?: { definition: typeof definition; inputs: typeof inputs }, triggerAsksBeforeChanges = false) => {
    // The provider HTTP boundary supplies native facts. Keep its real classifier
    // and normalization on the path into the workflow's author-approval branch.
    const nativeAssociation = authorAssociation === 'internal' ? 'MEMBER'
      : authorAssociation === 'external' ? 'CONTRIBUTOR' : undefined;
    const providerEvent = { ...capturedRepositoryPullRequestEvent, payload: {
      ...capturedRepositoryPullRequestEvent.payload, action: action === 'merged' ? 'closed' : action,
      pull_request: { ...capturedRepositoryPullRequestEvent.payload.pull_request, number,
        user: { id: 101, login: 'first-contributor', type: 'User' },
        ...(nativeAssociation === undefined ? {} : { author_association: nativeAssociation }),
        merged: action === 'merged',
        head: { ...capturedRepositoryPullRequestEvent.payload.pull_request.head, sha: headSha },
        base: { ...capturedRepositoryPullRequestEvent.payload.pull_request.base, sha: baseSha } },
    } };
    const normalized = normalizeGithubRepositoryEventForAutomation(providerEvent, {
      v: 1, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets',
    }, GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle).observation;
    if (!normalized || !('pullRequest' in normalized.payload)) throw new Error('Provider emitted no PR lifecycle occurrence');
    const sourceTarget = 'reviewTarget' in normalized.payload ? normalized.payload.reviewTarget : undefined;
    if (!sourceTarget || !('comparisonSource' in sourceTarget) || sourceTarget.comparisonSource.kind !== 'pullRequest') {
      throw new Error('Provider emitted no PR comparison');
    }
    const catalogSource = catalog ? await resolveWorkflowDefinitionRefV1('builtin:review-pull-request', { event }) : null;
    if (catalog && !catalogSource) throw new Error('Missing built-in for the admitted Event');
    const authored = historical ? WorkflowDefinitionV1Schema.parse(preManualPrEvent.recipe) : catalogSource?.definition ?? authoredWorkflow?.definition ?? definition;
    return materialize(runId, { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('No native leaf admission'); },
      eventOccurrence: { event, payload: { pullRequest: projectNativeJsonValueForTransport(normalized.payload.pullRequest), reviewTarget: {
        ...sourceTarget, entryRef: { ...reviewTarget.entryRef, entryId: sourceTarget.entryRef.entryId },
        lastKnownLocator: reviewTarget.lastKnownLocator,
        comparisonSource: { ...sourceTarget.comparisonSource, locator: {
          ...(baseSha === undefined ? { baseOid: reviewTarget.comparisonSource.locator.baseOid } : {}),
          ...sourceTarget.comparisonSource.locator, providerId: reviewTarget.comparisonSource.locator.providerId,
          repository: reviewTarget.comparisonSource.locator.repository,
        } },
      } } } }, authored, authoredWorkflow?.inputs ?? inputs, undefined, false, automation,
      automation && catalogSource?.kind === 'catalog' ? { kind: 'catalog', ref: catalogSource.ref, version: catalogSource.version } : undefined,
      triggerAsksBeforeChanges);
  };
  const manualPreparation = (runId: string, scheduled = false) => {
    const [lifecycle] = definition.blocks;
    const author = lifecycle?.kind === 'if' ? lifecycle.then[0] : undefined;
    const prepare = author?.kind === 'if' ? author.then[0] : undefined;
    if (prepare?.kind !== 'action') throw new Error('Missing PR preparation Action');
    if (!scheduled) return materialize(runId, { kind: 'user' }, { ...definition, blocks: [prepare] });
    const { ruleOccurrence: _event, ...input } = prepare.input;
    return materialize(runId, { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('No Agent step'); } },
      { ...definition, blocks: [{ ...prepare, input: { ...input,
        reviewTarget: { kind: 'literal', value: projectNativeJsonValueForTransport(reviewTarget) },
        expectedHeadSha: { kind: 'literal', value: TESTKIT_OBSERVED_REVISION.headSha },
      } }] }, inputs, undefined, true);
  };
  return { source, reviews, preparations, preparationResults, approvalReplayContexts, action, ...newRun(), newRun, admitted, inputs, manualPreparation, createPrepareTarget,
    manual: (runId: string, pullRequest: string, inSession: boolean, scheduled = false) =>
      materialize(runId, scheduled ? { kind: 'trigger', workDepth: 0, admitLeaf: async () => { throw new Error('No Agent step'); } }
        : { kind: 'user' }, resolveBuiltinWorkflowDefinitionV1('review-pull-request')!.definition,
        { pullRequest, quickReview: inputs.quickReview, ...(inSession ? {} : { session: address }) },
        inSession ? address.sessionId : undefined, scheduled),
    workspaceReads: () => workspaceReads };
}

function createDurablePrWorkflow(
  { runId, ...acceptedSnapshot }: Awaited<ReturnType<Awaited<ReturnType<typeof createPrWorkflow>>['manual']>>,
  action: Awaited<ReturnType<typeof createPrWorkflow>>['action'],
  cause?: typeof pluginEventCause,
) {
  const accountId = 'account-1';
  const accountCurrentness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const resolveEncryption = async () => ({ kind: 'available' as const, witness: accountCurrentness });
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot,
  }));
  const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId: workspace.machineId,
    origin: cause ? { kind: 'automation', automationId, cause } : { kind: 'direct' }, acceptedEnvelope, state: 'claimed' });
  const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId: workspace.machineId, storage,
    workspaceScm: { inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
    resolveAccountEncryption: resolveEncryption, isAcceptedAuthorizationCurrent: async () => true,
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
    onCommittedTransition: async () => {}, onReviewEntered: async () => {},
    execution: { credentials: { token: 'token', encryption: null }, serverId: 'server',
      machineAdmissionTransport: async () => { throw new Error('PR preparation and review are contributed Actions'); },
      resolveExistingSessionConversation: async () => null,
      action,
      detachedRun: { actionExecutor: action.executor,
        buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) },
    },
  });
  const reader = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId, resolveEncryption, storage,
    observeRecovery: ({ progress }) => observeWorkflowInvocationRecoveryEvidence({
      runId, credentials: { token: 'token', encryption: null }, machineId: workspace.machineId, progress,
      getRun: async () => { throw new Error('Prepare does not start an execution Run'); },
    }),
    normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('Plain Account requires no keys'); },
    definitions: { get: async () => { throw new Error('The accepted snapshot owns the Run definition'); } },
  });
  return { runId, storage, reader, accountId, resolveEncryption, claim: async (attempt: number) => {
    if (storage.run().state === 'queued') {
      // The storage fixture stands in for Home's new claim after an accepted Retry.
      await storage.execute({ operation: 'transition', runId, parentAttempt: attempt, state: 'claimed',
        expectedRevision: storage.run().revision, checkpointEnvelope: storage.checkpointEnvelope()! });
    }
    return await coordinate({ runId, attempt, expectedRevision: storage.run().revision, acceptedEnvelope, accountCurrentness });
  } };

}

function createPrepareApprovalTransport() {
  let publish!: (request: TargetActionCurrentIntentRequest) => void;
  let waiting!: () => void;
  let settle!: (result: ActionExecuteResult) => void;
  const requested = new Promise<TargetActionCurrentIntentRequest>(resolve => { publish = resolve; });
  const observed = new Promise<void>(resolve => { waiting = resolve; });
  const settlement = new Promise<ActionExecuteResult>(resolve => { settle = resolve; });
  return { requested, observed, settle, observe: () => {
    waiting();
    return settlement;
  }, request: async (facts: TargetActionCurrentIntentRequest) => {
    publish(facts);
    return { status: 'deferred' as const, artifactId: 'pr-prepare-approval' };
  } };
}

describe('PR review automation through the workflow coordinator', () => {
  it('holds direct Agent preparation on the exact repository, Session and head, then consumes approval once', async () => {
    const h = await createPrWorkflow({ manual: true });
    const input = await h.source.resolveManualInput();
    const prepare = (operand: typeof input, present: (request: TargetActionCurrentIntentRequest) => Promise<TargetActionCurrentIntentResult>) =>
      h.createPrepareTarget(operand, present).prepare({ pluginId: PLUGIN_MANIFEST.id, localId: 'entries/prepare-pull-request-review-v1',
        input: operand, surface: 'agent', invocationAuthority: 'account_automation', sessionId: operand.sessionId });

    let approvedFingerprint = '';
    const hold = await prepare(input, async ({ action, fingerprint }) => {
      expect(action.input).toMatchObject({
        sessionId: 'session-a', instance: { instance: { sourceInstanceId: input.instance.instance.sourceInstanceId } },
        comparisonSource: { locator: { repository: 'example/repository', headOid: TESTKIT_OBSERVED_REVISION.headSha, number: 17 } },
      });
      approvedFingerprint = fingerprint;
      return { status: 'deferred', artifactId: 'manual-pr-approval' };
    });
    expect(hold).toMatchObject({ kind: 'settled', result: { status: 'deferred', artifactId: 'manual-pr-approval' } });
    expect(h.source.prepareInputs).toEqual([]);

    const approve = async () => ({ status: 'approved' as const, fingerprint: approvedFingerprint });
    if (input.comparisonSource.kind !== 'pullRequest') throw new Error('Expected a PR comparison');
    for (const altered of [
      { ...input, sessionId: 'session-b' },
      { ...input, comparisonSource: { ...input.comparisonSource,
        locator: { ...input.comparisonSource.locator, repository: 'example/other' } } },
    ]) {
      expect(await prepare(altered, approve)).toMatchObject({
        kind: 'settled', result: { status: 'unavailable', code: 'plugin_action_current_intent_mismatch' },
      });
    }
    expect(h.source.prepareInputs).toEqual([]);
    const admitted = await prepare(input, approve);
    if (admitted.kind !== 'ready') throw new Error('Expected an approved Prepare');
    for (const result of await Promise.all([admitted.run(), admitted.run()])) {
      expect(result).toMatchObject({ status: 'executed', value: { status: 'prepared' } });
    }
    expect(h.source.prepareInputs).toHaveLength(1);
  });

  it('rejects a raw link at the Prepare Action admission boundary', async () => {
    const h = await createPrWorkflow({ manual: true });
    await expect(h.action.executor.execute('action.invoke', {
      action: { pluginId: PLUGIN_MANIFEST.id, localId: 'entries/prepare-pull-request-review-v1' },
      input: { v: 1, sessionId: 'session-a', pullRequest: 'https://github.com/example/repository/pull/17' },
    }, { surface: 'agent', defaultSessionId: 'session-a' })).resolves.toMatchObject({ ok: false, errorCode: 'plugin_action_input_schema_invalid', effectAttempted: false });
    expect(h.preparations).toEqual([]);
    expect(h.source.prepareInputs).toEqual([]);
  });

  it('refuses a direct Agent Prepare using a resolved operand after its PRs & Issues source was removed', async () => {
    const h = await createPrWorkflow({ manual: true });
    const input = await h.source.resolveManualInput();
    expect(await h.source.removeReviewSource()).toMatchObject({ kind: 'removed' });
    const localId = 'entries/prepare-pull-request-review-v1';
    const policy = setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined),
      actionId: `${PLUGIN_MANIFEST.id}/actions/${localId}`, surface: 'agent', approvalRequired: false });
    const execute = h.createPrepareTarget(input, async () => {
      throw new Error('The saved Direct waiver must skip approval');
    }, policy);
    await expect(execute.execute({ pluginId: PLUGIN_MANIFEST.id, localId, input, surface: 'agent',
      invocationAuthority: 'account_automation' })).resolves.toMatchObject({
      status: 'failed', code: 'sourceUnavailable', message: expect.stringContaining('Connect the repository in PRs & Issues'),
    });
    expect(h.source.prepareInputs).toEqual([]);
  });

  it('refuses inside the approved Agent Prepare body when the repository is no longer selected', async () => {
    let selected = true;
    const h = await createPrWorkflow({ manual: true, repositoryConnected: () => selected });
    const input = await h.source.resolveManualInput();
    const localId = TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1;
    const request = { pluginId: PLUGIN_MANIFEST.id, localId, input, surface: 'agent' as const,
      invocationAuthority: 'account_automation' as const };
    let approvedFingerprint = '';
    const pending = h.createPrepareTarget(input, async ({ fingerprint }) => {
      approvedFingerprint = fingerprint;
      return { status: 'deferred', artifactId: 'manual-pr-approval' };
    });
    expect(await pending.execute(request)).toMatchObject({
      status: 'deferred', artifactId: 'manual-pr-approval',
    });
    expect(h.source.executionOptions).toEqual([]);

    selected = false;
    const replay = h.createPrepareTarget(input, async () => ({ status: 'approved', fingerprint: approvedFingerprint }));
    const admitted = await replay.prepare(request);
    if (admitted.kind !== 'ready') throw new Error('Expected the exact approved Prepare body');
    for (const result of await Promise.all([admitted.run(), admitted.run()])) {
      expect(result).toMatchObject({ status: 'failed', code: 'sourceUnavailable',
        message: expect.stringContaining('Connect the repository in PRs & Issues') });
    }
    expect(h.source.executionOptions).toEqual([]);
    expect(h.source.prepareInputs).toEqual([]);
  });

  it('honors a saved Direct waiver while still preparing only the resolved head', async () => {
    const h = await createPrWorkflow({ manual: true });
    const localId = 'entries/prepare-pull-request-review-v1';
    const policy = setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined),
      actionId: `${PLUGIN_MANIFEST.id}/actions/${localId}`, surface: 'agent', approvalRequired: false });
    const input = await h.source.resolveManualInput();
    const execute = () => h.createPrepareTarget(input, async () => {
      throw new Error('The saved Direct waiver must skip approval');
    }, policy).execute({ pluginId: PLUGIN_MANIFEST.id, localId, input, surface: 'agent', invocationAuthority: 'account_automation' });

    h.source.setRevision({ ...TESTKIT_OBSERVED_REVISION, headSha: 'e'.repeat(40) });
    await expect(execute()).resolves.toMatchObject({ status: 'failed', code: 'observedHeadMoved',
      message: expect.stringContaining('Start the Workflow again') });
    expect(h.source.prepareInputs).toEqual([]);

    h.source.setRevision(TESTKIT_OBSERVED_REVISION);
    await expect(execute()).resolves.toMatchObject({ status: 'executed', value: { status: 'prepared' } });
    expect(h.source.prepareInputs).toEqual([expect.objectContaining({ observed: expect.objectContaining({ headSha: TESTKIT_OBSERVED_REVISION.headSha }) })]);
  });

  it('holds scheduled manual reviews at the same approval with no source preparation', async () => {
    const approval = createPrepareApprovalTransport();
    const h = await createPrWorkflow({ manual: true, prepareApproval: approval });
    const run = await h.manual('scheduled-manual-pr', '17', false, true);
    const running = h.coordinator.run(run);
    try {
      const held = await Promise.race([approval.requested, running]);
      expect(held).toMatchObject({ action: { input: {
        sessionId: 'session-a', comparisonSource: { locator: { repository: 'example/repository' } },
      } } });
      await Promise.race([approval.observed, running]);
      expect(h.store.list()).toContainEqual(expect.objectContaining({
        blockId: 'quick-prepare', lifecycle: 'waiting_for_approval', reason: 'approval_required',
      }));
      expect(h.source.prepareInputs).toEqual([]);
      expect(h.reviews).toEqual([]);
    } finally {
      approval.settle({ ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' });
      await running;
    }
    expect(h.store.list()).toContainEqual(expect.objectContaining({
      blockId: 'quick-prepare', execution: expect.objectContaining({
        output: expect.objectContaining({ artifactId: 'pr-prepare-approval' }),
      }),
    }));
  });

  it('prepares the selected pull request after approval on a scheduled automation without an event', async () => {
    const approval = createPrepareApprovalTransport();
    const policy = setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined),
      actionId: `${PLUGIN_MANIFEST.id}/actions/${TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1}`,
      surface: 'agent', approvalRequired: true });
    const h = await createPrWorkflow({ prepareApproval: { ...approval, policy } });
    const accepted = await h.manualPreparation('scheduled-selected-pr', true);
    const running = h.coordinator.run(accepted);
    try {
      const held = await Promise.race([approval.requested, running]);
      if (!('action' in held)) throw new Error(`Prepare did not request approval: ${JSON.stringify(held)}`);
      await Promise.race([approval.observed, running]);
      expect(h.source.prepareInputs).toEqual([]);
      const caller = projectAutomationInvocationCaller(h.approvalReplayContexts.at(-1)?.actionCaller);
      expect(caller?.cause).toMatchObject({ kind: 'trigger', triggerKind: 'schedule' });
      const input = projectNativeJsonValueForTransport(held.action.input);
      const result = await h.createPrepareTarget(input, async () => ({ status: 'approved', fingerprint: held.fingerprint }), policy, { caller })
        .execute({ pluginId: held.action.pluginId, localId: held.action.localId, input,
          surface: 'agent', invocationAuthority: 'account_automation' });
      expect(result).toMatchObject({ status: 'executed', value: { status: 'prepared' } });
      if (result.status !== 'executed') throw new Error('Prepare approval did not execute');
      approval.settle({ ok: true, result: result.value });
      expect(await running).toMatchObject({ state: 'succeeded' });
      expect(h.source.prepareInputs).toEqual([expect.objectContaining({
        observed: expect.objectContaining({ headSha: TESTKIT_OBSERVED_REVISION.headSha }),
      })]);
    } finally {
      approval.settle({ ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' });
      await running;
    }
  });

  it.each([false, true])('reopens the persisted plugin Event operand for approved Prepare after the live head moves (trigger Ask=%s)', async (triggerAsksBeforeChanges) => {
    const approval = createPrepareApprovalTransport();
    const policy = setActionApprovalOverride({ settings: normalizeActionsSettingsV1(undefined),
      actionId: `${PLUGIN_MANIFEST.id}/actions/${TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1}`,
      surface: 'agent', approvalRequired: true });
    const h = await createPrWorkflow({ prepareApproval: { ...approval, policy } });
    const first = TESTKIT_OBSERVED_REVISION;
    const accepted = await h.admitted('approved-event-pr', 'internal', first.headSha, 17, 'opened', false,
      first.baseSha, true, false, undefined, triggerAsksBeforeChanges);
    const durable = createDurablePrWorkflow(accepted, h.action, pluginEventCause);
    const running = durable.claim(0);
    try {
      const held = await Promise.race([approval.requested, running]);
      if (!('action' in held)) throw new Error(`Prepare did not request approval: ${JSON.stringify(held)}`);
      await Promise.race([approval.observed, running]);
      const liveContext = h.approvalReplayContexts.at(-1);
      const invocation = { action: { pluginId: held.action.pluginId, localId: held.action.localId }, input: held.action.input };
      const approvalMachineId = 'machine-b';
      const origin = buildApprovalExecutionOriginV1({ actionId: 'action.invoke', input: invocation, targetSessionId: null,
        context: { ...liveContext, surface: 'agent', authority: 'account_automation', runtimeAccountId: durable.accountId,
          serverId: 'server', serverIdentityId: 'home', executionRunTargetMachineId: approvalMachineId } });
      if (!origin) throw new Error('Missing durable Prepare approval origin');
      const stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', actionId: 'action.invoke', actionArgs: invocation,
        executionOriginV1: origin, summary: 'Prepare the pull request' })));
      const replayOrigin = stored.executionOriginV1;
      if (!replayOrigin) throw new Error('Missing stored Prepare approval origin');
      expect(replayOrigin.caller.kind).toBe('workflowRun');
      const replayContext = { actionCaller: replayOrigin.caller, actionRequestId: replayOrigin.requestId,
        executionRunWorkflowRunId: durable.runId, runtimeAccountId: durable.accountId };
      const currentness = createDaemonApprovalExecutionOriginCurrentness({ accountId: durable.accountId,
        serverId: 'server', machineId: approvalMachineId, listAccountApiTokens: async () => ({ tokens: [] }),
        isAccountCurrent: async () => true,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: 'home', machineId: approvalMachineId }),
        resolveCurrentSessionAgentSpawnPolicyV1: async () => SessionAgentSpawnPolicyV1StrictSchema.parse({}),
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: { token: 'token', encryption: null } }),
        readWorkflowActionAdmission: createWorkflowActionAdmissionReader({ nativeAccountId: durable.accountId,
          storage: durable.storage, resolveEncryption: durable.resolveEncryption }),
      });
      let step: WorkflowApprovalReplayAdmission | undefined;
      const stale: string[] = [];
      const isCurrent = await currentness({ origin: replayOrigin, request: stored,
        reportStale: reason => { stale.push(reason); }, onWorkflowRequesterAdmitted: () => {},
        onWorkflowStepAdmission: witness => { step = witness; } });
      expect(isCurrent, stale.join(', ')).toBe(true);
      expect(step).toBeDefined();
      if (step === undefined) throw new Error('The receiver did not recover the accepted Event witness');
      const { caller } = step;
      expect(caller.cause).toMatchObject({ kind: 'trigger', triggerKind: 'pluginEvent' });
      const input = projectNativeJsonValueForTransport(held.action.input);
      expect(await h.source.invoke(held.action.localId, input, { caller })).toMatchObject({
        status: 'refused', reason: 'workflowTriggerWitnessUnavailable',
      });
      expect(await h.source.invoke(held.action.localId, input, {
        caller, readAcceptedWorkflowTriggerEventValue: () => undefined,
      })).toMatchObject({ status: 'refused', reason: 'workflowTriggerWitnessUnavailable' });
      expect(h.source.prepareInputs).toEqual([]);
      h.source.setRevision({ ...first, baseSha: 'b'.repeat(40), headSha: 'e'.repeat(40), nativeRevision: 'e'.repeat(40) });
      const admittedReplay: ActionExecutorContext = withWorkflowStepAdmissionWitness({
        ...replayContext, surface: 'plugin', authority: 'account_automation',
      }, step);
      expect(admittedReplay.workflowTriggerAsk).toBe(triggerAsksBeforeChanges ? true : undefined);
      const result = await h.createPrepareTarget(input, async () => ({ status: 'approved', fingerprint: held.fingerprint }), policy,
        { caller, ...projectWorkflowTriggerEventInvocationBinding(admittedReplay, caller) })
        .execute({ ...invocation.action, input, surface: 'agent', invocationAuthority: 'account_automation' });
      expect(result).toMatchObject({ status: 'executed', value: { status: 'prepared' } });
      if (result.status !== 'executed') throw new Error('Prepare approval did not execute');
      approval.settle({ ok: true, result: result.value });
      expect(await running).toMatchObject({ state: 'succeeded' });
      expect(h.source.prepareInputs).toEqual([expect.objectContaining({ observed: expect.objectContaining({
        baseSha: first.baseSha, headSha: first.headSha, pinnedOccurrence: true,
      }) })]);
    } finally {
      approval.settle({ ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' });
      await running;
    }
  });

  it('holds Prepare under Ask, rejects a moved head and dispatches the approved operand once on a fresh Run', async () => {
    const next = { ...TESTKIT_OBSERVED_REVISION, headSha: 'e'.repeat(40) };
    let approval = createPrepareApprovalTransport();
    const h = await createPrWorkflow({ manual: true, prepareApproval: {
      request: request => approval.request(request), observe: () => approval.observe(),
    } });
    for (const stale of [true, false]) {
      const { coordinator, store } = h.newRun();
      const accepted = await h.manual(stale ? 'old-head' : 'new-head', '17', true);
      const running = coordinator.run(accepted);
      try {
        const held = await Promise.race([approval.requested, running]);
        if (!('action' in held)) throw new Error(`Prepare did not request approval: ${JSON.stringify(held)}`);
        expect(held.action.input).toMatchObject({
          sessionId: 'session-a', entryRef: { entryId: expect.stringMatching(/17$/) },
          instance: { instance: { sourceInstanceId: expect.any(String) } },
          comparisonSource: { locator: {
            repository: 'example/repository', headOid: stale ? TESTKIT_OBSERVED_REVISION.headSha : next.headSha,
          } },
        });
        expect(held.action.input).toEqual(h.preparations.at(-1));
        await Promise.race([approval.observed, running]);
        expect(store.list()).toContainEqual(expect.objectContaining({
          blockId: 'quick-prepare', lifecycle: 'waiting_for_approval', reason: 'approval_required',
        }));
        expect(h.source.prepareInputs).toEqual([]);
        expect(h.reviews).toEqual([]);
        if (stale) h.source.setRevision(next);
        const approved = projectNativeJsonValueForTransport(held.action.input);
        const result = await h.createPrepareTarget(approved, async () => ({ status: 'approved', fingerprint: held.fingerprint }))
          .execute({ pluginId: held.action.pluginId, localId: held.action.localId, input: approved,
            surface: 'agent', invocationAuthority: 'account_automation' });
        if (result.status === 'deferred') throw new Error('Approval replay asked again');
        approval.settle(result.status === 'executed' ? { ok: true, result: result.value }
          : projectContributedActionFailure({ errorCode: result.code, error: result.message, data: result.data }));
        if (stale) {
          expect(await running).toMatchObject({ state: 'interrupted', reason: 'observedHeadMoved' });
          expect(store.list()).toContainEqual(expect.objectContaining({ blockId: 'quick-prepare',
            reason: 'observedHeadMoved', reasonMessage: expect.stringContaining('Start the Workflow again') }));
          expect(h.source.prepareInputs).toEqual([]);
          expect(h.reviews).toEqual([]);
        } else {
          expect(await running).toMatchObject({ state: 'succeeded' });
          expect(h.source.prepareInputs).toEqual([expect.objectContaining({
            entryRef: expect.objectContaining({ entryId: '17' }),
            observed: expect.objectContaining({ headSha: next.headSha }),
          })]);
          expect(h.reviews).toHaveLength(1);
        }
      } finally {
        approval.settle({ ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' });
        await running;
      }
      if (stale) approval = createPrepareApprovalTransport();
    }
  });

  it('publishes all three manual PR reads as Account Workflow Actions', () => {
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    for (const localId of [
      'entries/resolve-resource-v1', 'entries/read-detail-v1', 'entries/reobserve-v1',
    ]) {
      const declaration = manifest.contributes.actions.find(action => action.id === localId);
      if (!declaration) throw new Error(`Missing Triage Action ${localId}`);
      const definition = projectDaemonContributedActionDefinition(manifest, declaration);
      expect(projectActionDefinitionForExternalDiscovery(definition), localId).toMatchObject({
        executionPlacement: 'account', automation: { workflowStep: true },
      });
    }
  });

  it.each([
    { inSession: false, reference: 'https://github.com/example/repository/pull/17/files' },
    { inSession: true, reference: 'https://github.com/example/repository/pull/17' },
    { inSession: true, reference: '17' },
    { inSession: true, reference: '#17' },
  ])('reviews $reference through the provider locator (Agent Session default: $inSession)', async ({ inSession, reference }) => {
    const h = await createPrWorkflow({ manual: true });
    const accepted = await h.manual('manual-pr-review', reference, inSession);
    expect(accepted.materializedLeaves.map(leaf => leaf.blockId)).toEqual(['resolve-pr', 'observe-pr', 'quick-prepare', 'quick-review']);
    expect(await h.coordinator.run(accepted)).toMatchObject({ state: 'succeeded' });
    expect(h.source.prepareInputs).toEqual([expect.objectContaining({
      instance: expect.objectContaining(h.source.savedInput.request.instance),
      observed: expect.objectContaining({ headSha: TESTKIT_OBSERVED_REVISION.headSha }),
    })]);
    expect(h.reviews).toEqual([expect.objectContaining({ sessionId: h.source.savedInput.sessionId })]);
  });

  it('resolves repository-qualified PR shorthand through the connected GitHub source', async () => {
    const h = await createPrWorkflow({ manual: true });
    const accepted = await h.manual('manual-pr-qualified', 'example/repository#17', true);
    expect(await h.coordinator.run(accepted)).toMatchObject({ state: 'succeeded' });
    expect(h.source.prepareInputs).toEqual([expect.objectContaining({
      entryRef: expect.objectContaining({ entryId: '17' }),
      observed: expect.objectContaining({ headSha: TESTKIT_OBSERVED_REVISION.headSha }),
    })]);
  });

  it('asks for the repository when Run now receives a number without a repository context', async () => {
    const h = await createPrWorkflow({ manual: true, missingRepository: true });
    const accepted = await h.manual('manual-pr-needs-repository', '#17', false);
    expect(await h.coordinator.run(accepted)).toMatchObject({ state: 'interrupted', reason: 'invalid_input' });
    expect(h.store.list()).toContainEqual(expect.objectContaining({ blockId: 'resolve-pr', reason: 'invalid_input',
      reasonMessage: expect.stringContaining('repository'),
      result: expect.objectContaining({ details: { field: 'repository', reason: 'repository_needed' } }),
    }));
    expect(h.source.prepareInputs).toEqual([]);
  });

  it('reports the provider’s typed not-found for an unknown PR number in a Session', async () => {
    const h = await createPrWorkflow({ manual: true });
    const accepted = await h.manual('manual-pr-not-found', '#99', true);
    expect(await h.coordinator.run(accepted)).toMatchObject({ state: 'interrupted', reason: 'github_not_found' });
    expect(h.store.list()).toContainEqual(expect.objectContaining({ blockId: 'observe-pr', reason: 'github_not_found' }));
    expect(h.source.prepareInputs).toEqual([]);
  });

  it('keeps Triage’s remedy readable to the Agent and retries after the repository is connected', async () => {
    let connected = false;
    const h = await createPrWorkflow({ manual: true, repositoryConnected: () => connected });
    const accepted = await h.manual('11111111-1111-4111-8111-111111111112', 'https://github.com/example/repository/pull/17', true);
    const { runId, storage, reader, claim } = createDurablePrWorkflow(accepted, h.action);
    expect(await claim(0)).toMatchObject({ state: 'interrupted', reason: 'sourceUnavailable' });
    const context = { surface: 'agent' as const, authority: 'account_automation' as const, callerPermissionMode: 'yolo' as const };
    const page = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context,
    }));
    const resolution = page.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'resolve-pr');
    if (!resolution) throw new Error('Missing PR resolution invocation');
    const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: resolution.index.id }, context,
    })).invocation;
    expect(detail.index.lifecycle).toBe('failed');
    expect(detail.progress.result).toMatchObject({ name: 'PluginError', code: 'sourceUnavailable', effectAttempted: false });
    expect(detail.progress.reason).toMatchObject({
      code: 'sourceUnavailable', message: 'Connect the repository in PRs & Issues, then try the pull request again.',
    });
    expect(h.source.prepareInputs).toEqual([]);
    expect(h.reviews).toEqual([]);

    connected = true;
    const retry = detail.recoveryAvailability?.retry;
    if (retry?.kind !== 'available') throw new Error(`Resolve Retry unavailable: ${retry?.reason ?? 'missing'}`);
    const recovered = WorkflowActionOutputSchemasV1['workflow.run.invocations.retry'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.retry',
      input: { runId, expectedRevision: storage.run().revision, invocation: { recordId: detail.index.id },
        causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' } },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' },
    }));
    expect(recovered.disposition).toBe('accepted');
    expect(await claim(1)).toMatchObject({ state: 'succeeded' });
    expect(h.source.prepareInputs).toHaveLength(1);
    expect(h.reviews).toHaveLength(1);
  });

  it('tells the Run and Agent to reconnect when the source credential is lost during reobserve', async () => {
    const remedy = 'Reconnect the source account in PRs & Issues, then try the pull request again.';
    const h = await createPrWorkflow({ manual: true, observationFailure: {
      class: 'authentication', code: 'connected_service_credential_reconnect_required',
    } });
    const accepted = await h.manual('11111111-1111-4111-8111-111111111113', '17', true);
    const { runId, reader, claim } = createDurablePrWorkflow(accepted, h.action);
    expect(await claim(0)).toMatchObject({ state: 'interrupted', reason: 'connected_service_credential_reconnect_required' });
    const reason = { code: 'connected_service_credential_reconnect_required', message: remedy };
    const page = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' },
    }));
    const observation = page.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'observe-pr');
    expect(observation?.index.lifecycle).toBe('failed');
    expect(observation?.progress.reason).toMatchObject(reason);
    const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: observation!.index.id },
      context: { surface: 'agent', authority: 'account_automation', callerPermissionMode: 'yolo' },
    }));
    expect(detail.invocation.progress.reason).toMatchObject(reason);
    expect(h.source.prepareInputs).toEqual([]);
    expect(h.reviews).toEqual([]);
  });

  // Event vectors were captured at 8eb12640b713. Per FIN's second-review M2 ruling,
  // fresh Runs freeze the wider Prepare contract, and the pre-manual Event operand still works.
  it.each(preManualPrEvent.cases)('preserves the recipe, operands and behavior for a $association Event', async expected => {
    const h = await createPrWorkflow();
    const catalog = await h.admitted('event-pr', expected.association, TESTKIT_OBSERVED_REVISION.headSha, 17, 'opened', false, undefined, false, true);
    expect(catalog.authoredDefinition).toEqual(preManualPrEvent.recipe);
    const baseRepositoryId = String(capturedRepositoryPullRequestEvent.payload.pull_request.base.repo.id);
    expect(catalog.triggerEventValues).toEqual(expected.eventOperands.map(operand =>
      operand.path.length === 1 && operand.path[0] === 'pullRequest' && typeof operand.value === 'object' && operand.value !== null
        ? { ...operand, value: { ...operand.value, baseRepositoryId } } : operand));
    const declarations = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST).contributes.actions;
    const prepareId = `${PLUGIN_MANIFEST.id}/actions/${TRIAGE_PREPARE_PULL_REQUEST_REVIEW_ACTION_LOCAL_ID_V1}`;
    expect(catalog.materializedLeaves).toMatchObject(preManualPrEvent.leaves.map(leaf => {
      if (!leaf.actionId) return leaf;
      const declaration = declarations.find(action => `${PLUGIN_MANIFEST.id}/actions/${action.id}` === leaf.actionId);
      if (!declaration) throw new Error(`Missing Event Action declaration for ${leaf.blockId}`);
      return { ...leaf, actionContract: {
        inputSchema: declaration.inputSchema,
        outputSchema: declaration.resultSchema,
        secretInputPaths: [],
      } };
    }));
    const preparations = catalog.materializedLeaves.filter(leaf => leaf.actionId === prepareId);
    expect(preparations.map(leaf => leaf.blockId)).toEqual(['quick-prepare', 'standard-prepare']);
    for (const leaf of preparations) {
      const schema = leaf.actionContract?.inputSchema;
      expect(schema).toMatchObject({ anyOf: [
        expect.objectContaining({ properties: expect.objectContaining({ request: expect.any(Object) }) }),
        expect.objectContaining({ properties: expect.objectContaining({ kind: { const: 'resolvedPullRequestForSession' } }) }),
      ] });
      if (!schema || typeof schema !== 'object') throw new Error('Missing frozen Prepare input schema');
      expect(compileActionInputJsonSchema(schema)(preManualPrEvent.prepareOperand)).toBe(true);
    }
    const outcome = await h.coordinator.run(catalog);
    const currentPrepareOperand = {
      ...preManualPrEvent.prepareOperand,
      ruleOccurrence: { ...preManualPrEvent.prepareOperand.ruleOccurrence, baseRepositoryId },
    };
    expect(h.preparations).toEqual(expected.association === 'internal' ? [currentPrepareOperand] : []);
    expect({
      state: outcome.state, sourceEvents: h.source.events,
      reviews: h.reviews.map(raw => {
        const review = ReviewStartInputSchema.parse(raw);
        return { sessionId: review.sessionId, reviewers: reviewReviewerIdsForStartV1(review), instructions: review.instructions };
      }),
      hold: h.store.list().find(row => row.blockId === 'approve-pr-setup')?.input?.input,
    }).toEqual(expected.behavior);
  });

  it('settles invalid preparation input with the typed issues readable from the exact Run', async () => {
    const h = await createPrWorkflow();
    const accepted = await h.manualPreparation('11111111-1111-4111-8111-111111111111');
    const { runId, storage, reader, claim } = createDurablePrWorkflow(accepted, h.action);
    expect(await claim(0)).toMatchObject({ state: 'failed', reason: 'invalid_input' });
    const run = WorkflowActionOutputSchemasV1['workflow.run.get'].parse(await reader.execute({
      actionId: 'workflow.run.get', input: { runId }, context: {},
    }));
    expect(run.run).toMatchObject({ id: runId, state: 'failed' });
    expect(storage.calls).toContainEqual(expect.objectContaining({ operation: 'transition', state: 'failed', errorCode: 'invalid_input' }));
    const page = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: {},
    }));
    expect(page.invocationDetails?.some(row => row.progress.invocationPath.blockId === 'approve-pr-setup')).toBe(false);
    const preparation = page.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'quick-prepare');
    if (!preparation) throw new Error('Missing PR preparation invocation');
    const detail = WorkflowActionOutputSchemasV1['workflow.run.invocations.get'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.get', input: { runId, invocationId: preparation.index.id }, context: {},
    }));
    expect(detail.invocation.index.lifecycle).toBe('failed');
    expect(detail.invocation.progress).toMatchObject({ reason: { code: 'invalid_input' }, validationIssues: expect.arrayContaining([
      { pointer: '/reviewTarget', message: expect.any(String) },
      { pointer: '/expectedHeadSha', message: expect.any(String) },
    ]) });
    expect(h.source.events).toEqual([]);
    expect(h.reviews).toEqual([]);
  });

  it('reads optional rules at the PR base commit and skips a nonmatching base before starting reviewers', async () => {
    const h = await createPrWorkflow({ baseRules: { baseRefs: ['release/*'] } });
    const run = await h.admitted('skip-other-base', 'internal');
    expect(await h.coordinator.run(run)).toMatchObject({ state: 'succeeded' });
    expect(h.source.rulesReads).toEqual([expect.objectContaining({ path: '.happier/review-rules.json',
      selector: { commit: TESTKIT_OBSERVED_REVISION.baseSha } })]);
    expect(h.reviews).toEqual([]);
    expect(h.store.list()).toContainEqual(expect.objectContaining({ blockId: 'quick-prepare',
      result: expect.objectContaining({ status: 'skipped', reason: 'baseRef' }) }));
  });
  it('offers the editable PR automation through the canonical built-in catalog', () => {
    const control = resolveBuiltinWorkflowDefinitionV1('open-a-pull-request');
    expect(validateWorkflowDefinition(control?.definition).issues).toEqual([]);
    const recipe = resolveBuiltinWorkflowDefinitionV1('review-pull-request');
    expect(recipe).not.toBeNull();
    expect(validateWorkflowDefinition(recipe?.definition).issues).toEqual([]);
  });

  it.each(['external', 'unknown'])('routes an admitted %s occurrence to Standard without a second approval', async association => {
    const h = await createPrWorkflow();
    const run = await h.admitted(`pr-${association}`, association, TESTKIT_OBSERVED_REVISION.headSha, 17,
      association === 'external' ? 'reopened' : 'opened', true);
    expect(await h.coordinator.run(run)).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().some(row => row.lifecycle === 'waiting_for_review')).toBe(false);
    expect(h.source.prepareInputs).toHaveLength(1);
    expect(h.reviews).toEqual([expect.objectContaining({ instructions: 'Standard composition',
      reviewers: [{ kind: 'engine', engineId: 'engine-a' }, { kind: 'engine', engineId: 'engine-b' }] })]);
  });

  it('continues a previously accepted Standard snapshot using its original wait', async () => {
    const h = await createPrWorkflow();
    const accepted = await h.admitted('11111111-1111-4111-8111-111111111111', 'external',
      TESTKIT_OBSERVED_REVISION.headSha, 17, 'opened', false, undefined, true, true);
    const { claim, reader, runId, storage } = createDurablePrWorkflow(accepted, h.action, pluginEventCause);
    expect(await claim(0)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.source.events).toEqual([]);
    const page = WorkflowActionOutputSchemasV1['workflow.run.invocations.list'].parse(await reader.execute({
      actionId: 'workflow.run.invocations.list', input: { runId, includeContent: true }, context: {},
    }));
    const hold = page.invocationDetails?.find(row => row.progress.invocationPath.blockId === 'approve-pr-setup');
    if (!hold) throw new Error('Missing wait from the old accepted snapshot');
    await reader.execute({ actionId: 'workflow.run.invocations.complete_review', input: { runId,
      invocation: { recordId: hold.index.id }, expectedContentRevision: hold.index.contentRevision, mode: 'use_result' },
      context: { surface: 'ui', authority: 'present_user', callerPermissionMode: 'yolo' } });
    expect(await claim(1)).toMatchObject({ state: 'succeeded' });
    expect(h.source.prepareInputs).toHaveLength(1);
    expect(h.reviews).toHaveLength(1);
  });

  it.each(['closed', 'merged'] as const)('finishes a %s occurrence before approval or preparation effects', async action => {
    const h = await createPrWorkflow();
    const run = await h.admitted(`terminal-${action}`, 'unknown', TESTKIT_OBSERVED_REVISION.headSha, 17, action);
    expect(await h.coordinator.run(run)).toMatchObject({ state: 'succeeded' });
    expect(h.store.list().some(row => row.blockId === 'approve-pr-setup')).toBe(false);
    expect(h.source.events).toEqual([]);
    expect(h.workspaceReads()).toBe(0);
    expect(h.reviews).toEqual([]);
  });

  it('prepares each admitted internal head once from unchanged saved inputs and never replaces its pinned scope', async () => {
    const h = await createPrWorkflow();
    const saved = JSON.stringify(h.inputs);
    const first = { ...TESTKIT_OBSERVED_REVISION, nativeRevision: TESTKIT_OBSERVED_REVISION.headSha };
    const headA = await h.admitted('head-a', 'internal', first.headSha, 17, 'opened', true, first.baseSha, true);
    const cancelledA = await h.admitted('cancelled-head-a', 'internal', first.headSha, 17, 'opened', false, first.baseSha);
    const next = { ...first, baseSha: 'b'.repeat(40), headSha: 'e'.repeat(40), nativeRevision: 'e'.repeat(40) };
    h.source.setRevision(next);
    const headB = await h.admitted('head-b', 'internal', next.headSha, 17, 'synchronize', false, next.baseSha, true);
    for (const [run, revision] of [[headA, first], [headB, next]] as const) {
      expect(run.triggerEventValues?.find(value => value.path[0] === 'reviewTarget')?.value).toMatchObject({
        comparisonSource: { locator: { number: 17, baseOid: revision.baseSha, headOid: revision.headSha } },
      });
    }
    const cancelled = new AbortController();
    cancelled.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
    expect(await h.newRun().coordinator.run({ ...cancelledA, signal: cancelled.signal })).toMatchObject({ state: 'cancelled' });
    expect(h.source.prepareInputs).toEqual([]);
    expect(h.reviews).toEqual([]);
    expect(await createDurablePrWorkflow(headA, h.action, pluginEventCause).claim(0)).toMatchObject({ state: 'succeeded' });
    expect(h.reviews).toHaveLength(1);
    expect(await createDurablePrWorkflow(headB, h.action, pluginEventCause).claim(0)).toMatchObject({ state: 'succeeded' });
    expect(h.preparations).toEqual([
      expect.objectContaining({ sessionId: h.inputs.sessionId }),
      expect.objectContaining({ sessionId: h.inputs.sessionId }),
    ]);
    expect(h.source.prepareInputs).toHaveLength(2);
    expect(h.reviews).toEqual([
      expect.objectContaining({ sessionId: h.inputs.sessionId, instructions: 'Quick composition', scmPullRequestReviewScope: expect.objectContaining({ observed: expect.objectContaining({
        baseSha: first.baseSha, headSha: first.headSha, nativeRevision: first.nativeRevision,
      }) }) }),
      expect.objectContaining({ sessionId: h.inputs.sessionId, instructions: 'Quick composition', scmPullRequestReviewScope: expect.objectContaining({ observed: expect.objectContaining({
        baseSha: next.baseSha, headSha: next.headSha, nativeRevision: next.nativeRevision,
      }) }) }),
    ]);
    expect(JSON.stringify(h.inputs)).toBe(saved);
  });

  it('reviews and publishes once per head across an opening and two pushes', async () => {
    const heads = [TESTKIT_OBSERVED_REVISION.headSha, 'e'.repeat(40), 'f'.repeat(40)];
    let observed = TESTKIT_OBSERVED_REVISION;
    const transport = createStubGithubTransport({
      executeAction: async () => ({
        disposition: 'dispatch', dispatchToken: 'dispatch-token', publicationPlanId: 'C'.repeat(43),
        entries: [], verdict: { publicationCorrelationId: 'V'.repeat(43) },
        instructions: { entries: [], verdict: 'dispatch' }, priorResult: null,
      }),
      respond: request => {
        const path = new URL(request.url).pathname;
        if (request.method === 'GET' && (path === REPOSITORY_PATH || path === `/repositories/${GITHUB_FIXTURE_REPOSITORY_ID}`)) {
          return json(GITHUB_REPOSITORY_RESPONSE);
        }
        if (request.method === 'GET' && path === PULL_REQUEST_PATH) return json(pullRequestBody(observed));
        if (request.method === 'POST' && path === `${PULL_REQUEST_PATH}/reviews`) {
          const body = readRecordedJsonBody(request) as { commit_id: string; body: string };
          return json({ id: heads.indexOf(body.commit_id) + 1, commit_id: body.commit_id, body: body.body,
            state: 'APPROVED', user: { login: 'test-reviewer' }, submitted_at: '2026-08-13T10:00:00Z' }, 201);
        }
        return undefined;
      },
    });
    const manifest = PluginPortableReleaseManifestV1Schema.parse(GITHUB_MANIFEST);
    const localId = GITHUB_TRIAGE_MUTATION_ACTION_IDS_V1.pullRequestSubmitReview;
    const declaration = manifest.contributes.actions.find(action => action.id === localId);
    if (!declaration) throw new Error('Missing GitHub review publication Action');
    const publication = projectDaemonContributedActionDefinition(manifest, declaration);
    const github = await createPluginTestkit({ manifest: GITHUB_MANIFEST,
      module: { activate: activateGithub, activateAccount: activateGithubAccount }, services: transport.context.services });
    try {
      const h = await createPrWorkflow({ publication: { definition: publication,
        invoke: async raw => {
          const outcome = await github.invokeAction(localId, defineProtocolJsonValue().parse(raw));
          expect(outcome).toMatchObject({ kind: 'settled', publication: { verdict: { outcome: { kind: 'published' } } } });
          return outcome;
        } } });
      const starter = createPullRequestReviewWorkflowV1(event);
      const lifecycle = starter.blocks[0];
      const author = lifecycle?.kind === 'if' ? lifecycle.then[0] : undefined;
      if (lifecycle?.kind !== 'if' || author?.kind !== 'if') throw new Error('Missing author branch');
      const definition = WorkflowDefinitionV1Schema.parse({
        ...starter,
        inputs: [...starter.inputs, { name: 'publicationPlan', valueType: 'json', required: true }],
        blocks: [{ ...lifecycle, then: [{ ...author, then: [...author.then, {
          kind: 'action', id: 'publish-review', name: 'Publish the selected verdict', actionId: publication.id,
          onlyWhen: { kind: 'all', conditions: [
            { kind: 'compare', operator: 'eq', left: result('quick-review', ['status']), right: literal('accepted') },
            { kind: 'compare', operator: 'eq', left: result('quick-prepare', ['review', 'observed', 'baseSha']),
              right: input('publicationPlan', ['baseRevision']) },
            { kind: 'compare', operator: 'eq', left: result('quick-prepare', ['review', 'observed', 'headSha']),
              right: input('publicationPlan', ['headRevision']) },
          ] },
          input: { v: literal(1), instance: literal(defineProtocolJsonValue().parse(configuredInstance())),
            localRef: literal(PULL_REQUEST_REF), routingToken: literal(REPOSITORY_KEY), publicationPlan: input('publicationPlan') },
        }] }] }],
      });
      h.source.setPullRequestNumber(Number(PULL_REQUEST_REF.entryId));
      for (const [index, headSha] of heads.entries()) {
        observed = { ...observed, headSha, nativeRevision: headSha };
        h.source.setRevision(observed);
        const plan = { target: { providerId: 'github', configuredAccountId: CONFIGURED_ACCOUNT.accountId,
          subtarget: null, entryRef: { sourceId: `${manifest.id}/github-forge`, ...PULL_REQUEST_REF } },
          baseRevision: observed.baseSha, headRevision: headSha, entries: [],
          verdict: { kind: 'approve', body: 'Review complete.' } };
        const run = await h.admitted(`review-head-${index}`, 'internal', headSha,
          Number(PULL_REQUEST_REF.entryId), index === 0 ? 'opened' : 'synchronize', false, observed.baseSha, true, false,
          { definition, inputs: { ...h.inputs, publicationPlan: plan } });
        const { coordinator } = h.newRun();
        expect(await coordinator.run(run)).toMatchObject({ state: 'succeeded' });
        expect(await coordinator.run(run)).toMatchObject({ state: 'succeeded' });
      }
      expect(h.reviews.map(raw => ReviewStartInputSchema.parse(raw).scmPullRequestReviewScope?.observed.headSha)).toEqual(heads);
    } finally { await github.dispose(); }
    const writes = transport.requests.filter(request => request.method === 'POST');
    expect(writes.map(request => readRecordedJsonBody(request))).toEqual(heads.map(commit_id => expect.objectContaining({ commit_id })));
  });

  it('refuses substituted Prepare endpoints from an automation Run admitted for the preceding head', async () => {
    const first = TESTKIT_OBSERVED_REVISION;
    const next = { ...first, baseSha: 'b'.repeat(40), headSha: 'e'.repeat(40), nativeRevision: 'e'.repeat(40) };
    const h = await createPrWorkflow({ replacePrepareOccurrence: next });
    const run = await h.admitted('substituted-occurrence', 'internal', first.headSha, 17, 'opened', false, first.baseSha, true);
    h.source.setRevision(next);

    await createDurablePrWorkflow(run, h.action, pluginEventCause).claim(0);

    expect(h.preparations).toHaveLength(1);
    expect(h.preparationResults).toEqual([{ v: 1, status: 'refused', reason: 'revisionMismatch' }]);
    expect(h.source.prepareInputs).toEqual([]);
    expect(h.reviews).toEqual([]);
  });
});
