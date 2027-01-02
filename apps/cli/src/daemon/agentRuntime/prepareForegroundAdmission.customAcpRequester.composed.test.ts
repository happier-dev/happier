import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { ApiClient } from '@/api/api';
import { ApiMachineClient } from '@/api/apiMachine';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { createInstalledProjectFiniteRuntime } from '@/daemon/startup/createInstalledProjectFiniteRuntime';
import { removeTestServerProfile, seedTestServerProfile } from '@/testkit/serverProfiles';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, FeaturesResponseSchema, formatSharedSavedSecretRefV1, SavedSecretResourceMaterialsResponseV1Schema,
  sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { SessionHostBridge } from '@/agent/runtime/bridges/session/SessionHostBridge';
import { createNativeSessionClientTestPort } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession.composed.testkit';
import type { HostSessionRuntimeFactoryParams } from '@/agent/runtime/session/loop/runHostSessionRuntime';
import { createCurrentSessionPresentationHost } from '@/session/presentation/currentSessionPresentationService';
import { AgentRuntimeRunnerBootstrapV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { configuration } from '@/configuration';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { DAEMON_CONTROL_TOKEN_HEADER } from '@/daemon/controlHttp';
import { startDaemonStartupControl } from '@/daemon/controlServer';
import * as processIdentity from '@/daemon/processIdentity';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { createRequesterSessionCredentialCustody, createRequesterSessionRuntimeContextResolver,
  releaseUnretainedRequesterSessionRuntimeContext, resolveRequesterSessionBootstrapFromCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { hashProcessCommand, readSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { createDaemonLocalSessionControl } from '@/daemon/sessions/createDaemonLocalSessionControl';
import { buildTrackedSessionFromMarker } from '@/daemon/sessions/trackedSessionFromMarker';
import { legacyPidSessionTrackingKey, mintSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import type { TrackedSession } from '@/daemon/types';
import * as persistence from '@/persistence';
import { projectResolvedAgentBackendTarget } from '@/session/creation/resolveSessionCreationAgentTarget';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker } from './sessionBridgeAuthorization';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, FOREGROUND_AGENT_RUNTIME_CLAIM_PATH, FOREGROUND_AGENT_RUNTIME_RELEASE_PATH,
  ForegroundAgentRuntimeAdmissionResponseV1Schema, ForegroundAgentRuntimeClaimResponseV1Schema } from './foregroundAdmissionContract';

afterEach(() => { vi.restoreAllMocks(); });

function accountToken(accountId: string): string {
  const claims = { sub: accountId, tokenEpoch: 0, provenance: { v: 1, kind: 'account', authority: 'present_user' } };
  return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
}

function definition(id: string, title: string, command: string, env: Record<string, unknown> = {}) {
  return { id, name: id, title, launch: { kind: 'command' as const, command, args: [] }, env, capabilities: {}, createdAt: 1, updatedAt: 1 };
}

it('carries an owned configured Agent launch through target-only foreground admission and claim', async () => {
  await withRealForegroundAdmissionFixture({ runtimeOptions: { pluginIds: ['happier.agent.custom-acp'] } }, async fixture => {
    const credentials = { token: accountToken('owner'), encryption: null, credentialProvenance: 'stored_session' } as const;
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const command = await writeExecutableShim({ dir: fixture.directory, fileName: process.platform === 'win32' ? 'owned-acp.cmd' : 'owned-acp',
      contents: process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n' });
    const launchValue = 'fixture-launch-value';
    const catalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [
      definition('owned', 'Owned ACP', command, { ACP_OPTION: { t: 'literal', v: launchValue } }),
    ] });
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
      acpCatalog: { status: 'ready', revision: 1, record: catalog } });

    const home = fastify();
    const settingsReads: string[] = [];
    home.addHook('onRequest', async request => {
      const path = request.url;
      if (path === '/v1/home/governance/get' || path.startsWith('/v1/teams/')
          || path.startsWith('/v1/account/plugin-settings/') || path.endsWith('/session-defaults')) {
        settingsReads.push(path);
      }
    });
    home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
    home.get('/v1/account/encryption/currentness', async () => ({
      mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
    }));
    home.get(ACP_CATALOG_ROWS_ROUTE_V1, async () => AcpCatalogRowReadResponseV1Schema.parse({
      status: 'present', revision: 1, content: { t: 'plain', v: catalog },
    }));
    home.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, async () =>
      ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] }));
    await home.ready();
    const restoreAxios = installAxiosFastifyAdapter({ app: home, origin: new URL(configuration.apiServerUrl).origin });
    try {
      const agent = fixture.runtime.registry.contributes.agents.find(
        contribution => contribution.identity?.pluginId === CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId,
      );
      if (!agent) throw new Error('Configured Agent contribution unavailable');
      const agentTarget = { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'owned' } as const;
      const admitted = await fixture.prepare({ agentId: agent.id, agentTarget, sessionBirth: { primaryTeamId: 'team-1' },
        backendTarget: projectResolvedAgentBackendTarget(agentTarget, agent.id) });
      expect(admitted.ok, admitted.ok ? undefined : JSON.stringify(admitted.error)).toBe(true);
      if (!admitted.ok) throw new Error(admitted.error.code);
      expect(admitted.prepared.agentAccountSettings).toBeUndefined();
      expect(settingsReads).toEqual(['/v1/teams/get']);

      const bootstrapText = await readFile(admitted.prepared.authorization.bootstrapFilePath, 'utf8');
      const bootstrap = AgentRuntimeRunnerBootstrapV1Schema.parse(JSON.parse(bootstrapText));
      expect(bootstrap.launch?.configuredAcp?.definitionId).toBe(agentTarget.definitionId);
      expect(bootstrapText.includes(launchValue)).toBe(false);

      const claim = await admitted.prepared.claim({ canonicalSessionId: 'owned-session', httpPort: 43127,
        foregroundSatisfiedProfileSecretRequirementNames: [] });
      expect(claim.ok, claim.ok ? undefined : JSON.stringify(claim.error)).toBe(true);
      if (!claim.ok) throw new Error(claim.error.code);
      const launch = claim.invocationContext.configuredAcpLaunch;
      expect(launch?.definitionId).toBe(agentTarget.definitionId);
      expect(launch?.material.launchEnv.ACP_OPTION === launchValue).toBe(true);
    } finally {
      withdrawActiveProjectAccountRowsSnapshot();
      restoreAxios();
      await home.close();
    }
  });
});

describe('guest foreground Custom ACP Resume', () => {
  it('hands the claimed runner the guest\'s admitted definition on cold and warm Resume and after daemon replacement', async () => {
    await withRealForegroundAdmissionFixture({ runtimeOptions: { pluginIds: ['happier.agent.custom-acp'] } }, async fixture => {
      // Boundaries: stored credentials, Home HTTP, the update socket and the foreground OS process.
      // The control server, admission, claim, promotion and daemon service routes are the production ones.
      const origin = new URL(configuration.apiServerUrl).origin;
      const serverId = configuration.activeServerId;
      const machineId = 'machine-1';
      const sessionId = 'session-1';
      const homeServerIdentityId = 'srv_guest_home';
      const guest = { token: accountToken('guest'), encryption: null };
      const installed = { token: accountToken('installed'), encryption: null };
      const installation = await readOrCreateInstallationIdentity();
      const attribution = { accountId: 'guest', serverId, machineId, installationId: installation.installationId };
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(installed);
      const shim = (fileName: string) => writeExecutableShim({ dir: fixture.directory, fileName, contents: '#!/bin/sh\nexit 0\n' });
      const observationPath = join(fixture.directory, 'acp-openings.jsonl');
      const guestScript = writeAcpTestAgentScript({ dir: fixture.directory, fileName: 'guest-acp.cjs', source: `
        const { appendFileSync } = require('node:fs');
        const { createInterface } = require('node:readline');
        createInterface({ input: process.stdin }).on('line', line => {
          const { id, method, params } = JSON.parse(line);
          if (id === undefined) return;
          const result = method === 'initialize'
            ? { protocolVersion: 1, agentCapabilities: { loadSession: true }, authMethods: [] }
            : {};
          if (method === 'session/load') {
            appendFileSync(${JSON.stringify(observationPath)}, JSON.stringify({
              script: __filename, args: process.argv.slice(2), sessionId: params.sessionId,
              literal: process.env.GUEST_ACP_LITERAL, secret: process.env.GUEST_ACP_KEY,
            }) + '\\n');
          }
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
        });
      ` });
      const guestCommand = process.execPath;
      const installedCommand = await shim('installed-acp');
      const secretRef = formatSharedSavedSecretRefV1('guest-acp-secret');
      let guestCatalogRevision = 1;
      let guestCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        ...definition('alpha', 'Guest alpha', guestCommand, {
          GUEST_ACP_LITERAL: { t: 'literal', v: 'guest-literal-value' },
          GUEST_ACP_KEY: { t: 'savedSecret', secretId: secretRef },
        }),
        launch: { kind: 'command', command: guestCommand, args: [guestScript, 'guest-argument'] },
        capabilities: { supportsLoadSession: true },
      }] });
      // The installed Account holds the same id with another command, and one id the guest doesn't have.
      const secondSessionId = 'session-2';
      const secondCredentials = { token: accountToken('other-guest'), encryption: null };
      const secondAttribution = { ...attribution, accountId: 'other-guest' };
      const secondCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
        ...guestCatalog.definitions[0],
        id: 'gamma',
        launch: { kind: 'command', command: guestCommand, args: [guestScript, 'other-guest-argument'] },
        env: {
          GUEST_ACP_LITERAL: { t: 'literal', v: 'other-guest-literal' },
          GUEST_ACP_KEY: { t: 'literal', v: 'other-guest-key' },
        },
      }] });
      const installedCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [
        definition('alpha', 'Installed alpha', installedCommand), definition('beta', 'Installed beta', installedCommand)] });
      const agent = [...fixture.runtime.registry.contributes.agentDefinitionsById.values()]
        .find(value => value.identity?.pluginId === CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId);
      if (!agent) throw new Error('Actual Custom ACP contribution missing');

      const unexpected: string[] = [];
      const isGuest = (authorization: string | undefined) => authorization === `Bearer ${guest.token}`;
      const isSecondGuest = (authorization: string | undefined) => authorization === `Bearer ${secondCredentials.token}`;
      const home = fastify();
      const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true } },
        capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } });
      home.get('/v1/features', async () => features);
      home.get('/v1/features/authenticated', async () => features);
      home.get('/v1/account/profile', async request => ({ id: isGuest(request.headers.authorization) ? 'guest' : isSecondGuest(request.headers.authorization) ? 'other-guest' : 'installed' }));
      home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
      home.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, updatedAt: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null }));
      home.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
      home.get(ACP_CATALOG_ROWS_ROUTE_V1, async request => AcpCatalogRowReadResponseV1Schema.parse({ status: 'present',
        revision: isGuest(request.headers.authorization) ? guestCatalogRevision : 1,
        content: { t: 'plain', v: isGuest(request.headers.authorization) ? guestCatalog : isSecondGuest(request.headers.authorization) ? secondCatalog : installedCatalog } }));
      home.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, async () =>
        ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] }));
      let guestSecretReads = 0;
      home.get('/v1/account/saved-secrets/resources/materials', async (request, reply) => {
        if (!isGuest(request.headers.authorization)) return reply.code(403).send({ error: 'access_denied' });
        guestSecretReads += 1;
        return SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
          resourceId: 'guest-acp-secret', encryptionMode: 'plain', recipientEnvelope: null,
          entry: { ref: secretRef, source: 'shared_resource', relationship: 'owner', name: 'Guest ACP key', kind: 'token',
            ownerAccountId: 'guest', revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
          storedContent: sealSavedSecretResourceStoredContentV1({ resourceId: 'guest-acp-secret', mode: 'plain',
            content: { v: 1, name: 'Guest ACP key', kind: 'token', value: 'guest-acp-secret-value' } }),
        }] });
      });
      home.get(`/v1/machines/${machineId}`, async () => ({ machine: { id: machineId, installationId: attribution.installationId,
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        access: { custodian: { accountId: 'installed', displayName: 'Installed' }, role: 'use', resourceMode: 'plain', accessState: 'ready' },
      } }));
      home.post(`/v1/machines/${machineId}/admission/verify`, async (request, reply) => {
        const { context, purpose, proof } = request.body as { context: SocketRpcMachineAdmissionContextV1;
          purpose: { kind: 'requester_session_currentness'; sessionId: string };
          proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
        const valid = purpose?.kind === 'requester_session_currentness'
          && (purpose.sessionId === sessionId || purpose.sessionId === secondSessionId)
          && verifyMachineInstallationProof({ publicKey: readInstallationMlDsa65PublicKey(installation), proof, payload: { version: 1,
            accountId: 'installed', machineId, installationId: attribution.installationId, rpcAdmission: { context, purpose } } });
        return valid ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
      });
      home.get(`/v2/sessions/${sessionId}`, async (request, reply) => isGuest(request.headers.authorization)
        ? { session: createSessionRecordFixture({ id: sessionId, active: false, ownerAccountId: 'guest', share: null,
            encryptionMode: 'plain', dataEncryptionKey: null,
            metadata: JSON.stringify({ machineId, path: fixture.directory, flavor: agent.id }) }) }
        : reply.code(403).send({ error: 'access_denied' }));
      home.get(`/v2/sessions/${secondSessionId}`, async (request, reply) => isSecondGuest(request.headers.authorization)
        ? { session: createSessionRecordFixture({ id: secondSessionId, active: false, ownerAccountId: 'other-guest', share: null,
            encryptionMode: 'plain', dataEncryptionKey: null,
            metadata: JSON.stringify({ machineId, path: fixture.directory, flavor: agent.id }) }) }
        : reply.code(403).send({ error: 'access_denied' }));
      home.setNotFoundHandler(async (request, reply) => {
        unexpected.push(`${request.method} ${request.url}`);
        return reply.code(404).send({ error: 'not_found' });
      });
      await home.ready();
      const restoreAxios = installAxiosFastifyAdapter({ app: home, origin });
      const networkFetch = globalThis.fetch;
      // Only Home is redirected; calls to the daemon's control port stay on the real network.
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== origin) return await networkFetch(input, init);
        const response = await home.inject({ method: 'GET', url: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(new Headers(init?.headers).entries()) });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      });

      const channel = await createRequesterCurrentnessSocketHarness();
      const registry = new ConnectedServiceRuntimeRegistry();
      const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
      const readProcessIdentity = processIdentity.readProcessIdentityByPid;
      const foreground = await readProcessIdentity(fixture.foregroundPid);
      if (typeof foreground?.processStartTimeMs !== 'number') throw new Error('Foreground process identity unavailable');
      // The test process hosts the runner. Report the fixture CLI command line at the OS boundary.
      vi.spyOn(processIdentity, 'readProcessIdentityByPid').mockImplementation(async pid =>
        pid === process.pid ? { ...foreground, pid } : await readProcessIdentity(pid));
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid,
        happySessionId: sessionId, startedBy: 'happy directly - likely by user from terminal', requesterWorkAttributionV1: attribution,
        processStartTimeMs: foreground.processStartTimeMs, processCommandHash: hashProcessCommand(foreground.command) };
      trackedSessions.set(tracked.trackingKey, tracked);
      const secondTracked: TrackedSession = { ...tracked, trackingKey: mintSessionTrackingKey(),
        happySessionId: secondSessionId, requesterWorkAttributionV1: secondAttribution };
      const materializationDir = join(fixture.home, 'connected-services');
      await mkdir(materializationDir, { recursive: true });
      const profile = await seedTestServerProfile({ id: serverId, homeId: homeServerIdentityId, serverUrl: origin });
      const machineOrigin = async () => ({ machineId, serverIdentityId: homeServerIdentityId });
      const finite = createInstalledProjectFiniteRuntime({
        api: await ApiClient.create(installed), credentials: installed, externalActionAccountId: 'installed',
        finiteServerId: serverId, finiteServerHttpBaseUrl: origin, registeredMachineId: machineId,
        admission: createProjectWorkerAdmission({
          machineId, admissionDrain: createDaemonAdmissionDrain(),
          readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'default', metadataVersion: 1 }),
        }),
        nativeIo: createProjectNativeIo(), successHomeDir: fixture.home, isCurrent: async () => true,
        prepareBetween: async () => { throw new Error('Unexpected Project worker routing'); },
        resolveCurrentMachineExecutionOriginContext: machineOrigin,
      });
      const machines: ApiMachineClient[] = [];
      const createMachine = () => {
        const machine = new ApiMachineClient(installed.token, {
          id: machineId, encryptionMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        }, undefined, { createProjectFiniteRuntime: finite, resolveCurrentServerIdentityId: () => homeServerIdentityId });
        machine.setRPCHandlers({
          spawnSession: async () => { throw new Error('Unexpected replacement Session'); },
          stopSession: async () => true, requestShutdown() {},
        });
        machines.push(machine);
        return machine;
      };
      let host: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | null = null;
      try {
        setActiveAccountSettingsSnapshot({
          source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
          settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(installed),
          acpCatalog: { status: 'ready', revision: 1, record: installedCatalog },
        });
        await createRequesterSessionCredentialCustody({ credentials: guest, attribution, sessionId,
          homeServerIdentityId, happyHomeDir: fixture.home });
        const boundary = { machineId, daemonToken: installed.token, isHomeCurrent: () => true,
          getObservedServerIdentityId: () => homeServerIdentityId,
          readInstallation: () => ({ installationId: attribution.installationId, privateKey: installation.privateKey }) };
        const resolveRequester = createRequesterSessionRuntimeContextResolver({ trackedSessions,
          recoverBootstrap: input => resolveRequesterSessionBootstrapFromCustody({ ...input, expectedAttribution: input.attribution,
            happyHomeDir: fixture.home, serverId, serverHttpBaseUrl: origin, machineAdmissionBoundary: boundary }),
          getCreateRuntime: () => bootstrap => createRequesterSessionRuntimeContext({ bootstrap,
            providerAccountUsageStore: createProviderAccountUsageStore(), activeServerDir: configuration.activeServerDir,
            connectedServicesMaterializationBaseDir: materializationDir, resolveQualifiedConnectedAccountV4Support: () => 'indeterminate',
            coordinatorInput: { machineId, machineIdProvider: () => machineId, runtimeId: 'guest-custom-acp', happyHomeDir: fixture.home,
              logger: { debug: () => {}, info: () => {}, warn: () => {} },
              processEnv: { HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
              trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
              connectedServiceAuthGroupPreTurnSwitchCoordinator: host!.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator },
          }),
        });
        const startControl = async () => {
          const machine = createMachine();
          const startupControl = await startDaemonStartupControl({
            machineId, controlToken: randomBytes(32).toString('base64url'), runtimeId: 'guest-custom-acp',
            custody: { serverIdentityId: homeServerIdentityId, accountId: 'installed' },
            requestShutdown() { throw new Error('Unexpected shutdown request'); },
            owner: createDaemonLocalSessionControl({
              credentials: installed, serverId, serverBaseUrl: origin, machineId,
              trackedSessionsByKey: trackedSessions, mutationCustody: {},
              stop: async () => { throw new Error('Unexpected foreground stop'); },
            }),
          });
          return createRequesterSessionControlRuntimeFixture({ happyHomeDir: fixture.home, activeServerDir: configuration.activeServerDir,
            serverId, serverHttpBaseUrl: origin, machineId, custodianAccountId: 'installed', credentials: installed,
            connectedServicesMaterializationBaseDir: materializationDir, registry, trackedSessions, getRequester: () => null,
            resolveRequesterSessionRuntimeContext: resolveRequester,
            releaseRequesterSessionRuntimeContext: context => releaseUnretainedRequesterSessionRuntimeContext(context,
              [...trackedSessions.values()].map(item => item.requesterSessionRuntimeContext)),
            getApiMachineForSessions: () => machine,
            startup: { startupControl, resolveCurrentMachineExecutionOriginContext: machineOrigin },
            resolveQualifiedConnectedAccountV4Support: () => 'indeterminate' }).catch(async error => {
              await startupControl.stop();
              throw error;
            });
        };
        host = await startControl();
        await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, startedBy: 'terminal',
          cwd: fixture.directory,
          processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash });

        const post = async (path: string, token: string, value: unknown) => {
          const response = await fetch(`http://127.0.0.1:${host!.runtime.controlPort}${path}`, { method: 'POST',
            headers: { 'content-type': 'application/json', [DAEMON_CONTROL_TOKEN_HEADER]: token }, body: JSON.stringify(value) });
          const body: unknown = await response.json();
          expect(response.status, `${path}: ${JSON.stringify(body)} (unexpected Home reads: ${unexpected.join(', ')})`).toBe(200);
          return body;
        };
        const admit = async (attemptId: string, definitionId: string, withDescriptor = true, targetSessionId = sessionId) => {
          const agentTarget = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId };
          const { machineId: _machineId, ...body } = fixture.request({ attemptId, sessionId: targetSessionId, existingSessionId: targetSessionId, agentId: agent.id,
            backendTarget: projectResolvedAgentBackendTarget(agentTarget, agent.id), agentTarget, foregroundPid: process.pid,
            ...(withDescriptor ? { runtimeDescriptorV1: { v: 1 as const, agentId: agent.id, agent: { definitionId } } } : {}) });
          return ForegroundAgentRuntimeAdmissionResponseV1Schema.parse(await post(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, host!.runtime.controlToken, body));
        };
        const release = (attemptId: string, targetSessionId = sessionId) =>
          post(FOREGROUND_AGENT_RUNTIME_RELEASE_PATH, host!.runtime.controlToken, { v: 1, attemptId, sessionId: targetSessionId });
        const readBootstrap = async (admitted: Awaited<ReturnType<typeof admit>>, definitionId = 'alpha') => {
          expect(admitted.ok, `${JSON.stringify(admitted)} (unexpected Home reads: ${unexpected.join(', ')})`).toBe(true);
          if (!admitted.ok) throw new Error(admitted.error.code);
          // The terminal holds exports this daemon may lack, so it is told to keep its own out.
          expect(admitted.launchPolicy.withholdsHostEnvironment).toBe(true);
          const text = await readFile(admitted.capability.bootstrapFilePath, 'utf8');
          // Launch material stays daemon-held: the bootstrap carries only the guest's non-secret facts.
          for (const material of [guestScript, 'guest-literal-value', 'guest-acp-secret-value']) expect(text).not.toContain(material);
          const { launch } = AgentRuntimeRunnerBootstrapV1Schema.parse(JSON.parse(text));
          expect(launch?.configuredAcp).toMatchObject({ definitionId, title: 'Guest alpha' });
          if (!launch?.configuredAcp) throw new Error('Guest bootstrap has no admitted definition');
          return { capability: admitted.capability, launch };
        };
        const resumeThroughRunner = async (attemptId: string, definitionId = 'alpha', current = trackedSessions.get(tracked.trackingKey)!) => {
          const targetSessionId = current.happySessionId!;
          const isSecond = targetSessionId === secondSessionId;
          const { capability, launch } = await readBootstrap(await admit(attemptId, definitionId, true, targetSessionId), definitionId);
          // What the foreground process does next: claim with the private admission file, then use its authority file.
          const handoff = JSON.parse(await readFile(capability.admissionFilePath, 'utf8')) as { capability: string };
          const { descriptor } = capability;
          const claimed = ForegroundAgentRuntimeClaimResponseV1Schema.parse(await post(FOREGROUND_AGENT_RUNTIME_CLAIM_PATH, handoff.capability, {
            v: 1, attemptId, provisionalSessionId: targetSessionId, canonicalSessionId: targetSessionId, foregroundPid: process.pid,
            pluginId: descriptor.pluginId, agentId: descriptor.agentId, occurrenceId: descriptor.occurrenceId,
            sourceCustody: descriptor.sourceCustody, capability: handoff.capability, foregroundSatisfiedProfileSecretRequirementNames: [],
          }));
          expect(claimed.ok, JSON.stringify(claimed)).toBe(true);
          if (!claimed.ok) throw new Error(claimed.error.code);
          expect(claimed.transcriptSecretValues).toEqual(isSecond ? undefined : ['guest-acp-secret-value']);
          expect(claimed.environment).not.toHaveProperty('GUEST_ACP_KEY');
          expect(current.runnerAgentInvocationContext?.agentCliLaunch?.spec.resolvedPath).toBe(guestCommand);

          const expected = { happyHomeDir: fixture.home, publicReleaseRing: configuration.publicReleaseRing,
            path: capability.authorityFilePath, sessionId: targetSessionId };
          const { processStartTimeMs } = foreground;
          if (processStartTimeMs === undefined) throw new Error('The foreground process has no start time');
          const authority = await readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker({ ...expected, runner: {
            pid: current.pid, processStartTimeMs, processCommandHash: hashProcessCommand(foreground.command),
          } });
          if (!authority) throw new Error('Foreground claim did not publish its daemon service authority');
          const retainedAuthority = { ...expected, runner: authority.runner, retainedAgent: authority.retainedAgent };
          const opts = {
            credentials: isSecond ? secondCredentials : guest, directory: fixture.directory, happyHomeDir: fixture.home, startedBy: 'terminal',
            existingSessionId: targetSessionId, resume: 'guest-provider-session', runtimeDescriptorV1: launch.runtimeDescriptorV1,
          } as const;
          const plan = await new SessionHostBridge().createSessionRuntime(agent.id, opts, {
            agentRuntimeRunnerBootstrapFilePath: capability.bootstrapFilePath,
            agentRuntimeDaemonServiceAuthorityFilePath: capability.authorityFilePath,
            pluginRuntimeRegistryLease: fixture.runtime.lease,
          });
          const session = createNativeSessionClientTestPort(targetSessionId, {
            getServerBinding: () => ({ serverId, serverUrl: origin }),
          }) as unknown as HostSessionRuntimeFactoryParams['session'];
          const presentation = createCurrentSessionPresentationHost({ session, signal: new AbortController().signal });
          const open = async () => {
            if (!plan.config.createSessionRuntime) throw new Error('Native Session factory unavailable');
            const runtime = await plan.config.createSessionRuntime({
              directory: fixture.directory, metadata: session.getMetadataSnapshot(), machineId,
              session, transcriptSession: {}, messageBuffer: {}, mcpServers: {}, permissionHandler: {},
              currentSessionPresentation: presentation.bindCurrentSession, getPermissionMode: () => 'default',
              memoryRecallGuidanceEnabled: false,
            } as HostSessionRuntimeFactoryParams);
            await runtime.operations.resetOrDisposeRuntime('runtime_recovery');
          };
          const initialize = async () => {
            const initialize = plan.config.lifecycleHooks?.onSessionInitialized;
            if (!initialize) throw new Error('Native Session initialization unavailable');
            const metadata = session.getMetadataSnapshot();
            if (!metadata) throw new Error('The test Session has no metadata');
            await initialize({ session, opts, metadata,
              attachedToExistingSession: true, machineId, signal: new AbortController().signal });
          };
          return { open, initialize, retainedAuthority, incumbentPort: authority.httpPort };
        };

        const cold = await resumeThroughRunner('guest-cold');
        const admittedContext = tracked.runnerAgentInvocationContext!;
        const { configuredAcpLaunch: _unavailable, ...contextWithoutLaunch } = admittedContext;
        tracked.runnerAgentInvocationContext = contextWithoutLaunch;
        try {
          await expect(cold.open()).rejects.toThrow('Requester Session facts are unavailable');
        } finally {
          tracked.runnerAgentInvocationContext = admittedContext;
        }
        await cold.open();
        await release('guest-cold');
        const heldRequester = tracked.requesterSessionRuntimeContext;
        expect(heldRequester).toBeDefined();

        const readOpenings = async () => (await readFile(observationPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
        const firstOpening = {
          script: guestScript, args: ['guest-argument'], sessionId: 'guest-provider-session',
          literal: 'guest-literal-value', secret: 'guest-acp-secret-value',
        };
        const initialGuestCatalog = guestCatalog;
        guestCatalogRevision += 1;
        guestCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{
          ...guestCatalog.definitions[0],
          launch: { kind: 'command', command: guestCommand, args: [guestScript, 'changed-argument'] },
        }] });
        const changedOpening = { ...firstOpening, args: ['changed-argument'] };
        const newClaim = await resumeThroughRunner('guest-new-claim');
        await newClaim.open();
        expect(await readOpenings()).toEqual([firstOpening, changedOpening]);
        await release('guest-new-claim');
        guestCatalogRevision += 1;
        guestCatalog = initialGuestCatalog;

        // A request that names its definition only by target still carries the guest's facts to the runner.
        const undescribed = await readBootstrap(await admit('guest-target-only', 'alpha', false));
        expect(undescribed.launch.runtimeDescriptorV1.agent).toMatchObject({ definitionId: 'alpha' });
        await release('guest-target-only');

        // Machine policy refuses the guest's Agent before its launch is admitted: no Saved Secret is read.
        const secretReadsBeforeRefusal = guestSecretReads;
        const previousPolicy = configuration.organizationPolicy;
        Object.assign(configuration, { organizationPolicy: { status: 'loaded', policy: { schemaVersion: 3,
          organization: 'Restricted Machine', limits: { allowedAgents: ['other-agent'] } } } });
        try {
          expect(await admit('guest-policy-refused', 'alpha')).toMatchObject({ ok: false,
            error: { code: 'policy_denied_field', policyPath: 'limits.allowedAgents' } });
        } finally {
          Object.assign(configuration, { organizationPolicy: previousPolicy });
        }
        expect(guestSecretReads).toBe(secretReadsBeforeRefusal);

        // Cross-person refusal: only the installed Account holds this definition.
        expect(await admit('guest-foreign-definition', 'beta')).toMatchObject({ ok: false, error: {
          code: 'provider_agent_runtime_unsupported', failureCause: { phase: 'foreground.admission' } } });
        const warm = await resumeThroughRunner('guest-warm');
        expect(tracked.requesterSessionRuntimeContext).toBe(heldRequester);
        await warm.open();
        const marker = await readSessionMarker(tracked.trackingKey);
        if (!marker) throw new Error('The claimed runner did not leave its Session marker');
        const recovered = buildTrackedSessionFromMarker({ marker, startedByFallback: 'terminal',
          spawnOptions: tracked.spawnOptions, reattachedFromDiskMarker: true });
        await host.dispose();
        host = null;
        trackedSessions.set(tracked.trackingKey, { ...recovered, trackingKey: tracked.trackingKey });
        host = await startControl();
        const successor = await readAgentRuntimeDaemonServiceAuthorityForVerifiedMarker(warm.retainedAuthority);
        expect(successor?.httpPort).toBe(host.runtime.controlPort);
        expect(successor?.capability !== undefined && successor.httpPort !== warm.incumbentPort).toBe(true);
        await warm.open();
        expect(await readOpenings()).toEqual([firstOpening, changedOpening, firstOpening, firstOpening]);

        await createRequesterSessionCredentialCustody({ credentials: secondCredentials, attribution: secondAttribution,
          sessionId: secondSessionId, homeServerIdentityId, happyHomeDir: fixture.home });
        await writeSessionMarker({ trackingKey: secondTracked.trackingKey, pid: secondTracked.pid,
          happySessionId: secondSessionId, startedBy: 'terminal', cwd: fixture.directory,
          processStartTimeMs: secondTracked.processStartTimeMs, processCommandHash: secondTracked.processCommandHash });
        trackedSessions.set(secondTracked.trackingKey, secondTracked);
        const second = await resumeThroughRunner('other-guest', 'gamma', secondTracked);
        try {
          await second.open();
          await warm.open();
          await second.open();
        } finally {
          await release('other-guest', secondSessionId);
        }
        const secondOpening = { ...firstOpening, args: ['other-guest-argument'], literal: 'other-guest-literal', secret: 'other-guest-key' };
        expect((await readOpenings()).slice(4)).toEqual([secondOpening, firstOpening, secondOpening]);

        // The Computer's local process identity no longer matches the second claim.
        const readIdentity = vi.mocked(processIdentity.readProcessIdentityByPid);
        await readIdentity.withImplementation(async pid =>
          pid === process.pid ? { ...foreground, pid, processStartTimeMs: foreground.processStartTimeMs! + 1 } : await readProcessIdentity(pid),
        async () => {
          await expect(second.initialize()).rejects.toThrow('Runner Agent canonical session authority is unavailable');
        });
        expect(await readOpenings()).toHaveLength(7);
      } finally {
        await host?.dispose();
        await Promise.all([...new Set([tracked, ...trackedSessions.values()].map(item => item.requesterSessionRuntimeContext))]
          .map(context => context?.dispose()));
        await Promise.all(machines.map(machine => machine.shutdown()));
        await removeTestServerProfile(profile);
        await channel.close();
        withdrawActiveProjectAccountRowsSnapshot();
        vi.stubGlobal('fetch', networkFetch);
        restoreAxios();
        await home.close();
      }
    });
  });
});
