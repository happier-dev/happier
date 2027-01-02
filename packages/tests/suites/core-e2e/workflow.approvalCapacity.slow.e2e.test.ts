import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { QualifiedConnectedAccountCredentialMutationV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountCredentialMutationV4';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { WorkflowInvocationListResultV1Schema, WorkflowDefinitionCreateResultV1Schema, WorkflowDefinitionUpdateResultV1Schema, WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';

import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { waitForApi } from '../../src/testkit/timing';

it.each([
  { name: 'keeps the places when an earlier Workflow approval can still start the Run', changeSource: false },
  { name: 'returns the places when approval fails before creating a Workflow Run', changeSource: true },
])('$name', async ({ changeSource }) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/claude.json')));
  onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-claude', packageVersion: manifest.version, manifest, artifactGraphs: [],
  })]));

  const testDir = createRunDirs({ runLabel: 'workflow-approval-capacity' }).testDir(randomUUID());
  const releaseFile = join(testDir, 'release');
  const claude = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'claude'), scenario: 'daemon-runtime-continuity', captureEnvironmentKeys: [],
    runtimeContinuityReleaseFile: releaseFile, logFullStdin: true,
  });
  const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: features, daemonEnv: features,
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('workflow-approval-capacity-owner');
  expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
  const machine = await fixture.enrollDaemon(owner, { env: { ...features, HAPPIER_CLAUDE_PATH: claude.executablePath } });
  const baseUrl = fixture.server.baseUrl;
  const token = owner.auth.token;
  const material = resolveCliAccountScopedCryptoMaterial(owner.credentials);
  if (!material?.contentRoot) throw new Error('Expected Account content material');
  await upsertEncryptedAccountSettingsV2({ baseUrl, token, material, settings: { coordinationWorkAtOnce: { limit: 2 } } });

  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
  const service = { pluginId: agentTarget.identity.pluginId, localId: 'anthropic' };
  const ref = { service, accountId: randomUUID() };
  const metadata = { displayName: 'Test provider', providerIdentity: { accountId: ref.accountId } };
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const { mode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson(
    baseUrl + ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, { headers })).data);
  expect(mode).toBe('e2ee');
  const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'api-key',
    payload: { v: 1, values: { token: 'sk-ant-synthetic-' + randomUUID() } }, metadata, now: Date.now() });
  const content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material,
    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: accountScopedWriteV2At ?? null }), payload, randomBytes });
  const credential = await fetchJson(baseUrl + '/v4/connect/qualified/credential', { method: 'POST', headers,
    body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId: 'api-key',
      content, metadata, expectedCredentialRevision: null })) });
  expect(credential.status).toBe(200);
  const connectedServices = { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
    source: 'connected', selection: 'profile', profileId: ref.accountId,
  } } } as const;
  const marker = 'DAEMON_RUNTIME_CONTINUITY_HOLD_CAPACITY';
  const labels = ['first', 'second', 'third', 'fourth'];
  const runId = randomUUID();
  await owner.withPersonActionClient(async execute => {
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
        kind: 'parallel', id: 'check', failurePolicy: 'collect_outcomes',
        branches: labels.map(label => ({ id: label, blocks: [{ kind: 'step', id: 'answer-' + label,
          document: { text: marker + '-' + label, references: [], attachments: [] }, input: [],
          execution: { conversation: { kind: 'fresh' }, connectedServices }, result: { kind: 'text' },
        }] })),
      }],
    };
    const created = await execute('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Parallel Session steps' }, definition,
    });
    if (!created.ok) throw new Error('Workflow definition refused: ' + created.errorCode);
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(created.result);
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', { executionTarget: machine.target,
        directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'default',
        approvalProfileId: null, connectedServices, terminal: { mode: 'plain' } }));
    if (!started.ok) throw new Error('Lead Session refused: ' + started.errorCode);
    const lead = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (lead.type !== 'success') throw new Error('Lead Session did not start: ' + lead.type);
    const agent = await bindSessionMcpAgent({ sessionId: lead.sessionId, executeAsPerson: execute, logPath: claude.logPath });
    expect(await execute('actions.policy.set', { actionId: 'workflow.run.start', audience: 'agent', mode: 'ask_first' }))
      .toMatchObject({ ok: true });
    const start = (id: string, revision = saved.revision) => agent.execute('workflow.run.start', { runId: id,
      source: { kind: 'saved', definitionId: saved.definitionId, revision } });
    let startedWorkflowId: string | undefined;
    try {
      const ask = await start(runId);
      if (!ask.ok) throw new Error('Agent Workflow start refused: ' + ask.errorCode);
      const olderAsk = ActionApprovalRequestCreatedResultSchema.parse(ask.result);
      const readShare = async () => readSessionWorkCapacityV1((await owner.readSessionCrypto(lead.sessionId)).metadata)?.workflowShares;
      expect(await readShare()).toEqual({ [runId]: 2 });
      expect(await start(randomUUID())).toMatchObject({ ok: false, errorCode: 'work_capacity_exhausted' });
      if (changeSource) {
        const updated = await execute('workflow.definition.update', { definitionId: saved.definitionId,
          expectedRevision: saved.revision, definition, metadata: { title: 'Revised parallel Session steps' } });
        if (!updated.ok) throw new Error('Workflow definition update refused: ' + updated.errorCode);
        const { revision } = WorkflowDefinitionUpdateResultV1Schema.parse(updated.result);
        expect(revision).not.toEqual(saved.revision);
        await execute('approval.request.decide', { artifactId: olderAsk.artifactId, decision: 'approve' });
        expect(await execute('approval.request.get', { artifactId: olderAsk.artifactId }))
          .toMatchObject({ ok: true, result: { request: { status: 'failed',
            execution: { ok: false, errorCode: 'currentness_conflict' } } } });
        expect(await execute('workflow.run.get', { runId })).toMatchObject({ ok: false, errorCode: 'run_not_found' });
        const replacement = randomUUID();
        expect(await start(replacement, revision)).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
        expect(await readShare()).toEqual({ [replacement]: 2 });
        return;
      }
      const retry = await start(runId);
      if (!retry.ok) throw new Error('Workflow start retry refused: ' + retry.errorCode);
      const newestAsk = ActionApprovalRequestCreatedResultSchema.parse(retry.result);
      expect(newestAsk.artifactId).not.toBe(olderAsk.artifactId);
      expect(await execute('approval.request.decide', { artifactId: newestAsk.artifactId, decision: 'reject' }))
        .toMatchObject({ ok: true, result: { status: 'rejected' } });
      expect(await start(randomUUID())).toMatchObject({ ok: false, errorCode: 'work_capacity_exhausted' });
      startedWorkflowId = runId;
      expect(await execute('approval.request.decide', { artifactId: olderAsk.artifactId, decision: 'approve' }))
        .toMatchObject({ ok: true, result: { execution: { ok: true } } });
      expect(await readShare()).toEqual({ [runId]: 2 });
      expect(await start(randomUUID())).toMatchObject({ ok: false, errorCode: 'work_capacity_exhausted' });
      await writeFile(releaseFile, 'released');
      await waitForApi(async () => {
        const response = await execute('workflow.run.get', { runId: runId });
        if (!response.ok) throw new Error('Approved Workflow read refused: ' + response.errorCode);
        const { run } = WorkflowRunGetResultV1Schema.parse(response.result);
        expect(['failed', 'canceled', 'stopped']).not.toContain(run.state);
        return run.state === 'succeeded';
      }, { context: 'the approved Workflow finishes', timeoutMs: 900_000, failFast: true });
      const afterEnd = randomUUID();
      const next = await start(afterEnd);
      if (!next.ok) throw new Error('Replacement Workflow start refused: ' + next.errorCode);
      expect(await readShare()).toEqual({ [afterEnd]: 2 });
      const firstPending = await start(afterEnd);
      const lastPending = await start(afterEnd);
      if (!firstPending.ok || !lastPending.ok) throw new Error('Pending Workflow starts refused');
      const first = ActionApprovalRequestCreatedResultSchema.parse(firstPending.result);
      const last = ActionApprovalRequestCreatedResultSchema.parse(lastPending.result);
      const original = ActionApprovalRequestCreatedResultSchema.parse(next.result);
      for (const artifactId of [last.artifactId, first.artifactId, original.artifactId]) {
        expect(await execute('approval.request.decide', { artifactId, decision: 'reject' }))
          .toMatchObject({ ok: true, result: { status: 'rejected' } });
      }
      const afterRejections = randomUUID();
      expect(await start(afterRejections)).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
      expect(await readShare()).toEqual({ [afterRejections]: 2 });
    } finally {
      await writeFile(releaseFile, 'released');
      if (startedWorkflowId) await execute('workflow.run.cancel', { runId: startedWorkflowId }).catch(() => undefined);
    }
  });
});

it('runs four approved Session steps with two places and continues as places open', async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const manifest = PluginManifestV2LoadSchema.parse(readIndexedBundledDeclarationManifest(
    join(repoRootDir(), 'apps/cli/assets/bundled-plugin-manifests/claude.json')));
  onTestFinished(installBundledPluginUiDeclarationsForTests([await projectBundledPluginUiDeclaration({
    packageName: '@happier-dev/plugins-claude', packageVersion: manifest.version, manifest, artifactGraphs: [],
  })]));

  const testDir = createRunDirs({ runLabel: 'workflow-approval-capacity' }).testDir(randomUUID());
  const releaseFile = join(testDir, 'release');
  const claude = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'claude'), scenario: 'daemon-runtime-continuity', captureEnvironmentKeys: [],
    runtimeContinuityReleaseFile: releaseFile, logFullStdin: true,
  });
  const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
  const fixture = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: features, daemonEnv: features,
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('workflow-approval-capacity-owner');
  expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
  const machine = await fixture.enrollDaemon(owner, { env: { ...features, HAPPIER_CLAUDE_PATH: claude.executablePath } });
  const baseUrl = fixture.server.baseUrl;
  const token = owner.auth.token;
  const material = resolveCliAccountScopedCryptoMaterial(owner.credentials);
  if (!material?.contentRoot) throw new Error('Expected Account content material');
  await upsertEncryptedAccountSettingsV2({ baseUrl, token, material, settings: { coordinationWorkAtOnce: { limit: 2 } } });

  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
  const service = { pluginId: agentTarget.identity.pluginId, localId: 'anthropic' };
  const ref = { service, accountId: randomUUID() };
  const metadata = { displayName: 'Test provider', providerIdentity: { accountId: ref.accountId } };
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const { mode, accountScopedWriteV2At } = AccountEncryptionCurrentnessResponseSchema.parse((await fetchJson(
    baseUrl + ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, { headers })).data);
  expect(mode).toBe('e2ee');
  const payload = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId: 'api-key',
    payload: { v: 1, values: { token: 'sk-ant-synthetic-' + randomUUID() } }, metadata, now: Date.now() });
  const content = sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee', material,
    writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: accountScopedWriteV2At ?? null }), payload, randomBytes });
  const credential = await fetchJson(baseUrl + '/v4/connect/qualified/credential', { method: 'POST', headers,
    body: JSON.stringify(QualifiedConnectedAccountCredentialMutationV4Schema.parse({ ref, authenticationModeId: 'api-key',
      content, metadata, expectedCredentialRevision: null })) });
  expect(credential.status).toBe(200);
  const connectedServices = { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
    source: 'connected', selection: 'profile', profileId: ref.accountId,
  } } };
  const marker = 'DAEMON_RUNTIME_CONTINUITY_HOLD_CAPACITY_STEP';
  const labels = ['first', 'second', 'third', 'fourth'];
  const runId = randomUUID();
  await owner.withPersonActionClient(async execute => {
    const created = await execute('workflow.definition.create', {
      definitionId: randomUUID(), metadata: { title: 'Parallel Session steps' },
      definition: { version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
        kind: 'parallel', id: 'check', failurePolicy: 'collect_outcomes',
        branches: labels.map(label => ({ id: label, blocks: [{ kind: 'step', id: 'answer-' + label,
          document: { text: marker + '-' + label, references: [], attachments: [] }, input: [],
          execution: { conversation: { kind: 'fresh' }, connectedServices }, result: { kind: 'text' },
        }] })),
      }] },
    });
    if (!created.ok) throw new Error('Workflow definition refused: ' + created.errorCode);
    const saved = WorkflowDefinitionCreateResultV1Schema.parse(created.result);
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', { executionTarget: machine.target,
        directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'default',
        approvalProfileId: null, connectedServices, terminal: { mode: 'plain' } }));
    if (!started.ok) throw new Error('Lead Session refused: ' + started.errorCode);
    const lead = SessionSpawnNewActionResultV1Schema.parse(started.result);
    if (lead.type !== 'success') throw new Error('Lead Session did not start: ' + lead.type);
    const agent = await bindSessionMcpAgent({ sessionId: lead.sessionId, executeAsPerson: execute, logPath: claude.logPath });
    expect(await execute('actions.policy.set', { actionId: 'workflow.run.start', audience: 'agent', mode: 'ask_first' }))
      .toMatchObject({ ok: true });
    const starts = async () => (await readFakeClaudeLogEvents(claude.logPath))
      .filter(event => event.type === 'runtime_continuity_provider_effect_entered')
      .map(event => labels.find(label => String(event.userTextPreview).includes(marker + '-' + label)))
      .filter((label): label is string => label !== undefined);
    try {
      const ask = await agent.execute('workflow.run.start', { runId,
        source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } });
      if (!ask.ok) throw new Error('Agent Workflow start refused: ' + ask.errorCode);
      const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(ask.result);
      const readShare = async () => readSessionWorkCapacityV1((await owner.readSessionCrypto(lead.sessionId)).metadata)?.workflowShares;
      expect(await readShare()).toEqual({ [runId]: 2 });
      expect(await execute('approval.request.decide', { artifactId, decision: 'approve' }))
        .toMatchObject({ ok: true, result: { execution: { ok: true } } });
      expect(await readShare()).toEqual({ [runId]: 2 });
      const atTurnCount = (count: number) => waitForApi(async () => {
        const entered = await starts();
        expect(entered.length).toBeLessThanOrEqual(count);
        return entered.length === count;
      }, { context: count + ' Workflow turns started', timeoutMs: 120_000, failFast: true });
      const readSteps = async () => {
        const response = await execute('workflow.run.invocations.list', { runId, includeContent: true });
        if (!response.ok) throw new Error('Workflow invocation read refused: ' + response.errorCode);
        return WorkflowInvocationListResultV1Schema.parse(response.result).invocationDetails
          ?.filter(row => row.progress.blockKind === 'step') ?? [];
      };

      await atTurnCount(2);
      const initial = await starts();
      await waitForApi(async () => (await readSteps()).length === 4,
        { context: 'four stored Workflow steps', timeoutMs: 120_000 });
      const firstRows = await readSteps();
      await writeFile(releaseFile + '.' + initial[0], 'released');
      await atTurnCount(3);
      await writeFile(releaseFile + '.' + initial[1], 'released');
      await atTurnCount(4);
      expect(new Set(await starts())).toEqual(new Set(labels));
      expect(firstRows.filter(row => row.index.lifecycle === 'waiting_for_capacity').map(row => row.progress.execution))
        .toEqual([undefined, undefined]);
      await Promise.all(labels.map(label => writeFile(releaseFile + '.' + label, 'released')));
      await waitForApi(async () => {
        const response = await execute('workflow.run.get', { runId });
        if (!response.ok) throw new Error('Workflow read refused: ' + response.errorCode);
        const { run } = WorkflowRunGetResultV1Schema.parse(response.result);
        expect(['failed', 'canceled', 'stopped']).not.toContain(run.state);
        return run.state === 'succeeded';
      }, { context: 'all four steps complete after release', timeoutMs: 120_000, failFast: true });
    } finally {
      await Promise.all(labels.map(label => writeFile(releaseFile + '.' + label, 'released')));
      await execute('workflow.run.cancel', { runId }).catch(() => undefined);
    }
  });
});
