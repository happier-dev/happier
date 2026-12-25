import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { DATABASE_TARGETS_CONNECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { it, expect, onTestFinished, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerSourceDeclaredAccountPluginForHome } from '@/dev/testkit/harness/portableAccountPlugin';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { executeOriginalAccountMachineAction } from './externalActionAccountTransport';

// The physical app package inventory is supplied below from the authored manifest.
const packagedPlugins = vi.hoisted(() => ({ cold: undefined as unknown }));
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    get BUNDLED_PLUGIN_UI_APP_DECLARATIONS() { return packagedPlugins.cold ? [packagedPlugins.cold] : []; },
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [], BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
}));

it('prepares the plaintext guest’s bundled collection before a shared Machine save and reuses the admitted writer', async () => {
    const { PLUGIN_MANIFEST: authoredManifest } = await import('../../../../../packages/plugins/database-workbench/src/manifest');
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } =
        await import('../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { PluginAvailabilityActionHttpPathsV1: paths, PluginAvailabilityCollectionWritersClaimActionInputV1Schema,
        PluginAvailabilityIntentsListActionOutputV1Schema, PluginPortableReleaseManifestV1Schema } =
        await import('@happier-dev/protocol/plugins/availability');
    const { PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { restoreConnectionToActiveServer, disconnectActiveServerConnection } =
        await import('@/sync/runtime/orchestration/connectionManager');

    const manifest = PluginPortableReleaseManifestV1Schema.parse(authoredManifest);
    const accountAction = manifest.contributes.actions.find(action =>
        action.execution?.target === 'account' && action.execution.requestDataFor);
    if (accountAction?.execution?.target !== 'account') throw new Error('Expected the authored Account naming Action');
    const { artifactId, exportName } = accountAction.execution.account;
    const bundlePath = `react-native/${artifactId}/entry.cjs.bundle`;
    const artifact = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative', entry: bundlePath,
        files: [{ relativePath: bundlePath, digest: `sha256:${'d'.repeat(64)}`, byteSize: 10 }],
        digest: `sha256:${'a'.repeat(64)}`, builtWith: { bundler: 'esbuild', version: '0.27.2' },
        executable: { exports: [exportName] }, hostUiApiRange: '^1.0.0' });
    const declaration = await projectBundledPluginUiDeclaration({ packageName: '@happier-dev/plugins-database-workbench',
        packageVersion: manifest.version, manifest, artifactGraphs: [artifact] });
    packagedPlugins.cold = { ...await projectBundledPluginUiFirstPaintDeclaration(declaration), loadDeclaration: async () => declaration };
    onTestFinished(() => { packagedPlugins.cold = undefined; });

    const homes = createHomeGovernanceHarness();
    await initializeRealAppRuntimeForTests();
    installHomeGovernanceBoundaries(homes);
    const { sync } = await import('@/sync/sync');
    onTestFinished(async () => { await disconnectActiveServerConnection(); await homes.reset(); });

    const guestId = 'database-guest';
    const guestHomeUrl = 'https://database-guest.test';
    const guestHomeIdentity = 'srv_database_guest';
    const guestHome = await homes.addHome({ name: 'Database guest Home', serverUrl: guestHomeUrl,
        serverIdentityId: guestHomeIdentity, accountId: guestId, accountEncryptionMode: 'plain', currentAccount: true });
    const credentials = await TokenStorage.getCredentialsForServerUrl(guestHomeUrl, { serverId: guestHome });
    if (!credentials) throw new Error('Expected guest credentials');
    answerSourceDeclaredAccountPluginForHome(homes, guestHome, manifest.id);
    const claimPath = paths['account.plugins.availability.collectionWriters.claim'];
    const actionPath = `/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`;
    const machineId = 'shared-computer';
    let disabled = false;
    await answerExternalActionAccountForHome(homes, guestHome, { machineId, actionId: ACTION_INVOKE_ACTION_ID_V1,
        custodian: { accountId: 'computer-owner', displayName: 'Computer owner' },
        sharedMachineRole: 'use', tokenEpoch: 0, requesterInvocation: 'credentials',
        execute: () => !disabled && homes.requestsFor(claimPath).some(({ input, token }) =>
            token === credentials.token && 'manifest' in PluginAvailabilityCollectionWritersClaimActionInputV1Schema.parse(input))
            ? { saved: true } : { ok: false, errorCode: 'collection_unavailable', error: 'collection_unavailable' },
        failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
    });
    await restoreConnectionToActiveServer(credentials);
    const guest = await captureLazyActionAccountContext(guestHome);
    onTestFinished(() => guest.dispose());
    const availability = readPluginAccountAvailability(guest.accountOnlyLifetime.scope);
    await sync.refreshPluginAccountAvailability();
    expect(await availability.ensureCurrentAccountExecution(manifest.id)).toMatchObject({
        kind: 'available', release: null,
        sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration' } },
    });
    expect(availability.readCurrentAccountIntent(manifest.id)).toBeNull();
    onTestFinished(publishCommittedAppShellPluginUiProjection(request =>
        request?.scope.accountId === guestId ? availability.readAccountUiProjection() : null));

    const save = (requestId: string) => executeOriginalAccountMachineAction({ account: guest, actionId: ACTION_INVOKE_ACTION_ID_V1,
        requestId, machineId, authority: 'present_user',
        input: { action: parseQualifiedPluginActionId(DATABASE_TARGETS_CONNECT_ACTION_ID_V1)!,
            input: { scope: { kind: 'machine', serverId: guestHomeIdentity, accountId: guestId }, savedSecretRef: 'shop-login', label: 'Shop' } },
    });
    const availabilityPaths: ReadonlySet<string> = new Set(Object.values(paths));
    const after = (start: number) => homes.requests.slice(start).filter(request => request.serverId === guestHome);

    const firstStart = homes.requests.length;
    const first = await save('first-save');
    const firstRequests = after(firstStart);
    expect(firstRequests.filter(({ path }) => path === claimPath || path === actionPath)
        .map(({ path, token }) => ({ path, guest: token === credentials.token })), `First save: ${first.ok ? 'saved' : first.errorCode}`)
        .toEqual([{ path: claimPath, guest: true }, { path: claimPath, guest: true }, { path: actionPath, guest: true }]);
    expect(first).toMatchObject({ ok: true, result: { saved: true } });
    expect(availability.readCurrentAccountIntent(manifest.id)?.writableCollections).toEqual(declaration.collectionContracts);

    const secondStart = homes.requests.length;
    expect(await save('second-save')).toMatchObject({ ok: true });
    expect(after(secondStart).filter(({ path }) => availabilityPaths.has(path) || path === actionPath)
        .map(({ path }) => path)).toEqual([actionPath]);

    disabled = true;
    const intent = availability.readCurrentAccountIntent(manifest.id);
    if (!intent) throw new Error('Expected the admitted writer');
    homes.answer(guestHome, `POST ${paths['account.plugins.availability.intents.list']}`, {
        body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 2, pluginIds: [manifest.id],
            intentReads: [{ pluginId: manifest.id, response: { availabilityCursor: 2, hostingCapability: { enabled: false },
                intent: { ...intent, enabled: false, revision: 'disabled' }, release: null, uiArtifacts: [], packageAssets: [] } }],
            failedPluginIds: [] }),
    });
    await sync.refreshPluginAccountAvailability([manifest.id]);
    expect(availability.readCurrentAccountIntent(manifest.id)?.enabled).toBe(false);
    const disabledStart = homes.requests.length;
    expect(await save('disabled-save')).toMatchObject({ ok: false, errorCode: 'collection_unavailable' });
    expect(after(disabledStart).filter(({ path }) => availabilityPaths.has(path) || path === actionPath)
        .map(({ path }) => path)).toEqual([actionPath]);
});
