import { afterAll, describe, expect, it, onTestFinished } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { recordPresentUserApprovalV1 } from '@happier-dev/protocol/actions/executor/approvalReview';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { MANAGED_CANCEL_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedAcquireInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBundledPluginUiDeclarationsForTests } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { replacePluginAccountAvailabilityProjection } from '@/sync/domains/plugins/availability/projection';
import { prepareUiManagedProvisionerAdmission } from '@/sync/ops/actions/managedProvisionerAction';
import { bindPresentUserActionConfirmation } from '@/sync/ops/actions/presentUserConfirmation';
import { readRuntimeFetchHost, resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { PLUGIN_MANIFEST as RAILWAY_MANIFEST } from '../../../../../../packages/plugins/machine-railway/src/manifest';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/machine-vercel/src/manifest';

installApprovalCommonModuleMocks();
const { executeManagedMachineNativeAction } = await import('./managedMachineOrigination');
const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
// Vercel itself supports browsers; the refusal case needs an explicitly ineligible declaration.
const browserIneligibleManifest = PluginPortableReleaseManifestV1Schema.parse({ ...manifest,
    contributes: { ...manifest.contributes, machineProvisioners: manifest.contributes.machineProvisioners.map(
        provisioner => ({ ...provisioner, browserReachable: false })) } });
const railwayManifest = PluginPortableReleaseManifestV1Schema.parse(RAILWAY_MANIFEST);
// The real reader acquires the App package's immutable inventory once.
afterAll(installBundledPluginUiDeclarationsForTests([
    { packageName: '@happier-dev/plugins-machine-vercel', displayName: 'Vercel', declaration: browserIneligibleManifest },
    { packageName: '@happier-dev/plugins-machine-railway', displayName: 'Railway', declaration: railwayManifest },
].map(({ packageName, displayName, declaration }) => ({
    pluginId: declaration.id, pluginVersion: declaration.version, packageName,
    displayName, normalizedManifest: declaration, hasMachineProvisioners: true,
    entriesById: projectPluginPortableUiDeclarationsV1(declaration, []),
}))));

describe('Account managed creation through the app Action executor', () => {
    it.each(['ordinary', 'reviewed', 'reviewed-e2ee', 'unwitnessed', 'reviewed-retention'] as const)('updates a controllerless resource through Account control admission (%s)', async mode => {
        const serverUrl = 'https://account-managed-retire.test';
        const homeId = 'srv_account_managed_retire';
        const profile = await upsertAndActivateServer({ serverUrl });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, {
            token: createAccountTokenForTests('creator', { currentAccount: true }),
        });
        const provider = { pluginId: manifest.id, localId: manifest.contributes.machineProvisioners[0]!.id };
        const retained = { id: 'retained', homeId, custodianAccountId: 'creator', allocation: 'bound', creationState: 'active',
            desired: 'start', desiredWhen: 'now', intentRevision: 2, archivedAt: 1,
            cleanup: { disposition: 'unavailable', reason: 'manual_responsibility' },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
        const machine = ManagedMachineV1Schema.parse(mode === 'reviewed-e2ee'
            ? { ...retained, preset: { id: 'preset', revision: 3, contentEncryptionMode: 'e2ee' } }
            : { ...retained, launch: { provider, schemaVersion: 1, name: 'Retained', choices: {} },
                resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'same-native' } } });
        const presetContent = { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64)) }, recipientEnvelope: null };
        const carriesPreset = mode === 'reviewed-e2ee';
        const read = carriesPreset ? { machine, presetContent } : machine;
        const requests: unknown[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/actions/get')) return Response.json(read);
            if (path.endsWith('/admit-control')) {
                requests.push(JSON.parse(String(init?.body)));
                return Response.json(carriesPreset ? { machine, presetContent, replayed: false } : { machine, replayed: false });
            }
            throw new Error(`Unexpected HTTP effect: ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profile.id);
        onTestFinished(() => account.dispose());
        const input = mode === 'reviewed-retention'
            ? { homeId, managedId: machine.id, expectedIntentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }
            : { homeId, managedId: machine.id, expectedIntentRevision: 1, manualResponsibility: true };
        const actionId = mode === 'reviewed-retention' ? 'machines.managed.retention.update' : 'machines.managed.retire';
        const requestId = 'retire-reviewed';
        const artifactId = 'retire-approval';
        const result = await executeManagedMachineNativeAction({ account, actionId, input,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: requestId,
                ...(mode === 'ordinary' ? {} : { bypassApprovals: true }),
                ...(mode === 'reviewed' || mode === 'reviewed-e2ee' || mode === 'reviewed-retention' ? {
                    approvedActionReplay: { artifactId, origin: { authority: 'present_user', surface: 'ui', caller: { kind: 'host' }, accountId: account.accountId } },
                    presentUserApproval: recordPresentUserApprovalV1({ actionId, input, requestId, artifactId,
                        requestSurface: 'ui', decidingAccountId: account.accountId }),
                } : {}) },
        });
        if (mode === 'unwitnessed') {
            expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
            expect(requests).toEqual([]);
        } else {
            expect(result).toEqual({ ok: true, result: read });
            expect(requests).toEqual([{ action: actionId, input, requestId }]);
        }
    });

    it('routes Stop for a Home-managed encrypted guest without foreground provider access', async () => {
        const serverUrl = 'https://account-managed-home-stop.test';
        const homeId = 'srv_account_managed_home_stop';
        const profile = await upsertAndActivateServer({ serverUrl });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
        });
        const machine = { id: 'guest', homeId, custodianAccountId: 'owner', allocation: 'bound', creationState: 'active',
            enrolledMachineId: 'installation-machine', homeStop: true, desired: 'start', desiredWhen: 'now', intentRevision: 4,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            preset: { id: 'private-preset', revision: 1, contentEncryptionMode: 'e2ee' } };
        const presetContent = { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64)) }, recipientEnvelope: null };
        const requests: unknown[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/actions/get')) return Response.json({ machine, presetContent });
            if (path.endsWith('/admit-control')) {
                requests.push(JSON.parse(String(init?.body)));
                return Response.json({ machine: { ...machine, desired: 'stop', intentRevision: 5 },
                    presetContent: { content: presetContent.content, recipients: [] }, replayed: false });
            }
            throw new Error(`Unexpected foreground request: ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profile.id);
        onTestFinished(() => account.dispose());
        const actionId = MANAGED_POWER_SET_ACTION_ID_V1;
        const input = { homeId, managedId: machine.id, expectedRevision: 4, intent: 'stop', when: 'now' } as const;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            prepareHostReviewedChildren: request => prepareUiManagedProvisionerAdmission(request, account),
            managedMachineAction: async request => {
                const result = await executeManagedMachineNativeAction({ account, ...request });
                return result.ok ? result.result : result;
            },
        }));
        const requestId = 'stop-private-guest';
        const context = bindPresentUserActionConfirmation(actionId, input, {
            surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner', serverId: profile.id, serverIdentityId: homeId,
            actionRequestId: requestId, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
        });
        const result = await executor.execute(actionId, input, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
            result: { kind: 'accepted', managedId: machine.id, intentRevision: 5 } });
        expect(requests).toEqual([{ action: actionId, input, requestId }]);
    });

    it('leaves Suspend of a computer the Home can only delete to the Home, and passes on its reason', async () => {
        const serverUrl = 'https://account-managed-delete-only.test';
        const homeId = 'srv_account_managed_delete_only';
        const profile = await upsertAndActivateServer({ serverUrl });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
        });
        const machine = { id: 'for-a-schedule', homeId, custodianAccountId: 'owner', allocation: 'bound', creationState: 'active',
            enrolledMachineId: 'installation-machine', homeCreation: {}, desired: 'start', desiredWhen: 'now', intentRevision: 4,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            preset: { id: 'private-preset', revision: 1, contentEncryptionMode: 'e2ee' } };
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/actions/get')) return Response.json({ machine,
                presetContent: { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64)) }, recipientEnvelope: null } });
            if (path.endsWith('/admit-control')) return Response.json({ code: 'native_intent_unsupported' }, { status: 409 });
            throw new Error(`Unexpected foreground request: ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profile.id);
        onTestFinished(() => account.dispose());
        const actionId = MANAGED_POWER_SET_ACTION_ID_V1;
        const input = { homeId, managedId: machine.id, expectedRevision: 4, intent: 'suspend', when: 'now' } as const;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            prepareHostReviewedChildren: request => prepareUiManagedProvisionerAdmission(request, account),
            managedMachineAction: async request => {
                const result = await executeManagedMachineNativeAction({ account, ...request });
                return result.ok ? result.result : result;
            },
        }));
        const context = bindPresentUserActionConfirmation(actionId, input, {
            surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner', serverId: profile.id, serverIdentityId: homeId,
            actionRequestId: 'suspend-delete-only', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
        });
        await expect(executor.execute(actionId, input, context)).resolves.toMatchObject({ ok: false, errorCode: 'native_intent_unsupported' });
    });

    // Funded (`homeStop`), made by the Home with the person's own provider key (`homePower`), or for a Run of an encrypted Account (`homeCreation`).
    // `neverMade`: nothing was made at the provider yet, so the Delete itself ends it, and its answer no longer calls it the Home's.
    it.each([['delete', 'homeStop'], ['cancel', 'homeStop'], ['delete', 'homePower'], ['cancel', 'homePower'], ['delete', 'homeCreation'], ['cancel', 'homeCreation'], ['delete', 'neverMade']] as const)('leaves %s of a computer the Home made (%s) to Home cleanup without provider access', async (control, homeFact) => {
        const serverUrl = `https://account-managed-${homeFact.toLowerCase()}-${control}.test`;
        const homeId = `srv_account_managed_${homeFact}_${control}`;
        const profile = await upsertAndActivateServer({ serverUrl });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, {
            token: createAccountTokenForTests('owner', { currentAccount: true }),
        });
        // A Broker-funded row whose bootstrap failed: no enrollment, possible allocation, no receipt.
        const machine = { id: 'funded', homeId, custodianAccountId: 'owner', allocation: homeFact === 'neverMade' ? 'unsubmitted' : 'may-exist', creationState: 'active',
            ...(homeFact === 'homeCreation' || homeFact === 'neverMade' ? { homeCreation: {} } : { [homeFact]: true }), desired: 'start', desiredWhen: 'now', intentRevision: 4,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            preset: { id: 'private-preset', revision: 1, contentEncryptionMode: 'e2ee' } };
        const presetContent = { content: { t: 'encrypted', c: encodeBase64(new Uint8Array(64)) }, recipientEnvelope: null };
        const effects: string[] = [];
        setRuntimeFetch(async url => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/actions/get')) return Response.json({ machine, presetContent });
            if (path.endsWith('/admit-control')) {
                effects.push('admit-control');
                return Response.json({ machine: { ...machine, desired: 'delete', intentRevision: 5, ...(homeFact === 'neverMade' ? { allocation: 'confirmed-absent', homeCreation: undefined } : {}) },
                    presetContent: { content: presetContent.content, recipients: [] }, replayed: false });
            }
            if (path.endsWith('/actions/cancel')) {
                effects.push('cancel');
                return Response.json({ machine: { ...machine, creationState: 'canceled', intentRevision: 5 } });
            }
            throw new Error(`Unexpected foreground request: ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profile.id);
        onTestFinished(() => account.dispose());
        const actionId = control === 'delete' ? MANAGED_DELETE_ACTION_ID_V1 : MANAGED_CANCEL_ACTION_ID_V1;
        const input = control === 'delete'
            ? { homeId, managedId: machine.id, expectedRevision: 4, intent: 'delete', when: 'now', reviewedDependencies: true } as const
            : { homeId, managedId: machine.id, expectedIntentRevision: 4 } as const;
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            prepareHostReviewedChildren: request => prepareUiManagedProvisionerAdmission(request, account),
            managedMachineAction: async request => {
                const result = await executeManagedMachineNativeAction({ account, ...request });
                return result.ok ? result.result : result;
            },
        }));
        const context = bindPresentUserActionConfirmation(actionId, input, {
            surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner', serverId: profile.id, serverIdentityId: homeId,
            actionRequestId: `funded-${control}`, actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
        });
        const result = await executor.execute(actionId, input, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        expect(effects).toEqual([control === 'delete' ? 'admit-control' : 'cancel']);
    });

    it('preserves the typed unsupported dimension from an admitted Account resize', async () => {
        const serverUrl = 'https://account-managed-resize.test';
        const homeId = 'srv_account_managed_resize';
        const profile = await upsertAndActivateServer({ serverUrl });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, {
            token: createAccountTokenForTests('creator', { currentAccount: true }),
        });
        const provisioner = manifest.contributes.machineProvisioners[0]!;
        const machine = ManagedMachineV1Schema.parse({ id: 'retained', homeId, custodianAccountId: 'creator',
            launch: { provider: { pluginId: manifest.id, localId: provisioner.id }, schemaVersion: 1, name: 'Retained', choices: {} },
            resource: { contributionRef: { pluginId: manifest.id, localId: provisioner.id }, schemaVersion: 1, value: { id: 'same-native' } },
            allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 3,
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const reports: unknown[] = [];
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/actions/get')) return Response.json(machine);
            if (path.endsWith('/admit-control')) return Response.json({ machine, replayed: false, resizeProvisioner: provisioner });
            if (path.endsWith('/report-resize')) {
                reports.push(JSON.parse(String(init?.body)));
                return Response.json({ machine });
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path.includes('/plugins/')) return Response.json({ intents: [], releases: [] });
            throw new Error(`Unexpected HTTP effect: ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profile.id);
        onTestFinished(() => account.dispose());
        const result = await executeManagedMachineNativeAction({ account, actionId: 'machines.managed.resize',
            input: { homeId, managedId: machine.id, size: { diskBytes: 21 * 1024 ** 3 } },
            context: { surface: 'ui', authority: 'present_user', actionRequestId: 'resize-reviewed' } });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
            result: { kind: 'unsupported', dimension: 'diskBytes', code: 'resize_unsupported' },
        } });
        expect(reports).toEqual([{ homeId, managedId: machine.id, requestId: 'resize-reviewed',
            result: { kind: 'unsupported', dimension: 'diskBytes', code: 'resize_unsupported' } }]);
    });
    it.each([
        ['ineligible', 'one-off'], ['ineligible', 'preset'], ['railway', 'one-off'], ['railway', 'setup'],
    ] as const)('uses browser reachability at foreground Home admission (%s, %s)', async (provider, creation) => {
        const serverUrl = `https://browser-managed-account-${provider}-${creation}.test`;
        const homeId = `srv_browser_managed_account_${provider}_${creation}`;
        const credentials = { token: createAccountTokenForTests('creator', { currentAccount: true }) };
        const browser = await installBrowserRuntimeForTests({ url: serverUrl });
        onTestFinished(() => browser.restore());
        const declaration = provider === 'railway' ? railwayManifest : browserIneligibleManifest;
        const profile = await upsertAndActivateServer({ serverUrl });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, credentials);
        const paths: string[] = [];
        const admissions: unknown[] = [];
        const provisioner = declaration.contributes.machineProvisioners?.[0];
        if (!provisioner) throw new Error('Expected the managed declaration');
        const launch = { provider: { pluginId: declaration.id, localId: provisioner.id }, schemaVersion: 1, name: 'Guest',
            choices: provider === 'railway' ? { environmentId: 'environment-one' }
                : { image: 'vercel/sandbox/universal:latest', region: 'iad1', vcpus: 2, timeoutMs: 300000, snapshotExpirationMs: 0 } };
        const retention = { kind: 'until-delete' as const };
        const enrollmentIdentity = { kind: 'guestProcess', role: 'sandbox' };
        const features = createRootLayoutFeaturesResponse({
            capabilities: { guestCli: { source: 'public-release', line: '0.2', channel: 'stable' } },
        });
        // Home and vendor HTTP are the only effect boundary. The real app
        // admission, reviewed-child issuer and shared acquire driver stay live.
        setRuntimeFetch(async (url, init) => {
            const path = new URL(String(url)).pathname;
            paths.push(path);
            if (path === '/v1/machines/managed/controller/admit') {
                admissions.push(JSON.parse(String(init?.body)));
                return Response.json({ code: 'request_conflict' }, { status: 409 });
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/machines/presets/get') return Response.json({ kind: 'found', preset: {
                id: 'guest-preset', revision: 1, homeId, owner: { kind: 'account', accountId: 'creator' },
                contentEncryptionMode: 'plain', content: { t: 'plain', v: { v: 1, name: 'Guest', launch, enrollmentIdentity } },
                recipients: [], retention, wakeOnAcceptedMessage: false,
            } });
            if (path.includes('/plugins/')) return Response.json({ intents: [], releases: [] });
            throw new Error(`Unexpected HTTP effect: ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profile.id);
        onTestFinished(() => account.dispose());
        expect(await readRuntimeFetchHost(account.endpointUrl)).toBe('browser');
        replacePluginAccountAvailabilityProjection({ scope: account.accountLifetime.scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const input = ManagedAcquireInputV1Schema.parse(creation === 'preset' ? {
            selection: { kind: 'preset', homeId, id: 'guest-preset', revision: 1 }, retention, wakeOnAcceptedMessage: false,
        } : {
            selection: { kind: 'one-off', homeId, launch, retention, wakeOnAcceptedMessage: false },
            enrollmentIdentity,
            reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
                retentionCapabilities: provisioner.retention, retention, wakeOnAcceptedMessage: false,
                ...(creation === 'setup' ? { setup: { scripts: [{ body: 'true' }] } } : {}) },
        });
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({
            prepareHostReviewedChildren: request => prepareUiManagedProvisionerAdmission(request, account),
            managedMachineAction: async request => {
                const result = await executeManagedMachineNativeAction({ account, ...request });
                return result.ok ? result.result : result;
            },
        }));
        const context = bindPresentUserActionConfirmation('machines.managed.acquire', input, {
            surface: 'ui', authority: 'present_user', runtimeAccountId: 'creator', serverId: profile.id, serverIdentityId: homeId,
            actionRequestId: 'browser-managed-create',
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1 }),
        });
        const result = await executor.execute('machines.managed.acquire', input, context);
        if (provider === 'railway') {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'request_conflict' });
            expect(admissions).toEqual([expect.objectContaining({ requestId: 'browser-managed-create',
                input: expect.objectContaining({ selection: input.selection, enrollmentIdentity,
                    ...(creation === 'setup' ? { reviewedFacts: expect.objectContaining({ setup: { scripts: [{ body: 'true' }] } }) } : {}),
                }) })]);
        } else {
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'provider_unavailable' });
            expect(admissions).toEqual([]);
        }
        expect(paths.filter(path => path.includes('/sandboxes'))).toEqual([]);
    });

    it.each(['ready', 'keyless', 'missing-pq', 'different-signer', 'app-setup', 'checked-script', 'stale-script-secret', 'deleted-script-secret', 'unproven-preset'] as const)('checks the approving device and selected setup before renting an encrypted Cloud Computer (%s)', async readiness => {
        const serverUrl = `https://encrypted-cloud-start-${readiness}.test`;
        const homeId = `srv_encrypted_cloud_start_${readiness}`;
        const accountId = 'owner';
        const profile = await upsertAndActivateServer({ serverUrl });
        await setServerProfileIdentityForUrl(serverUrl, homeId);
        const recoverySecret = new Uint8Array(32).fill(47);
        const token = createAccountTokenForTests(accountId, { currentAccount: true });
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: homeId }, readiness === 'keyless'
            ? { token } : { token, secret: encodeBase64(recoverySecret, 'base64url') });
        const { projection: recipient } = await makeSignedAccountResourceRecipient({
            homeId, accountId, recoverySecret, pqSigningSeed: deriveAccountSigningSeedV2(readiness === 'different-signer'
                ? new Uint8Array(32).fill(48) : recoverySecret),
        });
        const projection = readiness === 'missing-pq' ? undefined : recipient;
        const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret: recoverySecret });
        const selection = { kind: 'preset' as const, homeId, id: 'private-cloud-preset', revision: 1 };
        const classicalPublicKey = deriveBoxPublicKeyFromSeed(recoverySecret);
        const scriptSecret = { ref: 'happier:shared-secret:v1:setup-login', revision: 1 };
        const encryption = await createEncryptionFromAuthCredentials({ token, secret: encodeBase64(recoverySecret, 'base64url') });
        const presetContent = await sealManagedMachinePresetContentV1({
            mode: 'e2ee', presetId: selection.id, homeId,
            // Without the Account's own seal, whoever knows its public key could have made this content.
            actor: readiness === 'unproven-preset' || readiness === 'different-signer' ? null : { accountId,
                readXWingPublicKey: () => encryption.readOwnAccountXWingPublicKey(),
                sealOwnDataKey: async dataKey => encodeBase64(await encryption.sealOwnResourceDataKey(dataKey,
                    { custody: 'content-root', purpose: 'machine-preset' })) },
            randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
            content: { v: 1, name: 'Private cloud preset', funding: { kind: 'home', size: 'small' },
                setup: readiness === 'app-setup'
                    ? { items: [{ kind: 'app', definition: { name: 'Web app', project: { kind: 'create' },
                        definition: { from: 'compose', document: 'services: {}', profiles: [], services: [] }, bindings: [] } }] }
                    : readiness === 'checked-script' ? { scripts: [{ body: 'echo ready', affects: 'none',
                        check: { executable: 'test', args: ['-f', '/prepared'], unsatisfiedExitCodes: [1], requiredFacts: [{ kind: 'administrator' }] } }] }
                    : (readiness === 'stale-script-secret' || readiness === 'deleted-script-secret') ? { scripts: [{ body: 'test -n "$SETUP_LOGIN"' }],
                        secretRefs: { v: 1, bindings: { SETUP_LOGIN: scriptSecret } } }
                    : { scripts: [{ body: 'echo ready' }] } },
            recipientCensus: [{ account: { kind: 'account', accountId, name: 'Owner', firstName: 'Owner',
                lastName: null, username: null, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(classicalPublicKey),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(classicalPublicKey) }, envelopeStatus: 'missing',
            ...recipient }],
        });
        const preset = { id: selection.id, revision: selection.revision, homeId, owner: { kind: 'account', accountId },
            contentEncryptionMode: 'e2ee', ...presetContent };
        const machine = ManagedMachineV1Schema.parse({
            id: 'funded-private-cloud', homeId, custodianAccountId: accountId, allocation: 'unsubmitted', creationState: 'active',
            desired: 'start', desiredWhen: 'now', intentRevision: 1, homeCreation: {},
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            preset: { id: selection.id, revision: selection.revision, contentEncryptionMode: 'e2ee' },
        });
        const admissions: unknown[] = [];
        const requestedSecrets: URLSearchParams[] = [];
        setRuntimeFetch(async (url, init) => {
            const { pathname: path, search } = new URL(String(url));
            if (path + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json({ ...currentness, ...projection });
            if (path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) return Response.json(currentness);
            if (path === '/v1/machines/presets/get') return Response.json({ kind: 'found', preset });
            if (path === '/v1/account/saved-secrets/resources/materials') {
                requestedSecrets.push(new URLSearchParams(search));
                if (readiness === 'deleted-script-secret') return Response.json({ resources: [] });
                return Response.json({ resources: [{ resourceId: 'setup-login', encryptionMode: 'plain', recipientEnvelope: null,
                    storedContent: { t: 'plain', v: { v: 1, name: 'Setup login', kind: 'password', value: 'rotated' } },
                    entry: { ref: scriptSecret.ref, source: 'shared_resource', relationship: 'owner', name: 'Setup login', kind: 'password',
                        revision: 2, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] });
            }
            if (path === '/v1/machines/managed/controller/admit') {
                admissions.push(JSON.parse(String(init?.body)));
                return Response.json({ machine, presetContent, replayed: false });
            }
            throw new Error(`Unexpected HTTP effect: ${path}`);
        });
        onTestFinished(resetRuntimeFetch);
        const account = await captureLazyActionAccountContext(profile.id);
        onTestFinished(() => account.dispose());
        const input = ManagedAcquireInputV1Schema.parse({ selection, homeFunding: { kind: 'home', size: 'small' } });
        const result = await executeManagedMachineNativeAction({
            account, actionId: 'machines.managed.acquire', input,
            context: { surface: 'ui', authority: 'present_user', actionRequestId: 'cloud-start',
                managedPresetOrigin: { homeId, id: selection.id, revision: selection.revision, homeCreates: true } },
        });
        if (readiness === 'ready') {
            expect(result).toEqual({ ok: true, result: { managedId: machine.id } });
            expect(admissions).toEqual([expect.objectContaining({ input })]);
        } else {
            const setupFailure = { 'app-setup': 'machine_setup_app_preparation_unavailable',
                'checked-script': 'machine_setup_script_check_unsupported', 'stale-script-secret': 'saved_secret_unavailable',
                'deleted-script-secret': 'saved_secret_unavailable', 'unproven-preset': 'saved_content_authorship_required' } as const;
            const details = { 'stale-script-secret': { name: 'SETUP_LOGIN', reason: 'unavailable' },
                'deleted-script-secret': { name: 'SETUP_LOGIN', reason: 'unavailable' },
                'unproven-preset': { savedContentKind: 'preset' } } as const;
            expect(result).toMatchObject({ ok: false, errorCode: readiness in setupFailure
                ? setupFailure[readiness as keyof typeof setupFailure] : 'recipient_key_unavailable',
            ...(readiness in details ? { details: details[readiness as keyof typeof details] } : {}) });
            expect(admissions).toEqual([]);
        }
        expect(requestedSecrets.map(query => [query.get('resourceId'), query.get('expectedRevision')]))
            .toEqual(readiness === 'stale-script-secret' || readiness === 'deleted-script-secret' ? [['setup-login', '1']] : []);
    });

});
