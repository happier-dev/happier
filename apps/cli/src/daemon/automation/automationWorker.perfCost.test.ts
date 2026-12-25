import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE, FeaturesResponseSchema } from '@happier-dev/protocol';
import { reloadConfiguration, configuration } from '@/configuration';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createDeferred } from '@/testkit/async/deferred';
import type { LiveWorkProducerV1 } from '../lifecycle/managedActivity';
import { startAutomationWorker } from './automationWorker';
import { startConnectedAutomationWorker } from './automationWorker.testkit';

afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
});

async function waitFor(check: () => boolean, label: string) {
  const deadline = performance.now() + 5_000;
  while (!check()) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for: ${label}`);
    await pause(5);
  }
}

const DIRECT_CLAIM = (runId: string) => ({
  run: {
    id: runId,
    automationId: null,
    leaseExpiresAt: Date.now() + 60_000,
    attempt: 1,
    revision: 1,
    recipeKind: 'workflow-v2',
    origin: { kind: 'direct' },
    workflowAcceptedSnapshotEnvelope: '{}',
    triggerId: null,
    triggerRetired: false,
  },
  automation: null,
  accountCurrentness: {
    mode: 'plain',
    version: 1,
    contentKeyFingerprint: null,
  },
});

const AUTOMATION_CLAIM = (runId: string, automationId: string) => ({
  run: {
    id: runId,
    automationId,
    leaseExpiresAt: Date.now() + 60_000,
    triggerId: null,
    triggerRetired: false,
    attempt: 1,
    revision: 1,
    recipeKind: 'workflow-v2',
    executionInputEnvelope: '{}',
    automationEvidenceEnvelope: null,
    workflowAcceptedSnapshotEnvelope: '{}',
    cause: { kind: 'manual', invokedAt: Date.now() },
    causeWorkDepth: 0,
  },
  automation: {
    id: automationId,
    name: 'Scheduled automation',
    enabled: true,
  },
  accountCurrentness: {
    mode: 'plain',
    version: 1,
    contentKeyFingerprint: null,
  },
});

describe('F14: automationWorker perf cost contracts', () => {
  it('reads no assignments after direct or manual settlement and reconciles the scheduled Run by ID', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'f14a-worker-'));
    const assignmentReads: string[] = [];
    const claimQueue: unknown[] = [DIRECT_CLAIM('direct-run-1')];
    const scopedReads: string[] = [];
    let nextClaimAt: number | null = null;
    let scheduledWakeClaims = 0;

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/v3/automations/worker/assignments')) {
        const automationId = new URL(req.url, 'http://127.0.0.1').searchParams.get('automationId');
        if (automationId !== null) {
          scopedReads.push(automationId);
          res.end(JSON.stringify({ assignments: [{
            machineId: 'machine-f14a', automationId, nextClaimAt, executionRecipeVersion: 2,
          }] }));
          return;
        }
        assignmentReads.push(req.url);
        res.end(JSON.stringify({
          assignments: [],
          settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE },
        }));
        return;
      }
      if (req.url?.startsWith('/v3/automations/worker/run-lifecycle')) {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (req.url === '/v3/automations/runs/claim') {
        const next = claimQueue.shift();
        if (!next && nextClaimAt !== null) {
          scheduledWakeClaims += 1;
          nextClaimAt = null;
        }
        res.end(JSON.stringify(next ?? { run: null, automation: null, accountCurrentness: null }));
        return;
      }
      if (req.url?.includes('/runs/') && (req.url.endsWith('/succeed') || req.url.endsWith('/heartbeat') || req.url.endsWith('/fail'))) {
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected port');
    const origin = `http://127.0.0.1:${address.port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', origin);
    vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
    reloadConfiguration();

    const settledRuns: string[] = [];
    const readsAtRunStart = new Map<string, number>();
    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: 'test-token',
      credentials: { token: 'test-token', encryption: null },
      machineId: 'machine-f14a',
      coordinateWorkflowRun: async (claim) => {
        readsAtRunStart.set(claim.runId, assignmentReads.length);
        settledRuns.push(claim.runId);
        if (claim.runId === 'scheduled-run') nextClaimAt = Date.now() + 200;
        return { state: 'succeeded' };
      },
    });

    try {
      await waitFor(() => assignmentReads.length >= 1, 'initial worker-start assignments read');

      await worker.catchUp(['direct-run-1']);
      await waitFor(() => settledRuns.includes('direct-run-1'), 'direct run settled');
      await pause(50);

      // Direct run (automationId === null) must cause 0 run-settled assignment refreshes after starting.
      expect(assignmentReads.length).toBe(readsAtRunStart.get('direct-run-1'));

      claimQueue.push(AUTOMATION_CLAIM('auto-run-1', 'auto-1'));
      await worker.catchUp(['auto-run-1']);
      await waitFor(() => settledRuns.includes('auto-run-1'), 'manual Automation Run settled');
      await pause(50);
      expect(assignmentReads.length - readsAtRunStart.get('auto-run-1')!).toBe(0);
      expect(scopedReads).toEqual([]);

      const scheduled = AUTOMATION_CLAIM('scheduled-run', 'scheduled-auto');
      const now = Date.now();
      claimQueue.push({ ...scheduled, run: { ...scheduled.run, triggerId: 'schedule-trigger',
        cause: { kind: 'trigger', triggerId: 'schedule-trigger', triggerKind: 'schedule', triggerRevision: 1,
          occurrenceKey: createHash('sha256').update('scheduled-run').digest('base64url'), occurredAt: now, evidence: { scheduledFor: now } },
      } });
      await worker.catchUp(['scheduled-run']);
      await waitFor(() => scopedReads.length > 0, 'exact schedule reconciliation');
      expect(scopedReads[0]).toBe('scheduled-auto');
      await waitFor(() => scheduledWakeClaims === 1, 'claim at the reconciled schedule deadline');
      expect(assignmentReads.length - readsAtRunStart.get('scheduled-run')!).toBe(0);

    } finally {
      await worker.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('R2-BE-9: skips recoverWorkflowRuns after clean custody settlement and avoids empty claim calls for a 1-shot run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'r2be9-worker-'));
    const claimQueue: unknown[] = [];
    let claimPostCount = 0;
    let recoveryCallCount = 0;

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/v3/automations/worker/assignments')) {
        res.end(JSON.stringify({
          assignments: [],
          settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE },
        }));
        return;
      }
      if (req.url?.startsWith('/v3/automations/worker/run-lifecycle')) {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (req.url === '/v3/automations/runs/claim') {
        claimPostCount += 1;
        const next = claimQueue.shift() ?? { run: null, automation: null, accountCurrentness: null };
        res.end(JSON.stringify(next));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected port');
    const origin = `http://127.0.0.1:${address.port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', origin);
    vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
    reloadConfiguration();

    const settledRuns: string[] = [];
    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: 'test-token',
      credentials: { token: 'test-token', encryption: null },
      machineId: 'machine-r2be9',
      recoverWorkflowRuns: async () => {
        recoveryCallCount += 1;
      },
      coordinateWorkflowRun: async (claim) => {
        settledRuns.push(claim.runId);
        return { state: claim.runId === 'interrupted-run-2' ? 'interrupted' : 'succeeded' };
      },
    });

    try {
      // The first connection looks once for waiting work. Count from there.
      await waitFor(() => claimPostCount === 1, 'claim of the first connection');
      await worker.liveWorkProducer.read();
      claimPostCount = 0;
      claimQueue.push(DIRECT_CLAIM('oneshot-run-1'));
      await worker.catchUp(['oneshot-run-1']);
      await waitFor(() => settledRuns.includes('oneshot-run-1'), 'oneshot run settled');
      await pause(80);

      // 1-shot run with clean custody settlement must issue exactly 1 claim (0 empty claims) and 0 recoverWorkflowRuns calls.
      expect(claimPostCount).toBe(1);
      expect(recoveryCallCount).toBe(0);

      // Real-change control: an interrupted/unsettled run MUST still trigger recoverWorkflowRuns.
      claimQueue.push(DIRECT_CLAIM('interrupted-run-2'));
      await worker.catchUp(['interrupted-run-2']);
      await waitFor(() => settledRuns.includes('interrupted-run-2'), 'interrupted run settled');
      await waitFor(() => recoveryCallCount === 1, 'recovery called for interrupted run');
      expect(recoveryCallCount).toBe(1);
      expect(claimPostCount).toBe(2);
    } finally {
      await worker.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('F14b: liveWorkProducer.read() invokes active coordinatorWork.read() calls in parallel', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'f14b-worker-'));
    const claimQueue: unknown[] = [DIRECT_CLAIM('par-run-1'), DIRECT_CLAIM('par-run-2')];

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/v3/automations/worker/assignments')) {
        res.end(JSON.stringify({
          assignments: [],
          settings: { maxActiveRunsPerMachine: 4 },
        }));
        return;
      }
      if (req.url?.startsWith('/v3/automations/worker/run-lifecycle')) {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (req.url === '/v3/automations/runs/claim') {
        const next = claimQueue.shift() ?? { run: null, automation: null, accountCurrentness: null };
        res.end(JSON.stringify(next));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected port');
    const origin = `http://127.0.0.1:${address.port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', origin);
    vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
    reloadConfiguration();

    const releaseRuns = createDeferred<void>();
    const releaseFirstRead = createDeferred<void>();
    const startedReads: string[] = [];
    const registeredProducers: string[] = [];

    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: 'test-token',
      credentials: { token: 'test-token', encryption: null },
      machineId: 'machine-f14b',
      coordinateWorkflowRun: async (claim) => {
        const producer: LiveWorkProducerV1 = {
          read: async () => {
            startedReads.push(claim.runId);
            if (claim.runId === 'par-run-1') {
              await releaseFirstRead.promise;
            }
            return {
              coverage: 'complete',
              items: [{ category: 'workflow_run', ownerRef: claim.runId, attribution: { kind: 'unknown' }, state: 'active' }],
            };
          },
          subscribe: () => () => {},
        };
        const unregister = claim.registerLiveWorkProducer?.(producer);
        registeredProducers.push(claim.runId);
        try {
          await releaseRuns.promise;
          return { outcome: 'completed' } as never;
        } finally {
          unregister?.();
        }
      },
    });

    try {
      await worker.catchUp(['par-run-1', 'par-run-2']);
      await waitFor(() => registeredProducers.length === 2, 'both active executions registered coordinatorWork');

      const readPromise = worker.liveWorkProducer.read();
      // Before par-run-1's read resolves, par-run-2's read MUST already have started!
      await waitFor(() => startedReads.length === 2, 'both coordinatorWork.read() calls started in parallel');
      expect(startedReads).toEqual(['par-run-1', 'par-run-2']);

      releaseFirstRead.resolve();
      const observation = await readPromise;
      expect(observation.coverage).toBe('complete');
      expect(observation.items.map(item => item.ownerRef).sort()).toEqual(['par-run-1', 'par-run-2']);
    } finally {
      releaseFirstRead.resolve();
      releaseRuns.resolve();
      await worker.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('W3B-06/W5-BE-01: evaluates ordinary assignments once on discovery, skips unchanged refresh/settlement/push wakes, and only checks newly added or edited automations', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'w3b06-freshness-cost-'));
    let settingsGets = 0;
    let triggerListAutomationGets = 0;
    let ordinaryAutomationGets = 0;
    let secondAutomationGets = 0;
    let assignmentsReads = 0;
    let currentAssignments = [{
      machineId: 'machine-w3b06',
      automationId: 'ordinary-workflow-auto',
      nextClaimAt: null as number | null,
      executionRecipeVersion: 2,
    }];

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/v3/automations/worker/assignments')) {
        assignmentsReads += 1;
        res.end(JSON.stringify({
          assignments: currentAssignments,
          settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE },
        }));
        return;
      }
      if (req.url?.startsWith('/v3/automations/worker/run-lifecycle')) {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (req.url?.startsWith('/v2/account/settings')) {
        settingsGets += 1;
        res.end(JSON.stringify({ content: { t: 'plain', v: {} }, version: 1 }));
        return;
      }
      if (req.url?.startsWith('/v1/account/encryption/currentness')) {
        res.end(JSON.stringify({
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        }));
        return;
      }
      if (req.url?.startsWith('/v1/features')) {
        res.end(JSON.stringify(FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: true } },
          capabilities: {},
        })));
        return;
      }
      if (req.url?.startsWith('/v3/automations/ordinary-workflow-auto')) {
        triggerListAutomationGets += 1;
        ordinaryAutomationGets += 1;
        res.end(JSON.stringify({
          id: 'ordinary-workflow-auto', name: 'Ordinary automation', description: null, enabled: true,
          targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
          workflowDefinitionId: null, scopeSessionId: null, assignments: [], triggers: [], scheduleOccurrences: [],
        }));
        return;
      }
      if (req.url?.startsWith('/v3/automations/second-ordinary-auto')) {
        triggerListAutomationGets += 1;
        secondAutomationGets += 1;
        res.end(JSON.stringify({
          id: 'second-ordinary-auto', name: 'Second automation', description: null, enabled: true,
          targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
          workflowDefinitionId: null, scopeSessionId: null, assignments: [], triggers: [], scheduleOccurrences: [],
        }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected port');
    const origin = `http://127.0.0.1:${address.port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', origin);
    vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
    reloadConfiguration();
    resetInMemoryAccountSettingsContextForTests();
    const credentials = { token: 'test-token', encryption: null, credentialProvenance: 'stored_session' as const };
    await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);

    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: 'test-token',
      credentials,
      machineId: 'machine-w3b06',
    });

    try {
      await waitFor(() => assignmentsReads >= 1 && settingsGets >= 1 && triggerListAutomationGets >= 1,
        'initial worker-start freshness evaluation');

      settingsGets = 0;
      triggerListAutomationGets = 0;
      ordinaryAutomationGets = 0;
      secondAutomationGets = 0;

      for (const state of ['queued', 'claimed', 'running', 'succeeded', 'failed'] as const) {
        worker.handleServerUpdate({
          id: `upd-${state}`,
          seq: 1,
          createdAt: Date.now(),
          body: {
            t: 'automation-run-updated',
            runId: `run-${state}`,
            automationId: 'ordinary-workflow-auto',
            targetMachineId: 'other-machine',
            state,
            scheduledAt: Date.now(),
          } as never,
        });
      }

      // W5-BE-01: Repeated refreshAssignments & assignment-updated with unchanged ordinary assignment must emit 0 freshness calls
      await worker.refreshAssignments();
      worker.handleServerUpdate({
        id: 'upd-assign-unchanged',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'automation-assignment-updated',
          machineId: 'machine-w3b06',
          automationId: 'ordinary-workflow-auto',
          enabled: true,
          updatedAt: Date.now(),
        } as never,
      });

      await pause(80);
      expect(settingsGets).toBe(0);
      expect(triggerListAutomationGets).toBe(0);
      expect(ordinaryAutomationGets).toBe(0);

      // Adding a second assignment checks ONLY the newly added automation, not the unchanged first one
      currentAssignments = [
        ...currentAssignments,
        {
          machineId: 'machine-w3b06',
          automationId: 'second-ordinary-auto',
          nextClaimAt: null,
          executionRecipeVersion: 2,
        },
      ];
      await worker.refreshAssignments();
      await waitFor(() => secondAutomationGets === 1, 'newly assigned automation checked once');
      expect(ordinaryAutomationGets).toBe(0);
    } finally {
      await worker.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('W4-05: skips startup legacy/managedTarget backfill scans when /v3/automations/worker/assignments reports legacyBackfillPending: false, and runs them once when true', async () => {
    const runBootCase = async (legacyBackfillPending?: boolean) => {
      const directory = await mkdtemp(join(tmpdir(), `w405-backfill-${legacyBackfillPending}-`));
      const probeDemands: (string | null)[] = [];
      let legacySelectionQueries = 0;
      let managedTargetQueries = 0;
      let previewEnrollmentQueries = 0;
      let fallbackListQueries = 0;

      const server = createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/v3/automations/worker/assignments') {
          probeDemands.push(url.searchParams.get('includeLegacyBackfillPending'));
          res.end(JSON.stringify({
            assignments: [],
            settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE },
            legacyBackfillPending,
          }));
          return;
        }
        if (url.pathname === '/v3/automations/query') {
          let body = '';
          req.on('data', chunk => { body += String(chunk); });
          req.on('end', () => {
            const selection = JSON.parse(body) as {
              legacySessionLifecycleSelections?: boolean;
              managedTargetUnindexed?: boolean;
              retainedPreviewEnrollments?: boolean;
            };
            if (selection.legacySessionLifecycleSelections) {
              legacySelectionQueries += 1;
              res.end(JSON.stringify({ automations: [], legacySessionLifecycleSelections: [], nextCursor: null }));
              return;
            }
            if (selection.managedTargetUnindexed) {
              managedTargetQueries += 1;
              res.end(JSON.stringify({ automations: [], nextCursor: null }));
              return;
            }
            if (selection.retainedPreviewEnrollments) {
              previewEnrollmentQueries += 1;
              res.end(JSON.stringify({ automations: [], nextCursor: null }));
              return;
            }
            fallbackListQueries += 1;
            res.end(JSON.stringify({ automations: [], nextCursor: null }));
          });
          return;
        }
        if (url.pathname === '/v3/automations') {
          fallbackListQueries += 1;
          res.end(JSON.stringify({ automations: [], nextCursor: null }));
          return;
        }
        if (url.pathname.endsWith('/worker/run-lifecycle')) {
          res.end(JSON.stringify({ sources: [] }));
          return;
        }
        res.end(JSON.stringify({ ok: true }));
      });

      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected port');
      const origin = `http://127.0.0.1:${address.port}`;
      vi.stubEnv('HAPPIER_HOME_DIR', directory);
      vi.stubEnv('HAPPIER_SERVER_URL', origin);
      vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
      reloadConfiguration();
      const credentials = { token: 'test-token', encryption: null, credentialProvenance: 'stored_session' as const };
      await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);

      const worker = startConnectedAutomationWorker(startAutomationWorker, {
        token: 'test-token',
        credentials,
        machineId: 'machine-w405',
      });

      try {
        await waitFor(() => probeDemands.length >= 1, 'initial worker-start assignments read');
        if (legacyBackfillPending !== false) {
          await waitFor(
            () => legacySelectionQueries >= 1 && managedTargetQueries >= 1,
            'startup backfill scan queries when legacyBackfillPending is true',
          );
        } else {
          await pause(80);
        }
        await worker.refreshAssignments();
        await pause(40);
        expect(probeDemands).toEqual(['true', 'false']);
        return { legacySelectionQueries, managedTargetQueries, previewEnrollmentQueries, fallbackListQueries };
      } finally {
        await worker.stop();
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
        await rm(directory, { recursive: true, force: true });
      }
    };

    const skipped = await runBootCase(false);
    expect(skipped.legacySelectionQueries).toBe(0);
    expect(skipped.managedTargetQueries).toBe(0);
    expect(skipped.previewEnrollmentQueries).toBe(0);
    expect(skipped.fallbackListQueries).toBe(0);

    const ran = await runBootCase(true);
    expect(ran.legacySelectionQueries).toBe(1);
    expect(ran.managedTargetQueries).toBe(1);
    expect(ran.previewEnrollmentQueries).toBe(1);
    expect(ran.fallbackListQueries).toBe(0);
    expect(await runBootCase()).toEqual(ran);
  });

  it('skips full assignments refresh and duplicate empty claim when exact catchUp wakes arrive during an in-flight claim for the same Run', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'zb-wf-exec-wave2-worker-'));
    const fullAssignmentReads: string[] = [];
    const claimResults: Array<string | null> = [];
    const firstClaimGate = createDeferred<void>();
    const firstClaimStarted = createDeferred<void>();
    const executedRunIds: string[] = [];
    const claimQueue: unknown[] = [];

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/v3/automations/worker/assignments') {
        if (!url.searchParams.has('automationId')) fullAssignmentReads.push(req.url ?? '');
        res.end(JSON.stringify({
          assignments: [],
          settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE },
          legacyBackfillPending: false,
        }));
        return;
      }
      if (url.pathname === '/v3/automations/runs/claim') {
        const next = claimQueue.shift() as ReturnType<typeof DIRECT_CLAIM> | undefined;
        claimResults.push(next ? next.run.id : null);
        if (next?.run.id === 'wf-run-1') {
          firstClaimStarted.resolve();
          void firstClaimGate.promise.then(() => {
            res.end(JSON.stringify(next ?? { run: null, automation: null, accountCurrentness: null }));
          });
          return;
        }
        res.end(JSON.stringify(next ?? { run: null, automation: null, accountCurrentness: null }));
        return;
      }
      if (url.pathname.endsWith('/worker/run-lifecycle')) {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (url.pathname.endsWith('/succeed') || url.pathname.endsWith('/heartbeat') || url.pathname.endsWith('/fail')) {
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected port');
    const origin = `http://127.0.0.1:${address.port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', origin);
    vi.stubEnv('HAPPIER_WEBAPP_URL', origin);
    reloadConfiguration();
    const credentials = { token: 'test-token', encryption: null, credentialProvenance: 'stored_session' as const };
    await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);

    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: 'test-token',
      credentials,
      machineId: 'machine-wave2',
      coordinateWorkflowRun: async (claim) => {
        executedRunIds.push(claim.runId);
        return { state: 'succeeded' };
      },
    });

    try {
      await waitFor(() => fullAssignmentReads.length === 1, 'initial worker-start assignments read');
      // The first connection looks once for waiting work. Count from there.
      await waitFor(() => claimResults.length === 1, 'claim of the first connection');
      await worker.liveWorkProducer.read();
      claimResults.length = 0;
      claimQueue.push(DIRECT_CLAIM('wf-run-1'));

      // Queue wf-run-1 via socket push so claim #1 starts and stays in flight.
      worker.handleServerUpdate({
        id: 'upd-1',
        seq: 1,
        createdAt: Date.now(),
        body: {
          t: 'automation-run-updated',
          runId: 'wf-run-1',
          automationId: null,
          targetMachineId: 'machine-wave2',
          state: 'queued',
        },
      } as never);
      await firstClaimStarted.promise;

      // Exact catchUp wakes for the exact same run arrive while claim #1 is in flight
      // (mirroring #47 on queued change and #50 on claimed change before HTTP response).
      await worker.catchUp(['wf-run-1'], { automationIds: [], definitionIds: [] });
      await worker.catchUp(['wf-run-1'], { automationIds: [], definitionIds: [] });

      firstClaimGate.resolve();
      await waitFor(() => executedRunIds.includes('wf-run-1'), 'wf-run-1 executed');
      await pause(80);

      // Zero extra full assignments reads beyond initial boot, and zero extra empty claim.
      expect(fullAssignmentReads).toHaveLength(1);
      expect(claimResults).toEqual(['wf-run-1']);

      // Verify a genuinely distinct queued run arriving via exact catchUp during an in-flight claim IS still picked up.
      const secondClaimGate = createDeferred<void>();
      const secondClaimStarted = createDeferred<void>();
      claimQueue.push(DIRECT_CLAIM('wf-run-2'), DIRECT_CLAIM('wf-run-3'));
      // Trigger wf-run-2 via socket, then immediately enqueue wf-run-3 via exact catchUp.
      worker.handleServerUpdate({
        id: 'upd-2',
        seq: 2,
        createdAt: Date.now(),
        body: {
          t: 'automation-run-updated',
          runId: 'wf-run-2',
          automationId: null,
          targetMachineId: 'machine-wave2',
          state: 'queued',
        },
      } as never);
      await worker.catchUp(['wf-run-3'], { automationIds: [], definitionIds: [] });
      secondClaimStarted.resolve();
      secondClaimGate.resolve();
      await waitFor(() => executedRunIds.includes('wf-run-2') && executedRunIds.includes('wf-run-3'), 'wf-run-2 and wf-run-3 executed');
      await pause(80);

      expect(fullAssignmentReads).toHaveLength(1);
      expect(claimResults).toEqual(['wf-run-1', 'wf-run-2', 'wf-run-3']);
    } finally {
      firstClaimGate.resolve();
      await worker.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });
});
