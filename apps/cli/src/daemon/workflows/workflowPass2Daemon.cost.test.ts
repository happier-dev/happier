import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES } from '@happier-dev/protocol/automations/automationStoredContentEnvelopeV1';
import { ScmComparisonSchema } from '@happier-dev/protocol/scm/comparison';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol';
import type { RpcActionExecutor } from '@/rpc/handlers/_actionDispatchAdapter';

const wire = vi.hoisted(() => ({ io: vi.fn(), observeAccountChanges: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: wire.io }));

import {
  compactWorkflowPromptContext,
  renderWorkflowPromptContext,
  type WorkflowPromptContext,
} from './workflowPromptContext';
import { admitDeploymentTriggerOccurrence } from './deploymentTrigger';
import { createWorkflowActionAdmissionReader } from './workflowActionAdmission';
import {
  observeWorkflowRequesterCredentialCustody,
  retainWorkflowRequesterCredentials,
  settleWorkflowAutomationRequesterRetirement,
} from './requesterCustody';
import { createWorkflowRunStorageClient } from './workflowRunStorageClient';

describe('Workflows Pass 2 CLI/Daemon Cost Contracts', () => {
  it('compactWorkflowPromptContext converges in O(1) render calls instead of O(K * log M) full re-renders', () => {
    const K = 30;
    const chunk = 'x'.repeat(20_000);
    const entries: WorkflowPromptContext[] = Array.from({ length: K }, (_, i) => ({
      author: { kind: 'agent_session', displayName: `Step ${i}` },
      reference: { kind: 'result', producer: { blockId: `step_${i}`, scope: { kind: 'current' } }, path: [] },
      value: chunk,
    }));

    let renderCalls = 0;
    const render = () => {
      renderCalls += 1;
      return renderWorkflowPromptContext(entries);
    };

    let rendered = render();
    expect(Buffer.byteLength(rendered, 'utf8')).toBeGreaterThan(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES);

    let loopSteps = 0;
    while (Buffer.byteLength(rendered, 'utf8') > MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES) {
      loopSteps += 1;
      const next = compactWorkflowPromptContext(entries, render, rendered);
      if (next === null) break;
      rendered = next;
      if (loopSteps > 500) break;
    }

    expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(MAX_AUTOMATION_MATERIALIZED_INPUT_UTF8_BYTES);
    // Previously ran ~60+ iterations calling render() every single halving step.
    // Incremental byte-budget compaction converges in <= 3 total render() calls (initial + 1-2 passes).
    expect(renderCalls).toBeLessThanOrEqual(3);
  });

  it('admitDeploymentTriggerOccurrence exits scm.log.list after page 1 disproves [skip ci] and skips diff capture when paths are unset', async () => {
    const baseOid = 'a'.repeat(40);
    const headOid = 'b'.repeat(40);
    const range = { kind: 'revisionRange' as const, baseOid, headOid };
    const environment = createDeploymentEnvironmentHeaderV1();
    const targetLink = createDeploymentTargetLinkHeaderV1();
    const definition = {
      version: 1,
      inputs: [],
      defaults: {},
      blocks: [{ kind: 'action', id: 'deploy', actionId: 'deployments.deploy', input: {} }],
    };
    let logListCalls = 0;
    let diffCaptureCalls = 0;

    const executor: RpcActionExecutor = {
      execute: vi.fn(async (actionId: string, input: Record<string, unknown>) => {
        if (actionId === 'deployments.environments.get') {
          return {
            ok: true,
            result: { ok: true, environment, targetLinks: [targetLink] },
          };
        }
        if (actionId === 'projects.sources.read') {
          return {
            ok: true,
            result: {
              ok: true,
              canManage: true,
              source: {
                id: environment.projectSourceId,
                revision: 1,
                name: 'app',
                owner: { kind: 'account', accountId: 'account-owner' },
                audience: [],
                createdByAccountId: 'account-owner',
                repository: {
                  provider: { id: 'happier.scm.forge.github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                  repository: { nameWithOwner: 'acme/app' },
                  protocol: 'https',
                },
              },
            },
          };
        }
        if (actionId === 'scm.diffSummary.capture') {
          diffCaptureCalls += 1;
          return {
            ok: true,
            result: {
              success: true,
              comparison: ScmComparisonSchema.parse({
                id: 'cmp_1',
                source: range,
                repository: { rootPath: '/repo' },
                endpoints: { before: baseOid, after: headOid },
                inventory: {
                  state: 'complete',
                  reasons: [],
                  files: [{
                    path: 'src/index.ts',
                    changeKind: 'modified',
                    binary: false,
                    generated: false,
                    lockfile: false,
                    evidence: { state: 'available', unifiedDiff: '' },
                    occurrences: [],
                  }],
                },
              }),
            },
          };
        }
        if (actionId === 'scm.log.list') {
          logListCalls += 1;
          const skip = Number(input.skip ?? 0);
          const entries = Array.from({ length: 50 }, (_, i) => ({
            sha: `${String(skip + i).padStart(40, '0')}`,
            shortSha: `${String(skip + i).padStart(7, '0')}`,
            subject: skip === 0 && i === 0 ? 'feat: regular commit' : 'chore: [skip ci]',
            body: '',
            authorName: 'dev',
            authorEmail: 'dev@example.com',
            timestamp: 1000,
          }));
          const nextSkip = skip + 50 < 500 ? skip + 50 : undefined;
          return {
            ok: true,
            result: {
              success: true,
              entries,
              revisionRange: {
                baseOid,
                headOid,
                graphRelation: 'ancestor',
                historyComplete: true,
                totalCount: 500,
                ...(nextSkip !== undefined ? { nextSkip } : {}),
              },
            },
          };
        }
        throw new Error(`Unexpected action ${actionId}`);
      }),
    } as unknown as RpcActionExecutor;

    const snapshot = WorkflowAcceptedSnapshotV1Schema.parse({
      startedBy: 'user',
      definition,
      authoredDefinition: definition,
      metadata: null,
      workDepth: 0,
      frozenChildren: {},
      source: { kind: 'inline' },
      inputs: {},
      machineId: 'machine-a',
      executionTarget: { kind: 'detached_run' },
      workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      materializedLeaves: [{
        sourceKey: '$root',
        blockId: 'deploy',
        kind: 'action',
        actionId: 'deployments.deploy',
        selection: {},
        authoredWorkspace: { kind: 'inherit' },
        executionTarget: { kind: 'detached_run' },
        actionInput: {
          serverId: environment.serverId,
          environmentId: environment.id,
          targetLinkId: targetLink.id,
          sha: headOid,
          requestKey: 'req_1',
        },
        actionContract: freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec('deployments.deploy'))),
      }],
    });

    const result = await admitDeploymentTriggerOccurrence({
      occurrence: {
        kind: 'push',
        sha: headOid,
        requestKey: 'req_1',
        repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/app' },
        trigger: { triggerId: 'trig_1' } as never,
        range,
      },
      snapshot,
      machineId: 'machine-a',
      executor,
      context: { surface: 'cli', authority: 'account_automation' } as never,
    });

    expect(result.kind).toBe('deploy');
    // Previously paginated all 10 pages (500/50 = 10 scm.log.list calls) + 1 diff capture.
    // Early exit stops on page 1 (1 log list call) and skips diff capture when paths are unset (0).
    expect(logListCalls).toBe(1);
    expect(diffCaptureCalls).toBe(0);
  });

  it('createWorkflowActionAdmissionReader overlaps storage.get and resolveEncryption concurrently', async () => {
    let active = 0;
    let maxConcurrent = 0;
    let releaseGet!: () => void;
    let releaseEnc!: () => void;
    const getGate = new Promise<void>((resolve) => { releaseGet = resolve; });
    const encGate = new Promise<void>((resolve) => { releaseEnc = resolve; });

    const reader = createWorkflowActionAdmissionReader({
      nativeAccountId: 'acct_1',
      storage: {
        execute: vi.fn(async () => {
          active += 1;
          maxConcurrent = Math.max(maxConcurrent, active);
          if (active >= 2) {
            releaseGet();
            releaseEnc();
          }
          await Promise.race([getGate, new Promise((r) => setTimeout(r, 30))]);
          active -= 1;
          return {
            run: { id: 'run_1', state: 'running', workflowCustodyState: 'pending', ownerAccountId: 'acct_1' },
          };
        }),
      },
      resolveEncryption: vi.fn(async () => {
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        if (active >= 2) {
          releaseGet();
          releaseEnc();
        }
        await Promise.race([encGate, new Promise((r) => setTimeout(r, 30))]);
        active -= 1;
        return null;
      }),
    });

    await reader({
      runId: 'run_1',
      context: {
        surface: 'cli',
        actionRequestId: 'run_1/inv_1/0',
        executionRunWorkflowRunId: 'run_1',
        actionCaller: { kind: 'workflowRun', runId: 'run_1' } as never,
      },
    });

    // Previously awaited storage.get completely before calling resolveEncryption (maxConcurrent === 1).
    expect(maxConcurrent).toBe(2);
  });

  it('requesterCustody ignores host-account mutations in guest observer and shares automation run scans across retiring triggers', async () => {
    const app = fastify();
    const origin = 'http://requester-custody-cost.test';
    const directory = await mkdtemp(join(tmpdir(), 'workflow-custody-cost-'));
    const installation = {
      serverId: 'home',
      machineId: 'machine-1',
      installationId: 'install-1',
      happyHomeDir: directory,
      serverHttpBaseUrl: origin,
    };

    const sockets = new Map<string, ReturnType<typeof createApiSessionSocketStub>>();
    wire.io.mockImplementation((_url: string, options: { auth: { token: string } }) => {
      const socket = createApiSessionSocketStub();
      sockets.set(options.auth.token, socket);
      return socket;
    });

    let profileGets = 0;
    let storageLists = 0;
    app.get('/v1/account/profile', async (request) => {
      profileGets += 1;
      const auth = String(request.headers.authorization ?? '');
      return { id: auth.replace('Bearer ', '') };
    });
    app.get('/v1/account/encryption/currentness', async () => ({
      mode: 'plain',
      version: 1,
      updatedAt: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
    }));
    app.get('/v3/automations/:id', async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
    app.post('/v3/automations/runs/workflow-storage', async () => {
      storageLists += 1;
      return { runs: [] };
    });

    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    let observation: ReturnType<typeof observeWorkflowRequesterCredentialCustody> | undefined;
    try {
      // Seed 3 guest accounts
      for (const guestId of ['guest-1', 'guest-2', 'guest-3']) {
        await retainWorkflowRequesterCredentials({
          ...installation,
          scopeId: `run-${guestId}`,
          attribution: { serverId: 'home', machineId: 'machine-1', installationId: 'install-1', accountId: guestId },
          credentials: { token: guestId, encryption: null },
        });
      }

      observation = observeWorkflowRequesterCredentialCustody({
        ...installation,
        hostAccountId: 'host-acct',
        onError: () => {},
      });
      await vi.waitFor(() => expect(sockets.size).toBe(3));

      // Reset counters once guest observations are established
      profileGets = 0;
      storageLists = 0;

      // Retain 5 host-account runs: must NOT trigger guest HTTP re-verification!
      for (let i = 0; i < 5; i += 1) {
        await retainWorkflowRequesterCredentials({
          ...installation,
          scopeId: `host-run-${i}`,
          attribution: { serverId: 'home', machineId: 'machine-1', installationId: 'install-1', accountId: 'host-acct' },
          credentials: { token: 'host-acct', encryption: null },
        });
      }
      await new Promise((r) => setTimeout(r, 30));
      // Previously fired notifyCustodyChange() -> refresh() -> 3*5 = 15 guest /v1/account/profile GETs!
      expect(profileGets).toBe(0);

      // Now seed 6 retiring triggers for one automation and settle them together
      const automationId = 'auto-shared-retire';
      for (let t = 0; t < 6; t += 1) {
        await retainWorkflowRequesterCredentials({
          ...installation,
          scopeId: `trig-${t}`,
          automationId,
          attribution: { serverId: 'home', machineId: 'machine-1', installationId: 'install-1', accountId: 'host-acct' },
          credentials: { token: 'host-acct', encryption: null },
        });
      }
      // Mark all 6 triggers for retirement via settle after retiring each file
      const { retireWorkflowRequesterCredentials } = await import('./requesterCustody');
      // Actually mark them retireWhenIdle without letting storage return empty yet by making storage return an active run first
      storageLists = 0;
      profileGets = 0;
      // Use a fresh automation where all 6 triggers are marked retireWhenIdle while active, then settle together
      const { writeFile, readFile } = await import('node:fs/promises');
      const { requesterSessionCredentialPath } = await import('../sessionEncryption/requesterSessionCredentials');
      for (let t = 0; t < 6; t += 1) {
        const p = requesterSessionCredentialPath({
          happyHomeDir: directory,
          sessionId: `trig-${t}`,
          attribution: { serverId: 'home' },
          scope: 'workflow_trigger',
        });
        const raw = JSON.parse(await readFile(p, 'utf8'));
        await writeFile(p, JSON.stringify({ ...raw, retireWhenIdle: true }));
      }
      profileGets = 0;
      storageLists = 0;
      await settleWorkflowAutomationRequesterRetirement({
        ...installation,
        accountId: 'host-acct',
        automationId,
      });
      // Previously called resolveRequesterSessionCredentials (6x) + storage list (6x) for the same automationId!
      // Batched retirement resolves credentials 1x and scans the automation's runs 1x.
      expect(profileGets).toBeLessThanOrEqual(1);
      expect(storageLists).toBeLessThanOrEqual(1);
      void retireWorkflowRequesterCredentials;
    } finally {
      observation?.dispose();
      restore();
      await app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('workflowRunStorageClient multiplexes suppressProgressOnly observeChanges onto 1 shared socket per (serverUrl, token)', async () => {
    wire.io.mockReset();
    const createdSockets: ReturnType<typeof createApiSessionSocketStub>[] = [];
    wire.io.mockImplementation(() => {
      const socket = createApiSessionSocketStub();
      createdSockets.push(socket);
      return socket;
    });

    const client = createWorkflowRunStorageClient({
      token: 'mux-token',
      serverHttpBaseUrl: 'https://mux-home.test',
    });
    const hits = new Map<string, number>();
    const disposers: Array<() => Promise<void> | void> = [];
    for (let i = 0; i < 20; i += 1) {
      const runId = `run-${i}`;
      hits.set(runId, 0);
      const obs = client.observeChanges(
        runId,
        () => hits.set(runId, (hits.get(runId) ?? 0) + 1),
        () => {},
        { suppressProgressOnly: true },
      );
      disposers.push(() => obs.dispose());
    }

    // Previously opened 20 separate Socket.IO connections when suppressProgressOnly: true!
    // Multiplexed per (serverUrl, token) opens exactly 1 shared connection.
    expect(createdSockets).toHaveLength(1);

    // Emit a change targeting only run-7 and verify only run-7 wakes up
    createdSockets[0]!.trigger('update', {
      id: 'upd-1',
      seq: 1,
      createdAt: 1,
      body: {
        t: 'account-change',
        changeKinds: ['account'],
        entityIds: ['workflow-run:run-7'],
        rows: {
          v: 1,
          after: 0,
          page: {
            full: false,
            nextCursor: 1,
            changes: [{
              cursor: 1,
              kind: 'account',
              entityId: 'workflow-run:run-7',
              changedAt: 1,
              hint: { workflowRun: { summary: null, attentionChanged: true, previousCursor: null } },
            }],
          },
        },
      },
    });
    expect(hits.get('run-7')).toBe(1);
    expect(hits.get('run-0')).toBe(0);
    expect(hits.get('run-19')).toBe(0);

    for (const dispose of disposers) await dispose();
  });
});
