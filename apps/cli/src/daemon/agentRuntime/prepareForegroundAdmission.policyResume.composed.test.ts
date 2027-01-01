import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { describe, expect, it, vi } from 'vitest';
import fastify from 'fastify';
import { join } from 'node:path';

import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import * as organizationPolicyContract from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';

import { configuration } from '@/configuration';
import { DAEMON_CONTROL_TOKEN_HEADER } from '@/daemon/controlHttp';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { tryReadSessionMetadataRecord } from '@/daemon/connectedServices/sessionAuthSwitch/persistedState';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { createRequesterSessionCredentialCustody, createRequesterSessionRuntimeContextResolver,
  releaseUnretainedRequesterSessionRuntimeContext, resolveRequesterSessionBootstrapFromCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { mintSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import type { TrackedSession } from '@/daemon/types';
import { bindRawSpawnStartCorrespondence } from '@/session/shared/sessionCreationCorrespondence';
import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';
import { ProfileRecordV1Schema, ProfileRowsListResponseV1Schema, PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { refreshActiveProfileCatalog } from '@/settings/profiles/hydrateProfileCatalog';
import { readStoredCredentials } from '@/persistence';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

import { FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, FOREGROUND_AGENT_RUNTIME_RELEASE_PATH,
  ForegroundAgentRuntimeAdmissionResponseV1Schema } from './foregroundAdmissionContract';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { withForegroundProviderFixture } from './prepareForegroundAdmission.providers.testkit';

const policy: OrganizationPolicyLoadResult = {
  status: 'loaded',
  policy: { schemaVersion: 3, organization: 'Restricted Machine', limits: { permissionCeiling: 'read-only' } },
};

function accountToken(accountId: string): string {
  const claims = { sub: accountId, tokenEpoch: 0, provenance: { v: 1, kind: 'account', authority: 'present_user' } };
  return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
}

describe('foreground resume under organization policy', () => {
  it('refuses cold resume when the persisted permission wins over the requested permission', async () => {
    await withForegroundProviderFixture({}, async fixture => {
      const credentials = await readStoredCredentials();
      if (credentials?.encryption?.type !== 'legacy') throw new Error('Expected the encrypted foreground Account fixture');
      const session = buildSessionMetadataEnvelopeFields({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        credentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee',
        encryptionKey: credentials.encryption.secret, encryptionVariant: 'legacy', agentState: null,
        metadata: { path: fixture.directory, flavor: 'codex', machineId: 'machine-1',
          permissionMode: 'yolo', permissionModeUpdatedAt: 100 },
      });
      const request = {
        profileId: undefined, selection: undefined,
        existingSessionId: 'foreground-resume', permissionMode: 'read-only' as const, permissionModeUpdatedAt: 1,
      };
      const ownerSession = {
        share: null,
        encryptionMode: 'e2ee',
        metadataLayoutVersion: session.metadataLayoutVersion,
        metadata: session.sharedMetadata.ciphertext,
        ownerMetadata: session.ownerMetadata,
      };
      const dependencies = {
        organizationPolicy: policy,
        readExistingSessionMetadata: () => tryReadSessionMetadataRecord({
          credentials, accountEncryptionMode: 'e2ee', rawSession: ownerSession,
        }),
      };
      const blocked = await fixture.prepare(request, dependencies);
      if (blocked.ok) await blocked.prepared.cleanup();
      expect(blocked).toMatchObject({ ok: false });
      expect(ForegroundAgentRuntimeAdmissionResponseV1Schema.parse(blocked)).toMatchObject({
        ok: false, error: { code: 'permission_exceeds_ceiling', policyPath: 'limits.permissionCeiling' },
      });
      expect(await fixture.bootstrapFiles()).toEqual([]);
      const tied = await fixture.prepare({ ...request, permissionModeUpdatedAt: 100 }, dependencies);
      if (tied.ok) await tied.prepared.cleanup();
      expect(tied).toMatchObject({ ok: false, error: { code: 'permission_exceeds_ceiling' } });

      const allowed = await fixture.prepare({ ...request, permissionModeUpdatedAt: 101 }, dependencies);
      expect(allowed).toMatchObject({ ok: true, prepared: { permissionMode: 'read-only', permissionModeUpdatedAt: 101 } });
      if (allowed.ok) await allowed.prepared.cleanup();
    });
  });

  it.each([
    { saved: 'read-only', expected: { ok: true, prepared: { permissionMode: 'read-only', permissionModeUpdatedAt: 100 } } },
    { saved: 'yolo', expected: { ok: false, error: { code: 'permission_exceeds_ceiling', policyPath: 'limits.permissionCeiling' } } },
  ])('checks the saved $saved permission on a cold resume that names none', async ({ saved, expected }) => {
    await withForegroundProviderFixture({}, async fixture => {
      const admission = await fixture.prepare({ profileId: undefined, selection: undefined,
        existingSessionId: 'foreground-resume', permissionMode: undefined, permissionModeUpdatedAt: undefined }, {
        organizationPolicy: { status: 'loaded',
          policy: { schemaVersion: 3, organization: 'Managed Machine', limits: { permissionCeiling: 'default' } } },
        readExistingSessionMetadata: () => ({ path: fixture.directory, flavor: 'codex', machineId: 'machine-1',
          permissionMode: saved, permissionModeUpdatedAt: 100 }),
      });
      if (admission.ok) await admission.prepared.cleanup();
      expect(admission).toMatchObject(expected);
    });
  });

  it('retains the Preset read-only seed on foreground native resume under a wider Machine ceiling', async () => {
    await withForegroundProviderFixture({
      settings: { version: 1, defaultPermissionMode: 'acceptEdits' },
    }, async fixture => {
      fixture.publishProfileRecord(ProfileRecordV1Schema.parse({
        v: 1, id: 'profile-1', enabled: true,
        definition: { kind: 'legacy', profile: {
          id: 'profile-1', name: 'Read-only', createdAt: 1, updatedAt: 1,
          defaultPermissionModeByTargetKey: { [fixture.agentTargetKey]: 'read-only' },
        } },
        secretBindings: {},
      }), 1);
      const credentials = await readStoredCredentials();
      if (!credentials) throw new Error('Foreground fixture credentials unavailable');
      expect(await refreshActiveProfileCatalog({ credentials })).toMatchObject({ status: 'ready', source: 'destination' });
      const admission = await fixture.prepare({ profileRecordRevision: 1, selection: undefined,
        vendorResumeId: 'native-conversation', permissionMode: undefined }, {
        organizationPolicy: { status: 'loaded',
          policy: { schemaVersion: 3, organization: 'Managed Machine', limits: { permissionCeiling: 'acceptEdits' } } },
      });
      try {
        expect(admission).toMatchObject({ ok: true, prepared: { permissionMode: 'read-only' } });
      } finally {
        if (admission.ok) await admission.prepared.cleanup();
      }
    });
  });

  it('leaves the permission unset on foreground native resume when the Preset names none', async () => {
    await withForegroundProviderFixture({}, async fixture => {
      fixture.publishProfileRecord(ProfileRecordV1Schema.parse({
        v: 1, id: 'profile-1', enabled: true,
        definition: { kind: 'legacy', profile: { id: 'profile-1', name: 'No permission', createdAt: 1, updatedAt: 1 } },
        secretBindings: {},
      }), 1);
      const credentials = await readStoredCredentials();
      if (!credentials) throw new Error('Foreground fixture credentials unavailable');
      expect(await refreshActiveProfileCatalog({ credentials })).toMatchObject({ status: 'ready', source: 'destination' });
      const admission = await fixture.prepare({ profileRecordRevision: 1, selection: undefined,
        vendorResumeId: 'native-conversation', permissionMode: undefined });
      try {
        // The admission response accepts a named mode or none; null is refused by its reader.
        expect(admission.ok && admission.prepared).not.toHaveProperty('permissionMode');
        expect(admission).toMatchObject({ ok: true });
      } finally {
        if (admission.ok) await admission.prepared.cleanup();
      }
    });
  });

  it('keeps the admitted fork permission after the Preset is edited under a wider Machine ceiling', async () => {
    await withForegroundProviderFixture({
      settings: { version: 1, defaultPermissionMode: 'acceptEdits' },
    }, async fixture => {
      fixture.publishProfileRecord(ProfileRecordV1Schema.parse({
        v: 1, id: 'profile-1', enabled: true,
        definition: { kind: 'legacy', profile: {
          id: 'profile-1', name: 'Read-only', createdAt: 1, updatedAt: 1,
          defaultPermissionModeByTargetKey: { [fixture.agentTargetKey]: 'read-only' },
        } },
        secretBindings: {},
      }), 1);
      const credentials = await readStoredCredentials();
      if (!credentials) throw new Error('Foreground fixture credentials unavailable');
      expect(await refreshActiveProfileCatalog({ credentials })).toMatchObject({ status: 'ready', source: 'destination' });
      const first = await fixture.prepare({ profileRecordRevision: 1, selection: undefined, permissionMode: undefined });
      if (!first.ok) throw new Error('The original conversation could not open');
      await first.prepared.cleanup();
      const startRecipe = first.prepared.startRecipe;
      if (!startRecipe) throw new Error('The foreground admission did not produce the original recipe');
      const parent = bindRawSpawnStartCorrespondence({
        execution: { machineId: 'machine-1', directory: { kind: 'path', path: fixture.directory } },
        recipe: startRecipe,
      });
      expect(parent.recipe).toMatchObject({
        configuration: null, capabilitySelection: null, transcriptStorage: null,
      });
      fixture.publishProfileRecord(ProfileRecordV1Schema.parse({
        v: 1, id: 'profile-1', enabled: true,
        definition: { kind: 'legacy', profile: {
          id: 'profile-1', name: 'Wider permission', createdAt: 1, updatedAt: 2,
          defaultPermissionModeByTargetKey: { [fixture.agentTargetKey]: 'acceptEdits' },
        } },
        secretBindings: {},
      }), 2);
      expect(await refreshActiveProfileCatalog({ credentials })).toMatchObject({ status: 'ready', source: 'destination' });
      const fork = resolveForkInheritedOverridesFromMetadata({ sessionCreationCorrespondenceV1: parent }, readBackendTargetRefV2(parent.recipe.agentTarget));
      const admission = await fixture.prepare({ profileRecordRevision: 2, selection: undefined,
        nativeFork: true, permissionMode: fork.spawn.permissionMode, permissionModeUpdatedAt: fork.spawn.permissionModeUpdatedAt }, {
        organizationPolicy: { status: 'loaded',
          policy: { schemaVersion: 3, organization: 'Managed Machine', limits: { permissionCeiling: 'acceptEdits' } } },
      });
      try {
        expect(admission).toMatchObject({ ok: true, prepared: { permissionMode: 'read-only' } });
      } finally {
        if (admission.ok) await admission.prepared.cleanup();
      }
    });
  });

  it('refuses guest cold resume when the admitted requester context has no exact Session metadata', async () => {
    await withForegroundProviderFixture({ requesterCustody: true }, async fixture => {
      const blocked = await fixture.prepare({
        profileId: undefined, selection: undefined,
        existingSessionId: 'session-1', permissionMode: 'read-only', permissionModeUpdatedAt: 1,
      }, { daemonAccountId: 'machine-custodian', organizationPolicy: policy });
      if (blocked.ok) await blocked.prepared.cleanup();
      expect(blocked).toMatchObject({ ok: false, error: { code: 'policy_denied_field', policyPath: 'limits.permissionCeiling' } });
      expect(await fixture.bootstrapFiles()).toEqual([]);
    });
  });

  it.each(['resume', 'start-as'])('uses the exact guest Home for foreground %s', async operation => {
    await withRealForegroundAdmissionFixture({}, async fixture => {
      const app = fastify();
      const installedOrigin = new URL(configuration.apiServerUrl).origin;
      const origin = operation === 'start-as' ? 'https://requester-start-as.test' : installedOrigin;
      if (operation === 'start-as') expect(origin).not.toBe(installedOrigin);
      const serverId = configuration.activeServerId;
      const machineId = 'machine-1';
      const sessionId = 'session-1';
      const homeServerIdentityId = 'srv_guest_home';
      const guest = { token: accountToken('guest'), encryption: null };
      const custodian = { token: accountToken('custodian'), encryption: null };
      const installation = installationKeyPairFixture();
      const attribution = { accountId: 'guest', serverId, machineId, installationId: 'installation' };
      const boundary = { machineId, daemonToken: custodian.token, isHomeCurrent: () => true,
        getObservedServerIdentityId: () => homeServerIdentityId,
        readInstallation: () => ({ installationId: attribution.installationId, privateKey: installation.secretKey }) };
      const sessionReads: string[] = [];
      let storedMode: 'read-only' | 'yolo' = 'read-only';
      app.get('/v1/account/profile', async request => ({ id: request.headers.authorization === `Bearer ${guest.token}` ? 'guest' : 'custodian' }));
      app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, updatedAt: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null }));
      app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
      const roleInstructions = roleInstructionsFromTextV1('Guest Home guidance');
      const requesterProfile = ProfileRecordV1Schema.parse({
        v: 1, id: 'guest-preset', enabled: true, definition: { kind: 'inline', profile: {
          v: SESSION_PRESET_BODY_VERSION, id: 'guest-preset', name: 'Guest Preset', createdAt: 1, updatedAt: 1,
          startsAs: { kind: 'role', roleId: 'assistant' },
          defaultPermissionModeByTargetKey: { [buildBackendTargetKeyV2(fixture.request().backendTarget)]: 'read-only' },
        } }, secretBindings: {},
      });
      const transferControl = { status: 'present' as const, revision: 1, content: { t: 'plain' as const, v: {
        v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [],
      } } };
      const privateReads: string[] = [];
      if (operation === 'start-as') {
        app.get(PROFILE_TRANSFER_ROUTE_V1, async () => transferControl);
        app.get(`${PROFILE_ROWS_ROUTE_V1}/reference-guard`, async () => ({ status: 'ready', revision: 1 }));
        app.get(`${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`, async () => ({ status: 'absent' }));
        app.get(PROFILE_ROWS_ROUTE_V1, async (request, reply) => {
          if (request.headers.authorization !== `Bearer ${guest.token}`) return reply.code(403).send({ error: 'access_denied' });
          privateReads.push('preset');
          return ProfileRowsListResponseV1Schema.parse({ status: 'listed',
            rows: [{ id: requesterProfile.id, revision: 1, content: { t: 'plain', v: requesterProfile } }],
            nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl });
        });
        app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async (request, reply) => {
          if (request.headers.authorization !== `Bearer ${guest.token}`) return reply.code(403).send({ error: 'access_denied' });
          privateReads.push('role');
          return PromptLibraryRowsListResponseV1Schema.parse({ status: 'listed',
            rows: [{ key: 'role-overrides', revision: 1, content: { t: 'plain', v: {
              key: 'role-overrides', value: { v: 1, overrides: {
                assistant: { roleId: 'assistant', instructionsOverride: roleInstructions },
              } },
            } } }] });
        });
        app.get('/v1/artifacts', async request => artifactListResponse(request.url, []));
      }
      app.get('/v1/machines/machine-1', async () => ({ machine: { id: machineId, installationId: attribution.installationId,
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        access: { custodian: { accountId: 'custodian', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
      } }));
      app.post('/v1/machines/machine-1/admission/verify', async (request, reply) => {
        const { context, purpose, proof } = request.body as { context: SocketRpcMachineAdmissionContextV1;
          purpose: { kind: 'requester_session_currentness'; sessionId: string };
          proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof']; };
        const valid = purpose?.kind === 'requester_session_currentness' && purpose.sessionId === sessionId
          && verifyMachineInstallationProof({ publicKey: installation.publicKey, proof, payload: { version: 1,
            accountId: 'custodian', machineId, installationId: attribution.installationId, rpcAdmission: { context, purpose } } });
        return valid ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
      });
      app.get('/v2/sessions/session-1', async (request, reply) => {
        sessionReads.push(request.headers.authorization ?? '');
        if (request.headers.authorization !== `Bearer ${guest.token}`) return reply.code(403).send({ error: 'access_denied' });
        return { session: createSessionRecordFixture({ id: sessionId, active: false, ownerAccountId: 'guest', share: null,
          encryptionMode: 'plain', dataEncryptionKey: null, metadata: JSON.stringify({ machineId, path: fixture.directory,
            flavor: 'codex', permissionMode: storedMode, permissionModeUpdatedAt: 100 }) }) };
      });
      await app.ready();
      const restore = installAxiosFastifyAdapter({ app, origin });
      const channel = await createRequesterCurrentnessSocketHarness();
      const registry = new ConnectedServiceRuntimeRegistry();
      const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
      const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), happySessionId: sessionId,
        pid: 123, startedBy: 'daemon', requesterWorkAttributionV1: attribution };
      trackedSessions.set(tracked.trackingKey, tracked);
      const materializationDir = join(fixture.home, 'connected-services');
      let host: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | null = null;
      const previousPolicy = configuration.organizationPolicy;
      const evaluations = vi.spyOn(organizationPolicyContract, 'evaluateOrganizationPolicyLaunchCeiling');
      try {
        Object.assign(configuration, { organizationPolicy: policy });
        await createRequesterSessionCredentialCustody({ credentials: guest, attribution, sessionId,
          homeServerIdentityId, happyHomeDir: fixture.home });
        const resolveRequester = createRequesterSessionRuntimeContextResolver({ trackedSessions,
          recoverBootstrap: input => resolveRequesterSessionBootstrapFromCustody({ ...input, expectedAttribution: input.attribution,
            happyHomeDir: fixture.home, serverId, serverHttpBaseUrl: origin, machineAdmissionBoundary: boundary }),
          getCreateRuntime: () => bootstrap => createRequesterSessionRuntimeContext({ bootstrap,
            providerAccountUsageStore: createProviderAccountUsageStore(), activeServerDir: configuration.activeServerDir,
            connectedServicesMaterializationBaseDir: materializationDir, resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
            coordinatorInput: { machineId, machineIdProvider: () => machineId, runtimeId: 'guest-foreground', happyHomeDir: fixture.home,
              logger: { debug: () => {}, info: () => {}, warn: () => {} },
              processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
              trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
              connectedServiceAuthGroupPreTurnSwitchCoordinator: host!.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator },
          }),
        });
        host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: fixture.home, activeServerDir: configuration.activeServerDir,
          serverId, serverHttpBaseUrl: origin, machineId, custodianAccountId: 'custodian', credentials: custodian,
          connectedServicesMaterializationBaseDir: materializationDir, registry, trackedSessions, getRequester: () => null,
          resolveRequesterSessionRuntimeContext: resolveRequester,
          releaseRequesterSessionRuntimeContext: context => releaseUnretainedRequesterSessionRuntimeContext(context,
            [...trackedSessions.values()].map(item => item.requesterSessionRuntimeContext)),
          startup: { resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeServerIdentityId }) },
          resolveQualifiedConnectedAccountV4Support: () => 'indeterminate' });
        if (operation === 'start-as') {
          const scoped = await resolveRequester(sessionId, attribution);
          if (!scoped) throw new Error('Requester custody did not reopen');
          const snapshot = scoped.readAccountSettingsSnapshot();
          if (!snapshot) throw new Error('Requester Account settings did not reopen');
          const sharedRequest = { accountSettingsScopeKey: snapshot.scopeKey, accountSettingsVersion: snapshot.settingsVersion,
            profileRecordRevision: 1, sessionId };
          const dependencies = { daemonAccountId: 'custodian',
            requesterSessionBootstrap: scoped.bootstrap, requesterSessionRuntimeContext: scoped,
            connectedServicesMaterializationBaseDir: materializationDir };
          const allowed = await fixture.prepare({ ...sharedRequest, profileId: requesterProfile.id }, dependencies);
          try {
            expect(allowed, !allowed.ok ? allowed.error.code : undefined).toMatchObject({ ok: true, prepared: {
              startRecipe: { profileId: requesterProfile.id, requestedPermissionMode: 'read-only' },
              initialSessionRolesV1: { roleId: 'assistant', sessionRoles: {
                assistant: { instructions: roleInstructions },
              } },
            } });
          } finally {
            if (allowed.ok) await allowed.prepared.cleanup();
          }
          expect(privateReads).toEqual(['preset', 'role']);
          const refused = await fixture.prepare({ ...sharedRequest, profileId: 'custodian-only' }, dependencies);
          if (refused.ok) await refused.prepared.cleanup();
          expect(refused).toMatchObject({ ok: false, error: {
            code: 'profile_launch_unavailable',
            profileRefusal: { profileId: 'custodian-only', reason: 'profile_resume_unavailable' },
          } });
          expect(privateReads).toEqual(['preset', 'role']);
          return;
        }
        const post = (path: string, value: unknown) => fetch(`http://127.0.0.1:${host!.runtime.controlPort}${path}`, {
          method: 'POST', headers: { 'content-type': 'application/json', [DAEMON_CONTROL_TOKEN_HEADER]: host!.runtime.controlToken },
          body: JSON.stringify(value),
        });
        const admit = async (attemptId: string) => {
          const { machineId: _machineId, ...body } = fixture.request({ attemptId, sessionId, existingSessionId: sessionId,
            permissionMode: 'read-only', permissionModeUpdatedAt: 1 });
          const response = await post(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, body);
          expect(response.status).toBe(200);
          return ForegroundAgentRuntimeAdmissionResponseV1Schema.parse(await response.json());
        };
        const allowed = await admit('guest-read-only');
        expect(sessionReads).toEqual([`Bearer ${guest.token}`]);
        expect(allowed).toMatchObject({ ok: true, launchPolicy: { permissionMode: 'read-only', permissionModeUpdatedAt: 100 } });
        expect(evaluations).toHaveBeenCalledTimes(1);
        if (allowed.ok) await post(FOREGROUND_AGENT_RUNTIME_RELEASE_PATH, { v: 1, attemptId: 'guest-read-only', sessionId });
        expect(tracked.requesterSessionRuntimeContext).toBeDefined();
        const warm = await admit('guest-warm-read-only');
        expect(warm).toMatchObject({ ok: true, launchPolicy: { permissionMode: 'read-only', permissionModeUpdatedAt: 100 } });
        if (warm.ok) await post(FOREGROUND_AGENT_RUNTIME_RELEASE_PATH, { v: 1, attemptId: 'guest-warm-read-only', sessionId });
        storedMode = 'yolo';
        const blocked = await admit('guest-yolo');
        expect(sessionReads).toEqual(Array(3).fill(`Bearer ${guest.token}`));
        expect(blocked).toMatchObject({ ok: false, error: { code: 'permission_exceeds_ceiling', policyPath: 'limits.permissionCeiling' } });
        expect(evaluations).toHaveBeenCalledTimes(3);
      } finally {
        evaluations.mockRestore();
        Object.assign(configuration, { organizationPolicy: previousPolicy });
        await host?.dispose();
        await tracked.requesterSessionRuntimeContext?.dispose();
        await channel.close();
        restore();
        await app.close();
      }
    });
  });
});
