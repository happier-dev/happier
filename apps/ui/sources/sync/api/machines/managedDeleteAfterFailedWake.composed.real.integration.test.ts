import { randomUUID } from 'node:crypto';
import { expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { bindPresentUserActionConfirmation } from '@/sync/ops/actions/presentUserConfirmation';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/machine-e2b/src/manifest';
import { ACCOUNT_ID, ACCOUNT_PURPOSE } from '../../../../../../packages/plugins/machine-e2b/src/account';
import { E2B_API_ORIGIN } from '../../../../../../packages/plugins/machine-e2b/src/api';
import { createAccountTokenForTests, createLightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerManagedMachineRoutes } from '../../../../../server/sources/app/machines/managed/managedRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { projectManagedMachine } from '../../../../../server/sources/app/machines/managed/managedMachineProjection';
import { db, shutdownDbClient } from '../../../../../server/sources/storage/db';

const packaged = vi.hoisted(() => ({ artifacts: [] as unknown[], declarations: [] as unknown[],
    files: new Map<number, Uint8Array>(), reads: 0 }));
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
// Use the real E2B artifacts, replacing the native packaged-file and socket adapters.
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_ARTIFACTS() { return packaged.artifacts; },
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packaged.declarations; },
    BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));
vi.mock('expo-asset', () => ({ Asset: { fromModule: (asset: number) => ({
    localUri: `file:///managed-e2b-fixture/${asset}`, downloadAsync: async () => {},
}) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    constructor(private readonly uri: string) {}
    async bytes() {
        const bytes = packaged.files.get(Number(this.uri.split('/').at(-1)));
        if (!bytes) throw new Error('Missing packaged E2B artifact');
        return bytes;
    }
} }));
installApprovalCommonModuleMocks();
const { prepareAuthenticationInventory } = await import('@/dev/testkit/fixtures/connectedAccountAuthentication');
await prepareAuthenticationInventory(packaged, { manifest: PLUGIN_MANIFEST,
    target: { artifactId: 'account-runtime', exportName: 'activateAccount' },
    projectPath: 'packages/plugins/machine-e2b', entryPath: 'packages/plugins/machine-e2b/src/manifest.ts',
    additionalArtifacts: [{ target: { artifactId: 'connected-account-authentication', exportName: 'activate' },
        entryPath: 'packages/plugins/machine-e2b/src/account.ts' }],
    packageName: '@happier-dev/plugins-machine-e2b' });

it('deletes a paused E2B computer through the replacement connection after Start was refused before dispatch', async () => {
    const homeId = `srv_${'e'.repeat(32)}`;
    const database = await createLightSqliteHarness({ tempDirPrefix: 'happier-e2b-delete-after-start-', initAuth: true, initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    // Preserve the stopped test Home, including the row and its sign-in, for diagnosis.
    onTestFinished(async () => { await shutdownDbClient(); database.restoreEnv(); });
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const credentials = { token: await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' }) };
    const provisioner = PLUGIN_MANIFEST.contributes.machineProvisioners![0]!;
    const provider = { pluginId: PLUGIN_MANIFEST.id, localId: provisioner.id };
    const recorded = { service: { pluginId: provider.pluginId, localId: ACCOUNT_ID }, accountId: 'recorded-key' };
    const replacement = { ...recorded, accountId: 'replacement-key' };
    const launch = { provider, schemaVersion: 1, name: 'Retained E2B', choices: {}, credentials: [{
        purpose: { consumer: provider, purpose: ACCOUNT_PURPOSE }, account: recorded,
    }] };
    const retention = { kind: 'until-delete' };
    const managedId = randomUUID();
    const sandboxId = 'retained-sandbox';
    const resource = { contributionRef: provider, schemaVersion: 1, value: { sandboxId, managedId } };
    const originalObservation = { observedAt: 1, availability: 'present', power: 'suspended', storage: 'retained' };
    await db.managedMachine.create({ data: { id: managedId, homeId, custodianAccountId: owner.id,
        admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: owner.id }, launch, retention,
        reviewedFacts: { launch, provisioner, optionStatus: 'current', prerequisites: [], billing: provisioner.billing,
            retentionCapabilities: provisioner.retention, retention, wakeOnAcceptedMessage: false },
        allocation: 'bound', creationState: 'active', desired: 'suspend', desiredWhen: 'now', wakeOnAcceptedMessage: false,
        resource, observation: originalObservation,
    } });
    const readRow = async () => projectManagedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: managedId } }));
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(() => app.close());
    registerManagedMachineRoutes(app);
    registerQualifiedConnectedAccountCredentialRoutesV4(app);
    await app.ready();

    vi.stubGlobal('__TAURI_INTERNALS__', { ...createDesktopSecureStorageBoundary(), metadata: { currentWindow: { label: 'main' } } });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const homes = (await import('@/dev/testkit/harness/homeGovernanceHarness')).createHomeGovernanceHarness();
    (await import('@/dev/testkit/harness/homeGovernanceHarness')).installHomeGovernanceBoundaries(homes);
    onTestFinished(() => homes.reset());
    const serverUrl = 'https://delete-after-start-e2b.test';
    const serverId = await homes.addHome({ name: 'E2B Home', serverUrl, accountId: owner.id, credentials, serverIdentityId: homeId,
        accountEncryptionMode: 'plain', credentialResourcesEnabled: true });
    const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
    let exists = true;
    // Keep Start a read-only refusal even when it can try the replacement connection.
    let providerAvailable = false;
    const vendorEffects: string[] = [];
    const submitResponses: unknown[] = [];
    const homeCalls: Array<{ path: string; status: number; provisioner?: string; result?: string }> = [];
    onTestFailed(() => { console.info('Managed E2B Home requests', JSON.stringify(homeCalls)); });
    const connection = await restoreServerAccountForTest({ serverUrl, accountId: owner.id, credentials,
        additionalRequestOrigins: [E2B_API_ORIGIN], configureSocket: configureConnectedServerSocketBoundary,
        request: async (url, init) => {
            const address = new URL(String(url));
            const method = init?.method ?? 'GET';
            if (address.origin === E2B_API_ORIGIN) {
                expect(new Headers(init?.headers).get('x-api-key')).toBe('e2b_fixture_key');
                if (!providerAvailable && method === 'GET') return new Response(null, { status: 503 });
                if (method === 'GET' && address.pathname === '/v2/sandboxes' && !exists) return Response.json([]);
                if (address.pathname !== `/sandboxes/${sandboxId}`) throw new Error(`Unexpected E2B request ${method} ${address.pathname}`);
                if (method === 'DELETE') {
                    vendorEffects.push(method);
                    exists = false;
                    return new Response(null, { status: 204 });
                }
                if (method !== 'GET') throw new Error(`Unexpected E2B effect ${method}`);
                return exists ? Response.json({ sandboxID: sandboxId, state: 'paused', endAt: '2027-01-01T00:00:00Z',
                    metadata: { 'happier-managed-id': managedId } }) : new Response(null, { status: 404 });
            }
            if (address.pathname.startsWith('/v1/machines/managed/') || address.pathname.startsWith('/v4/connect/qualified/')) {
                const response = await app.inject({ method: method as 'GET', url: address.pathname + address.search,
                    headers: Object.fromEntries(new Headers(init?.headers)),
                    ...(init?.body === undefined || init.body === null ? {} : { payload: String(init.body) }) });
                if (address.pathname.startsWith('/v1/machines/managed/')) {
                    const body = response.json();
                    homeCalls.push({ path: address.pathname, status: response.statusCode,
                        provisioner: (body.machine ?? body).reviewedFacts?.provisioner?.id, result: body.code });
                    if (address.pathname.endsWith('/submit-intent')) submitResponses.push(body);
                }
                return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            }
            return homes.request(url, init);
        } });
    onTestFinished(() => connection.dispose());
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
    const content = createUiConnectedAccountContent(account);
    const sealed = await content.seal('credential', 'plain', { v: 1, values: { token: 'e2b_fixture_key' } });
    const headers = { authorization: `Bearer ${credentials.token}` };
    const path = '/v4/connect/qualified/credential';
    const save = async (ref: typeof recorded) => {
        const response = await app.inject({ method: 'POST', url: path, headers, payload: { ref, authenticationModeId: 'token',
            expectedCredentialRevision: null, content: sealed, metadata: { scopes: [] } } });
        expect(response.statusCode, response.body).toBe(200);
        return response.json().credentialRevision as string;
    };
    const revision = await save(recorded);
    const removed = await app.inject({ method: 'DELETE', url: path + '?' + new URLSearchParams({
        ref: JSON.stringify(recorded), expectedCredentialRevision: revision, cleanupGroupReferences: 'true',
        managedResourceDispositions: JSON.stringify([{ managedId, expectedIntentRevision: 0, responsibility: 'manual',
            expectedAllocation: 'bound', expectedResource: resource }]),
    }), headers });
    expect(removed.statusCode, removed.body).toBe(200);
    await save(replacement);

    const { readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } = await import('@/sync/domains/plugins/availability/projection');
    replacePluginAccountAvailabilityProjection({ scope: account.accountLifetime.scope,
        snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
    const reader = readPluginAccountAvailability(account.accountLifetime.scope);
    await reader.ensureCurrentAccountExecution(PLUGIN_MANIFEST.id);
    expect(reader.readCurrentAccountExecution(PLUGIN_MANIFEST.id)).toMatchObject({ kind: 'available',
        manifest: { contributes: { actions: expect.arrayContaining([expect.objectContaining({ id: provisioner.actions.inspect })]) } } });
    const projection = reader.readAccountUiProjection();
    if (!projection) throw new Error('Missing E2B Account projection');
    const { createPluginUiCommonJsLoaderBackend } = await import('@/components/plugins/reactNative/commonJsLoaderBackend');
    const { reconcileProjectedPluginUiClientExecutables } = await import('@/components/plugins/reactNative/clientExecutableActivation');
    await reconcileProjectedPluginUiClientExecutables({ actionProjection: { projection }, platform: 'web', reader,
        accountLifetime: account.accountLifetime, loaderBackend: createPluginUiCommonJsLoaderBackend() });
    onTestFinished(async () => (await import('@/components/plugins/reactNative/clientExecutableContributions'))
        .getInstalledPluginUiClientExecutableComposition().unload());
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    onTestFinished(publishCommittedAppShellPluginUiProjection(() => reader.readAccountUiProjection()));
    const { registerCurrentUiContextActionPort } = await import('@/components/appShell/currentUiContext/currentUiContextActionRuntime');
    const { createCurrentUiContextVoiceToolPort } = await import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort');
    onTestFinished(registerCurrentUiContextActionPort((invocationSurface, hostAction) => createCurrentUiContextVoiceToolPort({
        invocationSurface, hostAction, readProjection: () => reader.readAccountUiProjection(), readNavigationBinding: () => null,
        reader: { readCurrentUiContext: () => null, resolveCurrentUiCommand: () => null, subscribe: () => () => {} },
    })));

    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const execute = createDefaultActionExecutor();
    const press = async (actionId: typeof MANAGED_POWER_SET_ACTION_ID_V1 | typeof MANAGED_DELETE_ACTION_ID_V1,
        input: { homeId: string; managedId: string; expectedRevision: number; when: 'now'; intent: 'resume' | 'delete'; reviewedDependencies?: true }) =>
        execute.execute(actionId, input, bindPresentUserActionConfirmation(actionId, input, { surface: 'ui', authority: 'present_user',
            actionCaller: { kind: 'host' }, serverId, serverIdentityId: homeId, runtimeAccountId: owner.id, actionRequestId: randomUUID() }));

    const started = await press(MANAGED_POWER_SET_ACTION_ID_V1, { homeId, managedId, expectedRevision: 0, when: 'now', intent: 'resume' });
    expect(started, JSON.stringify(started)).toMatchObject({ ok: false });
    if (started.ok) throw new Error('Expected the read to refuse Start');
    expect(['plugin_connected_account_binding_unavailable', 'provider_unavailable']).toContain(started.errorCode);
    const afterStart = await readRow();
    expect(afterStart).toMatchObject({ intentRevision: 1, observation: originalObservation });
    expect(vendorEffects).toEqual([]);

    providerAvailable = true;
    const deleted = await press(MANAGED_DELETE_ACTION_ID_V1, { homeId, managedId, expectedRevision: 1, when: 'now', intent: 'delete',
        reviewedDependencies: true });
    const afterDelete = await readRow();
    expect(afterDelete.intentRevision).toBe(2);
    const summary = submitResponses.map(value => {
        const submission = value as { submitted?: boolean; machine?: { submittedNativeEffect?: { intent: string } } };
        return { submitted: submission.submitted, intent: submission.machine?.submittedNativeEffect?.intent };
    });
    expect(deleted, JSON.stringify({ deleted, afterStart: afterStart.submittedNativeEffect, afterDelete: afterDelete.submittedNativeEffect, summary }))
        .toMatchObject({ ok: true, result: { kind: 'accepted', managedId, intentRevision: 2 } });
    expect(afterStart.submittedNativeEffect).toBeUndefined();
    expect(afterDelete).toMatchObject({ intentRevision: 2, allocation: 'confirmed-absent' });
    expect(afterDelete.submittedNativeEffect).toBeUndefined();
    expect(summary).toEqual([{ submitted: true, intent: 'resume' }, { submitted: true, intent: 'delete' }]);
    expect(vendorEffects).toEqual(['DELETE']);
    expect(exists).toBe(false);
}, 180_000);
