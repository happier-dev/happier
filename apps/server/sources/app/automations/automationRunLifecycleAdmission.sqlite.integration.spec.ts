import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serializeAutomationStoredWorkflowDefinitionRecipeV2, AutomationRunCauseSchema,
  deriveAutomationManualOccurrenceKeyV1, MACHINE_PLAIN_DATA_KEY_MARKER, decodeBase64,
  encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { sealWorkflowRunAcceptedEnvelopesV1 } from '@happier-dev/protocol/workflows';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { admitExecutionRunLifecycleAutomationRunsTx, admitWorkflowRunLifecycleAutomationRunsTx, catchUpAutomationRunLifecycleSourcesTx,
  readExecutionRunLifecycleCandidateAutomationIds,
  prepareWorkflowRunLifecyclePoolSelections,
  readRestoredMachineRunLifecycleCandidateAutomationIds,
  validateAutomationRunLifecycleSourceTx } from './automationRunLifecycleAdmission';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { decodeAutomationRunCause, encodeAutomationRunCause } from './automationRunCauseCodec';
import { automationRunCauseSelect } from './automationPersistenceSelect';
import { cancelWorkflowRun } from '@/app/workflows/workflowRunService';
import { applyMachineReplacement, clearMachineReplacement } from '@/app/machines/applyMachineReplacement';
import type { MachineDaemonPresenceSocketServer } from '@/app/machines/machineDaemonPresence';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';

describe('Run lifecycle source admission (retained SQLite owners)', () => {
  let harness: LightSqliteHarness;
  beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-run-notifications-' }); }, 120_000);
  afterAll(async () => { await harness.close(); });

  async function fixture() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1, triggerEvidence: null,
      workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
          input: { message: { kind: 'literal', value: 'Run finished' } } }] } } } });
    if (recipe.kind !== 'available') throw new Error('recipe unavailable');
    const automation = await db.automation.create({ data: { accountId: account.id, name: 'Notify me', enabled: true,
      templateCiphertext: recipe.serialized, templateVersion: 1 } });
    await db.automationAssignment.create({ data: { automationId: automation.id, machineId: machine.id, enabled: true } });
    return { accountId: account.id, machineId: machine.id, automationId: automation.id };
  }

  it('consumes exact retained execution terminal evidence once and rejects a different machine publisher', async () => {
    const f = await fixture();
    const source = { kind: 'execution_run' as const, machineId: f.machineId, runId: randomUUID() };
    const trigger = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: source.runId, sourceRunMachineId: f.machineId, remainingOccurrences: 1,
      runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source, condition: 'terminal' }) } });
    const occurrence = { v: 1 as const, kind: 'runLifecycle' as const, source, condition: 'terminal' as const,
      sourceRevision: 200, occurredAt: 200 };
    await expect(inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, ...f, machineId: 'another-machine', occurrence })))
      .rejects.toThrow('source_unavailable');
    await inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, ...f, occurrence }));
    await inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, ...f, occurrence }));
    const runs = await db.automationRun.findMany({ where: { automationId: f.automationId }, select: automationRunCauseSelect });
    expect(runs).toHaveLength(1);
    expect(decodeAutomationRunCause(runs[0]!)).toMatchObject({ triggerKind: 'runLifecycle', evidence: { source, sourceRevision: 200 } });
    expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: trigger.id } })).remainingOccurrences).toBe(0);
  });

  it('preflights only the authenticated Account’s execution Run watchers', async () => {
    const owner = await fixture();
    const other = await fixture();
    const runId = randomUUID();
    for (const candidate of [owner, other]) {
      await db.automationTrigger.create({ data: { automationId: candidate.automationId, kind: 'runLifecycle',
        enabled: true, sourceRunId: runId, sourceRunMachineId: owner.machineId, remainingOccurrences: 1,
        runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle',
          source: { kind: 'execution_run', machineId: owner.machineId, runId }, condition: 'terminal' }) } });
    }
    expect(await readExecutionRunLifecycleCandidateAutomationIds({ accountId: owner.accountId,
      machineId: owner.machineId, runId })).toEqual([owner.automationId]);
  });

  it.each(['live', 'catch-up'] as const)('leaves an opposite-form Run watcher unconsumed on %s admission', async (entryPoint) => {
    const f = await fixture();
    const runId = randomUUID();
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
      definition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
      ] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: f.machineId,
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: f.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    });
    const envelopeInput = { runId, accountId: f.accountId, acceptedSnapshot };
    const retained = sealWorkflowRunAcceptedEnvelopesV1({
      ...envelopeInput, mode: 'e2ee', runDataKey: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes,
    });
    await db.automationRun.create({ data: { id: runId, accountId: f.accountId, linkedAccountId: f.accountId,
      originKind: 'direct', causeKind: null, state: 'succeeded', scheduledAt: new Date(), dueAt: new Date(), finishedAt: new Date(),
      workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: retained.acceptedEnvelope, revision: 1 } });
    const definition = { kind: 'runLifecycle' as const, source: { kind: 'workflow_run' as const, runId },
      condition: 'terminal' as const };
    const trigger = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle',
      enabled: true, sourceRunId: runId, remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify(definition) } });
    const admit = () => inTx(tx => entryPoint === 'live'
      ? admitWorkflowRunLifecycleAutomationRunsTx(tx, runId)
      : catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    await admit();
    expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(0);
    expect(await db.automationTrigger.findUnique({ where: { id: trigger.id } })).toMatchObject({ remainingOccurrences: 1 });
    await expect(inTx(tx => validateAutomationRunLifecycleSourceTx(tx, f.accountId, definition)))
      .rejects.toThrow('source_unavailable');

    const current = sealWorkflowRunAcceptedEnvelopesV1({ ...envelopeInput, mode: 'plain' });
    await db.automationRun.update({ where: { id: runId }, data: { workflowAcceptedSnapshotEnvelope: current.acceptedEnvelope } });
    await expect(inTx(tx => validateAutomationRunLifecycleSourceTx(tx, f.accountId, definition))).resolves.toBeUndefined();
    await admit();
    expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(1);
    expect(await db.automationTrigger.findUnique({ where: { id: trigger.id } })).toMatchObject({ remainingOccurrences: 0 });
  });

  it('preflights workflow Run watchers only for Accounts allowed to read the source', async () => {
    const owner = await fixture();
    const foreign = await fixture();
    const source = await db.automationRun.create({ data: { accountId: owner.accountId, originKind: 'direct',
      causeKind: null, state: 'succeeded', scheduledAt: new Date(), dueAt: new Date(),
      workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: '{}', revision: 1 } });
    for (const watcher of [owner, foreign]) {
      await db.automationTrigger.create({ data: { automationId: watcher.automationId, kind: 'runLifecycle',
        enabled: true, sourceRunId: source.id, remainingOccurrences: 1,
        runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle',
          source: { kind: 'workflow_run', runId: source.id }, condition: 'terminal' }) } });
    }
    const selections = await prepareWorkflowRunLifecyclePoolSelections({ runId: source.id,
      io: {} as MachineDaemonPresenceSocketServer });
    expect([...selections.keys()]).toEqual([owner.accountId]);
  });

  it('preflights only waiting Run watchers assigned to the restored Account Machine', async () => {
    const owner = await fixture();
    const other = await fixture();
    await db.automationAssignment.create({ data: { automationId: other.automationId,
      machineId: owner.machineId, enabled: true } });
    for (const candidate of [owner, other]) {
      await db.automationTrigger.create({ data: { automationId: candidate.automationId, kind: 'runLifecycle',
        enabled: true, sourceRunId: randomUUID(), sourceRunMachineId: null, remainingOccurrences: 1,
        runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle',
          source: { kind: 'workflow_run', runId: randomUUID() }, condition: 'terminal' }) } });
    }
    expect(await readRestoredMachineRunLifecycleCandidateAutomationIds({ accountId: owner.accountId,
      machineId: owner.machineId })).toEqual([owner.automationId]);
  });

  it('admits a lifecycle occurrence through its selected pool preset controller', async () => {
    const f = await fixture();
    const homeId = await getOrCreateServerIdentityId();
    const installationId = randomUUID();
    await db.machine.update({ where: { id: f.machineId }, data: { installationId, active: true,
      installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'pool-controller', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
      dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
    const poolId = randomUUID();
    const presetId = randomUUID();
    await db.machinePool.create({ data: { id: poolId, accountId: f.accountId,
      name: storedPlainPrivateLabel('Lifecycle pool'), members: { create: { machineId: f.machineId, priorityTier: 0 } } } });
    await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: f.accountId,
      name: '', launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
        controllerPoolId: poolId, content: { t: 'plain', v: { v: 1, name: 'Lifecycle preset',
          launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1,
            name: 'Fixture', choices: {} } } } }) } });
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1,
      triggerEvidence: null, presetTarget: { homeId, presetId, controllerMachineId: f.machineId },
      workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice',
          actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Done' } } }] } } } });
    if (serialized.kind !== 'available') throw new Error('Invalid preset recipe');
    await db.automation.update({ where: { id: f.automationId }, data: { templateCiphertext: serialized.serialized } });
    const source = { kind: 'execution_run' as const, machineId: f.machineId, runId: randomUUID() };
    await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: source.runId, sourceRunMachineId: f.machineId, remainingOccurrences: 1,
      runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source, condition: 'terminal' }) } });
    const occurrence = { v: 1 as const, kind: 'runLifecycle' as const, source, condition: 'terminal' as const,
      sourceRevision: 1, occurredAt: Date.now() };
    const withoutSelection = await inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, ...f, occurrence }));
    expect(withoutSelection.map(item => item.result)).toEqual([expect.objectContaining({ kind: 'ineligible' })]);
    const result = await inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, ...f, occurrence,
      presetPoolSelections: new Map([[f.automationId, { kind: 'resolved' as const, homeId, presetId,
        presetRevision: 0, poolId, controllerMachineId: f.machineId, controllerInstallationId: installationId }]]) }));
    expect(result.map(item => item.result)).toEqual([expect.objectContaining({ kind: 'admitted' })]);
    expect(await db.automationRun.count({ where: { automationId: f.automationId } })).toBe(1);
  });

  it('admits a workflow Run watcher through its selected pool preset controller', async () => {
    const f = await fixture();
    const homeId = await getOrCreateServerIdentityId();
    const installationId = randomUUID();
    await db.machine.update({ where: { id: f.machineId }, data: { installationId, active: true,
      installationMlDsa65PublicKey: new Uint8Array(installationKeyPairFixture().publicKey),
      metadata: encodePlainMachineStoredContent({ host: 'workflow-pool-controller', platform: 'linux',
        happyCliVersion: 'test', homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
      dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
    const poolId = randomUUID();
    const presetId = randomUUID();
    await db.machinePool.create({ data: { id: poolId, accountId: f.accountId,
      name: storedPlainPrivateLabel('Workflow lifecycle pool'),
      members: { create: { machineId: f.machineId, priorityTier: 0 } } } });
    await db.managedMachinePreset.create({ data: { id: presetId, homeId, custodianAccountId: f.accountId,
      name: '', launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'plain', recipients: [],
        controllerPoolId: poolId, content: { t: 'plain', v: { v: 1, name: 'Workflow lifecycle preset',
          launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1,
            name: 'Fixture', choices: {} } } } }) } });
    const serialized = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1,
      triggerEvidence: null, presetTarget: { homeId, presetId, controllerMachineId: f.machineId },
      workflow: { t: 'plain', v: { workspace: { directory: '/repo' }, executionTarget: { kind: 'session' },
        inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice',
          actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Done' } } }] } } } });
    if (serialized.kind !== 'available') throw new Error('Invalid preset recipe');
    await db.automation.update({ where: { id: f.automationId }, data: { templateCiphertext: serialized.serialized } });
    const sourceRun = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct',
      causeKind: null, state: 'succeeded', scheduledAt: new Date(), dueAt: new Date(),
      workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: '{}', revision: 1 } });
    const trigger = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle',
      enabled: true, sourceRunId: sourceRun.id, remainingOccurrences: 1,
      runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle',
        source: { kind: 'workflow_run', runId: sourceRun.id }, condition: 'terminal' }) } });
    await inTx(tx => admitWorkflowRunLifecycleAutomationRunsTx(tx, sourceRun.id));
    expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(0);
    const selection = new Map([[f.automationId, { kind: 'resolved' as const, homeId, presetId,
      presetRevision: 0, poolId, controllerMachineId: f.machineId, controllerInstallationId: installationId }]]);
    await inTx(tx => admitWorkflowRunLifecycleAutomationRunsTx(tx, sourceRun.id, undefined,
      new Map([[f.accountId, selection]])));
    expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(1);
  });

  it('catches up retained FIN attention using the full predicate and fails closed on lost Account access', async () => {
    const f = await fixture();
    const run = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct',
      causeKind: null, state: 'interrupted', scheduledAt: new Date(), dueAt: new Date(),
      workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}', revision: 4 } });
    const source = { kind: 'workflow_run' as const, runId: run.id };
    const definition = { kind: 'runLifecycle' as const, source, condition: 'needs_attention' as const };
    await inTx(tx => validateAutomationRunLifecycleSourceTx(tx, f.accountId, definition));
    await expect(inTx(tx => validateAutomationRunLifecycleSourceTx(tx, randomUUID(), definition)))
      .rejects.toThrow('source_unavailable');
    await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify(definition) } });
    // Physical interruption alone is not a public attention fact. The actual
    // retained leaf is what makes this source match needs_attention.
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    expect(await db.automationRun.count({ where: { automationId: f.automationId } })).toBe(0);
    await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId: run.id, sequence: 1n,
      parentRecordId: null, memberOrdinal: 0n, attempt: 0n, contentRevision: 1n,
      lifecycle: 'needs_attention', contentEnvelope: '{}' } });
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    expect(await db.automationRun.count({ where: { automationId: f.automationId } })).toBe(1);
  });

  it('retains exact terminal and persistent-attention cause revisions after the source advances', async () => {
    for (const condition of ['terminal', 'needs_attention'] as const) {
      const f = await fixture();
      const firstRevision = condition === 'terminal' ? 2 : 6;
      const firstAt = new Date('2026-11-17T10:00:00.000Z');
      const sourceRun = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct', causeKind: null,
        state: condition === 'terminal' ? 'succeeded' : 'interrupted', scheduledAt: firstAt, dueAt: firstAt,
        workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}', revision: firstRevision,
        updatedAt: firstAt, ...(condition === 'terminal' ? { finishedAt: firstAt } : {}) } });
      if (condition === 'needs_attention') await db.workflowRunInvocation.create({ data: { id: randomUUID(), runId: sourceRun.id,
        sequence: 1n, parentRecordId: null, memberOrdinal: 0n, attempt: 0n, contentRevision: 1n,
        lifecycle: 'needs_attention', contentEnvelope: '{}' } });
      const source = { kind: 'workflow_run' as const, runId: sourceRun.id };
      const register = () => db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
        sourceRunId: sourceRun.id, remainingOccurrences: 1,
        runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source, condition }) } });
      await register();
      await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
      const nextAt = new Date(firstAt.getTime() + 1_000);
      // A persisted custody update may coalesce the source summary; it does not rewrite the admitted cause.
      await db.automationRun.update({ where: { id: sourceRun.id }, data: {
        revision: firstRevision + 1, updatedAt: nextAt, ...(condition === 'terminal' ? { workflowCustodyState: 'settled' } : {}),
      } });
      await register();
      await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
      const children = await db.automationRun.findMany({ where: { automationId: f.automationId }, select: automationRunCauseSelect });
      expect(children.map(row => decodeAutomationRunCause(row))).toEqual(expect.arrayContaining([firstRevision, firstRevision + 1].map(revision =>
        expect.objectContaining({ kind: 'trigger', triggerKind: 'runLifecycle', occurredAt: revision === firstRevision ? firstAt.getTime() : nextAt.getTime(),
          evidence: expect.objectContaining({ source, condition, sourceRevision: revision }) }))));
      expect(children).toHaveLength(2);
    }
  });

  it('suppresses the originating trigger on its own retained run event before reserving its occurrence', async () => {
    const f = await fixture();
    const run = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct', causeKind: null,
      state: 'succeeded', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'settled',
      workflowAcceptedSnapshotEnvelope: '{}', revision: 4 } });
    const definition = { kind: 'runLifecycle', source: { kind: 'workflow_run', runId: run.id }, condition: 'terminal' };
    const own = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify(definition) } });
    const unrelated = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify(definition) } });
    // A trigger may be edited after its earlier firing; the Run keeps that earlier immutable cause.
    await db.automationRun.update({ where: { id: run.id }, data: { originKind: 'automation', automationId: f.automationId,
      ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule',
        triggerId: own.id, triggerRevision: 1, occurredAt: 100, evidence: { scheduledFor: 100 },
        occurrenceKey: deriveAutomationManualOccurrenceKeyV1({ automationId: f.automationId, idempotencyKey: run.id }) })) } });
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    expect(await db.automationRun.count({ where: { triggerId: own.id } })).toBe(1);
    expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: own.id } })).remainingOccurrences).toBe(1);
    expect(await db.automationRun.count({ where: { triggerId: unrelated.id } })).toBe(1);
  });

  it('retains verified execution origin in the existing cause JSON when a descendant publishes its own lifecycle', async () => {
    const f = await fixture();
    const source = { kind: 'execution_run' as const, machineId: f.machineId, runId: randomUUID() };
    const configuration = { kind: 'runLifecycle', source, condition: 'terminal' };
    const createTrigger = () => db.automationTrigger.create({ data: { automationId: f.automationId,
      kind: 'runLifecycle', enabled: true, sourceRunId: source.runId, sourceRunMachineId: f.machineId,
      remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify(configuration) } });
    const own = await createTrigger();
    const unrelated = await createTrigger();
    const root = await db.automationRun.create({ data: { accountId: f.accountId, automationId: f.automationId,
      state: 'running', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
      workflowAcceptedSnapshotEnvelope: '{}', ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerKind: 'schedule', triggerId: own.id, triggerRevision: 1, occurredAt: 100,
        evidence: { scheduledFor: 100 }, occurrenceKey: deriveAutomationManualOccurrenceKeyV1({
          automationId: f.automationId, idempotencyKey: randomUUID(),
        }),
      })) } });
    const occurrence = { v: 1 as const, kind: 'runLifecycle' as const, source, condition: 'terminal' as const,
      sourceRevision: 200, occurredAt: 200, originRunId: root.id };
    // Account access alone is not proof that this Machine produced the root.
    await expect(inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, ...f, occurrence })))
      .rejects.toThrow('source_unavailable');
    expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: unrelated.id } })).remainingOccurrences).toBe(1);
    await db.automationRunAssignment.create({ data: { runId: root.id, machineId: f.machineId } });
    await inTx(tx => admitExecutionRunLifecycleAutomationRunsTx({ tx, ...f, occurrence }));
    const child = await db.automationRun.findFirstOrThrow({ where: { triggerId: unrelated.id } });
    expect(child.triggerEvidenceEnvelope).toBeNull();
    expect(JSON.parse(child.causeRunLifecycleEvidenceJson!)).toMatchObject({ originRunId: root.id });
    await db.automationRun.update({ where: { id: child.id }, data: {
      state: 'succeeded', workflowCustodyState: 'settled', revision: 1,
    } });
    await db.automationTrigger.update({ where: { id: own.id }, data: { sourceRunId: child.id,
      sourceRunMachineId: null, runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle',
        source: { kind: 'workflow_run', runId: child.id }, condition: 'terminal' }) } });
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    expect(await db.automationRun.count({ where: { triggerId: own.id } })).toBe(1);
    expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: own.id } })).remainingOccurrences).toBe(1);
  });

  it('consumes the actual FIN terminal producer and catches up a later registration, while deletion stays cancelled', async () => {
    const f = await fixture();
    const run = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct', causeKind: null,
      state: 'queued', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
      workflowAcceptedSnapshotEnvelope: '{}', revision: 0 } });
    await db.automationRunAssignment.create({ data: { runId: run.id, machineId: f.machineId } });
    const definition = { kind: 'runLifecycle' as const, source: { kind: 'workflow_run' as const, runId: run.id }, condition: 'terminal' as const };
    const createSource = () => db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify(definition) } });
    const armed = await createSource();
    const cancelled = await createSource();
    // This represents the persistence boundary left by the canonical remove Action/CRUD.
    await db.automationTrigger.update({ where: { id: cancelled.id }, data: { enabled: false, deletedAt: new Date(),
      sourceRunId: null, runLifecycleConfigurationJson: null, remainingOccurrences: null } });
    await cancelWorkflowRun({ accountId: f.accountId, runId: run.id, expectedRevision: 0 });
    expect(await db.automationRun.count({ where: { triggerId: armed.id } })).toBe(1);
    expect(await db.automationRun.count({ where: { triggerId: cancelled.id } })).toBe(0);
    const late = await createSource();
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    expect(await db.automationRun.count({ where: { triggerId: late.id } })).toBe(1);
  });

  it('observes an actionable FIN hold outside the first invocation page without inventing terminal state', async () => {
    const f = await fixture();
    const run = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct', causeKind: null,
      state: 'running', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
      workflowAcceptedSnapshotEnvelope: '{}', revision: 6 } });
    await db.workflowRunInvocation.createMany({ data: Array.from({ length: 101 }, (_, ordinal) => ({
      id: randomUUID(), runId: run.id, sequence: BigInt(ordinal), memberOrdinal: BigInt(ordinal),
      lifecycle: ordinal === 100 ? 'needs_attention' as const : 'completed' as const, contentEnvelope: '{}',
    })) });
    const visible = await db.workflowRunInvocation.findMany({ where: { runId: run.id }, orderBy: { sequence: 'asc' }, take: 100 });
    expect(visible.every(row => row.lifecycle === 'completed')).toBe(true);
    const source = { kind: 'workflow_run' as const, runId: run.id };
    const attention = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1,
      runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source, condition: 'needs_attention' }) } });
    const terminal = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1,
      runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source, condition: 'terminal' }) } });
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    expect(await db.automationRun.count({ where: { triggerId: attention.id } })).toBe(1);
    expect(await db.automationRun.count({ where: { triggerId: terminal.id } })).toBe(0);
  });

  it('admits a retained FIN terminal source after the actual target Machine replacement is undone', async () => {
    const f = await fixture();
    await db.machine.update({ where: { id: f.machineId }, data: {
      metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
    } });
    const replacement = await db.machine.create({ data: { id: randomUUID(), accountId: f.accountId, metadata: '{}' } });
    await inTx(tx => applyMachineReplacement({ tx, accountId: f.accountId, oldMachineId: f.machineId,
      replacementMachineId: replacement.id, reason: 'retained target repair', source: 'manual', actorUserId: f.accountId,
      confirmActiveOldMachine: true }));
    const run = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct', causeKind: null,
      state: 'cancelled', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'pending',
      workflowAcceptedSnapshotEnvelope: '{}', revision: 2 } });
    const trigger = await db.automationTrigger.create({ data: { automationId: f.automationId, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle',
        source: { kind: 'workflow_run', runId: run.id }, condition: 'terminal' }) } });
    await inTx(tx => catchUpAutomationRunLifecycleSourcesTx(tx, f.automationId));
    expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(0);
    expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: trigger.id } })).remainingOccurrences).toBe(1);
    const recipe = await db.automation.findUniqueOrThrow({ where: { id: f.automationId } });
    const unrelated = await db.automation.create({ data: { accountId: f.accountId, name: 'Other target', enabled: true,
      templateCiphertext: recipe.templateCiphertext, templateVersion: recipe.templateVersion,
      assignments: { create: { machineId: replacement.id, enabled: true } } } });
    const unrelatedTrigger = await db.automationTrigger.create({ data: { automationId: unrelated.id, kind: 'runLifecycle', enabled: true,
      sourceRunId: run.id, remainingOccurrences: 1, runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle',
        source: { kind: 'workflow_run', runId: run.id }, condition: 'terminal' }) } });
    // The supported Machine undo changes neither the source nor Automation,
    // trigger, assignment or recipe. Its producer must retry this retained fact.
    await inTx(tx => clearMachineReplacement({ tx, accountId: f.accountId, oldMachineId: f.machineId }));
    expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(1);
    expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: trigger.id } })).remainingOccurrences).toBe(0);
    expect(await db.automationRun.count({ where: { triggerId: unrelatedTrigger.id } })).toBe(0);
    await inTx(tx => clearMachineReplacement({ tx, accountId: f.accountId, oldMachineId: f.machineId }));
    expect(await db.automationRun.count({ where: { triggerId: trigger.id } })).toBe(1);
  });

  it('NDP-08: batches multiple workflow_run lifecycle watchers in one access check and one admission pass without self-re-read', async () => {
    const f = await fixture();
    const run = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct', causeKind: null,
      state: 'succeeded', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'settled',
      workflowAcceptedSnapshotEnvelope: '{}', revision: 4, finishedAt: new Date() } });
    const recipe = await db.automation.findUniqueOrThrow({ where: { id: f.automationId } });
    const automationIds = [f.automationId];
    for (let i = 0; i < 3; i += 1) {
      const child = await db.automation.create({ data: {
        accountId: f.accountId, name: `Watcher ${i + 2}`, enabled: true,
        templateCiphertext: recipe.templateCiphertext, templateVersion: recipe.templateVersion,
        assignments: { create: { machineId: f.machineId, enabled: true } },
      } });
      automationIds.push(child.id);
    }
    const triggerIds = await Promise.all(automationIds.map(async (automationId) => (await db.automationTrigger.create({
      data: {
        automationId, kind: 'runLifecycle', enabled: true, sourceRunId: run.id, remainingOccurrences: 1,
        runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source: { kind: 'workflow_run', runId: run.id }, condition: 'terminal' }),
      },
    })).id));

    let automationRunFindMany = 0;
    let automationFindMany = 0;
    let runSelfRereads = 0;
    let accessRecipientsQueries = 0;
    const stopObserving = observeSqliteRequests({
      before: (request) => {
        if (request.model === 'AutomationRun' && request.action === 'findMany') automationRunFindMany += 1;
        if (request.model === 'Automation' && request.action === 'findMany') automationFindMany += 1;
        if (request.model === 'AutomationRun' && request.action === 'findUnique') {
          const select = (request.args as { select?: Record<string, unknown> } | undefined)?.select;
          if (select && 'executionInputEnvelope' in select) runSelfRereads += 1;
        }
        if (request.model === 'WorkflowRunRecipient' && request.action === 'findMany') accessRecipientsQueries += 1;
      },
    });
    try {
      await inTx(tx => admitWorkflowRunLifecycleAutomationRunsTx(tx, run.id));
    } finally {
      stopObserving();
    }
    expect(await db.automationRun.count({ where: { triggerId: { in: triggerIds } } })).toBe(4);
    expect(runSelfRereads).toBe(0);
    // Access for workflow_run is checked once per account (not 1 + 4 times across rows), and batched into 1 admission pass.
    expect(accessRecipientsQueries).toBe(0);
    // 1 findMany for existing occurrences + 1 for batched lookup if needed, never 4x individual admitAutomationRunTx passes.
    expect(automationRunFindMany).toBe(1);
    expect(automationFindMany).toBe(1);
  });

  it('uses per-id updateMany CAS instead of updateManyAndReturn when DB provider is mysql (Prisma 7.10.1 delegate parity)', async () => {
    const f = await fixture();
    const run = await db.automationRun.create({ data: { accountId: f.accountId, originKind: 'direct', causeKind: null,
      state: 'succeeded', scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: 'settled',
      workflowAcceptedSnapshotEnvelope: '{}', revision: 4, finishedAt: new Date() } });
    const recipe = await db.automation.findUniqueOrThrow({ where: { id: f.automationId } });
    const automationIds = [f.automationId];
    for (let i = 0; i < 2; i += 1) {
      const child = await db.automation.create({ data: {
        accountId: f.accountId, name: `MySQL Watcher ${i + 2}`, enabled: true,
        templateCiphertext: recipe.templateCiphertext, templateVersion: recipe.templateVersion,
        assignments: { create: { machineId: f.machineId, enabled: true } },
      } });
      automationIds.push(child.id);
    }
    const triggerIds = await Promise.all(automationIds.map(async (automationId) => (await db.automationTrigger.create({
      data: {
        automationId, kind: 'runLifecycle', enabled: true, sourceRunId: run.id, remainingOccurrences: 1,
        runLifecycleConfigurationJson: JSON.stringify({ kind: 'runLifecycle', source: { kind: 'workflow_run', runId: run.id }, condition: 'terminal' }),
      },
    })).id));

    let updateManyAndReturnCalls = 0;
    let updateManyCalls = 0;
    const prevHappierProvider = process.env.HAPPIER_DB_PROVIDER;
    const prevHappyProvider = process.env.HAPPY_DB_PROVIDER;
    try {
      await inTx(async (tx) => {
        const mysqlLikeTriggerDelegate = new Proxy(tx.automationTrigger, {
          get(target, prop, receiver) {
            if (prop === 'updateManyAndReturn') {
              return () => {
                updateManyAndReturnCalls += 1;
                throw new Error("Operation 'updateManyAndReturn' for model 'AutomationTrigger' does not match any query.");
              };
            }
            if (prop === 'updateMany') {
              return (...args: Parameters<typeof target.updateMany>) => {
                updateManyCalls += 1;
                return target.updateMany(...args);
              };
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === 'automationTrigger') return mysqlLikeTriggerDelegate;
            if (prop === '$queryRawUnsafe') {
              return (query: string, ...values: unknown[]) =>
                target.$queryRawUnsafe(query.replace(/\s+FOR\s+UPDATE\b/gi, ''), ...values);
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        expect(typeof wrappedTx.automationTrigger.updateManyAndReturn).toBe('function');
        process.env.HAPPIER_DB_PROVIDER = 'mysql';
        delete process.env.HAPPY_DB_PROVIDER;
        try {
          await admitWorkflowRunLifecycleAutomationRunsTx(wrappedTx, run.id);
        } finally {
          if (prevHappierProvider === undefined) delete process.env.HAPPIER_DB_PROVIDER;
          else process.env.HAPPIER_DB_PROVIDER = prevHappierProvider;
          if (prevHappyProvider === undefined) delete process.env.HAPPY_DB_PROVIDER;
          else process.env.HAPPY_DB_PROVIDER = prevHappyProvider;
        }
      });
    } finally {
      if (prevHappierProvider === undefined) delete process.env.HAPPIER_DB_PROVIDER;
      else process.env.HAPPIER_DB_PROVIDER = prevHappierProvider;
      if (prevHappyProvider === undefined) delete process.env.HAPPY_DB_PROVIDER;
      else process.env.HAPPY_DB_PROVIDER = prevHappyProvider;
    }

    expect(updateManyAndReturnCalls).toBe(0);
    expect(updateManyCalls).toBe(3);
    expect(await db.automationRun.count({ where: { triggerId: { in: triggerIds } } })).toBe(3);
    const triggers = await db.automationTrigger.findMany({ where: { id: { in: triggerIds } }, select: { remainingOccurrences: true } });
    expect(triggers.every(t => t.remainingOccurrences === 0)).toBe(true);
  });
});
