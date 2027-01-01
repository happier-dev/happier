import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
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

import { resolveAdmittedConfiguredAcpLaunchForAgent } from '@/agent/runtime/registry/engineRegistry/accountConfiguredAcp';
import { AGENT_RUNTIME_DAEMON_SERVICES_PATH, AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { AgentRuntimeRunnerBootstrapV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { configuration } from '@/configuration';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { DAEMON_CONTROL_TOKEN_HEADER } from '@/daemon/controlHttp';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { createRequesterSessionCredentialCustody, createRequesterSessionRuntimeContextResolver,
  releaseUnretainedRequesterSessionRuntimeContext, resolveRequesterSessionBootstrapFromCustody } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { hashProcessCommand, writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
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
  it('hands the claimed runner the guest\'s admitted definition on cold and warm Resume, never the installed Account\'s', async () => {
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
      const installation = installationKeyPairFixture();
      const attribution = { accountId: 'guest', serverId, machineId, installationId: 'installation' };
      vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(installed);
      const shim = (fileName: string) => writeExecutableShim({ dir: fixture.directory, fileName, contents: '#!/bin/sh\nexit 0\n' });
      const guestCommand = await shim('guest-acp');
      const installedCommand = await shim('installed-acp');
      const secretRef = formatSharedSavedSecretRefV1('guest-acp-secret');
      const guestCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [definition('alpha', 'Guest alpha', guestCommand, {
        GUEST_ACP_LITERAL: { t: 'literal', v: 'guest-literal-value' },
        GUEST_ACP_KEY: { t: 'savedSecret', secretId: secretRef },
      })] });
      // The installed Account holds the same id with another command, and one id the guest doesn't have.
      const installedCatalog = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [
        definition('alpha', 'Installed alpha', installedCommand), definition('beta', 'Installed beta', installedCommand)] });
      const agent = [...fixture.runtime.registry.contributes.agentDefinitionsById.values()]
        .find(value => value.identity?.pluginId === CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId);
      if (!agent) throw new Error('Actual Custom ACP contribution missing');

      const unexpected: string[] = [];
      const isGuest = (authorization: string | undefined) => authorization === `Bearer ${guest.token}`;
      const home = fastify();
      const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true } },
        capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } });
      home.get('/v1/features', async () => features);
      home.get('/v1/features/authenticated', async () => features);
      home.get('/v1/account/profile', async request => ({ id: isGuest(request.headers.authorization) ? 'guest' : 'installed' }));
      home.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
      home.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, updatedAt: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null }));
      home.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
      home.get(ACP_CATALOG_ROWS_ROUTE_V1, async request => AcpCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
        content: { t: 'plain', v: isGuest(request.headers.authorization) ? guestCatalog : installedCatalog } }));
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
        const valid = purpose?.kind === 'requester_session_currentness' && purpose.sessionId === sessionId
          && verifyMachineInstallationProof({ publicKey: installation.publicKey, proof, payload: { version: 1,
            accountId: 'installed', machineId, installationId: attribution.installationId, rpcAdmission: { context, purpose } } });
        return valid ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
      });
      home.get(`/v2/sessions/${sessionId}`, async (request, reply) => isGuest(request.headers.authorization)
        ? { session: createSessionRecordFixture({ id: sessionId, active: false, ownerAccountId: 'guest', share: null,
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
      const foreground = await readProcessIdentityByPid(fixture.foregroundPid);
      if (typeof foreground?.processStartTimeMs !== 'number') throw new Error('Foreground process identity unavailable');
      // The Session report that normally creates this entry is not under test; everything after it is real.
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(fixture.foregroundPid), pid: fixture.foregroundPid,
        happySessionId: sessionId, startedBy: 'happy directly - likely by user from terminal', requesterWorkAttributionV1: attribution,
        processStartTimeMs: foreground.processStartTimeMs, processCommandHash: hashProcessCommand(foreground.command) };
      trackedSessions.set(tracked.trackingKey, tracked);
      const materializationDir = join(fixture.home, 'connected-services');
      await mkdir(materializationDir, { recursive: true });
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
          readInstallation: () => ({ installationId: attribution.installationId, privateKey: installation.secretKey }) };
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
        host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: fixture.home, activeServerDir: configuration.activeServerDir,
          serverId, serverHttpBaseUrl: origin, machineId, custodianAccountId: 'installed', credentials: installed,
          connectedServicesMaterializationBaseDir: materializationDir, registry, trackedSessions, getRequester: () => null,
          resolveRequesterSessionRuntimeContext: resolveRequester,
          releaseRequesterSessionRuntimeContext: context => releaseUnretainedRequesterSessionRuntimeContext(context,
            [...trackedSessions.values()].map(item => item.requesterSessionRuntimeContext)),
          startup: { resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeServerIdentityId }) },
          resolveQualifiedConnectedAccountV4Support: () => 'indeterminate' });
        await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, startedBy: 'terminal',
          processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash });

        const post = async (path: string, token: string, value: unknown) => {
          const response = await fetch(`http://127.0.0.1:${host!.runtime.controlPort}${path}`, { method: 'POST',
            headers: { 'content-type': 'application/json', [DAEMON_CONTROL_TOKEN_HEADER]: token }, body: JSON.stringify(value) });
          const body: unknown = await response.json();
          expect(response.status, `${path}: ${JSON.stringify(body)} (unexpected Home reads: ${unexpected.join(', ')})`).toBe(200);
          return body;
        };
        const controlToken = host.runtime.controlToken;
        const admit = async (attemptId: string, definitionId: string, withDescriptor = true) => {
          const agentTarget = { kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId };
          const { machineId: _machineId, ...body } = fixture.request({ attemptId, sessionId, existingSessionId: sessionId, agentId: agent.id,
            backendTarget: projectResolvedAgentBackendTarget(agentTarget, agent.id), agentTarget,
            ...(withDescriptor ? { runtimeDescriptorV1: { v: 1 as const, agentId: agent.id, agent: { definitionId } } } : {}) });
          return ForegroundAgentRuntimeAdmissionResponseV1Schema.parse(await post(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, controlToken, body));
        };
        const release = (attemptId: string) => post(FOREGROUND_AGENT_RUNTIME_RELEASE_PATH, controlToken, { v: 1, attemptId, sessionId });
        const readBootstrap = async (admitted: Awaited<ReturnType<typeof admit>>) => {
          expect(admitted.ok, `${JSON.stringify(admitted)} (unexpected Home reads: ${unexpected.join(', ')})`).toBe(true);
          if (!admitted.ok) throw new Error(admitted.error.code);
          // The terminal holds exports this daemon may lack, so it is told to keep its own out.
          expect(admitted.launchPolicy.withholdsHostEnvironment).toBe(true);
          const text = await readFile(admitted.capability.bootstrapFilePath, 'utf8');
          // Launch material stays daemon-held: the bootstrap carries only the guest's non-secret facts.
          for (const material of [guestCommand, 'guest-literal-value', 'guest-acp-secret-value']) expect(text).not.toContain(material);
          const { launch } = AgentRuntimeRunnerBootstrapV1Schema.parse(JSON.parse(text));
          expect(launch?.configuredAcp).toMatchObject({ definitionId: 'alpha', title: 'Guest alpha' });
          if (!launch?.configuredAcp) throw new Error('Guest bootstrap has no admitted definition');
          return { capability: admitted.capability, launch, facts: launch.configuredAcp };
        };
        const resumeThroughRunner = async (attemptId: string) => {
          const { capability, launch, facts } = await readBootstrap(await admit(attemptId, 'alpha'));
          // What the foreground process does next: claim with the private admission file, then use its authority file.
          const handoff = JSON.parse(await readFile(capability.admissionFilePath, 'utf8')) as { capability: string };
          const { descriptor } = capability;
          const claimed = ForegroundAgentRuntimeClaimResponseV1Schema.parse(await post(FOREGROUND_AGENT_RUNTIME_CLAIM_PATH, handoff.capability, {
            v: 1, attemptId, provisionalSessionId: sessionId, canonicalSessionId: sessionId, foregroundPid: fixture.foregroundPid,
            pluginId: descriptor.pluginId, agentId: descriptor.agentId, occurrenceId: descriptor.occurrenceId,
            sourceCustody: descriptor.sourceCustody, capability: handoff.capability, foregroundSatisfiedProfileSecretRequirementNames: [],
          }));
          expect(claimed.ok, JSON.stringify(claimed)).toBe(true);
          if (!claimed.ok) throw new Error(claimed.error.code);
          expect(claimed.transcriptSecretValues).toEqual(['guest-acp-secret-value']);
          expect(claimed.environment).not.toHaveProperty('GUEST_ACP_KEY');
          expect(tracked.runnerAgentInvocationContext?.agentCliLaunch?.spec.resolvedPath).toBe(guestCommand);

          const authority = JSON.parse(await readFile(capability.authorityFilePath, 'utf8')) as { capability: string };
          const runnerLaunch = resolveAdmittedConfiguredAcpLaunchForAgent({ identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1,
            startupRuntimeDescriptorV1: launch.runtimeDescriptorV1, facts,
            readMaterial: async () => {
              const response = AgentRuntimeDaemonServiceResponseV1Schema.parse(await post(AGENT_RUNTIME_DAEMON_SERVICES_PATH, authority.capability, {
                v: 1, context: { token: authority.capability, sessionId },
                operation: { kind: 'admitted_facts.read', demand: { kind: 'configured_acp_launch' } } }));
              if (!response.ok || response.result.kind !== 'admitted_facts' || response.result.facts.kind !== 'configured_acp_launch') {
                throw new Error(`Admitted launch unavailable: ${JSON.stringify(response)}`);
              }
              return response.result.facts;
            } });
          if (!runnerLaunch) throw new Error('Runner did not select its admitted definition');
          const launched = await runnerLaunch.resolveHostLaunch({ cwd: fixture.directory });
          expect([launched.command, ...launched.args]).toContain(guestCommand);
          expect([launched.command, ...launched.args]).not.toContain(installedCommand);
          expect(launched.env).toMatchObject({ GUEST_ACP_LITERAL: 'guest-literal-value', GUEST_ACP_KEY: 'guest-acp-secret-value' });
        };

        await resumeThroughRunner('guest-cold');
        await release('guest-cold');
        const heldRequester = tracked.requesterSessionRuntimeContext;
        expect(heldRequester).toBeDefined();
        await resumeThroughRunner('guest-warm');
        expect(tracked.requesterSessionRuntimeContext).toBe(heldRequester);
        await release('guest-warm');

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
      } finally {
        await host?.dispose();
        await tracked.requesterSessionRuntimeContext?.dispose();
        await channel.close();
        withdrawActiveProjectAccountRowsSnapshot();
        vi.stubGlobal('fetch', networkFetch);
        restoreAxios();
        await home.close();
      }
    });
  });
});
