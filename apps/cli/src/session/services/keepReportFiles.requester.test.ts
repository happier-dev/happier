import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SESSION_UPDATE_POST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { openPlainArtifactRevisionDetailsV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import tweetnacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { finishExecutionRun } from '@/agent/runtime/bridges/executionRun/finishExecutionRun';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { createExecutionRunReportArtifacts } from '@/api/session/client/executionRuns/createExecutionRunReportArtifacts';
import { keepReportFiles } from './keepReportFiles';
import { createWorkflowStepReportPublication, createWorkflowStepReportSettlement } from '@/daemon/workflows/workflowStepReports';
import { createTestWorkflowCoordinator, createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { createAccountEncryptionCurrentnessRequestFixture, createAccountSealCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default.create(), actual.default, http) };
});

it.each([
  { mode: 'plain', custody: 'owner' },
  { mode: 'e2ee', custody: 'owner' },
  { mode: 'plain', custody: 'owner', repair: 'unnamed owner, isolation off', unnamed: true },
  { mode: 'plain', custody: 'owner', repair: 'unnamed owner, isolation on', unnamed: true, separateUser: true },
  { mode: 'plain', custody: 'owner', repair: 'unnamed other person', unnamed: true, fromAnotherPerson: true, notKept: 'permission_denied' },
  { mode: 'plain', custody: 'owner', repair: 'owner-approved colleague', approvedColleague: true, separateUser: true },
  { mode: 'plain', custody: 'attribution', notKept: 'permission_denied' },
  { mode: 'e2ee', custody: 'attribution', notKept: 'permission_denied' },
  { mode: 'plain', custody: 'signed', notKept: 'requester_account_context_unavailable' },
  { mode: 'plain', custody: 'retained' },
  { mode: 'plain', custody: 'background Run in the owner’s Session' },
  { mode: 'plain', custody: 'background Run in the owner’s Session', samePerson: true },
  { mode: 'e2ee', custody: 'retained' },
  { mode: 'plain', custody: 'workflow' },
  { mode: 'plain', custody: 'retained', itemReturn: true },
  { mode: 'e2ee', custody: 'retained', itemReturn: true },
  { mode: 'plain', custody: 'background Run in the owner’s Session', itemReturn: true },
  { mode: 'plain', custody: 'workflow', itemReturn: true },
  { mode: 'plain', custody: 'retained', separateUser: true, notKept: 'filesystem_identity_custody_unavailable' },
  { mode: 'plain', custody: 'background Run in the owner’s Session', separateUser: true, notKept: 'filesystem_identity_custody_unavailable' },
  { mode: 'plain', custody: 'workflow', separateUser: true, notKept: 'filesystem_identity_custody_unavailable' },
  { mode: 'e2ee', custody: 'workflow', notKept: 'requester_account_context_unavailable' },
  { mode: 'plain', custody: 'workflow', remote: true, notKept: 'artifact_return_source_remote' },
  { mode: 'plain', custody: 'workflow', wrongPerson: true, notKept: 'workflow_report_requester_account_mismatch' },
  { mode: 'plain', custody: 'workflow', noRequester: true, notKept: 'workflow_report_requester_account_mismatch' },
  { mode: 'plain', custody: 'workflow', repair: 'F1', outside: true, notKept: 'ENOENT' },
  { mode: 'plain', custody: 'workflow', repair: 'F1', missing: true, notKept: 'requester_account_context_unavailable' },
  { mode: 'plain', custody: 'workflow', repair: 'R2', notKept: 'requester_account_context_unavailable' },
] as const)('commits a $mode report with $custody requester authority $repair (outside item: $itemReturn)', async ({ mode, custody, ...expected }) => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'report-requester-')));
  try {
    const machineId = 'installed-machine';
    const installationId = 'report-installation';
    const sessionId = 'c111111111111111111111111';
    const custodian = 'installed-owner';
    const requester = custody === 'owner' || 'samePerson' in expected ? custodian : 'other-person';
    const serverId = 'home';
    const serverIdentityId = 'srv_report_home';
    const serverHttpBaseUrl = 'https://report-home.test';
    const credentialsFor = (id: string, key: number) => ({
      token: `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`,
      encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(key) },
    });
    const ownerCredentials = credentialsFor(custodian, 17);
    const requesterCredentials = requester === custodian ? ownerCredentials : custody === 'workflow'
      ? { token: credentialsFor(requester, 29).token, encryption: null }
      : credentialsFor(requester, 29);
    const metadata = { machineId: 'remote' in expected ? 'laptop' : machineId, path: workspace };
    const worker = createSessionRecordFixture({ id: sessionId,
      encryptionMode: custody === 'workflow' ? mode : 'plain', metadata: JSON.stringify(metadata) });
    await updateMachineRegistration(() => ({ machineId, accountId: custodian }));
    await writeFile(join(workspace, 'result.md'), '# Returned report\n');

    const root: ExternalActionExecutionAuthorizationV1 = { v: 1, token: 'signed-report-root', binding: {
      accountId: requester, authentication: { kind: 'account', tokenEpoch: 1 }, custodianAccountId: custodian,
      serverIdentityId, machineId, installationId, actionId: SESSION_UPDATE_POST_ACTION_ID_V1,
      requestId: 'report-request', requestEnvelopeDigest: 'd'.repeat(43), accountEncryptionMode: mode,
      target: { kind: 'session', sessionId },
    } };
    const credentialsAt = (headers?: Record<string, string>) => {
      if (headers?.Authorization === `Bearer ${ownerCredentials.token}`) return ownerCredentials;
      expect(headers?.Authorization).toBe(`Bearer ${requesterCredentials.token}`);
      return requesterCredentials;
    };
    http.get.mockImplementation(async (url: string, config) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/v1/features') return { status: 200, data: { features: {}, capabilities: {} } };
      if (pathname === `/v2/sessions/${sessionId}`) {
        if (custody === 'workflow') {
          expect(credentialsAt(config?.headers)).toBe(requesterCredentials);
          return { status: 200, data: { session: worker } };
        }
        if (custody === 'owner' || custody === 'attribution') expect(credentialsAt(config?.headers)).toBe(ownerCredentials);
        else expect(config?.headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
        return { status: 200, data: { session: worker } };
      }
      const credentials = credentialsAt(config?.headers);
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (pathname === '/v1/account/encryption/currentness') {
        return searchParams.get('recipient') === 'seal' || config?.params?.recipient === 'seal'
          ? { status: 200, data: await createAccountSealCurrentnessFixture(credentials, serverIdentityId) }
          : createAccountEncryptionCurrentnessRequestFixture(credentials)();
      }
      if (pathname.startsWith('/v1/artifacts/')) return { status: 404 };
      throw new Error(`Unexpected GET ${pathname}`);
    });
    const created = new Map<string, { token: string; dataEncryptionKey: string }>();
    let createdProvenance: string | undefined;
    http.post.mockClear().mockImplementation(async (url: string, body: { id: string; dataEncryptionKey: string; provenance?: string }, config) => {
      expect(new URL(url).pathname).toBe('/v1/artifacts');
      createdProvenance = body.provenance;
      created.set(body.id, { token: credentialsAt(config?.headers).token, dataEncryptionKey: body.dataEncryptionKey });
      return { status: 200, data: { success: true, id: body.id, headerVersion: 1, bodyVersion: 1 } };
    });

    const admitRequesterArtifactCheckout = vi.fn(async () => 'separateUser' in expected ? ({
      errorCode: 'filesystem_identity_custody_unavailable' as const,
      error: 'Requester-bound filesystem IO is unavailable on this Machine',
      details: { reason: 'requester_identity_unavailable' as const },
    }) : null);
    const item = { kind: 'source_item', title: 'Release checklist',
      address: { kind: 'url', url: 'https://work.example/checklist' } } as const;
    const itemReturn = 'itemReturn' in expected;

    if (custody === 'workflow') {
      const admittedDirectory = 'outside' in expected ? join(workspace, 'admitted') : workspace;
      if ('outside' in expected) await mkdir(admittedDirectory);
      const accountId = 'repair' in expected && expected.repair === 'R2' ? custodian : requester;
      const checks = [{ name: 'Opened the report', outcome: 'passed' }] as const;
      const file = { kind: 'workspace_file', sessionId, path: 'result.md', checks } as const;
      const store = createInMemoryWorkflowCoordinatorStore();
      const publicationParams = {
        credentials: requesterCredentials, machineId, serverId, serverIdentityId, serverHttpBaseUrl, accountId, admitRequesterArtifactCheckout,
      };
      const settleReport = createWorkflowStepReportSettlement(createWorkflowStepReportPublication(publicationParams));
      const coordinator = createTestWorkflowCoordinator({
        store,
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory: admittedDirectory, checkoutRootPath: admittedDirectory } }),
        settleStepResult: ({ step, result, invocation, execution, sessionId }) => settleReport({
          step, result, runId: invocation.runId, recordId: invocation.recordId, sessionId,
          origin: execution.origin, signal: execution.signal, directory: 'missing' in expected ? undefined : execution.workspace.directory,
        }),
        executeStep: async params => {
          await params.beforeInputAdmission();
          await params.onInputAccepted({ kind: 'session', sessionId, localInputId: 'input' });
          return { kind: 'completed', result: JSON.stringify({ summary: 'Returned a report', deliverables: [itemReturn ? { ...item, checks } : file] }) };
        },
      });
      const outcome = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => coordinator.run({
        runId: 'run', inputs: {}, executionTarget: { kind: 'session' },
        authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        origin: { kind: 'direct', ...('repair' in expected && expected.repair === 'R2' ? {} : { actionRequestAttributionV1: {
          requestRef: 'requester-input', requester: 'noRequester' in expected ? null : { serverId, accountId: 'wrongPerson' in expected ? custodian : requester },
          persona: { serverId, sessionId: 'requesting-session' }, origin: null,
        } }) },
        definition: { version: 1, inputs: [], defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [{ kind: 'step', id: 'report', name: 'Report',
          document: { text: 'Write a report', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] },
      }));
      expect(outcome).toMatchObject({ state: 'succeeded' });
      if ('separateUser' in expected) expect(admitRequesterArtifactCheckout).toHaveBeenCalledOnce();
      const result = store.list().find(row => row.blockId === 'report')?.result;
      if ('notKept' in expected) {
        expect(http.post).not.toHaveBeenCalled();
        const reason = expected.notKept === 'artifact_return_source_remote' ? 'It is still on the other computer.'
          : expected.notKept === 'ENOENT' ? 'The file wasn’t there.'
          : expected.notKept === 'workflow_report_requester_account_mismatch' ? 'Somebody else asked for this.'
          : expected.notKept === 'filesystem_identity_custody_unavailable' ? 'This computer could not read the file as the requester.'
          : 'It is still on that computer.';
        expect(result).toBe(`Returned a report\nresult.md: Not kept. ${reason}`);
      } else {
        expect([...created.values()]).toEqual([{ token: requesterCredentials.token, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }]);
        const [artifactId] = created.keys();
        expect(result).toBe(itemReturn ? `Returned a report\n${item.title} (${item.address.url})`
          : `Returned a report\nresult.md, version 1 (Artifact ${artifactId})`);
        expect(openPlainArtifactRevisionDetailsV1({ artifactId: String(artifactId), bodyVersion: 1, provenance: String(createdProvenance) }))
          .toMatchObject({ checks: { items: checks } });
      }
      return;
    }

    const retained = custody === 'retained' || custody === 'background Run in the owner’s Session';
    const authorization = retained ? await projectRequesterAccountActionAuthorization({
      authorization: root, serverIdentityId, bootstrap: {
        credentials: requesterCredentials, serverHttpBaseUrl,
        attribution: { serverId, accountId: requester, machineId, installationId },
        isCurrent: async () => true,
      },
    }) : custody === 'signed' ? root : null;
    if (custody === 'signed' || retained) expect(authorization).not.toBeNull();

    const committed: WorkerDeliverableReferenceV1[] = [];
    const sessionActionParams = {
      credentials: ownerCredentials, token: ownerCredentials.token, sessionId, mode: 'plain' as const, ctx: null,
      admittedAccountEncryptionMode: mode, serverId, serverIdentityId, serverHttpBaseUrl, admitRequesterArtifactCheckout,
      externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair().secretKey,
      externalActionMachineInstallationId: installationId,
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
      getCurrentSessionMetadata: () => metadata,
      postSessionUpdate: async (report: Parameters<NonNullable<Parameters<typeof createCliActionDeps>[0]['postSessionUpdate']>>[0]) => {
        expect(report.summary).toBe('Returned a report');
        committed.push(...report.deliverables ?? []);
        return { persisted: true, localId: 'report-1' };
      },
    };
    const context = {
      surface: 'agent', authority: 'account_automation', serverId, defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
      actionRequestAttributionV1: { requestRef: 'requester-input',
        requester: 'unnamed' in expected ? null : { serverId, accountId: 'approvedColleague' in expected ? 'other-person' : requester },
        ...('fromAnotherPerson' in expected ? { fromAnotherPerson: true as const } : {}),
        persona: { serverId, sessionId }, origin: null },
      ...('approvedColleague' in expected ? { presentUserApproval: {
        actionId: SESSION_UPDATE_POST_ACTION_ID_V1, requestId: 'report-request', inputDigest: 'd'.repeat(43), decidingAccountId: custodian,
      } } : {}),
      ...(authorization ? { externalActionExecutionAuthorization: authorization, externalActionTarget: root.binding.target } : {}),
    } satisfies ActionExecutorContext;

    const file = { kind: 'workspace_file', sessionId, path: 'result.md' } as const;
    if (custody === 'background Run in the owner’s Session') {
      if (!authorization) throw new Error('Expected the Run requester to have retained authority');
      const runId = 'returned-run';
      const report = { summary: 'Returned a report', deliverables: [itemReturn ? item : file] };
      const run: ExecutionRunState = {
        runId, callId: 'call', sidechainId: 'sidechain', sessionId, depth: 0, intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Return a report', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
        launch: { cwd: workspace, launchOrigin: { kind: 'session', sessionId },
          actionRequestAttributionV1: context.actionRequestAttributionV1 },
        executionAuthorization: authorization,
      };
      const reportArtifacts = createExecutionRunReportArtifacts({ sessionActionParams, runtimeAccountId: custodian });
      if (itemReturn) {
        const runs = new Map([[runId, run]]);
        expect(await finishExecutionRun({
          runId, next: { status: 'succeeded', finishedAtMs: 2 }, toolResult: { output: report },
          runs, controllers: new Map(), budgetRegistry: null, parentProvider: 'codex',
          sendAcp: async () => {}, enqueueMarkerWrite: async (_runId, write) => write(),
          terminalMarkerWritePromises: new Map(), reportArtifacts,
        })).toBe(true);
        expect(runs.get(runId)?.latestToolResult).toEqual(report);
        expect([...created.values()]).toEqual([{ token: requesterCredentials.token, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }]);
        expect(admitRequesterArtifactCheckout).not.toHaveBeenCalled();
        return;
      }
      const kept = await keepReportFiles({ report, by: { kind: 'execution_run', id: runId }, ...reportArtifacts(run) });
      expect(admitRequesterArtifactCheckout).toHaveBeenCalledTimes('samePerson' in expected ? 0 : 1);
      if ('notKept' in expected) {
        expect(kept.report).toEqual({ summary: report.summary, deliverables: [{ ...file, notKept: { code: expected.notKept } }] });
        expect(http.post).not.toHaveBeenCalled();
        return;
      }
      expect(kept.report).toMatchObject({ summary: report.summary,
        deliverables: [{ kind: 'artifact', bodyVersion: 1, sourcePath: file.path }] });
      expect([...created.values()]).toEqual([{ token: requesterCredentials.token, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }]);
      return;
    }
    const executor = createActionExecutor(createCliActionDeps(sessionActionParams));
    const result = await executor.execute(SESSION_UPDATE_POST_ACTION_ID_V1, {
      summary: 'Returned a report', deliverables: [itemReturn ? item : file],
    }, context);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { persisted: true, localId: 'report-1' } });
    if (itemReturn) {
      expect(committed).toEqual([item]);
      expect([...created.values()]).toEqual([expect.objectContaining({ token: requesterCredentials.token })]);
      const [artifact] = created.values();
      expect(artifact?.dataEncryptionKey === ARTIFACT_PLAIN_DATA_KEY_MARKER).toBe(mode === 'plain');
      expect(admitRequesterArtifactCheckout).not.toHaveBeenCalled();
      return;
    }
    if (custody === 'owner') expect(admitRequesterArtifactCheckout).not.toHaveBeenCalled();
    if (custody !== 'owner' && 'separateUser' in expected) expect(admitRequesterArtifactCheckout).toHaveBeenCalledOnce();
    if ('notKept' in expected) {
      expect(committed).toEqual([{ ...file, notKept: { code: expected.notKept } }]);
      expect(http.post).not.toHaveBeenCalled();
    } else {
      expect(committed).toEqual([expect.objectContaining({ kind: 'artifact', bodyVersion: 1, sourcePath: file.path })]);
      const [deliverable] = committed;
      if (deliverable?.kind !== 'artifact') throw new Error('Expected an Artifact deliverable');
      expect([...created.keys()]).toEqual([deliverable.artifactId]);
      const artifact = created.get(deliverable.artifactId);
      expect(artifact?.token).toBe(requesterCredentials.token);
      expect(artifact?.dataEncryptionKey === ARTIFACT_PLAIN_DATA_KEY_MARKER).toBe(mode === 'plain');
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
