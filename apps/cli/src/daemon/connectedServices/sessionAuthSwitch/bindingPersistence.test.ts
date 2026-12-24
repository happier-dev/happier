import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { openSessionOwnerMetadataEnvelopeV1, projectSessionOwnerCompatibilityViewV1,
  projectSessionAccessCapabilitiesV1, SessionEffectiveAccessV1Schema, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { persistSessionConnectedServiceBindings } from './bindingPersistence';

// HTTP persistence and Account currentness are genuine network boundaries.
const http = vi.hoisted(() => ({ read: vi.fn(), patch: vi.fn(), currentness: vi.fn() }));
vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionByIdCompat: http.read, patchSessionMetadataEnvelopeTuple: http.patch,
}));
vi.mock('@/api/client/connectedServiceCredentialApi', () => ({ fetchAccountEncryptionCurrentness: http.currentness }));
const serviceId = 'happier.agent.claude/claude-subscription';
const bindings = { v: 2 as const, bindingsByServiceId: { [serviceId]: {
  source: 'connected' as const, selection: 'group' as const, groupId: 'pool', profileId: 'fallback',
} } };
const credentials = { token: 'account-projection-test', encryption: null };
const plainCurrentness = { mode: 'plain', version: 1, signingKeyFingerprint: null,
  contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } };
function fixture(recovery?: Record<string, unknown>) {
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    metadata: { path: '/repo', host: 'host', connectedServices: bindings,
      ...(recovery ? { sessionUsageLimitRecoveryV1: recovery } : {}) }, agentState: null });
  return { id: 'sess_applied_account', encryptionMode: 'plain', metadataLayoutVersion: 1,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, displayProjectionV1: fields.displayProjectionV1,
    metadataVersion: 1, agentState: null, agentStateVersion: 1, dataEncryptionKey: null,
    effectiveAccess: SessionEffectiveAccessV1Schema.parse({ v: 1, level: 'owner', sources: [{ kind: 'owner' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) }) };
}
function readPatch(index: number) {
  const patch = SessionMetadataTuplePatchV1Schema.parse(http.patch.mock.calls[index]?.[0]?.patch);
  if (patch.mode !== 'owner') throw new Error('Expected owner metadata mutation');
  const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'plain', envelope: patch.ownerMetadata });
  if (!opened.ok) throw new Error('Expected plain Account owner metadata');
  return { patch, metadata: projectSessionOwnerCompatibilityViewV1({
    sharedMetadata: JSON.parse(patch.sharedMetadata.ciphertext), ownerMetadata: opened.ownerMetadata,
  }) };
}
beforeEach(() => {
  vi.clearAllMocks();
  http.currentness.mockResolvedValue(plainCurrentness);
  http.patch.mockResolvedValue({ success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 1 } });
});
describe('applied account metadata persistence', () => {
  it('publishes actual identity through the owner tuple once and clears it on an explicit selection write', async () => {
    const initial = fixture();
    http.read.mockResolvedValue(initial);
    const input = { token: credentials.token, credentials, sessionId: initial.id,
      providerObservedAccount: { serviceId, groupId: 'pool', profileId: 'observed' }, isCurrent: async () => true };
    await persistSessionConnectedServiceBindings(input);
    const first = readPatch(0);
    expect(first.metadata.connectedServices).toEqual({ ...bindings, bindingsByServiceId: { [serviceId]: {
      ...bindings.bindingsByServiceId[serviceId], appliedProfileId: 'observed',
    } } });
    http.read.mockResolvedValue({ ...initial, metadataVersion: 2, metadata: first.patch.sharedMetadata.ciphertext,
      ownerMetadata: first.patch.ownerMetadata, displayProjectionV1: first.patch.displayProjectionV1 });
    await persistSessionConnectedServiceBindings(input);
    expect(http.patch).toHaveBeenCalledTimes(1);
    await persistSessionConnectedServiceBindings({ token: credentials.token, credentials, sessionId: initial.id, normalizedBindings: bindings });
    expect(readPatch(1).metadata.connectedServices).toEqual(bindings);
  });
  it('refuses an observation retired during Account currentness lookup before committing any owner tuple', async () => {
    const initial = fixture();
    http.read.mockResolvedValue(initial);
    let current = true;
    http.currentness.mockImplementation(async () => { current = false; return plainCurrentness; });
    await expect(persistSessionConnectedServiceBindings({ token: credentials.token, credentials, sessionId: initial.id,
      providerObservedAccount: { serviceId, groupId: 'pool', profileId: 'observed' }, isCurrent: async () => current,
    })).resolves.toEqual({ endedUsageLimitWait: null });
    expect(http.patch).not.toHaveBeenCalled();
  });
  it('ends the wait for the old account when the Session moves to another one, and only then', async () => {
    const waiting = { v: 1, status: 'waiting', resumePromptMode: 'standard', issueFingerprint: 'usage-limit:claude:turn:1:5000',
      armedAtMs: 1, resetAtMs: 5_000, nextCheckAtMs: 5_000, attemptCount: 0, maxAttempts: 3, lastProbeError: null,
      selectedAuth: { kind: 'group', serviceId, groupId: 'pool', profileId: 'fallback' } };
    const other = { v: 2 as const, bindingsByServiceId: { [serviceId]: {
      source: 'connected' as const, selection: 'profile' as const, profileId: 'other' } } };
    const persist = async (recovery: Record<string, unknown>, normalizedBindings: typeof bindings | typeof other,
      restoredUsageLimitWait?: SessionUsageLimitRecoveryV1) => {
      http.patch.mockClear();
      const initial = fixture(recovery);
      http.read.mockResolvedValue(initial);
      const { endedUsageLimitWait: ended } = await persistSessionConnectedServiceBindings({ token: credentials.token, credentials,
        sessionId: initial.id, normalizedBindings, ...(restoredUsageLimitWait ? { restoredUsageLimitWait } : {}) });
      const { patch, metadata } = readPatch(0);
      return { recovery: metadata.sessionUsageLimitRecoveryV1, wait: patch.usageLimitWaitV1, ended };
    };
    expect(await persist(waiting, bindings)).toMatchObject({ recovery: { status: 'waiting', nextCheckAtMs: 5_000 }, wait: undefined, ended: null });
    expect(await persist(waiting, other)).toMatchObject({ recovery: { status: 'cancelled', nextCheckAtMs: null },
      wait: { status: 'cleared', dueAtMs: null }, ended: { issueFingerprint: waiting.issueFingerprint, resumePromptMode: 'standard' } });
    // A failed switch puts the old account back, and with it the wait it had ended; never over a newer one.
    const restored = { ...waiting, status: 'waiting' as const, resumePromptMode: 'standard' as const,
      selectedAuth: { ...waiting.selectedAuth, kind: 'group' as const } } as never;
    expect(await persist({ ...waiting, status: 'cancelled', nextCheckAtMs: null }, bindings, restored)).toMatchObject({
      recovery: waiting, wait: { status: 'armed', dueAtMs: 5_000 }, ended: null });
    expect(await persist({ ...waiting, issueFingerprint: 'newer', armedAtMs: 2 }, bindings, restored)).toMatchObject({
      recovery: { issueFingerprint: 'newer', status: 'waiting' }, wait: undefined });
    // A pool's own recovery moves to another member by itself; only leaving the pool ends its wait.
    const linked = { ...waiting, runtimeAuthRecoveryAttemptId: 'attempt' };
    const otherMember = { v: 2 as const, bindingsByServiceId: { [serviceId]: { ...bindings.bindingsByServiceId[serviceId], profileId: 'second' } } };
    expect(await persist(linked, otherMember)).toMatchObject({ recovery: { status: 'waiting' }, wait: undefined });
    expect(await persist(linked, other)).toMatchObject({ recovery: { status: 'cancelled' }, wait: { status: 'cleared' } });
  });
});
