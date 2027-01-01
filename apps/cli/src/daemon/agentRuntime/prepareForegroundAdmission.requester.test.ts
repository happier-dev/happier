import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { join, relative, isAbsolute } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { AccountSettingsSchema, applyAccountSettingsSavedSecretMutation, FeaturesResponseSchema, PluginManifestV2Schema, SavedSecretResourceMaterialsResponseV1Schema,
  sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { type RequesterSessionCurrentnessPurposeV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import type { SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { configuration } from '@/configuration';
import { createWithheldRequesterAccountSettings } from '@/settings/accountSettings/withheldRequesterAccountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { commitActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createRequesterSessionCredentialCustody, resolveRequesterSessionBootstrap, resolveRequesterSessionBootstrapFromCustody } from '../sessionEncryption/requesterSessionCredentials';
import { withRealForegroundAdmissionFixture } from './foregroundAdmission.testkit';
import { createExternalConnectedAccountForegroundFixture, createForegroundPurposeOwnerFixture } from './prepareForegroundAdmission.connectedServices.testkit';
import type { PrepareForegroundAgentRuntimeAdmissionDependencies } from './prepareForegroundAdmission';
import { createRequesterSessionRuntimeContext, resolveRequesterSessionRuntimeDirectories } from '../sessionEncryption/createRequesterSessionRuntimeContext';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { resolveQualifiedConnectedAccountAtomicV4Negotiation } from '@/api/client/qualifiedConnectedAccountApi';
import { promoteForegroundDaemonServiceAuthority } from './promoteForegroundDaemonServiceAuthority';
import { readSessionMarker, writeSessionMarker } from '../sessionRegistry';
import type { TrackedSession } from '../types';
import { resolveAgentCliLaunchSpec } from '@/packagedRuntime/managedTools/requireAgentCliLaunchSpec';
import { buildPluginSettingsFieldQualifiedId } from '@happier-dev/protocol/plugins/contributions/ui';
import { AdmittedAgentAccountSettingsV1Schema, retainAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { ProfileRecordV1Schema, sealProfileRecordContentV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { ACCOUNT_SECURITY_PATH_V1, AccountSecurityGetResponseV1Schema } from '@happier-dev/protocol/auth/accountSecurity';
import { createRequesterSessionControlRuntimeFixture } from '../testkit/requesterSessionControlRuntimeFixture';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, type ProjectAccountRowKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { AgentSessionConnectedAccountsV1Schema } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { buildQualifiedConnectedAccountLocalSubjectId } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

describe('foreground requester Account admission through protected custody', () => {
  /** A vault that answers with the address and sign-in it was handed. */
  const vault = definePlugin({ id: 'acme.vault', version: '1.0.0', displayName: 'Vault', entrypoints: { daemon: './daemon.mjs' },
    settings: { connection: { version: 1, title: 'Vault', target: { kind: 'plugin' }, scope: 'account', fields: [
      { id: 'address', title: 'Address', schema: { type: 'string' } },
      { id: 'token', title: 'Token', schema: { type: 'string' }, secret: true },
    ] } },
    secretSources: { vault: { declaration: { title: 'Vault' }, runtime: { async acquire(_input, { services }) {
      const address = await services.settings.forScope({ kind: 'account' }).get('address');
      return { ok: true, value: `${address} ${await services.secrets.get('token', { sourceKind: 'inline' })}` };
    } } } } });

  it('claims Bob Profile material without publishing Bob as Alice, and refuses disposed custody or a revoked new admission', async () => {
    const service = { pluginId: 'acme.credentials', localId: 'native' } as const;
    const alicePurpose = createExternalConnectedAccountForegroundFixture({ service, materializationKinds: ['files'],
      accountStatusConsent: { notice: 'Read provider account status.', learnMoreUrl: 'https://provider.test/help' },
      launch: { stateSharingDescriptor: { providerSupportStatus: 'supported',
        config: { supported: true, modes: ['copied'], entries: [{ path: 'config.toml', mode: 'force_copied' }] },
        state: { supported: true, modes: ['isolated'], entries: [], symlinkUnavailableDegradePolicy: 'degrade_to_isolated' },
        authIsolation: { mode: 'materialized_home', secretEntries: ['auth.json'] },
        nativeHome: { environmentKey: 'ACME_NATIVE_HOME', defaultRelativePath: '.acme-native-home', materializedDirectoryName: 'native' } } },
      materializeAccount: async () => { throw new Error('Bob foreground must never open Alice native Account'); } });
    let bobFile = '';
    const bobPurpose = createForegroundPurposeOwnerFixture({ consumer: alicePurpose.purpose.consumer,
      service, accountId: 'bob-connected-account', materializeAccount: async ({ account, request }) => {
        expect(account.accountId).toBe('bob-connected-account');
        expect(request).toEqual({ kind: 'files', fileIds: ['auth.json'] });
        return { kind: 'files', files: { 'auth.json': await readFile(bobFile) } };
      } });
    const plugins = alicePurpose.plugins.map(plugin => {
      const manifest = PluginManifestV2Schema.parse(plugin.manifest);
      const agent = manifest.contributes.agents?.[0];
      if (!agent) return { ...plugin, manifest };
      return { ...plugin, manifest: PluginManifestV2Schema.parse({ ...manifest, contributes: { ...manifest.contributes, settings: [{
        id: 'preferences', version: 1, title: 'Preferences', target: { kind: 'agent', agent: agent.id },
        scope: 'account', fields: [{ id: 'summaries', title: 'Summaries', schema: { type: 'string' },
          default: 'automatic', levels: { scope: 'agent', places: ['team', 'home', 'project', 'preset'] } },
        { id: 'groupSummaries', title: 'Group summaries', schema: { type: 'string' },
          default: 'automatic', levels: { scope: 'agent', places: ['group'] } }],
      }] } }) };
    });
    await withRealForegroundAdmissionFixture({ plugins: [...plugins, { manifest: vault.manifest,
      files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: vault.activate }) }],
      runtimeOptions: { connectedAccounts: alicePurpose.owner } }, async fixture => {
      const admittedService = await fixture.runtime.registry.connectedAccountContributions?.resolve(service);
      expect(admittedService?.ref).toEqual(service);
      expect(admittedService?.isCurrent()).toBe(true);
      const agentRequest = alicePurpose.requestFor(fixture.runtime.registry);
      expect(resolveAgentCliLaunchSpec(agentRequest.agentId, {
        catalogSnapshot: fixture.runtime.registry.contributes,
      })).not.toBeNull();
      bobFile = join(fixture.directory, 'bob-native-auth');
      await writeFile(bobFile, new Uint8Array([0, 255, 17, 99]));
      const aliceNativeHome = join(fixture.directory, 'alice-native-home');
      await mkdir(aliceNativeHome);
      await writeFile(join(aliceNativeHome, 'config.toml'), 'alice-private-config');
      const app = fastify();
      const origin = new URL(configuration.serverUrl).origin;
      const activeServerDir = configuration.activeServerDir;
      // Home HTTP authenticates the fixture; real Account owners also inspect its subject.
      const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 1,
        provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.fixture`, encryption: null } as const;
      const attribution = { serverId: configuration.activeServerId, accountId: 'bob', machineId: 'machine-1', installationId: 'install-1' };
      const sessionId = 'bob-foreground-session';
      const reference = 'happier:shared-secret:v1:bob-profile-secret';
      const linkedReference = 'happier:shared-secret:v1:bob-linked-secret';
      let granted = true;
      const keyPair = installationKeyPairFixture();
      const reads: Array<{ path: string; bearer?: string }> = [];
      const settings = applyAccountSettingsSavedSecretMutation({
        connectedServicesAccountUsageReadsByServiceIdV1: {
          [buildQualifiedConnectedAccountLocalSubjectId({ service, accountId: 'bob-connected-account' })]: true,
        },
      }, { kind: 'replacePluginSecret', target: { pluginId: 'acme.vault', localId: 'token' }, expectedSecretId: null,
        expectedSecretUpdatedAt: null, secretId: 'happier:shared-secret:v1:bob-vault-token' }).settings;
      const profile = ProfileRecordV1Schema.parse({ v: 1, id: 'bob-profile', enabled: true, promptStack: [],
        secretBindings: { BOB_PROFILE_SECRET: reference, BOB_LINKED_SECRET: linkedReference }, definition: { kind: 'legacy', profile: {
          id: 'bob-profile', name: 'Bob Profile',
          envVarRequirements: [{ name: 'BOB_PROFILE_SECRET', kind: 'secret', required: true },
            { name: 'BOB_LINKED_SECRET', kind: 'secret', required: true }], environmentVariables: [],
          defaultPermissionModeByTargetKey: {}, compatibilityByTargetKey: {}, isBuiltIn: false,
          createdAt: 1, updatedAt: 1, version: '1.0.0',
        } } });
      const pluginId = plugins.find(plugin => plugin.manifest.contributes.agents?.length)!.manifest.id;
      const summaries = buildPluginSettingsFieldQualifiedId({
        pluginId, scope: 'account', contributionId: 'preferences', fieldId: 'summaries',
      });
      const preset = ProfileRecordV1Schema.parse({ v: 1, id: 'bob-preset', enabled: true, secretBindings: {},
        definition: { kind: 'inline', profile: {
          v: SESSION_PRESET_BODY_VERSION, id: 'bob-preset', name: 'Bob Preset', createdAt: 1, updatedAt: 1,
          settings: { [summaries]: 'preset-summary' },
        } },
      });
      const features = FeaturesResponseSchema.parse({ features: { teams: { enabled: true } },
        capabilities: { serverIdentity: { serverIdentityId: 'srv_foreground_home' } } });
      app.addHook('onRequest', async request => { reads.push({ path: request.url, bearer: request.headers.authorization }); });
      app.get('/v1/features', async () => features);
      app.get('/v1/features/authenticated', async () => features);
      app.get('/v1/account/profile', async () => ({ id: 'bob' }));
      app.get(ACCOUNT_SECURITY_PATH_V1, async () => AccountSecurityGetResponseV1Schema.parse({
        v: 1, encryptionMode: 'plain', nativeEmail: null,
        password: { status: 'not_enrolled', revision: null },
      }));
      app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
      app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, updatedAt: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null }));
      app.get('/v2/account/settings', async () => ({ version: 1, content: { t: 'plain', v: settings } }));
      app.get('/v1/artifacts', async (request) => artifactListResponse(request.url, []));
      const projectDirectory = join(fixture.directory, 'project');
      const brokenProjectDirectory = join(fixture.directory, 'broken-project');
      await Promise.all([mkdir(projectDirectory), mkdir(brokenProjectDirectory)]);
      const projectRows = [
        { projectKey: 'bob-project', rootPath: projectDirectory, limit: 4 },
        { projectKey: 'bob-broken-project', rootPath: brokenProjectDirectory, limit: 'invalid' },
      ].flatMap(({ projectKey, rootPath, limit }) => {
        const key = { kind: 'project-session-defaults', serverId: attribution.serverId, projectKey } satisfies ProjectAccountRowKeyV1;
        return [
          createPlainProjectAccountRefRow({ id: projectKey, projectKey, serverId: attribution.serverId,
            machineId: attribution.machineId, rootPath, createdAtMs: 1 }),
          { key, revision: 1, content: { t: 'plain', v: { key, value: { settings: { coordinationWorkAtOnce: { limit }, [summaries]: 'project-summary' } } } } },
        ];
      });
      app.post(`${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/:operation`, async (request, reply) => {
        const response = projectAccountRowsReadHttpResponse(projectRows, request.url, request.body);
        return reply.code(response.status).send(response.data);
      });
      app.post('/v1/home/governance/get', async () => ({ homeDefaults: {
        settings: { coordinationWorkAtOnce: { limit: 8 } },
      } }));
      app.get('/v1/account/entity-rows/profiles/reference-guard', async () => ({ status: 'ready', revision: 1 }));
      app.get('/v1/account/entity-rows/profiles/transfer', async () => ({ status: 'absent' }));
      app.get('/v1/account/entity-rows/profiles', async () => ({ status: 'listed', rows: [profile, preset].map(record => ({ id: record.id, revision: 1,
        content: sealProfileRecordContentV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain' }), mode: 'plain', material: null, record }) })), nextCursor: null,
        complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: { status: 'absent' } }));
      app.get('/v1/machines/machine-1', async (_request, reply) => granted
        ? { machine: MachinePublishedRowV1Schema.parse({ id: 'machine-1', installationId: 'install-1',
          metadata: 'opaque-machine-content', metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
          revokedAt: null, replacedByMachineId: null,
          access: { custodian: { accountId: 'alice', displayName: 'Alice' },
            role: 'manage', resourceMode: 'plain', accessState: 'ready' } }) }
        : reply.code(404).send({ error: 'machine_unavailable' }));
      app.post('/v1/machines/machine-1/admission/verify', async (request, reply) => {
        const body = request.body as { context: SocketRpcMachineAdmissionContextV1; method?: string;
          purpose?: RequesterSessionCurrentnessPurposeV1;
          proof: Parameters<typeof verifyMachineInstallationProof>[0]['proof'] };
        const valid = verifyMachineInstallationProof({ publicKey: keyPair.publicKey, proof: body.proof,
          payload: { version: 1, accountId: 'alice', machineId: 'machine-1', installationId: 'install-1',
            rpcAdmission: { context: body.context,
              ...(body.purpose ? { purpose: body.purpose } : { method: body.method }) } } });
        return valid && granted ? { v: 1, ok: true } : reply.code(403).send({ error: 'access_denied' });
      });
      app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({ id: sessionId,
        encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'machine-1' }), dataEncryptionKey: null, share: null }) }));
      app.get('/v1/account/saved-secrets/resources/materials', async () => SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [
        ['bob-profile-secret', { v: 1, name: 'Bob secret', kind: 'apiKey', value: 'bob-profile-value' }] as const,
        ['bob-linked-secret', { v: 2, name: 'Bob secret', kind: 'apiKey', source: { kind: 'external',
          contribution: { pluginId: 'acme.vault', localId: 'vault' }, account: 'team', reference: 'field' } }] as const,
        ['bob-vault-token', { v: 1, name: 'Bob secret', kind: 'apiKey', value: 'bob-vault-token' }] as const,
      ].map(([resourceId, content]) => ({
        resourceId, encryptionMode: 'plain', recipientEnvelope: null,
        entry: { ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship: 'recipient', name: 'Bob secret', kind: 'apiKey',
          ownerAccountId: 'bob', revision: 1, materialStatus: 'ready',
          capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }),
      })) }));
      app.get('/v1/account/plugin-settings/acme.vault', async () => ({ status: 'present', revision: 1,
        content: { t: 'plain', v: { v: 1, values: { address: 'https://bob-vault.test' } } } }));
      await app.ready();
      const restore = installAxiosFastifyAdapter({ app, origin });
      const originalFetch = globalThis.fetch;
      // Home HTTP and socket transports are redirected; Profile, Saved Secret and installation admission owners stay real.
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        expect(url.origin).toBe(origin);
        const method = input instanceof Request ? input.method : init?.method ?? 'GET';
        if (method !== 'GET' && method !== 'POST') throw new Error(`Unexpected fixture method: ${method}`);
        const response = await app.inject({ method, url: `${url.pathname}${url.search}`,
          headers: Object.fromEntries(new Headers(init?.headers).entries()),
          ...(typeof init?.body === 'string' ? { payload: init.body } : {}) });
        return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
      });
      let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | null = null;
      let disposeBootstrap: (() => Promise<void>) | undefined;
      try {
        channel = await createRequesterCurrentnessSocketHarness();
        const homeFeatures = await fetchServerFeaturesSnapshot({ serverUrl: origin, token: credentials.token, projection: 'authenticated' });
        const homeServerIdentityId = readServerIdentityIdFromFeaturesSnapshot(homeFeatures);
        if (!homeServerIdentityId) throw new Error('Observed requester Home identity unavailable');
        const machineAdmissionBoundary = { machineId: 'machine-1', daemonToken: 'alice-daemon',
          isHomeCurrent: () => true, getObservedServerIdentityId: () => homeServerIdentityId,
          readInstallation: () => ({ installationId: 'install-1', privateKey: keyPair.secretKey }) };
        await createRequesterSessionCredentialCustody({ happyHomeDir: fixture.home, sessionId, attribution, credentials,
          homeServerIdentityId });
        const recoverBootstrap = () => resolveRequesterSessionBootstrap({ happyHomeDir: fixture.home, sessionId, attribution,
          serverHttpBaseUrl: origin, machineAdmissionBoundary });
        const bootstrap = await recoverBootstrap();
        disposeBootstrap = bootstrap?.dispose;
        expect(bootstrap).not.toBeNull();
        if (!bootstrap) throw new Error('Real Bob bootstrap unavailable');
        const alice = commitActiveAccountSettingsSnapshot({ source: 'network', scopeKey: 'alice-account-scope',
          settings: AccountSettingsSchema.parse({ coordinationWorkAtOnce: { limit: 2 } }), settingsVersion: 7, settingsSecretsReadKeys: [], loadedAtMs: 1 }).snapshot;
        const snapshot = bootstrap.savedSecretOperationContext.readSnapshot();
        if (!snapshot?.scopeKey) throw new Error('Real private Bob settings unavailable');
        expect(snapshot.profileCatalog).toBeUndefined();
        const dependencies: PrepareForegroundAgentRuntimeAdmissionDependencies = { requesterSessionBootstrap: bootstrap, connectedAccountsOwner: bobPurpose.owner,
          activateSessionPurposeBindings: bobPurpose.owner.activateSessionPurposeBindings,
          resolveExternalAgentSessionPurposeBindingSnapshot: async ({ authorizedPurposes, signal }) =>
            await bobPurpose.owner.resolveCurrentSessionPurposeBindingSnapshot({ authorizedPurposes, signal }),
          connectedServicesMaterializationBaseDir: join(fixture.home, 'bob-materialized') };
        const withheldSettings = createWithheldRequesterAccountSettings(credentials, 1);
        const withheldBootstrap: typeof bootstrap = {
          ...bootstrap, settingsWithheld: true, accountSettingsContext: withheldSettings,
          savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
            credentials, snapshot: withheldSettings, settingsWithheld: true, serverHttpBaseUrl: origin,
            isCurrent: () => bootstrap.isCurrent(),
          }),
        };
        const beforeWithheld = reads.length;
        const withheld = await fixture.prepare({ ...agentRequest, sessionId }, {
          ...dependencies, requesterSessionBootstrap: withheldBootstrap,
        });
        expect(withheld.ok, withheld.ok ? undefined : JSON.stringify(withheld.error)).toBe(true);
        if (!withheld.ok) throw new Error(withheld.error.code);
        expect(withheld.prepared.agentAccountSettings?.decisions.summaries).toMatchObject({
          decision: { status: 'unavailable', source: 'team', failure: {
            errorCode: 'requester_account_material_unavailable',
            failureCause: { nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 },
          } },
          value: 'automatic',
        });
        expect(withheld.prepared.agentAccountSettings?.decisions.groupSummaries).toMatchObject({
          decision: { status: 'unavailable', source: 'member', failure: {
            errorCode: 'requester_account_material_unavailable',
            failureCause: { nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 },
          } },
          value: 'automatic',
        });
        expect(reads.slice(beforeWithheld).filter(({ path }) => path.startsWith('/v1/account/plugin-settings/'))).toEqual([]);
        await withheld.prepared.cleanup();

        const request = { ...agentRequest, sessionId, existingSessionId: sessionId, profileId: 'bob-profile', profileRecordRevision: 1,
          accountSettingsScopeKey: snapshot.scopeKey, accountSettingsVersion: snapshot.settingsVersion };
        for (const { directory, limit } of [{ directory: projectDirectory, limit: 4 }, { directory: fixture.directory, limit: 8 }]) {
          const fresh = await fixture.prepare({ ...request, directory, existingSessionId: undefined, sessionBirth: {} }, {
            ...dependencies, commitSessionBirth: async () => ({ ok: true, sessionId }),
          });
          expect(fresh).toMatchObject({ ok: true, prepared: { initialWorkCapacityLimit: limit } });
          if (fresh.ok) await fresh.prepared.cleanup();
        }
        const presetStart = await fixture.prepare({
          ...request, profileId: preset.id, directory: projectDirectory, existingSessionId: undefined, sessionBirth: {},
        }, { ...dependencies, commitSessionBirth: async () => ({ ok: true, sessionId }) });
        expect(presetStart).toMatchObject({ ok: true });
        if (!presetStart.ok) throw new Error(presetStart.error.code);
        try {
          const admitted = AdmittedAgentAccountSettingsV1Schema.parse(presetStart.prepared.agentAccountSettings);
          const retained = retainAgentAccountStartSettingsV1(undefined, admitted);
          expect(Object.values(retained ?? {})).toContainEqual(expect.objectContaining({
            value: 'preset-summary', source: 'preset', agent: expect.objectContaining({ fieldId: 'summaries' }),
          }));
        } finally {
          await presetStart.prepared.cleanup();
        }
        expect(reads).toContainEqual({ path: '/v1/home/governance/get', bearer: `Bearer ${credentials.token}` });
        const broken = await fixture.prepare({
          ...request, directory: brokenProjectDirectory, existingSessionId: undefined, sessionBirth: {},
        }, { ...dependencies, commitSessionBirth: async () => ({ ok: true, sessionId }) });
        expect(broken).toMatchObject({ ok: true, prepared: {
          workCapacityUnavailable: { status: 'repair_required', source: 'personal-project' },
        } });
        if (broken.ok) {
          expect(broken.prepared).not.toHaveProperty('initialWorkCapacityLimit');
          await broken.prepared.cleanup();
        }
        const prepared = await fixture.prepare(request, dependencies);
        expect(prepared.ok, prepared.ok ? undefined : JSON.stringify(prepared.error)).toBe(true);
        if (!prepared.ok) throw new Error(`Bob foreground refused: ${prepared.error.code}`);
        // The terminal holds exports this daemon may lack, so it is told to keep its own out.
        expect(prepared.prepared.withholdsHostEnvironment).toBe(true);
        expect(bootstrap.savedSecretOperationContext.readSnapshot()?.profileCatalog).toMatchObject({ status: 'ready', source: 'destination' });
        const claim = await prepared.prepared.claim({ canonicalSessionId: sessionId, httpPort: 43127,
          foregroundSatisfiedProfileSecretRequirementNames: [], nativeHomeSourceEnvironmentValue: aliceNativeHome });
        expect(claim, claim.ok ? undefined : JSON.stringify(claim)).toMatchObject({
          ok: true, environment: { BOB_PROFILE_SECRET: 'bob-profile-value',
            // Linked to a vault: read with Bob's own address and sign-in, on Alice's computer.
            BOB_LINKED_SECRET: 'https://bob-vault.test bob-vault-token' } });
        if (!claim.ok) throw new Error('Bob native Account claim refused');
        expect(AgentSessionConnectedAccountsV1Schema.parse(claim.sessionConnectedAccounts)).toEqual([
          { purpose: bobPurpose.binding.purpose.purpose, account: { service, accountId: 'bob-connected-account' }, accountStatusConsented: true },
        ]);
        const nativeHome = claim.environment.ACME_NATIVE_HOME;
        if (!nativeHome) throw new Error('Bob isolated native Account home unavailable');
        const requesterDirectories = resolveRequesterSessionRuntimeDirectories({ activeServerDir,
          connectedServicesMaterializationBaseDir: dependencies.connectedServicesMaterializationBaseDir!, attribution });
        const requesterNativeHomePath = relative(requesterDirectories.activeServerDir, nativeHome);
        expect(isAbsolute(requesterNativeHomePath)).toBe(false);
        expect(requesterNativeHomePath.split(/[\\/]/)).not.toContain('..');
        expect(await readFile(join(nativeHome, 'auth.json'))).toEqual(Buffer.from([0, 255, 17, 99]));
        await expect(readFile(join(nativeHome, 'config.toml'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(aliceNativeHome, 'config.toml'), 'utf8')).toBe('alice-private-config');
        expect(getActiveAccountSettingsSnapshot()).toBe(alice);
        expect(await fixture.prepare({ ...request, attemptId: 'stale-profile-selection', profileRecordRevision: 2 }, dependencies))
          .toMatchObject({ ok: false, error: { code: 'profile_launch_unavailable',
            profileRefusal: { profileId: profile.id, reason: 'profile_changed' } } });
        const wrongTarget = await fixture.prepare({ ...request, attemptId: 'other-session-claim' }, dependencies);
        expect(wrongTarget.ok).toBe(true);
        if (!wrongTarget.ok) throw new Error('Current Bob foreground preparation failed');
        expect(await wrongTarget.prepared.claim({ canonicalSessionId: 'alice-session', httpPort: 43127,
          foregroundSatisfiedProfileSecretRequirementNames: [] })).toMatchObject({ ok: false });
        const pending = await fixture.prepare({ ...request, attemptId: 'lost-grant-attempt' }, dependencies);
        expect(pending.ok).toBe(true);
        if (!pending.ok) throw new Error('Current Bob foreground preparation failed');
        const trackedSessions = new Map<SessionTrackingKey, TrackedSession>();
        // The runtime owns its bootstrap; foreground preparation keeps its independent acquisition current.
        const runtimeBootstrap = await resolveRequesterSessionBootstrapFromCustody({ happyHomeDir: fixture.home,
          serverId: attribution.serverId, sessionId, serverHttpBaseUrl: origin, expectedAttribution: attribution,
          machineAdmissionBoundary });
        if (!runtimeBootstrap) throw new Error('Real requester runtime bootstrap unavailable');
        let runtime: Awaited<ReturnType<typeof createRequesterSessionRuntimeContext>> = null;
        let host: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | null = null;
        const runtimeRegistry = new ConnectedServiceRuntimeRegistry();
        try {
          host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: fixture.home,
            activeServerDir, serverId: attribution.serverId, serverHttpBaseUrl: origin,
            machineId: attribution.machineId, custodianAccountId: 'alice',
            credentials: { token: 'alice-daemon', encryption: null },
            connectedServicesMaterializationBaseDir: join(fixture.home, 'alice-runtime-materialized'),
            registry: runtimeRegistry, trackedSessions, getRequester: () => runtime,
            resolveQualifiedConnectedAccountV4Support: () => resolveQualifiedConnectedAccountAtomicV4Negotiation(homeFeatures) });
          runtime = await createRequesterSessionRuntimeContext({ providerAccountUsageStore: createProviderAccountUsageStore(), bootstrap: runtimeBootstrap,
            activeServerDir: join(fixture.home, 'bob-runtime-server'), connectedServicesMaterializationBaseDir: join(fixture.home, 'bob-runtime-materialized'),
            resolveQualifiedConnectedAccountV4Support: () => resolveQualifiedConnectedAccountAtomicV4Negotiation(homeFeatures), coordinatorInput: {
              machineId: 'machine-1', machineIdProvider: () => 'machine-1', runtimeId: 'foreground-runtime', happyHomeDir: fixture.home,
              logger: { debug: () => {}, info: () => {}, warn: () => {} }, processEnv: {
                HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0' },
              trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: runtimeRegistry,
              connectedServiceAuthGroupPreTurnSwitchCoordinator: host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator,
            } });
          if (!runtime) throw new Error('Real requester runtime unavailable');
          const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(fixture.foregroundPid), pid: fixture.foregroundPid, happySessionId: sessionId,
            startedBy: 'happy directly - likely by user from terminal',
            processStartTimeMs: claim.authority.runner.processStartTimeMs,
            processCommandHash: claim.authority.runner.processCommandHash };
          trackedSessions.set(tracked.trackingKey, tracked);
          await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId, startedBy: 'terminal',
            processStartTimeMs: tracked.processStartTimeMs, processCommandHash: tracked.processCommandHash });
          const promotion = { happyHomeDir: fixture.home, publicReleaseRing: configuration.publicReleaseRing,
            trackedSessions, canonicalSessionId: sessionId, foregroundPid: fixture.foregroundPid,
            authorityFilePath: prepared.prepared.authorization.authorityFilePath,
            retainedAgent: claim.authority.retainedAgent, runner: claim.authority.runner,
            capabilityDigest: claim.authority.capabilityDigest, invocationContext: claim.invocationContext,
            requesterSessionRuntimeContext: runtime };
          expect(await promoteForegroundDaemonServiceAuthority(promotion)).toBe(true);
          expect(tracked.requesterSessionRuntimeContext).toBe(runtime);
          expect(tracked.requesterWorkAttributionV1).toEqual(attribution);
          const promotedMarker = await readSessionMarker(tracked.trackingKey);
          expect(promotedMarker).toMatchObject({ happySessionId: sessionId,
            agentRuntimeDaemonServiceAuthorityFilePath: promotion.authorityFilePath,
            requesterWorkAttributionV1: attribution });
          expect(promotedMarker).not.toHaveProperty('requesterSessionRuntimeContext');
          expect(JSON.stringify(promotedMarker)).not.toContain(credentials.token);
          expect(JSON.stringify(promotedMarker)).not.toContain(Buffer.from(keyPair.secretKey).toString('base64'));
          await prepared.prepared.cleanup();
          const contextAdmission = await fixture.prepare({ ...request, attemptId: 'bob-runtime-native-home' }, {
            ...dependencies, requesterSessionBootstrap: runtime.bootstrap, requesterSessionRuntimeContext: runtime,
          });
          expect(contextAdmission.ok, contextAdmission.ok ? undefined : contextAdmission.error.code).toBe(true);
          if (!contextAdmission.ok) throw new Error('Real requester runtime admission refused');
          const contextClaim = await contextAdmission.prepared.claim({ canonicalSessionId: sessionId, httpPort: 43127,
            foregroundSatisfiedProfileSecretRequirementNames: [], nativeHomeSourceEnvironmentValue: aliceNativeHome });
          expect(contextClaim.ok, contextClaim.ok ? undefined : contextClaim.error.code).toBe(true);
          if (!contextClaim.ok) throw new Error('Real requester runtime native-home claim refused');
          const contextNativeHome = contextClaim.environment.ACME_NATIVE_HOME;
          if (!contextNativeHome) throw new Error('Real requester runtime native home unavailable');
          const contextNativeHomePath = relative(runtime.activeServerDir, contextNativeHome);
          expect(isAbsolute(contextNativeHomePath)).toBe(false);
          expect(contextNativeHomePath.split(/[\\/]/)).not.toContain('..');
          const contextPromotion = { ...promotion,
            authorityFilePath: contextAdmission.prepared.authorization.authorityFilePath,
            retainedAgent: contextClaim.authority.retainedAgent, runner: contextClaim.authority.runner,
            capabilityDigest: contextClaim.authority.capabilityDigest, invocationContext: contextClaim.invocationContext };
          expect(await promoteForegroundDaemonServiceAuthority(contextPromotion)).toBe(true);
          await runtime.dispose();
          expect(await bootstrap.isCurrent()).toBe(true);
          expect(await promoteForegroundDaemonServiceAuthority(contextPromotion)).toBe(false);
          await contextAdmission.prepared.cleanup();
          expect(await fixture.prepare({ ...request, attemptId: 'disposed-runtime' }, {
            ...dependencies, requesterSessionRuntimeContext: runtime,
          })).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
          granted = false;
          expect(await recoverBootstrap()).toBeNull();
          // Revocation refuses fresh recovery; explicit disposal retires already
          // admitted foreground preparation at its existing local lifetime.
          await bootstrap.dispose();
          expect(await pending.prepared.claim({ canonicalSessionId: sessionId, httpPort: 43127,
            foregroundSatisfiedProfileSecretRequirementNames: [] })).toMatchObject({ ok: false });
          expect(await fixture.prepare({ ...request, attemptId: 'lost-grant-before-prepare' }, dependencies)).toMatchObject({ ok: false });
          expect(getActiveAccountSettingsSnapshot()).toBe(alice);
          for (const read of reads) {
            const path = new URL(read.path, origin).pathname;
            if (path === '/v1/machines/machine-1/admission/verify' || path === ACCOUNT_SECURITY_PATH_V1) {
              // This exact signed installation check is the custodian daemon's
              // boundary; all requester-private Home reads below belong to Bob.
              expect(read.bearer, path).toBe('Bearer alice-daemon');
            } else if (path === '/v1/features') {
              // The canonical public feature observation is intentionally
              // anonymous (serverFeaturesClient), not an Account disclosure.
              expect([undefined, `Bearer ${credentials.token}`], path).toContain(read.bearer);
            } else {
              expect(read.bearer, path).toBe(`Bearer ${credentials.token}`);
            }
          }
        } finally {
          try { await runtime?.dispose(); }
          finally {
            try { await host?.dispose(); }
            finally { await runtimeBootstrap.dispose(); }
          }
        }
      } finally {
        try { await disposeBootstrap?.(); }
        finally {
          try { await channel?.close(); }
          finally { restore(); vi.stubGlobal('fetch', originalFetch); await app.close(); }
        }
      }
    });
  });
});
