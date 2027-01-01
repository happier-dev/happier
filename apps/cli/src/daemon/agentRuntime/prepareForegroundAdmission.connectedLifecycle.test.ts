import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { describe, expect, it, vi } from 'vitest';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseConnectedAccountRequestAuthCapabilityDocument } from '@happier-dev/agents/request-auth';
import type { AgentConnectedAccountLaunchContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { TrackedSession } from '../types';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createConnectedAccountRequestAuthService } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthService';
import { resolvePurposeTeamCredentialBindingIntentsFromHome } from '@/session/services/spawnConnectedServicesDefaults';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { createExternalConnectedAccountForegroundFixture } from './prepareForegroundAdmission.connectedServices.testkit';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const transcript = vi.hoisted(() => ({ values: new Map<string, string[]>() }));
vi.mock('@/session/transport/rpc/localSessionRpcChannel', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/localSessionRpcChannel')>(),
  // The program that writes a Session's transcript is another process; this one takes every value.
  registerLocalSessionTranscriptSecrets: async ({ sessionId, values }: Readonly<{ sessionId: string; values: readonly string[] }>) => {
    transcript.values.set(sessionId, [...transcript.values.get(sessionId) ?? [], ...values]);
  },
}));

const nativeHomeLaunch: AgentConnectedAccountLaunchContributionV1 = {
  stateSharingDescriptor: {
    providerSupportStatus: 'supported',
    config: { supported: true, modes: ['copied'], entries: [{ path: 'config.toml', mode: 'force_copied' }] },
    state: { supported: true, modes: ['shared', 'isolated'], entries: [{ path: 'projects', mode: 'linked', createIfMissing: 'directory' }], symlinkUnavailableDegradePolicy: 'degrade_to_isolated' },
    authIsolation: { mode: 'materialized_home', secretEntries: ['auth.json'] },
    nativeHome: { environmentKey: 'ACME_NATIVE_HOME', defaultRelativePath: '.acme-native-home' },
  },
};

const claimInput = {
  canonicalSessionId: 'canonical-session-external', httpPort: 40123,
  foregroundSatisfiedProfileSecretRequirementNames: [],
} as const;

describe('foreground Connected Account custody through real authored Agent activation', () => {
  it('resumes a retained qualified Account instead of refusing it or using the current default', async () => {
    const service = { pluginId: 'acme.connected-account', localId: 'credential' } as const;
    const account = createExternalConnectedAccountForegroundFixture({
      service, materializationKinds: ['environment'],
      launch: { environmentUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }] },
      materializeAccount: async ({ account: selected, request }) => {
        if (request.kind !== 'environment') throw new Error('Unexpected Account materialization kind');
        return { kind: 'environment', env: { ACME_TOKEN: selected.accountId } };
      },
    });
    await withRealForegroundAdmissionFixture({ plugins: account.plugins, runtimeOptions: { connectedAccounts: account.owner } }, async fixture => {
      const admitted = await fixture.prepare({
        ...account.requestFor(fixture.runtime.registry), existingSessionId: 'retained-session',
        connectedServices: { v: 2, bindingsByServiceId: {
          'acme.connected-account/credential': { source: 'connected', profileId: 'retained-account' },
        } },
      }, { ...account.dependencies, connectedServicesMaterializationBaseDir: join(fixture.directory, 'materialized') });
      expect(admitted.ok, admitted.ok ? undefined : admitted.error.code).toBe(true);
      if (!admitted.ok) throw new Error(admitted.error.code);
      const claimed = await admitted.prepared.claim({ ...claimInput, canonicalSessionId: 'retained-session' });
      expect(claimed.ok, claimed.ok ? undefined : claimed.error.code).toBe(true);
      if (!claimed.ok) throw new Error(claimed.error.code);
      expect(claimed.environment.ACME_TOKEN).toBe('retained-account');
      expect((await account.store.read()).bindings[0]?.target).toEqual(account.binding.target);
      await admitted.prepared.cleanup();
    });
  });

  it.each(['files', 'environment'] as const)('applies only the selected Account mode leaves through foreground claim (%s)', async mode => {
    const selectedAuth = new Uint8Array([0, 255, 17, 99]);
    const account = createExternalConnectedAccountForegroundFixture({
      service: { pluginId: 'acme.connected-account', localId: 'credential' },
      materializationKinds: ['files', 'environment'],
      launch: {
        ...nativeHomeLaunch,
        environmentUses: [{ purpose: 'primary', environmentKey: 'ACME_TOKEN' }],
        environmentUnsetUses: [
          { purpose: 'primary', environmentKey: 'ACME_NATIVE_TOKEN' },
          { purpose: 'primary', environmentKey: 'ACME_TOKEN' },
        ],
      },
      materializeAccount: async ({ request }) => {
        if (request.kind === 'environment') return { kind: 'environment', env: { ...(mode === 'environment' ? { ACME_TOKEN: 'selected-account-key' } : {}) } };
        if (request.kind === 'files') return { kind: 'files', files: { ...(mode === 'files' ? { 'auth.json': selectedAuth } : {}) } };
        throw new Error('Unexpected Account materialization kind');
      },
    });
    const environment = createEnvKeyScope(['ACME_TOKEN']);
    environment.patch({ ACME_TOKEN: 'ambient-account-key' });
    try {
      await withRealForegroundAdmissionFixture({ plugins: account.plugins, runtimeOptions: { connectedAccounts: account.owner } }, async fixture => {
        const admitted = await fixture.prepare(account.requestFor(fixture.runtime.registry), {
          ...account.dependencies, connectedServicesMaterializationBaseDir: join(fixture.directory, 'materialized'),
        });
        expect(admitted.ok).toBe(true);
        if (!admitted.ok) throw new Error(admitted.error.code);
        const claimed = await admitted.prepared.claim(claimInput);
        expect(claimed.ok, claimed.ok ? undefined : claimed.error.code).toBe(true);
        if (!claimed.ok) throw new Error(claimed.error.code);
        expect(claimed.unsetEnvironmentVariableNames).toContain('ACME_NATIVE_TOKEN');
        if (mode === 'files') {
          expect(claimed.environment.ACME_TOKEN).toBeUndefined();
          expect(claimed.unsetEnvironmentVariableNames).toContain('ACME_TOKEN');
          await expect(readFile(join(claimed.environment.ACME_NATIVE_HOME!, 'auth.json'))).resolves.toEqual(Buffer.from(selectedAuth));
        } else {
          expect(claimed.environment.ACME_TOKEN).toBe('selected-account-key');
          expect(claimed.unsetEnvironmentVariableNames).not.toContain('ACME_TOKEN');
          expect(claimed.environment.ACME_NATIVE_HOME).toBeUndefined();
        }
        await admitted.prepared.cleanup();
      });
    } finally {
      environment.restore();
    }
  });

  it.each([
    { label: 'a novel service', service: { pluginId: 'acme.connected-account', localId: 'credential' }, retainedAccount: false, changeAccount: false },
    { label: 'a legacy-mapped service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, retainedAccount: false, changeAccount: false },
    { label: 'an explicit qualified Account on a legacy-mapped service', service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, retainedAccount: true, changeAccount: false },
    { label: 'a changed sign-in during listener startup', service: { pluginId: 'acme.connected-account', localId: 'credential' }, retainedAccount: false, changeAccount: true },
  ] as const)('checks external Agent request-auth custody for $label without host-issued compatibility provenance', async ({ service, retainedAccount, changeAccount }) => {
    let revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    let displayName = 'Selected Account';
    const account = createExternalConnectedAccountForegroundFixture({
      service, materializationKinds: ['httpHeaders'],
      resolveTarget: async target => target.kind === 'account'
        ? { displayName, account: target.account }
        : null,
      launch: { requestAuthUses: [{ purpose: 'primary', materialization: { kind: 'httpHeaders', origin: 'https://api.example.test', headerNames: ['authorization'] } }] },
      resolveCredentialRevision: async () => revision,
      // The opaque Account materializer is a system boundary. Real purpose
      // currentness and the request-auth broker fence this returned material.
      materializeAccount: async ({ account, request, credentialRevisionBasis }) => {
        if (request.kind !== 'httpHeaders') throw new Error('Unexpected Account materialization kind');
        credentialRevisionBasis?.captureCredentialRevision(revision);
        return { kind: 'httpHeaders', headers: { authorization: `Bearer ${account.accountId}-${revision}` } };
      },
    });
    await withRealForegroundAdmissionFixture({ plugins: account.plugins, runtimeOptions: { connectedAccounts: account.owner } }, async (fixture) => {
      const registry = createConnectedAccountRequestAuthSubjectRegistry();
      let accountCurrent = true;
      const admitted = await fixture.prepare({
        ...account.requestFor(fixture.runtime.registry),
        ...(retainedAccount ? { connectedServices: { v: 2 as const, bindingsByServiceId: {
          [service.pluginId + '/' + service.localId]: { source: 'connected' as const, profileId: 'selected-account' },
        } } } : {}),
      }, {
        ...account.dependencies, connectedServicesMaterializationBaseDir: join(fixture.directory, 'materialized'),
        connectedAccountRequestAuthRegistry: registry,
        isSessionAccountCurrent: async () => accountCurrent,
        resolveConnectedAccountRequestAuthHttpPort: async () => {
          if (changeAccount) accountCurrent = false;
          return 43123;
        },
      });
      expect(admitted.ok, admitted.ok ? undefined : `request-auth admission: ${admitted.error.code}`).toBe(true);
      if (!admitted.ok) throw new Error(admitted.error.code);
      const claimed = await admitted.prepared.claim({ ...claimInput, httpPort: retainedAccount ? claimInput.httpPort : null });
      if (changeAccount) {
        expect(claimed.ok ? 'admitted' : claimed.error.code).toBe('provider_authorization_changed');
        return;
      }
      expect(claimed.ok, claimed.ok ? undefined : `request-auth claim: ${claimed.error.code}`).toBe(true);
      if (!claimed.ok) throw new Error(claimed.error.code);
      const capabilityPath = claimed.environment.HAPPIER_CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH;
      expect(capabilityPath).toContain('qualified-request-auth');
      const capability = parseConnectedAccountRequestAuthCapabilityDocument(JSON.parse(await readFile(capabilityPath!, 'utf8')));
      if (!capability) throw new Error('Canonical request-auth capability was not published');
      expect(capability.httpPort).toBe(43123);
      expect(capability.materializationId).toBe('session-1');
      const subject = registry.authenticate(capability.capability);
      if (!subject) throw new Error('Published capability has no active subject');
      expect(subject.legacyServiceKeyedCompatibility).toBeUndefined();
      expect(subject.subjectId).toBe('agent-session:canonical-session-external');
      // A refused request finds its Session by this name, as for a Session the daemon started.
      expect(subject.modelSourceSessionId).toBe('canonical-session-external');
      const broker = createConnectedAccountRequestAuthService({
        resolveCurrentBinding: async ({ subject, binding }) => await account.owner.resolveCurrentRequestAuthBinding({
          subjectId: subject.subjectId, binding, signal: new AbortController().signal,
        }),
        materializeHeaders: async ({ subject, binding, resolved, materialization }) => await account.owner.materializeRequestAuthBearer({
          subjectId: subject.subjectId, binding, resolved, materialization, signal: new AbortController().signal,
        }),
        refreshAfterAuthFailure: async () => { throw new Error('No external auth failure occurred'); },
        reportQuotaFailure: async () => { throw new Error('No external quota failure occurred'); },
      });
      expect(JSON.stringify(claimed)).not.toContain(revision);
      await expect(broker.lookupRequestAuth({ subject, purpose: account.purpose })).resolves.toMatchObject({ headers: { authorization: 'Bearer ' + (`selected-account-${revision}`) }, facts: {}, credentialContext: { account: { service, accountId: 'selected-account' }, credentialRevision: revision } });
      expect(transcript.values.get(claimInput.canonicalSessionId)).toContain(`Bearer selected-account-${revision}`);
      displayName = 'Renamed Account';
      await account.store.update(value => value);
      await new Promise<void>(resolve => setImmediate(resolve));
      await expect(stat(capabilityPath!)).resolves.toBeDefined();
      expect(registry.authenticate(capability.capability)).toMatchObject({ subjectId: subject.subjectId });
      await expect(broker.lookupRequestAuth({ subject, purpose: account.purpose })).resolves.toMatchObject({
        headers: { authorization: `Bearer selected-account-${revision}` },
      });

      revision = 'csr_1123456789ABCDEFGHJKMNPQRS';
      await account.store.update(value => value);
      await expect(broker.lookupRequestAuth({ subject, purpose: account.purpose })).resolves.toMatchObject({
        headers: { authorization: `Bearer selected-account-${revision}` },
        credentialContext: { account: { service, accountId: 'selected-account' }, credentialRevision: revision },
      });
      expect(registry.authenticate(capability.capability)).toMatchObject({ subjectId: subject.subjectId });
      await expect(stat(capabilityPath!)).resolves.toBeDefined();
      await admitted.prepared.cleanup();
      expect(registry.authenticate(capability.capability)).toBeNull();
      await expect(stat(capabilityPath!)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(broker.lookupRequestAuth({ subject, purpose: account.purpose })).rejects.toMatchObject({ code: 'request_auth_not_active' });
    });
  });

  it.each([true, false])('projects qualified credential environment values and unsets through foreground claim (materialize=%s)', async materialize => {
    const account = createExternalConnectedAccountForegroundFixture({
      service: { pluginId: 'acme.connected-account', localId: 'credential' },
      materializationKinds: ['environment'],
      launch: {
        ...(materialize ? { environmentUses: [
          { purpose: 'primary', environmentKey: 'ACME_TOKEN' },
          { purpose: 'primary', environmentKey: 'ACME_PUBLIC_SWITCH' },
        ] } : {}),
        environmentUnsetUses: [{ purpose: 'primary', environmentKey: 'ACME_NATIVE_TOKEN' }],
      },
      materializeAccount: async ({ request, observeMaterializationSecretValues }) => {
        if (request.kind !== 'environment') throw new Error('Unexpected Account materialization kind');
        if (request.keys.includes('ACME_TOKEN')) {
          observeMaterializationSecretValues?.(['selected-account-credential']);
          const selected: Readonly<Record<string, string>> = { ACME_TOKEN: 'selected-account-credential' };
          return { kind: 'environment', env: selected };
        }
        const unselected: Readonly<Record<string, string>> = { ACME_PUBLIC_SWITCH: '1' };
        return { kind: 'environment', env: unselected };
      },
    });
    await withRealForegroundAdmissionFixture({ plugins: account.plugins, runtimeOptions: { connectedAccounts: account.owner } }, async (fixture) => {
      const admitted = await fixture.prepare(account.requestFor(fixture.runtime.registry), account.dependencies);
      expect(admitted.ok).toBe(true);
      if (!admitted.ok) throw new Error(admitted.error.code);
      const claimed = await admitted.prepared.claim(claimInput);
      expect(claimed.ok).toBe(true);
      if (!claimed.ok) throw new Error(claimed.error.code);
      expect(claimed.environment.ACME_TOKEN).toBe(materialize ? 'selected-account-credential' : undefined);
      expect(claimed.environment.ACME_PUBLIC_SWITCH).toBe(materialize ? '1' : undefined);
      expect(claimed.transcriptSecretValues).toEqual(materialize ? ['selected-account-credential'] : undefined);
      expect(claimed.sensitiveEnvironmentVariableNames).not.toContain('ACME_PUBLIC_SWITCH');
      expect(claimed.unsetEnvironmentVariableNames).toContain('ACME_NATIVE_TOKEN');
      expect(claimed.environment).not.toHaveProperty('env');
      expect(claimed.environment).not.toHaveProperty('unsetEnvKeys');
      await admitted.prepared.cleanup();
    });
  });

  it('admits a durable Team default and hands its exact Home slot binding to Session creation', async () => {
    const service = { pluginId: 'acme.connected-account', localId: 'credential' } as const;
    const account = createExternalConnectedAccountForegroundFixture({
      service, materializationKinds: ['files'],
      materializeAccount: async () => { throw new Error('Admission does not open Team material'); },
    });
    const selection = {
      source: 'team_resource', resourceId: 'resource-acme', deliveryMode: 'direct',
      disclosedMember: { service, accountId: 'source-member' },
    } as const;
    await account.store.update(() => ({ v: 1, bindings: [], teamResourceSelections: [{ purpose: account.purpose, teamId: 'team-acme', selection }] }));
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
      id: 'resource-acme', teamId: 'team-acme', sourceOwnerDisplayName: null,
      displayName: { content: { t: 'plain', v: 'Acme credential' }, recipientEnvelope: null },
      resourceRevision: 4, readiness: { kind: 'available' as const }, recoveryAction: null,
      mayBroker: false, mayReceiveDirect: true, directMaterialState: 'current' as const,
      sessionUsePolicy: 'personal_allowed' as const, providerModels: [],
      connectedServiceSelections: [selection], sourcePresentation: { kind: 'connected_service' as const, service },
    });
    await withRealForegroundAdmissionFixture({ plugins: account.plugins, runtimeOptions: { connectedAccounts: account.owner } }, async (fixture) => {
      const admit = async (attemptId: string, resources: readonly (typeof resource)[], withHome = true) => await fixture.prepare({
        ...account.requestFor(fixture.runtime.registry), attemptId,
      }, {
        ...account.dependencies,
        ...(withHome ? {
          resolveSessionTeamCredentialBindingIntents: async ({ teamResourceSelections }) => await resolvePurposeTeamCredentialBindingIntentsFromHome({
            teamResourceSelections,
            // The Home catalog is the network projection boundary; its
            // canonical defaults owner resolves these values into slot intent.
            resolveTeamCredentialResourceCatalog: async () => ({ serverId: 'home-a', accountId: 'recipient', resources: [...resources] }),
          }),
        } : {}),
      });
      const admitted = await admit('attempt-team-slot', [resource]);
      expect(admitted.ok, admitted.ok ? undefined : `Team admission: ${admitted.error.code}`).toBe(true);
      if (!admitted.ok) throw new Error(admitted.error.code);
      expect(admitted.prepared.teamCredentialBindings).toEqual([{
        v: 1, slot: { kind: 'connected_service_purpose', purpose: account.purpose },
        resourceId: 'resource-acme', expectedResourceRevision: 4, deliveryMode: 'direct', teamId: 'team-acme',
      }]);
      await admitted.prepared.cleanup();
      await expect(admit('attempt-team-withdrawn', [])).resolves.toMatchObject({ ok: false, error: { code: 'provider_binding_changed' } });
      await expect(admit('attempt-team-no-home', [resource], false)).resolves.toMatchObject({ ok: false, error: { code: 'provider_agent_runtime_unsupported' } });
    });
  });

  it('materializes exact-account opaque credentials into an isolated native home without changing the persistent home', async () => {
    const service = { pluginId: 'acme.connected-account', localId: 'credential' } as const;
    const persistentAuth = new Uint8Array([11, 22, 33, 44]);
    const selectedAuth = new Uint8Array([0, 255, 17, 99]);
    let replaceDuringMaterialization = false;
    const account = createExternalConnectedAccountForegroundFixture({
      service, materializationKinds: ['files'], launch: nativeHomeLaunch,
      materializeAccount: async ({ account: selected, request }) => {
        expect(selected.accountId).toBe('selected-account');
        expect(request).toEqual({ kind: 'files', fileIds: ['auth.json'] });
        if (replaceDuringMaterialization) await account.store.update(current => ({
          ...current, bindings: [{ purpose: account.purpose, target: { kind: 'account', account: { service, accountId: 'replacement-account' } } }],
        }));
        return { kind: 'files', files: { 'auth.json': selectedAuth } };
      },
    });
    await withRealForegroundAdmissionFixture({ plugins: account.plugins, runtimeOptions: { connectedAccounts: account.owner } }, async (fixture) => {
      const sourceRoot = join(fixture.directory, 'persistent-home');
      await mkdir(sourceRoot, { recursive: true });
      await writeFile(join(sourceRoot, 'auth.json'), persistentAuth);
      await writeFile(join(sourceRoot, 'config.toml'), 'profile-source\n');
      const baseDir = join(fixture.directory, 'materialized');
      const admit = async (attemptId: string) => await fixture.prepare({ ...account.requestFor(fixture.runtime.registry), attemptId }, {
        ...account.dependencies, connectedServicesMaterializationBaseDir: baseDir,
      });
      const admitted = await admit('attempt-native-home');
      expect(admitted.ok, admitted.ok ? undefined : `native-home admission: ${admitted.error.code}`).toBe(true);
      if (!admitted.ok) throw new Error(admitted.error.code);
      const claimed = await admitted.prepared.claim({ ...claimInput, nativeHomeSourceEnvironmentValue: sourceRoot });
      expect(claimed.ok, claimed.ok ? undefined : `native-home claim: ${claimed.error.code}`).toBe(true);
      if (!claimed.ok) throw new Error(claimed.error.code);
      const targetRoot = claimed.environment.ACME_NATIVE_HOME;
      expect(targetRoot).toBeTruthy();
      expect(claimed.materializedStateObservationBinding).toEqual({
        agentId: account.requestFor(fixture.runtime.registry).agentId,
        pluginId: admitted.prepared.authorization.descriptor.pluginId,
        sourceCustody: admitted.prepared.authorization.descriptor.sourceCustody,
        nativeHomeRoot: await realpath(targetRoot!),
        entries: [{ entryPath: 'projects', sourceEntryRoot: await realpath(join(sourceRoot, 'projects')), materializedEntryPath: join(await realpath(targetRoot!), 'projects') }],
      });
      const { writeSessionMarker, readSessionMarker, clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned } = await import('../sessionRegistry');
      const { configuration } = await import('@/configuration');
      const { promoteForegroundDaemonServiceAuthority } = await import('./promoteForegroundDaemonServiceAuthority');
      const { buildTrackedSessionFromMarker } = await import('../sessions/trackedSessionFromMarker');
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(fixture.foregroundPid), startedBy: 'terminal', pid: fixture.foregroundPid,
        happySessionId: claimInput.canonicalSessionId,
        processStartTimeMs: claimed.authority.runner.processStartTimeMs,
        processCommandHash: claimed.authority.runner.processCommandHash };
      await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: claimInput.canonicalSessionId, startedBy: 'terminal',
        processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash });
      expect(await promoteForegroundDaemonServiceAuthority({
        happyHomeDir: fixture.home, publicReleaseRing: configuration.publicReleaseRing,
        trackedSessions: new Map([[tracked.trackingKey, tracked]]), canonicalSessionId: claimInput.canonicalSessionId,
        foregroundPid: tracked.pid, authorityFilePath: admitted.prepared.authorization.authorityFilePath,
        retainedAgent: claimed.authority.retainedAgent, runner: claimed.authority.runner,
        runnerManagedDependencyRetentionV1: claimed.authority.runnerManagedDependencyRetentionV1,
        capabilityDigest: claimed.authority.capabilityDigest, invocationContext: claimed.invocationContext,
        materializedStateObservationBinding: claimed.materializedStateObservationBinding,
      })).toBe(true);
      expect(tracked.materializedStateObservationBinding).toBe(claimed.materializedStateObservationBinding);
      const promotedMarker = await readSessionMarker(tracked.trackingKey);
      expect(promotedMarker?.materializedStateObservationBinding).toEqual(claimed.materializedStateObservationBinding);
      expect(buildTrackedSessionFromMarker({ marker: promotedMarker!, startedByFallback: 'reattached' }).materializedStateObservationBinding)
        .toEqual(claimed.materializedStateObservationBinding);
      // The existing partial-promotion retirement path can omit source custody
      // when retained-dependency publication did not finish.
      expect(await clearSessionMarkerAgentRuntimeDaemonServicePromotionIfOwned({
        trackingKey: tracked.trackingKey, pid: tracked.pid, sessionId: claimInput.canonicalSessionId,
        processStartTimeMs: claimed.authority.runner.processStartTimeMs,
        processCommandHash: claimed.authority.runner.processCommandHash,
        authorityFilePath: admitted.prepared.authorization.authorityFilePath,
      })).toBe(true);
      expect(await readSessionMarker(tracked.trackingKey)).not.toHaveProperty('materializedStateObservationBinding');
      await expect(readFile(join(targetRoot!, 'auth.json'))).resolves.toEqual(Buffer.from(selectedAuth));
      await expect(readFile(join(targetRoot!, 'config.toml'), 'utf8')).resolves.toBe('profile-source\n');
      await expect(readFile(join(sourceRoot, 'auth.json'))).resolves.toEqual(Buffer.from(persistentAuth));
      await admitted.prepared.cleanup();
      await expect(stat(targetRoot!)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(join(sourceRoot, 'auth.json'))).resolves.toEqual(Buffer.from(persistentAuth));

      replaceDuringMaterialization = true;
      const invalidated = await admit('attempt-native-home-invalidated');
      expect(invalidated.ok, invalidated.ok ? undefined : `invalidated native-home admission: ${invalidated.error.code}`).toBe(true);
      if (!invalidated.ok) throw new Error(invalidated.error.code);
      await expect(invalidated.prepared.claim({ ...claimInput, nativeHomeSourceEnvironmentValue: sourceRoot })).resolves.toMatchObject({
        ok: false, error: { code: 'provider_agent_runtime_unsupported' },
      });
      await invalidated.prepared.cleanup();
      await expect(readFile(join(sourceRoot, 'auth.json'))).resolves.toEqual(Buffer.from(persistentAuth));

      replaceDuringMaterialization = false;
      await account.store.update(() => ({ v: 1, bindings: [] }));
      const unbound = await admit('attempt-native-unbound');
      expect(unbound.ok, unbound.ok ? undefined : `unbound native-home admission: ${unbound.error.code}`).toBe(true);
      if (!unbound.ok) throw new Error(unbound.error.code);
      const unboundClaim = await unbound.prepared.claim(claimInput);
      expect(unboundClaim.ok, unboundClaim.ok ? undefined : `unbound native-home claim: ${unboundClaim.error.code}`).toBe(true);
      if (!unboundClaim.ok) throw new Error(unboundClaim.error.code);
      expect(unboundClaim.environment).not.toHaveProperty('ACME_NATIVE_HOME');
      await unbound.prepared.cleanup();
    });
  });

  it('refuses an explicit Account outside an external Agent declared services', async () => {
    const account = createExternalConnectedAccountForegroundFixture({
      service: { pluginId: 'acme.connected-account', localId: 'credential' }, materializationKinds: ['files'],
      materializeAccount: async () => { throw new Error('Undeclared service must not open Account material'); },
    });
    await withRealForegroundAdmissionFixture({ plugins: account.plugins, runtimeOptions: { connectedAccounts: account.owner } }, async (fixture) => {
      await expect(fixture.prepare({ ...account.requestFor(fixture.runtime.registry), connectedServices: {
        v: 1, bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'selected-account' } },
      } }, account.dependencies)).resolves.toMatchObject({ ok: false, error: { code: 'provider_agent_runtime_unsupported' } });
    });
  });

  it('refuses a selected service absent from the real leased Codex manifest projection', async () => {
    await withRealForegroundAdmissionFixture({}, async (fixture) => {
      const admission = await fixture.prepare({ connectedServices: {
        v: 1, bindingsByServiceId: { 'anthropic': { source: 'connected', profileId: 'must-not-materialize' } },
      } });
      expect(admission).toMatchObject({ ok: false, error: { code: 'provider_agent_runtime_unsupported' } });
    });
  });
});
