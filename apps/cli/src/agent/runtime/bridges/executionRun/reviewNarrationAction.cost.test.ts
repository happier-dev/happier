import { spawnSync } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { captureScmComparison, hostScmComparisonShelf, runWithScmComparisonShelf } from '@/scm/comparisons/captureScmComparison';
import { runWithScmCommandRunner } from '@/scm/runtime';
import { readWorktreeChangeFingerprint } from '@/scm/readWorktreeChangeFingerprint';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { buildReviewFindingsV2Payload } from '@/agent/reviews/normalize/buildReviewFindingsV2Payload';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import type { ExecutionRunState } from './executionRunTypes';
import { createTestExecutionRunHostRuntime } from './testkit';
import { applyReviewWalkthroughAction } from './reviewNarrationAction';

it.each([false, true])('reuses captured evidence and refreshes freshness only after waiting for a running review (running=%s)', async running => runWithScmAccountScope('narration-cost-account', async () => {
  const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-narration-cost-' });
  const backend = createTestExecutionRunHostRuntime();
  try {
    await writeFile(join(fixture.rootPath, fixture.trackedPath), 'reviewed change\n');
    const captured = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree' } });
    const reviewed = await readWorktreeChangeFingerprint(fixture.rootPath);
    expect(reviewed.kind).toBe('available');
    const run: ExecutionRunState = {
      runId: 'review', callId: 'review-call', sidechainId: 'review-sidechain', sessionId: null, depth: 0,
      intent: 'review', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: 'Review.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      status: running ? 'running' : 'succeeded', startedAtMs: 1, launch: { cwd: fixture.rootPath },
      intentInput: { cwd: fixture.rootPath, comparisonId: captured.comparison.id,
        ...(reviewed.kind === 'available' ? { reviewedFingerprint: reviewed.fingerprint } : {}) },
      structuredMeta: { kind: 'review_findings.v2', payload: buildReviewFindingsV2Payload({
        runId: 'review', callId: 'review-call', backendId: 'claude', summary: 'Reviewed', findings: [], generatedAtMs: 2,
      }) },
    };
    const definition = PluginAgentContributionV2Schema.parse({ id: 'claude', title: 'Claude', primary: 'sessions', runtime: { kind: 'custom' },
      capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } } });
    const nativeModelRegistry = createResolvedContributionRegistry({ agents: [projectManifestAgentContribution({ definition,
      pluginId: 'happier.agent.claude', admittedAgentId: 'claude', provenance: 'first_party', source: { kind: 'bundled' } })] });
    const runs = new Map([[run.runId, run]]);
    const controllers = new Map<string, ExecutionRunController>();
    let comparisonReads = 0;
    let fingerprints = 0;
    let admit!: (value: string) => void;
    let fail!: (reason: Error) => void;
    const admission = new Promise<string>((resolve, reject) => { admit = resolve; fail = reject; });
    await runWithScmComparisonShelf({
      get refNamespace() { return hostScmComparisonShelf.refNamespace; },
      materializeEndpoints: hostScmComparisonShelf.materializeEndpoints, write: hostScmComparisonShelf.write, remove: hostScmComparisonShelf.remove,
      withStored: (scope, consume) => { comparisonReads++; return hostScmComparisonShelf.withStored(scope, consume); },
    }, () => runWithScmCommandRunner(async input => {
      if (input.args.join(' ') === 'rev-parse --show-cdup') fingerprints++;
      // The real OS process is the boundary; all fingerprint/comparison logic remains real.
      const result = spawnSync(input.bin, [...input.args], { cwd: input.cwd, encoding: 'utf8', env: { ...process.env, ...input.env } });
      return { success: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: result.status ?? -1 };
    }, async () => {
      const result = await applyReviewWalkthroughAction({ runId: run.runId, cwd: fixture.rootPath, runs, controllers, nativeModelRegistry,
        input: { reviewRunIds: [run.runId], comparisonId: captured.comparison.id, narrator: { engineId: 'claude' } },
        readNativeOfferedModel: async ({ modelId }) => ({ id: modelId, name: modelId, capabilities: { structuredOutput: 'supported' } }),
        ensureRun: async () => { throw new Error('Ephemeral review cannot continue'); },
        // Native Run creation is the external boundary; input preparation and saved-result admission remain real.
        startRun: async params => {
          runs.set('narrator', { ...run, runId: 'narrator', callId: 'narrator-call', sidechainId: 'narrator-sidechain',
            intent: params.intent, intentInput: params.intentInput, status: 'running', retentionPolicy: 'resumable' });
          controllers.set('narrator', { kind: 'backend', controllerOccurrenceId: 'narrator', backend,
            backendSupportsResume: false, runtimeId: 'narrator-runtime', buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '',
            streamWriter: null, cancelled: false, turnCount: 0, turnEpoch: 0, turnInFlight: false,
            turnCancelReason: null, turnCancelEpoch: null, admittedLiveInterventions: [], admittedLiveInterventionsSignal: null,
            lastMarkerWriteAtMs: 0, terminalPromise: Promise.resolve(), resolveTerminal: () => {} });
          return { runId: 'narrator', callId: 'narrator-call', sidechainId: 'narrator-sidechain' };
        },
        waitForTerminal: async () => {
          if (running) {
            await writeFile(join(fixture.rootPath, fixture.trackedPath), 'later change\n');
            runs.set(run.runId, { ...run, status: 'succeeded' });
          }
        },
        enqueueInput: async input => { admit(input.text); return { status: 'accepted', localId: input.localId }; },
        failNarration: async (_id, _input, _code, message) => { fail(new Error(message)); }, onStateUpdated: () => {},
      });
      expect(result).toMatchObject({ ok: true, result: { mode: 'seeded_narrator' } });
      expect(await admission).toContain('reading the diffs, not reviewing them');
    }));
    expect.soft(comparisonReads).toBe(1);
    expect.soft(fingerprints).toBe(running ? 2 : 1);
    expect(runs.get('narrator')?.intentInput).toMatchObject({ reviewNarration: { provenance: {
      comparisonFreshness: running ? 'changed' : 'unchanged',
      reviewedRuns: [{ runId: run.runId, status: 'succeeded', hasOutput: true }],
    } } });
  } finally {
    await backend.dispose();
    await rm(fixture.rootPath, { recursive: true, force: true });
  }
}));
