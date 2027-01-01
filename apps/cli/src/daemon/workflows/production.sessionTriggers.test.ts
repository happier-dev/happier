import { buildAskMeApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { ArmedWorkflowCopyV1Schema } from '@happier-dev/protocol/workflows/armedWorkflowCopyV1';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { admitHeldWorkflowRunEncryptionV1, type HeldWorkflowRunEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import fastify from 'fastify';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { registerAccountHomeHttp, registerPlainArtifactRoutes } from '@/session/actions/widgetApproval.testkit';
import { buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import {
  AccountSettingsSchema, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1,
  admitAgentStartV1, AutomationStoredWorkflowDefinitionRecipeV2Schema, AutomationStoredWorkflowDefinitionV2Schema,
  AutomationTriggerIdSchema, AutomationSourceSelectorIdV1Schema, deriveAutomationOccurrenceKeyV1, PluginJsonValueV2Schema,
  materializeWorkflowAcceptedSnapshotV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1, openWorkflowCheckpointStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1,
  type WorkflowAcceptedSnapshotV1, type WorkflowDefinitionV1,
} from '@happier-dev/protocol';
import type { WorkflowArtifactRevisionV1 } from '@happier-dev/protocol/workflows/workflowIdsV1';
import { formatWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { ManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import * as scm from '@/scm/readWorktreeChangeFingerprint';
import { runScmCommand, createHostScmCommandRunner } from '@/scm/runtime';
import { createScmBackendRegistry } from '@/scm/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createHostScmHostingProviderRuntimeServices } from '@/scm/hostingProviders/runtimeServices';
import { inspectWorkspaceLocationWithScmWorkspace } from '@/scm/workspace/workspaceLocationInspection';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import type { WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createProductionWorkflowRunCoordinator, type WorkflowProductionExecutionDeps } from './production';
import { createPlainWorkflowRunKeyCensusFixture, createWorkflowRunStorageTestkit } from './workflowRunStorage.testkit';
import { prepareWorkflowAcceptedWorkspaceTarget } from './resolveWorkflowWorkspace';
import type { WorkflowClaimForCoordination } from './worker';
import type { StoredCredentials } from '@/persistence';
import { AutomationRunPluginEventTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { openAutomationTriggerDefinitionStoredEnvelopeV1, sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { buildMcpEventContributionLocalId, buildSep3415EventSourceInstanceIdV1, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { normalizeGithubWebhookDelivery } from '../../../../../packages/plugins/scm-github/src/observations/githubWebhookNormalization';
import { githubChecksSourceInstanceId, projectGithubChecksSourceEvents, type GithubChecksSourceV1 } from '../../../../../packages/plugins/scm-github/src/observations/githubChecksSource';
import { readGithubPullRequestChecks } from '../../../../../packages/plugins/scm-github/src/triage/checks';
import { createGithubRestAdapter } from '../../../../../packages/plugins/scm-github/src/pullRequests/restAdapter';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../../../packages/plugins/scm-github/src/adapter';
import { GITHUB_AUTOMATION_EVENT_LOCAL_IDS } from '@happier-dev/plugins-scm-github';
import { capturedRepositoryPullRequestEvent } from '../../../../../packages/plugins/scm-github/src/observations/testkit/githubRepositoryPullRequestEvent.fixture';
import { requireLiveDeploymentEnvironmentForHost } from '@/deployments/readEnvironmentForHost';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { resolvePreviewWorkflowForHost } from '@/deployments/previewWorkflowForHost';
import { ScmHostingProviderRefSchema } from '@happier-dev/protocol/scm';
import { ScmHostingPullRequestLifecycleV1Schema } from '@happier-dev/protocol/scm/pullRequestLifecycleV1';
import {
  AutomationDefinitionDetailSchema, AutomationTriggerDetailSchema,
} from '@happier-dev/protocol/automations/automationApiV3';
import { createWorkflowTriggerActions } from '@happier-dev/protocol/actions/executor/workflowTriggerActions';
import { AutomationScheduleTriggerSchema } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { ActionIdSchema, REVIEW_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { HOME_VIEW_CHECK_REACHED_EVENT_REF_V1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { buildWorkflowActionContext } from './workflowActionContext';
import { isOwnWorkflowStepV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { AutomationKeptStartClaimV1Schema, automationRunGrantXWingContextV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { deriveKeptWorkflowObservationKeyV1, prepareAutomationKeptStartGrantV1, sealKeptWorkflowStartV1, sealRestrictedWorkflowRunDeliveryV1, useArmedWorkflowRunClaimV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1, signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealXWingBoxV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { bindServiceDatabaseFindingEvidence } from '@/daemon/local/services/databaseFindings/serviceDatabaseFindingEvidence';
import { computeServiceDatabaseFindingReportMacV1, deriveServiceDatabaseFindingReportKeyV1, serializeServiceDatabaseFindingEvidenceV1 } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import { CAPTURED_DATABASE_FINDING_EVENT_REF_V1, DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
  DatabaseFindingEventPayloadV1Schema, databaseFindingEventOccurrenceId, databaseFindingEventSourceInstanceId } from '@happier-dev/database-protocol';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveArmedWorkflowRunKeySeedV1, deriveArmedWorkflowRunKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { getRandomBytes } from '@/api/encryption';
import { createCliAccountScopedCryptoMaterialSnapshot } from '@/auth/accountScopedCryptoMaterial';

const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
const previousRunId = '1d4dd16c-d69b-4115-a3b0-e3c92f47f3bd';
const accountId = 'account-1';
const machineId = 'machine-1';
const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
const project = { machineId, directory: '/repo', checkoutRootPath: '/repo' };
const captured = new Error('accepted_snapshot_captured');
const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
}, blocks: [{ kind: 'step', id: 'work', document: { text: 'work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] };

function execution(): WorkflowProductionExecutionDeps {
  return { credentials: { token: 'token', encryption: null }, serverId: 'server-1',

    machineAdmissionTransport: async () => { throw new Error('No session effect before acceptance'); },
    resolveExistingSessionConversation: async () => { throw new Error('No conversation effect before acceptance'); },
    detachedRun: { actionExecutor: { execute: async () => { throw new Error('No detached effect before acceptance'); } },
      buildActionContext: () => ({ surface: 'agent', authority: 'account_automation' }) },
  };
}

function claim(source: WorkflowDefinitionV1, previous?: string): WorkflowClaimForCoordination {
  return { runId, attempt: 0, expectedRevision: 0, automationId: 'automation-1', scopeSessionId: 'origin-session',
    causeWorkDepth: 0, accountCurrentness: witness, automationCause: { kind: 'manual', invokedAt: 1 },
    ...(previous ? { lastSucceededRun: { runId: previousRunId, checkpointEnvelope: previous } } : {}),
    definitionEnvelope: JSON.stringify({ t: 'plain', v: { inlineDefinition: source,
      workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } }),
  };
}

function previousCheckpoint(endFingerprint?: string, observation?: Readonly<{ value: JsonValue; revision: WorkflowArtifactRevisionV1 }>) {
  // Deliberately construct the old/new wire bytes, including an absent value.
  return JSON.stringify({ t: 'plain', v: { v: 2, binding: { v: 1, purpose: 'checkpoint', accountId, runId: previousRunId },
    content: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: 'previous-root', nextSequence: '1',
      frontier: { nextBlockOrdinal: 1, paused: false }, ...(endFingerprint ? { endFingerprint } : {}),
      ...(observation ? { observationFingerprint: observation.value, observationFingerprintRevision: observation.revision } : {}),
    } } });
}

function admissionHarness(prepareWorkspace: typeof prepareWorkflowAcceptedWorkspaceTarget = async () => ({ ok: true, workspaceTarget: { project } }),
  resolveDeploymentPreviewWorkflow?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveDeploymentPreviewWorkflow'],
  workspaceTransport?: Readonly<{
    resolveCurrentWorkspaceRefs: () => Promise<readonly ManagedWorkspaceRefV2[]>;
    restoreManagedWorkspaceSource: () => Promise<WorkspaceSource | null>;
  }>,
  mayStrangersWriteEvent?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['mayStrangersWriteEvent'],
  readGithubPullRequestForAdmission?: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['readGithubPullRequestForAdmission'],
  suite?: Readonly<{
    readFiles: NonNullable<Parameters<typeof createProductionWorkflowRunCoordinator>[0]['readGithubPullRequestChangedFilesForAdmission']>;
    children: Readonly<Record<string, WorkflowDefinitionV1>>;
  }>,
  resolveAccountEncryption: Parameters<typeof createProductionWorkflowRunCoordinator>[0]['resolveAccountEncryption'] =
    async () => ({ kind: 'available', witness }),
) {
  const snapshots: WorkflowAcceptedSnapshotV1[] = [];
  let spendingCoverage: 'exact' | 'at_least' | 'partial' | 'unknown' = 'exact';
  const acceptedEnvelopes: string[] = [];
  const effects: string[] = [];
  const admission = createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' } });
  const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
    resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
    resolveAccountEncryption, isAcceptedAuthorizationCurrent: async () => true,
    execution: execution(), onCommittedTransition: () => {},
    prepareAcceptedWorkspaceTarget: prepareWorkspace,
    ...workspaceTransport,
    ...(mayStrangersWriteEvent ? { mayStrangersWriteEvent } : {}),
    ...(readGithubPullRequestForAdmission ? { readGithubPullRequestForAdmission } : {}),
    ...(suite ? { readGithubPullRequestChangedFilesForAdmission: suite.readFiles } : {}),
    ...(resolveDeploymentPreviewWorkflow ? { resolveDeploymentPreviewWorkflow } : {}),
    resolveMaterializationHost: async ({ runId: id, workDepth, directory }) => ({
      effects: { resolveTargetAvailability: async () => true,
        ...(suite ? { readWorkflowDefinition: async (ref) => {
          const sourceKey = formatWorkflowDefinitionRefV1(ref);
          const child = suite.children[sourceKey];
          return child ? { definition: child, sourceKey } : null;
        } } : {}),
        readActionContract: async actionId => {
          const parsed = ActionIdSchema.safeParse(actionId);
          return parsed.success ? freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(parsed.data))) : null;
        },
        resolveSessionTarget: async (value) => typeof value === 'string'
          ? { address: { serverId: 'server-1', sessionId: value }, machineId }
          : value && typeof value === 'object' && 'sessionId' in value && 'serverId' in value && typeof value.sessionId === 'string' && value.serverId === 'server-1'
            ? { address: { serverId: value.serverId, sessionId: value.sessionId }, machineId } : null },
      admitLeaf: async (leaf, facts) => admitAgentStartV1(DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, { kind: 'workflow_run_leaf', leaf }, {
        caller: { kind: 'originless', runId: id, runDepth: workDepth }, baseline: { machineId, directory },
        ledSubtreeSessionIds: [], roles: {}, workDepthLimit: 4, callerPermissionCeiling: facts.permissionCeiling,
      }),
    }),
    storage: { observeChanges: () => ({ dispose: async () => {} }), execute: async (operation) => {
      if (operation.operation === 'run-key.census') return createPlainWorkflowRunKeyCensusFixture({ runId: previousRunId, accountId });
      effects.push(operation.operation);
      if (operation.operation === 'usage.spending') return {
        runIds: [previousRunId], reportedUsd: { amount: null, bound: 'unknown' }, apiEquivalentUsd: { amount: null, bound: 'unknown' },
        tokens: { amount: spendingCoverage === 'unknown' ? null : { units: '1250', scale: 0 }, bound: spendingCoverage },
      };
      // A pull request event is admitted at its head before anything else is written.
      if (operation.operation === 'invocations.get' || operation.operation === 'invocations.record_admission') return admission.execute(operation);
      if (operation.operation !== 'accepted-snapshot.resolve' || typeof operation.acceptedEnvelope !== 'string') {
        throw new Error('Expected accepted snapshot storage effect');
      }
      const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope) });
      if (opened.kind !== 'available') throw new Error('Accepted snapshot unavailable');
      snapshots.push(opened.content);
      acceptedEnvelopes.push(operation.acceptedEnvelope);
      throw captured;
    } },
  });
  return { coordinate, snapshots, effects, acceptedEnvelopes, admission,
    useSpendingCoverage: (coverage: typeof spendingCoverage) => { spendingCoverage = coverage; } };
}

afterEach(() => vi.restoreAllMocks());

describe('scoped workflow claim admission', () => {
  const monthlyLimit = { basis: 'tokens', unit: 'total_tokens', amount: '1000', response: 'pause',
    period: { kind: 'month', timeZoneOffsetMinutes: 0 } } as const;

  it.each(['exact', 'at_least', 'partial', 'unknown', 'manual', 'shared', 'sibling'] as const)(
    'opens the spending limit only for its own scheduled start (%s)', async (mode) => {
      const crossing = mode === 'exact' || mode === 'at_least' || mode === 'shared';
      const harness = crossing
        ? admissionHarness(() => { throw new Error('Workspace must remain unopened'); }) : admissionHarness();
      const triggerId = AutomationTriggerIdSchema.parse('monthly-report-schedule');
      const occurrenceTriggerId = mode === 'sibling' ? AutomationTriggerIdSchema.parse('weekly-report-schedule') : triggerId;
      const scheduledFor = Date.now();
      const date = new Date(scheduledFor);
      const expectedHold = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
      const automationCause = mode === 'manual' ? claim(definition).automationCause : AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerKind: 'schedule', triggerId: occurrenceTriggerId,
        triggerRevision: 7, occurredAt: scheduledFor, evidence: { scheduledFor },
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: occurrenceTriggerId,
          evidence: { v: 1, kind: 'schedule', scheduledFor } }),
      });
      const shouldCheck = crossing || mode === 'partial' || mode === 'unknown';
      if (shouldCheck) harness.useSpendingCoverage(mode === 'shared' ? 'exact' : mode);
      const result = harness.coordinate({ ...claim(definition), automationCause, scopeSessionId: mode === 'shared' ? 'origin-session' : null,
        definitionEnvelope: JSON.stringify({ t: 'plain', v: { inlineDefinition: definition,
          workspace: { directory: '/repo' }, executionTarget: { kind: 'session' }, spendingLimits: { [triggerId]: monthlyLimit } } }),
      });
      if (crossing) {
        await expect(result).resolves.toMatchObject({ state: 'skipped', reason: 'work_spending_limit_reached',
          spendingLimitPausedUntil: expectedHold });
        expect(harness.effects).toEqual(['usage.spending']);
        expect(harness.snapshots).toHaveLength(0);
      } else {
        await expect(result).rejects.toBe(captured);
        expect(harness.effects.includes('usage.spending')).toBe(shouldCheck);
        expect(harness.snapshots).toHaveLength(1);
      }
    });

  it.each(['origin-session', 'other-session'] as const)('uses the saved lifecycle subject for %s', async sourceSessionId => {
    const machineKeys = tweetnacl.box.keyPair();
    const credentials = { token: 'token', encryption: { type: 'dataKey' as const, publicKey: machineKeys.publicKey,
      machineKey: machineKeys.secretKey, contentRoot: new Uint8Array(32).fill(9) } };
    const material = createCliAccountScopedCryptoMaterialSnapshot(credentials);
    if (!material?.contentPublicKeyFingerprint) throw new Error('Expected Account content material');
    const accountCurrentness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: material.contentPublicKeyFingerprint };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const original = claim(definition);
    const triggerId = AutomationTriggerIdSchema.parse('review-lifecycle-trigger');
    const evidence = { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'parentTurnCompleted' as const,
      sourceSessionId, sourceTurnId: 'turn-1', occurredAt: 1 };
    const definitionEnvelope = JSON.stringify({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy, kind: 'automation_template_payload', material: material.material,
      payload: { inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } },
      randomBytes: getRandomBytes,
    }) });
    const triggerDefinitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'e2ee', writePolicy, material: material.material, randomBytes: getRandomBytes,
      binding: { v: 1, automationId: 'automation-1', triggerId, triggerRevision: 0, triggerKind: 'sessionLifecycle' },
      definition: { kind: 'sessionLifecycle', subject: { kind: 'session', serverId: 'server-1', sessionId: 'origin-session' },
        events: ['parentTurnCompleted'], policy: { kind: 'everyMatch' } },
    }));
    const workspace = vi.fn<typeof prepareWorkflowAcceptedWorkspaceTarget>(async () => ({ ok: false, code: 'workspace_unavailable' }));
    const coordinate = createProductionWorkflowRunCoordinator({ token: credentials.token, accountId, machineId,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: accountCurrentness, material }),
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
      isAcceptedAuthorizationCurrent: async () => true, execution: { ...execution(), credentials },
      storage: createWorkflowRunStorageTestkit({ accountId, runId, machineId, origin: { kind: 'direct' } }),
      prepareAcceptedWorkspaceTarget: workspace,
    });
    const matching = sourceSessionId === 'origin-session';
    await expect(coordinate({ ...original, definitionEnvelope, triggerDefinitionEnvelope, accountCurrentness,
      automationCause: { kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId, triggerRevision: 0,
        occurredAt: evidence.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
        evidence: { event: evidence.event, sourceSessionId, sourceTurnId: evidence.sourceTurnId, policy: { kind: 'everyMatch' } } },
    })).resolves.toMatchObject({ state: 'failed', reason: matching ? 'workspace_unavailable' : 'content_unavailable' });
    expect(workspace).toHaveBeenCalledTimes(matching ? 1 : 0);
  });

  it.each([
    { sourceKind: 'saved', bodyVersion: 4, reserved: true, expectedState: 'succeeded' },
    { sourceKind: 'saved', bodyVersion: 3, reserved: true, expectedState: 'skipped', fingerprint: false },
    { sourceKind: 'saved', bodyVersion: 3, reserved: true, expectedState: 'skipped', fingerprint: 'same-check-failure' },
    { sourceKind: 'automation', bodyVersion: 3, reserved: true, expectedState: 'succeeded' },
    { sourceKind: 'automation', bodyVersion: 3, reserved: false, expectedState: 'skipped' },
    { sourceKind: 'automation', bodyVersion: 4, reserved: true, expectedState: 'succeeded' },
    { sourceKind: 'automation', bodyVersion: 4, reserved: false, expectedState: 'skipped' },
  ] as const)('settles a $sourceKind observation as $expectedState at body version $bodyVersion with reservation $reserved',
    async ({ sourceKind, bodyVersion, reserved, expectedState, fingerprint = 'same-check-failure' }) => {
      const revision = { headerVersion: 2, bodyVersion };
      const source: WorkflowAcceptedSnapshotV1['source'] = sourceKind === 'saved'
        ? { kind: 'saved', definitionId: 'workflow-1', revision, savedBy: null }
        : { kind: 'automation', automationId: 'automation-1', definitionId: 'workflow-1', revision, savedBy: null };
      const authored: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {},
        observationFingerprint: { kind: 'literal', value: fingerprint },
        blocks: [{ kind: 'if', id: 'check', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'literal', value: true }, right: { kind: 'literal', value: false } },
        then: [{ kind: 'finish', id: 'empty', outcome: 'no_work' }], otherwise: [] }],
      };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored, context: {
        source, inputs: {}, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
      }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot,
      }));
      const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, acceptedEnvelope,
        origin: source.kind === 'automation' ? { kind: 'automation', automationId: source.automationId } : { kind: 'direct' } });
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
        storage: { ...storage, execute: async operation => {
          if (operation.operation === 'run-key.census' && operation.runId === previousRunId) {
            return createPlainWorkflowRunKeyCensusFixture({ runId: previousRunId, accountId });
          }
          if (operation.operation === 'observation.reserve') {
            return { reserved, runId: reserved ? runId : previousRunId };
          }
          return storage.execute(operation);
        } },
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }), isAcceptedAuthorizationCurrent: async () => true,
        execution: execution(), onCommittedTransition: () => {},
      });
      const previous = previousCheckpoint(undefined, { value: fingerprint, revision: { headerVersion: 2, bodyVersion: 3 } });
      const triggerId = AutomationTriggerIdSchema.parse('check-first-schedule');
      const scheduledFor = 1_800_000_000_000;
      const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId,
        triggerRevision: 7, occurredAt: scheduledFor, evidence: { scheduledFor },
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }) });
      await expect(coordinate({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope,
        accountCurrentness: witness, ...(source.kind === 'automation' ? { automationCause } : {}),
        lastSucceededRun: { runId: previousRunId, checkpointEnvelope: previous },
      })).resolves.toMatchObject(expectedState === 'skipped' ? { state: 'skipped', reason: 'unchanged' } : { state: 'succeeded' });
      const settled = openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(storage.checkpointEnvelope()),
      });
      expect(settled.kind).toBe('available');
      if (settled.kind !== 'available') throw new Error('terminal checkpoint unavailable');
      expect(settled.content.observationFingerprintRevision).toEqual(expectedState === 'succeeded' ? revision : undefined);
      expect(settled.content.observationFingerprint).toBe(expectedState === 'succeeded' ? fingerprint : undefined);
    });

  it.each(['inline', 'catalog', 'saved'] as const)('runs an unchanged observation once per accepted %s source', async (kind) => {
    const triggerId = AutomationTriggerIdSchema.parse('check-first-schedule');
    let previous: WorkflowClaimForCoordination['lastSucceededRun'];
    const reservedKeys = new Map<string, string>();
    async function run(revision: number, currentRunId: string, scheduledFor: number, reading: JsonValue = 'same-check-failure') {
      const authored: WorkflowDefinitionV1 = { version: 1, inputs: [{ name: 'reading', valueType: 'json', required: true }], defaults: {},
        observationFingerprint: { kind: 'input', name: 'reading' },
        blocks: [{ kind: 'if', id: 'check', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'literal', value: kind === 'inline' ? revision : 1 }, right: { kind: 'literal', value: 0 } },
        then: [{ kind: 'finish', id: 'empty', outcome: 'no_work' }], otherwise: [] }],
      };
      const source: WorkflowAcceptedSnapshotV1['source'] = kind === 'inline'
        ? { kind: 'automation', automationId: 'automation-1' }
        : kind === 'catalog' ? { kind: 'catalog', ref: 'builtin:keep-going', version: revision }
          : { kind: 'automation', automationId: 'automation-1', definitionId: `saved-workflow-${revision}`,
              revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: authored, context: {
        source, inputs: { reading }, machineId, executionTarget: { kind: 'session' },
        workspaceTarget: { project }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
      }, admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true } });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: currentRunId },
        acceptedSnapshot: accepted.snapshot,
      }));
      const storage = createWorkflowRunStorageTestkit({ runId: currentRunId, accountId, machineId, acceptedEnvelope,
        origin: { kind: 'automation', automationId: 'automation-1' } });
      const coordinate = createProductionWorkflowRunCoordinator({ token: 'token', accountId, machineId,
        storage: { ...storage, execute: async operation => {
          if (operation.operation === 'run-key.census' && previous && operation.runId === previous.runId) {
            return createPlainWorkflowRunKeyCensusFixture({ runId: previous.runId, accountId });
          }
          if (operation.operation === 'observation.reserve') {
            const { key } = operation;
            if (typeof key !== 'string') throw new Error('Expected an opaque reservation key');
            const incumbent = reservedKeys.get(key);
            if (incumbent) return { reserved: false, runId: incumbent };
            reservedKeys.set(key, currentRunId);
            return { reserved: true, runId: currentRunId };
          }
          return storage.execute(operation);
        } },
        resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation' }),
        resolveAccountEncryption: async () => ({ kind: 'available', witness }), isAcceptedAuthorizationCurrent: async () => true,
        execution: execution(), onCommittedTransition: () => {},
      });
      const automationCause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId,
        triggerRevision: 7, occurredAt: scheduledFor, evidence: { scheduledFor },
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }) });
      const result = await coordinate({ runId: currentRunId, attempt: 0, expectedRevision: storage.run().revision,
        acceptedEnvelope, accountCurrentness: witness, automationCause, ...(previous ? { lastSucceededRun: previous } : {}) });
      const checkpointEnvelope = storage.checkpointEnvelope();
      if (result.state === 'succeeded' && checkpointEnvelope) previous = { runId: currentRunId, checkpointEnvelope };
      return result;
    }

    await expect(run(1, runId, 1_800_000_000_000)).resolves.toMatchObject({ state: 'succeeded' });
    await expect(run(2, previousRunId, 1_800_000_060_000)).resolves.toMatchObject({ state: 'succeeded' });
    if (kind === 'saved') {
      // The digest issued before JSON observations must still suppress the same text after upgrade.
      const preUpgradeKey = createHash('sha256').update(JSON.stringify([
        'happier:workflow-observation-reservation:v2', triggerId, ['saved', 'saved-workflow-2', 1, 1], 'same-check-failure',
      ])).digest('base64url');
      expect(reservedKeys.has(preUpgradeKey)).toBe(true);
    }
    await expect(run(2, '41eacdca-06ca-44e1-b26b-b2c91a005b59', 1_800_000_120_000))
      .resolves.toMatchObject({ state: 'skipped', reason: 'unchanged' });
    if (kind === 'saved') {
      await expect(run(2, '41eacdca-06ca-44e1-b26b-b2c91a005b60', 1_800_000_180_000, { build: 42, passed: true }))
        .resolves.toMatchObject({ state: 'succeeded' });
      await expect(run(2, '41eacdca-06ca-44e1-b26b-b2c91a005b61', 1_800_000_240_000, { passed: true, build: 42 }))
        .resolves.toMatchObject({ state: 'skipped', reason: 'unchanged' });
    }
  });

  it.each([
    { placement: 'an installed Restricted computer', savedChoice: 'fixed' },
    { placement: 'another person’s Full computer', savedChoice: 'unchanged' },
    { placement: 'an installed Restricted computer', savedChoice: 'missing' },
    { placement: 'an installed Restricted computer', savedChoice: 'unopenable' },
    { placement: 'an installed Restricted computer', savedChoice: 'none' },
  ] as const)('checks scheduled readings with an encrypted start kept on $placement ($savedChoice choice)', async ({ placement, savedChoice }) => {
    const directory = await mkdtemp(join(await realpath(tmpdir()), 'happier-check-first-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const homeId = `srv_${'r'.repeat(32)}`;
    const automationId = 'installed-check-first';
    const custodianAccountId = 'installed-account';
    const installationId = '11c4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const armingGrantId = 'f4961f70-6fb9-4eab-88dd-e69e934a9ed7';
    const accountCurrentness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'requester-root' };
    const machineAdmission = { actorAccountId: accountId, custodianAccountId, machineId, installationId,
      role: 'use' as const, encryptionMode: accountCurrentness.mode };
    const triggerId = AutomationTriggerIdSchema.parse('installed-check-first-schedule');
    const latest = 1_800_000_000_000;
    const tickMs = 60_000;
    const readings = ['', 'A', 'A', 'B', 'B'];
    const observation = { kind: 'result' as const, producer: { blockId: 'check', scope: { kind: 'current' as const } }, path: ['reading'] };
    const scheduledForInput = { kind: 'input' as const, name: 'scheduledFor' };
    const content = AutomationStoredWorkflowDefinitionV2Schema.parse({
      inlineDefinition: { version: 1, defaults: {}, inputs: [{ name: 'scheduledFor', valueType: 'number', required: true }],
        observationFingerprint: observation,
        blocks: [{ kind: 'code', id: 'check', input: [scheduledForInput],
          code: `return { reading: ${JSON.stringify(readings)}[(input - ${latest}) / ${tickMs}] };` },
        { kind: 'code', id: 'handover', input: [scheduledForInput],
          code: `if (input === ${latest + 3 * tickMs}) throw new Error('Handover failed'); return { handedOver: true };` }],
        finalOutput: { kind: 'result', producer: { blockId: 'handover', scope: { kind: 'current' } }, path: [] },
      }, workspace: { directory }, executionTarget: { kind: 'session' },
    });
    const installationSeed = getRandomBytes(32);
    const installation = await createXWingDraft11Recipient(installationSeed);
    const owner = await createXWingDraft11Recipient(getRandomBytes(32));
    const authoring = { armingGrantId, contentRoot: getRandomBytes(32),
      settings: AccountSettingsSchema.parse({}), randomBytes: getRandomBytes,
      computer: { homeId, accountId, machineId, installationId,
        installationXWingPublicKey: encodeBase64(installation.publicKey, 'base64url') },
      start: { automationId, triggerId, templateVersion: 4, content, workflowCopy: { children: {} },
        savedWorkSettings: { savedAt: 1, privateSettings: {} } },
      runKeyCensus: { ownerAccountId: accountId, ownerAccountCurrentness: accountCurrentness,
        ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(owner.publicKey),
          bindingFingerprint: computeContentPublicKeyFingerprint(owner.publicKey) } },
    };
    const privateChoices = { member: { coordinationHelperQuietReport: { afterMinutes: null }, usageLimitRecoveryPreference: 'wait' } };
    const grant = placement === 'an installed Restricted computer' ? await prepareAutomationKeptStartGrantV1({ ...authoring,
      start: { ...authoring.start, savedWorkSettings: savedChoice === 'missing' ? undefined : {
        savedAt: 1, ...(savedChoice === 'fixed' ? { sharedProjectId: 'team-project' } : {}), privateSettings: savedChoice === 'none' ? {} : privateChoices,
      } },
      mode: 'e2ee', keepStartContent: false }) : undefined;
    const armedWorkflow = grant ? undefined : { triggerId, sealedStart: await sealKeptWorkflowStartV1(authoring) };
    const { runInstalledRestrictedWorkflowFirstStart } = await import('./runInstalledRestrictedWorkflowFirstStart');
    const { runRetainedArmedWorkflow } = await import('./retainedArmedWorkflow');
    const { bindKeptStartToCredentials } = await import('./restrictedWorkflowRunClaimPlaintext');
    const seenKeys: string[] = [];
    const reservations = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
    const outcomes: unknown[] = [];
    const acceptedChoices: unknown[] = [];
    const checksChoiceHold = savedChoice === 'missing' || savedChoice === 'unopenable' || savedChoice === 'none';
    for (const [tick, reading] of (checksChoiceHold ? readings.slice(0, 1) : readings).entries()) {
      const currentRunId = randomUUID();
      const scheduledFor = latest + tick * tickMs;
      const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 7,
        occurredAt: scheduledFor, evidence: { scheduledFor },
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }) });
      const storage = createWorkflowRunStorageTestkit({ runId: currentRunId, accountId, machineId, state: 'claimed',
        origin: { kind: 'automation', automationId, cause } });
      const token = 'requester-token';
      const definitionEnvelope = '{"t":"encrypted","c":"saved-template"}';
      const coordinate = (claim: WorkflowClaimForCoordination, credentials: StoredCredentials) => {
        const held = admitHeldWorkflowRunEncryptionV1({ kind: 'retry' as const, witness: accountCurrentness }, credentials.heldWorkflowRun);
        if (held.kind !== 'available' || !('heldRun' in held)) throw new Error('Expected only the kept Run key');
        const runDataKey = decodeBase64(held.heldRun.birth.runDataKey);
        let plainReservationKey: string | undefined;
        return createProductionWorkflowRunCoordinator({ accountId, machineId, token,
          execution: { ...execution(), credentials, serverIdentityId: homeId },
          resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
          resolveAccountEncryption: async () => held,
          isAcceptedAuthorizationCurrent: async () => true,
          resolveMaterializationHost: async () => ({ effects: { resolveTargetAvailability: async () => true },
            admitLeaf: async () => { throw new Error('This Workflow uses only Code steps'); } }),
          prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
            workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
          // The fresh temporary folder contains no repository. Stub the SCM boundary without using the daemon singleton.
          workspaceScm: { inspectLocation: async () => null },
          storage: { ...storage, execute: async (operation, options) => {
            if (operation.operation === 'accepted-snapshot.resolve') {
              const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'e2ee', runDataKey,
                binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: currentRunId },
                envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope) });
              if (accepted.kind !== 'available') throw new Error('Expected the accepted Workflow');
              if (savedChoice === 'fixed') expect(accepted.content.startSettingsApplied?.usageLimitRecoveryPreference).toMatchObject({
                value: 'ask', source: 'team', fixed: true,
              });
              if (checksChoiceHold) acceptedChoices.push(accepted.content.startSettingsApplied?.usageLimitRecoveryPreference);
              const sourceDigest = createHash('sha256')
                .update(createCanonicalJsonSigningInput(accepted.content.authoredDefinition ?? accepted.content.definition)).digest('base64url');
              const scope = ['happier:workflow-observation-reservation:v2', triggerId, ['inline', sourceDigest], reading];
              plainReservationKey = createHash('sha256').update(createCanonicalJsonSigningInput(scope)).digest('base64url');
            }
            if (operation.operation !== 'observation.reserve') return await storage.execute(operation, options);
            const { key } = operation;
            if (typeof key !== 'string') throw new Error('Expected a string observation reservation key');
            expect(plainReservationKey).toEqual(expect.any(String));
            expect(key).not.toBe(plainReservationKey);
            seenKeys.push(key);
            const incumbent = reservations.get(key)?.run();
            if (incumbent?.state === 'succeeded') return { reserved: false, runId: incumbent.id };
            reservations.set(key, storage);
            return { reserved: true, runId: currentRunId };
          } },
        })(claim);
      };
      if (armedWorkflow) {
        outcomes.push(await runRetainedArmedWorkflow({ homeId, happyHomeDir: directory, installationXWingSeed: installationSeed,
          home: { token: 'custodian-token', serverId: 'server-1', serverHttpBaseUrl: 'http://home.test' },
          requester: { credentials: { token, encryption: null }, armedWorkflow,
            attribution: { serverId: 'server-1', accountId, machineId, installationId } },
          claim: { runId: currentRunId, automationId, attempt: 1, expectedRevision: 0, accountCurrentness,
            definitionEnvelope, automationCause: cause, causeWorkDepth: 0 },
          run: coordinate,
        }));
      } else {
        if (!grant) throw new Error('Expected the installed grant');
        const keptMaterial = grant.keptMaterial;
        if (keptMaterial.mode !== 'e2ee') throw new Error('Expected encrypted kept material');
        if (savedChoice === 'unopenable' && !keptMaterial.workSettings) throw new Error('Expected a sealed choice');
        const keptStart = AutomationKeptStartClaimV1Schema.parse({ v: 1, runId: currentRunId, homeId, automationId, templateVersion: 4,
          armingGrantId, ...machineAdmission, tokenEpoch: 0, stepActionIds: grant.stepActionIds,
          keptMaterial: savedChoice === 'unopenable' ? { ...keptMaterial, workSettings: 'damaged-box' } : keptMaterial,
          sharedProjectId: grant.sharedProjectId, ...(savedChoice === 'fixed' ? { sharedWorkSettings: { teamDefaults: {
            team: { fixedSettings: { coordinationHelperQuietReport: { afterMinutes: 9 }, usageLimitRecoveryPreference: 'ask' } }, groups: {},
          } } } : {}) });
        const claimRun = vi.fn(async () => ({ protocol: 'v3' as const, keptStart,
          automation: { id: automationId, name: 'Check First', enabled: true }, accountCurrentness,
          run: { id: currentRunId, automationId, recipeKind: 'workflow-v2' as const, leaseExpiresAt: Date.now() + 30_000, attempt: 1,
            revision: 0, triggerId, cause, executionInputEnvelope: definitionEnvelope,
            resultDelivery: { kind: 'none' as const }, causeWorkDepth: 0, machineAdmission } }));
        outcomes.push(await runInstalledRestrictedWorkflowFirstStart({ serverId: 'server-1', homeId, accountId: custodianAccountId,
          machineId, installationId, leaseDurationMs: 30_000, loadInstallationXWingSeed: async () => installationSeed.slice(),
          claimRun,
          coordinate: (claim, start) => {
            if (!start.kept || start.kept.mode !== 'e2ee') throw new Error('Expected the encrypted kept start');
            if (savedChoice === 'fixed') expect(claim.keptWorkSettings).toMatchObject({
              memberDefaults: { settings: privateChoices.member },
              teamDefaults: keptStart.sharedWorkSettings?.teamDefaults,
            });
            return coordinate(claim, bindKeptStartToCredentials({ token, encryption: null }, claim.runId, accountId, start.kept));
          }, heartbeatRun: async () => Date.now() + 30_000, failRun: vi.fn(async () => {}),
        }));
        expect(claimRun).toHaveBeenCalledTimes(1);
      }
    }
    if (checksChoiceHold) {
      expect.soft(outcomes).toMatchObject([{ state: 'succeeded', finalOutput: { handedOver: true } }]);
      if (savedChoice === 'none') expect(acceptedChoices).toEqual([undefined]);
      else expect(acceptedChoices).toMatchObject([{ value: null, usageLimitRecoveryDecision: { status: 'repair_required' } }]);
      return;
    }
    expect.soft(outcomes).toMatchObject([
      { state: 'succeeded', finalOutput: { handedOver: true } },
      { state: 'succeeded', finalOutput: { handedOver: true } },
      { state: 'skipped', reason: 'unchanged' },
      { state: 'failed' },
      { state: 'succeeded', finalOutput: { handedOver: true } },
    ]);
    expect(seenKeys).toEqual([expect.any(String), seenKeys[0], expect.any(String), seenKeys[2]]);
    expect(seenKeys[0]).not.toBe(seenKeys[2]);
  });

  const restrictedRoutingCases = [
    { mode: 'controller', step: 'wait' }, { mode: 'hosted', step: 'wait' },
    { mode: 'hosted', step: 'readsSession' }, { mode: 'hosted', step: 'privatePreset' }, { mode: 'hosted', step: 'workflow' },
    { mode: 'hosted', step: 'savedWorkflow' }, { mode: 'hosted', step: 'savedElsewhere' }, { mode: 'hosted', step: 'workflowWithPrivatePreset' },
    { mode: 'controller', step: 'otherBranch' }, { mode: 'controller', step: 'missingEventDefinition' },
  ] as const;

  async function restrictedRouting({ mode, step, spendingLimit = false }: (typeof restrictedRoutingCases[number]
    | { mode: 'hosted'; step: 'scheduledCheckFirst' | 'sep3415Webhook' }) & { spendingLimit?: boolean },
    observation?: { tick: number; key?: { triggerId: ReturnType<typeof AutomationTriggerIdSchema.parse>; key: string }; seen: string[]; recoverySecret: Uint8Array }) {
    const runId = observation ? randomUUID() : '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const machineId = observation ? randomUUID() : 'machine-1';
    const refused = { wait: undefined, scheduledCheckFirst: undefined, sep3415Webhook: undefined, workflow: undefined, savedWorkflow: undefined,
      savedElsewhere: { reason: 'workflow_trigger_target_save_required' },
      // A push to a branch this trigger doesn't watch isn't a failure.
      otherBranch: { state: 'skipped' as const, reason: 'filtered' },
      missingEventDefinition: { reason: 'content_unavailable' },
      readsSession: { reason: 'placement_requires_session_machine', blockId: 'read-session' },
      privatePreset: { reason: 'placement_cannot_read_private_session_preset', blockId: 'own-preset' },
      workflowWithPrivatePreset: { reason: 'placement_cannot_read_private_session_preset', blockId: 'own-preset' } }[step];
    const wait = [{ kind: 'wait', id: 'approval', execution: {}, document: { text: 'Continue', references: [], attachments: [] } }];
    const privatePreset = [{ kind: 'step', id: 'own-preset', document: { text: 'Review', references: [], attachments: [] }, input: [],
      result: { kind: 'text' }, execution: { executionTarget: { kind: 'session' }, profileId: 'private-session-preset' } }];
    const savedRef = '11111111-1111-4111-8111-111111111111';
    const child = [{ kind: 'workflow', id: 'child', workflowRef: savedRef, input: {} }];
    const savedWorkflow = step === 'savedWorkflow' || step === 'savedElsewhere' || spendingLimit;
    // What the person's device put into the sealed start. This computer has no other way to read a saved Workflow.
    const savedVersion = { definition: { version: 1, inputs: savedWorkflow ? [{ name: 'sourceSessionId', valueType: 'string', required: true }] : [],
      defaults: {}, blocks: step === 'workflowWithPrivatePreset' ? privatePreset : wait }, revision: { headerVersion: 3, bodyVersion: 2 },
    savedBy: { kind: 'person' as const, accountId } };
    const workflowCopy = step === 'savedWorkflow' || spendingLimit
      ? ArmedWorkflowCopyV1Schema.parse({ target: { ref: savedRef, metadata: { title: 'Nightly check' }, ...savedVersion }, children: {} })
      : step === 'workflow' || step === 'workflowWithPrivatePreset' ? ArmedWorkflowCopyV1Schema.parse({ children: { [savedRef]: savedVersion } }) : undefined;
    const sourceConfig = { serverId: 'linear', eventName: 'issues.opened', delivery: 'webhook' };
    const sepEventRef = { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1,
      localId: buildMcpEventContributionLocalId(sourceConfig.serverId, sourceConfig.eventName) };
    const signingSecret = 'whsec_restricted_fixture';
    const blocks = {
      sep3415Webhook: [{ kind: 'code', id: 'check-webhook',
        input: [{ kind: 'trigger_event', event: sepEventRef, path: ['issue'] }],
        code: `return { event: trigger.event, values: trigger.values,
          leaked: JSON.stringify(trigger).includes('whsec_') || 'sep3415WebhookSigningSecret' in trigger };` }],
      wait, scheduledCheckFirst: [{ kind: 'code', id: 'check', input: [], code: 'return { reading: "A" };' }],
      readsSession: [{ kind: 'action', id: 'read-session', actionId: 'session.status.get',
        input: { sessionId: { kind: 'origin_session_id' }, live: { kind: 'literal', value: true } } }],
      privatePreset, workflow: child, workflowWithPrivatePreset: child, savedWorkflow: [], savedElsewhere: [], otherBranch: wait, missingEventDefinition: wait,
    }[step];
    const witness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'owner-currentness' };
    const occurredAt = 1_800_000_000_000 + (observation?.tick ?? 0) * 60_000;
    const triggerId = AutomationTriggerIdSchema.parse('restricted-automation-attention');
    const evidence = { event: 'userActionRequired', sourceSessionId: 'origin-session', sourceTurnId: 'turn-one',
      requestId: 'question-one', requestKind: 'user_action' } as const;
    const attentionKind = 'decision';
    const pushed = step === 'otherBranch' || step === 'missingEventDefinition' ? normalizeGithubWebhookDelivery({ rawBody: new TextEncoder().encode(JSON.stringify({
      ref: 'refs/heads/feature', after: 'b'.repeat(40), before: 'a'.repeat(40), repository: { id: 77, full_name: 'acme/widgets' } })),
    eventType: 'push', providerDeliveryId: 'push-1', receivedAtMs: 1 }).automationEvent! : undefined;
    const sepWebhook = step === 'sep3415Webhook';
    const push = sepWebhook ? { v: 1 as const, kind: 'pluginEvent' as const, eventRef: sepEventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: 'sep-delivery-1', occurredAt, payload: { issue: 'ENG-41' } }
      : pushed ? { v: 1 as const, kind: 'pluginEvent' as const, eventRef: pushed.eventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'), occurrenceId: pushed.occurrenceId,
      occurredAt: pushed.occurredAtMs, payload: PluginJsonValueV2Schema.parse(pushed.payload) } : undefined;
    const scheduledCheckFirst = step === 'scheduledCheckFirst';
    const cause = scheduledCheckFirst ? AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 1, occurredAt, evidence: { scheduledFor: occurredAt },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor: occurredAt } }),
    }) : push ? AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: push }), occurredAt: push.occurredAt,
      evidence: { eventRef: push.eventRef, sourceSelectorId: push.sourceSelectorId } }) : AutomationRunCauseSchema.parse({
      kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId, triggerRevision: 1, occurredAt,
      evidence: { ...evidence, attentionKind, policy: { kind: 'everyMatch' } },
      occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
        evidence: { ...evidence, v: 1, kind: 'sessionLifecycle', occurredAt, facts: { attentionKind } } }),
    });
    const definition = AutomationStoredWorkflowDefinitionV2Schema.parse({
      ...(savedWorkflow ? { workflowTarget: { workflowDefinitionId: savedRef, owner: { kind: 'account', accountId } } }
        : { inlineDefinition: { version: 1, inputs: push || scheduledCheckFirst ? [] : [{ name: 'sourceSessionId', valueType: 'string', required: true }], defaults: {}, blocks,
          ...(sepWebhook ? { finalOutput: { kind: 'result', producer: { blockId: 'check-webhook', scope: { kind: 'current' } }, path: [] } } : {}),
          ...(scheduledCheckFirst ? { observationFingerprint: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['reading'] } } : {}) } }),
      workspace: { directory: tmpdir() }, executionTarget: { kind: 'session' },
      ...(step === 'otherBranch' ? { deploymentTriggers: [{ triggerId, branch: 'release' }] } : {}),
      ...(spendingLimit ? { spendingLimits: { [triggerId]: monthlyLimit } } : {}),
    });
    const scope = { homeId: `srv_${'r'.repeat(32)}`, accountId, machineId,
      installationId: observation ? randomUUID() : '11c4d65c-d3b7-4868-a416-b18d9ee29c1c',
      managedId: observation ? randomUUID() : 'allocation', runId, automationRunId: runId, automationId: 'automation-1',
      templateVersion: 4, armingGrantId: 'f4961f70-6fb9-4eab-88dd-e69e934a9ed7' };
    const recoverySecret = observation?.recoverySecret.slice() ?? getRandomBytes(32);
    const runScope = { homeId: scope.homeId, accountId, automationId: scope.automationId };
    const runKeySeed = deriveArmedWorkflowRunKeySeedV1(deriveAccountContentRootV2(recoverySecret), runScope);
    const runDataKey = mode === 'hosted' ? deriveArmedWorkflowRunKeyV1(runKeySeed, { ...runScope, runId }) : new Uint8Array(32).fill(5);
    const seed = observation ? getRandomBytes(32) : new Uint8Array(32).fill(13);
    const recipient = await createXWingDraft11Recipient(seed);
    const installationKeys = installationKeyPairFixture();
    installationKeys.secretKey.fill(0);
    const installationPublicFacts = { installationMlDsa65Pk: encodeBase64(installationKeys.publicKey, 'base64url'),
      installationXWingPk: encodeBase64(recipient.publicKey, 'base64url') };
    const owner = tweetnacl.box.keyPair();
    const recipientKeyEnvelopes = [{ recipientAccountId: accountId,
      recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(owner.publicKey),
      encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run',
        suite: 'legacy', dataKey: runDataKey, recipientPublicKey: owner.publicKey, randomBytes: getRandomBytes })) }];
    owner.secretKey.fill(0);
    const ownerWriteRecipient = { kind: 'other' as const, publicKey: encodeBase64((await createXWingDraft11Recipient(new Uint8Array(32).fill(14))).publicKey),
      bindingFingerprint: recipientKeyEnvelopes[0].recipientContentPublicKeyFingerprint };
    const sealedContent = await sealMachineSecretGrantBoxV1({ recipientXWingPublicKey: recipient.publicKey,
      randomBytes: getRandomBytes, context: automationRunGrantXWingContextV1(scope),
      plaintext: new TextEncoder().encode(JSON.stringify({ v: 1, accountId, runId, automationRunId: runId,
        automationId: scope.automationId, templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId,
        accountCurrentness: witness, definition, ...(workflowCopy ? { workflowCopy } : {}), triggerDefinition: null,
        triggerEvidence: push && pushed ? { ...push, sourceInstanceId: pushed.sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: 1,
          filter: { version: null, result: 'matched' } } : null,
        resources: [], runDataKey: encodeBase64(runDataKey), recipientKeyEnvelopes,
        ownerWriteRecipient,
        launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3,
          allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
      })) });
    const hostedGrant = mode === 'hosted' ? await (async () => {
      const delegateSigningSeed = getRandomBytes(32);
      const toKey = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
      try {
        const accountMlDsa65Pk = toKey(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret)));
        const { homeId, automationId, templateVersion, armingGrantId } = scope;
        const delegation = await signRestrictedArmingDelegationV1({
          scope: { v: 1, homeId, accountId, automationId, templateVersion, armingGrantId, presetId: 'preset',
            resources: [], capability: 'restrictedEnrollmentAndFirstRun',
            delegate: { kind: 'home', keyId: armingGrantId, mlDsa65Pk: toKey(await deriveAccountMlDsa65PublicKey(delegateSigningSeed)) } },
          accountMlDsa65Pk, recoverySecret, randomBytes: getRandomBytes,
        });
        if (!delegation) throw new Error('Expected the Home arming delegation');
        const openedEvent = sepWebhook && push ? (() => {
          const material = { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(recoverySecret) };
          const binding = { v: 1 as const, automationId, triggerId, triggerRevision: 1,
            triggerKind: 'pluginEvent' as const, eventRef: push.eventRef, sourceSelectorId: push.sourceSelectorId };
          const sourceInstanceId = buildSep3415EventSourceInstanceIdV1(sourceConfig);
          const envelope = sealAutomationTriggerDefinitionStoredEnvelopeV1({
            mode: 'e2ee', material, binding, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            definition: { sourceConfig, sourceInstanceId, defaultApprovalProfileId: null, sep3415WebhookSigningSecret: signingSecret },
          });
          const opened = openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', material, binding, envelope });
          expect(opened).toMatchObject({ kind: 'available', definition: { sourceConfig, sourceInstanceId, defaultApprovalProfileId: null } });
          expect(JSON.stringify(opened).includes(signingSecret)).toBe(false);
          if (opened.kind !== 'available' || !opened.definition || typeof opened.definition !== 'object'
            || Array.isArray(opened.definition) || opened.definition.defaultApprovalProfileId !== null) {
            throw new Error('Expected the saved event approval profile');
          }
          return {
            evidence: AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...push, sourceInstanceId,
              sourceContractVersion: 1, observationReceivedAt: occurredAt, filter: { version: null, result: 'matched' } }),
            triggerApproval: { defaultApprovalProfileId: opened.definition.defaultApprovalProfileId },
          };
        })() : undefined;
        const delivery = await useArmedWorkflowRunClaimV1({
          material: { v: 1, scope: { homeId, accountId, automationId, templateVersion, armingGrantId, presetId: 'preset' }, definition, ...(workflowCopy ? { workflowCopy } : {}),
            runKeySeed: encodeBase64(runKeySeed),
            launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
            runKeyCensus: { ownerAccountId: accountId, ownerAccountCurrentness: witness, ownerWriteRecipient } },
          runId, accountCurrentness: witness, randomBytes: getRandomBytes,
          ...(openedEvent ? { trigger: openedEvent } : {}),
          ...(scheduledCheckFirst ? { hostedScheduledReceiverMachineId: machineId } : {}),
          use: claim => sealRestrictedWorkflowRunDeliveryV1({ claim: { ...claim,
            ...(observation?.key ? { observationReservation: observation.key } : {}) }, scope: { ...scope, ...installationPublicFacts },
            delegation, delegateSigningSeed, randomBytes: getRandomBytes }),
        });
        if (!delivery) throw new Error('Expected the sealed start');
        return delivery;
      } finally {
        recoverySecret.fill(0);
        delegateSigningSeed.fill(0);
      }
    })() : undefined;
    recipient.secretKey.fill(0);
    const grant = hostedGrant ?? { v: 1 as const, ...scope, sealedContent, originProof: { v: 1, accountSignature: 'Home-verified' } };
    // The computer holds this Run's key and no Account key, exactly as for a guest's Run.
    const resolveAccountEncryption = vi.fn(async () => admitHeldWorkflowRunEncryptionV1({ kind: 'retry' as const, witness }, { runId, birth: {
      runDataKey: encodeBase64(runDataKey), dataEncryptionKey: recipientKeyEnvelopes[0].encryptedDataKey,
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 } } }) as HeldWorkflowRunEncryptionV1);
    const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, state: 'claimed',
      origin: { kind: 'automation', automationId: scope.automationId } });
    if (observation && hostedGrant) {
      // Home retains the signed envelope, but its own installation key cannot open the payload.
      const homeSeed = new Uint8Array(32).fill(91);
      await expect(openMachineSecretGrantBoxV1({ sealedContent: hostedGrant.sealedContent,
        recipientXWingSeed: homeSeed, context: automationRunGrantXWingContextV1(hostedGrant) })).resolves.toBeNull();
      expect(hostedGrant).not.toHaveProperty('observationReservation');
      if (observation.key) expect(JSON.stringify(hostedGrant)).not.toContain(observation.key.key);
    }
    const execute: typeof storage.execute = async (operation, options) => {
      if (operation.operation === 'usage.spending' && spendingLimit) {
        expect(operation).toEqual({ operation: 'usage.spending', runId, parentAttempt: 1,
          dateRange: { startMs: expect.any(Number), endMs: expect.any(Number) } });
        return { runIds: [previousRunId], reportedUsd: { amount: null, bound: 'unknown' },
          apiEquivalentUsd: { amount: null, bound: 'unknown' }, tokens: { amount: { units: '1250', scale: 0 }, bound: 'at_least' } };
      }
      if (operation.operation === 'observation.reserve' && observation) {
        const key = String(operation.key);
        const reserved = !observation.seen.includes(key);
        observation.seen.push(key);
        return reserved ? { reserved, runId } : { reserved, runId: previousRunId };
      }
      if (operation.operation === 'initialize') {
        expect(operation).toMatchObject({ runId, parentAttempt: 1, expectedRevision: 1,
          accountCurrentness: witness, restrictedRunGrant: grant, rootLifecycle: 'running' });
        const checkpoint = openWorkflowCheckpointStoredEnvelopeV1({ mode: 'e2ee', runDataKey,
          binding: { v: 1, purpose: 'checkpoint', accountId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(operation.checkpointEnvelope) });
        expect(checkpoint).toMatchObject({ kind: 'available', content: { nextSequence: '1' } });
      } else if (operation.operation === 'accepted-snapshot.resolve') {
        expect(operation).toMatchObject({ runId, automationId: scope.automationId, expectedAttempt: 1,
          expectedRevision: 0, definitionEnvelope: '{"t":"encrypted","c":"admitted-definition"}', restrictedRunGrant: grant });
        const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'e2ee', runDataKey,
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
          envelope: parseWorkflowStoredContentEnvelopeV1(operation.acceptedEnvelope),
        });
        expect(opened).toMatchObject({ kind: 'available', content: {
          ...(step === 'savedWorkflow' ? { definition: { blocks: [{ id: 'approval' }] }, source: { kind: 'automation', automationId: scope.automationId,
              definitionId: savedRef, revision: savedVersion.revision, savedBy: savedVersion.savedBy } }
            : { definition: definition.inlineDefinition, source: { kind: 'automation', automationId: scope.automationId } }),
          ...(push || scheduledCheckFirst ? {} : { inputs: { sourceSessionId: evidence.sourceSessionId }, origin: { originSessionId: evidence.sourceSessionId } }),
        } });
      }
      return await storage.execute(operation, options);
    };
    const coordinate = createProductionWorkflowRunCoordinator({
      resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
      token: 'restricted-machine-token', accountId, machineId,
      resolveAccountEncryption,
      isAcceptedAuthorizationCurrent: async () => true,
      execution: { ...execution(), credentials: { token: 'restricted-machine-token', encryption: null } },
      resolveMaterializationHost: async ({ restrictedLaunchFacts }) => {
        expect(restrictedLaunchFacts).toEqual({ policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
          workDepthLimit: 3, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 });
        return {
          effects: { resolveTargetAvailability: async () => true },
          admitLeaf: async () => { throw new Error('test_has_no_agent_start_leaf'); },
        };
      },
      prepareAcceptedWorkspaceTarget: async () => ({ ok: true,
        workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() } },
      }),
      storage: { execute, observeChanges: storage.observeChanges },
    });
    if (step === 'workflow' || sepWebhook) {
      // The child and event Code step verify their workspace before executing.
      const scm = await pluginReloadController.acquireRuntimeRegistry({
        resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ pluginIds: ['happier.scm.backend.git'] }),
      });
      onTestFinished(() => scm.release());
    }
    const { createInstalledRestrictedWorkflowFirstStartWorker, runInstalledRestrictedWorkflowFirstStart } =
      await import('./runInstalledRestrictedWorkflowFirstStart');
    const loadInstallationXWingSeed = vi.fn(async () => seed.slice());
    const readGrant = vi.fn(async () => grant);
    const claimRun = vi.fn(async () => ({ protocol: 'v3' as const, accountCurrentness: { ...witness, version: witness.version + 1 },
      run: { id: runId, automationId: scope.automationId, attempt: 1, revision: 0, recipeKind: 'workflow-v2' as const,
        leaseExpiresAt: Date.now() + 30_000, triggerId, causeWorkDepth: 0, cause,
        executionInputEnvelope: '{"t":"encrypted","c":"admitted-definition"}', resultDelivery: { kind: 'none' as const } },
      automation: { id: scope.automationId, name: 'Restricted fixture', enabled: true,
        ...(savedWorkflow ? { workflowDefinitionId: savedRef } : {}) },
      ...(hostedGrant ? { restrictedRunGrant: hostedGrant } : {}),
    }));
    const failRun = vi.fn(async () => {});
    const refusal = (errorCode: string) => ({ protocol: 'v3', runId, machineId, attempt: 1, errorCode, errorDetailEnvelope: null,
      accountCurrentness: { ...witness, version: witness.version + 1 } });
    const start = { serverId: 'server-1', homeId: scope.homeId, accountId, machineId, installationId: scope.installationId,
      managedEnrollment: { managedId: scope.managedId, requestId: runId },
      leaseDurationMs: 30_000, ...(hostedGrant ? { hostedDelegation: hostedGrant.originProof.delegation, installationPublicFacts } : { readGrant }),
      loadInstallationXWingSeed, claimRun, coordinate: (claim: Parameters<typeof coordinate>[0]) => {
        if (sepWebhook) {
          expect(claim.restrictedFirstStart).toMatchObject({
            triggerDefinition: { defaultApprovalProfileId: null }, triggerEvidence: { payload: { issue: 'ENG-41' } },
          });
          expect(JSON.stringify(claim.restrictedFirstStart).includes(signingSecret)).toBe(false);
        }
        return coordinate(claim);
      },
      heartbeatRun: async () => Date.now() + 30_000, failRun };
    if (scheduledCheckFirst || sepWebhook) {
      const result = await runInstalledRestrictedWorkflowFirstStart(start);
      if (spendingLimit) {
        expect(result).toMatchObject({ state: 'skipped', reason: 'work_spending_limit_reached', admission: 'refused' });
        expect(failRun).toHaveBeenCalledExactlyOnceWith({ ...refusal('work_spending_limit_reached'), terminalState: 'skipped',
          spendingLimitPausedUntil: expect.any(Number) });
        expect(storage.operations()).toEqual([]);
      }
      return result;
    }
    if (hostedGrant) {
      const signature = hostedGrant.originProof.delegateSignature;
      const delegateSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
      const claimRunWithForgedGrant = async () => ({ ...await claimRun(), restrictedRunGrant: {
        ...hostedGrant, originProof: { ...hostedGrant.originProof, delegateSignature },
      } });
      await expect(runInstalledRestrictedWorkflowFirstStart({ ...start, claimRun: claimRunWithForgedGrant }))
        .resolves.toMatchObject({ state: 'failed', reason: 'automation_rearm_required' });
      expect(loadInstallationXWingSeed).not.toHaveBeenCalled();
      expect(failRun).toHaveBeenCalledExactlyOnceWith(refusal('automation_rearm_required'));
      claimRun.mockClear();
      failRun.mockClear();
    }
    if (!hostedGrant) {
      await expect(runInstalledRestrictedWorkflowFirstStart({ ...start, hostedDelegation: undefined,
        readGrant: async () => ({ ...grant, runId: 'sibling-run' }),
      })).resolves.toMatchObject({ state: 'failed', reason: 'content_unavailable' });
    }
    expect(claimRun).not.toHaveBeenCalled();
    expect(loadInstallationXWingSeed).not.toHaveBeenCalled();
    const result = vi.fn();
    const error = vi.fn();
    const worker = createInstalledRestrictedWorkflowFirstStartWorker({ ...start, canStart: () => true,
      reportResult: result, reportError: error });
    const queued = { id: 'dispatch', seq: 1, createdAt: 1,
      body: { t: 'automation-run-updated' as const, runId, automationId: scope.automationId,
        state: 'queued' as const, scheduledAt: 1, startedAt: null, finishedAt: null, updatedAt: 1,
        machineId: null, attempt: 0, targetMachineId: machineId } };
    worker.handleServerUpdate({ ...queued, body: { ...queued.body, runId: 'sibling-run' } });
    worker.handleServerUpdate({ ...queued, body: { ...queued.body, targetMachineId: 'sibling-machine' } });
    expect(claimRun).not.toHaveBeenCalled();
    // The first report is lost with the connection. The computer asks again when it is back.
    if (step === 'savedElsewhere') {
      failRun.mockRejectedValueOnce(new Error('connection lost'));
      await worker.catchUp();
      await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
      expect(result).not.toHaveBeenCalled();
      await worker.liveWorkProducer.read();
      for (const seen of [claimRun, failRun, error]) seen.mockClear();
    }
    await worker.catchUp();
    if (!hostedGrant) {
      worker.handleServerUpdate(queued);
      worker.handleServerUpdate(queued);
    }
    await vi.waitFor(() => expect(result).toHaveBeenCalledExactlyOnceWith(refused ? {
      state: 'failed', ...refused, admission: 'refused',
    } : { state: 'waiting_for_review', parkRevision: expect.any(Number) }), { timeout: 15_000 });
    await worker.stop();
    expect(error).not.toHaveBeenCalled();
    expect(claimRun).toHaveBeenCalledExactlyOnceWith({ machineId, scope: 'workflow',
      leaseDurationMs: 30_000, ...(hostedGrant ? {} : { restrictedRunGrant: grant }) });
    if (hostedGrant) expect(readGrant).not.toHaveBeenCalled();
    else expect(readGrant).toHaveBeenCalledExactlyOnceWith({ serverId: 'server-1', homeId: scope.homeId,
      accountId, machineId, installationId: scope.installationId, runId, automationRunId: runId });
    if (refused) {
      expect(storage.operations()).toEqual([]);
      expect(failRun).toHaveBeenCalledExactlyOnceWith({ ...refusal(refused.reason), ...('state' in refused ? { terminalState: refused.state } : {}) });
    } else {
      expect(failRun).not.toHaveBeenCalled();
      expect(storage.run()).toMatchObject({ state: 'waiting_for_review' });
      expect(storage.rows().map(({ index }) => index.lifecycle)).toContain('waiting_for_review');
    }
    if (refused) expect(resolveAccountEncryption).not.toHaveBeenCalled();
    return undefined;
  }

  it.each(restrictedRoutingCases)('admits only content-free Restricted routing with its scoped key ($mode, $step)',
    async input => { await restrictedRouting(input); });

  it('keeps a saved SEP-3415 delivery signing secret out of the Restricted first start and Code trigger', async () => {
    await expect(restrictedRouting({ mode: 'hosted', step: 'sep3415Webhook' })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: {
        event: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1 }, values: [{ path: ['issue'], value: 'ENG-41' }], leaked: false,
      },
    });
  });

  it('opens the spending limit for a referenced Workflow in the encrypted private grant and settles the exact claim', async () => {
    await restrictedRouting({ mode: 'hosted', step: 'scheduledCheckFirst', spendingLimit: true });
  });

  it('reserves one managed scheduled Check first reading across two rented installations and refuses another or missing trigger key', async () => {
    const recoverySecret = getRandomBytes(32);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const runScope = { homeId: `srv_${'r'.repeat(32)}`, accountId, automationId: 'automation-1' };
    const seed = deriveArmedWorkflowRunKeySeedV1(contentRoot, runScope);
    const runKeySeed = encodeBase64(seed);
    seed.fill(0);
    contentRoot.fill(0);
    const triggerId = AutomationTriggerIdSchema.parse('restricted-automation-attention');
    const anotherTriggerId = AutomationTriggerIdSchema.parse('another-trigger');
    const reservationFor = (id: typeof triggerId) => {
      const key = deriveKeptWorkflowObservationKeyV1(runKeySeed, { ...runScope, triggerId: id });
      try { return { triggerId: id, key: encodeBase64(key) }; }
      finally { key.fill(0); }
    };
    const reservation = reservationFor(triggerId);
    const anotherReservation = reservationFor(anotherTriggerId);
    const seen: string[] = [];
    const run = (tick: number, key?: typeof reservation) => restrictedRouting({ mode: 'hosted', step: 'scheduledCheckFirst' }, {
      tick, seen, recoverySecret, key,
    });
    try {
      await expect(run(0, reservation)).resolves.toMatchObject({ state: 'succeeded' });
      await expect(run(1, reservation)).resolves.toMatchObject({ state: 'skipped', reason: 'unchanged' });
      await expect(run(2, anotherReservation)).resolves.toMatchObject({ state: 'failed', reason: 'content_unavailable' });
      await expect(run(3)).resolves.toMatchObject({ state: 'failed', reason: 'content_unavailable' });
      expect(seen).toEqual([expect.any(String), seen[0]]);
    } finally { recoverySecret.fill(0); }
  });

  it('takes the Run back after a restart, as soon as the stopped process no longer holds it', async () => {
    const { createInstalledRestrictedWorkflowFirstStartWorker } = await import('./runInstalledRestrictedWorkflowFirstStart');
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const scope = { homeId: 'home', accountId, machineId, installationId: 'installation' };
    const claimRun = vi.fn(async () => ({ run: null, automation: null, accountCurrentness: null }) as never);
    const worker = createInstalledRestrictedWorkflowFirstStartWorker({ ...scope, serverId: 'server-1',
      managedEnrollment: { managedId: 'allocation', requestId: runId }, leaseDurationMs: 30_000,
      readGrant: async () => ({ ...scope, runId, automationRunId: runId, managedId: 'allocation' }) as never,
      loadInstallationXWingSeed: async () => { throw new Error('no claim, no key'); }, claimRun,
      heartbeatRun: async () => { throw new Error('no claim, no lease'); }, failRun: async () => { throw new Error('no claim, no refusal'); }, coordinate: async () => { throw new Error('no claim, no work'); },
      canStart: () => true, reportResult: vi.fn(), reportError: vi.fn() });
    await worker.catchUp();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(claimRun).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(claimRun).toHaveBeenCalledTimes(2);
    // One look after the lease is enough; from then on Home announces the Run.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(claimRun).toHaveBeenCalledTimes(2);
    await worker.stop();
  });

  it.each(['before', 'after'] as const)('seals safe %s Action scalar values in the accepted snapshot', async phase => {
    const evidence = { actionId: 'scm.commit.create', requestId: 'original-action-request', phase,
      ...(phase === 'after' ? { status: 'failed' as const, errorCode: 'scm_commit_failed' } : {}) };
    const event = { kind: 'action' as const, phase };
    const source: WorkflowDefinitionV1 = { ...definition, blocks: [{ kind: 'step', id: 'work',
      document: { text: 'Check this Action', references: [], attachments: [] }, result: { kind: 'text' },
      input: [{ kind: 'trigger_event', event, path: ['requestId'] }] }] };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'action', triggerId: 'action-trigger',
      triggerRevision: 1, occurredAt: 42, evidence, occurrenceKey: deriveAutomationOccurrenceKeyV1({
        triggerId: 'action-trigger', evidence: { v: 1, kind: 'action', occurredAt: 42, subjects: [], ...evidence },
      }) });
    const harness = admissionHarness();
    await expect(harness.coordinate({ ...claim(source), automationCause: cause })).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject({ triggerEventValues: [
      { event, path: ['requestId'], value: evidence.requestId },
    ] });
  });

  it('keeps in the Run that the person set its trigger to Ask', async () => {
    const evidence = { actionId: 'scm.commit.create', requestId: 'original-action-request', phase: 'before' as const };
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'action', triggerId: 'action-trigger',
      triggerRevision: 1, occurredAt: 42, evidence, occurrenceKey: deriveAutomationOccurrenceKeyV1({
        triggerId: 'action-trigger', evidence: { v: 1, kind: 'action', occurredAt: 42, subjects: [], ...evidence },
      }) });
    const asks = async (actionAsks: readonly string[], automationCause = cause) => {
      const harness = admissionHarness();
      const plain = claim(definition);
      const stored = JSON.parse(plain.definitionEnvelope!);
      await expect(harness.coordinate({ ...plain, automationCause,
        definitionEnvelope: JSON.stringify({ ...stored, v: { ...stored.v, actionAsks } }) })).rejects.toBe(captured);
      return (harness.snapshots[0] as WorkflowAcceptedSnapshotV1).origin?.triggerAsks;
    };
    expect(await asks(['action-trigger'])).toBe(true);
    // Another trigger's Ask doesn't count. Run now names no trigger, so any of them keeps the question.
    expect(await asks(['another-trigger'])).toBeUndefined();
    expect(await asks(['action-trigger'], { kind: 'manual', invokedAt: 1 })).toBe(true);
    expect(await asks([], { kind: 'manual', invokedAt: 1 })).toBeUndefined();
  });

  it('keeps in the Run that its owner pressed Run now, and only then lets their own step go without a question', async () => {
    const stepOf = async (claimed: Partial<WorkflowClaimForCoordination>, inlineSavedBy: object, actionAsks?: readonly string[]) => {
      const harness = admissionHarness();
      const plain = claim(definition);
      const stored = JSON.parse(plain.definitionEnvelope!);
      await expect(harness.coordinate({ ...plain, ...claimed,
        definitionEnvelope: JSON.stringify({ ...stored, v: { ...stored.v, inlineSavedBy, ...(actionAsks ? { actionAsks } : {}) } }) })).rejects.toBe(captured);
      const accepted = harness.snapshots[0] as WorkflowAcceptedSnapshotV1;
      return isOwnWorkflowStepV1(buildWorkflowActionContext({ ...accepted, runId, sourceKey: '$root', workspace: project,
        automationId: 'automation-1', automationCause: { kind: 'manual', invokedAt: 1 } }).actionCaller);
    };
    const owner = { kind: 'person', accountId };
    expect(await stepOf({ invokedByOwner: true }, owner)).toBe(true);
    expect(await stepOf({}, owner)).toBe(false);
    expect(await stepOf({ invokedByOwner: true }, { kind: 'person', accountId: 'somebody-else' })).toBe(false);
    // One of its triggers is set to Ask: its steps ask when it is due, and just the same when the owner presses Run now.
    expect(await stepOf({ invokedByOwner: true }, owner, ['action-trigger'])).toBe(false);
  });

  it.each([
    ['full', true], ['full', false], ['occurrence', true], ['occurrence', false],
  ] as const)('seals %s payload leaves only for the matching admitted plugin Event (%s)', async (shape, matching) => {
    const occurrence = normalizeGithubWebhookDelivery({ rawBody: new TextEncoder().encode(JSON.stringify({
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), repository: { id: 77, full_name: 'acme/widgets' },
    })), eventType: 'push', providerDeliveryId: 'event-value-1', receivedAtMs: 1 }).automationEvent!;
    const base = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: occurrence.eventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: occurrence.occurrenceId, occurredAt: occurrence.occurredAtMs,
      payload: PluginJsonValueV2Schema.parse(occurrence.payload) };
    const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...base,
      sourceInstanceId: occurrence.sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: 1,
      filter: { version: null, result: 'matched' } });
    const triggerId = AutomationTriggerIdSchema.parse('event-values');
    const source: WorkflowDefinitionV1 = { ...definition, blocks: [{ kind: 'step', id: 'work',
      document: { text: 'Review this repository', references: [], attachments: [] }, result: { kind: 'text' },
      input: [{ kind: 'trigger_event', event: occurrence.eventRef, path: ['repository', 'nameWithOwner'] }] }] };
    const harness = admissionHarness();
    await expect(harness.coordinate({ ...claim(source), automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: shape === 'full' ? evidence : base }),
      automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: base }), occurredAt: 1,
        evidence: { eventRef: matching ? occurrence.eventRef : { ...occurrence.eventRef, localId: 'another-event' },
          sourceSelectorId: base.sourceSelectorId } },
    })).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject(matching ? { triggerEventValues: [
      { event: occurrence.eventRef, path: ['repository', 'nameWithOwner'], value: 'acme/widgets' },
    ] } : {});
    if (!matching) expect(harness.snapshots[0]).toMatchObject({ triggerEventValues: [] });
  });

  it.each([true, false])('freezes the exact Triage subject only for matching admitted Event evidence (%s)', async (matching) => {
    const eventRef = { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: 'pull-request' };
    const entryRef = { source: { pluginId: eventRef.pluginId, localId: 'github-forge' },
      kindId: 'pull-request', collisionScope: 'github:42', entryId: '17' };
    const occurrence = {
      v: 1 as const, kind: 'pluginEvent' as const, eventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: 'pull-request-17-opened', occurredAt: 1, payload: { reviewTarget: { entryRef } },
    };
    const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
      ...occurrence, sourceInstanceId: 'github:repository:42',
      sourceContractVersion: 1, observationReceivedAt: 1, filter: { version: null, result: 'matched' },
    });
    const triggerId = AutomationTriggerIdSchema.parse('review-trigger');
    const harness = admissionHarness();
    await expect(harness.coordinate({ ...claim(definition), automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }), occurredAt: 1,
        evidence: { eventRef: matching ? eventRef : { ...eventRef, localId: 'another-event' },
          sourceSelectorId: evidence.sourceSelectorId } },
    })).rejects.toBe(captured);
    expect(harness.snapshots[0]).toBeDefined();
    if (matching) expect(harness.snapshots[0]).toHaveProperty('subject', entryRef);
    else expect(harness.snapshots[0]).not.toHaveProperty('subject');
  });

  it.each([
    ['publisher finding', 'workspace_unavailable'],
    ['publisher wildcard finding', 'workspace_unavailable'],
    ['other trigger', 'database_finding_unreadable'],
    ['changed revision', 'database_finding_unreadable'],
    ['unreadable envelope', 'database_finding_unreadable'],
    ['forged finding', 'database_finding_filtered'],
    ['other database', 'database_finding_unreadable'],
    ['missing report MAC', 'database_finding_unreadable'],
    ['wrong report MAC', 'database_finding_unreadable'],
  ] as const)('checks recipient-sealed database evidence at the saved trigger handoff: %s', async (scenario, reason) => {
    const contentRoot = new Uint8Array(32).fill(41);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'contentRoot', contentRoot } });
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 });
    const encryptedWitness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'starter-root' };
    // This downstream refusal proves the publisher's evidence opened and passed trigger admission.
    const prepareWorkspace = vi.fn<typeof prepareWorkflowAcceptedWorkspaceTarget>(
      async () => ({ ok: false, code: 'workspace_unavailable' }));
    const harness = admissionHarness(prepareWorkspace, undefined, undefined, undefined, undefined, undefined,
      async () => ({ kind: 'available', witness: encryptedWitness, material, writePolicy }));
    const triggerId = AutomationTriggerIdSchema.parse('database-trigger');
    const eventRef = DATABASE_FINDING_EVENT_REF;
    const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631');
    const subject = { kind: 'database' as const, serverId: 'server-1',
      target: { kind: 'binding' as const, bindingId: 'a'.repeat(43) } };
    const sourceScope = { serverId: 'server-1', machineId: 'borrowed-machine' };
    const normalizedShape = 'SELECT id FROM widgets';
    const payload = DatabaseFindingEventPayloadV1Schema.parse({
      subject: scenario === 'other database' ? { ...subject, target: { ...subject.target, bindingId: 'b'.repeat(43) } } : subject,
      observation: { v: 1, sourceRef: CAPTURED_DATABASE_FINDING_EVENT_REF_V1, sourceScope, evidenceIdentity: 'finding-1',
        kind: scenario === 'forged finding' ? 'duplicate_work' : 'suspected_n_plus_one', observedWindow: { fromMs: 1, toMs: 2 }, coverage: { status: 'complete' }, summary: { records: 3 } },
      detail: { normalizedShape },
    });
    const occurrenceId = databaseFindingEventOccurrenceId(payload.observation);
    const occurrence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef, sourceSelectorId, occurrenceId, occurredAt: 2,
      payload: PluginJsonValueV2Schema.parse(payload) };
    const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...occurrence,
      sourceInstanceId: databaseFindingEventSourceInstanceId({ v: 1, ...(scenario === 'publisher wildcard finding' ? {} : { subject }), sourceScope }),
      sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION, observationReceivedAt: 2,
      filter: { version: 1, result: 'matched' },
    });
    const sealedForTrigger = scenario === 'other trigger' ? 'different-trigger' : triggerId;
    const sealedForRevision = scenario === 'changed revision' ? 1 : 2;
    const context = new TextEncoder().encode(JSON.stringify([accountId, sealedForTrigger, sealedForRevision, occurrenceId]));
    const seed = deriveAccountXWingSeedV1(contentRoot);
    const recipient = await createXWingDraft11Recipient(seed);
    seed.fill(0);
    const reportKey = deriveServiceDatabaseFindingReportKeyV1(contentRoot, { triggerId, triggerRevision: 2, sourceInstanceId: evidence.sourceInstanceId });
    const reportMac = computeServiceDatabaseFindingReportMacV1(
      scenario === 'wrong report MAC' ? new Uint8Array(32) : reportKey, evidence);
    const reported = scenario === 'missing report MAC' ? evidence : { ...evidence, reportMac };
    let ciphertext = scenario === 'unreadable envelope' ? 'invalid' : encodeBase64(sealXWingBoxV1({
      plaintext: new TextEncoder().encode(JSON.stringify(reported)), recipientPublicKey: recipient.publicKey,
      purpose: 'database-finding-event', context, kem: await loadXWingDraft11(), randomBytes: getRandomBytes,
    }));
    recipient.secretKey.fill(0);
    const binding = { v: 1 as const, automationId: 'automation-1', triggerId, triggerRevision: 2,
      triggerKind: 'pluginEvent' as const, eventRef, sourceSelectorId };
    const filter = { v: 1 as const, all: [{ op: 'eq' as const, field: '/observation/kind', value: 'suspected_n_plus_one' }] };
    if (scenario === 'publisher finding' || scenario === 'publisher wildcard finding') {
      const service = new AbortController();
      const seal = bindServiceDatabaseFindingEvidence({ accountId, signal: service.signal, sourceScope,
        sourceInstanceId: databaseFindingEventSourceInstanceId({ v: 1, subject, sourceScope }),
        start: { publicKey: encodeBase64(recipient.publicKey),
          triggers: [{ binding, sourceInstanceId: evidence.sourceInstanceId, reportKey: encodeBase64(reportKey, 'base64url'),
            filter, maximumObservationAgeMs: 60_000 }] } });
      if (!seal) throw new Error('Expected the live Service to accept the matching Database');
      const finding = { observation: payload.observation, subject: payload.subject, observationReceivedAt: 2, observedDelta: 1 as const };
      const report = await seal(finding, normalizedShape);
      expect(JSON.stringify(report)).not.toContain(normalizedShape);
      ciphertext = report?.triggers[0]?.box ?? '';
      expect(ciphertext).not.toBe('');
      service.abort();
      await expect(seal(finding, normalizedShape)).resolves.toBeUndefined();
    }
    const source = claim(definition);
    const template = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload', writePolicy,
      material: material.material, randomBytes: getRandomBytes, payload: JSON.parse(source.definitionEnvelope!).v }) };
    const trigger = sealAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'e2ee', material: material.material,
      writePolicy, randomBytes: getRandomBytes, binding,
      definition: { v: 1, sourceInstanceId: evidence.sourceInstanceId, sourceConfig: { v: 1, ...(scenario === 'publisher wildcard finding' ? {} : { subject }), sourceScope },
        displayLabel: 'Database', filter, maximumObservationAgeMs: 60_000 } });
    const result = await harness.coordinate({ ...source, accountCurrentness: encryptedWitness,
      definitionEnvelope: JSON.stringify(template), triggerDefinitionEnvelope: JSON.stringify(trigger),
      automationEvidenceEnvelope: JSON.stringify(serializeServiceDatabaseFindingEvidenceV1(occurrenceId, ciphertext)),
      automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 2,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }), occurredAt: 2,
        evidence: { eventRef, sourceSelectorId } } });
    expect(result).toMatchObject({ state: 'failed', reason, admission: 'refused' });
    if (reason === 'workspace_unavailable') expect(prepareWorkspace).toHaveBeenCalledOnce();
    else expect(prepareWorkspace).not.toHaveBeenCalled();
    expect(harness.effects).toEqual([]);
  });

  it('carries the admitted exception fingerprint into a saved Workflow snapshot', async () => {
    const event = { pluginId: 'happier.telemetry', localId: 'issue-transition' };
    const evidence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: 'exception-transition-1', occurredAt: 42,
      payload: { phase: 'open', issueFingerprint: 'selected-worktree-fingerprint' } };
    const triggerId = AutomationTriggerIdSchema.parse('exception-trigger');
    const source: WorkflowDefinitionV1 = { ...definition, blocks: [{ kind: 'step', id: 'work',
      document: { text: 'Inspect the exception', references: [], attachments: [] }, result: { kind: 'text' },
      input: [{ kind: 'trigger_event', event, path: ['issueFingerprint'] }] }] };
    const harness = admissionHarness();
    await expect(harness.coordinate({ ...claim(source), automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }), occurredAt: 42,
        evidence: { eventRef: event, sourceSelectorId: evidence.sourceSelectorId } },
    })).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject({ triggerEventValues: [
      { event, path: ['issueFingerprint'], value: 'selected-worktree-fingerprint' },
    ] });
  });

  it.each(['base', 'full', 'fork', 'fork answered'] as const)('resolves the saved preview source from %s retained PR evidence', async (shape) => {
    const template = createDeploymentEnvironmentDetailV1();
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/widgets' };
    template.content.definition = { kind: 'repository', ref: 'main' };
    template.content.previewTemplate = { v: 1, enabled: true, forkPreviews: 'approveEachCommit', repository,
      runtimeTargetLinkId: template.environment.runtimeTargetLinkId!, domain: null, bindingBlueprints: [], data: [] };
    const event = ScmHostingPullRequestLifecycleV1Schema.parse({ id: '77', number: 17, action: 'opened',
      headSha: 'a'.repeat(40), headRef: 'feature', baseRef: 'main', baseRepository: repository,
      headRepository: shape.startsWith('fork') ? { ...repository, repository: 'contributor/widgets' } : repository, authorAssociation: 'internal',
      author: { id: '19', login: 'alice', kind: 'human' } });
    const triggerId = AutomationTriggerIdSchema.parse('preview-trigger');
    const base = { v: 1 as const, kind: 'pluginEvent' as const,
      eventRef: { pluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, localId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 },
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: 'pull-request-77-opened', occurredAt: 1, payload: PluginJsonValueV2Schema.parse({ pullRequest: event }) };
    const evidence = shape === 'base' ? base : AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...base,
      sourceInstanceId: 'github:repository:41', sourceContractVersion: 1, observationReceivedAt: 1,
      filter: { version: null, result: 'matched' } });
    let admittedSource: WorkflowDefinitionV1 | undefined;
    const enrollmentsRead: unknown[] = [];
    const harness = admissionHarness(async input => {
      admittedSource = input.definition;
      return { ok: false, code: 'workspace_unavailable' };
    }, ({ templateRef, event: lifecycle, sourceEnrollment, runId }) => resolvePreviewWorkflowForHost({
      templateRef, event: lifecycle, sourceEnrollment, occurrenceKey: runId,
      readCurrentPullRequest: async ({ event, sourceEnrollment }) => { enrollmentsRead.push(sourceEnrollment); return event; },
      // Home persistence is replaced; source parsing, admission and composition stay real.
      readEnvironment: async () => ({ ...template,
        environment: requireLiveDeploymentEnvironmentForHost(template.environment),
        targetLinks: template.targetLinks.map(row => row.targetLink) }),
      readTargetLink: async () => { throw new Error('No data target selected'); },
      readTargetDeclaration: async () => { throw new Error('No data target selected'); },
    }));
    const pending: WorkflowClaimForCoordination = { ...claim(definition),
      automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: base }), occurredAt: base.occurredAt,
        evidence: { eventRef: base.eventRef, sourceSelectorId: base.sourceSelectorId } },
      automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      definitionEnvelope: JSON.stringify({ t: 'plain', v: { inlineDefinition: definition,
      workspace: { directory: '/repo' }, executionTarget: { kind: 'detached_run' },
      deploymentPreview: { serverId: template.environment.serverId, environmentId: template.environment.id } } }) };
    if (shape.startsWith('fork')) {
      expect(await harness.coordinate(pending)).toMatchObject({ state: 'waiting_for_review' });
      const held = harness.admission.rows()[0]!;
      const resume = () => harness.coordinate({ ...pending, expectedRevision: harness.admission.run().revision });
      if (shape === 'fork answered') {
        const reader = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
          resolveEncryption: async () => ({ kind: 'available', witness }), normalizeAbsolutePath: path => path,
          randomBytes: () => { throw new Error('Plain Account needs no keys'); },
          definitions: { get: async () => { throw new Error('Review needs no definition'); } }, storage: harness.admission });
        await reader.execute({ actionId: 'workflow.run.invocations.complete_review', input: { runId,
          invocation: { recordId: held.index.id }, expectedContentRevision: held.index.contentRevision, mode: 'use_result' },
          context: { surface: 'ui', authority: 'present_user' } });
        await resume();
        expect(admittedSource?.blocks[0]).toMatchObject({ kind: 'action', actionId: 'deployments.environments.create' });
        return;
      }
      await harness.admission.execute({ operation: 'invocations.complete_review', runId, invocationId: held.index.id,
        invocationAttempt: held.index.attempt, expectedContentRevision: held.index.contentRevision,
        contentEnvelope: held.contentEnvelope, mode: 'use_result' });
      expect(await resume()).toMatchObject({ state: 'failed', reason: 'content_unavailable' });
      expect(enrollmentsRead).toEqual([]);
      return;
    }
    await harness.coordinate(pending);
    expect(admittedSource?.blocks[0]).toMatchObject({ kind: 'action', actionId: 'deployments.environments.create', input: {
      preview: { kind: 'literal', value: { pullRequestId: event.id, headSha: event.headSha } },
    } });
    // Only an outside pull request carries this into its Create; the current one is read through it either way.
    expect(enrollmentsRead).toEqual([{ automationId: pending.automationId, triggerId, triggerRevision: 1, sourceSelectorId: base.sourceSelectorId }]);
    expect(harness.effects).toEqual(['invocations.get', 'invocations.record_admission']);
  });

  async function observeFinishedChecks(repository: typeof githubRepositoryFixture, checks: GithubChecksSourceV1) {
    const request = async () => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
      data: { repository: { pullRequest: {
        headRefOid: checks.headSha,
        commits: { nodes: [{ commit: { oid: checks.headSha, statusCheckRollup: { contexts: {
          nodes: [{ __typename: 'CheckRun', id: 'check-1', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS',
            isRequired: true, completedAt: '2026-08-10T12:00:00Z' }],
          pageInfo: { hasNextPage: false, endCursor: null },
        } } } }] },
      } } },
    })) });
    const surface = await readGithubPullRequestChecks({ route: repository, headSha: checks.headSha,
      observation: { pullRequestNumber: checks.pullRequestNumber, selection: checks.selection },
    }, { client: { request, requestWithoutFollowingRedirects: request }, now: () => 1, signal: new AbortController().signal });
    return projectGithubChecksSourceEvents(repository, surface).events.find(event =>
      event.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.checksCompleted);
  }

  const githubRepositoryFixture = { v: 1 as const, repositoryId: '77', owner: 'acme', name: 'widgets', nameWithOwner: 'acme/widgets' };

  it.each(['current', 'advanced', 'merged', 'merged fork', 'merged unavailable', 'unmerged', 'unsigned', 'unavailable',
    'fork', 'unknown repository', 'checks fork', 'checks unavailable', 'checks advanced',
    'changed suite', 'incomplete suite', 'exact suite', 'shrunk suite', 'all suite'] as const)(
    'uses the %s pull request before admitting the workflow', async state => {
    const capturedPull = capturedRepositoryPullRequestEvent.payload.pull_request;
    const merged = state === 'unmerged' || state.startsWith('merged');
    const forkRepository = { id: 79, full_name: 'contributor/widgets' };
    const mergeCommitSha = 'c'.repeat(40);
    const savedRepository = { id: 77, name: 'widgets', owner: { login: 'acme' }, full_name: 'acme/widgets' };
    const repository = state === 'current' ? { ...savedRepository, id: 78, name: 'other', full_name: 'acme/other' } : savedRepository;
    const rawPull = { ...capturedPull, state: 'open', html_url: `https://github.com/${repository.full_name}/pull/33`, title: 'Update widgets',
      created_at: capturedRepositoryPullRequestEvent.created_at, updated_at: capturedRepositoryPullRequestEvent.created_at,
      base: { ...capturedPull.base, repo: repository },
      head: { ...capturedPull.head, repo: state === 'merged fork' ? forkRepository : repository },
      user: { id: 99, login: 'fixture-actor', type: 'User' } };
    const checks: GithubChecksSourceV1 | undefined = state.startsWith('checks ')
      ? { pullRequestNumber: rawPull.number, headSha: rawPull.head.sha, selection: 'all' }
      : undefined;
    const checked = checks ? await observeFinishedChecks(githubRepositoryFixture, checks) : undefined;
    const events = checks ? [] : normalizeGithubWebhookDelivery({ eventType: 'pull_request', providerDeliveryId: 'delivery-1', receivedAtMs: 1,
      rawBody: new TextEncoder().encode(JSON.stringify({ repository, number: rawPull.number, action: merged ? 'closed' : 'opened',
        pull_request: merged ? { ...rawPull, state: 'closed', merged: true, merge_commit_sha: mergeCommitSha,
          merged_at: capturedRepositoryPullRequestEvent.created_at } : rawPull })),
    }).automationEvents;
    const event = checks ? checked && { ...checked, occurredAtMs: 1,
      sourceInstanceId: githubChecksSourceInstanceId(githubRepositoryFixture.repositoryId, checks) }
      : events.find(observation => observation.eventRef.localId === GITHUB_AUTOMATION_EVENT_LOCAL_IDS.pullRequestLifecycle);
    if (!event) throw new Error('Expected a normalized pull request event');
    const evidence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event.eventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: event.occurrenceId, occurredAt: event.occurredAtMs, payload: PluginJsonValueV2Schema.parse(event.payload) };
    const suiteSelection = state.endsWith(' suite');
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/files')) return Response.json([{ filename: 'src/widget.ts', status: 'modified' }]);
      if (state.endsWith('unavailable')) return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 });
      const fetchedRepository = String(url).includes('/acme/other/') ? repository : savedRepository;
      return Response.json({
        ...rawPull, changed_files: state === 'incomplete suite' ? 2 : 1, html_url: `https://github.com/${fetchedRepository.full_name}/pull/33`,
        base: { ...rawPull.base, repo: fetchedRepository },
        head: { ...rawPull.head, sha: state.endsWith('advanced') ? 'f'.repeat(40) : rawPull.head.sha,
          repo: state.endsWith('fork') ? forkRepository : state === 'unknown repository' ? null : fetchedRepository },
        ...(merged && state !== 'unmerged' ? { state: 'closed', merged: true, merge_commit_sha: mergeCommitSha } : {}),
      });
    });
    const adapter = createGithubRestAdapter({ fetcher, resolveToken: async () => ({ kind: 'available', token: 'fixture' }) });
    const admittedSha = state === 'merged fork' ? mergeCommitSha
      : state === 'checks fork' || state === 'checks unavailable' ? checks?.headSha : undefined;
    const workspace = vi.fn<typeof prepareWorkflowAcceptedWorkspaceTarget>(async () => admittedSha
      ? { ok: true, workspaceTarget: { project } } : { ok: false, code: 'workspace_unavailable' });
    const toProvider = (repository: { deployment: string; repository: string }) => ScmHostingProviderRefSchema.parse({
          id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub',
          baseUrl: repository.deployment, nameWithOwner: repository.repository,
    });
    const firstRef = '11111111-1111-4111-8111-111111111111';
    const secondRef = '22222222-2222-4222-8222-222222222222';
    const harness = admissionHarness(suiteSelection ? undefined : workspace, undefined, undefined, undefined,
      async ({ repository, number, signal }) => state === 'unsigned' ? undefined : await adapter.getPullRequest({
        provider: toProvider(repository),
        reference: { number }, ...(signal ? { signal } : {}),
      }), suiteSelection ? {
        readFiles: ({ repository, number, headSha, signal }) => adapter.readPullRequestChangedPaths({
          provider: toProvider(repository), number, headSha, signal,
        }),
        children: {
          [firstRef]: { ...definition, purpose: 'test', pathPatterns: ['src/**'] },
          [secondRef]: { ...definition, purpose: 'test', pathPatterns: ['docs/**'] },
        },
      } : undefined);
    const triggerId = AutomationTriggerIdSchema.parse('github-pr-trigger');
    const triggerDefinitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, automationId: 'automation-1', triggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
        eventRef: event.eventRef, sourceSelectorId: evidence.sourceSelectorId },
      definition: { v: 1, sourceInstanceId: event.sourceInstanceId, displayLabel: 'GitHub pull request',
        filter: null, maximumObservationAgeMs: 60_000, sourceConfig: { v: 1, credentialRef: null,
          repository: githubRepositoryFixture, ...(checks ? { checks } : {}) },
      },
    }));
    const pending = { ...claim(definition), triggerDefinitionEnvelope, automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      automationCause: AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerRevision: 0, triggerKind: 'pluginEvent',
        occurredAt: evidence.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
        evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } }) };
    if (suiteSelection) {
      const suiteDefinition: WorkflowDefinitionV1 = { ...definition, purpose: 'suite', blocks: [
        { kind: 'workflow', id: 'check-source', workflowRef: firstRef, input: {} },
        { kind: 'workflow', id: 'check-docs', workflowRef: secondRef, input: {} },
      ] };
      await expect(harness.coordinate({ ...pending, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: suiteDefinition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        testSelection: state === 'exact suite' ? { kind: 'exact', tests: [{ blockId: 'check-docs' }] }
          : state === 'shrunk suite' ? { kind: 'exact', tests: [{ blockId: 'deleted-since' }, { blockId: 'check-docs' }] }
          : state === 'all suite' ? { kind: 'all' } : { kind: 'changed_files' },
      } }) })).rejects.toBe(captured);
      if (state === 'all suite') {
        expect(harness.snapshots[0].testSelection).toBeUndefined();
        expect(fetcher.mock.calls.some(([url]) => new URL(String(url)).pathname.endsWith('/files'))).toBe(false);
        return;
      }
      expect(harness.snapshots[0]).toMatchObject({ testSelection: {
        tests: state === 'exact suite' || state === 'shrunk suite' ? [{ blockId: 'check-docs' }]
          : state === 'incomplete suite' ? [{ blockId: 'check-source' }, { blockId: 'check-docs' }] : [{ blockId: 'check-source' }],
        ...(state === 'incomplete suite' ? { changedFilesIncomplete: true } : {}),
        ...(state === 'shrunk suite' ? { missingTests: [{ blockId: 'deleted-since' }] } : {}),
      } });
      return;
    }
    const resume = () => harness.coordinate({ ...pending, expectedRevision: harness.admission.run().revision });
    if (admittedSha) {
      await expect(harness.coordinate(pending)).rejects.toBe(captured);
      expect(harness.snapshots[0]?.workspaceTarget.expectedHeadSha).toBe(admittedSha);
    } else if (state.endsWith('unavailable') || state === 'fork' || state === 'unknown repository') {
      await expect(harness.coordinate(pending)).resolves.toMatchObject({ state: 'waiting_for_review' });
      await expect(resume()).resolves.toMatchObject({ state: 'waiting_for_review' });
      expect(workspace).not.toHaveBeenCalled();
      expect(harness.admission.rows()).toHaveLength(1);
      const held = harness.admission.rows()[0]!;
      if (state === 'unavailable') {
        const reader = createWorkflowAccountRunActionOwner({ resolveAccountId: async () => accountId,
          resolveEncryption: async () => ({ kind: 'available', witness }), normalizeAbsolutePath: path => path,
          randomBytes: () => { throw new Error('Plain Account needs no keys'); },
          definitions: { get: async () => { throw new Error('Review needs no definition'); } }, storage: harness.admission });
        await reader.execute({ actionId: 'workflow.run.invocations.complete_review', input: { runId,
          invocation: { recordId: held.index.id }, expectedContentRevision: held.index.contentRevision, mode: 'use_result' },
          context: { surface: 'ui', authority: 'present_user' } });
        await expect(resume()).resolves.toMatchObject({ state: 'failed', reason: 'workspace_unavailable' });
      } else if (state === 'fork') {
        await harness.admission.execute({ operation: 'invocations.complete_review', runId, invocationId: held.index.id,
          invocationAttempt: held.index.attempt, expectedContentRevision: held.index.contentRevision,
          contentEnvelope: held.contentEnvelope, mode: 'use_result' });
        await expect(resume()).resolves.toMatchObject({ state: 'failed', reason: 'content_unavailable' });
        expect(workspace).not.toHaveBeenCalled();
      }
    } else if (state === 'current' || state === 'merged' || state === 'unsigned') {
      await expect(harness.coordinate(pending)).resolves.toMatchObject({ state: 'failed', reason: 'workspace_unavailable' });
      await expect(resume()).resolves.toMatchObject({ state: 'failed', reason: 'workspace_unavailable' });
      expect(harness.admission.rows()).toHaveLength(1);
    } else {
      await expect(harness.coordinate(pending)).resolves.toMatchObject({ state: 'failed', reason: 'pull_request_head_unavailable' });
      expect(workspace).not.toHaveBeenCalled();
      expect(harness.admission.rows()).toHaveLength(0);
    }
    if (state === 'unsigned') {
      expect(fetcher).not.toHaveBeenCalled();
    } else {
      expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://api.github.com/repos/acme/widgets/pulls/33', expect.anything());
    }
  });

  it('settles normalized wrong-branch and deleted pushes before Environment, Source, SCM or snapshot effects', async () => {
    const harness = admissionHarness();
    const triggerId = AutomationTriggerIdSchema.parse('deployment-trigger');
    for (const pushed of [{ ref: 'refs/heads/feature', after: 'b'.repeat(40) },
      { ref: 'refs/heads/release', after: '0'.repeat(40) }]) {
      const event = normalizeGithubWebhookDelivery({ rawBody: new TextEncoder().encode(JSON.stringify({ ...pushed,
        before: 'a'.repeat(40), repository: { id: 77, full_name: 'acme/widgets' } })), eventType: 'push',
        providerDeliveryId: 'push-1', receivedAtMs: 1 }).automationEvent!;
      const base = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event.eventRef,
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'), occurrenceId: event.occurrenceId,
        occurredAt: event.occurredAtMs, payload: PluginJsonValueV2Schema.parse(event.payload) };
      const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...base,
        sourceInstanceId: event.sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: 1,
        filter: { version: null, result: 'matched' } });
      const original = claim(definition);
      await expect(harness.coordinate({ ...original, definitionEnvelope: JSON.stringify({ t: 'plain', v: {
        inlineDefinition: definition, workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        deploymentTriggers: [{ triggerId, branch: 'release' }],
      } }), automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
        automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
          occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: base }), occurredAt: 1,
          evidence: { eventRef: event.eventRef, sourceSelectorId: base.sourceSelectorId } },
      })).resolves.toEqual({ state: 'skipped', reason: 'filtered', admission: 'refused' });
    }
    expect(harness.effects).toEqual([]);
    expect(harness.snapshots).toEqual([]);
  });
  it('admits a manually invoked habit into its scoped destination Session', async () => {
    const harness = admissionHarness();
    await expect(harness.coordinate(claim({ ...definition, defaults: { ...definition.defaults,
      conversation: { kind: 'existing_session', sessionId: 'origin-session', machineId } } }))).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject({ origin: { originSessionId: 'origin-session' },
      materializedLeaves: [{ selection: { conversation: { kind: 'existing_session', sessionId: 'origin-session' } } }] });
  });

  it('refuses a lifecycle self-target inherited through a nested definition before snapshot effects', async () => {
    const harness = admissionHarness();
    const source: WorkflowDefinitionV1 = { ...definition, defaults: { ...definition.defaults,
      conversation: { kind: 'existing_session', sessionId: 'origin-session', machineId } },
      blocks: [{ kind: 'if', id: 'nested', when: { kind: 'compare', operator: 'eq',
        left: { kind: 'literal', value: true }, right: { kind: 'literal', value: true } }, then: definition.blocks, otherwise: [] }] };
    const occurrence = claim(source);
    const triggerId = AutomationTriggerIdSchema.parse('lifecycle-trigger');
    const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence: {
      v: 1, kind: 'sessionLifecycle', event: 'parentTurnCompleted',
      sourceSessionId: 'origin-session', sourceTurnId: 'turn-1', occurredAt: 1,
    } });
    await expect(harness.coordinate({ ...occurrence, automationCause: { kind: 'trigger', triggerKind: 'sessionLifecycle',
      triggerId, triggerRevision: 0, occurredAt: 1, occurrenceKey,
      evidence: { event: 'parentTurnCompleted', sourceSessionId: 'origin-session', sourceTurnId: 'turn-1',
        policy: { kind: 'currentTurn' } } } })).resolves.toMatchObject({ state: 'failed', reason: 'self_target', admission: 'refused' });
    expect(harness.effects).toEqual([]);
  });

  it('allows origin_session through the same scoped claim boundary', async () => {
    const harness = admissionHarness();
    await expect(harness.coordinate(claim({ ...definition, defaults: { ...definition.defaults,
      conversation: { kind: 'origin_session' } } }))).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject({ origin: { originSessionId: 'origin-session' } });
  });

  it('freezes an exact source Session context input for lifecycle review without treating it as an independent self-target', async () => {
    const harness = admissionHarness();
    const source: WorkflowDefinitionV1 = { ...definition,
      inputs: [{ name: 'reviewSession', valueType: 'json', required: true, defaultFrom: 'origin_session',
        inputType: { hostType: 'session' } }],
      defaults: { ...definition.defaults, conversation: { kind: 'input', name: 'reviewSession' } } };
    const triggerId = AutomationTriggerIdSchema.parse('review-trigger');
    const evidence = { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'parentTurnCompleted' as const,
      sourceSessionId: 'origin-session', sourceTurnId: 'turn-1', occurredAt: 1 };
    const automationCause = { kind: 'trigger' as const, triggerKind: 'sessionLifecycle' as const,
      triggerId, triggerRevision: 0, occurredAt: 1, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
      evidence: { event: evidence.event, sourceSessionId: evidence.sourceSessionId, sourceTurnId: evidence.sourceTurnId,
        policy: { kind: 'currentTurn' as const } } };
    await expect(harness.coordinate({ ...claim(source), automationCause })).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject({ inputs: { reviewSession: { serverId: 'server-1', sessionId: 'origin-session' } },
      materializedLeaves: [{ selection: { conversation: { kind: 'existing_session', sessionId: 'origin-session', machineId } } }] });
    const independent = admissionHarness();
    await expect(independent.coordinate({ ...claim({ ...source, inputs: [{ name: 'reviewSession', valueType: 'json', required: false,
      inputType: { hostType: 'session' }, default: { serverId: 'server-1', sessionId: 'origin-session' } }] }), automationCause }))
      .resolves.toMatchObject({ state: 'failed', reason: 'self_target', admission: 'refused' });
    expect(independent.effects).toEqual([]);
  });

  it('binds an Account habit to each admitted lifecycle source instead of its launcher Session', async () => {
    const source: WorkflowDefinitionV1 = { ...definition,
      inputs: [{ name: 'reviewSession', valueType: 'json', required: true, defaultFrom: 'origin_session',
        inputType: { hostType: 'session' } }],
      defaults: { ...definition.defaults, conversation: { kind: 'input', name: 'reviewSession' } } };
    const triggerId = AutomationTriggerIdSchema.parse('account-review-trigger');
    for (const [sourceSessionId, constant] of [['event-session-y', undefined], ['event-session-z', undefined],
      ['event-session-y', 'launcher-session']] as const) {
      const harness = admissionHarness(input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
        env: { NODE_ENV: 'test', HOME: '/home/reviewer' }, platform: 'linux', pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }),
      }));
      const evidence = { v: 1 as const, kind: 'sessionLifecycle' as const, event: 'parentTurnCompleted' as const,
        sourceSessionId, sourceTurnId: 'turn-1', occurredAt: 1 };
      const occurrence = claim(source);
      const definitionEnvelope = constant ? JSON.stringify({ t: 'plain', v: { inlineDefinition: source,
        workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        inputs: { reviewSession: { serverId: 'server-1', sessionId: constant } } } }) : occurrence.definitionEnvelope!;
      await expect(harness.coordinate({ ...occurrence, definitionEnvelope, scopeSessionId: null,
        automationCause: { kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId, triggerRevision: 0,
          occurredAt: 1, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }),
          evidence: { event: evidence.event, sourceSessionId, sourceTurnId: evidence.sourceTurnId,
            policy: { kind: 'currentTurn' } } } })).rejects.toBe(captured);
      expect(harness.snapshots[0]).toMatchObject({ origin: { originSessionId: sourceSessionId },
        inputs: { reviewSession: { serverId: 'server-1', sessionId: constant ?? sourceSessionId } },
        materializedLeaves: [{ selection: { conversation: { kind: 'existing_session', sessionId: constant ?? sourceSessionId, machineId } } }] });
    }
  });

  it.each(['parentTurnCompleted', 'turnCommitted'] as const)(
    'freezes the triggering turn comparison in the built-in Review for %s',
    async event => {
      const harness = admissionHarness();
      const triggerId = AutomationTriggerIdSchema.parse('review-habit-trigger');
      const workflowDefinitionId = 'builtin:review-and-converge';
      const sourceSessionId = 'event-session';
      const sourceTurnId = 'reviewed-turn';
      const evidence = { event, sourceSessionId, sourceTurnId };
      const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId,
        evidence: { v: 1, kind: 'sessionLifecycle', occurredAt: 1, ...evidence } });
      await expect(harness.coordinate({
        ...claim(definition), workflowDefinitionId, scopeSessionId: null,
        automationCause: { kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId, triggerRevision: 0,
          occurredAt: 1, occurrenceKey, evidence: { ...evidence, policy: { kind: 'everyMatch' } } },
        definitionEnvelope: JSON.stringify({ t: 'plain', v: {
          workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
          workflowTarget: { workflowDefinitionId, owner: null },
          inputs: { reviewers: [{ kind: 'engine', engineId: 'claude' }] },
        } }),
      })).rejects.toBe(captured);
      const [snapshot] = harness.snapshots;
      if (!snapshot) throw new Error('Expected the accepted Review snapshot');
      const reviews = snapshot.materializedLeaves.filter(leaf => leaf.actionId === REVIEW_START_ACTION_ID_V1);
      expect(reviews.map(leaf => leaf.blockId).sort()).toEqual(['review', 'review-habit', 'review-steps']);
      for (const review of reviews) expect(review.actionInput).toMatchObject({
        sessionId: sourceSessionId,
        source: { kind: 'turnCheckpoint', sessionId: sourceSessionId, turnId: sourceTurnId, evidenceMode: 'reconciled' },
      });
    },
  );

  it('admits a still-enabled GitHub trigger with the null approval saved while private', async () => {
    const harness = admissionHarness(input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
      env: { NODE_ENV: 'test', HOME: '/home/reviewer' }, platform: 'linux', pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }),
    }), undefined, undefined, async () => true);
    const triggerId = AutomationTriggerIdSchema.parse('private-source-trigger');
    const event = normalizeGithubWebhookDelivery({ rawBody: new TextEncoder().encode(JSON.stringify({
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), repository: { id: 77, full_name: 'acme/widgets', private: false },
    })), eventType: 'push', providerDeliveryId: 'repository-now-public', receivedAtMs: 1 }).automationEvent;
    if (!event?.sourceInstanceId) throw new Error('Expected the GitHub push source instance');
    const occurrence = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event.eventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: event.occurrenceId, occurredAt: event.occurredAtMs, payload: PluginJsonValueV2Schema.parse(event.payload) };
    const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...occurrence,
      sourceInstanceId: event.sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: 1,
      filter: { version: null, result: 'matched' } });
    const request = claim(definition);
    if (!request.automationId) throw new Error('Expected the claimed Automation ID');
    const triggerDefinitionEnvelope = JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, automationId: request.automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent',
        eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId },
      definition: { v: 1, sourceInstanceId: event.sourceInstanceId, displayLabel: 'GitHub push', filter: null,
        maximumObservationAgeMs: 60_000, sourceConfig: {}, defaultApprovalProfileId: null, strangersCanWrite: false },
    }));
    await expect(harness.coordinate({ ...request, scopeSessionId: null, triggerDefinitionEnvelope,
      automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
        occurredAt: occurrence.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }),
        evidence: { eventRef: occurrence.eventRef, sourceSelectorId: occurrence.sourceSelectorId } } })).rejects.toBe(captured);
    expect(harness.snapshots[0]?.origin?.actionPolicy).toMatchObject({
      approvalProfileId: null, approvalProfileSource: 'trigger',
    });
  });

  it('does not turn arbitrary webhook payload into an origin Session', async () => {
    const harness = admissionHarness(input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
        env: { NODE_ENV: 'test', HOME: '/home/reviewer' }, platform: 'linux', pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }),
      }));
    const triggerId = AutomationTriggerIdSchema.parse('payload-origin-trigger');
    const base = { v: 1 as const, kind: 'pluginEvent' as const,
      eventRef: { pluginId: 'happier.scm.github', localId: 'push' },
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: 'payload-origin', occurredAt: 1, payload: { sourceSessionId: 'untrusted-session' } };
    const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...base,
      sourceInstanceId: 'github-hooks', sourceContractVersion: 1, observationReceivedAt: 1,
      filter: { version: null, result: 'matched' } });
    await expect(harness.coordinate({ ...claim(definition), scopeSessionId: null,
      automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
        occurredAt: 1, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: base }),
        evidence: { eventRef: base.eventRef, sourceSelectorId: base.sourceSelectorId } } })).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject({ inputs: {} });
    expect(harness.snapshots[0]).toHaveProperty('origin');
    expect((harness.snapshots[0] as { origin: object }).origin).not.toHaveProperty('originSessionId');
  });

  it('seals the admitted guest HEAD and dirty fingerprint and creates the worktree only in the guest', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'workflow-project-source-'));
    const controller = join(scratch, 'controller');
    const guest = join(scratch, 'guest');
    async function git(cwd: string, args: string[]) {
      const result = await runScmCommand({ bin: 'git', cwd, args });
      if (!result.success) throw new Error(result.stderr);
      return result.stdout.trim();
    }
    try {
      for (const [root, content] of [[controller, 'controller'], [guest, 'guest']] as const) {
        await mkdir(root);
        await git(root, ['init', '--initial-branch=main']);
        await writeFile(join(root, 'tracked.txt'), content);
        await git(root, ['add', '--', 'tracked.txt']);
        await git(root, ['-c', 'user.name=Workflow Test', '-c', 'user.email=workflow@example.invalid',
          '-c', 'commit.gpgsign=false', 'commit', '-m', content]);
        await writeFile(join(root, 'tracked.txt'), `${content} edited`);
      }
      const guestHead = await git(guest, ['rev-parse', 'HEAD']);
      expect(await git(controller, ['rev-parse', 'HEAD'])).not.toBe(guestHead);
      const controllerFingerprint = await scm.readWorktreeChangeFingerprint(controller);
      const guestFingerprint = await scm.readWorktreeChangeFingerprint(guest);
      if (controllerFingerprint.kind !== 'available' || guestFingerprint.kind !== 'available') {
        throw new Error('Both Git fixtures must produce fingerprints');
      }
      expect(guestFingerprint.fingerprint).not.toBe(controllerFingerprint.fingerprint);

      const ref: ManagedWorkspaceRefV2 = {
        v: 2, kind: 'managed', id: 'workspace-ref', serverId: 'server-1',
        controller: { machineId, installationId: 'controller-installation' }, managedId: 'guest',
        rootPath: controller, createdAtMs: 1,
      };
      // Substitute the guest transport's path space. Git and file reads still
      // run against two real repositories, including both dirty file contents.
      const toGuest = (path: string) => join(guest, relative(controller, path));
      const toAdmitted = (path: string) => join(controller, relative(guest, path));
      const guestSource: WorkspaceSource = {
        ...localWorkspaceSource, kind: 'target', id: 'workflow-guest',
        commandPaths: { toCommandPath: toGuest, fromCommandPath: toAdmitted },
        spawn: request => localWorkspaceSource.spawn({
          ...request, cwd: request.cwd ? toGuest(request.cwd) : guest,
        }),
        stat: path => localWorkspaceSource.stat(toGuest(path)),
        lstat: path => localWorkspaceSource.lstat(toGuest(path)),
        realpath: async path => toAdmitted(await localWorkspaceSource.realpath(toGuest(path))),
        mkdir: (path, options) => localWorkspaceSource.mkdir(toGuest(path), options),
        readdir: path => localWorkspaceSource.readdir(toGuest(path)),
        rename: (from, to) => localWorkspaceSource.rename(toGuest(from), toGuest(to)),
        rm: (path, options) => localWorkspaceSource.rm(toGuest(path), options),
        readFile: path => localWorkspaceSource.readFile(toGuest(path)),
        open: (path, options) => localWorkspaceSource.open(toGuest(path), options),
      };
      const source: WorkflowDefinitionV1 = {
        version: 1,
        defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          conversation: { kind: 'fresh' },
          workspace: { kind: 'new_worktree', source: { kind: 'original' }, displayName: 'workflow-guest' },
        },
        inputs: [{ name: 'diffFingerprint', valueType: 'string', required: false }],
        blocks: [{ kind: 'step', id: 'work', inputMode: 'none',
          document: { text: '', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
      };
      const occurrence = { ...claim(source, previousCheckpoint(controllerFingerprint.fingerprint)),
        definitionEnvelope: JSON.stringify({ t: 'plain', v: { inlineDefinition: source,
          workspace: { directory: controller, workspaceRefId: ref.id,
            sessionPlacement: { kind: 'in_place', workspace: workspaceAddressFromRefV2(ref) } },
          executionTarget: { kind: 'session' },
        } }),
      };
      const registration = createGitScmBackendRuntimeRegistration();
      const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
        executableDefinition: registration.runtime!, registration,
        scmCommandRunner: createHostScmCommandRunner({ isCurrent: () => true }),
        hostingProviderRuntimeServices: createHostScmHostingProviderRuntimeServices({ contributes: {}, scmHostingProvidersById: new Map() }),
      })]);
      const harness = admissionHarness(input => prepareWorkflowAcceptedWorkspaceTarget({
        ...input, inspectLocation: location => inspectWorkspaceLocationWithScmWorkspace({ ...location, registry }),
      }), undefined, {
        resolveCurrentWorkspaceRefs: async () => [ref],
        restoreManagedWorkspaceSource: async () => guestSource,
      });
      await expect(harness.coordinate(occurrence)).rejects.toBe(captured);
      expect(harness.snapshots[0]).toMatchObject({
        workspaceTarget: { project: { directory: controller }, originalCommittedRevision: guestHead },
        inputs: { diffFingerprint: guestFingerprint.fingerprint },
      });
      const [acceptedEnvelope] = harness.acceptedEnvelopes;
      if (!acceptedEnvelope) throw new Error('Expected the Automation to admit the guest');
      const workspaceTransport = await pluginReloadController.acquireRuntimeRegistry({
        resolveRuntimeRegistry: () => resolveExecutablePluginRuntimeRegistry({ pluginIds: ['happier.scm.backend.git'] }),
      });
      const installed = execution();
      const token = 'header.' + Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url') + '.signature';
      const home = fastify();
      const homeUrl = 'http://guest-workflow.test';
      registerAccountHomeHttp(home, { accountId, serverId: installed.serverId });
      registerPlainArtifactRoutes(home, accountId);
      home.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => ({ status: 'listed', rows: [] }));
      home.get('/v2/sessions/origin-session', async () => ({
        session: createSessionRecordFixture({
          id: 'origin-session', encryptionMode: 'plain', workDepth: 0,
          metadata: JSON.stringify({ path: controller, host: 'fixture', machineId, flavor: 'claude' }),
        }),
      }));
      const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
      try {
        const storage = createWorkflowRunStorageTestkit({ runId, machineId, acceptedEnvelope, origin: { kind: 'direct' } });
        const sessionStartup = vi.fn<NonNullable<WorkflowProductionExecutionDeps['sessionStartup']>>(
          async () => ({ sessionId: 'guest-worktree-session' }));
        const execute = createProductionWorkflowRunCoordinator({ token, accountId, machineId, storage,
          resolveControllerContext: async () => ({ surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo' }),
          resolveAccountEncryption: async () => ({ kind: 'available', witness }),
          isAcceptedAuthorizationCurrent: async () => true,
          execution: {
            ...installed, credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, sessionStartup,
            action: {
              executor: createActionExecutor({}),
              buildContext: async context => buildWorkflowActionContext(context),
              observeRun: async () => { throw new Error('Unexpected Execution Run'); },
            },
          },
          onCommittedTransition: () => {},
          restoreManagedWorkspaceSource: async () => guestSource,
        });
        const outcome = await runWithServerHttpBaseUrl(homeUrl, () => execute({
          runId, attempt: 0, expectedRevision: 0, accountCurrentness: witness, acceptedEnvelope,
        }));
        expect(outcome).toMatchObject({ state: 'succeeded' });
        await expect(lstat(join(controller, '.dev'))).rejects.toMatchObject({ code: 'ENOENT' });
        const created = await readdir(join(guest, '.dev', 'worktree'));
        expect(created).toHaveLength(1);
        const worktree = join('.dev', 'worktree', created[0]!);
        expect(sessionStartup).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          request: expect.objectContaining({ directory: join(controller, worktree) }),
          actionAdmission: expect.objectContaining({ sessionPlacement: { kind: 'in_place', workspace: workspaceAddressFromRefV2(ref) } }),
        }));
        await expect(readFile(join(guest, worktree, 'tracked.txt'), 'utf8')).resolves.toBe('guest');
        expect(await git(join(guest, worktree), ['rev-parse', 'HEAD'])).toBe(guestHead);
      } finally {
        restoreHttp();
        await home.close();
        await workspaceTransport.release();
        await pluginReloadController.shutdown();
      }

      const stopped = admissionHarness(prepareWorkflowAcceptedWorkspaceTarget, undefined, {
        resolveCurrentWorkspaceRefs: async () => [ref],
        restoreManagedWorkspaceSource: async () => null,
      });
      await expect(stopped.coordinate(occurrence)).resolves.toMatchObject({
        state: 'failed', reason: 'workspace_unavailable', admission: 'refused',
      });
      expect(stopped.snapshots).toEqual([]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('skips an unchanged claimed tree without freezing a snapshot or starting work', async () => {
    const read = vi.spyOn(scm, 'readWorktreeChangeFingerprint').mockResolvedValue({ kind: 'available', fingerprint: 'F-b' });
    const harness = admissionHarness();
    await expect(harness.coordinate(claim({ ...definition, inputs: [{ name: 'diffFingerprint', valueType: 'string', required: false }] },
      previousCheckpoint('F-b')))).resolves.toEqual({ state: 'skipped', reason: 'diff_unchanged', admission: 'refused' });
    expect(harness.effects).toEqual([]);
    expect(read).toHaveBeenCalledExactlyOnceWith('/repo');
  });

  it('fingerprints the prepared canonical project path rather than its authored home alias', async () => {
    const read = vi.spyOn(scm, 'readWorktreeChangeFingerprint').mockImplementation(async (directory) => directory === '/home/reviewer/repo'
      ? { kind: 'available', fingerprint: 'F-b' } : { kind: 'unavailable' });
    const harness = admissionHarness((input) => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
      env: { NODE_ENV: 'test', HOME: '/home/reviewer' }, platform: 'linux', pathIsDirectory: async () => true,
      inspectLocation: async () => ({ inspection: { rootPath: '/home/reviewer/repo' } }),
    }));
    const occurrence = claim({ ...definition, inputs: [{ name: 'diffFingerprint', valueType: 'string', required: false }] }, previousCheckpoint('F-b'));
    const definitionEnvelope = JSON.stringify({ t: 'plain', v: { inlineDefinition: { ...definition,
      inputs: [{ name: 'diffFingerprint', valueType: 'string', required: false }] },
      workspace: { directory: '~/repo' }, executionTarget: { kind: 'session' } } });
    await expect(harness.coordinate({ ...occurrence, definitionEnvelope })).resolves.toMatchObject({ state: 'skipped', reason: 'diff_unchanged' });
    expect(read).toHaveBeenCalledExactlyOnceWith('/home/reviewer/repo');
    expect(harness.effects).toEqual([]);
  });

  it.each([
    { current: 'F-c', previous: 'F-b', expected: 'F-c' },
    { current: undefined, previous: 'F-b', expected: undefined },
    { current: 'F-b', previous: undefined, expected: 'F-b' },
  ])('runs with changed or unavailable evidence ($current / $previous)', async ({ current, previous, expected }) => {
    vi.spyOn(scm, 'readWorktreeChangeFingerprint').mockResolvedValue(current
      ? { kind: 'available', fingerprint: current } : { kind: 'unavailable' });
    const harness = admissionHarness();
    await expect(harness.coordinate(claim({ ...definition, inputs: [{ name: 'diffFingerprint', valueType: 'string', required: false }] },
      previousCheckpoint(previous)))).rejects.toBe(captured);
    expect(harness.snapshots[0]).toMatchObject({ inputs: expected ? { diffFingerprint: expected } : {} });
  });

  it('does not read SCM when the definition did not opt in', async () => {
    const read = vi.spyOn(scm, 'readWorktreeChangeFingerprint');
    await expect(admissionHarness().coordinate(claim(definition, previousCheckpoint('F-b')))).rejects.toBe(captured);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    { checkId: 'other-check', checkTriggerId: 'metric-trigger', limitReached: false },
    { checkId: 'saved-check', checkTriggerId: 'other-trigger', limitReached: false },
    { checkId: 'saved-check', checkTriggerId: 'metric-trigger', limitReached: true },
  ])('refuses a Home crossing for $checkId and $checkTriggerId with limit reached $limitReached',
    async ({ checkId, checkTriggerId, limitReached }) => {
      const triggerId = AutomationTriggerIdSchema.parse('investigate-home-view');
      const request = claim({ ...definition, homeViewCheck: {
        automationId: 'saved-check', triggerId: AutomationTriggerIdSchema.parse('metric-trigger'), granularity: 'day',
        viewRef: { artifactId: 'saved-view', revision: { headerVersion: 3, bodyVersion: 7 } },
      } });
      const eventRef = HOME_VIEW_CHECK_REACHED_EVENT_REF_V1;
      const occurredAt = Date.UTC(2026, 11, 24);
      vi.spyOn(Date, 'now').mockReturnValue(occurredAt);
      const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631');
      const occurrence = {
        v: 1 as const, kind: 'pluginEvent' as const, eventRef, sourceSelectorId, occurredAt, occurrenceId: 'first-crossing',
        payload: { automationId: checkId, triggerId: checkTriggerId, viewId: 'saved-view', viewRevision: 7, at: occurredAt, reached: true },
      };
      const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({
        ...occurrence, sourceInstanceId: 'saved-check', observationReceivedAt: occurredAt,
        sourceContractVersion: 1, filter: { version: null, result: 'matched' },
      });
      const { coordinate, snapshots, effects } = admissionHarness(
        () => { throw new Error('Workspace must remain unopened after refusal'); },
      );
      if (!request.definitionEnvelope) throw new Error('Expected a frozen workflow definition');
      const recipe = JSON.parse(request.definitionEnvelope);
      recipe.v.spendingLimits = { [triggerId]: monthlyLimit };
      await expect(coordinate({ ...request, scopeSessionId: null, definitionEnvelope: JSON.stringify(recipe),
        automationCause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1, occurredAt,
          occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: occurrence }), evidence: { eventRef, sourceSelectorId } },
        automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }),
      })).resolves.toMatchObject(limitReached
        ? { state: 'skipped', reason: 'work_spending_limit_reached', admission: 'refused', spendingLimitPausedUntil: Date.UTC(2027, 0, 1) }
        : { state: 'failed', reason: 'home_view_check_binding_mismatch', admission: 'refused' });
      expect(effects).toEqual(limitReached ? ['usage.spending'] : []);
      expect(snapshots).toEqual([]);
    },
  );

  it('admits a webhook Session creation default separately from retained delivery and explicit Event profiles', async () => {
    const triggerId = AutomationTriggerIdSchema.parse('profile-source-trigger');
    const event = normalizeGithubWebhookDelivery({ rawBody: new TextEncoder().encode(JSON.stringify({
      ref: 'refs/heads/main', before: 'a'.repeat(40), after: 'b'.repeat(40), repository: { id: 77, full_name: 'acme/widgets' },
    })), eventType: 'push', providerDeliveryId: 'profile-source-occ', receivedAtMs: 1 }).automationEvent;
    if (!event?.sourceInstanceId) throw new Error('Expected the GitHub push source instance');
    const base = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: event.eventRef,
      sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631'),
      occurrenceId: event.occurrenceId, occurredAt: event.occurredAtMs,
      payload: PluginJsonValueV2Schema.parse(event.payload) };
    const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...base,
      sourceInstanceId: event.sourceInstanceId, sourceContractVersion: 1, observationReceivedAt: 1,
      filter: { version: null, result: 'matched' } });
    const pluginCause = {
      kind: 'trigger' as const, triggerKind: 'pluginEvent' as const, triggerId, triggerRevision: 1,
      occurredAt: base.occurredAt, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: base }),
      evidence: { eventRef: base.eventRef, sourceSelectorId: base.sourceSelectorId },
    };
    const { sourceInstanceId } = event;
    const storedProfile = (defaultApprovalProfileId: string | null | undefined, triggerRevision = 1) => JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
      mode: 'plain',
      binding: {
        v: 1, automationId: 'automation-1', triggerId, triggerRevision, triggerKind: 'pluginEvent',
        eventRef: base.eventRef, sourceSelectorId: base.sourceSelectorId,
      },
      definition: { v: 1, sourceInstanceId, displayLabel: 'GitHub push', filter: null, maximumObservationAgeMs: 60_000,
        sourceConfig: {}, ...(defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId }) },
    }));

    const spawnInput = { executionTarget: { serverId: 'server-1', machineId }, directory: { kind: 'path', path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } };
    const configureCase = (triggerDefinitionEnvelope: string | null, profile: Readonly<{
      workflow?: string | null;
      step?: string | null;
      manual?: true;
      ownTool?: true;
    }> = {}) => {
      const harness = admissionHarness(input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
        env: { NODE_ENV: 'test', HOME: '/home/reviewer' }, platform: 'linux', pathIsDirectory: async () => true,
        inspectLocation: async () => ({ inspection: { rootPath: '/repo' } }),
      }), undefined, undefined, profile.ownTool ? async () => false : undefined);
      const request: WorkflowClaimForCoordination = {
        ...claim({ ...definition, defaults: { ...definition.defaults,
          ...(profile.workflow === undefined ? {} : { approvalProfileId: profile.workflow }) }, blocks: [
          { kind: 'step', id: 'retain', execution: { conversation: { kind: 'origin_session' } },
            document: { text: 'Read this event', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
          { kind: 'action', id: 'spawn', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: {
            executionTarget: { kind: 'literal', value: spawnInput.executionTarget },
            directory: { kind: 'literal', value: spawnInput.directory },
            agentTarget: { kind: 'literal', value: spawnInput.agentTarget },
          }, ...(profile.step === undefined ? {} : { execution: { approvalProfileId: profile.step } }) },
          ...definition.blocks,
        ] }),
        ...(profile.manual ? {} : { automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: evidence }), automationCause: pluginCause }),
        triggerDefinitionEnvelope,
      };
      return { harness, request };
    };
    const runCase = async (triggerDefinitionEnvelope: string | null, profile?: Parameters<typeof configureCase>[1]) => {
      const { harness, request } = configureCase(triggerDefinitionEnvelope, profile);
      await expect(harness.coordinate(request)).rejects.toBe(captured);
      return { snapshot: harness.snapshots[0] as WorkflowAcceptedSnapshotV1, envelope: harness.acceptedEnvelopes[0]! };
    };
    const approval = (snapshot: WorkflowAcceptedSnapshotV1, actionId: ActionId, input: unknown, settings: unknown = { v: 1, approvalWaivedSurfaces: {
      [SESSION_SPAWN_NEW_ACTION_ID_V1]: ['agent'], [SESSION_MESSAGE_SEND_ACTION_ID_V1]: ['agent'],
    } }) => {
      const step = actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        ? snapshot.materializedLeaves.find(leaf => leaf.blockId === 'spawn') : undefined;
      return resolveActionApprovalRouting({ actionId, input, spec: getActionSpec(actionId),
        settings: ActionsSettingsV1Schema.parse(settings),
        context: buildWorkflowActionContext({ runId, authorization: snapshot.authorization, origin: snapshot.origin,
          approvalProfileId: step?.selection.approvalProfileId, workflowApprovalProfileSource: step?.approvalProfileSource }),
      });
    };

    const home = fastify();
    const homeUrl = 'http://webhook-approval-profile.test';
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    const artifacts = registerPlainArtifactRoutes(home, accountId);
    const profileId = 'custom:github-triage';
    const profile = { kind: 'approval-profile.v1' as const, profile: { name: 'GitHub triage', actions: {} } };
    artifacts.seed(profileId, encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profile)),
      encodePlainArtifactStoredContent({ body: JSON.stringify(profile) }));
    const restoreHttp = installAxiosFastifyAdapter({ app: home, origin: homeUrl });
    try {
      await runWithServerHttpBaseUrl(homeUrl, async () => {
        const { snapshot: customSnapshot } = await runCase(storedProfile(profileId));
        expect(customSnapshot.origin?.actionPolicy).toMatchObject({
          approvalProfileId: profileId, approvalProfileSource: 'trigger',
        });

        // Ask me on top of a saved profile is that profile, not a deleted one.
        const { snapshot: askSnapshot } = await runCase(storedProfile(buildAskMeApprovalProfileIdV1(profileId)));
        expect(askSnapshot.origin?.actionPolicy).toMatchObject({
          approvalProfileId: 'builtin:ask_me+custom:github-triage', approvalProfileSource: 'trigger',
        });

        const { snapshot: stepAccount } = await runCase(storedProfile(profileId), {
          workflow: 'builtin:external_restricted', step: null,
        });
        expect(approval(stepAccount, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput).required).toBe(false);

        const { snapshot: missingSnapshot } = await runCase(storedProfile('custom:deleted'));
        expect(missingSnapshot.origin?.actionPolicy).toMatchObject({
          approvalProfileId: 'builtin:external_restricted', approvalProfileSource: 'outside_start',
        });
        const { snapshot: missingAskSnapshot } = await runCase(storedProfile(buildAskMeApprovalProfileIdV1('custom:deleted')));
        expect(missingAskSnapshot.origin?.actionPolicy).toEqual(missingSnapshot.origin?.actionPolicy);
      });
    } finally {
      restoreHttp();
      await home.close();
    }

    // "Run by itself" is written down as null.
    const { snapshot: optOutSnapshot } = await runCase(storedProfile(null));
    expect(optOutSnapshot.origin?.actionPolicy?.approvalProfileId).toBeNull();
    expect(approval(optOutSnapshot, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput).required).toBe(false);

    const { snapshot: manualSnapshot } = await runCase(null, { manual: true });
    expect(approval(manualSnapshot, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput).required).toBe(false);

    // Colleagues and own tools write this event's text, so its Runs act by themselves without a written choice.
    const { snapshot: ownToolSnapshot } = await runCase(null, { ownTool: true });
    expect(ownToolSnapshot.origin?.actionPolicy).toBeUndefined();
    expect(approval(ownToolSnapshot, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput).required).toBe(false);

    // Where strangers can write and nobody chose, the Run asks. The Session it writes into keeps its own profile.
    const { snapshot: defaultExternalSnapshot, envelope } = await runCase(null);
    expect(defaultExternalSnapshot.origin?.actionPolicy).toMatchObject({
      approvalProfileId: 'builtin:external_restricted', approvalProfileSource: 'outside_start' });
    // Nobody chose there, so a profile saved in the Workflow counts. "Ask me" that somebody chose holds against it.
    const spawnStep = (snapshot: WorkflowAcceptedSnapshotV1) => {
      const leaf = snapshot.materializedLeaves.find(({ blockId }) => blockId === 'spawn');
      return [leaf?.selection.approvalProfileId, leaf?.approvalProfileSource];
    };
    expect(spawnStep((await runCase(null, { workflow: 'custom:own' })).snapshot)).toEqual(['custom:own', 'workflow']);
    expect(spawnStep((await runCase(storedProfile('builtin:external_restricted'), { workflow: 'custom:own' })).snapshot))
      .toEqual(['builtin:external_restricted', 'trigger']);
    expect(defaultExternalSnapshot.materializedLeaves.find(leaf => leaf.blockId === 'retain')?.selection)
      .toMatchObject({ conversation: { kind: 'origin_session' } });
    expect(defaultExternalSnapshot.materializedLeaves.find(leaf => leaf.blockId === 'retain')?.selection.approvalProfileId)
      .toBeUndefined();
    const edited = configureCase(storedProfile(undefined));
    const inherited = AutomationStoredWorkflowDefinitionV2Schema.parse({
      ...JSON.parse(edited.request.definitionEnvelope!).v, approvalProfileId: 'builtin:full-trust',
    });
    const scheduleId = AutomationTriggerIdSchema.parse('review-push-schedule');
    const schedule = { kind: 'interval' as const, everyMs: 60_000, scheduleExpr: null, timezone: null };
    let savedSet = AutomationDefinitionDetailSchema.parse({
      id: edited.request.automationId, name: 'Process changes', description: null, enabled: true,
      targetType: null, existingSessionId: null, workflowDefinitionId: null, scopeSessionId: null,
      lastRunAt: null, createdAt: 1, updatedAt: 1, templateVersion: 1,
      assignments: [{ machineId, enabled: true, priority: 0, updatedAt: 1 }],
      triggers: [
        { kind: 'schedule', id: scheduleId, enabled: true, revision: 1,
          createdAt: 1, updatedAt: 1, nextRunAt: null, schedule, triggerDefinitionEnvelope: null },
        { kind: 'pluginEvent', id: triggerId, enabled: true, revision: pluginCause.triggerRevision,
          createdAt: 1, updatedAt: 1, eventRef: base.eventRef, sourceSelectorId: base.sourceSelectorId,
          sourceContractVersion: 1, observation: { kind: 'durablePush', webhookEndpointId: 'repository-push',
            observationStartsAt: 1, endpointMaterializationRef: null },
          sourceStatus: null, sourceCatalogStatus: null, triggerDefinitionEnvelope: edited.request.triggerDefinitionEnvelope },
      ],
      executionRecipe: { v: 2, templateVersion: 1, workflow: { t: 'plain', v: inherited }, triggerEvidence: null },
    });
    const unexpected = async (): Promise<never> => { throw new Error('Unexpected trigger storage operation'); };
    const autos = createWorkflowTriggerActions({
      automations: { list: unexpected, listDetails: unexpected, create: unexpected, delete: unexpected,
        get: async () => savedSet,
        reconcile: async (_id, write) => {
          expect(write.expectedTemplateVersion).toBe(savedSet.templateVersion);
          const retained = savedSet.triggers[0]!;
          const selected = write.triggers.find(item => item.triggerId === scheduleId);
          savedSet = AutomationDefinitionDetailSchema.parse({
            ...savedSet, name: write.name, description: write.description, templateVersion: savedSet.templateVersion + 1,
            executionRecipe: write.executionRecipe ?? savedSet.executionRecipe,
            triggers: [selected?.trigger?.kind === 'schedule' ? AutomationTriggerDetailSchema.parse({
              ...retained, schedule: selected.trigger.schedule, revision: retained.revision + 1,
            }) : retained, ...savedSet.triggers.slice(1)],
          });
          return savedSet;
        },
      },
      newId: () => { throw new Error('The saved triggers keep their identities'); },
      openContext: async row => row.executionRecipe?.v === 2 && row.executionRecipe.workflow.t === 'plain'
        ? row.executionRecipe.workflow.v : null,
      sealContext: async ({ templateVersion, context }) => AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({
        v: 2, templateVersion, workflow: { t: 'plain', v: context }, triggerEvidence: null,
      }),
      resolveWorkflow: unexpected,
    });
    const updatedSchedule = AutomationScheduleTriggerSchema.parse({
      kind: 'schedule', schedule: { ...schedule, everyMs: 120_000 },
    });
    const scheduled = await autos.update({ automationId: savedSet.id, triggerId: scheduleId, expectedRevision: savedSet.templateVersion,
      patch: { trigger: updatedSchedule, approvalProfileId: inherited.approvalProfileId } });
    expect(scheduled.set.revision).toBe(2);
    expect(savedSet.triggers[0]).toMatchObject({ schedule: { everyMs: 120_000 } });
    const renamed = await autos.update({ automationId: savedSet.id, expectedRevision: scheduled.set.revision,
      patch: { display: { name: 'Process repository changes', description: null },
        approvalProfileId: inherited.approvalProfileId, approvalProfileChosen: true } });
    expect(renamed.set.revision).toBe(3);
    const savedRecipe = savedSet.executionRecipe;
    if (savedRecipe?.v !== 2) throw new Error('Expected the edited trigger recipe');
    const webhook = savedSet.triggers.find(item => item.id === triggerId);
    if (webhook?.kind !== 'pluginEvent') throw new Error('Expected the retained webhook');
    await expect(edited.harness.coordinate({ ...edited.request, definitionEnvelope: JSON.stringify(savedRecipe.workflow),
      triggerDefinitionEnvelope: webhook.triggerDefinitionEnvelope })).rejects.toBe(captured);
    expect(approval(edited.harness.snapshots[0] as WorkflowAcceptedSnapshotV1, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput))
      .toMatchObject({ required: true, profile: { requestedId: 'builtin:external_restricted' } });
    expect(approval(defaultExternalSnapshot, SESSION_MESSAGE_SEND_ACTION_ID_V1, {
      sessionId: 'origin-session', message: 'Workflow event arrived',
    }).required).toBe(true);

    const original = createWorkflowRunStorageTestkit({ runId, accountId, machineId, state: 'succeeded',
      origin: { kind: 'automation', automationId: 'automation-1', cause: pluginCause }, acceptedEnvelope: envelope });
    const replay = createWorkflowRunStorageTestkit({ runId: previousRunId, accountId, machineId, origin: { kind: 'direct' } });
    const owner = createWorkflowAccountRunActionOwner({
      resolveAccountId: async () => accountId,
      storage: { execute: (operation, options) => 'runId' in operation && operation.runId === runId
        ? original.execute(operation, options) : replay.execute(operation, options) },
      definitions: { get: async () => { throw new Error('Run Again uses the accepted definition'); } },
      resolveEncryption: async () => ({ kind: 'available', witness }),
      normalizeAbsolutePath: path => path,
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      randomBytes: getRandomBytes,
    });
    await expect(owner.execute({ actionId: 'workflow.run.start',
      input: WorkflowRunStartRequestV1Schema.parse({ runId: previousRunId,
        source: { kind: 'inline', definition: defaultExternalSnapshot.authoredDefinition, replay: { runId } } }),
      context: { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' }, callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId, project } },
    })).resolves.toMatchObject({ admission: 'created' });
    const replaySnapshot = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: previousRunId },
      envelope: parseWorkflowStoredContentEnvelopeV1(replay.acceptedEnvelope()!),
    });
    if (replaySnapshot.kind !== 'available') throw new Error('Run Again did not produce an accepted snapshot');
    expect(approval(replaySnapshot.content, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput)).toMatchObject({
      required: true, approvalProfileSource: 'outside_start',
    });

    // Only the Home writes the event of its own check; another plugin's event under that name counts as strangers'.
    const runCheckEvent = async (eventRef: Readonly<{ pluginId: string; localId: string }>) => {
      const failed = { ...base, eventRef, payload: { transition: 'failed' } };
      const { harness, request } = configureCase(null);
      await expect(harness.coordinate({ ...request,
        automationCause: { ...pluginCause, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: failed }),
          evidence: { ...pluginCause.evidence, eventRef } },
        automationEvidenceEnvelope: JSON.stringify({ t: 'plain', v: { ...evidence, ...failed } }) })).rejects.toBe(captured);
      return harness.snapshots[0] as WorkflowAcceptedSnapshotV1;
    };
    const homeCheck = await runCheckEvent(HOME_MONITOR_EVENT_REFS_V1.failed);
    expect(homeCheck.origin?.actionPolicy).toBeUndefined();
    expect(approval(homeCheck, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput).required).toBe(false);
    expect(approval(homeCheck, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput, { v: 1,
      actions: { [SESSION_SPAWN_NEW_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } } }).required).toBe(true);
    const lookalike = await runCheckEvent({ ...HOME_MONITOR_EVENT_REFS_V1.failed, pluginId: 'com.acme.lookalike' });
    expect(approval(lookalike, SESSION_SPAWN_NEW_ACTION_ID_V1, spawnInput)).toMatchObject({ required: true, approvalProfileSource: 'outside_start' });
    // Another plugin's event that the Home names as its own check does not start.
    const renamedEvent = configureCase(null);
    await expect(renamedEvent.harness.coordinate({ ...renamedEvent.request, automationCause: { ...pluginCause,
      evidence: { ...pluginCause.evidence, eventRef: HOME_MONITOR_EVENT_REFS_V1.failed } } })).resolves.toMatchObject({
      admission: 'refused', reason: 'content_unavailable',
    });
    expect(renamedEvent.harness.snapshots).toHaveLength(0);

    const stale = configureCase(storedProfile(null, 2));
    await expect(stale.harness.coordinate(stale.request)).resolves.toMatchObject({
      admission: 'refused', reason: 'content_unavailable',
    });
    expect(stale.harness.snapshots).toEqual([]);
  });
});
