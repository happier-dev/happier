import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecutor, createWorkflowAccountRunActionOwner, createWorkflowActionExecutor } from '@happier-dev/protocol/actions';
import { ActionIdSchema, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_PREPARE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { AutomationRunCauseSchema, AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { ExecutionRunStartRequestSchema, type ActionExecutorDeps } from '@happier-dev/protocol';
import { isJsonObject, projectNativeJsonValueForTransport, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { collectWorkflowLeavesV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { PluginProcessOutput } from '@happier-dev/plugin-sdk/exec';
import type { AgentExecutionRunEvent, AgentRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { ScmComparisonCaptureActionInputSchema, ScmComparisonCaptureActionOutputSchema, ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import type { ScmComparison, ScmComparisonSource } from '@happier-dev/protocol/scm/comparison';
import { ScmLogListRequestSchema, ScmLogListResponseSchema, type ScmLogListRequest } from '@happier-dev/protocol/scm';
import { WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ReviewPreparedRoundV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { prepareReviewHumanRoundV1, prepareReviewRoundV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { readBundledPluginManifestInput } from '@/plugins/projection/registry/builtIn/manifestFile';
import { createHostScmCommandRunner, runWithScmCommandRunner } from '@/scm/runtime';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createLocalScmRepositoryFixture, createUnsupportedScmBackendMethodFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { executeScmActionOperation } from './executeScmActionOperation';
import { createPullRequestComparisonPageReader, readPullRequestComparisonHead, type ReadPullRequestComparisonPage } from '@/scm/comparisons/readPullRequestComparisonPage';
import { projectCapturedComparison } from '../comparisons/projectCapturedComparison';
import { captureScmComparison, deleteCapturedScmComparison, readCapturedScmComparison } from '../comparisons/captureScmComparison';
import { resolveReviewScmScope } from '@/agent/reviews/scope/resolve';
import { ReviewProfile } from '@/agent/executionRuns/profiles/review/ReviewProfile';
import { materializeWorkflowStepInput, resolveWorkflowActionFieldBinding, WorkflowInputResolutionError } from '@/daemon/workflows/input';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { createScmBackendRegistry } from '@/scm/registry';
import { createGitBackend } from '../../../../../packages/plugins/scm-git/src/backend';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { activate as activateCodeRabbit } from '../../../../../packages/plugins/review-coderabbit/src/activate';
import { PLUGIN_MANIFEST as CODERABBIT_MANIFEST } from '../../../../../packages/plugins/review-coderabbit/src/manifest';
import { PLUGIN_MANIFEST as DEEPSEC_MANIFEST } from '../../../../../packages/plugins/review-deepsec/src/manifest';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { buildReviewEngineInventory } from '@/session/actions/inventory/buildReviewEngineInventoryItems';
import { gitCheckpointAdapter, resolveGitCheckpointBackendContext } from '@/scm/checkpoints/gitCheckpointAdapter';
import { SCM_COMMIT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ScmCommitCreateResponseSchema } from '@happier-dev/protocol/scm';
import { createRepositoryCheckpointPromptLifecycle } from '@/agent/runtime/checkpoints/repositoryCheckpointPromptLifecycle';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { buildRepositoryCheckpointRefs } from '@/scm/checkpoints/refs';
import { retainRepositoryCheckpointTurnEvidence } from '@/scm/checkpoints/sessionEvidence';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { encodeAzureSourceConfiguration } from '../../../../../packages/plugins/scm-azure-devops/src/triage/configuration.js';
import { AZURE_DEVOPS_CONNECTED_ACCOUNT_ID, AZURE_DEVOPS_TRIAGE_PURPOSE } from '../../../../../packages/plugins/scm-azure-devops/src/triage/descriptor.js';
import { listAzureDevOpsIterationChanges } from '../../../../../packages/plugins/scm-azure-devops/src/triage/detailActions.js';
import { buildAzureCollisionScope } from '../../../../../packages/plugins/scm-azure-devops/src/triage/identity.js';
import { getAzureDevOpsSourceEntryAction } from '../../../../../packages/plugins/scm-azure-devops/src/triage/actions.js';
import { normalizeAzureDevOpsBaseUrl } from '../../../../../packages/plugins/scm-azure-devops/src/triage/origin.js';
import { getGithubTriageEntry } from '../../../../../packages/plugins/scm-github/src/triage/operations.js';
import * as githubModule from '../../../../../packages/plugins/scm-github/src/activate.js';
import { encodeGithubTriageConfiguration } from '../../../../../packages/plugins/scm-github/src/triage/configuration.js';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution.js';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from '../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support.js';
import { GITHUB_FIXTURE_OWNER, GITHUB_FIXTURE_REPOSITORY, GITHUB_FIXTURE_REPOSITORY_ID, GITHUB_PULL_REQUEST_RESPONSE, githubChangedFile } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses.js';

const reviewer = { kind: 'engine' as const, engineId: 'codex' };

describe('Review captured comparison transport', () => {
  const reviewWorkflowAuthorization = { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } as const;

  it('explains why committed Review cannot start before the first Git commit', async () =>
    runWithScmAccountScope('review-unborn', () => runWithRealGitScmRuntime(async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'review-unborn-'));
      const sessionId = 'unborn-review-session';
      const machineId = 'capture-machine';
      const registry = createScmBackendRegistry([createGitBackend()]);
      const records = createInMemoryReviewRecordPortV1();
      const captures = new Set<string>();
      const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
      const model = { kind: 'model', launch: { agentTarget, executionTarget: { serverId: 'home', machineId },
        directory: { kind: 'path', path: cwd } } } as const;
      try {
        runScmExecutable(cwd, 'git', ['init', '-b', 'main']);
        const executor = createActionExecutor({
          reviewRecords: () => records,
          resolveApiTokenGrantSessionMachineId: async () => machineId,
          scmActionExecute: async request => {
            const result = await executeScmActionOperation({
              actionId: request.actionId, workingDirectory: cwd, input: request.input, registry,
              authorizeSession: async id => id === sessionId,
            });
            const capture = ScmComparisonCaptureOutputSchema.safeParse(result);
            if (capture.success && capture.data.success) captures.add(capture.data.comparison.id);
            return result;
          },
          reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
          executionRunStart: async () => ({ runId: 'review-run', callId: 'call', sidechainId: 'sidechain' }),
          agentsBackendsList: async () => ({ items: [{ targetKey: buildBackendTargetKeyV2(agentTarget),
            agentTarget, label: 'Codex', enabled: true }] }),
          workflowAction: async () => { throw new Error('Review must refuse before launching a workflow'); },
        });
        const start = (input: Record<string, unknown>, reviewers: readonly [typeof reviewer | typeof model] = [reviewer]) =>
          executor.execute(REVIEW_START_ACTION_ID_V1, { cwd, sessionId, instructions: 'Review the changes.', reviewers, ...input },
            { surface: 'ui', serverId: 'home', executionRunTargetMachineId: machineId });
        const refusal = { ok: false, errorCode: 'scm_status_unavailable',
          error: 'This repository has no commit yet. Make one commit, then start the Review.' };
        expect.soft(await start({ scope: 'changes', changeType: 'committed',
          source: { kind: 'branch', head: 'HEAD', base: 'main' } })).toMatchObject(refusal);
        expect.soft(await start({ scope: 'changes', changeType: 'committed' }, [model])).toMatchObject(refusal);
        expect(await start({ scope: 'repository' })).toMatchObject({ ok: true });
        await writeFile(join(cwd, 'pending.txt'), 'first change\n');
        expect(await start({ scope: 'changes', changeType: 'uncommitted' })).toMatchObject({ ok: true });
      } finally {
        for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd, sessionId, comparisonId });
        await rm(cwd, { recursive: true, force: true });
      }
    })));

  it('refuses an ordinary commit-range Review with an explicitly selected path outside the capture', async () =>
    runWithScmAccountScope('review-range-validation', () => runWithRealGitScmRuntime(async () => {
      const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-range-validation-' });
      const cwd = fixture.rootPath;
      let comparisonId: string | undefined;
      try {
        await writeFile(join(cwd, fixture.trackedPath), 'Changed in the ordinary range\n');
        runScmExecutable(cwd, 'git', ['add', '--', fixture.trackedPath]);
        runScmExecutable(cwd, 'git', ['commit', '-m', 'change one file']);
        const headOid = runScmExecutable(cwd, 'git', ['rev-parse', 'HEAD']).trim();
        const source = { kind: 'revisionRange' as const, baseOid: fixture.headCommit, headOid };
        const captureComparison = async () => {
          const { comparison } = await captureScmComparison({ cwd, source });
          comparisonId = comparison.id;
          return comparison;
        };
        const comparison = await captureComparison();
        const reviewInput = ReviewStartInputSchema.parse({ cwd, source, selectedPaths: ['mistyped.txt'],
          instructions: 'Review these commits.', reviewers: [reviewer] });
        const reviewId = 'ordinary-range-with-invalid-path';
        const reviewRecords = createInMemoryReviewRecordPortV1();
        await expect(prepareReviewRoundV1({ reviewInput, comparison,
          reviewStart: { reviewId, subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: reviewReviewerIdsForStartV1(reviewInput) },
        }, { captureComparison, reviewRecords, startedAt: 1 })).rejects.toMatchObject({ rpcErrorCode: 'invalid_path' });
        expect(await reviewRecords.read(reviewId)).toBeNull();
      } finally {
        if (comparisonId) await deleteCapturedScmComparison({ cwd, comparisonId });
        await rm(cwd, { recursive: true, force: true });
      }
    })));

  it.each([
    { kind: 'range', selected: false },
    { kind: 'branch', selected: false },
    { kind: 'pull-request', selected: false },
    { kind: 'new-commits', selected: false },
    { kind: 'new-commits', selected: true },
  ] as const)('starts native reviewers with the admitted $kind comparison (files selected: $selected)', async scenario =>
    runWithScmAccountScope('review-native-scope', () => runWithRealGitScmRuntime(async () => {
      const { kind, selected } = scenario;
      const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-native-scope-' });
      const cwd = fixture.rootPath;
      const sessionId = 'scope-session';
      const target = { kind: 'machine', machineId: 'scope-machine' } as const;
      const { workspaceIntegration: _workspaceIntegration, ...gitBackend } = createGitBackend();
      const registry = createScmBackendRegistry([gitBackend]);
      const records = createInMemoryReviewRecordPortV1();
      const captures = new Set<string>();
      const git = (...args: string[]) => runScmExecutable(cwd, 'git', args).trim();
      const locator = { providerId: 'github', repository: 'owner/repo', number: 17 };
      const pullRequest = { kind: 'pullRequest', locator: { ...locator, sourceAction: {
        action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles }, input: {},
      } } } as const;
      let head = fixture.headCommit;
      const paths = ['first.txt', 'second.txt'];
      const commit = async (version: string) => {
        for (const path of paths) await writeFile(join(cwd, path), version);
        git('add', '--', ...paths);
        git('commit', '-m', version);
        head = git('rev-parse', 'HEAD');
      };
      const readPullRequestComparisonPage: ReadPullRequestComparisonPage = async ({ projection }) => projection === 'head'
        ? { kind: 'pullRequestHead', locator, headOid: head }
        : { kind: 'changedFiles', rows: paths.map(path => ({
            path, status: 'added' as const, diffAvailable: true, evidence: { state: 'available' as const, patch: '@@ -0,0 +1 @@\n+change\n' },
          })), omittedRowCount: 0, projectionTruncated: false,
          comparison: { locator, beforeOid: fixture.headCommit, baseOid: fixture.headCommit, headOid: head,
            totalFileCount: paths.length, enumeratedFileCount: paths.length, freshness: 'current',
            inventory: 'complete', content: 'complete', reasons: [] },
        };
      const scmActionExecute: NonNullable<ActionExecutorDeps['scmActionExecute']> = async request => {
        const response = await executeScmActionOperation({ actionId: request.actionId, input: request.input, workingDirectory: cwd,
          registry, authorizeSession: async id => id === sessionId, readPullRequestComparisonPage });
        const capture = ScmComparisonCaptureOutputSchema.safeParse(response);
        if (capture.success && capture.data.success) captures.add(capture.data.comparison.id);
        return response;
      };
      try {
        await commit('first commit');
        const priorHead = head;
        const source: ScmComparisonSource = kind === 'range' ? { kind: 'revisionRange', baseOid: fixture.headCommit, headOid: head }
          : kind === 'branch' ? { kind: 'branch', base: fixture.headCommit, head: 'HEAD' } : pullRequest;
        const captured = await captureScmComparison({ cwd, source, sessionId, readPullRequestComparisonPage });
        captures.add(captured.comparison.id);
        const captureInput = { cwd, source, sessionId, comparisonId: captured.comparison.id };
        const reviewInput = ReviewStartInputSchema.parse({ sessionId, cwd, source, instructions: 'Review these changes.',
          ...(selected ? { selectedFiles: paths } : {}),
          reviewers: [{ kind: 'engine', engineId: 'coderabbit' }, { kind: 'engine', engineId: 'deepsec' },
            { kind: 'model', launch: {
              agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
              executionTarget: { serverId: 'home', machineId: target.machineId }, directory: { kind: 'path', path: cwd },
            } }],
        });
        const reviewerIds = reviewReviewerIdsForStartV1(reviewInput);
        const initial = await prepareReviewRoundV1({ reviewInput, comparison: captured.comparison,
          reviewStart: { reviewId: 'scope-review', subjectKind: 'comparison', sourceKind: 'direct', reviewerIds,
            comparisonId: captured.comparison.id, comparisonCapture: { input: captureInput, target } },
        }, { reviewRecords: records, comparisonTarget: target, startedAt: 1, workflowRunId: 'original-review-workflow',
          captureComparison: async () => { throw new Error('Expected to use the captured comparison'); },
        });
        const graph = buildReviewStepsWorkflowV1(reviewInput, initial.reviewRound, captured.comparison, captureInput);
        const materialize = (replay?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['replay']) =>
          materializeWorkflowAcceptedSnapshotV1({ definition: graph.definition, replay, admission: { kind: 'user' },
            context: { inputs: { ...graph.inputs, ...(replay ? { previousRoundContext: { scope: 'new_commits', runId: 'original-review-workflow' } } : {}) }, source: { kind: 'inline' }, machineId: target.machineId,
              executionTarget: { kind: 'detached_run' }, workspaceTarget: { project: { machineId: target.machineId, directory: cwd, checkoutRootPath: cwd } },
              authorization: { principal: { kind: 'host' } } },
            effects: { resolveTargetAvailability: async () => true,
              readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
          });
        const accepted = await materialize();
        if (!accepted.ok) throw new Error(JSON.stringify(accepted));
        if (kind === 'new-commits') {
          await records.settle({ ...initial.reviewRound, runs: [], outcome: 'completed', finishedAt: 2,
            reviewerOutcomes: reviewerIds.map(key => ({ key, outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' } })),
          });
          await commit('second commit');
        }
        const run = kind === 'new-commits' ? await materialize({ snapshot: accepted.snapshot, reviewScope: 'new_commits' }) : accepted;
        if (!run.ok) throw new Error(JSON.stringify(run));
        const declarations = [CODERABBIT_MANIFEST, DEEPSEC_MANIFEST].map(value => PluginPortableReleaseManifestV1Schema.parse(value));
        const agents = declarations.flatMap(manifest => manifest.contributes.agents.map(definition =>
          projectManifestAgentContribution({ pluginId: manifest.id, provenance: 'first_party', source: { kind: 'bundled' }, definition })));
        const profileCatalog = buildExecutionRunProfileCatalog(declarations.flatMap(manifest =>
          manifest.contributes.executionRunProfiles.map(definition => ({ pluginId: manifest.id, sourceCustody: { kind: 'development' as const, registeredRootId: manifest.id }, definition }))));
        const launched = new Map<string, unknown>();
        const executor = createActionExecutor({
          reviewRecords: () => records, scmActionExecute,
          resolveApiTokenGrantSessionMachineId: async () => target.machineId,
          executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: target.machineId }),
          reviewEnginesList: query => buildReviewEngineInventory({ ...query, profileCatalog,
            registrySnapshot: { agentDefinitionsById: new Map(agents.map(agent => [agent.id, agent])), executionRunProfiles: [] },
            acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: [] } } }),
          executionRunStart: async (_sessionId, request) => {
            const input = request.intentInput;
            const engineId = String(input?.engineId);
            launched.set(engineId, input);
            return { runId: `run-${engineId}`, callId: 'call', sidechainId: 'sidechain' };
          },
        });
        const context = { surface: 'ui', authority: 'present_user', bypassApprovals: true, externalActionTarget: target,
          actionCaller: { kind: 'workflowRun', runId: 'scope-workflow', authorization: reviewWorkflowAuthorization } } as const;
        const leaves = collectWorkflowLeavesV1(run.snapshot.definition);
        const prepare = leaves.find(leaf => leaf.kind === 'action' && leaf.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1);
        if (prepare?.kind !== 'action') throw new Error('Expected the Review preparation');
        let prepared: unknown;
        const runtime = {
          inputs: run.snapshot.inputs,
          resolveResult: async () => StrictJsonValueSchema.parse(prepared),
          resolveWorkspace: async () => { throw new Error('Unexpected workspace reference'); },
        };
        const resolveInput = async (fields: typeof prepare.input) => Object.fromEntries((await Promise.all(
          Object.entries(fields).map(async ([name, binding]) => {
            try {
              return [name, await resolveWorkflowActionFieldBinding(binding, runtime, undefined, 'plain')];
            } catch (error) {
              if (binding.kind === 'result' && binding.optional && error instanceof WorkflowInputResolutionError
                && error.code === 'missing_reference') return undefined;
              throw error;
            }
          }))).filter(entry => entry !== undefined));
        const prepareResult = await executor.execute(REVIEW_PREPARE_ROUND_ACTION_ID_V1, await resolveInput(prepare.input), context);
        if (!prepareResult.ok) throw new Error(JSON.stringify(prepareResult));
        prepared = ReviewPreparedRoundV1Schema.parse(prepareResult.result);
        expect(prepared).toMatchObject({ scmReviewScope: { selectedPaths: paths },
          ...(kind === 'new-commits' ? { comparison: { source: { kind: 'revisionRange', baseOid: priorHead, headOid: head } } } : {}) });
        const ordinary = leaves.find(leaf => leaf.kind === 'step');
        if (ordinary?.kind !== 'step') throw new Error('Expected the ordinary reviewer');
        const prompt = await materializeWorkflowStepInput({ document: ordinary.document, references: ordinary.input, runtime });
        for (const path of paths) expect(prompt.text).toContain(path);
        const starts = [];
        for (const leaf of leaves) {
          if (leaf.kind === 'action' && leaf.actionId === REVIEW_START_ACTION_ID_V1) {
            starts.push(await executor.execute(REVIEW_START_ACTION_ID_V1, await resolveInput(leaf.input), context));
          }
        }
        if (selected) {
          expect(starts[0]).toMatchObject({ ok: true, result: { perEngineOutcome: [{ outcome: 'launch_failed',
            errorCode: 'review_scope_unsupported', error: 'review_scope_unsupported' }] } });
          expect(launched.has('coderabbit')).toBe(false);
          expect(launched.get('deepsec')).toMatchObject({ selectedPaths: paths });
        } else {
          expect(starts[0]).toMatchObject({ ok: true, result: { results: [{ ok: true, result: { runId: 'run-coderabbit' } }] } });
          expect(launched.get('coderabbit')).toHaveProperty('comparisonId');
          expect(launched.get('coderabbit')).not.toHaveProperty('selectedPaths');
        }
      } finally {
        for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd, sessionId, comparisonId });
        await rm(cwd, { recursive: true, force: true });
      }
    })));

  it('prepares successive partial rounds from the real captured PR and Git history', async () => runWithScmAccountScope('review-delta-capture', () => runWithRealGitScmRuntime(async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-delta-' });
    const cwd = fixture.rootPath;
    const sessionId = 'delta-session';
    const reviewId = 'delta-review';
    const target = { kind: 'machine', machineId: 'delta-machine' } as const;
    const records = createInMemoryReviewRecordPortV1();
    const captures = new Set<string>();
    const git = (...args: string[]) => runScmExecutable(cwd, 'git', args).trim();
    const baseOid = fixture.headCommit;
    const locator = { providerId: 'github', repository: 'owner/repo', number: 17 };
    const source = { kind: 'pullRequest', locator: { ...locator, sourceAction: {
      action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles }, input: {},
    } } } as const;
    const commit = async (...paths: string[]) => {
      const parent = git('rev-parse', 'HEAD');
      for (const path of paths) await writeFile(join(cwd, path), `${path} after ${parent}\n`);
      git('add', '--', ...paths);
      git('commit', '-m', paths.join(', '));
      return git('rev-parse', 'HEAD');
    };
    let liveHead = baseOid;
    const readPullRequestComparisonPage: ReadPullRequestComparisonPage = async ({ projection }) => projection === 'head'
      ? { kind: 'pullRequestHead', locator, headOid: liveHead }
      : { kind: 'changedFiles', rows: ['first.txt', 'unchanged.txt'].map(path => ({
          path, status: 'added' as const, diffAvailable: true, evidence: { state: 'available' as const, patch: `@@ -0,0 +1 @@\n+${path}\n` },
        })), omittedRowCount: 0, projectionTruncated: false,
          comparison: { locator, beforeOid: baseOid, baseOid, headOid: liveHead, totalFileCount: 2, enumeratedFileCount: 2,
            freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] },
        };
    const capture = async (input: Parameters<typeof captureScmComparison>[0]) => {
      const { comparison } = await captureScmComparison({ ...input, sessionId, readPullRequestComparisonPage });
      captures.add(comparison.id);
      return comparison;
    };
    try {
      const a = liveHead = await commit('first.txt', 'unchanged.txt');
      const initial = await capture({ cwd, source });
      const reviewInput = ReviewStartInputSchema.parse({ sessionId, cwd, source, selectedPaths: ['first.txt', 'unchanged.txt'],
        instructions: 'Review the PR.', reviewers: [reviewer] });
      const reviewerIds = reviewReviewerIdsForStartV1(reviewInput);
      const complete = (round: { reviewId: string; roundOrdinal: number }, finishedAt: number) => records.settle({
        ...round, runs: [], outcome: 'completed', finishedAt, reviewerOutcomes: reviewerIds.map(key => ({
          key, outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' },
        })),
      });
      const deps = { reviewRecords: records, comparisonTarget: target,
        captureComparison: async (input: import('@happier-dev/protocol/scm/diffSummary').ScmComparisonCaptureInput) => {
          if (!input.comparisonId) return capture({ ...input, source: input.source! });
          const retained = await readCapturedScmComparison({ cwd, sessionId, comparisonId: input.comparisonId });
          if (!retained) throw new Error('Expected the retained comparison');
          return retained.comparison;
        },
        readPullRequestHead: async ({ source: live }: { source: Extract<ScmComparisonSource, { kind: 'pullRequest' }> }) =>
          (await readPullRequestComparisonHead({ source: live, readPage: readPullRequestComparisonPage }))?.headOid ?? null,
        readHistory: async (input: ScmLogListRequest) => ScmLogListResponseSchema.parse(await executeScmActionOperation({
          actionId: 'scm.log.list', input, workingDirectory: cwd, registry: createScmBackendRegistry([createGitBackend()]),
        })),
      };
      let prepared = await prepareReviewRoundV1({ reviewInput, comparison: initial,
        reviewStart: { reviewId, subjectKind: 'comparison', sourceKind: 'direct', reviewerIds,
          comparisonId: initial.id, comparisonCapture: { input: { cwd, source, comparisonId: initial.id }, target } },
      }, { ...deps, startedAt: 1 });
      expect(await complete(prepared.reviewRound, 2)).toMatchObject({ state: 'completed', reviewedHead: a });
      const another = (scope: 'all_changes' | 'new_commits' = 'new_commits') => ({
        reviewInput, reviewRound: prepared.reviewRound, comparisonCapture: { cwd, source }, previousRoundContext: { scope },
      });
      const workflowSelectedPaths = async (round: typeof prepared.reviewRound,
        captured: Parameters<typeof buildReviewStepsWorkflowV1>[3], current: typeof prepared) => {
        const graph = buildReviewStepsWorkflowV1(reviewInput, round, initial, captured);
        const materialize = (replay?: Parameters<typeof materializeWorkflowAcceptedSnapshotV1>[0]['replay']) =>
          materializeWorkflowAcceptedSnapshotV1({ definition: graph.definition, replay, admission: { kind: 'user' },
            context: { inputs: graph.inputs, source: { kind: 'inline' }, machineId: target.machineId,
              executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId: target.machineId, directory: cwd, checkoutRootPath: cwd } },
              authorization: { principal: { kind: 'host' } } },
            effects: { resolveTargetAvailability: async () => true,
              readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))) },
          });
        const initialRun = await materialize();
        if (!initialRun.ok) throw new Error(JSON.stringify(initialRun));
        const replayRun = await materialize({ snapshot: initialRun.snapshot, reviewScope: 'new_commits' });
        if (!replayRun.ok) throw new Error(JSON.stringify(replayRun));
        const reviewerInput = collectWorkflowLeavesV1(replayRun.snapshot.definition)
          .find(leaf => leaf.kind === 'action' && leaf.actionId === 'review.start');
        if (reviewerInput?.kind !== 'action') throw new Error('Expected the materialized native reviewer');
        const selectedPaths = await resolveWorkflowActionFieldBinding(reviewerInput.input.selectedPaths!, {
          inputs: graph.inputs,
          resolveResult: async producer => {
            expect(producer.blockId).toBe('prepare');
            return StrictJsonValueSchema.parse(current);
          },
          resolveWorkspace: async () => { throw new Error('Unexpected workspace reference'); },
        });
        expect(replayRun.snapshot.authoredDefinition).toEqual(initialRun.snapshot.authoredDefinition);
        return selectedPaths;
      };
      const personInput = ReviewStartInputSchema.parse({ ...reviewInput, reviewers: [
        { kind: 'person', principal: { kind: 'account', accountId: 'requested-person' }, required: true },
      ] });
      const personReview = await prepareReviewRoundV1({ reviewInput: personInput, comparison: initial,
        reviewStart: { reviewId: 'person-review', subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: reviewReviewerIdsForStartV1(personInput),
          initialState: 'completed', comparisonId: initial.id, comparisonCapture: { input: { cwd, source, comparisonId: initial.id }, target } },
      }, { ...deps, startedAt: 1 });
      let pageRangeIndex = false;
      const firstRangePagePaths: string[] = [];
      const accountId = 'account-1';
      const priorWorkflowId = '11111111-1111-4111-8111-111111111111';
      const storedRuns = new Map<string, ReturnType<typeof createWorkflowRunStorageTestkit>>();
      const project = { machineId: target.machineId, directory: cwd };
      const workflowOwner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => accountId,
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: path => path,
        prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project: { ...project, checkoutRootPath: cwd } } }),
        definitions: { get: async () => { throw new Error('Expected the accepted inline Workflow'); } },
        randomBytes: () => { throw new Error('Plain Account requires no key'); },
        resolveMaterializationContext: async () => ({ effects: {
          resolveTargetAvailability: async () => true,
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
        } }),
        storage: { execute: async operation => {
          if (typeof operation.runId !== 'string') throw new Error('Expected a Workflow Run ID');
          let run = storedRuns.get(operation.runId);
          if (!run) {
            // Home storage retains the accepted program and the prior Run's terminal state.
            run = createWorkflowRunStorageTestkit({ runId: operation.runId, accountId, machineId: target.machineId,
              origin: { kind: 'direct' }, state: operation.runId === priorWorkflowId ? 'succeeded' : 'queued' });
            storedRuns.set(operation.runId, run);
          }
          return await run.execute(operation);
        } },
      });
      const executor = createActionExecutor({ reviewRecords: () => records,
        workflowAction: createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, runs: workflowOwner }),
        resolveApiTokenGrantSessionMachineId: async () => target.machineId,
        scmActionExecute: async request => {
          if (request.actionId === 'scm.log.list') return deps.readHistory(ScmLogListRequestSchema.parse(request.input));
          expect(request.actionId).toBe('scm.diffSummary.capture');
          const actionInput = ScmComparisonCaptureActionInputSchema.parse(request.input);
          if (actionInput.projection?.kind === 'pullRequestHead') return executeScmActionOperation({ actionId: request.actionId,
            workingDirectory: cwd, input: actionInput, authorizeSession: async id => id === sessionId, readPullRequestComparisonPage });
          const scoped = ScmComparisonCaptureInputSchema.parse(actionInput);
          const comparison = await deps.captureComparison(scoped);
          // Exercise the real transport projector at a one-row page boundary.
          const projection = pageRangeIndex && comparison.source.kind === 'revisionRange' && scoped.projection
            ? { ...scoped.projection, limit: 1 } : scoped.projection;
          const page = projectCapturedComparison({ comparison, metadata: { source: comparison.source, sourceKey: comparison.id } }, projection);
          if (pageRangeIndex && comparison.source.kind === 'revisionRange' && !scoped.comparisonId && page.success) {
            expect(page.page?.nextCursor).toBe(1);
            firstRangePagePaths.push(...page.comparison.inventory.files.map(file => file.path));
          }
          return page;
        },
      });
      await expect(prepareReviewRoundV1(another(), { ...deps, startedAt: 3 })).rejects.toMatchObject({ rpcErrorCode: 'no_new_commits' });
      const noBaseline = await prepareReviewRoundV1({ reviewInput: ReviewStartInputSchema.parse({ ...reviewInput, source: undefined, selectedPaths: undefined, scope: 'repository' }),
        reviewStart: { reviewId: 'without-sealed-head', subjectKind: 'repository', sourceKind: 'direct', reviewerIds },
      }, { ...deps, startedAt: 1 });
      await complete(noBaseline.reviewRound, 2);
      await expect(prepareReviewRoundV1({ ...another(), reviewRound: noBaseline.reviewRound },
        { ...deps, startedAt: 3 })).rejects.toMatchObject({ rpcErrorCode: 'baseline_unavailable' });
      expect((await records.read(noBaseline.reviewRound.reviewId))?.rounds).toHaveLength(1);
      let previous = a;
      for (const [index, path] of ['second.txt', 'third.txt'].entries()) {
        liveHead = await commit('first.txt', path);
        const latest = (await records.read(reviewId))!.rounds.at(-1)!;
        const request = { reviewInput: ReviewStartInputSchema.parse({ ...reviewInput, comparisonId: latest.comparisonId, source: undefined }),
          reviewRound: prepared.reviewRound,
          comparisonCapture: latest.comparisonCapture?.input, previousRoundContext: { scope: 'new_commits' },
        };
        const timing = { ...deps, startedAt: 3 + index * 2, workflowRunId: `round-workflow-${index}` };
        const workflow = await executor.execute('review.prepare_round', request, { surface: 'ui', authority: 'present_user',
          actionCaller: { kind: 'workflowRun', runId: timing.workflowRunId, authorization: reviewWorkflowAuthorization },
          externalActionTarget: target });
        if (!workflow.ok) throw new Error(JSON.stringify(workflow));
        prepared = ReviewPreparedRoundV1Schema.parse(workflow.result);
        expect(prepared.scmReviewScope?.selectedPaths).toEqual(['first.txt']);
        expect(prepared.comparison).toMatchObject({
          source: { kind: 'revisionRange', baseOid: previous, headOid: liveHead },
          inventory: { files: [{ path: 'first.txt' }, { path }] },
        });
        const nativeStart = await ReviewProfile.prepareStartParams!({ cwd, sessionId,
          request: ExecutionRunStartRequestSchema.parse({ intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            instructions: reviewInput.instructions, permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            intentInput: { ...reviewInput, comparisonId: prepared.comparisonId, reviewRound: prepared.reviewRound },
          }),
          preparedReviewScmScope: prepared.scmReviewScope,
        });
        expect(nativeStart?.intentInput).toMatchObject({
          selectedPaths: ['first.txt', 'unchanged.txt'],
          scmReviewScope: { selectedPaths: ['first.txt'] },
          comparison: { inventory: { files: [{ path: 'first.txt' }] } },
        });
        expect((await records.read(reviewId))?.rounds.at(-1)).toMatchObject({
          ordinal: index + 2, reviewedHead: liveHead, comparisonCapture: { input: { source: prepared.comparison?.source } },
        });
        expect(records.readMetadata(reviewId)?.subjectKind).toBe('pull_request');
        if (index === 0) {
          expect(await workflowSelectedPaths(request.reviewRound, request.comparisonCapture, prepared)).toEqual(['first.txt']);
          const direct = await executor.execute('review.new_round', { reviewId: personReview.reviewRound.reviewId, scope: 'new_commits' },
            { surface: 'ui', authority: 'present_user', externalActionTarget: target, bypassApprovals: true });
          expect(direct).toMatchObject({ ok: true, result: { comparisonId: prepared.comparisonId } });
          expect((await records.read(personReview.reviewRound.reviewId))?.rounds.at(-1)).toMatchObject({ ordinal: 2, reviewedHead: liveHead });
        }
        const admittedHead = liveHead;
        liveHead = a;
        expect(await prepareReviewRoundV1(request, timing)).toMatchObject({
          reviewRound: prepared.reviewRound, comparisonId: prepared.comparisonId,
        });
        liveHead = admittedHead;
        await complete(prepared.reviewRound, 4 + index * 2);
        previous = liveHead;
      }
      liveHead = a;
      await expect(prepareReviewRoundV1(another(), { ...deps, startedAt: 7 })).rejects.toMatchObject({ rpcErrorCode: 'baseline_not_ancestor' });
      expect((await records.read(reviewId))?.rounds).toHaveLength(3);
      liveHead = previous;
      const full = await prepareReviewRoundV1(another('all_changes'), { ...deps, startedAt: 7 });
      expect(full.comparison).toMatchObject({ source: { kind: 'pullRequest' }, endpoints: { before: baseOid, after: previous } });
      expect(full.scmReviewScope?.selectedPaths).toEqual(['first.txt', 'unchanged.txt']);

      // Both choices already opened the same sealed person-only round before either writes.
      const sealed = (await records.read(personReview.reviewRound.reviewId))!;
      const firstChoice = prepareReviewHumanRoundV1(sealed, { ...deps, scope: 'new_commits', startedAt: 8 });
      const secondChoice = prepareReviewHumanRoundV1(sealed, { ...deps, scope: 'new_commits', startedAt: 9,
        captureComparison: async input => { await firstChoice; return deps.captureComparison(input); },
      });
      const repeated = await Promise.all([firstChoice, secondChoice]);
      expect(repeated.map(result => result.reviewRound.roundOrdinal).sort()).toEqual([3, 4]);
      expect((await records.read(sealed.reviewId))?.rounds.slice(-2).map(round => round.comparisonCapture?.input.source)).toEqual([
        { kind: 'revisionRange', baseOid: sealed.rounds[1].reviewedHead, headOid: previous },
        { kind: 'revisionRange', baseOid: sealed.rounds[1].reviewedHead, headOid: previous },
      ]);

      await complete(full.reviewRound, 10);
      const priorCapture = (await records.read(reviewId))?.rounds.at(-1)?.comparisonCapture;
      if (!priorCapture || !full.comparison) throw new Error('Expected the completed PR capture');
      const graph = buildReviewStepsWorkflowV1(reviewInput, full.reviewRound, full.comparison, priorCapture.input);
      const startContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
        externalActionTarget: { ...target, project }, bypassApprovals: true } as const;
      const started = await executor.execute(WORKFLOW_RUN_START_ACTION_ID_V1, {
        runId: priorWorkflowId, source: { kind: 'inline', definition: graph.definition }, inputs: graph.inputs,
      }, startContext);
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true, result: { run: { id: priorWorkflowId } } });
      const prepareReplay = async () => {
        const replay = await executor.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, {
          runId: priorWorkflowId, scope: 'new_commits',
        }, startContext);
        if (!replay.ok) throw new Error(JSON.stringify(replay));
        const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(replay.result);
        const stored = storedRuns.get(runId)?.acceptedEnvelope();
        if (!stored) throw new Error('Expected the accepted replay');
        const accepted = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(stored) });
        if (accepted.kind !== 'available') throw new Error('Expected to open the accepted replay');
        const leaf = collectWorkflowLeavesV1(accepted.content.definition)
          .find(block => block.kind === 'action' && block.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1);
        if (leaf?.kind !== 'action') throw new Error('Expected the accepted Prepare leaf');
        const runtime = { inputs: accepted.content.inputs,
          resolveResult: async () => { throw new Error('Prepare is the first leaf'); },
          resolveWorkspace: async () => { throw new Error('Unexpected workspace reference'); },
        };
        const input = Object.fromEntries(await Promise.all(Object.entries(leaf.input).map(async ([field, binding]) =>
          [field, await resolveWorkflowActionFieldBinding(binding, runtime)] as const)));
        return await executor.execute(REVIEW_PREPARE_ROUND_ACTION_ID_V1, input, { ...startContext,
          actionCaller: { kind: 'workflowRun', runId, authorization: accepted.content.authorization } });
      };

      const retainedHead = previous;
      git('commit', '--allow-empty', '-m', 'Advance the PR without changing any files');
      liveHead = git('rev-parse', 'HEAD');
      expect(liveHead).not.toBe(retainedHead);
      const empty = await prepareReplay();
      expect.soft(empty).toMatchObject({ ok: false, errorCode: 'no_changes_in_scope' });
      const personEmpty = await executor.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, {
        reviewId: sealed.reviewId, scope: 'new_commits',
      }, { surface: 'ui', authority: 'present_user', externalActionTarget: target, bypassApprovals: true });
      expect.soft(personEmpty).toMatchObject({ ok: false, errorCode: 'no_changes_in_scope' });
      const personAfterEmpty = await records.read(sealed.reviewId);
      expect(personAfterEmpty?.rounds).toHaveLength(4);
      expect(personAfterEmpty?.rounds.at(-1)?.reviewedHead).toBe(retainedHead);

      liveHead = await commit('outside-only.txt');
      const outside = await prepareReplay();
      expect.soft(outside).toMatchObject({ ok: false, errorCode: 'no_changes_in_scope' });
      const afterOutsideOnly = await records.read(reviewId);
      expect(afterOutsideOnly?.rounds).toHaveLength(4);
      expect(afterOutsideOnly?.rounds.at(-1)?.reviewedHead).toBe(retainedHead);

      liveHead = await commit('unchanged.txt');
      const scoped = await prepareReplay();
      if (!scoped.ok) throw new Error(JSON.stringify(scoped));
      const afterScopedChange = ReviewPreparedRoundV1Schema.parse(scoped.result);
      expect(afterScopedChange.scmReviewScope?.selectedPaths).toEqual(['unchanged.txt']);
      expect(afterScopedChange.comparison?.source).toEqual({ kind: 'revisionRange', baseOid: retainedHead, headOid: liveHead });
      expect((await records.read(reviewId))?.rounds.at(-1)).toMatchObject({
        ordinal: 5, reviewedHead: liveHead, comparisonCapture: { input: { source: afterScopedChange.comparison?.source } },
      });
      await complete(afterScopedChange.reviewRound, 14);
      liveHead = await commit('first.txt', 'middle-excluded.txt', 'unchanged.txt');
      pageRangeIndex = true;
      const runGit = createHostScmCommandRunner({ isCurrent: () => true });
      // Simulate unavailable patch bodies and a damaged raw inventory at the Git process boundary.
      const withGitOutput = <T>(enumeration: 'complete' | 'partial', execute: () => T): T =>
        runWithScmCommandRunner(async command => {
          if (!command.stdoutFilePath || !command.args.includes('--raw') || !command.args.includes(liveHead)) {
            return runGit(command);
          }
          if (command.args.includes('--patch')) {
            return { success: false, stdout: '', stderr: 'fixture patch unavailable', exitCode: 1 };
          }
          const result = await runGit(command);
          if (enumeration === 'partial' && result.success) {
            const [record, path] = (await readFile(command.stdoutFilePath, 'utf8')).split('\0');
            expect(path).toBe('first.txt');
            await writeFile(command.stdoutFilePath, [record, path, 'invalid raw record', ''].join('\0'));
          }
          return result;
        }, execute);
      const pagedRequest = another();
      const pagedContext = { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'workflowRun', runId: 'paged-round', authorization: reviewWorkflowAuthorization },
        externalActionTarget: target } as const;
      const later = await withGitOutput('complete', () => executor.execute('review.prepare_round', pagedRequest, pagedContext));
      expect(firstRangePagePaths).toEqual(['first.txt']);
      expect(later).toMatchObject({ ok: true, result: { scmReviewScope: { selectedPaths: ['first.txt', 'unchanged.txt'] } } });
      expect((await records.read(reviewId))?.rounds.at(-1)).toMatchObject({ ordinal: 6, reviewedHead: liveHead });
      if (!later.ok) throw new Error(JSON.stringify(later));
      const admitted = ReviewPreparedRoundV1Schema.parse(later.result);
      expect.soft(admitted.comparison?.inventory.files.map(file => file.path)).toEqual(['first.txt']);
      expect(await workflowSelectedPaths(pagedRequest.reviewRound, pagedRequest.comparisonCapture, admitted)).toEqual(['first.txt', 'unchanged.txt']);
      liveHead = a;
      expect(await executor.execute('review.prepare_round', pagedRequest, pagedContext)).toEqual(later);
      expect(firstRangePagePaths).toEqual(['first.txt']);
      expect((await records.read(reviewId))?.rounds).toHaveLength(6);

      liveHead = await commit('first.txt', 'unchanged.txt');
      await complete(admitted.reviewRound, 15);
      pageRangeIndex = false;
      const partial = await withGitOutput('partial', () => executor.execute('review.prepare_round',
        { ...another(), reviewRound: admitted.reviewRound },
        { ...pagedContext, actionCaller: { ...pagedContext.actionCaller, runId: 'damaged-inventory' } }));
      expect(partial).toMatchObject({ ok: false, errorCode: 'baseline_unavailable' });
      expect((await records.read(reviewId))?.rounds).toHaveLength(6);
    } finally {
      for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd, sessionId, comparisonId });
      await rm(cwd, { recursive: true, force: true });
    }
  })));

  it('retains an admitted Session capture when its Review executes detached', async () => runWithScmAccountScope('review-detached-capture', () => runWithRealGitScmRuntime(async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-detached-capture-' });
    const records = createInMemoryReviewRecordPortV1();
    const bindings: { reviewId: string; roundOrdinal: number }[] = [];
    const registry = createScmBackendRegistry([createGitBackend()]);
    let admitted = true;
    let comparisonId: string | undefined;
    const operation = (input: unknown) => executeScmActionOperation({
      actionId: 'scm.diffSummary.capture', workingDirectory: fixture.rootPath, input, registry,
      // The Session access lookup crosses the server transport boundary.
      authorizeSession: async sessionId => admitted && sessionId === 'capture-session',
    });
    try {
      await writeFile(join(fixture.rootPath, fixture.trackedPath), 'Session-owned change\n');
      const source = { kind: 'workingTree' as const, area: 'both' as const };
      const captured = ScmComparisonCaptureOutputSchema.parse(await operation({ cwd: fixture.rootPath, sessionId: 'capture-session', source }));
      expect(captured.success).toBe(true);
      if (!captured.success) throw new Error('Expected the admitted Session capture');
      comparisonId = captured.comparison.id;
      const executor = createActionExecutor({ reviewRecords: () => records,
        resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
        scmActionExecute: request => operation(request.input),
        reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
        executionRunCheckProtocolV2: async () => ({ ok: true }),
        executionRunStart: async (_sessionId, input) => {
          bindings.push(ReviewPreparedRoundV1Schema.shape.reviewRound.parse(input.intentInput?.reviewRound));
          return { runId: 'detached-review-run', callId: 'call', sidechainId: 'sidechain' };
        },
      });
      const reviewInput = { sessionId: 'capture-session', cwd: fixture.rootPath, source, comparisonId,
        instructions: 'Review the saved Session comparison.', reviewers: [reviewer] };
      const started = await executor.execute('review.start', reviewInput, { surface: 'ui',
        defaultSessionId: 'capture-session',
        executionRunTargetMachineId: 'capture-machine',
        agentStartContext: {
          caller: { kind: 'originless', runId: 'review-workflow', runDepth: 0 },
          baseline: { machineId: 'capture-machine', directory: fixture.rootPath },
          ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only',
        },
        actionCaller: { kind: 'workflowRun', runId: 'review-workflow',
          authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'read-only' } },
      });
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      const binding = bindings[0];
      if (!binding) throw new Error('Expected a detached Review admission');
      const capture = (await records.read(binding.reviewId))?.rounds[0]?.comparisonCapture?.input;
      const request = { reviewRound: binding, reviewInput, comparisonCapture: capture, previousRoundContext: null };
      const prepared = await executor.execute('review.prepare_round', request, { surface: 'ui' });
      expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true,
        result: { comparison: { id: comparisonId, inventory: { files: [{ path: fixture.trackedPath }] } } } });
      admitted = false;
      await expect(executor.execute('review.prepare_round', request, { surface: 'ui' }))
        .resolves.toMatchObject({ ok: false, errorCode: 'DIFF_UNAVAILABLE' });
    } finally {
      if (comparisonId) await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId: 'capture-session', comparisonId });
      await rm(fixture.rootPath, { recursive: true, force: true });
    }
  })));

  it.each(['committed', 'workingTree', 'verbatimConfig', 'movedHead', 'included'] as const)(
    'consumes the admitted %s comparison and typed options through the registered CodeRabbit adapter', async scenario =>
      runWithScmAccountScope('review-capture-coderabbit', () => runWithRealGitScmRuntime(async () => {
        const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-coderabbit-capture-' });
        const records = createInMemoryReviewRecordPortV1();
        const captures = new Set<string>();
        const requests: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
        const activation = await createPluginTestkit({ manifest: CODERABBIT_MANIFEST, module: { activate: activateCodeRabbit } });
        const registry = createScmBackendRegistry([createGitBackend()]);
        const bytes = new TextEncoder().encode(JSON.stringify({ type: 'complete', status: 'review_completed', outcome: 'completed', findings: 0 }) + '\n');
        let listener: ((chunk: PluginProcessOutput) => void) | undefined;
        // Only the vendor process is substituted; its ordinary adapter folds NDJSON.
        const spawn: PluginServices['exec']['spawn'] = vi.fn(async () => ({
          write: async () => {}, closeStdin: async () => {}, dispose: async () => {},
          waitForExit: async () => ({ observed: { kind: 'exit', exitCode: 0 }, requestedBy: { kind: 'none' } }),
          onOutput(callback) { listener = callback; return { dispose() { listener = undefined; } }; },
          async wait() {
            listener?.({ sequence: 0, stream: 'stdout', data: bytes });
            return { termination: { observed: { kind: 'exit' as const, exitCode: 0 }, requestedBy: { kind: 'none' as const } },
              stdout: bytes, stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false };
          },
        }));
        try {
          await writeFile(join(fixture.rootPath, fixture.trackedPath), 'selected captured change\n');
          const committed = scenario === 'committed' || scenario === 'movedHead';
          if (committed || scenario === 'included') runScmExecutable(fixture.rootPath, 'git', ['add', '--', fixture.trackedPath]);
          if (committed) runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'selected captured change']);
          const capturedHead = runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD']);
          const source = committed
            ? { kind: 'branch' as const, base: fixture.headCommit, head: 'HEAD' }
            : { kind: 'workingTree' as const, area: scenario === 'included' ? 'included' as const : 'both' as const };
          const executor = createActionExecutor({ reviewRecords: () => records,
            resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
            // Machine transport remains a boundary; real SCM and Review owners run below it.
            scmActionExecute: async request => {
              const result = await executeScmActionOperation({
                actionId: request.actionId, input: request.input, workingDirectory: fixture.rootPath, registry,
                authorizeSession: async id => id === 'capture-session',
              });
              const captured = ScmComparisonCaptureOutputSchema.safeParse(result);
              if (captured.success && captured.data.success) captures.add(captured.data.comparison.id);
              return result;
            },
            reviewEnginesList: async () => ({ items: [{ value: 'coderabbit', label: 'CodeRabbit' }] }),
            executionRunStart: async (_sessionId, input) => {
              requests.push(ExecutionRunStartRequestSchema.parse(input));
              return { runId: 'coderabbit-captured-run', callId: 'call', sidechainId: 'sidechain' };
            },
          });
          const configFiles = scenario === 'verbatimConfig' ? ['review.md', ' '] : ['review.md', 'team.md'];
          const reviewInput = { sessionId: 'capture-session', cwd: fixture.rootPath, source,
            instructions: 'Review the captured comparison.', reviewers: [{ kind: 'engine' as const, engineId: 'coderabbit',
              options: { gate: 'major', configFiles } }] };
          const started = await executor.execute('review.start', reviewInput, { surface: 'ui' });
          expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
          const request = requests[0]!;
          const binding = ReviewPreparedRoundV1Schema.shape.reviewRound.parse(request.intentInput?.reviewRound);
          const capture = (await records.read(binding.reviewId))?.rounds[0]?.comparisonCapture?.input;
          const prepared = await executor.execute('review.prepare_round', { reviewRound: binding,
            reviewInput: { ...reviewInput, comparisonId: capture?.comparisonId }, comparisonCapture: capture,
            previousRoundContext: null }, { surface: 'ui' });
          expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true });
          if (!prepared.ok) throw new Error(prepared.error);
          const comparison = ReviewPreparedRoundV1Schema.parse(prepared.result).comparison;
          expect(comparison).toMatchObject({ source, endpoints: committed
            ? { before: fixture.headCommit, after: capturedHead } : { before: capturedHead } });
          if (scenario === 'movedHead') {
            await writeFile(join(fixture.rootPath, 'unrelated.txt'), 'later ambient defect\n');
            runScmExecutable(fixture.rootPath, 'git', ['add', '--', 'unrelated.txt']);
            runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'later ambient head']);
          }
          // Ordinary profile preparation rereads admitted capture identity, rather than trusting caller scope.
          const patch = await ReviewProfile.prepareStartParams!({ request, cwd: fixture.rootPath, sessionId: 'capture-session',
            resolveReviewScmScope: input => resolveReviewScmScope({ ...input, registry }) });
          const structuredInput = projectNativeJsonValueForTransport(patch?.intentInput);
          if (!isJsonObject(structuredInput)) throw new Error('Expected prepared review input');
          expect(structuredInput).toMatchObject({ comparisonId: comparison!.id,
            scmReviewScope: { status: 'supported', comparison: { endpoints: comparison!.endpoints } },
            engines: { coderabbit: { gate: 'major', configFiles } } });
          const factory = activation.registration('agents', 'coderabbit')?.factory;
          if (!factory) throw new Error('Expected registered CodeRabbit factory');
          const agent = await factory({ plugin: { id: CODERABBIT_MANIFEST.id, version: '0.0.0' },
            agent: { id: 'coderabbit' }, signal: new AbortController().signal });
          // Host services are the external invocation boundary; no internal review logic is mocked.
          const context = { plugin: { id: CODERABBIT_MANIFEST.id, version: '0.0.0' },
            contribution: { id: 'coderabbit', qualifiedId: `${CODERABBIT_MANIFEST.id}/agents/coderabbit` },
            surface: 'agent', signal: new AbortController().signal, agent: { id: 'coderabbit' },
            services: { availability: () => ({ status: 'available' }), exec: { spawn } },
          } as unknown as AgentRuntimeContext;
          const opened = await agent.executionRuns?.open({ kind: 'create', runId: 'coderabbit-captured-run', cwd: fixture.rootPath,
            profile: { pluginId: CODERABBIT_MANIFEST.id, localId: 'review' },
            input: { text: request.instructions, structuredInput } }, context);
          if (!opened) throw new Error('Expected registered execution run');
          const events: AgentExecutionRunEvent[] = [];
          try {
            opened.watch(event => events.push(event));
            await vi.waitFor(() => expect(['run-complete', 'run-failed']).toContain(events.at(-1)?.kind));
            if (scenario === 'movedHead') {
              expect(events.at(-1)).toMatchObject({ kind: 'run-failed', diagnostic: { code: 'coderabbit_scope_unsupported' } });
              expect(spawn).not.toHaveBeenCalled();
            } else {
              expect(events.at(-1)).toMatchObject({ kind: 'run-complete' });
              const output = events.flatMap(event => event.kind === 'output-delta' && event.channel === 'assistant' ? [event.text] : []).join('');
              expect(JSON.parse(output)).toMatchObject({ reviewOutcome: 'complete', findings: [] });
              expect(spawn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ args: [
                'review', '--agent', '--dir', fixture.rootPath,
                ...(committed ? ['--committed', '--base-commit', fixture.headCommit] : ['--uncommitted', '--include-untracked']),
                '--gate', 'major', '--config', ...configFiles,
              ] }), expect.anything());
            }
          } finally { await opened.dispose(); }
        } finally {
          await activation.dispose();
          for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId: 'capture-session', comparisonId });
          await rm(fixture.rootPath, { recursive: true, force: true });
        }
      })),
  );

  it('retains the real forge producer PR endpoints through Review admission instead of ambient Git', async () => runWithScmAccountScope('review-capture-pr-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-forge-pr-' });
    const repository = `${GITHUB_FIXTURE_OWNER}/${GITHUB_FIXTURE_REPOSITORY}`.toLowerCase();
    const mergeBase = 'c'.repeat(40);
    const records = createInMemoryReviewRecordPortV1();
    const captures = new Set<string>();
    const bindings: { reviewId: string; roundOrdinal: number }[] = [];
    // Only GitHub HTTP/credential materialization, Machine transport and native
    // Run are substituted. The forge admission and changed-files producer run.
    const http = createStubGithubTransport({ respond: request => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/pulls/1284/files')) return { status: 200, body: [{
        ...githubChangedFile({ filename: 'selected.ts', additions: 1, deletions: 1 }),
        patch: '@@ -1 +1 @@\n-before\n+after\n',
      }] };
      if (path.endsWith('/pulls/1284')) return { status: 200, body: { ...GITHUB_PULL_REQUEST_RESPONSE, changed_files: 1 } };
      return undefined;
    } });
    const baseInstance = createTriageSourceV1Fixture().configuredInstance;
    const token = encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'repository', repositoryKey: repository } });
    const instance = { ...baseInstance,
      instance: { ...baseInstance.instance, source: { pluginId: GITHUB_PLUGIN_ID, localId: 'github-forge' } },
      binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
      localInstanceKey: 'github.com', configuration: { v: 1, token },
    };
    const installedManifest = normalizePluginManifestV2(readBundledPluginManifestInput({
      manifestRelativePath: 'assets/bundled-plugin-manifests/scm-github.json',
    }, fileURLToPath(new URL('../../../', import.meta.url))));
    const github = await createPluginTestkit({ manifest: installedManifest, module: githubModule, services: {
      http: http.context.services.http, connectedAccounts: http.context.services.connectedAccounts,
    } });
    try {
      await writeFile(join(fixture.rootPath, 'unrelated.txt'), 'unrelated ambient change\n');
      runScmExecutable(fixture.rootPath, 'git', ['add', '--', 'unrelated.txt']);
      runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'unrelated ambient head']);
      const entry = await getGithubTriageEntry({ v: 1, instance,
        localRef: { kindId: 'pull-request', collisionScope: `github:${GITHUB_FIXTURE_REPOSITORY_ID}`, entryId: '1284' },
        lastKnownLocator: { v: 1, webUrl: GITHUB_PULL_REQUEST_RESPONSE.html_url, displayPath: 'PR #1284', routingToken: repository },
      }, http.context);
      if (entry.kind !== 'present' || entry.comparisonSource?.kind !== 'pullRequest') throw new Error('Expected the real forge comparison producer');
      const source = entry.comparisonSource;
      expect(source.locator.sourceAction).toBeDefined();
      expect(runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD'])).not.toBe(source.locator.headOid);
      const executor = createActionExecutor({ reviewRecords: () => records,
        resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
        scmActionExecute: async request => {
          const result = ScmComparisonCaptureActionOutputSchema.parse(await executeScmActionOperation({
            actionId: request.actionId, workingDirectory: fixture.rootPath, input: request.input,
            authorizeSession: async id => id === 'capture-session',
            readPullRequestComparisonPage: createPullRequestComparisonPageReader((action, sourceInput) =>
              github.invokeAction(action.localId, StrictJsonValueSchema.parse(sourceInput), { surface: 'plugin' })),
          }));
          if (result.success && 'comparison' in result) captures.add(result.comparison.id);
          return result;
        },
        reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
        executionRunStart: async (_sessionId, input) => {
          bindings.push(ReviewPreparedRoundV1Schema.shape.reviewRound.parse(input.intentInput?.reviewRound));
          return { runId: 'forge-pr-run', callId: 'call', sidechainId: 'sidechain' };
        },
      });
      const reviewInput = { sessionId: 'capture-session', cwd: fixture.rootPath, source,
        instructions: 'Review the selected pull request.', reviewers: [reviewer] };
      expect(await executor.execute('review.start', reviewInput, { surface: 'ui' })).toMatchObject({ ok: true });
      const binding = bindings[0]!;
      const capture = (await records.read(binding.reviewId))?.rounds[0]?.comparisonCapture?.input;
      expect(capture?.source).toEqual(source);
      const prepared = await executor.execute('review.prepare_round', { reviewRound: binding,
        reviewInput: { ...reviewInput, comparisonId: capture?.comparisonId }, comparisonCapture: capture,
        previousRoundContext: null }, { surface: 'ui' });
      expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true });
      if (!prepared.ok) throw new Error(prepared.error);
      // The reviewer reads the pull request's changed lines, not the record that routes to them.
      const reviewerInput = await materializeWorkflowStepInput({ document: { text: 'Review this change.', references: [], attachments: [] },
        references: [{ kind: 'input', name: 'prepared', path: [] }],
        runtime: { inputs: { prepared: StrictJsonValueSchema.parse(prepared.result) },
          resolveResult: async () => { throw new Error('unused'); }, resolveWorkspace: async () => { throw new Error('unused'); } } });
      expect(reviewerInput.text).toContain('-before\\n+after');
      expect(reviewerInput.text).not.toContain('sourceAction');
      const comparison = ReviewPreparedRoundV1Schema.parse(prepared.result).comparison;
      expect(comparison, JSON.stringify(comparison)).toMatchObject({ endpoints: { before: mergeBase, after: source.locator.headOid },
        pullRequest: { baseOid: source.locator.baseOid }, inventory: { state: 'complete', files: [{ path: 'selected.ts' }] } });
      expect(await resolveReviewScmScope({ cwd: fixture.rootPath, intentInput: { comparisonId: comparison!.id, comparison,
        selectedPaths: ['selected.ts'] } })).toMatchObject({ status: 'supported', selectedPaths: ['selected.ts'] });
      expect(await resolveReviewScmScope({ cwd: fixture.rootPath, intentInput: { comparisonId: comparison!.id, comparison,
        selectedPaths: ['unrelated.txt'] } })).toMatchObject({ status: 'unsupported', diagnostics: [{ code: 'invalid_path' }] });

      const reviewerIds = reviewReviewerIdsForStartV1(ReviewStartInputSchema.parse(reviewInput));
      await records.settle({ ...binding, runs: [], outcome: 'completed', finishedAt: Date.now(), reviewerOutcomes: reviewerIds.map(key => ({
        key, outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' },
      })) });
      const beforeHeadRead = http.requests.length;
      expect(await executor.execute('review.prepare_round', { reviewRound: binding,
        reviewInput: { ...reviewInput, comparisonId: capture?.comparisonId }, comparisonCapture: capture,
        previousRoundContext: { scope: 'new_commits' },
      }, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'workflowRun', runId: 'same-head-round', authorization: reviewWorkflowAuthorization },
        externalActionTarget: { kind: 'machine', machineId: 'capture-machine' } })).toMatchObject({ ok: false, errorCode: 'no_new_commits' });
      expect(http.requests.slice(beforeHeadRead).map(request => new URL(request.url).pathname)).toEqual([
        expect.stringMatching(/\/pulls\/1284$/),
      ]);
      expect((await records.read(binding.reviewId))?.rounds).toHaveLength(1);
    } finally {
      await github.dispose();
      for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId: 'capture-session', comparisonId });
      await rm(fixture.rootPath, { recursive: true, force: true });
    }
  }));

  it('opens the current Azure files for a new round and retains them on workflow replay', async () =>
    runWithScmAccountScope('azure-review-round', async () => {
      const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'azure-round-' });
      const cwd = fixture.rootPath;
      const sessionId = 'azure-review-session';
      const target = { kind: 'machine', machineId: 'azure-review-machine' } as const;
      const records = createInMemoryReviewRecordPortV1();
      const captures = new Set<string>();
      try {
        const commit = async (path: string) => {
          await writeFile(join(cwd, path), path);
          runScmExecutable(cwd, 'git', ['add', '--', path]);
          runScmExecutable(cwd, 'git', ['commit', '-m', path]);
          return runScmExecutable(cwd, 'git', ['rev-parse', 'HEAD']).trim();
        };
        const beforeOid = fixture.headCommit;
        const paths = ['first.txt', 'second.txt', 'third.txt'];
        const heads: string[] = [];
        for (const path of paths) heads.push(await commit(path));
        let current = 0;
        const baseUrl = 'https://dev.azure.com/example';
        const origin = normalizeAzureDevOpsBaseUrl(baseUrl);
        if (!origin.ok) throw new Error('Expected Azure origin');
        const repositoryId = 'f4b7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b';
        const projectId = '5feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d';
        const pluginId = 'happier.scm.forge.azure-devops';
        const account = { service: { pluginId, localId: AZURE_DEVOPS_CONNECTED_ACCOUNT_ID }, accountId: 'azure-account' };
        const initialInstance = createTriageSourceV1Fixture().configuredInstance;
        const instance = { ...initialInstance, instance: { ...initialInstance.instance, source: { pluginId, localId: 'azure-devops-forge' } },
          binding: { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, account }, localInstanceKey: baseUrl,
          configuration: encodeAzureSourceConfiguration(origin.origin) };
        const connection = { account, displayName: 'Example', state: 'connected' as const,
          connectedAccountOrigins: ['https://dev.azure.com'], connectedAccountBases: [baseUrl] };
        const services = {
          connectedAccounts: {
            async listAccounts() { return { status: 'complete' as const, accounts: [connection] }; },
            async getBinding(purpose: string) {
              return { purpose, service: account.service, account, target: { kind: 'account' as const, displayName: 'Example' } };
            },
            async materializeListedAccount() { return { kind: 'httpHeaders' as const, headers: { authorization: 'Basic fixture' } }; },
          },
          http: {
            async request({ url }: { url: string }) {
              const route = new URL(url).pathname;
              const iteration = /\/iterations\/(\d+)\/changes$/u.exec(route);
              const body = route.endsWith('/connectionData') ? { authenticatedUser: { id: projectId, providerDisplayName: 'Viewer' }, deploymentType: 'hosted', instanceId: repositoryId }
                : route.endsWith('/pullrequests/17') ? {
                  pullRequestId: 17, repository: { id: repositoryId, name: 'checkout', project: { id: projectId, name: 'Project' } },
                  title: 'Update checkout', status: 'active', createdBy: { id: projectId, displayName: 'Viewer' }, creationDate: '2026-08-01T10:00:00Z',
                  sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main',
                  lastMergeTargetCommit: { commitId: beforeOid }, lastMergeSourceCommit: { commitId: heads[current] },
                } : route.endsWith('/iterations') ? { value: heads.slice(0, current + 1).map((headOid, index) => ({
                  id: index + 1, sourceRefCommit: { commitId: headOid }, commonRefCommit: { commitId: beforeOid },
                })) } : iteration ? {
                  changeEntries: paths.slice(0, Number(iteration[1])).map(path => ({ changeType: 'add', item: { path: '/' + path } })),
                  nextSkip: 0, nextTop: 0,
                } : undefined;
              if (!body) throw new Error('Unexpected Azure route ' + route);
              return { status: 200, finalUrl: url, headers: { 'content-type': 'application/json' },
                body: new TextEncoder().encode(JSON.stringify(body)) };
            },
          },
        } as unknown as PluginInvocationContext['services'];
        const signal = new AbortController().signal;
        const context = { services, signal, plugin: { id: pluginId, version: '0.0.0' },
          caller: { kind: 'plugin', pluginId: 'happier.triage' }, surface: 'background' } as const;
        const collisionScope = buildAzureCollisionScope({ origin: origin.origin, repositoryId });
        if (!collisionScope) throw new Error('Expected Azure collision scope');
        const entry = await getAzureDevOpsSourceEntryAction({
          v: 1, instance, localRef: { kindId: 'pull-request', collisionScope, entryId: '17' },
          lastKnownLocator: { v: 1, routingToken: 'example/Project/checkout' },
        }, context as unknown as Parameters<typeof getAzureDevOpsSourceEntryAction>[1]);
        if (entry.kind !== 'present' || entry.comparisonSource?.kind !== 'pullRequest') throw new Error('Expected the Azure comparison source: ' + JSON.stringify(entry));
        const source = entry.comparisonSource;
        const readPullRequestComparisonPage = createPullRequestComparisonPageReader((_action, input) =>
          listAzureDevOpsIterationChanges(input, context as unknown as PluginInvocationContext));
        const captureComparison: Parameters<typeof prepareReviewRoundV1>[1]['captureComparison'] = async input => {
          if (input.comparisonId) {
            const retained = await readCapturedScmComparison({ ...input, comparisonId: input.comparisonId });
            if (!retained) throw new Error('Expected retained comparison');
            return retained.comparison;
          }
          if (!input.source) throw new Error('Expected comparison source');
          const { comparison } = await captureScmComparison({ ...input, source: input.source, readPullRequestComparisonPage });
          captures.add(comparison.id);
          return comparison;
        };
        const reviewInput = ReviewStartInputSchema.parse({ sessionId, cwd, source,
          instructions: 'Review the pull request.', reviewers: [reviewer] });
        const initial = await captureComparison({ cwd, source, sessionId });
        expect(initial).toMatchObject({ endpoints: { after: heads[0] }, inventory: { files: [{ path: paths[0] }] } });
        const reviewerIds = reviewReviewerIdsForStartV1(reviewInput);
        const first = await records.start({ reviewId: 'azure-review', title: 'Azure Review', sourceKind: 'direct',
          subjectKind: 'pull_request', reviewerIds, startedAt: 1, reviewedHead: heads[0],
          comparisonCapture: { target, input: { cwd, source, sessionId, comparisonId: initial.id } } });
        await records.settle({ ...first.reviewRound, runs: [], outcome: 'completed', finishedAt: 2,
          reviewerOutcomes: reviewerIds.map(key => ({ key, outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' } })) });
        const executor = createActionExecutor({ reviewRecords: () => records, resolveApiTokenGrantSessionMachineId: async () => target.machineId,
          scmActionExecute: async request => ScmComparisonCaptureActionOutputSchema.parse(await executeScmActionOperation({
            actionId: request.actionId, workingDirectory: cwd, input: request.input,
            authorizeSession: async id => id === sessionId, readPullRequestComparisonPage,
          })),
        });
        const request = { reviewInput, reviewRound: first.reviewRound, previousRoundContext: { scope: 'all_changes' },
          comparisonCapture: { cwd, source, sessionId, comparisonId: initial.id } };
        const actionContext = { surface: 'ui', authority: 'present_user', externalActionTarget: target,
          actionCaller: { kind: 'workflowRun', runId: 'azure-second-round', authorization: reviewWorkflowAuthorization } } as const;
        current = 1;
        const second = await executor.execute('review.prepare_round', request, actionContext);
        expect(second, JSON.stringify(second)).toMatchObject({ ok: true, result: { comparison: {
          endpoints: { after: heads[1] }, inventory: { files: [{ path: paths[0] }, { path: paths[1] }] },
        } } });
        if (!second.ok) throw new Error(second.error);
        const prepared = ReviewPreparedRoundV1Schema.parse(second.result);
        captures.add(prepared.comparisonId!);
        current = 2;
        expect(await executor.execute('review.prepare_round', request, actionContext)).toMatchObject({ ok: true, result: {
          reviewRound: prepared.reviewRound, comparisonId: prepared.comparisonId,
          comparison: { endpoints: { after: heads[1] }, inventory: { files: [{ path: paths[0] }, { path: paths[1] }] } },
        } });
        expect((await records.read(first.reviewRound.reviewId))?.rounds.map(round => round.reviewedHead)).toEqual(heads.slice(0, 2));
        expect(await captureComparison({ cwd, source, sessionId })).toMatchObject({ endpoints: { after: heads[0] } });
      } finally {
        const review = await records.read('azure-review');
        for (const round of review?.rounds ?? []) if (round.comparisonId) captures.add(round.comparisonId);
        for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd, sessionId, comparisonId });
        await rm(cwd, { recursive: true, force: true });
      }
    }));

  it('admits selected checkpoints with a legacy HEAD receipt without treating it as a turn commit', async () => runWithScmAccountScope('review-capture-turn-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-selected-turn-' });
    const sessionId = globalThis.crypto.randomUUID();
    const turnId = 'selected-turn';
    const scopeId = `${sessionId}:${fixture.rootPath}`;
    const refs = buildRepositoryCheckpointRefs({ scopeId, turnId });
    const context = await resolveGitCheckpointBackendContext({ cwd: fixture.rootPath });
    const captures = new Set<string>();
    try {
      if (!context || !refs.turnStart || !refs.turnFinal) throw new Error('Real checkpoint fixture unavailable');
      await writeFile(join(fixture.rootPath, 'selected.txt'), 'before selected turn\n');
      const before = await gitCheckpointAdapter.capture({ context, checkpointRef: refs.turnStart });
      await writeFile(join(fixture.rootPath, 'selected.txt'), 'after selected turn\n');
      const after = await gitCheckpointAdapter.capture({ context, checkpointRef: refs.turnFinal });
      if (!before.success || !after.success) throw new Error('Real checkpoint capture failed');
      await retainRepositoryCheckpointTurnEvidence({ cwd: fixture.rootPath, scopeId, turnChangeSet: {
        sessionId, turnId, seqRange: { startSeqInclusive: 1, endSeqInclusive: 2 }, status: 'completed',
        provider: 'agent', derivedAt: 1, files: [], repositoryCheckpoint: {
          version: 1, scopeId, startRef: refs.turnStart.ref, finalRef: refs.turnFinal.ref,
          baseRefSource: 'turn_start', contentConfidence: 'exact', attributionScope: 'shared_worktree',
          receipts: [...before.receipts, ...after.receipts.map(receipt => ({ ...receipt, headCommitSha: fixture.headCommit }))],
        },
      } });
      await writeFile(join(fixture.rootPath, 'unrelated.txt'), 'later worktree change\n');
      const records = createInMemoryReviewRecordPortV1();
      const bindings: { reviewId: string; roundOrdinal: number }[] = [];
      const executor = createActionExecutor({ reviewRecords: () => records,
        resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
        // Machine transport and native Run are boundaries; checkpoint capture,
        // persisted Review, round preparation and scope enforcement stay real.
        scmActionExecute: async request => {
          const result = ScmComparisonCaptureOutputSchema.parse(await executeScmActionOperation({
            actionId: request.actionId, workingDirectory: fixture.rootPath, input: request.input,
            authorizeSession: async id => id === sessionId,
          }));
          if (result.success) captures.add(result.comparison.id);
          return result;
        },
        reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
        executionRunStart: async (_sessionId, input) => {
          bindings.push(ReviewPreparedRoundV1Schema.shape.reviewRound.parse(input.intentInput?.reviewRound));
          return { runId: 'selected-turn-run', callId: 'call', sidechainId: 'sidechain' };
        },
      });
      const source = { kind: 'turnCheckpoint' as const, sessionId, turnId, evidenceMode: 'reconciled' as const };
      const reviewInput = { sessionId, cwd: fixture.rootPath, source, instructions: 'Review only the selected turn.', reviewers: [reviewer] };
      expect(await executor.execute('review.start', { ...reviewInput, source: { ...source, evidenceMode: 'committed' } },
        { surface: 'ui' })).toMatchObject({ ok: false, errorCode: 'CHECKPOINT_UNAVAILABLE' });
      expect(bindings).toHaveLength(0);
      expect(await executor.execute('review.start', reviewInput, { surface: 'ui' })).toMatchObject({ ok: true });
      const binding = bindings[0]!;
      const capture = (await records.read(binding.reviewId))?.rounds[0]?.comparisonCapture?.input;
      const prepared = await executor.execute('review.prepare_round', { reviewRound: binding,
        reviewInput: { ...reviewInput, comparisonId: capture?.comparisonId }, comparisonCapture: capture,
        previousRoundContext: null }, { surface: 'ui' });
      expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true });
      if (!prepared.ok) throw new Error(prepared.error);
      const comparison = ReviewPreparedRoundV1Schema.parse(prepared.result).comparison;
      expect(comparison).toMatchObject({ source: { kind: 'turnCheckpoint', sessionId, turnId },
        endpoints: { before: before.commitSha, after: after.commitSha }, inventory: { state: 'complete', files: [{ path: 'selected.txt' }] } });
      expect(await resolveReviewScmScope({ cwd: fixture.rootPath, intentInput: { comparisonId: comparison!.id, comparison,
        selectedPaths: ['unrelated.txt'] } })).toMatchObject({ status: 'unsupported', diagnostics: [{ code: 'invalid_path' }] });
    } finally {
      for (const comparisonId of captures) await deleteCapturedScmComparison({ cwd: fixture.rootPath, sessionId, comparisonId });
      await rm(fixture.rootPath, { recursive: true, force: true });
    }
  }));

  it.for([
    { name: 'first commit after opening a Session before git init', event: 'turnCommitted', snapshot: 'firstFromDirectory', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'first commit after opening a Session on unborn HEAD', event: 'turnCommitted', snapshot: 'firstFromUnborn', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'second commit in a turn starting on unborn HEAD', event: 'turnCommitted', snapshot: 'secondFromUnborn', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'last of two terminal commits to the same file', event: 'turnCommitted', snapshot: 'twoTerminal', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'reftable terminal commit followed by a checkout', event: 'turnCommitted', snapshot: 'reftable', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'Commit Action followed by checkout to an unrelated branch', event: 'turnCommitted', snapshot: 'actionCheckout', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'terminal commit followed by checkout to an unrelated branch', event: 'turnCommitted', snapshot: 'terminalCheckout', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'commit followed by additional edits', event: 'turnCommitted', snapshot: 'edit', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'missing commit checkpoint', event: 'turnCommitted', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'pruned checkpoint commit', event: 'turnCommitted', snapshot: 'pruned', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'checkpoint commit at a shallow boundary with an unavailable parent', event: 'turnCommitted', snapshot: 'shallowBoundary', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'missing Each turn snapshot', event: 'parentTurnCompleted', expectedKind: 'workingTree', expectedPath: 'pending.txt' },
    { name: 'terminal commit after a Commit Action', event: 'turnCommitted', snapshot: 'actionThenTerminal', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'person commits in the same folder during a tool-free turn', event: 'turnCommitted', snapshot: 'person', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'ambiguous starting reflog record', event: 'turnCommitted', snapshot: 'ambiguousReflogBoundary', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'absent opening reflog record', event: 'turnCommitted', snapshot: 'absentReflogBoundary', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'shared-branch fallback with an absent files HEAD log at turn start', event: 'turnCommitted', snapshot: 'sharedBranchMissingStart', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'shared-branch fallback with an absent reftable HEAD log at turn end', event: 'turnCommitted', snapshot: 'sharedBranchMissingEndReftable', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'expired starting reflog record', event: 'turnCommitted', snapshot: 'expiredReflogBoundary', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'commit against a longer reflog history', event: 'turnCommitted', snapshot: 'longHistory', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'terminal commit in a linked checkout', event: 'turnCommitted', snapshot: 'linkedTerminal', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'Commit Action in a linked checkout', event: 'turnCommitted', snapshot: 'linkedAction', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'checkout and reset without a commit in the turn', event: 'turnCommitted', snapshot: 'moved', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'fast-forward pull without a commit in the turn', event: 'turnCommitted', snapshot: 'pull', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'a fast-forward merge without a commit in the turn', event: 'turnCommitted', snapshot: 'fastForwardMerge', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'a commit after native turn completion', event: 'turnCommitted', snapshot: 'afterTurn', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'merge commit created by pull', event: 'turnCommitted', snapshot: 'pullMerge', expectedFailure: 'CHECKPOINT_UNAVAILABLE' },
    { name: 'merge commit from the terminal', event: 'turnCommitted', snapshot: 'merge', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'amend commit from the terminal', event: 'turnCommitted', snapshot: 'amend', expectedKind: 'turnCheckpoint', expectedPath: 'committed.txt' },
    { name: 'empty Each turn fallback', event: 'parentTurnCompleted' },
    { name: 'manually selected missing snapshot', event: null, expectedKind: 'turnCheckpoint' },
  ] as const)('starts Review with the right comparison for a $name', async (scenario, context) =>
    runWithScmAccountScope('review-automatic-turn-scope', () => runWithRealGitScmRuntime(async () => {
      const snapshot = 'snapshot' in scenario ? scenario.snapshot : undefined;
      const startsEmpty = snapshot === 'firstFromDirectory' || snapshot === 'firstFromUnborn' || snapshot === 'secondFromUnborn';
      const fixture = startsEmpty
        ? createUnsupportedScmBackendMethodFixture('review-automatic-turn-')
        : createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-automatic-turn-' });
      const { rootPath: cwd } = fixture;
      const sessionId = globalThis.crypto.randomUUID();
      const turnId = 'triggered-turn';
      const source = { kind: 'turnCheckpoint', sessionId, turnId, evidenceMode: 'reconciled' } as const;
      const captures = new Map<string, ScmComparison>();
      const bindings: { reviewId: string; roundOrdinal: number }[] = [];
      const records = createInMemoryReviewRecordPortV1();
      const session = createMutableApiSessionClientFixture({ overrides: { sessionId } });
      const host = createHostScmCommandRunner({ isCurrent: () => true });
      const reflogReads: number[] = [];
      const openSession = () => createRepositoryCheckpointPromptLifecycle({
        scmCommandRunner: async command => {
          if (!command.args.includes('-g')) return host(command);
          let fields = 0;
          const consume = command.stdoutConsumer;
          const result = await host(!consume ? command : {
            ...command,
            stdoutConsumer(chunk) {
              for (const byte of chunk) if (byte === 0) fields += 1;
              return consume(chunk);
            },
          });
          reflogReads.push(fields + result.stdout.split('\0').length - 1);
          return result;
        },
        session, runtimeDirectory: cwd, provider: 'agent', source: { protocol: 'native', agent: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      });
      const linkedCwd = `${cwd}-linked`;
      const gitAt = (directory: string, ...args: string[]) => runScmExecutable(directory, 'git', args).trim();
      const git = (...args: string[]) => gitAt(cwd, ...args);
      const repeatReset = () => execFileSync('git', ['reset', '--soft', 'HEAD'], {
        cwd, env: { ...process.env, GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' },
      });
      const stage = async (directory: string, path: string, content = `${path}\n`) => {
        await writeFile(join(directory, path), content);
        gitAt(directory, 'add', '--', path);
      };
      const commitByAction = async (directory: string, message: string) => {
        const result = ScmCommitCreateResponseSchema.parse(await executeScmActionOperation({
          actionId: SCM_COMMIT_CREATE_ACTION_ID_V1, workingDirectory: cwd, input: { cwd: directory, message },
          registry: createScmBackendRegistry([createGitBackend()]),
          authorizeSession: async id => id === sessionId,
        }));
        expect(result).toMatchObject({ success: true, publication: { state: 'published', candidateOid: expect.any(String) } });
        return result.publication!.candidateOid!;
      };
      function initRepository() {
        git('init');
        git('config', 'user.name', 'Test');
        git('config', 'user.email', 'test@example.com');
      }
      if (startsEmpty && snapshot !== 'firstFromDirectory') initRepository();
      const checkpoint = openSession();
      try {
        if (snapshot === 'linkedTerminal' || snapshot === 'linkedAction' || snapshot === 'pull'
          || snapshot === 'pullMerge' || snapshot === 'merge' || snapshot === 'fastForwardMerge') git('worktree', 'add', '-b', 'linked-review', linkedCwd);
        if (snapshot === 'pull' || snapshot === 'pullMerge' || snapshot === 'merge' || snapshot === 'fastForwardMerge') {
          await stage(linkedCwd, 'committed.txt', 'change from linked branch\n');
          gitAt(linkedCwd, 'commit', '-m', 'Upstream change');
        }
        if (snapshot === 'pullMerge') {
          await stage(cwd, 'local.txt');
          git('commit', '-m', 'Local divergent change before the turn');
        }
        if (snapshot === 'actionCheckout' || snapshot === 'terminalCheckout' || snapshot === 'moved') {
          git('checkout', '-b', 'unrelated-review-branch');
          await stage(cwd, 'unrelated-branch.txt');
          git('commit', '-m', 'Unrelated branch content');
          git('checkout', '--detach', fixture.headCommit);
        }
        if (snapshot === 'reftable' || snapshot === 'sharedBranchMissingEndReftable') {
          try {
            git('refs', 'migrate', '--ref-format=reftable');
          } catch (error) {
            if (error instanceof Error && /not a git command|unknown subcommand: .*migrate|reflogs are not yet supported/i.test(error.message)) {
              return context.skip('Git does not support migrating the fixture with its reflog to reftable');
            }
            throw error;
          }
          expect(git('rev-parse', '--show-ref-format')).toBe('reftable');
        }
        if (snapshot === 'sharedBranchMissingStart' || snapshot === 'sharedBranchMissingEndReftable') {
          git('worktree', 'add', '--force', linkedCwd, git('symbolic-ref', '--short', 'HEAD'));
          if (snapshot === 'sharedBranchMissingStart') {
            await rm(join(cwd, '.git', 'logs', 'HEAD'));
            expect(() => git('reflog', 'exists', 'HEAD')).toThrow();
          } else {
            git('reflog', 'exists', 'HEAD');
          }
        }
        if (snapshot === 'amend') {
          await stage(cwd, 'committed.txt', 'before amend\n');
          git('commit', '-m', 'Before the turn');
        }
        if (snapshot === 'longHistory' || snapshot === 'person') {
          for (let index = 0; index < 40; index++) git('reset', '--soft', 'HEAD');
          git('checkout', '-b', 'reflog-opening-marker');
        }
        if (snapshot === 'absentReflogBoundary') {
          // Detach so Git cannot fall back to a branch reflog after the checkout log disappears.
          git('checkout', '--detach', fixture.headCommit);
          await rm(join(cwd, '.git', 'logs', 'HEAD'));
          expect(git('rev-parse', 'HEAD')).toBe(fixture.headCommit);
          expect(git('reflog', 'show', 'HEAD')).toBe('');
        }
        if (snapshot === 'ambiguousReflogBoundary') repeatReset();
        if (snapshot) {
          await checkpoint.onBeforePromptDispatch?.({ messageId: turnId });
          await checkpoint.onTurnStarted?.({ messageId: turnId, turnId, sequence: 1 });
        }
        if (snapshot === 'ambiguousReflogBoundary') repeatReset();
        let triggeringCommit: string | undefined;
        let triggeringParent: string | undefined;
        if (startsEmpty) {
          if (snapshot === 'firstFromDirectory') initRepository();
          await stage(cwd, 'committed.txt', 'first content from this turn\n');
          git('commit', '-m', 'First commit');
          triggeringCommit = git('rev-parse', 'HEAD');
          // Git's empty tree is the root commit's comparison base.
          triggeringParent = execFileSync('git', ['mktree'], { cwd, input: '', encoding: 'utf8' }).trim();
          if (snapshot === 'secondFromUnborn') {
            triggeringParent = triggeringCommit;
            await stage(cwd, 'committed.txt', 'second content from this turn\n');
            git('commit', '-m', 'Second commit');
            triggeringCommit = git('rev-parse', 'HEAD');
          }
        }

        if (snapshot === 'actionCheckout' || snapshot === 'actionThenTerminal') {
          await stage(cwd, 'committed.txt', 'first content from Action\n');
          triggeringCommit = await commitByAction(cwd, 'Action commit');
          triggeringParent = git('rev-parse', 'HEAD^');
        }
        if (snapshot === 'twoTerminal') {
          await stage(cwd, 'committed.txt', 'first content from terminal\n');
          git('commit', '-m', 'First terminal commit');
        }
        if (snapshot === 'twoTerminal' || snapshot === 'terminalCheckout' || snapshot === 'actionThenTerminal'
          || snapshot === 'edit' || snapshot === 'pruned' || snapshot === 'shallowBoundary' || snapshot === 'person'
          || snapshot === 'amend' || snapshot === 'reftable' || snapshot === 'longHistory'
          || snapshot === 'ambiguousReflogBoundary' || snapshot === 'expiredReflogBoundary'
          || snapshot === 'absentReflogBoundary') {
          await stage(cwd, 'committed.txt', 'last content from this turn\n');
          git('commit', ...(snapshot === 'amend' ? ['--amend'] : []), '-m', 'Last commit');
          triggeringCommit = git('rev-parse', 'HEAD');
          triggeringParent = git('rev-parse', 'HEAD^1');
        }
        if (snapshot === 'longHistory' || snapshot === 'person') {
          for (let index = 0; index < 34; index++) git('reset', '--soft', 'HEAD');
          expect(git('reflog', '-1', '--format=%gs', 'HEAD')).toMatch(/^reset: /);
        }
        if (snapshot === 'expiredReflogBoundary') git('reflog', 'delete', 'HEAD@{1}');
        if (snapshot === 'merge') {
          git('merge', '--no-ff', '--no-edit', 'linked-review');
          triggeringCommit = git('rev-parse', 'HEAD');
          triggeringParent = git('rev-parse', 'HEAD^1');
        }
        if (snapshot === 'actionCheckout' || snapshot === 'terminalCheckout' || snapshot === 'moved') {
          git('checkout', 'unrelated-review-branch');
          expect(git('rev-parse', 'HEAD')).toBe(git('rev-parse', 'unrelated-review-branch'));
          if (snapshot === 'moved') git('reset', '--hard', fixture.headCommit);
          else expect(git('rev-parse', 'HEAD')).not.toBe(triggeringCommit);
        }
        if (snapshot === 'reftable') {
          expect(git('reflog', '-1', '--format=%H', 'HEAD')).toBe(triggeringCommit);
          git('checkout', '--detach', fixture.headCommit);
          expect(git('rev-parse', 'HEAD')).not.toBe(triggeringCommit);
        }
        if (snapshot === 'sharedBranchMissingStart' || snapshot === 'sharedBranchMissingEndReftable') {
          await stage(linkedCwd, 'committed.txt');
          gitAt(linkedCwd, 'commit', '-m', 'Commit in the other checkout on the same branch');
          if (snapshot === 'sharedBranchMissingEndReftable') {
            try {
              git('reflog', 'drop', 'HEAD');
            } catch (error) {
              if (error instanceof Error && /unknown subcommand: .*drop|usage: git reflog/i.test(error.message)) {
                return context.skip('Git does not support dropping the fixture HEAD reflog');
              }
              throw error;
            }
          }
          expect(() => git('reflog', 'exists', 'HEAD')).toThrow();
          expect(git('log', '-g', '-1', '--format=%H', 'HEAD')).toBe(gitAt(linkedCwd, 'rev-parse', 'HEAD'));
        }
        if (snapshot === 'linkedAction' || snapshot === 'linkedTerminal') {
          await stage(linkedCwd, 'linked.txt');
          if (snapshot === 'linkedAction') await commitByAction(linkedCwd, 'Commit Action in other checkout');
          else gitAt(linkedCwd, 'commit', '-m', 'Terminal commit in other checkout');
          expect(git('rev-parse', 'HEAD')).not.toBe(gitAt(linkedCwd, 'rev-parse', 'HEAD'));
        }
        if (snapshot === 'fastForwardMerge') git('merge', '--ff-only', 'linked-review');
        if (snapshot === 'pull' || snapshot === 'pullMerge') {
          git('pull', ...(snapshot === 'pull' ? ['--ff-only'] : ['--no-rebase', '--no-edit']), '.', 'linked-review');
          expect(git('reflog', '-1', '--format=%gs', 'HEAD')).toMatch(/^pull /);
        }
        if (snapshot === 'edit') await writeFile(join(cwd, 'uncommitted.txt'), 'outside the commit\n');
        if (snapshot) {
          await checkpoint.observeTurnEnd(turnId);
          if (snapshot === 'afterTurn') {
            await stage(cwd, 'committed.txt');
            git('commit', '-m', 'Committed after native completion but before transcript settlement');
          }
          const projectedFacts: { committed?: true }[] = [];
          await checkpoint.publishTurnChangeSet({ eventKind: 'turn-final', hasToolActivity: snapshot !== 'person',
            onTurnChangeFacts: facts => projectedFacts.push(facts), turnChangeSet: {
              sessionId, turnId, seqRange: { startSeqInclusive: 1, endSeqInclusive: 2 },
              status: 'completed', provider: 'agent', derivedAt: 1, files: [],
            } });
          // The pruned and shallow cases lose objects after the turn has published its fact.
          const capturedCommit = triggeringCommit && (!('expectedFailure' in scenario) || snapshot === 'pruned' || snapshot === 'shallowBoundary');
          expect(projectedFacts.map(facts => facts.committed)).toEqual([capturedCommit ? true : undefined]);
          if (snapshot === 'person') {
            expect(reflogReads).toHaveLength(2);
            expect(reflogReads[0]).toBe(3);
            expect(reflogReads[1]).toBeLessThan(35 * 3);
          }
          if (snapshot === 'longHistory') {
            expect.soft(reflogReads[0]).toBe(3);
            // Finding the boundary after 35 newer records crosses pages without replaying the old history.
            expect(reflogReads.slice(1).length).toBeGreaterThan(1);
            expect(reflogReads.slice(1).reduce((total, fields) => total + fields, 0)).toBeLessThan(70 * 3);
          }
        }
        if (snapshot === 'shallowBoundary') {
          if (!triggeringCommit) throw new Error('Review fixture did not publish its commit');
          const parentCommit = git('rev-parse', 'HEAD^');
          await writeFile(join(cwd, '.git', 'shallow'), triggeringCommit + '\n');
          await rename(join(cwd, '.git', 'objects', parentCommit.slice(0, 2), parentCommit.slice(2)),
            join(cwd, 'removed-parent-object'));
        }
        if (snapshot === 'pruned') {
          runScmExecutable(cwd, 'git', ['commit', '--amend', '-m', 'replacement commit']);
          await rename(join(cwd, '.git', 'objects', triggeringCommit!.slice(0, 2), triggeringCommit!.slice(2)), join(cwd, 'removed-commit-object'));
        }
        if ('expectedKind' in scenario) {
          await writeFile(join(cwd, 'pending.txt'), 'pending work\n');
          runScmExecutable(cwd, 'git', ['add', '--', 'pending.txt']);
        }
        const executor = createActionExecutor({
          reviewRecords: () => records,
          resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
          // Only the Machine transport and native reviewer launch are substituted.
          scmActionExecute: async request => {
            const result = ScmComparisonCaptureOutputSchema.parse(await executeScmActionOperation({
              actionId: request.actionId, workingDirectory: cwd, input: request.input,
              authorizeSession: async id => id === sessionId,
            }));
            if (result.success) captures.set(result.comparison.id, result.comparison);
            return result;
          },
          reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
          executionRunCheckProtocolV2: async () => ({ ok: true }),
          executionRunStart: async (_sessionId, input) => {
            bindings.push(ReviewPreparedRoundV1Schema.shape.reviewRound.parse(input.intentInput?.reviewRound));
            return { runId: 'automatic-turn-review', callId: 'call', sidechainId: 'sidechain' };
          },
        });
        const triggerId = AutomationTriggerIdSchema.parse('review-habit-trigger');
        const createCause = (event: 'turnCommitted' | 'parentTurnCompleted', sourceTurnId: string) => {
          const evidence = { event, sourceSessionId: sessionId, sourceTurnId };
          return AutomationRunCauseSchema.parse({
            kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId, triggerRevision: 1, occurredAt: 1,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
              evidence: { v: 1, kind: 'sessionLifecycle', occurredAt: 1, ...evidence } }),
            evidence: { ...evidence, policy: { kind: 'everyMatch' } },
          });
        };
        const reviewInput = { sessionId, cwd, source, instructions: 'Review the triggering changes.', reviewers: [reviewer] };
        const workflowContext = {
          surface: 'ui', defaultSessionId: sessionId, executionRunTargetMachineId: 'capture-machine',
          actionCaller: { kind: 'workflowRun', runId: 'review-workflow', authorization: reviewWorkflowAuthorization },
          agentStartContext: {
            caller: { kind: 'originless', runId: 'review-workflow', runDepth: 0 },
            baseline: { machineId: 'capture-machine', directory: cwd },
            ledSubtreeSessionIds: [], workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'read-only',
          },
        } as const;
        if (snapshot === 'firstFromDirectory') {
          await checkpoint.onSessionEnd?.();
          await stage(cwd, 'between.txt');
          git('commit', '-m', 'Person commits between turns');
          const reopened = openSession();
          const nextTurn = 'reopened-turn';
          await reopened.onBeforePromptDispatch?.({ messageId: nextTurn });
          await reopened.onTurnStarted?.({ messageId: nextTurn, turnId: nextTurn, sequence: 3 });
          await writeFile(join(cwd, 'between.txt'), 'uncommitted edit in reopened Session\n');
          await reopened.observeTurnEnd(nextTurn);
          const facts: { committed?: true }[] = [];
          await reopened.publishTurnChangeSet({ eventKind: 'turn-final', hasToolActivity: true,
            onTurnChangeFacts: value => facts.push(value), turnChangeSet: {
              sessionId, turnId: nextTurn, seqRange: { startSeqInclusive: 3, endSeqInclusive: 4 },
              status: 'completed', provider: 'agent', derivedAt: 2, files: [],
            } });
          await reopened.onSessionEnd?.();
          expect(facts.map(value => value.committed)).toEqual([undefined]);
          const refused = await executor.execute('review.start', { ...reviewInput, source: { ...source, turnId: nextTurn } }, {
            ...workflowContext, workflowAutomationCause: createCause('turnCommitted', nextTurn),
          });
          expect(refused).toMatchObject({ ok: false, errorCode: 'CHECKPOINT_UNAVAILABLE' });
        }
        const started = await executor.execute('review.start', reviewInput, scenario.event
          ? { ...workflowContext, workflowAutomationCause: createCause(scenario.event, turnId) }
          : { surface: 'ui' });
        if ('expectedFailure' in scenario) {
          expect(started).toMatchObject({ ok: false, errorCode: scenario.expectedFailure });
          expect(bindings).toHaveLength(0);
          return;
        }
        if (!('expectedKind' in scenario)) {
          expect(started).toMatchObject({ ok: false, errorCode: 'no_changes_in_scope', effectAttempted: false });
          expect(bindings).toHaveLength(0);
          return;
        }
        expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
        expect(bindings).toHaveLength(1);
        const binding = bindings[0]!;
        const capture = (await records.read(binding.reviewId))?.rounds[0]?.comparisonCapture?.input;
        expect(capture?.source).toMatchObject({ kind: scenario.expectedKind });
        if (snapshot === 'twoTerminal') {
          const nextTurn = 'later-turn-without-checkpoint';
          const refused = await executor.execute('review.start', { ...reviewInput, source: { ...source, turnId: nextTurn } }, {
            ...workflowContext, workflowAutomationCause: createCause('turnCommitted', nextTurn),
          });
          expect(refused).toMatchObject({ ok: false, errorCode: 'CHECKPOINT_UNAVAILABLE' });
          expect(bindings).toHaveLength(1);
        }
        const prepared = await executor.execute('review.prepare_round', {
          reviewRound: binding, reviewInput: { ...reviewInput, source: capture?.source, comparisonId: capture?.comparisonId },
          comparisonCapture: capture, previousRoundContext: null,
        }, { surface: 'ui' });
        expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, result: { comparison: {
          source: scenario.event === 'turnCommitted'
            ? { kind: 'turnCheckpoint', evidenceMode: 'committed', sessionId, turnId }
            : { kind: scenario.expectedKind },
          inventory: 'expectedPath' in scenario
            ? { state: 'complete', files: [{ path: scenario.expectedPath }] }
            : { state: 'unavailable', files: [], reasons: ['Canonical turn evidence is unavailable'] },
          ...(scenario.event === 'turnCommitted' ? { endpoints: { before: triggeringParent, after: triggeringCommit } } : {}),
        } } });
      } finally {
        await rm(linkedCwd, { recursive: true, force: true });
        for (const comparisonId of captures.keys()) await deleteCapturedScmComparison({ cwd, sessionId, comparisonId });
        await rm(cwd, { recursive: true, force: true });
      }
    })));

  it('retains only the selected lines and whole files when starting a Review', async () => runWithScmAccountScope('review-commit-selection', () => runWithRealGitScmRuntime(async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-commit-selection-' });
    const cwd = fixture.rootPath;
    const sessionId = 'capture-session';
    const records = createInMemoryReviewRecordPortV1();
    const registry = createScmBackendRegistry([createGitBackend()]);
    const capturedIds = new Set<string>();
    const git = (...args: string[]) => runScmExecutable(cwd, 'git', args);
    try {
      await writeFile(join(cwd, 'partial.txt'), 'old selected line\nkeep this line\nold unselected line\n');
      await writeFile(join(cwd, 'old-name.txt'), 'selected rename\n');
      await writeFile(join(cwd, 'deleted.txt'), 'selected deletion\n');
      git('add', '--', 'partial.txt', 'old-name.txt', 'deleted.txt');
      git('commit', '-m', 'Comparison baseline');
      const baseline = git('rev-parse', 'HEAD');
      await writeFile(join(cwd, 'partial.txt'), 'new selected line\nkeep this line\nnew unselected line\n');
      await writeFile(join(cwd, 'whole.txt'), 'selected whole file\n');
      await writeFile(join(cwd, 'unrelated.txt'), 'unselected staged file\n');
      await writeFile(join(cwd, 'binary.bin'), Uint8Array.of(0, 1, 2, 3));
      const binaryBlob = git('hash-object', '--', 'binary.bin');
      git('mv', '--', 'old-name.txt', 'new-name.txt');
      await rm(join(cwd, 'deleted.txt'));
      git('add', '--', 'unrelated.txt');
      const originalIndex = git('write-tree');
      const source = { kind: 'workingTree' as const, area: 'included' as const };
      const selection = { paths: ['whole.txt', 'partial.txt', 'new-name.txt', 'old-name.txt', 'deleted.txt', 'binary.bin'], patches: [{ path: 'partial.txt', patch:
        'diff --git a/partial.txt b/partial.txt\n--- a/partial.txt\n+++ b/partial.txt\n@@ -1 +1 @@\n-old selected line\n+new selected line\n' }] };
      const capture = async (input: unknown) => {
        const result = ScmComparisonCaptureOutputSchema.parse(await executeScmActionOperation({
          actionId: 'scm.diffSummary.capture', workingDirectory: cwd, input, registry,
          authorizeSession: async candidate => candidate === sessionId,
        }));
        if (result.success) capturedIds.add(result.comparison.id);
        return result;
      };
      const selected = await capture({ cwd, sessionId, source, commitSelection: selection });
      expect(selected, JSON.stringify(selected)).toMatchObject({ success: true, comparison: { inventory: { state: 'complete' } } });
      if (!selected.success) throw new Error(selected.error);
      const comparisonId = selected.comparison.id;
      const executor = createActionExecutor({
        reviewRecords: () => records, resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
        scmActionExecute: async request => capture(request.input),
        reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
        executionRunStart: async () => ({ runId: 'selected-review', callId: 'call', sidechainId: 'sidechain' }),
      });
      const launched = await executor.execute('review.start', { cwd, source, sessionId, comparisonId,
        instructions: 'Review the commit selection.', reviewers: [reviewer] }, { surface: 'ui' });
      expect(launched, JSON.stringify(launched)).toMatchObject({ ok: true });
      // Reopen the retained evidence after both the worktree and index change.
      await writeFile(join(cwd, 'partial.txt'), 'later checkout line\n');
      expect(git('write-tree')).toBe(originalIndex);
      git('add', '--', 'partial.txt');
      const reopened = await capture({ cwd, sessionId, source, comparisonId });
      expect(reopened).toMatchObject({ success: true, comparison: { id: comparisonId,
        endpoints: { before: baseline }, inventory: { state: 'complete' } } });
      if (!reopened.success) throw new Error(reopened.error);
      const tree = reopened.comparison.endpoints.after!;
      expect(git('show', tree + ':partial.txt')).toBe('new selected line\nkeep this line\nold unselected line');
      expect(git('ls-tree', '--name-only', tree, '--', 'old-name.txt'), 'retained Review still contains the rename source').toBe('');
      expect(git('show', tree + ':new-name.txt')).toBe('selected rename');
      expect(git('rev-parse', tree + ':binary.bin')).toBe(binaryBlob);
      expect(git('ls-tree', '--name-only', tree, '--', 'deleted.txt', 'unrelated.txt')).toBe('');
      expect(reopened.comparison.inventory.files.map(file => file.path).sort())
        .toEqual(['binary.bin', 'deleted.txt', 'new-name.txt', 'partial.txt', 'whole.txt']);
    } finally {
      for (const comparisonId of capturedIds) await deleteCapturedScmComparison({ cwd, comparisonId, sessionId });
      await rm(cwd, { recursive: true, force: true });
    }
  })));

  it('retains admitted endpoints after ambient HEAD changes and admits the neighboring detached worktree', async () => runWithScmAccountScope('review-capture-worktree-test', async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-capture-worktree-' });
    const worktreeParent = await mkdtemp(join(tmpdir(), 'review-capture-neighbor-'));
    const neighbor = join(worktreeParent, 'reviewer');
    const records = createInMemoryReviewRecordPortV1();
    const captures = new Map<string, { cwd: string; comparisonId: string }>();
    const bindings: { reviewId: string; roundOrdinal: number }[] = [];
    try {
      await writeFile(join(fixture.rootPath, 'selected.txt'), 'selected change\n');
      runScmExecutable(fixture.rootPath, 'git', ['add', '--', 'selected.txt']);
      runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'selected review head']);
      const selectedHead = runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD']);
      runScmExecutable(fixture.rootPath, 'git', ['worktree', 'add', '--detach', neighbor, selectedHead]);
      const source = { kind: 'branch' as const, base: fixture.headCommit, head: selectedHead };
      const executor = createActionExecutor({ reviewRecords: () => records,
        resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
        // Only the Machine transport and native Run are substituted; Git capture,
        // admitted Record, round preparation and scope resolution stay real.
        scmActionExecute: async request => {
          const input = ScmComparisonCaptureInputSchema.parse(request.input);
          const result = ScmComparisonCaptureOutputSchema.parse(await executeScmActionOperation({
            actionId: request.actionId, workingDirectory: fixture.rootPath, input,
            authorizeSession: async sessionId => sessionId === 'capture-session',
          }));
          if (result.success) captures.set(result.comparison.id, { cwd: input.cwd!, comparisonId: result.comparison.id });
          return result;
        },
        reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
        executionRunStart: async (_sessionId, input) => {
          const round = ReviewPreparedRoundV1Schema.shape.reviewRound.parse(input.intentInput?.reviewRound);
          bindings.push(round);
          return { runId: `review-run-${bindings.length}`, callId: 'call', sidechainId: 'sidechain' };
        },
      });
      const inputFor = (cwd: string) => ({ sessionId: 'capture-session', cwd, source,
        instructions: 'Review the selected head only.', reviewers: [reviewer] });
      expect(await executor.execute('review.start', inputFor(fixture.rootPath), { surface: 'ui' })).toMatchObject({ ok: true });
      await writeFile(join(fixture.rootPath, 'unrelated.txt'), 'later ambient change\n');
      runScmExecutable(fixture.rootPath, 'git', ['add', '--', 'unrelated.txt']);
      runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'later ambient head']);
      expect(runScmExecutable(fixture.rootPath, 'git', ['rev-parse', 'HEAD'])).not.toBe(selectedHead);
      expect(runScmExecutable(neighbor, 'git', ['rev-parse', 'HEAD'])).toBe(selectedHead);
      expect(await executor.execute('review.start', inputFor(neighbor), { surface: 'ui' })).toMatchObject({ ok: true });
      expect(bindings).toHaveLength(2);
      for (const [index, cwd] of [fixture.rootPath, neighbor].entries()) {
        const binding = bindings[index]!;
        const saved = await records.read(binding.reviewId);
        const capture = saved?.rounds[0]?.comparisonCapture?.input;
        expect(capture).toMatchObject({ source });
        const prepared = await executor.execute('review.prepare_round', { reviewRound: binding,
          reviewInput: { ...inputFor(cwd), comparisonId: capture?.comparisonId }, comparisonCapture: capture,
          previousRoundContext: null }, { surface: 'ui' });
        expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true });
        if (!prepared.ok) throw new Error(prepared.error);
        const comparison = ReviewPreparedRoundV1Schema.parse(prepared.result).comparison;
        expect(comparison).toMatchObject({ endpoints: { before: fixture.headCommit, after: selectedHead },
          inventory: { files: [{ path: 'selected.txt' }] } });
        const intentInput = { comparisonId: comparison!.id, comparison, selectedPaths: ['selected.txt'] };
        expect(await resolveReviewScmScope({ cwd, intentInput })).toMatchObject({ status: 'supported',
          selectedPaths: ['selected.txt'], comparison: { endpoints: { before: fixture.headCommit, after: selectedHead } } });
        expect(await resolveReviewScmScope({ cwd, intentInput: { ...intentInput, selectedPaths: ['unrelated.txt'] } }))
          .toMatchObject({ status: 'unsupported', diagnostics: [{ code: 'invalid_path' }] });
      }
    } finally {
      for (const capture of captures.values()) await deleteCapturedScmComparison({ ...capture, sessionId: 'capture-session' });
      await rm(worktreeParent, { recursive: true, force: true });
      await rm(fixture.rootPath, { recursive: true, force: true });
    }
  }));

  it('admits a branch comparison larger than one socket response and prepares its retained round', async () => runWithScmAccountScope('review-capture-test', () => runWithRealGitScmRuntime(async () => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-large-capture-' });
    const records = createInMemoryReviewRecordPortV1();
    const registry = createScmBackendRegistry([createGitBackend()]);
    const capturedIds = new Set<string>();
    const bindings: { reviewId: string; roundOrdinal: number }[] = [];
    try {
      const content = 'captured evidence '.repeat(Math.ceil(WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES / 3 / 18)) + '\n';
      for (let index = 0; index < 4; index++) await writeFile(join(fixture.rootPath, `large-${index}.txt`), content);
      runScmExecutable(fixture.rootPath, 'git', ['add', '--', 'large-0.txt', 'large-1.txt', 'large-2.txt', 'large-3.txt']);
      runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'large branch comparison']);
      const source = { kind: 'branch' as const, base: fixture.headCommit, head: 'HEAD' };
      const operation = async (actionId: Parameters<typeof executeScmActionOperation>[0]['actionId'], input: unknown) => {
        const result = await executeScmActionOperation({
          actionId, workingDirectory: fixture.rootPath, input, registry,
          authorizeSession: async sessionId => sessionId === undefined || sessionId === 'capture-session',
        });
        const captured = ScmComparisonCaptureOutputSchema.safeParse(result);
        if (captured.success && captured.data.success) capturedIds.add(captured.data.comparison.id);
        return result;
      };
      expect(await operation('scm.diffSummary.capture', { cwd: fixture.rootPath, source })).toMatchObject({ success: false,
        errorCode: 'DIFF_UNAVAILABLE', error: expect.stringContaining('socket response limit') });
      const executor = createActionExecutor({ reviewRecords: () => records,
        resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
        // SCM and execution cross Machine transport; keep real capture/projection beneath that boundary.
        scmActionExecute: async request => operation(request.actionId, request.input),
        reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
        executionRunStart: async (_sessionId, input) => {
          const round = input.intentInput?.reviewRound;
          if (!round || typeof round !== 'object' || !('reviewId' in round) || !('roundOrdinal' in round)
            || typeof round.reviewId !== 'string' || typeof round.roundOrdinal !== 'number') throw new Error('Missing admitted Review round');
          bindings.push({ reviewId: round.reviewId, roundOrdinal: round.roundOrdinal });
          return { runId: 'review-run', callId: 'call', sidechainId: 'sidechain' };
        },
      });
      const reviewInput = { sessionId: 'capture-session', cwd: fixture.rootPath, source,
        instructions: 'Review captured branch changes.', reviewers: [reviewer] };
      const started = await executor.execute('review.start', reviewInput, { surface: 'ui' });
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      const binding = bindings[0];
      if (!binding) throw new Error('Expected a started Review');
      const saved = await records.read(binding.reviewId);
      const capture = saved?.rounds[0]?.comparisonCapture?.input;
      expect(capture).toMatchObject({ source });
      expect(capture).not.toHaveProperty('projection');
      const prepared = await executor.execute('review.prepare_round', { reviewRound: binding,
        reviewInput: { ...reviewInput, comparisonId: capture?.comparisonId }, comparisonCapture: capture,
        previousRoundContext: null }, { surface: 'ui' });
      expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true });
      if (!prepared.ok) throw new Error(prepared.error);
      const comparison = ReviewPreparedRoundV1Schema.parse(prepared.result).comparison;
      expect(comparison?.inventory).toMatchObject({ state: 'complete', files: expect.any(Array) });
      expect(comparison?.inventory.files).toHaveLength(4);
      expect(comparison?.inventory.files.every(file => file.evidence.state === 'deferred')).toBe(true);
      expect(JSON.stringify(comparison)).not.toContain('unifiedDiff');
    } finally {
      for (const comparisonId of capturedIds) {
        await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId });
        await deleteCapturedScmComparison({ cwd: fixture.rootPath, comparisonId, sessionId: 'capture-session' });
      }
      await rm(fixture.rootPath, { recursive: true, force: true });
    }
  })));

  it.each(['complete', 'incomplete'] as const)('marks a socket-paged %s index incomplete without discarding its retained identity or source reasons', async state => {
    const records = createInMemoryReviewRecordPortV1();
    const comparison: ScmComparison = { id: 'c'.repeat(64), source: { kind: 'workingTree' },
      repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state, reasons: state === 'incomplete' ? ['source_patch_missing'] : [],
        files: ['one.ts', 'two.ts'].map(path => ({ path, changeKind: 'modified', binary: false, generated: false,
          lockfile: false, occurrences: [], evidence: { state: 'available', unifiedDiff: '@@ -1 +1 @@\n-old\n+new\n' } })) } };
    const { reviewRound: binding } = await records.start({ reviewId: 'paged-review', title: 'Review', subjectKind: 'comparison',
      sourceKind: 'direct', reviewerIds: ['reviewer'], comparisonId: comparison.id, startedAt: 1 });
    const executor = createActionExecutor({ reviewRecords: () => records,
      scmActionExecute: async request => {
        const input = ScmComparisonCaptureInputSchema.parse(request.input);
        // A bounded Machine response supplies one page; the retained source remains pinned.
        return projectCapturedComparison({ comparison, metadata: { source: comparison.source, sourceKey: comparison.id } },
          input.projection ? { ...input.projection, limit: 1 } : undefined);
      },
    });
    const prepared = await executor.execute('review.prepare_round', { reviewRound: binding,
      reviewInput: { sessionId: 'capture-session', cwd: '/repo', source: comparison.source,
        comparisonId: comparison.id, reviewers: [reviewer], instructions: 'Review captured evidence.' },
      comparisonCapture: { cwd: '/repo', source: comparison.source, comparisonId: comparison.id },
      previousRoundContext: null }, { surface: 'ui' });
    expect(prepared).toMatchObject({ ok: true });
    if (!prepared.ok) throw new Error(prepared.error);
    const actual = ReviewPreparedRoundV1Schema.parse(prepared.result).comparison;
    expect(actual).toMatchObject({ id: comparison.id, inventory: { state: 'incomplete' } });
    expect(actual?.inventory.files).toHaveLength(1);
    if (state === 'incomplete') expect(actual?.inventory.reasons).toContain('source_patch_missing');
    expect(actual?.inventory.reasons.some(reason => reason.includes('1 of 2'))).toBe(true);
    expect(comparison.inventory.files).toHaveLength(2);
  });

  it('preserves a typed capture refusal before admitting the Review', async () => {
    const records = createInMemoryReviewRecordPortV1();
    const refusal = ScmComparisonCaptureOutputSchema.parse({ success: false,
      errorCode: 'DIFF_UNAVAILABLE', error: 'Comparison source is unavailable.',
      failureCause: { phase: 'scm.diffSummary.capture', errorClass: 'Error', errorCode: 'DIFF_UNAVAILABLE', httpStatus: null },
      effectAttempted: false });
    const executor = createActionExecutor({ reviewRecords: () => records,
      resolveApiTokenGrantSessionMachineId: async () => 'capture-machine',
      scmActionExecute: async () => refusal,
    });
    expect(await executor.execute('review.start', { sessionId: 'capture-session', cwd: '/repo',
      source: { kind: 'workingTree' }, instructions: 'Review captured evidence.', reviewers: [reviewer] }, { surface: 'ui' }))
      .toMatchObject({ ok: false, errorCode: 'DIFF_UNAVAILABLE', effectAttempted: false,
        failureCause: { phase: 'scm.diffSummary.capture', errorClass: 'Error', errorCode: 'DIFF_UNAVAILABLE', httpStatus: null } });
  });
});
