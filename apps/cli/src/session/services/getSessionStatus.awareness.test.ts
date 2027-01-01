import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

import { deriveAccountMachineKeyFromRecoverySecret, sealEncryptedDataKeyEnvelopeV1,
  SessionMetadataTuplePatchV1Schema, SessionDisplayProjectionV1Schema,
  openSessionSharedDisplayEnvelopeV1Sync, openSessionOwnerDisplayEnvelopeV1,
  openSessionOwnerMetadataEnvelopeV1, projectSessionOwnerCompatibilityViewV1,
  projectSessionDisplayV1, SessionSharedMetadataV1Schema, createAccountScopedCryptoMaterialSnapshotV1,
  sealSessionOwnerDisplayEnvelopeV1,
  type SessionMetadataTuplePatchV1 } from '@happier-dev/protocol';
import { encodeBase64 } from '@/api/encryption';
import { encryptSessionPayload, decryptStoredSessionPayload, resolveSessionEncryptionContextFromCredentials,
  type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { StoredCredentials } from '@/persistence';

import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture,
  createSessionRuntimeManagedSubtreeRecordFixture } from '@/testkit/backends/sessionFixtures';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { getSessionStatus } from './getSessionStatus';
import { SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { ApprovalProfileV1Schema, AutomationRunCauseSchema, createActionExecutor } from '@happier-dev/protocol';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { deriveActivitySummaryFromAgentState } from '@/api/session/deriveActivitySummaryFromAgentState';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator, withoutWorkflowStepRole } from '@/daemon/workflows/workflowCoordinator.testkit';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { settleLazyImports } from '@/testkit/async/settleLazyImports';
import { normalizeInteractionTransientQuestionsV1, toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { SESSION_NEEDS_YOU_REQUEST_SOURCE } from '@/agent/permissions/requestKind';
import { createAcpNativePermissionChoices } from '@/agent/acp/permissions/permissionMapping';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  // Keep the real HTTP client's defaults for the credential transport wrapper.
  return { ...actual, default: { ...actual.default, get: vi.fn(), patch: vi.fn() } };
});
vi.mock('socket.io-client', () => ({ io: mockIo }));

const sessionId = 'c123456789012345678901234';
const credentials = { token: 'test-token', encryption: null } as const;

const secret = new Uint8Array(32).fill(7);
const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
const publicKey = nacl.box.keyPair.fromSecretKey(machineKey).publicKey;
const e2eeCredentials = { token: 'test-token', encryption: { type: 'dataKey', machineKey, publicKey } } as const;
const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
  purpose: 'session',
  suite: 'legacy',
  dataKey: new Uint8Array(32).fill(19),
  recipientPublicKey: publicKey,
  randomBytes: (length) => new Uint8Array(length).fill(11),
}));

// Constructed historical producer vectors, not deployment captures. The fixture
// pins exact 0.2 producer/serializer bytes and its source commit independently.
const retainedSessions = z.object({
  provenance: z.object({ sourceCommit: z.literal('a2c45c86804b24e60ac0b76146a3ef36dfcaa15b') }),
  metadata: z.record(z.string(), z.unknown()), agentState: z.record(z.string(), z.unknown()),
  recipientSecretKeyHex: z.string(), recipientPublicKeyHex: z.string(),
  vectors: z.array(z.object({ variant: z.enum(['plain', 'legacy', 'dataKey']), keyHex: z.string().optional(),
    metadata: z.string(), agentState: z.string(), dataEncryptionKey: z.string().nullable() })),
}).parse(JSON.parse(readFileSync(new URL('../../../../../packages/protocol/fixtures/0.2-retained-session-layout0.json', import.meta.url), 'utf8')));

describe('getSessionStatus awareness acquisition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      const patch = SessionMetadataTuplePatchV1Schema.parse(body);
      if (patch.mode !== 'owner' && patch.mode !== 'owner_migration') throw new Error('Unexpected status backfill authority');
      return { status: 200, data: { success: true, metadataLayoutVersion: 1,
        sharedMetadata: { version: patch.mode === 'owner' ? patch.sharedMetadata.expectedVersion + 1 : patch.source.metadata.version + 1 },
        agentState: { version: patch.mode === 'owner' ? patch.agentState.expectedVersion : patch.source.agentState.version + 1 },
      } };
    });
  });

  it.each([0, null])('captures the exact owner Session repair rounds %s without putting it in status', async maxRounds => {
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: { path: '/workspace', host: 'host',
        work: { sessionStartSettingsV1: { automaticFixRounds: { value: { maxRounds }, source: 'preset' } } } },
      agentState: {},
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
      }) } };
      throw new Error(`Unexpected request: ${url}`);
    });
    const captureSessionAutomaticFixRounds = vi.fn();
    const status = await getSessionStatus({ credentials, idOrPrefix: sessionId, live: false, captureSessionAutomaticFixRounds });
    expect(status).toMatchObject({ ok: true, session: { id: sessionId } });
    expect(captureSessionAutomaticFixRounds).toHaveBeenCalledExactlyOnceWith(maxRounds);
    expect(JSON.stringify(status)).not.toContain('sessionStartSettingsV1');
  });

  it('resolves only the current native offer when two approvals share a tool call', async () => {
    const turnId = 'active-turn';
    const offer = (requirementId: string, createdAt: number) => ({
      tool: 'Bash', arguments: {}, createdAt, turnId, kind: 'permission' as const,
      nativeChoices: createAcpNativePermissionChoices(requirementId, [
        { optionId: requirementId, name: 'Run once', kind: 'allow_once' },
      ]),
    });
    const first = offer('first-offer', 150);
    const replacement = offer('replacement-offer', 160);
    const settled = { completedRequests: { tool: { ...first, completedAt: 151, status: 'approved' as const } } };
    const state = { ...settled, requests: { tool: replacement } };
    const occurrences = [
      ...deriveActivitySummaryFromAgentState({ requests: { tool: first } }).newUserActionRequiredOccurrences,
      ...deriveActivitySummaryFromAgentState(state, settled).newUserActionRequiredOccurrences,
    ];
    expect(occurrences.map(occurrence => occurrence.occurredAt)).toEqual([150, 160]);
    expect(deriveActivitySummaryFromAgentState(state, state).newUserActionRequiredOccurrences).toEqual([]);
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
      credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: { path: '/workspace', host: 'host' },
      agentState: state,
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, share: null, active: true, encryptionMode: 'plain', metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
        latestTurnId: turnId, latestTurnStatus: 'in_progress',
      }) } };
      throw new Error(`Unexpected request: ${url}`);
    });
    const results = [];
    for (const occurrence of occurrences) {
      const evidence = { event: 'userActionRequired', sourceSessionId: sessionId, sourceTurnId: turnId,
        requestId: occurrence.requestId, requestKind: occurrence.requestKind } as const;
      const triggerId = 'approval-trigger';
      results.push(await getSessionStatus({ credentials, idOrPrefix: sessionId, live: false,
        workflowAutomationCause: AutomationRunCauseSchema.parse({
          kind: 'trigger', triggerId, triggerRevision: 1, triggerKind: 'sessionLifecycle', occurredAt: occurrence.occurredAt,
          occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { ...evidence, v: 1,
            kind: 'sessionLifecycle', occurredAt: occurrence.occurredAt } }),
          evidence: { ...evidence, policy: { kind: 'everyMatch' } },
        }),
      }));
    }
    expect(results[0]).toMatchObject({ ok: true, pendingRequests: [{ requestId: 'tool' }] });
    expect(results[0]).not.toHaveProperty('triggeringPendingRequest');
    expect(results[1]).toMatchObject({ ok: true, triggeringPendingRequest: { requestId: 'tool' } });
  });

  it('backfills a missing display after an authorized full owner status read without refetching the captured tuple', async () => {
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: { path: '/retained/repo', host: 'retained-host', summary: { text: 'Retained owner', updatedAt: 1 } },
      agentState: { completedRequests: {} },
    });
    let current = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 1,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState, metadataVersion: 7, agentStateVersion: 4,
    });
    const patches: SessionMetadataTuplePatchV1[] = [];
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: current } };
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      const patch = SessionMetadataTuplePatchV1Schema.parse(body);
      if (patch.mode !== 'owner' || !patch.displayProjectionV1) throw new Error('Expected complete owner backfill');
      patches.push(patch);
      current = createSessionRecordFixture({ ...current, metadataVersion: 8, displayProjectionV1: patch.displayProjectionV1 });
      return { status: 200, data: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 8 }, agentState: { version: 4 } } };
    });
    const first = await getSessionStatus({ credentials, idOrPrefix: sessionId, live: false });
    expect(first).toMatchObject({ ok: true, session: { id: sessionId, title: 'Retained owner' } });
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ mode: 'owner',
      sharedMetadata: { ciphertext: fields.sharedMetadata.ciphertext, expectedVersion: 7 },
      ownerMetadata: fields.ownerMetadata, agentState: { ciphertext: fields.agentState, expectedVersion: 4 },
    });
    const projection = SessionDisplayProjectionV1Schema.parse(current.displayProjectionV1);
    expect(projection.sourceMetadataVersion).toBe(8);
    expect(openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', envelope: projection.shared }))
      .toMatchObject({ ok: true, display: { summaryText: 'Retained owner' } });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'plain', envelope: projection.owner }))
      .toMatchObject({ ok: true });
    expect(JSON.stringify(projection.shared)).not.toContain('/retained/repo');
    expect(axios.get).toHaveBeenCalledTimes(2);
    await expect(getSessionStatus({ credentials, idOrPrefix: sessionId, live: false })).resolves.toMatchObject({ ok: true });
    expect(patches).toHaveLength(1);
    expect(axios.get).toHaveBeenCalledTimes(4);
  });

  it.each(retainedSessions.vectors)('backfills the immutable 0.2 $variant tuple through its existing privacy migration', async vector => {
    const ownerCredentials: StoredCredentials = vector.variant === 'plain' ? credentials : vector.variant === 'legacy'
      ? { token: credentials.token, encryption: { type: 'legacy', secret: new Uint8Array(Buffer.from(vector.keyHex ?? '', 'hex')) } }
      : { token: credentials.token, encryption: { type: 'dataKey',
        machineKey: new Uint8Array(Buffer.from(retainedSessions.recipientSecretKeyHex, 'hex')),
        publicKey: new Uint8Array(Buffer.from(retainedSessions.recipientPublicKeyHex, 'hex')) } };
    const mode = vector.variant === 'plain' ? 'plain' : 'e2ee';
    const encryption = ownerCredentials.encryption;
    const accountMode = encryption ? 'e2ee' : 'plain';
    const material = encryption?.type === 'legacy' ? { type: 'legacy' as const, secret: encryption.secret }
      : encryption?.type === 'dataKey' ? { type: 'dataKey' as const, machineKey: encryption.machineKey } : undefined;
    const currentness = material ? createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material,
          ...(encryption?.type === 'dataKey' ? { dataKeyPublicKey: encryption.publicKey } : {}) }).contentPublicKeyFingerprint),
      recipientEnvelopeReadiness: { status: 'available' },
    }) : createAccountEncryptionCurrentnessFixture();
    let raw = createSessionRecordFixture({ id: sessionId, encryptionMode: mode, metadataLayoutVersion: 0, pendingCount: 1,
      metadata: vector.metadata, agentState: vector.agentState,
      metadataVersion: 7, agentStateVersion: 4, dataEncryptionKey: vector.dataEncryptionKey,
    });
    const context = mode === 'e2ee' ? resolveSessionEncryptionContextFromCredentials(ownerCredentials, raw) : null;
    if (mode === 'e2ee' && !context) throw new Error('Historical recipient material must open its stored Session key');
    const crypto: SessionStoredContentCryptoContext = context ? { mode: 'e2ee', ctx: context } : { mode: 'plain', ctx: null };
    expect(decryptStoredSessionPayload({ ...crypto, value: raw.metadata })).toEqual(retainedSessions.metadata);
    expect(decryptStoredSessionPayload({ ...crypto, value: vector.agentState })).toEqual(retainedSessions.agentState);
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: currentness };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: raw } };
      throw new Error(`Unexpected request: ${url}`);
    });
    const patches: SessionMetadataTuplePatchV1[] = [];
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      const patch = SessionMetadataTuplePatchV1Schema.parse(body);
      if (patch.mode !== 'owner_migration' || !patch.target.displayProjectionV1) throw new Error('Retained rows must use the existing full privacy migration');
      patches.push(patch);
      return { status: 200, data: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 8 }, agentState: { version: 5 } } };
    });
    // A message still waiting from 0.2 has no sender proof: only the stored layout shows its computer that it may start.
    await expect(getSessionStatus({ credentials: ownerCredentials, idOrPrefix: sessionId, live: false })).resolves.toMatchObject({ ok: true, session: { id: sessionId } });
    expect(patches).toEqual([]);
    raw = createSessionRecordFixture({ ...raw, pendingCount: 0 });
    vi.mocked(axios.get).mockClear();
    await expect(getSessionStatus({ credentials: ownerCredentials, idOrPrefix: sessionId, live: false })).resolves.toMatchObject({ ok: true, session: { id: sessionId } });
    expect(patches).toHaveLength(1);
    const patch = patches[0];
    if (!patch || patch.mode !== 'owner_migration') throw new Error('Expected retained owner migration');
    expect(patch.source).toEqual({ metadataLayoutVersion: 0, metadata: { version: 7, ciphertext: vector.metadata },
      ownerMetadata: null, agentState: { version: 4, ciphertext: vector.agentState } });
    const sharedMetadata = SessionSharedMetadataV1Schema.parse(decryptStoredSessionPayload({ ...crypto, value: patch.target.sharedMetadata.ciphertext }));
    const owner = openSessionOwnerMetadataEnvelopeV1({ accountMode, envelope: patch.target.ownerMetadata, material });
    if (!owner.ok) throw new Error('Migrated full owner tuple must remain readable');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata })).toMatchObject(retainedSessions.metadata);
    expect(decryptStoredSessionPayload({ ...crypto, value: patch.target.agentState.ciphertext ?? '' })).toEqual(retainedSessions.agentState);
    expect(sharedMetadata).not.toHaveProperty('path');
    const projection = SessionDisplayProjectionV1Schema.parse(patch.target.displayProjectionV1);
    const semantic = projectSessionDisplayV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
    expect(openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: mode, envelope: projection.shared,
      decryptPayload: value => decryptStoredSessionPayload({ ...crypto, value }) })).toEqual({ ok: true, display: semantic.shared });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode, envelope: projection.owner, material })).toEqual({ ok: true, display: semantic.owner });
    expect(axios.get).toHaveBeenCalledTimes(2);
  });

  it('reads an encrypted Session of a plain Account and leaves it as it is', async () => {
    const vector = retainedSessions.vectors.find(({ variant }) => variant === 'legacy')!;
    const raw = createSessionRecordFixture({ id: sessionId, encryptionMode: 'e2ee', metadataLayoutVersion: 0, pendingCount: 0,
      metadata: vector.metadata, agentState: vector.agentState, metadataVersion: 7, agentStateVersion: 4, dataEncryptionKey: null });
    vi.mocked(axios.get).mockImplementation(async url => ({ status: 200, data: String(url).endsWith('/encryption/currentness')
      ? createAccountEncryptionCurrentnessFixture() : { session: raw } }));
    await expect(getSessionStatus({ credentials: { token: credentials.token, encryption: { type: 'legacy',
      secret: new Uint8Array(Buffer.from(vector.keyHex ?? '', 'hex')) }, accountE2eeCustody: 'historical' }, idOrPrefix: sessionId, live: false }))
      .resolves.toMatchObject({ ok: true, session: { id: sessionId } });
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it.each([false, true])('uses the winning captured full tuple after a conflict (winner display available: %s)', async available => {
    const initialFields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: { path: '/before', host: 'host', summary: { text: 'Before', updatedAt: 1 } }, agentState: {} });
    const winnerFields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: { path: '/winning/workspace', host: 'winner', summary: { text: 'Winning summary', updatedAt: 8 } }, agentState: {} });
    let row = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 1,
      metadata: initialFields.sharedMetadata.ciphertext, ownerMetadata: initialFields.ownerMetadata,
      agentState: initialFields.agentState, metadataVersion: 7, agentStateVersion: 4 });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    const patches: SessionMetadataTuplePatchV1[] = [];
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      const patch = SessionMetadataTuplePatchV1Schema.parse(body);
      if (patch.mode !== 'owner' || !patch.displayProjectionV1) throw new Error('Expected full owner ensure');
      patches.push(patch);
      if (patches.length === 1) {
        row = createSessionRecordFixture({ ...row, metadata: winnerFields.sharedMetadata.ciphertext,
          ownerMetadata: winnerFields.ownerMetadata, agentState: winnerFields.agentState, metadataVersion: 8,
          ...(available ? { displayProjectionV1: { ...SessionDisplayProjectionV1Schema.parse(winnerFields.displayProjectionV1), sourceMetadataVersion: 8 } } : {}) });
        return { status: 409, data: { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: 8 }, agentState: { version: 4 } } };
      }
      return { status: 200, data: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 9 }, agentState: { version: 4 } } };
    });
    await expect(getSessionStatus({ credentials, idOrPrefix: sessionId, live: false })).resolves.toMatchObject({ ok: true });
    expect(patches).toHaveLength(available ? 1 : 2);
    if (!available) {
      expect(patches[1]).toMatchObject({ sharedMetadata: { ciphertext: winnerFields.sharedMetadata.ciphertext, expectedVersion: 8 },
        ownerMetadata: winnerFields.ownerMetadata, agentState: { ciphertext: winnerFields.agentState, expectedVersion: 4 } });
      const display = SessionDisplayProjectionV1Schema.parse(Reflect.get(patches[1] ?? {}, 'displayProjectionV1'));
      expect(openSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', envelope: display.shared }))
        .toMatchObject({ ok: true, display: { summaryText: 'Winning summary' } });
      expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'plain', envelope: display.owner }))
        .toMatchObject({ ok: true, display: { path: '/winning/workspace' } });
    }
    expect(axios.get).toHaveBeenCalledTimes(4);
  });

  it.each(['different_current_account_key', 'missing_owner_material', 'custom_authorization'] as const)(
    'keeps the full status fallback without owner backfill for %s', async refusal => {
      const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials: e2eeCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'plain',
        metadata: { path: '/private/retained', host: 'host', summary: { text: 'Readable full fallback', updatedAt: 1 } }, agentState: {},
      });
      const row = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
        agentState: fields.agentState, metadataVersion: 7, agentStateVersion: 4 });
      const actual = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey });
      const other = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'legacy', secret: new Uint8Array(32).fill(99) } });
      const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
          refusal === 'different_current_account_key' ? other.contentPublicKeyFingerprint : actual.contentPublicKeyFingerprint),
        recipientEnvelopeReadiness: { status: 'available' } });
      vi.mocked(axios.get).mockImplementation(async url => {
        if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: currentness };
        if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
        throw new Error(`Unexpected request: ${url}`);
      });
      const captureSessionAutomaticFixRounds = vi.fn();
      await expect(getSessionStatus({ credentials: refusal === 'missing_owner_material' ? credentials : e2eeCredentials,
        idOrPrefix: sessionId, live: false, captureSessionAutomaticFixRounds,
        ...(refusal === 'custom_authorization' ? { resolveAuthorizationHeaders: () => ({ 'X-Test-Authorization': 'requester' }) } : {}),
      })).resolves.toMatchObject({ ok: true, session: { title: 'Readable full fallback' } });
      if (refusal === 'missing_owner_material') expect(captureSessionAutomaticFixRounds).not.toHaveBeenCalled();
      expect(axios.patch).not.toHaveBeenCalled();
      expect(axios.get).toHaveBeenCalledTimes(2);
    },
  );

  it('retains the captured full fallback when a conflict changes the Session key under the same codec', async () => {
    const initialKey = new Uint8Array(32).fill(19);
    const winnerKey = new Uint8Array(32).fill(23);
    const fields = (key: Uint8Array, text: string) => buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials: e2eeCredentials,
      accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey',
      metadata: { path: '/retained', host: 'host', summary: { text, updatedAt: 1 } }, agentState: {} });
    const initial = fields(initialKey, 'Captured full fallback');
    const winner = fields(winnerKey, 'Fresh winner');
    const actual = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey });
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(actual.contentPublicKeyFingerprint),
      recipientEnvelopeReadiness: { status: 'available' } });
    let row = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
      dataEncryptionKey, metadata: initial.sharedMetadata.ciphertext, ownerMetadata: initial.ownerMetadata,
      agentState: initial.agentState, metadataVersion: 7, agentStateVersion: 4 });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: currentness };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.mocked(axios.patch).mockImplementation(async () => {
      row = createSessionRecordFixture({ ...row, metadata: winner.sharedMetadata.ciphertext, ownerMetadata: winner.ownerMetadata,
        agentState: winner.agentState, metadataVersion: 8, dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
          purpose: 'session',
          suite: 'legacy',
          dataKey: winnerKey, recipientPublicKey: publicKey, randomBytes: length => new Uint8Array(length).fill(12) })) });
      return { status: 409, data: { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
        sharedMetadata: { version: 8 }, agentState: { version: 4 } } };
    });
    await expect(getSessionStatus({ credentials: e2eeCredentials, idOrPrefix: sessionId, live: false }))
      .resolves.toMatchObject({ ok: true, session: { title: 'Captured full fallback' } });
    expect(axios.patch).toHaveBeenCalledTimes(1);
    expect(axios.get).toHaveBeenCalledTimes(4);
  });

  it.each(['current', 'stale', 'rotated during conflict'] as const)('maintains a layout-one display with rotated owner credentials (%s)', async (state) => {
    const contentRoot = new Uint8Array(32).fill(13);
    const rotatedCredentials = { token: credentials.token, encryption: { type: 'rotatedContent' as const,
      contentRoot, recoveryLocator: new Uint8Array(32).fill(17) } };
    const writeCurrentness = { mode: 'e2ee' as const, accountScopedWriteV2At: 1 };
    const currentness = createAccountEncryptionCurrentnessFixture({ ...writeCurrentness,
      contentKeyFingerprint: 'retired-content-key',
      rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        await deriveAccountXWingDraft11PublicKey(contentRoot)),
      recipientEnvelopeReadiness: { status: 'available' } });
    const stale = { ...currentness, version: currentness.version + 1,
      rotatedContentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(
        await deriveAccountXWingDraft11PublicKey(new Uint8Array(32).fill(14))) };
    let observedCurrentness = state === 'stale' ? stale : currentness;
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy(writeCurrentness), credentials: rotatedCredentials,
      accountEncryptionMode: 'e2ee', storedContentMode: 'plain',
      metadata: { path: '/rotated/workspace', host: 'host', summary: { text: 'Rotated owner', updatedAt: 1 } }, agentState: {},
    });
    let row = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain',
      metadataLayoutVersion: 1, metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata,
      agentState: fields.agentState, metadataVersion: 7, agentStateVersion: 4 });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: observedCurrentness };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    if (state === 'rotated during conflict') {
      vi.mocked(axios.patch).mockImplementationOnce(async () => {
        observedCurrentness = stale;
        row = { ...row, metadataVersion: 8 };
        return { status: 409, data: { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: 8 }, agentState: { version: 4 } } };
      });
    }
    await expect(getSessionStatus({ credentials: rotatedCredentials, idOrPrefix: sessionId, live: false }))
      .resolves.toMatchObject({ ok: true, session: { title: 'Rotated owner' } });
    expect(axios.patch).toHaveBeenCalledTimes(state === 'stale' ? 0 : 1);
    if (state !== 'current') return;
    const patch = SessionMetadataTuplePatchV1Schema.parse(vi.mocked(axios.patch).mock.calls[0]?.[1]);
    if (patch.mode !== 'owner' || !patch.displayProjectionV1) throw new Error('Expected owner display repair');
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: patch.displayProjectionV1.owner,
      material: { type: 'contentRoot', contentRoot } })).toMatchObject({
      ok: true, display: { path: '/rotated/workspace' },
    });
  });

  it('repairs an unopenable owner leaf while preserving the available shared bytes', async () => {
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials: e2eeCredentials, accountEncryptionMode: 'e2ee', storedContentMode: 'plain',
      metadata: { path: '/owner/workspace', host: 'host', summary: { text: 'Retained', updatedAt: 1 } }, agentState: {} });
    const wrongOwner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', display: { v: 1, path: '/owner/workspace', host: 'host' },
      material: { type: 'legacy', secret: new Uint8Array(32).fill(99) }, randomBytes: length => new Uint8Array(length).fill(12) });
    if (!wrongOwner.ok) throw new Error('Expected real encrypted owner fixture');
    const display = { ...SessionDisplayProjectionV1Schema.parse(fields.displayProjectionV1), sourceMetadataVersion: 7, owner: wrongOwner.envelope };
    const row = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 1,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
      metadataVersion: 7, agentStateVersion: 4, displayProjectionV1: display });
    const material = { type: 'dataKey' as const, machineKey };
    const currentness = createAccountEncryptionCurrentnessFixture({ mode: 'e2ee',
      contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material, dataKeyPublicKey: publicKey }).contentPublicKeyFingerprint),
      recipientEnvelopeReadiness: { status: 'available' } });
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: display.owner, material }).ok).toBe(false);
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: currentness };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    await expect(getSessionStatus({ credentials: e2eeCredentials, idOrPrefix: sessionId, live: false })).resolves.toMatchObject({ ok: true });
    expect(axios.patch).toHaveBeenCalledTimes(1);
    const patch = SessionMetadataTuplePatchV1Schema.parse(vi.mocked(axios.patch).mock.calls[0]?.[1]);
    if (patch.mode !== 'owner' || !patch.displayProjectionV1) throw new Error('Expected owner display repair');
    expect(patch.displayProjectionV1.shared).toEqual(display.shared);
    expect(patch.ownerMetadata).toEqual(fields.ownerMetadata);
    expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: 'e2ee', envelope: patch.displayProjectionV1.owner, material }))
      .toMatchObject({ ok: true, display: { path: '/owner/workspace' } });
    expect(axios.get).toHaveBeenCalledTimes(2);
  });

  it('does not backfill a runtime recipient using the hosting Account credentials', async () => {
    const row = createSessionRuntimeManagedSubtreeRecordFixture({ id: sessionId, encryptionMode: 'plain',
      metadata: JSON.stringify({ v: 1, summary: { text: 'Shared safe title', updatedAt: 1 } }) });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    const status = await getSessionStatus({ credentials, idOrPrefix: sessionId, live: false });
    expect(status).toMatchObject({ ok: true, session: { title: 'Shared safe title' } });
    expect(status).not.toHaveProperty('observedControls');
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it('reports the current native controls from retained owner metadata', async () => {
    const metadata = {
      path: '/retained', host: 'host', flavor: 'opencode',
      acpSessionModelsV1: { v: 1, agentId: 'opencode', updatedAt: 12, currentModelId: 'test/selected',
        availableModels: [
          { id: 'test/previous', name: 'Previous', modelOptions: [
            { id: 'reasoning_effort', name: 'Reasoning', type: 'select', currentValue: 'high' },
          ] },
          { id: 'test/selected', name: 'Selected', modelOptions: [
            { id: 'reasoning_effort', name: 'Reasoning', type: 'select', currentValue: 'low' },
          ] },
        ] },
      sessionModesV2: { v: 2, agentId: 'opencode', updatedAt: 12, currentModeId: 'plan', availableModes: [] },
      sessionModeOverrideV1: { v: 1, updatedAt: 11, modeId: 'build' },
      // What the person picked says which connection serves the model, which the running model's id alone can't.
      modelSelectionIntentV1: { v: 1, updatedAt: 11, selection: { agentTargetKey: 'agent:happier.agent.opencode/opencode',
        providerConnectionId: 'pc-router', modelId: 'test/selected' } },
    };
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata, agentState: {} });
    const row = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 1,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    const result = await getSessionStatus({ credentials, idOrPrefix: sessionId, live: false });
    expect(SessionStatusActionResultV1Schema.parse(result)).toHaveProperty('observedControls', {
      model: { id: 'test/selected', reasoningEffort: 'low' }, modeId: 'plan',
    });
    expect(SessionStatusActionResultV1Schema.parse(result)).toMatchObject({
      modelSelection: { ref: { providerConnectionId: 'pc-router', modelId: 'test/selected' } },
    });
  });

  it('omits private control readback for a legacy shared Session', async () => {
    const row = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadataLayoutVersion: 0,
      share: { accessLevel: 'view', canApprovePermissions: false }, metadata: JSON.stringify({
        summary: { text: 'Shared safe title', updatedAt: 1 },
        sessionModesV2: { v: 2, agentId: 'opencode', updatedAt: 12, currentModeId: 'plan', availableModes: [] },
        modelSelectionIntentV2: { v: 2, updatedAt: 11, ref: { source: 'account_provider_connection', agentTargetKey: 'agent:happier.agent.opencode/opencode',
          providerConnectionId: 'pc-router', modelId: 'test/selected' } },
        work: { sessionStartSettingsV1: { automaticFixRounds: { value: { maxRounds: 0 }, source: 'preset' } } },
      }),
    });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    const captureSessionAutomaticFixRounds = vi.fn();
    const result = await getSessionStatus({ credentials, idOrPrefix: sessionId, live: false, captureSessionAutomaticFixRounds });
    // Somebody else's Session: the ordinary rounds for their own watch, never the owner's private choice.
    expect(captureSessionAutomaticFixRounds).toHaveBeenCalledExactlyOnceWith(3);
    expect(result).toMatchObject({ ok: true, session: { title: 'Shared safe title' } });
    expect(result).not.toHaveProperty('observedControls');
    expect(result).not.toHaveProperty('modelSelection');
  });

  it('keeps the authorized full fallback when the same admitted Account token cannot write', async () => {
    const readOnlyCredentials = { token: 'read-only-account-token', encryption: null } as const;
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials: readOnlyCredentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: { path: '/retained', host: 'host', summary: { text: 'Read-only full status', updatedAt: 1 } }, agentState: {} });
    const row = createSessionRecordFixture({ id: sessionId, share: null, encryptionMode: 'plain', metadataLayoutVersion: 1,
      metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
      metadataVersion: 7, agentStateVersion: 4 });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.mocked(axios.patch).mockResolvedValue({ status: 403, data: { error: 'Insufficient Account token scope' } });
    await expect(getSessionStatus({ credentials: readOnlyCredentials, idOrPrefix: sessionId, live: false }))
      .resolves.toMatchObject({ ok: true, session: { title: 'Read-only full status' } });
    expect(axios.patch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(axios.patch).mock.calls[0]?.[2]?.headers).toMatchObject({ Authorization: 'Bearer read-only-account-token' });
    expect(axios.get).toHaveBeenCalledTimes(2);
  });

  function serveRow(live: boolean) {
    const now = Date.now();
    const row = createSessionRecordFixture({
      id: sessionId,
      encryptionMode: 'plain',
      metadata: '{}',
      active: true,
      activeAt: now,
      ...(live ? {} : { latestTurnStatus: 'in_progress' as const, latestTurnStatusObservedAt: now }),
      pendingPermissionRequestCount: 0,
      pendingUserActionRequestCount: 0,
      pendingRequestObservedAt: now - 1_000,
    });
    vi.mocked(axios.get).mockImplementation(async (url) => {
      if (String(url).endsWith('/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: row } };
      throw new Error(`Unexpected request: ${url}`);
    });
    return now;
  }

  it('returns canonical awareness alongside retained status fields without reading a transcript', async () => {
    serveRow(false);
    expect(await getSessionStatus({ credentials, idOrPrefix: sessionId, live: false })).toMatchObject({
      ok: true,
      session: { id: sessionId },
      awareness: { v: 1, sessionId, runtime: 'working', freshness: 'live', operational: { primary: 'working' } },
    });
    expect(axios.get).toHaveBeenCalledWith(expect.stringContaining(`/v2/sessions/${sessionId}`),
      expect.objectContaining({ headers: expect.objectContaining({
        'X-Happier-Request-Purpose': 'session-detail:session-query',
      }) }));
  });

  function serveE2ee(row: Record<string, unknown>) {
    vi.mocked(axios.get).mockImplementation(async (url) => {
      if (String(url).endsWith('/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({
          mode: 'e2ee', recipientEnvelopeReadiness: { status: 'available' },
        }) };
      }
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) {
        return { status: 200, data: { session: createSessionRecordFixture({
          id: sessionId, encryptionMode: 'e2ee', active: true, activeAt: Date.now(), ...row,
        } as never) } };
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  }

  it('reports content the opened key could not authenticate, not an absence of evidence', async () => {
    serveE2ee({
      dataEncryptionKey,
      metadata: encryptSessionPayload({
        ctx: { encryptionKey: new Uint8Array(32).fill(47), encryptionVariant: 'dataKey' },
        payload: { summary: { text: 'Security review', updatedAt: 1 } },
      }),
    });
    const result = await getSessionStatus({ credentials: e2eeCredentials, idOrPrefix: sessionId, live: false });
    expect(result).toMatchObject({ ok: true, awareness: { encryption: 'content_unavailable', availability: 'locked' } });
    expect(result).not.toHaveProperty('awareness.title');
  });

  it('preserves the typed unavailable-material failure instead of hydrating awareness anyway', async () => {
    // Status resolves the Session transport context before projecting, so an undelivered
    // envelope fails here rather than becoming a successful reply carrying a guessed state.
    serveE2ee({
      dataEncryptionKey: null, metadata: 'retained-ciphertext',
      share: { accessLevel: 'view', canApprovePermissions: false },
    });
    const result = await getSessionStatus({ credentials: e2eeCredentials, idOrPrefix: sessionId, live: false });
    expect(result).toEqual({ ok: false, code: 'encryption_material_unavailable' });
  });

  it('merges fresh socket requests before projection, preserving user-action semantics', async () => {
    const now = serveRow(true);
    bindApiSessionSocketMock(mockIo, createApiSessionSocketStub({
      onConnect(socket) {
        queueMicrotask(() => socket.trigger('update', {
          id: 'update-1', seq: 1, createdAt: now,
          body: {
            t: 'update-session', id: sessionId,
            agentState: {
              version: 1,
              value: JSON.stringify({ requests: { ask: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions: [] }, createdAt: now } } }),
            },
          },
        }));
      },
    }));
    expect(await getSessionStatus({ credentials, idOrPrefix: sessionId, live: true })).toMatchObject({
      ok: true,
      agentState: { pendingRequestsCount: 1 },
      pendingRequests: [{ requestId: 'ask', kind: 'user_action', tool: 'AskUserQuestion' }],
      awareness: { operational: { primary: 'action_required' } },
    });
  });

  it('settles live status at each concurrent hosted Session deadline', async () => {
    vi.useFakeTimers();
    vi.stubEnv('HAPPIER_SESSION_STATUS_LIVE_WAIT_MS', '9000');
    try {
      serveRow(true);
      mockIo.mockImplementation(() => createApiSessionSocketStub());
      const completed: number[] = [];
      const statuses = [100, 200].map(timeout => runAddedHostedSession({
        environment: { HAPPIER_SESSION_STATUS_LIVE_WAIT_MS: String(timeout) },
        workingDirectory: `/session-${timeout}`, end: () => {},
      }, async () => {
        await Promise.resolve();
        const result = await getSessionStatus({ credentials, idOrPrefix: sessionId, live: true });
        completed.push(timeout);
        return result;
      }));
      await settleLazyImports();
      await vi.advanceTimersByTimeAsync(100);
      expect(completed).toEqual([100]);
      await vi.advanceTimersByTimeAsync(100);
      expect(completed).toEqual([100, 200]);
      expect(await Promise.all(statuses)).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it('exposes pending request addresses and published operands through the status Action', async () => {
    serveE2ee({
      dataEncryptionKey,
      agentState: encryptSessionPayload({
        ctx: { encryptionKey: new Uint8Array(32).fill(19), encryptionVariant: 'dataKey' },
        payload: { requests: {
          'exec-native-pwd': { tool: 'Bash', kind: 'permission', arguments: { command: 'pwd' }, createdAt: 1, turnId: 'native-turn-1' },
          'ask-choice': { tool: 'AskUserQuestion', kind: 'user_action', arguments: { questions: [{ id: 'choice', question: 'Continue?' }] }, createdAt: 2 },
          settled: { tool: 'Bash', kind: 'permission', arguments: { command: 'pwd' }, createdAt: 1 },
        }, completedRequests: {
          settled: { tool: 'Bash', kind: 'permission', arguments: { command: 'pwd' }, createdAt: 1, completedAt: 3, status: 'approved' },
        } },
      }),
    });
    const result = await getSessionStatus({ credentials: e2eeCredentials, idOrPrefix: sessionId, live: false });
    expect(SessionStatusActionResultV1Schema.parse(result)).toMatchObject({
      ok: true,
      pendingRequests: [
        { requestId: 'exec-native-pwd', turnId: 'native-turn-1', kind: 'permission', tool: 'Bash', arguments: { command: 'pwd' } },
        { requestId: 'ask-choice', kind: 'user_action', tool: 'AskUserQuestion', arguments: { questions: [{ id: 'choice', question: 'Continue?' }] } },
      ],
    });
  });

  it.each([
    { mode: 'plain', recordedKind: true },
    { mode: 'e2ee', recordedKind: true },
    { mode: 'plain', recordedKind: false },
  ] as const)('skips the superseded occurrence before classifying a republished question ($mode, recorded kind: $recordedKind)', async ({ mode, recordedKind }) => {
    const selectedCredentials = mode === 'plain' ? credentials : e2eeCredentials;
    const requestId = 'republished-question';
    const turnId = 'turn-in-progress';
    const questionArguments = toStructuredQuestionPermissionInput(normalizeInteractionTransientQuestionsV1({
      kind: 'questions', questions: [{ id: 'continue', type: 'text', prompt: 'Continue?' }],
    }));
    const first = { requests: { [requestId]: {
      kind: 'user_action' as const, tool: 'AskUserQuestion', turnId, createdAt: 100, arguments: questionArguments,
      source: SESSION_NEEDS_YOU_REQUEST_SOURCE,
      questionV1: { type: 'decision', mode: 'continue', assumption: 'Use the current wording', lasting: false } as const,
      ...(recordedKind ? { questionKind: 'wording' as const } : {}),
      currentHandler: { kind: 'person' as const },
      responseTarget: { kind: 'session_question_answer' as const, sessionId, sourceTurnId: turnId },
    } } };
    const replacement = { requests: { [requestId]: { ...first.requests[requestId], createdAt: 200 } } };
    const fields = buildSessionMetadataEnvelopeFields({
      writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
      credentials: selectedCredentials, accountEncryptionMode: mode,
      ...(mode === 'e2ee' ? { storedContentMode: mode, encryptionKey: new Uint8Array(32).fill(19), encryptionVariant: 'dataKey' as const } : { storedContentMode: mode }),
      metadata: { path: '/workspace', host: 'host' }, agentState: replacement,
    });
    const turns = buildSessionTurnsProjectionV1({ sessionId, updatedAt: 300,
      turns: [{ turnId, status: 'in_progress', startedAt: 1, updatedAt: 300 }] });
    const reads: string[] = [];
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      reads.push(path);
      if (path === '/v1/account/encryption/currentness') return { status: 200,
        data: createAccountEncryptionCurrentnessFixture(mode === 'plain' ? {} : { mode: 'e2ee',
          recipientEnvelopeReadiness: { status: 'available' },
          contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
              material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey }).contentPublicKeyFingerprint) }) };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, share: null, active: true, encryptionMode: mode, metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
        ...(mode === 'e2ee' ? { dataEncryptionKey } : {}), latestTurnId: turnId, latestTurnStatus: 'in_progress',
      }) } };
      if (path === `/v1/sessions/${sessionId}/turns`) return { status: 200, data: turns };
      throw new Error(`Unexpected request: ${path}`);
    });
    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'triage-session-questions')!;
    const definition = withoutWorkflowStepRole(
      { ...starter.definition, defaults: { ...starter.definition.defaults,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } } }, 'triage',
    );
    const sessionStatusGet = createCliActionDeps({
      credentials: selectedCredentials, token: selectedCredentials.token, sessionId,
      ...(mode === 'plain' ? { mode, ctx: null } : { mode, ctx: { encryptionKey: new Uint8Array(32).fill(19), encryptionVariant: 'dataKey' as const } }),
    }).sessionStatusGet;
    const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), sessionStatusGet,
      notificationsNotifyMe: async () => ({ attemptedChannels: 1, deliveredChannels: 1 }),
    });
    const occurrences = [...deriveActivitySummaryFromAgentState(first).newUserActionRequiredOccurrences,
      ...deriveActivitySummaryFromAgentState(replacement, first).newUserActionRequiredOccurrences];
    expect(occurrences.map(occurrence => occurrence.occurredAt)).toEqual([100, 200]);
    const profile = ApprovalProfileV1Schema.parse({ id: 'lead-safe', name: 'Lead safe', actions: {
      'session.user_action.answer': { sessionAttention: {
        allowedAttentionKinds: ['decision'], allowDanger: false, allowedQuestionKinds: ['wording'], allowedProjectIds: ['shop'],
      } },
    } });
    const results = [];
    for (const occurrence of recordedKind ? occurrences : occurrences.slice(1)) {
      const triggerId = 'question-triage';
      const evidence = { event: 'userActionRequired', sourceSessionId: sessionId, sourceTurnId: occurrence.sourceTurnId,
        requestId: occurrence.requestId, requestKind: occurrence.requestKind, attentionKind: 'decision' } as const;
      const automationCause = AutomationRunCauseSchema.parse({
        kind: 'trigger', triggerId, triggerRevision: 1, triggerKind: 'sessionLifecycle', occurredAt: occurrence.occurredAt,
        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'sessionLifecycle',
          event: evidence.event, sourceSessionId: sessionId, sourceTurnId: occurrence.sourceTurnId, requestId: occurrence.requestId,
          requestKind: occurrence.requestKind, facts: { attentionKind: 'decision' }, occurredAt: occurrence.occurredAt } }),
        evidence: { ...evidence, policy: { kind: 'everyMatch' } },
      });
      let classifierTurns = 0;
      const coordinator = createTestWorkflowCoordinator({
        store: createInMemoryWorkflowCoordinatorStore(),
        resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
        executeStep: async invocation => {
          await invocation.beforeInputAdmission();
          classifierTurns++;
          return { kind: 'completed', resultEncoding: 'typed', result: { decision: 'abstain', reason: 'Ask the person' } };
        },
        action: {
          executor, observeRun: async () => { throw new Error('Unexpected Run'); },
          buildContext: async execution => ({ ...buildWorkflowActionContext(execution),
            runtimeAccountId: 'requester', expectedAccountId: 'requester', sessionAttentionProjectId: 'shop',
            approvalProfileId: profile.id,
            approvalProfile: { profile, resolution: { status: 'available', requestedId: profile.id } } }),
        },
      });
      reads.length = 0;
      const outcome = await coordinator.run({
        runId: `republished-question-${occurrence.occurredAt}`, definition, automationCause,
        inputs: { sourceSessionId: sessionId }, executionTarget: { kind: 'session' },
        authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      });
      results.push({ outcome, classifierTurns,
        statusReads: reads.filter(path => path === `/v2/sessions/${sessionId}`).length,
        turnReads: reads.filter(path => path === `/v1/sessions/${sessionId}/turns`).length });
    }

    if (!recordedKind) {
      expect(results).toMatchObject([
        { outcome: { state: 'skipped', reason: 'no_work' }, classifierTurns: 0, statusReads: 1, turnReads: 0 },
      ]);
      return;
    }
    expect(results).toMatchObject([
      { outcome: { state: 'skipped', reason: 'stale' }, classifierTurns: 0, statusReads: 1, turnReads: 0 },
      { outcome: { state: 'skipped', reason: 'abstain' }, classifierTurns: 1, statusReads: 1, turnReads: 0 },
    ]);

    const readNotice = (requestCreatedAt: number) => executor.execute('session.status.get', {
      sessionId, pendingRequest: { requestId, turnId, requestCreatedAt },
    }, { surface: 'cli' });
    const earlierNotice = await readNotice(100);
    expect(earlierNotice).toMatchObject({ ok: true, result: { pendingRequests: [{ requestId }] } });
    expect(earlierNotice).not.toHaveProperty('result.triggeringPendingRequest');
    expect(await readNotice(200)).toMatchObject({ ok: true, result: {
      triggeringPendingRequest: { requestId, turnId, arguments: questionArguments },
    } });
  });

  it.each(['plain', 'e2ee'] as const)('does not reopen a hostless historical-Turn question after unarchive (%s)', async mode => {
    const selectedCredentials = mode === 'plain' ? credentials : e2eeCredentials;
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), credentials: selectedCredentials,
      accountEncryptionMode: mode,
      ...(mode === 'e2ee' ? { storedContentMode: 'e2ee', encryptionKey: new Uint8Array(32).fill(19),
        encryptionVariant: 'dataKey' } as const : { storedContentMode: 'plain' } as const),
      metadata: { path: '/workspace', host: 'host' }, agentState: { requests: {
        scoped: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, turnId: 'older-turn', createdAt: 100 },
        lasting: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 150 },
      } },
    });
    let archivedAt: number | null = 300;
    const turns = buildSessionTurnsProjectionV1({ sessionId, updatedAt: 300,
      turns: [{ turnId: 'older-turn', status: 'cancelled', startedAt: 1, updatedAt: 300 }] });
    const turnReadIds: string[][] = [];
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/encryption/currentness')) return { status: 200,
        data: createAccountEncryptionCurrentnessFixture(mode === 'plain' ? {} : { mode: 'e2ee',
          recipientEnvelopeReadiness: { status: 'available' },
          contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
            createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
              material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey }).contentPublicKeyFingerprint) }) };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
        id: sessionId, share: null, active: false, archivedAt, encryptionMode: mode, metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
        ...(mode === 'e2ee' ? { dataEncryptionKey } : {}),
        latestTurnId: 'newer-turn', latestTurnStatus: 'completed',
      }) } };
      const turnsUrl = new URL(url);
      if (turnsUrl.pathname === `/v1/sessions/${sessionId}/turns`) {
        turnReadIds.push(turnsUrl.searchParams.getAll('turnIds'));
        return { status: 200, data: turns };
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    expect(await getSessionStatus({ credentials: selectedCredentials, idOrPrefix: sessionId, live: false }))
      .toMatchObject({ ok: true, pendingRequests: [] });
    archivedAt = null;
    expect(await getSessionStatus({ credentials: selectedCredentials, idOrPrefix: sessionId, live: false }))
      .toMatchObject({ ok: true, pendingRequests: [{ requestId: 'lasting', kind: 'user_action' }] });
    expect(turnReadIds).toEqual([['older-turn']]);
  });
});
