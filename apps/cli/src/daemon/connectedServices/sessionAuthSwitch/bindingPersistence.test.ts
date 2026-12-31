import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTeamCredentialBindingMetadataPatchV1Schema } from '@happier-dev/protocol/teams';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { openSessionOwnerMetadataEnvelopeV1, projectSessionOwnerCompatibilityViewV1,
  projectSessionAccessCapabilitiesV1, SessionEffectiveAccessV1Schema, type ConnectedServiceBindingsV2,
  type ConnectedServiceMaterializationIdentityV1, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { reloadConfiguration } from '@/configuration';
import { createCodexForegroundConnectedAccountFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.codexConnectedServices.testkit';
import { admitDaemonConnectedServices, prepareDaemonConnectedServices } from '@/daemon/spawn/prepareDaemonConnectedServices';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { persistSessionConnectedServiceBindings, releaseReplacedSessionUsageLimitWait, repairMissingConnectedServiceMaterializationIdentityForSpawn } from './bindingPersistence';

// HTTP persistence and Account currentness are genuine network boundaries.
const http = vi.hoisted(() => ({ read: vi.fn(), patch: vi.fn(), currentness: vi.fn() }));
vi.mock('@/session/transport/http/sessionsHttp', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(), fetchSessionByIdCompat: http.read, patchSessionMetadataEnvelopeTuple: http.patch,
}));
vi.mock('@/api/client/connectedServiceCredentialApi', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client/connectedServiceCredentialApi')>(), fetchAccountEncryptionCurrentness: http.currentness }));
const serviceId = 'happier.agent.claude/claude-subscription';
const bindings = { v: 2 as const, bindingsByServiceId: { [serviceId]: {
  source: 'connected' as const, selection: 'group' as const, groupId: 'pool', profileId: 'fallback',
} } };
const credentials = { token: 'account-projection-test', encryption: null };
const plainCurrentness = { mode: 'plain', version: 1, signingKeyFingerprint: null,
  contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } };
function fixture(recovery?: Record<string, unknown>, connectedServices: ConnectedServiceBindingsV2 = bindings) {
  const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    metadata: { path: '/repo', host: 'host', connectedServices,
      ...(recovery ? { sessionUsageLimitRecoveryV1: recovery } : {}) }, agentState: null });
  return { id: 'sess_applied_account', encryptionMode: 'plain', metadataLayoutVersion: 1,
    metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, displayProjectionV1: fields.displayProjectionV1,
    metadataVersion: 1, agentState: null, agentStateVersion: 1, dataEncryptionKey: null,
    effectiveAccess: SessionEffectiveAccessV1Schema.parse({ v: 1, level: 'owner', sources: [{ kind: 'owner' }],
      capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) }) };
}
function readPatch(index: number) {
  const request = http.patch.mock.calls[index]?.[0]?.patch;
  const patch = request?.mode === 'owner_team_credential_binding'
    ? SessionTeamCredentialBindingMetadataPatchV1Schema.parse(request)
    : SessionMetadataTuplePatchV1Schema.parse(request);
  if (patch.mode !== 'owner' && patch.mode !== 'owner_team_credential_binding') throw new Error('Expected owner metadata mutation');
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
  it('clears the Team credential slot when restoring a personal account', async () => {
    const initial = fixture();
    http.read.mockResolvedValue(initial);
    const slot = { kind: 'connected_service_purpose' as const, purpose: {
      consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'inference',
    } };
    const previous = [{ v: 1 as const, slot, resourceId: null }];
    await persistSessionConnectedServiceBindings({ token: credentials.token, credentials, sessionId: initial.id,
      normalizedBindings: bindings, teamCredentialBindings: previous });

    expect(SessionTeamCredentialBindingMetadataPatchV1Schema.parse(http.patch.mock.calls[0]?.[0]?.patch)).toMatchObject({
      mode: 'owner_team_credential_binding', teamCredentialBindings: previous,
    });
  });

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
  it('holds a cancelled pool queue until the admitted account replacement settles', async () => {
    const cancelled = { v: 1, status: 'cancelled', resumePromptMode: 'standard', issueFingerprint: 'limited-turn',
      armedAtMs: 1, resetAtMs: 5_000, nextCheckAtMs: null, attemptCount: 0, maxAttempts: 3,
      lastProbeError: 'usage_limit_recovery_cancelled', runtimeAuthRecoveryAttemptId: 'pool-wait',
      selectedAuth: { kind: 'group', serviceId, groupId: 'pool', profileId: 'observed' } };
    const replacement = { v: 2 as const, bindingsByServiceId: { [serviceId]: {
      source: 'connected' as const, selection: 'profile' as const, profileId: 'replacement',
    } } };
    const initial = fixture(cancelled);
    http.read.mockResolvedValue(initial);
    const { endedUsageLimitWait } = await persistSessionConnectedServiceBindings({
      token: credentials.token, credentials, sessionId: initial.id,
      normalizedBindings: replacement, retainReplacedUsageLimitWait: true,
    });
    const first = readPatch(0).patch;
    expect(first.usageLimitWaitV1).toBeUndefined();
    expect(endedUsageLimitWait).toMatchObject(cancelled);
    if (!endedUsageLimitWait) throw new Error('Expected the old account wait to settle with the switch');
    http.read.mockResolvedValue({ ...initial, metadataVersion: 2, metadata: first.sharedMetadata.ciphertext,
      ownerMetadata: first.ownerMetadata, displayProjectionV1: first.displayProjectionV1 });
    await releaseReplacedSessionUsageLimitWait({ credentials, sessionId: initial.id, wait: endedUsageLimitWait });
    expect(readPatch(1).patch.usageLimitWaitV1).toEqual({ status: 'cleared', dueAtMs: null });
  });

  it.each([false, true])('ends the old account wait only on account replacement (with credential slot: %s)', async (withSlot) => {
    const teamCredentialBindings = withSlot ? [{ v: 1 as const, resourceId: null, slot: {
      kind: 'connected_service_purpose' as const,
      purpose: { consumer: { pluginId: 'happier.agent.claude', localId: 'claude' }, purpose: 'inference' },
    } }] : undefined;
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
        sessionId: initial.id, normalizedBindings, teamCredentialBindings, ...(restoredUsageLimitWait ? { restoredUsageLimitWait } : {}) });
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

// Another person's computer can't write the owner record of an encrypted Session, so the folder key it made for the
// account stays there. The Session arrives with its account named, no such key, and no conversation id: it starts from a recap.
describe('a Session that comes to its owner\'s computer from another person\'s', () => {
  it.each(['normal', 'planned'] as const)('opens its named account here and keeps the key after a %s start', async mode => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-moved-session-account-')));
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'CODEX_HOME']);
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | null = null;
    try {
      env.patch({ HAPPIER_HOME_DIR: join(root, 'home'), CODEX_HOME: undefined });
      reloadConfiguration();
      const account = await createCodexForegroundConnectedAccountFixture();
      runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: account.runtimeOptions });
      await account.dependenciesFor(runtime.registry, root);
      const { registry } = runtime;
      const moved = fixture(undefined, account.connectedServices);
      http.read.mockResolvedValue(moved);
      const options = { directory: root, connectedServices: account.connectedServices };
      const repairMissingMaterializationIdentity = vi.fn(
        (repair: Pick<Parameters<typeof repairMissingConnectedServiceMaterializationIdentityForSpawn>[0],
          'sessionId' | 'agentId' | 'connectedServices'>) => repairMissingConnectedServiceMaterializationIdentityForSpawn({
          token: account.credentials.token, credentials: account.credentials, ...repair,
        }),
      );
      const admissionInput = {
        credentials: account.credentials, api: account.api, options, catalogAgentId: 'codex' as const,
        pluginRuntimeRegistry: registry, connectedServiceRefreshCoordinator: null, repairMissingMaterializationIdentity,
      };
      const start = async (
        identity?: ConnectedServiceMaterializationIdentityV1,
        transitionAccountAdmission?: Parameters<typeof prepareDaemonConnectedServices>[0]['transitionAccountAdmission'],
      ) => {
        const prepared = await prepareDaemonConnectedServices({
          ...admissionInput,
          options: { ...options, ...(identity ? { connectedServiceMaterializationIdentityV1: identity } : {}) },
          activeServerDir: join(root, 'server'), connectedServicesMaterializationBaseDir: join(root, 'materials'),
          connectedAccountsOwner: account.owner, activatePurposeBindings: account.owner.activatePurposeBindings,
          accountSettingsSnapshot: null, processEnv: process.env,
          normalizedExistingSessionId: moved.id, requestedSessionId: '', effectiveResume: '',
          transitionAccountAdmission,
        });
        if (!prepared.ok) throw new Error(JSON.stringify(prepared.result));
        await prepared.auth?.materializationPurposeLease?.dispose();
        return prepared;
      };

      const admitBeforeSignal = async () => {
        const input = { ...admissionInput, existingSessionId: moved.id, ownMachine: true };
        const admitted = await admitDaemonConnectedServices(input);
        if (!admitted.ok) throw new Error(JSON.stringify(admitted.result));
        expect(http.patch).not.toHaveBeenCalled();
        if (!admitted.restartAdmission) throw new Error('Expected the named OAuth account to be admitted');
        return admitted.restartAdmission;
      };
      const admitted = mode === 'planned' ? await admitBeforeSignal() : undefined;
      const first = await start(undefined, admitted);
      if (admitted) expect(first.materializationKey).toBe(admitted.materializationId);
      const stored = readPatch(0).metadata;
      expect(stored.connectedServices).toEqual(account.connectedServices);
      expect(first.materializationKey).toBe(stored.connectedServiceMaterializationIdentityV1?.id);
      expect(first.auth?.env.CODEX_HOME).toContain(join('openai-codex', 'work'));

      const next = await start(stored.connectedServiceMaterializationIdentityV1);
      expect(next.auth?.env.CODEX_HOME).toBe(first.auth?.env.CODEX_HOME);
      expect(http.patch).toHaveBeenCalledTimes(1);
      expect(repairMissingMaterializationIdentity).toHaveBeenCalledOnce();
    } finally {
      await runtime?.dispose();
      env.restore();
      reloadConfiguration();
      vi.restoreAllMocks();
      await rm(root, { recursive: true, force: true });
    }
  });
});
