import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { PET_ATLAS_V2, PET_PACKAGE_FORMAT_CODEX_ATLAS_V1 } from '@happier-dev/protocol/pets/constants';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi, onTestFailed, onTestFinished } from 'vitest';
import { createDeferred, createMachineFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainPromptLibraryCatalogHomeFixture, createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { parseThemeProfileDocument } from '@happier-dev/protocol/account/settings/themeProfiles';
import { projectThemeLibraryEntry, projectThemeMiniaturePalette } from '@/theme/profiles/themeProfilePresentation';
import { createPromptRegistrySkillFixture } from '@/dev/testkit/harness/promptMachineTransferBoundary';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createHydratedPlainMachineFixture, createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { PromptBundleArtifactHeaderV1Schema, PromptBundleBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { SkillLockV1Schema, encodeSkillRevisionV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { createUiPromptLibraryArtifactStore } from '@/sync/ops/promptLibrary/promptLibraryArtifactStore';
import { readPromptLibraryCatalogRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { publishMachineActivityForTest, publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { listRegistrySourcesV1, projectPluginRegistrySourceDeclarationV1, REGISTRY_ACTION_INPUT_SCHEMAS_V1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, RegistryFetchErrorV1, RegistryFetchRequestV1Schema, type RegistryFetchRequestV1, type RegistrySourceV1 } from '@happier-dev/protocol/registries';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionExecutionAuthorizationV1Schema, ExternalActionMachineBootstrapV1Schema,
    ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SKILL_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DEFAULT_CURATED_MARKETPLACE_SOURCE_URL, deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { checkRegistryAppUpdatesV1, BUILT_IN_REGISTRY_SOURCES_V1, checkRegistryUpstreamV1, createRegistryHostV1, type RegistryRemoteSourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createUiRegistryHttpV1 } from './registryHttpV1';
import { digest } from '@/platform/digest';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import type { DirectoryGroup } from '@/components/store/StoreKindPage';
import type { StoreDirectorySectionInput } from '@/components/store/discover/StoreDirectorySection';
import { machineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

// The computer picker's rows are a windowed list and this renderer has no layout.
vi.mock('@legendapp/list/react-native', async importOriginal => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>(), renderItems: true }).module;
});

const transport = vi.hoisted(() => ({ calls: [] as ServerScopedMachineRpcParams<RegistryFetchRequestV1>[], platform: 'web', unreachableList: false, registryMethodMissing: false,
    chromeCategoryFailures: undefined as number | undefined,
    rejectRegistryExport: undefined as undefined | ((payload: unknown) => { success: false; error: string; code?: string }),
    petFetch: undefined as undefined | ((request: RegistryFetchRequestV1) => Promise<unknown>), skillList: undefined as undefined | readonly unknown[], skillRead: undefined as unknown, themeRead: undefined as unknown }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Machine RPC leaves this process; source ownership, supplier selection and REACH stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: async (request: ServerScopedMachineRpcParams<RegistryFetchRequestV1>) => {
        transport.calls.push(request);
        if (request.method === 'daemon.directTransfer.export.prepare' && transport.rejectRegistryExport) {
            return transport.rejectRegistryExport(request.payload);
        }
        if (transport.registryMethodMissing) throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
        const input = RegistryFetchRequestV1Schema.parse(request.payload);
        if ('kind' in input && input.kind === 'pet' && transport.petFetch) return transport.petFetch(input);
        if (input.op === 'link') return { op: 'error', status: { state: 'unreachable' } };
        if (input.op === 'list' && input.kind === 'skill' && transport.skillList) return { op: 'list', page: {
            sourceId: input.sourceId, status: { state: 'ok', fetchedAt: 1 }, items: transport.skillList, nextCursor: null,
        } };
        if (input.op === 'read' && input.kind === 'skill' && transport.skillRead) return { op: 'read', item: transport.skillRead };
        if (input.op === 'read' && input.kind === 'theme' && transport.themeRead) return { op: 'read', item: transport.themeRead };
        if (input.op === 'read' && input.kind === 'browserExtension') return { op: 'read', item: {
            summary: { sourceId: input.sourceId, kind: 'browserExtension', itemId: input.itemId, title: 'Dark Reader', version: `sha256:${'a'.repeat(64)}` },
            payload: { kind: 'browserExtension', extension: { kind: 'webStore', extensionId: input.itemId },
                ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } }, fetchedAt: 1,
        } };
        if (input.op !== 'list') throw new Error('Fixture serves registry lists');
        if (input.sourceId === 'builtin:chrome-web-store' && input.categoryId === 'category-lifestyle.shopping') {
            if (transport.chromeCategoryFailures) {
                transport.chromeCategoryFailures--;
                return { op: 'error', status: { state: 'invalid_source' } };
            }
            return { op: 'list', page: {
                sourceId: input.sourceId, status: { state: 'ok', fetchedAt: 1 }, nextCursor: null,
                items: [{ sourceId: input.sourceId, kind: 'browserExtension', itemId: 'neebplgakaahbhdphmkckjjcegoiijjo', title: 'Keepa' }],
            } };
        }
        if (input.sourceId === 'builtin:chrome-web-store') return { op: 'list', page: {
            sourceId: input.sourceId, status: { state: 'ok', fetchedAt: 1 }, nextCursor: null,
            items: [{ sourceId: input.sourceId, kind: 'browserExtension', itemId: 'eimadpbcbfnmbkopoojfekhnkhdbieeh', title: 'Dark Reader' }],
            discovery: { items: [{ id: 'dark', title: 'Dark Reader', reference: { type: 'registryItem', kind: 'browserExtension',
                sourceId: input.sourceId, itemId: 'eimadpbcbfnmbkopoojfekhnkhdbieeh' } }],
                categories: [{ id: 'featured', title: 'Featured', items: ['dark'] },
                    ...(transport.chromeCategoryFailures === undefined ? [] : [
                        { id: 'category-lifestyle.shopping', title: 'Shopping', items: [], deferred: true },
                    ])], jobs: [] },
        } };

        if (transport.unreachableList) return { op: 'error', status: { state: 'unreachable' } };
        return { op: 'list', page: { sourceId: input.sourceId, status: { state: 'ok', fetchedAt: 1 }, items: input.kind === 'app' && input.sourceId === 'environment-databases'
            ? [{ sourceId: input.sourceId, kind: 'app', itemId: 'postgresql', title: `${request.machineId} database`, appMetadata: { category: 'database' } }]
            : [], nextCursor: input.sourceId === 'carried-git' ? 'next' : null } };
    },
}));
vi.mock('react-native', async () => {
    const { createMeasuredImageMock, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { get OS() { return transport.platform; } },
        Image: createMeasuredImageMock(PET_ATLAS_V2),
    });
});
installDisconnectedServerSocketBoundary();

// Compile the real production graph after transport installation and before the
// interaction budget, as the canonical Home/Action composed harnesses do.
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
const { unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { createConnectedAccountDescriptorProjectionLoadingState } = await import('@/sync/domains/connectedServices/connectedAccountDescriptorProjection');
const { createUiRegistryHostV1, createUiRegistryActionExecuteV1, invalidateUiRegistryItemMemoV1, invalidateUiRegistryUpdateMemoV1 } = await import('./registryHostDeps');
const { recordMachineRequestFailed, recordMachineRequestSucceeded, clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { useRegistrySuggestions } = await import('./useRegistrySuggestions');
const { useRegistryItems } = await import('./useRegistryItems');
const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { useSkillsLibrary } = await import('@/sync/domains/skills/useSkillsLibrary');
const { useSkillsUpdates } = await import('@/components/settings/skills/updates/useSkillsUpdates');
const { useSkillDetail } = await import('@/components/settings/skills/detail/useSkillDetail');
const { useRegistrySources } = await import('./useRegistrySources');

/** The Home's answer for the person's own Saved Secret "requester-secret". */
const requesterSecretEntry = (ownerAccountId: string) => ({
    ref: 'happier:shared-secret:v1:requester-secret', source: 'shared_resource', relationship: 'owner', ownerAccountId,
    name: 'Registry token', kind: 'token', revision: 1, materialStatus: 'ready',
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
});
const requesterSecretMaterials = (ownerAccountId: string, value = 'requester-registry-token') => Response.json({ resources: [{ resourceId: 'requester-secret',
    encryptionMode: 'plain', recipientEnvelope: null,
    storedContent: { t: 'plain', v: { v: 1, name: 'Registry token', kind: 'token', value } },
    entry: requesterSecretEntry(ownerAccountId) }] });
/** What the Home says about a computer that `accountId` holds. */
const heldBy = (accountId: string) => ({ access: { custodian: { accountId, displayName: accountId }, role: 'manage' as const,
    resourceMode: 'plain' as const, accessState: 'ready' as const } });
const SAVED_SECRET_MATERIALS_PATH = '/v1/account/saved-secrets/resources/materials';

it('adds and reads a private GitHub Store source on native with zero computers', async () => {
    transport.platform = 'ios';
    onTestFinished(() => { transport.platform = 'web'; });
    const url = 'https://github.com/requester/private/tree/main/SKILL.md';
    const commit = 'a'.repeat(40);
    let savedToken = 'invented-wrong-token';
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, sources: [], disabledSourceIds: [] } }] });
    const fixture = await createArtifactInventoryDemandHarness({
        serverIdentityId: 'srv_native_private_registry',
        handleRequest: async (target, init) => {
            if (target.pathname === '/v1/account/saved-secrets/resources') {
                return Response.json({ resources: [requesterSecretEntry(storage.getState().settingsScope!.accountId)] });
            }
            if (target.pathname === SAVED_SECRET_MATERIALS_PATH) {
                return requesterSecretMaterials(storage.getState().settingsScope!.accountId, savedToken);
            }
            if (target.origin === 'https://api.github.com' || target.origin === 'https://raw.githubusercontent.com') {
                if (new Headers(init?.headers).get('authorization') !== 'Bearer requester-registry-token') {
                    return new Response(null, { status: 404 });
                }
                if (target.origin === 'https://raw.githubusercontent.com') {
                    expect(target.pathname).toBe(`/requester/private/${commit}/SKILL.md`);
                    return new Response('---\nname: Fixture skill\n---\nPrivate instructions');
                }
                if (target.pathname.includes('/git/trees/')) {
                    return Response.json({ sha: 'root-tree', truncated: false,
                        tree: [{ path: 'SKILL.md', mode: '100644', type: 'blob', sha: 'skill-blob', size: 44 }] });
                }
                return Response.json({ sha: commit });
            }
            return catalog.handle(`${target.pathname}${target.search}`, init);
        },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const scope = storage.getState().settingsScope!;
    const account = await captureLazyActionAccountContext(scope.serverId);
    onTestFinished(() => account.dispose());
    await publishMachineInventoryForTest(account.accountLifetime.scope, []);
    transport.calls.length = 0;
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    const actions = createActionExecutor({ registryActionExecute: createUiRegistryActionExecuteV1(account, port) });
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const add = () => actions.execute('registries.sources.create',
        { url, token: { secretRef: 'happier:shared-secret:v1:requester-secret' } }, context);
    await expect(actions.execute('registries.sources.detect', { url }, context))
        .resolves.toMatchObject({ ok: true, result: { detected: { unsupported: 'needs_token' } } });
    await expect(add()).resolves.toMatchObject({
        ok: false, errorCode: 'auth_failed', details: { registryStatus: { state: 'auth_failed' } },
    });
    savedToken = 'requester-registry-token';
    const added = await add();
    expect(added).toMatchObject({ ok: true });
    if (!added.ok) throw new Error('Expected the retried Add to succeed');
    const { source } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.create'].parse(added.result);
    await expect(actions.execute('registries.items.list', { kind: 'skill', sourceIds: [source.id], refresh: true }, context))
        .resolves.toMatchObject({ ok: true, result: {
            pages: [{ status: { state: 'ok' }, items: [{ itemId: '', version: commit }] }],
        } });
    await expect(actions.execute('registries.items.read', { kind: 'skill', sourceId: source.id, itemId: '', version: commit }, context))
        .resolves.toMatchObject({ ok: true, result: {
            item: { payload: { kind: 'skill', skill: { skillMarkdown: '---\nname: Fixture skill\n---\nPrivate instructions' } } },
        } });
    expect(transport.calls).toEqual([]);
});

it.each(['public', 'private'] as const)('checks installed %s theme header provenance through the captured Account without reading face bodies', async visibility => {
    const themeSource: RegistrySourceV1 = { id: 'private-theme-headers', title: 'Private themes', enabled: true, addedAt: 0,
        token: { secretRef: 'happier:shared-secret:v1:requester-secret' },
        format: 'open-vsx', kinds: ['theme'], url: 'https://private-theme-headers.example.test/api' };
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: visibility === 'private' ? [themeSource] : [] } }], revision: 1, settingsVersion: 1 });
    const checkedMachineIds: string[] = [];
    let registryReachable = false;
    const fixture = await createArtifactInventoryDemandHarness({
      ...(visibility === 'private' ? { serverIdentityId: 'srv_theme_headers' } : {}),
      handleRequest: async (url, init) => {
        if (visibility === 'private' && url.pathname === '/v1/machines/read-batch') {
            return createMachineReadBatchResponseFixture(init?.body, machineId => {
                checkedMachineIds.push(machineId);
                return null;
            });
        }
        if (visibility === 'private' && url.pathname === SAVED_SECRET_MATERIALS_PATH) {
            return requesterSecretMaterials(storage.getState().settingsScope!.accountId);
        }
        if (url.origin === new URL(themeSource.url).origin && !registryReachable) throw new TypeError('Network request failed');
        const response = await catalog.handle(`${url.pathname}${url.search}`, init);
        if (response) return response;
        if (url.href === 'https://open-vsx.org/api/sample/palette/latest'
            || url.href === `${themeSource.url}/sample/palette/latest`) return Response.json({
            namespace: 'sample', name: 'palette', version: '2.0.0', displayName: 'Palette',
            files: { manifest: 'https://open-vsx.org/manifest.json', download: 'https://open-vsx.org/package.vsix',
                sha256: 'https://open-vsx.org/package.sha256' } });
        return null;
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const scope = storage.getState().settingsScope!;
    const provenance = { sourceId: visibility === 'private' ? themeSource.id : 'builtin:open-vsx',
        sourceUrl: visibility === 'private' ? themeSource.url : 'https://open-vsx.org/api', format: 'open-vsx' as const,
        itemId: 'sample/palette', ref: { kind: 'version' as const, version: '1.0.0' }, importedAt: 1 };
    fixture.inventory = (['dark', 'light'] as const).map((mode, index) => {
        const id = `11111111-1111-4111-8111-00000000000${index}`;
        const parsed = parseThemeProfileDocument({ schemaVersion: 1, id, name: mode, createdAt: '2026-11-16', updatedAt: '2026-11-16',
            base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} }, assetAppearance: mode,
            source: { kind: 'store', provenance, contributionId: mode } });
        if (!parsed.ok) throw new Error('Invalid theme boundary fixture');
        const entry = projectThemeLibraryEntry(parsed.document);
        return { ...fixture.inventory[0]!, id, ownerAccountId: scope.accountId, kindHint: 'theme_profile.v1',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            header: encodePlainArtifactStoredContent({ v: 1, kind: 'theme_profile.v1', title: entry.name, mode: entry.mode,
                themeSource: entry.source, compatibility: entry.compatibility, palette: projectThemeMiniaturePalette(parsed.document.profile) }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(parsed.document.raw) }) };
    });
    fixture.pages.length = 0; fixture.bodyReads.length = 0;
    const account = await captureLazyActionAccountContext(scope.serverId);
    onTestFinished(() => account.dispose());
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    const execute = createUiRegistryActionExecuteV1(account, port);
    const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
    const machine = createMachineFixture({ id: 'inactive-theme-carrier', active: false, activeAt: 0, ...heldBy('theme-holder') });
    if (visibility === 'private') {
        await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
        checkedMachineIds.length = 0;
    }
    const result = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(
        await execute({ actionId: 'registries.updates.check', input: { kind: 'theme' }, context }));
    if (visibility === 'private') {
        expect(result.results.map(item => item.upstream)).toEqual(fixture.inventory.map(() => ({
            state: 'unchecked', reason: { state: 'needs_machine' },
        })));
        expect(checkedMachineIds).toEqual([]);
        const input = { kind: 'theme', sourceId: themeSource.id, itemId: provenance.itemId };
        invalidateUiRegistryItemMemoV1(scope, input, true);
        // Retry reaches Home for this exact Machine. Retiring membership at that
        // real trust boundary refuses the read without falling back to custodian access.
        await expect(execute({ actionId: 'registries.items.read', input, context: { ...context,
            externalActionTarget: { kind: 'machine', machineId: machine.id } } })).rejects.toMatchObject({ code: 'access_denied' });
        expect(checkedMachineIds).toEqual([machine.id]);
        // Once the App can reach the registry itself, no computer is needed and only the registry sees the token.
        registryReachable = true; checkedMachineIds.length = 0; fixture.network.httpRequests.length = 0;
        const updates = { kind: 'theme' } as const;
        invalidateUiRegistryUpdateMemoV1(account, updates);
        const direct = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(
            await execute({ actionId: 'registries.updates.check', input: updates, context }));
        expect(direct.results.map(item => item.upstream.state)).toEqual(['update_available', 'update_available']);
        expect(checkedMachineIds).toEqual([]);
        const registryRequests = fixture.network.httpRequests.filter(request => request.token === 'Bearer requester-registry-token');
        expect(registryRequests.length).toBeGreaterThan(0);
        expect(new Set(registryRequests.map(request => new URL(request.url).origin))).toEqual(new Set([new URL(themeSource.url).origin]));
        return;
    }
    expect(Object.fromEntries(result.results.map(item => [item.key, { kind: item.kind, state: item.upstream.state }])))
        .toEqual(Object.fromEntries(fixture.inventory.map(row => [row.id, { kind: 'theme', state: 'update_available' }])));
    expect(fixture.bodyReads).toEqual([]);
    expect(fixture.pages).toEqual([{ kinds: '["theme_profile.v1"]', headers: 2 }]);
    expect(fixture.network.httpRequests.filter(request => request.url.startsWith('https://open-vsx.org/'))
        .map(request => request.token)).toEqual([null]);
});

it('checks installed themes of an own registry through the online computer when the browser cannot reach it', async () => {
    const themeSource: RegistrySourceV1 = { id: 'own-theme-registry', title: 'Own themes', enabled: true, addedAt: 0,
        format: 'open-vsx', kinds: ['theme'], url: 'https://own-themes.example.test/api' };
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [themeSource] } }], revision: 1, settingsVersion: 1 });
    const fixture = await createArtifactInventoryDemandHarness({ serverIdentityId: 'srv_own_theme_registry', handleRequest: async (url, init) => {
        if (url.origin === new URL(themeSource.url).origin) throw new TypeError('Failed to fetch');
        return await catalog.handle(`${url.pathname}${url.search}`, init) ?? null;
    } });
    onTestFinished(async () => { transport.themeRead = undefined; await standardCleanup(); await fixture.dispose(); });
    const scope = storage.getState().settingsScope!;
    const parsed = parseThemeProfileDocument({ schemaVersion: 1, id: '11111111-1111-4111-8111-000000000009', name: 'dark',
        createdAt: '2026-11-16', updatedAt: '2026-11-16', base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} },
        assetAppearance: 'dark', source: { kind: 'store', contributionId: 'dark', provenance: { sourceId: themeSource.id, sourceUrl: themeSource.url,
            format: 'open-vsx', itemId: 'sample/palette', ref: { kind: 'version', version: '1.0.0' }, importedAt: 1 } } });
    if (!parsed.ok) throw new Error('Invalid theme boundary fixture');
    const entry = projectThemeLibraryEntry(parsed.document);
    fixture.inventory = [{ ...fixture.inventory[0]!, id: entry.id, ownerAccountId: scope.accountId, kindHint: 'theme_profile.v1',
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ v: 1, kind: 'theme_profile.v1', title: entry.name, mode: entry.mode,
            themeSource: entry.source, compatibility: entry.compatibility, palette: projectThemeMiniaturePalette(parsed.document.profile) }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(parsed.document.raw) }) }];
    const account = await captureLazyActionAccountContext(scope.serverId);
    onTestFinished(() => account.dispose());
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({ id: 'theme-carrier', activeAt: Date.now(), ...heldBy(account.accountId) })]);
    transport.themeRead = { summary: { sourceId: themeSource.id, kind: 'theme', itemId: 'sample/palette', title: 'Palette', version: '2.0.0' },
        fetchedAt: 1, payload: { kind: 'theme', state: 'listing', version: '2.0.0', listing: { includes: [{ key: 'dark', label: 'Dark', mode: 'dark' }] },
            acquisition: { namespace: 'sample', name: 'palette', version: '2.0.0', downloadUrl: 'https://own-themes.example.test/package.vsix',
                checksumUrl: 'https://own-themes.example.test/package.sha256' } } };
    transport.calls.length = 0;
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    const checked = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(await createUiRegistryActionExecuteV1(account, port)({
        actionId: 'registries.updates.check', input: { kind: 'theme' },
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }));
    expect(checked.results).toEqual([{ kind: 'theme', key: entry.id, upstream: { state: 'update_available', latest: { kind: 'version', version: '2.0.0' } } }]);
    expect(transport.calls.map(call => [call.machineId, call.payload.op])).toEqual([['theme-carrier', 'read']]);
});

it('reads the Environment database picker on its controller when another own Machine is first', async () => {
    const sourceId = 'environment-databases';
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-environment-controller.test', {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Environment databases',
            format: 'happier-catalog', kinds: ['app'], url: 'https://private.example.test/apps.json', enabled: true, addedAt: 0 }] },
    }, 'updated', { handleExternalRequest: async url => {
        // Browser network/CORS failure enters the registry owner's existing daemon fallback.
        if (url === 'https://private.example.test/apps.json') throw new TypeError('Network request failed');
        return new Response(null, { status: 503 });
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_registry_environment_controller');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope(account.accountLifetime.scope);
    storage.getState().applySettingsForScope(account.accountLifetime.scope, storage.getState().settings, 1);
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const arbitrary = createMachineFixture({ id: 'c71-arbitrary-own-machine', createdAt: 2, activeAt: Date.now(), ...heldBy(account.accountId) });
    const controller = createMachineFixture({ id: 'environment-controller', createdAt: 1, activeAt: Date.now(), ...heldBy(account.accountId) });
    const inventory = [arbitrary, controller];
    await publishMachineInventoryForTest(account.accountLifetime.scope, inventory);
    transport.calls.length = 0;
    const { StoreRegistryItemPicker, Directory } = await import('@/components/store/StoreKindPage');
    const screen = await renderScreen(<StoreRegistryItemPicker presented machine={{ serverId: account.serverId, machineId: controller.id }}
        initialFilters={{ source: { include: [sourceId], exclude: [] } }} onSelect={() => {}} testID="environment-database-picker" />);
    // The renderer has no native viewport for the virtualized Collection. Read its
    // real Directory model, as the composed Store search tests do.
    await waitForHomeGovernance(() => expect(screen.findAllByType(Directory).flatMap(node => node.props.rows)
        .map((row: { title: string }) => row.title)).toContain('environment-controller database'));
    expect(new Set(transport.calls.filter(call => call.payload.op === 'list' && call.payload.sourceId === sourceId)
        .map(call => call.machineId))).toEqual(new Set([controller.id]));
});

it('retains daemon-free MCP server and Agent update checks in their Account catalogs', async () => {
    const { readAcpCatalogInContext } = await import('@/sync/api/account/apiAcpCatalog');
    const { readMcpServerCatalogInContext } = await import('@/sync/api/account/apiMcpServerCatalog');
    const { AcpCatalogRowMutationV1Schema, ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
    const { McpServerCatalogRowMutationV1Schema, MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/mcp/servers/serverRowsV1');
    const { MCP_REGISTRY_V01_READ_FIXTURE } = await import('../../../../packages/protocol/src/registries/formats/fixtures/mcpRegistryV01Fixture');
    const origin = (format: 'acp-registry' | 'mcp-registry', itemId: string) => {
        const source = BUILT_IN_REGISTRY_SOURCES_V1.find(candidate => candidate.format === format);
        if (!source) throw new Error('Missing built-in source');
        return { kind: 'registry', provenance: { sourceId: source.id, format, itemId, sourceUrl: source.url,
            ref: { kind: 'version', version: '1.0.0' }, importedAt: 1 } };
    };
    const agent = { id: 'my-agent', name: 'my-agent', title: 'My Agent', launch: { kind: 'command', command: 'my-agent', args: [] },
        createdAt: 1, updatedAt: 1, origin: origin('acp-registry', 'my-agent') };
    const mcp = { id: 'my-mcp', name: 'my-mcp', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
        remote: { url: 'https://mcp.example.test/api', headers: {} },
        origin: origin('mcp-registry', MCP_REGISTRY_V01_READ_FIXTURE.server.name) };
    const rows = new Map<string, { revision: number; content: unknown }>([
        [ACP_CATALOG_ROWS_ROUTE_V1, { revision: 1, content: { t: 'plain', v: { v: 1, definitions: [agent] } } }],
        [MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { revision: 1, content: { t: 'plain', v: { v: 1, servers: [mcp], bindings: [] } } }],
    ]);
    let candidateVersion = '2.0.0';
    let replaceOrigins = false;
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://account-registry-updates.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', {
        handleRequest: async (path, init) => {
            const row = rows.get(path);
            if (!row) return null;
            if (init?.method !== 'POST') return Response.json({ status: 'present', ...row });
            const schema = path === ACP_CATALOG_ROWS_ROUTE_V1 ? AcpCatalogRowMutationV1Schema : McpServerCatalogRowMutationV1Schema;
            const mutation = schema.parse(JSON.parse(String(init.body)));
            expect(mutation.expectedRevision).toBe(row.revision);
            row.content = mutation.content;
            row.revision += 1;
            return Response.json({ status: 'updated', revision: row.revision, cursor: row.revision });
        },
        handleExternalRequest: async url => {
            if (replaceOrigins && url === agent.origin.provenance.sourceUrl) {
                rows.set(ACP_CATALOG_ROWS_ROUTE_V1, { revision: 3, content: { t: 'plain', v: {
                    v: 1, definitions: [{ ...agent, origin: { ...agent.origin, provenance: { ...agent.origin.provenance, importedAt: 2 } } }],
                } } });
            }
            if (replaceOrigins && new URL(url).origin === new URL(mcp.origin.provenance.sourceUrl).origin) {
                rows.set(MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { revision: 3, content: { t: 'plain', v: {
                    v: 1, servers: [{ ...mcp, origin: { ...mcp.origin, provenance: { ...mcp.origin.provenance, importedAt: 2 } } }], bindings: [],
                } } });
            }
            if (url === agent.origin.provenance.sourceUrl) return Response.json({ version: '1.0.0', agents: [{
                id: 'my-agent', name: 'My Agent', version: candidateVersion, description: 'Fixture Agent',
                distribution: { npx: { package: `my-agent@${candidateVersion}` } },
            }] });
            if (new URL(url).origin === new URL(mcp.origin.provenance.sourceUrl).origin) return Response.json({
                servers: [{ ...MCP_REGISTRY_V01_READ_FIXTURE, server: { ...MCP_REGISTRY_V01_READ_FIXTURE.server, version: candidateVersion } }],
                metadata: { count: 1 },
            });
            return new Response(null, { status: 503 });
        },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await publishMachineInventoryForTest(account.accountLifetime.scope, []);
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization;
    if (!port) throw new Error('Missing prompt library');
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const check = () => Promise.all((['mcpServer', 'agent'] as const).map(kind =>
        createUiRegistryActionExecuteV1(account, port)({ actionId: 'registries.updates.check', input: { kind }, context })));
    const upstream = { state: 'update_available', latest: { kind: 'version', version: '2.0.0' } };
    expect(await check()).toMatchObject([
        { results: [{ key: mcp.id, kind: 'mcpServer', upstream }] },
        { results: [{ key: agent.id, kind: 'agent', upstream }] },
    ]);
    const reopened = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => reopened.dispose());
    const [mcpCatalog, { catalog: agentCatalog }] = await Promise.all([
        readMcpServerCatalogInContext(reopened), readAcpCatalogInContext(reopened),
    ]);
    expect({ mcpCatalog, agentCatalog }).toMatchObject({
        mcpCatalog: { status: 'ready', revision: 2, catalog: { servers: [{ origin: { ...mcp.origin, upstream } }] } },
        agentCatalog: { status: 'ready', revision: 2, record: { definitions: [{ launch: agent.launch, origin: { ...agent.origin, upstream } }] } },
    });
    await check();
    expect([...rows.values()].map(row => row.revision)).toEqual([2, 2]);

    // Re-import both entries while the upstream reads are in flight.
    replaceOrigins = true;
    candidateVersion = '3.0.0';
    await check();
    expect([...rows.values()].map(row => row.revision)).toEqual([3, 3]);
});

it('shows the saved MCP source name without fetching the unrelated Picks catalog', async () => {
    const sourceId = 'partner-mcp';
    const sourceUrl = 'https://mcp-catalog.example.test';
    const sourceTitle = 'Partner MCP Registry';
    const { McpServerCatalogEntryV1Schema } = await import('@happier-dev/protocol/mcp/servers/settingsV1');
    const server = McpServerCatalogEntryV1Schema.parse({ id: 'mcp-issue-reader', name: 'issue-reader', transport: 'http', env: {},
        createdAt: 1, updatedAt: 1, remote: { url: 'https://mcp.example.test/api', headers: {} }, origin: { kind: 'registry', provenance: {
            sourceId, sourceUrl, format: 'mcp-registry', itemId: 'issue-reader', ref: { kind: 'version', version: '1.0.0' }, importedAt: 1,
        } } });
    const picksReads: string[] = [];
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://mcp-named-source.test', {
        key: 'registry-sources', value: { v: 2, disabledSourceIds: [], sources: [{
            id: sourceId, title: sourceTitle, format: 'mcp-registry', kinds: ['mcpServer'], url: sourceUrl, enabled: true, addedAt: 0,
        }] },
    }, 'updated', { handleExternalRequest: async url => {
        if (url === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) picksReads.push(url);
        return new Response(null, { status: 503 });
    }, handleRequest: async path => path === '/v1/account/entity-rows/mcp' ? Response.json({
        status: 'present', revision: 3, content: { t: 'plain', v: { v: 1, servers: [server], bindings: [] } },
    }) : null });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_mcp_named_source');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    const scope = account.accountLifetime.scope;
    await storage.getState().activateSettingsScope(scope);
    storage.getState().applySettingsForScope(scope, storage.getState().settings, 1);
    storage.getState().activateProfileScope(scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const { McpServerDetailPage } = await import('@/components/settings/mcpServers/detail/McpServerDetailPage');
    const { CapabilityDetailHeader } = await import('@/components/capabilities/detail/CapabilityDetailHeader');
    const screen = await renderScreen(<McpServerDetailPage server={server} draftServer={server} catalogRevision={3} secrets={[]}
        secretAvailability={{ resolveReference: () => ({ status: 'ready' }) }} scope={scope} configurationSaveState="idle"
        onCommitConfiguration={() => {}} onRemove={() => {}} onDuplicate={() => {}} approvalNotice={null} onChangeServer={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByType(CapabilityDetailHeader).props.facts.source)
        .toEqual({ kind: 'registry', label: sourceTitle }));
    expect(picksReads).toEqual([]);
});

it('Link preview skips active Machines without usable content and retains its typed registry refusal', async () => {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-link-carrier.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_registry_link_carrier');
    const retryAccount = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => { retryAccount.dispose(); clearMachineRequestReachabilityForTest(); });
    const held = heldBy(retryAccount.accountId);
    const older = createMachineFixture({ id: 'older-carrier', createdAt: 1, activeAt: Date.now(), ...held });
    const newer = createMachineFixture({ id: 'newer-carrier', createdAt: 2, activeAt: Date.now(), ...held });
    const unopened = createMachineFixture({ id: 'newest-unopened-carrier', createdAt: 4, activeAt: Date.now(), metadata: null, ...held });
    const presenceOnly = Array.from({ length: 128 }, (_, index) => createMachineFixture({
        id: `presence-only-${index}`, createdAt: 5 + index, activeAt: Date.now(), metadata: null, ...held,
    }));
    const locked = createMachineFixture({ id: 'locked-carrier', createdAt: 3, activeAt: Date.now(), ...held,
        availability: { kind: 'locked', reason: 'encryption_material_unavailable' } });
    const inventory = [older, newer, unopened, locked, ...presenceOnly];
    // Keep the deliberately unopened/locked hydration projections while answering live presence.
    publishMachineActivityForTest(inventory);
    storage.setState({ machines: Object.fromEntries(inventory.map(machine => [machine.id, machine])),
        machineListByServerId: { [fixture.home.id]: inventory },
        machineListStatusByServerId: { [fixture.home.id]: 'idle' } });
    transport.calls.length = 0;
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { previewSkillInstall } = await import('@/components/settings/skills/add/skillInstall');
    const executor = createDefaultActionExecutor();
    const actionRequestId = '3aba615b-3b79-4caf-a79f-7cef156c9db0';
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: fixture.home.id, actionRequestId };
    const source = { kind: 'link' as const, url: 'https://git.example.test/skills.git' };
    expect(await previewSkillInstall((actionId, input) => executor.execute(actionId, input, context), source))
        .toMatchObject({ ok: false, status: { state: 'unreachable' } });
    expect(transport.calls.map(call => ({ machineId: call.machineId, method: call.method, op: call.payload.op })))
        .toEqual([{ machineId: newer.id, method: 'daemon.registries.fetch', op: 'link' }]);
    expect(await previewSkillInstall((actionId, input) => executor.execute(actionId, input, {
        ...context, externalActionTarget: { kind: 'machine', machineId: older.id },
    }), source)).toMatchObject({ ok: false, status: { state: 'unreachable' } });
    expect(transport.calls.at(-1)?.machineId).toBe(older.id);
    // Raw RPCs need their own cancellation/correlation identity: one parent Action can fan out.
    expect(transport.calls.map(call => call.requestId)).not.toContain(actionRequestId);
    recordMachineRequestFailed({ serverId: fixture.home.id, accountId: retryAccount.accountId, machineId: newer.id });
    const retryPort = createUiPromptLibraryArtifactStore(retryAccount.workflowArtifacts, retryAccount).organization!;
    const retryDefault = await createUiRegistryHostV1(retryAccount, retryPort, {}, { explicitRefresh: true });
    expect(await retryDefault.fetchRequest({ op: 'link', url: source.url })).toMatchObject({ op: 'error', status: { state: 'unreachable' } });
    expect(transport.calls.at(-1)?.machineId).toBe(older.id);
    const retryExplicit = await createUiRegistryHostV1(retryAccount, retryPort, {
        externalActionTarget: { kind: 'machine', machineId: newer.id },
    }, { explicitRefresh: true });
    const callsBeforeRecovery = transport.calls.length;
    expect(await retryExplicit.fetchRequest({ op: 'link', url: source.url })).toMatchObject({ op: 'error', status: { state: 'needs_machine' } });
    expect(transport.calls).toHaveLength(callsBeforeRecovery);
    recordMachineRequestSucceeded({ serverId: fixture.home.id, accountId: retryAccount.accountId, machineId: newer.id });
    expect(await retryExplicit.fetchRequest({ op: 'link', url: source.url })).toMatchObject({ op: 'error', status: { state: 'unreachable' } });
    expect(transport.calls.at(-1)?.machineId).toBe(newer.id);
    const beforeUnavailable = transport.calls.length;
    expect(await previewSkillInstall((actionId, input) => executor.execute(actionId, input, {
        ...context, externalActionTarget: { kind: 'machine', machineId: unopened.id },
    }), source)).toMatchObject({ ok: false, status: { state: 'needs_machine' } });
    expect(transport.calls).toHaveLength(beforeUnavailable);
    storage.setState({ machines: { [unopened.id]: unopened, [locked.id]: locked },
        machineListByServerId: { [fixture.home.id]: [unopened, locked] } });
    expect(await previewSkillInstall((actionId, input) => executor.execute(actionId, input, context), source))
        .toMatchObject({ ok: false, status: { state: 'needs_machine' } });
    expect(transport.calls).toHaveLength(beforeUnavailable);
    expect(await retryDefault.fetchRequest({ op: 'link', url: source.url }))
        .toMatchObject({ op: 'error', status: { state: 'needs_machine' } });
    expect(transport.calls).toHaveLength(beforeUnavailable);
});

it.each([false, true])('previews a multi-plugin skill link with one repository read (manifest absent: %s)', async absentManifest => {
    const requests: string[] = [];
    const commit = '1'.repeat(40);
    const names = ['review', 'release', 'debug'];
    const skills = names.map(name => createPromptRegistrySkillFixture({ sourceId: 'marketplace', itemId: `plugins/${name}/skills/${name}`, title: name,
        files: [{ path: 'SKILL.md', content: `---\nname: ${name}\n---\nInstructions for ${name}` }] }));
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-link-preview.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', { handleExternalRequest: async input => {
        const url = String(input);
        requests.push(url);
        if (url.endsWith('/marketplace.json')) return Response.json({ plugins: names.map(name => ({ name, source: `./plugins/${name}` })) });
        if (url.includes('/commits/')) return Response.json({ sha: commit });
        if (url.includes('/git/trees/')) return Response.json({ sha: '2'.repeat(40), tree: skills.flatMap(fixture => {
            if (fixture.item.payload.kind !== 'skill') throw new Error('Expected canonical skill fixture');
            const skill = fixture.item.payload.skill;
            return [{ path: skill.ref.path, type: 'tree', mode: '040000', sha: skill.ref.treeSha },
                ...skill.files.map(file => ({ path: `${skill.ref.path}/${file.path}`, type: 'blob', mode: '100644', sha: file.blobSha, size: file.size }))];
        }) });
        if (url.endsWith('/plugin.json')) return absentManifest ? new Response('', { status: 404 }) : Response.json({});
        const index = names.findIndex(name => url.endsWith(`/skills/${name}/SKILL.md`));
        const payload = skills[index]?.item.payload;
        if (payload?.kind === 'skill') return new Response(payload.skill.skillMarkdown);
        throw new Error(`Unexpected external registry request: ${url}`);
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    transport.calls.length = 0;
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().execute('skills.install', {
        source: { kind: 'link', url: 'https://github.com/owner/market' }, dryRun: true,
    }, { surface: 'ui', authority: 'present_user', serverId: fixture.home.id });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(JSON.stringify(result));
    const preview = SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse(result.result);
    expect(preview).toMatchObject({ items: names.map(name => ({ name })) });
    expect(requests.filter(url => url.includes('/commits/'))).toHaveLength(1);
    expect(requests.filter(url => url.includes('/git/trees/'))).toHaveLength(1);
    expect(requests.filter(url => url.endsWith('/plugin.json'))).toHaveLength(names.length);
    expect(transport.calls).toEqual([]);
});

it.each([403, 429])('preserves an upstream %s quota failure during link detection or repository read without another API request', async status => {
    const requests: string[] = [];
    const fixture = await createPlainPromptLibraryCatalogHomeFixture(`https://registry-link-quota-${status}.test`, {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', { handleExternalRequest: async url => {
        requests.push(url);
        if (status === 403 && !url.startsWith('https://api.github.com/')) return Response.json({ plugins: [
            { name: 'review', source: './plugins/review' }, { name: 'release', source: './plugins/release' },
        ] });
        return new Response('', { status, ...(status === 403 ? { headers: { 'x-ratelimit-remaining': '0' } } : {}) });
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    transport.calls.length = 0;
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().execute('skills.install', {
        source: { kind: 'link', url: 'https://github.com/owner/limited' }, dryRun: true,
    }, { surface: 'ui', authority: 'present_user', serverId: fixture.home.id });
    expect(result).toMatchObject({ ok: false, details: { registryStatus: { state: 'rate_limited' } } });
    if (status === 403) {
        expect(requests.filter(url => url.startsWith('https://api.github.com/')))
            .toEqual(['https://api.github.com/repos/owner/limited/commits/HEAD']);
        expect(requests.some(url => url.endsWith('/SKILL.md') || url.endsWith('/plugin.json'))).toBe(false);
    } else expect(requests).toEqual(['https://raw.githubusercontent.com/owner/limited/HEAD/.claude-plugin/marketplace.json']);
    expect(transport.calls).toEqual([]);
});

it('opens an empty web skill recommendation shelf without a daemon browse even with a reachable Machine', async () => {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-homepage-direct.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', { handleExternalRequest: async () => new Response(null, { status: 503 }) });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    const machine = createMachineFixture({ id: 'homepage-online', activeAt: Date.now() });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    const before = transport.calls.length;
    const hook = await renderHook(() => useRegistrySuggestions('skill'));
    await waitForHomeGovernance(() => expect(hook.getCurrent().loading).toBe(false));
    expect(hook.getCurrent()).toMatchObject({ items: [], sourceId: null });
    expect(transport.calls.length).toBe(before);
});

await initializeArtifactInventoryDemandHarness();

it('browses browser pets through the existing Machine carrier and adds an OpenPets listing to the Account', async () => {
    const daemonReads: string[] = [];
    const externalReads: string[] = [];
    const writes: unknown[] = [];
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'pets.sync', true)) throw new Error('Missing pet sync feature');
    const openPets = {
        id: 'moss', displayName: 'Moss', description: 'A green companion', ownerName: 'Fixture artist',
        spritesheetUrl: '/api/pets/moss/spritesheet', validationReport: { spriteVersionNumber: 2 },
    };
    const origin = { kind: 'registry', sourceId: 'builtin:openpets', itemId: openPets.id };
    const manifest = { id: openPets.id, displayName: openPets.displayName, description: openPets.description, spritesheetPath: 'spritesheet.webp' };
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-browser-pets.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', { serverFeatures: features, handleRequest: async (path, init) => {
        if (path !== '/v1/account/pets') return createPlainMachineReadHttpResponseFixture(path, init);
        if (init?.method !== 'POST') return Response.json({ ok: true, pets: [] });
        writes.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true, pet: {
            accountPetId: 'account-moss', packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1, manifest, origin,
            spritesheetAssetRef: { assetId: 'asset-moss', mediaType: 'image/webp', digest: 'sha256:server', sizeBytes: 4 },
            digest: 'sha256:server', sizeBytes: 4, createdAt: 1, updatedAt: 1,
        } });
    }, handleExternalRequest: async url => {
        externalReads.push(url);
        throw new TypeError('Pet APIs do not allow browser CORS');
    } });
    onTestFinished(async () => {
        transport.petFetch = undefined;
        await standardCleanup();
        await fixture.dispose();
    });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_registry_browser_pets');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId: fixture.home.id, snapshot: { status: 'ready', features } });
    await fixture.hydrateAccountSettings();
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await publishMachineInventoryForTest(account.accountLifetime.scope, []);
    transport.calls.length = 0;
    const sourceIds = ['builtin:codex-pets', 'builtin:petdex', origin.sourceId];
    const sheets = {
        winter: 'https://codex-pets.net/assets/winter/spritesheet.webp',
        boba: 'https://assets.petdex.dev/boba/sprite.webp',
        moss: 'https://openpets.sh/api/pets/moss/spritesheet',
    };
    const sheetBytes = new Uint8Array([0, 127, 128, 255]);
    const downloads: string[] = [];
    const codexPet = { id: 'winter', displayName: 'Winter', description: 'A white cat', spritesheetUrl: sheets.winter };
    const daemon = createRegistryHostV1({ host: 'node', readSources: async () => listRegistrySourcesV1({
        record: { v: 2, sources: [], disabledSourceIds: [] }, pluginSources: [],
    }), http: {
        getText: async () => { throw new Error('Unexpected text request'); },
        getBytes: async url => { downloads.push(url); return { ok: true, fetchedAt: 1, value: sheetBytes }; },
        getJson: async url => {
            daemonReads.push(url);
            const address = new URL(url);
            const value = address.hostname === 'codex-pets.net' && address.pathname === '/api/pets'
                ? { pets: [codexPet], page: 1, total: 1, totalPages: 1 }
                : url === 'https://codex-pets.net/api/pets/winter' ? { pet: codexPet }
                : address.hostname === 'petdex.dev' && address.pathname === '/api/pets/search'
                    ? { pets: [{ slug: 'boba', displayName: 'Boba', description: 'A companion', spritesheetPath: sheets.boba }], nextCursor: null, total: 1 }
                : url === 'https://petdex.dev/api/manifest' ? { pets: [{ slug: 'boba', displayName: 'Boba', spritesheetUrl: sheets.boba,
                    petJsonUrl: 'https://assets.petdex.dev/boba/pet.json' }] }
                : url === 'https://assets.petdex.dev/boba/pet.json' ? { id: 'Boba Cat', displayName: 'Boba', description: 'A companion' }
                : address.hostname === 'openpets.sh' && address.pathname === '/api/pets'
                    ? { pets: [openPets], page: 1, pageSize: 24, total: 25, totalPages: 2 }
                : url === 'https://openpets.sh/api/pets/moss' ? { pet: openPets }
                : undefined;
            if (!value) throw new Error(`Unexpected pet request: ${url}`);
            return { ok: true, fetchedAt: 1, value };
        },
    } });
    // Machine RPC is a JSON boundary; the real daemon host, adapters and UI parser run beneath it.
    transport.petFetch = async request => JSON.parse(JSON.stringify(await daemon.fetchRequest(request)));
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    const host = await createUiRegistryHostV1(account, port, {});
    for (const query of [undefined, 'cat']) {
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list',
            { kind: 'pet', sourceIds, query })).pages.map(page => page.status.state))
            .toEqual(['needs_machine', 'needs_machine', 'needs_machine']);
    }
    await expect(host.readRegistryPet({ sourceId: sourceIds[0]!, itemId: 'winter' }))
        .rejects.toMatchObject({ status: { state: 'needs_machine' } });
    expect(transport.calls).toEqual([]);
    const machine = createHydratedPlainMachineFixture({ id: 'pet-registry-carrier', accountId: account.accountId,
        machine: { activeAt: Date.now() } });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    for (const query of [undefined, 'cat']) {
        for (const [index, sourceId] of sourceIds.entries()) {
            expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list',
                { kind: 'pet', sourceIds: [sourceId], query })).pages.flatMap(page => page.items.map(item => item.itemId)))
                .toEqual([['winter', 'boba', 'moss'][index]]);
        }
    }
    expect(daemonReads.filter(url => new URL(url).searchParams.get('q') === 'cat')).toHaveLength(3);
    for (const [sourceId, itemId, packageId] of [[sourceIds[0]!, 'winter', 'winter'], [sourceIds[1]!, 'boba', 'Boba Cat']]) {
        expect(await host.readRegistryPet({ sourceId: sourceId!, itemId: itemId! })).toMatchObject({
            manifest: { id: packageId }, spritesheetBytes: sheetBytes, mediaType: 'image/webp',
            origin: { kind: 'registry', sourceId, itemId },
        });
    }
    expect(downloads).toEqual([sheets.winter, sheets.boba]);
    expect(transport.calls.filter(call => call.payload.op === 'read').map(call => call.payload))
        .toEqual(sourceIds.slice(0, 2).map((sourceId, index) => ({ op: 'read', kind: 'pet', sourceId,
            itemId: index === 0 ? 'winter' : 'boba', petContent: true })));
    const { StorePetListingController } = await import('@/components/store/StorePetListingController');
    const listing = await renderScreen(<StorePetListingController size="page"
        reference={{ kind: 'registry', sourceId: origin.sourceId, itemId: openPets.id }} />);
    await waitForHomeGovernance(() => expect(listing.getTextContent()).toContain('Fixture artist · OpenPets'));
    await listing.pressByTestIdAsync('store.pet.listing:add');
    await waitForHomeGovernance(() => expect(writes).toEqual([expect.objectContaining({
        manifest, origin, spritesheet: expect.objectContaining({ data: 'AH+A/w==', sizeBytes: 4, mediaType: 'image/webp' }),
    })]));
    await waitForHomeGovernance(() => expect(listing.findByTestId('store.pet.listing:add')).toBeNull());
    expect(downloads).toEqual([sheets.winter, sheets.boba, sheets.moss]);
    expect(new Set(transport.calls.map(call => call.machineId))).toEqual(new Set([machine.id]));
    expect(externalReads).toEqual([]);
});

it('opens authenticated Open VSX theme faces through captured requester custody while public reads stay metadata-only', async () => {
    const machineId = 'private-theme-machine', installationId = 'private-theme-installation', homeIdentityId = 'srv_private_theme_home';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(19));
    const machineRow = { ...ExternalActionMachineBootstrapV1Schema.parse({ id: machineId, kind: 'persistent', active: true,
        installationId, revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
        access: { custodian: { accountId: 'theme-custodian', displayName: 'Custodian' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } }),
        installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
    const { runnerClaim: _runnerClaim, ...publishedThemeMachine } = machineRow;
    const themeSource: RegistrySourceV1 = { id: 'requester-private-themes', title: 'Private themes', enabled: true, addedAt: 0,
        token: { secretRef: 'happier:shared-secret:v1:requester-secret' },
        format: 'open-vsx', kinds: ['theme'], url: 'https://private-themes.example.test/api' };
    const themeManifest = { publisher: 'sample', name: 'palette', version: '1.0.0', contributes: { themes: [
        { label: 'Private Night', uiTheme: 'vs-dark', path: './themes/night.json' },
    ] } };
    const themeZip = new ZipWriter(new Uint8ArrayWriter());
    for (const [path, content] of Object.entries({ 'extension/package.json': themeManifest,
        'extension/themes/night.json': { colors: { 'editor.background': '#123456' } } })) {
        await themeZip.add(path, new Uint8ArrayReader(new TextEncoder().encode(JSON.stringify(content))), { useWebWorkers: false });
    }
    const themeBytes = await themeZip.close();
    const themeReads: string[] = [];
    // Remote HTTP is the boundary; source placement, requester sealing and the full registry adapter stay real.
    const daemonThemeHost = createRegistryHostV1({ host: 'node', sha256Bytes: bytes => digest('SHA-256', bytes), readSources: async () => listRegistrySourcesV1({
        record: { v: 2, sources: [themeSource], disabledSourceIds: [] }, pluginSources: [] }), http: {
        async getJson(url) { themeReads.push(url); return { ok: true, fetchedAt: 1, value: url.endsWith('/manifest.json')
            ? themeManifest : { namespace: 'sample', name: 'palette', version: '1.0.0', files: {
                manifest: 'https://private-themes.example.test/manifest.json', download: 'https://private-themes.example.test/package.vsix',
                sha256: 'https://private-themes.example.test/package.sha256' } } }; },
        async getBytes(url) { themeReads.push(url); return { ok: true, fetchedAt: 1, value: themeBytes }; },
        async getText(url) { themeReads.push(url); return { ok: true, fetchedAt: 1, value: bytesToHex(sha256(themeBytes)) }; },
    } });
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, sources: [themeSource], disabledSourceIds: [] } }] });
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://private-theme-home.example.test',
        accountId: 'theme-requester', serverIdentityId: homeIdentityId, currentAccount: true }], route: async request => {
        const catalogResponse = await catalog.handle(request.path, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (catalogResponse) return catalogResponse;
        if (request.path.startsWith(SAVED_SECRET_MATERIALS_PATH)) return requesterSecretMaterials(request.accountId!);
        if (request.path === '/v1/machines') return Response.json([machineRow]);
        if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body, id => id === machineId
            ? { ...createPlainMachineRowFixture({ id: machineId, accountId: 'theme-custodian' }), ...publishedThemeMachine } : null);
        if (!request.path.startsWith('/v1/actions/')) return undefined;
        expect(request.accountId).toBe('theme-requester');
        const body = request.body as Readonly<{ envelope: unknown; executionAuthorization?: unknown }>;
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body.envelope);
        const actionId = request.path.split('/')[3]!;
        expect(actionId).toBe('registries.items.read');
        if (request.path.endsWith('/execution-authorization')) return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'home-signed-theme-requester', installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: { accountId: request.accountId, authentication: { kind: 'account', tokenEpoch: 0 },
                serverIdentityId: homeIdentityId, machineId, installationId, custodianAccountId: 'theme-custodian', accountEncryptionMode: 'plain',
                actionId, requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
        }));
        expect(openExternalActionRequesterAccountContextV1({ authorization: body.executionAuthorization,
            purpose: { kind: 'external_action' }, machineId, installationId, serverIdentityId: homeIdentityId,
            installationXWing: installationXWingFixture(installation.secretKey) })).toMatchObject({ token: expect.any(String) });
        const result = await daemonThemeHost.execute('registries.items.read', envelope.input,
            envelope.registryThemeContent ? { themeContent: envelope.registryThemeContent } : undefined);
        return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } });
    } });
    onTestFinished(async () => { await standardCleanup(); await homes.dispose(); });
    setRuntimeFetch(async (input, init) => {
        if (String(input) === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return new Response(null, { status: 503 });
        // This registry answers only inside the computer's network.
        if (String(input).startsWith('https://private-themes.example.test/')) throw new TypeError('Network request failed');
        return homes.fetch(input, init);
    });
    await setServerProfileIdentityForUrl(homes.homes.home!.serverUrl, homeIdentityId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope({ serverId: account.serverId, accountId: account.accountId });
    storage.getState().applySettingsForScope({ serverId: account.serverId, accountId: account.accountId }, storage.getState().settings, 1);
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: machineId, activeAt: Date.now(), access: machineRow.access })]);
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    transport.calls.length = 0;
    const host = await createUiRegistryHostV1(account, port, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        externalActionTarget: { kind: 'machine', machineId } });
    expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await host.execute('registries.items.read',
        { kind: 'theme', sourceId: themeSource.id, itemId: 'sample/palette' })).item.payload).toMatchObject({ kind: 'theme', state: 'listing' });
    expect(themeReads).toHaveLength(2);
    themeReads.length = 0;
    const privateTheme = await host.readRegistryTheme({ sourceId: themeSource.id, itemId: 'sample/palette' });
    expect(privateTheme.item.payload.themes[0]).toMatchObject({ mode: 'dark', document: { profile: {
        assetAppearance: 'dark', overrides: { dark: { 'background.canvas': '#123456' } },
    } } });
    expect(themeReads).toHaveLength(4);
    expect(transport.calls).toEqual([]);
});

it.each([
    { name: 'the own computer and a newer shared one', own: true, role: 'use' as const },
    { name: 'only a shared computer', own: false, role: 'use' as const },
    { name: 'only a shared computer the person manages', own: false, role: 'manage' as const },
])('sends private registry work to nobody else\'s computer without a choice: $name', async ({ own, role }) => {
    const homeIdentityId = 'srv_registry_own_computers', accountId = 'registry-own-requester';
    const friendInstallation = installationKeyPairFixture(new Uint8Array(32).fill(23));
    const token = { secretRef: 'happier:shared-secret:v1:requester-secret' as const };
    const sources: RegistrySourceV1[] = [
        { id: 'own-private-git', title: 'Private Git', format: 'git', kinds: ['skill'], url: 'https://git.own.example.test/a/b.git', enabled: true, addedAt: 0, token },
        { id: 'own-public-git', title: 'Other Git', format: 'git', kinds: ['skill'], url: 'https://git.own.example.test/a/c.git', enabled: true, addedAt: 0 },
        { id: 'own-themes', title: 'Private themes', format: 'open-vsx', kinds: ['theme'], url: 'https://themes.own.example.test/api', enabled: true, addedAt: 0, token },
    ];
    const ownRow = createPlainMachineRowFixture({ id: 'own-computer', accountId,
        machine: createMachineFixture({ id: 'own-computer', createdAt: 1, activeAt: Date.now() }) });
    const friendRow = { ...createPlainMachineRowFixture({ id: 'friend-computer', accountId: 'friend',
        machine: createMachineFixture({ id: 'friend-computer', createdAt: 2, activeAt: Date.now(), installationId: 'friend-installation',
            access: { custodian: { accountId: 'friend', displayName: 'Friend' }, role, resourceMode: 'plain', accessState: 'ready' } }) }),
        installationMlDsa65PublicKey: encodeBase64(friendInstallation.publicKey, 'base64url') };
    const rows = own ? [friendRow, ownRow] : [friendRow];
    const asked: { machineId: string; actionId: string }[] = [];
    let friendGotSignIn = false;
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2, sources, disabledSourceIds: [] } }] });
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://registry-own-computers.example.test',
        accountId, serverIdentityId: homeIdentityId, currentAccount: true }], route: async request => {
        const catalogResponse = await catalog.handle(request.path, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (catalogResponse) return catalogResponse;
        if (request.path.startsWith(SAVED_SECRET_MATERIALS_PATH)) return requesterSecretMaterials(accountId);
        if (request.path === '/v1/machines') return Response.json(rows);
        if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body, id => rows.find(row => row.id === id) ?? null);
        if (!request.path.startsWith('/v1/actions/')) return undefined;
        // Another person's computer gets the envelope beside the sealed sign-in; an own one gets the envelope alone.
        const body = request.body as Readonly<{ envelope?: unknown; executionAuthorization?: unknown }>;
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body.envelope ?? body);
        const actionId = request.path.split('/')[3]!;
        const machineId = envelope.target.kind === 'machine' ? envelope.target.machineId : 'none';
        if (request.path.endsWith('/execution-authorization')) return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1, token: 'home-signed-own-computers', installationRecipient: installationRecipientAnswerFixture(friendInstallation, 'friend-installation'), binding: { accountId, authentication: { kind: 'account', tokenEpoch: 0 },
                serverIdentityId: homeIdentityId, machineId, installationId: 'friend-installation', custodianAccountId: 'friend', accountEncryptionMode: 'plain',
                ...(role === 'manage' ? { admittedMachineRole: role } : {}),
                actionId, requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
        }));
        asked.push({ machineId, actionId });
        if (machineId === 'friend-computer') {
            friendGotSignIn ||= Boolean(openExternalActionRequesterAccountContextV1({ authorization: body.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId, installationId: 'friend-installation', serverIdentityId: homeIdentityId,
                installationXWing: installationXWingFixture(friendInstallation.secretKey) })?.token);
        }
        const execution = actionId === 'registries.items.list' ? { ok: true, result: { pages: [{ sourceId: 'own-private-git',
            status: { state: 'ok', fetchedAt: 1 }, items: [], nextCursor: null }] } }
            : actionId === 'registries.updates.check' ? { ok: true, result: { checkedAt: 1, results: [] } }
                : { ok: false, errorCode: 'fixture_answer', error: 'fixture_answer' };
        return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId, execution }));
    } });
    onTestFinished(async () => { await standardCleanup(); await homes.dispose(); });
    setRuntimeFetch(async (input, init) => {
        if (String(input) === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return new Response(null, { status: 503 });
        if (new URL(String(input)).hostname.endsWith('own.example.test')) throw new TypeError('Network request failed');
        return homes.fetch(input, init);
    });
    await setServerProfileIdentityForUrl(homes.homes.home!.serverUrl, homeIdentityId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope({ serverId: account.serverId, accountId: account.accountId });
    storage.getState().applySettingsForScope({ serverId: account.serverId, accountId: account.accountId }, storage.getState().settings, 1);
    await publishMachineInventoryForTest(account.accountLifetime.scope, rows.map(row => createMachineFixture({
        id: row.id, createdAt: row.createdAt, activeAt: Date.now(), access: row.access, isShared: row.id === 'friend-computer' })));
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    transport.calls.length = 0;
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const host = await createUiRegistryHostV1(account, port, context);
    const settle = async (work: Promise<unknown>) => { await work.catch(() => undefined); };
    const list = async (from: typeof host) => REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await from.execute('registries.items.list',
        { kind: 'skill', sourceIds: ['own-private-git', 'own-public-git'], refresh: true })).pages.map(page => page.status.state);
    const reached = () => [...new Set([...asked.map(call => call.machineId), ...transport.calls.map(call => call.machineId)])];

    const states = await list(host);
    await settle(host.readRegistryTheme({ sourceId: 'own-themes', itemId: 'sample/palette' }));
    await settle(host.execute('registries.updates.check', {}));
    await settle(host.execute('registries.updates.check', { kind: 'plugin' }));
    await settle(host.execute('registries.sources.create', { url: 'https://github.com/requester/new-private', token }));
    expect({ reached: reached(), friendGotSignIn, states }).toEqual(own
        ? { reached: ['own-computer'], friendGotSignIn: false, states: ['ok', 'ok'] }
        : { reached: [], friendGotSignIn: false, states: ['needs_machine', 'needs_machine'] });
    if (own) expect(new Set(asked.map(call => call.actionId))).toEqual(new Set(
        ['registries.items.list', 'registries.items.read', 'registries.updates.check', 'registries.sources.create']));

    // A built-in public catalog the browser cannot read itself needs no sign-in: a shared computer reads it when no own one can.
    asked.length = 0; transport.calls.length = 0;
    const extensionId = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
    const publicPages = [];
    for (const [kind, sourceIds] of [['skill', ['builtin:skills-sh']], ['pet', ['builtin:codex-pets', 'builtin:petdex']]] as const) {
        publicPages.push(...REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list',
            { kind, sourceIds: [...sourceIds], refresh: true })).pages);
    }
    expect(publicPages.map(page => [page.sourceId, page.status.state])).toEqual(
        [['builtin:skills-sh', 'ok'], ['builtin:codex-pets', 'ok'], ['builtin:petdex', 'ok']]);
    const extension = { kind: 'browserExtension', sourceId: 'builtin:chrome-web-store', itemId: extensionId };
    // The cases of this test share one Account, and with it the items already read.
    invalidateUiRegistryItemMemoV1(account.accountLifetime.scope, extension, true);
    expect(await host.execute('registries.items.read', extension))
        .toMatchObject({ item: { summary: { title: 'Dark Reader' } } });
    const reader = own ? 'own-computer' : 'friend-computer';
    expect({ asked, friendGotSignIn }).toEqual({ asked: [], friendGotSignIn: false });
    expect(transport.calls.map(({ machineId, method, payload, authorization }) => ({ machineId, method, payload, authorization }))).toEqual([
        { op: 'list', kind: 'skill', sourceId: 'builtin:skills-sh' }, { op: 'list', kind: 'pet', sourceId: 'builtin:codex-pets' },
        { op: 'list', kind: 'pet', sourceId: 'builtin:petdex' },
        { op: 'read', ...extension },
    ].map(payload => ({ machineId: reader, method: 'daemon.registries.fetch', payload, authorization: undefined })));

    // A computer the person names is their yes, also when somebody else holds it.
    const chosen = await createUiRegistryHostV1(account, port, { ...context, externalActionTarget: { kind: 'machine', machineId: 'friend-computer' } });
    asked.length = 0; transport.calls.length = 0;
    expect(await list(chosen)).toEqual(['ok', 'ok']);
    expect(reached()).toEqual(['friend-computer']);
    expect(friendGotSignIn).toBe(true);
});

it('answers a filtered list and a corrected App from a private registry on the computer like the computer itself', async () => {
    const accountId = 'registry-filter-requester', serverIdentityId = 'srv_registry_filters', machineId = 'filter-computer';
    const token = { secretRef: 'happier:shared-secret:v1:requester-secret' as const };
    const pluginUrl = 'https://filters.example.test/plugins.json', appUrl = 'https://filters.example.test/apps.json';
    const pluginSourceId = deriveMarketplaceSourceId(pluginUrl);
    const sources: RegistrySourceV1[] = [
        { id: pluginSourceId, title: 'Team', format: 'happier-catalog', kinds: ['plugin'], url: pluginUrl, enabled: true, addedAt: 0, token },
        { id: deriveMarketplaceSourceId(appUrl), title: 'Team apps', format: 'happier-catalog', kinds: ['app'], url: appUrl, enabled: true, addedAt: 0, token },
    ];
    const listing = (name: string, contributions: string[]) => ({ pluginId: `acme.${name}`, publisher: { id: 'acme', displayName: 'Acme' },
        display: { title: name, description: name }, distribution: { kind: 'npm', registryOrigin: 'https://registry.npmjs.org', packageName: `@acme/${name}`,
            version: '1.0.0', integrity: `sha512-${'A'.repeat(86)}==` }, manifestDigest: `sha256:${'a'.repeat(64)}`,
        compatibility: { platforms: ['linux'] }, summary: { contributions, requiredHostAccess: [], optionalHostAccess: [], executableRealms: ['daemon'] },
        review: { status: 'unreviewed', reviewedAt: null }, categories: [], media: [], updatePolicy: 'allowed', links: {} });
    const app = { schemaVersion: 1, title: 'Web', compose: { document: 'services:\n  web:\n    image: nginx:1\n', services: ['web'], profiles: [] },
        variables: [], generatedSecrets: [], domains: [], volumes: [] };
    const values: Readonly<Record<string, unknown>> = {
        [pluginUrl]: { source: { id: pluginSourceId, title: 'Team', sourceUrl: pluginUrl, kind: 'user' }, freshness: { state: 'fresh', fetchedAtMs: 1 },
            entries: [listing('helper', ['botTemplates']), listing('tools', ['commands'])], diagnostics: [] },
        [appUrl]: { schemaVersion: 1, apps: [{ itemId: 'web', app }] },
    };
    const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };
    // Only the registry's HTTP answer is a stand-in; the computer runs the real registry host.
    const computer = createRegistryHostV1({ host: 'node', readSources: async () => listRegistrySourcesV1({
        record: { v: 2, sources, disabledSourceIds: [] }, pluginSources: [] }),
        http: { getText: unused, getBytes: unused, getJson: async url => ({ ok: true, fetchedAt: 1, value: values[url] }) } });
    const row = createPlainMachineRowFixture({ id: machineId, accountId, machine: createMachineFixture({ id: machineId, activeAt: Date.now() }) });
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2, sources, disabledSourceIds: [] } }] });
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://registry-filters.example.test',
        accountId, serverIdentityId, currentAccount: true }], route: async request => {
        const catalogResponse = await catalog.handle(request.path, { method: request.method, headers: request.headers });
        if (catalogResponse) return catalogResponse;
        if (request.path.startsWith(SAVED_SECRET_MATERIALS_PATH)) return requesterSecretMaterials(accountId);
        if (request.path === '/v1/machines') return Response.json([row]);
        if (request.path === '/v1/machines/read-batch') return createMachineReadBatchResponseFixture(request.body, id => id === machineId ? row : null);
        if (!request.path.startsWith('/v1/actions/')) return undefined;
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
        const actionId = request.path.split('/')[3]!;
        if (actionId !== 'registries.items.list' && actionId !== 'registries.items.read') throw new Error(`Unexpected Action ${actionId}`);
        return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId,
            execution: { ok: true, result: await computer.execute(actionId, envelope.input) } }));
    } });
    onTestFinished(async () => { await standardCleanup(); await homes.dispose(); });
    setRuntimeFetch(async (input, init) => {
        if (new URL(String(input)).hostname === 'filters.example.test') throw new TypeError('Network request failed');
        return homes.fetch(input, init);
    });
    await setServerProfileIdentityForUrl(homes.homes.home!.serverUrl, serverIdentityId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope({ serverId: account.serverId, accountId: account.accountId });
    storage.getState().applySettingsForScope({ serverId: account.serverId, accountId: account.accountId }, storage.getState().settings, 1);
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: machineId, activeAt: Date.now(), ...heldBy(accountId) })]);
    const host = await createUiRegistryHostV1(account, createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!,
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });

    const bots = { kind: 'plugin', sourceIds: [pluginSourceId], contributionFamily: 'botTemplates' };
    const local = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await computer.execute('registries.items.list', bots));
    expect(local.pages[0]?.items.map(item => item.itemId)).toEqual(['acme.helper']);
    expect(await host.execute('registries.items.list', bots)).toEqual({ pages: [{ ...local.pages[0], machineId }] });

    const operand = { kind: 'app', sourceId: sources[1]!.id, itemId: 'web' };
    const version = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await computer.execute('registries.items.read', operand)).item.summary.version;
    const corrected = { ...operand, version, appMappingCorrection: { document: JSON.stringify({ ...app, title: 'Reviewed web' }) } };
    const reviewed = await computer.execute('registries.items.read', corrected);
    expect(reviewed).toMatchObject({ item: { payload: { state: 'ready', app: { title: 'Reviewed web' } } } });
    expect(await host.execute('registries.items.read', corrected)).toEqual(reviewed);
});

it.each(['anonymous refusal', 'browser transport failure'])('previews a requester-only GitHub Skill through the installed Action carrier after %s', async failure => {
    const browserFailure = failure === 'browser transport failure';
    transport.platform = 'web';
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(41));
    const serverIdentityId = 'srv_registry_preview_home';
    const accountId = 'registry-preview-requester';
    const machineId = 'registry-preview-shared-machine';
    const installationId = 'registry-preview-installation';
    const target = { kind: 'machine', machineId } as const;
    const source: RegistrySourceV1 = { id: 'requester-preview', title: 'Requester preview', format: 'git',
        kinds: ['skill'], url: 'https://github.com/requester/connected', enabled: true, addedAt: 0 };
    const input = { dryRun: true, source: { kind: 'registry', sourceId: source.id, itemId: 'private-skill', version: 'a'.repeat(40) } };
    const fixture = createPromptRegistrySkillFixture({ sourceId: source.id, itemId: 'private-skill', title: 'Private skill',
        files: [{ path: 'SKILL.md', content: '---\nname: private-skill\n---\nPrivate instructions' }] });
    const preview = { path: 'private-skill', name: 'private-skill', description: null,
        files: fixture.files.map(file => ({ ...file, contentKind: 'utf8' as const })),
        trust: 'text_only', cost: { bodyTokens: 2, descriptionTokens: 0 },
        provenance: { kind: 'registry', registry: { sourceId: source.id, sourceUrl: source.url, itemId: 'private-skill',
            format: source.format, ref: fixture.item.payload.skill.ref, importedAt: 1 } } };
    const executions: string[] = [];
    let directFetches = 0;
    const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: 'registry-preview-custodian' }),
        installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
        access: { custodian: { accountId: 'registry-preview-custodian', displayName: 'Custodian' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } };
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, sources: [source], disabledSourceIds: [] } }] });
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://registry-preview-requester.example.test',
        accountId, serverIdentityId, currentAccount: true }], route: async request => {
        const catalogResponse = await catalog.handle(request.path, { method: request.method, headers: request.headers });
        if (catalogResponse) return catalogResponse;
        if (request.path === '/v1/machines') return Response.json([row]);
        if (request.path === '/v1/machines/read-batch' && request.method === 'POST') {
            return createMachineReadBatchResponseFixture(request.body, id => id === machineId ? row : null);
        }
        if (!request.path.startsWith('/v1/actions/')) return undefined;
        expect(request.accountId).toBe(accountId);
        const body = request.body as Readonly<{ envelope: unknown; executionAuthorization?: unknown }>;
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body.envelope);
        const actionId = request.path.split('/')[3]!;
        expect(envelope.target).toEqual(target);
        if (actionId === 'skills.install') expect(envelope.input).toMatchObject(input);
        if (request.path.endsWith('/execution-authorization')) {
            return Response.json(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-registry-preview', installationRecipient: installationRecipientAnswerFixture(installation, installationId), binding: {
                accountId, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId, machineId, installationId,
                custodianAccountId: 'registry-preview-custodian', accountEncryptionMode: 'plain', admittedMachineRole: 'manage',
                actionId, requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } }));
        }
        expect(openExternalActionRequesterAccountContextV1({ authorization: body.executionAuthorization,
            purpose: { kind: 'external_action' }, machineId, installationId, serverIdentityId,
            installationXWing: installationXWingFixture(installation.secretKey) })).toMatchObject({ token: expect.any(String) });
        executions.push(actionId);
        const execution = actionId === 'registries.items.list' ? { ok: true, result: { pages: [{ sourceId: source.id,
            status: { state: 'ok', fetchedAt: 1 }, items: [fixture.item.summary], nextCursor: null }] } }
            : actionId === 'registries.items.read' ? { ok: true, result: { item: fixture.item } }
            : browserFailure ? { ok: true, result: SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse({ items: [preview] }) }
                : { ok: false, errorCode: 'github_account_required', error: 'github_account_required' };
        return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId, execution }));
    } });
    onTestFinished(async () => { await standardCleanup(); await homes.dispose(); });
    setRuntimeFetch(async (request, init) => {
        if (new URL(String(request)).origin !== 'https://api.github.com') return homes.fetch(request, init);
        directFetches++;
        if (browserFailure) throw new TypeError('Fixture browser could not reach GitHub');
        return new Response('', { status: 404 });
    });
    await setServerProfileIdentityForUrl(homes.homes.home!.serverUrl, serverIdentityId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope({ serverId: account.serverId, accountId: account.accountId });
    storage.getState().applySettingsForScope({ serverId: account.serverId, accountId: account.accountId }, storage.getState().settings, 1);
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: machineId, activeAt: Date.now() })]);
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    const context = { surface: 'ui', authority: 'present_user', serverId: account.serverId, externalActionTarget: target } as const;
    if (browserFailure) {
        const result = await executor.execute('skills.install', input, context);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { items: [preview] } });
        expect(directFetches).toBe(1);
        expect(executions).toEqual(['skills.install']);
        return;
    }
    expect(await executor.execute('registries.items.list', { kind: 'skill', sourceIds: [source.id] }, context)).toMatchObject({
        ok: true, result: { pages: [{ sourceId: source.id, status: { state: 'ok' }, items: [fixture.item.summary] }] },
    });
    expect(await executor.execute('registries.items.read', { kind: 'skill', sourceId: source.id, itemId: 'private-skill',
        version: input.source.version }, context)).toMatchObject({ ok: true, result: { item: fixture.item } });
    expect(await executor.execute('skills.install', input, context)).toMatchObject({ ok: false, errorCode: 'github_account_required' });
    expect(executions).toEqual(['registries.items.list', 'registries.items.read', 'skills.install']);
});

it('reviews and applies a four-file HTTPS Git Skill update on its computer when the export cannot fit', async () => {
    const source: RegistrySourceV1 = { id: 'large-git-skill', title: 'Large Git Skill', format: 'git',
        kinds: ['skill'], url: 'https://git.example.test/teams/skills.git', enabled: true, addedAt: 0 };
    const accountId = 'large-skill-account', serverIdentityId = 'srv_large_skill', machineId = 'large-skill-machine';
    const itemId = 'review', commit = 'a'.repeat(40);
    const fixture = createPromptRegistrySkillFixture({ sourceId: source.id, itemId, title: 'Review', files: [
        { path: 'SKILL.md', content: '---\nname: review\n---\nReview instructions' },
        { path: 'references/large.txt', content: 'a'.repeat(5_550_000) },
        { path: 'references/nested/update.txt', content: 'updated' },
        { path: 'scripts/review.sh', content: '#!/bin/sh\n', unixMode: 0o755 },
    ] });
    const latest = { ...fixture.item.payload.skill.ref, repo: source.url };
    const item = { ...fixture.item, payload: { ...fixture.item.payload, skill: { ...fixture.item.payload.skill, ref: latest } } };
    expect(Buffer.byteLength(JSON.stringify(fixture.files))).toBeGreaterThan(2_500_000);
    const exports: unknown[] = [];
    transport.rejectRegistryExport = payload => {
        exports.push(payload);
        return { success: false, error: 'too_large', ...(exports.length > 1 ? { code: 'too_large' } : {}) };
    };
    transport.skillRead = item;

    const features = createRootLayoutFeaturesResponse();
    for (const id of ['machines.transfer', 'machines.transfer.directPeer', 'machines.peerMediation'] as const) {
        expect(tryWriteServerEnabledBitInPlace(features, id, true)).toBe(true);
    }
    const machine = createMachineFixture({ id: machineId, kind: 'persistent', activeAt: Date.now(), ...heldBy(accountId),
        daemonState: { status: 'running', transfer: { supported: { import: true, export: true },
            listenerClasses: { loopback_http: { enabled: true, configured: true, active: true },
                tailscale_serve_https: { enabled: false, configured: false, active: false } },
            lifecycle: { mode: 'lazy_idle_shutdown', version: 1 } } } });
    const row = createPlainMachineRowFixture({ id: machineId, accountId, machine });
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'plain' });
    const catalog = createPromptLibraryCatalogBoundary({ records: [
        { key: 'registry-sources', value: { v: 2, sources: [source], disabledSourceIds: [] } },
    ] });
    const skillActions = ['skills.updates.diff', 'skills.updates.apply'] as const;
    let remote: ((action: typeof skillActions[number], input: unknown) => Promise<ActionExecuteResult>) | undefined;
    const executions: unknown[] = [];
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://large-git-skill.example.test',
        accountId, serverIdentityId, currentAccount: true }], route: async request => {
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
            return Response.json({ ...features, capabilities: { ...features.capabilities, serverIdentity: { serverIdentityId } } });
        }
        if (request.path === '/v1/machines') return Response.json([row]);
        if (request.path === '/v1/machines/read-batch' && request.method === 'POST') {
            return createMachineReadBatchResponseFixture(request.body, id => id === machineId ? row : null);
        }
        const actionId = skillActions.find(action => request.path === `/v1/actions/${action}`);
        if (actionId) {
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
            executions.push({ actionId, input: envelope.input, accountId: request.accountId, target: envelope.target });
            if (!remote) throw new Error('Skills on the computer must be ready');
            const execution = await remote(actionId, envelope.input).catch((error: unknown) => {
                expect.soft(error instanceof Error ? error.message.slice(0, 400) : String(error), actionId).toBeUndefined();
                throw error;
            });
            return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId, execution }));
        }
        const init = { method: request.method, headers: request.headers, body: JSON.stringify(request.body) };
        return await catalog.handle(request.path, init) ?? await artifacts.handle(request.path, init) ?? undefined;
    } });
    onTestFinished(async () => {
        transport.rejectRegistryExport = undefined; transport.skillRead = undefined;
        await standardCleanup(); await homes.dispose();
    });
    const { Modal } = await import('@/modal');
    const confirmation = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    onTestFinished(() => confirmation.mockRestore());
    await setServerProfileIdentityForUrl(homes.homes.home!.serverUrl, serverIdentityId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope({ serverId: account.serverId, accountId });
    storage.getState().applySettingsForScope({ serverId: account.serverId, accountId }, storage.getState().settings, 1);
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    const store = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account);
    const provenance = { kind: 'registry' as const, registry: { sourceId: source.id, itemId, format: source.format,
        sourceUrl: source.url, importedAt: 0, ref: { ...latest, commit: 'b'.repeat(40) } } };
    const created = await store.create!({ header: PromptBundleArtifactHeaderV1Schema.parse({
        v: 1, kind: 'prompt_bundle.v2', title: 'Review', bundleSchemaId: 'skills.skill_md_v1',
        skillLock: { updatePolicy: 'manual', upstream: { state: 'update_available', latest }, provenance },
    }), body: JSON.stringify(PromptBundleBodyV1Schema.parse({ v: 1, createdAtMs: 0, updatedAtMs: 0,
        entries: [fixture.files[0]].map(file => ({ ...file, contentKind: 'utf8' })) })) });
    if (typeof created === 'string') throw new Error('Expected the saved revision');
    const skillId = created.artifactId;
    onTestFinished(() => storage.getState().deleteArtifact(skillId));
    const expectedRevision = encodeSkillRevisionV1(created.revision);
    const { createSkillActionExecuteV1 } = await import('@happier-dev/protocol/prompts/library/skills/skillActionOperations');
    if (!store.organization) throw new Error('Expected Account catalog');
    const computer = createSkillActionExecuteV1({ store, skillRules: {
        ...store.organization, listSkills: async () => [],
        ruleWriteContext: () => ({ nowMs: Date.now(), newId: () => 'large-skill-rule' }),
    }, includeInSession: async () => { throw new Error('Unexpected Session inclusion'); },
        randomId: () => 'large-skill-operation',
        readRegistryItem: async pointer => {
            expect(pointer).toEqual({ sourceId: source.id, itemId, version: commit });
            return item;
        },
        fetchRegistrySkillFiles: async pointer => {
            expect(pointer).toEqual({ sourceId: source.id, itemId, version: commit });
            return fixture.files.map(file => ({ path: file.path, unixMode: file.unixMode, bytes: Buffer.from(file.contentBase64, 'base64') }));
        },
    });
    const refusal = { ok: false as const, errorCode: 'auth_failed', error: 'auth_failed',
        details: { registryStatus: { state: 'auth_failed' } } };
    let refuse = false;
    remote = async (actionId, input) => {
        if (refuse) return refusal;
        const output = await computer(actionId, input, { surface: 'ui' });
        if (output && typeof output === 'object' && 'ok' in output && output.ok === false) {
            return { ok: false, errorCode: String('code' in output ? output.code : 'fixture_action_failed'), error: 'fixture_action_failed' };
        }
        return { ok: true, result: output };
    };
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    const context = { surface: 'ui', authority: 'present_user', serverId: account.serverId } as const;
    const diff = { skillId };
    const apply = { skillId, expectedRevision, choices: { 'references/large.txt': 'theirs', 'references/nested/update.txt': 'theirs', 'scripts/review.sh': 'theirs' } };
    const reviewed = await executor.execute('skills.updates.diff', diff, context);
    expect.soft(reviewed, reviewed.ok ? undefined : JSON.stringify(reviewed)).toMatchObject({
        ok: true, result: { revision: expectedRevision, files: expect.arrayContaining([
            expect.objectContaining({ path: 'references/nested/update.txt', changed: true }),
        ]) },
    });
    refuse = true;
    expect.soft(await executor.execute('skills.updates.diff', diff, context)).toMatchObject(refusal);
    refuse = false;
    const applied = await executor.execute('skills.updates.apply', apply, context);
    expect.soft(applied, applied.ok ? undefined : JSON.stringify(applied)).toMatchObject({
        ok: true, result: { provenance: { registry: { ref: latest } } },
    });
    const target = { kind: 'machine', machineId };
    expect.soft(executions).toEqual([
        { actionId: 'skills.updates.diff', input: diff, accountId, target },
        { actionId: 'skills.updates.diff', input: diff, accountId, target },
        { actionId: 'skills.updates.apply', input: apply, accountId, target },
    ]);
    const saved = PromptBundleBodyV1Schema.parse(JSON.parse(artifacts.readPlainBody(skillId)!));
    expect.soft(saved.entries).toEqual(fixture.files.map(file => expect.objectContaining(file)));
    const exportRequest = { t: 'prompt_registry_download_v1', kind: 'skill', sourceId: source.id, itemId, version: commit };
    expect(exports).toEqual([exportRequest, exportRequest, exportRequest]);
});

it('previews a public configured GitHub Skill without a Machine', async () => {
    const source: RegistrySourceV1 = { id: 'public-configured-github', title: 'Public GitHub Skill', format: 'git',
        kinds: ['skill'], url: 'https://github.com/account/public', enabled: true, addedAt: 0 };
    const commit = '1'.repeat(40);
    const fixture = createPromptRegistrySkillFixture({ sourceId: source.id, itemId: 'review', title: 'review',
        files: [{ path: 'SKILL.md', content: '---\nname: review\n---\nPublic instructions' }] });
    if (fixture.item.payload.kind !== 'skill') throw new Error('Expected canonical Skill fixture');
    const skill = fixture.item.payload.skill;
    const home = await createPlainPromptLibraryCatalogHomeFixture('https://registry-public-no-machine.test', {
        key: 'registry-sources', value: { v: 2, sources: [source], disabledSourceIds: [] },
    }, 'updated', { handleExternalRequest: async request => {
        const url = new URL(String(request));
        if (url.pathname === `/repos/account/public/git/trees/${commit}`) {
            return Response.json({ sha: '2'.repeat(40), tree: [
                { path: 'review', type: 'tree', mode: '040000', sha: skill.ref.treeSha },
                ...skill.files.map(file => ({ path: `review/${file.path}`, type: 'blob', mode: '100644', sha: file.blobSha, size: file.size })),
            ] });
        }
        if (url.pathname === `/account/public/${commit}/review/SKILL.md`) return new Response(skill.skillMarkdown);
        throw new Error(`Unexpected external registry request: ${url}`);
    } });
    onTestFinished(async () => { await standardCleanup(); await home.dispose(); });
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const result = await createDefaultActionExecutor().execute('skills.install', {
        dryRun: true, source: { kind: 'registry', sourceId: source.id, itemId: 'review', version: commit },
    }, { surface: 'ui', authority: 'present_user', serverId: home.home.id });
    expect(result).toMatchObject({ ok: true, result: { items: [{ name: 'review', files: [{ path: 'SKILL.md' }] }] } });
});


it('refreshes daemon-created sources in the UI and reads private GitHub sources through the captured requester Account',
    () => exerciseRequesterRegistry(false));

it('routes copy summaries and mounted Bot recovery through the captured requester and selected supplier',
    () => exerciseRequesterRegistry(true));

async function exerciseRequesterRegistry(checkCopyUpdates: boolean) {
    let phase = 'prepare requester Home';
    let listState: Readonly<{ loading: boolean; error: string | null; count: number }> | undefined;
    onTestFailed(() => console.error('FIX50 composed phase:', phase, listState));
    // The shared admission presenter is a UI boundary; accept so writes reach the requester transport.
    const { Modal } = await import('@/modal');
    const confirmation = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    onTestFinished(() => confirmation.mockRestore());
    let upstreamFails = false;
    let allUpstreamsFail = false;
    const checkedSources: RegistryRemoteSourceDescriptorV1[] = ['healthy', '403', '429', 'unreachable'].map(id => ({
        id, title: id, format: 'git', kinds: ['skill'], url: `https://github.com/fixture/${id}`,
        enabled: true, addedAt: 0, origin: { kind: 'user' }, removable: true,
    }));
    const produceCheck = async () => {
        const http = createUiRegistryHttpV1(async url => {
            const path = String(url);
            if (allUpstreamsFail) throw new TypeError('offline');
            if (upstreamFails && path.includes('/403/')) return new Response('', { status: 403 });
            if (upstreamFails && path.includes('/429/')) return new Response('', { status: 429 });
            if (upstreamFails && path.includes('/unreachable/')) throw new TypeError('offline');
            return Response.json({ sha: '1'.repeat(40) });
        });
        const upstream = await checkRegistryUpstreamV1({ http }, { sources: checkedSources, items: checkedSources.map(source => ({
            key: source.id, provenance: { sourceId: source.id, sourceUrl: source.url, format: source.format, itemId: 'review', importedAt: 0,
                ref: { kind: 'gitTree' as const, repo: source.url, path: 'review', commit: '1'.repeat(40), treeSha: '2'.repeat(40) } },
        })) });
        return REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse({ checkedAt: upstreamFails ? 20 : 10,
            results: checkedSources.map(source => ({ kind: 'skill', key: source.id, upstream: upstream.get(source.id),
                ...(upstream.get(source.id)?.state === 'unchecked' ? { sourceId: source.id, sourceTitle: source.title } : {}) })) });
    };
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(19));
    const machineId = 'shared-registry-machine';
    const unrelatedId = 'unrelated-copy-machine';
    const unrelatedInstallationId = 'unrelated-copy-installation';
    const unrelatedInstallation = installationKeyPairFixture(new Uint8Array(32).fill(20));
    let unrelatedVisible = false;
    let unrelatedMachineForRead: ReturnType<typeof createMachineFixture> | undefined;
    const updateCarriers: string[] = [];
    const packagePluginId = 'com.acme.requester-apps';
    const packageSourceId = `${packagePluginId}/apps`;
    const copyPluginId = 'com.acme.requester-copies';
    const copyOccurrenceId = 'requester-copies:1';
    const copySourceId = `${copyPluginId}/copies`;
    const copySource = { id: copySourceId, title: 'Workflow copies', format: 'happier-catalog', kinds: ['workflow'],
        enabled: true, addedAt: 0, removable: false,
        packageContent: { pluginId: copyPluginId, pluginVersion: '1.0.0', occurrenceId: copyOccurrenceId, path: 'resources/copies.json' },
        origin: { kind: 'plugin', pluginId: copyPluginId, localId: 'copies', suppliers: [machineId] },
    } satisfies import('@happier-dev/protocol/registries').RegistrySourceDescriptorV1;
    const botCopySourceId = 'requester-store-bots';
    const botCopyRecord = { id: botCopySourceId, title: 'Bot copies', format: 'happier-catalog', kinds: ['botTemplate'],
        url: 'https://requester-store.example/v1/community-index/catalog.json', enabled: true, addedAt: 0,
        token: { secretRef: 'happier:shared-secret:v1:requester-secret' },
    } satisfies RegistrySourceV1;
    const botCopySource = listRegistrySourcesV1({ record: { v: 2, sources: [botCopyRecord], disabledSourceIds: [] }, pluginSources: [] })
        .find(source => source.id === botCopySourceId)!;
    const copyReads: string[] = [];
    let refuseCopy = false;
    const nodeCopies = createRegistryHostV1({ host: 'node', readSources: async () => [copySource, botCopySource],
        packageContent: { async read(selected) {
            expect(selected.id).toBe(copySourceId); copyReads.push('resources/copies.json');
            return { fetchedAt: 1, text: JSON.stringify({ v: 1, kind: 'happier-catalog', items: [{ summary: {
                sourceId: copySourceId, kind: 'workflow', itemId: 'same-id', title: 'Requester workflow', version: '2',
            } }] }) };
        } }, http: { async postJson(url, body, options) {
            expect(options?.source?.token).toEqual(botCopyRecord.token);
            copyReads.push(url);
            expect(url).toBe('https://requester-store.example/v1/community-index/listings/updates');
            expect(body).toEqual({ slugs: ['garden-bot'] });
            return { ok: true, fetchedAt: 1, value: {
                listings: [{ slug: 'garden-bot', status: 'live', kind: 'botTemplate', version: '9' }],
            } };
        }, async getJson() { throw new Error('No listing detail demand'); }, async getText() { throw new Error('No body demand'); }, async getBytes() { throw new Error('No body demand'); } },
    });
    const installationId = 'shared-registry-installation';
    // Each variant owns its Account and Home so the shared read caches cannot carry the first run into the second.
    const variant = checkCopyUpdates ? 'copies' : 'sources';
    const requesterAccountId = `registry-requester-${variant}`;
    const homeIdentityId = `srv_registry_requester_home_${variant}`;
    const machineRow = { ...ExternalActionMachineBootstrapV1Schema.parse({ id: machineId, kind: 'persistent', active: true,
        installationId, revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
        ...heldBy(requesterAccountId) }),
        installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') };
    const unrelatedMachineRow = { ...machineRow, id: unrelatedId, installationId: unrelatedInstallationId,
        installationMlDsa65PublicKey: encodeBase64(unrelatedInstallation.publicKey, 'base64url') };
    const absentCopies = createRegistryHostV1({ host: 'node', readSources: async () => [], http: {
        async getJson() { throw new Error('A has no selected source'); },
        async getText() { throw new Error('A has no selected source'); },
        async getBytes() { throw new Error('A has no selected source'); },
    } });
    const source: RegistrySourceV1 = { id: 'private-requester-source', title: 'Private requester source', format: 'git',
        kinds: ['skill'], url: 'https://github.com/requester/private', enabled: true, addedAt: 0,
        token: { secretRef: 'happier:shared-secret:v1:requester-secret' } };
    const addedSource: RegistrySourceV1 = { ...source, id: 'daemon-created-source', title: 'New private source',
        url: 'https://github.com/requester/new-private' };
    const botSource: RegistrySourceV1 = { id: 'requester-bots', title: 'Requester Bots', format: 'happier-npm', kinds: ['plugin'],
        url: 'https://registry.example.test', enabled: true, addedAt: 0 };
    const botPointer = { sourceId: botSource.id, itemId: '@requester/helper', version: '1.0.0' };
    const botRelease = { v: 1, version: '2.0.0', releasedAtMs: 1, changelog: '', content: {
        v: 1, identity: { name: 'Requester helper', description: '' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Requester helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Requester helper', instructions: roleInstructionsFromTextV1('Help privately.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
        memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] },
    } };
    const actionCalls: string[] = [];
    let appRevision = 3, appReadable = true, appUpstreamReads = 0, appAdmissionReads = 0;
    const appEnvironment = createDeploymentEnvironmentHeaderV1({ id: 'template-environment', serverId: homeIdentityId,
        controllerMachineId: machineId });
    let appContentBodyVersion = appEnvironment.contentBodyVersion;
    let appMetadataReads = 0;
    const appSource = listRegistrySourcesV1({ record: { v: 2, sources: [], disabledSourceIds: [] }, pluginSources: [] })
        .find(source => source.format === 'happier-catalog' && source.kinds.includes('app'))!;
    const appHttp = createUiRegistryHttpV1(async () => {
        appUpstreamReads++;
        return Response.json({ schemaVersion: 1, apps: [{ itemId: 'web', app: { schemaVersion: 1, title: 'Web',
            compose: { document: 'services:\n  web:\n    image: nginx:1\n', services: ['web'], profiles: [] },
            variables: [], generatedSecrets: [], domains: [], volumes: [] } }] });
    });
    const appItem = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await createRegistryHostV1({
        host: 'node', http: appHttp, readSources: async () => [appSource],
    }).execute('registries.items.read', { kind: 'app', sourceId: appSource.id, itemId: 'web' })).item;
    if (appItem.payload.kind !== 'app') throw new Error('Expected selected app');
    const appRef = { sourceId: appSource.id, itemId: 'web', version: appItem.summary.version!, ref: appItem.payload.ref };
    let currentAppRef = appRef;
    appUpstreamReads = 0;
    let remoteExecution: ActionExecuteResult | null = null;
    let afterRemoteAck: (() => void) | undefined;
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => requesterAccountId, encryptionMode: 'plain' });
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, sources: [source, botSource, botCopyRecord], disabledSourceIds: [] } }] });
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: `https://registry-requester-${variant}.example.test`,
        accountId: requesterAccountId, serverIdentityId: homeIdentityId, currentAccount: true }], route: async request => {
        const artifactResponse = artifacts.handle(request.path, { method: request.method,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (artifactResponse) return await artifactResponse;
        const catalogResponse = await catalog.handle(request.path, { method: request.method, headers: request.headers,
            ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
        if (catalogResponse) return catalogResponse;
        if (request.path.startsWith(SAVED_SECRET_MATERIALS_PATH)) return requesterSecretMaterials(requesterAccountId);
        if (request.path === `/v1/deployments/environments/${appEnvironment.id}`) {
            appMetadataReads++;
            return Response.json(appReadable
                ? { ok: true, environment: { ...appEnvironment, revision: appRevision, contentBodyVersion: appContentBodyVersion }, targetLinks: [] }
                : { ok: false, error: 'deployment_access_denied' });
        }
        if (request.path === '/v1/machines') return Response.json(unrelatedVisible ? [unrelatedMachineRow, machineRow] : [machineRow]);
        if (request.path === '/v1/machines/read-batch' && request.method === 'POST') {
            // The batched read publishes the stored row; its bootstrap fields keep the installation identity.
            const { runnerClaim: _bootstrapOnly, ...publishedFields } = machineRow;
            const { runnerClaim: _unrelatedBootstrapOnly, ...unrelatedPublishedFields } = unrelatedMachineRow;
            return createMachineReadBatchResponseFixture(request.body, id => id === machineId
                ? { ...createPlainMachineRowFixture({ id: machineId, accountId: requesterAccountId }), ...publishedFields }
                : id === unrelatedId && unrelatedVisible
                    ? { ...createPlainMachineRowFixture({ id: unrelatedId, accountId: requesterAccountId, machine: unrelatedMachineForRead }), ...unrelatedPublishedFields } : null);
        }
        if (!request.path.startsWith('/v1/actions/')) return undefined;
        expect(request.accountId).toBe(requesterAccountId);
        // The requester's own computer has its Account already: the envelope travels alone, without a sealed sign-in.
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
        const actionId = request.path.split('/')[3]!;
        if (envelope.target.kind !== 'machine') throw new Error('Registry fixture addresses a Machine');
        const addressedMachineId = envelope.target.machineId;
        actionCalls.push(actionId);
        if (actionId === 'registries.updates.check') updateCarriers.push(addressedMachineId);
        if (actionId === 'template.preview') {
            expect(envelope.input).toEqual({ source: { kind: 'plugin', registryItem: botPointer, contributionId: 'helper' } });
            return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: {
                source: { kind: 'plugin', registryItem: botPointer, contributionId: 'helper' }, release: botRelease,
            } } });
        }
        if (actionId === 'registries.sources.create') {
            // The remote process is the boundary: commit its row through the same Home CAS protocol,
            // without sending a socket echo. The UI must revalidate on the acknowledged Action alone.
            const record = catalog.read('registry-sources');
            if (record.key !== 'registry-sources') throw new Error('Expected registry row');
            const written = await catalog.handle('/v1/account/entity-rows/prompt-library/registry-sources', {
                method: 'POST', body: JSON.stringify({ expectedRevision: catalog.revision('registry-sources'),
                    content: { t: 'plain', v: { ...record, value: { ...record.value, sources: [...record.value.sources, addedSource] } } } }),
            });
            expect(await written?.json()).toMatchObject({ status: 'updated' });
            const output = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.create'].parse({ existing: false,
                source: listRegistrySourcesV1({ record: { ...record.value, sources: [addedSource] }, pluginSources: [] })
                    .find(candidate => candidate.id === addedSource.id) });
            return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result: output } });
        }
        if (actionId.startsWith('skills.') || actionId === 'prompt_registry.install') {
            const response = ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId, requestId: envelope.requestId,
                execution: remoteExecution ?? { ok: false, errorCode: 'origin_probe_refused', error: 'origin_probe_refused' } });
            afterRemoteAck?.();
            return Response.json(response);
        }
        if (actionId === 'registries.updates.check' && envelope.input !== null
            && typeof envelope.input === 'object' && 'source' in envelope.input) {
            const copyHost = addressedMachineId === unrelatedId ? absentCopies : nodeCopies;
            const execution = refuseCopy ? { ok: false, errorCode: 'permission_denied', error: 'foreign requester refused' }
                : { ok: true, result: await copyHost.execute(actionId, envelope.input) };
            return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution });
        }
        const appDemand = actionId === 'registries.updates.check' && envelope.input !== null
            && typeof envelope.input === 'object' && 'kind' in envelope.input && envelope.input.kind === 'app';
        const appInput = appDemand ? REGISTRY_ACTION_INPUT_SCHEMAS_V1['registries.updates.check'].parse(envelope.input) : null;
        const result = appInput && 'environments' in appInput ? await checkRegistryAppUpdatesV1({ http: appHttp }, {
            environments: appInput.environments,
            readEnvironment: async id => {
                appAdmissionReads++;
                if (!appReadable) throw new RegistryFetchErrorV1({ state: 'auth_failed' });
                return { environment: { id, revision: appRevision }, content: { template: { templateRef: currentAppRef } } };
            },
            readSources: async () => [appSource],
        }) : actionId === 'registries.updates.check' ? await produceCheck()
            : actionId === 'registries.items.list' ? { pages: [source.id, packageSourceId].map(sourceId => ({ sourceId,
                status: { state: 'ok', fetchedAt: 1 }, items: [], nextCursor: null })) }
            : { item: { summary: { sourceId: source.id, kind: 'skill', itemId: 'private-skill', title: 'Requester skill', version: '1'.repeat(40) },
                payload: { kind: 'skill', skill: { ref: { kind: 'gitTree', repo: source.url, path: '', commit: '1'.repeat(40), treeSha: '2'.repeat(40) },
                    skillMarkdown: '---\nname: requester-skill\n---\nPrivate content', files: [] } }, fetchedAt: 1 } };
        return Response.json({ v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } });
    } });
    onTestFinished(() => homes.dispose());
    setRuntimeFetch(async (input, init) => {
        const url = String(input);
        if (url === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL) return new Response(null, { status: 503 });
        if (url.startsWith('https://requester-store.example/')) throw new TypeError('Network request failed');
        return homes.fetch(input, init);
    });
    const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    await setServerProfileIdentityForUrl(homes.homes.home!.serverUrl, homeIdentityId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    expect(account.serverIdentityId).toBe(homeIdentityId);
    // A scoped echo does not activate a different scope. Identity adoption
    // must activate the canonical Home scope before publishing its Settings.
    await storage.getState().activateSettingsScope({ serverId: account.serverId, accountId: account.accountId });
    storage.getState().applySettingsForScope({ serverId: account.serverId, accountId: account.accountId }, storage.getState().settings, 1);
    onTestFinished(() => account.dispose());
    const previous = storage.getState().machineListByServerId;
    const machines = storage.getState().machines;
    const machine = createMachineFixture({ id: machineId, activeAt: Date.now(), ...heldBy(requesterAccountId) });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    onTestFinished(() => storage.setState({ machines, machineListByServerId: previous }));
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization;
    if (!port) throw new Error('Canonical prompt-library store must expose its organization port');
    const baseline = await port.readCatalog(undefined, 'registry-sources');
    expect(readPromptLibraryCatalogRecordV1({ ...baseline, key: 'registry-sources' })).toMatchObject({
        status: 'ready', authority: 'active', record: { value: { sources: [source, botSource, botCopyRecord] } },
    });
    transport.calls.length = 0;
    const host = await createUiRegistryHostV1(account, port, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, actionRequestId: 'requester-registry-read' });
    phase = 'mount UI source list';
    const sourceList = await renderHook(() => {
        const value = useRegistrySources('skill');
        listState = { loading: value.loading, error: value.error, count: value.sources.length };
        return value;
    });
    phase = 'wait for initial UI source list';
    await waitForHomeGovernance(() => expect(sourceList.getCurrent().sources.some(candidate => candidate.id === source.id)).toBe(true));
    const beforeCreate = catalog.revision('registry-sources');
    phase = 'execute daemon create and acknowledge catalog invalidation';
    await act(async () => { await host.execute('registries.sources.create', {
        url: addedSource.url, token: addedSource.token,
    }); });
    expect(catalog.revision('registry-sources')).toBe(beforeCreate + 1);
    phase = 'wait for daemon-created source in mounted UI list';
    await waitForHomeGovernance(() => expect(sourceList.getCurrent().sources.some(candidate => candidate.id === addedSource.id)).toBe(true));
    expect(actionCalls).toEqual(['registries.sources.create']);
    actionCalls.length = 0;
    const { createUiBotTemplateAction } = await import('@/sync/ops/actions/botTemplateActionDeps');
    const botPreview = await createUiBotTemplateAction(account, () => {}, port)({ actionId: 'template.preview',
        input: { source: { kind: 'plugin', registryItem: botPointer, contributionId: 'helper' } },
        context: { surface: 'ui', authority: 'present_user', serverId: account.serverId },
    });
    expect(botPreview).toEqual({ source: { kind: 'plugin', registryItem: botPointer, contributionId: 'helper' }, release: botRelease });
    expect(actionCalls.splice(0)).toEqual(['template.preview']);
    expect(transport.calls).toEqual([]);
    phase = 'existing requester private-read corridor';
    expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list',
        { kind: 'skill', sourceIds: [source.id], refresh: true })).pages[0]).toMatchObject({ sourceId: source.id, machineId });
    expect(actionCalls).toEqual(['registries.items.list']);
    expect(transport.calls).toEqual([]);
    expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(await host.execute('registries.items.read',
        { kind: 'skill', sourceId: source.id, itemId: 'private-skill', version: '1'.repeat(40) })).item.summary.title).toBe('Requester skill');
    expect(actionCalls).toEqual(['registries.items.list', 'registries.items.read']);
    expect(transport.calls).toEqual([]);
    phase = 'packaged app requester read after its supplier reloads independently';
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Requester Account lifetime must be applied');
    const packageOccurrenceId = 'requester-apps:1';
    const packageOrigin = { serverIdentityId: homeIdentityId, materializationRef: {
        machineId, pluginId: packagePluginId, materializationId: 'requester-apps',
    } };
    const packageEntry = projectPluginRegistrySourceDeclarationV1({ pluginId: packagePluginId, pluginVersion: '1.0.0', definition: {
        id: 'apps', title: 'Requester apps', format: 'happier-catalog', kinds: ['app'], packageContent: { path: 'resources/apps.json' },
    } });
    const copyOrigin = { serverIdentityId: homeIdentityId, materializationRef: {
        machineId, pluginId: copyPluginId, materializationId: 'requester-copies',
    } };
    const copyEntry = projectPluginRegistrySourceDeclarationV1({ pluginId: copyPluginId, pluginVersion: '1.0.0', definition: {
        id: 'copies', title: 'Workflow copies', format: 'happier-catalog', kinds: ['workflow'], packageContent: { path: 'resources/copies.json' },
    } });
    const packageModel = normalizePluginInstalledUiDeclarations({}, undefined, { id: packagePluginId, displayName: 'Requester apps',
        version: '1.0.0', enabled: true, occurrenceId: packageOccurrenceId, source: { kind: 'path', locator: '/plugins/requester-apps' } },
    [{ ...packageEntry, occurrenceId: packageOccurrenceId, executionOrigin: packageOrigin }]);
    const copyModel = normalizePluginInstalledUiDeclarations({}, undefined, { id: copyPluginId, displayName: 'Requester copies',
        version: '1.0.0', enabled: true, occurrenceId: copyOccurrenceId, source: { kind: 'path', locator: '/plugins/requester-copies' } },
    [{ ...copyEntry, occurrenceId: copyOccurrenceId, executionOrigin: copyOrigin }]);
    const otherOccurrenceId = 'requester-apps:older';
    const otherOrigin = { serverIdentityId: homeIdentityId, materializationRef: {
        machineId: 'other-package-supplier', pluginId: packagePluginId, materializationId: 'other-requester-apps',
    } };
    const otherModel = normalizePluginInstalledUiDeclarations({}, undefined, { id: packagePluginId, displayName: 'Requester apps',
        version: '1.0.0', enabled: true, occurrenceId: otherOccurrenceId, source: { kind: 'path', locator: '/plugins/requester-apps' } },
    [{ ...packageEntry, occurrenceId: otherOccurrenceId, executionOrigin: otherOrigin }]);
    const packageProjection = unionPluginUiProjections([
        { machineId: 'other-package-supplier', serverId: account.serverId, phase: 'current', interactionEnabled: true,
            selectableExecutionOrigins: [otherOrigin], projection: otherModel },
        { machineId, serverId: account.serverId, phase: 'current', interactionEnabled: true,
            selectableExecutionOrigins: [packageOrigin, copyOrigin], projection: { ...packageModel,
                installedPackagesById: { ...packageModel.installedPackagesById, ...copyModel.installedPackagesById },
                registrySourcesById: { ...packageModel.registrySourcesById, ...copyModel.registrySourcesById },
            } },
    ], new Map([[packagePluginId, otherOrigin]])).pluginUiProjection;
    expect(packageProjection?.registrySourcesById[packageSourceId]).toMatchObject({ occurrenceId: otherOccurrenceId });
    expect(packageProjection?.registrySourcesById[copySourceId]).toMatchObject({ occurrenceId: copyOccurrenceId });
    const packageScreen = await renderScreen(React.createElement(AppShellPluginUiProjectionValueProvider, { value: {
        pluginUiProjection: packageProjection, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
        machineId, serverId: account.serverId, platform: 'web', accountLifetime: lifetime,
        reloadConnectedAccountProjection: () => {}, connectedAccountProjectionState: createConnectedAccountDescriptorProjectionLoadingState('package-fixture'),
        clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
    }, children: null }));
    expect(lifetime.isCurrent()).toBe(true);
    expect(lifetime.scope).toEqual({ serverId: account.serverId, accountId: account.accountId });
    expect(readCurrentAppShellPluginUiProjection()).toBe(packageProjection);
    expect(readCurrentAppShellPluginUiProjection({ scope: account, declarationsOnly: true })?.registrySourcesById[packageSourceId])
        .toMatchObject({ occurrenceId: otherOccurrenceId });
    const packagedPage = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', {
        kind: 'app', sourceIds: [packageSourceId], refresh: true,
    })).pages[0];
    expect(packagedPage).toMatchObject({ sourceId: packageSourceId, machineId, status: { state: 'ok' } });
    expect(actionCalls.at(-1)).toBe('registries.items.list');
    expect(transport.calls).toEqual([]);
    if (checkCopyUpdates) {
        try {
            phase = 'copy summary uses supplier B after unrelated eligible A, with original requester';
            const unrelated = createMachineFixture({ id: unrelatedId, activeAt: Date.now(), createdAt: machine.createdAt + 1, ...heldBy(requesterAccountId) });
            unrelatedMachineForRead = unrelated;
            unrelatedVisible = true;
            await publishMachineInventoryForTest(account.accountLifetime.scope, [unrelated, machine]);
            // The existing generic carrier owner must demonstrably admit A first.
            updateCarriers.length = 0;
            await host.execute('registries.updates.check', { kind: 'skill', keys: ['tracked-private-skill'] });
            expect(updateCarriers.splice(0)).toEqual([unrelatedId]);
            const copyDescriptors = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].parse(
                await host.execute('registries.sources.list', { kind: 'workflow' })).sources;
            expect(copyDescriptors.find(source => source.id === copySourceId)).toMatchObject({
                origin: { kind: 'plugin', suppliers: [machineId] },
            });
            const copyDemand = { kind: 'workflow', source: { sourceId: copySourceId, itemId: 'same-id', version: '1' } };
            const checkCopy = async () => await host.execute('registries.updates.check', copyDemand);
            await expect(checkCopy()).resolves.toMatchObject({ results: [{
                kind: 'workflow', key: 'same-id', upstream: { state: 'update_available', latest: { kind: 'version', version: '2' } },
            }] });
            expect(copyReads.splice(0)).toEqual(['resources/copies.json']);
            expect(updateCarriers.splice(0)).toEqual([machineId]);
            refuseCopy = true;
            await expect(checkCopy()).rejects.toMatchObject({ errorCode: 'permission_denied' });
            expect(copyReads).toEqual([]);
            expect(updateCarriers.splice(0)).toEqual([machineId]);
            refuseCopy = false;
            unrelatedVisible = false;
            phase = 'same mounted tokened Community Bot recovers from needs_machine on eligible arrival';
            await publishMachineInventoryForTest(account.accountLifetime.scope, []);
            const { BotTemplateRecipientInfo } = await import('@/components/sessions/bots/templates/BotTemplateRecipientInfo');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const credentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.home!.serverUrl);
            const { describeRegistrySourceFailure } = await import('@/registries/describeRegistrySourceStatus');
            const needsMachine = describeRegistrySourceFailure({ state: 'needs_machine' });
            const botInfo = await renderScreen(<InjectedAuthProvider credentials={credentials}><BotTemplateRecipientInfo
                instance={{ v: 2, source: { kind: 'registry', registryItem: { sourceId: botCopySourceId, itemId: 'garden-bot', version: '9' } },
                    acceptedVersion: '1.0.0', acceptedBase: { serverId: account.serverId, artifactId: 'accepted-bot' },
                    skillIds: {}, mcpServerIds: {}, follow: true }} serverId={account.serverId}
                sessionRef={{ serverId: account.serverId, sessionId: 'recipient' }} /></InjectedAuthProvider>);
            try {
                await vi.waitFor(() => expect(botInfo.getTextContent()).toContain(needsMachine));
                expect(copyReads).toEqual([]);
                await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
                await vi.waitFor(() => expect(copyReads).toEqual(['https://requester-store.example/v1/community-index/listings/updates']));
                await vi.waitFor(() => expect(botInfo.getTextContent()).not.toContain(needsMachine));
                expect(botInfo.findByTestId('bot-template-review-updates')).toBeNull();
            } finally { await botInfo.unmount(); }
            await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
        } finally {
            await packageScreen.unmount();
        }
        return;
    }
    await packageScreen.unmount();
    const checked = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(await host.execute('registries.updates.check', {
        kind: 'skill', keys: ['tracked-private-skill'],
    }));
    expect(checked.results).toHaveLength(4);
    expect(checked.results.every(item => item.upstream.state === 'current')).toBe(true);
    expect(actionCalls.at(-1)).toBe('registries.updates.check');
    expect(transport.calls).toEqual([]);
    phase = 'same-session app memo hits add no Environment GET or daemon admission';
    const appDemand = { kind: 'app', environments: [{ environmentId: appEnvironment.id, expectedRevision: appRevision }] };
    // Passthrough instrumentation counts schema traversals; every real parser and transport remains active.
    const inputParses = vi.spyOn(REGISTRY_ACTION_INPUT_SCHEMAS_V1['registries.updates.check'], 'parse');
    const outputParses = vi.spyOn(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'], 'parse');
    onTestFinished(() => { inputParses.mockRestore(); outputParses.mockRestore(); });
    const firstApp = await host.execute('registries.updates.check', appDemand);
    expect(firstApp).toMatchObject({ results: [{ kind: 'app', key: appEnvironment.id, upstream: { state: 'current', latest: appRef.ref } }] });
    expect.soft({ metadata: appMetadataReads, admissions: appAdmissionReads, upstream: appUpstreamReads })
        .toEqual({ metadata: 0, admissions: 1, upstream: 1 });
    // One parse each at UI ingress, protocol ingress, and remote test transport ingress.
    expect.soft(inputParses).toHaveBeenCalledTimes(3);
    // The remote result and protocol result validate their boundaries; the UI trusts that result.
    expect.soft(outputParses).toHaveBeenCalledTimes(2);
    const reopened = await createUiRegistryHostV1(account, port, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    for (let open = 0; open < 3; open++) expect(await reopened.execute('registries.updates.check', appDemand)).toEqual(firstApp);
    expect.soft({ metadata: appMetadataReads, admissions: appAdmissionReads, upstream: appUpstreamReads })
        .toEqual({ metadata: 0, admissions: 1, upstream: 1 });
    phase = 'the UI Action adapter parses one ingress and reuses its typed memo result';
    inputParses.mockClear(); outputParses.mockClear();
    expect(await createUiRegistryActionExecuteV1(account, port)({ actionId: 'registries.updates.check', input: appDemand,
        context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } })).toEqual(firstApp);
    expect.soft(inputParses).toHaveBeenCalledTimes(1);
    expect.soft(outputParses).toHaveBeenCalledTimes(0);
    inputParses.mockRestore(); outputParses.mockRestore();
    phase = 'a real requested revision change admits a new finite observation';
    appRevision++;
    const currentAppDemand = { ...appDemand, environments: [{ environmentId: appEnvironment.id, expectedRevision: appRevision }] };
    expect(await reopened.execute('registries.updates.check', currentAppDemand)).toMatchObject({ results: [{ upstream: { state: 'current' } }] });
    expect.soft({ metadata: appMetadataReads, admissions: appAdmissionReads, upstream: appUpstreamReads })
        .toEqual({ metadata: 0, admissions: 2, upstream: 2 });
    phase = 'daemon admission rejects a stale requested revision on the next finite check';
    invalidateUiRegistryUpdateMemoV1(account, appDemand);
    expect(await reopened.execute('registries.updates.check', appDemand)).toMatchObject({
        results: [{ upstream: { state: 'unchecked', reason: { state: 'invalid_source' } } }],
    });
    expect(appUpstreamReads).toBe(2);
    phase = 'explicit refresh delegates withdrawn access to daemon admission';
    appReadable = false;
    invalidateUiRegistryUpdateMemoV1(account, currentAppDemand);
    expect(await reopened.execute('registries.updates.check', currentAppDemand)).toMatchObject({
        results: [{ upstream: { state: 'unchecked', reason: { state: 'auth_failed' } } }],
    });
    expect(appUpstreamReads).toBe(2);
    appReadable = true;
    phase = 'restored Source authority requires a new finite observation';
    expect(await reopened.execute('registries.updates.check', currentAppDemand)).toMatchObject({
        results: [{ kind: 'app', key: appEnvironment.id, upstream: { state: 'current', latest: appRef.ref } }],
    });
    expect(appUpstreamReads).toBe(3);
    phase = 'open Environment consumes the finite registry observation without another content reader';
    const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { useDeploymentEnvironment } = await import('@/components/projects/deployments/useDeploymentReads');
    const { useRegistryAppUpdate } = await import('@/registries/useRegistryUpdateCheck');
    const baseDetail = createDeploymentEnvironmentDetailV1();
    let appDetail = createDeploymentEnvironmentDetailV1({ environment: { ...appEnvironment, revision: appRevision }, targetLinks: [],
        content: { ...baseDetail.content, template: { templateRef: appRef, services: ['web'],
            definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` } } } });
    const controller = createDeploymentReadControllerV1({ scope: { serverId: appEnvironment.serverId, accountId: account.accountId,
        projectSourceId: appEnvironment.projectSourceId }, transport: {
        readEnvironment: async () => ({ ok: true, value: appDetail }),
        listEnvironments: async () => { throw new Error('An app observation cannot list Environments'); },
        listHistory: async () => { throw new Error('An app observation cannot load History'); },
        readReceipt: async () => { throw new Error('An app observation cannot load receipts'); },
    } });
    // Mirror DeploymentEnvironmentDetail.tsx: compose useDeploymentEnvironment with Overview-gated useRegistryAppUpdate.
    const useEnvironmentOverview = (demand: Readonly<{ mounted: boolean; visible: boolean; focused: boolean }>) => {
        const environment = useDeploymentEnvironment(controller, appEnvironment.id, demand);
        const detail = environment.snapshot.value;
        const catalogUpdate = useRegistryAppUpdate(
            detail,
            Boolean(detail?.environment.capabilities.manage) && demand.mounted && demand.visible && demand.focused,
            lifetime.scope,
        );
        return { ...environment, catalogUpdate };
    };
    // An unrelated/offline Store choice must not place an installed App's catalog read.
    const { StoreMachineScopeContext } = await import('@/components/settings/plugins/model/useStoreMachineScope');
    const unrelatedStore = ({ children }: React.PropsWithChildren) => <StoreMachineScopeContext.Provider
        value={{ serverId: account.serverId, machineId: 'offline-store-choice' }}>{children}</StoreMachineScopeContext.Provider>;
    let appPage = await renderHook(() => useEnvironmentOverview(
        { mounted: true, visible: true, focused: true }), { wrapper: unrelatedStore });
    onTestFinished(() => controller.retire());
    await waitForHomeGovernance(() => expect(appPage.getCurrent()).toMatchObject({
        catalogUpdate: { upstream: { state: 'current', latest: appRef.ref }, loading: false, error: null },
    }));
    expect(appUpstreamReads).toBe(3);
    phase = 'closing and reopening the Environment retains only the registry session observation';
    await appPage.unmount();
    const hiddenAppPage = await renderHook(() => useEnvironmentOverview(
        { mounted: true, visible: false, focused: false }));
    expect(hiddenAppPage.getCurrent().catalogUpdate.upstream).toBeNull();
    expect(appUpstreamReads).toBe(3);
    await hiddenAppPage.unmount();
    appPage = await renderHook(() => useEnvironmentOverview(
        { mounted: true, visible: true, focused: true }));
    await waitForHomeGovernance(() => expect(appPage.getCurrent()).toMatchObject({
        catalogUpdate: { upstream: { state: 'current', latest: appRef.ref }, loading: false, error: null },
    }));
    expect(appUpstreamReads).toBe(3);
    phase = 'private content revision with unchanged template retains the admitted observation without an extra catalog fetch';
    const metadataBeforeRewrite = appMetadataReads;
    appRevision++;
    appContentBodyVersion++;
    appDetail = { ...appDetail, environment: { ...appDetail.environment, revision: appRevision, contentBodyVersion: appContentBodyVersion },
        content: { ...appDetail.content, name: 'A renamed Environment with the same template' } };
    await act(async () => { await appPage.getCurrent().refresh(); });
    await waitForHomeGovernance(() => {
        expect(appPage.getCurrent().snapshot.value?.environment.revision).toBe(appRevision);
        expect(appPage.getCurrent().catalogUpdate.loading).toBe(false);
    });
    expect(appUpstreamReads).toBe(3);
    expect(appMetadataReads).toBe(metadataBeforeRewrite);
    phase = 'a changed template reference cannot retain the previous observation';
    currentAppRef = { ...appRef, ref: { kind: 'content', digest: `sha256:${'b'.repeat(64)}` } };
    appRevision++;
    appContentBodyVersion++;
    appDetail = { ...appDetail, environment: { ...appDetail.environment, revision: appRevision, contentBodyVersion: appContentBodyVersion },
        content: { ...appDetail.content, template: { ...appDetail.content.template!, templateRef: currentAppRef } } };
    await act(async () => { await appPage.getCurrent().refresh(); });
    await waitForHomeGovernance(() => expect(appPage.getCurrent().catalogUpdate.upstream?.state).toBe('update_available'));
    expect(appUpstreamReads).toBe(4);
    phase = 'only an explicit catalog refresh repeats the unchanged upstream observation';
    await act(async () => { await appPage.getCurrent().catalogUpdate.refresh(); });
    expect(appUpstreamReads).toBe(5);
    phase = 'a revoked Source cannot retain a successful catalog observation';
    appReadable = false;
    await act(async () => { await appPage.getCurrent().catalogUpdate.refresh(); });
    expect(appPage.getCurrent().catalogUpdate.upstream).toMatchObject({ state: 'unchecked', reason: { state: 'auth_failed' } });
    expect(appUpstreamReads).toBe(5);
    appReadable = true;
    phase = 'restored access is admitted on the next requested check';
    const pendingDemand = { kind: 'app', environments: [{ environmentId: appEnvironment.id, expectedRevision: appRevision }] };
    await reopened.execute('registries.updates.check', pendingDemand);
    expect(appUpstreamReads).toBe(6);
    const fixture = createPromptRegistrySkillFixture({ sourceId: source.id, itemId: 'private-skill', title: 'Requester skill',
        files: [{ path: 'SKILL.md', content: '---\nname: requester-skill\n---\nPrivate content' }] });
    const store = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account);
    const created = await store.create!({ header: PromptBundleArtifactHeaderV1Schema.parse({ v: 1, kind: 'prompt_bundle.v2',
        title: 'Requester skill', bundleSchemaId: 'skills.skill_md_v1', skillLock: SkillLockV1Schema.parse({ updatePolicy: 'manual',
            upstream: { state: 'update_available', latest: fixture.item.payload.kind === 'skill' ? fixture.item.payload.skill.ref : undefined },
            provenance: { kind: 'registry', registry: { sourceId: source.id, format: source.format, sourceUrl: source.url, importedAt: 0,
                itemId: 'private-skill', ref: fixture.item.payload.kind === 'skill'
                ? fixture.item.payload.skill.ref : undefined } } }) }),
        body: JSON.stringify(PromptBundleBodyV1Schema.parse({ v: 1, createdAtMs: 0, updatedAtMs: 0,
            entries: fixture.files.map(file => ({ ...file, contentKind: 'utf8' })) })) });
    const skillId = typeof created === 'string' ? created : created.artifactId;
    const expectedRevision = typeof created === 'string' ? '1:1' : encodeSkillRevisionV1(created.revision);
    onTestFinished(() => storage.getState().deleteArtifact(skillId));
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const executor = createDefaultActionExecutor();
    for (const [actionId, input] of [
        ['skills.install', { source: { kind: 'registry', sourceId: source.id, itemId: 'private-skill', version: '1'.repeat(40) }, dryRun: true }],
        ['skills.updates.diff', { skillId }],
        ['skills.updates.apply', { skillId, expectedRevision }],
        ['prompt_registry.install', { machineId, sourceId: source.id, itemId: 'private-skill' }],
    ] as const) {
        expect.soft(await executor.execute(actionId, input, { surface: 'ui', authority: 'present_user', serverId: account.serverId }))
            .toMatchObject({ ok: false, errorCode: 'origin_probe_refused', error: 'origin_probe_refused' });
        expect.soft(actionCalls.at(-1)).toBe(actionId);
    }
    expect(artifacts.list()).toHaveLength(1);
    expect(transport.calls).toEqual([]);
    const installInput = { source: { kind: 'registry', sourceId: source.id, itemId: 'private-skill', version: '1'.repeat(40) } } as const;
    remoteExecution = { ok: true, result: SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse({ skillIds: [skillId], includedInSessionId: null }) };
    expect(storage.getState().settingsScope).toEqual({ serverId: account.serverId, accountId: account.accountId });
    await account.fetchArtifact(skillId);
    expect(storage.getState().artifacts[skillId]?.body).toBe(artifacts.readPlainBody(skillId));
    storage.getState().deleteArtifact(skillId);
    expect(await executor.execute('skills.install', installInput, { surface: 'ui', serverId: account.serverId }))
        .toMatchObject(remoteExecution);
    expect(storage.getState().artifacts[skillId]?.body).toBe(artifacts.readPlainBody(skillId));
    const cancelledAfterAck = new AbortController();
    afterRemoteAck = () => cancelledAfterAck.abort();
    expect(await executor.execute('skills.install', installInput, { surface: 'ui', serverId: account.serverId, signal: cancelledAfterAck.signal }))
        .toMatchObject(remoteExecution);
    const cancelledPreview = new AbortController();
    afterRemoteAck = () => cancelledPreview.abort();
    remoteExecution = { ok: true, result: SKILL_ACTION_OUTPUT_SCHEMAS_V1['skills.install'].parse({ items: [] }) };
    const preview = await executor.execute('skills.install', { ...installInput, dryRun: true },
        { surface: 'ui', serverId: account.serverId, signal: cancelledPreview.signal }).then(
            result => ({ kind: 'returned' as const, result }), error => ({ kind: 'rejected' as const, error }));
    if (preview.kind === 'returned') expect(preview.result.ok).toBe(false);
    else expect(preview.error).toMatchObject({ name: 'AbortError' });
    expect(artifacts.list()).toHaveLength(1);
    expect(transport.calls).toEqual([]);
    const updates = await renderHook(() => useSkillsUpdates(useSkillsLibrary()));
    const detail = await renderHook(() => useSkillDetail(skillId));
    await waitForHomeGovernance(() => expect(updates.getCurrent().ready).toBe(true));
    await act(async () => { await updates.getCurrent().checkNow(); });
    expect(updates.getCurrent().check).toMatchObject({ failed: false, checkedAt: 10 });
    upstreamFails = true;
    await act(async () => { await updates.getCurrent().checkNow(); });
    expect(updates.getCurrent().check).toMatchObject({ failed: true, checkedAt: 10, results: [
        { key: 'healthy', upstream: { state: 'current' } },
        { key: '403', sourceId: '403', sourceTitle: '403', upstream: { state: 'unchecked', reason: { state: 'auth_failed' } } },
        { key: '429', sourceId: '429', sourceTitle: '429', upstream: { state: 'unchecked', reason: { state: 'rate_limited' } } },
        { key: 'unreachable', sourceId: 'unreachable', sourceTitle: 'unreachable', upstream: { state: 'unchecked', reason: { state: 'unreachable' } } },
    ] });
    expect(artifacts.readPlainBody(skillId)).toBe(JSON.stringify(PromptBundleBodyV1Schema.parse({ v: 1, createdAtMs: 0, updatedAtMs: 0,
        entries: fixture.files.map(file => ({ ...file, contentKind: 'utf8' })) })));
    await act(async () => { await detail.getCurrent().checkNow(); });
    expect(detail.getCurrent().checkFailed).toBe(true);
    allUpstreamsFail = true;
    await act(async () => { await updates.getCurrent().checkNow(); await detail.getCurrent().checkNow(); });
    expect(updates.getCurrent().check).toMatchObject({ failed: true, checkedAt: 10 });
    expect(updates.getCurrent().check.results).toHaveLength(4);
    expect(updates.getCurrent().check.results.every(item => item.upstream.state === 'unchecked')).toBe(true);
    expect(detail.getCurrent().checkFailed).toBe(true);
    allUpstreamsFail = false;
    upstreamFails = false;
    await act(async () => { await updates.getCurrent().checkNow(); await detail.getCurrent().checkNow(); });
    expect(updates.getCurrent().check.failed).toBe(false);
    expect(detail.getCurrent().checkFailed).toBe(false);
    await updates.unmount();
    await detail.unmount();
    await sourceList.unmount();
}

it.each(['web', 'ios'])('Skills browsing on %s asks the captured Home Machine once for a marketplace child', async platform => {
    transport.platform = platform;
    const source: RegistrySourceV1 = { id: 'outside-market', title: 'Outside market', format: 'claude-marketplace', kinds: ['skill'],
        url: 'https://catalog.example.test/marketplace.json', enabled: true, addedAt: 0 };
    const publicSource: RegistrySourceV1 = { ...source, id: 'public-market', title: 'Public market',
        url: 'https://catalog.example.test/public/marketplace.json' };
    const catalog = createPromptLibraryCatalogBoundary({ records: [
        { key: 'registry-sources', value: { v: 2, sources: [source, publicSource], disabledSourceIds: [] } },
    ] });
    const machineId = 'outside-market-machine', accountId = `outside-market-${platform}`;
    const serverIdentityId = `srv_outside_market_${platform}`;
    const row = createPlainMachineRowFixture({ id: machineId, accountId });
    const installedPreviews: unknown[] = [];
    let machinePublished = false;
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: `https://outside-market-${platform}.example.test`,
        accountId, serverIdentityId, currentAccount: true }], route: async request => {
        const response = await catalog.handle(request.path, { method: request.method, headers: request.headers });
        if (response) return response;
        if (request.path === '/v1/machines') return Response.json(machinePublished ? [row] : []);
        if (request.path === '/v1/machines/read-batch' && request.method === 'POST') {
            return createMachineReadBatchResponseFixture(request.body, id => machinePublished && id === machineId ? row : null);
        }
        if (request.path !== '/v1/actions/skills.install') return undefined;
        installedPreviews.push({ accountId: request.accountId, envelope: request.body });
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.body);
        return Response.json(ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId: 'skills.install', requestId: envelope.requestId, execution: { ok: true, result: { items: [] } },
        }));
    } });
    onTestFinished(async () => {
        transport.skillList = undefined; transport.skillRead = undefined; transport.platform = 'web';
        await standardCleanup(); await homes.dispose();
    });
    await setServerProfileIdentityForUrl(homes.homes.home!.serverUrl, serverIdentityId);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    const previous = storage.getState();
    onTestFinished(() => storage.setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
        machineListStatusByServerId: previous.machineListStatusByServerId }));
    await storage.getState().activateSettingsScope({ serverId: account.serverId, accountId });
    storage.getState().applySettingsForScope({ serverId: account.serverId, accountId }, storage.getState().settings, 1);
    const machine = createMachineFixture({ id: machineId, activeAt: Date.now(), ...heldBy(account.accountId) });
    await publishMachineInventoryForTest(account.accountLifetime.scope, []);
    const repo = 'https://git.example.test/acme/plugin.git';
    const skill = createPromptRegistrySkillFixture({ sourceId: source.id, itemId: 'external/review', title: 'Review',
        files: [{ path: 'SKILL.md', content: '---\nname: review\ndescription: Review\n---\n' }] }).item;
    transport.skillRead = { ...skill, payload: { ...skill.payload, skill: { ...skill.payload.skill, ref: { ...skill.payload.skill.ref, repo } } } };
    transport.skillList = [skill.summary, { sourceId: source.id, kind: 'skill', itemId: 'public/review', title: 'Public review' }];
    setRuntimeFetch(async (url, init) => {
        const address = new URL(String(url));
        if (address.origin === new URL(homes.homes.home!.serverUrl).origin) return homes.fetch(url, init);
        if (address.href === source.url || address.href === publicSource.url) return Response.json({ plugins: [
            ...(address.href === source.url ? [{ name: 'external', source: { source: 'url', url: repo } }] : []),
            { name: 'public', source: { source: 'github', repo: 'acme/public' } },
        ] });
        expect(['https://api.github.com', 'https://raw.githubusercontent.com']).toContain(address.origin);
        if (address.pathname.endsWith('/plugin.json')) return new Response(null, { status: 404 });
        if (address.pathname.endsWith('/SKILL.md')) return new Response('---\nname: public\ndescription: Public review\n---\n');
        return Response.json(address.pathname.includes('/commits/') ? { sha: '1'.repeat(40) } : { sha: '2'.repeat(40),
            tree: [{ path: 'review', mode: '040000', type: 'tree', sha: '4'.repeat(40) }, { path: 'review/SKILL.md', mode: '100644', type: 'blob', sha: '3'.repeat(40), size: 10 }] });
    });
    transport.calls.length = 0;
    const { SkillAddModal } = await import('@/components/settings/skills/add/openSkillAddModal');
    const { CapabilityAddModalBody } = await import('@/components/capabilities/add/CapabilityAddModal');
    const screen = await renderScreen(<SkillAddModal onClose={() => {}} params={{ sourceId: source.id, query: 'review' }} />);
    const catalogView = () => screen.findByType(CapabilityAddModalBody).props.config.catalog;
    await waitForHomeGovernance(() => expect(catalogView().sourceFailures.map((failure: { status: { state: string } }) =>
        failure.status.state)).toEqual(['needs_machine']));
    expect(transport.calls).toHaveLength(0);
    await act(async () => {
        machinePublished = true;
        await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    });
    const collection = () => screen.find(node => node.props.testID === 'skills.add:collection' && typeof node.props.model?.actions?.open === 'function');
    const selected = `${source.id}|external/review`;
    await waitForHomeGovernance(() => expect(collection().props.model.keys).toEqual([selected, `${source.id}|public/review`]));
    expect(catalogView().sourceFailures).toEqual([]);
    await act(async () => collection().props.model.actions.open(selected));
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(repo));
    const direct = await renderScreen(<SkillAddModal onClose={() => {}} params={{ sourceId: publicSource.id, query: 'review' }} />);
    const directCollection = () => direct.find(node => node.props.testID === 'skills.add:collection' && typeof node.props.model?.actions?.open === 'function');
    const directlyReadable = `${publicSource.id}|public/review`;
    await waitForHomeGovernance(() => expect(directCollection().props.model.keys).toContain(directlyReadable));
    await act(async () => directCollection().props.model.actions.open(directlyReadable));
    await waitForHomeGovernance(() => expect(direct.getTextContent()).toContain('Public review'));
    await waitForHomeGovernance(() => expect(installedPreviews).toMatchObject([{ accountId, envelope: {
        target: { kind: 'machine', machineId }, input: { dryRun: true,
            source: { kind: 'registry', sourceId: source.id, itemId: 'external/review', version: skill.summary.version } },
    } }]));
    expect(transport.calls.map(({ machineId, serverId, accountId, method, payload }) => ({ machineId, serverId, accountId, method, payload })))
        .toEqual(expect.arrayContaining([
            { machineId: machine.id, serverId: account.serverId, accountId: account.accountId, method: 'daemon.registries.fetch',
                payload: { op: 'list', kind: 'skill', sourceId: source.id, query: 'review' } },
            { machineId: machine.id, serverId: account.serverId, accountId: account.accountId, method: 'daemon.registries.fetch',
                payload: { op: 'read', kind: 'skill', sourceId: source.id, itemId: 'external/review', version: skill.summary.version } },
        ]));
    expect(transport.calls).toHaveLength(2);
});

it('routes native non-GitHub Git through the captured Account Machine transport while keeping public GitHub direct', async () => {
    transport.platform = 'ios';
    const sources: RegistrySourceV1[] = [
        { id: 'native-other-git', title: 'Other Git', format: 'git', kinds: ['skill'], url: 'https://git.example.test/a/b.git', enabled: true, addedAt: 0 },
        { id: 'native-github', title: 'GitHub', format: 'git', kinds: ['skill'], url: 'https://github.com/a/b', enabled: true, addedAt: 0 },
    ];
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2, sources, disabledSourceIds: [] } }] });
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://registry-native.example.test', accountId: 'native-registry-account', serverIdentityId: 'srv_registry_native' }],
        route: async request => await catalog.handle(request.path, { method: request.method, headers: request.headers,
            body: request.body === undefined ? undefined : JSON.stringify(request.body) }) ?? undefined });
    onTestFinished(async () => { try { await homes.dispose(); } finally { transport.platform = 'web'; } });
    onTestFailed(() => console.error('Native registry Home requests:', JSON.stringify(homes.requests.map(request => ({ path: request.path, method: request.method })))));
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    const previousMachines = storage.getState().machineListByServerId;
    const previousActiveMachines = storage.getState().machines;
    const previousStatuses = storage.getState().machineListStatusByServerId;
    const machine = createMachineFixture({ id: 'native-git-machine', activeAt: Date.now(), ...heldBy(account.accountId) });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    transport.calls.length = 0;
    setRuntimeFetch(async (url, init) => new URL(String(url)).origin === new URL(homes.homes.home!.serverUrl).origin
        ? homes.fetch(url, init)
        : Response.json(String(url).includes('/commits/') ? { sha: '1'.repeat(40) } : { sha: '2'.repeat(40), tree: [] }));
    try {
        const host = await createUiRegistryHostV1(account, port, {});
        const output = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', {
            kind: 'skill', sourceIds: ['native-other-git', 'native-github'], refresh: true,
        }));
        expect(output.pages.map(page => ({ sourceId: page.sourceId, state: page.status.state, machineId: page.machineId })))
            .toEqual([{ sourceId: 'native-other-git', state: 'ok', machineId: machine.id }, { sourceId: 'native-github', state: 'ok', machineId: undefined }]);
        expect(transport.calls.map(call => ({ machineId: call.machineId, serverId: call.serverId, accountId: call.accountId, method: call.method, payload: call.payload })))
            .toEqual([{ machineId: machine.id, serverId: account.serverId, accountId: account.accountId, method: 'daemon.registries.fetch',
                payload: { op: 'list', kind: 'skill', sourceId: 'native-other-git' } }]);
        const selectedMachine = createMachineFixture({ id: 'zz-explicit-registry-machine', createdAt: machine.createdAt - 1, activeAt: Date.now() });
        await publishMachineInventoryForTest(account.accountLifetime.scope, [machine, selectedMachine]);
        const targeted = await createUiRegistryHostV1(account, port, {
            externalActionTarget: { kind: 'machine', machineId: selectedMachine.id },
        });
        const defaultRead = { kind: 'skill' as const, sourceIds: ['native-other-git'] };
        await host.execute('registries.items.list', defaultRead);
        const targetedOutput = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(
            await targeted.execute('registries.items.list', defaultRead));
        expect(targetedOutput.pages[0]?.machineId).toBe(selectedMachine.id);
        expect(transport.calls.at(-1)?.machineId).toBe(selectedMachine.id);
        await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
        const missingTarget = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(
            await targeted.execute('registries.items.list', { ...defaultRead, refresh: true }));
        expect(missingTarget.pages[0]?.status.state).toBe('needs_machine');
        // Explicit source Retry may use the Account's known carrier even when
        // its last request failed and there is no healthy alternative.
        recordMachineRequestFailed({ serverId: account.serverId, accountId: account.accountId, machineId: machine.id });
        const execute = createUiRegistryActionExecuteV1(account, port);
        const list = (refresh: boolean) => execute({
            actionId: 'registries.items.list', input: { ...defaultRead, query: 'retry-probe', refresh }, context: {},
        });
        expect(await list(false)).toMatchObject({ pages: [{ status: { state: 'needs_machine' } }] });
        transport.registryMethodMissing = true;
        expect(await list(true)).toMatchObject({ pages: [{ status: {
            state: 'machine_update_required', rpcCode: RPC_ERROR_CODES.METHOD_NOT_FOUND,
        } }] });
        expect(transport.calls.at(-1)?.machineId).toBe(machine.id);
        transport.registryMethodMissing = false;
        expect(await list(true)).toMatchObject({ pages: [{ status: { state: 'ok' }, machineId: machine.id }] });
        await publishMachineInventoryForTest(account.accountLifetime.scope, []);
        const offline = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', {
            kind: 'skill', sourceIds: ['native-other-git', 'native-github'], refresh: true,
        }));
        expect(offline.pages.map(page => ({ sourceId: page.sourceId, state: page.status.state })))
            .toEqual([{ sourceId: 'native-other-git', state: 'needs_machine' }, { sourceId: 'native-github', state: 'ok' }]);
    } finally {
        storage.setState({ machines: previousActiveMachines, machineListByServerId: previousMachines, machineListStatusByServerId: previousStatuses });
        transport.registryMethodMissing = false;
        clearMachineRequestReachabilityForTest();
    }
});

it.each([
    { platform: 'web', query: undefined },
    { platform: 'ios', query: undefined },
    { platform: 'web', query: 'review' },
])('recovers only failed sources on $platform (query: $query) and preserves explicit Retry for healthy sources', async ({ platform, query }) => {
    transport.platform = platform;
    const sources: RegistrySourceV1[] = [
        { id: 'carried-git', title: 'Carried Git', format: 'git', kinds: ['skill'], url: 'https://git.example.test/a/b.git', enabled: true, addedAt: 0 },
        { id: 'healthy-github', title: 'Healthy GitHub', format: 'git', kinds: ['skill'], url: 'https://github.com/a/healthy', enabled: true, addedAt: 0 },
    ];
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2, sources, disabledSourceIds: [] } }] });
    const fixtureId = `carrier-arrives-${platform}-${query ?? 'browse'}`;
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: `https://${fixtureId}.example.test`, accountId: fixtureId, serverIdentityId: `srv_${fixtureId}` }],
        route: async request => await catalog.handle(request.path, { method: request.method, headers: request.headers,
            body: request.body === undefined ? undefined : JSON.stringify(request.body) }) ?? undefined });
    onTestFinished(async () => { try { await homes.dispose(); } finally { transport.platform = 'web'; } });
    const healthyRequests: string[] = [];
    setRuntimeFetch(async (url, init) => {
        const address = new URL(String(url));
        if (address.origin === new URL(homes.homes.home!.serverUrl).origin) return homes.fetch(url, init);
        healthyRequests.push(address.pathname);
        return Response.json(address.pathname.includes('/commits/') ? { sha: '1'.repeat(40) } : { sha: '2'.repeat(40),
            tree: [{ path: 'review/SKILL.md', mode: '100644', type: 'blob', sha: '3'.repeat(40), size: 10 }] });
    });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    const previous = storage.getState();
    onTestFinished(() => storage.setState({ machines: previous.machines, machineListByServerId: previous.machineListByServerId,
        machineListStatusByServerId: previous.machineListStatusByServerId }));
    await publishMachineInventoryForTest(account.accountLifetime.scope, []);
    transport.calls.length = 0;
    const input = { kind: 'skill' as const, sourceIds: sources.map(source => source.id), query };
    const hook = await renderHook(() => useRegistryItems(input));
    onTestFinished(() => hook.unmount());
    await waitForHomeGovernance(() => expect(hook.getCurrent().sourceFailures.map(failure => failure.status.state)).toEqual(['needs_machine']));
    expect(hook.getCurrent().items.map(item => item.itemId)).toEqual(['review']);
    expect(transport.calls).toHaveLength(0);
    expect(healthyRequests.length).toBeGreaterThan(0);
    const coldHealthyRequests = [...healthyRequests];
    // Somebody else's computer cannot help here: nothing is sent to it.
    const friend = createMachineFixture({ id: 'friend-machine', createdAt: 9, activeAt: Date.now(), ...heldBy('friend') });
    await act(async () => { await publishMachineInventoryForTest(account.accountLifetime.scope, [friend]); });
    expect(hook.getCurrent().sourceFailures.map(failure => failure.status.state)).toEqual(['needs_machine']);
    expect(transport.calls).toHaveLength(0);
    const machine = createMachineFixture({ id: 'carrier-arrives-machine', activeAt: Date.now(), ...heldBy(account.accountId) });
    await act(async () => { await publishMachineInventoryForTest(account.accountLifetime.scope, [friend, machine]); });
    await waitForHomeGovernance(() => expect(hook.getCurrent().sourceFailures).toEqual([]));
    expect(hook.getCurrent().items.map(item => item.itemId)).toEqual(['review']);
    expect(transport.calls.map(call => call.machineId)).toEqual([machine.id]);
    expect(healthyRequests).toEqual(coldHealthyRequests);
    await act(async () => { await hook.getCurrent().refresh(); });
    expect(transport.calls.map(call => call.payload.op === 'list' ? call.payload.sourceId : call.payload.op))
        .toEqual(['carried-git', 'carried-git']);
    expect(healthyRequests).toEqual([...coldHealthyRequests, ...coldHealthyRequests]);
    // Losing the carrier while paging must retire this source's healthy first
    // page memo, otherwise recovery merely replays it without reaching the supplier.
    await act(async () => { await publishMachineInventoryForTest(account.accountLifetime.scope, []); });
    await act(async () => { await hook.getCurrent().nextPage(); });
    expect(hook.getCurrent().sourceFailures.map(failure => failure.status.state)).toEqual(['needs_machine']);
    await act(async () => { await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]); });
    await waitForHomeGovernance(() => expect({ requests: transport.calls.length, failures: hook.getCurrent().sourceFailures })
        .toEqual({ requests: 3, failures: [] }));
    expect(hook.getCurrent().items.map(item => item.itemId)).toEqual(['review']);
    expect(healthyRequests).toEqual([...coldHealthyRequests, ...coldHealthyRequests]);
    await hook.unmount();
});

it('reads same-Account offline declarations, routes only to suppliers, retries unreachable suppliers, and retires sources and cached pages', async () => {
    let phase = 'Home credential fixture';
    onTestFailed(() => { console.error(`Registry source composed failure phase: ${phase}`); });
    const catalog = createPromptLibraryCatalogBoundary();
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://registry-suppliers.example.test', accountId: 'registry-account', serverIdentityId: 'srv_registry_suppliers' }],
        route: async request => await catalog.handle(request.path, { method: request.method, headers: request.headers,
            body: request.body === undefined ? undefined : JSON.stringify(request.body) }) ?? undefined });
    setRuntimeFetch(async (url, init) => String(url) === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL
        ? new Response(null, { status: 503 }) : homes.fetch(url, init));
    onTestFinished(() => homes.dispose());
    phase = 'captured Account';
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const account = await captureLazyActionAccountContext(homes.homes.home!.id);
    onTestFinished(() => account.dispose());
    phase = 'declaration and AppShell owners';
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Fixture Account lifetime must be applied');
    const pluginId = 'com.acme.sources';
    const entry = projectPluginRegistrySourceDeclarationV1({ pluginId, pluginVersion: '1.0.0', definition: {
        id: 'team', title: 'Team skills', format: 'git', kinds: ['skill'], url: 'https://git.example.test/skills',
    } });
    const model = normalizePluginInstalledUiDeclarations({}, undefined, { id: pluginId, displayName: 'Acme', version: '1.0.0',
        enabled: true, source: { kind: 'path', locator: '/plugins/acme' } }, [entry]);
    let projected = unionPluginUiProjections([{ machineId: 'supplier-a', serverId: account.serverId, phase: 'retainedOffline',
        interactionEnabled: false, projection: model }]).pluginUiProjection;
    expect(projected?.registrySourcesById[entry.id]).toBeDefined();
    const value = () => ({ pluginUiProjection: projected, pluginBrowserProjection: null, phase: 'retainedOffline' as const,
        interactionEnabled: false, machineId: 'supplier-a', serverId: account.serverId, platform: 'web' as const,
        accountLifetime: lifetime, reloadConnectedAccountProjection: () => {},
        connectedAccountProjectionState: createConnectedAccountDescriptorProjectionLoadingState('fixture'),
        clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {} });
    const content = () => React.createElement(AppShellPluginUiProjectionValueProvider, { value: value(), children: null });
    phase = 'committed declaration publisher';
    const screen = await renderScreen(content());
    expect(lifetime.isCurrent()).toBe(true);
    expect(readCurrentAppShellPluginUiProjection()).toBeNull();
    expect(readCurrentAppShellPluginUiProjection({ scope: account, declarationsOnly: true })?.registrySourcesById[entry.id]).toBeDefined();
    expect(readCurrentAppShellPluginUiProjection({ scope: { serverId: account.serverId, accountId: 'another-account' }, declarationsOnly: true })).toBeNull();
    const previousMachines = storage.getState().machineListByServerId;
    const previousActiveMachines = storage.getState().machines;
    const previousStatuses = storage.getState().machineListStatusByServerId;
    const machines = [
        createMachineFixture({ id: 'supplier-a', activeAt: Date.now(), ...heldBy(account.accountId) }),
        createMachineFixture({ id: 'general-b', activeAt: Date.now(), createdAt: 10, ...heldBy(account.accountId) }),
    ];
    await publishMachineInventoryForTest(account.accountLifetime.scope, machines);
    const port = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!;
    transport.calls.length = 0;
    try {
        phase = 'registry source list and supplier route';
        const host = await createUiRegistryHostV1(account, port, {});
        const sources = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].parse(await host.execute('registries.sources.list', { kind: 'skill' }));
        expect(sources.sources.find(source => source.id === entry.id)?.origin).toEqual({ kind: 'plugin', pluginId, localId: 'team', suppliers: ['supplier-a'] });
        const input = { kind: 'skill', sourceIds: [entry.id], refresh: true };
        const page = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', input));
        expect(page.pages[0]?.machineId).toBe('supplier-a');
        expect(transport.calls[0]?.machineId).toBe('supplier-a');
        expect(transport.calls[0]?.payload).toEqual({ op: 'list', kind: 'skill', sourceId: entry.id });
        phase = 'a supplier that is somebody else\'s computer';
        await publishMachineInventoryForTest(account.accountLifetime.scope, [
            createMachineFixture({ id: 'supplier-a', activeAt: Date.now(), isShared: true, ...heldBy('friend') }), machines[1]!]);
        const callsBeforeFriend = transport.calls.length;
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', input)).pages[0]?.status)
            .toEqual({ state: 'needs_machine' });
        expect(transport.calls).toHaveLength(callsBeforeFriend);
        const chosenSupplier = await createUiRegistryActionExecuteV1(account, port)({ actionId: 'registries.items.list', input,
            context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, externalActionTarget: { kind: 'machine', machineId: 'supplier-a' } } });
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(chosenSupplier).pages[0]?.machineId).toBe('supplier-a');
        expect(transport.calls.slice(callsBeforeFriend).map(call => call.machineId)).toEqual(['supplier-a']);
        await publishMachineInventoryForTest(account.accountLifetime.scope, machines);
        recordMachineRequestFailed({ serverId: account.serverId, accountId: account.accountId, machineId: 'supplier-a' });
        phase = 'unreachable supplier and explicit retry';
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', input)).pages[0]?.status)
            .toEqual({ state: 'needs_machine' });
        const retry = createUiRegistryActionExecuteV1(account, port);
        transport.unreachableList = true;
        const callsBeforeRetry = transport.calls.length;
        const retried = await retry({ actionId: 'registries.items.list', input,
            context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } });
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(retried).pages[0]?.status.state).toBe('unreachable');
        expect(transport.calls).toHaveLength(callsBeforeRetry + 1);
        expect(transport.calls.at(-1)?.machineId).toBe('supplier-a');
        transport.unreachableList = false;
        const publicModel = normalizePluginInstalledUiDeclarations({}, undefined, model.installedPackagesById[pluginId], [
            projectPluginRegistrySourceDeclarationV1({ pluginId, pluginVersion: '1.0.0', definition: {
                ...entry.definition, url: 'https://github.com/acme/skills',
            } }),
        ]);
        projected = unionPluginUiProjections([{ machineId: 'supplier-a', serverId: account.serverId, phase: 'retainedOffline',
            interactionEnabled: false, projection: publicModel }]).pluginUiProjection;
        await act(async () => { screen.tree.update(content()); });
        await publishMachineInventoryForTest(account.accountLifetime.scope, []);
        setRuntimeFetch(async (url, init) => String(url) === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL
            ? new Response(null, { status: 503 }) : new URL(String(url)).origin === new URL(homes.homes.home!.serverUrl).origin
            ? homes.fetch(url, init)
            : Response.json(String(url).includes('/commits/') ? { sha: '1'.repeat(40) } : { sha: '2'.repeat(40), tree: [] }));
        const callsBeforeDirect = transport.calls.length;
        phase = 'public Git source without any online supplier';
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', input)).pages[0]?.status.state).toBe('ok');
        expect(transport.calls.length).toBe(callsBeforeDirect);
        projected = unionPluginUiProjections([]).pluginUiProjection;
        phase = 'supplier retirement and memo withdrawal';
        await act(async () => { screen.tree.update(content()); });
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].parse(await host.execute('registries.sources.list', { kind: 'skill' })).sources.some(source => source.id === entry.id)).toBe(false);
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list', { kind: 'skill', sourceIds: [entry.id] })).pages).toEqual([]);
        await homes.switchAccount('home', 'another-account');
        phase = 'Account retirement';
        expect(readCurrentAppShellPluginUiProjection({ scope: account, declarationsOnly: true })).toBeNull();
        await expect(host.execute('registries.sources.list', {})).rejects.toThrow();
    } finally {
        transport.unreachableList = false;
        clearMachineRequestReachabilityForTest();
        storage.setState({ machines: previousActiveMachines, machineListByServerId: previousMachines, machineListStatusByServerId: previousStatuses });
        await act(async () => { screen.tree.unmount(); });
    }
});

it('uses the Store Machine choice for search and detail instead of the first live Machine', async () => {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-store-machine.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const identity = 'srv_registry_store_machine';
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, identity);
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope(account.accountLifetime.scope);
    storage.getState().applySettingsForScope(account.accountLifetime.scope, { ...storage.getState().settings,
        ...machineAdministrationTargetPreferencesFixture({ 'plugins.home': { serverIdentityId: identity, machineId: 'store-selected' } })}, 1);
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const inventory = [createMachineFixture({ id: 'first-live', createdAt: 2, activeAt: Date.now(), ...heldBy(account.accountId) }),
        createMachineFixture({ id: 'store-selected', createdAt: 1, activeAt: Date.now() })];
    await publishMachineInventoryForTest(account.accountLifetime.scope, inventory);
    transport.calls.length = 0;
    const { useRegistryItem } = await import('./useRegistryItem');
    const { useRegistryActionRead } = await import('./useRegistryActionRead');
    const result = await renderHook(() => ({
        search: useRegistryItems({ kind: 'browserExtension', sourceIds: ['builtin:chrome-web-store'], query: 'ublock' }),
        detail: useRegistryItem({ kind: 'browserExtension', sourceId: 'builtin:chrome-web-store', itemId: 'eimadpbcbfnmbkopoojfekhnkhdbieeh' }),
        update: useRegistryActionRead('registries.updates.check', {}, value => value, undefined, false),
    }));
    await waitForHomeGovernance(() => expect(result.getCurrent().search.items.map(item => item.title)).toContain('Dark Reader'));
    await waitForHomeGovernance(() => expect(result.getCurrent().detail.item?.summary.title).toBe('Dark Reader'));
    const calls = transport.calls.filter(call => 'sourceId' in call.payload && call.payload.sourceId === 'builtin:chrome-web-store');
    expect(new Set(calls.map(call => call.payload.op))).toEqual(new Set(['list', 'read']));
    expect(new Set(calls.map(call => call.machineId))).toEqual(new Set(['store-selected']));
    // A catalog choice cannot narrow the existing Account-wide update carrier contract.
    expect(result.getCurrent().update.externalActionTarget).toBeUndefined();
    const beforeInstallRead = transport.calls.length;
    const installRead = await renderHook(() => useRegistryItem({ kind: 'browserExtension', sourceId: 'builtin:chrome-web-store',
        itemId: 'eimadpbcbfnmbkopoojfekhnkhdbieeh' }, true, { installMachineId: 'first-live' }));
    await waitForHomeGovernance(() => expect(installRead.getCurrent().item?.summary.title).toBe('Dark Reader'));
    expect(transport.calls.slice(beforeInstallRead).filter(call => 'sourceId' in call.payload
        && call.payload.sourceId === 'builtin:chrome-web-store').map(call => call.machineId)).toEqual(['first-live']);
});

it('reads through a shared computer in the Store only after the person chose it, and never puts it in a link before', async () => {
    const source: RegistrySourceV1 = { id: 'store-private-git', title: 'Private Git', format: 'git', kinds: ['skill'],
        url: 'https://git.store.example.test/a/b.git', enabled: true, addedAt: 0 };
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-store-shared-only.test', {
        key: 'registry-sources', value: { v: 2, sources: [source], disabledSourceIds: [] },
    });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_registry_store_shared_only');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope(account.accountLifetime.scope);
    storage.getState().applySettingsForScope(account.accountLifetime.scope, { ...storage.getState().settings,
        ...machineAdministrationTargetPreferencesFixture({})}, 1);
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'friend-only', activeAt: Date.now(),
        presenceProtocolVersion: 1, isShared: true, ...heldBy('friend') })]);
    transport.calls.length = 0;
    const { StoreMachineSelectionContext, StoreMachineSelectionProvider, useStoreMachineScope } = await import('@/components/settings/plugins/model/useStoreMachineScope');
    const { useOpenStoreCategory } = await import('@/components/store/catalog/useStoreOpenReference');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const navigate = vi.fn();
    const navigation = { push: navigate, pushRetainingCurrent: navigate, replace: () => {}, back: () => {}, setParams: () => {} };
    const hook = await renderHook(() => ({ registry: useRegistryItems({ kind: 'skill', sourceIds: [source.id] }),
        openCategory: useOpenStoreCategory(), shown: useStoreMachineScope(), store: React.useContext(StoreMachineSelectionContext) }), {
        wrapper: ({ children }: React.PropsWithChildren) => <DestinationInstanceHost tabId="shared-only" ref={{ kind: 'plugins', params: {} }}
            pathname="/plugins" focused visible navigation={navigation}><StoreMachineSelectionProvider presented
            accountScope={account.accountLifetime.scope}>{children}</StoreMachineSelectionProvider></DestinationInstanceHost> });
    const linkedMachine = async () => {
        await act(async () => { hook.getCurrent().openCategory('featured', source.id); });
        return new URL(navigate.mock.calls.at(-1)![0], 'https://app.test').searchParams.get('machine');
    };
    const friend = { serverId: 'srv_registry_store_shared_only', machineId: 'friend-only' };
    // The page still settles on the only online computer: it labels the page.
    await waitForHomeGovernance(() => expect(hook.getCurrent().shown).toEqual(friend));
    await waitForHomeGovernance(() => expect(hook.getCurrent().registry.loading).toBe(false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect({ failures: hook.getCurrent().registry.sourceFailures.map(failure => failure.status.state),
        reached: transport.calls.map(call => call.machineId) }).toEqual({ failures: ['needs_machine'], reached: [] });
    expect(await linkedMachine()).toBeNull();

    await act(async () => { await hook.getCurrent().store!.selection.selectTarget({ serverIdentityId: friend.serverId, machineId: friend.machineId }); });
    await waitForHomeGovernance(() => expect(new Set(transport.calls.map(call => call.machineId))).toEqual(new Set(['friend-only'])));
    await waitForHomeGovernance(() => expect(hook.getCurrent().registry).toMatchObject({ loading: false, sourceFailures: [] }));
    expect(JSON.parse((await linkedMachine())!)).toEqual(friend);
});

it('fetches a built-in catalog skill kept outside GitHub through a shared computer with a request that names only the skill', async () => {
    const picks = BUILT_IN_REGISTRY_SOURCES_V1.find(source => source.url === DEFAULT_CURATED_MARKETPLACE_SOURCE_URL)!;
    const repo = 'https://git.picks.example.test/team/skills.git';
    const features = createRootLayoutFeaturesResponse();
    if (!tryWriteServerEnabledBitInPlace(features, 'machines.transfer', true)) throw new Error('Missing transfer feature');
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-shared-files.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', { serverFeatures: features, handleExternalRequest: async url => url === picks.url ? Response.json({
        source: { id: picks.id, sourceUrl: picks.url, title: picks.title, kind: 'curated' }, freshness: { state: 'fresh', fetchedAtMs: 1 },
        entries: [], diagnostics: [], picks: [{ kind: 'skill', format: 'git', sourceUrl: repo, itemId: 'review' }] }) : null });
    onTestFinished(async () => { transport.skillRead = undefined; await standardCleanup(); await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_registry_shared_files');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'friend-only', activeAt: Date.now(),
        kind: 'persistent', isShared: true, ...heldBy('friend'), daemonState: { status: 'running', transfer: { supported: { import: true, export: true },
            listenerClasses: { loopback_http: { enabled: true, configured: true, active: true },
                tailscale_serve_https: { enabled: false, configured: false, active: false } }, lifecycle: { mode: 'lazy_idle_shutdown', version: 1 } } } })]);
    const host = await createUiRegistryHostV1(account, createUiPromptLibraryArtifactStore(account.workflowArtifacts, account).organization!, {});
    const listed = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.list'].parse(await host.execute('registries.items.list',
        { kind: 'skill', sourceIds: [picks.id] })).pages[0]!.items[0]!;
    const skill = createPromptRegistrySkillFixture({ sourceId: picks.id, itemId: listed.itemId, title: 'Review',
        files: [{ path: 'SKILL.md', content: '---\nname: review\ndescription: Review\n---\n' }] }).item;
    transport.skillRead = { ...skill, payload: { ...skill.payload, skill: { ...skill.payload.skill, ref: { ...skill.payload.skill.ref, repo } } } };
    transport.calls.length = 0;
    const pointer = { sourceId: picks.id, itemId: listed.itemId, version: skill.summary.version! };
    // The fixture computer has no files to give; what matters is whom the App asks, and with what.
    await host.filesForPointer(pointer).catch(() => undefined);
    expect(transport.calls.map(({ machineId, method, payload, authorization }) => ({ machineId, method, payload, authorization }))).toEqual([
        { machineId: 'friend-only', method: 'daemon.registries.fetch', authorization: undefined, payload: { op: 'read', kind: 'skill', ...pointer } },
        { machineId: 'friend-only', method: 'daemon.directTransfer.export.prepare', authorization: undefined,
            payload: { t: 'prompt_registry_download_v1', kind: 'skill', ...pointer } },
    ]);
});

it('asks for a computer on the browser extension page while only a shared one is online, and loads once it is chosen', async () => {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-store-shared-page.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', { handleExternalRequest: async () => new Response(null, { status: 503 }) });
    const restorePopoverGlobals = withPopoverWebGlobals();
    onTestFinished(async () => { await standardCleanup(); restorePopoverGlobals(); await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_registry_shared_page');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope(account.accountLifetime.scope);
    storage.getState().applySettingsForScope(account.accountLifetime.scope, { ...storage.getState().settings,
        ...machineAdministrationTargetPreferencesFixture({})}, 1);
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    transport.calls.length = 0;
    await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: 'friend-only', activeAt: Date.now(),
        presenceProtocolVersion: 1, isShared: true, ...heldBy('friend') })]);
    const { Directory } = await import('@/components/store/StoreKindPage');
    const { StoreScreen } = await import('@/components/store/StoreScreen');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const { MachineAdministrationTargetSelector } = await import('@/components/settings/machines/MachineAdministrationTargetSelector');
    const navigation = { push: () => {}, pushRetainingCurrent: () => {}, replace: () => {}, back: () => {}, setParams: () => {} };
    const page = await renderScreen(<DestinationInstanceHost tabId="shared-page" ref={{ kind: 'plugins',
        params: { view: 'kind', kind: 'browserExtension' } }} pathname="/plugins" focused visible navigation={navigation}>
        <AppPaneProvider><StoreScreen /></AppPaneProvider>
    </DestinationInstanceHost>);
    const card = () => page.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'store.kind.browserExtension.needsMachine');
    const selector = () => page.findAllByType(MachineAdministrationTargetSelector)[0]!.props;
    await waitForHomeGovernance(() => expect(selector().selection.state.kind).toBe('online'));
    expect(card()).toBeTruthy();
    await act(async () => { card()!.props.action.onPress(); });
    expect(selector().chipOpen).toBe(true);
    expect(transport.calls).toEqual([]);
    // The shared computer is already the selected row: pressing that row is the person's choice.
    expect(selector().selection.selectedTarget?.machineId).toBe('friend-only');
    const { reportPopoverContentLayout } = await import('@/dev/testkit/harness/popoverHarness');
    await act(async () => { reportPopoverContentLayout(page.tree, { width: 320, height: 400 }); });
    const row = 'store.browserExtension.machine.picker-option:friend-only';
    await waitForHomeGovernance(() => expect(page.findHostByTestId(row)).not.toBeNull());
    await page.pressByTestIdAsync(row);
    await waitForHomeGovernance(() => expect(page.findAllByType(Directory).flatMap(node => node.props.rows).map(row => row.title)).toContain('Dark Reader'));
    expect(new Set(transport.calls.map(call => call.machineId))).toEqual(new Set(['friend-only']));
});

it('opens a native catalog category with the only online Store Machine and one catalog indicator', async () => {
    const fixture = await createPlainPromptLibraryCatalogHomeFixture('https://registry-store-native-category.test', {
        key: 'registry-sources', value: { v: 2, sources: [], disabledSourceIds: [] },
    }, 'updated', { handleExternalRequest: async () => new Response(null, { status: 503 }) });
    const restorePopoverGlobals = withPopoverWebGlobals();
    onTestFinished(async () => { await standardCleanup(); restorePopoverGlobals(); await fixture.dispose(); });
    await setServerProfileIdentityForUrl(fixture.home.serverUrl, 'srv_registry_native_category');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    await storage.getState().activateSettingsScope(account.accountLifetime.scope);
    storage.getState().applySettingsForScope(account.accountLifetime.scope, { ...storage.getState().settings,
        ...machineAdministrationTargetPreferencesFixture({})}, 1);
    storage.getState().activateProfileScope(account.accountLifetime.scope);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const machine = createMachineFixture({ id: 'category-machine', activeAt: Date.now(), presenceProtocolVersion: 1, ...heldBy(account.accountId) });
    transport.calls.length = 0;
    transport.chromeCategoryFailures = 1;
    onTestFinished(() => { transport.chromeCategoryFailures = undefined; });
    const categoryCalls = () => transport.calls.filter(call => call.payload.op === 'list'
        && call.payload.categoryId === 'category-lifestyle.shopping');
    const alternative = createMachineFixture({ id: 'another-category-machine', activeAt: Date.now(), presenceProtocolVersion: 1 });
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine, alternative]);
    const { Directory } = await import('@/components/store/StoreKindPage');
    const { StoreScreen } = await import('@/components/store/StoreScreen');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const navigate = vi.fn();
    const navigation = { push: navigate, pushRetainingCurrent: navigate, replace: () => {}, back: () => {}, setParams: () => {} };
    const kindPage = await renderScreen(<DestinationInstanceHost tabId="native-category" ref={{ kind: 'plugins',
        params: { view: 'kind', kind: 'browserExtension', browserProfile: 'selected-profile' } }} pathname="/plugins" focused visible navigation={navigation}>
        <AppPaneProvider><StoreScreen /></AppPaneProvider>
    </DestinationInstanceHost>);
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const { MachineAdministrationTargetSelector } = await import('@/components/settings/machines/MachineAdministrationTargetSelector');
    const unavailable = kindPage.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'store.kind.browserExtension.needsMachine');
    expect(unavailable).toBeTruthy();
    expect(transport.calls.filter(call => 'sourceId' in call.payload && call.payload.sourceId === 'builtin:chrome-web-store')).toEqual([]);
    await act(async () => { unavailable!.props.action.onPress(); });
    expect(kindPage.findAllByType(MachineAdministrationTargetSelector)[0]!.props.chipOpen).toBe(true);
    await act(async () => { await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]); });
    await waitForHomeGovernance(() => {
        const directory = kindPage.findAllByType(Directory).find(node => node.props.kind === 'browserExtension');
        const group = directory?.props.groups.find((group: DirectoryGroup) => group.category?.categoryId === 'featured');
        expect(group?.category).toEqual({ categoryId: 'featured', catalogSourceId: 'builtin:chrome-web-store', total: 1 });
        expect(directory?.props.groupAction?.(group?.key)).toMatchObject({ kind: 'link', onPress: expect.any(Function) });
    });
    const directory = kindPage.findAllByType(Directory).find(node => node.props.kind === 'browserExtension')!;
    const group = directory.props.groups.find((group: DirectoryGroup) => group.category?.categoryId === 'featured')!;
    await act(async () => { directory.props.groupAction(group.key).onPress(); });
    const destination = new URL(navigate.mock.calls.at(-1)![0], 'https://app.test');
    expect(destination.searchParams.get('category')).toBe('featured');
    expect(destination.searchParams.get('catalogSource')).toBe('builtin:chrome-web-store');
    expect(destination.searchParams.get('browserProfile')).toBe('selected-profile');
    expect(JSON.parse(destination.searchParams.get('machine')!)).toEqual({ serverId: 'srv_registry_native_category', machineId: 'category-machine' });
    const deferredRow = 'store.kind.browserExtension.category.category-lifestyle.shopping';
    expect(kindPage.findHostByTestId(deferredRow)).not.toBeNull();
    expect(categoryCalls()).toHaveLength(0);
    await kindPage.pressByTestIdAsync(deferredRow);
    const deferredDestination = new URL(navigate.mock.calls.at(-1)![0], 'https://app.test');
    expect(deferredDestination.searchParams.get('category')).toBe('category-lifestyle.shopping');
    expect(deferredDestination.searchParams.get('catalogSource')).toBe('builtin:chrome-web-store');
    await kindPage.unmount();
    const { CollectionConditionTokens } = await import('@happier-dev/plugin-ui/components');
    const filteredPage = await renderScreen(<DestinationInstanceHost tabId="native-category-filter" ref={{ kind: 'plugins',
        params: { view: 'kind', kind: 'browserExtension', filters: JSON.stringify({ source: { include: ['builtin:chrome-web-store'], exclude: [] } }) } }}
        pathname="/plugins" focused visible navigation={navigation}>
        <AppPaneProvider><StoreScreen /></AppPaneProvider>
    </DestinationInstanceHost>);
    await waitForHomeGovernance(() => expect(filteredPage.findAllByType(Directory).flatMap(node => node.props.rows).map(row => row.title)).toContain('Dark Reader'));
    // The route's source condition is stated by the kind page itself: no token line.
    expect(filteredPage.findAllByType(CollectionConditionTokens)).toHaveLength(0);
    await filteredPage.unmount();
    const { StoreCategoryPage } = await import('@/components/store/discover/StoreDiscoverPages');
    const { StoreDirectory } = await import('@/components/store/discover/StoreDirectorySection');
    const screen = await renderScreen(<AppPaneProvider><StoreCategoryPage categoryId="featured" catalogSourceId="builtin:chrome-web-store" /></AppPaneProvider>);
    await waitForHomeGovernance(() => expect(screen.findAllByType(StoreDirectory).flatMap(node => node.props.sections as readonly StoreDirectorySectionInput[])
        .flatMap(section => section.items).map(item => item.title)).toEqual(['Dark Reader']));
    await screen.unmount();
    const opened = await renderScreen(<AppPaneProvider><StoreCategoryPage
        categoryId={deferredDestination.searchParams.get('category')!}
        catalogSourceId={deferredDestination.searchParams.get('catalogSource')} /></AppPaneProvider>);
    const retry = 'store.category.unavailable.retry';
    await waitForHomeGovernance(() => expect(opened.findHostByTestId(retry)).not.toBeNull());
    expect(opened.getTextContent()).toContain('Shopping');
    expect(categoryCalls()).toHaveLength(1);
    expect(opened.findHostByTestId('store.category.missing')).toBeNull();
    await opened.pressByTestIdAsync(retry);
    await waitForHomeGovernance(() => expect(opened.findAllByType(StoreDirectory).flatMap(node => node.props.sections as readonly StoreDirectorySectionInput[])
        .flatMap(section => section.items).map(item => item.title)).toEqual(['Keepa']));
    expect(categoryCalls().map(call => call.machineId)).toEqual(['category-machine', 'category-machine']);
});
