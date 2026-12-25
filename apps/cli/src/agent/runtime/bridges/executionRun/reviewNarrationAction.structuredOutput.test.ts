import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PluginAgentContributionV2Schema, readBackendTargetRefV2 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { buildReviewFindingsV2Payload } from '@/agent/reviews/normalize/buildReviewFindingsV2Payload';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { applyReviewWalkthroughAction } from './reviewNarrationAction';
import { ensureExecutionRun } from './ensureExecutionRun';
import { startExecutionRun } from './startExecutionRun';
import type { ExecutionRunState } from './executionRunTypes';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

beforeEach(() => {
  vi.stubEnv('HAPPIER_CLAUDE_PATH', process.execPath);
  vi.stubEnv('HAPPIER_CLAUDE_DYNAMIC_MODEL_PROBE_ENABLED', '0');
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['retained reviewer', undefined, false],
  ['seeded narrator', 'different-unoffered-model', false],
  ['retained Provider reviewer', undefined, true],
] as const)('preserves model admission at the owner for %s', async (_path, narratorModelId, provider) => {
  const definition = PluginAgentContributionV2Schema.parse({
    id: 'claude', title: 'Claude', primary: 'sessions', runtime: { kind: 'custom' },
    capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
      structuredOutput: { formats: ['json'] } },
  });
  const nativeModelRegistry = createResolvedContributionRegistry({ agents: [projectManifestAgentContribution({
    definition, pluginId: 'happier.agent.claude', admittedAgentId: 'claude', provenance: 'first_party', source: { kind: 'bundled' },
  }), projectManifestAgentContribution({
    definition: PluginAgentContributionV2Schema.parse({ ...definition, id: 'unrelated-reviewer', title: 'Unrelated reviewer' }),
    pluginId: 'test.unrelated', admittedAgentId: 'unrelated-reviewer', provenance: 'first_party', source: { kind: 'bundled' },
  })] });
  // Git/disk and native runtime startup are system boundaries; admission/catalog/recovery remain real.
  const cwd = mkdtempSync(join(tmpdir(), 'happier-review-model-admission-'));
  execFileSync('git', ['init'], { cwd, stdio: 'ignore' });
  writeFileSync(join(cwd, 'change.ts'), 'change\n');
  const sessionId = 'review-model-admission-session';
  const captured = await runWithScmAccountScope(cwd, () => captureScmComparison({ cwd, sessionId, source: { kind: 'workingTree' } }));
  const backendTarget = { kind: 'builtInAgent', agentId: 'claude' } as const;
  const run: ExecutionRunState = {
    runId: 'review-model-admission-run', callId: 'review-model-admission-call', sidechainId: 'review-model-admission-sidechain',
    sessionId, depth: 0, intent: 'review', backendId: 'claude', backendTarget, instructions: '',
    requesterWorkAttributionV1: { serverId: 'home', accountId: cwd, machineId: 'machine', installationId: 'installation' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(backendTarget), providerSessionId: 'saved-reviewer' },
    launch: { cwd, modelId: 'freeform-not-in-native-catalog', ...(provider ? {
      modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: ProviderConnectionIdSchema.parse('pc_test'), modelId: 'freeform-not-in-native-catalog' },
    } : {}) },
    intentInput: { cwd, comparisonId: captured.comparison.id },
    structuredMeta: { kind: 'review_findings.v2', payload: buildReviewFindingsV2Payload({
      runId: 'review-model-admission-run', callId: 'review-model-admission-call', backendId: 'claude',
      summary: 'No findings', findings: [], generatedAtMs: 2,
    }) },
  };
  const runs = new Map([[run.runId, run]]);
  const controllers = new Map<string, ExecutionRunController>();
  let nativeStartup = false;
  const createRuntime = () => { nativeStartup = true; throw Object.assign(new Error('Provider runtime unavailable'), { code: 'provider_connection_not_found' }); };
  const voiceAgentManager = new VoiceAgentManager({ createRuntime });
  const shared = {
    runs, controllers, createRuntime, voiceAgentManager,
    parentProvider: 'claude' as const, sendAcp: async () => {}, streamedTranscriptSession: null,
    getNowMs: () => 3, budgetRegistry: null, writeActivityMarker: async () => {},
  };
  try {
    const probedTargets: unknown[] = [];
    const result = await runWithScmAccountScope('folder-member', () => applyReviewWalkthroughAction({
      runId: run.runId, cwd, runs, controllers,
      nativeModelRegistry,
      ...(narratorModelId ? { readNativeOfferedModel: async ({ backendTarget }: Parameters<NonNullable<Parameters<typeof applyReviewWalkthroughAction>[0]['readNativeOfferedModel']>>[0]) => {
        probedTargets.push(backendTarget); return undefined;
      } } : {}),
      input: { reviewRunIds: [run.runId], comparisonId: captured.comparison.id,
        ...(narratorModelId ? { narrator: { engineId: 'agent:happier.agent.claude/claude', modelId: narratorModelId } } : {}) },
      ensureRun: async runId => ensureExecutionRun({ ...shared, runId, params: { resume: true } }),
      startRun: async params => startExecutionRun({ ...shared, params, enqueueMarkerWrite: async () => {},
        finishRun: async () => {}, executeBoundedRun: async () => {}, send: async () => ({ ok: true }) }),
      waitForTerminal: async () => {},
      // This is the Session transport boundary; an unsupported model must never reach it.
      enqueueInput: async input => ({ status: 'accepted', localId: input.localId }),
      onStateUpdated: () => {}, failNarration: async () => {},
    }));
    expect(result).toMatchObject({ ok: false, errorCode: provider ? 'provider_connection_not_found' : 'model_structured_output_unsupported' });
    if (narratorModelId) expect(probedTargets).toHaveLength(1);
    // A recovered Provider Run must reach its runtime preparation, where its
    // own binding can be admitted, rather than borrowing a native catalog fact.
    expect(nativeStartup).toBe(provider);
    if (!provider) expect(runs.get(run.runId)).toEqual(run);
  } finally {
    await voiceAgentManager.dispose();
  }
});
