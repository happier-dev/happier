import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { reloadConfiguration, configuration } from '@/configuration';
import { writeStoredCredentialsForServerId } from '@/persistence';
import {
  clearActiveAccountSettingsSnapshot,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createDeferred } from '@/testkit/async/deferred';
import { startAutomationWorker } from './automationWorker';
import { startConnectedAutomationWorker } from './automationWorker.testkit';

afterEach(() => {
  clearActiveAccountSettingsSnapshot();
  vi.unstubAllEnvs();
  reloadConfiguration();
});

async function waitFor(check: () => boolean, label: string, timeoutMs = 5_000) {
  const deadline = performance.now() + timeoutMs;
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

describe('W12-L: automationWorker perf cost contracts', () => {
  it('1a: skips backup-freshness GET /v3/automations/:id probes on startup and catchUp when hasBackupFreshnessTrigger is false, while still probing true/omitted', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'w12l-1a-freshness-'));
    const freshnessGets: string[] = [];
    const seenRequests: string[] = [];
    const credentials = { token: 'token-w12l-1a', encryption: null } as const;

    const assignments = [
      ...Array.from({ length: 50 }, (_, index) => ({
        machineId: 'machine-w12l-1a',
        automationId: `non-backup-${index}`,
        nextClaimAt: null,
        executionRecipeVersion: 2 as const,
        hasBackupFreshnessTrigger: false,
      })),
      {
        machineId: 'machine-w12l-1a',
        automationId: 'schedule-backup-1',
        nextClaimAt: null,
        executionRecipeVersion: 2 as const,
        hasBackupFreshnessTrigger: true,
      },
      {
        machineId: 'machine-w12l-1a',
        automationId: 'legacy-server-omitted-1',
        nextClaimAt: null,
        executionRecipeVersion: 2 as const,
      },
    ];

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      seenRequests.push(`${req.method} ${url.pathname}`);
      if (url.pathname === '/v3/automations/worker/assignments') {
        res.end(JSON.stringify({
          assignments,
          settings: { maxActiveRunsPerMachine: 3 },
          legacyBackfillPending: false,
        }));
        return;
      }
      if (url.pathname === '/v3/automations/worker/run-lifecycle') {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (url.pathname === '/v3/automations/runs/claim') {
        res.end(JSON.stringify({ run: null, automation: null, accountCurrentness: null }));
        return;
      }
      if (url.pathname === '/v2/account/settings') {
        res.end(JSON.stringify({ content: { t: 'plain', v: {} }, version: 1 }));
        return;
      }
      if (url.pathname === '/v1/account/encryption/currentness') {
        res.end(JSON.stringify({
          mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        }));
        return;
      }
      if (url.pathname === '/v1/features') {
        res.end(JSON.stringify(FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: true } },
          capabilities: {},
        })));
        return;
      }
      if (url.pathname.startsWith('/v3/automations/')) {
        const automationId = decodeURIComponent(url.pathname.slice('/v3/automations/'.length));
        freshnessGets.push(automationId);
        res.end(JSON.stringify({
          id: automationId,
          name: 'Test',
          description: null,
          enabled: true,
          targetType: null,
          existingSessionId: null,
          templateVersion: 1,
          lastRunAt: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          workflowDefinitionId: null,
          scopeSessionId: null,
          assignments: [],
          triggers: [],
          scheduleOccurrences: [],
          executionRecipe: {
            v: 2,
            templateVersion: 1,
            triggerEvidence: null,
            workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' } } },
          },
        }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not_found' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const serverUrl = `http://127.0.0.1:${port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', serverUrl);
    vi.stubEnv('HAPPIER_WEBAPP_URL', serverUrl);
    reloadConfiguration();
    await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
    setActiveAccountSettingsSnapshot({
      scopeKey: resolveAccountSettingsScopeKey(credentials),
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
    });

    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: credentials.token,
      credentials,
      machineId: 'machine-w12l-1a',
      env: { NODE_ENV: 'test', HAPPIER_AUTOMATION_LEASE_MS: '60000' },
    });

    try {
      await worker.refreshAssignments();
      await waitFor(() => freshnessGets.length >= 2, `initial freshness probes for true and omitted (seen=${JSON.stringify(seenRequests)})`, 30_000);
      await pause(50);
      expect(freshnessGets.slice().sort()).toEqual(['legacy-server-omitted-1', 'schedule-backup-1']);

      freshnessGets.length = 0;
      await worker.catchUp();
      await waitFor(() => freshnessGets.length >= 2, `catchUp freshness probes for true and omitted (seen=${JSON.stringify(seenRequests)})`, 30_000);
      await pause(50);
      expect(freshnessGets.slice().sort()).toEqual(['legacy-server-omitted-1', 'schedule-backup-1']);
    } finally {
      await worker.stop();
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 45_000);

  it('1b: bounds concurrent claims at local execution capacity during a 20-run backlog and drains all queued runs cleanly as slots free', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'w12l-1b-capacity-'));
    const credentials = { token: 'token-w12l-1b', encryption: null } as const;
    const maxActiveRunsPerMachine = 3;
    const totalRuns = 12;
    const queuedRunIds = Array.from({ length: totalRuns }, (_, index) => `run-backlog-${index + 1}`);
    const claimedRunIds: string[] = [];
    const activeGates = new Map<string, ReturnType<typeof createDeferred<void>>>();
    const completedRunIds: string[] = [];
    let maxConcurrentClaimed = 0;

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/v3/automations/worker/assignments') {
        res.end(JSON.stringify({
          assignments: [],
          settings: { maxActiveRunsPerMachine },
          legacyBackfillPending: false,
        }));
        return;
      }
      if (url.pathname === '/v3/automations/worker/run-lifecycle') {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (url.pathname === '/v3/automations/runs/claim') {
        const nextId = queuedRunIds.shift();
        if (!nextId) {
          res.end(JSON.stringify({ run: null, automation: null, accountCurrentness: null }));
          return;
        }
        claimedRunIds.push(nextId);
        res.end(JSON.stringify(DIRECT_CLAIM(nextId)));
        return;
      }
      if (url.pathname.includes('/runs/') && (url.pathname.endsWith('/heartbeat') || url.pathname.endsWith('/succeed') || url.pathname.endsWith('/fail'))) {
        res.end(JSON.stringify({ ok: true, leaseExpiresAt: Date.now() + 60_000 }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not_found' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const serverUrl = `http://127.0.0.1:${port}`;
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.stubEnv('HAPPIER_SERVER_URL', serverUrl);
    vi.stubEnv('HAPPIER_WEBAPP_URL', serverUrl);
    reloadConfiguration();
    await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);

    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: credentials.token,
      credentials,
      machineId: 'machine-w12l-1b',
      env: { NODE_ENV: 'test', HAPPIER_AUTOMATION_LEASE_MS: '60000' },
      coordinateWorkflowRun: async (claim) => {
        const gate = createDeferred<void>();
        activeGates.set(claim.runId, gate);
        maxConcurrentClaimed = Math.max(maxConcurrentClaimed, activeGates.size);
        await claim.acquireMachineStartCapacity?.(claim.signal, async () => {});
        await gate.promise;
        activeGates.delete(claim.runId);
        completedRunIds.push(claim.runId);
        return { state: 'succeeded', settled: true } as any;
      },
    });

    try {
      await worker.refreshAssignments();
      await worker.catchUp();

      // Wait until the worker fills capacity (maxActiveRunsPerMachine active + at most 1 parked waiter).
      await waitFor(() => claimedRunIds.length >= maxActiveRunsPerMachine, 'initial capacity fill');
      await pause(100);

      // Must NOT claim all 12 queued runs while capacity is saturated!
      expect(claimedRunIds.length).toBeLessThanOrEqual(maxActiveRunsPerMachine + 1);
      expect(maxConcurrentClaimed).toBeLessThanOrEqual(maxActiveRunsPerMachine + 1);

      // Drain every active run one-by-one and verify all 12 runs eventually complete (zero stranded).
      while (completedRunIds.length < totalRuns) {
        await waitFor(() => activeGates.size > 0 || completedRunIds.length === totalRuns, 'next active run to release');
        const nextEntry = activeGates.entries().next().value;
        if (nextEntry) {
          nextEntry[1].resolve();
        }
        await pause(10);
      }

      expect(completedRunIds).toHaveLength(totalRuns);
      expect(queuedRunIds).toHaveLength(0);
    } finally {
      for (const gate of activeGates.values()) gate.resolve();
      await worker.stop();
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
