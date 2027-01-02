import { bindHeldWorkflowRun } from '@/persistence';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { SavedSecretOperationAdmissionError } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { projectProtectedSessionRunSettings } from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import { attachLaunchSecretReferenceOverlayProviderError, LaunchSecretReferenceOverlayError } from '@/settings/secrets/secretReferenceOverlay';
import { request } from 'node:http';
import { readRoleInlineInstructionsV1, roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The publication fixture imports fs; load it before replacing that OS boundary.
const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
import { accountSettingsParse, BUILT_IN_ROLES_V1, resolveRoleSelectionV1, ProviderBoundModelRefSchema } from '@happier-dev/protocol';
import { tmpdir } from 'node:os';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { getAgentStaticModels } from '@happier-dev/agents';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';

import type { ACPMessageData } from '@/api/session/sessionMessageTypes';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import {
  createTestExecutionRunHostRuntime,
  type TestExecutionRunHostRuntime,
} from '@/agent/runtime/bridges/executionRun/testkit';
import { executeBoundedBackendRun } from './bounded/loop';
import { startExecutionRun } from './startExecutionRun';
import { stopExecutionRun } from './executionRunStop';
import { sendBackendLongLivedRun } from './send/backendLongLivedPrompt';
import type { ExecutionRunState } from './executionRunTypes';
import type { ExecutionRunStructuredMeta } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { TaskProfile } from '@/agent/executionRuns/profiles/task/TaskProfile';
import { projectRetainedExecutionRunState, projectExecutionRunHostLoss, RetainedExecutionRunRecordSchema } from './retainedState';
import { resolveExecutionRunResumeBackendOptions } from './resolveExecutionRunResumeBackendOptions';
import { projectExecutionRunPublicState } from './publicState';
import { resumeBackendControllerForResumableRun } from './resumeBackendController';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { removeTempDir, withTempDir } from '@/testkit/fs/tempDir';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { ScmDiffSummaryProfile } from './kinds/scmDiffSummary/ScmDiffSummaryProfile';
import { clearActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { reloadConfiguration } from '@/configuration';
import { listExecutionRunMarkers, readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { finishExecutionRun } from './finishExecutionRun';
import axios from 'axios';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactReadBatchHttpInputV1Schema, ArtifactReadBatchResponseV1Schema, ArtifactReadHeadersBatchResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { registerExecutionRunRpcHandlers } from '@/rpc/handlers/executionRuns/registerExecutionRunRpcHandlers';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExecutionRunErrorSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { bindRequesterSessionCredentialScope, readStoredCredentials, writeCredentialsTokenOnly } from '@/persistence';
import { configuration } from '@/configuration';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import * as daemonControlHttp from '@/daemon/controlHttp';
import type { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { prepareSessionMemoryInheritance } from '@/agent/prompting/coding/sessionPromptStack';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { resolveReviewScmScope } from '@/agent/reviews/scope/resolve';
import { createScmBackendRegistry } from '@/scm/registry';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { runWithScmCommandRunner } from '@/scm/runtime';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { readScmAccountScope, runWithScmAccountScope } from '@/scm/accountScope';
import {
  TRANSCRIPT_SECRET_REDACTED,
  registerSessionTranscriptSecret,
  runInExecutionRunTranscriptSecretScope,
} from '@/api/session/client/transport/transcriptSecretRedaction';

const TEST_BACKEND_ID = `${'summary'}.${'backend'}` as never;

const SUPPORTED_WORKTREE_SCOPE = {
  kind: 'review_scm_scope.v1',
  status: 'supported',
  scmBackendId: 'git',
  scmMode: 'worktree',
  repositoryRoot: '/repo',
  worktreeRoot: '/repo',
  baseRef: { source: 'default_branch', ref: 'main' },
  selectedPaths: [],
  committedPaths: [],
  uncommittedPaths: [],
  changedPaths: [],
  diff: { committedAvailable: true, uncommittedAvailable: true },
  diagnostics: [],
} as const;

const SELECTED_PULL_REQUEST_REVIEW_SCOPE = {
  kind: 'scm_pull_request_review_scope.v1',
  account: {
    service: { pluginId: 'happier.scm-github', localId: 'github' },
    accountId: 'account-7',
  },
  pullRequest: { number: 42 },
  observed: {
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    nativeRevision: 'PR_kwDOABCD',
    observedAtMs: 1_700_000_000_000,
  },
} as const;
type StartExecutionRunArgs = Parameters<typeof startExecutionRun>[0];

function readOfferedSummaryModelId(): string {
  const model = getAgentStaticModels('claude', { catalogOnly: true })[0];
  if (!model) throw new Error('The native Claude offered-model catalog is unavailable');
  return model.id;
}

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return createBundledPluginPublicationFsFixture(actual);
});

// The native Agent adapter is an external execution boundary; RPC admission,
// host preparation, Context reads and prompt composition remain real.
vi.mock('./createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: () => createProvisioningRuntime(),
}));

type AcpCommittedMessage = {
  body: Extract<ACPMessageData, { type: 'message' }>;
  localId: string;
  meta?: Record<string, unknown>;
};

function isAcpCommittedMessage(row: {
  body: ACPMessageData;
  localId: string;
  meta?: Record<string, unknown>;
}): row is AcpCommittedMessage {
  return row.body.type === 'message';
}

function createScmDiffSummaryStreamingRuntime(): TestExecutionRunHostRuntime {
  let runtime: TestExecutionRunHostRuntime;
  const finalJson = JSON.stringify({
    summaryMarkdown: '## Summary\n\nChanged src/a.ts.',
    risks: ['Shared worktree attribution.'],
    testImpact: 'Unit tests.',
  });

  runtime = createTestExecutionRunHostRuntime({
    onSendPrompt: async () => {
      const progress = 'Inspecting checkpoint diff evidence...\n';
      runtime.emitMessage({ type: 'model-output', fullText: progress });
      // Unkeyed fullText is the authoritative whole-turn snapshot, not a delta.
      runtime.emitMessage({ type: 'model-output', fullText: progress + finalJson });
    },
    onWaitForTurnCompletion: async () => {},
  });
  return runtime;
}

function createProvisioningRuntime(): TestExecutionRunHostRuntime {
  return createTestExecutionRunHostRuntime({
    onSendPrompt: async () => {},
    onWaitForTurnCompletion: async () => {},
  });
}

function publishEmptyAccountRoleOverrides(): void {
  setActiveAccountSettingsSnapshot({
    scopeKey: 'start-execution-run-role-fixture', source: 'network',
    settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    promptLibraryCatalog: {
      status: 'ready', tombstones: [], diagnostics: [],
      rows: [{ revision: 1, record: { key: 'role-overrides', value: { v: 1, overrides: {} } } }],
    },
  });
}

function admittedReviewerRole() {
  const resolved = resolveRoleSelectionV1({ roleId: 'reviewer', defaultEngine: { agentTargetKey: 'agent:happier.agent.claude/claude' } });
  if (!resolved.ok) throw new Error('Fixture Reviewer role must resolve');
  return resolved.selection;
}

describe('startExecutionRun', () => {
  it.each([
    ['parent_session_1', true, 1],
    ['parent_session_1', false, 0],
    [null, false, 0],
    [null, true, 0],
  ] as const)('publishes one accepted Work conversation marker and result (session=%s, Work=%s)', async (sessionId, workOrigin, expectedMarkers) => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const sent: ACPMessageData[] = [];
    const runtime = createProvisioningRuntime();
    let runtimeCreations = 0;
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Voice is unused'); } });
    const sendAcp: StartExecutionRunArgs['sendAcp'] = async (_provider, body) => { sent.push(body); };
    const enqueueMarkerWrite = async () => {};
    try {
      const args = {
        params: {
          sessionId, intent: 'agent' as const,
          requesterWorkAttributionV1: { serverId: 'home', accountId: 'requester-account', machineId: 'machine', installationId: 'installation' },
          actionRequestId: 'work-conversation-start',
          ...(workOrigin ? { launchOrigin: { kind: 'session' as const, sessionId: 'parent_session_1', draftCorrelationId: 'work-draft' } } : {}),
          backendTarget: { kind: 'builtInAgent' as const, agentId: TEST_BACKEND_ID },
          instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable' as const,
          runClass: 'long_lived' as const, ioMode: 'streaming' as const,
        },
        parentProvider: TEST_BACKEND_ID, sendAcp, streamedTranscriptSession: null,
        createRuntime: () => { expect(readScmAccountScope()).toBe('requester-account'); runtimeCreations += 1; return runtime; }, getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null, runs, controllers, enqueueMarkerWrite,
        writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
        send: async () => ({ ok: true as const }), voiceAgentManager,
      } satisfies StartExecutionRunArgs;
      const accepted = await runWithScmAccountScope('machine-account', () => startExecutionRun(args));
      expect(accepted.createdByRequest).toBe(true);
      const { createdByRequest: _createdByRequest, ...replayReceipt } = accepted;
      expect(await startExecutionRun(args)).toEqual(replayReceipt);
      expect(runtimeCreations).toBe(1);
      expect(sent.filter(body => body.type === 'tool-call')).toEqual(expectedMarkers ? [expect.objectContaining({
        type: 'tool-call', name: 'SubAgentRun', callId: accepted.callId,
        input: expect.objectContaining({ runId: accepted.runId, launchOrigin: args.params.launchOrigin }),
      })] : []);
      await finishExecutionRun({ runId: accepted.runId, next: { status: 'succeeded', summary: 'Done', finishedAtMs: 1_700_000_000_001 },
        toolResult: { output: { runId: accepted.runId, summary: 'Done' } }, runs, controllers, budgetRegistry: null,
        parentProvider: TEST_BACKEND_ID, sendAcp, enqueueMarkerWrite, terminalMarkerWritePromises: new Map() });
      expect(sent.filter(body => body.type === 'tool-result')).toHaveLength(expectedMarkers);
      expect(sent).toHaveLength(expectedMarkers * 2);
    } finally {
      await runtime.dispose();
      await voiceAgentManager.dispose();
    }
  });

  it.each([
    { job: '  Inspect the changes  \nThen report', title: 'Inspect the changes' },
    { job: 'X'.repeat(220), title: 'X'.repeat(200) },
    { job: '\nOnly the second line', title: 'Claude' },
    { job: 'Inspect the changes', display: { title: 'Review the patch', participantLabel: 'Reviewer A' }, title: 'Review the patch' },
    { job: 'Inspect the changes', display: { participantLabel: 'Reviewer A' },
      startedCrewRow: { rowId: 'review', title: 'Review the release', job: 'Review the release' }, title: 'Review the release' },
    { job: 'X'.repeat(188) + 'private-fixture-value', secret: 'private-fixture-value',
      title: 'X'.repeat(188) + TRANSCRIPT_SECRET_REDACTED },
  ])('publishes the accepted Run name $title', async ({ job, display, startedCrewRow, secret, title }) => {
    const runs = new Map<string, ExecutionRunState>();
    const runtime = createProvisioningRuntime();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Voice is unused'); } });
    try {
      const accepted = await runInExecutionRunTranscriptSecretScope(new Map(), async () => {
        if (secret) registerSessionTranscriptSecret(secret);
        return startExecutionRun({
          params: {
            sessionId: 'parent_session_1', intent: 'agent',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            instructions: 'Prepared instructions', display, startedCrewRow, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          },
          authoredInstructions: job,
          parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
          createRuntime: () => runtime, getNowMs: () => 1, budgetRegistry: null,
          runs, controllers: new Map(), enqueueMarkerWrite: async () => {},
          writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
          send: async () => ({ ok: true }), voiceAgentManager,
        });
      });
      const state = runs.get(accepted.runId);
      expect(state).toBeDefined();
      expect(projectExecutionRunPublicState(state!).display).toEqual({ ...display, title });
    } finally {
      await runtime.dispose();
      await voiceAgentManager.dispose();
    }
  });

  it.each([
    { kind: 'a Review', params: { intent: 'review' as const, permissionMode: 'read_only' as const,
      resolvedRole: resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } }) ?? undefined } },
    { kind: 'a background task', params: { intent: 'task' as const, permissionMode: 'no_tools' as const,
      runClass: 'bounded' as const, ioMode: 'request_response' as const, intentInput: { taskId: 'session_title' } } },
  ])('leaves $kind to the name of its kind of work', async ({ params }) => {
    const runs = new Map<string, ExecutionRunState>();
    const runtime = createProvisioningRuntime();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Voice is unused'); } });
    try {
      const accepted = await startExecutionRun({
        params: {
          sessionId: 'parent_session_1', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'You are an internal instruction nobody wrote.',
          retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', ...params,
        },
        parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => runtime, getNowMs: () => 1, budgetRegistry: null,
        runs, controllers: new Map(), enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
        send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect(projectExecutionRunPublicState(runs.get(accepted.runId)!).display?.title).toBeUndefined();
    } finally {
      await runtime.dispose();
      await voiceAgentManager.dispose();
    }
  });

  it('refuses a Run whose tool list names an Action nobody has before anything starts', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Unused Voice boundary'); } });
    try {
      await expect(startExecutionRun({
        params: { sessionId: 'parent-session', intent: 'agent', allowedTools: ['workflow.run.strat'], unlistedTools: 'deny',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Start the Workflow.',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => { throw new Error('A refused start must not create a runtime'); },
        getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      })).rejects.toMatchObject({ executionRunErrorCode: 'execution_run_invalid_action_input',
        message: "The tool list names Actions Happier doesn't have: workflow.run.strat." });
      expect(runs.size).toBe(0);
    } finally { await voiceAgentManager.dispose(); }
  });

  it.each(['marker-failure', 'stopped-before-runtime'] as const)('releases native preparation when start ends before runtime ownership (%s)', async outcome => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Unused Voice boundary'); } });
    // Native preparation is an OS resource boundary. No runtime exists yet to
    // own its cleanup when retention fails or the admitted Run stops early.
    let nativeResourceHeld = false;
    let disposals = 0;
    try {
      await startExecutionRun({
        params: { sessionId: 'parent-session', intent: 'agent',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: '',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
          projectLaunchContext: { isCurrent: () => true, resolveRuntime: async () => null,
            prepareNativeOperation: async () => { nativeResourceHeld = true; return undefined; },
            disposeNativeOperation: async () => { nativeResourceHeld = false; disposals += 1; } } },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => { throw new Error('An early-ended start must not create a runtime'); },
        getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async runId => {
          if (outcome === 'marker-failure') throw new Error('Retention write failed');
          runs.set(runId, { ...runs.get(runId)!, status: 'cancelled' });
        },
        finishRun: async (runId, next) => { runs.set(runId, { ...runs.get(runId)!, ...next }); },
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect(nativeResourceHeld).toBe(false);
      expect(disposals).toBe(1);
      expect(controllers.size).toBe(0);
    } finally { await voiceAgentManager.dispose(); }
  });

  beforeEach(() => {
    vi.stubEnv('HAPPIER_CLAUDE_PATH', process.execPath);
    vi.stubEnv('HAPPIER_CLAUDE_DYNAMIC_MODEL_PROBE_ENABLED', '0');
  });
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    Object.assign(new Error('Native setup refused'), { executionRunErrorCode: 'execution_run_interaction_unavailable' }),
    Object.assign(new Error('Native setup refused'), { rpcErrorCode: 'RPC_FORBIDDEN' }),
    { code: 'agent_startup_failed', message: 'Native setup refused' },
  ])('preserves the typed cause when bounded Plan provisioning fails', async failure => {
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Unused Voice boundary'); } });
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const enqueueMarkerWrite: StartExecutionRunArgs['enqueueMarkerWrite'] = (_runId, write) => write();
    const finishRun: StartExecutionRunArgs['finishRun'] = async (runId, next, toolResult, structuredMeta) => {
      await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, enqueueMarkerWrite,
        terminalMarkerWritePromises: new Map() });
    };
    const expectedCode = 'executionRunErrorCode' in failure ? failure.executionRunErrorCode
      : 'rpcErrorCode' in failure ? failure.rpcErrorCode : failure.code;
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent-session', intent: 'plan',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Plan the change.',
          permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        // Native startup is the external boundary; admission and settlement remain real.
        createRuntime: () => createTestExecutionRunHostRuntime({ onProvisionRuntime: async () => { throw failure; } }),
        getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite, writeActivityMarker: async () => {}, finishRun,
        executeBoundedRun: async () => { throw new Error('Provisioning refusal must not dispatch a native turn'); },
        send: async () => ({ ok: true }), voiceAgentManager,
      });
      await controllers.get(started.runId)?.terminalPromise;
      await vi.waitFor(() => expect(runs.get(started.runId)).toMatchObject({
        status: 'failed', error: { code: expectedCode, message: 'Native setup refused' },
        latestToolResult: { error: { code: expectedCode, message: 'Native setup refused' } },
      }));
      expect(ExecutionRunErrorSchema.parse(runs.get(started.runId)?.error)).toEqual({
        code: expectedCode, message: 'Native setup refused', inputDispatch: 'not_attempted',
      });
    } finally { await voiceAgentManager.dispose(); }
  });
  it.each(['empty', 'ready', 'unavailable', 'retired', 'requester empty', 'requester forbidden', 'requester missing custody'] as const)(
    'admits implicit Review roles through the captured owner catalog (%s)', async catalogStatus => {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    const ownerUrl = 'http://review-owner-home.test';
    const sessionId = `review-parent-${catalogStatus}`;
    const credentials = bindRequesterSessionCredentialScope({
      token: `header.${Buffer.from(JSON.stringify({ sub: 'review-owner' })).toString('base64url')}.signature`, encryption: null,
    }, { serverId: 'review-owner-home', serverHttpBaseUrl: ownerUrl });
    const foreign = catalogStatus.startsWith('requester');
    const admitsRequester = foreign && catalogStatus !== 'requester missing custody';
    const requesterCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'review-requester' })).toString('base64url')}.signature`,
      encryption: null };
    const authorization = foreign ? ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-review', binding: {
      accountId: 'review-requester', custodianAccountId: 'review-owner', authentication: { kind: 'account', tokenEpoch: 1 },
      admittedMachineRole: 'use', accountEncryptionMode: 'plain', serverIdentityId: 'srv_review_owner', machineId: 'review-machine',
      installationId: 'review-installation', actionId: 'execution.run.start', requestId: 'review-request',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'session', sessionId },
    } }) : undefined;
    const previous = getActiveAccountSettingsSnapshot();
    publishEmptyAccountRoleOverrides();
    const focused = getActiveAccountSettingsSnapshot();
    let ownerCurrent = true;
    const paths: string[] = [];
    const roleReadAccounts: string[] = [];
    // Home HTTP and native execution are the only replaced boundaries. The real
    // RPC registration, captured Account holder, catalog loader and role resolver compose here.
    const channel = admitsRequester ? await createRequesterCurrentnessSocketHarness() : undefined;
    const restoreRequest = installAxiosRequestMethodAdapter();
    const initialize = vi.spyOn(axios, 'post').mockImplementation(async url => {
      expect(String(url)).toBe(`${ownerUrl}/v1/account/entity-rows/prompt-library`);
      return { status: 403, data: {} };
    });
    const read = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
      const address = new URL(String(url));
      expect(address.origin).toBe(ownerUrl);
      const requester = options?.headers?.Authorization === `Bearer ${requesterCredentials.token}`;
      expect(options?.headers?.Authorization).toBe(`Bearer ${requester ? requesterCredentials.token : credentials.token}`);
      paths.push(address.pathname);
      if (address.pathname === '/v1/account/profile') return { status: 200, data: { id: requester ? 'review-requester' : 'review-owner' } };
      if (address.pathname === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (address.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (address.pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
      if (address.pathname === '/v1/account/entity-rows/prompt-library') {
        roleReadAccounts.push(requester ? 'review-requester' : 'review-owner');
        if (catalogStatus === 'retired') ownerCurrent = false;
        if (catalogStatus === 'requester forbidden') return { status: 403, data: {} };
        if (catalogStatus === 'empty' || requester) return { status: 200, data: { status: 'listed', rows: [] } };
        return catalogStatus === 'unavailable' || foreign ? { status: 403, data: {} } : { status: 200, data: { status: 'listed', rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({
          key, revision: 1, content: { t: 'plain', v: key === 'role-overrides'
            ? { key, value: { v: 1, overrides: { reviewer: { roleId: 'reviewer', instructionsOverride: roleInstructionsFromTextV1('OWNER_REVIEW_INSTRUCTIONS') } } } }
            : emptyPromptLibraryRecordV1(key) },
        })) } };
      }
      if (address.pathname === '/v1/account/entity-rows/profiles/transfer') return { status: 200, data: { status: 'absent' } };
      if (address.pathname === '/v2/account/settings/history') return { status: 200, data: { snapshots: [] } };
      throw new Error(`Unexpected Review owner boundary: ${address.pathname}`);
    });
    const admission = vi.spyOn(daemonControlHttp, 'daemonPost').mockResolvedValue({ admitted: true });
    const resolver = createExecutionRunAccountSettingsSnapshotResolver({ machineId: 'review-machine', serverHttpBaseUrl: ownerUrl,
      readCredentials: async () => ownerCurrent ? credentials : null, isOwnerCurrent: () => ownerCurrent, onSettings: () => {} });
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
    const captured: { manager?: ExecutionRunHostBridge } = {};
    let requester: Awaited<ReturnType<typeof admitRequesterAccountActionContext>> | undefined;
    try {
      if (admitsRequester && authorization) {
        requester = await admitRequesterAccountActionContext({ authorization, credentials: requesterCredentials,
          serverId: 'review-owner-home', serverIdentityId: 'srv_review_owner', serverHttpBaseUrl: ownerUrl,
          isCurrent: async () => true });
        if (!requester) throw new Error('Requester Account admission failed');
      }
      registerExecutionRunRpcHandlers(rpc, {
        sessionId, cwd: tmpdir(), parentProvider: TEST_BACKEND_ID,
        runtimeAccountId: 'review-owner', machineId: 'review-machine',
        resolveRunReportPolicy: async () => ({ preset: 'important' }),
        serverId: 'review-owner-home', serverUrl: ownerUrl, sendAcp: async () => {},
        resolveAccountSettings: async () => (await resolver())?.settings ?? null, resolveAccountSettingsSnapshot: resolver,
        readPromptCredentials: async () => credentials, executionRunProfileCatalog: buildExecutionRunProfileCatalog([], {
          resolveReviewScmScope: input => resolveReviewScmScope({ ...input, registry: createScmBackendRegistry([]) }),
        }),
        onManagerCreated: manager => { captured.manager = manager; },
      });
      if (!captured.manager) throw new Error('Missing Review Run registration');
      await captured.manager.recoverRetainedRuns();
      const retainedRunIds = captured.manager.listPublic().map(run => run.runId);
      const response = await rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
        intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Review the provided design.', modelId: readOfferedSummaryModelId(), modelSelection: null,
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
        { verifiedPeerAuthority: 'present_user', ...(authorization ? { rpcContext: {
          callerAuthority: 'present_user', callerInputAuthorization: requester?.authorization ?? authorization,
        } } : {}) });
      if (catalogStatus === 'ready' || catalogStatus === 'empty' || catalogStatus === 'requester empty') {
        expect(response, JSON.stringify({ response, roleReadAccounts, initializationAttempts: initialize.mock.calls.length }))
          .toMatchObject({ runId: expect.any(String) });
        const result = ExecutionRunStartResponseSchema.parse(response);
        expect(captured.manager.get(result.runId)?.instructions).toContain(catalogStatus === 'ready'
          ? 'OWNER_REVIEW_INSTRUCTIONS' : readRoleInlineInstructionsV1(BUILT_IN_ROLES_V1.reviewer.instructions));
        expect(captured.manager.listPublic().map(run => run.runId)).toEqual([...retainedRunIds, result.runId]);
      } else {
        // Another person's Review without their sign-in has no Account to save findings to;
        // Run start refuses it before it reads a Role.
        const refusal = catalogStatus === 'requester missing custody' ? { errorCode: 'review_comment_permission_denied' }
          : { errorCode: 'account_role_overrides_unavailable', details: { reason: catalogStatus === 'retired' ? 'scope-retired' : 'forbidden' } };
        expect(response).toMatchObject({ ok: false, ...refusal });
        expect(response).toMatchObject({ details: { executionRunStart: { runCreation: 'noRunCreated' } } });
        expect(captured.manager.listPublic().map(run => run.runId)).toEqual(retainedRunIds);
      }
      expect(roleReadAccounts).toEqual(catalogStatus === 'requester missing custody' ? [] :
        [foreign ? 'review-requester' : 'review-owner']);
      expect(initialize).not.toHaveBeenCalled();
      if (!foreign) expect(paths).toContain('/v1/account/entity-rows/prompt-library');
      expect(getActiveAccountSettingsSnapshot()).toBe(focused);
    } finally {
      await captured.manager?.dispose(); await resolver.dispose(); await requester?.dispose();
      await channel?.close();
      read.mockRestore(); admission.mockRestore(); initialize.mockRestore(); restoreRequest();
      if (previous) setActiveAccountSettingsSnapshot(previous); else clearActiveAccountSettingsSnapshot();
    }
  });
  it.each([
    { backendTarget: { kind: 'builtInAgent', agentId: 'claude' } },
    { backendTarget: { kind: 'configuredAcpBackend', backendId: 'voice-bot' } },
    { backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, contributions: { agentDefinitionsById: new Map() } },
  ] as const)('admits Voice without requiring native function delivery ($backendTarget.kind)', async options => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = () => createProvisioningRuntime();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'voice_agent', backendTarget: options.backendTarget,
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' },
        ...('contributions' in options ? { contributions: options.contributions } : {}),
        parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect(started.voiceReady).toBeDefined();
      expect(runs.get(started.runId)?.status).toBe('running');
    } finally { await voiceAgentManager.dispose(); }
  });

  // Presets carry prompt behavior. Role instructions belong to the separate Role path.
  it.each(['delegate', 'voice_agent'] as const)('uses admitted Preset prompt behavior for a no-role %s run', async intent => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const nativePrompts: string[] = [];
    let runtime: TestExecutionRunHostRuntime;
    runtime = createTestExecutionRunHostRuntime({ onSendPrompt: async (_runtimeId, prompt) => {
      nativePrompts.push(prompt);
      runtime.emitMessage({ type: 'model-output', fullText: 'READY' });
    }, onWaitForTurnCompletion: async () => {} });
    const createRuntime = () => runtime;
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    const disabledPreset = { id: 'focused', name: 'Focused', enabled: false, createdAt: 1, updatedAt: 2 };
    const overrides = { responseOptions: 'disabled' as const };
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent, launchProfileId: 'focused',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'PERSONA_RUN_TASK',
          accountSettings: { profiles: [disabledPreset] }, admittedRunPromptBehaviorOverrides: overrides,
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived',
          ioMode: intent === 'voice_agent' ? 'streaming' : 'request_response',
          ...(intent === 'voice_agent' ? { bootstrapMode: 'ready_handshake' as const } : {}),
        },
        parentProvider: 'codex', sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      const run = runs.get(started.runId);
      expect(run?.launchProfileId).toBe('focused');
      expect(run?.launch?.codingPromptBehaviorOverrides).toEqual(overrides);
      expect(run?.instructions).toContain('PERSONA_RUN_TASK');
      expect(run?.profileSourceCustody).toBeUndefined();
      if (intent === 'voice_agent') {
        expect(nativePrompts.join('\n')).toContain('PERSONA_RUN_TASK');
      }
    } finally {
      await Promise.all([...controllers.values()].flatMap(controller => controller.kind === 'backend' ? [controller.backend.dispose()] : []));
      await voiceAgentManager.dispose();
    }
  });
  it.each(['builder'])('inherits Session memory for a delegate with role %s without copying lead instructions', async roleId => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = () => createProvisioningRuntime();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    const selection = roleId ? resolveRoleSelectionV1({ roleId, defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }) : null;
    if (selection && !selection.ok) throw new Error('Fixture role must resolve');
    const header = { id: 'lead-memory', ownerAccountId: 'context-owner', access: 'owner',
      encryptionMode: 'plain', header: encodePlainArtifactStoredContent({ v: 1, kind: 'memory_doc.v1', title: 'Memory' }),
      publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const readHeader = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/artifacts/read');
      const input = ArtifactReadBatchHttpInputV1Schema.parse(body);
      expect(input.artifactIds).toEqual(['lead-memory']);
      const item = { artifactId: 'lead-memory', ok: true, artifact: header };
      if ('projection' in input) {
        return { status: 200, data: ArtifactReadHeadersBatchResponseV1Schema.parse({ projection: 'headers', items: [item] }) };
      }
      const content = encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, index: [
        { id: 'fact', text: 'Use the canonical Context owner.', createdAtMs: 1, sourceSessionRef: null },
      ], topics: [] }) });
      return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({
        items: [{ ...item, artifact: { ...header, body: content }, recipientCensus: null }],
      }) };
    });
    const read = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      throw new Error(`Unexpected delegate Context read: ${url}`);
    });
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'delegate',
          ...(roleId && selection?.ok ? { roleId, resolvedRole: selection.selection } : {}),
          promptCredentials: bindRequesterSessionCredentialScope({
            token: `header.${Buffer.from(JSON.stringify({ sub: 'context-owner' })).toString('base64url')}.signature`, encryption: null,
          }, { serverId: configuration.activeServerId, serverHttpBaseUrl: configuration.apiServerUrl }),
          roleSessionMetadata: { work: { memoryEnabled: true, promptStack: [
            { id: 'session.instructions', ref: { kind: 'doc', artifactId: 'lead-instructions' }, enabled: true, placement: 'system_append' },
            { id: 'session.memory', ref: { kind: 'doc', artifactId: 'lead-memory' }, enabled: true, placement: 'system_append' },
          ] } },
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Implement the requested change.',
          accountSettings: {}, permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect(runs.get(started.runId)?.instructions).toContain('Use the canonical Context owner.');
      expect(runs.get(started.runId)?.instructions).not.toContain('lead-instructions');
    } finally {
      read.mockRestore(); readHeader.mockRestore();
      await Promise.all([...controllers.values()].flatMap(controller => controller.kind === 'backend' ? [controller.backend.dispose()] : []));
      await voiceAgentManager.dispose();
    }
  });
  it.each(['absent', 'different', 'unqualified_owner', 'owner_unavailable', 'reader_unavailable', 'home_unavailable'] as const)(
    'binds no-role delegate Context to the Session owner through registered RPC (%s ambient/owner)', async scenario => {
      const taskHome = await mkdtemp(join(tmpdir(), 'happier-delegate-context-'));
      vi.stubEnv('HAPPIER_HOME_DIR', taskHome);
      vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
      reloadConfiguration();
      const tokenFor = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId, session: 'context-terminal' })).toString('base64url')}.signature`;
      const ownerUnavailable = scenario === 'owner_unavailable' || scenario === 'reader_unavailable' || scenario === 'home_unavailable';
      const ownerToken = tokenFor('context-owner');
      const ownerHome = ownerUnavailable ? configuration.activeServerId : 'captured-session-home';
      const ownerUrl = ownerUnavailable ? normalizeServerHttpBaseUrl(configuration.apiServerUrl) : 'http://captured-session-home.test';
      const credentials = scenario === 'unqualified_owner' || scenario === 'home_unavailable' ? { token: ownerToken, encryption: null }
        : bindRequesterSessionCredentialScope({ token: ownerToken, encryption: null }, {
          serverId: ownerHome, serverHttpBaseUrl: ownerUrl,
        });
      if (scenario !== 'absent') await writeCredentialsTokenOnly({ token: scenario === 'different' ? tokenFor('ambient-account') : ownerToken });
      expect((await readStoredCredentials())?.token ?? null).toBe(scenario === 'absent' ? null : scenario === 'different' ? tokenFor('ambient-account') : ownerToken);
      const memoryEntry = { id: 'session.memory', ref: { kind: 'doc' as const, artifactId: 'lead-memory', serverId: ownerHome },
        enabled: true, placement: 'system_append' as const };
      const metadata = createTestMetadata({ work: { memoryEnabled: true, promptStack: [
        { ...memoryEntry, id: 'session.instructions', ref: { kind: 'doc', artifactId: 'lead-instructions', serverId: ownerHome } },
        memoryEntry,
      ] } });
      const captured: { manager?: ExecutionRunHostBridge } = {};
      const handlers = new Map<string, (request: unknown, context?: RpcHandlerContext) => Promise<unknown>>();
      const rpc = new RpcHandlerManager({ scopePrefix: 'parent_session_1', encryptionMode: 'plain' });
      const admission = vi.spyOn(daemonControlHttp, 'daemonPost').mockImplementation(async path => {
        if (path !== '/execution-run/admission') throw new Error(`Unexpected daemon effect: ${path}`);
        return { admitted: true };
      });
      const document = (id: string, kind: string, body: string | null) => ({ id, ownerAccountId: 'context-owner', access: 'owner',
        encryptionMode: 'plain', header: encodePlainArtifactStoredContent({ v: 1, kind, title: id }), body,
        publicAudience: 'none', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
      const readHeader = vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
        const address = new URL(String(url));
        expect(address.origin).toBe(new URL(ownerUrl).origin);
        expect(address.pathname).toBe('/v1/artifacts/read');
        expect(options?.headers?.Authorization).toBe(`Bearer ${ownerToken}`);
        const input = ArtifactReadBatchHttpInputV1Schema.parse(body);
        expect(input.artifactIds).toEqual(['lead-memory']);
        if (!('projection' in input)) {
          const content = encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, index: [
            { id: 'fact', text: 'Use the canonical Context owner.', createdAtMs: 1, sourceSessionRef: null },
          ], topics: [] }) });
          const artifact = document('lead-memory', 'memory_doc.v1', content);
          return { status: 200, data: ArtifactReadBatchResponseV1Schema.parse({
            items: [{ artifactId: artifact.id, ok: true, artifact, recipientCensus: null }],
          }) };
        }
        const { body: _body, ...header } = document('lead-memory', 'memory_doc.v1', null);
        return { status: 200, data: ArtifactReadHeadersBatchResponseV1Schema.parse({
          projection: 'headers', items: [{ artifactId: header.id, ok: true, artifact: header }],
        }) };
      });
      const read = vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        const address = new URL(String(url));
        expect(address.origin).toBe(new URL(ownerUrl).origin);
        expect(options?.headers?.Authorization).toBe(`Bearer ${ownerToken}`);
        if (address.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        throw new Error(`Unexpected delegate Context read: ${address.pathname}`);
      });
      try {
        registerExecutionRunRpcHandlers({ registerHandler: (method, handler) => {
          rpc.registerHandler(method, handler);
          handlers.set(method, (request, context) => rpc.invokeLocal(method, request, context));
        } }, {
          sessionId: 'parent_session_1', cwd: taskHome, parentProvider: TEST_BACKEND_ID,
          resolveRunReportPolicy: async () => ({ preset: 'important' }),
          ...(scenario === 'home_unavailable' ? {} : { serverId: ownerHome, serverUrl: ownerUrl }),
          resolveAccountSettings: () => ({}), sendAcp: async () => {},
          ...(scenario === 'reader_unavailable' ? {} : { readPromptCredentials: async () => scenario === 'owner_unavailable' ? null : credentials }),
          executionRunProfileCatalog: buildExecutionRunProfileCatalog(), onManagerCreated: manager => { captured.manager = manager; },
          sessionInteractionHost: { session: {
            sessionId: 'parent_session_1', getMetadataSnapshot: () => metadata, updateMetadata: async () => {}, updateAgentState: async () => {},
            enqueueAgentMessageCommitted: async () => ({ persisted: true, delivered: false }),
          }, machineId: 'context-machine', permissionHandler: { handleToolCall: async () => { throw new Error('Unexpected tool permission request'); } } },
        });
        const start = handlers.get(SESSION_RPC_METHODS.EXECUTION_RUN_START);
        if (!start || !captured.manager) throw new Error('Execution Run RPC was not registered');
        const response = await start({ intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Implement the requested change.',
          modelId: 'context-model', modelSelection: null,
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
          { signal: new AbortController().signal, callerAuthority: 'present_user' });
        if (ownerUnavailable) {
          expect(read.mock.calls).toEqual([]);
          expect(readHeader.mock.calls).toEqual([]);
          expect(response).toMatchObject({ ok: false, error: 'context_source_unavailable', details: { executionRunStart: { runCreation: 'noRunCreated' } } });
          expect(captured.manager.listPublic()).toEqual([]);
          await expect(prepareSessionMemoryInheritance({ metadata })).rejects.toMatchObject({ code: 'context_source_unavailable' });
        } else {
          expect(response).toMatchObject({ runId: expect.any(String) });
          const result = ExecutionRunStartResponseSchema.parse(response);
          const run = captured.manager.get(result.runId);
          expect(run?.instructions).toContain('Use the canonical Context owner.');
          expect(run?.instructions).not.toContain('lead-instructions');
          expect(readHeader.mock.calls.map(([, body]) => ArtifactReadBatchHttpInputV1Schema.parse(body))).toEqual([
            { artifactIds: ['lead-memory'], projection: 'headers' }, { artifactIds: ['lead-memory'] },
          ]);
        }
        // Birth preparation still returns references only; owner material is
        // unnecessary when there are no candidate inherited documents.
        await expect(prepareSessionMemoryInheritance({ metadata: { work: { memoryEnabled: false, promptStack: [
          { ...memoryEntry, id: 'session.instructions' },
        ] } } }))
          .resolves.toEqual({ memoryEnabled: false, promptStack: [] });
      } finally {
        await captured.manager?.dispose();
        read.mockRestore(); readHeader.mockRestore(); admission.mockRestore();
        vi.unstubAllEnvs(); reloadConfiguration();
        await removeTempDir(taskHome);
      }
    },
  );
  it('keeps the connected account action-required reason across the Voice Run runtime factory', async () => {
    const { ConnectedServiceSpawnProfileActionRequiredError } = await import('@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn');
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = () => { throw new ConnectedServiceSpawnProfileActionRequiredError({
      serviceId: 'happier.agent.codex/openai-codex', profileId: 'work', status: 'needs_reauth',
    }); };
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    const selection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'voice-chat' };
    let terminalError: ExecutionRunState['error'];
    try {
      await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'voice_agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          modelSelection: selection, connectedServices: null, intentInput: { commitModelSelection: selection },
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', bootstrapMode: 'none' },
        parentProvider: 'codex', sendAcp: async () => {}, streamedTranscriptSession: null, createRuntime,
        getNowMs: () => 1, budgetRegistry: null, runs, controllers, enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {}, finishRun: async (_id, patch) => { terminalError = patch.error; },
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      }).catch(() => undefined);
      await vi.waitFor(() => expect(terminalError).toMatchObject({ code: 'connected_service_credential_reconnect_required', uxDiagnostic: {
        serviceId: 'happier.agent.codex/openai-codex', profileId: 'work', retryable: false,
      } }));
    } finally { await voiceAgentManager.dispose(); }
  });

  it.each([true, false])('joins parent startup only for an omitted Voice role (explicit commit: %s)', async explicitCommit => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = vi.fn(() => createProvisioningRuntime());
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    const backendTarget = { kind: 'builtInAgent', agentId: 'codex' } as const;
    const chatSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'voice-chat' };
    const commitSelection = { ...chatSelection, modelId: 'voice-commit' };
    let releaseInstallation!: () => void;
    const installation = new Promise<void>(resolve => { releaseInstallation = resolve; });
    const startupWaits: boolean[] = [];
    const starting = startExecutionRun({
      params: { sessionId: 'parent_session_1', intent: 'voice_agent', backendTarget,
        modelSelection: chatSelection, connectedServices: null,
        ...(explicitCommit ? { intentInput: { commitModelSelection: commitSelection } } : {}),
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        bootstrapMode: 'none' },
      childSelectionContext: { lifecycle: 'attached', readAppliedParentSelection: async options => {
        startupWaits.push(options?.waitForReady === true);
        if (explicitCommit) throw new Error('Complete explicit Voice choices must never read parent startup');
        if (!options?.waitForReady) return { status: 'unavailable' };
        // Applied native parent configuration is an external runtime fact.
        await installation;
        return { status: 'applied', backendTarget, modelId: 'parent-model', connectedServices: null };
      } },
      parentProvider: 'codex', sendAcp: async () => {}, streamedTranscriptSession: null, createRuntime,
      getNowMs: () => 1, budgetRegistry: null, runs, controllers, enqueueMarkerWrite: async () => {},
      writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
      send: async () => ({ ok: true }), voiceAgentManager,
    });
    try {
      if (!explicitCommit) {
        await vi.waitFor(() => expect(startupWaits).toEqual([true]));
        expect(runs.size).toBe(0);
        releaseInstallation();
      }
      const started = await starting;
      expect(startupWaits).toEqual(explicitCommit ? [] : [true]);
      expect(runs.get(started.runId)?.voiceAgentConfig).toMatchObject({
        chatModelId: 'voice-chat', commitModelId: explicitCommit ? 'voice-commit' : 'parent-model',
      });
      expect(createRuntime).toHaveBeenCalledWith(expect.objectContaining({
        modelId: 'voice-chat', modelSelectionSource: 'explicit',
      }));
    } finally {
      releaseInstallation();
      await starting.catch(() => undefined);
      await voiceAgentManager.dispose();
    }
  });

  it.each(['brokered', 'direct'] as const)('starts admitted Team Voice roles through the runtime factory (%s)', async deliveryMode => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = vi.fn((_options: Parameters<Parameters<typeof startExecutionRun>[0]['createRuntime']>[0]) => createProvisioningRuntime());
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Voice default runtime is unused'); } });
    const teamCredentialModel = { kind: 'team_credential_provider_model' as const, resourceId: 'resource', teamId: 'team',
      expectedResourceRevision: 2, agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model', deliveryMode };
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'voice_agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          ...(deliveryMode === 'direct' ? { teamCredentialModel, chatModelId: teamCredentialModel.modelId,
            commitModelId: teamCredentialModel.modelId, intentInput: { commitTeamCredentialModel: teamCredentialModel } } : {}),
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', commitIsolation: true },
        childSelectionContext: { lifecycle: 'attached', readAppliedParentSelection: () => ({
          status: 'applied', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, modelId: 'team-model', connectedServices: null,
          teamCredentialModel,
        }) },
        parentProvider: 'codex', sendAcp: async () => {}, streamedTranscriptSession: null, createRuntime,
        getNowMs: () => 1, budgetRegistry: null, runs, controllers, enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
        send: async () => ({ ok: true }), voiceAgentManager,
      });
      await voiceAgentManager.commit({ voiceAgentId: started.runId });
      expect(runs.get(started.runId)?.voiceAgentConfig).toMatchObject({
        chatTeamCredentialModel: { resourceId: 'resource', modelId: 'team-model', deliveryMode },
        commitTeamCredentialModel: { resourceId: 'resource', modelId: 'team-model', deliveryMode },
      });
      expect(createRuntime).toHaveBeenCalledTimes(2);
      for (const [options] of createRuntime.mock.calls) expect(options).toMatchObject({
        teamCredentialModel: { resourceId: 'resource', modelId: 'team-model', deliveryMode },
      });
    } finally { await voiceAgentManager.dispose(); }
  });
  it.each(['explicit', 'inherited'] as const)(
    'reopens an attached Run with its %s model policy even when both Runs saved the same model', async modelSource => {
      const runs = new Map<string, ExecutionRunState>();
      const controllers = new Map<string, ExecutionRunController>();
      const backendTarget = { kind: 'builtInAgent' as const, agentId: 'claude' };
      const createRuntime = () => createProvisioningRuntime();
      const voiceAgentManager = new VoiceAgentManager({ createRuntime });
      try {
        const args: StartExecutionRunArgs = {
          params: { sessionId: 'parent_session_1', intent: 'delegate', backendTarget, actionRequestId: 'native-helper-start',
            ...(modelSource === 'explicit' ? { modelId: 'parent-model' } : {}),
            connectedServices: null, permissionMode: 'read_only',
            retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
          childSelectionContext: { lifecycle: 'attached', readAppliedParentSelection: () => ({
            status: 'applied', backendTarget, modelId: 'parent-model', connectedServices: null,
          }) },
          parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
          createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
          enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
          executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
        };
        const started = await startExecutionRun(args);
        const replay = await startExecutionRun(args);
        expect(started.signIn).toEqual([{ label: 'This computer’s own sign-in' }]);
        expect(replay).toMatchObject({ runId: started.runId, callId: started.callId,
          sidechainId: started.sidechainId, signIn: started.signIn });
        expect(runs.size).toBe(1);
        const state = runs.get(started.runId);
        if (!state) throw new Error('Start did not produce the retained Run');
        const record = RetainedExecutionRunRecordSchema.parse(JSON.parse(JSON.stringify({
          ownerPid: 123, state: projectRetainedExecutionRunState(state),
        })));
        expect(record.state.signIn).toEqual(started.signIn);
        expect(record.state.launch).toMatchObject({
          modelId: 'parent-model', selectionSource: 'explicit', connectedServicesSelection: null,
        });
        expect(resolveExecutionRunResumeBackendOptions({ run: record.state })).toMatchObject({
          modelId: 'parent-model', modelSelectionSource: modelSource,
        });
      } finally {
        await Promise.all([...controllers.values()].flatMap(controller =>
          controller.kind === 'backend' ? [controller.backend.dispose()] : []));
        await voiceAgentManager.dispose();
      }
    },
  );

  it('admits an attached child from applied parent route and retains it independently of later parent changes', async () => {
    const markerDirectory = await mkdtemp(join(tmpdir(), 'happier-child-summary-'));
    vi.stubEnv('HAPPIER_HOME_DIR', markerDirectory);
    reloadConfiguration();
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = () => createProvisioningRuntime();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    const applied = {
      status: 'applied' as const,
      backendTarget: { kind: 'builtInAgent' as const, agentId: 'claude' },
      modelId: 'parent-model',
      modelSelection: ProviderBoundModelRefSchema.parse({ agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: 'parent-provider', modelId: 'parent-model' }),
      connectedServices: null,
    };
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'delegate', backendTarget: applied.backendTarget,
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
        childSelectionContext: { lifecycle: 'attached', readAppliedParentSelection: () => applied },
        parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite: async (_runId, write) => write(), writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      const retained = projectRetainedExecutionRunState(runs.get(started.runId)!);
      applied.modelId = 'later-parent-model';
      applied.modelSelection = ProviderBoundModelRefSchema.parse({ ...applied.modelSelection, providerConnectionId: 'later-parent-provider', modelId: 'later-parent-model' });
      expect(retained.launch).toMatchObject({
        modelId: 'parent-model', selectionSource: 'inherited', connectedServicesSelection: null,
        modelSelection: { providerConnectionId: 'parent-provider', modelId: 'parent-model' },
      });
      expect(projectExecutionRunPublicState(runs.get(started.runId)!)).toMatchObject({
        resolvedSelection: { source: 'inherited', modelId: 'parent-model', modelSelection: { providerConnectionId: 'parent-provider' } },
      });
      const resolvedSelection = projectExecutionRunPublicState(runs.get(started.runId)!).resolvedSelection;
      expect.soft((await listExecutionRunMarkers()).find((marker) => marker.runId === started.runId))
        .toHaveProperty('resolvedSelection', resolvedSelection);
      await finishExecutionRun({ runId: started.runId, next: { status: 'succeeded', finishedAtMs: 2 },
        toolResult: { output: 'complete' }, runs, controllers, budgetRegistry: null, parentProvider: 'claude',
        sendAcp: async () => {}, enqueueMarkerWrite: async (_runId, write) => write(), terminalMarkerWritePromises: new Map() });
      expect((await listExecutionRunMarkers()).find((marker) => marker.runId === started.runId))
        .toMatchObject({ status: 'succeeded', resolvedSelection });
    } finally {
      await Promise.all([...controllers.values()].flatMap((controller) => controller.kind === 'backend' ? [controller.backend.dispose()] : []));
      await voiceAgentManager.dispose();
      vi.unstubAllEnvs();
      reloadConfiguration();
      await removeTempDir(markerDirectory);
    }
  });

  it.each([
    { name: 'the Session’s, when it takes the Session’s model', params: {}, effort: 'low' },
    { name: 'its own, when the start names one', params: { sessionConfigOptionOverrides: {
      v: 1 as const, updatedAt: 2, overrides: { reasoning_effort: { updatedAt: 2, value: 'high' } } } }, effort: 'high' },
    { name: 'none, when the start names a model', params: { modelId: 'other-model' }, effort: undefined },
  ])('starts and keeps an attached Run on this effort: $name', async ({ params, effort }) => {
    const backendTarget = { kind: 'builtInAgent' as const, agentId: 'claude' };
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = vi.fn((_options: Parameters<Parameters<typeof startExecutionRun>[0]['createRuntime']>[0]) => createProvisioningRuntime());
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Voice is unused'); } });
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'delegate', backendTarget, ...params,
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
        childSelectionContext: { lifecycle: 'attached', readAppliedParentSelection: () => ({
          status: 'applied', backendTarget, modelId: 'parent-model', connectedServices: null,
          reasoningEffort: { optionId: 'reasoning_effort', value: 'low' },
        }) },
        parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect(started.requestedConfiguration?.reasoningEffort).toBe(effort);
      expect(createRuntime.mock.calls.at(-1)?.[0].sessionConfigOptionOverrides?.overrides.reasoning_effort?.value).toBe(effort);
      const retained = projectRetainedExecutionRunState(runs.get(started.runId)!);
      expect(retained.launch?.sessionConfigOptionOverrides?.overrides.reasoning_effort?.value).toBe(effort);
    } finally {
      await Promise.all([...controllers.values()].flatMap(controller => controller.kind === 'backend' ? [controller.backend.dispose()] : []));
      await voiceAgentManager.dispose();
    }
  });

  it('starts an Account-default child without asking its parent for credential custody', async () => {
    const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
    const accountDefault = { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: null, modelId: 'account-default' };
    const readAppliedParentSelection = vi.fn(() => ({ status: 'unavailable', reason: 'direct_custody' } as const));
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const createRuntime = () => createProvisioningRuntime();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'delegate', backendTarget, childSelection: 'agentDefault',
          accountSettings: accountSettingsParse({ providerDefaultModelSelectionsByAgentTargetKeyV1: {
            [accountDefault.agentTargetKey]: { v: 1, updatedAt: 1, ref: accountDefault },
          } }),
          permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
        childSelectionContext: { lifecycle: 'attached', readAppliedParentSelection },
        parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect(readAppliedParentSelection).not.toHaveBeenCalled();
      expect(started.resolvedSelection).toMatchObject({ source: 'explicit', modelSelection: accountDefault });
    } finally {
      await Promise.all([...controllers.values()].flatMap(controller => controller.kind === 'backend' ? [controller.backend.dispose()] : []));
      await voiceAgentManager.dispose();
    }
  });

  it('refuses attached omission when applied parent state is unavailable before creating or materializing a run', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    try {
      await expect(startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
        childSelectionContext: { lifecycle: 'attached', readAppliedParentSelection: () => ({ status: 'unavailable' }) },
        parentProvider: 'claude', sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => { throw new Error('Materialization reached'); }, getNowMs: () => 1, budgetRegistry: null,
        runs, controllers: new Map(), enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {},
        finishRun: async () => {}, executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      })).rejects.toMatchObject({ code: 'execution_run_parent_selection_unavailable' });
      expect(runs.size).toBe(0);
    } finally { await voiceAgentManager.dispose(); }
  });
  it.each(['ephemeral', 'resumable'] as const)('publishes provisioning, idle, active and resumed work for a %s backend handle', async (retentionPolicy) => {
    let releaseProvision!: () => void;
    let releaseTurn!: () => void;
    const provisionGate = new Promise<void>((resolve) => { releaseProvision = resolve; });
    const turnGate = new Promise<void>((resolve) => { releaseTurn = resolve; });
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const publicStates: Array<Readonly<{ status: string; turnInFlight?: boolean }>> = [];
    const runtimes: TestExecutionRunHostRuntime[] = [];
    const createRuntime = () => {
      const runtime = createTestExecutionRunHostRuntime({
        replayResumeSupported: true, providerSessionId: 'retained-vendor-session',
        onProvisionRuntime: async (options) => { if (!options?.resumeRuntimeId) await provisionGate; },
        onWaitForTurnCompletion: async () => { await turnGate; },
      });
      runtimes.push(runtime);
      return runtime;
    };
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });
    const common = {
      parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
      createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers,
      writeActivityMarker: async () => {},
      onPublicStateUpdated: (id: string) => publicStates.push(projectExecutionRunPublicState(runs.get(id)!, controllers.get(id) ?? null)),
    };
    try {
      const started = await startExecutionRun({ ...common,
        params: { sessionId: 'parent_session_1', intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          permissionMode: 'read_only', retentionPolicy, runClass: 'long_lived', ioMode: 'streaming' },
        enqueueMarkerWrite: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
        send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect.soft(projectExecutionRunPublicState(runs.get(started.runId)!, controllers.get(started.runId))).not.toHaveProperty('turnInFlight');
      releaseProvision();
      const controller = controllers.get(started.runId);
      if (controller?.kind !== 'backend') throw new Error('Expected backend controller');
      await controller.provisioningPromise;
      expect(publicStates.at(-1)).toMatchObject({ status: 'running', turnInFlight: false });
      expect(await sendBackendLongLivedRun({ ...common, runId: started.runId, params: { message: 'continue' },
        maxTurns: null, finishRun: async () => {} })).toEqual({ ok: true });
      expect.soft(publicStates.at(-1)).toMatchObject({ status: 'running', turnInFlight: true });
      releaseTurn();
      await vi.waitFor(() => expect(publicStates.at(-1)).toMatchObject({ status: 'running', turnInFlight: false }));
      expect(runs.get(started.runId)?.status).toBe('running');
      expect(await stopExecutionRun({ runId: started.runId, runs, controllers, getNowMs: common.getNowMs, voiceAgentManager,
        finishRun: async (id, next) => { runs.set(id, { ...runs.get(id)!, ...next }); },
        onPublicStateUpdated: common.onPublicStateUpdated })).toEqual({ ok: true, status: 'cancelled' });
      expect(publicStates.at(-1)?.status).toBe('cancelled');
      if (retentionPolicy === 'resumable') {
        expect(await resumeBackendControllerForResumableRun({ ...common, runId: started.runId,
          run: runs.get(started.runId)!, requireReplayCapture: true })).toEqual({ ok: true });
        expect(publicStates.at(-1)).toMatchObject({ status: 'running', turnInFlight: false });
      }
    } finally {
      releaseProvision(); releaseTurn(); await Promise.all(runtimes.map((runtime) => runtime.dispose())); await voiceAgentManager.dispose();
    }
  });

  it('retains an admitted Workflow origin through host loss and public terminal observation', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const workflowScope = { actionRequestId: 'origin-workflow/invocation-1/0', invocationId: 'invocation-1',
      sessions: [{ serverId: 'home', sessionId: 'parent_session_1' }] };
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    try {
      const started = await startExecutionRun({
        params: { sessionId: 'parent_session_1', workflowRunId: 'origin-workflow', workflowScope, intent: 'task',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Continue.',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => createProvisioningRuntime(), getNowMs: () => 1, budgetRegistry: null,
        runs, controllers, enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {},
        finishRun: async () => {}, executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      const retained = projectRetainedExecutionRunState(runs.get(started.runId)!);
      expect(controllers.get(started.runId)).toMatchObject({ workflowRunId: 'origin-workflow', workflowScope });
      expect(retained).not.toHaveProperty('workflowScope');
      const terminal = projectExecutionRunHostLoss({ ownerPid: 1, state: retained }, 2);
      expect(projectExecutionRunPublicState(terminal.state)).toMatchObject({
        runId: started.runId, status: 'failed', originWorkflowRunId: 'origin-workflow',
      });
      expect(projectExecutionRunPublicState(terminal.state)).not.toHaveProperty('workflowScope');
    } finally { await voiceAgentManager.dispose(); }
  });

  it('reopens two detached Runs at the same Machine directory with their own admitted Projects', () => withTempDir('happier-run-project-restore-', async home => {
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    const cwd = join(home, 'shared-checkout');
    const sourceRef = { serverId: 'home', sourceId: 'same-saved-source' };
    const requester = { serverId: sourceRef.serverId, accountId: 'requester', machineId: 'same-machine', installationId: 'installation' };
    const projectContexts = ['project-one', 'project-two'].map(projectKey => ({
      projectRef: { serverId: sourceRef.serverId, projectKey },
      sourceRef,
    }));
    try {
      const runIds: string[] = [];
      for (const projectContext of projectContexts) {
        const started = await startExecutionRun({
          params: { sessionId: null, cwd, projectContext, intent: 'agent',
            requesterWorkAttributionV1: requester,
            backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Continue.',
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
          parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
          createRuntime: () => createProvisioningRuntime(), getNowMs: () => 1, budgetRegistry: null,
          runs, controllers, enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {},
          finishRun: async () => {}, executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
        });
        await retainExecutionRunState(runs.get(started.runId)!);
        runIds.push(started.runId);
      }
      runs.clear();
      const restored = await Promise.all(runIds.map(async id => {
        const record = await readRetainedExecutionRunRecord(id);
        expect(record?.requesterWorkAttributionV1).toEqual(requester);
        return resolveExecutionRunResumeBackendOptions({ run: record?.state ?? null });
      }));
      expect(restored).toMatchObject(projectContexts.map(projectContext => ({ projectContext, start: { cwd } })));
    } finally {
      await voiceAgentManager.dispose();
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  }));

  it.each(['unavailable', 'ready'] as const)('refuses a role start without an admitted snapshot before creating a run (Account %s)', async accountAuthority => {
    const previous = getActiveAccountSettingsSnapshot();
    clearActiveAccountSettingsSnapshot();
    if (accountAuthority === 'ready') publishEmptyAccountRoleOverrides();
    const runs = new Map<string, ExecutionRunState>();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    try {
      await expect(startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'task', roleId: 'second_opinion',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Assess this change.',
          accountSettings: {}, permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => { throw new Error('Runtime must not be reached before admission'); },
        getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      })).rejects.toMatchObject({ code: 'account_role_overrides_unavailable',
        details: { reason: 'source-unavailable', executionRunStart: { runCreation: 'noRunCreated' } } });
      expect(runs.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
      if (previous) setActiveAccountSettingsSnapshot(previous); else clearActiveAccountSettingsSnapshot();
    }
  });

  it.each([
    ['guest', { code: 'account_role_overrides_unavailable', details: { reason: 'credentials-unavailable', executionRunStart: { runCreation: 'noRunCreated' } } }],
    // Past the Role owner: the next check refuses an explicit Role without its start context.
    ['owner', { code: 'target_unavailable', details: { executionRunStart: { refusal: { code: 'agent_start_context_unavailable' } } } }],
  ])('uses the protected Session\'s admitted Role overrides only for their own Account (requester %s)', async (requesterAccountId, refusal) => {
    const runs = new Map<string, ExecutionRunState>();
    const demands: string[] = [];
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    try {
      await expect(startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'task', roleId: 'second_opinion',
          requesterWorkAttributionV1: { serverId: 'home', accountId: requesterAccountId, machineId: 'machine', installationId: 'installation' },
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Review the change.',
          accountSettings: {}, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
        runtimeAccountId: 'owner',
        resolveAccountSettingsSnapshot: Object.assign(async () => null, {
          readOperationContext: () => null,
          readAdmittedFacts: async (demand: { kind: string }) => {
            demands.push(demand.kind);
            return { kind: 'role_overrides' as const, accountId: 'owner', overrides: { status: 'ready' as const, overrides: {
              reviewer: { roleId: 'reviewer', instructionsOverride: [
                { kind: 'inline' as const, id: 'owner-reviewer', scope: 'session' as const, text: 'Owner-only reviewer instructions.' },
              ] },
            } } };
          },
        }),
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => { throw new Error('Runtime must not be reached before admission'); },
        getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      })).rejects.toMatchObject(refusal);
      // The demand is answered for the owner, so only the Account check separates the two.
      expect(demands).toEqual(['role_overrides']);
      expect(runs.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  const noRoles = { changes: { status: 'ready' as const, overrides: {} }, own: { status: 'ready' as const, entries: [] }, leftOut: [] };
  const guideReviewer = { roleId: 'second_opinion', name: 'Second opinion', reason: 'library_document' as const };
  it.each([
    ['brought their Roles', noRoles, { code: 'target_unavailable', details: { executionRunStart: { refusal: { code: 'agent_start_context_unavailable' } } } }],
    ['had to leave this Role out', { ...noRoles, leftOut: [guideReviewer] },
      { code: 'role_target_unavailable', details: { roleLeftOut: guideReviewer, executionRunStart: { runCreation: 'noRunCreated' } } }],
    ['could not read their Roles', { ...noRoles, changes: { status: 'unavailable' as const } }, { code: 'account_role_overrides_unavailable' }],
    ['says nothing about Roles', undefined, { code: 'account_role_overrides_unavailable' }],
  ])('uses only the Roles a guest\'s Workflow holds, never this computer\'s own (their start %s)', async (_label, roles, refusal) => {
    const runs = new Map<string, ExecutionRunState>();
    const attribution = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
    const birth = { runDataKey: 'unused', dataEncryptionKey: 'unused', ...(roles ? { roles } : {}) };
    const bootstrap = { attribution, credentials: bindHeldWorkflowRun({ token: 'guest-token', encryption: null }, { runId: 'guest-workflow', birth } as never) };
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    try {
      await expect(startExecutionRun({
        params: { sessionId: null, intent: 'task', roleId: 'second_opinion', requesterWorkAttributionV1: attribution,
          projectLaunchContext: { requester: { bootstrap } } as never,
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Review the change.',
          accountSettings: {}, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
        runtimeAccountId: 'owner',
        resolveAccountSettingsSnapshot: Object.assign(async () => null, { readOperationContext: () => null,
          readAdmittedFacts: async () => { throw new Error('must not ask for this computer\'s Roles'); } }),
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => { throw new Error('Runtime must not be reached before admission'); },
        getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      })).rejects.toMatchObject(refusal);
      expect(runs.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it.each(['attached guest', 'held Workflow', 'sealed Preset', 'readable Settings'] as const)('explains an unavailable Saved Secret for %s', async origin => {
    const attribution = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
    const workflow = origin === 'held Workflow';
    const sealed = origin === 'sealed Preset';
    const settingsWithheld = origin !== 'readable Settings' && !sealed;
    const runs = new Map<string, ExecutionRunState>();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Unused Voice boundary'); } });
    try {
      const started = startExecutionRun({
        params: {
          sessionId: workflow || sealed ? null : 'session_1', intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          instructions: 'Use the selected key.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'request_response',
          ...(workflow ? { requesterWorkAttributionV1: attribution,
            projectLaunchContext: { requester: { bootstrap: { attribution, settingsWithheld: true } } } as never,
          } : {}),
          accountSettings: projectProtectedSessionRunSettings({ settings: accountSettingsParse({}),
            ...(origin === 'attached guest' ? { settingsWithheld: true } : {}) }),
          ...(!sealed ? { secretReferenceOverlay: { v: 1, bindings: { ANTHROPIC_API_KEY: { ref: 'happier:shared-secret:v1:selected-key', revision: 1 } } } } : {}),
        },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: createProvisioningRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
        admitSecretReferenceOverlay: async () => {
          throw attachLaunchSecretReferenceOverlayProviderError(workflow
            ? new SavedSecretOperationAdmissionError({ reason: 'reference_unavailable', reference: 'selected-key' })
            : new LaunchSecretReferenceOverlayError('reference_unavailable', 'launch'));
        },
      });
      if (settingsWithheld) {
        await expect(started).rejects.toMatchObject({
          errorCode: 'requester_account_material_unavailable', effectAttempted: false,
          details: { executionRunStart: { runCreation: 'noRunCreated' } },
          failureCause: { phase: 'requester.settings', nativeErrorReason: 'requester_settings_withheld' },
        });
      } else {
        await expect(started).rejects.toMatchObject({
          code: 'provider_secret_unavailable', details: { providerError: { action: 'retry' } },
        });
      }
      expect(runs.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it.each(['ready', 'unavailable'] as const)('takes a guest\'s changed Reviewer from their Workflow\'s start, not from the stand-in Settings (changes %s)', async status => {
    const runs = new Map<string, ExecutionRunState>();
    const attribution = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
    const roles = { ...noRoles, changes: status === 'ready' ? { status, overrides: {
      reviewer: { roleId: 'reviewer', instructionsOverride: roleInstructionsFromTextV1('Check the guest\'s own release rules.') } } } : { status } };
    const credentials = bindHeldWorkflowRun({ token: 'guest-token', encryption: null },
      { runId: 'guest-workflow', birth: { runDataKey: 'unused', dataEncryptionKey: 'unused', roles } } as never);
    const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials, settingsWithheld: true,
      snapshot: createWithheldRequesterAccountSettings(credentials, 0), serverHttpBaseUrl: 'http://home.test', isCurrent: async () => true });
    // The Home has no Role rows for this guest: with closed Settings that reads like "changed nothing".
    const read = vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: String(url).endsWith('/v1/account/encryption')
      ? { mode: 'e2ee', updatedAt: 1 } : { status: 'listed', rows: [] } }));
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    try {
      const started = startExecutionRun({
        params: { sessionId: null, intent: 'review', requesterWorkAttributionV1: attribution,
          projectLaunchContext: { requester: { bootstrap: { attribution, credentials, serverHttpBaseUrl: 'http://home.test', settingsWithheld: true, savedSecretOperationContext } } } as never,
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelId: readOfferedSummaryModelId(), modelSelection: null,
          instructions: 'Review the change.', accountSettings: {}, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'request_response' },
        runtimeAccountId: 'owner', parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: createProvisioningRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      if (status === 'ready') expect(runs.get((await started).runId)?.instructions).toContain('Check the guest\'s own release rules.');
      else await expect(started).rejects.toMatchObject({ code: 'account_role_overrides_unavailable' });
      expect(runs.size).toBe(status === 'ready' ? 1 : 0);
    } finally {
      read.mockRestore();
      await voiceAgentManager.dispose();
    }
  });

  it.each([
    ['requester_admitted_facts_unavailable', 'authority-not-confirmed'],
    ['ECONNRESET', 'unreachable'],
    ['aborted', null],
  ] as const)('keeps the cause when the protected Role overrides demand fails (%s)', async (code, reason) => {
    const runs = new Map<string, ExecutionRunState>();
    const abort = new AbortController();
    const failure = Object.assign(new Error('Demand failed'), { code });
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    try {
      const started = startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'task', roleId: 'second_opinion', signal: abort.signal,
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Assess this change.',
          accountSettings: {}, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' },
        resolveAccountSettingsSnapshot: Object.assign(async () => null, {
          readOperationContext: () => null,
          readAdmittedFacts: async () => {
            if (reason === null) abort.abort();
            throw failure;
          },
        }),
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: () => { throw new Error('Runtime must not be reached before admission'); },
        getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
        executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
      });
      await expect(started).rejects.toMatchObject(reason === null ? { message: 'Demand failed', code }
        : { code: 'account_role_overrides_unavailable', details: { reason, executionRunStart: { runCreation: 'noRunCreated' } } });
      expect(runs.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('starts Second opinion with its canonical role plan, read-only ceiling and strict verdict contract', async () => {
    const role = resolveRoleSelectionV1({ roleId: 'second_opinion', defaultEngine: { agentTargetKey: 'agent:happier.agent.codex/codex' } });
    if (!role.ok) throw new Error('Fixture role must resolve');
    const runs = new Map<string, ExecutionRunState>();
    const createRuntime = vi.fn<StartExecutionRunArgs['createRuntime']>(() => createProvisioningRuntime());
    const executeBoundedRun = vi.fn<StartExecutionRunArgs['executeBoundedRun']>(async () => {});
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('unused'); } });
    const scmDirectories: string[] = [];
    try {
      // The incumbent SCM process port is the OS boundary; all Role preparation stays real.
      const started = await runWithScmCommandRunner(async input => {
        scmDirectories.push(input.cwd);
        return { success: false, stdout: '', stderr: 'Not a repository', exitCode: 1 };
      }, () => runAddedHostedSession({ environment: {}, workingDirectory: tmpdir(), end: () => {} }, () => startExecutionRun({
        params: { sessionId: 'parent_session_1', intent: 'task', roleId: 'second_opinion', resolvedRole: role.selection,
          promptCredentials: { token: 'synthetic-account-token', encryption: null },
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID }, instructions: 'Assess this change.',
          accountSettings: {}, permissionMode: 'yolo', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' },
        resolveAccountSettingsSnapshot: async () => { throw new Error('An accepted Role must not demand later Account authority'); },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime, getNowMs: () => 1, budgetRegistry: null, runs, controllers: new Map(),
        enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun,
        send: async () => ({ ok: true }), voiceAgentManager,
      })));
      expect(scmDirectories).toEqual([tmpdir(), tmpdir()]);
      const run = runs.get(started.runId)!;
      expect(run.instructions).toContain(readRoleInlineInstructionsV1(BUILT_IN_ROLES_V1.second_opinion.instructions));
      expect(run.instructions).toContain('<happier_role');
      expect(run.instructions.match(/<happier_role\b/g)).toHaveLength(1);
      expect(run.instructions).not.toContain('session.update.post');
      expect(run.instructions).toContain('Assess this change.');
      expect(run.intentInput).toMatchObject({ input: { question: 'Assess this change.', changeFingerprint: null,
        diff: null, diffUnavailable: 'scm_unavailable', transcriptPointer: { sessionId: 'parent_session_1' } } });
      await vi.waitFor(() => expect(createRuntime.mock.calls[0]?.[0]).toMatchObject({ workspaceWrites: 'deny' }));
      expect(createRuntime.mock.calls[0]?.[0].start).not.toHaveProperty('promptCredentials');
      expect(createRuntime.mock.calls[0]?.[0].start).not.toHaveProperty('resolvedRole');
      await vi.waitFor(() => expect(executeBoundedRun.mock.calls[0]?.[0].params).toBeDefined());
      expect(executeBoundedRun.mock.calls[0]?.[0].params).not.toHaveProperty('promptCredentials');
      const start = { ...run, instructions: run.instructions, backendTarget: run.backendTarget, startedAtMs: 1 };
      const verdict = { verdict: 'uncertain', confidence: 0.6, risks: [{ title: 'Untested path', severity: 'high', evidence: 'Missing integration check' }], missingEvidence: ['Runtime check'], nextStep: 'Validate' };
      expect(TaskProfile.onBoundedComplete({ start, rawText: JSON.stringify(verdict), finishedAtMs: 2 }))
        .toMatchObject({ status: 'succeeded', toolResultOutput: verdict });
      expect(TaskProfile.onBoundedComplete({ start, rawText: '{"verdict":"agree"}', finishedAtMs: 2 }))
        .toMatchObject({ status: 'failed' });
    } finally { await voiceAgentManager.dispose(); }
  });

  it.each([
    ['review', 'bounded', undefined, true, undefined],
    ['plan', 'bounded', undefined, true, undefined],
    ['delegate', 'bounded', undefined, true, undefined],
    ['agent', 'long_lived', undefined, false, undefined],
    ['delegate', 'long_lived', undefined, false, undefined],
    ['review', 'bounded', false, false, undefined],
    ['agent', 'long_lived', true, true, undefined],
    ['agent', 'long_lived', undefined, true, 'starter-run'],
    ['agent', 'long_lived', false, false, 'starter-run'],
  ] as const)('resolves report defaults for %s/%s with override %s to %s (starter %s)', async (intent, runClass, notifyParentOnCompletion, expected, workerUpdateParentRunId) => {
    const runs = new Map<string, ExecutionRunState>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => { throw new Error('voice runtime is unused'); },
    });
    try {
      const result = await startExecutionRun({
        params: {
          sessionId: 'parent_session_1', intent, runClass, notifyParentOnCompletion, workerUpdateParentRunId,
          backendTarget: { kind: 'builtInAgent', agentId: intent === 'review' ? 'claude' : TEST_BACKEND_ID },
          ...(intent === 'review' ? { resolvedRole: admittedReviewerRole(), modelId: readOfferedSummaryModelId(), modelSelection: null } : {}),
          instructions: '', permissionMode: 'read_only', retentionPolicy: 'resumable', ioMode: 'request_response',
          accountSettings: { executionRunsNotifyParentOnCompletionDefault: false },
        },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        createRuntime: createProvisioningRuntime, getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null, runs, controllers: new Map(), enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
        send: async () => ({ ok: true }), voiceAgentManager,
      });
      expect(runs.get(result.runId)?.notifyParentOnCompletion).toBe(expected);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('keeps admitted absolute depth and never derives depth from caller-supplied parent refs', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => { throw new Error('voice runtime is unused'); },
    });
    const args = {
      params: {
        sessionId: null,
        intent: 'agent' as const,
        backendTarget: { kind: 'builtInAgent' as const, agentId: TEST_BACKEND_ID },
        instructions: '',
        permissionMode: 'read_only',
        retentionPolicy: 'resumable' as const,
        runClass: 'long_lived' as const,
        ioMode: 'request_response' as const,
        workDepth: 4,
      },
      parentProvider: TEST_BACKEND_ID,
      sendAcp: async () => {},
      streamedTranscriptSession: null,
      createRuntime: () => createProvisioningRuntime(),
      getNowMs: () => 1_700_000_000_000,
      budgetRegistry: null,
      runs,
      controllers,
      enqueueMarkerWrite: async () => {},
      writeActivityMarker: async () => {},
      finishRun: async () => { throw new Error('empty initial input does not settle the run'); },
      executeBoundedRun: async () => { throw new Error('long-lived creation does not execute a bounded run'); },
      send: async () => { throw new Error('empty initial input does not send a prompt'); },
      voiceAgentManager,
    } satisfies StartExecutionRunArgs;
    try {
      const admitted = await startExecutionRun(args);
      expect(runs.get(admitted.runId)?.depth).toBe(4);
      const human = await startExecutionRun({
        ...args,
        params: { ...args.params, workDepth: undefined, parentRunId: admitted.runId, parentCallId: admitted.callId },
      });
      expect(runs.get(human.runId)?.depth).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it.each([
    SESSION_RPC_METHODS.EXECUTION_RUN_START,
    SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START,
  ])('ignores caller retry identity through the registered %s Action/RPC path', async method => {
    vi.stubEnv('HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED', '1');
    const sessionId = `public-run-identity-${method}`;
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' });
    const captured: { manager?: ExecutionRunHostBridge } = {};
    // Only daemon admission and native Agent execution are replaced. Registration,
    // both public schemas, the Action executor and Run allocation remain real.
    const admission = vi.spyOn(daemonControlHttp, 'daemonPost').mockResolvedValue({ admitted: true });
    const registration = registerExecutionRunRpcHandlers(rpc, {
      sessionId, cwd: tmpdir(), parentProvider: TEST_BACKEND_ID, sendAcp: async () => {},
      resolveRunReportPolicy: async () => ({ preset: 'important' }),
      resolveAccountSettings: async () => ({}),
      executionRunProfileCatalog: buildExecutionRunProfileCatalog(),
      onManagerCreated: manager => { captured.manager = manager; },
    });
    const start = async (instructions: string, actionRequestId: string) => {
      const input = {
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions, modelSelection: null, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
        actionRequestId: 'caller-selected-host-key',
      };
      const response = await rpc.invokeLocal(method,
        method === SESSION_RPC_METHODS.EXECUTION_RUN_START ? input : { start: input }, {
          signal: new AbortController().signal,
          localActionContext: { authority: 'present_user', actionRequestId },
        });
      return ExecutionRunStartResponseSchema.parse(response);
    };
    try {
      const first = await start('First execution.', 'public-action-1');
      const second = await start('Second execution.', 'public-action-2');
      expect(first.createdByRequest).toBe(true);
      expect(second.createdByRequest).toBe(true);
      expect(second.runId).not.toBe(first.runId);
      expect(second.callId).not.toBe(first.callId);
      expect(captured.manager?.get(first.runId)?.instructions).toBe('First execution.');
      expect(captured.manager?.get(second.runId)?.instructions).toBe('Second execution.');
    } finally {
      registration.dispose();
      await captured.manager?.dispose();
      admission.mockRestore();
    }
  });

  it.each(['sequential', 'overlapping'] as const)('rejoins %s starts for one host-stamped Action request without repeating start effects', async timing => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const runtime = createProvisioningRuntime();
    const createRuntime = vi.fn<StartExecutionRunArgs['createRuntime']>(() => runtime);
    const enqueueMarkerWrite = vi.fn(async () => { releaseFinalAdmission(); });
    const saveAndTakeTask = vi.fn(async () => {});
    const sendAcp = vi.fn(async () => {});
    const send = vi.fn(async () => ({ ok: true as const }));
    const recoverRetainedRun = vi.fn(async () => {});
    const occurrences: ExecutionRunController[] = [];
    let admissionCalls = 0;
    let releaseFinalAdmission!: () => void;
    const finalAdmission = new Promise<void>(resolve => { releaseFinalAdmission = resolve; });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by agent runs');
      },
    });
    const args: StartExecutionRunArgs & {
      recoverRetainedRun: (runId: string) => Promise<void>;
    } = {
      params: {
        sessionId: null,
        actionRequestId: 'workflow-input-v2:stable:execution-run-start',
        allowedTools: ['mcp__wilson-brief__*'],
        unlistedTools: 'deny' as const,
        intent: 'agent' as const,
        backendTarget: { kind: 'builtInAgent' as const, agentId: TEST_BACKEND_ID },
        instructions: 'Implement once.',
        permissionMode: 'read_only',
        retentionPolicy: 'resumable' as const,
        runClass: 'long_lived' as const,
        ioMode: 'request_response' as const,
      },
      parentProvider: TEST_BACKEND_ID,
      sendAcp,
      streamedTranscriptSession: null,
      createRuntime,
      getNowMs: () => 1_700_000_000_000,
      budgetRegistry: null,
      runs,
      controllers,
      enqueueMarkerWrite,
      writeActivityMarker: async () => {},
      finishRun: async () => {},
      executeBoundedRun: async () => {},
      send,
      voiceAgentManager,
      recoverRetainedRun,
      registerRunOccurrence: ({ controller }) => { occurrences.push(controller); return () => {}; },
      saveAndTakeTask,
      admitStart: async () => {
        if (timing !== 'overlapping') return;
        admissionCalls += 1;
        if (admissionCalls === 3) await finalAdmission;
      },
    } satisfies StartExecutionRunArgs;

    try {
      const [first, second] = timing === 'overlapping'
        ? await Promise.all([startExecutionRun(args), startExecutionRun(args)])
        : [await startExecutionRun(args), await startExecutionRun(args)];
      await Promise.all(occurrences.map(controller => controller.kind === 'backend' ? controller.provisioningPromise : undefined));

      const fresh = [first, second].filter(result => result.createdByRequest);
      expect(fresh).toHaveLength(1);
      const { createdByRequest: _createdByRequest, ...replayReceipt } = fresh[0]!;
      expect([first, second].find(result => !result.createdByRequest)).toEqual(replayReceipt);
      expect(first.runId).toMatch(/^run_request_/);
      expect(runs.size).toBe(1);
      expect(saveAndTakeTask).toHaveBeenCalledExactlyOnceWith(first.runId);
      expect(controllers.size).toBe(1);
      expect(occurrences).toHaveLength(1);
      expect(runs.get(first.runId)).toMatchObject({ callId: first.callId, sidechainId: first.sidechainId });
      expect(projectRetainedExecutionRunState(runs.get(first.runId)!).launch)
        .toMatchObject({ allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny' });
      expect(createRuntime.mock.calls[0]?.[0]).toMatchObject({ start: {
        allowedTools: ['mcp__wilson-brief__*'], unlistedTools: 'deny',
      } });
      expect(createRuntime).toHaveBeenCalledTimes(1);
      expect(enqueueMarkerWrite).toHaveBeenCalledTimes(1);
      expect(sendAcp).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledTimes(1);
      expect(recoverRetainedRun).toHaveBeenCalledTimes(2);
      expect(recoverRetainedRun).toHaveBeenNthCalledWith(1, first.runId);
      expect(recoverRetainedRun).toHaveBeenNthCalledWith(2, first.runId);
    } finally {
      releaseFinalAdmission();
      await runtime.dispose();
      await voiceAgentManager.dispose();
    }
  });

  it('rejects failed Saved Secret admission before every Run creation effect', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const enqueueMarkerWrite = vi.fn(async () => {});
    const sendAcp = vi.fn(async () => {});
    const createRuntime = vi.fn(() => createProvisioningRuntime());
    const onPublicStateUpdated = vi.fn();
    const finishRun = vi.fn(async () => {});
    const budgetRegistry = new ExecutionBudgetRegistry();
    let preparing!: () => void;
    let releasePreparation!: () => void;
    const enteredPreparation = new Promise<void>(resolve => { preparing = resolve; });
    const preparation = new Promise<void>(resolve => { releasePreparation = resolve; });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by delegate runs');
      },
    });

    try {
      const rejected = expect(startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          instructions: 'Use the selected shared credential.',
          secretReferenceOverlay: {
            v: 1,
            bindings: {
              ANTHROPIC_API_KEY: {
                ref: 'happier:shared-secret:v1:shared-key',
                revision: 6,
              },
            },
          },
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp,
        streamedTranscriptSession: null,
        createRuntime,
        admitSecretReferenceOverlay: async () => {
          // The Saved Secret service is the credential/network boundary; all
          // admission and budget custody beneath it remains the real owner.
          preparing();
          await preparation;
          throw Object.assign(new Error('Saved Secret reference changed'), {
            code: 'provider_binding_changed',
          });
        },
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry,
        runs,
        controllers,
        enqueueMarkerWrite,
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
        onPublicStateUpdated,
      })).rejects.toMatchObject({
        code: 'provider_binding_changed',
        details: {
          executionRunStart: { v: 1, runCreation: 'noRunCreated' },
        },
      });

      await enteredPreparation;
      expect(runs.size).toBe(0);
      expect(budgetRegistry.getLiveWorkProducer().read()).toMatchObject({ items: [{ category: 'execution_run', state: 'active' }] });
      expect(budgetRegistry.getInFlightSnapshot()).toEqual({ executionRuns: 0, oneShotTasks: 0 });
      releasePreparation();
      await rejected;
      expect(budgetRegistry.getLiveWorkProducer().read()).toEqual({ coverage: 'complete', items: [] });

      expect(runs.size).toBe(0);
      expect(controllers.size).toBe(0);
      expect(enqueueMarkerWrite).not.toHaveBeenCalled();
      expect(sendAcp).not.toHaveBeenCalled();
      expect(createRuntime).not.toHaveBeenCalled();
      expect(onPublicStateUpdated).not.toHaveBeenCalled();
      expect(finishRun).not.toHaveBeenCalled();
    } finally {
      releasePreparation();
      await voiceAgentManager.dispose();
    }
  });

  it('preserves canonical Voice lifecycle fields when Voice supplies its runtime-specific start override', async () => {
    const runtime = createProvisioningRuntime();
    const createRuntime = vi.fn(() => runtime);
    const voiceAgentManager = new VoiceAgentManager({ createRuntime });

    try {
      const started = await startExecutionRun({
        params: {
          sessionId: 'session_voice',
          intent: 'voice_agent',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          permissionMode: 'default',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'streaming',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs: new Map(),
        controllers: new Map(),
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async () => {},
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      expect(started.voiceReady).toBeDefined();
      expect(createRuntime).toHaveBeenCalledWith(expect.objectContaining({
        start: expect.objectContaining({
          intent: 'voice_agent',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'streaming',
        }),
      }));
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('rejects unsupported review SCM scope before materializing a SubAgentRun tool call', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const sent: Array<{ provider: string; body: unknown; meta?: Record<string, unknown> }> = [];
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by review runs');
      },
    });

    try {
      const createRuntime = vi.fn(() => createProvisioningRuntime());
      const finishRun = vi.fn();
      await expect(startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'review',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: '',
          intentInput: {
            scmReviewScope: {
              kind: 'review_scm_scope.v1',
              status: 'unsupported',
              scmBackendId: null,
              scmMode: null,
              repositoryRoot: null,
              worktreeRoot: null,
              baseRef: { source: 'unavailable', ref: null },
              selectedPaths: [],
              committedPaths: [],
              uncommittedPaths: [],
              changedPaths: [],
              diff: { committedAvailable: false, uncommittedAvailable: false },
              diagnostics: [
                {
                  code: 'not_repository',
                  severity: 'error',
                  message: 'Review scope requires a source-control repository in the current session directory.',
                },
              ],
            },
          },
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async (provider: string, body: ACPMessageData, opts?: { meta?: Record<string, unknown> }) => {
          sent.push({ provider, body, meta: opts?.meta });
        },
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      })).rejects.toMatchObject({
        code: 'execution_run_not_allowed',
      });

      expect(sent.some((message) => (message.body as any)?.type === 'tool-call')).toBe(false);
      expect(createRuntime).not.toHaveBeenCalled();
      expect(finishRun).not.toHaveBeenCalled();
      expect(runs.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('refuses a selected pull request review whose own scope is unreadable, never falling back to the worktree scope beside it', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by review runs');
      },
    });

    try {
      const createRuntime = vi.fn(() => createProvisioningRuntime());
      const finishRun = vi.fn();
      await expect(startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'review',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          // A usable worktree scope and real instructions: everything the
          // incumbent admission looks at says this run is fine.
          instructions: 'Review the selected pull request.',
          intentInput: {
            scmReviewScope: SUPPORTED_WORKTREE_SCOPE,
            scmPullRequestReviewScope: {
              ...SELECTED_PULL_REQUEST_REVIEW_SCOPE,
              observed: {
                baseSha: SELECTED_PULL_REQUEST_REVIEW_SCOPE.observed.baseSha,
                headSha: SELECTED_PULL_REQUEST_REVIEW_SCOPE.observed.headSha,
              },
            },
          },
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      })).rejects.toMatchObject({
        code: 'execution_run_not_allowed',
        details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
      });

      expect(createRuntime).not.toHaveBeenCalled();
      expect(finishRun).not.toHaveBeenCalled();
      expect(runs.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('starts a review scoped to the selected pull request, and one scoped only to the worktree', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by review runs');
      },
    });
    try {
      const createRuntime = vi.fn(() => createProvisioningRuntime());
      const startWith = async (intentInput: Record<string, unknown>) => await startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'review',
          resolvedRole: admittedReviewerRole(),
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          modelId: readOfferedSummaryModelId(),
          modelSelection: null,
          instructions: 'Review the selected pull request.',
          intentInput,
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async () => {},
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await startWith({
        scmReviewScope: SUPPORTED_WORKTREE_SCOPE,
        scmPullRequestReviewScope: SELECTED_PULL_REQUEST_REVIEW_SCOPE,
      });
      await startWith({ scmReviewScope: SUPPORTED_WORKTREE_SCOPE });

      expect(createRuntime).toHaveBeenCalledTimes(2);
      expect(runs.size).toBe(2);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('rejects a Session-required profile before creating a detached run or transcript fact', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const sendAcp = vi.fn(async () => {});
    const enqueueMarkerWrite = vi.fn(async () => {});
    const createRuntime = vi.fn(() => createProvisioningRuntime());
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by review runs');
      },
    });

    try {
      await expect(startExecutionRun({
        params: {
          sessionId: null,
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Explain this captured change.',
          permissionMode: 'read_only',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp,
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite,
        writeActivityMarker: async () => {},
        finishRun: async () => {},
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      })).rejects.toMatchObject({
        code: 'execution_run_not_allowed',
        details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } },
      });

      expect(runs.size).toBe(0);
      expect(controllers.size).toBe(0);
      expect(createRuntime).not.toHaveBeenCalled();
      expect(sendAcp).not.toHaveBeenCalled();
      expect(enqueueMarkerWrite).not.toHaveBeenCalled();
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  describe('Machine policy launch limits', () => {
    const originalPolicy = configuration.organizationPolicy;
    afterEach(() => { Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy }); });

    it.each([
      { name: 'a yolo Run above a default ceiling', limits: { permissionCeiling: 'default' }, agentId: 'claude',
        permissionMode: 'yolo', code: 'permission_exceeds_ceiling', path: 'limits.permissionCeiling' },
      { name: 'a Run of an Agent the Machine does not allow', limits: { allowedAgents: ['codex'] }, agentId: 'claude',
        permissionMode: 'read_only', code: 'policy_denied_field', path: 'limits.allowedAgents' },
    ])('refuses $name before creating it', async ({ limits, agentId, permissionMode, code, path }) => {
      Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
        schemaVersion: 3, organization: 'Example', limits,
      })) });
      const runs = new Map<string, ExecutionRunState>();
      const controllers = new Map<string, ExecutionRunController>();
      const createRuntime = vi.fn(() => createProvisioningRuntime());
      const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Voice is unused'); } });
      try {
        for (const params of [
          { sessionId: null, runClass: 'bounded' as const },
          { sessionId: 'parent-session', runClass: 'long_lived' as const },
        ]) {
          await expect(startExecutionRun({
            params: { ...params, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId },
              instructions: 'Edit the file.', permissionMode, retentionPolicy: 'ephemeral', ioMode: 'request_response' },
            parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null, createRuntime,
            getNowMs: () => 1_700_000_000_000, budgetRegistry: null, runs, controllers,
            enqueueMarkerWrite: async () => {}, writeActivityMarker: async () => {}, finishRun: async () => {},
            executeBoundedRun: async () => {}, send: async () => ({ ok: true }), voiceAgentManager,
          })).rejects.toMatchObject({ code, policyPath: path,
            details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } });
        }
        expect(runs.size).toBe(0);
        expect(createRuntime).not.toHaveBeenCalled();
      } finally {
        await voiceAgentManager.dispose();
      }
    });
  });

  it('prepares a workspace-native saved comparison through the real detached diff-summary Run profile', () => runWithScmAccountScope('requester-account', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-detached-summary-start-' });
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const runtime = createProvisioningRuntime();
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => runtime });
    try {
      const request = {
        sessionId: null, cwd: fixture.rootPath, intent: 'scm_diff_summary',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, modelId: readOfferedSummaryModelId(),
        instructions: 'Explain the captured workspace.', intentInput: { cwd: fixture.rootPath,
          source: { kind: 'workingTree' }, outputs: ['summary'] },
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      } satisfies StartExecutionRunArgs['params'];
      // HostBridge prepares the profile before invoking the shared Run start owner.
      const preparation = await ScmDiffSummaryProfile.prepareStartParams!({
        request, cwd: fixture.rootPath, sessionId: null,
      });
      const result = await startExecutionRun({
        params: { ...request, ...preparation },
        parentProvider: TEST_BACKEND_ID, sendAcp: async () => {}, streamedTranscriptSession: null,
        // Only the native Agent process is replaced by the incumbent runtime testkit.
        createRuntime: () => runtime, getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null, runs, controllers, enqueueMarkerWrite: async (_runId, write) => await write(),
        writeActivityMarker: async () => {}, finishRun: async () => {}, executeBoundedRun: async () => {},
        send: async () => ({ ok: true }), voiceAgentManager,
      });
      const prepared = runs.get(result.runId)!;
      expect(prepared.sessionId).toBeNull();
      const intentInput = prepared.intentInput as { resultId: string; comparison: { id: string } };
      const stored = await scmDiffSummaryResultStore.readStoredScope({ cwd: fixture.rootPath, resultId: intentInput.resultId });
      if (!stored) throw new Error('Expected the detached saved comparison');
      const { result: savedResult, ...scope } = stored;
      expect(scope).toEqual({ cwd: fixture.rootPath });
      expect(savedResult).toMatchObject({ output: { comparison: { id: intentInput.comparison.id } } });
    } finally {
      await runtime.dispose();
      await voiceAgentManager.dispose();
      await removeTempDir(fixture.rootPath);
    }
  }));

  it('starts fresh SCM diff-summary generation when cache bypass is requested', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by scm_diff_summary runs');
      },
    });

    try {
      const createRuntime = vi.fn(() => createProvisioningRuntime());
      const executeBoundedRun = vi.fn<StartExecutionRunArgs['executeBoundedRun']>(async () => {});
      await startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'scm_diff_summary',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Regenerate the checkpoint summary.',
          modelId: readOfferedSummaryModelId(),
          intentInput: {
            cachePolicy: { mode: 'bypass' },
          },
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'streaming',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async () => {},
        executeBoundedRun,
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      expect(createRuntime).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => {
        expect(executeBoundedRun).toHaveBeenCalledTimes(1);
      });
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('uses the applied per-start contribution snapshot for structured output recovery instead of the stale manifest singleton', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by plan runs');
      },
    });

    try {
      const executeBoundedRun = vi.fn<StartExecutionRunArgs['executeBoundedRun']>(async () => {});
      await startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'plan',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          instructions: 'Plan the implementation.',
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        contributions: {
          agentDefinitionsById: new Map(),
        },
        createRuntime: () => createProvisioningRuntime(),
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async () => {},
        executeBoundedRun,
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await vi.waitFor(() => {
        expect(executeBoundedRun).toHaveBeenCalledTimes(1);
      });
      expect(executeBoundedRun.mock.calls[0]?.[0].params).not.toHaveProperty('structuredOutputRecovery');
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('does not retain structured output recovery after the applied generation disables or uninstalls the Agent', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by plan runs');
      },
    });

    try {
      const executeBoundedRun = vi.fn<StartExecutionRunArgs['executeBoundedRun']>(async () => {});
      await startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'plan',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          instructions: 'Plan the implementation.',
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        contributions: {
          agentDefinitionsById: new Map(),
                  },
        createRuntime: () => createProvisioningRuntime(),
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async () => {},
        executeBoundedRun,
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await vi.waitFor(() => {
        expect(executeBoundedRun).toHaveBeenCalledTimes(1);
      });
      expect(executeBoundedRun.mock.calls[0]?.[0].params).not.toHaveProperty(
        'structuredOutputRecovery',
      );
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('tracks concurrent scm_commit_message execution runs as one-shot custody', async () => {
    const budgetRegistry = new ExecutionBudgetRegistry();
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by scm_commit_message runs');
      },
    });

    const startArgs = {
      params: {
        sessionId: 'parent_session_1',
        intent: 'scm_commit_message',
        backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
        permissionMode: 'no_tools',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      parentProvider: TEST_BACKEND_ID,
      sendAcp: async () => {},
      streamedTranscriptSession: null,
      createRuntime: () => createProvisioningRuntime(),
      getNowMs: () => 1_700_000_000_000,
      budgetRegistry,
      runs,
      controllers,
      enqueueMarkerWrite: async () => {},
      writeActivityMarker: async () => {},
      finishRun: async () => {},
      executeBoundedRun: async () => {},
      send: async () => ({ ok: true }),
      voiceAgentManager,
    } as const;

    try {
      const first = await startExecutionRun(startArgs);
      expect(first.runId).toMatch(/^run_/);
      expect(budgetRegistry.getInFlightSnapshot()).toEqual({
        executionRuns: 0,
        oneShotTasks: 1,
      });

      expect((await startExecutionRun(startArgs)).runId).toMatch(/^run_/);
      expect(budgetRegistry.getInFlightSnapshot()).toEqual({ executionRuns: 0, oneShotTasks: 2 });
    } finally {
      for (const runId of runs.keys()) {
        budgetRegistry.releaseExecutionRun(runId);
      }
      await voiceAgentManager.dispose();
    }
  });

  it('releases the acquired execution budget when runtime creation fails before controller registration', async () => {
    const budgetRegistry = new ExecutionBudgetRegistry();
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by delegate runs');
      },
    });

    try {
      const started = await startExecutionRun({
        params: {
          sessionId: 'parent_session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'long_lived',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => {
          throw new Error('runtime creation failed');
        },
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async (runId, next) => {
          const current = runs.get(runId);
          if (current) runs.set(runId, { ...current, ...next });
        },
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });
      expect(runs.get(started.runId)).toMatchObject({
        runId: started.runId, callId: started.callId, sidechainId: started.sidechainId, status: 'failed',
      });

      expect(budgetRegistry.getInFlightSnapshot()).toEqual({
        executionRuns: 0,
        oneShotTasks: 0,
      });
      expect(controllers.size).toBe(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('returns the accepted handle, then releases capacity when asynchronous resume support inspection fails', async () => {
    const budgetRegistry = new ExecutionBudgetRegistry();
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
      budgetRegistry.releaseExecutionRun(runId);
    });
    const runtime = {
      ...createProvisioningRuntime(),
      readResumeSupport: async () => {
        throw new Error('resume support inspection failed');
      },
    } satisfies TestExecutionRunHostRuntime;
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by delegate runs');
      },
    });

    try {
      const started = await startExecutionRun({
        params: {
          sessionId: 'parent_session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'long_lived',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => runtime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await vi.waitFor(() => expect(finishRun).toHaveBeenCalledOnce());

      expect(budgetRegistry.getInFlightSnapshot()).toEqual({
        executionRuns: 0,
        oneShotTasks: 0,
      });
      expect(runs.get(started.runId)).toMatchObject({
        status: 'failed',
        error: { code: 'execution_run_failed', message: 'resume support inspection failed' },
      });
      // Host terminal truth precedes detached provider cleanup. Observe the
      // fixture's real disposal lifetime instead of its scheduling turn.
      await vi.waitFor(() => {
        expect(controllers.size).toBe(0);
        expect(runtime.getRuntimeLifetimeSignal().aborted).toBe(true);
      });
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it.runIf(process.platform === 'linux').each(['terminal', 'stop'] as const)(
    'holds a bounded Run for its managed child and settles on %s',
    async (outcome) => {
      const runs = new Map<string, ExecutionRunState>();
      const controllers = new Map<string, ExecutionRunController>();
      const prompts: string[] = [];
      const afterProviderTurn = Promise.withResolvers<void>();
      const allowProviderTerminal = Promise.withResolvers<void>();
      const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => { throw new Error('Voice is unused'); } });
      let socketPath: string | null = null;
      const childJobId = 'queued-job-1';
      const finishRun: StartExecutionRunArgs['finishRun'] = async (runId, next) => {
        runs.set(runId, { ...runs.get(runId)!, ...next });
      };
      const childJobEvent = async (kind: 'register' | 'terminal'): Promise<number | null> => {
        const path = socketPath;
        if (!path) return null;
        return await new Promise((resolve, reject) => {
          const childJobRequest = request({
            socketPath: path,
            path: '/' + kind,
            method: 'POST',
            headers: {
              'x-happier-child-job-id': childJobId,
              ...(kind === 'terminal' ? {
                'x-happier-child-job-status': 'succeeded',
                'x-happier-child-job-log': 'journal:queued-job-1',
              } : {}),
            },
          }, response => {
            response.resume();
            resolve(response.statusCode ?? null);
          });
          childJobRequest.once('error', reject);
          childJobRequest.end();
        });
      };
      try {
        const started = await startExecutionRun({
          params: {
            sessionId: 'parent-session', intent: 'memory_hints',
            backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
            instructions: 'Submit the managed child.', permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
          },
          parentProvider: TEST_BACKEND_ID,
          sendAcp: async () => {},
          streamedTranscriptSession: null,
          createRuntime: ({ start }) => createTestExecutionRunHostRuntime({
            onSendPrompt: async (_id, prompt) => {
              prompts.push(prompt);
              if (prompts.length > 1) return;
              const readEnvironment = start && Reflect.get(start, 'prepareHeldChildJobEnvironment');
              if (typeof readEnvironment === 'function') {
                const environment: Record<string, string> = await readEnvironment();
                socketPath = environment.HAPPIER_RUN_CHILD_JOB_SOCKET ?? null;
              }
              await childJobEvent('register');
            },
            onWaitForTurnCompletion: async () => {
              if (prompts.length === 1) {
                afterProviderTurn.resolve();
                await allowProviderTerminal.promise;
              }
            },
          }),
          getNowMs: () => 1,
          budgetRegistry: null,
          runs,
          controllers,
          enqueueMarkerWrite: async () => {},
          writeActivityMarker: async () => {},
          finishRun,
          executeBoundedRun: args => executeBoundedBackendRun({
            ...args, controllers, runs, sendAcp: async () => {},
            parentProvider: TEST_BACKEND_ID, getNowMs: () => 1, boundedTimeoutMs: null, finishRun,
          }),
          send: async () => ({ ok: true }),
          voiceAgentManager,
        });
        await afterProviderTurn.promise;
        const controller = controllers.get(started.runId)!;
        allowProviderTerminal.resolve();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(runs.get(started.runId)?.status).toBe('running');
        expect(prompts).toHaveLength(1);
        if (outcome === 'stop') {
          await expect(stopExecutionRun({
            runId: started.runId, runs, controllers, voiceAgentManager, getNowMs: () => 1, finishRun,
          })).resolves.toMatchObject({ ok: true, status: 'cancelled' });
          await controller.terminalPromise;
          expect(prompts).toHaveLength(1);
        } else {
          await expect(childJobEvent('terminal')).resolves.toBe(204);
          await controller.terminalPromise;
          expect(prompts).toHaveLength(2);
          expect(prompts[1]).toContain('succeeded');
          expect(prompts[1]).toContain('journal:queued-job-1');
        }
      } finally {
        allowProviderTerminal.resolve();
        const activeRun = [...runs.values()].find(run => run.status === 'running');
        if (activeRun) await stopExecutionRun({
          runId: activeRun.runId, runs, controllers, voiceAgentManager, getNowMs: () => 1, finishRun,
        });
        await voiceAgentManager.dispose();
      }
    },
  );

  it('streams scm_diff_summary progress while keeping summaryMarkdown buffered as final output', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const sent: Array<{ body: ACPMessageData; meta?: Record<string, unknown> }> = [];
    const commits: Array<{ body: ACPMessageData; localId: string; meta?: Record<string, unknown> }> = [];
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by scm_diff_summary runs');
      },
    });
    let finishResolve!: () => void;
    const finished = new Promise<void>((resolve) => {
      finishResolve = resolve;
    });

    try {
      const started = await startExecutionRun({
        params: {
          sessionId: 'parent_session_1',
          intent: 'scm_diff_summary',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          modelId: readOfferedSummaryModelId(),
          instructions: 'Summarize the checkpoint.',
          intentInput: {
            cwd: '/repo',
            source: { kind: 'turnCheckpoint' },
            sourceKey: 'turnCheckpoint:turn_1:checkpoint.diff_computed',
            checkpointReceiptId: 'checkpoint.diff_computed',
            metadata: {
              source: { kind: 'turnCheckpoint' },
              sourceKey: 'turnCheckpoint:turn_1:checkpoint.diff_computed',
              turnId: 'turn_1',
              checkpointReceiptId: 'checkpoint.diff_computed',
              contentConfidence: 'exact',
              attributionScope: 'shared_worktree',
            },
          },
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'streaming',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async (_provider, body, opts) => {
          sent.push({ body, meta: opts?.meta });
        },
        streamedTranscriptSession: {
          enqueueAgentMessageCommitted: async (_provider, body, opts) => {
            commits.push({ body, localId: opts.localId, meta: opts.meta });
            return { persisted: true, delivered: false };
          },
        },
        createRuntime: () => createScmDiffSummaryStreamingRuntime(),
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async (runId, next, toolResult, structuredMeta?: ExecutionRunStructuredMeta) => {
          const current = runs.get(runId);
          if (current) {
            runs.set(runId, {
              ...current,
              ...next,
              latestToolResult: toolResult.output,
              ...(structuredMeta ? { structuredMeta } : {}),
            });
          }
          finishResolve();
        },
        executeBoundedRun: (args) =>
          executeBoundedBackendRun({
            ...args,
            controllers,
            sendAcp: async (_provider, body, opts) => {
              sent.push({ body, meta: opts?.meta });
            },
            parentProvider: TEST_BACKEND_ID,
            getNowMs: () => 1_700_000_000_001,
            boundedTimeoutMs: null,
            finishRun: async (runId, next, toolResult, structuredMeta) => {
              const current = runs.get(runId);
              if (current) {
                runs.set(runId, {
                  ...current,
                  ...next,
                  latestToolResult: toolResult.output,
                  ...(structuredMeta ? { structuredMeta } : {}),
                });
              }
              finishResolve();
            },
          }),
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await finished;

      const finalRun = runs.get(started.runId);
      expect(finalRun?.status).toBe('succeeded');
      expect(finalRun?.latestToolResult).toMatchObject({
        success: true,
        summaryMarkdown: '## Summary\n\nChanged src/a.ts.',
      });

      const sidechainCommits = commits.filter(
        (row): row is AcpCommittedMessage => isAcpCommittedMessage(row) && row.body.sidechainId === started.sidechainId,
      );
      expect(sidechainCommits.length).toBeGreaterThanOrEqual(1);
      const streamedText = sidechainCommits
        .map((row) => row.body.message)
        .join('');
      expect(streamedText).toContain('Inspecting checkpoint diff evidence');
      expect(streamedText).not.toContain('## Summary');
      expect(sidechainCommits.at(-1)?.body.message).toBe('Inspecting checkpoint diff evidence...');
      expect(sidechainCommits[0]?.meta?.happierStreamSegmentV1).toMatchObject({ segmentState: 'streaming' });
      expect(sidechainCommits.at(-1)?.meta?.happierStreamSegmentV1).toMatchObject({ segmentState: 'complete' });

      const nonStreamingMessages = sent.filter(
        (row) => row.body.type === 'message' && row.body.sidechainId === started.sidechainId,
      );
      expect(nonStreamingMessages).toHaveLength(0);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('returns a long-lived run handle before lazy resume-capability discovery without imposing an environment deadline', async () => {
    const previousTimeout = process.env.HAPPIER_EXECUTION_RUN_BACKEND_PROVISION_TIMEOUT_MS;
    process.env.HAPPIER_EXECUTION_RUN_BACKEND_PROVISION_TIMEOUT_MS = '10';
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (!current) return;
      runs.set(runId, { ...current, ...next });
    });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by delegate runs');
      },
    });

    try {
      let resolveResumeSupport!: () => void;
      const resumeSupportReady = new Promise<void>((resolve) => {
        resolveResumeSupport = resolve;
      });
      const baseRuntime = createTestExecutionRunHostRuntime({
        onSendPrompt: async () => {},
        onWaitForTurnCompletion: async () => {},
      });
      const delayedRuntime = Object.freeze({
        ...baseRuntime,
        async readResumeSupport() {
          await resumeSupportReady;
          return true;
        },
      });
      const createRuntime = vi.fn(() => delayedRuntime);

      const startPromise = startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Long-lived run with a hanging backend.',
          permissionMode: 'workspace_write',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'streaming',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      const startOutcome = await Promise.race([
        startPromise.then((started) => ({ kind: 'started' as const, started })),
        new Promise<{ kind: 'still_waiting' }>((resolve) => {
          setTimeout(() => resolve({ kind: 'still_waiting' }), 30);
        }),
      ]);
      resolveResumeSupport();
      expect(startOutcome).toMatchObject({ kind: 'started' });
      expect(controllers.size).toBe(1);
      expect(finishRun).not.toHaveBeenCalled();
      if (startOutcome.kind === 'started') {
        const controller = controllers.get(startOutcome.started.runId);
        if (controller?.kind === 'backend') {
          await (controller as typeof controller & { provisioningPromise?: Promise<void> }).provisioningPromise;
        }
      }
    } finally {
      if (previousTimeout === undefined) {
        delete process.env.HAPPIER_EXECUTION_RUN_BACKEND_PROVISION_TIMEOUT_MS;
      } else {
        process.env.HAPPIER_EXECUTION_RUN_BACKEND_PROVISION_TIMEOUT_MS = previousTimeout;
      }
      await voiceAgentManager.dispose();
    }
  });

  it('keeps initial detached work busy after provisioning and orders a follow-up after completion', async () => {
    let releaseProvision!: () => void;
    let markProvisionStarted!: () => void;
    let releaseInitialTurn!: () => void;
    const initialTurnGate = new Promise<void>((resolve) => {
      releaseInitialTurn = resolve;
    });
    const provisionGate = new Promise<void>((resolve) => {
      releaseProvision = resolve;
    });
    const provisionStarted = new Promise<void>((resolve) => {
      markProvisionStarted = resolve;
    });
    const prompts: string[] = [];
    const runtime = createTestExecutionRunHostRuntime({
      runtimeId: 'provider-session-1',
      resumeSupported: true,
      onProvisionRuntime: async () => {
        markProvisionStarted();
        await provisionGate;
      },
      onSendPrompt: async (_sessionId, prompt) => {
        prompts.push(prompt);
      },
      onWaitForTurnCompletion: async () => {
        if (prompts.length === 1) await initialTurnGate;
      },
    });
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
    });
    const send = async (
      runId: string,
      params: Parameters<typeof sendBackendLongLivedRun>[0]['params'],
    ) => await sendBackendLongLivedRun({
      runId,
      params,
      runs,
      controllers,
      maxTurns: null,
      getNowMs: () => 1_700_000_000_001,
      finishRun,
      sendAcp: async () => {},
      parentProvider: TEST_BACKEND_ID,
      writeActivityMarker: async () => {},
    });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by detached agent runs');
      },
    });
    const startPromise = startExecutionRun({
      params: {
        sessionId: null,
        intent: 'agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        instructions: 'Initial work.',
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'request_response',
      },
      parentProvider: TEST_BACKEND_ID,
      sendAcp: async () => {},
      streamedTranscriptSession: null,
      createRuntime: () => runtime,
      getNowMs: () => 1_700_000_000_000,
      budgetRegistry: null,
      runs,
      controllers,
      enqueueMarkerWrite: async () => {},
      writeActivityMarker: async () => {},
      finishRun,
      executeBoundedRun: async () => {},
      send,
      voiceAgentManager,
    });

    try {
      await provisionStarted;
      // The caller holds the Run while its Agent is still starting.
      const started = await startPromise;
      let followUpAnswered = false;
      const followUp = send(started.runId, { message: 'Follow-up work.' })
        .finally(() => { followUpAnswered = true; });
      expect(prompts).toEqual([]);

      releaseProvision();
      await vi.waitFor(() => expect(prompts).toHaveLength(1));
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(followUpAnswered).toBe(false);
      releaseInitialTurn();
      await expect(followUp).resolves.toEqual({ ok: true });
      await vi.waitFor(() => {
        const controller = controllers.get(started.runId);
        expect(controller?.kind).toBe('backend');
        if (controller?.kind === 'backend') expect(controller.turnInFlight).toBe(false);
      });
      expect(prompts).toHaveLength(2);
      expect(prompts[0]).toContain('Initial work.');
      expect(prompts[1]).toBe('Follow-up work.');
      await stopExecutionRun({
        runId: started.runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 1_700_000_000_002,
        finishRun,
      });
    } finally {
      releaseProvision();
      releaseInitialTurn();
      await voiceAgentManager.dispose();
    }
  });

  it('does not let a rejected bounded controller occurrence dispose or delete its successor', async () => {
    let rejectProvision!: (error: Error) => void;
    let markProvisionStarted!: () => void;
    const provisionStarted = new Promise<void>((resolve) => {
      markProvisionStarted = resolve;
    });
    const provisioning = new Promise<never>((_resolve, reject) => {
      rejectProvision = reject;
    });
    const oldRuntime = createTestExecutionRunHostRuntime({
      onProvisionRuntime: async () => {
        markProvisionStarted();
        await provisioning;
      },
      onSendPrompt: async () => {},
      onWaitForTurnCompletion: async () => {},
    });
    const successorDispose = vi.fn();
    const successorRuntime = createTestExecutionRunHostRuntime({
      onSendPrompt: async () => {},
      onWaitForTurnCompletion: async () => {},
      onDispose: successorDispose,
    });
    const controllers = new Map<string, ExecutionRunController>();
    const runs = new Map<string, ExecutionRunState>();
    const finishRun = vi.fn();
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by bounded delegate runs');
      },
    });

    try {
      const started = await startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'workspace_write',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => oldRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });
      const oldController = controllers.get(started.runId);
      if (!oldController || oldController.kind !== 'backend') {
        throw new Error('expected old backend controller occurrence');
      }
      await provisionStarted;
      const successorResolveTerminal = vi.fn();
      const successor = {
        ...oldController,
        backend: successorRuntime,
        resolveTerminal: successorResolveTerminal,
      } satisfies typeof oldController;
      controllers.set(started.runId, successor);

      rejectProvision(new Error('old provisioning rejected'));
      await vi.waitFor(() => expect(finishRun).toHaveBeenCalledOnce());

      expect(controllers.get(started.runId)).toBe(successor);
      expect(successorDispose).not.toHaveBeenCalled();
      expect(successorResolveTerminal).not.toHaveBeenCalled();
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('cancels a bounded child that finishes provisioning after the run was stopped', async () => {
    let resolveProvision!: () => void;
    let markProvisionStarted!: () => void;
    const provisionStarted = new Promise<void>((resolve) => {
      markProvisionStarted = resolve;
    });
    const provisioning = new Promise<void>((resolve) => {
      resolveProvision = resolve;
    });
    const cancel = vi.fn();
    const dispose = vi.fn();
    const executeBoundedRun = vi.fn();
    const runtime = createTestExecutionRunHostRuntime({
      runtimeId: 'late_child_session',
      onProvisionRuntime: async () => {
        markProvisionStarted();
        await provisioning;
      },
      onCancel: cancel,
      onDispose: dispose,
    });
    const controllers = new Map<string, ExecutionRunController>();
    const runs = new Map<string, ExecutionRunState>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
    });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by bounded delegate runs');
      },
    });

    try {
      const started = await startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'workspace_write',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => runtime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun,
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await provisionStarted;
      await expect(stopExecutionRun({
        runId: started.runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 1_700_000_000_001,
        finishRun,
      })).resolves.toEqual({ ok: true, status: 'cancelled' });
      resolveProvision();

      await vi.waitFor(() => expect(cancel).toHaveBeenCalledWith('late_child_session'));
      expect(executeBoundedRun).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalled();
      expect(runs.get(started.runId)?.status).toBe('cancelled');
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('returns the Voice preparation refusal even after the Run was published', async () => {
    const runs = new Map<string, ExecutionRunState>();
    const controllers = new Map<string, ExecutionRunController>();
    const runtime = createTestExecutionRunHostRuntime({
      runtimeId: 'voice-provisioning',
      onProvisionRuntime: async () => {
        throw new PluginError({ code: 'skill_rules_changed', message: 'Run skill preparation was refused' });
      },
    });
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => runtime });
    try {
      const args = {
        params: {
          sessionId: 'session_1',
          intent: 'voice_agent',
          actionRequestId: 'voice-provisioning-failure',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          permissionMode: 'read_only',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'streaming',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => runtime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun: async (runId, next) => {
          const run = runs.get(runId);
          if (run) runs.set(runId, { ...run, ...next });
        },
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      } satisfies Parameters<typeof startExecutionRun>[0];
      await expect(startExecutionRun(args)).rejects.toMatchObject({ code: 'skill_rules_changed' });
      await expect(startExecutionRun(args)).rejects.toMatchObject({ code: 'skill_rules_changed' });
      expect([...runs.values()]).toMatchObject([{ status: 'failed', error: { code: 'skill_rules_changed' } }]);
    } finally {
      await voiceAgentManager.dispose();
    }
  });

  it('registers Voice control before provisioning so stop retires the provisional runtime immediately', async () => {
    let releaseProvision!: () => void;
    let provisionStarted!: () => void;
    const provisionGate = new Promise<void>((resolve) => {
      releaseProvision = resolve;
    });
    const provisionStartedPromise = new Promise<void>((resolve) => {
      provisionStarted = resolve;
    });
    const dispose = vi.fn(async () => {});
    const runtime = createTestExecutionRunHostRuntime({
      runtimeId: 'voice-provisioning',
      onProvisionRuntime: async () => {
        provisionStarted();
        await provisionGate;
      },
      onDispose: dispose,
    });
    const controllers = new Map<string, ExecutionRunController>();
    const runs = new Map<string, ExecutionRunState>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
    });
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => runtime });

    try {
      const startPromise = startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'voice_agent',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          permissionMode: 'read_only',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'streaming',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => runtime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await provisionStartedPromise;
      const runId = [...runs.keys()][0]!;
      expect(controllers.get(runId)).toMatchObject({ kind: 'voice_agent', voiceAgentId: runId });

      await expect(stopExecutionRun({
        runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 1_700_000_000_001,
        finishRun,
      })).resolves.toEqual({ ok: true, status: 'cancelled' });
      await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
      expect(runs.get(runId)?.status).toBe('cancelled');

      releaseProvision();
      await expect(startPromise).resolves.toMatchObject({ runId });
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(finishRun).toHaveBeenCalledTimes(1);
    } finally {
      releaseProvision();
      await voiceAgentManager.dispose();
    }
  });

  it('registers Voice control before READY so stop retires the provisional runtime without waiting for READY', async () => {
    let releaseReady!: () => void;
    let readyWaitStarted!: () => void;
    const readyGate = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    const readyWaitStartedPromise = new Promise<void>((resolve) => {
      readyWaitStarted = resolve;
    });
    const dispose = vi.fn(async () => {});
    let runtime: TestExecutionRunHostRuntime;
    runtime = createTestExecutionRunHostRuntime({
      runtimeId: 'voice-ready',
      onSendPrompt: async () => {
        runtime.emitMessage({ type: 'model-output', fullText: 'READY' });
      },
      onWaitForTurnCompletion: async () => {
        readyWaitStarted();
        await readyGate;
      },
      onDispose: dispose,
    });
    const controllers = new Map<string, ExecutionRunController>();
    const runs = new Map<string, ExecutionRunState>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
    });
    const voiceAgentManager = new VoiceAgentManager({ createRuntime: () => runtime });

    try {
      const startPromise = startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'voice_agent',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          permissionMode: 'read_only',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'streaming',
          bootstrapMode: 'ready_handshake',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => runtime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await readyWaitStartedPromise;
      const runId = [...runs.keys()][0]!;
      expect(controllers.get(runId)).toMatchObject({ kind: 'voice_agent', voiceAgentId: runId });

      await expect(stopExecutionRun({
        runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 1_700_000_000_001,
        finishRun,
      })).resolves.toEqual({ ok: true, status: 'cancelled' });
      await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
      expect(runs.get(runId)?.status).toBe('cancelled');

      releaseReady();
      await expect(startPromise).resolves.toMatchObject({ runId });
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(finishRun).toHaveBeenCalledTimes(1);
    } finally {
      releaseReady();
      await voiceAgentManager.dispose();
    }
  });

  it('cancels a long-lived child that finishes provisioning after the run was stopped', async () => {
    let resolveProvision!: () => void;
    const provisioning = new Promise<void>((resolve) => {
      resolveProvision = resolve;
    });
    const cancel = vi.fn();
    const dispose = vi.fn();
    const send = vi.fn(async () => ({ ok: true }));
    const runtime = createTestExecutionRunHostRuntime({
      runtimeId: 'late_long_lived_child_session',
      onProvisionRuntime: async () => await provisioning,
      onCancel: cancel,
      onDispose: dispose,
    });
    const controllers = new Map<string, ExecutionRunController>();
    const runs = new Map<string, ExecutionRunState>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
    });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by long-lived delegate runs');
      },
    });

    try {
      const startPromise = startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: 'Do not dispatch this after cancellation.',
          permissionMode: 'workspace_write',
          retentionPolicy: 'resumable',
          runClass: 'long_lived',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => runtime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send,
        voiceAgentManager,
      });

      await vi.waitFor(() => expect(controllers.size).toBe(1));
      const runId = [...runs.keys()][0]!;
      await expect(stopExecutionRun({
        runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 1_700_000_000_001,
        finishRun,
      })).resolves.toEqual({ ok: true, status: 'cancelled' });
      resolveProvision();

      await expect(startPromise).resolves.toMatchObject({ runId });
      expect(cancel).toHaveBeenCalledWith('late_long_lived_child_session');
      expect(dispose).toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(runs.get(runId)?.status).toBe('cancelled');
      expect(runs.get(runId)?.resumeHandle).toBeNull();
    } finally {
      resolveProvision();
      await voiceAgentManager.dispose();
    }
  });

  it('stops an accepted bounded run while backend resume support is still loading', async () => {
    let resolveResumeSupport!: () => void;
    let resolveResumeSupportStarted!: () => void;
    const resumeSupport = new Promise<void>((resolve) => {
      resolveResumeSupport = resolve;
    });
    const resumeSupportStarted = new Promise<void>((resolve) => {
      resolveResumeSupportStarted = resolve;
    });
    const dispose = vi.fn();
    const executeBoundedRun = vi.fn();
    const baseRuntime = createTestExecutionRunHostRuntime({ onDispose: dispose });
    const runtime = {
      ...baseRuntime,
      async readResumeSupport() {
        resolveResumeSupportStarted();
        await resumeSupport;
        return false;
      },
    } satisfies TestExecutionRunHostRuntime;
    const controllers = new Map<string, ExecutionRunController>();
    const runs = new Map<string, ExecutionRunState>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
    });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by bounded delegate runs');
      },
    });

    try {
      const startPromise = startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'workspace_write',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {},
        streamedTranscriptSession: null,
        createRuntime: () => runtime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun,
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await resumeSupportStarted;
      const runId = [...runs.keys()][0]!;
      const stopResult = await stopExecutionRun({
        runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 1_700_000_000_001,
        finishRun,
      });
      resolveResumeSupport();
      await startPromise;

      expect(stopResult).toEqual({ ok: true, status: 'cancelled' });
      expect(executeBoundedRun).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalled();
      expect(runs.get(runId)?.status).toBe('cancelled');
    } finally {
      resolveResumeSupport();
      await voiceAgentManager.dispose();
    }
  });

  it('stops an accepted bounded run while its transcript start is still publishing', async () => {
    let resolveTranscript!: () => void;
    let resolveTranscriptStarted!: () => void;
    const transcript = new Promise<void>((resolve) => {
      resolveTranscript = resolve;
    });
    const transcriptStarted = new Promise<void>((resolve) => {
      resolveTranscriptStarted = resolve;
    });
    const createRuntime = vi.fn(() => createTestExecutionRunHostRuntime());
    const controllers = new Map<string, ExecutionRunController>();
    const runs = new Map<string, ExecutionRunState>();
    const finishRun = vi.fn(async (runId: string, next) => {
      const current = runs.get(runId);
      if (current) runs.set(runId, { ...current, ...next });
    });
    const voiceAgentManager = new VoiceAgentManager({
      createRuntime: () => {
        throw new Error('voice runtime should not be used by bounded delegate runs');
      },
    });

    try {
      const startPromise = startExecutionRun({
        params: {
          sessionId: 'session_1',
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          permissionMode: 'workspace_write',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        parentProvider: TEST_BACKEND_ID,
        sendAcp: async () => {
          resolveTranscriptStarted();
          await transcript;
        },
        streamedTranscriptSession: null,
        createRuntime,
        getNowMs: () => 1_700_000_000_000,
        budgetRegistry: null,
        runs,
        controllers,
        enqueueMarkerWrite: async () => {},
        writeActivityMarker: async () => {},
        finishRun,
        executeBoundedRun: async () => {},
        send: async () => ({ ok: true }),
        voiceAgentManager,
      });

      await transcriptStarted;
      const runId = [...runs.keys()][0]!;
      const stopResult = await stopExecutionRun({
        runId,
        runs,
        controllers,
        voiceAgentManager,
        getNowMs: () => 1_700_000_000_001,
        finishRun,
      });
      resolveTranscript();
      await startPromise;

      expect(stopResult).toEqual({ ok: true, status: 'cancelled' });
      expect(createRuntime).not.toHaveBeenCalled();
      expect(runs.get(runId)?.status).toBe('cancelled');
    } finally {
      resolveTranscript();
      await voiceAgentManager.dispose();
    }
  });
});
