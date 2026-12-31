import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealManagedOneOffSetupContentV1 } from '@happier-dev/protocol/machines/managed/managedOneOffSetupContentV1';
import { finishOwnCreationSetup } from './managedCreationSetup';
import { sealOwnResourceDataKey } from '@/api/encryption/resourceDataKey';
import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred } from '@/testkit/async/deferred';
import axios from 'axios';
import { MachineSetupPlanInputV1Schema, MachineSetupPlanResultV1Schema, MachineSetupReportInputV1Schema, machineSetupApplyTargetFromPlanV1,
  type MachineSetupOpaquePresetSourceV1, type MachineSetupPlanResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { accountSettingsParse, formatSavedSecretCatalogReferenceV1, sealSavedSecretResourceStoredContentV1, machineSetupItemKeyV1 } from '@happier-dev/protocol';
import { commitActiveAccountSettingsSnapshot, getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { createNativeSoftwareInstallFixture, osStore } from '@/testkit/machines/nativeSoftwareInstall';
import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { nativeTerminal } from '@/testkit/machines/nativeSoftwareOs';
import { createMachineSetupPlanAction } from './machineSetupAction';
import { prepareMachineSetupSecretEnvironment } from './secretEnvironment';
import { createCombinedMachineSetupActionDeps } from './composeMachineSetup';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { readFile } from 'node:fs/promises';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { hydrateManagedOpaqueSetupSourcePresentationsV1 } from '@happier-dev/cli-common/machines/managed';
import { openManagedMachinePresetRecipientProjectionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { installPackage } from '../../../../../packages/plugins/machine-recipes/src/installPackage';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { projectManagedMachinePresetForRecipientV1, transitionManagedMachinePresetContentEncryptionModeV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { StoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';

describe('admitted Machine setup snapshot lifetime', () => {
  beforeEach(() => {
    nativeTerminal.launches.length = 0;
    nativeTerminal.exit = undefined;
    nativeTerminal.onLaunch = undefined;
    nativeTerminal.autoExit = false;
  });
  it('cancels the captured Home Settings read for a custodian Setup script', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const controller = new AbortController();
    const started = createDeferred<{ url: string; authorized: boolean }>();
    const pendingResponse = createDeferred<{ status: number; data: unknown }>();
    const boundaryGet = vi.mocked(axios.get).getMockImplementation()!;
    let homeSignal: { aborted: boolean } | undefined;
    let readSecretMaterial = false;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname === '/v2/account/settings') {
        homeSignal = config?.signal as typeof homeSignal;
        started.resolve({ url: String(url), authorized: config?.headers?.Authorization === `Bearer ${fixture.credentials.token}` });
        return pendingResponse.promise;
      }
      if (pathname.startsWith('/v1/account/saved-secrets/')) readSecretMaterial = true;
      return boundaryGet(url, config);
    });
    const settlement = prepareMachineSetupSecretEnvironment({ credentials: fixture.credentials,
      serverHttpBaseUrl: configuration.apiServerUrl, signal: controller.signal, isCurrent: async () => true,
      sources: [{ items: [], scripts: [{ body: 'test -n "$SETUP_TOKEN"', affects: 'none' }],
        secretRefs: { v: 1, bindings: { SETUP_TOKEN: { ref: 'setup-token' } } } }],
    }).catch(error => error);
    const read = await Promise.race([started.promise, settlement.then(error => { throw error; })]);
    controller.abort();
    pendingResponse.resolve({ status: 200, data: { version: 1, content: { t: 'plain', v: {} } } });
    await expect(settlement).resolves.toBeInstanceOf(Error);
    expect(new URL(read.url).origin).toBe(normalizeServerHttpBaseUrl(configuration.apiServerUrl));
    expect(read.authorized).toBe(true);
    expect(homeSignal?.aborted).toBe(true);
    expect(readSecretMaterial).toBe(false);
  });
  it.each(['owner', 'member', 'plain-member', 'plain-member-personal', 'plain-member-retained-personal', 'wrong-recipient', 'unadmitted-member'] as const)('opens the Home-selected preset with its admitted %s custody', async principal => {
    const { createRequesterCurrentnessSocketHarness } = await import('@/testkit/backends/requesterCurrentnessSocketHarness');
    const { admitRequesterAccountActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'e2ee',
      accountContentRoot: new Uint8Array(32).fill(52) });
    const channel = await createRequesterCurrentnessSocketHarness();
    onTestFinished(() => channel.close());
    const memberSecret = new Uint8Array(32).fill(51);
    const mode = principal.startsWith('plain-member') ? 'plain' : 'e2ee';
    const member: StoredCredentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'bob', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
      encryption: mode === 'plain' ? null : { type: 'dataKey', machineKey: memberSecret, contentRoot: new Uint8Array(32).fill(53),
        publicKey: tweetnacl.box.keyPair.fromSecretKey(memberSecret).publicKey }, credentialProvenance: 'stored_session' };
    // The negative carries a valid owner envelope, so borrowing the owner's
    // key after requester decryption fails would incorrectly accept it.
    const credentials = principal === 'owner' || principal === 'wrong-recipient' ? fixture.credentials : member;
    const accountId = principal === 'owner' || principal === 'wrong-recipient' ? 'alice' : 'bob';
    const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, 'srv_home');
    const currentness = { mode, version: 1, settingsVersion: 1, signingKeyFingerprint: null,
      contentKeyFingerprint: mode === 'plain' ? null : computeAccountEncryptionMigrateKeyFingerprintV1(tweetnacl.box.keyPair.fromSecretKey(memberSecret).publicKey), updatedAt: 1 };
    const boundaryGet = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      const token = config?.headers?.Authorization;
      if (token !== `Bearer ${member.token}`) return boundaryGet(url, config);
      if (String(url).endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: currentness };
      if (String(url).endsWith('/v2/account/settings')) return { status: 200, data: { version: 1,
        content: sealAccountSettingsV2RawContent({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), credentials: member, raw: {}, envelopeKind: mode === 'plain' ? 'plain' : 'encrypted', randomBytes }) } };
      return boundaryGet(url, config);
    });
    const contextFor = async (actionId: 'machines.setup.plan' | 'machines.setup.apply') => {
      const context = fixture.context(actionId);
      if (principal === 'owner') return context;
      // A member's signed root that reached this Machine without the member's own custody.
      if (principal === 'unadmitted-member') return { ...context, externalActionExecutionAuthorization: {
        ...context.externalActionExecutionAuthorization!, binding: { ...context.externalActionExecutionAuthorization!.binding, accountId: 'bob' } },
        machineAdmission: { ...context.machineAdmission!, actorAccountId: 'bob' } };
      const admitted = await admitRequesterAccountActionContext({ authorization: {
        ...context.externalActionExecutionAuthorization!, binding: { ...context.externalActionExecutionAuthorization!.binding, accountId: 'bob', accountEncryptionMode: mode } },
        credentials: member, serverId: configuration.activeServerId, serverIdentityId: 'srv_home',
        serverHttpBaseUrl: configuration.apiServerUrl, isCurrent: async () => true });
      expect(admitted).not.toBeNull();
      if (!admitted) throw new Error('Expected admitted member custody');
      onTestFinished(() => admitted.dispose());
      return { ...context, externalActionExecutionAuthorization: admitted.authorization,
        machineAdmission: { ...context.machineAdmission!, actorAccountId: 'bob' } };
    };
    const presetId = 'shared-team-preset';
    const personal = principal === 'plain-member-personal' || principal === 'plain-member-retained-personal';
    const setup = personal ? {
      scripts: [{ body: 'test -n "$SETUP_TOKEN"', affects: 'none' as const }],
      secretRefs: { v: 1 as const, bindings: { SETUP_TOKEN: { ref: 'same-personal-id' } } },
    } : {};
    const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Shared setup', setup } };
    const sealed = mode === 'plain' ? { content, recipients: [] } : sealCurrentness.signedXWingRecipient
      && await transitionManagedMachinePresetContentEncryptionModeV1({ presetId, fromMode: 'plain', toMode: 'e2ee',
        source: { content, recipientEnvelope: null }, accountId, targetContentPublicKey: null,
        targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(sealCurrentness.signedXWingRecipient.binding), randomBytes });
    if (!sealed) throw new Error('Expected encrypted Team preset');
    const source = { kind: 'accountPresetOpaque', presetId, presetRevision: 2, setupRevision: 1, contentEncryptionMode: mode } satisfies MachineSetupOpaquePresetSourceV1;
    const direct = { kind: 'direct' as const, setup: {} };
    if (principal === 'plain-member-retained-personal') {
      expect(await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: 0,
        sources: [{ ...source, kind: 'accountPreset', setup }, direct], exclusions: [],
        observedSourceFacts: { [`account:${presetId}`]: { pendingScripts: [0] } },
      })).toMatchObject({ status: 'applied' });
    }
    const initialWrites = fixture.metadataWrites.length;
    const projection = projectManagedMachinePresetForRecipientV1({ ...sealed,
      recipientAccountId: principal === 'wrong-recipient' ? 'alice' : accountId });
    // Only Home HTTP is substituted. Admission, Account custody and preset opening are real.
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => ({ status: 200,
      data: typeof body === 'object' && body !== null && 'purpose' in body
        ? { purpose: 'creationOrigin' }
        : { sources: [{ ...source, presetContent: projection }, direct] } }));
    onTestFinished(() => post.mockRestore());
    const result = await fixture.machineSetupPlan({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      sources: [source, direct], mode: 'effects' }, context: await contextFor('machines.setup.plan') });
    expect(fixture.rootLaunches).toEqual([]);
    expect(fixture.metadataWrites).toHaveLength(initialWrites);
    if (principal === 'wrong-recipient') {
      expect(result).toMatchObject({ ok: false, errorCode: 'credential_unavailable' });
      return;
    }
    if (principal === 'unadmitted-member') {
      // Never opened with the custodian's key: a typed refusal, not its credential_unavailable.
      expect(result).toMatchObject({ ok: false, errorCode: 'requester_account_context_unavailable' });
      return;
    }
    expect(result).toMatchObject({ sources: [source, direct], recipePlans: [] });
    const plan = MachineSetupPlanResultV1Schema.parse(result);
    const applied = await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, recipePlans: plan.recipePlans ?? [] },
      context: await contextFor('machines.setup.apply') });
    if (personal) {
      expect(applied).toMatchObject({ ok: false, errorCode: 'credential_unavailable' });
      expect(nativeTerminal.launches).toEqual([]);
      expect(fixture.metadataWrites).toHaveLength(initialWrites);
      return;
    }
    expect(applied).toMatchObject({ operationId: expect.any(String) });
    expect(fixture.machine.metadata?.setup?.sources).toEqual([
      { kind: 'accountPreset', presetId, presetRevision: 2, setupRevision: 1, contentEncryptionMode: mode, setup: {} }, direct,
    ]);
  });
  it('opens and runs only Account-authored automatic creation setup', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.creation-setup`;
    const { createRequesterCurrentnessSocketHarness } = await import('@/testkit/backends/requesterCurrentnessSocketHarness');
    const { acquireRequesterAccountEncryptionCurrentness } = await import('@/api/client/accountEncryptionCurrentnessObservation');
    const channel = await createRequesterCurrentnessSocketHarness();
    const serverHttpBaseUrl = channel.serverUrl;
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'e2ee', token, serverHttpBaseUrl });
    const currentness = acquireRequesterAccountEncryptionCurrentness({ accountId: 'alice', token, serverBaseUrl: serverHttpBaseUrl });
    onTestFinished(async () => { await currentness.dispose(); await channel.close(); });
    await currentness.read(undefined, { waitForReconnect: 'one_attempt' });
    nativeTerminal.autoExit = true;
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const presetId = 'creation-preset';
    const managedContinuation = { managedId: 'managed-preset', creationRequestId: 'preset-creation', expectedIntentRevision: 0,
      acquireRequestEnvelopeDigest: 'a'.repeat(43) };
    const setup = { scripts: [{ body: 'echo account-authored-creation', affects: 'none' as const }] };
    const launch = { provider: { pluginId: 'example.cloud', localId: 'sandbox' }, schemaVersion: 1, name: 'Cloud', choices: {} };
    const nativeResult = { kind: 'bound' as const, resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: 'guest' } } };
    const content = { t: 'plain' as const, v: { v: 1, name: 'Cloud', launch, setup, nativeResult } };
    const { signedXWingRecipient } = await createAccountSealCurrentnessFixture(fixture.credentials, target.homeId);
    if (!signedXWingRecipient) throw new Error('Expected the Account recipient');
    const encryption = fixture.credentials.encryption;
    if (!encryption) throw new Error('Expected E2EE fixture credentials');
    const project = async (authored: boolean) => {
      const sealed = await transitionManagedMachinePresetContentEncryptionModeV1({ presetId, fromMode: 'plain', toMode: 'e2ee',
      source: { content, recipientEnvelope: null }, accountId: 'alice', targetContentPublicKey: null,
      targetAccountRecipient: projectVerifiedOtherResourceRecipientV1(signedXWingRecipient.binding),
      ...(authored ? { sealOwnDataKey: async dataKey =>
        sealOwnResourceDataKey(encryption, 'machine-preset', dataKey) } : {}), randomBytes });
      if (!sealed) throw new Error('Expected a sealed Preset');
      return projectManagedMachinePresetForRecipientV1({ ...sealed, recipientAccountId: 'alice' });
    };
    let projection = await project(false);
    const preset = { id: presetId, revision: 1 };
    const sources = [{ kind: 'accountPresetOpaque' as const, presetId, presetRevision: 1, contentEncryptionMode: 'e2ee' as const },
      { kind: 'direct' as const, setup: {} }];
    const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/machines/setup/resolve') return { status: 200, data: {
        sources: [{ ...sources[0], presetContent: projection }, sources[1]],
        creation: { managedId: managedContinuation.managedId, preset },
      } };
      if (path === '/v1/machines/setup/report') return { status: 200, data: {} };
      if (path !== '/v1/machines/managed/actions/list') throw new Error(`Unexpected Home request: ${path}`);
      return { status: 200, data: { machines: [{ presetContent: projection, machine: {
        id: managedContinuation.managedId, homeId: target.homeId, custodianAccountId: 'alice',
        preset: { ...preset, contentEncryptionMode: 'e2ee' }, allocation: 'bound', creationState: 'active', desired: 'start',
        desiredWhen: 'now', intentRevision: 0, enrolledMachineId: target.machineId, retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false, creationRequestId: managedContinuation.creationRequestId, machineSetup: { state: 'skipped' },
      } }] } };
    });
    onTestFinished(() => post.mockRestore());
    const open = () => finishOwnCreationSetup({ ...target, requestId: managedContinuation.creationRequestId, startup: true,
      credentials: fixture.credentials, serverHttpBaseUrl, isCurrent: async () => true,
      signal: new AbortController().signal, observeOperation: async () => { throw new Error('No setup owed on this read'); } });
    const contextFor = (actionId: 'machines.setup.plan' | 'machines.setup.apply') => {
      const context = fixture.context(actionId);
      return { ...context, authority: 'account_automation' as const, externalActionExecutionAuthorization: {
        ...context.externalActionExecutionAuthorization!, binding: { ...context.externalActionExecutionAuthorization!.binding, managedContinuation },
      } };
    };
    const planSetup = () => fixture.machineSetupPlan({ input: { ...target, sources, mode: 'effects' },
      context: contextFor('machines.setup.plan') });
    const refused = await open();
    expect({ read: refused.failure, plan: await planSetup() }).toMatchObject({
      read: { ok: false, errorCode: 'saved_content_authorship_required', effectAttempted: false },
      plan: { ok: false, errorCode: 'saved_content_authorship_required' },
    });
    expect(nativeTerminal.launches).toEqual([]);
    expect(fixture.metadataWrites).toEqual([]);

    projection = await project(true);
    expect((await open()).failure).toBeNull();
    const result = await planSetup();
    expect(result).not.toHaveProperty('errorCode');
    const plan = MachineSetupPlanResultV1Schema.parse(result);
    const applied = await fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision,
      sources: plan.sources, recipePlans: plan.recipePlans ?? [] }, context: contextFor('machines.setup.apply') });
    expect(applied).toMatchObject({ operationId: expect.any(String) });
    expect(nativeTerminal.launches).toHaveLength(1);
    expect(fixture.machine.metadata?.setup?.sources).toEqual([
      { ...sources[0], kind: 'accountPreset', setup }, sources[1],
    ]);
  });
  it.each(['plain', 'e2ee', 'wrong-creation'] as const)('opens the admitted one-off on the installation without returning its recipe (%s)', async mode => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: mode === 'plain' ? 'plain' : 'e2ee' });
    nativeTerminal.autoExit = true;
    const direct = { kind: 'direct' as const, setup: {} };
    const setup = { scripts: [{ body: 'echo private-one-off-setup', affects: 'none' as const }] };
    const managedContinuation = { managedId: 'managed-one-off', creationRequestId: 'original-creation', expectedIntentRevision: 0,
      controller: { machineId: 'controller', installationId: 'controller-installation' }, acquireRequestEnvelopeDigest: 'b'.repeat(43) };
    const contextForPlan = () => {
      const context = fixture.context('machines.setup.plan');
      return { ...context, externalActionExecutionAuthorization: { ...context.externalActionExecutionAuthorization!,
        binding: { ...context.externalActionExecutionAuthorization!.binding, managedContinuation } } };
    };
    const contextForApply = () => {
      const context = fixture.context('machines.setup.apply');
      return { ...context, externalActionExecutionAuthorization: { ...context.externalActionExecutionAuthorization!,
        binding: { ...context.externalActionExecutionAuthorization!.binding, managedContinuation } } };
    };
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const originalSources = fixture.machine.metadata?.setup?.sources;
    const storage = await resolveCliAccountContentStorageForIdentity({
      credentials: fixture.credentials, currentness: fixture.accountEncryptionCurrentness,
    });
    const setupContent = storage.mode === 'plain' ? { t: 'plain', v: setup } : sealManagedOneOffSetupContentV1({
      homeId: target.homeId, requestId: mode === 'wrong-creation' ? 'another-creation' : managedContinuation.creationRequestId,
      material: storage.material, writePolicy: storage.admittedWritePolicy, setup,
    });
    const post = vi.spyOn(axios, 'post').mockImplementation(async url => ({
      status: 200,
      data: new URL(String(url)).pathname === '/v1/machines/setup/report'
        ? {} : { sources: [direct], creation: { managedId: managedContinuation.managedId,
          requestId: managedContinuation.creationRequestId, setupContent } },
    }));
    onTestFinished(() => post.mockRestore());
    const result = await fixture.machineSetupPlan({ input: { ...target, sources: [direct], mode: 'effects' },
      context: contextForPlan() });
    if (mode === 'wrong-creation') {
      expect(result).toMatchObject({ ok: false, errorCode: 'machine_setup_content_unavailable' });
      expect(nativeTerminal.launches).toEqual([]);
      expect(fixture.machine.metadata?.setup?.sources).toEqual(originalSources);
      return;
    }
    expect(result).toMatchObject({ sources: [direct], recipePlans: [] });
    expect(JSON.stringify(result)).not.toContain('private-one-off-setup');
    const plan = MachineSetupPlanResultV1Schema.parse(result);
    const applied = await fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision,
      sources: plan.sources, recipePlans: plan.recipePlans ?? [] }, context: contextForApply() });
    expect(applied).toMatchObject({ operationId: expect.any(String) });
    expect(fixture.machine.metadata?.setup?.sources).toEqual([{ kind: 'direct', setup }]);
    expect(post.mock.calls.filter(([url]) => String(url).endsWith('/v1/machines/setup/report')).map(([, body]) => body))
      .toEqual(['running', 'succeeded'].map(state => expect.objectContaining({ state, managedId: managedContinuation.managedId,
        creationRequestId: managedContinuation.creationRequestId })));
    expect(JSON.stringify(post.mock.calls.map(([, body]) => body))).not.toContain('private-one-off-setup');
  });
  it('refuses a Setup review that names a service outside Happier-managed custody', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const result = await fixture.createExecutor(fixture.credentials).execute('machines.setup.plan', {
      homeId: 'srv_home', machineId: fixture.machine.id, mode: 'effects',
      sources: [{ kind: 'direct', setup: { scripts: [{ body: 'echo never run', affects: { services: ['cron'] } }] } }],
    }, fixture.context('machines.setup.plan'));
    expect(result).toMatchObject({ ok: false, errorCode: 'plugin_managed_service_unavailable' });
    expect(fixture.rootLaunches).toEqual([]);
    expect(fixture.metadataWrites).toEqual([]);
  });
  it.each([
    { status: 401, body: { error: 'invalid_token', authorizationRefusal: 'verification_purpose' }, code: 'action_forbidden' },
    { status: 409, body: { code: 'preset_archived' }, code: 'preset_archived' },
    { status: 500, body: { code: 'private_server_code', message: 'PRIVATE_HOME_RESPONSE' }, code: 'machine_setup_request_failed' },
  ])('preserves closed Home refusal and HTTP status in preset Plan ($status)', async ({ status, body, code }) => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    // HTTP is the boundary; the Plan Action, signing, and failure projection remain real.
    const home = vi.spyOn(axios, 'post').mockImplementation(async url => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
      return { status, data: body };
    });
    onTestFinished(() => home.mockRestore());
    const result = await fixture.createExecutor(fixture.credentials).execute('machines.setup.plan', {
      homeId: 'srv_home', machineId: fixture.machine.id, mode: 'effects',
      sources: [{ kind: 'accountPresetOpaque', presetId: 'saved-preset', presetRevision: 1, contentEncryptionMode: 'plain' },
        { kind: 'direct', setup: {} }],
    }, fixture.context('machines.setup.plan'));
    expect(result).toMatchObject({ ok: false, errorCode: code,
      failureCause: { phase: status === 401 ? 'home.authorization.verification_purpose' : 'machines.setup.plan', httpStatus: status } });
    if (status === 401) expect(result).toMatchObject({ details: {
      requiredFact: 'verification_purpose', remedy: expect.any(String),
    } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_HOME_RESPONSE');
    expect(JSON.stringify(result)).not.toContain('private_server_code');
    expect(fixture.rootLaunches).toEqual([]);
    expect(fixture.metadataWrites).toEqual([]);
  });
  it.each([
    { homeCode: 'request_conflict', reviewCode: 'plan_changed' },
    { homeCode: 'preset_archived', reviewCode: 'required_fact_unavailable' },
    { homeCode: 'preset_not_found', reviewCode: 'required_fact_unavailable' },
  ])('keeps the attached copy when a preset Review returns $reviewCode', async ({ homeCode, reviewCode }) => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const presetId = 'attached-preset';
    await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: 0, sources: [
      { kind: 'accountPreset', presetId, presetRevision: 1, contentEncryptionMode: 'plain', setup: {} },
      { kind: 'direct', setup: {} },
    ], exclusions: [] });
    const attached = await fixture.client.getMachineSetupDesiredSnapshot();
    const candidatePreset = { presetId, presetRevision: 2 };
    const home = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
      expect(body).toEqual({ ...target, candidatePreset });
      return { status: 409, data: { code: homeCode } };
    });
    onTestFinished(() => home.mockRestore());
    const result = await fixture.createExecutor(fixture.credentials).execute('machines.setup.plan', {
      ...target, mode: 'effects', candidatePreset,
    }, fixture.context('machines.setup.plan'));
    expect(result).toMatchObject({ ok: false, errorCode: reviewCode, error: reviewCode,
      failureCause: { phase: 'machines.setup.plan', httpStatus: 409 } });
    expect(await fixture.client.getMachineSetupDesiredSnapshot()).toEqual(attached);
    expect(nativeTerminal.launches).toEqual([]);
  });
  it('preserves network failure codes when preset Plan cannot reach Home', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const home = vi.spyOn(axios, 'post').mockRejectedValue(Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }));
    onTestFinished(() => home.mockRestore());
    expect(await fixture.createExecutor(fixture.credentials).execute('machines.setup.plan', {
      homeId: 'srv_home', machineId: fixture.machine.id, mode: 'effects',
      sources: [{ kind: 'accountPresetOpaque', presetId: 'saved-preset', presetRevision: 1, contentEncryptionMode: 'plain' },
        { kind: 'direct', setup: {} }],
    }, fixture.context('machines.setup.plan'))).toMatchObject({ ok: false, errorCode: 'ECONNRESET',
      failureCause: { httpStatus: null } });
  });
  it.each([
    { exitCode: 0, reportFailure: 'lost', reportState: 'terminal' },
    { exitCode: 0, reportFailure: 'refused', reportState: 'terminal' },
    { exitCode: 23, reportFailure: 'lost', reportState: 'terminal' },
    { exitCode: 23, reportFailure: 'refused', reportState: 'terminal' },
    { exitCode: 0, reportFailure: 'lost', reportState: 'running' },
  ] as const)('preserves native outcome when the $reportState report is $reportFailure (native exit $exitCode)', async ({ exitCode, reportFailure, reportState }) => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const preset = { kind: 'accountPresetOpaque' as const, presetId: 'creation-preset', presetRevision: 1,
      contentEncryptionMode: 'plain' as const };
    const sources = [preset, { kind: 'direct' as const, setup: {} }];
    const resolvedSources = [{ ...preset, presetContent: { content: { t: 'plain', v: { v: 1, name: 'Creation',
      setup: { scripts: [{ body: `exit ${exitCode}`, affects: 'none' }] } } }, recipientEnvelope: null } }, sources[1]!];
    const reports: Array<Extract<ReturnType<typeof MachineSetupReportInputV1Schema.parse>, { state: unknown }>> = [];
    // Home transport is the boundary; planning, native tasks, and operation settlement remain real.
    const home = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (new URL(String(url)).pathname === '/v1/machines/setup/resolve') return { status: 200,
        data: { sources: resolvedSources, creation: { managedId: 'creation-machine', preset: { id: 'creation-preset', revision: 1 } } } };
      expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/report');
      const report = MachineSetupReportInputV1Schema.parse(body);
      if (!('state' in report)) throw new Error('Expected Setup state report');
      reports.push(report);
      if (report.state === 'running' && reportState !== 'running') return { status: 200, data: {} };
      if (reportFailure === 'lost') throw Object.assign(new Error('Connection lost'), { code: 'ECONNRESET' });
      return { status: 409, data: {} };
    });
    onTestFinished(() => home.mockRestore());
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources, mode: 'effects' }, context: fixture.context('machines.setup.plan'),
    }));
    const context = fixture.context('machines.setup.apply');
    const authorization = context.externalActionExecutionAuthorization!;
    const creationContext = { ...context, externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
      ...authorization, binding: { ...authorization.binding, managedContinuation: {
        managedId: 'creation-machine', creationRequestId: 'creation', expectedIntentRevision: 0,
        controller: { machineId: 'controller', installationId: 'controller-installation' },
        acquireRequestEnvelopeDigest: 'b'.repeat(43),
      } },
    }) };
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(exitCode));
    const result = await fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision,
      sources: plan.sources, exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] }, context: creationContext });
    if (reportState === 'running') {
      expect(result).toMatchObject({ ok: false, errorCode: 'ECONNRESET' });
      expect(reports.map(report => report.state)).toEqual(['running']);
      expect(nativeTerminal.launches).toHaveLength(0);
      expect(fixture.metadataWrites).toHaveLength(0);
      return;
    }
    expect(result).toMatchObject(exitCode === 0 ? { operationId: expect.any(String) }
      : { ok: false, errorCode: 'machine_setup_setup_failed',
        details: { kind: 'finiteCommand', phase: 'setup', step: 0, exitCode } });
    expect(reports.map(report => ({ state: report.state, errorCode: report.errorCode }))).toEqual([
      { state: 'running', errorCode: undefined },
      { state: exitCode === 0 ? 'succeeded' : 'failed', errorCode: exitCode === 0 ? undefined : 'machine_setup_setup_failed' },
    ]);
    expect(nativeTerminal.launches).toHaveLength(1);
  });
  it.each(['plain', 'e2ee'] as const)('clears a direct pre-existing recipe through Apply → conflict → Remove → replacement (%s)', async accountEncryptionMode => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'first-present', accountEncryptionMode,
      additionalPlugins: [{ files: {}, manifest: { schemaVersion: 2, id: 'happier.machine.recipes', version: '1.0.0',
        displayName: 'Machine recipes', runtime: { apiVersion: 1 }, contributes: {
          machineRecipes: [{ id: 'install-package', ...installPackage }],
        } } }],
    });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const item = { kind: 'setupRecipe' as const, selection: {
      ref: { pluginId: 'happier.machine.recipes', recipeId: 'install-package', revision: '1' },
      inputs: { package: { manager: 'apt', apt: { name: 'jq' } } },
    } };
    const sources = [{ kind: 'direct' as const, setup: { items: [item] } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources, mode: 'effects' }, context: fixture.context('machines.setup.plan'),
    }));
    expect(await fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision,
      sources: plan.sources, exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] },
      context: fixture.context('machines.setup.apply') })).toMatchObject({ operationId: expect.any(String) });
    const read = () => fixture.machineSetupPlan({ input: target, context: fixture.context('machines.setup.plan') });
    const persisted = MachineSetupPlanResultV1Schema.parse(await read());
    expect(persisted).toMatchObject({ desiredRevision: 1, sources,
      sourceFacts: { direct: { firstPresence: { [machineSetupItemKeyV1(item)]: 'present' } } } });
    const replacement = { ...item, selection: { ...item.selection, inputs: {
      package: { manager: 'apt', apt: { name: 'jq', version: '1.0' } },
    } } };
    expect(await fixture.machineSetupPlan({ input: { ...target, mode: 'effects',
      sources: [{ kind: 'direct', setup: { items: [item, replacement] } }] },
      context: fixture.context('machines.setup.plan') })).toMatchObject({ ok: false, errorCode: 'machine_setup_conflict' });
    const removal = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources: [{ kind: 'direct', setup: {} }], mode: 'effects', removeItemKeys: [] },
      context: fixture.context('machines.setup.plan'),
    }));
    expect(removal.removalPlans).toEqual([]);
    const nativeEffects = fixture.rootLaunches.length;
    expect(await fixture.machineSetupRemove({ input: { ...target, desiredRevision: removal.desiredRevision,
      sources: removal.sources, exclusions: removal.exclusions, removeItemKeys: [], removalPlans: [] },
      context: fixture.context('machines.setup.remove') })).toMatchObject({ operationId: expect.any(String) });
    const removed = MachineSetupPlanResultV1Schema.parse(await read());
    expect(removed).toMatchObject({ desiredRevision: 2, support: [] });
    expect(removed.sources).toEqual([{ kind: 'direct', setup: {} }]);
    expect((await fixture.readInstalled()).installed).toBe(true);
    expect(fixture.rootLaunches).toHaveLength(nativeEffects);
    const next = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources: [{ kind: 'direct', setup: { items: [replacement] } }], mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    expect(await fixture.apply({ input: { ...target, desiredRevision: next.desiredRevision,
      sources: next.sources, exclusions: next.exclusions, recipePlans: next.recipePlans ?? [] },
      context: fixture.context('machines.setup.apply', 'replacement-apply') })).toMatchObject({ operationId: expect.any(String) });
    expect(MachineSetupPlanResultV1Schema.parse(await read())).toMatchObject({
      desiredRevision: 3, sources: [{ kind: 'direct', setup: { items: [replacement] } }],
    });
  });
  it.each([['plain', false], ['plain', true], ['e2ee', false], ['e2ee', true]] as const)('continues the frozen reviewed Workflow setup after partial publication (%s, recipes %s)', async (accountEncryptionMode, withRecipes) => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const sources = [{ kind: 'direct' as const, setup: { ...(withRecipes ? { items: fixture.directSource.setup.items } : {}), scripts: [
      { body: 'printf FIRST', affects: 'none' as const }, { body: 'exit 23', affects: 'none' as const },
      { body: 'printf THIRD', affects: 'none' as const },
    ] } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources, mode: 'effects' }, context: fixture.context('machines.setup.plan'),
    }));
    const input = { ...target, desiredRevision: plan.desiredRevision, sources: plan.sources,
      exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] };
    nativeTerminal.onLaunch = () => queueMicrotask(() =>
      nativeTerminal.exit?.(nativeTerminal.launches.at(-1)?.args.at(-1) === 'exit 23' ? 23 : 0));
    expect(await fixture.apply({ input, context: fixture.context('machines.setup.apply', 'first') }))
      .toMatchObject({ ok: false, errorCode: 'machine_setup_setup_failed' });
    const recipeEffects = fixture.rootLaunches.length;
    expect(await fixture.apply({ input, context: fixture.context('machines.setup.apply', 'stale-ordinary') }))
      .toMatchObject({ ok: false, errorCode: 'plan_changed' });
    const baseRetryContext = fixture.context('machines.setup.apply', 'retry');
    const authorization = baseRetryContext.externalActionExecutionAuthorization!;
    const retryContext = { ...baseRetryContext, externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding,
      workflowActionOrigin: { runId: 'retained-setup', requestId: 'retry' } } } };
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(0));
    expect(await fixture.apply({ input, context: retryContext })).toMatchObject({ operationId: expect.any(String) });
    expect(nativeTerminal.launches.map(launch => launch.args.at(-1)))
      .toEqual(['printf FIRST', 'exit 23', 'exit 23', 'printf THIRD']);
    expect(fixture.rootLaunches).toHaveLength(recipeEffects);
    // A stale frozen input cannot replace a later deliberate desired edit.
    const completed = await fixture.client.getMachineSetupDesiredSnapshot();
    if (completed.status !== 'ready') throw new Error('Completed setup desired state unavailable');
    await fixture.client.captureMachineSetupDesired().apply({
      expectedDesiredRevision: completed.policy.revision,
      sources: [{ kind: 'direct', setup: {} }], exclusions: [],
    });
    const editedContext = { ...fixture.context('machines.setup.apply', 'after-edit'), externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding,
      requestId: 'after-edit', workflowActionOrigin: { runId: 'retained-setup', requestId: 'after-edit' } } } };
    expect(await fixture.apply({ input, context: editedContext })).toMatchObject({ ok: false, errorCode: 'plan_changed' });
  });
  it.each([['plain', false], ['plain', true], ['e2ee', false], ['e2ee', true]] as const)('recovers only unfinished scripts after a confirmed failed step (%s, update %s)', async (accountEncryptionMode, update) => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    nativeTerminal.onLaunch = () => {
      const body = nativeTerminal.launches.at(-1)?.args.at(-1);
      queueMicrotask(() => nativeTerminal.exit?.(body === 'exit 23' ? 23 : 0));
    };
    const scripts = [{ body: 'printf FIRST', affects: 'none' as const },
      { body: 'exit 23', affects: 'none' as const }, { body: 'printf THIRD', affects: 'none' as const }];
    const sources = [{ kind: 'direct' as const, setup: { scripts } }];
    const apply = async (next: typeof sources, requestId: string) => {
      const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
        input: { ...target, sources: next, mode: 'effects', ...(update && requestId !== 'first-failure' ? { removeItemKeys: [] } : {}) },
        context: fixture.context('machines.setup.plan'),
      }));
      return fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision,
        sources: plan.sources, exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [],
        ...(plan.removeItemKeys === undefined ? {} : { removeItemKeys: plan.removeItemKeys }) },
        context: fixture.context('machines.setup.apply', requestId) });
    };
    expect(await apply(sources, 'first-failure')).toMatchObject({ ok: false,
      errorCode: 'machine_setup_setup_failed', details: { kind: 'finiteCommand', phase: 'setup', step: 1, exitCode: 23 } });
    expect(await apply(sources, 'unchanged-recovery')).toMatchObject({ ok: false,
      errorCode: 'machine_setup_setup_failed', details: { kind: 'finiteCommand', phase: 'setup', step: 1, exitCode: 23 } });
    expect(nativeTerminal.launches.map(launch => launch.args.at(-1))).toEqual(['printf FIRST', 'exit 23', 'exit 23']);
    const corrected = [{ kind: 'direct' as const, setup: { scripts: [scripts[0]!, { body: 'printf FIXED', affects: 'none' as const }, scripts[2]!] } }];
    expect(await apply(corrected, 'corrected-recovery')).toMatchObject({ operationId: expect.any(String) });
    expect(nativeTerminal.launches.map(launch => launch.args.at(-1)))
      .toEqual(['printf FIRST', 'exit 23', 'exit 23', 'printf FIXED', 'printf THIRD']);
    const saved = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: target, context: fixture.context('machines.setup.plan'),
    }));
    expect(saved.sources).toEqual(corrected);
    expect(saved.sourceFacts?.direct?.pendingScripts).toBeUndefined();
    if (!update) {
      expect(await apply(corrected, 'explicit-full-reapply')).toMatchObject({ operationId: expect.any(String) });
      expect(nativeTerminal.launches.slice(-3).map(launch => launch.args.at(-1)))
        .toEqual(['printf FIRST', 'printf FIXED', 'printf THIRD']);
    }
  });
  it('reviews a corrected Setup without replaying its completed recipe or script', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const combined = createCombinedMachineSetupActionDeps({ readDeps: createUnavailableActionTransportDeps,
      targetPlan: fixture.machineSetupPlan, readHostFacts: async () => ({ machines: [{ machineId: target.machineId, online: true }] }),
      orchestrationDirectory: '/review', startCombined: async () => { throw new Error('Review cannot start work'); },
      waitForRun: async () => { throw new Error('Review cannot wait for work'); },
      readInvocations: async () => { throw new Error('Review cannot read child results'); },
    });
    const script = (body: string) => ({ body, affects: 'none' as const });
    const sources = (middle: string) => [{ kind: 'direct' as const, setup: {
      items: fixture.directSource.setup.items, scripts: [script('printf FIRST'), script(middle), script('printf LAST')],
    } }];
    const plan = async (middle: string) => MachineSetupPlanResultV1Schema.parse(await combined.machineSetupPlan!({
      input: { ...target, mode: 'effects', sources: sources(middle) }, context: fixture.context('machines.setup.plan'),
    }));
    const apply = async (reviewed: MachineSetupPlanResultV1, requestId: string) => {
      const input = { ...target, targets: [machineSetupApplyTargetFromPlanV1(target, reviewed)] };
      const context = fixture.context('machines.setup.apply', requestId);
      const prepared = await combined.prepareMachineSetupApply!({ input, context });
      if ('errorCode' in prepared) return prepared;
      return fixture.machineSetupApply({ input: prepared.input, context });
    };
    nativeTerminal.onLaunch = () => queueMicrotask(() =>
      nativeTerminal.exit?.(nativeTerminal.launches.at(-1)?.args.at(-1) === 'exit 23' ? 23 : 0));
    const first = await plan('exit 23');
    expect(first.recipePlans).toHaveLength(1);
    expect(await apply({ ...first, recipePlans: [] }, 'omitted-recipe'))
      .toMatchObject({ ok: false, errorCode: 'plan_changed' });
    expect((await fixture.readInstalled()).installed).toBe(false);
    expect(nativeTerminal.launches).toHaveLength(0);

    expect(await apply(first, 'first-failure')).toMatchObject({ ok: false, errorCode: 'machine_setup_setup_failed',
      details: { kind: 'finiteCommand', phase: 'setup', step: 1, exitCode: 23 } });
    const installed = await fixture.readInstalled();
    expect(installed.installed).toBe(true);
    const recipeLaunches = fixture.rootLaunches.length;
    expect(recipeLaunches).toBeGreaterThan(0);

    const recovery = await plan('printf FIXED');
    expect(recovery.recipePlans ?? []).toEqual([]);
    expect(await apply(recovery, 'corrected-recovery')).toMatchObject({ operationId: expect.any(String) });
    expect(nativeTerminal.launches.map(launch => launch.args.at(-1)))
      .toEqual(['printf FIRST', 'exit 23', 'printf FIXED', 'printf LAST']);
    expect(fixture.rootLaunches).toHaveLength(recipeLaunches);
    expect((await fixture.readInstalled()).effects).toEqual(installed.effects);
  });

  it('lets the person who ran a failed Setup step read its retained output and refuses everyone else', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    // The live defect needs the portable Home id to differ from the routing profile.
    expect(configuration.activeServerId).not.toBe('srv_home');
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(23));
    const sources = [{ kind: 'direct' as const, setup: { scripts: [{ body: 'exit 23', affects: 'none' as const }] } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources, mode: 'effects' }, context: fixture.context('machines.setup.plan'),
    }));
    expect(await fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision, sources: plan.sources,
      exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ ok: false, errorCode: 'machine_setup_setup_failed', details: { kind: 'finiteCommand', exitCode: 23 } });
    const terminalId = fixture.client.getFiniteTerminalSessions()?.list().at(-1)?.terminalId;
    if (!terminalId) throw new Error('Setup step terminal was not retained');
    const manager: unknown = Reflect.get(fixture.client, 'rpcHandlerManager');
    if (!(manager instanceof RpcHandlerManager)) throw new Error('Expected installed native RPC owner');
    // Ingress admission already passed in the live refusal (phase rpc.handler);
    // the real terminal read handler decides from the retained custody.
    const read = (actorAccountId: string, role: 'use' | 'manage') => manager.invokeLocal(
      RPC_METHODS.DAEMON_TERMINAL_STREAM_READ_BYTES, { terminalId, byteOffset: 0 }, { admissionResult: { ok: true },
        rpcContext: { callerAuthority: 'present_user',
        machineAdmission: { actorAccountId, custodianAccountId: 'alice', machineId: fixture.machine.id,
          installationId: fixture.installation.installationId, role, encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true } });
    const owner = await read('alice', 'manage');
    expect(owner, JSON.stringify(owner)).toMatchObject({ ok: true });
    for (const role of ['use', 'manage'] as const)
      expect(await read('mallory', role)).toMatchObject({ ok: false, code: 'terminal_forbidden' });
  });
  it('publishes successful Apply inventory once and reuses it on inert current-copy reads', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources: fixture.sources, mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ operationId: expect.any(String) });
    const commandsAfterApply = fixture.nativeCommands.length;
    for (let read = 0; read < 2; read++) {
      expect(await fixture.machineSetupPlan({ input: { homeId: 'srv_home', machineId: fixture.machine.id },
        context: fixture.context('machines.setup.plan') })).toMatchObject({
        support: [{ sourceIndex: 0, itemIndex: 0, status: 'satisfied' }],
      });
    }
    await fixture.client.updateDaemonState(state => {
      if (!state?.setup) throw new Error('Apply must publish its inventory');
      return { ...state, setup: { ...state.setup, desiredRevision: state.setup.desiredRevision - 1 } };
    });
    expect(await fixture.machineSetupPlan({ input: { homeId: 'srv_home', machineId: fixture.machine.id },
      context: fixture.context('machines.setup.plan') })).toMatchObject({
      support: [{ sourceIndex: 0, itemIndex: 0, status: 'unverifiable' }],
    });
    expect(fixture.nativeCommands).toHaveLength(commandsAfterApply);
  });
  it.each([false, true])('binds native Apply to the installed recipe plan (tampered: %s)', async tampered => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources: fixture.sources, mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    const recipePlans = (plan.recipePlans ?? []).map(entry => {
      if (!tampered) return entry;
      const { v: _version, planDigest: _digest, ...contents } = entry.plan;
      return { ...entry, plan: createMachineSetupEffectPlan({ ...contents,
        steps: [...contents.steps, { id: 'unreviewed-script', kind: 'script', shell: 'sh', body: 'true\n' }],
        nativeFacts: [...contents.nativeFacts, { stepId: 'unreviewed-script', status: 'drifted', facts: {} }],
      }) };
    });
    expect(recipePlans).toHaveLength(1);
    const result = await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: [], recipePlans },
      context: fixture.context('machines.setup.apply') });
    if (tampered) {
      expect(result).toMatchObject({ ok: false, errorCode: 'plan_changed' });
      expect(fixture.rootLaunches).toEqual([]);
      expect(fixture.metadataWrites).toEqual([]);
    } else {
      expect(result).toMatchObject({ operationId: expect.any(String) });
      expect((await fixture.readInstalled()).installed).toBe(true);
    }
  });
  it.each([
    { by: 'the computer itself', tampered: false }, { by: 'the computer itself', tampered: true },
    { by: 'its controller', tampered: false, controller: { machineId: 'controller', installationId: 'controller-installation' } },
    { by: 'its controller', tampered: true, controller: { machineId: 'controller', installationId: 'controller-installation' } },
  ])('runs only the steps of the creation it names when $by applies setup unasked (tampered: $tampered)', async ({ tampered, controller }) => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const preset = { kind: 'accountPresetOpaque' as const, presetId: 'creation-preset', presetRevision: 1, contentEncryptionMode: 'plain' as const };
    const direct = { kind: 'direct' as const, setup: {} };
    // Home's HTTP is the boundary; it returns the creation's own retained content.
    const home = vi.spyOn(axios, 'post').mockImplementation(async url => new URL(String(url)).pathname === '/v1/machines/setup/resolve'
      ? { status: 200, data: { creation: { managedId: 'creation-machine', preset: { id: 'creation-preset', revision: 1 } },
        sources: [{ ...preset, presetContent: { content: { t: 'plain', v: { v: 1, name: 'Creation', setup: fixture.directSource.setup } },
          recipientEnvelope: null } }, direct] } }
      : { status: 200, data: {} });
    onTestFinished(() => home.mockRestore());
    const admit = (actionId: 'machines.setup.plan' | 'machines.setup.apply') => {
      const context = fixture.context(actionId);
      const authorization = context.externalActionExecutionAuthorization!;
      return { ...context, externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ ...authorization,
        binding: { ...authorization.binding, managedContinuation: { managedId: 'creation-machine', creationRequestId: 'creation',
          expectedIntentRevision: 0, ...(controller ? { controller } : {}), acquireRequestEnvelopeDigest: 'b'.repeat(43) } } }) };
    };
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources: [preset, direct], mode: 'effects' }, context: admit('machines.setup.plan') }));
    expect(plan.recipePlans).toHaveLength(1);
    const recipePlans = plan.recipePlans!.map(entry => {
      if (!tampered) return entry;
      const { v: _version, planDigest: _digest, ...contents } = entry.plan;
      return { ...entry, plan: createMachineSetupEffectPlan({ ...contents,
        steps: [...contents.steps, { id: 'unreviewed-script', kind: 'script', shell: 'sh', body: 'true\n' }],
        nativeFacts: [...contents.nativeFacts, { stepId: 'unreviewed-script', status: 'drifted', facts: {} }] }) };
    });
    // This Apply is its own operation, so no earlier review of a parent stands behind its steps.
    const result = await fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision, sources: plan.sources,
      exclusions: plan.exclusions, recipePlans }, context: { ...admit('machines.setup.apply'),
      operationAcceptance: { actionId: 'machines.setup.apply', operationId: 'creation-setup', accept() {} } } });
    if (tampered) {
      expect(result).toMatchObject({ ok: false, errorCode: 'plan_changed' });
      expect(fixture.rootLaunches).toEqual([]);
      expect(fixture.metadataWrites).toEqual([]);
    } else {
      expect(result).toMatchObject({ operationId: expect.any(String) });
      expect((await fixture.readInstalled()).installed).toBe(true);
    }
  });
  it.each(['admission', 'installation', 'credentials'] as const)('retains the installed runtime %s refusal in a managed Plan', async reason => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const admittedContext = fixture.context('machines.setup.plan');
    const { machineAdmission: _machineAdmission, ...unadmittedContext } = admittedContext;
    const context = { ...(reason === 'admission' ? unadmittedContext : admittedContext),
      externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({
      ...admittedContext.externalActionExecutionAuthorization,
      binding: { ...admittedContext.externalActionExecutionAuthorization!.binding, managedContinuation: {
        managedId: 'managed', creationRequestId: 'creation', expectedIntentRevision: 0,
        controller: { machineId: 'controller', installationId: 'controller-installation' },
        acquireRequestEnvelopeDigest: 'b'.repeat(43),
      } },
    }) };
    if (reason === 'installation') osStore.identity = null;
    else if (reason === 'credentials') osStore.credentials = null;
    const executor = fixture.createExecutor(fixture.credentials, {
      machineSetupPlan: createMachineSetupPlanAction({ apiMachine: fixture.client,
        machineId: fixture.machine.id, homeId: 'srv_home', installation: fixture.installation }),
    });
    expect(await executor.execute('machines.setup.plan', { homeId: 'srv_home', machineId: fixture.machine.id,
      sources: fixture.sources, mode: 'effects' }, context)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
      details: { kind: 'machineSetup', failure: { kind: 'target_unavailable', phase: 'machine_setup_target',
        branch: 'installed_runtime', reason } } });
    expect(fixture.rootLaunches).toEqual([]);
    expect(fixture.metadataWrites).toEqual([]);
  });
  it.each(['plain', 'e2ee'] as const)('keeps detached opaque preset items local through Apply and frozen Workflow retry (%s)', async accountEncryptionMode => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const items = fixture.directSource.setup.items!;
    const local = { kind: 'accountPreset' as const, presetId: 'private-retained', presetRevision: 3,
      contentEncryptionMode: accountEncryptionMode, setup: { items } };
    await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: 0,
      sources: [local, { kind: 'direct', setup: {} }], exclusions: [] });
    const sources = [{ kind: 'direct' as const, setup: { scripts: [{ body: 'exit 23', affects: 'none' as const }] } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources, mode: 'effects' }, context: fixture.context('machines.setup.plan'),
    }));
    // This signed Home input carries the original public proposal. Kept private
    // items are normalized only inside the daemon's desired metadata owner.
    expect(plan.sources).toEqual(sources);
    const input = { ...target, desiredRevision: plan.desiredRevision, sources: plan.sources,
      exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] };
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(23));
    expect(await fixture.apply({ input, context: fixture.context('machines.setup.apply', 'first-detach') }))
      .toMatchObject({ ok: false, errorCode: 'machine_setup_setup_failed' });
    const current = await fixture.client.getMachineSetupDesiredSnapshot();
    expect(current).toMatchObject({ status: 'ready', policy: { sources: [{ kind: 'direct', setup: { items } }] } });
    expect(await fixture.apply({ input, context: fixture.context('machines.setup.apply', 'stale-detach') }))
      .toMatchObject({ ok: false, errorCode: 'plan_changed' });
    const context = fixture.context('machines.setup.apply', 'retry-detach');
    const authorization = context.externalActionExecutionAuthorization!;
    const retry = { ...context, externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding,
      workflowActionOrigin: { runId: 'retained-detach', requestId: 'retry-detach' } } } };
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(0));
    expect(await fixture.apply({ input, context: retry })).toMatchObject({ operationId: expect.any(String) });
    const completed = await fixture.client.getMachineSetupDesiredSnapshot();
    expect(completed).toMatchObject({ status: 'ready', policy: { sources: [{ kind: 'direct', setup: { items } }] } });
    if (completed.status !== 'ready') throw new Error('Missing completed desired state');
    expect(completed.policy.pendingScriptSources).toBeUndefined();
    await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: completed.policy.revision,
      sources: [{ kind: 'direct', setup: { items, scripts: [{ body: 'changed', affects: 'none' }] } }], exclusions: [] });
    const afterEdit = fixture.context('machines.setup.apply', 'after-detach-edit');
    expect(await fixture.apply({ input, context: { ...afterEdit, externalActionExecutionAuthorization: {
      ...afterEdit.externalActionExecutionAuthorization!, binding: { ...afterEdit.externalActionExecutionAuthorization!.binding,
        workflowActionOrigin: { runId: 'retained-detach', requestId: 'after-detach-edit' } } } } }))
      .toMatchObject({ ok: false, errorCode: 'plan_changed' });
  });
  it('returns the exact resolved opaque preset projection beside Plan without sending its setup to Home', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const opaque = { kind: 'accountPresetOpaque' as const, presetId: 'historical-preset', presetRevision: 4,
      contentEncryptionMode: 'plain' as const };
    const direct = { kind: 'direct' as const, setup: {} };
    const sources = [opaque, direct];
    const resolvedSources = [{ ...opaque, presetContent: { content: { t: 'plain' as const, v: { v: 1,
      name: 'Historical private setup', setup: { scripts: [{ body: 'private setup', affects: 'none' as const }] } } },
      recipientEnvelope: null } }, direct];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
      expect(body).toEqual({ homeId: 'srv_home', machineId: fixture.machine.id,
        candidatePreset: { presetId: opaque.presetId, presetRevision: opaque.presetRevision } });
      return { status: 200, data: { sources: resolvedSources } };
    });
    const plan = MachineSetupPlanResultV1Schema.parse(await createMachineSetupPlanAction({ apiMachine: fixture.client,
      machineId: fixture.machine.id, homeId: 'srv_home', installation: fixture.installation })({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources, mode: 'check' },
      context: fixture.context('machines.setup.plan'),
    }));

    expect(plan.sources).toEqual(sources);
    expect(plan.resolvedSources).toEqual(resolvedSources);
    expect(machineSetupApplyTargetFromPlanV1({ homeId: 'srv_home', machineId: fixture.machine.id }, plan)).not.toHaveProperty('resolvedSources');
    expect(JSON.stringify(post.mock.calls)).not.toContain('private setup');
  });
  it.each(['settled sibling', 'pending sibling', 'equal candidate', 'candidate retry', 'stopped-run retry'] as const)
  ('applies only the addressed preset candidate with %s', async scenario => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const script = (body: string) => ({ body, affects: 'none' as const });
    const local = { kind: 'accountPreset' as const, presetId: 'candidate-preset', presetRevision: 3, setupRevision: 1,
      contentEncryptionMode: 'plain' as const, setup: { scripts: [script('echo unchanged'), script('echo incumbent')] } };
    const retained = { ...local, presetId: 'unreadable-retained', presetRevision: 1, setup: { scripts: [
      script('echo retained'), script('exit 23'),
    ] } };
    const retainedFacts = { [`account:${retained.presetId}`]: { pendingScripts: [1] } };
    const pending = scenario !== 'settled sibling';
    const equal = scenario === 'equal candidate';
    const fails = scenario === 'candidate retry' || scenario === 'stopped-run retry';
    const candidateScripts = equal ? local.setup.scripts : [script('echo unchanged'), script('echo candidate')];
    const direct = { kind: 'direct' as const, setup: {} };
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const launchedBodies = () => nativeTerminal.launches.map(launch => launch.args.at(-1));
    nativeTerminal.onLaunch = () => queueMicrotask(() => {
      const body = launchedBodies().at(-1);
      nativeTerminal.exit?.(body === 'exit 23' ? 23 : fails && body === 'echo candidate' ? 17 : 0);
    });
    const control = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, mode: 'effects', sources: [{ kind: 'direct', setup: {
        scripts: [{ body: 'printf CONTROL', affects: 'none' }] } }] }, context: fixture.context('machines.setup.plan'),
    }));
    expect(await fixture.apply({ input: machineSetupApplyTargetFromPlanV1(target, control),
      context: fixture.context('machines.setup.apply', 'known-good-control') })).toMatchObject({ operationId: expect.any(String) });
    expect(nativeTerminal.launches).toHaveLength(1);
    await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: 1, sources: [local, retained, direct], exclusions: [],
      ...(pending ? { observedSourceFacts: retainedFacts } : {}),
    });
    const before = await fixture.client.getMachineSetupDesiredSnapshot();
    const candidate = { kind: 'accountPresetOpaque' as const, presetId: local.presetId, presetRevision: 4, setupRevision: 2,
      contentEncryptionMode: 'plain' as const };
    const candidatePreset = { presetId: candidate.presetId, presetRevision: candidate.presetRevision };
    const sources = [candidate, { kind: 'accountPresetOpaque' as const, presetId: retained.presetId,
      presetRevision: retained.presetRevision, setupRevision: retained.setupRevision, contentEncryptionMode: retained.contentEncryptionMode }, direct];
    let candidateAdvanced = false;
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
      if (typeof body === 'object' && body !== null && 'purpose' in body) {
        expect(body).toEqual({ homeId: 'srv_home', machineId: fixture.machine.id, purpose: 'creationOrigin',
          candidates: sources.filter(source => source.kind === 'accountPresetOpaque') });
        return { status: 200, data: { purpose: 'creationOrigin' } };
      }
      expect(body).toEqual({ homeId: 'srv_home', machineId: fixture.machine.id, candidatePreset });
      if (candidateAdvanced) return { status: 409, data: { code: 'request_conflict' } };
      return { status: 200, data: { sources: [{ ...candidate, presetContent: {
        content: { t: 'plain', v: { v: 1, name: 'Candidate', setup: { scripts: candidateScripts } } },
        recipientEnvelope: null } }, direct] } };
    });
    onTestFinished(() => post.mockRestore());
    const result = await fixture.createExecutor(fixture.credentials).execute('machines.setup.plan', {
      homeId: 'srv_home', machineId: fixture.machine.id, candidatePreset, mode: 'effects',
    }, fixture.context('machines.setup.plan'));
    expect(result).toMatchObject({ ok: true, result: { sources, desiredRevision: 2 } });
    expect(await fixture.client.getMachineSetupDesiredSnapshot()).toEqual(before);
    expect(fixture.rootLaunches).toEqual([]);
    expect(post).toHaveBeenCalledTimes(1);
    const plan = MachineSetupPlanResultV1Schema.parse(result.ok ? result.result : null);
    expect(plan).toMatchObject({ candidatePreset, review: { presetUpdateEffects: { toolchain: false,
      scripts: equal ? [] : [{ sourceIndex: 0, scriptIndex: 1 }],
    } } });
    const review = await hydrateManagedOpaqueSetupSourcePresentationsV1({
      sources: plan.sources, resolvedSources: plan.resolvedSources ?? [],
      open: ({ presetId, projection }) => openManagedMachinePresetRecipientProjectionV1({ presetId, mode: 'plain', projection }),
    });
    expect(review).toMatchObject([
      { kind: 'opened', source: { presetRevision: 4, setup: { scripts: candidateScripts } } },
      { kind: 'unavailable', source: { presetId: retained.presetId } },
      { kind: 'opened', source: direct },
    ]);
    const input = machineSetupApplyTargetFromPlanV1(target, plan);
    const context = fixture.context('machines.setup.apply', 'reviewed-candidate');
    const applied = await fixture.apply({ input, context });
    expect(applied).toMatchObject(fails ? { ok: false, errorCode: 'machine_setup_setup_failed',
      details: { kind: 'finiteCommand', step: 1, exitCode: 17 } } : { operationId: expect.any(String) });
    expect(await fixture.client.getMachineSetupDesiredSnapshot()).toMatchObject({ status: 'ready', policy: {
      revision: 3, sources: [{ kind: 'accountPreset', presetId: candidate.presetId,
        presetRevision: 4, setupRevision: 2 }, retained, direct],
      ...(pending ? { sourceFacts: { ...retainedFacts, ...(fails ? { [`account:${candidate.presetId}`]: { pendingScripts: [1] } } : {}) } } : {}),
    } });
    expect(launchedBodies()).toEqual(equal ? ['printf CONTROL'] : ['printf CONTROL', 'echo candidate']);
    expect(post).toHaveBeenCalledTimes(3);
    if (fails) {
      const retry = fixture.context('machines.setup.apply', 'retry-candidate');
      const authorization = retry.externalActionExecutionAuthorization!;
      nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(0));
      if (scenario === 'stopped-run retry') {
        candidateAdvanced = true;
        const recovery = await fixture.machineSetupPlan({ input: { ...target, mode: 'effects', candidatePreset },
          context: fixture.context('machines.setup.plan', 'review-candidate-recovery') });
        expect(recovery).toMatchObject({ candidatePreset, review: { presetUpdateEffects: { toolchain: false,
          scripts: [{ sourceIndex: 0, scriptIndex: 1 }],
        } } });
        const receipts = await fixture.operations.handlers.listV2({ states: ['failed'],
          requestIdentity: { actionId: 'machines.setup.apply', requestId: context.actionRequestId! } }, context);
        expect(receipts.items).toContainEqual(expect.objectContaining({ domainRef: expect.objectContaining({
          kind: 'machineSetup', source: expect.objectContaining({ candidatePreset, sources }),
        }) }));
        expect(await fixture.apply({ input: machineSetupApplyTargetFromPlanV1(target, MachineSetupPlanResultV1Schema.parse(recovery)),
          context: retry })).toMatchObject({ operationId: expect.any(String) });
      } else {
        expect(await fixture.apply({ input, context: { ...retry, externalActionExecutionAuthorization: { ...authorization,
          binding: { ...authorization.binding, workflowActionOrigin: { runId: 'retained-candidate', requestId: 'retry-candidate' } } },
        } })).toMatchObject({ operationId: expect.any(String) });
      }
      expect(launchedBodies()).toEqual(['printf CONTROL', 'echo candidate', 'echo candidate']);
      expect(await fixture.client.getMachineSetupDesiredSnapshot()).toMatchObject({ status: 'ready', policy: { sourceFacts: retainedFacts } });

      const recovery = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({ input: { ...target, mode: 'effects' },
        context: fixture.context('machines.setup.plan', 'review-recovery') }));
      expect(await fixture.apply({ input: machineSetupApplyTargetFromPlanV1(target, recovery),
        context: fixture.context('machines.setup.apply', 'apply-recovery') })).toMatchObject({ operationId: expect.any(String) });
      expect(launchedBodies()).toEqual(['printf CONTROL', 'echo candidate', 'echo candidate', 'exit 23']);
    }
  });
  it('addresses every script its source-change Apply runs, including a retained preset the reviewer cannot open', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const script = (body: string) => ({ body, affects: 'none' as const });
    const settled = { kind: 'accountPreset' as const, presetId: 'settled-preset', presetRevision: 2, setupRevision: 0,
      contentEncryptionMode: 'plain' as const, setup: { scripts: [script('echo settled')] } };
    const retained = { ...settled, presetId: 'retained-pending', presetRevision: 1, setup: { scripts: [
      script('echo retained-done'), script('echo retained-pending'),
    ] } };
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(0));
    await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: 0,
      sources: [settled, retained, { kind: 'direct', setup: {} }], exclusions: [],
      observedSourceFacts: { [`account:${retained.presetId}`]: { pendingScripts: [1] } } });
    const reference = ({ setup: _setup, ...source }: typeof settled) => ({ ...source, kind: 'accountPresetOpaque' as const });
    // Home is the HTTP boundary: retained copies need no resolution, only the creation-origin read.
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
      expect(body).toMatchObject({ purpose: 'creationOrigin' });
      return { status: 200, data: { purpose: 'creationOrigin' } };
    });
    onTestFinished(() => post.mockRestore());
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({ input: { ...target, mode: 'effects',
      sources: [reference(settled), reference(retained), { kind: 'direct', setup: { scripts: [script('printf TEAM')] } }] },
    context: fixture.context('machines.setup.plan', 'source-change-review') }));
    // Retained copies stay opaque to the reviewer, so the Plan's addresses are the only review of their scripts.
    expect(plan.resolvedSources?.slice(0, 2)).toEqual([null, null]);
    const reviewed = plan.review?.presetUpdateEffects?.scripts;
    expect(reviewed).toEqual([{ sourceIndex: 1, scriptIndex: 1 }, { sourceIndex: 2, scriptIndex: 0 }]);

    // An agent-requested Apply is previewed at admission: its approval names the same executing scripts.
    const input = { ...target, targets: [machineSetupApplyTargetFromPlanV1(target, plan)] };
    const approval = await createCombinedMachineSetupActionDeps({ readDeps: createUnavailableActionTransportDeps,
      targetPlan: fixture.machineSetupPlan, readHostFacts: async () => ({ machines: [{ machineId: target.machineId, online: true }] }),
      orchestrationDirectory: '/review', startCombined: async () => { throw new Error('Preparation cannot start work'); },
      waitForRun: async () => { throw new Error('Preparation cannot wait for work'); },
      readInvocations: async () => { throw new Error('Preparation cannot read child results'); },
    }).prepareMachineSetupApply!({ input, context: fixture.context('machines.setup.apply', 'agent-apply-review') });
    expect(approval).toMatchObject({ input, preview: { kind: 'machineSetup', scripts: [{ targetIndex: 0,
      homeId: target.homeId, machineId: target.machineId,
      review: { steps: plan.review?.steps, presetUpdateEffects: plan.review?.presetUpdateEffects },
      resolvedSources: plan.resolvedSources }] } });

    expect(await fixture.apply({ input: machineSetupApplyTargetFromPlanV1(target, plan),
      context: fixture.context('machines.setup.apply', 'source-change-apply') })).toMatchObject({ operationId: expect.any(String) });

    const local = [settled.setup, retained.setup, { scripts: [script('printf TEAM')] }];
    expect(nativeTerminal.launches.map(launch => launch.args.at(-1)))
      .toEqual(reviewed?.map(({ sourceIndex, scriptIndex }) => local[sourceIndex]?.scripts[scriptIndex]?.body));
  });
  it('checks the admitted local copy without re-reading its preset authority', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const local = { kind: 'accountPreset' as const, presetId: 'retained-preset', presetRevision: 3,
      setupRevision: 1, contentEncryptionMode: 'plain' as const, setup: {} };
    const direct = { kind: 'direct' as const, setup: {} };
    await fixture.client.captureMachineSetupDesired().apply({ expectedDesiredRevision: 0, sources: [local, direct], exclusions: [] });
    const before = await fixture.client.getMachineSetupDesiredSnapshot();
    const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Preset authority is unavailable'));
    onTestFinished(() => post.mockRestore());
    const result = await createMachineSetupPlanAction({ apiMachine: fixture.client, machineId: fixture.machine.id,
      homeId: 'srv_home', installation: fixture.installation })({ input: { homeId: 'srv_home', machineId: fixture.machine.id, mode: 'check' },
      context: fixture.context('machines.setup.plan') });
    expect(result).toMatchObject({ desiredRevision: 1, sources: [{ kind: 'accountPresetOpaque', presetId: local.presetId,
      presetRevision: 3, setupRevision: 1 }, direct] });
    expect(await fixture.client.getMachineSetupDesiredSnapshot()).toEqual(before);
    expect(post).not.toHaveBeenCalled();
    expect(fixture.rootLaunches).toEqual([]);
  });
  it('reapplies the admitted CRLF script after its plain Preset changes on Home', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', accountEncryptionMode: 'plain' });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const originalBody = '\r\necho retained-plain-source\r\n';
    const preset = { kind: 'accountPresetOpaque' as const, presetId: 'retained-crlf', presetRevision: 1,
      setupRevision: 1, contentEncryptionMode: 'plain' as const };
    const direct = { kind: 'direct' as const, setup: {} };
    const sources = [preset, direct];
    let published = { revision: 1, body: originalBody };
    const home = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/setup/resolve');
      if (typeof body === 'object' && body !== null && 'purpose' in body) {
        return { status: 200, data: { purpose: 'creationOrigin' } };
      }
      return { status: 200, data: { sources: [{ ...preset, presetRevision: published.revision,
        setupRevision: published.revision, presetContent: { recipientEnvelope: null, content: { t: 'plain', v: {
          v: 1, name: 'Retained CRLF source', setup: { scripts: [{ body: published.body, affects: 'none' }] },
        } } } }, direct] } };
    });
    onTestFinished(() => home.mockRestore());
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(0));

    const applyCopies = async (copies: MachineSetupPlanResultV1['sources'], requestId: string) => {
      const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
        input: { ...target, sources: copies, mode: 'effects' }, context: fixture.context('machines.setup.plan'),
      }));
      expect(await fixture.apply({ input: machineSetupApplyTargetFromPlanV1(target, plan),
        context: fixture.context('machines.setup.apply', requestId) })).toMatchObject({ operationId: expect.any(String) });
    };
    await applyCopies(sources, 'attach-crlf');
    expect(nativeTerminal.launches.map(launch => launch.args.at(-1))).toEqual([originalBody]);

    published = { revision: 2, body: '\r\necho edited-preset-source\r\n' };
    const current = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: target, context: fixture.context('machines.setup.plan'),
    }));
    expect(current.sources).toEqual(sources);
    await applyCopies(current.sources, 'reapply-crlf');
    expect(nativeTerminal.launches.map(launch => launch.args.at(-1))).toEqual([originalBody, originalBody]);
  });
  it.each([
    { unavailable: 'locks', present: false, mode: 'plain' },
    { unavailable: 'presence', present: false, mode: 'plain' },
    { unavailable: 'presence', present: false, mode: 'e2ee' },
    { unavailable: 'locks', present: true, mode: 'plain' },
    { unavailable: 'presence', present: true, mode: 'plain' },
  ] as const)('retains executing pre-install presence for Remove when $unavailable is unavailable ($present, $mode)', async ({ unavailable, present, mode }) => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: present ? 'first-present' : 'first-absent',
      accountEncryptionMode: mode, unprivilegedPackageFactUnavailable: unavailable });
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources: fixture.sources, mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    expect(plan.recipePlans?.[0]?.plan.nativeFacts[0]?.status).toBe('unavailable');
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ operationId: expect.any(String) });
    const item = fixture.directSource.setup.items![0]!;
    if (item.kind !== 'setupRecipe' && item.kind !== 'softwareRecipe') throw new Error('Expected the native package recipe');
    const itemKey = machineSetupItemKeyV1(item);
    expect(fixture.machine.metadata?.setup?.sourceFacts?.direct?.firstPresence?.[itemKey]).toBe(present ? 'present' : 'absent');
    expect((await fixture.readInstalled()).installed).toBe(true);
    const removal = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources: [{ kind: 'direct', setup: {} }], mode: 'effects',
        removeItemKeys: present ? [] : [itemKey] }, context: fixture.context('machines.setup.plan'),
    }));
    if (present) {
      expect(removal.removalOffers).toContainEqual(expect.objectContaining({ itemKey, status: 'notEligible', reason: 'preExisting' }));
      expect(removal.removalPlans).toEqual([]);
    } else {
      expect(removal.removalPlans).toHaveLength(1);
      expect(await fixture.machineSetupRemove({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
        desiredRevision: removal.desiredRevision, sources: removal.sources, exclusions: removal.exclusions,
        removeItemKeys: [itemKey], removalPlans: removal.removalPlans ?? [] }, context: fixture.context('machines.setup.remove') }))
        .toMatchObject({ operationId: expect.any(String) });
      expect((await fixture.readInstalled()).installed).toBe(false);
      const afterRemoval = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
        input: { homeId: 'srv_home', machineId: fixture.machine.id,
          sources: [{ kind: 'direct', setup: {} }], mode: 'effects' },
        context: fixture.context('machines.setup.plan'),
      }));
      expect(afterRemoval.removalOffers ?? []).not.toContainEqual(expect.objectContaining({ itemKey, status: 'eligible' }));
      expect(afterRemoval.removalPlans ?? []).toEqual([]);
    }
  });
  it('checks and publishes OS updates through Plan without changing desired Software or loading recipes', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    // This native command fixture models Linux, independently of the test host.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    onTestFinished(() => { Object.defineProperty(process, 'platform', platform); });
    const commands: string[] = [];
    const planAction = createMachineSetupPlanAction({ apiMachine: fixture.client,
      machineId: fixture.machine.id, homeId: 'srv_home', runNative: async command => {
        commands.push(command.executable);
        if (command.executable === 'apt-get') return { code: 0, stderr: '', stdout: command.args[0] === '-s'
          ? '1 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\nInst jq [0.9] (1.0 Debian-Security:12/stable-security [amd64])\n' : 'apt 2.6' };
        if (command.executable === 'dpkg') return { code: 0, stdout: 'amd64\n', stderr: '' };
        if (command.executable === 'apt-cache') return { code: 0,
          stdout: ' 500 http://deb.example.org/debian bookworm/main amd64 Packages\n', stderr: '' };
        if (command.executable === 'dpkg-query') return { code: 0,
          stdout: 'jq\tinstall ok installed\t0.9\tamd64\n', stderr: '' };
        if (command.executable === 'test') return { code: 0, stdout: '', stderr: '' };
        if (command.executable === '/usr/bin/dpkg') return { code: 1, stdout: '', stderr: '' };
        throw new Error(`Unexpected native read: ${command.executable}`);
      } });
    const before = fixture.machine.metadata?.setup;
    const input = MachineSetupPlanInputV1Schema.parse({ homeId: 'srv_home', machineId: fixture.machine.id,
      mode: 'check', updates: { scope: 'all' } });
    const rawResult = await planAction({ input, context: fixture.context('machines.setup.plan') });
    expect(rawResult).not.toHaveProperty('errorCode');
    const result = MachineSetupPlanResultV1Schema.parse(rawResult);
    expect(result).toMatchObject({ updates: { observation: {
      status: 'drifted', backend: 'apt', pendingAll: 1, pendingSecurity: 1, rebootNeeded: true,
    } } });
    expect(fixture.machine.daemonState?.setup?.updates).toEqual(result.updates?.observation);
    expect(fixture.machine.metadata?.setup).toEqual(before);
    expect(fixture.metadataWrites).toHaveLength(0);
    expect(commands).toEqual(['apt-get', 'apt-get', 'dpkg', 'apt-cache', 'dpkg-query', 'test', '/usr/bin/dpkg']);
  });
  it('observes pending updates once after native Software settlement and publishes the reboot fact', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    onTestFinished(() => { Object.defineProperty(process, 'platform', platform); });
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources: fixture.sources, mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ operationId: expect.any(String) });
    expect(fixture.machine.daemonState?.setup?.updates).toEqual({ status: 'satisfied', backend: 'apt',
      pendingAll: 0, pendingSecurity: 0, rebootNeeded: false, heldPackages: [], checkedAt: expect.any(Number) });
    expect(JSON.parse(await readFile(fixture.statePath, 'utf8'))).toMatchObject({ installed: true, updatesChecks: 1 });
  });
  it.each([1, 3])('consumes one admitted snapshot without desired/currentness rereads across %i script steps', async steps => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const { client, machine } = fixture;
    const sources = [{ kind: 'direct' as const, setup: { scripts: Array.from({ length: steps }, (_, index) => ({
      body: `echo step-${index}`, affects: 'none' as const,
    })) } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: machine.id, sources, mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    let desiredReads = 0;
    let runtimeChecks = 0;
    // Observe the real captured content/runtime ports without replacing their
    // decisions. The fixture substitutes only Home IO, filesystem and PTY IO.
    const capture = client.captureMachineSetupDesired.bind(client);
    const desiredObservation = vi.spyOn(client, 'captureMachineSetupDesired').mockImplementation(() => {
      const captured = capture();
      return { ...captured, read: async () => { desiredReads++; return captured.read(); } };
    });
    const resolveRuntime = client.resolveMachineSetupRuntime.bind(client);
    const runtimeObservation = vi.spyOn(client, 'resolveMachineSetupRuntime').mockImplementation(async ingress => {
      const runtime = await resolveRuntime(ingress);
      return runtime && { ...runtime, isCurrent: async () => {
        runtimeChecks++;
        return runtime.isCurrent ? runtime.isCurrent() : false;
      } };
    });
    const stepReads: Array<{ desired: number; currentness: number }> = [];
    nativeTerminal.onLaunch = () => { stepReads.push({ desired: desiredReads, currentness: runtimeChecks }); };
    nativeTerminal.autoExit = true;
    onTestFinished(() => {
      nativeTerminal.onLaunch = undefined;
      nativeTerminal.autoExit = false;
      desiredObservation.mockRestore(); runtimeObservation.mockRestore();
    });
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ operationId: expect.any(String) });
    expect(stepReads).toEqual(Array.from({ length: steps }, () => ({ desired: 1, currentness: 1 })));
    expect({ desired: desiredReads, currentness: runtimeChecks }).toEqual({ desired: 1, currentness: 1 });
    expect(machine.metadata?.setup?.sources).toEqual(plan.sources);
    expect(fixture.metadataWrites).toHaveLength(1);
  });

  it('applies a secret-backed script despite an unrelated ambient Account publication', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const resourceId = 'setup-script-secret';
    const ref = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: resourceId });
    const secretValue = 'fixture-script-material';
    const materials = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
      resourceId, encryptionMode: 'plain',
      entry: { ref, source: 'shared_resource', relationship: 'recipient', name: 'Setup token', kind: 'token',
        ownerAccountId: 'alice', revision: 3, materialStatus: 'ready',
        capabilities: { use: true, rename: false, rotate: false, manageAccess: false, delete: false } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Setup token', kind: 'token', value: secretValue } }),
      recipientEnvelope: null,
    }] });
    let publications = 0;
    fixture.setHomeRead(url => {
      if (new URL(url).pathname !== '/v1/account/saved-secrets/resources/materials') return undefined;
      const current = getActiveAccountSettingsSnapshot()!;
      commitActiveAccountSettingsSnapshot({ ...current, settingsVersion: current.settingsVersion + 1,
        settings: accountSettingsParse({ ...current.settings, preferredLanguage: 'fr' }) });
      publications++;
      return { status: 200, data: materials };
    });
    const sources = [{ kind: 'direct' as const, setup: {
      scripts: [{ body: 'test -n "$SETUP_SECRET"', affects: 'none' as const }],
      secretRefs: { v: 1 as const, bindings: { SETUP_SECRET: { ref, revision: 3 } } },
    } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources, mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    nativeTerminal.autoExit = true;
    onTestFinished(() => { nativeTerminal.autoExit = false; });
    setActiveAccountSettingsSnapshot({ source: 'network', scopeKey: resolveAccountSettingsScopeKey(fixture.credentials),
      settings: accountSettingsParse({}), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [] });
    onTestFinished(resetActiveAccountSettingsSnapshotForTests);
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ operationId: expect.any(String) });
    expect(nativeTerminal.launches).toHaveLength(1);
    expect(nativeTerminal.launches[0]?.options.env?.SETUP_SECRET).toBe(secretValue);
    expect(nativeTerminal.launches[0]?.args.join(' ')).not.toContain(secretValue);
    expect(fixture.machine.metadata?.setup?.sources).toEqual(plan.sources);
    expect(publications).toBeGreaterThan(0);
    const context = fixture.context('machines.setup.apply');
    const operations = await fixture.operations.handlers.listV2({
      requestIdentity: { actionId: 'machines.setup.apply', requestId: context.actionRequestId! },
    }, context);
    expect(operations.items).toContainEqual(expect.objectContaining({
      state: 'succeeded', domainRef: expect.objectContaining({ kind: 'machineSetup' }),
    }));
    // The applied Setup above is the one copy of the script once the run succeeded.
    expect(JSON.stringify(operations)).not.toContain('SETUP_SECRET');
    expect(JSON.stringify(operations)).not.toContain(secretValue);
  });

  it('retains the exact authored source of a failed one-off Setup on the typed operation read', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const target = { homeId: 'srv_home', machineId: fixture.machine.id };
    const sources = [{ kind: 'direct' as const, setup: {
      items: fixture.directSource.setup.items,
      scripts: [{ body: 'exit 23', affects: 'none' as const }],
    } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { ...target, sources, mode: 'effects' }, context: fixture.context('machines.setup.plan'),
    }));
    const context = fixture.context('machines.setup.apply');
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(23));
    expect(await fixture.apply({ input: { ...target, desiredRevision: plan.desiredRevision, sources: plan.sources,
      exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] }, context })).toMatchObject({
      ok: false, errorCode: 'machine_setup_setup_failed',
    });
    const operations = await fixture.operations.handlers.listV2({ states: ['failed'],
      requestIdentity: { actionId: 'machines.setup.apply', requestId: context.actionRequestId! } }, context);
    expect(operations.items).toContainEqual(expect.objectContaining({ actionId: 'machines.setup.apply',
      domainRef: expect.objectContaining({ kind: 'machineSetup', source: { sources: plan.sources, exclusions: plan.exclusions } }),
    }));
  });

  // C65 (servers-deploy #200, reproduced 2026-11-22 07:12–07:16Z with a 60 s Home-address block):
  // a daemon reconnect during the Apply replaces the socket, transport generation and codec identity.
  // O-MACH 07:39Z: admitted work finishes on the current port while the content key is unchanged.
  const reconnectDuringScript = (fixture: Awaited<ReturnType<typeof createNativeSoftwareInstallFixture>>,
    keyChange?: Readonly<{ dataEncryptionKey: string }>) => {
    nativeTerminal.autoExit = true;
    nativeTerminal.onLaunch = () => {
      const client = fixture.client as unknown as Record<string, unknown>;
      Reflect.set(client, 'socket', Object.create(Reflect.get(client, 'socket') as object));
      Reflect.set(client, 'activeTransportGeneration', (Reflect.get(client, 'activeTransportGeneration') as number) + 1);
      const context = Reflect.get(client, 'machineContentContext') as { codec: object; ready: boolean };
      Reflect.set(client, 'machineContentContext', { codec: Object.create(context.codec), ready: true });
      if (keyChange) Reflect.set(client, 'machine', { ...(Reflect.get(client, 'machine') as object), ...keyChange });
    };
    onTestFinished(() => { nativeTerminal.autoExit = false; nativeTerminal.onLaunch = undefined; });
  };
  const planOneScript = async (fixture: Awaited<ReturnType<typeof createNativeSoftwareInstallFixture>>) => MachineSetupPlanResultV1Schema.parse(
    await fixture.machineSetupPlan({ input: { homeId: 'srv_home', machineId: fixture.machine.id, mode: 'effects',
      sources: [{ kind: 'direct' as const, setup: { scripts: [{ body: 'echo bl2-c65', affects: 'none' as const }] } }] },
    context: fixture.context('machines.setup.plan') }));

  it('records the confirmed Apply through the current port after a same-key reconnect', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const plan = await planOneScript(fixture);
    reconnectDuringScript(fixture);
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ operationId: expect.any(String) });
    expect(fixture.metadataWrites.at(-1)).toMatchObject({ setup: { sources: plan.sources } });
  });

  it('settles applied-but-unrecorded when the content key changed during the Apply', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const plan = await planOneScript(fixture);
    reconnectDuringScript(fixture, { dataEncryptionKey: 'rotated-during-apply' });
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: fixture.context('machines.setup.apply') }))
      .toMatchObject({ ok: false, errorCode: 'machine_setup_record_not_saved' });
    expect(fixture.metadataWrites).toHaveLength(0);
  });

  it('stops the admitted Apply on local cancellation before another step or desired publication', async () => {
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt' });
    const sources = [{ kind: 'direct' as const, setup: { scripts: [
      { body: 'echo first', affects: 'none' as const }, { body: 'echo must-not-run', affects: 'none' as const },
    ] } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({
      input: { homeId: 'srv_home', machineId: fixture.machine.id, sources, mode: 'effects' },
      context: fixture.context('machines.setup.plan'),
    }));
    const controller = new AbortController();
    nativeTerminal.autoExit = true;
    nativeTerminal.onLaunch = () => { queueMicrotask(() => controller.abort()); };
    onTestFinished(() => { nativeTerminal.autoExit = false; nativeTerminal.onLaunch = undefined; });
    expect(await fixture.apply({ input: { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions,
      recipePlans: plan.recipePlans ?? [] }, context: { ...fixture.context('machines.setup.apply'), signal: controller.signal } }))
      .toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(nativeTerminal.launches).toHaveLength(1);
    expect(fixture.metadataWrites).toHaveLength(0);
  });
});
