import { randomBytes } from 'node:crypto';
import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import {
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  renderWorkerUpdatePromptBlockV1,
  openWorkflowAcceptedSnapshotStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowFinalResultStoredEnvelopeV1, sealWorkflowResultRecipientStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  deriveWorkflowSessionInputLocalIdV2,
  createAccountScopedCryptoMaterialSnapshotV1,
  convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1,
  prepareWorkflowRunDataKeyV1,
  resolveValidatedAutomationAccountEncryptionV1,
  SessionInputAdmissionReceiptV1Schema,
  SessionInputCausalPermissionAuthorityV1Schema,
  type WorkflowRunRecipientCensusResponseV1,
  type WorkflowRunSummaryV1,
} from '@happier-dev/protocol';
import { EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH } from '@happier-dev/protocol/execution/runs/completionInputV1';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createWorkflowRunActionOwner } from '@/session/actions/workflowRunActions';
import { createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';
import { resolveReopenedTurnRequester } from '@/testkit/backends/resolveReopenedTurnRequester';
import { createTurnRequester } from '../turn/turnRequester';
import { stampTurnFacts } from '../turn/stampTurnFacts';
import { WorkflowOriginDaemonResultSchema } from '../process/workflowOriginDaemonProtocol';
import { createWorkflowOriginContextInputPort, createWorkflowOriginDeliveryReader } from './workflowOriginInput';
import { createSessionFollowWakeSignal, publishSessionFollowWakeInvalidation } from '../follow/sessionFollowWakeSignal';

describe('origin workflow current-state pull', () => {
  const accountId = 'account-1';
  const runId = 'run-1';
  const run: WorkflowRunSummaryV1 = { sourceArtifactId: null, ownerAccountId: 'account-1', visibleTeamId: null,
    failureUnseen: false, invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null,
    id: runId, origin: { kind: 'direct', originSessionId: 'origin' }, machineId: 'machine',
    state: 'succeeded', revision: 5, workflowCustodyState: 'settled', originDeliveryAckRevision: 0,
    attentionRequired: false, createdAt: '2026-09-30T00:00:00.000Z', updatedAt: '2026-09-30T00:00:00.000Z',
    availability: { pause: false, resumeBoundary: false, restoreWorkspace: false, cancel: false, inspectExecution: true, disabledReasons: [] },
  };
  const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [
    { kind: 'step' as const, id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } },
  ] };
  const frozen = { startedBy: 'user' as const, authoredDefinition: definition, materializedLeaves: [], frozenChildren: {}, metadata: null };
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: { ...frozen, definition,
      source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct', originSessionId: 'origin' },
      authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      resultDelivery: { kind: 'originating_session', originSessionId: 'origin' }, workDepth: 1,
    },
  }));
  const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId, runId },
    finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'current final result' },
      producerInvocation: { recordId: 'producer' } },
  }));
  const producerIndex = { id: 'producer', runId, sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0',
    lifecycle: 'completed', contentRevision: '1', createdAt: run.createdAt, updatedAt: run.updatedAt };
  const producerEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'producer',
      sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
    progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] },
      attempt: '0', logicalInvocationRecordId: 'producer', result: 'current final result',
      review: { decision: { kind: 'use_result', requestedFromContentRevision: '0',
        followUp: { kind: 'run_started', runId: 'follow-up-run' } } } },
  }));
  const dispatchBoundary = { readDispatchFact: async () => 'not_dispatched' as const, onDispatchedInput: () => undefined };
  const plainCensus: WorkflowRunRecipientCensusResponseV1 = {
    runId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', visibleTeamId: null,
    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
  };

  it.each([
    { startedBy: 'agent', reportPolicy: { preset: 'important' }, state: 'succeeded', wakes: true },
    // Follow only controls observation: the Agent that started the Workflow gets its result.
    { startedBy: 'agent', reportPolicy: { preset: 'quiet' }, state: 'succeeded', wakes: true, handedOver: false, childCancelled: false },
    { startedBy: 'agent', reportPolicy: { preset: 'custom', events: {} }, state: 'succeeded', wakes: true, handedOver: false, childCancelled: false },
    { startedBy: 'trigger', reportPolicy: { preset: 'quiet' }, state: 'succeeded', wakes: false, handedOver: false, childCancelled: false },
    { startedBy: 'trigger', reportPolicy: { preset: 'important' }, state: 'succeeded', wakes: false, handedOver: false, childCancelled: false },
    { startedBy: 'agent', reportPolicy: { preset: 'important' }, state: 'cancelled', wakes: true, handedOver: false, childCancelled: false },
    { startedBy: 'agent', reportPolicy: { preset: 'quiet' }, state: 'cancelled', wakes: false, handedOver: false, childCancelled: false },
    { startedBy: 'user', reportPolicy: { preset: 'quiet' }, state: 'cancelled', wakes: false, handedOver: true, childCancelled: false },
    { startedBy: 'agent', reportPolicy: { preset: 'quiet' }, state: 'cancelled', wakes: false, handedOver: true, childCancelled: false },
    { startedBy: 'agent', reportPolicy: { preset: 'quiet' }, state: 'cancelled', wakes: true, handedOver: true, childCancelled: true },
  ] as const)('reports a Workflow outcome after reopen and remembers acceptance ($state, $startedBy, $reportPolicy.preset, handed over $handedOver, child cancelled $childCancelled)', async ({ startedBy, reportPolicy, state, wakes, handedOver, childCancelled }) => {
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('expected accepted snapshot');
    const startedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: { ...opened.content, startedBy,
        resultDelivery: { kind: 'originating_session', originSessionId: 'origin', reportPolicy } } }));
    let current: WorkflowRunSummaryV1 = { ...run, state };
    let acknowledged = 0;
    const acknowledgements: number[] = [];
    const recipientSessionId = handedOver ? 'successor' : 'origin';
    const recipientEnvelope = handedOver ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'result_recipient', accountId, runId }, recipientSessionId,
    })) : null;
    const checkpointEnvelope = childCancelled ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId },
      checkpoint: { kind: 'happier.workflow-checkpoint.v1', terminalCancellation: 'child_cancelled',
        rootRecordId: 'root', nextSequence: '1', frontier: { nextBlockOrdinal: 1, paused: false } },
    })) : null;
    const openPort = () => createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: recipientSessionId, machineId: 'machine',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async operation => {
        if (operation.operation === 'run-key.census') return plainCensus;
        if (operation.operation === 'delivery.pull') return { runs: [{ run: { ...current, originDeliveryAckRevision: acknowledged }, acceptedEnvelope: startedEnvelope, checkpointEnvelope, ...(handedOver ? { recipientSessionId, recipientEnvelope } : {}) }] };
        if (operation.operation === 'get') return { run: { ...current, originDeliveryAckRevision: acknowledged }, acceptedEnvelope: startedEnvelope };
        if (operation.operation === 'invocations.list') return { invocations: [], progressEnvelopesByInvocationId: {} };
        if (operation.operation === 'delivery.ack') {
          acknowledged = Number(operation.revision);
          acknowledgements.push(acknowledged);
          return { acknowledgedRevision: acknowledged };
        }
        throw new Error('unexpected source mutation');
      } }, onError: error => { throw error; } });
    const signal = new AbortController().signal;
    const beforeRestart = await openPort().take(signal);
    const port = openPort();
    const taken = await port.take(signal);
    if (wakes) {
      const expected = { kind: 'worker_update', localId: `workflow-run:${runId}:${run.revision}`, update: { ownerState: state } };
      expect(beforeRestart).toMatchObject(expected);
      expect(taken).toMatchObject(expected);
    }
    else expect(taken).toBeNull();
    const [report, ...others] = await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 });
    expect(others).toEqual([]);
    expect(report?.update.ownerState).toBe(state);
    expect(acknowledgements).toEqual([]);
    report!.acknowledgeAccepted();
    expect(await port.take(signal)).toBeNull();
    expect(acknowledgements).toEqual([run.revision]);
    // A restarted Session reads what the Home kept.
    const restarted = openPort();
    expect(await restarted.take(signal)).toBeNull();
    expect(await restarted.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toEqual([]);
    expect(acknowledgements).toEqual([run.revision]);
    current = { ...current, state: 'failed', revision: current.revision + 1 };
    const failed = await openPort().take(signal);
    if (startedBy !== 'agent' && reportPolicy.preset === 'quiet') expect(failed).toBeNull();
    else expect(failed).toMatchObject({ kind: 'worker_update', update: { ownerState: 'failed' } });
    expect(await report!.recheckAdmission(signal)).toBe(false);
  });

  it.each([
    { starter: 'scheduled owner', account: accountId, preceding: 'contributor' },
    { starter: 'scheduled contributor', account: 'contributor', preceding: accountId },
    { starter: 'explicit contributor', account: 'contributor', preceding: accountId },
    { starter: 'unknown', account: null, preceding: 'contributor' },
  ])('wakes on behalf of the $starter after $preceding writes', async ({ starter, account, preceding }) => {
    const persona = { serverId: 'home', sessionId: 'origin' };
    const requester = account ? { serverId: persona.serverId, accountId: account } : null;
    const originAttribution = !requester ? {} : starter === 'explicit contributor'
      ? { actionRequestAttributionV1: { requestRef: 'turn', requester, persona, origin: null } }
      : { authenticatedStarterV1: { requestRef: runId, requester } };
    const turnRequester = createTurnRequester({ sessionId: persona.sessionId, ownAccountId: accountId,
      getServerIdentityId: () => persona.serverId, createdHere: true,
      readLastTypedSender: async () => null, didOthersWrite: async () => true });
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedAccount',
      actorAccountId: preceding, sessionRelationship: preceding === accountId ? 'owner' : 'sharedEditor' });
    turnRequester.observe({ role: 'user', localId: 'typed', content: { type: 'text', text: 'Previous input' },
      inputAdmissionReceipt, actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
        persona, requestRef: 'typed', messageRole: 'user', inputAdmissionReceipt, origin: null,
      }) });
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('Expected the plain snapshot');
    const contributed = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
      acceptedSnapshot: { ...opened.content, origin: { ...opened.content.origin!, ...originAttribution } } }));
    const failed = { ...run, state: 'failed' as const };
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: 'machine',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async operation => {
        if (operation.operation === 'run-key.census') return plainCensus;
        if (operation.operation === 'delivery.pull') return { runs: [{ run: failed, acceptedEnvelope: contributed }] };
        if (operation.operation === 'invocations.list') return { invocations: [], progressEnvelopesByInvocationId: {} };
        throw new Error('unexpected source mutation');
      } }, onError: error => { throw error; } });
    const wake = await port.take(new AbortController().signal);
    expect(wake).toMatchObject({ kind: 'worker_update',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: opened.content.authorization.admittedPermissionCeiling } });
    if (wake?.kind !== 'worker_update') throw new Error('Expected the Workflow wake');
    const requestedBy = await turnRequester.resolve({ text: '', localId: wake.localId,
      actionRequestAttributionV1: wake.actionRequestAttributionV1,
      hostContextOnly: { ...wake, commitHostEvent: async () => undefined } });
    expect(requestedBy).toMatchObject(requester ? { requester } : { requester: null, fromAnotherPerson: true });
  });

  it.each([
    { starter: null, later: accountId, state: 'succeeded', requester: accountId },
    { starter: null, later: accountId, state: 'failed', requester: accountId },
    { starter: accountId, later: 'contributor', state: 'succeeded', requester: accountId },
    { starter: 'contributor', later: accountId, state: 'failed', requester: 'contributor' },
    { starter: null, later: 'contributor', state: 'failed', requester: null },
    { starter: accountId, later: 'contributor', state: 'succeeded', requester: accountId, runStarter: 'awaiting-run', follow: { preset: 'quiet' } },
    { starter: 'contributor', later: accountId, state: 'failed', requester: 'contributor', runStarter: 'awaiting-run', follow: { preset: 'custom', events: {} } },
    { starter: 'contributor', later: accountId, state: 'succeeded', requester: 'contributor', runStarter: 'awaiting-run', follow: { preset: 'important' } },
  ] as const)('wakes for the Agent’s Workflow ($starter then $later, $state, starter Run $runStarter)', async row => {
    const { starter, later, state, requester } = row;
    const runStarter = 'runStarter' in row ? row.runStarter : undefined;
    const id = '11111111-1111-4111-8111-111111111111';
    const persona = { serverId: 'home', sessionId: 'origin' };
    const project = { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' };
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } };
    const caller = { kind: 'session' as const, sessionId: 'origin', starterDepth: 0, turnDepth: 0 };
    const boundary = { sessionId: 'origin', ownAccountId: accountId, getServerIdentityId: () => 'home',
      readLastTypedSender: async () => null, didOthersWrite: async () => later !== accountId || starter === 'contributor' };
    const turn = createTurnRequester({ ...boundary, createdHere: true });
    const typedRows: ReturnType<typeof createTurnInputFixture>[] = [];
    const typeInput = async (actorAccountId: string, localId: string) => {
      const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.parse({ v: 1, issuer: 'authenticatedAccount',
        actorAccountId, sessionRelationship: actorAccountId === accountId ? 'owner' : 'sharedEditor' });
      typedRows.push(createTurnInputFixture({ seq: typedRows.length + 1, localId, inputAdmissionReceipt }));
      const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({
        persona, requestRef: localId, messageRole: 'user', inputAdmissionReceipt, origin: null,
      });
      turn.observe({ role: 'user', localId, content: { type: 'text', text: 'Start work' },
        inputAdmissionReceipt, actionRequestAttributionV1 });
      return turn.resolve({ text: 'Start work', localId, actionRequestAttributionV1 });
    };
    const attribution = starter ? await typeInput(starter, 'start') : undefined;
    let accepted: string | undefined;
    const witness = { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
    const resolveEncryption = async () => ({ kind: 'available' as const, witness });
    const completed = { ...run, id, state };
    const acceptedReturns = new Map<string, unknown>();
    let acknowledgedRevision = 0;
    let loseFirstAck = true;
    const storage: Parameters<typeof createWorkflowRunActionOwner>[0]['storage'] = {
      execute: async operation => {
        if (operation.operation === 'get' && !accepted) {
          throw Object.assign(new Error('not found'), { response: { status: 404 } });
        }
        if (operation.operation === 'admit' && typeof operation.acceptedEnvelope === 'string') {
          accepted = operation.acceptedEnvelope;
          return { kind: 'created', run: { ...completed, state: 'queued' } };
        }
        if (operation.operation === 'run-key.census') return { ...plainCensus, runId: id };
        if (operation.operation === 'delivery.pull' && accepted) return { runs: acknowledgedRevision ? [] : [{
          run: completed, acceptedEnvelope: accepted,
          ...(runStarter && state === 'succeeded' ? { resultEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId, runId: id },
            finalResult: { kind: 'happier.workflow-final-result.v1',
              result: { kind: 'text', value: 'public result'.padEnd(EXECUTION_RUN_COMPLETION_SUMMARY_MAX_LENGTH, '.') + 'UNDELIVERED_FULL_RESULT_TAIL' },
              producerInvocation: { recordId: 'producer' } },
          })) } : {}),
        }] };
        if (operation.operation === 'invocations.get') return { invocation: {
          index: { ...producerIndex, runId: id },
          contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId: id, recordId: 'producer',
              sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
            progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] },
              attempt: '0', logicalInvocationRecordId: 'producer', result: 'UNDELIVERED_STEP_OUTPUT' },
          })),
        } };
        if (operation.operation === 'delivery.ack') {
          expect(acceptedReturns.size).toBe(1);
          if (loseFirstAck) {
            loseFirstAck = false;
            throw new Error('lost acknowledgement');
          }
          if (typeof operation.revision !== 'number') throw new Error('Expected a numeric delivery acknowledgement revision');
          acknowledgedRevision = operation.revision;
          return {};
        }
        if (operation.operation === 'invocations.list') return { invocations: [], progressEnvelopesByInvocationId: {} };
        throw new Error(`Unexpected Home operation ${operation.operation}`);
      },
    };
    const owner = createWorkflowRunActionOwner({
      storage, resolveEncryption, resolveAccountId: async () => accountId,
      definitions: { get: async () => { throw new Error('Expected an inline Workflow'); } },
      prepareWorkspace: async () => ({ ok: true, workspaceTarget: { project } }),
      resolveRunReportPolicy: async () => ('follow' in row ? row.follow : undefined) ?? { preset: 'important' },
      resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
      resolveAgentStartContext: async () => ({
        caller, baseline: { ...project, configuration: { agentTarget, permissionMode: 'default' } },
        workDepthLimit: 8, callerPermissionCeiling: 'default', roles: {}, ledSubtreeSessionIds: [],
      }),
    });
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const,
      admittedPermissionCeiling: starter === 'contributor' ? 'read-only' as const : 'default' as const };
    await owner.execute({
      actionId: 'workflow.run.start',
      input: { runId: id, source: { kind: 'inline', definition: {
        ...definition, defaults: { agentTarget, permissionMode: 'read-only' },
      } }, executionTarget: { kind: 'detached_run' }, onComplete: { kind: 'originating_session' } },
      context: { surface: 'agent', actionCaller: caller, defaultSessionId: 'origin', callerPermissionMode: 'default',
        externalActionTarget: { kind: 'machine', machineId: 'machine', project },
        runtimeRunId: runStarter, actionRequestAttributionV1: attribution, causalPermissionAuthority },
    });
    await typeInput(later, 'later');
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin',
      machineId: 'machine', resolveEncryption, storage, onError: error => { throw error; } });
    const wake = await port.take(new AbortController().signal);
    if (runStarter) {
      expect(wake).toBeNull();
      const errors: unknown[] = [];
      const startOrigin = () => createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin',
        machineId: 'machine', resolveEncryption, storage, onError: error => errors.push(error),
        deliverRunReturn: async offer => {
          expect(offer.starter).toMatchObject({ kind: 'execution_run', runId: runStarter, sessionId: 'origin' });
          expect(offer.actionRequestAttributionV1?.requester).toMatchObject({ accountId: requester });
          expect(offer.causalPermissionAuthority?.admittedPermissionCeiling).toBe('read-only');
          if (state === 'succeeded') {
            const body = renderWorkerUpdatePromptBlockV1(offer.update);
            expect(offer.update.truncated).toBe(true);
            expect(body).toContain('public result');
            expect(body).not.toMatch(/UNDELIVERED_FULL_RESULT_TAIL|UNDELIVERED_STEP_OUTPUT/);
          }
          const key = `${offer.update.workerId}:${offer.starter.runId}`;
          if (!acceptedReturns.has(key)) acceptedReturns.set(key, offer.update);
          return 'accepted';
        },
      });
      const signal = new AbortController().signal;
      expect(await startOrigin().take(signal)).toBeNull();
      expect(errors).toEqual([new Error('lost acknowledgement')]);
      expect(acknowledgedRevision).toBe(0);
      expect(await startOrigin().take(signal)).toBeNull();
      expect(acknowledgedRevision).toBe(completed.revision);
      expect(acceptedReturns.size).toBe(1);
      return;
    }
    if (wake?.kind !== 'worker_update') throw new Error('Expected the Agent’s Workflow to wake its origin');
    const prompt = { text: '', localId: wake.localId, actionRequestAttributionV1: wake.actionRequestAttributionV1,
      hostContextOnly: { ...wake, commitHostEvent: async () => undefined } };
    expect(wake.causalPermissionAuthority).toMatchObject({ kind: 'admittedSessionInputV1',
      ...(starter === 'contributor' ? { admittedPermissionCeiling: 'read-only' } : {}) });
    const person = requester ? { requester: { serverId: 'home', accountId: requester } } : { requester: null, fromAnotherPerson: true };
    expect(await turn.resolve(prompt)).toMatchObject(person);
    if (starter === null && later === accountId) {
      const home = fastify();
      home.get('/v1/sessions/origin/messages', async () => ({
        messages: [...typedRows].reverse(), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
      }));
      try {
        const serverUrl = await home.listen({ host: '127.0.0.1', port: 0 });
        const reopened = await resolveReopenedTurnRequester({
          wake: prompt, serverUrl, persona, ownAccountId: accountId, token: 'test-token',
        });
        expect(reopened).toMatchObject(person);
      } finally {
        await home.close();
      }
    } else {
      expect(await createTurnRequester({ ...boundary, createdHere: false }).resolve(prompt)).toMatchObject(person);
    }
  }, 30_000);

  it.each(['stored', 'newborn', 'newborn with an early wake'] as const)(
    'pulls for the %s origin only when its delivery may have changed', async start => {
    let pulls = 0;
    const wake = createSessionFollowWakeSignal(() => 'origin');
    const sibling = createSessionFollowWakeSignal(() => 'sibling');
    const emptyAtBirthGeneration = start === 'stored' ? undefined : wake.workflowOrigin.readGeneration();
    const startupPulls = start === 'newborn' ? 0 : 1;
    try {
      if (start === 'newborn with an early wake') publishSessionFollowWakeInvalidation('origin');
      const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: 'machine',
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        storage: { execute: async operation => {
          if (operation.operation === 'delivery.pull') { pulls++; return { runs: [] }; }
          throw new Error('unexpected operation');
        } }, onError: error => { throw error; }, deliveryWake: wake.workflowOrigin, emptyAtBirthGeneration });
      const signal = new AbortController().signal;
      const pass = async () => {
        expect(await port.take(signal)).toBeNull();
        expect(await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toEqual([]);
      };
      // A new origin starts empty until a wake; a stored origin has to establish a baseline.
      for (let turn = 0; turn < 3; turn++) await pass();
      expect(pulls).toBe(startupPulls);
      // A sibling hosted Session's change cannot produce this origin's delivery.
      publishSessionFollowWakeInvalidation('sibling');
      await pass();
      expect(pulls).toBe(startupPulls);
      // Three ordinary turns can wake Follow while the origin delivery proof keeps its read quiet.
      for (let turn = 0; turn < 3; turn++) {
        publishSessionFollowWakeInvalidation('origin', false);
        await pass();
      }
      expect(pulls).toBe(startupPulls);
      // The origin's own durable Session change (workflow delivery publishes one) reads again, once.
      publishSessionFollowWakeInvalidation('origin');
      await pass();
      expect(pulls).toBe(startupPulls + 1);
      // Destination-unknown recovery (gap, reconnect fallback) still reaches every Session.
      publishSessionFollowWakeInvalidation();
      await pass();
      expect(pulls).toBe(startupPulls + 2);
    } finally {
      wake.dispose?.();
      sibling.dispose?.();
    }
  });

  it('retrieves the accepted Plan and its started Run together and continues when the Plan acknowledgement fails', async () => {
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('expected fixture snapshot');
    const secondId = 'follow-up-run';
    const secondEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: secondId }, acceptedSnapshot: opened.content }));
    let secondRevision = 5;
    let secondAck = 0;
    const errors: unknown[] = [];
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: 'machine',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async operation => {
        if (operation.operation === 'run-key.census') return { ...plainCensus, runId: operation.runId };
        if (operation.operation === 'invocations.get' && operation.runId === runId) {
          return { invocation: { index: producerIndex, contentEnvelope: producerEnvelope } };
        }
        if (operation.operation === 'delivery.pull') return { runs: [
          { run, acceptedEnvelope, resultEnvelope },
          { run: { ...run, id: secondId, revision: secondRevision, originDeliveryAckRevision: secondAck }, acceptedEnvelope: secondEnvelope },
        ] };
        if (operation.operation === 'delivery.ack') {
          if (operation.runId === runId) throw new Error('deleted_run_ack');
          secondAck = Number(operation.revision);
          return { acknowledgedRevision: secondAck };
        }
        throw new Error('unexpected operation');
      } }, onError: error => { errors.push(error); } });
    const signal = new AbortController().signal;
    const first = await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 });
    expect(first.map(({ update }) => update)).toEqual([
      expect.objectContaining({ workerId: runId, headline: expect.stringContaining(secondId) }),
      expect.objectContaining({ workerId: secondId, ownerState: 'succeeded' }),
    ]);
    first.forEach(item => item.acknowledgeAccepted());
    secondRevision = 6;
    const next = await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 });
    expect(secondAck).toBe(5);
    expect(next).toHaveLength(1);
    expect(next[0]?.localId).toBe(`workflow-run:${secondId}:6`);
    expect(errors).toHaveLength(1);
  });

  it('refuses origin delivery when canonical Account currentness requires an E2EE material retry', async () => {
    const errors: unknown[] = [];
    const operations: string[] = [];
    const resolvedKinds: string[] = [];
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: 'machine',
      resolveEncryption: async (signal) => {
        const resolved = await resolveValidatedAutomationAccountEncryptionV1({
          signal,
          // Account currentness and local credential storage are the real system boundaries.
          resolveAccountEncryptionCurrentness: async () => ({ mode: 'e2ee', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: 'current-key', updatedAt: 0 }),
          resolveAccountEncryptionMaterial: async () => null,
        });
        resolvedKinds.push(resolved.kind);
        return resolved;
      },
      storage: { execute: async (operation) => {
        operations.push(operation.operation);
        if (operation.operation === 'delivery.pull') return { runs: [{ run, acceptedEnvelope, resultEnvelope }] };
        throw new Error('unavailable Account material must prevent content reads and delivery mutations');
      } },
      onError: (error) => { errors.push(error); },
    });
    const signal = new AbortController().signal;
    expect(await port.take(signal)).toBeNull();
    expect(await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toEqual([]);
    expect(errors).toHaveLength(2);
    expect(resolvedKinds).toEqual(['retry', 'retry']);
    expect(errors.every(error => error instanceof Error && error.message === 'workflow_delivery_material_unavailable')).toBe(true);
    expect(operations.every(operation => operation === 'delivery.pull')).toBe(true);
  });

  it.each(['machine', 'origin-machine'])('pulls current state without claiming custody and acknowledges only provider acceptance on %s', async (originMachineId) => {
    const operations: Readonly<Record<string, unknown>>[] = [];
    const counts = () => operations.reduce<Record<string, number>>((result, operation) => {
      const key = String(operation.operation);
      result[key] = (result[key] ?? 0) + 1;
      return result;
    }, {});
    let acknowledgedRevision = 0;
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: originMachineId,
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      // The real storage owner is an HTTP/database system boundary; sealed bytes stay opaque here.
      storage: { execute: async (operation) => {
        operations.push(operation);
        if (operation.operation === 'run-key.census') return plainCensus;
        if (operation.operation === 'delivery.pull') return { runs: [{ run: { ...run, originDeliveryAckRevision: acknowledgedRevision }, acceptedEnvelope, resultEnvelope, checkpointEnvelope: null, invocations: [] }] };
        if (operation.operation === 'get') return { run: { ...run, originDeliveryAckRevision: acknowledgedRevision }, acceptedEnvelope, resultEnvelope };
        if (operation.operation === 'invocations.get') return { invocation: { index: producerIndex, contentEnvelope: producerEnvelope } };
        if (operation.operation === 'delivery.ack') {
          acknowledgedRevision = Number(operation.revision);
          return { acknowledgedRevision };
        }
        throw new Error('unexpected custody/input mutation');
      } },
      onError: (error) => { throw error; },
    });
    const signal = new AbortController().signal;
    expect(await port.take(signal)).toBeNull();
    expect(counts()).toEqual({ 'delivery.pull': 1, 'run-key.census': 1, 'invocations.get': 1 });
    operations.length = 0;
    const prepared = await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 });
    expect(prepared).toHaveLength(1);
    const input = prepared[0];
    expect(input).toMatchObject({ update: { result: expect.stringContaining('current final result'),
      headline: expect.stringContaining('follow-up-run'), ownerState: 'succeeded' } });
    expect(operations.some((operation) => operation.operation === 'delivery.ack')).toBe(false);
    expect(counts()).toEqual({ 'delivery.pull': 1, 'run-key.census': 1, 'invocations.get': 1 });
    if (!input) throw new Error('expected natural-turn worker update');
    operations.length = 0;
    expect(await input.recheckAdmission(signal)).toBe(true);
    expect(counts()).toEqual({ get: 1, 'run-key.census': 1 });
    operations.length = 0;
    input.acknowledgeAccepted();
    expect(await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toEqual([]);
    expect(counts()).toEqual({ 'delivery.ack': 1, 'delivery.pull': 1, 'run-key.census': 1 });
    expect(operations.filter((operation) => operation.operation === 'delivery.ack')).toEqual([
      { operation: 'delivery.ack', runId, recipientSessionId: 'origin', revision: 5 },
    ]);
    operations.length = 0;
    expect(await port.take(signal)).toBeNull();
    // The acknowledged result causes no repeated read, producer detail demand or
    // publication: nothing changed on the origin Session since that settled pull.
    expect(counts()).toEqual({});
  });

  it('rechecks the current Run so an old attention update is never admitted after resolution', async () => {
    let current = { ...run, state: 'running' as const, attentionRequired: true, invocationAttentionRequired: true };
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: 'machine',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async (operation) => operation.operation === 'run-key.census' ? plainCensus : operation.operation === 'delivery.pull'
        ? { runs: [{ run: current, acceptedEnvelope, resultEnvelope: null, checkpointEnvelope: null, invocations: [] }] }
        : operation.operation === 'invocations.list' ? { invocations: [], progressEnvelopesByInvocationId: {} }
        : { run: current, acceptedEnvelope, resultEnvelope: null } }, onError: (error) => { throw error; },
    });
    const signal = new AbortController().signal;
    const input = (await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 }))[0];
    expect(input?.update.wake).toBe('needs_you');
    expect(await port.take(signal)).toMatchObject({ kind: 'worker_update', update: { ownerState: 'running', wake: 'needs_you' } });
    current = { ...current, attentionRequired: false, invocationAttentionRequired: false };
    expect(await input?.recheckAdmission(signal)).toBe(false);
    expect(await port.take(signal)).toBeNull();
  });

  it.each([
    // The step's own Session asks. Following that Session decides whether the question wakes the starter.
    { execution: { kind: 'session' as const, sessionId: 'step-session', localInputId: 'step-input' }, wakes: false },
    { execution: undefined, wakes: true },
  ])('leaves a request in a step Session to that Session (wakes: $wakes)', async ({ execution, wakes }) => {
    const held = { ...run, state: 'running' as const, attentionRequired: true, invocationAttentionRequired: true };
    const index = { ...producerIndex, lifecycle: 'waiting_for_approval' as const };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
        parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] },
        attempt: '0', logicalInvocationRecordId: index.id, ...(execution ? { execution } : {}) },
    }));
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: 'machine',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async operation => {
        if (operation.operation === 'run-key.census') return plainCensus;
        if (operation.operation === 'delivery.pull') return { runs: [{ run: held, acceptedEnvelope }] };
        if (operation.operation === 'invocations.list') return { invocations: [index], progressEnvelopesByInvocationId: { [index.id]: contentEnvelope } };
        throw new Error(`Unexpected workflow operation: ${operation.operation}`);
      } }, onError: error => { throw error; } });
    const signal = new AbortController().signal;
    const taken = await port.take(signal);
    if (wakes) expect(taken).toMatchObject({ kind: 'worker_update', update: { wake: 'needs_you' } });
    else expect(taken).toBeNull();
    expect(await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toMatchObject([{ update: { wake: 'needs_you' } }]);
  });

  it.each([
    { resetAtMs: 1_800_000, state: 'failed' as const, attentionRequired: false, lifecycle: 'failed' as const },
    { resetAtMs: null, state: 'failed' as const, attentionRequired: false, lifecycle: 'failed' as const },
    { resetAtMs: 1_800_000, state: 'waiting_for_review' as const, attentionRequired: true, lifecycle: 'waiting_for_review' as const },
  ])('delivers the actual failed leaf issue through sealed progress and the WorkerUpdate reader ($state, reset $resetAtMs)', async ({ resetAtMs, state, attentionRequired, lifecycle }) => {
    const failedRun = { ...run, state, attentionRequired, invocationAttentionRequired: attentionRequired };
    const runtimeIssueV1 = { v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const,
      source: 'usage_limit' as const, code: 'usage_limit', occurredAt: 1000,
      usageLimit: { v: 1 as const, resetAtMs, retryAfterMs: null, quotaScope: 'provider' as const, recoverability: 'wait' as const } };
    const index = { ...producerIndex, lifecycle };
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: index.id, sequence: index.sequence,
        parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] },
        attempt: '0', logicalInvocationRecordId: index.id,
        reason: { code: 'usage_limit', message: 'Quota exhausted', runtimeIssueV1 } },
    }));
    const port = createWorkflowOriginContextInputPort({ ...dispatchBoundary, accountId, originSessionId: 'origin', machineId: 'machine',
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async operation => {
        if (operation.operation === 'run-key.census') return plainCensus;
        if (operation.operation === 'delivery.pull') return { runs: [{ run: failedRun, acceptedEnvelope }] };
        if (operation.operation === 'get') return { run: failedRun, acceptedEnvelope };
        if (operation.operation === 'invocations.list') return Array.isArray(operation.lifecycles) && operation.lifecycles.includes(lifecycle)
          ? { invocations: [index], progressEnvelopesByInvocationId: { [index.id]: contentEnvelope } }
          : { invocations: [], progressEnvelopesByInvocationId: {} };
        throw new Error(`Unexpected workflow operation: ${operation.operation}`);
      } }, onError: error => { throw error; } });
    const input = await port.take(new AbortController().signal);
    expect(input).toMatchObject({ kind: 'worker_update', update: { workerKind: 'workflow_run', ownerState: state,
      runtimeIssueV1, transcriptPointer: { kind: 'workflow_run', runId, invocationRecordId: index.id } } });
  });

  it.each([
    { dispatched: true, ceiling: 'default' as const, sourceAuthority: undefined },
    { dispatched: false, ceiling: 'read-only' as const, sourceAuthority: undefined },
    { dispatched: false, ceiling: 'default' as const, sourceAuthority: {
      mediatorPluginId: 'happier.channels', sourceRef: 'own-channel', sourceRevisionOrEpoch: 'revision-1', remoteApprovalMaxScope: 'request' as const,
    } },
  ])('uses the positive host fact, not publisher custody, for restart and same-identity Resume (dispatched: $dispatched, ceiling: $ceiling)', async ({ dispatched, ceiling, sourceAuthority }) => {
    const rootId = 'root';
    const invocationId = 'step';
    const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: invocationId });
    const makeRow = (id: string, root: boolean) => {
      const index = { id, runId, sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0',
        lifecycle: root ? 'running' : 'admitting', contentRevision: '0', createdAt: run.createdAt, updatedAt: run.updatedAt };
      const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
          sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'step',
          invocationPath: { blockId: root ? '$root' : 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: id,
          ...(!root ? { input: { document: { text: 'Committed input', references: [], attachments: [] }, input: [],
            renderedText: 'Frozen role instructions\n\nCommitted input\n\nFrozen result contract' },
            resultContract: { kind: 'text' }, execution: { kind: 'session', sessionId: 'origin', localInputId } } : {}),
        },
      }));
      return { index, contentEnvelope };
    };
    const row = makeRow(invocationId, false);
    const opened = openWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope: parseWorkflowStoredContentEnvelopeV1(acceptedEnvelope) });
    if (opened.kind !== 'available') throw new Error('expected accepted snapshot');
    const inputEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: { ...opened.content,
        authorization: { ...opened.content.authorization, admittedPermissionCeiling: ceiling, ...(sourceAuthority ? { sourceAuthority } : {}) } } }));
    const restored: string[] = [];
    let dispatchReads = 0;
    const port = createWorkflowOriginContextInputPort({ accountId, originSessionId: 'origin', machineId: 'machine',
      readDispatchFact: async () => { dispatchReads++; return dispatched ? 'dispatched' : 'not_dispatched'; },
      onDispatchedInput: (input) => { restored.push(input.localInputId); },
      resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
      storage: { execute: async (operation) => {
        if (operation.operation === 'run-key.census') return plainCensus;
        if (operation.operation === 'delivery.pull') return { runs: [{ run: { ...run, state: 'running', originDeliveryAckRevision: null },
          acceptedEnvelope: inputEnvelope, resultEnvelope: null, checkpointEnvelope: null, invocations: [], hasOriginInputCandidates: true }] };
        if (operation.operation === 'invocations.list') return {
          invocations: [row.index], progressEnvelopesByInvocationId: { [invocationId]: row.contentEnvelope },
        };
        if (operation.operation === 'invocations.get') return { invocation: operation.invocationId === rootId ? makeRow(rootId, true) : row };
        throw new Error('unexpected producer mutation');
      } }, onError: (error) => { throw error; },
    });
    const signal = new AbortController().signal;
    if (dispatched) {
      expect(await port.take(signal)).toBeNull();
      expect(restored).toContain(localInputId);
      // A positive host dispatch settles this offer. Later native-boundary
      // probes must not retain it as outstanding work or read its history again.
      expect(await port.isWorkflowStepDeliverable!({ localInputId })).toBe(false);
      expect(await port.isWorkflowStepDeliverable!({ localInputId })).toBe(false);
      expect(dispatchReads).toBe(1);
      expect(restored).toEqual([localInputId]);
    } else {
      const input = await port.take(signal);
      expect(input).toMatchObject({ kind: 'workflow_step', localInputId,
        text: 'Frozen role instructions\n\nCommitted input\n\nFrozen result contract' });
      expect(input?.kind === 'workflow_step'
        ? SessionInputCausalPermissionAuthorityV1Schema.parse(input.causalPermissionAuthority) : null)
        .toEqual({ kind: 'admittedSessionInputV1', admittedPermissionCeiling: ceiling,
          ...(sourceAuthority ? { sourceAuthority: { kind: 'mediatedExternal', ...sourceAuthority, admittedPermissionCeiling: ceiling } } : {}) });
      // RPC withdrawal is decided by the origin admission owner, not this pull adapter.
      // After its producer reoffers the same physical invocation, no second custody set may hide it.
      expect(await port.take(signal)).toMatchObject({ kind: 'workflow_step', localInputId });
      expect(restored).toEqual([]);
    }
  });

  it.each(['available', 'protected-host', 'successor', 'successor-plain-session', 'successor-missing-envelope', 'successor-wrong-envelope', 'successor-for-wrong-origin', 'wrong-account', 'missing', 'wrong-run', 'made-from-public-key'] as const)('opens only the census-bound Run key for an E2EE origin (%s)', async (keyState) => {
    const contentRoot = randomBytes(32);
    const publicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: randomBytes(32), contentRoot } });
    const encryption = { kind: 'available' as const, material,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      witness: { mode: 'e2ee' as const, version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) } };
    const prepared = await prepareWorkflowRunDataKeyV1(keyState === 'made-from-public-key' ? { accountId, randomBytes,
      targetAccountRecipient: { recipientAccountId: accountId, publicKey, bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) },
    } : { accountId, encryption, randomBytes, census: {
      ...plainCensus, encryptionMode: 'e2ee', ownerAccountCurrentness: encryption.witness,
      ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(publicKey), bindingFingerprint: computeContentPublicKeyFingerprint(publicKey) },
    } });
    if (prepared.runCrypto.mode !== 'e2ee') throw new Error('expected E2EE workflow run crypto');
    const runCrypto = prepared.runCrypto;
    const ownerEnvelope = prepared.recipientKeyEnvelopes[0]!.encryptedDataKey;
    const census: WorkflowRunRecipientCensusResponseV1 = { ...plainCensus,
      runId: keyState === 'wrong-run' ? 'another-run' : runId,
      encryptionMode: 'e2ee', ownerAccountCurrentness: encryption.witness,
      dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: keyState === 'missing' ? null : ownerEnvelope };
    const sealAccepted = (id: string, originSessionId: string) => sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...runCrypto, randomBytes,
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: id },
      acceptedSnapshot: { ...frozen, definition, source: { kind: 'inline' },
        inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' }, workDepth: 1,
        resultDelivery: { kind: 'originating_session', originSessionId } } });
    const accepted = sealAccepted(runId, 'origin');
    const locallyOriginatedId = 'locally-originated';
    const final = sealWorkflowFinalResultStoredEnvelopeV1({ ...prepared.runCrypto, randomBytes,
      binding: { v: 1, purpose: 'final_result', accountId, runId },
      finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Run-key protected result' },
        producerInvocation: { recordId: 'producer' } } });
    const producer = sealWorkflowProgressStoredEnvelopeV1({ ...prepared.runCrypto, randomBytes,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: 'producer',
        sequence: '1', parentRecordId: 'root', memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'work', scope: [] },
        attempt: '0', logicalInvocationRecordId: 'producer', result: 'Run-key protected result' } });
    const errors: unknown[] = [];
    const operations: string[] = [];
    const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: 'step' });
    const stepIndex = { ...producerIndex, id: 'step', lifecycle: 'admitting' };
    const stepInput = { document: { text: 'Authored input', references: [], attachments: [] }, input: [],
      renderedText: 'Frozen protected input', turnPurpose: 'improve_fix' as const };
    const stepEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      ...prepared.runCrypto, randomBytes,
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: stepIndex.id,
        sequence: stepIndex.sequence, parentRecordId: stepIndex.parentRecordId, memberOrdinal: stepIndex.memberOrdinal, attempt: stepIndex.attempt },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: 'step',
        invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: stepIndex.id,
        input: stepInput,
        resultContract: { kind: 'text' }, execution: { kind: 'session', sessionId: 'origin', localInputId },
      },
    }));
    let stepPending = keyState === 'protected-host' || keyState === 'wrong-account';
    let acknowledgedRevision = 0;
    const successor = keyState.startsWith('successor');
    const recipientEnvelope = successor && keyState !== 'successor-missing-envelope'
      ? serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
        ...prepared.runCrypto, randomBytes,
        binding: { v: 1, purpose: 'result_recipient', accountId, runId },
        recipientSessionId: keyState === 'successor-wrong-envelope' ? 'other-successor' : 'successor',
      }))
      : undefined;
    let reportedOriginSessionId = keyState === 'successor-for-wrong-origin' ? 'different-origin' : 'origin';
    const finishedAt = '2026-09-30T00:01:00.000Z';
    const plainSession = keyState === 'successor-plain-session';
    let corruptAccepted = false;
    const ownerOptions = { accountId: keyState === 'wrong-account' ? 'another-account' : accountId,
      originSessionId: successor ? 'successor' : 'origin', machineId: successor ? 'successor-machine' : 'machine',
      sessionEncryptionMode: plainSession ? 'plain' as const : 'e2ee' as const,
      ...(keyState === 'protected-host' ? { isCurrent: async () => true } : {}),
      resolveEncryption: async () => encryption,
      // Only the storage network boundary is replaced; recipient-key opening and all codecs are real.
      storage: { execute: async (operation: import('@/daemon/workflows/workflowRunStorageClient').WorkflowRunStorageOperation) => {
        operations.push(operation.operation);
        if (operation.operation === 'run-key.census') {
          return operation.runId === locallyOriginatedId ? { ...census, runId: locallyOriginatedId } : census;
        }
        if (operation.operation === 'delivery.pull' || operation.operation === 'get') {
          const snapshot = {
            run: stepPending ? { ...run, state: 'running', originDeliveryAckRevision: null }
              : { ...run, finishedAt, origin: { kind: 'direct', originSessionId: reportedOriginSessionId }, originDeliveryAckRevision: acknowledgedRevision },
            acceptedEnvelope: corruptAccepted ? null : serializeWorkflowStoredContentEnvelopeV1(accepted),
            resultEnvelope: stepPending ? null : serializeWorkflowStoredContentEnvelopeV1(final),
            hasOriginInputCandidates: stepPending,
            ...(successor && operation.operation === 'delivery.pull' ? { recipientSessionId: 'successor', recipientEnvelope } : {}),
          };
          if (operation.operation === 'get') return snapshot;
          if (!plainSession) return { runs: [snapshot] };
          return { runs: [snapshot, {
            run: { ...run, id: locallyOriginatedId, state: 'failed', finishedAt,
              origin: { kind: 'direct', originSessionId: 'successor' }, originDeliveryAckRevision: 0 },
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealAccepted(locallyOriginatedId, 'successor')),
          }] };
        }
        if (operation.operation === 'invocations.list' && operation.runId === locallyOriginatedId) {
          return { invocations: [], progressEnvelopesByInvocationId: {} };
        }
        if (operation.operation === 'invocations.list') return { invocations: [stepIndex],
          progressEnvelopesByInvocationId: { [stepIndex.id]: stepEnvelope } };
        if (operation.operation === 'invocations.current' || (operation.operation === 'invocations.get' && operation.invocationId === stepIndex.id)) {
          return { invocation: { index: stepIndex, contentEnvelope: stepEnvelope } };
        }
        if (operation.operation === 'invocations.get') return { invocation: { index: producerIndex,
          contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(producer) } };
        if (operation.operation === 'delivery.ack' && operation.runId === runId) {
          if (typeof operation.revision !== 'number') throw new Error('Expected a numeric delivery acknowledgement revision');
          acknowledgedRevision = operation.revision;
          return { acknowledgedRevision };
        }
        throw new Error('unexpected origin mutation');
       } }, onError: (error: unknown) => { errors.push(error); } };
    const owner = createWorkflowOriginDeliveryReader(ownerOptions);
    const hostAccountReads: string[] = [];
    const inaccessibleAccountStorage = { execute: async (operation: import('@/daemon/workflows/workflowRunStorageClient').WorkflowRunStorageOperation) => {
      hostAccountReads.push(operation.operation);
      throw new Error('protected Session cannot access Account Workflow storage');
    } };
    const port = createWorkflowOriginContextInputPort({
      ...dispatchBoundary,
      ...ownerOptions,
      ...(keyState === 'protected-host' ? {
        resolveEncryption: async () => ({ kind: 'retry' as const, witness: encryption.witness }),
        storage: inaccessibleAccountStorage,
        admittedOwner: {
          ...owner,
          readPage: async (cursor, signal) => {
            const page = await owner.readPage(cursor, signal);
            const transferred = WorkflowOriginDaemonResultSchema.parse({ kind: 'page', ...page });
            if (transferred.kind !== 'page') throw new Error('expected daemon delivery page');
            return transferred;
          },
        },
      } : {}),
    });
    const signal = new AbortController().signal;
    if (plainSession) {
      for (const invalidSnapshot of [false, true]) {
        corruptAccepted = invalidSnapshot;
        errors.length = 0;
        const page = await owner.readPage(undefined, signal);
        expect(page.incomplete).toBe(true);
        expect(page.workers.map(worker => worker.update.transcriptPointer)).toEqual([
          { kind: 'workflow_run', runId: locallyOriginatedId },
        ]);
        expect(errors).toEqual([expect.objectContaining({ message: 'workflow_delivery_binding_mismatch' })]);
      }
      return;
    }
    if (keyState === 'wrong-account') {
      expect(await port.take(signal)).toBeNull();
      expect(errors).toEqual([expect.objectContaining({ message: 'workflow_delivery_binding_mismatch' })]);
      expect(operations).toEqual(['delivery.pull', 'run-key.census']);
      return;
    }
    if (keyState === 'protected-host') {
      const step = await port.take(signal);
      expect(errors).toEqual([]);
      expect(step).toMatchObject({ kind: 'workflow_step', localInputId, text: 'Frozen protected input' });
      if (step?.kind !== 'workflow_step') throw new Error('expected correction input');
      expect(stampTurnFacts({ sessionWorkDepth: 0, hostContextOnly: true,
        workflowInvocation: step.workflowInvocation, workflowWorkDepth: step.workDepth })).toMatchObject({
        initiator: 'workflow', workflowInvocation: { runId, invocationRecordId: stepIndex.id, turnPurpose: 'improve_fix' },
      });
      expect(await port.isWorkflowStepDeliverable({ localInputId })).toBe(true);
      stepPending = false;
    }
    const input = (await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 }))[0] ?? null;
    if (keyState === 'available' || keyState === 'protected-host' || keyState === 'successor') {
      expect(input).toMatchObject({ update: { result: 'Run-key protected result',
        ...(successor ? { meantFor: { kind: 'session', sessionId: 'origin' } } : {}),
      } });
      expect(hostAccountReads).toEqual([]);
      if (!input) throw new Error('expected current encrypted result');
      expect(await input.recheckAdmission(signal)).toBe(true);
      if (keyState === 'protected-host') {
        expect(input.finishedAtMs).toBe(Date.parse(finishedAt));
        reportedOriginSessionId = 'another-session-owned-by-the-same-account';
        await expect(input.recheckAdmission(signal)).rejects.toThrow('workflow_delivery_binding_mismatch');
        expect(acknowledgedRevision).toBe(0);
        reportedOriginSessionId = 'origin';
        input.acknowledgeAccepted();
        expect(await port.prepareWorkerUpdates!({ signal, maxUtf8Bytes: 65536 })).toEqual([]);
        expect(acknowledgedRevision).toBe(run.revision);
        expect(hostAccountReads).toEqual([]);
      }
      expect(errors).toEqual([]);
    } else {
      expect(input).toBeNull();
      expect(errors).toHaveLength(1);
      if (successor) {
        expect(errors).toEqual([expect.objectContaining({ message: 'workflow_delivery_binding_mismatch' })]);
      }
      expect(operations).not.toContain('invocations.get');
    }
    expect(operations.filter(operation => operation === 'delivery.ack')).toHaveLength(keyState === 'protected-host' ? 1 : 0);
  });
});
