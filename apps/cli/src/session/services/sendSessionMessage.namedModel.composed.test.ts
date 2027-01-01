import { beforeEach, expect, it, vi } from 'vitest';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { readSessionModelSelectionV2FromMetadata, resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';

import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { sendSessionMessage } from './sendSessionMessage';
import { buildWorkflowSessionInputAdmissionV2 } from './sessionInputAdmissionIdentity';

const { fetchSessionById, patchSessionMetadataEnvelopeTuple, fetchAccountEncryptionCurrentness, get, post } = vi.hoisted(() => ({
  fetchSessionById: vi.fn(), patchSessionMetadataEnvelopeTuple: vi.fn(), fetchAccountEncryptionCurrentness: vi.fn(), get: vi.fn(), post: vi.fn(),
}));
// The Home's HTTP answers and the launch of a process are the boundaries; saving, reading and resuming stay real.
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById, fetchSessionByIdCompat: fetchSessionById, patchSessionMetadataEnvelopeTuple,
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(), fetchAccountEncryptionCurrentness,
}));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, get, post } };
});

const sessionId = 'cmwdryqwk00inmcwxg5822z0k';
const agentTargetKey = 'agent:happier.agent.claude/claude' as const;
const native = (modelId: string) => ({ agentTargetKey, providerConnectionId: null, modelId });
const own = (modelId: string) => ({ agentTargetKey, providerConnectionId: ProviderConnectionIdSchema.parse('pc_own'), modelId });
const team = (modelId: string) => ({ source: 'team_resource' as const, resourceId: 'shared', teamId: 'team-1',
  expectedResourceRevision: 0, deliveryMode: 'brokered' as const, agentTargetKey, modelId });

let raw: Record<string, unknown>;
let binding: { resourceId: string | null } | undefined;

const readSaved = (): SessionModelRef | null => {
  const owner = (raw.ownerMetadata as { v: Parameters<typeof projectSessionOwnerCompatibilityViewV1>[0]['ownerMetadata'] }).v;
  const metadata = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: { v: 1 }, ownerMetadata: owner });
  return readSessionModelSelectionV2FromMetadata(metadata)?.ref
    ?? resolveModelSelectionIntentFromSessionMetadata(metadata, agentTargetKey)?.selection ?? null;
};

const stopOn = (ref: SessionModelRef | null, updatedAt = 10) => {
  const converted = createSessionOwnerMetadataV1({ metadata: { flavor: 'claude', machineId: 'machine-1', path: '/repo', claudeSessionId: 'native-1',
    runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
    ...(ref && ('source' in ref ? { modelSelectionIntentV2: { v: 2, updatedAt, ref } }
      : { modelSelectionIntentV1: { v: 1, updatedAt, selection: ref } })) } });
  if (!converted.ok) throw new Error('Invalid owner fixture');
  raw = { id: sessionId, seq: 1, createdAt: 1, updatedAt: 2, active: false, activeAt: 1, archivedAt: null, share: null, dataEncryptionKey: null,
    metadataLayoutVersion: 1, encryptionMode: 'plain', metadata: JSON.stringify({ v: 1 }), metadataVersion: 1,
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(converted.ownerMetadata), ownerMetadataVersion: 1,
    agentState: null, agentStateVersion: 0 };
};

beforeEach(() => {
  binding = undefined;
  fetchSessionById.mockImplementation(async () => raw);
  fetchAccountEncryptionCurrentness.mockResolvedValue({ mode: 'plain', version: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
  patchSessionMetadataEnvelopeTuple.mockImplementation(async ({ patch }) => {
    const version = Number(raw.metadataVersion) + 1;
    raw = { ...raw, ownerMetadata: patch.ownerMetadata, metadataVersion: version, ownerMetadataVersion: version };
    if (patch.teamCredentialBindings) binding = patch.teamCredentialBindings[0];
    return { success: true, sharedMetadata: { version }, ownerMetadata: { version }, agentState: { version: 0 } };
  });
  get.mockImplementation(async (url: string) => {
    if (url.endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
    if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: { id: 'machine-1', kind: 'persistent',
      active: true, revokedAt: null, replacedByMachineId: null, storageMode: 'plain' } } };
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  post.mockImplementation(async (url: string) => {
    if (url.endsWith('/pending')) return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    if (url.endsWith('/delivery/block') || url.endsWith('/discard')) return { status: 200, data: { ok: true } };
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
});

const send = async (ref: SessionModelRef, spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>) => await sendSessionMessage({
  credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId, message: 'continue', localId: 'named-model',
  wait: false, timeoutMs: 1000, modelSelectionInput: ref, spawnSession });

it('admits a named model for the Agent on a plain Session opened through its signed Workflow start', async () => {
  stopOn(null);
  const workflow = { purpose: 'invocation', runId: '018f2c43-8b7f-7f31-a8ee-7c0ac1ef3da2', invocationRecordId: 'named-model' } as const;
  const machineAdmissionTransport = vi.fn<NonNullable<Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']>>(
    async request => ({ status: 'accepted', localId: request.localId }),
  );
  const modelSelection = { source: 'native', agentTargetKey, modelId: 'claude-sonnet' } as const;
  const sendStep = async (modelSelectionInput: SessionModelRef) => await sendSessionMessage({
    credentials: { token: 'workflow-token', encryption: null }, idOrPrefix: sessionId, message: 'continue',
    explicitMessageSend: true, wait: false, timeoutMs: 1000, modelSelectionInput,
    localId: deriveWorkflowSessionInputLocalIdV2(workflow),
    inputAdmission: buildWorkflowSessionInputAdmissionV2(workflow, { replyIntent: { mode: 'wait' } }),
    requestedAction: { v: 1, kind: 'enqueue' }, targetMachineId: 'machine-1', resumeInactiveSession: false,
    signedStartSession: { rawSession: createSessionRecordFixture({ ...raw, id: sessionId, active: true }), material: { mode: 'plain' } },
    machineAdmissionTransport,
  });

  await expect(sendStep(modelSelection)).resolves.toMatchObject({ ok: true, admissionResult: { status: 'accepted' } });
  expect(JSON.stringify(machineAdmissionTransport.mock.calls[0]?.[0].content)).toContain('claude-sonnet');
  await expect(sendStep({ ...modelSelection, agentTargetKey: 'agent:happier.agent.codex/codex' })).rejects.toMatchObject({
    code: 'model_selection_agent_target_unknown',
  });
  expect(machineAdmissionTransport).toHaveBeenCalledTimes(1);
});

it.each([
  ["an own provider, saved on the Agent's own sign-in", native('signed-out'), own('works'), undefined],
  ["an own provider, saved on a Team's account", team('withdrawn'), own('works'), null],
  ["a Team's account, saved on the Agent's own sign-in", native('signed-out'), team('works'), 'shared'],
] as const)('starts a stopped Session on %s, not on the saved model first', async (_name, saved, named, resourceId) => {
  stopOn(saved);
  const starts: unknown[] = [];
  const result = await send(named, async options => {
    starts.push(options.modelSelection?.ref);
    // The saved model can no longer start.
    return JSON.stringify(options.modelSelection?.ref) === JSON.stringify(saved)
      ? { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'agent_signed_out' }
      : { type: 'success', sessionId };
  });
  expect(result).toMatchObject({ ok: true });
  expect(starts).toEqual([named]);
  expect(readSaved()).toEqual(named);
  expect(binding?.resourceId).toBe(resourceId);
});

it.each(['saved', 'inherited', 'newer', 'lost'] as const)('keeps the right model after Pending refuses or loses Send (%s)', async mode => {
  const prior = mode === 'inherited' ? null : team('prior');
  const named = own('temporary');
  const newer = native('newer');
  stopOn(prior);
  post.mockImplementationOnce(async () => {
    if (mode === 'newer') {
      const current = raw;
      stopOn(newer, Date.now() + 1_000);
      const version = Number(current.ownerMetadataVersion) + 1;
      raw = { ...current, ownerMetadata: raw.ownerMetadata, metadataVersion: version, ownerMetadataVersion: version };
    }
    if (mode === 'lost') throw new Error('Pending acknowledgement disconnected');
    throw Object.assign(new Error('Session no longer available'), {
      response: { status: 404, data: { error: 'session_not_found' } },
    });
  });
  const start = vi.fn<Parameters<typeof send>[1]>();
  expect(await send(named, start)).toMatchObject({ ok: false, code: mode === 'lost' ? 'timeout' : 'admission_rejected' });
  expect(start).not.toHaveBeenCalled();
  expect(readSaved()).toEqual(mode === 'lost' ? named : mode === 'newer' ? newer : prior);
});

it.each([
  ['accepted', { ok: true, admissionResult: { status: 'accepted' } }],
  ['outcomeUnknown', { ok: false, code: 'timeout', admissionResult: { status: 'outcomeUnknown' } }],
  ['rejected', { ok: false, code: 'admission_rejected', admissionResult: { status: 'rejected', code: 'session_input_idempotency_conflict' } }],
  ['cancelled', { ok: false, code: 'cancelled', admissionResult: { status: 'rejected', code: 'session_input_cancelled' } }],
  ['no transport', { ok: false, code: 'machine_admission_transport_unavailable', admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' } }],
  ['no matching target', { ok: false, code: 'admission_rejected', admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' } }],
] as const)('keeps the right saved model after Computer admission (%s)', async (mode, expected) => {
  const prior = team('prior');
  const named = own('temporary');
  stopOn(prior);
  const workflow = { purpose: 'invocation', runId: '018f2c43-8b7f-7f31-a8ee-7c0ac1ef3da2', invocationRecordId: 'named-model' } as const;
  const cancellation = new AbortController();
  const machineAdmissionTransport = vi.fn<NonNullable<Parameters<typeof sendSessionMessage>[0]['machineAdmissionTransport']>>(async request => {
    expect(readSaved()).toEqual(named);
    if (mode === 'rejected') return { status: 'rejected', code: 'session_input_idempotency_conflict' };
    if (mode === 'outcomeUnknown') return { status: 'outcomeUnknown', localId: request.localId, code: 'machine_socket_disconnected' };
    return { status: 'accepted', localId: request.localId };
  });
  const start = vi.fn<Parameters<typeof send>[1]>().mockResolvedValue({ type: 'success', sessionId });

  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId, message: 'continue',
    explicitMessageSend: true, wait: false, timeoutMs: 1000, modelSelectionInput: named,
    localId: deriveWorkflowSessionInputLocalIdV2(workflow),
    inputAdmission: buildWorkflowSessionInputAdmissionV2(workflow, { replyIntent: { mode: 'wait' } }),
    requestedAction: { v: 1, kind: 'enqueue' },
    targetMachineId: mode === 'no matching target' ? 'different-machine' : 'machine-1',
    ...(mode !== 'no transport' ? { machineAdmissionTransport } : {}),
    ...(mode === 'cancelled' ? {
      signal: cancellation.signal,
      canAdmitPendingInput: () => {
        // The caller cancels after the metadata write and before offering the input.
        expect(readSaved()).toEqual(named);
        cancellation.abort();
        return true;
      },
    } : {}),
    spawnSession: start,
  })).toMatchObject(expected);

  if (mode === 'cancelled' || mode === 'no matching target') expect(machineAdmissionTransport).not.toHaveBeenCalled();
  if (mode !== 'accepted') expect(start).not.toHaveBeenCalled();
  expect(readSaved()).toEqual(mode === 'accepted' || mode === 'outcomeUnknown' ? named : prior);
});

it('still delivers a message that names a model to a stopped Session from 0.2', async () => {
  const bodies: unknown[] = [];
  post.mockImplementation(async (_url: string, body: unknown) => {
    bodies.push(body);
    return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
  });
  stopOn(native('saved'));
  raw = { ...raw, metadataLayoutVersion: 0, ownerMetadata: null, ownerMetadataVersion: 0, metadata: JSON.stringify({ flavor: 'claude',
    machineId: 'machine-1', path: '/repo', claudeSessionId: 'native-1', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
    modelSelectionIntentV1: { v: 1, updatedAt: 10, selection: native('saved') } }) };
  const starts: unknown[] = [];
  expect(await send(own('works'), async options => {
    starts.push(options.modelSelection?.ref);
    return { type: 'success', sessionId };
  })).toMatchObject({ ok: true });
  expect(starts).toHaveLength(1);
  // The model travels with the message, and the started Session switches to it.
  expect(JSON.stringify(bodies)).toContain('works');
});

it('delivers a remotely admitted named model on a stopped Session using the message grant', async () => {
  const saved = native('saved');
  const named = own('works');
  stopOn(saved);
  patchSessionMetadataEnvelopeTuple.mockImplementation(async () => {
    throw Object.assign(new Error('Action scope does not cover metadata writes'), {
      response: { status: 403, data: { error: 'action_forbidden', code: 'verification_purpose' } },
    });
  });
  const start = vi.fn<Parameters<typeof send>[1]>().mockResolvedValue({ type: 'success', sessionId });

  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId, message: 'continue',
    localId: 'remote-named-model', wait: false, timeoutMs: 1000, modelSelectionInput: named, spawnSession: start,
    resolveAuthorizationHeaders: () => ({ authorization: 'Bearer admitted-action' }),
  })).toMatchObject({ ok: true });
  expect(readSaved()).toEqual(saved);
  const pendingWrite = post.mock.calls.find(([url]) => url.endsWith('/pending'));
  expect(JSON.stringify(pendingWrite?.[1])).toContain('works');
});

it('leaves the saved model alone when the start on the named one is refused', async () => {
  stopOn(team('works'));
  binding = { resourceId: 'shared' };
  const starts: unknown[] = [];
  expect(await send(own('broken'), async options => {
    starts.push(options.modelSelection?.ref);
    return { type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED, errorMessage: 'refused' };
  })).toMatchObject({ ok: false });
  expect(starts).toEqual([own('broken')]);
  expect(readSaved()).toEqual(team('works'));
  expect(binding?.resourceId).toBe('shared');
});
