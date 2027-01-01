import { join } from 'node:path';

import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { SessionInitialAccessDraftV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';
import { NO_TEAM_CAPABILITIES_V1, resolveTeamAdmissionProjectionV1, TeamSummaryV1Schema } from '@happier-dev/protocol/teams';
import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { createSessionAgentIsolationMemberPreparation } from '@/daemon/agentIsolation/sessionPreparation';
import * as persistence from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';

import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';

const groupAccess: SessionInitialAccessDraftV1 = { grants: [{
  subject: { kind: 'group', teamId: 'launch-team', groupId: 'launch-group' },
  accessLevel: 'view',
  canApprovePermissions: false,
}] };

describe('fresh foreground work capacity with an installed Account', () => {
  it.each([
    { title: 'inherits from the selected Team', sessionBirth: { primaryTeamId: 'launch-team' } },
    { title: 'inherits from the Team of the sole shared Group', sessionBirth: { initialAccess: groupAccess } },
  ])('$title', async ({ sessionBirth }) => {
    await withRealForegroundAdmissionFixture({}, async fixture => {
      const credentials = { token: 'installed-foreground-fixture', encryption: null, credentialProvenance: 'stored_session' } satisfies persistence.TokenOnlyCredentials;
      const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
      const home = fastify();
      const defaultsReads: string[] = [];
      const homeUrl = new URL(configuration.serverUrl);
      home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
      home.get('/v1/account/encryption/currentness', async () => ({
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
      }));
      home.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, async request => {
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        return ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] });
      });
      home.post('/v1/home/governance/get', async request => {
        defaultsReads.push(request.url);
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        return { homeDefaults: null };
      });
      home.post('/v1/teams/get', async request => {
        defaultsReads.push(request.url);
        expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
        expect(request.body).toMatchObject({ teamId: 'launch-team' });
        return TeamSummaryV1Schema.parse({
          id: 'launch-team', name: 'Team', description: null, logo: null, archivedAt: null, recovery: null,
          policy: {
            v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
            defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null,
            managedDefaults: { team: { settings: { coordinationWorkAtOnce: { limit: 5 } } }, groups: {
              'launch-group': { settings: { coordinationWorkAtOnce: { limit: 3 } } },
            } },
            homeDefaults: null,
          },
          managedDefaultsGroupIds: ['launch-group'], viewerRole: 'member',
          capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
          admission: resolveTeamAdmissionProjectionV1(), counts: null,
        });
      });
      await home.ready();
      const restoreAxios = installAxiosFastifyAdapter({ app: home, origin: homeUrl.origin });
      try {
        const admitted = await fixture.prepare({ sessionBirth });
        if (!admitted.ok) throw new Error(JSON.stringify(admitted.error));
        expect(admitted.prepared).toMatchObject({ initialWorkCapacityLimit: 3 });
        expect(defaultsReads).toEqual(['/v1/teams/get']);
      } finally {
        restoreAxios();
        readCredentials.mockRestore();
        await home.close();
      }
    });
  });
});

describe('Home defaults on foreground admission', () => {
  async function withInstalledHome(run: (fixture: {
    happyHome: string;
    account: { token: string; encryption: null; credentialProvenance: 'stored_session' };
    prepare: Parameters<Parameters<typeof withRealForegroundAdmissionFixture>[1]>[0]['prepare'];
    homeReads: string[];
    changeReads: string[];
    onProjectRead(read: () => Promise<void>): void;
    onHomeRead(read: () => Promise<void>): void;
    failHome(): void;
  }) => Promise<void>) {
    await withRealForegroundAdmissionFixture({}, async ({ home: happyHome, prepare }) => {
      const account = { token: 'installed-foreground-fixture', encryption: null, credentialProvenance: 'stored_session' } satisfies persistence.TokenOnlyCredentials;
      const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(account);
      const home = fastify();
      const homeReads: string[] = [];
      const changeReads: string[] = [];
      const serverBaseUrl = new URL(configuration.serverUrl).origin;
      let projectRead: (() => Promise<void>) | undefined;
      let homeRead: (() => Promise<void>) | undefined;
      let homeFailed = false;
      home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 0 }));
      home.get('/v1/account/encryption/currentness', async () => ({
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
      }));
      home.get('/v1/artifacts', async request => artifactListResponse(request.url, []));
      home.get('/v2/changes', async request => {
        changeReads.push(request.url);
        return { changes: [], nextCursor: 0 };
      });
      home.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, async request => {
        expect(request.headers.authorization).toBe(`Bearer ${account.token}`);
        await projectRead?.();
        return ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] });
      });
      home.post('/v1/home/governance/get', async (request, reply) => {
        homeReads.push(request.url);
        expect(request.headers.authorization).toBe(`Bearer ${account.token}`);
        expect(request.body).toEqual({ projection: 'session_defaults' });
        await homeRead?.();
        if (homeFailed) return reply.code(500).send({ error: 'internal' });
        return HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: {
          settings: { coordinationWorkAtOnce: { limit: 6 } },
        } });
      });
      await home.ready();
      const restoreAxios = installAxiosFastifyAdapter({ app: home, origin: serverBaseUrl });
      try {
        await run({ happyHome, account, prepare, homeReads, changeReads,
          onProjectRead: read => { projectRead = read; },
          onHomeRead: read => { homeRead = read; },
          failHome: () => { homeFailed = true; },
        });
      } finally {
        restoreAxios();
        readCredentials.mockRestore();
        await home.close();
      }
    });
  }

  function selectPreset(account: Parameters<typeof resolveAccountSettingsScopeKey>[0],
    startsAs: { kind: 'crew'; crewId: string } | { kind: 'role'; roleId: string }) {
    const scopeKey = resolveAccountSettingsScopeKey(account);
    const profile = ProfileRecordV1Schema.parse({ v: 1, id: 'foreground-start', enabled: true,
      definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'foreground-start', name: 'Start',
        createdAt: 1, updatedAt: 1, startsAs,
      } }, secretBindings: {},
    });
    setActiveAccountSettingsSnapshot({
      source: 'network', scopeKey, settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      profileCatalog: { status: 'ready', source: 'destination', authority: 'active', control: null,
        controlRevision: 'absent', referenceGuardRevision: 'absent', diagnostics: [], records: [{ record: profile, revision: 1 }],
      },
    });
    return { profileId: profile.id, profileRecordRevision: 1, accountSettingsScopeKey: scopeKey, accountSettingsVersion: 1 };
  }

  it('leaves the cold Home read to Session spawn for a Crew preset', async () => {
    await withInstalledHome(async ({ account, prepare, homeReads }) => {
      const result = await prepare({ sessionBirth: {}, ...selectPreset(account, { kind: 'crew', crewId: 'foreground-crew-id' }) });
      expect(result).toMatchObject({ ok: false, sessionSpawnRequired: { machineId: 'machine-1' } });
      expect(homeReads).toEqual([]);
    });
  });

  it.skipIf(process.platform !== 'linux').each([
    { title: 'leaves the cold Home read to Session spawn for a separated member terminal', refusesRole: false, waitsForPlacement: false },
    { title: 'refuses unreadable Role overrides before provisioning a separated member', refusesRole: true, waitsForPlacement: false },
    { title: 'refuses unreadable Role overrides while native placement is still unreadable', refusesRole: true, waitsForPlacement: true },
  ])('$title', async ({ refusesRole, waitsForPlacement }) => {
    await withInstalledHome(async ({ account, happyHome, prepare, homeReads, onProjectRead }) => {
      let projectAdmitted = false;
      onProjectRead(async () => { projectAdmitted = true; });
      const machineId = 'machine-1';
      const accountId = 'foreground-account';
      const serverIdentityId = 'foreground-home';
      const prepareMember = vi.fn<NonNullable<HostAgentIsolationLaunchContext['prepareMember']>>(async ({ requesterIdentity }) => {
        expect(projectAdmitted).toBe(true);
        return { identity: { ...deriveAgentIsolationMemberIdentity(requesterIdentity),
          home: join(happyHome, 'member'), agentUid: 994, agentGid: 994 },
          daemonObservation: { daemonIdentity: 'nonRoot', daemonUid: 1000, daemonUsername: 'happier' } };
      });
      let placementReadable = !waitsForPlacement;
      const releasePlacement = Promise.withResolvers<void>();
      const agentIsolation: HostAgentIsolationLaunchContext = {
        read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1',
          status: placementReadable ? { kind: 'effective', platform: 'linux' }
            : { kind: 'unavailable', code: 'metadata_unavailable' }, workspaceRoots: [] }),
        awaitReadable: () => releasePlacement.promise,
        prepareMember,
      };
      const prepareAgentIsolationMember = createSessionAgentIsolationMemberPreparation({
        machineId, custodianAccountId: accountId, agentIsolation,
      })(null, new AbortController().signal, { kind: 'freshAccount', origin: { machineId, serverIdentityId },
        hostAccountAgent: { accountId, custodianAccountId: accountId, machineId, installationId: 'foreground-installation' } });
      const rolePreset = refusesRole ? selectPreset(account, { kind: 'role', roleId: 'missing-foreground-role' }) : undefined;
      let result: Awaited<ReturnType<typeof prepare>> | undefined;
      const admission = prepare({ sessionBirth: {}, ...rolePreset }, {
        agentIsolation, prepareAgentIsolationMember,
        readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
      }).then(prepared => { result = prepared; return prepared; });
      try {
        if (waitsForPlacement) {
          await vi.waitFor(() => expect(result).toMatchObject({ ok: false, error: { code: 'role_overrides_unavailable' } }));
        }
      } finally {
        placementReadable = true;
        releasePlacement.resolve();
        await admission;
      }
      const settled = await admission;
      if (refusesRole) {
        expect(settled).toMatchObject({ ok: false, error: { code: 'role_overrides_unavailable' } });
        expect(prepareMember).not.toHaveBeenCalled();
      } else {
        expect(settled).toMatchObject({ ok: false, sessionSpawnRequired: { machineId } });
        expect(prepareMember).toHaveBeenCalledOnce();
      }
      expect(homeReads).toEqual([]);
    });
  });

  it('uses one Home read while the existing cold Project read is still pending', async () => {
    await withInstalledHome(async ({ prepare, homeReads, onProjectRead, onHomeRead }) => {
      const releaseReads = Promise.withResolvers<void>();
      let projectStarted = false;
      onProjectRead(() => {
        projectStarted = true;
        return releaseReads.promise;
      });
      onHomeRead(() => releaseReads.promise);
      const prepareAgentIsolationMember = createSessionAgentIsolationMemberPreparation({ machineId: 'machine-1' })(
        null, new AbortController().signal,
      );
      const admission = prepare({ sessionBirth: {} }, { prepareAgentIsolationMember });
      try {
        await vi.waitFor(() => {
          expect(projectStarted).toBe(true);
          expect(homeReads).toEqual(['/v1/home/governance/get']);
        });
      } finally {
        releaseReads.resolve();
        await admission;
      }
      const result = await admission;
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      expect(result.prepared).toMatchObject({ initialWorkCapacityLimit: 6 });
      expect(homeReads).toEqual(['/v1/home/governance/get']);
    });
  });

  it.each([undefined, 4])('keeps the result of one failed Home read with private limit %s', async accountLimit => {
    await withInstalledHome(async ({ account, prepare, homeReads, failHome }) => {
      const rawSettings = accountLimit === undefined ? {} : { coordinationWorkAtOnce: { limit: accountLimit } };
      setActiveAccountSettingsSnapshot({
        source: 'network', scopeKey: resolveAccountSettingsScopeKey(account),
        settings: accountSettingsParse(rawSettings), rawSettings,
        settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
      });
      failHome();
      const result = await prepare({ sessionBirth: {} });
      expect(homeReads).toEqual(['/v1/home/governance/get']);
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      if (accountLimit === undefined) {
        expect(result.prepared).not.toHaveProperty('initialWorkCapacityLimit');
        expect(result.prepared.workCapacityUnavailable).toMatchObject({ status: 'unavailable', source: 'home' });
      } else {
        expect(result.prepared).toMatchObject({ initialWorkCapacityLimit: accountLimit });
        expect(result.prepared).not.toHaveProperty('workCapacityUnavailable');
      }
    });
  });

  it('reuses the settled installed Account observation on a warm start', async () => {
    await withInstalledHome(async ({ account, prepare, homeReads, changeReads }) => {
      const channel = await createRequesterCurrentnessSocketHarness();
      const observation = acquireRequesterAccountEncryptionCurrentness({
        accountId: 'foreground-account', token: account.token, serverBaseUrl: resolveServerHttpBaseUrl(),
      });
      const stop = observation.attachFeedOwner();
      try {
        await vi.waitFor(() => expect(channel.clients[0]?.connected).toBe(true));
        await observation.readWitness();
        // Production's Machine feed hands its already fetched and classified page to this observation.
        observation.consumeOwnedFeedPage({ after: 0, nextCursor: 0, changes: [] });
        const first = await prepare({ sessionBirth: {} });
        if (!first.ok) throw new Error(JSON.stringify(first.error));
        expect(first.prepared).toMatchObject({ initialWorkCapacityLimit: 6 });
        expect(homeReads).toEqual(['/v1/home/governance/get']);
        const warm = await prepare({ sessionBirth: {} });
        if (!warm.ok) throw new Error(JSON.stringify(warm.error));
        expect(warm.prepared).toMatchObject({ initialWorkCapacityLimit: 6 });
        expect(homeReads).toEqual(['/v1/home/governance/get']);
        expect(changeReads).toEqual([]);
      } finally {
        stop();
        await observation.dispose();
        await channel.close();
      }
    });
  });
});
