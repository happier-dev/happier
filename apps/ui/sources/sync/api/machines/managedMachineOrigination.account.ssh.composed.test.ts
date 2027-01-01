import { installationRecipientAnswerFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ManagedAcquireInputV1Schema, ManagedControllerReportV1Schema, ManagedMachineReadV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { applyMachineSetupEffectPlans, checkMachineSetupEffectPlan, type MachineSetupBackend } from '@happier-dev/cli-common/machineSetup';
import { MachineEffectInternalRequestSchema } from '@happier-dev/cli-common/machineSetup/effectInternalProtocol';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { createManagedMachinePresetAcquireOverrideV1, projectManagedMachinePresetForRecipientV1,
    sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import signedRelease from './managedMachineOrigination.signedRelease.fixture.json';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createManagedPresetRecipientCensusFixture, sealManagedPresetForFixtureAccount, withManagedPresetFixtureDataKey } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import nacl from 'tweetnacl';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SharedSavedSecretCreateInputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import type { NativeSshModule, NativeSshHostKeyVerification } from '@happier-dev/ssh-native';

const packaged = vi.hoisted(() => ({ artifacts: [] as unknown[], declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(), reads: 0 }));
const native = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>(), exec: vi.fn(), platform: 'ios', trustPrompts: 0,
    hostKeyListeners: new Set<Parameters<NonNullable<NativeSshModule['addListener']>>[1]>(),
    stdoutListeners: new Set<Parameters<NonNullable<NativeSshModule['addListener']>>[1]>(),
    hostKeyResponses: new Map<string, (response: NativeSshHostKeyVerification) => void>(),
}));
// The release key is a boundary: the fixture is a published 0.2.17 list, signed again with a test key.
vi.mock('@happier-dev/release-runtime/minisign', async original => ({
    ...await original<typeof import('@happier-dev/release-runtime/minisign')>(),
    DEFAULT_MINISIGN_PUBLIC_KEY: (await import('./managedMachineOrigination.signedRelease.fixture.json')).default.publicKeyFile,
}));
vi.mock('@happier-dev/ssh-native', async original => ({ ...await original<typeof import('@happier-dev/ssh-native')>(),
    getNativeSshAvailability: () => ({ available: true, platform: 'ios', engine: 'russh', moduleVersion: 'test',
        supportsLoopbackTunnel: false, supportsPersistentHostKeyStorage: false }),
    getOptionalHappierSshNativeModule: () => ({ exec: native.exec, cancelRequest: async () => {},
        addListener: (eventName: string, listener: Parameters<NonNullable<NativeSshModule['addListener']>>[1]) => {
            if (eventName === 'hostKeyPrompt') native.hostKeyListeners.add(listener);
            if (eventName === 'stdout') native.stdoutListeners.add(listener);
            return { remove: () => { native.hostKeyListeners.delete(listener); native.stdoutListeners.delete(listener); } };
        },
        respondToHostKeyPrompt: async (promptId: string, response: NativeSshHostKeyVerification) => {
            native.hostKeyResponses.get(promptId)?.(response);
        },
        getAvailability: () => ({ available: true, platform: 'ios', engine: 'russh', moduleVersion: 'test',
            supportsLoopbackTunnel: false, supportsPersistentHostKeyStorage: false }) }),
}));
vi.mock('expo/fetch', () => ({ fetch: native.fetch }));
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
// Packaged assets and the native HTTP SDK are platform boundaries. The public
// compiler, Account activation, credential materializer and native roles stay real.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_ARTIFACTS() { return packaged.artifacts; },
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packaged.declarations; },
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///managed-account-fixture/${asset}`, downloadAsync: async () => {},
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    async bytes() {
        packaged.reads++;
        const bytes = packaged.files.get(Number(this.uri.split('/').at(-1)));
        if (!bytes) throw new Error('Missing packaged managed fixture');
        return bytes;
    }
} }));
vi.mock('expo-crypto', async original => ({ ...await original<typeof import('expo-crypto')>(),
    randomUUID: (await import('node:crypto')).randomUUID }));
installApprovalCommonModuleMocks();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { PLUGIN_MANIFEST } = await import('@/dev/testkit/fixtures/managedAccountSsh');
const { prepareAuthenticationInventory } = await import('@/dev/testkit/fixtures/connectedAccountAuthentication');
const { reconcileProjectedPluginUiClientExecutables } = await import('@/components/plugins/reactNative/clientExecutableActivation');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST,
    target: { artifactId: 'account-runtime', exportName: 'activateAccount' },
    projectPath: 'apps/ui', entryPath: 'apps/ui/sources/dev/testkit/fixtures/managedAccountSsh.ts',
    packageName: '@acme/cloud-ssh' });
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
afterEach(async () => {
    const { getInstalledPluginUiClientExecutableComposition } = await import('@/components/plugins/reactNative/clientExecutableContributions');
    await getInstalledPluginUiClientExecutableComposition().unload();
    await connection?.dispose();
    connection = undefined;
    await homes.reset();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it.each(['pinned', 'dedicated-server', 'dedicated-preset', 'dedicated-encrypted-preset', 'dedicated-preset-home-unavailable', 'dedicated-finished-policy-changed', 'substituted', 'browser', 'retained', 'registered', 'stable-to-alpha', 'alpha-to-stable'] as const)('Account SSH %s preserves credential custody through shared enrollment', async scenario => {
    const crossFolderUpdate = scenario === 'stable-to-alpha' ? { installed: 'stable', home: 'alpha' } as const
        : scenario === 'alpha-to-stable' ? { installed: 'alpha', home: 'stable' } as const : undefined;
    const retainedGuest = scenario === 'retained' || scenario === 'registered' || crossFolderUpdate !== undefined;
    const encryptedPreset = scenario === 'dedicated-encrypted-preset';
    const preset = scenario === 'dedicated-preset' || scenario === 'dedicated-preset-home-unavailable' || encryptedPreset;
    const presetMode = encryptedPreset ? 'e2ee' : 'plain';
    const finishedCreation = scenario === 'dedicated-finished-policy-changed';
    const dedicated = scenario === 'dedicated-server' || preset || finishedCreation;
    native.trustPrompts = 0;
    native.hostKeyListeners.clear();
    native.stdoutListeners.clear();
    native.hostKeyResponses.clear();
    native.platform = scenario === 'browser' ? 'web' : 'ios';
    // Static harness imports may acquire the shared native module before the
    // approval options are installed; change the OS boundary they all observe.
    const nativeModules = await Promise.all([
        import('react-native'),
        vi.importActual<typeof import('@/dev/reactNativeStub')>('@/dev/reactNativeStub'),
    ]);
    for (const { Platform } of nativeModules) {
        Object.defineProperty(Platform, 'OS', { configurable: true, get: () => native.platform });
    }
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const modalBoundary = createModalModuleMock({ spies: { show(config) {
        const sheet = config as Readonly<{ chrome?: Readonly<{ testID?: string }>; props?: Readonly<{ onResolve?(trusted: boolean): void }> }>;
        expect(sheet.chrome?.testID).toBe('ssh-host-key-modal');
        native.trustPrompts++;
        queueMicrotask(() => sheet.props?.onResolve?.(true));
        return 'managed-ssh-trust';
    } } });
    const modalModules = await Promise.all([import('@/modal'), vi.importActual<typeof import('@/modal')>('@/modal')]);
    for (const { Modal } of modalModules) vi.spyOn(Modal, 'show').mockImplementation(modalBoundary.spies.show);
    if (scenario === 'browser') {
        const browser = await (await import('@/dev/testkit/harness/browserRuntimeHarness')).installBrowserRuntimeForTests({ url: 'https://native-managed-account.test' });
        onTestFinished(() => browser.restore());
    }
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { bindPresentUserActionConfirmation } = await import('@/sync/ops/actions/presentUserConfirmation');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { replacePluginAccountAvailabilityProjection, readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const accountId = 'native-managed-creator';
    const token = createAccountTokenForTests(accountId, { currentAccount: true });
    const e2eeCredentials = { token, secret: encodeBase64(new Uint8Array(32).fill(41), 'base64url') };
    const credentials = encryptedPreset ? e2eeCredentials : { token };
    const encryption = encryptedPreset ? await createEncryptionFromAuthCredentials(e2eeCredentials) : null;
    const serverUrl = 'https://native-managed-account.test';
    const homeId = 'srv_native_managed_account';
    const serverId = await homes.addHome({ name: 'Native managed', serverUrl, accountId, credentials, serverIdentityId: homeId,
        accountEncryptionMode: presetMode, credentialResourcesEnabled: true });
    // Model the current Home connection's observed descriptor, rather than the
    // harness's legacy URL-only profile. Enrollment transfers this same Home.
    const { reconcileServerProfileHomeConnectionDescriptor } = await import('@/sync/domains/server/serverProfiles');
    expect(await reconcileServerProfileHomeConnectionDescriptor({ serverUrl, observedServerIdentityId: homeId,
        descriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
            endpoints: [{ kind: 'https', url: serverUrl }] },
    })).toMatchObject({ kind: 'applied' });
    // The plain Account's Home admits ordinary token-only terminal pairing.
    const homeFeatures = FeaturesResponseSchema.parse(await (await homes.request(`${serverUrl}/v1/features`)).json());
    homeFeatures.features.encryption.plaintextStorage.enabled = true;
    homeFeatures.features.e2ee.keylessAccounts.enabled = true;
    homeFeatures.capabilities.guestCli = { source: 'public-release', line: '0.2', channel: 'stable' };
    homes.answer(serverId, '/v1/features', { body: homeFeatures });
    homes.answer(serverId, '/v1/features/authenticated', { body: homeFeatures });
    const sealingCurrentness = encryption ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId,
        secret: decodeBase64(e2eeCredentials.secret, 'base64url') }) : null;
    const recipient = encryption && sealingCurrentness && createManagedPresetRecipientCensusFixture({
        accountId, contentPublicKey: encryption.contentDataKey, currentness: sealingCurrentness,
    });
    homes.answer(serverId, '/v1/account/encryption/currentness', {
        body: sealingCurrentness ?? createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    const provisioner = PLUGIN_MANIFEST.contributes.machineProvisioners?.[0];
    if (!provisioner) throw new Error('Missing SSH provisioner declaration');
    const secretMaterials = new Map<string, ReturnType<typeof SavedSecretResourceMaterialsResponseV1Schema.parse>['resources'][number]>();
    const retainCredential = (input: unknown) => {
        const created = SharedSavedSecretCreateInputV1Schema.parse(input);
        const envelope = created.keyEnvelopes?.find(envelope => envelope.recipientAccountId === accountId);
        const material = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{
            resourceId: created.resourceId, encryptionMode: created.encryptionMode, storedContent: created.storedContent,
            recipientEnvelope: envelope ? { encryptedDataKey: envelope.encryptedDataKey,
                recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } : null,
            entry: { ref: `happier:shared-secret:v1:${created.resourceId}`, source: 'shared_resource',
                relationship: 'owner', ownerAccountId: accountId, name: created.displayName ?? null, kind: created.kind, revision: 1,
                materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
        }] }).resources[0]!;
        secretMaterials.set(created.resourceId, material);
        return created.resourceId;
    };
    let managed: ReturnType<typeof ManagedMachineV1Schema.parse> | undefined;
    let admissions = 0;
    let allocations = 0;
    let machineRpcs = 0;
    let approvals = 0;
    let credentialCreations = 0;
    let hostPublicKey = '';
    let bootstrapKey = '';
    let retainedLoginKey = '';
    const presetId = 'linux-server-preset';
    let sourcePreset: ReturnType<typeof sealManagedMachinePresetContentV1> | undefined;
    let presetContent: typeof sourcePreset;
    const verifications: unknown[] = [];
    const guestPolicies: string[] = [];
    let adminPolicy: unknown;
    let isolationEnabled = false;
    let interruptPolicy = dedicated && !finishedCreation;
    const refusal = scenario === 'dedicated-preset-home-unavailable' ? 'project_requester_home_unavailable' : 'target_unavailable';
    const bootstrapEffects: string[] = [];
    const guestSetup: MachineSetupBackend = {
        observe: async step => ({ stepId: step.id, status: 'satisfied', facts: {} }),
        apply: async () => { throw new Error('Already provisioned fixture should only verify bootstrap effects'); },
    };
    const policies = ['machines.setup.adminAccess.set', 'machines.agentIsolation.preview', 'machines.agentIsolation.set'] as const;
    const guestActions = new Map(await Promise.all(policies.map(async actionId => [actionId,
        await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: homeId, accountId,
            machineId: 'joined', actionId, tokenEpoch: 0, ...(encryption ? { encryption } : {}), requesterInvocation: 'optional',
            failure: result => result === null
                ? { errorCode: refusal, error: refusal } : null,
            execute: (policy, context) => {
                expect(context.requestId).toBe('native-managed-create');
                expect(policy).toMatchObject({ serverId: homeId, machineId: 'joined' });
                guestPolicies.push(actionId);
                if (actionId === 'machines.setup.adminAccess.set') {
                    expect(policy).toMatchObject({ expectedAdminAccess: { version: 1, mode: 'none' },
                        adminAccess: { version: 1, mode: 'preauthorized' } });
                    adminPolicy = { version: 1, mode: 'preauthorized' };
                    return { status: 'applied', policy: adminPolicy, metadataVersion: 1 };
                }
                if (actionId === 'machines.agentIsolation.preview') {
                    return { kind: 'ready', metadataVersion: 1, policy: { enabled: false }, status: { kind: 'disabled' },
                        plan: { roots: [], ancestorAcls: [], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'creation-setup' } };
                }
                expect(policy).toMatchObject({ expectedPlanDigest: 'creation-setup', enabled: true, memberProvisioning: 'linuxUsersV1' });
                if (interruptPolicy) {
                    interruptPolicy = false;
                    return null;
                }
                isolationEnabled = true;
                return { kind: 'accepted', operationId: 'agent-isolation', metadataVersion: 2, status: { kind: 'disabled' } };
            } }),
    ] as const)));
    const adminBoundary = guestActions.get('machines.setup.adminAccess.set')!;
    const installationMlDsa65PublicKey = adminBoundary.machine.installationMlDsa65PublicKey!;
    const guest = adminBoundary.machine;
    const guestAccess = MachineAccessGrantsListResponseV1Schema.parse({ machineId: guest.id,
        custodian: { accountId, displayName: 'Test Account' }, access: guest.access,
        canManage: true, grants: [], ownDirectGrant: true, ownAccessSources: [],
    });
    const requestRelease = ({ pathname }: URL) => {
        const tag_name = `cli-v${signedRelease.version}`;
        if (pathname.endsWith(`/releases/tags/${tag_name}`)) return Response.json({ tag_name, assets: [
            `checksums-happier-v${signedRelease.version}.txt`,
            `checksums-happier-v${signedRelease.version}.txt.minisig2`,
            `happier-v${signedRelease.version}-linux-x64.tar.gz`,
        ].map(name => ({ name, browser_download_url: `${signedRelease.source}${name}` })) });
        expect(pathname).toMatch(/\/releases$/u);
        return Response.json([{ tag_name }]);
    };
    connection = await restoreServerAccountForTest({ serverUrl, accountId, credentials,
        additionalRequestOrigins: ['https://cloud-ssh.test', 'https://api.github.com'],
        configureSocket: socket => {
            configureConnectedServerSocketBoundary(socket);
            vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string) => {
                if (event.includes('rpc')) { machineRpcs++; throw new Error('Zero-Machine Account work cannot use Machine RPC'); }
                return { ok: true };
            });
        },
        request: async (url, init) => {
            const address = new URL(String(url));
            if (address.origin === 'https://cloud-ssh.test') return native.fetch(url, init);
            if (address.origin === 'https://api.github.com') return requestRelease(address);
            const path = address.pathname;
            if (path + address.search === PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH && recipient) {
                return Response.json(PrivateLabelRecipientCensusResponseV1Schema.parse({
                    contentEncryptionMode: 'e2ee', recipients: [recipient],
                }));
            }
            if (path === '/v1/machines/presets/get' && sourcePreset) {
                return Response.json({ kind: 'found', preset: { id: presetId, homeId, revision: 1,
                    owner: { kind: 'account', accountId }, contentEncryptionMode: presetMode, ...sourcePreset,
                    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
            }
            if (path === '/v1/machines/managed/actions/get') return Response.json(presetContent
                ? { machine: managed, presetContent: projectManagedMachinePresetForRecipientV1({ ...presetContent, recipientAccountId: accountId }) }
                : managed);
            if (path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(init?.body, id => id === 'joined' ? guest : null);
            if (path === '/v1/machines/joined') return Response.json({ machine: guest });
            if (path === '/v1/machines/joined/access') return Response.json(guestAccess);
            const actionId = /^\/v1\/actions\/([^/]+)(?:\/execution-authorization)?$/u.exec(path)?.[1];
            const policyAction = policies.find(action => action === actionId);
            if (policyAction) {
                expect(dedicated).toBe(true);
                if (path.endsWith('/execution-authorization')) {
                    const body = await new Response(init?.body).json();
                    expect(body.managedContinuation).toEqual({ managedId: 'managed-1',
                        creationRequestId: 'native-managed-create', expectedIntentRevision: 0 });
                }
                const response = await guestActions.get(policyAction)?.handle(address, init);
                if (!response) throw new Error('Missing guest enrollment policy Action');
                return response;
            }
            if (path === '/v1/account/saved-secrets/resources/materials') {
                return Response.json(SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [...secretMaterials.values()] }));
            }
            if (path.endsWith('/controller/admit')) {
                admissions++;
                const body = await new Response(init?.body).json();
                if (preset && presetContent) {
                    if (managed) return Response.json({ machine: managed, presetContent, replayed: true });
                    managed = ManagedMachineV1Schema.parse({ id: 'managed-1', homeId, custodianAccountId: accountId,
                        enrollmentAccountId: accountId, preset: { id: presetId, revision: 1, contentEncryptionMode: presetMode },
                        allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
                        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
                    return Response.json({ machine: managed, presetContent, presetContentOverride: body.input.presetContentOverride, replayed: false });
                }
                managed = ManagedMachineV1Schema.parse({ id: 'managed-1', homeId, custodianAccountId: accountId,
                    enrollmentAccountId: accountId, enrollmentIdentity: body.input.enrollmentIdentity,
                    launch: body.input.selection.launch, retention: body.input.selection.retention,
                    reviewedFacts: body.input.reviewedFacts,
                    allocation: 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
                    wakeOnAcceptedMessage: false });
                return Response.json({ machine: managed, replayed: false });
            }
            if (path.endsWith('/controller/create-bootstrap-credential')) {
                const body = await new Response(init?.body).json();
                credentialCreations++;
                const resourceId = retainCredential(body.credential);
                managed = ManagedMachineV1Schema.parse({ ...managed,
                    bootstrapCredentialRef: { kind: 'shared_resource', resourceId } });
                return Response.json({ machine: managed });
            }
            if (path.endsWith('/controller/submit')) {
                managed = ManagedMachineV1Schema.parse({ ...managed, allocation: 'may-exist' });
                return Response.json({ submitted: true, machine: managed });
            }
            if (path.endsWith('/controller/report')) {
                const body = await new Response(init?.body).json();
                if (preset && presetContent) {
                    const report = ManagedControllerReportV1Schema.parse(body);
                    if (!('presetContent' in report)) throw new Error('Expected retained preset content');
                    presetContent = { ...presetContent, content: report.presetContent };
                    managed = ManagedMachineV1Schema.parse({ ...managed,
                        ...(report.result.kind === 'bound' ? { allocation: 'bound' } : {}),
                        ...(report.bootstrapInstalled ? { bootstrapInstalled: true } : {}),
                        ...(report.observation ? { observation: report.observation } : {}) });
                    return Response.json({ machine: managed });
                }
                if (body.result.kind === 'bound') managed = ManagedMachineV1Schema.parse({ ...managed, allocation: 'bound', resource: body.result.resource,
                    ...(body.bootstrapInstalled ? { bootstrapInstalled: true } : {}) });
                if (body.observation) managed = ManagedMachineV1Schema.parse({ ...managed, observation: body.observation });
                return Response.json({ machine: managed });
            }
            if (path.endsWith('/controller/current') || path.endsWith('/controller/enrollment-context')) return Response.json({ machine: managed });
            if (path.endsWith('/controller/context')) return Response.json({ machine: managed, requestId: 'native-managed-create',
                ...(presetContent ? { presetContent } : {}),
                ...(crossFolderUpdate ? { guestCli: { source: 'public-release', line: '0.3', channel: crossFolderUpdate.home } }
                    : { enrollmentInstallation: { machineId: 'joined', ...installationRecipientAnswerFixture({ secretKey: adminBoundary.installationPrivateKey }, guest.installationId!) } }) });
            if (path === '/v1/auth/response') {
                approvals++;
                managed = ManagedMachineV1Schema.parse({ ...managed, enrolledMachineId: 'joined' });
                return Response.json({ success: true });
            }
            if (path === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
            return homes.request(url, init);
        } });
    const account = await captureLazyActionAccountContext(serverId);
    try {
        expect(account.serverIdentityId).toBe(homeId);
        expect(await (await import('@/utils/system/runtimeFetch')).readRuntimeFetchHost(account.endpointUrl)).toBe(scenario === 'browser' ? 'browser' : 'native');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Missing Account lifetime');
        replacePluginAccountAvailabilityProjection({ scope: lifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const reader = readPluginAccountAvailability(lifetime.scope);
        expect((await reader.ensureCurrentAccountExecution(PLUGIN_MANIFEST.id)).kind).toBe('available');
        const projection = reader.readAccountUiProjection();
        if (!projection) throw new Error('Missing Account projection');
        const { resolvePluginUiClientExecutablePlatform } = await import('@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness');
        await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: resolvePluginUiClientExecutablePlatform(), reader,
            accountLifetime: lifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
        const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
        onTestFinished(publishCommittedAppShellPluginUiProjection(() => reader.readAccountUiProjection()));
        onTestFinished(registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
            invocationSurface, hostAction, readProjection: () => reader.readAccountUiProjection(),
            // No route commands are mounted in this foreground Account journey.
            reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
            readNavigationBinding: () => null,
        })));
        let running = false;
        let serviceInstalled = scenario === 'registered';
        native.fetch.mockImplementation(async (url, init) => {
            expect(new URL(String(url)).pathname).toBe('/create');
            allocations++;
            const body = await new Response(init?.body).json();
            const cloud = JSON.parse(body.userData.slice('#cloud-config\n'.length));
            hostPublicKey = cloud.ssh_keys.ed25519_public;
            bootstrapKey = cloud.users[0].ssh_authorized_keys[0];
            const { readManagedBootstrapCredential } = await import('@happier-dev/cli-common/machines/managed');
            const retained = readManagedBootstrapCredential(JSON.stringify({ v: 1, bootstrapPrivateKey: 'fixture-login', guestHostPrivateKey: cloud.ssh_keys.ed25519_private }));
            expect(retained.guestHostPublicKey).toBe(hostPublicKey);
            expect(bootstrapKey).toMatch(/^ssh-ed25519 /);
            expect(bootstrapKey).not.toBe(hostPublicKey);
            return Response.json({ id: 'guest-1' });
        });
        native.exec.mockImplementation(async (request: import('@happier-dev/ssh-native').NativeSshExecRequest) => {
            const { computeSshHostKeyFingerprint } = await import('@happier-dev/protocol/ssh/hostTrust');
            verifications.push(request.hostKeyVerification);
            if (retainedGuest) {
                expect(request.hostKeyVerification).toEqual({ decision: 'prompt' });
                expect(request.auth.privateKeyPem === retainedLoginKey).toBe(true);
                expect(native.hostKeyListeners.size).toBeGreaterThan(0);
                await new Promise<void>((resolve, reject) => {
                    const promptId = `${request.requestId}:unknown-host`;
                    native.hostKeyResponses.set(promptId, response => {
                        native.hostKeyResponses.delete(promptId);
                        if (response.decision === 'accept-once') resolve();
                        else reject(new Error('Retained host trust was refused'));
                    });
                    for (const listener of native.hostKeyListeners) listener({ requestId: request.requestId, promptId,
                        host: request.host, port: request.port, algorithm: 'ssh-ed25519',
                        fingerprintSha256: computeSshHostKeyFingerprint('AQIDBA=='), status: 'unknown' });
                });
            } else {
                const fingerprint = computeSshHostKeyFingerprint(hostPublicKey.split(' ')[1]!);
                // This models the native SSH engine's authenticated server-key boundary.
                if (request.hostKeyVerification.decision !== 'accept-once'
                    || request.hostKeyVerification.fingerprintSha256 !== fingerprint || scenario === 'substituted') {
                    throw Object.assign(new Error('host key mismatch'), { code: 'native_ssh_host_key_mismatch' });
                }
                expect(request.auth.privateKeyPem).toContain('PRIVATE KEY');
            }
            const command = request.command;
            const cliCommand = command.replace(/['"]/gu, '');
            let stdout = '';
            // Integrity assets arrive through guest SSH downloads; preserve the
            // captured signed bytes at that native-process boundary.
            if (command.includes(`${signedRelease.source}checksums-happier-v${signedRelease.version}.txt.minisig2`)) stdout = signedRelease.signatureText;
            else if (command.includes(`${signedRelease.source}checksums-happier-v${signedRelease.version}.txt`)) stdout = signedRelease.checksumsText;
            else if (command.includes('managed_guest_cli_absent')) stdout = 'managed_guest_cli_absent\n';
            else if (command.includes('echo linger_not_applicable')) stdout = 'linger_enabled\n';
            else if (command.includes('uname -s') && command.includes('uname -m') && !command.includes('platform')) stdout = 'Linux\nx86_64\n/home/guest\n';
            else if (dedicated && cliCommand === 'uname -s') stdout = 'Linux\n';
            else if (dedicated && command.includes('/etc/os-release')) stdout = 'ubuntu\n';
            else if (dedicated && cliCommand === 'id -u happier') stdout = '1001\n';
            else if (dedicated && command.includes('effect-internal') && request.input) {
                const frame = MachineEffectInternalRequestSchema.parse(JSON.parse(request.input!));
                bootstrapEffects.push(frame.mode);
                if (frame.mode === 'check' && 'steps' in frame) {
                    const plan = await checkMachineSetupEffectPlan({ basis: frame.basis, steps: frame.steps, backend: guestSetup });
                    stdout = JSON.stringify({ type: 'result', result: { status: 'checked', plan } });
                } else if (frame.mode === 'apply' && 'plans' in frame) {
                    const result = await applyMachineSetupEffectPlans({ plans: frame.plans, backend: guestSetup });
                    stdout = JSON.stringify({ type: 'result', result });
                } else throw new Error('Unexpected guest Machine Setup frame');
            }
            else if (command.includes('uname -s')) stdout = JSON.stringify({ platform: 'linux', arch: 'x86_64' });
            else if (command.includes('current_target=') && command.includes('version_path')) stdout = 'current=\nprevious=\n';
            else if (cliCommand.includes('server list --json')) {
                stdout = JSON.stringify({ ok: true, data: { activeServerId: 'guest-home',
                    profiles: [{ id: 'guest-home', serverUrl, homeServerIdentityId: homeId }] } });
            }
            else if (command.includes('enroll-remote')) {
                expect(scenario).not.toBe('registered');
                stdout = `${JSON.stringify({ kind: 'remote_home_enrollment_pairing_request',
                    protocolVersion: 1, publicKey: encodeBase64(new Uint8Array(32).fill(1)), homeServerIdentityId: homeId,
                    pairing: { secretB64Url: encodeBase64(new Uint8Array(32).fill(23), 'base64url'), createdAtMs: Date.now(), expiresAtMs: Date.now() + 60000 },
                    supportsTokenOnly: true, pairingRequirement: 'v3', remoteProfileId: 'guest-home' })}\n${JSON.stringify({
                    kind: 'remote_home_enrollment_result', protocolVersion: 1, success: true, homeServerIdentityId: homeId,
                    machineId: 'joined', encryptionType: 'tokenOnly', pairingAuthentication: 'v3', remoteProfileId: 'guest-home' })}\n`;
                for (const listener of native.stdoutListeners) listener({ requestId: request.requestId, chunk: stdout });
            }
            else {
                // Native recipe labels use ordinary shell argv; the shared CLI
                // executor quotes each literal argument of the same OS command.
                if (cliCommand.includes('service install')) {
                    serviceInstalled = true;
                    if (dedicated) running = true;
                }
                if (cliCommand.includes('service start') || cliCommand.includes('daemon start')) running = true;
                const authenticated = approvals > 0 || scenario === 'registered';
                const credentialState = authenticated ? 'valid' : 'missing';
                const machineRegistrationState = authenticated ? 'server-confirmed' : 'no-local-id';
                const machineId = authenticated ? 'joined' : undefined;
                const status = { authenticated, credentialState, machineRegistrationState, machineId,
                    services: [], service: { installed: serviceInstalled }, daemon: { running, healthy: running },
                    auth: { needsAuth: !authenticated, credentialState, machineRegistrationState, machineId },
                    server: { activeServerId: 'guest-home' } };
                stdout = JSON.stringify({ ...status, v: 1, ok: true, kind: 'auth_status', data: status });
            }
            return { exitCode: 0, stdout, stderr: '' };
        });
        const launch = { provider: { pluginId: PLUGIN_MANIFEST.id, localId: provisioner.id }, schemaVersion: 1, name: 'Guest',
            choices: { region: 'ams' },
            credentials: [] };
        const retention = { kind: 'until-delete' as const };
        let presetContentOverride;
        if (preset) {
            const seal = { presetId, content: { v: 1 as const, name: launch.name, launch }, randomBytes: nacl.randomBytes };
            sourcePreset = encryption && recipient ? await sealManagedPresetForFixtureAccount({ homeId, accountId, encryption,
                preset: { ...seal, recipientCensus: [recipient] } })
                : sealManagedMachinePresetContentV1({ ...seal, mode: 'plain' });
            presetContent = sourcePreset;
            const override = { presetId, enrollmentIdentity: MANAGED_SERVER_ENROLLMENT_IDENTITY_V1,
                projection: projectManagedMachinePresetForRecipientV1({ ...sourcePreset, recipientAccountId: accountId }) };
            presetContentOverride = encryption ? await withManagedPresetFixtureDataKey({ serverId: homeId, accountId, encryption,
                projection: override.projection }, dataKey => createManagedMachinePresetAcquireOverrideV1({
                ...override, mode: 'e2ee', dataKey, randomBytes: nacl.randomBytes }))
                : createManagedMachinePresetAcquireOverrideV1({ ...override, mode: 'plain' });
        }
        const input = ManagedAcquireInputV1Schema.parse(preset ? {
            selection: { kind: 'preset', homeId, id: presetId, revision: 1 }, retention, wakeOnAcceptedMessage: false, presetContentOverride,
        } : { selection: { kind: 'one-off', homeId, launch, retention, wakeOnAcceptedMessage: false },
            enrollmentIdentity: dedicated
                ? { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user', role: 'server', adminAccessAtCreation: 'preauthorized' }
                : { kind: 'existingUser', role: 'personal' }, reviewedFacts: { launch, provisioner, retention,
                retentionCapabilities: provisioner.retention, billing: provisioner.billing, optionStatus: 'current', prerequisites: [], wakeOnAcceptedMessage: false } });
        // Captured public release metadata and native-process bytes keep signature verification and
        // guest installation real; no internal recipe or Action port is replaced.
        vi.stubGlobal('fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
            const address = new URL(String(url));
            if (address.origin === 'https://api.github.com') return requestRelease(address);
            return homes.request(url, init);
        });
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui' as const, authority: 'present_user' as const,
            serverId, serverIdentityId: homeId, runtimeAccountId: accountId, actionRequestId: 'native-managed-create',
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }) };
        let result;
        const fetchCount = native.fetch.mock.calls.length;
        const execCount = native.exec.mock.calls.length;
        if (retainedGuest) {
            const { generateKeyPairSync } = await import('node:crypto');
            retainedLoginKey = generateKeyPairSync('rsa', { modulusLength: 2048,
                publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs1', format: 'pem' } }).privateKey;
            const { admitProfileAccount } = await import('@/sync/api/account/apiProfileCatalog');
            const { prepareSavedSecretResourceCreateInContext } = await import('@/sync/ops/settings/savedSecretResourceOperations');
            const resourceId = await admitProfileAccount(account, async (captured, mode) => {
                const prepared = await prepareSavedSecretResourceCreateInContext(captured, mode, {
                    resourceId: 'retained-bootstrap-credential', displayName: 'Retained SSH login', kind: 'other', value: retainedLoginKey,
                    accountGrants: [], teamGrants: [], groupGrants: [],
                });
                try { return retainCredential(prepared.input); } finally { prepared.dispose(); }
            });
            managed = ManagedMachineV1Schema.parse({ id: 'managed-1', homeId, custodianAccountId: accountId,
                enrollmentAccountId: accountId, enrollmentIdentity: input.enrollmentIdentity,
                launch, retention, reviewedFacts: input.reviewedFacts, allocation: 'bound', creationState: 'active',
                desired: 'start', desiredWhen: 'now', intentRevision: 0, wakeOnAcceptedMessage: false,
                resource: { contributionRef: { pluginId: PLUGIN_MANIFEST.id, localId: provisioner.id }, schemaVersion: 1, value: { id: 'guest-1' } },
                bootstrapCredentialRef: { kind: 'shared_resource', resourceId },
                ...(crossFolderUpdate ? { enrolledMachineId: 'joined',
                    guestCli: { source: 'public-release', line: '0.3', channel: crossFolderUpdate.installed } } : {}),
                ...(scenario === 'registered' ? { enrolledMachineId: 'joined', observation: { observedAt: 1,
                    availability: 'unavailable', reason: 'bootstrap.ssh_command_failed' } } : {}),
            });
            const retry = { homeId, managedId: managed.id, expectedIntentRevision: 0 };
            result = await executor.execute('machines.managed.bootstrap.retry', retry,
                bindPresentUserActionConfirmation('machines.managed.bootstrap.retry', retry, context));
        } else {
            result = await executor.execute('machines.managed.acquire', input,
                bindPresentUserActionConfirmation('machines.managed.acquire', input, context));
        }
        if (crossFolderUpdate) {
            expect(result).toMatchObject({ ok: false, errorCode: 'guest_update_not_supported', error: expect.stringMatching(/Rebuild/) });
            expect(native.fetch.mock.calls.slice(fetchCount).filter(([url]) => new URL(String(url)).origin === 'https://cloud-ssh.test')).toEqual([]);
            expect(native.exec.mock.calls.slice(execCount)).toEqual([]);
            expect({ admissions, allocations, approvals, machineRpcs }).toEqual({ admissions: 0, allocations: 0, approvals: 0, machineRpcs: 0 });
        } else if (scenario === 'browser') {
            expect(result).toMatchObject({ ok: false, errorCode: 'provider_unavailable' });
            expect({ admissions, allocations, approvals, machineRpcs }).toEqual({ admissions: 0, allocations: 0, approvals: 0, machineRpcs: 0 });
            expect(verifications).toEqual([]);
        } else if (scenario === 'substituted') {
            expect(allocations).toBe(1);
            expect(verifications.length).toBeGreaterThan(0);
            expect(result).toMatchObject({ ok: true, result: { managedId: 'managed-1' } });
            expect(managed?.observation).toMatchObject({ availability: 'unavailable', reason: 'bootstrap.native_ssh_host_key_mismatch' });
            expect({ approvals, running, machineRpcs }).toEqual({ approvals: 0, running: false, machineRpcs: 0 });
            expect(managed?.enrolledMachineId).toBeUndefined();
        } else {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { managedId: 'managed-1' } });
            const fresh = retainedGuest ? 0 : 1;
            expect({ admissions, allocations, credentialCreations, approvals, machineRpcs, running }, JSON.stringify({
                observation: managed?.observation, bootstrapEffects, guestPolicies,
            })).toEqual({
                admissions: fresh, allocations: fresh, credentialCreations: fresh, approvals: scenario === 'registered' ? 0 : 1,
                machineRpcs: 0, running: true });
            expect(managed?.enrolledMachineId).toBe('joined');
            if (dedicated) {
                expect(managed?.controller).toBeUndefined();
                expect(bootstrapEffects).toEqual(['check', 'apply']);
                expect(adminPolicy).toEqual({ version: 1, mode: 'preauthorized' });
                expect(managed?.observation).toMatchObject({ availability: finishedCreation ? 'present' : 'unavailable' });
                expect(isolationEnabled).toBe(finishedCreation);
            } else {
                expect(guestPolicies).toEqual([]);
            }
            if (dedicated) {
                const { openManagedMachineReadSnapshots } = await import('@/sync/ops/machines/machinePresetCollectionClientImpl');
                const readObservation = async () => {
                    const read = ManagedMachineReadV1Schema.parse(presetContent ? { machine: managed,
                        presetContent: projectManagedMachinePresetForRecipientV1({ ...presetContent, recipientAccountId: accountId }) } : managed);
                    const [snapshot] = await openManagedMachineReadSnapshots({ serverId, accountId }, [read]);
                    return snapshot?.observation;
                };
                const warning = finishedCreation ? undefined : `bootstrap.policy.${refusal}`;
                if (finishedCreation) {
                    adminPolicy = { version: 1, mode: 'none' };
                    isolationEnabled = false;
                }
                expect((await readObservation())?.reason).toBe(warning);
                const inspected = await executor.execute('machines.managed.inspect', { homeId, managedId: 'managed-1' },
                    { ...context, actionRequestId: 'native-managed-inspect' });
                expect(inspected).toMatchObject({ ok: true });
                expect.soft((await readObservation())?.reason).toBe(warning);
                expect(isolationEnabled).toBe(false);
                const retry = { homeId, managedId: 'managed-1', expectedIntentRevision: 0 };
                const retried = await executor.execute('machines.managed.bootstrap.retry', retry,
                    bindPresentUserActionConfirmation('machines.managed.bootstrap.retry', retry, {
                        ...context, actionRequestId: 'native-managed-retry',
                    }));
                if (finishedCreation) {
                    expect(retried).toMatchObject({ ok: false });
                } else {
                    expect(retried, JSON.stringify(retried)).toMatchObject({ ok: true, result: { managedId: 'managed-1' } });
                }
                expect({ allocations, approvals }).toEqual({ allocations: 1, approvals: 1 });
                expect(managed?.observation).toMatchObject({ availability: 'present' });
                expect((await readObservation())?.reason).toBeUndefined();
                expect(isolationEnabled).toBe(!finishedCreation);
                expect(adminPolicy).toEqual({ version: 1, mode: finishedCreation ? 'none' : 'preauthorized' });
                expect(guestPolicies).toEqual(finishedCreation ? policies : [...policies, ...policies]);
            }
            expect(verifications.length).toBeGreaterThan(0);
            if (retainedGuest) expect(native.trustPrompts).toBeGreaterThan(0);
            else expect(native.trustPrompts).toBe(0);
            if (retainedGuest) {
                expect(hostPublicKey).toBe('');
                expect(bootstrapKey).toBe('');
                const retained = [...secretMaterials.values()];
                expect(retained).toHaveLength(1);
                expect(retained[0]?.storedContent.t === 'plain'
                    && retained[0].storedContent.v.value === retainedLoginKey).toBe(true);
            }
        }
        expect(JSON.stringify(result)).not.toContain('PRIVATE KEY');
    } finally { account.dispose(); }
});
