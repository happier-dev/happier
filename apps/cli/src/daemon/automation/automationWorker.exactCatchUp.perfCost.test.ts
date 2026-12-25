import { createServer } from 'node:http';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, FeaturesResponseSchema } from '@happier-dev/protocol';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { configuration, reloadConfiguration } from '@/configuration';
import { writeStoredCredentialsForServerId } from '@/persistence';
import {
  clearActiveAccountSettingsSnapshot,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { retainWorkflowRequesterCredentials } from '../workflows/requesterCustody';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '../workflows/workflowRunStorageClient';
import { startAutomationWorker } from './automationWorker';
import { startConnectedAutomationWorker } from './automationWorker.testkit';

afterEach(() => {
  clearActiveAccountSettingsSnapshot();
  vi.unstubAllEnvs();
  reloadConfiguration();
});

async function waitFor(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() >= deadline) throw new Error(`Timed out waiting for: ${label}`);
    await pause(5);
  }
}

function createPublishedTriggerAutomation(params: Readonly<{
  id: string;
  machineId: string;
  triggerId: string;
  triggerEnabled: boolean;
}>) {
  return AutomationDefinitionDetailSchema.parse({
    id: params.id,
    name: 'Trigger custody automation',
    description: null,
    enabled: true,
    workflowDefinitionId: null,
    scopeSessionId: null,
    targetType: null,
    existingSessionId: null,
    templateVersion: 1,
    lastRunAt: null,
    createdAt: 1,
    updatedAt: 1,
    templateCiphertext: 'opaque fixture',
    assignments: [{ machineId: params.machineId, enabled: true, priority: 0, updatedAt: 1 }],
    triggers: [{
      id: params.triggerId,
      revision: 0,
      enabled: params.triggerEnabled,
      createdAt: 1,
      updatedAt: 1,
      kind: 'action',
      phase: 'before',
      mode: 'wait',
      onFailure: 'refuse',
      actionIds: ['machines.command.run'],
      triggerDefinitionEnvelope: 'opaque trigger fixture',
    }],
  });
}

describe('#67a: automationWorker exact catchUp foreign-scope selectivity', () => {
  it('avoids scanning or reconciling unrelated foreign requester scopes on exact catchUp while still reconciling exact affected scopes and broad catchUp', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'p67a-exact-catchup-'));
    const machineId = 'machine-p67a';
    const installationId = 'installation-p67a';
    const hostAccountId = 'custodian-p67a';
    const hostCredentials = { token: 'custodian-token-p67a', encryption: null } as const;

    const unrelatedForeignCount = 6;
    const tokenToAccount = new Map<string, string>([
      [hostCredentials.token, hostAccountId],
      ['guest-token-affected', 'guest-affected'],
    ]);
    for (let i = 0; i < unrelatedForeignCount; i += 1) {
      tokenToAccount.set(`guest-token-${i}`, `guest-${i}`);
    }

    type RecordedRequest = Readonly<{ method: string; pathname: string; token: string }>;
    const recordedRequests: RecordedRequest[] = [];

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
      recordedRequests.push({ method: req.method ?? 'GET', pathname: url.pathname, token });

      if (url.pathname === '/v1/account/profile') {
        res.end(JSON.stringify({ id: tokenToAccount.get(token) ?? 'unknown' }));
        return;
      }
      if (url.pathname === '/v1/account/encryption/currentness') {
        res.end(JSON.stringify({
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        }));
        return;
      }
      if (url.pathname === '/v2/account/settings') {
        res.end(JSON.stringify({ content: { t: 'plain', v: {} }, version: 1 }));
        return;
      }
      if (url.pathname === '/v1/features') {
        res.end(JSON.stringify(FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: true } },
          capabilities: {},
        })));
        return;
      }
      if (url.pathname === '/v3/automations/worker/assignments') {
        res.end(JSON.stringify({
          assignments: [],
          settings: { maxActiveRunsPerMachine: 3 },
          legacyBackfillPending: false,
        }));
        return;
      }
      if (url.pathname === '/v3/automations/worker/run-lifecycle') {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (url.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
        res.end(JSON.stringify({ runs: [] }));
        return;
      }
      if (url.pathname === '/v3/automations/runs/claim') {
        res.end(JSON.stringify({ run: null, automation: null, accountCurrentness: null }));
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

    const serverId = configuration.activeServerId;
    await writeStoredCredentialsForServerId(serverId, hostCredentials);
    setActiveAccountSettingsSnapshot({
      scopeKey: resolveAccountSettingsScopeKey(hostCredentials),
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
    });

    for (let i = 0; i < unrelatedForeignCount; i += 1) {
      await retainWorkflowRequesterCredentials({
        happyHomeDir: directory,
        scopeId: `foreign-run-${i}`,
        attribution: { serverId, accountId: `guest-${i}`, machineId, installationId },
        credentials: { token: `guest-token-${i}`, encryption: null },
      });
    }
    await retainWorkflowRequesterCredentials({
      happyHomeDir: directory,
      scopeId: 'affected-foreign-run',
      attribution: { serverId, accountId: 'guest-affected', machineId, installationId },
      credentials: { token: 'guest-token-affected', encryption: null },
    });

    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: hostCredentials.token,
      credentials: hostCredentials,
      machineId,
      requesterWorkAttributionV1: { serverId, accountId: hostAccountId, machineId, installationId },
      env: { NODE_ENV: 'test', HAPPIER_AUTOMATION_LEASE_MS: '60000' },
    });

    try {
      // Wait for initial broad startup catch-up to reconcile all 7 foreign scopes and drain to the installed Account claim.
      await waitFor(
        () => {
          const reconciledGuestTokens = new Set(
            recordedRequests
              .filter((r) => r.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH && r.token.startsWith('guest-token-'))
              .map((r) => r.token),
          );
          const hostClaimed = recordedRequests.some(
            (r) => r.pathname === '/v3/automations/runs/claim' && r.token === hostCredentials.token,
          );
          return reconciledGuestTokens.size === unrelatedForeignCount + 1 && hostClaimed;
        },
        'startup broad catch-up settlement',
        20_000,
      );
      await worker.liveWorkProducer.read();

      // Phase A: exact catch-up for an installed-Account run must issue 0 foreign-scope reconciliations or claims.
      recordedRequests.length = 0;
      await worker.catchUp(['installed-run-1'], { automationIds: [], definitionIds: [] });
      await worker.liveWorkProducer.read();

      const phaseAForeignRequests = recordedRequests.filter((r) => r.token.startsWith('guest-token-'));
      expect(phaseAForeignRequests).toEqual([]);
      expect(
        recordedRequests.some(
          (r) => r.pathname === '/v3/automations/runs/claim' && r.token === hostCredentials.token,
        ),
      ).toBe(true);

      // Phase B: exact catch-up naming one foreign run reconciles ONLY that foreign scope, never the K unrelated ones.
      recordedRequests.length = 0;
      await worker.catchUp(['affected-foreign-run'], { automationIds: [], definitionIds: [] });
      await waitFor(
        () => recordedRequests.some(
          (r) => r.pathname === '/v3/automations/runs/claim' && r.token === hostCredentials.token,
        ),
        'exact foreign run catch-up drain',
        10_000,
      );
      await worker.liveWorkProducer.read();

      const phaseBReconciledForeignTokens = new Set(
        recordedRequests
          .filter((r) => r.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH && r.token.startsWith('guest-token-'))
          .map((r) => r.token),
      );
      expect([...phaseBReconciledForeignTokens]).toEqual(['guest-token-affected']);
      const phaseBUnrelatedRequests = recordedRequests.filter(
        (r) => r.token.startsWith('guest-token-') && r.token !== 'guest-token-affected',
      );
      expect(phaseBUnrelatedRequests).toEqual([]);

      // Phase C: broad catch-up (no changedRunIds) still reconciles every foreign scope.
      recordedRequests.length = 0;
      await worker.catchUp();
      await waitFor(
        () => {
          const reconciled = new Set(
            recordedRequests
              .filter((r) => r.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH && r.token.startsWith('guest-token-'))
              .map((r) => r.token),
          );
          return reconciled.size === unrelatedForeignCount + 1;
        },
        'broad catch-up reconciles all foreign scopes',
        10_000,
      );
    } finally {
      await worker.stop();
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it('reconciles only the addressed automation trigger custody while skipping sibling automations and host-owned scopes, and retires custody when that trigger is disabled', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'p67a-exact-trigger-catchup-'));
    const machineId = 'machine-p67a-trigger';
    const installationId = 'installation-p67a-trigger';
    const hostAccountId = 'custodian-p67a-trigger';
    const hostCredentials = { token: 'custodian-token-p67a-trigger', encryption: null } as const;
    const hostScopeToken = 'host-scope-token-p67a-trigger';

    const automationIdA = 'automation-a';
    const automationIdB = 'automation-b';
    const triggerIdA = 'trigger-a';
    const triggerIdB = 'trigger-b';
    const hostTriggerId = 'host-trigger-a';

    let triggerAEnabled = true;

    const tokenToAccount = new Map<string, string>([
      [hostCredentials.token, hostAccountId],
      [hostScopeToken, hostAccountId],
      ['guest-token-a', 'guest-a'],
      ['guest-token-b', 'guest-b'],
    ]);

    type RecordedRequest = Readonly<{ method: string; pathname: string; token: string }>;
    const recordedRequests: RecordedRequest[] = [];

    const server = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
      recordedRequests.push({ method: req.method ?? 'GET', pathname: url.pathname, token });

      if (url.pathname === '/v1/account/profile') {
        res.end(JSON.stringify({ id: tokenToAccount.get(token) ?? 'unknown' }));
        return;
      }
      if (url.pathname === '/v1/account/encryption/currentness') {
        res.end(JSON.stringify({
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        }));
        return;
      }
      if (url.pathname === '/v2/account/settings') {
        res.end(JSON.stringify({ content: { t: 'plain', v: {} }, version: 1 }));
        return;
      }
      if (url.pathname === '/v1/features') {
        res.end(JSON.stringify(FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: true } },
          capabilities: {},
        })));
        return;
      }
      if (url.pathname === '/v3/automations/worker/assignments') {
        res.end(JSON.stringify({
          assignments: [],
          settings: { maxActiveRunsPerMachine: 3 },
          legacyBackfillPending: false,
        }));
        return;
      }
      if (url.pathname === '/v3/automations/worker/run-lifecycle') {
        res.end(JSON.stringify({ sources: [] }));
        return;
      }
      if (url.pathname === `/v3/automations/${automationIdA}`) {
        res.end(JSON.stringify(createPublishedTriggerAutomation({
          id: automationIdA,
          machineId,
          triggerId: triggerIdA,
          triggerEnabled: triggerAEnabled,
        })));
        return;
      }
      if (url.pathname === `/v3/automations/${automationIdB}`) {
        res.end(JSON.stringify(createPublishedTriggerAutomation({
          id: automationIdB,
          machineId,
          triggerId: triggerIdB,
          triggerEnabled: true,
        })));
        return;
      }
      if (url.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH) {
        res.end(JSON.stringify({ runs: [] }));
        return;
      }
      if (url.pathname === '/v3/automations/runs/claim') {
        res.end(JSON.stringify({ run: null, automation: null, accountCurrentness: null }));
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

    const serverId = configuration.activeServerId;
    await writeStoredCredentialsForServerId(serverId, hostCredentials);
    setActiveAccountSettingsSnapshot({
      scopeKey: resolveAccountSettingsScopeKey(hostCredentials),
      source: 'network',
      settings: AccountSettingsSchema.parse({}),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
    });

    const retainedA = await retainWorkflowRequesterCredentials({
      happyHomeDir: directory,
      scopeId: triggerIdA,
      automationId: automationIdA,
      attribution: { serverId, accountId: 'guest-a', machineId, installationId },
      credentials: { token: 'guest-token-a', encryption: null },
    });
    const retainedB = await retainWorkflowRequesterCredentials({
      happyHomeDir: directory,
      scopeId: triggerIdB,
      automationId: automationIdB,
      attribution: { serverId, accountId: 'guest-b', machineId, installationId },
      credentials: { token: 'guest-token-b', encryption: null },
    });
    const retainedHost = await retainWorkflowRequesterCredentials({
      happyHomeDir: directory,
      scopeId: hostTriggerId,
      automationId: automationIdA,
      attribution: { serverId, accountId: hostAccountId, machineId, installationId },
      credentials: { token: hostScopeToken, encryption: null },
    });

    const worker = startConnectedAutomationWorker(startAutomationWorker, {
      token: hostCredentials.token,
      credentials: hostCredentials,
      machineId,
      requesterWorkAttributionV1: { serverId, accountId: hostAccountId, machineId, installationId },
      env: { NODE_ENV: 'test', HAPPIER_AUTOMATION_LEASE_MS: '60000' },
    });

    try {
      // Wait for initial broad startup catch-up to publish-confirm both foreign trigger scopes and drain to the host claim.
      await waitFor(
        () => {
          const reconciledA = recordedRequests.some(
            (r) => r.pathname === `/v3/automations/${automationIdA}` && r.token === 'guest-token-a',
          );
          const reconciledB = recordedRequests.some(
            (r) => r.pathname === `/v3/automations/${automationIdB}` && r.token === 'guest-token-b',
          );
          const hostClaimed = recordedRequests.some(
            (r) => r.pathname === '/v3/automations/runs/claim' && r.token === hostCredentials.token,
          );
          return reconciledA && reconciledB && hostClaimed;
        },
        'startup broad trigger catch-up settlement',
        20_000,
      );
      await worker.liveWorkProducer.read();
      expect(recordedRequests.filter((r) => r.token === hostScopeToken)).toEqual([]);

      // Step 1: exact catch-up naming automation A reconciles ONLY requester-A's trigger custody; B and the host scope get zero requests.
      recordedRequests.length = 0;
      await worker.catchUp(['r'], { automationIds: [automationIdA], definitionIds: [] });
      await waitFor(
        () => recordedRequests.some(
          (r) => r.pathname === '/v3/automations/runs/claim' && r.token === hostCredentials.token,
        ),
        'exact automation A catch-up drain',
        10_000,
      );
      await worker.liveWorkProducer.read();

      expect(
        recordedRequests.filter(
          (r) => r.pathname === `/v3/automations/${automationIdA}` && r.token === 'guest-token-a',
        ),
      ).toHaveLength(1);
      expect(recordedRequests.filter((r) => r.token === 'guest-token-b')).toEqual([]);
      expect(recordedRequests.filter((r) => r.token === hostScopeToken)).toEqual([]);
      expect(
        recordedRequests.filter(
          (r) => r.token === hostCredentials.token
            && (r.pathname === `/v3/automations/${automationIdA}` || r.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH),
        ),
      ).toEqual([]);
      await expect(access(retainedA.path)).resolves.toBeUndefined();
      await expect(access(retainedB.path)).resolves.toBeUndefined();
      await expect(access(retainedHost.path)).resolves.toBeUndefined();

      // Step 2: disabling A's trigger and calling the same catch-up with A's definition id retires A's custody on disk while leaving B and host custody intact with zero requests.
      triggerAEnabled = false;
      recordedRequests.length = 0;
      await worker.catchUp(['r'], { automationIds: [automationIdA], definitionIds: [automationIdA] });
      await waitFor(
        () => recordedRequests.some(
          (r) => r.pathname === '/v3/automations/runs/claim' && r.token === hostCredentials.token,
        ),
        'disabled trigger A retirement catch-up drain',
        10_000,
      );
      await worker.liveWorkProducer.read();

      expect(
        recordedRequests.filter(
          (r) => r.pathname === `/v3/automations/${automationIdA}` && r.token === 'guest-token-a',
        ),
      ).toHaveLength(1);
      expect(
        recordedRequests.filter(
          (r) => r.pathname === WORKFLOW_RUN_STORAGE_HTTP_PATH && r.token === 'guest-token-a',
        ),
      ).toHaveLength(1);
      expect(recordedRequests.filter((r) => r.token === 'guest-token-b')).toEqual([]);
      expect(recordedRequests.filter((r) => r.token === hostScopeToken)).toEqual([]);
      await expect(access(retainedA.path)).rejects.toThrow();
      await expect(access(retainedB.path)).resolves.toBeUndefined();
      await expect(access(retainedHost.path)).resolves.toBeUndefined();
    } finally {
      await worker.stop();
      server.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);
});
