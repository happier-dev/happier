import { openAutomationRunFailureDetailStoredEnvelopeV1, parseAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSessionAttachmentDescriptorsV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { createComposerMediaStageStore } from '@/transfers/staging/composerMediaStageStore';
import { startAutomationWorker } from './automationWorker';
import fastify from 'fastify';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { io } from 'socket.io-client';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1 } from '@/api/apiMachine';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { createActionExecutor, resolveSessionSpawnCreationIdentity } from '@happier-dev/protocol/actions';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { configuration } from '@/configuration';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  type AutomationComposerPayloadV1,
  sealAutomationComposerTemplateV1,
} from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';

import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { executeClaimedRun } from './automationRunExecutor';
import type { AutomationV3ClaimedRun, AutomationV3ClaimedRunPayload } from './automationTypes';

vi.mock('socket.io-client', async importOriginal => {
  const actual = await importOriginal<typeof import('socket.io-client')>();
  return { ...actual, io: vi.fn(actual.io) };
});

const sessionId = 'c333333333333333333333333';
const otherSessionId = 'c444444444444444444444444';
const machineId = 'machine-1';
const accountId = 'scheduled-author';
const credentials = { token: `test.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null };
const witness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
const encryption = { kind: 'available', witness } as const;
const message = {
  kind: 'message', sessionId, text: 'Send {{this}} when ready',
  meta: { sentFrom: 'web', source: 'ui', displayText: 'Send this when ready', permissionMode: 'default' },
} satisfies AutomationComposerPayloadV1;
const sessionStart = {
  kind: 'sessionStart', destination: 'newSession',
  input: { directory: { kind: 'path', path: '/workspace' }, initialInput: { text: 'First prompt' } },
} satisfies AutomationComposerPayloadV1;

function claim(
  composer: AutomationComposerPayloadV1,
  scopeSessionId: string | null,
  attempt = 1,
  runId = 'run-1',
  cause: AutomationV3ClaimedRun['cause'] = { kind: 'manual', invokedAt: 100 },
) {
  return {
    protocol: 'v3', accountCurrentness: witness,
    automation: { id: 'automation-1', name: 'Scheduled item', enabled: true, scopeSessionId },
    run: { id: runId, automationId: 'automation-1', attempt, revision: 1, recipeKind: 'composer-v1',
      leaseExpiresAt: Date.now() + 120_000, triggerId: cause.kind === 'trigger' ? cause.triggerId : null, cause,
      resultDelivery: { kind: 'none' }, executionInputEnvelope: JSON.stringify({
        v: 1, templateVersion: 1, assignmentMachineIds: [machineId], triggerEvidence: null,
        target: { kind: composer.kind === 'message' ? 'composerMessage' : 'composerSessionStart' },
        template: sealAutomationComposerTemplateV1({ composer, encryption, randomBytes: n => new Uint8Array(n) }),
      }) },
  } satisfies AutomationV3ClaimedRunPayload;
}

function claimClient() {
  return {
    heartbeatRun: vi.fn(),
    startRun: vi.fn<NonNullable<Parameters<typeof executeClaimedRun>[0]['claimClient']['startRun']>>(async () => witness),
    succeedRun: vi.fn<NonNullable<Parameters<typeof executeClaimedRun>[0]['claimClient']['succeedRun']>>(async () => {}),
    failRun: vi.fn<Parameters<typeof executeClaimedRun>[0]['claimClient']['failRun']>(async () => {}),
  };
}

function execute(
  claimed: AutomationV3ClaimedRunPayload,
  client: ReturnType<typeof claimClient>,
  options: Partial<Parameters<typeof executeClaimedRun>[0]> = {},
) {
  return executeClaimedRun({
    claimed, machineId, heartbeatMs: 60_000, leaseDurationMs: 120_000,
    claimClient: client, credentials,
    resolveAutomationAccountEncryption: async () => encryption, ...options,
  });
}

async function withPendingHome(run: (fixture: {
  pending: Map<string, unknown>;
  writes: string[];
  reads: string[];
  setReadFailure(failure: 'unavailable' | 'malformed row'): void;
  setWriteResponse(response: 'wrong id' | 'archived'): void;
  setTranscript(): void;
  onWrite(callback: () => void): void;
  setBirthLookup(callback: (tag: string) => boolean): void;
  setBirthLookupUnavailable(): void;
}) => Promise<void>) {
  const home = fastify();
  const pending = new Map<string, unknown>();
  const writes: string[] = [];
  const reads: string[] = [];
  let readFailure: 'unavailable' | 'malformed row' | undefined;
  let writeResponse: 'wrong id' | 'archived' | undefined;
  let transcript = false;
  let afterWrite: (() => void) | undefined;
  let birthLookup: (tag: string) => boolean = () => false;
  let birthLookupUnavailable = false;
  home.post<{ Body: { tags: [string] } }>('/v2/sessions/lookup-by-tags', async (request, reply) => {
    expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
    if (birthLookupUnavailable) return reply.code(503).send({ error: 'unavailable' });
    const [tag] = request.body.tags;
    return { sessions: birthLookup(tag) ? [createSessionRecordFixture({
      id: sessionId, tag, active: true, encryptionMode: 'plain', dataEncryptionKey: null,
    })] : [] };
  });
  const path = `/v2/sessions/${sessionId}`;
  home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
  home.get(`${path}`, async () => ({ session: createSessionRecordFixture({
    id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null,
    metadata: JSON.stringify({ machineId, path: '/work', permissionMode: 'yolo' }),
  }) }));
  home.get(`${path}/pending`, async (request, reply) => {
    expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
    reads.push('pending');
    if (readFailure === 'unavailable') return reply.code(503).send({ error: 'unavailable' });
    if (readFailure === 'malformed row') return { pending: [{ content: pending.get('automation-run:run-1') }] };
    return { pending: transcript ? [] : Array.from(pending, ([localId, content]) => ({ localId, content })) };
  });
  home.get<{ Params: { localId: string } }>(`${path}/messages/by-local-id/:localId`, async (request, reply) => {
    reads.push('transcript');
    const { localId } = request.params;
    if (!transcript || !pending.has(localId)) return reply.code(404).send({ error: 'Message not found' });
    return { message: { id: 'message-1', localId, seq: 1, createdAt: 1, updatedAt: 1, sidechainId: null,
      messageRole: 'user', content: pending.get(localId) } };
  });
  home.post<{ Body: { localId: string; content: unknown } }>(`${path}/pending`, async (request, reply) => {
    expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
    expect(request.body).toMatchObject({ messageRole: 'user', requestedAction: { v: 1, kind: 'enqueue' } });
    const { localId, content } = request.body;
    writes.push(localId);
    if (writeResponse === 'archived') return reply.code(400).send({ error: 'invalid-params', code: 'session_input_archived' });
    const didWrite = !pending.has(localId);
    if (didWrite) pending.set(localId, content);
    afterWrite?.();
    return { didWrite, pending: { localId: writeResponse === 'wrong id' ? 'different-input' : localId } };
  });
  const origin = await home.listen({ host: '127.0.0.1', port: 0 });
  try {
    await runWithServerHttpBaseUrl(origin, () => run({
      pending, writes, reads, setReadFailure: failure => { readFailure = failure; },
      setWriteResponse: response => { writeResponse = response; }, setTranscript: () => { transcript = true; },
      onWrite: callback => { afterWrite = callback; },
      setBirthLookup: callback => { birthLookup = callback; },
      setBirthLookupUnavailable: () => { birthLookupUnavailable = true; },
    }));
  } finally {
    await home.close();
  }
}

describe('scheduled composer Run delivery', () => {
  it.each([false, true])('recovers a write interrupted before settlement (committed to transcript=%s)', async committed => {
    await withPendingHome(async ({ pending, writes, reads, onWrite, setTranscript }) => {
      const firstProcess = new AbortController();
      const first = claimClient();
      onWrite(() => firstProcess.abort());
      expect(await execute(claim(message, sessionId), first, { signal: firstProcess.signal }))
        .toEqual({ custodySettled: false });
      expect(first.succeedRun).not.toHaveBeenCalled();
      expect(pending.size).toBe(1);

      if (committed) setTranscript();
      const restarted = claimClient();
      expect(await execute(claim(message, sessionId, 2), restarted)).toEqual({ custodySettled: true });
      expect(restarted.succeedRun).toHaveBeenCalledOnce();
      expect(reads).toEqual(committed ? ['pending', 'transcript'] : ['pending']);
      expect(writes).toHaveLength(1);
      expect(Array.from(pending.values())).toEqual([{ t: 'plain', v: {
        role: 'user', content: { type: 'text', text: message.text }, meta: message.meta,
      } }]);
    });
  });

  it.each(['unavailable', 'malformed row'] as const)('leaves recovery open when the Pending answer is %s', async failure => {
    await withPendingHome(async ({ setReadFailure, writes }) => {
      const client = claimClient();
      setReadFailure(failure);
      expect(await execute(claim(message, sessionId, 2), client)).toEqual({ custodySettled: false });
      expect(client.succeedRun).not.toHaveBeenCalled();
      expect(client.failRun).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
    });
  });

  it('leaves a Run open when reading earlier keys fails and delivers it on its next claim', async () => {
    const earlierRoot = new Uint8Array(32).fill(7);
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    const withRoot = (contentRoot: Uint8Array, version: number) => ({
      kind: 'available' as const, witness: { mode: 'e2ee' as const, version, contentKeyFingerprint: `key-${version}` },
      material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot } }),
      writePolicy,
    });
    const current = withRoot(new Uint8Array(32).fill(8), 3);
    const template = sealAutomationComposerTemplateV1({
      composer: sessionStart, encryption: withRoot(earlierRoot, 2), randomBytes: n => new Uint8Array(n).fill(5),
    });
    const readPredecessorHistory = vi.fn(async () => ({
      legacyContentKey: new Uint8Array(32), predecessorContentRoots: [earlierRoot.slice()],
    })).mockRejectedValueOnce(new Error('Home unavailable'));
    const spawn = vi.fn(async () => ({ ok: true as const, result: {
      type: 'success', disposition: 'created', sessionId, executionTarget: { serverId: 'home', machineId },
      organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: 'first-input' },
    } }));
    const attempt = (number: number) => {
      const base = claim(sessionStart, null, number);
      return { ...base, accountCurrentness: current.witness, run: { ...base.run,
        executionInputEnvelope: JSON.stringify({ ...JSON.parse(base.run.executionInputEnvelope), template }),
      } };
    };
    const options = { actionExecutor: { execute: spawn },
      resolveAutomationAccountEncryption: async () => ({ ...current, readPredecessorHistory }) };
    const first = claimClient();
    expect(await execute(attempt(1), first, options)).toEqual({ custodySettled: false });
    expect(first.startRun).not.toHaveBeenCalled();
    expect(first.failRun).not.toHaveBeenCalled();
    expect(first.succeedRun).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();

    const next = { ...claimClient(), startRun: vi.fn(async () => current.witness) };
    await withPendingHome(async () => {
      expect(await execute(attempt(2), next, options)).toEqual({ custodySettled: true });
    });
    expect(next.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ attempt: 2, producedSessionId: sessionId }));
    expect(next.failRun).not.toHaveBeenCalled();
    expect(readPredecessorHistory).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenCalledWith(SESSION_SPAWN_NEW_ACTION_ID_V1, expect.objectContaining(sessionStart.input), expect.anything());
  });

  it('leaves the Run open when the Pending acknowledgement names a different input', async () => {
    await withPendingHome(async ({ setWriteResponse, writes }) => {
      const client = claimClient();
      setWriteResponse('wrong id');
      expect(await execute(claim(message, sessionId), client)).toEqual({ custodySettled: false });
      expect(client.succeedRun).not.toHaveBeenCalled();
      expect(client.failRun).not.toHaveBeenCalled();
      expect(writes).toEqual(['automation-run:run-1']);
    });
  });

  it('settles an archived Pending refusal with its code and no private detail', async () => {
    await withPendingHome(async ({ setWriteResponse, pending }) => {
      const client = claimClient();
      setWriteResponse('archived');
      expect(await execute(claim(message, sessionId), client)).toEqual({ custodySettled: true });
      expect(client.failRun).toHaveBeenCalledWith(expect.objectContaining({
        errorCode: 'session_input_archived', errorDetailEnvelope: null,
      }));
      expect(pending.size).toBe(0);
    });
  });

  it('sends a missing recovered message with the rescheduled instant even after that instant has passed', async () => {
    await withPendingHome(async ({ pending, reads, writes }) => {
      const client = claimClient();
      const scheduledSend = { scheduledAt: Date.UTC(2026, 11, 29, 8), timezone: 'Europe/Amsterdam' };
      const sealedMeta = { ...message.meta, scheduledSend: { ...scheduledSend, scheduledAt: Date.UTC(2026, 11, 28, 8) } };
      const cause = AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerId: 'schedule-1', triggerRevision: 2, triggerKind: 'schedule',
        occurrenceKey: deriveAutomationOccurrenceKeyV1({
          triggerId: 'schedule-1', evidence: { v: 1, kind: 'schedule', scheduledFor: scheduledSend.scheduledAt },
        }),
        occurredAt: scheduledSend.scheduledAt,
        evidence: { scheduledFor: scheduledSend.scheduledAt },
      });
      await execute(claim({ ...message, meta: sealedMeta }, sessionId, 2, 'run-1', cause), client);
      expect(reads).toEqual(['pending', 'transcript']);
      expect(writes).toEqual(['automation-run:run-1']);
      expect(client.succeedRun).toHaveBeenCalledOnce();
      expect(pending.get(writes[0])).toEqual({ t: 'plain', v: {
        role: 'user', content: { type: 'text', text: message.text }, meta: { ...message.meta, scheduledSend },
      } });
    });
  });

  it('queues two separate occurrences while the same Session is busy', async () => {
    await withPendingHome(async ({ pending, writes }) => {
      const first = claimClient();
      const second = claimClient();
      await Promise.all([
        execute(claim(message, sessionId), first),
        execute(claim({ ...message, text: 'Another scheduled message' }, sessionId, 1, 'run-2'), second),
      ]);
      expect(first.succeedRun).toHaveBeenCalledOnce();
      expect(second.succeedRun).toHaveBeenCalledOnce();
      expect(pending.size).toBe(2);
      expect(writes).toHaveLength(2);
    });
  });

  it.each([message, sessionStart])('refuses a sealed $kind when the claimed scope points at a different Session', async composer => {
    await withPendingHome(async ({ writes }) => {
      const client = claimClient();
      await execute(claim(composer, otherSessionId), client);
      expect(client.startRun).not.toHaveBeenCalled();
      expect(client.succeedRun).not.toHaveBeenCalled();
      expect(client.failRun).toHaveBeenCalledWith(expect.objectContaining({
        errorCode: 'invalid_template', errorDetailEnvelope: null,
      }));
      expect(writes).toEqual([]);
    });
  });

  it.each(['accepted', 'Action refused', 'start refused', 'pending'] as const)('settles a resumed start after birth beat interruption (%s)', async outcome => {
    const births = new Map<string, string>();
    const inputs: string[] = [];
    const firstProcess = new AbortController();
    const executeAction = vi.fn(async (_id: string, input: unknown, context?: ActionExecutorContext) => {
      expect(_id).toBe(SESSION_SPAWN_NEW_ACTION_ID_V1);
      expect(input).toMatchObject(sessionStart.input);
      if (!input || typeof input !== 'object' || !context) throw new Error('Session Start input and caller are required');
      const identity = resolveSessionSpawnCreationIdentity({ ...input }, context);
      expect(identity).not.toBeNull();
      if (!identity) throw new Error('Session Start creation identity is required');
      expect(context.actionRequestId).toBe(identity.creationKey);
      expect(context.actionCaller).toEqual({
        kind: 'automationRun', runId: 'run-1', automationId: 'automation-1',
        cause: { kind: 'manual', invokedAt: 100 },
      });
      if (!births.has(identity.sessionCreationTag)) {
        births.set(identity.sessionCreationTag, sessionId);
        firstProcess.abort();
        return { ok: true as const, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId } };
      }
      expect(context.resumeActionRequest).toBe(true);
      if (outcome === 'Action refused') return { ok: false as const, errorCode: 'target_unavailable', error: 'Agent unavailable' };
      if (outcome === 'start refused') return { ok: true as const, result: {
        type: 'error', code: 'target_unavailable', retryable: false,
      } };
      if (outcome === 'pending') return { ok: true as const, result: {
        type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId,
      } };
      inputs.push(sessionStart.input.initialInput.text);
      return { ok: true as const, result: { type: 'success', disposition: 'rejoined', sessionId,
        executionTarget: { serverId: 'home', machineId }, organizationPlacement: { sectionId: null, tagIds: [] },
        initialInput: { status: 'accepted', localId: 'first-input' } } };
    });
    const actionExecutor = { execute: executeAction };
    const first = claimClient();
    expect(await execute(claim(sessionStart, null), first, { signal: firstProcess.signal, actionExecutor }))
      .toEqual({ custodySettled: false });
    expect(first.failRun).not.toHaveBeenCalled();
    expect(first.succeedRun).not.toHaveBeenCalled();
    const restarted = claimClient();
    await withPendingHome(async ({ setBirthLookup }) => {
      setBirthLookup(tag => births.has(tag));
      const claimed = claim(sessionStart, null, 2);
      expect(await execute({ ...claimed, run: { ...claimed.run, composerBirthRecoveryOnly: true } }, restarted, { actionExecutor }))
        .toEqual({ custodySettled: outcome !== 'pending' });
    });
    expect(births.size).toBe(1);
    expect(executeAction).toHaveBeenCalledTimes(2);
    if (outcome === 'accepted') {
      expect(inputs).toEqual(['First prompt']);
      expect(restarted.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ producedSessionId: sessionId }));
      expect(restarted.failRun).not.toHaveBeenCalled();
    } else {
      expect(inputs).toEqual([]);
      expect(restarted.succeedRun).not.toHaveBeenCalled();
      if (outcome === 'pending') {
        expect(restarted.failRun).not.toHaveBeenCalled();
      } else {
        expect(restarted.failRun).toHaveBeenCalledWith(expect.objectContaining({
          attempt: 2, errorCode: 'target_unavailable', producedSessionId: sessionId,
        }));
      }
    }
  });

  it.each([false, true])('holds a late reclaim before birth (lookup unavailable=%s)', async unavailable => {
    await withPendingHome(async ({ setBirthLookupUnavailable }) => {
      if (unavailable) setBirthLookupUnavailable();
      const spawn = vi.fn(async () => ({ ok: true as const, result: {
        type: 'success', disposition: 'created', sessionId, executionTarget: { serverId: 'home', machineId },
        organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'accepted', localId: 'first-input' },
      } }));
      const actionExecutor = { execute: spawn };
      const client = claimClient();
      const claimed = claim(sessionStart, null, 2);
      const late = { ...claimed, run: { ...claimed.run, composerBirthRecoveryOnly: true as const } };
      expect(await execute(late, client, { actionExecutor })).toEqual({ custodySettled: !unavailable });
      expect(spawn).not.toHaveBeenCalled();
      expect(client.succeedRun).not.toHaveBeenCalled();
      if (unavailable) {
        expect(client.failRun).not.toHaveBeenCalled();
      } else {
        expect(client.failRun).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'schedule_time_passed' }));
        const pressed = claimClient();
        await execute(claim(sessionStart, null, 1, 'pressed-run'), pressed, { actionExecutor });
        expect(spawn).toHaveBeenCalledOnce();
        expect(pressed.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ producedSessionId: sessionId }));
      }
    });
  });

  it('passes through the first-input refusal code without private detail', async () => {
    const client = claimClient();
    const spawn = vi.fn(async () => ({ ok: true as const, result: {
      type: 'success', disposition: 'created', sessionId, executionTarget: { serverId: 'home', machineId },
      organizationPlacement: { sectionId: null, tagIds: [] },
      initialInput: { status: 'rejected', code: 'session_input_archived' },
    } }));
    await execute(claim(sessionStart, null), client, { actionExecutor: { execute: spawn } });
    expect(spawn).toHaveBeenCalledOnce();
    expect(client.failRun).toHaveBeenCalledWith(expect.objectContaining({
      errorCode: 'session_input_archived', errorDetailEnvelope: null,
    }));
  });

  const scheduledTarget = { serverId: 'home', machineId };
  const unset = { value: null, updatedAtMs: 1 };
  const newSessionPageInput = {
    executionTarget: scheduledTarget, directory: { kind: 'path', path: '/workspace' },
    organizationPlacement: { sectionId: null, tagIds: [] as string[] },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    permissionMode: 'default',
    configuration: { mode: unset, model: unset, permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {} },
    capabilitySelection: {}, transcriptStorage: 'persisted', checkoutCreationDraft: null,
    initialInput: { text: 'Write the watering plan for July.' },
  } as const;
  const sameFolder = { projectFilesSource: { target: scheduledTarget, directory: '/workspace' } } as const;
  it('takes a scheduled start through its admission, folder check and Agent readiness to the spawn on its computer', async () => {
    const target = { serverId: configuration.activeServerId, machineId };
    const scheduled = { kind: 'sessionStart', destination: 'newSession', input: { ...newSessionPageInput, executionTarget: target,
      sessionPlacement: { kind: 'machine', target, projectFilesSource: { target, directory: '/workspace' } } } } satisfies AutomationComposerPayloadV1;
    const { automation, accountCurrentness, run: { resultDelivery: _none, ...run } } = claim(scheduled, null);
    const claimed = { automation, accountCurrentness, run: { ...run, triggerRetired: false } };
    const asked: string[] = [];
    const ended: unknown[] = [];
    let handedOut = false;
    const home = fastify();
    home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain' }));
    home.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
    home.get('/v3/automations/worker/assignments', async () => ({
      assignments: [], settings: { maxActiveRunsPerMachine: 1 }, runLifecycleSources: [],
    }));
    home.post('/v3/automations/runs/claim', async () => {
      if (handedOut) return { run: null, automation: null, accountCurrentness: null };
      handedOut = true;
      return claimed;
    });
    home.post<{ Body: { accountCurrentness: unknown } }>('/v3/automations/runs/:runId/start',
      async request => ({ accountCurrentness: request.body.accountCurrentness, run: {
        id: 'run-1', automationId: 'automation-1', revision: 1, triggerId: null, triggerRetired: false, state: 'running',
        cause: run.cause, dueAt: 100, claimedAt: 100, startedAt: 100, finishedAt: null, claimedByMachineId: machineId,
        leaseExpiresAt: run.leaseExpiresAt, attempt: 1, errorCode: null, producedSessionId: null, executionDispatchState: null,
        executionAttempt: 0, replyHandoffState: 'none', replyHandoffAttempt: 0, replyHandoffDueAt: null, createdAt: 100, updatedAt: 100,
      } }));
    home.post('/v3/automations/runs/:runId/fail', async request => { ended.push(request.body); return {}; });
    home.get('/v1/account/entity-rows/connected-accounts/purposes', async () => ({
      status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } }));
    home.post('/v1/home/governance/get', async () => ({ homeDefaults: null }));
    home.get('/v1/account/profile', async () => ({ id: accountId }));
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    const unanswered: string[] = [];
    home.setNotFoundHandler(async (request, reply) => {
      unanswered.push(`${request.method} ${request.url} ${JSON.stringify(request.body ?? null)}`);
      return reply.code(404).send({ error: 'not_found' });
    });
    home.post('/v2/sessions/lookup-by-tags', async () => ({ sessions: [] }));
    home.get(`/v1/machines/${machineId}`, async () => ({ machine: { id: machineId, active: true,
      installationId: 'installation-1', kind: 'persistent', storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      revokedAt: null, replacedByMachineId: null,
      metadata: encodePlainMachineStoredContent({ host: 'studio', platform: 'linux', happyCliVersion: '0.3.0',
        happyHomeDir: '/home/person/.happier', homeDir: '/home/person' }), metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0, operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: CURRENT_MACHINE_OPERATION_PROTOCOL_CAPABILITIES_V1 } }));
    const agentId = scheduled.input.agentTarget.identity.localId;
    const content = { mode: 'plain' as const };
    const networkIo = vi.mocked(io).getMockImplementation();
    onTestFinished(() => { if (networkIo) vi.mocked(io).mockImplementation(networkIo); });
    bindApiSessionSocketMock(vi.mocked(io), createApiSessionSocketStub({ emitWithAck: async (event, raw) => {
      if (event !== SOCKET_RPC_EVENTS.CALL || !raw || typeof raw !== 'object'
        || !('method' in raw) || typeof raw.method !== 'string' || !('params' in raw)) throw new Error('Unexpected RPC');
      const decoded = await socketRpcCodec.decodeRequestParams(content, raw.params, raw.method);
      const method = raw.method.slice(raw.method.indexOf(':') + 1);
      asked.push(method);
      let result: unknown;
      if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
        result = { ok: true, directory: '/workspace', directoryKind: 'path', directoryCreationRequired: false, checkout: null };
      } else if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
        result = { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
          [agentId]: { id: agentId, title: agentId, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } },
        } } };
      } else if (method === RPC_METHODS.CAPABILITIES_DETECT) {
        result = { protocolVersion: 1, results: { [`cli.${agentId}`]: { ok: true, checkedAt: 1, data: {
          installed: true, version: '1.2.3', latestVersion: '1.2.3', update: { supported: false, command: null },
          signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
          install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
        } } } };
      } else return { ok: false, error: 'stop', errorCode: 'stopped_at_spawn' };
      return { ok: true, result: await socketRpcCodec.encodeResponse(content, result, decoded.callId) };
    } }));
    const origin = await home.listen({ host: '127.0.0.1', port: 0 });
    try {
      await runWithServerHttpBaseUrl(origin, async () => {
        const worker = startAutomationWorker({ token: credentials.token, machineId,
          credentials: { ...credentials, credentialProvenance: 'stored_session' },
          machineAdmissionTransport: async () => { throw new Error('unexpected_message_admission'); } });
        try {
          await worker.resume();
          await vi.waitFor(() => expect(asked, JSON.stringify({ ended, unanswered })).toEqual(expect.arrayContaining([
            RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT,
            RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
            RPC_METHODS.SPAWN_HAPPY_SESSION,
          ])), { timeout: 8_000 });
        } finally { worker.stop(); }
      });
    } finally { await home.close(); }
  });

  it.each([
    { files: 'the same folder', placement: sameFolder },
    { files: 'files copied from another computer',
      placement: { projectFilesSource: { target: { serverId: 'home', machineId: 'source-machine' }, directory: '/workspace' } } },
    { files: 'a Git clone', placement: { ...sameFolder, projectFiles: { kind: 'git_clone', branch: 'main', source: {
        provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'owner/project', cloneUrl: 'https://github.com/owner/project.git' }, protocol: 'https',
      } } } },
  ] as const)('admits the Session a person scheduled from the New Session page with $files', async ({ placement }) => {
    const scheduled = {
      kind: 'sessionStart', destination: 'newSession',
      input: { ...newSessionPageInput, sessionPlacement: { kind: 'machine', target: scheduledTarget, ...placement } },
    } satisfies AutomationComposerPayloadV1;
    const computer = createCliActionDeps({
      token: credentials.token, credentials, sessionId: 'daemon', mode: 'plain', ctx: null, serverId: 'home',
      serverHttpBaseUrl: 'http://home.test', runtimeActionMachineId: machineId,
    });
    const birth = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
      type: 'success', disposition: 'created', sessionId, executionTarget: scheduledTarget,
      organizationPlacement: { sectionId: null, tagIds: [] },
      initialInput: { status: 'accepted', localId: 'first-input' },
    }));
    const client = claimClient();
    await execute(claim(scheduled, null), client, {
      actionExecutor: createActionExecutor({ sessionSpawnNew: birth,
        readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
        prepareHostReviewedChildren: computer.prepareHostReviewedChildren,
        prepareSessionSpawnProjectFilesReview: computer.prepareSessionSpawnProjectFilesReview }),
    });
    expect(client.failRun).not.toHaveBeenCalled();
    expect(birth).toHaveBeenCalledOnce();
    expect(birth).toHaveBeenCalledWith(expect.objectContaining({
      agentTarget: scheduled.input.agentTarget, executionTarget: scheduledTarget, creationKey: 'automation-run:run-1',
    }));
    expect(client.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ producedSessionId: sessionId }));
  });
});


async function withStagedFile(run: (fixture: Awaited<ReturnType<typeof stageFile>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'happier-scheduled-file-delivery-'));
  try {
    await run(await stageFile(root));
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

async function stageFile(root: string) {
  const workspace = join(root, 'workspace');
  const rootDirectory = join(root, 'stage');
  const executionTarget = { serverId: 'home', machineId };
  const openStages = () => createComposerMediaStageStore({ rootDirectory, executionTarget });
  const stages = openStages();
  await mkdir(workspace);
  const bytes = Buffer.from('scheduled words');
  const source = join(root, 'source');
  await writeFile(source, bytes);
  const uploaded = await stages.finalizeAttachmentUpload({
    tempPath: source, sha256: createHash('sha256').update(bytes).digest('hex'),
    kind: 'file', name: 'notes.txt', accountId, executionTarget, sizeBytes: bytes.length,
  });
  if (!uploaded.success) throw new Error('test attachment could not be staged');
  const claimFile = async (automationId: string) => {
    const claimant = { accountId, automationId };
    const result = await stages.claimAttachment({ handle: uploaded.handle, claimant });
    if (result.status !== 'claimed') throw new Error('test attachment could not be claimed');
    return { handle: result.handle, claimant };
  };
  return { workspace, openStages, claimFile, bytes };
}

describe('scheduled composer file delivery', () => {
  it.each([
    { kind: 'message', interruption: 'after send' },
    { kind: 'sessionStart', interruption: 'after send' },
    { kind: 'sessionStart', interruption: 'before send' },
  ] as const)('materializes a $kind once after interruption $interruption', async ({ kind, interruption }) => {
    await withStagedFile(async ({ workspace, openStages, claimFile, bytes }) => {
      const owned = await claimFile('automation-1');
      await withPendingHome(async ({ pending, writes, onWrite, setBirthLookup }) => {
        const firstProcess = new AbortController();
        const birth = new Map<string, string>();
        setBirthLookup(tag => birth.has(tag));
        const spawn = vi.fn(async (_id: unknown, input: unknown, context?: ActionExecutorContext) => {
          expect(input).toMatchObject({ title: 'Queue work' });
          expect(input).toHaveProperty('initialInput', undefined);
          expect(input).not.toHaveProperty('agentTarget');
          expect(input).not.toHaveProperty('executionTarget');
          if (!context || !input || typeof input !== 'object') throw new Error('Expected spawn identity');
          const identity = resolveSessionSpawnCreationIdentity({ ...input }, context);
          if (!identity) throw new Error('Expected spawn identity');
          birth.set(identity.sessionCreationTag, sessionId);
          if (interruption === 'before send') firstProcess.abort();
          return { ok: true as const, result: {
            type: 'success', disposition: 'rejoined', sessionId, executionTarget: { serverId: 'home', machineId },
            organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
          } };
        });
        const base = kind === 'message' ? { ...message, text: '' } : {
          ...sessionStart, input: { ...sessionStart.input, initialInput: { text: 'TITLE: Queue work\nFirst prompt' } },
        };
        const item = { ...base, stagedAttachments: [owned.handle] };
        const target = kind === 'message' ? sessionId : null;
        const actionExecutor = { execute: spawn };
        const attachmentContext = () => ({
          stages: openStages(),
          resolveHostedSessionWorkingDirectory: async (id: string) => {
            if (kind === 'sessionStart') expect(birth.size).toBe(1);
            return id === sessionId ? workspace : null;
          },
        });
        if (interruption === 'after send') onWrite(() => firstProcess.abort());
        const first = claimClient();
        expect(await execute(claim(item, target), first, {
          actionExecutor, scheduledAttachments: attachmentContext(), signal: firstProcess.signal,
        })).toEqual({ custodySettled: false });
        expect(first.succeedRun).not.toHaveBeenCalled();
        expect(writes).toEqual(interruption === 'after send' ? ['automation-run:run-1'] : []);
        expect(await openStages().readAttachment(owned)).toMatchObject({ status: 'ready' });

        const restarted = claimClient();
        restarted.succeedRun.mockImplementationOnce(async () => {
          expect(await openStages().readAttachment(owned)).toMatchObject({ status: 'ready' });
        });
        const claimed = claim(item, target, 2);
        expect(await execute({ ...claimed, run: { ...claimed.run, composerBirthRecoveryOnly: true as const } }, restarted, {
          actionExecutor, scheduledAttachments: attachmentContext(),
        })).toEqual({ custodySettled: true });
        expect(spawn).toHaveBeenCalledTimes(kind === 'message' ? 0 : 1);
        expect(restarted.succeedRun).toHaveBeenCalledOnce();
        if (kind === 'sessionStart') {
          expect(restarted.succeedRun).toHaveBeenCalledWith(expect.objectContaining({ producedSessionId: sessionId }));
        }
        expect(writes).toEqual(['automation-run:run-1']);
        const record = pending.get(writes[0]) as { v: { content: { text: string }; meta: Record<string, unknown> } };
        expect(record.v.content.text).toBe(kind === 'message' ? '' : 'First prompt');
        const attachment = readSessionAttachmentDescriptorsV1(record.v.meta)[0];
        expect(attachment?.name).toBe('notes.txt');
        expect(await readFile(join(workspace, attachment!.path))).toEqual(bytes);
        expect(await readdir(join(workspace, attachment!.path, '..'))).toEqual(['notes.txt']);
        expect(birth.size).toBe(kind === 'message' ? 0 : 1);
        expect(await openStages().readAttachment(owned)).toMatchObject({ status: 'unavailable' });
      });
    });
  });

  it('refuses a missing stage before a new Session is born', async () => {
    await withStagedFile(async ({ workspace, openStages, claimFile }) => {
      const owned = await claimFile('automation-1');
      const staged = await openStages().readAttachment(owned);
      if (staged.status !== 'ready' || staged.attachment.kind !== 'file') throw new Error('Expected file in the stage');
      await rm(staged.attachment.file.path);
      const client = claimClient();
      const spawn = vi.fn(async () => ({ ok: true as const, result: {
        type: 'success', disposition: 'created', sessionId, executionTarget: { serverId: 'home', machineId },
        organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
      } }));
      await execute(claim({ ...sessionStart, stagedAttachments: [owned.handle] }, null), client, {
        actionExecutor: { execute: spawn },
        scheduledAttachments: { stages: openStages(), resolveHostedSessionWorkingDirectory: async () => workspace },
      });
      expect(spawn).not.toHaveBeenCalled();
      expect(client.failRun).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'scheduled_attachment_unavailable' }));
      const envelope = parseAutomationRunFailureDetailStoredEnvelopeV1(client.failRun.mock.calls[0]?.[0].errorDetailEnvelope ?? '');
      expect(openAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain', envelope })).toMatchObject({
        kind: 'available', detail: 'notes.txt',
      });
    });
  });

  it('fails with the attachment reason without sending when the claim belongs to another Automation', async () => {
    await withStagedFile(async ({ workspace, openStages, claimFile }) => {
      const owned = await claimFile('another-automation');
      await withPendingHome(async ({ writes }) => {
        const item = { ...message, stagedAttachments: [owned.handle] };
        const client = claimClient();
        await execute(claim(item, sessionId), client, {
          scheduledAttachments: { stages: openStages(), resolveHostedSessionWorkingDirectory: async () => workspace },
        });
        expect(client.failRun).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'scheduled_attachment_unavailable' }));
        const settlement = client.failRun.mock.calls[0]?.[0];
        const envelope = parseAutomationRunFailureDetailStoredEnvelopeV1(settlement?.errorDetailEnvelope ?? '');
        expect(openAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain', envelope })).toMatchObject({
          kind: 'available', detail: 'notes.txt', correspondence: { automationId: 'automation-1', runId: 'run-1' },
        });
        expect(writes).toHaveLength(0);
        expect(await openStages().readAttachment(owned)).toMatchObject({ status: 'ready' });
      });
    });
  });

  it('releases only Home-confirmed deletions at assignment catch-up and on the live delete', async () => {
    await withStagedFile(async ({ openStages, claimFile }) => {
      const claims = await Promise.all(['deleted', 'unknown', 'failed', 'live', 'while-offline'].map(claimFile));
      const home = fastify();
      const exact: string[] = [];
      let deletedWhileOffline = false;
      home.get<{ Querystring: { automationId?: string } }>('/v3/automations/worker/assignments', async (request, reply) => {
        const id = request.query.automationId;
        if (!id) return { assignments: [], settings: { maxActiveRunsPerMachine: 1 }, runLifecycleSources: [] };
        exact.push(id);
        if (id === 'failed') return reply.code(503).send({ error: 'unavailable' });
        return id === 'deleted' || (id === 'while-offline' && deletedWhileOffline)
          ? { assignments: [], deleted: true } : { assignments: [] };
      });
      home.post('/v3/automations/runs/claim', async () => ({ run: null }));
      const origin = await home.listen({ host: '127.0.0.1', port: 0 });
      try {
        await runWithServerHttpBaseUrl(origin, async () => {
          const worker = startAutomationWorker({ token: credentials.token, credentials, machineId,
            scheduledAttachments: { stages: openStages(), resolveHostedSessionWorkingDirectory: async () => null },
          });
          try {
            await worker.resume();
            await vi.waitFor(async () => {
              expect([...exact].sort()).toEqual(['deleted', 'failed', 'live', 'unknown', 'while-offline']);
              expect(await openStages().listScheduledAttachmentClaims(accountId)).toEqual(new Map(
                claims.slice(1).map(claim => [claim.claimant.automationId, [claim.handle]])));
            });
            worker.handleServerUpdate({ id: 'event', seq: 1, createdAt: 1,
              body: { t: 'automation-delete', automationId: 'live', deletedAt: 1 } });
            await vi.waitFor(async () => expect(
              await openStages().readAttachment(claims[3]!)).toMatchObject({ status: 'unavailable' }));
            worker.pause();
            deletedWhileOffline = true;
            await worker.resume();
            await vi.waitFor(async () => expect(
              await openStages().readAttachment(claims[4]!)).toMatchObject({ status: 'unavailable' }));
            expect(await openStages().readAttachment(claims[1]!)).toMatchObject({ status: 'ready' });
            expect(await openStages().readAttachment(claims[2]!)).toMatchObject({ status: 'ready' });
          } finally {
            worker.stop();
          }
        });
      } finally {
        await home.close();
      }
    });
  });
});
