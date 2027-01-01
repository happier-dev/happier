import { lazyZodSchema } from '../../lazyZodSchema.js';
import { describe, expect, it, vi } from 'vitest';
import { projectSessionMetadataForWire } from './terminalMetadata.js';
import { readSessionTitleInMetadata } from './sessionTitle.js';
import { readSessionRoleIdV1, readSessionRolesV1, writeSessionRoleIdV1ToMetadata } from '../../prompts/roles/sessionRolesSnapshot.js';
import { z } from 'zod/mini';
import { withCheckedCondition } from '../work/state/sessionWorkStateMerge.js';
import { SessionWorkStateItemV1Schema, writeSessionWorkStateV1ToMetadata, type SessionWorkStateItemV1 } from '../work/state/sessionWorkStateV1.js';
import { SessionPublisherGenerationV1Schema } from '../control/machineSessionTerminalV1.js';
import { zodSchemaToJsonSchemaObject } from '../../actions/actionInputJsonSchema.js';

import { admitAccountWritePolicy,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedCryptoMaterial,
} from '../../crypto/accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { GENERATED_SESSION_PRESENTATION_COMPAT_V1 } from '../../agents/generated/sessionPresentationCompatV1.js';
import {
  projectExternalSessionOperationSharedPresentationV1,
  projectExternalSessionOperationProgressV1,
  resolveExternalSessionOperationTimelineV1,
} from '../external/operationV1.js';
import {
  buildLinkedExternalSessionMetadataV1,
  resolveLinkedExternalSessionMetadataV1,
} from '../external/linkedSessionMetadata.js';
import {
  SESSION_METADATA_LAYOUT_VERSION_V1,
  SESSION_OWNER_METADATA_VERSION_V1,
  SESSION_SHARED_METADATA_VERSION_V1,
  SessionMetadataActiveConflictV1Schema,
  SessionMetadataEnvelopeTupleV1Schema,
  SessionMetadataInactiveModelIntentOwnerPatchV1Schema,
  SessionMetadataInactiveModelIntentPatchV1Schema,
  SessionMetadataInactiveModelIntentPatchSuccessV1Schema,
  SessionMetadataInactiveModelIntentExpectationV1Schema,
  SessionMetadataInactiveModelIntentVersionConflictV1Schema,
  SessionMetadataRecipientProjectionV1Schema,
  SessionMetadataPublisherPreconditionV1Schema,
  SessionMetadataTuplePatchSuccessV1Schema,
  SessionMetadataTuplePatchV1Schema,
  SessionMetadataVersionConflictV1Schema,
  SessionOwnerMetadataCiphertextV1Schema,
  SessionOwnerMetadataEnvelopeV1Schema,
  SessionOwnerMetadataV1Schema,
  SessionOwnerModeCatalogV1Schema,
  SessionOwnerModeCatalogV2Schema,
  readSessionModelCatalogV1,
  readSessionModesMetadata,
  projectSessionModesV1Compatibility,
  SessionSharedMetadataV1Schema,
  createPlainSessionOwnerMetadataEnvelopeV1,
  createSessionOwnerMetadataV1,
  encodeSessionOwnerMetadataEnvelopeV1,
  openSessionOwnerMetadataEnvelopeV1,
  readStoredPlainSessionOwnerMetadataV1,
  isSessionOwnerMetadataCiphertextV1,
  openSessionOwnerMetadataV1,
  parseSessionOwnerMetadataEnvelopeV1,
  projectSessionMetadataAgentVocabularyWriteCompatibilityV1,
  projectSessionOwnerCompatibilityViewV1,
  projectSessionSharedMetadataV1,
  rewrapSessionOwnerMetadataV1,
  sealSessionOwnerMetadataEnvelopeV1,
  sealSessionOwnerMetadataV1,
  validateSessionOwnerMetadataEnvelopeForAccountModeV1,
  validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1,
} from './sessionMetadataEnvelopesV1.js';

describe('metadata schema consumer contracts', () => {
  it('projects the same title for recipients of a 0.2 name-only Session', () => {
    const metadata = { name: 'Retained Session title' };
    expect(projectSessionSharedMetadataV1({ metadata, sourceMetadataLayoutVersion: 0 }).summary?.text)
      .toBe(readSessionTitleInMetadata(metadata));
    const summary = { text: 'Current title', updatedAt: 12 };
    expect(projectSessionSharedMetadataV1({
      metadata: { ...metadata, summary }, sourceMetadataLayoutVersion: 0,
    }).summary).toEqual(summary);
  });

  it('keeps the template draft reference solely in the owner metadata projection', () => {
    const templateDraftRef = { serverId: 'home', artifactId: '7e23f798-230a-42f3-931f-e38b20736333' };
    const metadata = { work: { templateDraftRef } };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { work: { templateDraftRef } } });
    if (!created.ok) throw new Error('Template draft reference rejected');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).not.toHaveProperty('work');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: created.ownerMetadata })).toMatchObject(metadata);
  });
  it('round-trips retry progress only through shared metadata and clears it without owner residue', () => {
    const progress = { turnId: 'turn-1', phase: 'retrying', attempt: 2, reason: 'connection_failed' };
    const metadata = { sessionTurnProgressV1: progress };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toEqual({ ok: true, ownerMetadata: { v: 1 } });
    if (!created.ok) throw new Error('Retry progress rejected');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).toEqual({ v: 1, sessionTurnProgressV1: progress });
    expect(SessionSharedMetadataV1Schema.safeParse(sharedMetadata).success).toBe(true);
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: created.ownerMetadata }))
      .toMatchObject(metadata);
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: { v: 1 }, ownerMetadata: created.ownerMetadata }))
      .not.toHaveProperty('sessionTurnProgressV1');
    expect(projectSessionSharedMetadataV1({ metadata: {} })).toEqual({ v: 1 });
    for (const invalid of [{ ...progress, message: 'private' }, { ...progress, attempt: 0 },
      { ...progress, attempt: Number.MAX_SAFE_INTEGER + 1 }, { ...progress, reason: 'provider_message' }]) {
      expect(SessionSharedMetadataV1Schema.safeParse({ v: 1, sessionTurnProgressV1: invalid }).success).toBe(false);
      expect(projectSessionSharedMetadataV1({ metadata: { sessionTurnProgressV1: invalid } }))
        .not.toHaveProperty('sessionTurnProgressV1');
    }
  });
  it('retains the last MCP failure facts privately across Session resume', () => {
    const metadata = { mcpCapabilityNoticeV1: { v: 1, items: [
      { kind: 'mcp_server', itemId: 'linear', name: 'Linear', code: 'missing_value_ref', detail: 'env:LINEAR_API_KEY' },
    ] } };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { runtime: metadata } });
    if (!created.ok) throw new Error('MCP notice facts rejected');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).not.toHaveProperty('mcpCapabilityNoticeV1');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: created.ownerMetadata }))
      .toMatchObject(metadata);
  });
  it('round-trips native work-state source bookkeeping through the private owner envelope', () => {
    const source = 'plugin-agent/acme.native-runtime-proof/agent/tasks';
    const metadata = writeSessionWorkStateV1ToMetadata({}, {
      v: 1, backendId: 'acme.native-runtime-proof/agent', updatedAt: 1,
      items: [{ id: 'task:fixture', kind: 'task', origin: 'vendor', status: 'active',
        title: 'Fixture task', updatedAt: 1, startedSeq: 3, completedSeq: 8, providerData: { correlation: 'native-task' } }],
      sourceTruncations: { [source]: { reason: 'provider_limit', sourceReason: 'byteLimit' } },
      truncated: { reason: 'provider_limit', sourceReason: 'byteLimit' },
    });
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created, created.ok ? '' : created.unsupportedFields.join(', ')).toMatchObject({ ok: true });
    if (!created.ok) throw new Error('native work state rejected');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).not.toHaveProperty('sessionWorkStateV1');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: created.ownerMetadata }))
      .toMatchObject(metadata);
    expect(SessionOwnerMetadataV1Schema.safeParse({ ...created.ownerMetadata,
      work: { ...created.ownerMetadata.work,
        sessionWorkStateV1: { ...metadata.sessionWorkStateV1, undeclaredAuthority: true } } })).toMatchObject({ success: false });
  });
  it('stores every field of the work-state item shape through the private owner envelope', () => {
    // Required<> makes this fixture stop compiling when the work-state owner gains a field, and
    // the envelope must then accept it: the stored form may not drift from the item shape.
    const condition = { id: 'restore-service', name: 'Restore service', kind: 'qualitative', words: 'The service responds.',
      mustStay: false, proof: 'self' } as const;
    const answer = withCheckedCondition({ conditionId: condition.id, revision: 'goal-revision',
      invocation: { runId: 'run-1', invocationRecordId: 'check-1', invocationAttempt: '0' }, verdict: 'met' }, condition);
    const item: Required<SessionWorkStateItemV1> = {
      id: 'goal:fixture', kind: 'goal', origin: 'vendor', status: 'complete', title: 'Fixture Goal',
      summary: 'Summary', backendId: 'agent', agentId: 'agent', vendorRef: 'vendor-1', order: 0,
      parentId: 'todo:parent', priority: 'high', progress: 1, statusReason: 'interrupted',
      goalCapabilities: { canEdit: true, canStop: true, canClear: true }, tokenBudget: 10, tokensUsed: 2,
      providerStatus: 'complete',
      goalApplication: { status: 'pending' },
      conditions: [condition],
      conditionAnswers: [answer],
      conditionHistory: [
        { answer: { ...answer, revision: 'previous-revision' }, changedAt: 2 },
        { conditionId: 'replica', condition: { kind: 'qualitative', name: 'Restore the replica', words: 'The replica accepts writes.' },
          changedAt: 2, reason: 'Remove the retired replica.' },
      ],
      timeUsedSeconds: 3, createdAt: 1, startedAt: 2, completedAt: 3, startedSeq: 4, completedSeq: 9, updatedAt: 3, revision: 'goal-revision',
    };
    const shapeKeys = Object.keys(SessionWorkStateItemV1Schema.shape).sort();
    expect(Object.keys(item).sort()).toEqual(shapeKeys);
    const metadata = writeSessionWorkStateV1ToMetadata({}, {
      v: 1, backendId: 'agent', updatedAt: 3, items: [item], primaryItemId: item.id,
    });
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created, created.ok ? '' : created.unsupportedFields.join(', ')).toMatchObject({ ok: true });
    if (!created.ok) throw new Error('work-state item shape rejected');
    expect(created.ownerMetadata.work?.sessionWorkStateV1?.items[0]).toEqual(item);
  });
  it('round-trips both selections and pending apply markers without a local item cap', () => {
    const selection = { v: 1 as const, managedServersEnabled: true,
      forceIncludeServerIds: Array.from({ length: 2_049 }, (_, i) => `server-${i}`), forceExcludeServerIds: [] };
    const metadata = { mcpSelectionV1: selection,
      mcpSelectionRestartRequiredV1: { v: 1, appliedSelection: selection },
      skillSelectionV1: { v: 1, forceIncludeSkillIds: ['lint'], forceExcludeSkillIds: [], excludeNativeSkillNames: ['native'] },
      skillSelectionRestartRequiredV1: { v: 1, appliedSelection: { v: 1, forceIncludeSkillIds: [], forceExcludeSkillIds: [], excludeNativeSkillNames: [] } },
    };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { runtime: metadata } });
    if (!created.ok) throw new Error('capability metadata rejected');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: created.ownerMetadata }))
      .toMatchObject(metadata);
    expect(sharedMetadata).not.toHaveProperty('skillSelectionV1');
  });
  it('round-trips the unattended policy only through private runtime metadata', () => {
    const metadata = { allowedTools: ['mcp__wilson-intake__*'], unlistedTools: 'deny' };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { runtime: metadata } });
    if (!created.ok) throw new Error('tool policy rejected');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).toEqual({ v: 1 });
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: created.ownerMetadata }))
      .toMatchObject(metadata);
  });
  it.each(['plain', 'e2ee'] as const)('keeps attested spawn facts in private %s owner metadata only', (accountMode) => {
    const attestedContext = { externalPrincipalId: 'sales@batiplus.ch', sourceMessageId: '<lead@example.test>' };
    const created = createSessionOwnerMetadataV1({ metadata: { attestedContext } });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { system: { attestedContext } } });
    if (!created.ok) throw new Error('attested metadata rejected');
    const envelope = accountMode === 'plain' ? createPlainSessionOwnerMetadataEnvelopeV1(created.ownerMetadata)
      : sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ownerMetadata: created.ownerMetadata, material: material(7), randomBytes: deterministicRandomBytes(3) });
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope, material: material(7) });
    expect(opened).toMatchObject({ ok: true, ownerMetadata: { system: { attestedContext } } });
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata: { attestedContext } });
    expect(sharedMetadata).toEqual({ v: 1 });
    if (!opened.ok) throw new Error('attested metadata unavailable');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: opened.ownerMetadata })).toMatchObject({ attestedContext });
  });

  it.each(['plain', 'e2ee'] as const)('round-trips private %s Voice provider conversation state without disclosure', (accountMode) => {
    const voiceProviderConversationsV1 = { v: 1, providers: {
      'happier.xai/realtime': { conversationId: 'xai-conversation', updatedAt: 0 },
    } };
    const metadata = { voiceProviderConversationsV1 };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { system: metadata } });
    if (!created.ok) throw new Error('Voice provider conversation state rejected');
    const envelope = accountMode === 'plain'
      ? createPlainSessionOwnerMetadataEnvelopeV1(created.ownerMetadata)
      : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'session_owner_metadata',
        material: material(7), payload: created.ownerMetadata, randomBytes: deterministicRandomBytes(3) }) };
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope, material: material(7) });
    expect(opened).toMatchObject({ ok: true, ownerMetadata: { system: metadata } });
    if (!opened.ok) throw new Error('Voice provider conversation state unavailable');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).toEqual({ v: 1 });
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: opened.ownerMetadata }))
      .toMatchObject(metadata);
    const additive = { v: 1, system: { voiceProviderConversationsV1: { ...voiceProviderConversationsV1,
      future: true, providers: { 'happier.xai/realtime': { ...voiceProviderConversationsV1.providers['happier.xai/realtime'], future: true } } } } };
    expect(SessionOwnerMetadataV1Schema.safeParse(additive).success).toBe(false);
    expect(parseSessionOwnerMetadataEnvelopeV1(JSON.stringify({ t: 'plain', v: additive })))
      .toEqual({ t: 'plain', v: created.ownerMetadata });
  });

  it.each(['plain', 'e2ee'] as const)('keeps the Voice recipient and memory epoch private in %s Accounts', (accountMode) => {
    const voiceProviderConversationsV1 = { v: 1,
      replay: { providerId: 'happier.xai/realtime', endpoint: 'wss://api.x.ai/v1/realtime',
        credentialIdentity: 'savedSecret:fixture-revision', transcriptEpoch: 5, afterSeq: 23, attemptIds: ['fixture-call'] },
      providers: {
        'happier.xai/realtime': { conversationId: 'vendor-conversation', updatedAt: 0,
          credentialIdentity: 'savedSecret:fixture-revision', transcriptEpoch: 5, attemptId: 'fixture-call' },
      },
    };
    const metadata = { voiceProviderConversationsV1 };
    const created = createSessionOwnerMetadataV1({ metadata });
    if (!created.ok) throw new Error('Voice provider conversation rejected');
    const envelope = accountMode === 'plain'
      ? createPlainSessionOwnerMetadataEnvelopeV1(created.ownerMetadata)
      : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'session_owner_metadata',
        material: material(7), payload: created.ownerMetadata, randomBytes: deterministicRandomBytes(3) }) };
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope, material: material(7) });
    expect(opened).toMatchObject({ ok: true, ownerMetadata: { system: metadata } });
    expect(projectSessionSharedMetadataV1({ metadata })).toEqual({ v: 1 });
  });

  it.each([
    { providerId: 'unqualified', conversationId: 'conversation', updatedAt: 0 },
    { providerId: 'happier.xai/realtime', conversationId: '', updatedAt: 0 },
    { providerId: 'happier.xai/realtime', conversationId: 'x'.repeat(513), updatedAt: 0 },
    { providerId: 'happier.xai/realtime', conversationId: 'conversation', updatedAt: -1 },
    { providerId: 'happier.xai/realtime', conversationId: 'conversation', updatedAt: Infinity },
  ])('rejects malformed private Voice provider conversation state: $providerId / $updatedAt', ({ providerId, ...state }) => {
    expect(createSessionOwnerMetadataV1({ metadata: { voiceProviderConversationsV1: {
      v: 1, providers: { [providerId]: state },
    } } }).ok).toBe(false);
  });

  it('projects only validated share-safe guard state and retains it for the owner', () => {
    const state = { v: 1, kind: 'stopping', stopAt: 300_000, rule: 'memory_guard' };
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata: { sessionGuardStateV1: state } });
    expect(sharedMetadata).toMatchObject({ sessionGuardStateV1: state });
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: { v: 1 } }))
      .toMatchObject({ sessionGuardStateV1: state });
    expect(projectSessionSharedMetadataV1({ metadata: { sessionGuardStateV1: { ...state, sessionId: 'private' } } }))
      .toMatchObject({ sessionGuardStateV1: state });
    expect(projectSessionSharedMetadataV1({ metadata: { sessionGuardStateV1: { ...state, stopAt: -1 } } }))
      .not.toHaveProperty('sessionGuardStateV1');
  });
  it('retains runner generation facts through private owner metadata and the attach compatibility view', () => {
    const metadata = { hostPid: 321, hostProcessStartTimeMs: 123456, hostProcessInstanceFingerprint: 'linux:123456' };
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner).toMatchObject({ ok: true, ownerMetadata: { runtime: metadata } });
    if (!owner.ok) throw new Error('Runtime identity rejected');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata).not.toHaveProperty('hostProcessStartTimeMs');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata }))
      .toMatchObject(metadata);
  });

  it.each(['plain', 'e2ee'] as const)('round-trips a private %s Session voice preference without disclosing it', (accountMode) => {
    const voicePreference = { providerContributionId: 'happier.xai/realtime', settingFieldPath: 'voice', value: { kind: 'custom', id: 'my-voice' }, displayName: 'My voice' };
    const metadata = { work: { voicePreference, sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep notes' } } };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { work: { voicePreference } } });
    if (!created.ok) throw new Error('Preference rejected');
    const envelope = accountMode === 'plain' ? { t: 'plain', v: created.ownerMetadata } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'session_owner_metadata', material: material(7), payload: created.ownerMetadata, randomBytes: deterministicRandomBytes(3),
    }) };
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope, material: material(7) });
    expect(opened).toMatchObject({ ok: true, ownerMetadata: { work: { voicePreference, sessionRolesV1: metadata.work.sessionRolesV1 } } });
    expect(projectSessionSharedMetadataV1({ metadata })).not.toHaveProperty('work');
  });
  it.each(['plain', 'e2ee'] as const)('migrates retained %s role memory into the owning Session stack without losing Notes or context siblings', (accountMode) => {
    const privateWork = { memoryEnabled: false, promptStack: [{ id: 'keep', ref: { kind: 'doc', artifactId: 'keep' }, enabled: true, placement: 'system_append' }],
      sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep notes', memoryDocRef: { kind: 'doc', artifactId: 'legacy-doc' } } };
    const stored = { v: 1, work: privateWork };
    const envelope = accountMode === 'plain' ? { t: 'plain', v: stored } : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'session_owner_metadata', material: material(7), payload: stored, randomBytes: deterministicRandomBytes(3),
    }) };
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope, material: material(7) });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.ownerMetadata.work?.sessionRolesV1).toEqual({ overrides: {}, sessionRoles: {}, notes: 'Keep notes' });
    expect(opened.ownerMetadata.work?.memoryEnabled).toBe(false);
    expect(opened.ownerMetadata.work?.promptStack?.map((entry) => [entry.id, entry.ref])).toEqual([
      ['keep', { kind: 'doc', artifactId: 'keep' }], ['session.legacy-role-memory', { kind: 'doc', artifactId: 'legacy-doc' }],
    ]);
    const created = createSessionOwnerMetadataV1({ metadata: { work: privateWork } });
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.ownerMetadata.work).toEqual(opened.ownerMetadata.work);
  });
  it('preserves both JSON Schema dialects and classic fluent derivatives', () => {
    const reference = z.strictObject({
      machineId: z.string().check(z.trim(), z.minLength(1), z.maxLength(256)),
      committedFenceMs: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
      publisherGeneration: SessionPublisherGenerationV1Schema,
    });
    for (const target of ['draft-2020-12', 'draft-7'] as const) {
      expect(zodSchemaToJsonSchemaObject(SessionMetadataPublisherPreconditionV1Schema, { target }))
        .toEqual(zodSchemaToJsonSchemaObject(reference, { target }));
      expect(zodSchemaToJsonSchemaObject(lazyZodSchema(() => z.pick(SessionMetadataPublisherPreconditionV1Schema, { machineId: true })), { target }))
        .toEqual(zodSchemaToJsonSchemaObject(z.pick(reference, { machineId: true }), { target }));
    }
    expect(SessionMetadataPublisherPreconditionV1Schema.parse({ machineId: ' machine-1 ', committedFenceMs: 0, publisherGeneration: '1' }))
      .toEqual({ machineId: 'machine-1', committedFenceMs: 0, publisherGeneration: '1' });
  });

  it('rejects publisher-qualified metadata authority without a publisher generation', () => {
    expect(SessionMetadataPublisherPreconditionV1Schema.safeParse({
      machineId: 'machine-1',
      committedFenceMs: 1,
    }).success).toBe(false);
  });

  it('retains classic errors and issue paths for invalid metadata', () => {
    const result = SessionMetadataPublisherPreconditionV1Schema.safeParse({ machineId: 42, committedFenceMs: -1, publisherGeneration: '1' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeInstanceOf(z.core.$ZodError);
      expect(result.error.issues).toMatchObject([
        { code: 'invalid_type', path: ['machineId'], expected: 'string' },
        { code: 'too_small', path: ['committedFenceMs'], minimum: 0 },
      ]);
    }
    expect(() => SessionMetadataPublisherPreconditionV1Schema.parse({}))
      .toThrow(z.core.$ZodError);
  });
});

function deterministicRandomBytes(seed: number): (length: number) => Uint8Array {
  let next = seed;
  return (length) => Uint8Array.from({ length }, () => next++ & 0xff);
}

describe('Bot identity metadata', () => {
  it('round-trips private tool visibility without disclosing it in shared metadata', () => {
    const metadata = { path: '/private/project', work: { viewPreferences: { toolCalls: 'hidden' },
      sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep' } } };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { work: { viewPreferences: { toolCalls: 'hidden' } } } });
    if (!created.ok) throw new Error('View preference rejected');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata }), ownerMetadata: created.ownerMetadata })).toMatchObject(metadata);
    expect(projectSessionSharedMetadataV1({ metadata })).not.toHaveProperty('work');
  });
  it('round-trips Bot creation facts while sharing only the reversible marker', () => {
    const bot = { kind: 'bot' as const };
    const sessionRolesV1 = { overrides: {}, sessionRoles: {}, notes: 'Keep these instructions' };
    const metadata = { bot, createdAsBot: true, work: { sessionRolesV1 }, path: '/private/project',
      summary: { text: 'Existing name', updatedAt: 12 },
      sessionInitialPromptV1: { v: 1 as const, text: 'Original remit', mode: 'append' as const, createdAtMs: 1 } };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { work: { bot, createdAsBot: true, sessionRolesV1 } } });
    if (!created.ok) throw new Error('Bot facts were rejected');
    const shared = projectSessionSharedMetadataV1({ metadata });
    expect(shared).toMatchObject({ bot, summary: metadata.summary });
    expect(shared).not.toHaveProperty('createdAsBot');
    expect(shared).not.toHaveProperty('work');
    expect(shared).not.toHaveProperty('path');
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain',
      envelope: createPlainSessionOwnerMetadataEnvelopeV1(created.ownerMetadata) });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error('Bot owner envelope unavailable');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: opened.ownerMetadata }))
      .toMatchObject(metadata);
  });

  it('drops additive stored identity fields through shared and owner conversion while keeping ingress strict', () => {
    const owner = { v: 1, work: { bot: { kind: 'bot', future: true }, createdAsBot: true, future: true }, future: true };
    const shared = { v: 1, bot: { kind: 'bot', future: true }, future: true };
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: owner }))
      .toMatchObject({ bot: { kind: 'bot' }, createdAsBot: true });
    expect(SessionOwnerMetadataV1Schema.safeParse(owner).success).toBe(false);
    expect(SessionSharedMetadataV1Schema.safeParse(shared).success).toBe(false);
    expect(parseSessionOwnerMetadataEnvelopeV1(JSON.stringify({ t: 'plain', v: owner })))
      .toEqual({ t: 'plain', v: { v: 1, work: { bot: { kind: 'bot' }, createdAsBot: true } } });
    expect(parseSessionOwnerMetadataEnvelopeV1(JSON.stringify({ t: 'plain', v: { v: 1, work: { bot: { kind: 'ordinary' } } } })))
      .toBeNull();
  });

  it('carries opened owner extensions through an encrypted name edit without projecting them', () => {
    const ownerMetadata = { v: 1, workspace: { path: '/project', name: 'before', futureNested: [1, 2] }, futureRoot: { enabled: true } };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const envelope = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
      writePolicy, kind: 'session_owner_metadata', material: material(7), payload: ownerMetadata, randomBytes: deterministicRandomBytes(3),
    }) };
    const opened = openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee', material: material(7), envelope, retainStoredFields: true,
    });
    if (!opened.ok) throw new Error('Owner envelope unavailable');
    expect(opened.ownerMetadata).toEqual({ v: 1, workspace: { path: '/project', name: 'before' } });
    expect(opened.rawOwnerMetadata).toEqual(ownerMetadata);
    const edited = { ...opened.ownerMetadata, workspace: { ...opened.ownerMetadata.workspace, path: '/project', name: 'after' } };
    const retained = { ...ownerMetadata, v: 1 as const, workspace: { ...ownerMetadata.workspace, name: 'after' } };
    const rewritten = sealSessionOwnerMetadataV1({
      material: material(7), ownerMetadata: edited, retainedOwnerMetadata: retained, writePolicy,
      randomBytes: deterministicRandomBytes(4),
    });
    expect(openAccountScopedBlobCiphertext({ kind: 'session_owner_metadata', material: material(7), ciphertext: rewritten }))
      .toMatchObject({ value: retained });
  });

  it('opens additive encrypted Bot work without losing the private memory baseline', () => {
    const ownerMetadata = { v: 1, work: { bot: { kind: 'bot', future: true }, memoryEnabled: false, future: true } };
    const envelope = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'session_owner_metadata',
      material: material(7), payload: ownerMetadata, randomBytes: deterministicRandomBytes(3) }) };
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', material: material(7), envelope });
    expect(opened).toEqual({ ok: true, ownerMetadata: { v: 1, work: { bot: { kind: 'bot' }, memoryEnabled: false } } });
    if (!opened.ok) throw new Error('Bot owner envelope unavailable');
    const domain = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: { v: 1 }, ownerMetadata: opened.ownerMetadata });
    expect(domain).toMatchObject({ bot: { kind: 'bot' }, work: { memoryEnabled: false } });
    expect(projectSessionSharedMetadataV1({ metadata: domain })).toEqual({ v: 1, bot: { kind: 'bot' } });
  });
});

describe('native mode catalog compatibility', () => {
  it('admits known choices with unknown current through the complete owner envelope without weakening strict V1', () => {
    const state = { v: 2 as const, agentId: 'opencode', updatedAt: 1, currentModeId: null, availableModes: [{ id: 'custom', name: 'Custom' }] };
    const created = createSessionOwnerMetadataV1({ metadata: { sessionModesV2: state } });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { runtime: { sessionModesV2: state } } });
    if (!created.ok) throw new Error('Owner metadata unavailable');
    const wire = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata: {} }), ownerMetadata: created.ownerMetadata });
    expect(readSessionModesMetadata(wire)).toEqual(state);
    expect(projectSessionModesV1Compatibility(state)).toBeUndefined();
    expect(SessionOwnerModeCatalogV1Schema.safeParse({ ...state, v: 1 }).success).toBe(false);
    expect(SessionOwnerModeCatalogV1Schema.safeParse({ ...state, v: 1, currentModeId: 'custom', extra: true }).success).toBe(false);
    const compatible = projectSessionModesV1Compatibility({ ...state, currentModeId: 'custom' });
    expect(SessionOwnerModeCatalogV1Schema.parse(compatible)).toEqual({ ...state, v: 1, currentModeId: 'custom' });
    expect(readSessionModesMetadata({ acpSessionModesV1: compatible })).toEqual({ ...state, currentModeId: 'custom' });
    expect(readSessionModesMetadata({ sessionModesV2: state, sessionModesV1: compatible })).toEqual(state);
    expect(readSessionModesMetadata({ sessionModesV2: { ...state, unrecognizedAuthority: true }, sessionModesV1: compatible })).toEqual(state);
    expect(SessionOwnerModeCatalogV2Schema.safeParse({ ...state, unrecognizedAuthority: true }).success).toBe(false);
  });
});

describe('session role owner metadata', () => {
  it('retains context entries and local inherited switches in the private owner envelope', () => {
    const entry = { id: 'session.instructions', ref: { kind: 'doc' as const, artifactId: 'instructions' },
      enabled: true, placement: 'system_append' as const };
    const created = createSessionOwnerMetadataV1({ metadata: { work: {
      promptStack: [entry], memoryEnabled: false, disabledInheritedEntryIds: ['account.context'],
      sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep notes' },
    } } });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('Owner context unavailable');
    expect(created.ownerMetadata.work).toMatchObject({ promptStack: [entry], memoryEnabled: false,
      disabledInheritedEntryIds: ['account.context'], sessionRolesV1: { notes: 'Keep notes' } });
    const domain = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: { v: 1 }, ownerMetadata: created.ownerMetadata });
    expect(domain).toHaveProperty('work.promptStack', [entry]);
    expect(projectSessionSharedMetadataV1({ metadata: domain })).not.toHaveProperty('work');
  });
  it.each(['plain', 'e2ee'] as const)('keeps stored %s authoring origin private and restores its qualified destination without extras', (accountMode) => {
    const authoringOriginV1 = { kind: 'project', accountId: 'account-a',
      workspace: { serverId: 'server-a', workspaceId: 'workspace-a', machineId: 'machine-a', rootPath: '/original' },
      page: 'scripts' };
    const ownerMetadata = { v: 1, work: { authoringOriginV1: { ...authoringOriginV1, future: true,
      workspace: { ...authoringOriginV1.workspace, future: true } } } };
    const envelope = accountMode === 'plain' ? { t: 'plain', v: ownerMetadata } : {
      t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'session_owner_metadata', material: material(7),
        payload: ownerMetadata, randomBytes: deterministicRandomBytes(3) }),
    };
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope,
      ...(accountMode === 'e2ee' ? { material: material(7) } : {}) });
    expect(opened).toEqual({ ok: true, ownerMetadata: { v: 1, work: { authoringOriginV1 } } });
    if (!opened.ok) throw new Error('Expected stored authoring origin');
    const domain = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: projectSessionSharedMetadataV1({ metadata: {} }), ownerMetadata: opened.ownerMetadata,
    });
    expect(domain.work?.authoringOriginV1).toEqual(authoringOriginV1);
    const written = createSessionOwnerMetadataV1({ metadata: domain });
    expect(written).toMatchObject({ ok: true, ownerMetadata: { work: { authoringOriginV1 } } });
    expect(SessionOwnerMetadataV1Schema.safeParse(ownerMetadata).success).toBe(false);
    expect(projectSessionSharedMetadataV1({ metadata: domain })).not.toHaveProperty('work');
    expect(projectSessionSharedMetadataV1({ metadata: domain })).not.toHaveProperty('authoringOriginV1');
    expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: {
      t: 'plain', v: { v: 1, work: { authoringOriginV1: { ...authoringOriginV1, workspace: { machineId: 'machine-a' } } } },
    } }).ok).toBe(false);
  });
  it('does not return a migrated role pointer as a retained plaintext owner field', () => {
    const ref = { kind: 'doc', artifactId: 'old-role-doc' };
    const envelope = { t: 'plain', v: { v: 1, futureOwner: true, work: {
      sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep notes', memoryDocRef: ref },
    } } };
    expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope }).ok).toBe(true);
    const retained = readStoredPlainSessionOwnerMetadataV1(envelope);
    expect(retained).not.toHaveProperty('work.sessionRolesV1.memoryDocRef');
    expect(retained).toHaveProperty('work.promptStack.0.id', 'session.legacy-role-memory');
    expect(retained).toHaveProperty('futureOwner', true);
  });

  it.each(['plain', 'e2ee'] as const)('opens stored %s owner role metadata with additive fields without weakening mode or write admission', (accountMode) => {
    const sessionRolesV1 = { roleId: 'builder', overrides: {}, sessionRoles: {}, notes: 'Keep stored role notes' };
    const ownerMetadata = { v: 1, work: { sessionRolesV1: { ...sessionRolesV1, future: true } } };
    const envelope = accountMode === 'plain' ? { t: 'plain', v: ownerMetadata } : {
      t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'session_owner_metadata', material: material(7),
        payload: ownerMetadata, randomBytes: deterministicRandomBytes(3) }),
    };
    if (accountMode === 'plain') expect(parseSessionOwnerMetadataEnvelopeV1(JSON.stringify(envelope)))
      .toEqual({ t: 'plain', v: { v: 1, work: { sessionRolesV1 } } });
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope,
      ...(accountMode === 'e2ee' ? { material: material(7) } : {}) });
    expect(opened).toEqual({ ok: true, ownerMetadata: { v: 1, work: { sessionRolesV1 } } });
    expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: accountMode === 'plain' ? 'e2ee' : 'plain', envelope,
      material: material(7) }).ok).toBe(false);
    expect(SessionOwnerMetadataV1Schema.safeParse(ownerMetadata).success).toBe(false);
    expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: {
      t: 'plain', v: { v: 1, work: { sessionRolesV1: { ...sessionRolesV1, notes: 42, future: true } } },
    } }).ok).toBe(false);
  });
  it('keeps the reviewer override private and publishes only a strict request-only decision', () => {
    const created = createSessionOwnerMetadataV1({ metadata: { approvalReviewerEnabled: true } });
    expect(created.ownerMetadata.runtime?.approvalReviewerEnabled).toBe(true);
    const claim = { version: 1 as const, origin: 'approvalReviewer' as const, decision: 'approved' as const, scope: 'request' as const };
    const shared = projectSessionSharedMetadataV1({ metadata: { approvalReviewerEnabled: true }, agentState: {
      completedRequests: { read: { tool: 'Read', createdAt: 100, completedAt: 200, status: 'approved', arguments: { sensitive: 'private' }, permissionDecisionClaimV1: claim } },
    } });
    expect(shared).not.toHaveProperty('approvalReviewerEnabled');
    expect(shared.publicAgentState?.completedRequests.read).toEqual({ tool: 'Read', createdAt: 100, completedAt: 200, status: 'approved', permissionDecisionClaimV1: claim });
  });
  it('preserves the current role binding and private role snapshot through canonical metadata normalization', () => {
    const sessionRolesV1 = { overrides: {}, sessionRoles: {}, notes: 'Lead instructions' };
    const created = createSessionOwnerMetadataV1({ metadata: writeSessionRoleIdV1ToMetadata({ work: { sessionRolesV1 } }, 'orchestrator') });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('Producer role metadata rejected');
    expect(created.ownerMetadata.work).toMatchObject({ sessionRolesV1: { ...sessionRolesV1, roleId: 'orchestrator' } });
    const sealed = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: material(7), ownerMetadata: created.ownerMetadata, randomBytes: deterministicRandomBytes(3) });
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', material: material(7), envelope: sealed });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error('Owner role envelope unavailable');
    const domain = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata: {} }), ownerMetadata: opened.ownerMetadata });
    expect(readSessionRoleIdV1(domain)).toBe('orchestrator');
    expect(readSessionRolesV1(domain)).toEqual({ ...sessionRolesV1, roleId: 'orchestrator' });
    expect(domain).not.toHaveProperty('sessionRolesV1');
    const cleared = createSessionOwnerMetadataV1({ metadata: writeSessionRoleIdV1ToMetadata(domain, null) });
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) throw new Error('Cleared role metadata rejected');
    const clearedDomain = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata: {} }), ownerMetadata: cleared.ownerMetadata });
    expect(readSessionRoleIdV1(clearedDomain)).toBeNull();
    expect(readSessionRolesV1(clearedDomain)).toEqual(sessionRolesV1);
    expect(SessionOwnerMetadataV1Schema.safeParse({ ...created.ownerMetadata, work: { ...created.ownerMetadata.work, sessionRolesV1: { ...sessionRolesV1, projectOverrides: {} } } }).success).toBe(false);
    expect(createSessionOwnerMetadataV1({ metadata: { work: { sessionRolesV1, unrecognizedAuthority: true } } })).toMatchObject({ ok: false, error: 'unsupported_owner_metadata' });
    const shared = projectSessionSharedMetadataV1({ metadata: domain });
    expect(shared).not.toHaveProperty('work');
    expect(shared).not.toHaveProperty('sessionRolesV1');
  });
});

function material(byte: number): AccountScopedCryptoMaterial {
  return {
    type: 'dataKey',
    machineKey: Uint8Array.from({ length: 32 }, () => byte),
  };
}

describe('Voice binding owner metadata', () => {
  it.each([{}, { targetServerId: null }, { targetServerId: 'target-home' }])('round-trips existing Voice target scope through the plain owner envelope: %j', (targetScope) => {
    const voiceConversationBindingV1 = {
      v: 1 as const, adapterId: 'local_conversation', controlSessionId: 'control-session',
      transcriptMode: 'native_session' as const, targetSessionId: 'target-session', updatedAt: 25,
      ...targetScope,
    };
    const created = createSessionOwnerMetadataV1({ metadata: { voiceConversationBindingV1 } });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(`Voice owner metadata rejected: ${created.unsupportedFields.join(', ')}`);
    const envelope = createPlainSessionOwnerMetadataEnvelopeV1(created.ownerMetadata);
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error('Voice owner envelope unavailable');
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata: { voiceConversationBindingV1 } });
    expect(sharedMetadata).not.toHaveProperty('voiceConversationBindingV1');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: opened.ownerMetadata }).voiceConversationBindingV1)
      .toEqual(voiceConversationBindingV1);
    expect(createSessionOwnerMetadataV1({ metadata: { voiceConversationBindingV1: { ...voiceConversationBindingV1, targetServerId: 7 } } }).ok).toBe(false);
    expect(createSessionOwnerMetadataV1({ metadata: { voiceConversationBindingV1: { ...voiceConversationBindingV1, unrecognizedAuthority: true } } }).ok).toBe(false);
  });
});

describe('terminal host owner metadata', () => {
  it.each([
    { mode: 'herdr', requested: 'herdr', herdr: { sessionName: 'work', socketPath: '/tmp/herdr.sock', terminalId: 'term_1', paneId: 'w1:p2' } },
    { mode: 'zellij', requested: 'zellij', zellij: { sessionName: 'work', paneId: '9', socketDirV1: '/tmp/zellij' } },
  ])('preserves $mode attachment identity through Account owner seal, open and domain projection', (terminal) => {
    const created = createSessionOwnerMetadataV1({ metadata: { terminal } });
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error('Owner terminal metadata rejected');
    const sealed = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: material(7), ownerMetadata: created.ownerMetadata, randomBytes: deterministicRandomBytes(3) });
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', material: material(7), envelope: sealed });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error('Owner terminal envelope unavailable');
    const domain = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata: {} }), ownerMetadata: opened.ownerMetadata });
    expect(domain.terminal).toEqual(terminal);
    expect(createSessionOwnerMetadataV1({ metadata: projectSessionMetadataForWire({ terminal }) })).toMatchObject({
      ok: true, ownerMetadata: { runtime: { terminal } },
    });
    expect(createSessionOwnerMetadataV1({ metadata: { terminal: { ...terminal, unrecognizedAuthority: true } } })).toMatchObject({ ok: false, error: 'unsupported_owner_metadata' });
    expect(SessionOwnerMetadataV1Schema.safeParse({ ...opened.ownerMetadata, runtime: { ...opened.ownerMetadata.runtime, terminal: { ...terminal, unrecognizedAuthority: true } } }).success).toBe(false);
  });
});

function operationProgress() {
  const request = {
    v: 1 as const,
    idempotencyKey: 'idempotency-1',
    sessionId: 'session-1',
    source: {
      machineId: 'machine-1',
      remoteSessionId: 'native-session-1',
      qualifiedIdentity: {
        v: 1 as const,
        agent: {
          pluginId: 'com.example.agent',
          localId: 'example',
        },
        source: {
          kind: 'jsonl',
          contractVersion: 1,
        },
      },
      linkGeneration: 'link-generation-1',
      sourceGeneration: 'source-generation-1',
      sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root-1' },
    },
    plan: 'materialize' as const,
    targetStorageMode: 'external-linked' as const,
    targetRuntimeMode: null,
  };
  return projectExternalSessionOperationProgressV1({
    v: 1,
    operationId: 'operation-1',
    revision: 1,
    request,
    status: 'running',
    phase: 'validating',
    timeline: resolveExternalSessionOperationTimelineV1(request),
    createdAtMs: 10,
    updatedAtMs: 10,
    priorStableStorage: { state: 'machine_only' },
    currentStorageState: 'machine_only',
    checkpoint: {
      sourcePagesRead: 0,
      stagedItemCount: 0,
      importedItemCount: 0,
      requiredItemFailures: {
        total: 0,
        record: 0,
        media: 0,
        conversion: 0,
        diagnosticsTruncated: false,
      },
    },
    bindings: { operationClaimId: 'private-claim-id' },
    progressProjection: { acknowledgedRevision: null },
    canonicalOwnerEvidence: { linkedSessionRevision: 3 },
    fence: { kind: 'none' },
  });
}

function genericPluginRuntimeDescriptor() {
  return {
    v: 1,
    agentId: 'claude',
    agent: {
      backendMode: 'native',
      providerSessionId: 'claude-session-private',
      agentExtra: {
        owner: 'happier',
        schemaId: 'happier.pluginRuntimeDescriptorExtra',
        v: 1,
        runtimeHandle: {
          backendId: 'claude',
          agentId: 'claude',
          provenance: 'first_party',
          source: { kind: 'bundled' },
        },
      },
    },
  } as const;
}

function genericHostSessionRuntimeDescriptor(params: Readonly<{
  agentId?: string;
  backendId?: string;
  provenance?: 'first_party' | 'external' | 'configured';
}> = {}) {
  const agentId = params.agentId ?? 'claude';
  const backendId = params.backendId ?? agentId;
  return {
    v: 1,
    agentId,
    agent: {
      backendMode: 'native',
      providerSessionId: 'claude-session-private',
      agentExtra: {
        owner: 'happier',
        schemaId: 'happier.hostSessionRuntimeIdentity',
        v: 1,
        runtimeHandle: {
          backendId,
          agentId,
          provenance: params.provenance ?? 'first_party',
        },
      },
    },
  } as const;
}

// Prospective predecessor reader pinned from:
//   ../remote-dev HEAD fae505bdc6916b3c9fa7a67eac3c4c88df759e9b
//   apps/ui/sources/sync/domains/state/storageTypes.ts:29-306
// The real reader is a single top-level safeParse: any missing nested legacy
// identity or non-positive model window rejects the whole metadata object.
const RemoteDevScalarValueAtFae505Schema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);
const RemoteDevCatalogValueOptionAtFae505Schema = z.object({
  value: RemoteDevScalarValueAtFae505Schema,
  name: z.string(),
  description: z.optional(z.string()),
});
const RemoteDevModelOptionAtFae505Schema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.optional(z.string()),
  category: z.optional(z.string()),
  type: z.string(),
  currentValue: RemoteDevScalarValueAtFae505Schema,
  options: z.optional(z.array(RemoteDevCatalogValueOptionAtFae505Schema)),
});
const RemoteDevModelAtFae505Schema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.optional(z.string()),
  contextWindowTokens: z.optional(z.number().check(z.int(), z.positive())),
  modelOptions: z.optional(z.array(RemoteDevModelOptionAtFae505Schema)),
});
const RemoteDevModeCatalogAtFae505Schema = z.object({
  v: z.literal(1),
  provider: z.string(),
  updatedAt: z.number(),
  currentModeId: z.string(),
  availableModes: z.array(z.object({
    id: z.string(),
    name: z.string(),
    description: z.optional(z.string()),
  })),
});
const RemoteDevModelCatalogAtFae505Schema = z.object({
  v: z.literal(1),
  provider: z.string(),
  updatedAt: z.number(),
  currentModelId: z.string(),
  availableModels: z.array(RemoteDevModelAtFae505Schema),
});
const RemoteDevConfigCatalogAtFae505Schema = z.object({
  v: z.literal(1),
  provider: z.string(),
  updatedAt: z.number(),
  configOptions: z.array(z.object({
    id: z.string(),
    name: z.string(),
    description: z.optional(z.string()),
    category: z.optional(z.string()),
    type: z.string(),
    currentValue: RemoteDevScalarValueAtFae505Schema,
    options: z.optional(z.array(RemoteDevCatalogValueOptionAtFae505Schema)),
  })),
});
const RemoteDevRuntimeDescriptorAtFae505Schema = z.looseObject({
  v: z.literal(1),
  providerId: z.string(),
  provider: z.looseObject({
    backendMode: z.optional(z.string()),
    vendorSessionId: z.optional(z.string()),
    serverBaseUrl: z.optional(z.string()),
    serverBaseUrlExplicit: z.optional(z.boolean()),
    resumeStrategy: z.optional(z.string()),
    sessionFile: z.optional(z.string()),
    providerExtra: z.optional(z.looseObject({
      owner: z.string(),
      schemaId: z.string(),
      v: z.number().check(z.int(), z.positive()),
    })),
  }),
});
const RemoteDevMetadataReaderAtFae505Schema = z.looseObject({
  path: z.pipe(z.nullish(z.string()), z.transform((value) =>
    typeof value === 'string' ? value : '')),
  host: z.pipe(z.nullish(z.string()), z.transform((value) =>
    typeof value === 'string' ? value : '')),
  agentRuntimeDescriptorV1:
    z.optional(RemoteDevRuntimeDescriptorAtFae505Schema),
  handoffV1: z.optional(z.object({
    v: z.literal(1),
    sourceMachineId: z.string(),
    targetMachineId: z.string(),
    providerId: z.string(),
    sessionStorageBefore: z.enum(['direct', 'persisted']),
    sessionStorageAfter: z.enum(['direct', 'persisted']),
    transportStrategy: z.enum(['direct_peer', 'server_routed_stream']),
    completedAtMs: z.number(),
    sourceWorkspaceRootPath: z.optional(z.string()),
    targetWorkspaceRootPath: z.optional(z.string()),
  })),
  acpHistoryImportV1: z.optional(z.object({
    v: z.literal(1),
    provider: z.string(),
    remoteSessionId: z.string(),
    importedAt: z.number(),
    lastImportedFingerprint: z.optional(z.string()),
  })),
  acpSessionModesV1: z.optional(RemoteDevModeCatalogAtFae505Schema),
  sessionModesV1: z.optional(RemoteDevModeCatalogAtFae505Schema),
  acpSessionModelsV1: z.optional(RemoteDevModelCatalogAtFae505Schema),
  sessionModelsV1: z.optional(RemoteDevModelCatalogAtFae505Schema),
  acpConfigOptionsV1: z.optional(RemoteDevConfigCatalogAtFae505Schema),
  sessionConfigOptionsV1: z.optional(RemoteDevConfigCatalogAtFae505Schema),
  forkV1: z.optional(z.object({
    v: z.literal(1),
    parentSessionId: z.string(),
    parentCutoffSeqInclusive: z.number(),
    createdAtMs: z.number(),
    strategy: z.string(),
    providerHint: z.optional(z.object({
      providerId: z.optional(z.string()),
      backendMode: z.optional(z.string()),
      vendorSessionId: z.optional(z.string()),
    })),
  })),
});

describe('session metadata privacy envelopes v1', () => {
  it('preserves provider session identity bytes in owner-native and fork metadata', () => {
    const providerSessionId = '  provider\nses/AB+cd==  ';
    const parsed = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      nativeSession: {
        codexSessionId: providerSessionId,
        providerSessionInfoV1: {
          v: 1,
          provider: 'codex',
          sessionId: providerSessionId,
          observedAt: 1,
        },
      },
      history: {
        forkV1: {
          v: 1,
          parentSessionId: 'parent',
          parentCutoffSeqInclusive: 0,
          createdAtMs: 1,
          strategy: 'provider_native',
          agentHint: { agentSessionId: providerSessionId },
        },
      },
    });
    expect(parsed.nativeSession?.codexSessionId).toBe(providerSessionId);
    expect(parsed.nativeSession?.providerSessionInfoV1?.sessionId)
      .toBe(providerSessionId);
    expect(parsed.history?.forkV1?.agentHint?.agentSessionId)
      .toBe(providerSessionId);
    expect(SessionOwnerMetadataV1Schema.safeParse({
      v: 1,
      nativeSession: { codexSessionId: ' \n\t ' },
    }).success).toBe(false);
  });

  it('normalizes released v1 bundled short Connected Account keys into current v2 Session metadata', () => {
    const parsed = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      connectedServices: {
        connectedServices: {
          v: 1,
          bindingsByServiceId: {
            'openai-codex': {
              source: 'connected',
              selection: 'profile',
              profileId: 'work',
            },
          },
        },
      },
    });

    expect(parsed.connectedServices?.connectedServices).toEqual({
      v: 2,
      bindingsByServiceId: {
        'happier.agent.codex/openai-codex': {
          source: 'connected',
          selection: 'profile',
          profileId: 'work',
        },
      },
    });
  });

  it('reserves the owner-metadata ciphertext byte apart from predecessor Account drafts', () => {
    const ciphertext = sealSessionOwnerMetadataV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: material(6),
      ownerMetadata: { v: 1 },
      randomBytes: deterministicRandomBytes(1),
    });
    const predecessorDraftTagged = decodeBase64(ciphertext, 'base64');
    predecessorDraftTagged[1] = 10;

    expect(decodeBase64(ciphertext, 'base64')[1]).toBe(26);
    expect(isSessionOwnerMetadataCiphertextV1(ciphertext)).toBe(true);
    expect(isSessionOwnerMetadataCiphertextV1(
      encodeBase64(predecessorDraftTagged, 'base64'),
    )).toBe(false);
  });

  it('re-envelopes deployed Antigravity runtime identity without host interpretation', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        agentRuntimeDescriptorV1: {
          v: 1,
          providerId: 'antigravity',
          provider: {
            runtimeMode: 'cliPrint',
            providerSessionId: 'stale-cli-conversation',
            providerExtra: {
              owner: 'antigravity',
              schemaId: 'antigravity.agentRuntimeDescriptorExtra',
              v: 1,
              runtimeHandle: {
                runtimeMode: 'sdk',
                providerSessionId: 'localharness-session-1',
                localharnessSessionId: 'localharness-session-1',
              },
            },
          },
        },
      },
    });

    expect(created).toMatchObject({
      ok: true,
      ownerMetadata: {
        nativeSession: {
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'antigravity',
            agent: {
              runtimeMode: 'cliPrint',
              providerSessionId: 'stale-cli-conversation',
              agentExtra: {
                owner: 'antigravity',
                schemaId: 'antigravity.agentRuntimeDescriptorExtra',
                v: 1,
                runtimeHandle: {
                  runtimeMode: 'sdk',
                  providerSessionId: 'localharness-session-1',
                  localharnessSessionId: 'localharness-session-1',
                },
              },
            },
          },
        },
      },
    });
    if (!created.ok) return;
    expect(projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: created.ownerMetadata,
    })).toMatchObject({
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'antigravity',
        agent: {
          runtimeMode: 'cliPrint',
          providerSessionId: 'stale-cli-conversation',
        },
      },
    });
  });

  it('admits only the exact canonical padded Base64 spelling of kind-26 ciphertext', () => {
    for (const nonString of [undefined, null, 1, {}, []]) {
      expect(Reflect.apply(isSessionOwnerMetadataCiphertextV1, undefined, [nonString])).toBe(false);
    }
    const canonicalCiphertext =
      'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==';
    const caseOnlyDistinctCiphertext =
      'oRoBAGMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==';
    const lenientAliases = [
      `${canonicalCiphertext}\n`,
      `${canonicalCiphertext.slice(0, 12)}!${canonicalCiphertext.slice(12)}`,
      canonicalCiphertext.slice(0, -2),
      `${canonicalCiphertext.slice(0, -3)}B==`,
    ];

    expect(isSessionOwnerMetadataCiphertextV1(canonicalCiphertext)).toBe(true);
    expect(SessionOwnerMetadataCiphertextV1Schema.safeParse(canonicalCiphertext).success)
      .toBe(true);
    expect(isSessionOwnerMetadataCiphertextV1(caseOnlyDistinctCiphertext))
      .toBe(true);
    expect(SessionOwnerMetadataCiphertextV1Schema.safeParse(
      caseOnlyDistinctCiphertext,
    ).success).toBe(true);
    expect(caseOnlyDistinctCiphertext).not.toBe(canonicalCiphertext);
    expect(caseOnlyDistinctCiphertext.toLowerCase())
      .toBe(canonicalCiphertext.toLowerCase());

    for (const alias of lenientAliases) {
      expect(decodeBase64(alias, 'base64'))
        .toEqual(decodeBase64(canonicalCiphertext, 'base64'));
      expect(isSessionOwnerMetadataCiphertextV1(alias)).toBe(false);
      expect(SessionOwnerMetadataCiphertextV1Schema.safeParse(alias).success)
        .toBe(false);
    }
  });


  it('carries an admitted envelope through Account-mode checks without reparsing it', () => {
    const ciphertext = 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==';
    const parsed = parseSessionOwnerMetadataEnvelopeV1(JSON.stringify({ t: 'encrypted', c: ciphertext }));
    if (!parsed) throw new Error('Expected parsed owner envelope');
    const admitted = validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({ accountMode: 'e2ee', envelope: parsed });
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) throw new Error('Expected admitted encrypted envelope');
    const reread = admitted.envelope;
    expect(reread).toBe(parsed);
    expect(validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({ accountMode: 'plain', envelope: reread }))
      .toEqual({ ok: false, reason: 'account_mode_mismatch' });
    // A new external input still receives complete strict admission.
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse({ ...reread }).success).toBe(true);
    if (reread.t !== 'encrypted') throw new Error('Expected encrypted envelope');
    reread.c = `${ciphertext}\n`;
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse(reread).success).toBe(false);
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse({ ...admitted.envelope, forgedAuthority: true }).success).toBe(false);

  });

  it.each(['plain', 'e2ee'] as const)('round-trips a Replay seed above the old field clamp through an admitted %s envelope', (accountMode) => {
    const seedText = 'S'.repeat(1_000_001);
    const createReplayOwner = (text: string) => createSessionOwnerMetadataV1({
      metadata: {
        replaySeedV1: {
          v: 1,
          seedText: text,
          sourceSessionId: 'source-session',
          sourceCutoffSeqInclusive: 7,
          createdAtMs: 1,
        },
      },
    });
    expect(createReplayOwner('valid control seed').ok).toBe(true);
    const created = createReplayOwner(seedText);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const envelope = accountMode === 'plain'
      ? createPlainSessionOwnerMetadataEnvelopeV1(created.ownerMetadata)
      : sealSessionOwnerMetadataEnvelopeV1({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: material(6),
          ownerMetadata: created.ownerMetadata,
          randomBytes: deterministicRandomBytes(1),
        });
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse(envelope).success).toBe(true);
    const opened = openSessionOwnerMetadataEnvelopeV1({
      accountMode,
      envelope,
      ...(accountMode === 'e2ee' ? { material: material(6) } : {}),
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.ownerMetadata.history?.replaySeedV1?.seedText.length).toBe(seedText.length);
    expect(opened.ownerMetadata.history?.replaySeedV1?.seedText).toBe(seedText);
  });

  it('opens only the explicit Session owner-envelope branch', () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        path: '/private/workspace',
        machineId: 'machine-1',
      },
    });
    const plain = createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata);
    const encrypted = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: material(6),
      ownerMetadata,
      randomBytes: deterministicRandomBytes(1),
    });

    expect(SessionOwnerMetadataEnvelopeV1Schema.parse(plain)).toEqual(plain);
    expect(SessionOwnerMetadataEnvelopeV1Schema.parse(encrypted))
      .toEqual(encrypted);
    expect(parseSessionOwnerMetadataEnvelopeV1(
      encodeSessionOwnerMetadataEnvelopeV1(plain),
    )).toEqual(plain);
    expect(parseSessionOwnerMetadataEnvelopeV1(
      encodeSessionOwnerMetadataEnvelopeV1(encrypted),
    )).toEqual(encrypted);
    expect(parseSessionOwnerMetadataEnvelopeV1(encrypted.c)).toBeNull();
    expect(parseSessionOwnerMetadataEnvelopeV1(
      JSON.stringify(encrypted.c),
    )).toBeNull();
    expect(parseSessionOwnerMetadataEnvelopeV1(
      JSON.stringify({ ...plain, privateBag: {} }),
    )).toEqual(plain);
    expect(parseSessionOwnerMetadataEnvelopeV1(JSON.stringify({
      ciphertext: encrypted.c,
    }))).toBeNull();
    expect(parseSessionOwnerMetadataEnvelopeV1('not-json')).toBeNull();
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse(encrypted.c).success)
      .toBe(false);
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'plain',
      envelope: plain,
    })).toEqual({ ok: true, ownerMetadata });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee',
      envelope: encrypted,
    })).toEqual({ ok: false, reason: 'material_unavailable' });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee',
      envelope: encrypted,
      material: material(6),
    })).toEqual({ ok: true, ownerMetadata });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee',
      envelope: encrypted,
      material: material(7),
    })).toEqual({ ok: false, reason: 'invalid_ciphertext' });
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse({
      ...plain,
      c: encrypted.c,
    }).success).toBe(false);
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse({
      ...encrypted,
      v: ownerMetadata,
    }).success).toBe(false);
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse({
      t: 'encrypted',
      c: 'not-owner-metadata-ciphertext',
    }).success).toBe(false);
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse({
      t: 'plain',
      v: {
        ...ownerMetadata,
        privateBag: {},
      },
    }).success).toBe(false);
    expect(SessionOwnerMetadataEnvelopeV1Schema.safeParse({
      ciphertext: encrypted.c,
    }).success).toBe(false);
  });

  it('strictly admits the public Agent runtime capability vocabulary', () => {
    const ownerMetadata = {
      v: 1 as const,
      runtime: {
        agentRuntimeCapabilitiesV1: {
          localControl: {
            supported: true,
            topology: 'shared' as const,
            attachStrategy: 'provider_attach' as const,
            remoteWritable: true,
          },
          sessionStorage: { direct: true, persisted: true },
          sessionCapabilities: {
            sessionListing: 'supported' as const,
            sessionFork: {
              conversation: 'supported' as const,
              fromMessage: 'unsupported' as const,
              protocol: 'acp' as const,
            },
            sessionRollback: { conversation: 'unsupported' as const },
          },
          tools: { delivery: 'native_mcp' as const, support: 'supported' as const },
          handoff: {
            vendorStateTransfer: 'unsupported' as const,
            requiresExplicitSessionId: true,
          },
          executionRun: { supported: true },
        },
      },
    };

    expect(SessionOwnerMetadataV1Schema.parse(ownerMetadata)).toEqual(ownerMetadata);
    expect(SessionOwnerMetadataV1Schema.safeParse({
      ...ownerMetadata,
      runtime: {
        agentRuntimeCapabilitiesV1: {
          ...ownerMetadata.runtime.agentRuntimeCapabilitiesV1,
          sessionCapabilities: {
            ...ownerMetadata.runtime.agentRuntimeCapabilitiesV1.sessionCapabilities,
            sessionFork: {
              ...ownerMetadata.runtime.agentRuntimeCapabilitiesV1.sessionCapabilities.sessionFork,
              providerBackendMode: 'acp',
            },
          },
        },
      },
    }).success).toBe(false);
    expect(SessionOwnerMetadataV1Schema.safeParse({
      ...ownerMetadata,
      runtime: {
        agentRuntimeCapabilitiesV1: {
          ...ownerMetadata.runtime.agentRuntimeCapabilitiesV1,
          sessionCapabilities: {
            ...ownerMetadata.runtime.agentRuntimeCapabilitiesV1.sessionCapabilities,
            usageLimitRecovery: { checkNow: 'supported', undeclaredOperation: 'supported' },
          },
        },
      },
    }).success).toBe(false);
  });

  it('preserves opened-runtime usage reporting through the owner envelope and compatibility projection', () => {
    for (const usageReporting of ['supported', 'unsupported'] as const) {
      const created = createSessionOwnerMetadataV1({ metadata: { agentRuntimeCapabilitiesV1: {
        sessionCapabilities: {
          sessionListing: 'unsupported',
          sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
          sessionRollback: { conversation: 'unsupported' },
          usageReporting,
        },
      } } });
      expect(created.ok).toBe(true);
      if (!created.ok) throw new Error('Runtime publication rejected');
      const projected = projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: projectSessionSharedMetadataV1({ metadata: {} }), ownerMetadata: created.ownerMetadata,
      });
      expect(projected.agentRuntimeCapabilitiesV1?.sessionCapabilities?.usageReporting).toBe(usageReporting);
    }
  });

  it('preserves opened-runtime compaction and usage recovery through the owner envelope', () => {
    const publish = (compaction: unknown) => createSessionOwnerMetadataV1({ metadata: {
      agentRuntimeCapabilitiesV1: { sessionCapabilities: {
        sessionListing: 'unsupported',
        sessionFork: { conversation: 'unsupported', fromMessage: 'unsupported' },
        sessionRollback: { conversation: 'unsupported' },
        usageLimitRecovery: { checkNow: 'supported' },
        compaction,
      } },
    } });
    for (const compaction of [
      { events: true, manual: true, idle: { mode: 'host', defaultEnabled: true, defaultMinContextTokens: 200000 } },
      { events: true, idle: { mode: 'native', defaultEnabled: true, defaultMinContextTokens: 200000, nativeHonorsMinimum: true } },
      null,
    ]) {
      const created = publish(compaction);
      expect(created.ok).toBe(true);
      if (!created.ok) throw new Error('Runtime publication rejected');
      const projected = projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: projectSessionSharedMetadataV1({ metadata: {} }), ownerMetadata: created.ownerMetadata,
      });
      expect(projected.agentRuntimeCapabilitiesV1?.sessionCapabilities?.compaction).toEqual(compaction);
      expect(projected.agentRuntimeCapabilitiesV1?.sessionCapabilities?.usageLimitRecovery).toEqual({ checkNow: 'supported' });
    }
    expect(publish({ manual: 'supported' }).ok).toBe(false);
    expect(publish({ events: true, idle: { mode: 'native', defaultEnabled: true, defaultMinContextTokens: 200000 } }).ok).toBe(false);
  });

  it('uses Account mode, independently of Session mode, as owner-envelope authority', () => {
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        path: '/private/workspace',
        machineId: 'machine-1',
      },
    });
    const plain = createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata);
    const encrypted = sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: material(6),
      ownerMetadata,
      randomBytes: deterministicRandomBytes(1),
    });

    // Account plain + Session E2EE: owner metadata remains Account-scoped plain.
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'plain',
      envelope: plain,
    })).toEqual({ ok: true, ownerMetadata });

    // Account E2EE + Session plain: owner metadata remains Account-scoped encrypted.
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee',
      envelope: encrypted,
      material: material(6),
    })).toEqual({ ok: true, ownerMetadata });

    expect(validateSessionOwnerMetadataEnvelopeForAccountModeV1({
      accountMode: 'plain',
      envelope: encrypted,
    })).toEqual({ ok: false, reason: 'account_mode_mismatch' });
    expect(validateSessionOwnerMetadataEnvelopeForAccountModeV1({
      accountMode: 'e2ee',
      envelope: plain,
    })).toEqual({ ok: false, reason: 'account_mode_mismatch' });
    expect(validateSessionOwnerMetadataEnvelopeForAccountModeV1({
      accountMode: 'plain',
      envelope: { t: 'plain', v: { ...ownerMetadata, privateBag: {} } },
    })).toEqual({ ok: false, reason: 'invalid_envelope' });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'plain',
      envelope: { t: 'plain', v: { ...ownerMetadata, privateBag: {} } },
    })).toEqual({ ok: true, ownerMetadata });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'plain',
      envelope: encrypted,
      material: material(6),
    })).toEqual({ ok: false, reason: 'account_mode_mismatch' });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee',
      envelope: plain,
    })).toEqual({ ok: false, reason: 'account_mode_mismatch' });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee',
      envelope: encrypted,
    })).toEqual({ ok: false, reason: 'material_unavailable' });
    expect(openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee',
      envelope: encrypted,
      material: material(7),
    })).toEqual({ ok: false, reason: 'invalid_ciphertext' });
  });

  it('persists only the canonical applied startup-instructions marker', () => {
    const canonicalOwnerMetadata = {
      v: 1,
      system: {
        placementOrigin: {
          kind: 'machine_pool',
          poolId: '0191f11b-4ab2-7ef2-8dd2-268abc9c191f',
        },
        voiceAgentStartupInstructionsV1: {
          v: 1,
          id: 'happier.global_voice_agent',
          revision: 1,
        },
      },
    } as const;

    expect(SessionOwnerMetadataV1Schema.parse(canonicalOwnerMetadata))
      .toEqual(canonicalOwnerMetadata);
    expect(SessionOwnerMetadataV1Schema.safeParse({
      ...canonicalOwnerMetadata,
      system: {
        ...canonicalOwnerMetadata.system,
        placementOrigin: {
          ...canonicalOwnerMetadata.system.placementOrigin,
          name: 'Private pool',
        },
      },
    }).success).toBe(false);
    expect(SessionOwnerMetadataV1Schema.safeParse({
      ...canonicalOwnerMetadata,
      system: {
        voiceAgentStartupInstructionsV1: {
          ...canonicalOwnerMetadata.system.voiceAgentStartupInstructionsV1,
          revision: 0,
        },
      },
    }).success).toBe(false);
    expect(SessionOwnerMetadataV1Schema.safeParse({
      ...canonicalOwnerMetadata,
      system: {
        voiceAgentStartupInstructionsV1: {
          ...canonicalOwnerMetadata.system.voiceAgentStartupInstructionsV1,
          id: 'Happier Voice',
        },
      },
    }).success).toBe(false);
  });

  it('strictly owns the layout-v1 persisted tuple and PATCH transport shapes', () => {
    const ownerCiphertext = sealSessionOwnerMetadataV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: material(6),
      ownerMetadata: { v: 1 },
      randomBytes: deterministicRandomBytes(1),
    });
    const tuple = {
      metadataLayoutVersion: 1,
      sharedMetadata: {
        ciphertext: 'shared-ciphertext',
        version: 3,
      },
      ownerMetadata: {
        t: 'plain',
        v: { v: 1 },
      },
      agentState: {
        ciphertext: null,
        version: 5,
      },
    } as const;
    expect(SessionMetadataEnvelopeTupleV1Schema.parse(tuple)).toEqual(tuple);
    expect(SessionMetadataEnvelopeTupleV1Schema.parse({
      ...tuple,
      ownerMetadata: {
        t: 'encrypted',
        c: ownerCiphertext,
      },
    })).toEqual({
      ...tuple,
      ownerMetadata: {
        t: 'encrypted',
        c: ownerCiphertext,
      },
    });
    expect(SessionMetadataEnvelopeTupleV1Schema.safeParse({
      ...tuple,
      metadataLayoutVersion: 2,
    }).success).toBe(false);
    expect(SessionMetadataEnvelopeTupleV1Schema.safeParse({
      ...tuple,
      ownerMetadata: {
        ...tuple.ownerMetadata,
        version: 3,
      },
    }).success).toBe(false);
    expect(SessionMetadataEnvelopeTupleV1Schema.safeParse({
      ...tuple,
      ownerMetadata: {
        ciphertext: ownerCiphertext,
      },
    }).success).toBe(false);

    const ownerPatch = {
      mode: 'owner',
      metadataLayoutVersion: 1,
      publisherPrecondition: {
        machineId: 'machine-1',
        committedFenceMs: 1_000,
        publisherGeneration: '1',
      },
      expectedOwnerMetadata: {
        t: 'encrypted',
        c: ownerCiphertext,
      },
      sharedMetadata: {
        ciphertext: 'next-shared-ciphertext',
        expectedVersion: 3,
      },
      ownerMetadata: {
        t: 'plain',
        v: { v: 1 },
      },
      agentState: {
        ciphertext: 'next-agent-state-ciphertext',
        expectedVersion: 5,
      },
    } as const;
    const sharedEditorPatch = {
      mode: 'shared_editor',
      metadataLayoutVersion: 1,
      sharedMetadata: {
        ciphertext: 'editor-shared-ciphertext',
        expectedVersion: 3,
      },
    } as const;
    expect(SessionMetadataTuplePatchV1Schema.parse(ownerPatch))
      .toEqual(ownerPatch);
    expect(SessionMetadataTuplePatchV1Schema.parse({ ...ownerPatch, projectKey: 'accepted-project' }))
      .toEqual({ ...ownerPatch, projectKey: 'accepted-project' });
    // `null` is the owner's "in no Project" classification.
    expect(SessionMetadataTuplePatchV1Schema.parse({ ...ownerPatch, projectKey: null }))
      .toEqual({ ...ownerPatch, projectKey: null });
    for (const projectKey of ['', '  ']) {
      expect(SessionMetadataTuplePatchV1Schema.safeParse({ ...ownerPatch, projectKey }).success).toBe(false);
    }
    expect(SessionMetadataTuplePatchV1Schema.safeParse({ ...sharedEditorPatch, projectKey: 'accepted-project' }).success)
      .toBe(false);
    const activitySummaryV1 = {
      pendingPermissionRequestCount: 1,
      pendingUserActionRequestCount: 1,
      pendingRequestNewestCreatedAt: 250,
    } as const;
    expect(SessionMetadataTuplePatchV1Schema.parse({ ...ownerPatch, activitySummaryV1 }))
      .toEqual({ ...ownerPatch, activitySummaryV1 });
    const requestSummary = { ...activitySummaryV1, newUserActionRequiredOccurrences: [{
      requestId: 'question', sourceTurnId: 'turn-question', requestKind: 'user_action', occurredAt: 250,
      followEvent: { kind: 'needs_you', type: 'decision', mode: 'wait', handling: 'person' },
    }] };
    expect(SessionMetadataTuplePatchV1Schema.parse({ ...ownerPatch, activitySummaryV1: requestSummary }))
      .toEqual({ ...ownerPatch, activitySummaryV1: requestSummary });
    // A newer computer's additions are dropped; the request itself is never refused for them.
    const occurrence = requestSummary.newUserActionRequiredOccurrences[0]!;
    expect(SessionMetadataTuplePatchV1Schema.parse({ ...ownerPatch, activitySummaryV1: {
      ...requestSummary, laterSummaryField: 1,
      newUserActionRequiredOccurrences: [{ ...occurrence, accountId: 'other' }],
    } })).toEqual({ ...ownerPatch, activitySummaryV1: requestSummary });
    const { followEvent: _followEvent, ...withoutFollowEvent } = occurrence;
    expect(SessionMetadataTuplePatchV1Schema.parse({ ...ownerPatch, activitySummaryV1: {
      ...requestSummary, newUserActionRequiredOccurrences: [{ ...occurrence, followEvent: { ...occurrence.followEvent, laterField: 1 } }],
    } })).toMatchObject({ activitySummaryV1: { newUserActionRequiredOccurrences: [withoutFollowEvent] } });
    expect(SessionMetadataTuplePatchV1Schema.safeParse({ ...sharedEditorPatch, activitySummaryV1 }).success)
      .toBe(false);
    const sharedActionConfirmationSummaryV1 = { pendingPermissionRequestCount: 1 };
    for (const patch of [ownerPatch, sharedEditorPatch]) {
      expect(SessionMetadataTuplePatchV1Schema.parse({ ...patch, sharedActionConfirmationSummaryV1 }))
        .toEqual({ ...patch, sharedActionConfirmationSummaryV1 });
    }
    for (const summary of [
      { pendingPermissionRequestCount: -1 },
      { pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 1 },
      { pendingPermissionRequestCount: 2_147_483_648 },
    ]) expect(SessionMetadataTuplePatchV1Schema.safeParse({ ...sharedEditorPatch,
      sharedActionConfirmationSummaryV1: summary }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({ ...sharedEditorPatch,
      mutationIntent: 'rename_session', sharedActionConfirmationSummaryV1 }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...ownerPatch,
      publisherPrecondition: {
        ...ownerPatch.publisherPrecondition,
        reusablePermit: true,
      },
    }).success).toBe(false);
    const {
      expectedOwnerMetadata: _missingExpectedOwnerMetadata,
      ...ownerPatchWithoutExpectedOwnerMetadata
    } = ownerPatch;
    expect(SessionMetadataTuplePatchV1Schema.safeParse(
      ownerPatchWithoutExpectedOwnerMetadata,
    ).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...ownerPatch,
      expectedOwnerMetadataCiphertext: ownerCiphertext,
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.parse(sharedEditorPatch))
      .toEqual(sharedEditorPatch);
    expect(SessionMetadataTuplePatchV1Schema.parse({
      ...sharedEditorPatch,
      mutationIntent: 'rename_session',
    })).toEqual({ ...sharedEditorPatch, mutationIntent: 'rename_session' });
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...sharedEditorPatch,
      mutationIntent: 'ordinary_metadata_write',
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...sharedEditorPatch,
      ownerMetadata: { ciphertext: 'must-not-be-observable' },
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...sharedEditorPatch,
      agentState: { ciphertext: null, expectedVersion: 5 },
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...sharedEditorPatch,
      publisherPrecondition: ownerPatch.publisherPrecondition,
    }).success).toBe(false);
  });

  it('admits the inactive-model-intent expectation only on owner metadata patches', () => {
    const ownerCiphertext = sealSessionOwnerMetadataV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: material(6),
      ownerMetadata: { v: 1 },
      randomBytes: deterministicRandomBytes(1),
    });
    const sessionExpectation = {
      kind: 'inactive_model_intent',
    } as const;
    const ownerPatch = {
      mode: 'owner_inactive_model_intent',
      metadataLayoutVersion: 1,
      sessionExpectation,
      expectedOwnerMetadata: {
        t: 'encrypted',
        c: ownerCiphertext,
      },
      sharedMetadata: {
        ciphertext: 'next-shared-ciphertext',
        expectedVersion: 3,
      },
      ownerMetadata: {
        t: 'encrypted',
        c: ownerCiphertext,
      },
      agentState: {
        ciphertext: null,
        expectedVersion: 5,
      },
    } as const;

    expect(
      SessionMetadataInactiveModelIntentExpectationV1Schema.parse(
        sessionExpectation,
      ),
    ).toEqual(sessionExpectation);
    expect(
      SessionMetadataInactiveModelIntentOwnerPatchV1Schema.parse(ownerPatch),
    ).toEqual(ownerPatch);
    expect(
      SessionMetadataInactiveModelIntentOwnerPatchV1Schema.safeParse({
        ...ownerPatch,
        publisherPrecondition: {
          machineId: 'machine-1',
          committedFenceMs: 1_000,
          publisherGeneration: '1',
        },
      }).success,
    ).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse(ownerPatch).success)
      .toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...ownerPatch,
      mode: 'owner',
    }).success).toBe(false);
    expect(
      SessionMetadataInactiveModelIntentExpectationV1Schema.safeParse({
        ...sessionExpectation,
        active: false,
      }).success,
    ).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      mode: 'shared_editor',
      metadataLayoutVersion: 1,
      sessionExpectation,
      sharedMetadata: {
        ciphertext: 'editor-shared-ciphertext',
        expectedVersion: 3,
      },
    }).success).toBe(false);

    const conditionedLegacyPatch = {
      inactiveModelIntent: {
        metadata: {
          ciphertext: 'legacy-model-intent-ciphertext',
          expectedVersion: 3,
        },
        sessionExpectation,
      },
    } as const;
    expect(
      SessionMetadataInactiveModelIntentPatchV1Schema.parse(
        conditionedLegacyPatch,
      ),
    ).toEqual(conditionedLegacyPatch);
    expect(SessionMetadataInactiveModelIntentPatchV1Schema.safeParse({
      ...conditionedLegacyPatch,
      metadata: conditionedLegacyPatch.inactiveModelIntent.metadata,
    }).success).toBe(false);

    const releasedLegacyPatchSchema = z.object({
      metadata: z.optional(z.object({
        ciphertext: z.string(),
        expectedVersion: z.number(),
      })),
      agentState: z.optional(z.object({
        ciphertext: z.nullable(z.string()),
        expectedVersion: z.number(),
      })),
    });
    expect(releasedLegacyPatchSchema.parse(conditionedLegacyPatch))
      .toEqual({});
  });

  it('admits only the exact complete layout-zero owner migration tuple', () => {
    const ownerCiphertext = sealSessionOwnerMetadataV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: material(6),
      ownerMetadata: { v: 1 },
      randomBytes: deterministicRandomBytes(1),
    });
    const migrationPatch = {
      mode: 'owner_migration',
      expectedAccountEncryptionMode: 'e2ee',
      expectedAccountContentPublicKeyFingerprint:
        'content-public-key-sha256:b6e2f1b418486b2714dd42bc21bffd2a9099e988572c4885713e19923cc774a6',
      source: {
        metadataLayoutVersion: 0,
        metadata: {
          version: 3,
          ciphertext: 'legacy-metadata-ciphertext',
        },
        ownerMetadata: null,
        agentState: {
          version: 5,
          ciphertext: null,
        },
      },
      target: {
        metadataLayoutVersion: 1,
        sharedMetadata: {
          ciphertext: 'shared-metadata-ciphertext',
        },
        ownerMetadata: {
          t: 'encrypted',
          c: ownerCiphertext,
        },
        agentState: {
          ciphertext: 'next-agent-state-ciphertext',
        },
      },
    } as const;

    expect(SessionMetadataTuplePatchV1Schema.parse(migrationPatch))
      .toEqual(migrationPatch);
    expect(SessionMetadataTuplePatchV1Schema.parse({
      ...migrationPatch,
      expectedAccountEncryptionMode: 'plain',
      expectedAccountContentPublicKeyFingerprint: null,
      target: {
        ...migrationPatch.target,
        ownerMetadata: {
          t: 'plain',
          v: { v: 1 },
        },
      },
    })).toEqual({
      ...migrationPatch,
      expectedAccountEncryptionMode: 'plain',
      expectedAccountContentPublicKeyFingerprint: null,
      target: {
        ...migrationPatch.target,
        ownerMetadata: {
          t: 'plain',
          v: { v: 1 },
        },
      },
    });
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      expectedAccountEncryptionMode: 'plain',
    }).success).toBe(false);
    const {
      expectedAccountEncryptionMode: _missingAccountMode,
      ...migrationWithoutAccountMode
    } = migrationPatch;
    expect(SessionMetadataTuplePatchV1Schema.safeParse(
      migrationWithoutAccountMode,
    ).success).toBe(false);
    const {
      expectedAccountContentPublicKeyFingerprint: _missingAccountFingerprint,
      ...migrationWithoutAccountFingerprint
    } = migrationPatch;
    expect(SessionMetadataTuplePatchV1Schema.safeParse(
      migrationWithoutAccountFingerprint,
    ).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      expectedAccountContentPublicKeyFingerprint:
        'content-public-key-sha256:not-canonical',
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      target: {
        ...migrationPatch.target,
        agentState: { ciphertext: null },
      },
    }).success).toBe(true);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      mode: 'owner',
    }).success).toBe(false);
    const {
      ownerMetadata: _missingSourceOwnerMetadata,
      ...sourceWithoutOwnerMetadata
    } = migrationPatch.source;
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      source: sourceWithoutOwnerMetadata,
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      source: {
        ...migrationPatch.source,
        ownerMetadata: ownerCiphertext,
      },
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      source: {
        ...migrationPatch.source,
        metadataVersion: 3,
      },
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      source: {
        ...migrationPatch.source,
        metadata: {
          ...migrationPatch.source.metadata,
          version: Number.MAX_SAFE_INTEGER + 1,
        },
      },
    }).success).toBe(false);
    const {
      agentState: _missingTargetAgentState,
      ...targetWithoutAgentState
    } = migrationPatch.target;
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      target: targetWithoutAgentState,
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      target: {
        ...migrationPatch.target,
        sharedMetadata: {
          ...migrationPatch.target.sharedMetadata,
          version: 4,
        },
      },
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      target: {
        ...migrationPatch.target,
        metadata: { ciphertext: 'former-target-name' },
      },
    }).success).toBe(false);
    expect(SessionMetadataTuplePatchV1Schema.safeParse({
      ...migrationPatch,
      target: {
        ...migrationPatch.target,
        ownerMetadata: {
          t: 'encrypted',
          c: 'not-owner-metadata-ciphertext',
        },
      },
    }).success).toBe(false);
  });

  it('admits exactly owner-full or participant/public null-state recipient projections', () => {
    const ownerCiphertext = sealSessionOwnerMetadataV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: material(6),
      ownerMetadata: { v: 1 },
      randomBytes: deterministicRandomBytes(1),
    });
    const sharedProjection = {
      metadata: 'shared-ciphertext',
      metadataVersion: 3,
      metadataLayoutVersion: 1,
      agentState: null,
      agentStateVersion: 5,
    } as const;
    const ownerProjection = {
      ...sharedProjection,
      ownerMetadata: {
        t: 'plain',
        v: { v: 1 },
      },
      agentState: null,
      agentStateVersion: 5,
    } as const;

    expect(SessionMetadataRecipientProjectionV1Schema.parse(ownerProjection))
      .toEqual(ownerProjection);
    expect(SessionMetadataRecipientProjectionV1Schema.parse({
      ...ownerProjection,
      ownerMetadata: {
        t: 'encrypted',
        c: ownerCiphertext,
      },
    })).toEqual({
      ...ownerProjection,
      ownerMetadata: {
        t: 'encrypted',
        c: ownerCiphertext,
      },
    });
    expect(SessionMetadataRecipientProjectionV1Schema.parse(sharedProjection))
      .toEqual(sharedProjection);
    expect(sharedProjection).not.toHaveProperty('ownerMetadata');
    expect(SessionMetadataRecipientProjectionV1Schema.safeParse({
      metadata: sharedProjection.metadata,
      metadataVersion: sharedProjection.metadataVersion,
      metadataLayoutVersion: sharedProjection.metadataLayoutVersion,
    }).success).toBe(false);
    expect(SessionMetadataRecipientProjectionV1Schema.safeParse({
      ...sharedProjection,
      agentState: 'must-not-reach-a-shared-recipient',
    }).success).toBe(false);
    expect(SessionMetadataRecipientProjectionV1Schema.safeParse({
      ...sharedProjection,
      privateMetadata: 'must-not-be-observable',
    }).success).toBe(false);
  });

  it('freezes the flat recipient-safe tuple version-conflict response', () => {
    const success = {
      success: true,
      metadataLayoutVersion: 1,
      sharedMetadata: { version: 4 },
      agentState: { version: 6 },
    } as const;
    expect(SessionMetadataTuplePatchSuccessV1Schema.parse(success))
      .toEqual(success);
    expect(SessionMetadataTuplePatchSuccessV1Schema.safeParse({
      ...success,
      ownerMetadata: { version: 4 },
    }).success).toBe(false);

    const conflict = {
      code: 'session_metadata_version_conflict',
      metadataLayoutVersion: 1,
      sharedMetadata: { version: 3 },
      agentState: { version: 5 },
    } as const;
    expect(SessionMetadataVersionConflictV1Schema.parse(conflict))
      .toEqual(conflict);
    expect(SessionMetadataVersionConflictV1Schema.parse({
      code: 'session_metadata_version_conflict',
      metadataLayoutVersion: 1,
      sharedMetadata: { version: 3 },
    })).toEqual({
      code: 'session_metadata_version_conflict',
      metadataLayoutVersion: 1,
      sharedMetadata: { version: 3 },
    });
    expect(SessionMetadataVersionConflictV1Schema.safeParse({
      ...conflict,
      ownerMetadata: { version: 3 },
    }).success).toBe(false);
    expect(SessionMetadataVersionConflictV1Schema.safeParse({
      code: 'session_metadata_version_conflict',
      current: {
        metadataLayoutVersion: 1,
        sharedMetadata: { version: 3 },
      },
    }).success).toBe(false);

    const activeConflict = {
      code: 'session_active',
    } as const;
    expect(SessionMetadataActiveConflictV1Schema.parse(activeConflict))
      .toEqual(activeConflict);
    expect(SessionMetadataActiveConflictV1Schema.safeParse({
      ...activeConflict,
      active: true,
    }).success).toBe(false);
  });

  it('strictly owns conditioned layout-zero success and conflict responses', () => {
    const success = {
      success: true,
      metadata: { version: 4 },
    } as const;
    expect(
      SessionMetadataInactiveModelIntentPatchSuccessV1Schema.parse(success),
    ).toEqual(success);
    expect(
      SessionMetadataInactiveModelIntentPatchSuccessV1Schema.safeParse({
        ...success,
        metadata: {
          ...success.metadata,
          value: 'must-not-appear-on-success',
        },
      }).success,
    ).toBe(false);

    const conflict = {
      success: false,
      error: 'version-mismatch',
      metadata: {
        version: 4,
        value: 'current-owner-ciphertext',
      },
    } as const;
    expect(
      SessionMetadataInactiveModelIntentVersionConflictV1Schema.parse(
        conflict,
      ),
    ).toEqual(conflict);
    expect(
      SessionMetadataInactiveModelIntentVersionConflictV1Schema.safeParse({
        ...conflict,
        agentState: {
          version: 7,
          value: 'must-not-appear',
        },
      }).success,
    ).toBe(false);
    expect(
      SessionMetadataInactiveModelIntentVersionConflictV1Schema.safeParse({
        ...conflict,
        metadata: {
          ...conflict.metadata,
          ownerMetadata: 'must-not-appear',
        },
      }).success,
    ).toBe(false);
  });

  it('strictly projects shared and owner envelopes into a local-only owner compatibility view', () => {
    const completeProgress = operationProgress();
    const sharedPresentation =
      projectExternalSessionOperationSharedPresentationV1(completeProgress);
    const sharedMetadata = {
      v: 1,
      summary: { text: 'Safe title', updatedAt: 10 },
      agentPresentation: { agentId: 'codex' },
      externalSessionOperationPresentationV1: sharedPresentation,
      publicAgentState: {
        completedRequests: {
          request_1: {
            tool: 'permission',
            createdAt: 1,
            completedAt: 2,
            status: 'approved',
          },
        },
      },
    } as const;
    const ownerMetadata = {
      v: 1,
      workspace: {
        path: '/private/workspace',
        machineId: 'private-machine',
      },
      nativeSession: {
        codexSessionId: 'private-native-session',
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: {
            backendMode: 'appServer',
            providerSessionId: 'private-native-session',
          },
        },
      },
      runtime: {
        permissionMode: 'default',
        externalSessionOperationV1: {
          v: 1,
          progress: completeProgress,
        },
      },
    } as const;
    const sharedBefore = structuredClone(sharedMetadata);
    const ownerBefore = structuredClone(ownerMetadata);

    expect(projectSessionOwnerCompatibilityViewV1({
      sharedMetadata,
      ownerMetadata,
    })).toEqual({
      path: '/private/workspace',
      host: '',
      homeDir: '',
      happyHomeDir: '',
      happyLibDir: '',
      happyToolsDir: '',
      summary: { text: 'Safe title', updatedAt: 10 },
      agentPresentation: { agentId: 'codex' },
      externalSessionOperationPresentationV1: sharedPresentation,
      externalSessionOperationV1: {
        v: 1,
        progress: completeProgress,
      },
      machineId: 'private-machine',
      codexSessionId: 'private-native-session',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'private-native-session',
        },
      },
      agentRuntimeDescriptorV1: {
        v: 1,
        providerId: 'codex',
        provider: {
          backendMode: 'appServer',
          vendorSessionId: 'private-native-session',
        },
      },
      permissionMode: 'default',
    });
    expect(sharedMetadata).toEqual(sharedBefore);
    expect(ownerMetadata).toEqual(ownerBefore);
    expect(projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: {
        ...sharedMetadata,
        path: '/injected-private-path',
      },
      ownerMetadata,
    })).toEqual(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata }));
    expect(projectSessionOwnerCompatibilityViewV1({
      sharedMetadata,
      ownerMetadata: {
        ...ownerMetadata,
        futurePrivateAuthority: 'must-not-drop',
      },
    })).toEqual(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata }));
  });

  it('strictly rejects unknown or private-looking fields at both envelope boundaries', () => {
    expect(SessionSharedMetadataV1Schema.safeParse({
      v: 1,
      summary: { text: 'Safe title', updatedAt: 1 },
      path: '/private/workspace',
    }).success).toBe(false);
    expect(SessionSharedMetadataV1Schema.safeParse({
      v: 1,
      agentState: { requests: {} },
    }).success).toBe(false);
    expect(SessionOwnerMetadataV1Schema.safeParse({
      v: 1,
      workspace: { path: '/private/workspace' },
      futurePrivateAuthority: 'must-not-pass-through',
    }).success).toBe(false);
  });

  it('preserves completion facts beyond the former local projection cap', () => {
    const completedRequests = Object.fromEntries(
      Array.from({ length: 2_049 }, (_, index) => [
        `request-${index}`,
        {
          tool: 'Read',
          createdAt: index,
          completedAt: index + 1,
          status: 'approved' as const,
        },
      ]),
    );

    const sharedMetadata = projectSessionSharedMetadataV1({ metadata: {}, agentState: { completedRequests } });
    expect(sharedMetadata.publicAgentState?.completedRequests).toEqual(completedRequests);
    expect(SessionSharedMetadataV1Schema.parse(sharedMetadata).publicAgentState?.completedRequests)
      .toEqual(completedRequests);
  });

  it('preserves a valid shared summary beyond the former local text cap', () => {
    const summary = { text: 's'.repeat(2_049), updatedAt: 1 };
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata: { summary } });
    expect(sharedMetadata.summary).toEqual(summary);
    expect(SessionSharedMetadataV1Schema.parse(sharedMetadata).summary).toEqual(summary);
  });

  it('admits a valid tuple ciphertext beyond the former local envelope cap', () => {
    const ciphertext = 's'.repeat(10_000_001);
    const ownerMetadata = createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 });
    const tuple = SessionMetadataEnvelopeTupleV1Schema.parse({ metadataLayoutVersion: 1,
      sharedMetadata: { ciphertext, version: 1 }, ownerMetadata,
      agentState: { ciphertext: null, version: 0 } });
    expect(tuple.sharedMetadata.ciphertext).toBe(ciphertext);
  });

  it('allowlists only recipient-safe title, Agent presentation, operation presentation, and transcript completion facts', () => {
    const progress = operationProgress();
    const presentation =
      projectExternalSessionOperationSharedPresentationV1(progress);
    const projected = projectSessionSharedMetadataV1({
      metadata: {
        path: '/Users/alice/secret-project',
        host: 'alice-private-host',
        machineId: 'machine-private',
        claudeSessionId: 'native-private',
        externalSessionV1: {
          v: 1,
          remoteSessionId: 'native-private',
          linkData: { sourcePath: '/private/transcript.jsonl' },
        },
        directSessionV1: {
          v: 1,
          remoteSessionId: 'prospective-private',
          machineId: 'machine-private',
        },
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'claude',
          agent: {
            providerSessionId: 'private-native-id',
            agentExtra: {
              owner: 'private-owner',
              schemaId: 'private-schema',
              v: 1,
              sourcePath: '/private/runtime.json',
            },
          },
        },
        summary: { text: 'Canonical title', updatedAt: 20 },
        externalSessionOperationV1: { v: 1, progress },
        externalSessionOperationPresentationV1: {
          ...presentation,
          ownerEvidence: 'must-not-cross',
        },
        futurePrivateAuthority: { token: 'never-forward' },
      },
      agentState: {
        controlledByUser: true,
        capabilities: { inFlightSteerSupported: true },
        requests: {
          pending: {
            tool: 'Bash',
            arguments: { command: 'cat ~/.ssh/id_ed25519' },
            createdAt: 21,
          },
        },
        completedRequests: {
          done: {
            tool: 'Write',
            kind: 'permission',
            arguments: { path: '/private/secret.txt', content: 'secret' },
            createdAt: 22,
            completedAt: 23,
            status: 'approved',
            responseTarget: { kind: 'private-router', id: 'private-target' },
          },
          malformed: {
            tool: 'Read',
            completedAt: 'not-a-number',
            status: 'approved',
          },
        },
        futurePrivateAgentState: { value: 'never-forward' },
      },
    });

    expect(projected).toEqual({
      v: 1,
      summary: { text: 'Canonical title', updatedAt: 20 },
      agentPresentation: { agentId: 'claude' },
      externalSessionOperationPresentationV1: presentation,
      publicAgentState: {
        completedRequests: {
          done: {
            tool: 'Write',
            kind: 'permission',
            createdAt: 22,
            completedAt: 23,
            status: 'approved',
          },
        },
      },
    });
    expect(JSON.stringify(projected)).not.toMatch(
      /secret-project|private-host|machine-private|native-private|prospective-private|private-native-id|private-claim-id|operationClaimId|canonicalOwnerEvidence|linkedSessionRevision|ownerEvidence|id_ed25519|secret\.txt|private-router|never-forward/,
    );
    expect(SESSION_METADATA_LAYOUT_VERSION_V1).toBe(1);
    expect(SESSION_SHARED_METADATA_VERSION_V1).toBe(1);
    expect(SESSION_OWNER_METADATA_VERSION_V1).toBe(1);
  });

  it('never derives a public title from path or arbitrary legacy name fields', () => {
    expect(projectSessionSharedMetadataV1({
      metadata: {
        path: '/private/workspace/derived-title',
        name: 'non-canonical-native-name',
      },
    })).toEqual({ v: 1 });
  });

  it('derives only a bounded Agent id across current and predecessor link metadata precedence', () => {
    expect(projectSessionSharedMetadataV1({
      metadata: {
        externalSessionV1: {
          agentId: 'codex',
          remoteSessionId: 'private-native-id',
          linkData: { sourcePath: '/private/source.jsonl' },
        },
      },
    })).toEqual({
      v: 1,
      agentPresentation: { agentId: 'codex' },
    });

    expect(projectSessionSharedMetadataV1({
      metadata: {
        directSessionV1: {
          providerId: 'claude',
          remoteSessionId: 'private-native-id',
          machineId: 'private-machine',
        },
      },
    })).toEqual({
      v: 1,
      agentPresentation: { agentId: 'claude' },
    });

    expect(projectSessionSharedMetadataV1({
      metadata: {
        agentRuntimeDescriptorV1: {
          providerId: 'opencode',
          provider: { providerSessionId: 'private-native-id' },
        },
      },
    })).toEqual({
      v: 1,
      agentPresentation: { agentId: 'opencode' },
    });

    expect(projectSessionSharedMetadataV1({
      metadata: {
        runtimeDescriptorV1: { agentId: 'pi' },
        externalSessionV1: { agentId: 'codex' },
        directSessionV1: { providerId: 'claude' },
        flavor: 'gpt',
      },
    })).toEqual({
      v: 1,
      agentPresentation: { agentId: 'pi' },
    });

    expect(projectSessionSharedMetadataV1({
      metadata: { flavor: ' GPT ' },
    })).toEqual({
      v: 1,
      agentPresentation: { agentId: 'codex' },
    });
    expect(projectSessionSharedMetadataV1({
      metadata: { flavor: 'customAcp' },
    })).toEqual({ v: 1 });
    expect(projectSessionSharedMetadataV1({
      metadata: { claudeSessionId: 'native-claude-private' },
    })).toEqual({
      v: 1,
      agentPresentation: { agentId: 'claude' },
    });
  });

  it('projects modeled private facts into strict owner categories without a raw carrier', () => {
    const metadata = {
      path: '/private/workspace',
      host: 'private-host',
      machineId: 'machine-1',
      workspaceId: 'workspace-private',
      codexSessionId: 'native-1',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'native-1',
        },
      },
    };
    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created).toEqual({
      ok: true,
      ownerMetadata: {
        v: 1,
        workspace: {
          path: '/private/workspace',
          host: 'private-host',
          machineId: 'machine-1',
          workspaceId: 'workspace-private',
        },
        nativeSession: {
          codexSessionId: 'native-1',
          runtimeDescriptorV1: {
            v: 1,
            agentId: 'codex',
            agent: {
              backendMode: 'appServer',
              providerSessionId: 'native-1',
            },
          },
        },
      },
    });
    expect(JSON.stringify(created)).not.toContain('metadataJson');
  });

  it('carries every current and predecessor descriptor without bundled dispatch', () => {
    const descriptors = [
      {
        expectedAgentId: 'codex',
        value: {
          v: 1,
          agentId: 'codex',
          agent: {
            backendMode: 'appServer',
            providerSessionId: 'codex-current-private',
            agentExtra: {
              owner: 'codex',
              schemaId: 'codex.agentRuntimeDescriptorExtra',
              v: 1,
              runtimeHandle: {
                backendMode: 'appServer',
                providerSessionId: 'codex-current-private',
              },
            },
          },
        },
      },
      {
        expectedAgentId: 'codex',
        value: {
          v: 1,
          providerId: 'codex',
          provider: {
            backendMode: 'mcp',
            vendorSessionId: 'codex-predecessor-private',
            providerExtra: {
              owner: 'codex',
              schemaId: 'codex.agentRuntimeDescriptorExtra',
              v: 1,
              runtimeAffinity: {
                backendMode: 'mcp',
                vendorSessionId: 'codex-predecessor-private',
              },
            },
          },
        },
      },
      {
        expectedAgentId: 'opencode',
        value: {
          v: 1,
          agentId: 'opencode',
          agent: {
            backendMode: 'server',
            providerSessionId: 'opencode-current-private',
            agentExtra: {
              owner: 'opencode',
              schemaId: 'opencode.agentRuntimeDescriptorExtra',
              v: 1,
              runtimeHandle: {
                backendMode: 'server',
                providerSessionId: 'opencode-current-private',
              },
            },
          },
        },
      },
      {
        expectedAgentId: 'opencode',
        value: {
          v: 1,
          providerId: 'opencode',
          provider: {
            backendMode: 'acp',
            vendorSessionId: 'opencode-predecessor-private',
            providerExtra: {
              owner: 'opencode',
              schemaId: 'opencode.agentRuntimeDescriptorExtra',
              v: 1,
              runtimeHandle: {
                backendMode: 'acp',
                vendorSessionId: 'opencode-predecessor-private',
              },
            },
          },
        },
      },
      {
        expectedAgentId: 'pi',
        value: {
          v: 1,
          agentId: 'pi',
          agent: {
            resumeStrategy: 'sessionFileAbsolutePreferred',
            providerSessionId: 'pi-current-private',
            sessionFile: '/private/pi-current.jsonl',
          },
        },
      },
      {
        expectedAgentId: 'pi',
        value: {
          v: 1,
          providerId: 'pi',
          provider: {
            resumeStrategy: 'sessionFileBySessionId',
            vendorSessionId: 'pi-predecessor-private',
            sessionFile: '/private/pi-predecessor.jsonl',
          },
        },
      },
    ] as const;

    for (const descriptor of descriptors) {
      const created = createSessionOwnerMetadataV1({
        metadata: { runtimeDescriptorV1: descriptor.value },
      });
      expect(created).toMatchObject({
        ok: true,
        ownerMetadata: {
          nativeSession: {
            runtimeDescriptorV1: {
              agentId: descriptor.expectedAgentId,
            },
          },
        },
      });
    }

    const externallyAuthored = {
      v: 1 as const,
      agentId: 'codex',
      agent: {
        backendMode: 'appServer',
        futurePrivateAuthority: 'must-not-drop',
      },
    };
    expect(createSessionOwnerMetadataV1({
      metadata: {
        runtimeDescriptorV1: externallyAuthored,
      },
    })).toMatchObject({
      ok: true,
      ownerMetadata: { nativeSession: { runtimeDescriptorV1: externallyAuthored } },
    });
  });

  it('carries a trusted plugin runtime descriptor without interpreting its payload', () => {
    const descriptor = genericPluginRuntimeDescriptor();

    expect(createSessionOwnerMetadataV1({
      metadata: { runtimeDescriptorV1: descriptor },
    })).toEqual({
      ok: true,
      ownerMetadata: {
        v: 1,
        nativeSession: {
          runtimeDescriptorV1: descriptor,
        },
      },
    });
    const widened = {
      ...descriptor,
      agent: {
        ...descriptor.agent,
        futureAgentField: { nested: ['preserve-me'] },
      },
    } as const;
    expect(createSessionOwnerMetadataV1({
      metadata: { runtimeDescriptorV1: widened },
    })).toMatchObject({
      ok: true,
      ownerMetadata: { nativeSession: { runtimeDescriptorV1: widened } },
    });
  });

  it('carries generic native-resume identity beside an opaque Agent descriptor', () => {
    const runtimeDescriptorV1 = {
      v: 1 as const,
      agentId: 'acme.agent',
      agent: {
        providerSessionId: 'private-do-not-interpret',
        nested: { preserve: true },
      },
    };
    const nativeResumeIdentityV1 = {
      v: 1 as const,
      vendorResumeId: 'canonical-native-session',
    };
    const created = createSessionOwnerMetadataV1({
      metadata: { runtimeDescriptorV1, nativeResumeIdentityV1 },
    });

    expect(created).toMatchObject({
      ok: true,
      ownerMetadata: {
        nativeSession: { runtimeDescriptorV1, nativeResumeIdentityV1 },
      },
    });
    expect(projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: created.ok ? created.ownerMetadata : {},
    })).toMatchObject({ runtimeDescriptorV1, nativeResumeIdentityV1 });
  });

  it('carries the exact host-session runtime identity envelope opaquely', () => {
    const descriptor = genericHostSessionRuntimeDescriptor();

    const created = createSessionOwnerMetadataV1({
      metadata: { runtimeDescriptorV1: descriptor },
    });
    expect(created).toEqual({
      ok: true,
      ownerMetadata: {
        v: 1,
        nativeSession: {
          runtimeDescriptorV1: descriptor,
        },
      },
    });
    if (!created.ok) throw new Error('expected canonical host-session owner metadata');
    const compatibilityView = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: created.ownerMetadata,
    });
    const reparsed = createSessionOwnerMetadataV1({
      metadata: compatibilityView,
    });
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) throw new Error('expected reparsed host-session owner metadata');
    expect(reparsed.ownerMetadata.nativeSession?.runtimeDescriptorV1)
      .toEqual(created.ownerMetadata.nativeSession?.runtimeDescriptorV1);
    const widened = {
      ...descriptor,
      agent: {
        ...descriptor.agent,
        agentExtra: {
          ...descriptor.agent.agentExtra,
          runtimeHandle: {
            ...descriptor.agent.agentExtra.runtimeHandle,
            futurePrivateAuthority: 'must-not-drop',
          },
        },
      },
    } as const;
    expect(createSessionOwnerMetadataV1({
      metadata: {
        runtimeDescriptorV1: widened,
      },
    })).toMatchObject({
      ok: true,
      ownerMetadata: { nativeSession: { runtimeDescriptorV1: widened } },
    });
  });

  it('carries host-session runtime identity for bundled Agents without dispatch', () => {
    for (const agentId of ['codex', 'opencode', 'pi'] as const) {
      const descriptor = genericHostSessionRuntimeDescriptor({ agentId });

      expect(createSessionOwnerMetadataV1({
        metadata: { runtimeDescriptorV1: descriptor },
      })).toEqual({
        ok: true,
        ownerMetadata: {
          v: 1,
          nativeSession: {
            runtimeDescriptorV1: descriptor,
          },
        },
      });
    }
  });

  it('reparses a Codex-owned custom runtime mode idempotently', () => {
    expect(createSessionOwnerMetadataV1({
      metadata: {
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: { backendMode: 'custom' },
        },
      },
    })).toMatchObject({ ok: true });

    const genericHostDescriptor = genericHostSessionRuntimeDescriptor({
      agentId: 'codex',
    });
    const descriptor = {
      ...genericHostDescriptor,
      agent: {
        ...genericHostDescriptor.agent,
        backendMode: 'custom',
      },
    } as const;

    const created = createSessionOwnerMetadataV1({
      metadata: { runtimeDescriptorV1: descriptor },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) {
      throw new Error('expected canonical Codex host-session owner metadata');
    }

    const compatibilityView = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: created.ownerMetadata,
    });
    const reparsed = createSessionOwnerMetadataV1({
      metadata: compatibilityView,
    });

    if (!reparsed.ok) {
      throw new Error(
        `expected reparsed Codex host-session owner metadata; received ${
          reparsed.error
        }: ${reparsed.unsupportedFields.join(', ')}`,
      );
    }
    expect(reparsed).toMatchObject({ ok: true });
    expect(reparsed.ownerMetadata.nativeSession?.runtimeDescriptorV1)
      .toEqual(created.ownerMetadata.nativeSession?.runtimeDescriptorV1);
  });

  it('projects the reachable account-configured ACP host-session provenance', () => {
    const descriptor = genericHostSessionRuntimeDescriptor({
      agentId: 'acp:account-configured-acp',
      backendId: 'account-configured-acp',
      provenance: 'configured',
    });

    const created = createSessionOwnerMetadataV1({
      metadata: { runtimeDescriptorV1: descriptor },
    });
    expect(created).toEqual({
      ok: true,
      ownerMetadata: {
        v: 1,
        nativeSession: {
          runtimeDescriptorV1: descriptor,
        },
      },
    });
    if (!created.ok) throw new Error('expected configured host-session owner metadata');
    const compatibilityView = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: created.ownerMetadata,
    });
    const reparsed = createSessionOwnerMetadataV1({
      metadata: compatibilityView,
    });
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) throw new Error('expected configured host-session compatibility reparse');
    expect(reparsed.ownerMetadata.nativeSession?.runtimeDescriptorV1)
      .toEqual(created.ownerMetadata.nativeSession?.runtimeDescriptorV1);

    const pluginDescriptor = genericPluginRuntimeDescriptor();
    const configuredPluginDescriptor = {
      ...pluginDescriptor,
      agent: {
        ...pluginDescriptor.agent,
        agentExtra: {
          ...pluginDescriptor.agent.agentExtra,
          runtimeHandle: {
            ...pluginDescriptor.agent.agentExtra.runtimeHandle,
            provenance: 'configured',
          },
        },
      },
    } as const;
    expect(createSessionOwnerMetadataV1({
      metadata: {
        runtimeDescriptorV1: configuredPluginDescriptor,
      },
    })).toMatchObject({
      ok: true,
      ownerMetadata: { nativeSession: { runtimeDescriptorV1: configuredPluginDescriptor } },
    });
  });

  it('rejects contradictory canonical and legacy Agent identity aliases', () => {
    const descriptor = genericHostSessionRuntimeDescriptor();

    expect(createSessionOwnerMetadataV1({
      metadata: {
        runtimeDescriptorV1: {
          ...descriptor,
          providerId: 'other-agent',
        },
      },
    })).toEqual({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: ['runtimeDescriptorV1'],
    });
  });

  it('reparses its generic runtime descriptor compatibility projection idempotently', () => {
    const first = createSessionOwnerMetadataV1({
      metadata: {
        runtimeDescriptorV1: genericPluginRuntimeDescriptor(),
      },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected canonical owner metadata');

    const compatibilityView = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: first.ownerMetadata,
    });

    const reparsed = createSessionOwnerMetadataV1({
      metadata: compatibilityView,
    });
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) throw new Error('expected reparsed owner metadata');
    expect(reparsed.ownerMetadata.nativeSession?.runtimeDescriptorV1)
      .toEqual(first.ownerMetadata.nativeSession?.runtimeDescriptorV1);
  });

  it('preserves Agent-owned descriptor payloads without host forensics', () => {
    const descriptor = genericPluginRuntimeDescriptor();

    const authored = {
      ...descriptor,
      agent: {
        ...descriptor.agent,
        backendId: 'agent-owned-backend',
        provenance: 'future-provenance',
        agentExtra: {
          owner: 'foreign-owner',
          schemaId: 'foreign.runtimeDescriptorExtra',
          v: 7,
          runtimeHandle: { source: { kind: 'future-source-kind' } },
        },
      },
    } as const;
    expect(createSessionOwnerMetadataV1({
      metadata: { runtimeDescriptorV1: authored },
    })).toMatchObject({
      ok: true,
      ownerMetadata: { nativeSession: { runtimeDescriptorV1: authored } },
    });

    expect(createSessionOwnerMetadataV1({
      metadata: {
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'external-agent',
          agent: { callback: () => undefined },
        },
      },
    })).toEqual({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: ['runtimeDescriptorV1'],
    });
  });

  it('fails closed with a typed error for unknown or unmodeled owner authority', () => {
    expect(createSessionOwnerMetadataV1({
      metadata: {
        path: '/private/workspace',
        futurePrivateAuthority: { token: 'must-not-carry' },
      },
    })).toEqual({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: ['futurePrivateAuthority'],
    });

    const futureDescriptor = {
      v: 1 as const,
      agentId: 'future-agent',
      agent: { providerSessionId: 'cannot-drop-this-authority' },
    };
    expect(createSessionOwnerMetadataV1({
      metadata: {
        path: '/private/workspace',
        runtimeDescriptorV1: futureDescriptor,
      },
    })).toMatchObject({
      ok: true,
      ownerMetadata: { nativeSession: { runtimeDescriptorV1: futureDescriptor } },
    });

    expect(createSessionOwnerMetadataV1({
      metadata: {
        terminal: {
          mode: 'plain',
          requested: 'future-unowned-launch-mode',
        },
        connectedServiceMaterializationIdentityV1: {
          v: 1,
          id: '../invalid-private-identity',
          createdAt: 1,
        },
      },
    })).toEqual({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: [
        'connectedServices.connectedServiceMaterializationIdentityV1.id',
        'runtime.terminal.requested',
      ],
    });
  });

  it.each([
    ['released identity with canonical-only link data', {
      v: 1,
      providerId: 'codex',
      remoteSessionId: 'native-private',
      importedAtMs: 11,
      source: { kind: 'codexHome', home: 'user' },
      linkData: { projectId: 'project-private' },
    }],
    ['equal released and canonical identities', {
      v: 1,
      providerId: 'codex',
      agentId: 'codex',
      remoteSessionId: 'native-private',
      importedAtMs: 11,
      source: { kind: 'codexHome', home: 'user' },
    }],
  ])('rejects a historical-import tombstone with %s', (_label, tombstone) => {
    const created = createSessionOwnerMetadataV1({
      metadata: { externalHistoryImportV1: tombstone },
    });
    expect(created).toMatchObject({
      ok: false,
      error: 'unsupported_owner_metadata',
    });
    if (created.ok) return;
    expect(created.unsupportedFields).toContain('externalHistoryImportV1');
  });

  it('normalizes predecessor provider vocabulary and direct attention without retaining aliases', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        directSessionAttentionV1: {
          v: 1,
          observedProgressToken: 'cursor-private',
          observedAtMs: 10,
        },
        externalHistoryImportV1: {
          v: 1,
          providerId: 'codex',
          remoteSessionId: 'native-private',
          importedAtMs: 11,
          source: { kind: 'codexHome', home: 'user' },
        },
        acpHistoryImportV1: {
          v: 1,
          provider: 'opencode',
          remoteSessionId: 'native-private-2',
          importedAt: 12,
        },
        handoffV1: {
          v: 1,
          providerId: 'claude',
          sourceMachineId: 'machine-a',
          targetMachineId: 'machine-b',
          sessionStorageBefore: 'direct',
          sessionStorageAfter: 'persisted',
          transportStrategy: 'server_routed_stream',
          completedAtMs: 13,
        },
        acpTransportV1: {
          v: 1,
          provider: 'gemini',
        },
      },
    });

    expect(created).toEqual({
      ok: true,
      ownerMetadata: {
        v: 1,
        history: {
          externalHistoryImportV1: {
            v: 1,
            agentId: 'codex',
            remoteSessionId: 'native-private',
            importedAtMs: 11,
            source: { kind: 'codexHome', home: 'user' },
          },
          acpHistoryImportV1: {
            v: 1,
            agentId: 'opencode',
            remoteSessionId: 'native-private-2',
            importedAt: 12,
          },
        },
        handoff: {
          handoffV1: {
            v: 1,
            agentId: 'claude',
            sourceMachineId: 'machine-a',
            targetMachineId: 'machine-b',
            sessionStorageBefore: 'direct',
            sessionStorageAfter: 'persisted',
            transportStrategy: 'server_routed_stream',
            completedAtMs: 13,
          },
          acpTransportV1: {
            v: 1,
            agentId: 'gemini',
          },
        },
        cursors: {
          externalSessionAttentionV1: {
            v: 1,
            observedProgressToken: 'cursor-private',
            observedAtMs: 10,
          },
        },
      },
    });
    expect(JSON.stringify(created)).not.toMatch(
      /providerId|directSessionAttentionV1/,
    );
  });

  it('projects every reachable Agent-vocabulary record for the exact prospective predecessor reader', () => {
    const modeCatalog = {
      v: 1 as const,
      agentId: 'codex',
      updatedAt: 10,
      currentModeId: 'build',
      availableModes: [{ id: 'build', name: 'Build' }],
    };
    const modelCatalog = {
      v: 1 as const,
      agentId: 'codex',
      updatedAt: 11,
      currentModelId: 'codex-1',
      availableModels: [{
        id: 'codex-1',
        name: 'Codex 1',
        contextWindowTokens: 200_000,
      }],
    };
    const configCatalog = {
      v: 1 as const,
      agentId: 'codex',
      updatedAt: 12,
      configOptions: [{
        id: 'sandbox',
        name: 'Sandbox',
        type: 'boolean',
        currentValue: true,
      }],
    };
    const canonical = {
      path: '/private/workspace',
      host: 'private-host',
      acpHistoryImportV1: {
        v: 1 as const,
        agentId: 'codex',
        remoteSessionId: 'remote-private',
        importedAt: 9,
      },
      acpSessionModesV1: modeCatalog,
      sessionModesV1: modeCatalog,
      acpSessionModelsV1: modelCatalog,
      sessionModelsV1: modelCatalog,
      acpConfigOptionsV1: configCatalog,
      sessionConfigOptionsV1: configCatalog,
      handoffV1: {
        v: 1 as const,
        sourceMachineId: 'machine-a',
        targetMachineId: 'machine-b',
        agentId: 'codex',
        sessionStorageBefore: 'direct' as const,
        sessionStorageAfter: 'persisted' as const,
        transportStrategy: 'server_routed_stream' as const,
        completedAtMs: 13,
      },
      runtimeDescriptorV1: {
        v: 1 as const,
        agentId: 'opencode',
        agent: {
          backendMode: 'server',
          providerSessionId: 'opencode-private',
          serverBaseUrl: 'http://127.0.0.1:4096/',
          serverBaseUrlExplicit: true,
        },
      },
      forkV1: {
        v: 1 as const,
        parentSessionId: 'parent-session',
        parentCutoffSeqInclusive: 42,
        createdAtMs: 14,
        strategy: 'provider_native',
        agentHint: {
          agentId: 'opencode',
          backendMode: 'server',
          agentSessionId: 'opencode-private',
        },
      },
    };

    expect(RemoteDevMetadataReaderAtFae505Schema.safeParse(canonical).success)
      .toBe(false);

    const compatible =
      projectSessionMetadataAgentVocabularyWriteCompatibilityV1(canonical);
    expect(
      projectSessionMetadataAgentVocabularyWriteCompatibilityV1(compatible),
    ).toEqual(compatible);
    const predecessor =
      RemoteDevMetadataReaderAtFae505Schema.safeParse(compatible);
    expect(predecessor.success).toBe(true);
    if (!predecessor.success) return;
    expect(predecessor.data).toMatchObject({
      acpHistoryImportV1: { provider: 'codex' },
      acpSessionModesV1: { provider: 'codex' },
      sessionModesV1: { provider: 'codex' },
      acpSessionModelsV1: { provider: 'codex' },
      sessionModelsV1: { provider: 'codex' },
      acpConfigOptionsV1: { provider: 'codex' },
      sessionConfigOptionsV1: { provider: 'codex' },
      handoffV1: { providerId: 'codex' },
      agentRuntimeDescriptorV1: {
        providerId: 'opencode',
        provider: {
          backendMode: 'server',
          vendorSessionId: 'opencode-private',
          serverBaseUrl: 'http://127.0.0.1:4096/',
          serverBaseUrlExplicit: true,
        },
      },
      forkV1: {
        providerHint: {
          providerId: 'opencode',
          backendMode: 'server',
          vendorSessionId: 'opencode-private',
        },
      },
    });

    const canonicalOwner = createSessionOwnerMetadataV1({
      metadata: compatible,
    });
    expect(
      canonicalOwner.ok,
      canonicalOwner.ok ? '' : canonicalOwner.unsupportedFields.join(', '),
    ).toBe(true);
    if (!canonicalOwner.ok) return;
    expect(canonicalOwner.ownerMetadata.runtime?.sessionModelsV1)
      .toMatchObject({ agentId: 'codex' });
    expect(canonicalOwner.ownerMetadata.handoff?.handoffV1)
      .toMatchObject({ agentId: 'codex' });
    expect(JSON.stringify(canonicalOwner.ownerMetadata))
      .not.toMatch(/"provider"|"providerId"/);
    expect(canonical.acpSessionModelsV1).not.toHaveProperty('provider');
    expect(canonical.handoffV1).not.toHaveProperty('providerId');
    expect(canonical).not.toHaveProperty('agentRuntimeDescriptorV1');
    expect(canonical.forkV1).not.toHaveProperty('providerHint');
  });

  it('narrows model catalog windows at the owner and omits invalid optional hints at the predecessor write projection', () => {
    const zeroWindowMetadata = {
      path: '/private/workspace',
      host: 'private-host',
      sessionModelsV1: {
        v: 1 as const,
        agentId: 'codex',
        updatedAt: 11,
        currentModelId: 'codex-1',
        availableModels: [{
          id: 'codex-1',
          name: 'Codex 1',
          contextWindowTokens: 0,
        }],
      },
    };

    expect(createSessionOwnerMetadataV1({
      metadata: zeroWindowMetadata,
    })).toEqual({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: [
        'runtime.sessionModelsV1.availableModels.0.contextWindowTokens',
      ],
    });

    const compatible =
      projectSessionMetadataAgentVocabularyWriteCompatibilityV1(
        zeroWindowMetadata,
      );
    expect(compatible.sessionModelsV1.availableModels[0])
      .not.toHaveProperty('contextWindowTokens');
    expect(RemoteDevMetadataReaderAtFae505Schema.safeParse(compatible).success)
      .toBe(true);
  });

  it('treats a cleared released Voice run as absent only when reading stored metadata', () => {
    const metadata = { path: '/repo', voiceAgentRunV1: null };
    expect(createSessionOwnerMetadataV1({ metadata }, 'stored')).toEqual({
      ok: true,
      ownerMetadata: { v: 1, workspace: { path: '/repo' } },
    });
    expect(createSessionOwnerMetadataV1({ metadata }).ok).toBe(false);
  });

  it('normalizes legacy voice resume authority before sealing owner metadata', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        voiceAgentRunV1: {
          v: 1,
          runId: 'voice-run-private',
          backendId: 'codex',
          resumeHandle: {
            kind: 'vendor_session.v1',
            backendId: 'codex',
            vendorSessionId: 'native-private',
          },
          updatedAtMs: 14,
          streamId: 'obsolete-private-stream',
        },
      },
    });

    expect(created).toEqual({
      ok: true,
      ownerMetadata: {
        v: 1,
        system: {
          voiceAgentRunV1: {
            v: 1,
            runId: 'voice-run-private',
            backendId: 'codex',
            resumeHandle: {
              kind: 'provider_session.v1',
              backendTarget: {
                kind: 'backend',
                backendId: 'codex',
                sourceKind: 'built_in',
              },
              providerSessionId: 'native-private',
            },
            updatedAtMs: 14,
            transcriptContractVersion: 2,
          },
        },
      },
    });
    expect(JSON.stringify(created)).not.toMatch(/vendor_session|streamId/);
  });

  it('migrates the remote-dev dual Voice resume handle without dropping resume authority', () => {
    // Prospective predecessor provenance:
    // ../remote-dev@f8c0ecb7919eac4ba8cb060917b97bb6fca89fae
    // packages/protocol/src/executionRunStartRequest.ts and
    // apps/ui/sources/voice/agent/VoiceAgentSessionController.persistence.spec.ts
    const created = createSessionOwnerMetadataV1({
      metadata: {
        voiceAgentRunV1: {
          v: 1,
          runId: 'voice-run-predecessor',
          backendId: 'claude',
          resumeHandle: {
            kind: 'voice_agent_sessions.v1',
            backendId: 'claude',
            chatVendorSessionId: 'chat-predecessor',
            commitVendorSessionId: 'commit-predecessor',
          },
          updatedAtMs: 14,
        },
      },
    });

    expect(created).toEqual({
      ok: true,
      ownerMetadata: {
        v: 1,
        system: {
          voiceAgentRunV1: {
            v: 1,
            runId: 'voice-run-predecessor',
            backendId: 'claude',
            resumeHandle: {
              kind: 'voice_agent_sessions.v1',
              backendTarget: {
                kind: 'backend',
                backendId: 'claude',
                sourceKind: 'built_in',
              },
              chatProviderSessionId: 'chat-predecessor',
              commitProviderSessionId: 'commit-predecessor',
            },
            updatedAtMs: 14,
            transcriptContractVersion: 2,
          },
        },
      },
    });
    expect(JSON.stringify(created)).not.toMatch(/VendorSessionId/);
  });

  it('preserves the representative current and predecessor owner inventory without alias authority', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        path: '/private/workspace',
        host: 'private-host',
        version: '1.2.3',
        name: 'private-name',
        os: 'linux',
        machineId: 'machine-private',
        profileId: 'profile-private',
        homeDir: '/private/home',
        happyHomeDir: '/private/happier',
        happyLibDir: '/private/happier/lib',
        happyToolsDir: '/private/happier/tools',
        flavor: 'pi',
        projectId: 'project-private',
        workspaceId: 'workspace-private',
        workspaceLocationId: 'location-private',
        workspaceCheckoutId: 'checkout-private',
        piSessionId: 'pi-native-private',
        piSessionFile: '/private/pi-session.jsonl',
        providerSessionInfoV1: {
          v: 1,
          provider: 'pi',
          sessionId: 'provider-native-private',
          observedAt: 1,
          title: 'private provider title',
          updatedAt: '2026-07-27T12:00:00+00:00',
        },
        agentRuntimeDescriptorV1: {
          v: 1,
          providerId: 'pi',
          provider: {
            resumeStrategy: 'sessionFileBySessionId',
            vendorSessionId: 'pi-native-private',
            sessionFile: '/private/pi-session.jsonl',
          },
        },
        terminal: {
          mode: 'plain',
          requested: 'hidden',
          fallbackReason: 'private fallback',
          controlServiceabilityV1: {
            v: 1,
            attachmentId: 'attachment-private',
            state: 'recoverable_unservable',
            observedAt: 2,
            reason: 'private reason',
          },
        },
        tools: ['Read'],
        slashCommands: ['/review'],
        slashCommandDetails: [{
          command: '/review',
          description: 'private command',
        }],
        permissionMode: 'default',
        permissionModeUpdatedAt: 3,
        hostPid: 123,
        startedFromDaemon: true,
        startedBy: 'daemon',
        sessionLogPath: '/private/session.log',
        lifecycleState: 'running',
        lifecycleStateSince: 4,
        archivedBy: 'private-user',
        archiveReason: 'private reason',
        sessionModesV1: {
          v: 1,
          provider: 'pi',
          updatedAt: 5,
          currentModeId: 'build',
          availableModes: [{
            id: 'build',
            name: 'Build',
            description: 'private mode',
          }],
        },
        sessionModelsV1: {
          v: 1,
          provider: 'pi',
          updatedAt: 6,
          currentModelId: 'model-private',
          activeSelectionV1: {
            v: 1,
            selection: {
              agentTargetKey: 'backend:pi',
              providerConnectionId: null,
              modelId: 'model-private',
            },
            source: 'runtime_apply',
            runner: {
              pid: 123,
              processStartTimeMs: 1_000,
            },
          },
          availableModels: [{
            id: 'model-private',
            name: 'Private model',
            description: 'private model detail',
            contextWindowTokens: 1234,
            modelOptions: [{
              id: 'reasoning',
              name: 'Reasoning',
              description: 'private option',
              category: 'advanced',
              type: 'select',
              currentValue: 'high',
              options: [{
                value: 'high',
                name: 'High',
                description: 'private choice',
              }],
            }],
          }],
        },
        sessionConfigOptionsV1: {
          v: 1,
          provider: 'pi',
          updatedAt: 7,
          configOptions: [{
            id: 'sandbox',
            name: 'Sandbox',
            description: 'private config',
            category: 'security',
            type: 'boolean',
            currentValue: true,
            groups: [{
              id: 'security',
              name: 'Security',
              options: [{ value: true, name: 'Enabled' }],
            }],
          }],
        },
        modelOverrideV1: { v: 1, updatedAt: 8, modelId: 'model-private' },
        sessionModeOverrideV1: { v: 1, updatedAt: 9, modeId: 'build' },
        sessionConfigOptionOverridesV1: {
          v: 1,
          updatedAt: 10,
          overrides: {
            sandbox: { updatedAt: 10, value: true },
          },
        },
        acpConfiguredBackendV1: {
          v: 1,
          updatedAt: 11,
          backendId: 'backend-private',
          title: 'Private backend',
        },
        agentRuntimeCapabilitiesV1: {
          executionRun: {
            supported: true,
            structuredOutputRecovery: {
              plan: 'loose-sections',
              delegate: 'loose-deliverables',
            },
          },
          backend: {
            executionRun: { supported: true },
            session: {
              media: {
                acceptsImageInput: { supported: true },
                emitsSessionMedia: {
                  supported: true,
                  mediaKinds: ['image'],
                  sources: ['provider-generated'],
                  storage: 'session-media-file',
                },
                nativeImageGeneration: {
                  supported: true,
                  mediaKinds: ['image'],
                  streamingPartials: true,
                },
              },
              contextCompaction: {
                events: {
                  supported: true,
                  phases: ['started', 'completed'],
                  tokenCounts: true,
                  progress: true,
                },
                manualTrigger: {
                  supported: true,
                  transport: 'native-runtime-hook',
                  acceptsInstructions: true,
                },
                transcriptInference: { supported: false },
              },
            },
          },
        },
        agentRuntimeFacetsV1: {
          v: 1,
          transcriptSource: {
            supported: true,
            followLeaseSupported: true,
          },
        },
        mcpSelectionV1: {
          v: 1,
          managedServersEnabled: true,
          forceIncludeServerIds: ['mcp-private'],
          forceExcludeServerIds: [],
        },
        runtimeActivityState: 'active',
        runtimeActivityActiveCount: 1,
        runtimeActivityObservedAt: 12,
        runtimeActivityRevision: 1,
        connectedServicesUpdatedAt: 13,
        connectedServiceMaterializationIdentityV1: {
          v: 1,
          id: 'materialization.private-1',
          createdAtMs: 14,
          source: 'test',
        },
        connectedServicePendingAuthGroupGenerationsV1: {
          v: 1,
          entries: [{
            kind: 'provider_adopted_generation',
            providerAdoptedTarget: {
              serviceId: 'openai',
              groupId: 'group-private',
              profileId: 'profile-private',
              generation: 2,
              credentialRevision: null,
              proof: {
                status: 'verified',
                source: 'provider-private',
                providerAccountId: 'account-private',
              },
            },
            proofStrength: 'exact',
            updatedAtMs: 15,
          }],
        },
        claudeSubscriptionAccessTokenRefreshV1: {
          v: 1,
          mode: 'daemon_callback',
        },
        connectedServiceAccessTokenRefreshV1: {
          v: 1,
          mode: 'daemon_callback',
          serviceIds: ['openai'],
        },
        sessionRollbackRangesV1: {
          v: 1,
          updatedAt: 16,
          ranges: [{
            target: {
              type: 'before_user_message',
              userMessageSeq: 1,
            },
            startSeqInclusive: 1,
            endSeqInclusive: 2,
            rolledBackAt: 16,
          }],
        },
        forkV1: {
          v: 1,
          parentSessionId: 'parent-private',
          parentCutoffSeqInclusive: 2,
          createdAtMs: 17,
          strategy: 'copy',
          agentHint: {
            agentId: 'pi',
            backendMode: 'local',
            agentSessionId: 'pi-native-private',
          },
        },
        replaySeedV1: {
          v: 1,
          seedText: 'private seed',
          sourceSessionId: 'parent-private',
          sourceCutoffSeqInclusive: 2,
          createdAtMs: 18,
          appliedToLocalId: 'local-private',
          appliedAtMs: 19,
        },
        forkInitialPromptV1: {
          v: 1,
          text: 'private fork prompt',
          createdAtMs: 20,
          sourceMessageId: 'message-private',
          appliedAtMs: 21,
        },
        sessionInitialPromptV1: {
          v: 1,
          text: 'private initial prompt',
          mode: 'append',
          createdAtMs: 22,
          sourceMessageIds: ['message-private'],
          sourceSessionId: 'parent-private',
        },
        sessionMediaContinuityV1: {
          v: 1,
          sourceSessionId: 'parent-private',
          sourceCutoffSeqInclusive: 2,
          referencedWorkspacePaths: ['/private/image.png'],
        },
        sessionGoalV1: {
          objective: 'Private legacy goal',
          status: 'active',
          updatedAt: 23,
          createdAt: 20,
          startedAt: 21,
          completedAt: 22,
          tokenBudget: 1_000,
          tokensUsed: 100,
          timeUsedSeconds: 10,
        },
        systemSessionV1: {
          v: 1,
          key: 'system-private',
          hidden: true,
        },
        hiddenSystemSession: false,
        voiceAgentRunV1: {
          v: 1,
          runId: 'voice-private',
          backendId: 'pi',
          resumeHandle: { kind: 'malformed-best-effort-hint' },
          updatedAtMs: 24,
        },
        voiceConversationScopeV1: {
          v: 1,
          kind: 'session_root',
          sessionRootId: 'root-private',
        },
        voiceConversationBindingV1: {
          v: 1,
          adapterId: 'adapter-private',
          controlSessionId: 'control-private',
          transcriptMode: 'native_session',
          targetSessionId: 'target-private',
          updatedAt: 25,
        },
        voiceAgentStartupInstructionsV1: {
          v: 1,
          id: 'instructions-private',
          revision: 1,
        },
        readStateV1: {
          v: 1,
          sessionSeq: 3,
          pendingActivityAt: 26,
          updatedAt: 27,
        },
        discardedCommittedMessageLocalIds: ['discard-private'],
        locallyConsumedUserMessageSeqsV1: [4],
      },
    });

    expect(
      created.ok,
      created.ok ? '' : created.unsupportedFields.join(', '),
    ).toBe(true);
    if (!created.ok) return;
    expect(SessionOwnerMetadataV1Schema.parse(created.ownerMetadata)).toEqual(
      created.ownerMetadata,
    );
    expect(created.ownerMetadata.nativeSession?.runtimeDescriptorV1).toMatchObject({
      agentId: 'pi',
      agent: {
        resumeStrategy: 'sessionFileBySessionId',
        vendorSessionId: 'pi-native-private',
        sessionFile: '/private/pi-session.jsonl',
      },
    });
    expect(created.ownerMetadata.runtime?.sessionModelsV1).toMatchObject({
      agentId: 'pi',
      activeSelectionV1: {
        selection: {
          modelId: 'model-private',
        },
        runner: {
          pid: 123,
          processStartTimeMs: 1_000,
        },
      },
      availableModels: [{
        modelOptions: [{ category: 'advanced' }],
      }],
    });
    expect(created.ownerMetadata.runtime?.sessionConfigOptionsV1).toMatchObject({
      agentId: 'pi',
      configOptions: [{ category: 'security' }],
    });
    expect(created.ownerMetadata.work?.sessionWorkStateV1?.items[0]).toMatchObject({
      createdAt: 20,
      startedAt: 21,
      completedAt: 22,
    });
    expect(created.ownerMetadata.system?.voiceAgentRunV1?.resumeHandle).toBeNull();
    expect(created.ownerMetadata.system?.systemSessionV1).toEqual({
      v: 1,
      key: 'system-private',
      hidden: true,
    });
    expect(created.ownerMetadata.nativeSession?.runtimeDescriptorV1).not.toHaveProperty(
      'providerId',
    );
    expect(created.ownerMetadata.nativeSession?.runtimeDescriptorV1).not.toHaveProperty(
      'vendorSessionId',
    );
    expect(created.ownerMetadata.runtime?.sessionModesV1).not.toHaveProperty(
      'provider',
    );
    expect(created.ownerMetadata.runtime?.sessionModelsV1).not.toHaveProperty(
      'provider',
    );
    expect(created.ownerMetadata.runtime?.sessionConfigOptionsV1).not.toHaveProperty(
      'provider',
    );
    expect(created.ownerMetadata.system).not.toHaveProperty(
      'hiddenSystemSession',
    );
    expect(
      created.ownerMetadata.connectedServices
        ?.connectedServiceMaterializationIdentityV1,
    ).not.toHaveProperty('createdAtMs');
  });

  it('uses the canonical bounded plugin source envelope as the sole dynamic strict-schema exception', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        externalSessionV1: {
          v: 1,
          agentId: 'example-agent',
          machineId: 'machine-private',
          remoteSessionId: 'native-private',
          source: {
            kind: 'plugin-owned-source',
            contractVersion: 1,
            pluginCursor: { opaque: 'private-declaration-validated-value' },
          },
        },
      },
    });

    expect(created).toMatchObject({
      ok: true,
      ownerMetadata: {
        nativeSession: {
          externalSessionV1: {
            source: {
              kind: 'plugin-owned-source',
              pluginCursor: { opaque: 'private-declaration-validated-value' },
            },
          },
        },
      },
    });
  });

  it('preserves canonical follow lifecycle metadata when projecting a linked session into owner metadata', () => {
    const metadata = buildLinkedExternalSessionMetadataV1({}, {
      v: 1,
      agentId: 'opencode',
      machineId: 'machine-private',
      remoteSessionId: 'native-private',
      source: {
        kind: 'opencodeServer',
        contractVersion: 1,
        baseUrl: 'http://127.0.0.1:4096',
      },
      followPolicyV1: {
        v: 1,
        policy: 'background_follow',
        updatedAtMs: 100,
      },
      followStatusV1: {
        v: 1,
        status: 'error',
        reason: 'source_unavailable',
        updatedAtMs: 101,
      },
      lastFollowIssueV1: {
        v: 1,
        code: 'source_unavailable',
        message: 'Reconnect the source.',
        retryable: true,
        observedAtMs: 101,
      },
    });

    const created = createSessionOwnerMetadataV1({ metadata });

    expect(created).toMatchObject({
      ok: true,
      ownerMetadata: {
        nativeSession: {
          externalSessionV1: {
            followPolicyV1: {
              policy: 'background_follow',
            },
            followStatusV1: {
              status: 'error',
              reason: 'source_unavailable',
            },
            lastFollowIssueV1: {
              code: 'source_unavailable',
              retryable: true,
            },
          },
        },
      },
    });
  });

  it('rejects conflicting canonical and predecessor linked-session metadata before owner projection', () => {
    const metadata = buildLinkedExternalSessionMetadataV1({}, {
      v: 1,
      agentId: 'opencode',
      machineId: 'machine-private',
      remoteSessionId: 'native-private',
      source: {
        kind: 'opencodeServer',
        contractVersion: 1,
        baseUrl: 'http://127.0.0.1:4096',
      },
    });
    const released = {
      v: 1,
      providerId: 'opencode',
      machineId: 'machine-private',
      remoteSessionId: 'native-private',
      source: {
        kind: 'opencodeServer',
        contractVersion: 1,
        baseUrl: 'http://127.0.0.1:4096',
      },
    };

    expect(createSessionOwnerMetadataV1({
      metadata: {
        ...metadata,
        directSessionV1: {
          ...released,
          remoteSessionId: 'conflicting-native-session',
        },
      },
    })).toMatchObject({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: expect.arrayContaining([
        'externalSessionV1',
        'directSessionV1',
      ]),
    });
    expect(SessionOwnerMetadataV1Schema.safeParse({
      v: 1,
      nativeSession: {
        externalSessionV1: metadata.externalSessionV1,
        directSessionV1: {
          ...released,
          remoteSessionId: 'conflicting-native-session',
        },
      },
    }).success).toBe(false);
  });

  it('reparses linked-session runtime descriptors after owner projection', () => {
    const metadata = buildLinkedExternalSessionMetadataV1({}, {
      v: 1,
      agentId: 'codex',
      machineId: 'machine-private',
      remoteSessionId: 'native-private',
      source: {
        kind: 'codexHome',
        home: 'user',
      },
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'native-private',
        },
      },
    });

    const created = createSessionOwnerMetadataV1({ metadata });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(SessionOwnerMetadataV1Schema.safeParse(created.ownerMetadata).success)
      .toBe(true);

    const reopened = openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'plain',
      envelope: createPlainSessionOwnerMetadataEnvelopeV1(
        created.ownerMetadata,
      ),
    });
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    const compatibility = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: reopened.ownerMetadata,
    });
    expect(resolveLinkedExternalSessionMetadataV1(compatibility)).toMatchObject({
      ok: true,
      linkedSession: {
        agentId: 'codex',
        remoteSessionId: 'native-private',
        runtimeDescriptorV1: {
          agentId: 'codex',
          agent: {
            backendMode: 'appServer',
            providerSessionId: 'native-private',
          },
        },
      },
    });

    const releasedOnly = createSessionOwnerMetadataV1({
      metadata: {
        directSessionV1: {
          v: 1,
          providerId: 'codex',
          machineId: 'machine-private',
          remoteSessionId: 'native-private',
          source: {
            kind: 'codexHome',
            home: 'user',
          },
          agentRuntimeDescriptorV1: {
            v: 1,
            providerId: 'codex',
            provider: {
              backendMode: 'appServer',
              providerSessionId: 'native-private',
            },
          },
        },
      },
    });
    expect(releasedOnly.ok).toBe(true);
    if (!releasedOnly.ok) return;
    expect(releasedOnly.ownerMetadata.nativeSession).toMatchObject({
      externalSessionV1: {
        agentId: 'codex',
        remoteSessionId: 'native-private',
      },
    });
    expect(releasedOnly.ownerMetadata.nativeSession).not.toHaveProperty('directSessionV1');
    const releasedCompatibility = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata: releasedOnly.ownerMetadata,
    });
    expect(resolveLinkedExternalSessionMetadataV1(releasedCompatibility))
      .toMatchObject({
        ok: true,
        linkedSession: {
          agentId: 'codex',
          remoteSessionId: 'native-private',
          runtimeDescriptorV1: {
            agentId: 'codex',
            agent: {
              backendMode: 'appServer',
              providerSessionId: 'native-private',
            },
          },
        },
      });
  });

  it('reads a released provider-only direct owner row and emits canonical compatibility metadata', () => {
    const ownerMetadata = {
      v: 1,
      nativeSession: {
        directSessionV1: {
          v: 1,
          providerId: 'codex',
          machineId: 'machine-released',
          remoteSessionId: 'remote-released',
          source: { kind: 'codexHome', home: 'user' },
        },
      },
    };

    expect(SessionOwnerMetadataV1Schema.safeParse(ownerMetadata).success).toBe(true);
    const compatibility = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: { v: 1 },
      ownerMetadata,
    });
    expect(compatibility).toMatchObject({
      externalSessionV1: {
        agentId: 'codex',
        remoteSessionId: 'remote-released',
      },
    });
    expect(compatibility).not.toHaveProperty('directSessionV1');
    expect(resolveLinkedExternalSessionMetadataV1(compatibility)).toMatchObject({
      ok: true,
      source: 'canonical',
      linkedSession: {
        agentId: 'codex',
        remoteSessionId: 'remote-released',
      },
    });
  });

  it('opens and seals current owner metadata under the Account write policy with current-root-only custody', () => {
    const material = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(7) };
    const predecessor = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(8), contentRoot: material.contentRoot };
    const ownerMetadata = { v: 1 as const, workspace: { name: 'Private name' } };
    const randomBytes = (length: number) => new Uint8Array(length).fill(4);
    const current = sealAccountScopedBlobCiphertext({ kind: 'session_owner_metadata', material: predecessor,
      payload: ownerMetadata, randomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) });
    const envelope = { t: 'encrypted' as const, c: current };
    const open = (input: unknown) => openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: input, material });
    expect(open(envelope)).toEqual({ ok: true, ownerMetadata });
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 });
    expect(sealSessionOwnerMetadataEnvelopeV1({ material, ownerMetadata, randomBytes, writePolicy })).toEqual(envelope);

    const retained = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: predecessor, ownerMetadata, randomBytes });
    expect(openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: retained, material: predecessor })).toEqual({ ok: true, ownerMetadata });
    expect(open(retained)).toEqual({ ok: false, reason: 'invalid_ciphertext' });
    if (retained.t !== 'encrypted') throw new Error('Expected retained Account ciphertext');
    expect(rewrapSessionOwnerMetadataV1({ sourceMaterial: predecessor, targetMaterial: material,
      ciphertext: retained.c, randomBytes, writePolicy })).toEqual(current);
  });

  it.each([null, 1])('distinguishes unsupported opened metadata from an authentication failure under write policy %s', (accountScopedWriteV2At) => {
    const ownerMetadata = { v: 1 as const, workspace: { name: 'Private name' } };
    const readerMaterial = (byte: number) => ({
      type: 'dataKey' as const,
      machineKey: new Uint8Array(32).fill(byte),
      contentRoot: new Uint8Array(32).fill(byte + 1),
    });
    const owner = readerMaterial(7);
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At });
    const supported = sealSessionOwnerMetadataEnvelopeV1({
      material: owner, ownerMetadata, writePolicy, randomBytes: deterministicRandomBytes(1),
    });
    const unsupported = {
      t: 'encrypted' as const,
      c: sealAccountScopedBlobCiphertext({
        kind: 'session_owner_metadata', material: owner, payload: { ...ownerMetadata, v: 2 },
        writePolicy, randomBytes: deterministicRandomBytes(40),
      }),
    };
    const open = (envelope: unknown, reader = owner) => openSessionOwnerMetadataEnvelopeV1({
      accountMode: 'e2ee', envelope, material: reader,
    });

    expect(open(supported)).toEqual({ ok: true, ownerMetadata });
    expect(open(supported, readerMaterial(9))).toEqual({ ok: false, reason: 'invalid_ciphertext' });
    expect(open(unsupported)).toEqual({ ok: false, reason: 'update_required' });
  });

  it('domain-seals owner metadata, rejects wrong keys/kinds, and rewraps for account-key rotation', () => {
    const oldMaterial = material(7);
    const newMaterial = material(8);
    const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
      v: 1,
      workspace: {
        path: '/private/workspace',
        machineId: 'machine-1',
      },
      nativeSession: {
        codexSessionId: 'native-1',
      },
    });
    const ciphertext = sealSessionOwnerMetadataV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: oldMaterial,
      ownerMetadata,
      randomBytes: deterministicRandomBytes(1),
    });

    expect(openSessionOwnerMetadataV1({
      material: oldMaterial,
      ciphertext,
    })).toEqual(ownerMetadata);
    expect(openSessionOwnerMetadataV1({
      material: newMaterial,
      ciphertext,
    })).toBeNull();
    expect(openAccountScopedBlobCiphertext({
      kind: 'session_first_intent',
      material: oldMaterial,
      ciphertext,
    })).toBeNull();

    const wrongDomainCiphertext = sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      kind: 'session_first_intent',
      material: oldMaterial,
      payload: ownerMetadata,
      randomBytes: deterministicRandomBytes(40),
    });
    expect(openSessionOwnerMetadataV1({
      material: oldMaterial,
      ciphertext: wrongDomainCiphertext,
    })).toBeNull();

    const rotated = rewrapSessionOwnerMetadataV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      sourceMaterial: oldMaterial,
      targetMaterial: newMaterial,
      ciphertext,
      randomBytes: deterministicRandomBytes(80),
    });
    expect(rotated).not.toBeNull();
    expect(openSessionOwnerMetadataV1({
      material: oldMaterial,
      ciphertext: rotated!,
    })).toBeNull();
    expect(openSessionOwnerMetadataV1({
      material: newMaterial,
      ciphertext: rotated!,
    })).toEqual(ownerMetadata);
  });
});

describe('producer-declared option override rules survive owner metadata projection', () => {
  const REASONING_OPTION = {
    id: 'reasoning_effort',
    name: 'Thinking',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'high', name: 'High' },
      { value: 'xhigh', name: 'XHigh' },
    ],
  } as const;
  const ULTRACODE_OPTION = {
    id: 'ultracode',
    name: 'Ultracode',
    type: 'boolean',
    currentValue: 'false',
    overridesWhenOn: { optionIds: ['reasoning_effort'], forcedValue: 'xhigh' },
  } as const;

  it('accepts and preserves overridesWhenOn on model-catalog options', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        sessionModelsV1: {
          v: 1,
          agentId: 'claude',
          updatedAt: 1,
          currentModelId: 'claude-opus-5',
          availableModels: [{
            id: 'claude-opus-5',
            name: 'Opus 5',
            modelOptions: [REASONING_OPTION, ULTRACODE_OPTION],
          }],
        },
      },
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(
      created.ownerMetadata.runtime?.sessionModelsV1
        ?.availableModels[0]?.modelOptions?.[1]?.overridesWhenOn,
    ).toEqual({ optionIds: ['reasoning_effort'], forcedValue: 'xhigh' });
  });

  it('accepts and preserves overridesWhenOn on config-catalog options', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        sessionConfigOptionsV1: {
          v: 1,
          agentId: 'claude',
          updatedAt: 1,
          configOptions: [REASONING_OPTION, ULTRACODE_OPTION],
        },
      },
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.ownerMetadata.runtime?.sessionConfigOptionsV1?.configOptions[1]?.overridesWhenOn)
      .toEqual({ optionIds: ['reasoning_effort'], forcedValue: 'xhigh' });
  });

  it('still rejects a structurally invalid override rule rather than silently dropping it', () => {
    expect(createSessionOwnerMetadataV1({
      metadata: {
        sessionConfigOptionsV1: {
          v: 1,
          agentId: 'claude',
          updatedAt: 1,
          configOptions: [{ ...ULTRACODE_OPTION, overridesWhenOn: { optionIds: [] } }],
        },
      },
    })).toEqual({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: [
        'runtime.sessionConfigOptionsV1.configOptions.0.overridesWhenOn.optionIds',
      ],
    });
  });
});

describe('retained Session model catalogs', () => {
  it('keeps the catalog when a stored active selection is malformed', () => {
    const model = { id: 'vendor/retained', name: 'Retained model', searchRank: 42 };
    const catalog = {
      v: 1,
      agentId: 'happier.agent.opencode/opencode',
      updatedAt: 11,
      currentModelId: model.id,
      availableModels: [model],
    };

    expect(readSessionModelCatalogV1({
      sessionModelsV1: { ...catalog, activeSelectionV1: { v: 1, selection: null } },
    })).toStrictEqual(catalog);
  });
});

describe('extended-context model ids survive owner metadata projection', () => {
  it('accepts absence from an older producer and preserves the optional descriptor fact when present', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        sessionModelsV1: {
          v: 1,
          agentId: 'claude',
          updatedAt: 1,
          currentModelId: 'claude-sonnet-4-6',
          availableModels: [
            { id: 'claude-haiku-4-5', name: 'Haiku 4.5' },
            {
              id: 'claude-sonnet-4-6',
              name: 'Sonnet 4.6',
              extendedContextModelId: 'claude-sonnet-4-6[1m]',
            },
          ],
        },
      },
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.ownerMetadata.runtime?.sessionModelsV1?.availableModels).toEqual([
      { id: 'claude-haiku-4-5', name: 'Haiku 4.5' },
      {
        id: 'claude-sonnet-4-6',
        name: 'Sonnet 4.6',
        extendedContextModelId: 'claude-sonnet-4-6[1m]',
      },
    ]);
    expect(projectSessionMetadataAgentVocabularyWriteCompatibilityV1({
      sessionModelsV1: created.ownerMetadata.runtime?.sessionModelsV1,
    })).toMatchObject({
      sessionModelsV1: {
        provider: 'claude',
        availableModels: [
          { id: 'claude-haiku-4-5', name: 'Haiku 4.5' },
          { extendedContextModelId: 'claude-sonnet-4-6[1m]' },
        ],
      },
    });
  });
});

describe('released Codex runtime metadata compatibility', () => {
  it('normalizes the released top-level selector into the neutral runtime descriptor', () => {
    const created = createSessionOwnerMetadataV1({
      metadata: {
        codexSessionId: 'thread-1',
        codexBackendMode: 'mcp',
      },
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.ownerMetadata.nativeSession).toEqual({
      codexSessionId: 'thread-1',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'codex',
        agent: {
          backendMode: 'appServer',
          providerSessionId: 'thread-1',
        },
      },
    });
    expect(created.ownerMetadata.nativeSession).not.toHaveProperty('codexBackendMode');
  });

  it('rejects conflicting released and descriptor runtime selectors', () => {
    expect(createSessionOwnerMetadataV1({
      metadata: {
        codexBackendMode: 'mcp',
        runtimeDescriptorV1: {
          v: 1,
          agentId: 'codex',
          agent: { backendMode: 'acp' },
        },
      },
    })).toEqual({
      ok: false,
      error: 'unsupported_owner_metadata',
      unsupportedFields: ['codexBackendMode'],
    });
  });

  it('does not admit the released selector into current owner envelopes', () => {
    expect(SessionOwnerMetadataV1Schema.safeParse({
      v: 1,
      nativeSession: { codexBackendMode: 'appServer' },
    }).success).toBe(false);
  });
});

/**
 * The owner envelope already consults EVERY generated `vendorResumeIdField` to
 * name the Agent behind a session (`resolveGeneratedSessionPresentationAgentIdV1`),
 * so a flat key this envelope refuses to carry is a contradiction inside one
 * owner: the runtime publishes the key for any bundled Agent whose catalog
 * declares it, and the write is then rejected wholesale as
 * `unsupported_owner_metadata`.
 *
 * Keeping the admitted set pinned to the generated projection is what makes
 * adding a bundled Agent a loud failure here instead of a silent resume brick.
 */
describe('native-session vendor resume keys track the generated Agent projection', () => {
  const GENERATED_VENDOR_RESUME_ID_FIELDS = GENERATED_SESSION_PRESENTATION_COMPAT_V1
    .map((entry) => entry.vendorResumeIdField)
    .filter((field): field is string => typeof field === 'string' && field.length > 0);

  it('admits every generated vendor resume id field as owner metadata', () => {
    const rejected = GENERATED_VENDOR_RESUME_ID_FIELDS.filter((field) => {
      const created = createSessionOwnerMetadataV1({
        metadata: { [field]: `${field}-native-1` },
      });
      return !created.ok;
    });

    expect(rejected).toEqual([]);
  });

  it('round-trips every generated vendor resume id field through nativeSession', () => {
    for (const field of GENERATED_VENDOR_RESUME_ID_FIELDS) {
      const nativeId = `  ${field}/会話+\n==  `;
      const created = createSessionOwnerMetadataV1({
        metadata: { [field]: nativeId },
      });
      expect(created.ok).toBe(true);
      if (!created.ok) continue;
      expect(created.ownerMetadata.nativeSession)
        .toMatchObject({ [field]: nativeId });
      const sharedMetadata = projectSessionSharedMetadataV1({ metadata: { [field]: nativeId } });
      expect(sharedMetadata).not.toHaveProperty(field);
      const projected = projectSessionOwnerCompatibilityViewV1({
        sharedMetadata,
        ownerMetadata: created.ownerMetadata,
      });
      expect(projected).toMatchObject({ [field]: nativeId });
      const recreated = createSessionOwnerMetadataV1({ metadata: projected });
      expect(recreated).toMatchObject({
        ok: true,
        ownerMetadata: { nativeSession: { [field]: nativeId } },
      });
    }
  });

  it('retains bounded opaque validation for every generated vendor resume id field', () => {
    for (const field of GENERATED_VENDOR_RESUME_ID_FIELDS) {
      for (const value of [42, {}, '', ' \n ', 'x'.repeat(2_001)]) {
        expect(createSessionOwnerMetadataV1({ metadata: { [field]: value } }).ok)
          .toBe(false);
        expect(SessionOwnerMetadataV1Schema.safeParse({
          v: 1,
          nativeSession: { [field]: value },
        }).success).toBe(false);
      }
      expect(createSessionOwnerMetadataV1({ metadata: { [field]: null } }).ok)
        .toBe(true);
    }
  });

  it('does not admit arbitrary plugin resume keys or host fields into nativeSession', () => {
    for (const field of ['installedPluginSessionId', 'path']) {
      expect(SessionOwnerMetadataV1Schema.safeParse({
        v: 1,
        nativeSession: { [field]: 'native-1' },
      }).success).toBe(false);
    }
    expect(createSessionOwnerMetadataV1({
      metadata: { installedPluginSessionId: 'native-1' },
    }).ok).toBe(false);
  });
});
