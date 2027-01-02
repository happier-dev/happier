import { installationXWingPublicKeyFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema, type ReviewedActionChildHttpProofV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createExternalActionAuthorizedRequestHeaders, dispatchOriginalAccountAction, projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createHttpTeamCredentialDirectMaterialClient } from '@/daemon/connectedServices/directMaterial/teamCredentialDirectMaterialClient';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '@/daemon/connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { PLUGIN_MANIFEST as AGENT37, PLUGIN as AGENT37_PLUGIN } from '../../../../../packages/plugins/machine-agent37/src/manifest';
import { PLUGIN_MANIFEST as BOAT, PLUGIN as BOAT_PLUGIN } from '../../../../../packages/plugins/machine-boat/src/manifest';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { activateContributionModule } from '@/plugins/runtime/lifecycle/activation/activateContributionModule';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { fixture as nativeFixture } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createStablePluginHttpHost } from '@/plugins/runtime/fetch/service';
import { createConnectedAccountPluginHttpPurposeHost } from '@/plugins/runtime/fetch/connectedAccountPurpose';
import type { TargetActionInvocationRegistration } from '@/plugins/runtime/invocation/targetActionRegistry';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTION_INVOKE_ACTION_ID_V1, ACTION_OPTIONS_RESOLVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
  DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
  DEPLOYMENT_LOGS_READ_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, DEPLOYMENT_PROMOTE_ACTION_ID_V1,
  DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectDeploymentReviewedCandidateV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { bindPresentUserActionConfirmationV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { PROVIDER_BROKER_ACTION_EXECUTE_PATH_V3, ProviderBrokerActionExecuteResponseV3Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { MACHINE_HTTP_LOCAL_CAPABILITY_HEADER } from '@happier-dev/iroh-native/node';
import { openTeamCredentialProviderBroker } from '@/api/client/providerBrokerApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { withTeamCredentialActionRuntime } from './teamCredentialActionRuntime';
import { logger } from '@/ui/logger';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { startTeamCredentialActionRuntimeFixture } from './teamCredentialActionRuntime.composed.testkit';

vi.mock('expo-updates', async () => (await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('two-Account declared provisioner Action material admission', () => {
  beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

  it.each([AGENT37, BOAT].flatMap(manifest => [
    { manifest, rootKind: 'generic' as const }, { manifest, rootKind: 'native-options' as const },
  ]))('admits $manifest.id direct material through a $rootKind signed root and retains it for the finite Action', async ({ manifest, rootKind }) => {
    const server = '../../../../server/sources/';
    const { createLightSqliteHarness, createAccountTokenForTests }: typeof import('../../../../server/sources/testkit/lightSqliteHarness') = await import(server + 'testkit/lightSqliteHarness');
    const { createAuthenticatedTestApp }: typeof import('../../../../server/sources/app/api/testkit/sqliteFastify') = await import(server + 'app/api/testkit/sqliteFastify');
    const { db }: typeof import('../../../../server/sources/storage/db') = await import(server + 'storage/db');
    const { createTeamDirectActionMaterialFixture }: typeof import('../../../../server/sources/app/teams/credentials/directActionMaterial.testkit') = await import(server + 'app/teams/credentials/directActionMaterial.testkit');
    const { createReleaseLessDeclarationV1 }: typeof import('../../../../server/sources/app/plugins/availability/currentDeclaration') = await import(server + 'app/plugins/availability/currentDeclaration');
    const { registerTeamCredentialResourceRoutes }: typeof import('../../../../server/sources/app/teams/credentials/registerTeamCredentialResourceRoutes') = await import(server + 'app/teams/credentials/registerTeamCredentialResourceRoutes');
    const { registerExternalActionRoutes }: typeof import('../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes') = await import(server + 'app/api/routes/actions/registerExternalActionRoutes');
    const homeId = 'srv_two_account_declared_action';
    const home = await createLightSqliteHarness({ tempDirPrefix: 'two-account-action-', initAuth: true, initEncrypt: true, env: {
      HAPPIER_FEATURE_TEAMS__ENABLED: '1', HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
      HAPPIER_SERVER_IDENTITY_ID: homeId,
    } });
    onTestFinished(home.close);
    const descriptor = manifest.contributes.connectedAccountDescriptors[0]!;
    const selected = await createTeamDirectActionMaterialFixture({ manifest, serviceId: descriptor.id,
      authenticationModeId: descriptor.authentication.defaultModeId, homeServerIdentityId: homeId });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(() => app.close());
    registerExternalActionRoutes(app);
    registerTeamCredentialResourceRoutes(app);
    const materialRequests: unknown[] = [];
    app.addHook('onRequest', async request => {
      if (request.url.endsWith('/direct-material')) materialRequests.push(request.headers);
    });
    const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const token = await createAccountTokenForTests(selected.recipient.id, { kind: 'account', authority: 'present_user' });
    const signing = installationKeyPairFixture();
    const installationId = crypto.randomUUID();
    await db.machine.update({ where: { id: selected.machine.id }, data: {
      installationId, installationPublicKey: signing.ed25519PublicKey, installationMlDsa65PublicKey: signing.publicKey, installationXWingPublicKey: installationXWingPublicKeyFixture(signing.publicKey), operationProtocolCapabilitiesRevision: 1,
    } });
    await db.pluginMachineMaterialization.create({ data: { accountId: selected.recipient.id, serverIdentityId: homeId,
      machineId: selected.machine.id, materializationId: installationId, pluginId: manifest.id, version: manifest.version,
      sourceClass: 'bundledFirstParty', portableRelease: false, archiveDigestSha256: createReleaseLessDeclarationV1(manifest).manifestDigestSha256,
      uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: new Date() } });

    const happyHomeDir = await mkdtemp(join(tmpdir(), 'two-account-action-runtime-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const controller = createPluginReloadController({ happyHomeDir });
    onTestFinished(() => controller.shutdown());
    const credentials = { token, encryption: null } as const;
    const persistence = createQualifiedConnectedAccountDaemonPersistence({ credentials, getAccountEncryptionMode: async () => 'plain',
      secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: 'two-account-fixture' }) });
    const established = createQualifiedConnectedAccountEstablishedRuntimeOwner({ credentials, reloadController: controller,
      getAccountEncryptionMode: async () => 'plain', configuration: persistence.configuration });
    let root: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
    let reviewedChild: ReviewedActionChildHttpProofV1 | undefined;
    const direct = createHttpTeamCredentialDirectMaterialClient({ token, teamId: selected.team.id, serverUrl,
      readRecipientEncryptionMaterial: async () => ({ mode: 'plain' }),
      resolvePlatformOperationRequestHeaders: async request => {
        if (!root) throw new Error('No HTTP-issued root');
        return createExternalActionAuthorizedRequestHeaders({ authorization: root, effectActionId: root.binding.actionId,
          target: root.binding.target, installationId, privateKey: signing.secretKey, ...request,
          ...(reviewedChild ? { reviewedChild } : {}) });
      } });
    const purposeRuntime = createDaemonConnectedAccountPurposeBindingRuntime({ establishedRuntimeOwner: established,
      credentialOwnerAccountId: selected.recipient.id, workerMachineId: selected.machine.id, reloadController: controller,
      resolveQualifiedConnectedAccountV4Support: () => 'advertised', openTeamDirect: direct.open,
      store: { read: async () => ({ v: 1, bindings: [] }),
        update: async () => { throw new Error('Finite Action must not change durable bindings'); }, subscribe: () => ({ dispose() {} }) } });
    const runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir, controller, runtimeOptions: {
      pluginIds: [manifest.id], connectedAccounts: purposeRuntime.owner,
      scopedActionRuntime: { credentials, actionsSettingsProvider: createActionSettingsProvider() },
    } });
    onTestFinished(runtime.dispose);
    const canonicalManifest = normalizePluginManifestV2(manifest);
    const plugin = manifest.id === AGENT37.id ? AGENT37_PLUGIN : BOAT_PLUGIN;
    const activated = await activateContributionModule({ pluginId: manifest.id,
      occurrenceId: createPluginRuntimeOccurrenceId(manifest.id), manifest: canonicalManifest,
      moduleNamespace: { activateAccount: plugin.activateAccount },
      target: { realm: 'account', artifactId: 'account-runtime', exportName: 'activateAccount' }, isOccurrenceCurrent: () => true });
    const handlers = new Map(activated.registrations.flatMap((entry): [string, TargetActionInvocationRegistration['handler']][] =>
      entry.family === 'actions' ? [[entry.localId, (body, context) => Reflect.apply(entry.value, undefined, [body, context])]] : []));
    const providerRequests: Array<{ url: string; method?: string; headers?: Readonly<Record<string, string>> }> = [];
    // The provider's HTTP response is the sole substituted business boundary.
    const services = createProductionPluginInvocationServiceOwners({ connectedAccounts: purposeRuntime.owner, loggerSink: { write() {} },
      http: createStablePluginHttpHost({ purposeHost: createConnectedAccountPluginHttpPurposeHost(purposeRuntime.owner, {
        registerRawForRedaction(seed, value): void { services.registerRawForRedaction(seed, value); },
      }), adapter: { openWebSocket: async () => { throw new Error('Unexpected provider WebSocket'); },
        request: async request => {
          providerRequests.push(request);
          const path = new URL(request.url).pathname;
          const value = manifest.id === AGENT37.id ? request.method === 'POST' ? { id: 'ab12cd34ef', status: 'running' } : { data: [] }
            : path.endsWith('/limits') ? { ok: true, type: 'limits.info', sandboxPlanKey: 'box_100', sandboxPlanDollars: 100, canStart: true,
              activeSandboxes: 0, maxActiveSandboxes: 100, billingStatus: 'active' }
            : path.endsWith('/saved-snapshots') ? { ok: true, type: 'snapshot.saved.list', snapshots: [] }
            : request.method === 'POST' ? { ok: true, type: 'sandbox.created', status: 'provisioning', ttlSeconds: null,
              sandbox: { id: 'bx_23456789', state: 'provisioning' } } : { ok: true, type: 'sandbox.list', sandboxes: [] };
          return { status: request.method === 'POST' ? manifest.id === AGENT37.id ? 201 : 202 : 200,
            finalUrl: request.url, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(value)) };
        } } }) });
    const native = nativeFixture({ fixtureManifest: canonicalManifest, actionHandlers: handlers, executionRealm: 'account',
      credentialOwner: purposeRuntime.owner, createServices: services.createServices, resolveHostBinding: services.resolveHostBinding });
    onTestFinished(() => native.targetActionInvocations.dispose());

    for (const localId of rootKind === 'native-options' ? ['options'] : ['options', 'acquire']) {
      const action = { pluginId: manifest.id, localId };
      const purpose = { consumer: action, purpose: 'cloud-api' };
      const actionInput = localId === 'options' ? {} : manifest.id === AGENT37.id
        ? { managedId: 'shared-instance', launch: { kind: 'vm', size: '2-4', region: 'eu' } }
        : { managedId: 'shared-instance', launch: { size: 'small', source: { kind: 'blank' } } };
      const requestId = crypto.randomUUID();
      const qualifiedActionId = `${manifest.id}/actions/${localId}`;
      const rootActionId = rootKind === 'native-options' ? 'machines.provisioners.options' : 'action.invoke';
      const provider = { pluginId: manifest.id, localId: manifest.contributes.machineProvisioners[0]!.id };
      const rootInput = rootKind === 'native-options' ? { homeId, controller: { machineId: selected.machine.id, installationId },
        contribution: provider, occurrenceId: native.runtimeRegistry.readPluginOccurrenceId?.(manifest.id),
        credentials: [{ purpose: { consumer: provider, purpose: 'cloud-api' }, teamId: selected.team.id,
          selection: { source: 'team_resource', resourceId: selected.resource.id, deliveryMode: 'direct', disclosedMember: selected.sourceAccount } }] }
        : { action, input: actionInput };
      const issued = await app.inject({ method: 'POST', url: `/v1/actions/${rootActionId}/execution-authorization`,
        headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: selected.machine.id,
          envelope: { v: 1, requestId, target: { kind: 'machine', machineId: selected.machine.id }, input: rootInput } } });
      expect(issued.statusCode, issued.body).toBe(200);
      root = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
      expect(root.binding.accountId).toBe(selected.recipient.id);
      reviewedChild = { actionId: qualifiedActionId, role: rootKind === 'generic' ? 'action_invoke' : localId,
        inputDigest: computeActionInputApprovalDigestV1(qualifiedActionId as ActionId, actionInput) };
      const admissionInput = { subject: { kind: 'action_operation' as const, operationId: root.binding.requestId,
        actionId: qualifiedActionId, pluginVersion: manifest.version, consumer: action, isCurrent: () => true },
        purposes: [purpose], bindings: [], signal: new AbortController().signal,
        teamResourceSelections: [{ purpose, teamId: selected.team.id, selection: { source: 'team_resource' as const,
          resourceId: selected.resource.id, deliveryMode: 'direct' as const, disclosedMember: selected.sourceAccount } }] };
      if (rootKind === 'native-options') {
        const correctChild = reviewedChild;
        reviewedChild = { ...correctChild, actionId: `${manifest.id}/actions/acquire` };
        const wrongChild = await direct.open({ resourceId: selected.resource.id,
          consumer: { kind: 'action_operation', operationId: requestId, actionId: qualifiedActionId,
            pluginVersion: manifest.version, purpose }, slot: { kind: 'connected_service_purpose', purpose }, disclosedMember: selected.sourceAccount });
        expect(wrongChild.ok).toBe(false);
        reviewedChild = correctChild;
      }
      const before = materialRequests.length;
      const admitted = await purposeRuntime.admitActionPurposeBindings(admissionInput);
      expect(admitted.kind).toBe('local');
      if (admitted.kind !== 'local') throw new Error('Expected direct Action admission');
      try {
        expect(materialRequests).toHaveLength(before + 1);
        const request = { kind: 'httpHeaders' as const, origin: manifest.id === AGENT37.id ? 'https://api.agent37.com' : 'https://boat.dev', headerNames: ['authorization'] };
        const materialize = () => purposeRuntime.owner.materialize({ purpose, serviceRefs: [selected.sourceAccount.service], request,
          exactPurposeBindingSubjectId: admitted.lease.subjectId, signal: admissionInput.signal });
        const expectedHeaders = { [manifest.id === AGENT37.id ? 'authorization' : 'Authorization']: 'Bearer shared-token' };
        expect(await materialize()).toMatchObject({ kind: 'httpHeaders', headers: expectedHeaders });
        const providerRequestsBefore = providerRequests.length;
        const outcome = await native.targetActionInvocations.invoke({ ...action, input: actionInput, surface: 'plugin', requestId,
          exactPurposeBindingSubjectId: admitted.lease.subjectId, signal: admissionInput.signal });
        expect(outcome, 'code' in outcome ? outcome.code : undefined).toMatchObject({ status: 'executed',
          value: localId === 'options' ? { dimensions: expect.any(Object) } : { kind: 'bound' } });
        const actionRequests = providerRequests.slice(providerRequestsBefore);
        if (manifest.id === AGENT37.id && localId === 'options') expect(actionRequests).toHaveLength(0);
        else expect(actionRequests.length).toBeGreaterThan(0);
        expect(actionRequests.every(request => Object.entries(request.headers ?? {}).some(([key, value]) =>
          key.toLowerCase() === 'authorization' && value === 'Bearer shared-token'))).toBe(true);
        expect(JSON.stringify(outcome)).not.toContain('shared-token');
        await db.teamCredentialResource.update({ where: { id: selected.resource.id }, data: { memberGrants: { deleteMany: {} } } });
        expect(await materialize()).toMatchObject({ kind: 'httpHeaders', headers: expectedHeaders });
        expect(materialRequests).toHaveLength(before + 1);
        await expect(purposeRuntime.admitActionPurposeBindings(admissionInput)).rejects.toMatchObject({ code: 'plugin_connected_account_direct_access_removed' });
      } finally { admitted.lease.dispose(); }
      // Each role is a new real admission against the same resource owner.
      await db.teamCredentialResource.update({ where: { id: selected.resource.id }, data: { memberGrants: { create: {
        teamMembershipId: selected.membership.id, deliveryMode: 'direct' } } } });
    }
    // The first case also loads the Server, 33 to 52 s on a worker.
  }, 180_000);
});

describe('two-Account finite broker Action through the real generic registry and native carrier', () => {
  it.each(['success', 'refusal'] as const)('preserves the Account Action %s when disposal fails', async outcome => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'broker-account-disposal-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const native = await createAdmittedPluginRuntimeFixture({ happyHomeDir, runtimeOptions: { pluginIds: [BOAT.id] } });
    onTestFinished(native.dispose);
    const diagnostic = vi.spyOn(logger, 'warnLocalFile');
    const result = { status: 'executed', value: { available: true } };
    const refusal = new PluginError({ code: 'operation_not_current', message: 'Operation ended' });
    const read = vi.fn(async () => {
      if (outcome === 'refusal') throw refusal;
      return result;
    });
    const invocation = withTeamCredentialActionRuntime({ native: native.lease,
      action: { pluginId: BOAT.id, localId: 'options' },
      account: { happyHomeDir, pluginIds: [], accountExecution: {
        credentials: { token: 'fixture-only', encryption: null }, serverId: 'disposal-fixture', serverUrl: 'http://127.0.0.1:1',
        isCurrent: () => true,
      } },
    }, registry => {
      expect(registry).not.toBe(native.lease.registry);
      const dispose = registry.dispose.bind(registry);
      vi.spyOn(registry, 'dispose').mockImplementation(async () => {
        await dispose();
        throw new Error('Account runtime disposal failed');
      });
      return read();
    });
    if (outcome === 'success') await expect(invocation).resolves.toBe(result);
    else await expect(invocation).rejects.toBe(refusal);
    expect(read).toHaveBeenCalledOnce();
    expect(diagnostic).toHaveBeenCalledWith('[provider-broker-action]', { stage: 'dispose', outcome: 'failed' });
  });

  it('refuses automatic Promote at the Home when a Team member may deploy to only one Environment', async () => {
    const fixture = await startTeamCredentialActionRuntimeFixture({
      personalShare: false, railwayRole: null, vercelTeam: true, requesterMode: 'plain',
    });
    const { shared, homeId } = fixture;
    await fixture.setColleagueRole('member');
    const { environmentId } = await fixture.createSavedEnvironment(shared.broker.id, 'members');
    const { db } = await import('../../../../server/sources/storage/db');
    const source = await db.deploymentEnvironment.findUniqueOrThrow({ where: { id: environmentId } });
    const content = { contentArtifactId: source.contentArtifactId, contentHeaderVersion: source.contentHeaderVersion,
      contentBodyVersion: source.contentBodyVersion };
    const destination = await db.deploymentEnvironment.create({ data: {
      projectSourceId: source.projectSourceId, createdByAccountId: shared.custodian.id, controllerMachineId: shared.broker.id,
      purpose: 'standard', protection: 'production', deployerMode: 'members', ...content,
    } });
    const link = await db.deploymentTargetLink.create({ data: {
      environmentId, role: 'runtime', sourceKind: 'host', hostTargetId: 'own-server', targetKind: 'ownServer',
      state: 'deployed', ...content,
    } });
    const retained = await db.deployment.create({ data: {
      environmentId, targetLinkId: link.id, operation: 'deploy', state: 'succeeded', requestKey: crypto.randomUUID(),
      actionOperationId: crypto.randomUUID(), requestedByAccountId: shared.custodian.id, ...content,
    } });
    const mint = () => fixture.app.inject({
      method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(DEPLOYMENT_PROMOTE_ACTION_ID_V1),
      headers: { authorization: `Bearer ${fixture.recipientCredentials.token}`, [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' },
      payload: { v: 1, machineId: shared.broker.id, envelope: { v: 1, requestId: crypto.randomUUID(),
        target: { kind: 'machine', machineId: shared.broker.id },
        input: { serverId: homeId, environmentId: destination.id, sourceEnvironmentId: source.id,
          sourceDeploymentId: retained.id, artifact: 'image', requestKey: crypto.randomUUID() },
      } },
    });
    const admitted = await mint();
    expect(admitted.statusCode, admitted.body).toBe(200);
    for (const [allowed, denied] of [[destination.id, source.id], [source.id, destination.id]] as const) {
      await fixture.setEnvironmentDeployerMode(allowed, 'members');
      await fixture.setEnvironmentDeployerMode(denied, 'managers');
      const refused = await mint();
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json()).toMatchObject({ error: 'credential_scope_denied' });
    }
    expect(fixture.receivedActionIds).toEqual([]);
    expect(fixture.vercelProvider.requests).toEqual([]);
  }, 180_000);

  it.each([
    { requesterMode: 'plain', actorKind: 'owner', folder: false, relend: false, deleteGrant: 'none' },
    { requesterMode: 'plain', actorKind: 'member', folder: false, relend: false, deleteGrant: 'none' },
    { requesterMode: 'e2ee', actorKind: 'member', folder: false, relend: false, deleteGrant: 'none' },
    { requesterMode: 'e2ee', actorKind: 'owner', folder: false, relend: false, deleteGrant: 'none', privateGithub: true },
    { requesterMode: 'plain', actorKind: 'owner', folder: true, relend: false, deleteGrant: 'none' },
    { requesterMode: 'plain', actorKind: 'owner', folder: true, relend: true, deleteGrant: 'none' },
    { requesterMode: 'plain', actorKind: 'owner', folder: false, relend: false, deleteGrant: 'original' },
    { requesterMode: 'plain', actorKind: 'owner', folder: false, relend: false, deleteGrant: 'recreated' },
    { requesterMode: 'plain', actorKind: 'owner', folder: false, relend: false, deleteGrant: 'none', archive: true },
    // Both Accounts are encrypted, and the member only has "Can use" on the owner's computer.
    { requesterMode: 'e2ee', actorKind: 'owner', folder: false, relend: false, deleteGrant: 'none', use: true },
  ] as const)('checks a brokered Vercel project as a $requesterMode $actorKind (folder=$folder, relend=$relend, Delete grant=$deleteGrant, private GitHub=$privateGithub, Can use=$use, archive=$archive)',
    async (testCase) => {
    const { requesterMode, actorKind, folder, relend, deleteGrant } = testCase;
    const privateGithub = 'privateGithub' in testCase;
    const use = 'use' in testCase;
    const archive = 'archive' in testCase;
    const fixture = await startTeamCredentialActionRuntimeFixture({
      personalShare: false, railwayRole: null, vercelTeam: true, requesterMode, privateGithub, custodianMode: use ? 'e2ee' : 'plain',
    });
    const { shared, homeId, serverUrl } = fixture;
    if (!shared.broker) throw new Error('Missing broker Machine');
    const action = { pluginId: fixture.manifest.id, localId: 'targets-inspect-v1' };
    let phase = 'discover Team connection';
    onTestFailed(() => console.error({ phase, brokerOpens: JSON.stringify(fixture.brokerOpens), homeRefusals: fixture.homeRefusals,
      requests: fixture.vercelProvider.requests.map(({ method, path }) => ({ method, path })) }));
    const withAppAccount = async <T>(credentials: typeof fixture.recipientCredentials,
      run: (account: import('../../../../ui/sources/sync/ops/actions/actionAccountContext').LazyActionAccountContext, signal: AbortSignal) => Promise<T>) => {
      await import('../../../../ui/sources/dev/vitestSetup');
      const { captureLazyActionAccountContext } = await import('../../../../ui/sources/sync/ops/actions/actionAccountContext');
      const { upsertServerProfile, setServerProfileIdentityForUrl, removeServerProfile } = await import('../../../../ui/sources/sync/domains/server/serverProfiles');
      const { TokenStorage } = await import('../../../../ui/sources/auth/storage/tokenStorage');
      const profile = await upsertServerProfile({ serverUrl });
      await setServerProfileIdentityForUrl(serverUrl, homeId);
      const encryption = credentials.encryption;
      const storage = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
        token: credentials.token,
        ...('refreshCredential' in credentials ? { refreshCredential: credentials.refreshCredential } : {}),
        ...(encryption?.type === 'dataKey' && encryption.contentRoot ? { encryption: {
          machineKey: Buffer.from(encryption.machineKey).toString('base64'),
          publicKey: Buffer.from(encryption.publicKey).toString('base64'),
          contentRoot: Buffer.from(encryption.contentRoot).toString('base64'),
        } } : {}),
      });
      const signal = AbortSignal.timeout(90_000);
      const account = await captureLazyActionAccountContext(profile.id, signal);
      try {
        return await run(account, signal);
      } finally {
        account.dispose();
        storage.mockRestore();
        await removeServerProfile(profile.id);
      }
    };
    const execute = async (accountId: string, machineId: string, credentials: typeof fixture.recipientCredentials,
      actionId: ActionId, input: unknown, confirm: () => Promise<boolean> = async () => true) => {
      const requestId = crypto.randomUUID();
      const target = { kind: 'machine' as const, machineId };
      const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
        runtimeAccountId: accountId, serverId: homeId, serverIdentityId: homeId, externalActionTarget: target, actionRequestId: requestId };
      return withAppAccount(credentials, async (account, signal) => {
        const { executeOriginalAccountMachineAction } = await import('../../../../ui/sources/sync/api/externalActionAccountTransport');
        const { confirmOwnUiRefusal } = await import('../../../../ui/sources/sync/ops/actions/executeMachineActionAtDaemon');
        let originalAuthorizationToken: string | undefined;
        const send = async (operand: unknown, requesterContext: Parameters<typeof confirmOwnUiRefusal>[2],
          deploymentReview?: Parameters<typeof executeOriginalAccountMachineAction>[0]['deploymentReview']) => {
          const invocation = projectExternalActionRequesterInvocationV1({
            actionId, context: requesterContext, account: { accountId, serverId: homeId, serverIdentityId: homeId }, target,
          });
          if (!invocation || !requesterContext.actionRequestId) throw new Error('Vercel requester invocation unavailable');
          const response = await executeOriginalAccountMachineAction({
            account, actionId, input: operand, requestId: requesterContext.actionRequestId, machineId,
            machineTarget: target, invocation, requesterContext, authority: 'present_user', signal,
            onDeploymentCandidateAuthorized: token => { originalAuthorizationToken = token; },
            ...(deploymentReview ? { deploymentReview } : {}),
          });
          if (!response) throw new Error('Vercel requester transport returned no result');
          return response;
        };
        let result = await send(input, context);
        if ((actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1 || actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1
          || actionId === DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 || actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1)
          && !result.ok && result.errorCode === 'action_interactive_review_required') {
          result = await confirmOwnUiRefusal(actionId, input, context, result, confirm,
            async (confirmedInput, reviewDigest, reviewedDeploymentInput) => {
              const confirmed = bindPresentUserActionConfirmationV1(actionId, confirmedInput,
                { ...context, actionRequestId: crypto.randomUUID() }, reviewDigest, reviewedDeploymentInput);
              if (reviewedDeploymentInput === undefined) return send(confirmedInput, confirmed);
              const candidate = projectDeploymentReviewedCandidateV1(reviewedDeploymentInput);
              if (!candidate || !originalAuthorizationToken) throw new Error('Missing reviewed Vercel candidate');
              return send(confirmedInput, confirmed, { candidate, originalAuthorizationToken });
            });
        }
        return { result, requestId };
      });
    };
    const actor = actorKind === 'owner'
      ? { accountId: shared.custodian.id, machineId: shared.broker.id, credentials: fixture.custodianCredentials }
      : { accountId: shared.recipient.id, machineId: shared.machine.id, credentials: fixture.recipientCredentials };
    {
      phase = 'list Vercel projects for Check';
      const [option] = await fixture.listOptions(actor.accountId);
      expect(option?.value).toMatchObject({ teamId: shared.team.id,
        selection: { source: 'team_resource', resourceId: shared.resource.id, deliveryMode: 'brokered' } });
      if (!option) throw new Error('Missing Team connection option');
      const credentialRef = option.value;
      const credentialPrincipal = { kind: 'team', teamId: shared.team.id, purpose: { consumer: action, purpose: 'deploy.manage' },
        selection: { source: 'team_resource', resourceId: shared.resource.id, deliveryMode: 'brokered' } } as const;
      phase = 'prepare the existing Team Environment';
      const environment = actorKind === 'member' && requesterMode === 'plain'
        ? await fixture.createSavedEnvironment(actor.machineId) : null;
      const draftInput = { v: 1, serverId: homeId, credentialRef, credentialPrincipal, providerAccountId: 'team_orders',
        ...(actorKind === 'owner' && !folder ? { sourceMethod: 'gitIntegration',
          repository: { kind: 'github', deployment: 'https://github.com', repository: 'team/orders' } }
          : { sourceMethod: 'upload' }), providerEnvironment: { kind: 'native', selection: { kind: actorKind === 'owner' ? 'production' : 'preview' } },
        ...(environment ? { environmentId: environment.environmentId, expectedRevision: environment.revision } : {}) };
      phase = 'Check the Vercel project';
      const checked = await execute(actor.accountId, actor.machineId, actor.credentials, ACTION_INVOKE_ACTION_ID_V1,
        { action, input: { ...draftInput, projectId: 'prj_orders' } });
      expect(checked.result, JSON.stringify(checked.result)).toMatchObject({ ok: true, result: {
        providerIdentity: { providerAccountId: 'team_orders', providerResourceId: 'prj_orders' },
        preparedNative: { projectName: 'orders' },
      } });
      if (!checked.result.ok) throw new Error('Missing inspected provider');
      const { readDeploymentTargetInspectionV1 } = await import('@happier-dev/deployments');
      expect(readDeploymentTargetInspectionV1(checked.result.result)).toMatchObject({ kind: 'ready' });
      const optionsOpens = fixture.brokerOpens.filter(open => open.consumer.actionId === formatQualifiedPluginActionId({
        pluginId: action.pluginId, localId: 'target-options-read',
      }));
      expect(optionsOpens.length).toBeGreaterThan(1);
      expect(new Set(optionsOpens.map(open => open.inputDigest)).size).toBe(optionsOpens.length);
      for (const open of optionsOpens) {
        expect(open).toMatchObject({ outcome: 'opened', reviewedChild: false,
          consumer: { operationId: checked.requestId, pluginVersion: fixture.manifest.version } });
      }
      expect(fixture.brokerOpens.at(-1)).toMatchObject({ outcome: 'opened', consumer: {
        operationId: checked.requestId, actionId: formatQualifiedPluginActionId(action), pluginVersion: fixture.manifest.version,
      } });
      if (actorKind === 'owner') {
        phase = folder ? 'Create and link the Vercel project' : 'Link the checked Vercel project';
        const linkEnvironment = await fixture.createSavedEnvironment(actor.machineId, 'members', folder, use ? 'view' : undefined);
        const { buildPlatformTargetCreateLinkInput, buildPlatformTargetLinkInput } =
          await import('../../../../ui/sources/components/projects/deployments/platformTargetLink');
        const { DeploymentTargetLinkProviderContentV1Schema } = await import('@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1');
        const linkTarget = { targetId: 'runtime', pluginId: action.pluginId, targetKind: 'vercel' } as const;
        const environmentAddress = { id: linkEnvironment.environmentId, revision: linkEnvironment.revision };
        const requestKey = crypto.randomUUID();
        const linkInput = folder || deleteGrant !== 'none' ? await buildPlatformTargetCreateLinkInput({
          serverId: homeId, target: linkTarget, environment: environmentAddress, requestKey,
          providerCreate: {
            credentialRef, credentialPrincipal: { ...credentialPrincipal,
              purpose: { consumer: { pluginId: action.pluginId, localId: 'project-create' }, purpose: 'deploy.manage' } },
            providerAccountId: 'team_orders', providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
            resourceName: 'orders', ...(folder ? { sourceMethod: 'upload' as const } : { sourceMethod: 'gitIntegration' as const,
              repository: { kind: 'github' as const, deployment: 'https://github.com', repository: 'team/orders' } }),
          },
        }) : {
          ...buildPlatformTargetLinkInput({
            target: linkTarget, environment: environmentAddress,
            provider: DeploymentTargetLinkProviderContentV1Schema.parse(checked.result.result),
          }), serverId: homeId, requestKey,
        };
        if (!linkInput) throw new Error('Missing Vercel link intent');
        const linked = await execute(actor.accountId, actor.machineId, actor.credentials, DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, linkInput);
        expect(linked.result, JSON.stringify(linked.result)).toMatchObject({ ok: true, result: { ok: true } });
        if (!linked.result.ok) throw new Error('Missing target link');
        const { DeploymentActionOutputSchemasV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        const link = DeploymentActionOutputSchemasV1[DEPLOYMENT_TARGET_LINK_ACTION_ID_V1].parse(linked.result.result);
        if (!link.ok) throw new Error('Missing target link');
        expect(link.environmentId).toBe(linkEnvironment.environmentId);

        phase = 'Read Vercel variables from the linked project';
        const variables = await execute(actor.accountId, actor.machineId, actor.credentials, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1,
          { serverId: homeId, environmentId: link.environmentId, targetLinkId: link.targetLinkId, variables: true });
        expect(variables.result, JSON.stringify(variables.result)).toMatchObject({
          ok: true, result: { ok: true, providerVariables: { v: 1, variables: [] } },
        });
        expect(fixture.vercelProvider.requests).toContainEqual({
          method: 'GET', path: '/v10/projects/prj_orders/env', authorization: 'Bearer shared-token',
        });
        const { readFiniteActionOperationAddress } = await import('@/cli/actions/finiteOutcome');
        const { readActionOperationTerminalResultV1 } = await import('@happier-dev/protocol/actions/operations/v1');
        const { DeploymentReceiptResultV1Schema } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
        const address = { serverId: homeId, environmentId: link.environmentId };
        const target = { ...address, targetLinkId: link.targetLinkId };
        const deployInput = folder ? target : { ...target, sourceMethod: 'gitIntegration', sha: '1234567890123456789012345678901234567890' };
        const owner = (id: ActionId, input: unknown) => execute(actor.accountId, actor.machineId, actor.credentials, id, input);
        const colleague = (id: ActionId, input: unknown, confirm?: () => Promise<boolean>) =>
          execute(shared.recipient.id, actor.machineId, fixture.recipientCredentials, id, input, confirm);
        if (privateGithub) {
          phase = 'Press Deploy as the encrypted member on the owner’s computer';
          const platformRequestsBeforeDeploy = fixture.vercelProvider.requests.length;
          const refused = (await colleague(DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...target, requestKey: crypto.randomUUID() })).result;
          expect(refused, JSON.stringify({ refused, githubGitRequests: fixture.githubGitRequests })).toMatchObject({
            ok: false, errorCode: 'deployment_source_unavailable', effectAttempted: false,
            details: { requiredFact: 'repositoryReadableForDeployer', remedy: expect.stringMatching(/repository is private.*Ask that computer’s owner to deploy/) },
          });
          expect(fixture.githubGitRequests).toEqual([
            { path: '/team/orders.git/info/refs?service=git-upload-pack', authorization: null },
          ]);
          expect(fixture.vercelProvider.requests.slice(platformRequestsBeforeDeploy)).toEqual([]);
          return;
        }
        const confirmAndWait = async (accountId: string, send: typeof owner, actionId: ActionId, input: unknown) => {
          const submitted = (await send(actionId, input)).result;
          expect(submitted, JSON.stringify(submitted)).toMatchObject({ ok: true, result: { ok: true } });
          if (!submitted.ok) throw new Error(`Missing Vercel result for ${actionId}`);
          const operation = await readFiniteActionOperationAddress(input, submitted.result);
          let result = submitted.result;
          if (operation) {
            const settled = await fixture.waitForOperation(accountId, operation.machineId, operation.operationId, AbortSignal.timeout(90_000));
            const outcome = settled && readActionOperationTerminalResultV1(settled);
            if (!outcome?.ok) throw new Error(`Vercel ${actionId} failed: ${JSON.stringify(outcome)}`);
            result = outcome.result;
          }
          const receipt = DeploymentReceiptResultV1Schema.parse(result);
          expect(receipt, JSON.stringify(receipt)).toMatchObject({ ok: true, state: 'succeeded' });
          if (!receipt.ok || !('deploymentId' in receipt)) throw new Error('Missing completed Vercel Deploy');
          return receipt.deploymentId;
        };
        const deploy = (accountId: string, send: typeof owner) =>
          confirmAndWait(accountId, send, DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...deployInput, requestKey: crypto.randomUUID() });
        phase = 'Confirm the owner Deploy and wait for serving';
        const firstDeployment = await deploy(actor.accountId, owner);
        expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_1');
        if (archive) {
          const logInput = { ...target, deploymentId: firstDeployment, kind: 'build' };
          const readLog = (send: typeof owner) => send(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, logInput);
          const expectedLog = { ok: true, result: {
            ok: true, kind: 'build', logs: { kind: 'page', page: { text: 'Built dpl_orders_1\n' } },
          } };
          phase = 'Read the original build log before removal';
          const live = (await readLog(owner)).result;
          expect(live, JSON.stringify(live)).toMatchObject(expectedLog);

          phase = 'Remove the Environment and keep the Vercel app';
          const current = (await owner(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address)).result;
          if (!current.ok) throw new Error(JSON.stringify(current));
          const environment = DeploymentActionOutputSchemasV1[DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1].parse(current.result);
          if (!environment.ok) throw new Error(JSON.stringify(environment));
          const removed = await fixture.app.inject({
            method: 'POST', url: `/v1/deployments/environments/${address.environmentId}/delete`,
            headers: { authorization: `Bearer ${actor.credentials.token}` },
            payload: { ...address, expectedRevision: environment.environment.revision,
              requestKey: crypto.randomUUID(), detachKeepRunning: true },
          });
          expect(removed.json(), removed.body).toMatchObject({ ok: true, detached: true });
          expect(fixture.vercelProvider.projectDeleted).toBe(false);
          expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_1');

          phase = 'Reopen the original build log as the owner';
          const reopened = (await readLog(owner)).result;
          expect.soft(reopened, JSON.stringify(reopened)).toMatchObject(expectedLog);

          phase = 'Refuse new work and refuse an outsider the old log';
          const beforeRefusals = fixture.vercelProvider.requests.length;
          const outside = await fixture.addOutsideMachineUser(actor.machineId);
          const denied = (await execute(outside.accountId, actor.machineId, outside.credentials,
            DEPLOYMENT_LOGS_READ_ACTION_ID_V1, logInput)).result;
          expect(denied, JSON.stringify(denied)).toMatchObject({ ok: false, effectAttempted: false });
          const redeploy = (await owner(DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...deployInput, requestKey: crypto.randomUUID() })).result;
          expect(redeploy, JSON.stringify(redeploy)).toMatchObject({ ok: false, effectAttempted: false });
          expect(fixture.vercelProvider.requests.slice(beforeRefusals)).toEqual([]);

          phase = 'Withdraw the Team connection and reopen the same log';
          expect(await fixture.revokeAudience()).toMatchObject({ ok: true });
          const withdrawn = (await readLog(owner)).result;
          expect.soft(withdrawn, JSON.stringify(withdrawn)).toMatchObject({ ok: false, errorCode: 'resource_forbidden' });
          expect(fixture.vercelProvider.requests.slice(beforeRefusals)).toEqual([]);

          phase = 'Restore the audience, remove the Team connection and reopen the same log';
          expect(await fixture.lendAudience()).toMatchObject({ ok: true });
          await fixture.removeVercelConnection();
          const disconnected = (await readLog(owner)).result;
          expect(disconnected, JSON.stringify(disconnected)).toMatchObject({ ok: false, errorCode: 'resource_forbidden' });
          expect(fixture.vercelProvider.requests.slice(beforeRefusals)).toEqual([]);
          return;
        }
        if (deleteGrant !== 'none') {
          if (deleteGrant === 'recreated') {
            phase = 'Remove the resource and share the same source again';
            await fixture.removeVercelConnection();
            const beforeWithdrawnDelete = fixture.vercelProvider.requests.length;
            const withdrawn = (await owner(DEPLOYMENT_TEARDOWN_ACTION_ID_V1, { ...target, reason: 'manual', providerRemoval: 'delete',
              removeEnvironment: true, requestKey: crypto.randomUUID() })).result;
            expect(withdrawn, JSON.stringify(withdrawn)).toMatchObject({ ok: false, errorCode: 'resource_forbidden', effectAttempted: false });
            expect(fixture.vercelProvider.requests.slice(beforeWithdrawnDelete)).toEqual([]);
            await fixture.lendVercelConnectionAgain();
            const log = (await owner(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, { ...target, deploymentId: firstDeployment, kind: 'build' })).result;
            expect(log, JSON.stringify(log)).toMatchObject({ ok: true, result: {
              ok: true, kind: 'build', logs: { kind: 'page', page: { text: 'Built dpl_orders_1\n' } },
            } });
          }
          phase = 'Delete the serving repository app at Vercel';
          await confirmAndWait(actor.accountId, owner, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, { ...target, reason: 'manual',
            providerRemoval: 'delete', removeEnvironment: true, requestKey: crypto.randomUUID() });
          expect(fixture.vercelProvider.requests.filter(request => request.method === 'DELETE')).toEqual([
            { method: 'DELETE', path: '/v9/projects/prj_orders', authorization: 'Bearer shared-token' },
          ]);
          return;
        }
        if (use) {
          const repository = await fixture.openSourceRepository();
          const press = (input: object, confirm?: () => Promise<boolean>) =>
            colleague(DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...target, ...input, requestKey: crypto.randomUUID() }, confirm);
          phase = 'Refuse a member with Can use who picks the commit or the source method';
          for (const own of [{ sha: repository.head() }, { sourceMethod: 'upload' }]) {
            const { result } = await press(own);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'action_forbidden', effectAttempted: false });
          }
          phase = 'Review and confirm the saved branch as the member with Can use';
          fixture.vercelProvider.expectedCommit = repository.head();
          const memberDeployment = await confirmAndWait(shared.recipient.id, colleague, DEPLOYMENT_DEPLOY_ACTION_ID_V1,
            { ...target, requestKey: crypto.randomUUID() });
          expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_2');
          const readLog = (send: typeof owner, deploymentId: string) =>
            send(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, { ...target, deploymentId, kind: 'build' });
          phase = 'Open the member receipt first in the member’s App and then in the owner’s App';
          const readAppReceipt = async (credentials: typeof fixture.recipientCredentials) => {
            const query = new URLSearchParams({ serverId: homeId, environmentId: link.environmentId });
            const metadata = await fixture.app.inject({
              method: 'GET', url: `/v1/deployments/receipts/${memberDeployment}?${query}`,
              headers: { authorization: `Bearer ${credentials.token}` },
            });
            expect(metadata.statusCode, metadata.body).toBe(200);
            const receipt = DeploymentActionOutputSchemasV1['deployments.receipts.get'].parse(metadata.json());
            const { hasDeploymentReceiptContentV1 } = await import('@happier-dev/protocol/deployments/deploymentActionsV1');
            if (!receipt.ok || !hasDeploymentReceiptContentV1(receipt.deployment)) throw new Error('Missing receipt content');
            const { deployment } = receipt;
            const artifact = await withAppAccount(credentials, (account, signal) =>
              account.readArtifactContent(deployment.contentArtifactId, { signal }));
            const { readDeploymentReceiptArtifactV1 } = await import('@happier-dev/deployment-protocol/v1');
            const opened = readDeploymentReceiptArtifactV1(deployment, artifact);
            expect(opened).toMatchObject({ ok: true, content: { platform: { observation: { providerDeploymentId: 'dpl_orders_2' } } } });
          };
          await readAppReceipt(fixture.recipientCredentials);
          await readAppReceipt(fixture.custodianCredentials);
          phase = 'Open the member receipt build log as the computer owner';
          const ownerReadingMember = (await readLog(owner, memberDeployment)).result;
          expect.soft(ownerReadingMember, JSON.stringify(ownerReadingMember)).toMatchObject({ ok: true, result: {
            ok: true, kind: 'build', logs: { kind: 'page', page: { text: 'Built dpl_orders_2\n' } },
          } });
          phase = 'Refuse the member receipt when requested under a different Environment on the same controller';
          const otherEnvironment = await fixture.createSavedEnvironment(actor.machineId, 'members', false, 'existing');
          const beforeForeignRead = fixture.vercelProvider.requests.length;
          const foreignReceipt = (await owner(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, {
            serverId: homeId, environmentId: otherEnvironment.environmentId, deploymentId: memberDeployment, kind: 'build',
          })).result;
          expect(foreignReceipt, JSON.stringify(foreignReceipt)).toMatchObject({ ok: false, effectAttempted: false });
          expect(fixture.vercelProvider.requests.slice(beforeForeignRead)).toEqual([]);
          phase = 'Refuse the same encrypted reader when the Home removes Deploy access';
          const beforeDeniedReads = fixture.vercelProvider.requests.length;
          await fixture.setEnvironmentDeployerMode(link.environmentId, 'managers');
          try {
            const refused = (await readLog(colleague, memberDeployment)).result;
            expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, effectAttempted: false });
          } finally {
            await fixture.setEnvironmentDeployerMode(link.environmentId, 'members');
          }
          expect(fixture.vercelProvider.requests.slice(beforeDeniedReads)).toEqual([]);
          phase = 'Confirm rollback to the owner’s first deployment as the member with Can use';
          const beforeRollback = fixture.vercelProvider.requests.length;
          const confirmRollback = vi.fn(async () => true);
          const rollbackId = await confirmAndWait(shared.recipient.id, (id, input) => colleague(id, input, confirmRollback),
            DEPLOYMENT_ROLLBACK_ACTION_ID_V1, { ...address, deploymentId: firstDeployment, requestKey: crypto.randomUUID() });
          expect(confirmRollback).toHaveBeenCalledTimes(1);
          expect(fixture.vercelProvider.requests.slice(beforeRollback).filter(request => request.method !== 'GET')).toEqual([
            { method: 'POST', path: '/v1/projects/prj_orders/rollback/dpl_orders_1', authorization: 'Bearer shared-token' },
          ]);
          expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_1');
          phase = 'Reopen the successful rollback receipt as the member';
          const query = new URLSearchParams({ serverId: homeId, environmentId: link.environmentId });
          const metadata = await fixture.app.inject({
            method: 'GET', url: `/v1/deployments/receipts/${rollbackId}?${query}`,
            headers: { authorization: `Bearer ${fixture.recipientCredentials.token}` },
          });
          expect(metadata.statusCode, metadata.body).toBe(200);
          expect(DeploymentActionOutputSchemasV1['deployments.receipts.get'].parse(metadata.json())).toMatchObject({
            ok: true, deployment: {
              id: rollbackId, operation: 'rollback', rollbackOfDeploymentId: firstDeployment, state: 'succeeded',
              requestedByAccountId: shared.recipient.id,
            },
          });
          phase = 'Read the build logs as owner and member';
          for (const [send, deploymentId, id] of [[owner, firstDeployment, 1], [colleague, firstDeployment, 1],
            [colleague, memberDeployment, 2]] as const) {
            const { result } = await readLog(send, deploymentId);
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
              ok: true, kind: 'build', logs: { kind: 'page', page: { text: `Built dpl_orders_${id}\n` } },
            } });
          }
          phase = 'Ask for a new review when the branch moves before the member confirms';
          const moved = (await press({}, async () => { await repository.pushCommit(); return true; })).result;
          expect(moved, JSON.stringify(moved)).toMatchObject({ ok: false, errorCode: 'approval_stale' });
          expect(fixture.vercelProvider.deployments).toEqual(['dpl_orders_1', 'dpl_orders_2']);
          phase = 'Withdraw the Team connection';
          expect(await fixture.revokeAudience()).toMatchObject({ ok: true });
          const beforeWithdrawal = fixture.vercelProvider.requests.length;
          for (const { result } of [await press({}), await readLog(colleague, memberDeployment)]) {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'resource_forbidden' });
          }
          expect(fixture.vercelProvider.requests.slice(beforeWithdrawal)).toEqual([]);
          expect(fixture.vercelProvider.requests.every(request => request.authorization === 'Bearer shared-token')).toBe(true);
          expect(repository.forge.requests.every(request => !request.hadAuthorizationHeader)).toBe(true);
          return;
        }
        phase = 'Confirm the colleague Deploy and wait for serving';
        if (folder) {
          expect(shared.recipient.id).not.toBe(actor.accountId);
          const refused = (await colleague(DEPLOYMENT_DEPLOY_ACTION_ID_V1, {
            ...target, sourceMethod: 'gitIntegration', requestKey: crypto.randomUUID(),
          })).result;
          expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'action_forbidden', effectAttempted: false });
          const beforeFolder = fixture.vercelProvider.requests.length;
          const folderDeploy = (await colleague(DEPLOYMENT_DEPLOY_ACTION_ID_V1, {
            ...deployInput, requestKey: crypto.randomUUID(),
          })).result;
          expect(folderDeploy, JSON.stringify(folderDeploy)).toMatchObject({
            ok: false, errorCode: 'deployment_folder_source_not_shared', effectAttempted: false,
          });
          expect(fixture.vercelProvider.requests.slice(beforeFolder)).toEqual([]);
          expect(fixture.vercelProvider.uploadedFiles.filter(file => file.endsWith(' folder bytes\n')))
            .toEqual(['owner folder bytes\n']);
          const logInput = { ...target, deploymentId: firstDeployment, kind: 'build' };
          if (!relend) {
            phase = 'Read the owner receipt build log as owner and member with Can use';
            for (const send of [owner, colleague]) {
              const log = (await send(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, logInput)).result;
              expect.soft(log, JSON.stringify(log)).toMatchObject({ ok: true, result: {
                ok: true, kind: 'build', logs: { kind: 'page', page: { text: 'Built dpl_orders_1\n' } },
              } });
            }
            phase = 'Refuse build logs to a non-deployer and to an outsider with Can use';
            const beforeDeniedReads = fixture.vercelProvider.requests.length;
            await fixture.setEnvironmentDeployerMode(link.environmentId, 'managers');
            try {
              const nonDeployer = (await colleague(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, logInput)).result;
              expect.soft(nonDeployer, JSON.stringify(nonDeployer)).toMatchObject({ ok: false, effectAttempted: false });
            } finally {
              await fixture.setEnvironmentDeployerMode(link.environmentId, 'members');
            }
            const outside = await fixture.addOutsideMachineUser(actor.machineId);
            const outsider = (await execute(outside.accountId, actor.machineId, outside.credentials,
              DEPLOYMENT_LOGS_READ_ACTION_ID_V1, logInput)).result;
            expect.soft(outsider, JSON.stringify(outsider)).toMatchObject({ ok: false, effectAttempted: false });
            expect(fixture.vercelProvider.requests.slice(beforeDeniedReads)).toEqual([]);
          }
          const deleteInput = () => ({ ...target, reason: 'manual', providerRemoval: 'delete',
            removeEnvironment: true, requestKey: crypto.randomUUID() });
          if (relend) {
            phase = 'Withdraw the Team connection and refuse owner Delete and member log';
            expect(await fixture.revokeAudience()).toMatchObject({ ok: true });
            const beforeWithdrawal = fixture.vercelProvider.requests.length;
            const removed = (await owner(DEPLOYMENT_TEARDOWN_ACTION_ID_V1, deleteInput())).result;
            expect.soft(removed, JSON.stringify(removed)).toMatchObject({ ok: false, errorCode: 'resource_forbidden', effectAttempted: false });
            const log = (await colleague(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, logInput)).result;
            expect.soft(log, JSON.stringify(log)).toMatchObject({ ok: false, effectAttempted: false });
            expect(fixture.vercelProvider.requests.slice(beforeWithdrawal)).toEqual([]);
            expect(await fixture.lendAudience()).toMatchObject({ ok: true });
          }
          phase = relend ? 'Delete at Vercel after lending again' : 'Delete at Vercel on the first grant';
          await confirmAndWait(actor.accountId, owner, DEPLOYMENT_TEARDOWN_ACTION_ID_V1, deleteInput());
          expect(fixture.vercelProvider.projectDeleted).toBe(true);
          expect(fixture.vercelProvider.requests.filter(request => request.method === 'DELETE')).toEqual([
            { method: 'DELETE', path: '/v9/projects/prj_orders', authorization: 'Bearer shared-token' },
          ]);
          expect(fixture.directMaterialReads).toBe(0);
          expect(fixture.vercelProvider.requests.every(request => request.authorization === 'Bearer shared-token')).toBe(true);
          return;
        }
        const secondDeployment = await deploy(shared.recipient.id, colleague);
        expect(secondDeployment).not.toBe(firstDeployment);
        const secondRelease = { ...target, deploymentId: secondDeployment };
        const readServing = async () => {
          const current = (await owner(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, address)).result;
          expect(current, JSON.stringify(current)).toMatchObject({ ok: true, result: {
            ok: true, targetLinks: [expect.objectContaining({ id: link.targetLinkId, activeDeploymentId: secondDeployment })],
          } });
          if (!current.ok) throw new Error('Missing Environment');
          const environment = DeploymentActionOutputSchemasV1[DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1].parse(current.result);
          if (!environment.ok) throw new Error('Missing Environment');
          return environment.environment;
        };
        phase = 'Read the serving release';
        const serving = await readServing();
        expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_2');
        phase = 'Read the provider observation and both build logs';
        const observation = (await colleague(DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1, secondRelease)).result;
        expect(observation, JSON.stringify(observation)).toMatchObject({ ok: true, result: { ok: true,
          receipt: { deployment: { id: secondDeployment, state: 'succeeded' }, providerDeploymentId: 'dpl_orders_2' },
        } });
        for (const send of [owner, colleague]) {
          const log = (await send(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, { ...secondRelease, kind: 'build' })).result;
          expect(log, JSON.stringify(log)).toMatchObject({ ok: true, result: {
            ok: true, kind: 'build', logs: { kind: 'page', page: { text: 'Built dpl_orders_2\n' } },
          } });
        }
        phase = 'Save hosted variables as the colleague';
        // Editing needs Team management independently of the connection and deployer rights.
        await fixture.setColleagueRole('admin');
        const { result: saved } = await colleague(DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, { ...address, expectedRevision: serving.revision,
          set: [{ purpose: 'variable', name: 'BUILD_LABEL', phase: 'runtime', source: { kind: 'value', value: 'colleague-save' } }],
          remove: [],
        }).finally(() => fixture.setColleagueRole('member'));
        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: {
          ok: true, providerVariables: { failures: [], persisted: true },
        } });
        expect(fixture.vercelProvider.variables).toEqual([
          expect.objectContaining({ key: 'BUILD_LABEL', value: 'colleague-save', target: ['production'] }),
        ]);
        phase = 'Withdraw the Team connection and refuse another Deploy';
        expect(await fixture.revokeAudience()).toMatchObject({ ok: true });
        const beforeWithdrawal = fixture.vercelProvider.requests.length;
        const refused = (await colleague(DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...deployInput, requestKey: crypto.randomUUID() })).result;
        expect(refused, JSON.stringify(refused)).toMatchObject({
          ok: false, errorCode: 'resource_forbidden', effectAttempted: false,
          details: { failure: { code: 'resource_forbidden', phase: 'admission' } },
        });
        expect(fixture.vercelProvider.requests.slice(beforeWithdrawal)).toEqual([]);
        await readServing();
        expect(fixture.vercelProvider.deployments).toEqual(['dpl_orders_1', 'dpl_orders_2']);
        expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_2');
        phase = 'Lend the Team connection again and deploy from the repository as the same member';
        expect(await fixture.lendAudience()).toMatchObject({ ok: true });
        expect(await deploy(shared.recipient.id, colleague)).not.toBe(secondDeployment);
        expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_3');
        phase = 'Remove the share, lend the same connection again and deploy the same app as the same member';
        await fixture.removeVercelConnection();
        const beforeRemovedDeploy = fixture.vercelProvider.requests.length;
        const removed = (await colleague(DEPLOYMENT_DEPLOY_ACTION_ID_V1, { ...deployInput, requestKey: crypto.randomUUID() })).result;
        expect(removed, JSON.stringify(removed)).toMatchObject({ ok: false, errorCode: 'resource_forbidden', effectAttempted: false });
        expect(fixture.vercelProvider.requests.slice(beforeRemovedDeploy)).toEqual([]);
        await fixture.lendVercelConnectionAgain();
        await deploy(shared.recipient.id, colleague);
        expect(fixture.vercelProvider.servingDeployment).toBe('dpl_orders_4');
      }
    }
    expect(fixture.directMaterialReads).toBe(0);
    expect(fixture.vercelProvider.requests.every(request => request.authorization === 'Bearer shared-token')).toBe(true);
  }, 180_000);

  it.each([
    { title: 'executes a Team share and refuses the same signed grant after withdrawal', personalShare: false, railwayRole: null },
    { title: 'executes a personal share and refuses the same signed grant after withdrawal', personalShare: true, railwayRole: null },
    { title: 'creates a Railway project for a Team member from their own computer', personalShare: false, railwayRole: 'member' },
    { title: 'creates a Railway project for a Team owner from their own computer', personalShare: false, railwayRole: 'owner' },
  ] as const)('$title', async ({ personalShare, railwayRole }) => {
    const fixture = await startTeamCredentialActionRuntimeFixture({ personalShare, railwayRole });
    const { app, serverUrl, homeId, shared, recipientCredentials, installationId, keys, manifest, recipient, custodian,
      brokerProvider, railwayProvider, cleanupDiagnostics, openTunnel, listOptions, revokeAudience } = fixture;
    const action = { pluginId: manifest.id, localId: 'options' };
    const options = await listOptions(shared.recipient.id);
    expect(options).toEqual([expect.objectContaining({ value: expect.objectContaining({ teamId: shared.resource.teamId }) })]);
    if (railwayRole) {
      const action = { pluginId: manifest.id, localId: 'project-create' };
      let phase = 'picker';
      onTestFailed(() => console.error({ phase, homeRefusals: fixture.homeRefusals, homeOpenAttempts: fixture.homeOpenAttempts, homeAdmissionAttempts: fixture.homeAdmissionAttempts,
        providerOperations: railwayProvider.requests.map(request => request.operation) }));
      const credentialRef = options[0]!.value;
      const credentialPrincipal = { kind: 'team', teamId: shared.team.id, purpose: { consumer: action, purpose: 'cloud-api' },
        selection: { source: 'team_resource', resourceId: shared.resource.id, deliveryMode: 'brokered' } };
      const execute = async (actionId: typeof ACTION_INVOKE_ACTION_ID_V1 | typeof ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
        input: unknown) => {
        const requestId = crypto.randomUUID();
        const target = { kind: 'machine' as const, machineId: shared.machine.id };
        const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
          runtimeAccountId: shared.recipient.id,
          serverId: homeId, serverIdentityId: homeId, externalActionTarget: target, actionRequestId: requestId };
        const reviewed = actionId === ACTION_INVOKE_ACTION_ID_V1
          ? bindPresentUserActionConfirmationV1(actionId, input, context)
          : context;
        const invocation = projectExternalActionRequesterInvocationV1({
          actionId, context: reviewed, account: { accountId: shared.recipient.id, serverId: homeId }, target,
        });
        if (!invocation) throw new Error('Railway requester invocation unavailable');
        return await dispatchOriginalAccountAction({
          credentials: recipientCredentials, actionId, input, requestId, target, invocation,
          serverIdentityId: homeId, serverHttpBaseUrl: serverUrl, authority: 'present_user', signal: AbortSignal.timeout(30_000),
        });
      };
      const picker = await execute(ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, { actionId: formatQualifiedPluginActionId(action), fieldPath: 'workspaceId',
        draftInput: { serverId: homeId, machineId: shared.machine.id, name: 'Orders', credentialRef, credentialPrincipal } });
      expect(picker, JSON.stringify({ picker, homeRefusals: fixture.homeRefusals, homeOpenAttempts: fixture.homeOpenAttempts, homeAdmissionAttempts: fixture.homeAdmissionAttempts })).toMatchObject({ ok: true, result: { options: [{ value: 'railway-workshop', label: 'Workshop' }] } });
      if (!picker.ok) throw new Error('Railway Workspace picker did not resolve');
      const workspace = (picker.result as { options: Array<{ value: string }> }).options[0]!.value;
      const invoke = async (workspaceId: string) => {
        const input = { action, input: { name: 'Orders', workspaceId, credentialRef, credentialPrincipal } };
        phase = `confirmed ${workspaceId}`;
        return await execute(ACTION_INVOKE_ACTION_ID_V1, input);
      };
      const created = await invoke(workspace);
      expect(created, JSON.stringify({ created, homeRefusals: fixture.homeRefusals, homeOpenAttempts: fixture.homeOpenAttempts, homeAdmissionAttempts: fixture.homeAdmissionAttempts })).toMatchObject({ ok: true, result: {
        project: { id: 'railway-orders', name: 'Orders' }, environment: { id: 'railway-production', name: 'production' },
        environmentSelection: { kind: 'native', selection: { projectId: 'railway-orders', environmentId: 'railway-production' } },
      } });
      const invalid = await invoke('wrong-workspace');
      expect(invalid, JSON.stringify({ invalid, homeRefusals: fixture.homeRefusals })).toMatchObject({ ok: false, errorCode: 'input_type_option_invalid' });
      expect(await revokeAudience()).toMatchObject({ ok: true });
      const withdrawn = await invoke(workspace);
      expect(withdrawn, JSON.stringify({ withdrawn, homeRefusals: fixture.homeRefusals })).toMatchObject({ ok: false, errorCode: 'resource_forbidden' });
      expect(railwayProvider.requests.filter(request => request.operation === 'projectCreate')).toEqual([
        { operation: 'projectCreate', authorization: 'Bearer shared-token', variables: { input: { name: 'Orders', workspaceId: workspace } } },
      ]);
      expect(fixture.receivedActionIds).toEqual([ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, ACTION_INVOKE_ACTION_ID_V1,
        ACTION_INVOKE_ACTION_ID_V1, ACTION_INVOKE_ACTION_ID_V1]);
      expect(fixture.directMaterialReads).toBe(0);
      return;
    }
    const input = { region: 'eu', credentialRef: options[0]!.value };
    const rootInput = { action, input };
    const requestId = crypto.randomUUID();
    const issued = await app.inject({ method: 'POST', url: '/v1/actions/action.invoke/execution-authorization',
      headers: { authorization: `Bearer ${recipientCredentials.token}` }, payload: { v: 1, machineId: shared.machine.id,
        envelope: { v: 1, requestId, target: { kind: 'machine', machineId: shared.machine.id }, input: rootInput } } });
    expect(issued.statusCode, issued.body).toBe(200);
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(issued.json());
    const projected = await projectExternalActionRequesterHttpAuthorization({ authorization, target: authorization.binding.target,
      serverId: 'two-account-broker', serverIdentityId: homeId, serverHttpBaseUrl: serverUrl,
      installationId, privateKey: keys.secretKey, rootAdmitted: true });
    if (!projected) throw new Error('Real signed requester root projection unavailable');
    const context = { surface: 'cli' as const, authority: 'present_user' as const, runtimeAccountId: shared.recipient.id,
      externalActionExecutionAuthorization: projected, externalActionTarget: projected.binding.target, actionRequestId: requestId };
    const approvalContext = { ...context, hostReviewedChild: createHostReviewedChildPortV1({ actionId: 'action.invoke', input: rootInput,
      context, reviewAdmitted: true }) };
    const count = (runtime: typeof recipient) => {
      const read = Reflect.get(runtime.modulesByPluginId.get(manifest.id)!, 'readActionInvocationCount');
      if (typeof read !== 'function') throw new Error('Missing authored Action observation');
      return Reflect.apply(read, undefined, []);
    };
    await recipient.registry.activateContributionsOnDemand([{ pluginId: manifest.id, family: 'actions', localId: action.localId }]);
    brokerProvider.requests.length = 0;
    const outcome = await runWithServerHttpBaseUrl(serverUrl, () => recipient.registry.targetActionInvocations.invoke({ ...action,
      input, surface: 'cli', invocationSurface: 'cli', invocationAuthority: 'present_user', requestId,
      approvalContext, signal: new AbortController().signal }));
    expect(outcome, JSON.stringify({ outcome, homeOpenAttempts: fixture.homeOpenAttempts, homeAdmissionAttempts: fixture.homeAdmissionAttempts,
      homeGrantCreated: fixture.opened !== undefined, homeRefusals: fixture.homeRefusals, requesterHandlerInvocations: count(recipient),
      custodianHandlerInvocations: count(custodian), providerRequests: brokerProvider.requests.length,
    })).toMatchObject({ status: 'executed', value: { region: 'eu', requesterVisible: true } });
    expect(cleanupDiagnostics.filter(([name]) => name === '[provider-broker-action]')).toEqual([
      ['[provider-broker-action]', { stage: 'close', outcome: 'failed' }],
    ]);
    expect(count(recipient)).toBe(0); expect(count(custodian)).toBe(1);
    expect(brokerProvider.requests).toHaveLength(1);
    expect(brokerProvider.requests[0]?.authorization).toBe('Bearer shared-token');
    expect(fixture.directMaterialReads).toBe(0);
    expect(JSON.stringify(outcome)).not.toContain('shared-token');
    expect(fixture.opened?.authority.payload.initiator.accountId).toBe(shared.recipient.id);
    if (!fixture.opened) throw new Error('No actual Home-signed broker grant');
    expect(Date.now()).toBeLessThan(fixture.opened.authority.payload.expiresAt);
    expect(await revokeAudience()).toMatchObject({ ok: true });
    expect(await listOptions(shared.recipient.id)).toEqual([]);
    const replay = await openTunnel({ brokerOpen: fixture.opened, signal: new AbortController().signal });
    try {
      const response = await fetch(`http://127.0.0.1:${replay.localPort}${PROVIDER_BROKER_ACTION_EXECUTE_PATH_V3}`, {
        method: 'POST', headers: { 'content-type': 'application/json', [MACHINE_HTTP_LOCAL_CAPABILITY_HEADER]: replay.localCapability },
        body: JSON.stringify({ input }) });
      expect(ProviderBrokerActionExecuteResponseV3Schema.parse(await response.json()))
        .toMatchObject({ ok: false, reasonCode: 'operation_not_current' });
    } finally { await replay.close(); }
    expect(count(custodian)).toBe(1); expect(brokerProvider.requests).toHaveLength(1);
    expect(fixture.activeOpen).toMatchObject({ ok: false, reasonCode: 'operation_not_current' });
    if (!fixture.opening) throw new Error('Missing actual finite Home request');
    const withdrawn = await openTeamCredentialProviderBroker({ token: recipientCredentials.token, serverBaseUrl: serverUrl,
      ...fixture.opening, signal: new AbortController().signal });
    expect(withdrawn.ok).toBe(false);
    expect(count(custodian)).toBe(1); expect(fixture.directMaterialReads).toBe(0);
  }, 180_000);
});
