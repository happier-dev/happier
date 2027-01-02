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
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connectedServiceBindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2LoadSchema } from '@happier-dev/protocol/plugins/manifest';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionWorkCapacityV1 } from '@happier-dev/protocol/sessions/work/workCapacityV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowInvocationListResultV1Schema, WorkflowDefinitionCreateResultV1Schema, WorkflowDefinitionUpdateResultV1Schema, WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';

import { projectBundledPluginUiDeclaration } from '../../../../apps/cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { upsertEncryptedAccountSettingsV2, upsertPlainAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { connectEncryptedClaudeAccount } from '../../src/testkit/encryptedClaudeAccount';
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
  const connectedServices: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: { [buildQualifiedPluginContributionKey(service)]: {
    source: 'connected', selection: 'profile', profileId: ref.accountId,
  } } };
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

it.each(['own', 'plain'] as const)('runs four approved Session steps with two places and continues as places open (%s)', async accountMode => {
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
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: {
      ...features, ...(accountMode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
    }, daemonEnv: features,
    ...(accountMode === 'plain' ? { daemonAuthentication: 'existing-terminal' } : {}),
  });
  onTestFinished(() => fixture.stop());
  const custodian = await fixture.createAccount('workflow-approval-capacity-owner', accountMode === 'plain' ? { encryptionMode: 'plain' } : {});
  expect((await fixture.claimHomeOwner(custodian)).result.status).toBe('claimed');
  const machine = await fixture.enrollDaemon(custodian, { env: { ...features, HAPPIER_CLAUDE_PATH: claude.executablePath } });
  const guest = accountMode !== 'own';
  const person = guest ? await fixture.createAccount('workflow-approval-capacity-guest',
    accountMode === 'plain' ? { encryptionMode: 'plain' } : {}) : custodian;
  const personId = readAccountIdFromToken(person.auth.token);
  const custodianId = readAccountIdFromToken(custodian.auth.token);
  if (!personId || !custodianId) throw new Error('Expected the fixture Accounts');
  if (guest) {
    expect(personId).not.toEqual(custodianId);
    const team = await custodian.executeAsPerson('teams.create', { v: 1, name: 'Shared computer',
      initialOwnerAccountId: custodianId, requestKey: randomUUID() });
    if (!team.ok) throw new Error('Team creation refused: ' + team.errorCode);
    const teamId = TeamCreationResultV1Schema.parse(team.result).id;
    expect(await custodian.executeAsPerson('teams.members.add', {
      v: 1, teamId, accountId: personId, role: 'member', historyAccess: 'all_existing',
    })).toMatchObject({ ok: true });
    expect(await custodian.executeAsPerson('machines.access.grant.set', {
      ...machine.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: personId },
    })).toMatchObject({ ok: true, result: { kind: 'saved' } });
  }
  const baseUrl = fixture.server.baseUrl;
  const token = person.auth.token;
  const settings = { coordinationWorkAtOnce: { limit: 2 } };
  if (accountMode === 'plain') {
    await upsertPlainAccountSettingsV2({ baseUrl, token, settings });
  } else {
    const material = resolveCliAccountScopedCryptoMaterial(person.credentials);
    if (!material?.contentRoot) throw new Error('Expected Account content material');
    await upsertEncryptedAccountSettingsV2({ baseUrl, token, material, settings });
  }
  const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
  const connectedServices = await connectEncryptedClaudeAccount(baseUrl, person, undefined, accountMode === 'plain' ? 'plain' : 'e2ee');
  const marker = 'DAEMON_RUNTIME_CONTINUITY_HOLD_CAPACITY_STEP';
  const labels = ['first', 'second', 'third', 'fourth'];
  const runId = randomUUID();
  await person.withPersonActionClient(async execute => {
    const definition = { version: 1, inputs: [], defaults: { agentTarget, permissionMode: 'read-only' }, blocks: [{
      kind: 'parallel', id: 'check', failurePolicy: 'collect_outcomes',
      branches: labels.map(label => ({ id: label, blocks: [{ kind: 'step', id: 'answer-' + label,
        document: { text: marker + '-' + label, references: [], attachments: [] }, input: [],
        execution: { conversation: { kind: 'fresh' }, connectedServices }, result: { kind: 'text' },
      }] })),
    }] };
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
    const starts = async () => (await readFakeClaudeLogEvents(claude.logPath))
      .filter(event => event.type === 'runtime_continuity_provider_effect_entered')
      .map(event => labels.find(label => String(event.userTextPreview).includes(marker + '-' + label)))
      .filter((label): label is string => label !== undefined);
    try {
      const start = (id: string, revision = saved.revision) => agent.execute('workflow.run.start', { runId: id,
        source: { kind: 'saved', definitionId: saved.definitionId, revision } });
      const ask = await start(runId);
      if (!ask.ok) throw new Error('Agent Workflow start refused: ' + ask.errorCode);
      const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(ask.result);
      const readShare = async () => readSessionWorkCapacityV1((await person.readSessionCrypto(lead.sessionId)).metadata)?.workflowShares;
      expect(await readShare()).toEqual({ [runId]: 2 });
      const approved = await execute('approval.request.decide', { artifactId, decision: 'approve' });
      expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true, result: { execution: { ok: true } } });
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
      const readStartedSteps = async () => (await readSteps()).filter(row => row.progress.execution?.kind === 'session');
      await waitForApi(async () => {
        const rows = await readSteps();
        if (rows.length !== 4) return false;
        const sessions = rows.filter(row => row.progress.execution?.kind === 'session');
        expect(sessions.length).toBeLessThanOrEqual(2);
        return sessions.length === 2;
      }, { context: 'two step Sessions with all four branches present', timeoutMs: 120_000, failFast: true });
      const firstRows = await readSteps();
      expect(firstRows.filter(row => row.index.lifecycle === 'waiting_for_capacity').map(row => row.progress.execution))
        .toEqual([undefined, undefined]);
      expect(firstRows.filter(row => row.progress.execution?.kind === 'session')).toHaveLength(2);
      if (guest) {
        expect(await agent.execute('execution.run.start', {
          sessionId: lead.sessionId, intent: 'delegate', backendTarget: agentTarget,
          instructions: 'Describe the change.', permissionMode: 'read_only',
          retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        })).toMatchObject({ ok: false, errorCode: 'work_capacity_exhausted',
          details: { executionRunStart: { runCreation: 'noRunCreated' } } });
      }
      expect(await start(randomUUID())).toMatchObject({
        ok: false, errorCode: 'work_capacity_exhausted',
      });
      await writeFile(releaseFile + '.' + initial[0], 'released');
      await atTurnCount(3);
      expect(await readStartedSteps()).toHaveLength(3);
      await writeFile(releaseFile + '.' + initial[1], 'released');
      await atTurnCount(4);
      expect(new Set(await starts())).toEqual(new Set(labels));
      await Promise.all(labels.map(label => writeFile(releaseFile + '.' + label, 'released')));
      await waitForApi(async () => {
        const response = await execute('workflow.run.get', { runId });
        if (!response.ok) throw new Error('Workflow read refused: ' + response.errorCode);
        const { run } = WorkflowRunGetResultV1Schema.parse(response.result);
        expect(['failed', 'canceled', 'stopped']).not.toContain(run.state);
        return run.state === 'succeeded';
      }, { context: 'all four steps complete after release', timeoutMs: 120_000, failFast: true });
      const nextRunId = randomUUID();
      const next = await start(nextRunId);
      if (!next.ok) throw new Error('Start after the first Run ended refused: ' + next.errorCode);
      expect(await readShare()).toEqual({ [nextRunId]: 2 });
      const nextAsk = ActionApprovalRequestCreatedResultSchema.parse(next.result);
      expect(await execute('approval.request.decide', { artifactId: nextAsk.artifactId, decision: 'reject' }))
        .toMatchObject({ ok: true, result: { status: 'rejected' } });
      const canceledRunId = randomUUID();
      const canceled = await start(canceledRunId);
      if (!canceled.ok) throw new Error('Start after rejection refused: ' + canceled.errorCode);
      expect(await readShare()).toEqual({ [canceledRunId]: 2 });
      const canceledAsk = ActionApprovalRequestCreatedResultSchema.parse(canceled.result);
      expect(await execute('approval.request.decide', { artifactId: canceledAsk.artifactId, decision: 'cancel' }))
        .toMatchObject({ ok: true, result: { status: 'canceled' } });

      const failedRunId = randomUUID();
      const failed = await start(failedRunId);
      if (!failed.ok) throw new Error('Start after cancellation refused: ' + failed.errorCode);
      expect(await readShare()).toEqual({ [failedRunId]: 2 });
      const failedAsk = ActionApprovalRequestCreatedResultSchema.parse(failed.result);
      const updated = await execute('workflow.definition.update', { definitionId: saved.definitionId,
        expectedRevision: saved.revision, definition, metadata: { title: 'Revised parallel Session steps' } });
      if (!updated.ok) throw new Error('Workflow definition update refused: ' + updated.errorCode);
      const { revision } = WorkflowDefinitionUpdateResultV1Schema.parse(updated.result);
      expect(revision).not.toEqual(saved.revision);
      await execute('approval.request.decide', { artifactId: failedAsk.artifactId, decision: 'approve' });
      expect(await execute('approval.request.get', { artifactId: failedAsk.artifactId }))
        .toMatchObject({ ok: true, result: { request: { status: 'failed',
          execution: { ok: false, errorCode: 'currentness_conflict' } } } });
      expect(await execute('workflow.run.get', { runId: failedRunId })).toMatchObject({ ok: false, errorCode: 'run_not_found' });

      const finalRunId = randomUUID();
      const final = await start(finalRunId, revision);
      if (!final.ok) throw new Error('Start after failed approval refused: ' + final.errorCode);
      expect(await readShare()).toEqual({ [finalRunId]: 2 });
      const finalAsk = ActionApprovalRequestCreatedResultSchema.parse(final.result);
      expect(await execute('approval.request.decide', { artifactId: finalAsk.artifactId, decision: 'reject' }))
        .toMatchObject({ ok: true, result: { status: 'rejected' } });
    } finally {
      await Promise.all(labels.map(label => writeFile(releaseFile + '.' + label, 'released')));
      await execute('workflow.run.cancel', { runId }).catch(() => undefined);
    }
  });
});
