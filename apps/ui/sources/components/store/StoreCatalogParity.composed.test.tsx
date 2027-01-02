import { STORE_COPY_UPDATE_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import {
    PROFILE_RECORDS_ROUTE_V1, PROFILE_RECORD_READ_ROUTE_V1, ProfileRowMutationV1Schema,
    ProfileRowReadRequestV1Schema, type ProfileRowV1,
} from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import * as React from 'react';
import { beforeEach, expect, it, onTestFinished, vi, type Mock } from 'vitest';
import { act, createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createPlainArtifactHomeFixture, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createRegistryPluginCatalogFixture } from '@/dev/testkit/fixtures/registryPluginCatalog';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { COMMUNITY_INDEX_HTTP_PATH_V1, COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, CommunityIndexListingReadV1Schema,
    type RegistryKindV1, type RegistrySourceV1 } from '@happier-dev/protocol/registries';
import { createCommunityIndexUpdatesFixtureResponse } from '@/dev/testkit/fixtures/communityIndexUpdates';
import type { ActionInputForm } from '@/components/plugins/actions/actionInputForm';
import type { IModal } from '@/modal';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

installPromptRegistriesCommonModuleMocks({
    storage: original => original(),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key, params) =>
            typeof params?.shown === 'string' && key.startsWith('capabilities.store.community.listing.')
                ? `${key} (${params.shown})`
                : key });
    },
});
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
await Promise.all([import('@/auth/storage/tokenStorage'), import('@/sync/domains/server/serverRuntime'),
    import('@/sync/domains/state/storage'), import('@/utils/system/runtimeFetch'),
    import('@/sync/runtime/orchestration/appliedActiveServerRuntime')]);
const { StoreListingController } = await import('./StoreListingController');
const { StoreListingBody } = await import('./StoreListing');
const { useCrewStoreUpdate } = await import('@/components/settings/crews/useCrewBrowse');
const { RegistrySourcesUnavailable } = await import('@/components/capabilities/add/RegistrySourcesUnavailable');
const { StoreDiscoverItemMark } = await import('./discover/StoreDirectorySection');
const { StoreDiscover } = await import('./StoreDiscover');
const { StoreDiscoverRegistryIdentityScope } = await import('./catalog/StoreDiscoverRegistryIdentityScope');
const { StoreRegistryIdentityProvider } = await import('./catalog/StoreRegistryIdentity');
const { useRegistryItems } = await import('@/registries/useRegistryItems');
const { StoreItemMark } = await import('./catalog/StoreItemMark');
const { useRegistryItem } = await import('@/registries/useRegistryItem');
const { admitRegistrySummaryMark } = await import('@/registries/registryBrandMark');
const { HappierBrandMark } = await import('@/components/ui/media/HappierBrandMark');
const { PluginMark } = await import('@/components/settings/plugins/PluginMark');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { DestinationInstanceContext } = await import('@/components/appShell/workspace/destinationInstanceContext');
// The shared dialog boundary is in place before this file's imports run; the cases answer through its own spies.
const dialogs = (await import('@/modal')).Modal as unknown as { show: Mock<IModal['show']>; confirm: Mock<IModal['confirm']> };
type ListingState = import('./StoreListingController').StoreListingState;

beforeEach(() => {
    dialogs.show.mockReset().mockReturnValue('action-form');
    dialogs.confirm.mockReset().mockResolvedValue(true);
});

function DiscoverMarkFromListing(props: React.ComponentProps<typeof StoreDiscoverItemMark>) {
    const reference = props.item.reference;
    const list = useRegistryItems({ kind: reference.type === 'registryItem' ? reference.kind : 'plugin',
        sourceIds: reference.type === 'registryItem' ? [reference.sourceId] : [] }, reference.type === 'registryItem');
    return <StoreRegistryIdentityProvider items={list.items}><StoreDiscoverItemMark {...props} /></StoreRegistryIdentityProvider>;
}

it('D7 draws curated app marks from one source listing without acquiring app payloads', async () => {
    const commit = 'b'.repeat(40);
    const sourceId = 'builtin:compose-catalog';
    const choices = [{ itemId: 'uptime-kuma', title: 'Uptime Kuma', logo: 'svgs/uptime-kuma.svg' },
        { itemId: 'healthchecks', title: 'Healthchecks', logo: 'svgs/healthchecks.svg' }];
    const payloadReads: string[] = [];
    let indexReads = 0;
    const { answer, sourceId: curatedSource, sourceUrl } = await setup('curated-list-marks', 'plugin', async url => {
        if (url === 'https://api.github.com/repos/coollabsio/coolify/commits/HEAD') return Response.json({ sha: commit });
        if (url.endsWith('/templates/service-templates.json')) {
            indexReads += 1;
            return Response.json(Object.fromEntries(choices.map(choice => [choice.itemId, { name: choice.title, logo: choice.logo }])));
        }
        if (url.endsWith('.yaml') || url.endsWith('.yml')) {
            payloadReads.push(url);
            return new Response(null, { status: 429 });
        }
        return null;
    });
    const { MarketplaceIndexSourceSnapshotV1Schema } = await import('@happier-dev/protocol/marketplace');
    const items = choices.map(choice => ({ id: choice.itemId, title: choice.title,
        reference: { type: 'registryItem' as const, kind: 'app' as const, sourceId, itemId: choice.itemId } }));
    answer('/catalog.json', { body: MarketplaceIndexSourceSnapshotV1Schema.parse({
        source: { id: curatedSource, title: 'Picks', kind: 'curated', sourceUrl },
        freshness: { state: 'fresh', fetchedAtMs: 1 }, entries: [], diagnostics: [],
        discovery: { items, categories: [], jobs: [] },
    }) });
    const screen = await renderScreen(<StoreDiscover demand={{ presented: true }} project={null}>
        {({ presented }) => <StoreDiscoverRegistryIdentityScope items={items} presented={presented}>
            {items.map(item => <StoreDiscoverItemMark key={item.id} item={{ ...item, key: item.id,
                sourceId: curatedSource, kind: 'app', description: null }} />)}
        </StoreDiscoverRegistryIdentityScope>}
    </StoreDiscover>);
    await waitForHomeGovernance(() => expect(indexReads).toBeGreaterThan(0));
    await flushHookEffects();
    expect(payloadReads).toEqual([]);
    expect(indexReads).toBe(1);
    expect(screen.findAllByType(HappierBrandMark).map(mark => mark.props.brand.light)).toEqual(
        choices.map(choice => ({ uri: `https://raw.githubusercontent.com/coollabsio/coolify/${commit}/public/${choice.logo}` })));
});

async function setup(suffix: string, kind: 'browserExtension' | 'mcpServer' | 'plugin' | 'app' | 'starter' | 'agent' | 'asset' | 'workflow' | 'botTemplate' | 'crew' | 'theme',
    handleExternalRequest?: (url: string, init?: RequestInit) => Promise<Response | null>, sourceServerUrl?: string,
    alsoKinds: readonly RegistryKindV1[] = [],
    offersCommunity = kind === 'asset' || kind === 'workflow' || kind === 'botTemplate' || kind === 'crew' || kind === 'theme',
    offersConnectedCommunity = false, configuredSources?: readonly RegistrySourceV1[]) {
    const serverUrl = `https://store-parity-${suffix}.test`;
    const sourceUrl = `${sourceServerUrl ?? serverUrl}${kind === 'asset' || kind === 'workflow' || kind === 'botTemplate' || kind === 'crew' || kind === 'theme' ? '/v1/community-index' : ''}/catalog.json`;
    const sourceId = deriveMarketplaceSourceId(sourceUrl);
    const source: RegistrySourceV1 = { id: sourceId, title: 'Catalog', url: sourceUrl,
        format: kind === 'mcpServer' ? 'mcp-registry' : kind === 'agent' ? 'acp-registry' : 'happier-catalog', kinds: [kind, ...alsoKinds], enabled: true, addedAt: 1 };
    const serverIdentityId = `srv_store_parity_${suffix}`;
    const { upsertServerProfile, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    await upsertServerProfile({ serverUrl, name: 'Store' });
    // The Crew journeys address the Home by the id this fixture signs in with; an identity would give it a second one.
    if (kind !== 'crew') await setServerProfileIdentityForUrl(serverUrl, serverIdentityId);
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, sources: configuredSources ?? [source], disabledSourceIds: [] } }] });
    type Answer = { body: unknown };
    type Route = Answer | { select: (input: unknown) => Answer | Promise<Answer> };
    const routes = new Map<string, Route>();
    let transport: ((path: string, init?: RequestInit) => Promise<Response | null>) | undefined;
    const baseFeatures = createRootLayoutFeaturesResponse();
    const serverFeatures = {
        ...baseFeatures,
        features: { ...baseFeatures.features, workflows: { enabled: true },
            communityIndex: { enabled: offersCommunity } },
    };
    if (offersConnectedCommunity) {
        const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
        expect(tryWriteServerEnabledBitInPlace(serverFeatures, 'happierCloud.publishToCommunity', true)).toBe(true);
    }
    const offeredFeatures = offersCommunity || offersConnectedCommunity ? { serverFeatures } : {};
    const fixture = await createPlainArtifactHomeFixture(serverUrl, { accountId: 'alice', currentAccount: true, handleExternalRequest,
        ...offeredFeatures,
        handleRequest: async (path, init) => {
            const catalogResponse = await catalog.handle(path, init);
            if (catalogResponse) return catalogResponse;
            const transported = await transport?.(path, init);
            if (transported) return transported;
            if (init?.method === 'POST' && path === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1) {
                return createCommunityIndexUpdatesFixtureResponse(JSON.parse(String(init.body)), slug => {
                    const listingPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings/${encodeURIComponent(slug)}`;
                    const listing = routes.get(`GET ${listingPath}`) ?? routes.get(listingPath);
                    if (!listing || 'select' in listing) return undefined;
                    const { summary } = CommunityIndexListingReadV1Schema.parse(listing.body);
                    return { slug, status: 'live', kind: summary.kind, version: summary.version };
                });
            }
            const route = routes.get(`${init?.method ?? 'GET'} ${path}`) ?? routes.get(path)
                ?? routes.get(path.split('?')[0]!);
            if (!route) return null;
            const response = 'select' in route ? await route.select(JSON.parse(String(init?.body ?? 'null'))) : route;
            return Response.json(response.body);
        } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    if (offersCommunity || offersConnectedCommunity) {
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId: fixture.home.id, snapshot: { status: 'ready', features: serverFeatures } });
    }
    await fixture.hydrateAccountSettings();
    if (kind === 'asset') {
        // This fixture has no connected Sync. Publish its initially empty asset-pack inventory.
        const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { storage } = await import('@/sync/domains/state/storage');
        const state = storage.getState();
        state.applyArtifacts([], state.artifacts, [ASSET_PACK_ARTIFACT_KIND_V1]);
    }
    return { sourceId, sourceUrl, serverUrl, serverIdentityId, fixture,
        serve: (handler: NonNullable<typeof transport>) => { transport = handler; },
        answer: (path: string, route: Route) => { routes.set(path, route); } };
}

it('uses a pinned Store Workflow bundle in the recipient Home without creating an Automation', async () => {
    const { answer, fixture, sourceId } = await setup('workflow-use', 'workflow');
    const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { WorkflowDefinitionArtifactBodyV1ReadSchema, WorkflowDefinitionArtifactHeaderV1ReadSchema } =
        await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const source = { sourceId, itemId: 'daily-summary', version: '2' };
    const memberRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const memberKey = '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f';
    const payload = freezeRegistryWorkflowV1({ version: source.version, definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'workflow', id: 'review-child', workflowRef: memberRef, input: {} }] },
        members: [{ sourceRef: memberRef, key: memberKey, title: 'Review', definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review the summary', references: [], attachments: [] } }] } }],
        automations: [{ name: 'Morning timer', triggers: [{ kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } }] }],
    });
    expect(payload).not.toBeNull();
    answer('/v1/community-index/listings/daily-summary/versions/2', { body: { fetchedAt: 1,
        summary: { ...source, kind: 'workflow', title: 'Summarize' }, payload } });
    let state: ListingState = { kind: 'unavailable' };
    await renderScreen(<StoreListingController reference={{ type: 'registryItem', kind: 'workflow', ...source }}
        onClose={() => {}}>{value => { state = value; return null; }}</StoreListingController>);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'workflow', item: expect.anything() }));
    const selected = state as ListingState;
    if (selected.kind !== 'workflow' || !selected.item || !selected.config.detailFooter) throw new Error('Expected the Workflow Use action');
    const useWorkflow = selected.config.detailFooter(selected.item).primary.onPress;
    await act(async () => { await useWorkflow(); });
    const artifacts = fixture.boundary.list();
    expect(artifacts).toHaveLength(2);
    const [child, root] = artifacts;
    const header = WorkflowDefinitionArtifactHeaderV1ReadSchema.parse(decodePlainArtifactStoredContent(root!.header));
    expect(header.metadata.storeCopy).toMatchObject({ lineage: { source }, automations: payload?.automations });
    const rootBody = WorkflowDefinitionArtifactBodyV1ReadSchema.parse(JSON.parse(fixture.boundary.readPlainBody(root!.id)!));
    expect(rootBody.definition.blocks).toMatchObject([{ kind: 'workflow', workflowRef: child!.id }]);
    const childHeader = WorkflowDefinitionArtifactHeaderV1ReadSchema.parse(decodePlainArtifactStoredContent(child!.header));
    expect(childHeader.metadata.storeCopy).toMatchObject({ lineage: { source, memberKey }, automations: [] });
    expect(child!.id).not.toBe(memberKey);
    expect(fixture.requests.filter(request => request.path.startsWith('/v3/automations'))).toEqual([]);
});

it('records first use after the Workflow adoption Action saves a copy in the recipient Home', async () => {
    const { answer, serve, sourceId, fixture } = await setup('workflow-adoption-use', 'workflow');
    const source = { sourceId, itemId: 'incident-review', version: '1' };
    const acceptedWrites: number[] = [];
    let canSave = false;
    serve(async (path, init) => {
        if (path === '/v1/artifacts' && init?.method === 'POST' && !canSave) {
            return Response.json({ error: 'storage_quota_exceeded' }, { status: 413 });
        }
        if (path === '/v1/community-index/listings/incident-review/use' && init?.method === 'POST') {
            acceptedWrites.push(fixture.boundary.list().length);
            return Response.json({ recorded: true });
        }
        return null;
    });
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const definition = { version: 1 as const, inputs: [], defaults: {},
        blocks: [{ kind: 'wait' as const, id: 'review', document: { text: 'Review', references: [], attachments: [] } }] };
    answer('/v1/community-index/listings/incident-review/versions/1', { body: { fetchedAt: 1,
        summary: { ...source, kind: 'workflow', title: 'Review' },
        payload: freezeRegistryWorkflowV1({ version: source.version, definition }) } });
    const { WORKFLOW_STORE_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const take = () => scopedHomeActionExecutor({ serverId: fixture.home.id, accountId: 'alice' })(
        WORKFLOW_STORE_ACTION_IDS_V1.adopt, { source }, { surface: 'ui', authority: 'present_user' });
    expect(await take()).toMatchObject({ ok: false });
    expect(acceptedWrites).toEqual([]);

    canSave = true;
    expect(await take()).toMatchObject({ ok: true });
    expect(acceptedWrites).toEqual([1]);
});

it.each(['delayed', 'refused'] as const)('settles a cold Workflow inventory read before first Use (%s)', async outcome => {
    const sourceUrl = 'https://artifact-demand.example.test/v1/community-index/catalog.json';
    const sourceId = deriveMarketplaceSourceId(sourceUrl);
    const itemId = 'release-checklist';
    const listingPath = `/v1/community-index/listings/${itemId}/versions/`;
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { createWorkflowDefinitionRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
    const { createArtifactInventoryDemandHarness } = await import('@/dev/testkit/harness/artifactInventoryDemandHarness');
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { sync } = await import('@/sync/sync');
    const { t } = await import('@/text');
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Catalog', url: sourceUrl,
            format: 'happier-catalog', kinds: ['workflow'], enabled: true, addedAt: 1 }] } }] });
    const workflowKinds = JSON.stringify([WORKFLOW_DEFINITION_ARTIFACT_KIND_V1]);
    const pending = createDeferred<void>();
    let refuseWorkflow = outcome === 'refused';
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async (url, init) => {
        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({ features: {
                workflows: { enabled: true }, communityIndex: { enabled: true },
            } }));
        }
        if (url.pathname === '/v1/artifacts' && (!init?.method || init.method === 'GET')) {
            const kinds = url.searchParams.get('kinds');
            if (url.searchParams.has('approvalStates') || (refuseWorkflow && kinds === workflowKinds)) {
                return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
            }
        }
        if (!url.pathname.startsWith(listingPath)) return catalog.handle(url.pathname + url.search, init);
        const version = url.pathname.slice(listingPath.length);
        const payload = freezeRegistryWorkflowV1({ version, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check the release', references: [], attachments: [] } }] } });
        return Response.json({ fetchedAt: 1, payload, summary: { sourceId, kind: 'workflow', itemId, version, title: 'Release checklist' } });
    } });
    onTestFinished(async () => { pending.resolve(); await standardCleanup(); await fixture.dispose(); });
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => fixture.accountId, encryptionMode: 'plain' });
    fixture.artifactStore = boundary;
    const { storage } = await import('@/sync/domains/state/storage');
    const scope = storage.getState().settingsScope!;
    storage.setState({ artifacts: {}, artifactsLoaded: false, artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [] });
    if (outcome === 'delayed') fixture.holdList = (_signal, url) =>
        url?.searchParams.get('kinds') === workflowKinds ? pending.promise : Promise.resolve();

    const onOpen = vi.fn();
    const open = (version: string) => renderScreen(<StoreListingBody
        reference={{ type: 'registryItem', kind: 'workflow', sourceId, itemId, version }}
        presentation="pane" onClose={() => {}} onOpen={onOpen} />);
    const first = await open('1');
    const primary = () => first.findByTestId('store.workflow:primary');
    await waitForHomeGovernance(() => expect(primary()).not.toBeNull());
    if (outcome === 'delayed') {
        await waitForHomeGovernance(() => expect(fixture.pages.some(page => page.kinds === workflowKinds)).toBe(true));
        expect(primary()?.props.disabled).toBe(true);
        await act(async () => {
            await expect(sync.fetchArtifactsList({ selection: 'inboxOpen' })).rejects.toThrow();
        });
        expect(first.findByTestId('store.workflow:retry-copy')).toBeNull();
        await act(async () => { pending.resolve(); });
    } else {
        const retry = 'store.workflow:retry-copy';
        await waitForHomeGovernance(() => expect(first.findByTestId(retry)).not.toBeNull());
        expect(primary()?.props.disabled).toBe(true);
        refuseWorkflow = false;
        await first.pressByTestIdAsync(retry);
    }
    await waitForHomeGovernance(() => expect(primary()?.props.disabled).toBe(false));
    expect(first.getTextContent()).toContain(t('common.use'));
    expect(first.findByTestId('store.workflow:retry-copy')).toBeNull();
    expect(boundary.list()).toHaveLength(0);
    await first.pressByTestIdAsync('store.workflow:primary');
    await waitForHomeGovernance(() => expect(boundary.list()).toHaveLength(1));
    const [saved] = boundary.list();
    await first.unmount();

    const returned = await open('2');
    await waitForHomeGovernance(() => expect(returned.getTextContent()).toContain(t('capabilities.store.added')));
    expect(returned.getTextContent()).not.toContain(t('common.update'));
    await returned.pressByTestIdAsync('store.workflow:primary');
    expect(onOpen).toHaveBeenLastCalledWith(createWorkflowDefinitionRoute(saved!.id, scope.serverId));
    expect(boundary.list()).toHaveLength(1);
    await returned.pressByTestIdAsync('store.workflow.duplicate');
    await waitForHomeGovernance(() => expect(boundary.list()).toHaveLength(2));
    const earlier = new Set(boundary.list().map(artifact => artifact.id));
    await returned.pressByTestIdAsync('store.workflow.duplicate');
    await waitForHomeGovernance(() => expect(boundary.list()).toHaveLength(3));
    const separate = boundary.list().find(artifact => !earlier.has(artifact.id));
    await returned.pressByTestIdAsync('store.workflow:primary');
    expect(onOpen).toHaveBeenLastCalledWith(createWorkflowDefinitionRoute(separate!.id, scope.serverId));
    expect(boundary.list()).toHaveLength(3);

    if (outcome === 'refused') {
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        await act(async () => {
            expect(await scopedHomeActionExecutor(scope).confirmed('artifact.delete', { artifactId: separate!.id,
                expectedRevision: { headerVersion: separate!.headerVersion, bodyVersion: separate!.bodyVersion! },
            }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
        });
        expect(boundary.list()).toHaveLength(2);
        expect(storage.getState().artifacts[separate!.id]).toBeUndefined();
        const fallback = boundary.list().find(artifact => artifact.id !== saved!.id)!;
        onOpen.mockClear();
        await returned.pressByTestIdAsync('store.workflow:primary');
        expect(onOpen).toHaveBeenCalledExactlyOnceWith(createWorkflowDefinitionRoute(fallback.id, scope.serverId));
    }
});

it.each([
    ['designTemplate', 'work', 'DESIGN_WORK_ARTIFACT_KIND_V1'],
    ['designSystem', 'system', 'DESIGN_SYSTEM_ARTIFACT_KIND_V1'],
] as const)('shows a saved %s as Added in the directory and opens it in Studio', async (kind, studioView, artifactKindKey) => {
    const { answer, fixture, sourceId } = await setup(`held-${kind}`, 'workflow', undefined, undefined, [kind]);
    const artifactKind = (await import('@happier-dev/protocol/artifacts/artifactKindV1'))[artifactKindKey];
    const { hashRegistryCopyContentV1 } = await import('@happier-dev/protocol/registries');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { buildPluginAppPageRoutePath } = await import('@/components/plugins/pages/pluginAppPageRoutePath');
    const { DESIGN_PLUGIN_ID, DESIGN_STUDIO_ID } = await import('@happier-dev/plugins-design');
    const { StoreDirectory } = await import('./discover/StoreDirectorySection');
    const { t } = await import('@/text');
    const id = '11111111-1111-4111-8111-000000020007';
    const itemId = 'layout';
    const title = 'Layout';
    const source = { sourceId, itemId, version: '1' };
    const storedBody = 'Layout';
    fixture.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id, title, isDecrypted: true,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', ownerAccountId: 'alice',
        rawHeader: { kind: artifactKind, title, storeLineage: { source, baseContentHash: hashRegistryCopyContentV1(storedBody) } },
        body: storedBody,
    }, 'alice'));
    const account = await captureLazyActionAccountContext(fixture.home.id);
    try {
        // The signed Home fixture has no connected Sync. Admit its persisted copy through the real HTTP reader.
        expect((await account.fetchArtifact(id))?.isDecrypted).toBe(true);
    } finally { account.dispose(); }
    const version = '2';
    const reference = { type: 'registryItem', kind, sourceId, itemId, version } as const;
    const frozen = { version, contentBase64: 'IyBMYXlvdXQ=' };
    answer(`/v1/community-index/listings/${itemId}/versions/${version}`, { body: { fetchedAt: 1,
        summary: { sourceId, kind, itemId, title, version },
        payload: kind === 'designSystem' ? { ...frozen, kind, state: 'published' } : { ...frozen, kind },
    } });
    const onOpen = vi.fn();
    const screen = await renderScreen(<>
        <StoreListingBody reference={reference} presentation="pane" onClose={() => {}} onOpen={onOpen} />
        <StoreDirectory testID="held-design" accessibilityLabel="Designs" showKind={false} onOpen={() => {}} onAdd={() => {}}
            sections={[{ key: 'designs', title: 'Designs',
                items: [{ id: itemId, key: itemId, sourceId, kind, title, description: null, reference }] }]} />
    </>);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`store.${kind}:primary`)).not.toBeNull());
    expect(screen.findByTestId('held-design.layout.add.added')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('common.open'));
    expect(screen.getTextContent()).not.toContain(t('common.update'));
    await screen.pressByTestIdAsync(`store.${kind}:primary`);
    expect(onOpen).toHaveBeenLastCalledWith(buildPluginAppPageRoutePath({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID,
        subPath: `${studioView}/${id}` }));
    expect(fixture.boundary.list()).toHaveLength(1);
});

it('preserves a locally edited bundled Prompt until the recipient confirms replacement', async () => {
    const { fixture: publisher, answer: publisherAnswer } = await setup('workflow-prompt-publisher', 'workflow');
    for (const path of ['/v3/automations', '/v3/automations/query']) {
        publisherAnswer(path, { body: { automations: [], nextCursor: null } });
    }
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createWorkflowDefinition, getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { buildMentionRefForKindV1, MENTION_KIND_V1 } = await import('@happier-dev/protocol/runtime/input/mentionRefV1');
    const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
    const { freezeArtifactForStore } = await import('./publish/freezeArtifactForStore');
    const { openStorePayloadPreview, isStoreArtifactPayload } = await import('./catalog/storePayloadPreview');
    const { projectStoredRegistryWorkflowPublicationV1, readStoreWorkflowPromptCandidatesV1 } = await import('@happier-dev/protocol/registries');
    const { WORKFLOW_STORE_ACTION_IDS_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const account = await captureLazyActionAccountContext(publisher.home.id);
    const prompts = [
        { title: 'Review guide', markdown: 'Read the contribution guide before reviewing.' },
        { title: 'Release checklist', markdown: 'Compare the build number with the release list.' },
    ] as const;
    const added = { title: 'Rollout notes', markdown: 'Check the rollout schedule.' };
    const theirs = 'Read the new reviewer handbook.';
    const authoredRoot = 'c56b8ebd-8712-49e8-92a5-c16ee222c9dc';
    const promptIds = ['3f4455fb-7fb7-43dd-aa25-c79b9f1f065f', '511d99de-548e-44be-96bc-1a9d2afd3101', 'e87545d1-ade4-4d1f-8710-4405557c841a'];
    const author = scopedHomeActionExecutor({ serverId: publisher.home.id, accountId: 'alice' });
    const admission = { surface: 'ui', authority: 'present_user' } as const;
    const publish = async (version: string) => {
        const frozen = await freezeArtifactForStore(account.accountLifetime.scope, authoredRoot, new AbortController().signal);
        const content = frozen?.publication.payload;
        if (!content || !isStoreArtifactPayload(content) || content.kind !== 'workflow' || !('format' in content)) {
            throw new Error('Expected the frozen Workflow');
        }
        return projectStoredRegistryWorkflowPublicationV1({ ...content, version });
    };
    const authored = await (async () => {
        try {
            const references = await Promise.all([...prompts, added].map(async ({ title, markdown }, index) => {
                const artifactId = promptIds[index]!;
                await account.createArtifactDocument({ artifactId, header: { kind: 'prompt_doc.v2', v: 1, title, favorite: true },
                    body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) });
                const kind = MENTION_KIND_V1.artifact;
                const ref = buildMentionRefForKindV1(kind, artifactId);
                return { kind, ref, token: formatInlineReferenceTokenV1({ label: title, ref }), label: title };
            }));
            const definition = (rows: typeof references) => ({ version: 1 as const, inputs: [], defaults: {},
                blocks: [{ kind: 'wait' as const, id: 'checklists',
                    document: { text: rows.map(row => row.token).join(' '), references: rows, attachments: [] } }] });
            const metadata = { title: 'Release bundle' };
            const created = await createWorkflowDefinition({ definitionId: authoredRoot, accountLifetime: account.accountLifetime,
                metadata, definition: definition(references.slice(0, 2)) });
            const base = await publish('1');
            const review = await openStorePayloadPreview(base, metadata.title);
            for (const { markdown } of prompts) expect(review?.exactText).toContain(markdown);

            const held = await account.fetchArtifact(promptIds[0]!);
            expect(await author.confirmed('prompt_doc.update', { artifactId: promptIds[0]!, title: prompts[0].title,
                markdown: theirs, expectedRevision: { headerVersion: held!.headerVersion, bodyVersion: held!.bodyVersion },
            }, admission)).toMatchObject({ ok: true });
            const revised = await publish('2');

            await updateWorkflowDefinition({ definitionId: authoredRoot, accountLifetime: account.accountLifetime,
                expectedRevision: created.revision, metadata, definition: definition(references.slice(1)) });
            return { base, revised, replacedReference: await publish('3') };
        } finally { account.dispose(); }
    })();
    const payload = authored.base;

    const { answer, fixture, sourceId } = await setup('workflow-prompt-recipient', 'workflow');
    const source = { sourceId, itemId: 'release-bundle', version: '1' };
    answer('/v1/community-index/listings/release-bundle/versions/1', { body: { fetchedAt: 1,
        summary: { ...source, kind: 'workflow', title: 'Release bundle' }, payload } });
    expect(fixture.boundary.list()).toEqual([]);
    const adoption = await scopedHomeActionExecutor({ serverId: fixture.home.id, accountId: 'alice' }).confirmed(
        WORKFLOW_STORE_ACTION_IDS_V1.adopt, { source }, { surface: 'ui', authority: 'present_user' });
    expect(adoption).toMatchObject({ ok: true });
    const copied = fixture.boundary.list().flatMap(row => {
        const header = decodePlainArtifactStoredContent(row.header);
        return (header as { kind?: string }).kind === 'prompt_doc.v2'
            ? [{ id: row.id, header, body: JSON.parse(fixture.boundary.readPlainBody(row.id)!) }] : [];
    });
    expect(copied.map(row => row.body.markdown)).toEqual(expect.arrayContaining(prompts.map(prompt => prompt.markdown)));
    expect(copied).toHaveLength(2);
    for (const row of copied) expect(row.header).not.toHaveProperty('favorite');
    expect(promptIds.some(id => JSON.stringify(payload).includes(id))).toBe(false);
    const root = fixture.boundary.list().find(row => !copied.some(prompt => prompt.id === row.id));
    expect(root).toBeDefined();
    for (const row of copied) expect(fixture.boundary.readPlainBody(root!.id)).toContain(row.id);
    expect(fixture.requests.filter(request => request.path.startsWith('/v3/automations'))).toEqual([]);

    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate, readStoreCopyWorkflowVersion } = await import('./community/storeCopyUpdate');
    const recipient = captureActiveServerAccountScopeLifetime();
    if (!recipient || !root) throw new Error('Expected the installed Workflow');
    const definitionId = root.id;
    const reopen = () => getWorkflowDefinition({ definitionId, accountLifetime: recipient });
    const saved = await reopen();
    const first = copied.find(row => row.body.markdown === prompts[0].markdown)!;
    const mine = 'Check my team’s contribution rules.';
    const listingPath = '/v1/community-index/listings/release-bundle';
    const offer = (publication: typeof payload) => {
        const version = publication.version;
        const summary = { ...source, version, kind: 'workflow', title: 'Release bundle' };
        answer(listingPath, { body: { status: 'live', summary, markdownDescription: '', galleryKeys: [], cover: null,
            creatorAccountId: null, versions: [{ version, changelog: null, createdAt: 1 }] } });
        answer(`${listingPath}/versions/${version}`, { body: { fetchedAt: 1, summary, payload: publication } });
    };
    const check = (copy = saved) => checkStoreCopyUpdate({ kind: 'workflow', definitionId,
        lineage: copy.metadata.storeCopy!.lineage, definition: copy.definition, recipient });
    const compare = (latestVersion: string) => readStoreCopyWorkflowVersion({ definitionId, latestVersion, recipient });
    const instructions = (definition: typeof saved.definition) => [...readStoreWorkflowPromptCandidatesV1(definition)].map(id =>
        JSON.parse(fixture.boundary.readPlainBody(id)!).markdown);

    offer(payload);
    expect(await check()).toMatchObject({ state: 'up_to_date', locallyModified: false });
    expect((await compare('1')).comparison?.prompts).toBeUndefined();

    offer(authored.revised);
    expect(await check()).toMatchObject({ state: 'update_available' });
    expect((await compare('2')).comparison?.prompts).toEqual([{ key: payload.prompts![0]!.key,
        local: prompts[0], current: { title: prompts[0].title, markdown: theirs } }]);
    expect(readStoreWorkflowPromptCandidatesV1((await compare('2')).definition))
        .toEqual(readStoreWorkflowPromptCandidatesV1(saved.definition));
    const accountCopy = await captureLazyActionAccountContext(fixture.home.id);
    const held = await accountCopy.fetchArtifact(first.id);
    accountCopy.dispose();
    const executor = scopedHomeActionExecutor({ serverId: fixture.home.id, accountId: 'alice' });
    expect(await executor.confirmed('prompt_doc.update', { artifactId: first.id, title: prompts[0].title,
        markdown: mine, expectedRevision: { headerVersion: held!.headerVersion, bodyVersion: held!.bodyVersion },
    }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });

    expect(await check()).toMatchObject({ state: 'needs_choice', memberContentChanged: true });
    expect((await compare('2')).comparison?.prompts).toEqual([{ key: payload.prompts![0]!.key, locallyModified: true,
        local: { title: prompts[0].title, markdown: mine }, current: { title: prompts[0].title, markdown: theirs } }]);
    expect(await applyStoreCopyWorkflowUpdate({ definitionId, expectedRevision: saved.revision,
        latestVersion: '2', mode: 'replace_unedited', recipient })).toMatchObject({ kind: 'needs_choice' });
    const reopened = await reopen();
    expect(instructions(reopened.definition)).toEqual([mine, prompts[1].markdown]);

    expect(await applyStoreCopyWorkflowUpdate({ definitionId, expectedRevision: reopened.revision,
        latestVersion: '2', mode: 'replace_confirmed', recipient })).toMatchObject({ kind: 'replaced' });
    const updated = await reopen();
    expect(instructions(updated.definition)).toEqual([theirs, prompts[1].markdown]);
    expect(JSON.parse(fixture.boundary.readPlainBody(first.id)!).markdown).toBe(mine);

    offer(authored.replacedReference);
    expect(await check(updated)).toMatchObject({ state: 'update_available' });
    expect((await compare('3')).comparison?.prompts).toEqual([
        { key: payload.prompts![0]!.key, local: { title: prompts[0].title, markdown: theirs } },
        { key: authored.replacedReference.prompts![1]!.key, current: added },
    ]);
    expect(await applyStoreCopyWorkflowUpdate({ definitionId, expectedRevision: updated.revision,
        latestVersion: '3', mode: 'replace_unedited', recipient })).toMatchObject({ kind: 'replaced' });
    const replaced = await reopen();
    expect(instructions(replaced.definition)).toEqual([prompts[1].markdown, added.markdown]);

    const [deletedId] = readStoreWorkflowPromptCandidatesV1(replaced.definition);
    const deleted = fixture.boundary.read(deletedId!)!;
    expect(await executor.confirmed('artifact.delete', { artifactId: deleted.id,
        expectedRevision: { headerVersion: deleted.headerVersion, bodyVersion: deleted.bodyVersion! },
    }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    expect(fixture.boundary.read(deleted.id)).toBeNull();

    offer({ ...authored.replacedReference, version: '4' });
    expect(await check(replaced)).toMatchObject({ state: 'needs_choice', memberContentChanged: true });
    expect((await compare('4')).comparison?.prompts).toEqual([
        { key: authored.replacedReference.prompts![0]!.key, current: prompts[1] },
    ]);
});

it('compares and replaces each child Workflow with its own next version after the publisher reorders, adds and renames them', async () => {
    const { fixture: publisher, answer: publisherAnswer } = await setup('workflow-children-publisher', 'workflow');
    for (const path of ['/v3/automations', '/v3/automations/query']) {
        publisherAnswer(path, { body: { automations: [], nextCursor: null } });
    }
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createWorkflowDefinition, getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { freezeArtifactForStore } = await import('./publish/freezeArtifactForStore');
    const { isStoreArtifactPayload } = await import('./catalog/storePayloadPreview');
    const step = (text: string) => ({ version: 1 as const, inputs: [], defaults: {},
        blocks: [{ kind: 'wait' as const, id: 'step', document: { text, references: [], attachments: [] } }] });
    const children = {
        links: { id: '6a0a2f0e-2d0b-4b0e-9a55-0d5a4f1f7c11', title: 'Check links', text: 'Open every link.' },
        build: { id: '7b1b3f1e-3e1c-4c1f-8b66-1e6b5a2a8d22', title: 'Check build', text: 'Compare the build number.' },
        notes: { id: '8c2c4a2e-4f2d-4d2a-9c77-2f7c6b3b9e33', title: 'Check notes', text: 'Read the release notes.' },
    };
    const authoredRoot = '9d3d5b3e-5a3e-4e3b-8d88-3a8d7c4c0f44';
    const rootOf = (...names: (keyof typeof children)[]) => ({ version: 1 as const, inputs: [], defaults: {},
        blocks: names.map(name => ({ kind: 'workflow' as const, id: name, workflowRef: children[name].id })) });
    const authored = await (async () => {
        const account = await captureLazyActionAccountContext(publisher.home.id);
        try {
            const { accountLifetime } = account;
            const publish = async (version: string) => {
                const frozen = await freezeArtifactForStore(accountLifetime.scope, authoredRoot, new AbortController().signal);
                const content = frozen?.publication.payload;
                if (!content || !isStoreArtifactPayload(content) || content.kind !== 'workflow' || !('format' in content)) {
                    throw new Error('Expected the frozen Workflow');
                }
                return { ...content, version };
            };
            const metadata = { title: 'Release bundle' };
            const links = await createWorkflowDefinition({ definitionId: children.links.id, accountLifetime,
                metadata: { title: children.links.title }, definition: step(children.links.text) });
            for (const child of [children.build, children.notes]) await createWorkflowDefinition({ definitionId: child.id,
                accountLifetime, metadata: { title: child.title }, definition: step(child.text) });
            const root = await createWorkflowDefinition({ definitionId: authoredRoot, accountLifetime, metadata,
                definition: rootOf('links', 'build') });
            const base = await publish('1');
            await updateWorkflowDefinition({ definitionId: children.links.id, accountLifetime, expectedRevision: links.revision,
                metadata: { title: 'Check every link' }, definition: step('Open every link twice.') });
            await updateWorkflowDefinition({ definitionId: authoredRoot, accountLifetime, expectedRevision: root.revision,
                metadata, definition: rootOf('notes', 'build', 'links') });
            return { base, next: await publish('2') };
        } finally { account.dispose(); }
    })();
    for (const { id } of Object.values(children)) expect(JSON.stringify(authored)).not.toContain(id);

    const { answer, fixture, sourceId } = await setup('workflow-children-recipient', 'workflow');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { adoptStoreWorkflow } = await import('./community/adoptStoreItem');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate, readStoreCopyWorkflowVersion } = await import('./community/storeCopyUpdate');
    const source = { sourceId, itemId: 'release-bundle', version: '1' };
    for (const payload of [authored.base, authored.next]) answer(`/v1/community-index/listings/release-bundle/versions/${payload.version}`, {
        body: { fetchedAt: 1, summary: { ...source, version: payload.version, kind: 'workflow', title: 'Release bundle' }, payload } });
    answer('/v1/community-index/listings/release-bundle', { body: {
        status: 'live',
        summary: { ...source, version: authored.next.version, kind: 'workflow', title: 'Release bundle' },
        markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
        versions: [{ version: authored.next.version, changelog: null, createdAt: 1 }],
    } });
    const recipient = captureActiveServerAccountScopeLifetime();
    if (!recipient) throw new Error('Expected the recipient Account');
    const definitionId = await adoptStoreWorkflow(source, recipient);
    const read = (id: string) => getWorkflowDefinition({ definitionId: id, accountLifetime: recipient });
    const refs = (definition: Awaited<ReturnType<typeof read>>['definition']) => Object.fromEntries(definition.blocks.flatMap(block =>
        block.kind === 'workflow' ? [[block.id, block.workflowRef]] : []));
    const saved = await read(definitionId);
    const held = refs(saved.definition);
    const links = await read(held.links!);
    const mine = step('Open only the links I changed.');
    await updateWorkflowDefinition({ definitionId: links.definitionId, accountLifetime: recipient,
        expectedRevision: links.revision, metadata: links.metadata, definition: mine });

    const offer = await checkStoreCopyUpdate({ kind: 'workflow', definitionId, lineage: saved.metadata.storeCopy!.lineage,
        definition: saved.definition, recipient });
    expect(offer).toMatchObject({ state: 'needs_choice', latestVersion: authored.next.version });
    if (offer?.state !== 'needs_choice') throw new Error('Expected the edited bundle to offer a choice');
    const compared = await readStoreCopyWorkflowVersion({ definitionId, latestVersion: offer.latestVersion, recipient });
    const pairs = compared.comparison!.members.map(member => [member.local?.title, member.current?.title]);
    expect(pairs).toHaveLength(3);
    expect(pairs).toEqual(expect.arrayContaining([['Check links', 'Check every link'], ['Check build', 'Check build'],
        [undefined, 'Check notes']]));
    expect(compared.comparison!.members.find(member => member.definitionId === held.links)).toMatchObject({
        local: { definition: mine }, current: { definition: step('Open every link twice.') } });
    expect(refs(compared.definition)).toMatchObject({ links: held.links, build: held.build });

    expect(await applyStoreCopyWorkflowUpdate({ definitionId, expectedRevision: saved.revision,
        latestVersion: offer.latestVersion, mode: 'replace_confirmed', recipient })).toMatchObject({ kind: 'replaced' });
    const replaced = await read(definitionId);
    const titles = await Promise.all(Object.entries(refs(replaced.definition)).map(async ([name, id]) => [name, (await read(id)).metadata.title]));
    expect(titles).toEqual([['notes', 'Check notes'], ['build', 'Check build'], ['links', 'Check every link']]);
    expect((await read(held.links!)).definition).toEqual(mine);
});

it('opens a Store Bot copy against its exact Community source', async () => {
    const sourceUrl = 'https://artifact-demand.example.test/v1/community-index/catalog.json';
    const sourceId = deriveMarketplaceSourceId(sourceUrl);
    const { createArtifactInventoryDemandHarness } = await import('@/dev/testkit/harness/artifactInventoryDemandHarness');
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { storage } = await import('@/sync/domains/state/storage');
    const { BotTemplateArtifactV1Schema, BotTemplateArtifactHeaderV1Schema, BotTemplateContentV1Schema,
        projectBotTemplateArtifactHeaderV1 } = await import('@happier-dev/protocol/bots/templates/botTemplateV1');
    const { decodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { resolveArtifactOpenRoute } = await import('@/components/artifacts/artifactBrowserModel');
    const { readBotTemplateRecipientRoute } = await import('@/components/sessions/bots/templates/botTemplateRecipientDestination');
    const source = { sourceId, itemId: 'garden-bot', version: '1' };
    const publication = BotTemplateArtifactV1Schema.parse({
        v: 1,
        state: 'released',
        release: {
            v: 1,
            version: '1.0.0',
            releasedAtMs: 1,
            changelog: 'First release',
            content: BotTemplateContentV1Schema.parse({
                v: 1,
                identity: { name: 'Garden Bot', description: 'Helps with gardens' },
                startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Garden Bot', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Garden Bot', instructions: roleInstructionsFromTextV1('Use native plants.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
                memoryRules: [],

                needs: { software: [], connectedAccounts: [], mcpServers: [] },
            }),
        },
    });
    const header = projectBotTemplateArtifactHeaderV1(publication);
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Catalog', url: sourceUrl,
            format: 'happier-catalog', kinds: ['botTemplate'], enabled: true, addedAt: 1 }] } }] });
    const { createSessionFixture, createPlainSessionByIdResponseFixture, createSessionOwnerViewerFixture }
        = await import('@/dev/testkit/fixtures/sessionFixtures');
    const { createCompactSessionListRowFixture, createSessionReadBatchFetchBoundary }
        = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
    const { buildScopedSessionRouteHref } = await import('@/hooks/session/sessionRouteServerScope');
    const { invalidateSessionListQueryHome } = await import('@/sync/domains/session/listing/sessionListQueryInvalidation');
    const { t } = await import('@/text');
    const { SessionListQueryResponseV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
    const servedBots = new Map<string, ReturnType<typeof createPlainSessionByIdResponseFixture>>();
    let rows: ReturnType<typeof SessionListQueryResponseV1Schema.parse>['sessions'] = [];
    const saveBots = (...bots: ReturnType<typeof createSessionFixture>[]) => {
        servedBots.clear();
        rows = bots.map(bot => {
            const response = createPlainSessionByIdResponseFixture(bot);
            servedBots.set(`/v2/sessions/${bot.id}`, response);
            return { ...createCompactSessionListRowFixture(response.session), viewer: createSessionOwnerViewerFixture(bot),
                responsibleAccountId: null, responsibleAccount: null, effectiveAccess: response.session.effectiveAccess! };
        });
        SessionListQueryResponseV1Schema.parse({ sessions: rows, nextCursor: null, hasNext: false,
            attentionNextCursor: null, attentionHasNext: false });
    };
    let snapshotReads = 0;
    const refresh = createDeferred<void>();
    onTestFinished(() => refresh.resolve());
    const readSessions = createSessionReadBatchFetchBoundary(async input => {
        const bot = servedBots.get(new URL(String(input)).pathname);
        return bot ? Response.json(bot) : null;
    });
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async (url, init) => {
        const path = url.pathname;
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
        }));
        if (path === '/v2/sessions/query') return Response.json({
            sessions: rows,
            nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false,
        });
        if (path === '/v2/sessions/read-batch') {
            snapshotReads += 1;
            if (snapshotReads > 1) await refresh.promise;
            return await readSessions(url.href, init);
        }
        if (servedBots.has(path)) return await readSessions(url.href, init);
        if (url.pathname !== '/v1/community-index/listings/garden-bot/versions/1') return catalog.handle(url.pathname + url.search, init);
        return Response.json({
            fetchedAt: 1,
            summary: { ...source, kind: 'botTemplate', title: 'Garden Bot' },
            payload: { kind: 'botTemplate', version: source.version, artifactKind: header.kind, header, body: JSON.stringify(publication) },
        });
    } });
    onTestFinished(async () => { await standardCleanup(); await fixture.dispose(); });
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => fixture.accountId, encryptionMode: 'plain' });
    fixture.artifactStore = boundary;
    const recipient = captureActiveServerAccountScopeLifetime();
    if (!recipient) throw new Error('Expected the signed-in Store Account');
    const forgetInventory = () => storage.setState({
        artifacts: {}, artifactsLoaded: false, artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [],
    });
    forgetInventory();
    const open = vi.fn();
    const renderListing = () => renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'botTemplate', ...source }}
        presentation="pane" onClose={() => {}} onOpen={open} />);
    const useListing = async () => {
        const expectedOpens = open.mock.calls.length + 1;
        const screen = await renderListing();
        const primary = 'store.botTemplate:primary';
        await waitForHomeGovernance(() => {
            const button = screen.findByTestId(primary);
            expect(button).not.toBeNull();
            expect(button?.props.accessibilityState?.disabled).not.toBe(true);
        });
        await screen.pressByTestIdAsync(primary);
        await waitForHomeGovernance(() => expect(open).toHaveBeenCalledTimes(expectedOpens));
        await screen.unmount();
    };
    await useListing();
    expect(open).toHaveBeenCalledOnce();
    const [destination] = open.mock.calls[0]!;
    expect(destination.pathname).toBe('/bot-template');
    expect(readBotTemplateRecipientRoute(destination.params)).toEqual({
        source: { kind: 'registry', registryItem: source },
        serverId: recipient.scope.serverId,
    });
    const [copy] = boundary.list();
    if (!copy) throw new Error('Expected the Store Bot copy');
    const copyHeader = BotTemplateArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(copy.header));
    expect(copyHeader.storeCopy?.lineage.source).toEqual(source);
    expect(boundary.list().map(row => row.id)).toEqual([copy.id]);
    forgetInventory();
    await useListing();
    expect(open.mock.calls).toEqual([[destination], [destination]]);
    expect(boundary.list().map(row => row.id)).toEqual([copy.id]);
    const route = new URL(resolveArtifactOpenRoute({ id: copy.id, header: copyHeader, sourceServerId: recipient.scope.serverId }), 'https://app.test');
    expect(readBotTemplateRecipientRoute(Object.fromEntries(route.searchParams))).toEqual({
        source: { kind: 'registry', registryItem: source },
        serverId: recipient.scope.serverId,
    });

    const bot = createSessionFixture({ id: 'my-garden-bot', encryptionMode: 'plain' });
    const fromRelease = (sessionId: string, version: string) => createSessionFixture({ ...bot, id: sessionId,
        metadata: { ...bot.metadata!, name: sessionId, bot: { kind: 'bot' }, work: { templateInstance: {
            v: 2, source: { kind: 'registry', registryItem: { ...source, version } },
            acceptedVersion: '1.0.0', acceptedBase: { serverId: recipient.scope.serverId, artifactId: 'accepted-base' },
            installedRole: { id: 'garden-role', revision: { headerVersion: 1, bodyVersion: 1 } },
            installedPreset: { id: 'garden-preset', revision: 1 }, skillIds: {}, mcpServerIds: {}, follow: true,
        } } },
    });
    const matchingCopy = fromRelease(bot.id, source.version);
    const differentRelease = fromRelease('different-release-bot', '2');
    saveBots(matchingCopy, differentRelease);
    await invalidateSessionListQueryHome(recipient.scope.serverId);
    forgetInventory();
    const listing = await renderListing();
    const primary = 'store.botTemplate:primary';
    const expectOpen = () => {
        expect(listing.getTextContent()).toContain(t('botTemplates.yourCopy'));
        expect(listing.getTextContent()).toContain(t('common.open'));
        expect(listing.findByTestId(primary)?.props.accessibilityState?.disabled).not.toBe(true);
    };
    await waitForHomeGovernance(expectOpen);
    expect(snapshotReads).toBe(1);

    const { readSessionListRowsForServerId } = await import('@/sync/domains/session/listing/sessionListRowStateLookup');
    const readBotRow = () => readSessionListRowsForServerId(storage.getState().sessionListBotRowsByServerId,
        recipient.scope.serverId)?.[bot.id];
    const row = readBotRow();
    if (!row) throw new Error('Expected the saved Bot in the roster');
    const metadataVersion = row.metadataVersion + 1;
    await act(async () => {
        storage.getState().applyServerScopedSessionListRows(recipient.scope.serverId,
            [{ ...row, seq: row.seq + 1, metadataVersion }], { source: 'rowOnly', mode: 'append' });
    });
    await flushHookEffects();
    expect(readBotRow()?.metadataVersion).toBe(metadataVersion);
    expect(snapshotReads).toBe(1);
    expectOpen();
    await listing.pressByTestIdAsync(primary);
    expect(open.mock.lastCall).toEqual([buildScopedSessionRouteHref({ sessionId: bot.id, serverId: recipient.scope.serverId })]);

    const anotherCopy = fromRelease('my-second-garden-bot', source.version);
    saveBots({ ...matchingCopy, metadataVersion }, differentRelease, anotherCopy);
    await act(async () => { await invalidateSessionListQueryHome(recipient.scope.serverId); });
    await waitForHomeGovernance(() => expect(snapshotReads).toBe(2));
    expectOpen();
    await listing.pressByTestIdAsync(primary);
    expect(open.mock.lastCall).toEqual([buildScopedSessionRouteHref({ sessionId: bot.id, serverId: recipient.scope.serverId })]);
    await act(async () => { refresh.resolve(); });
    await flushHookEffects();
    await listing.pressByTestIdAsync(primary);
    const { props: chooser } = dialogs.show.mock.lastCall?.[0] as unknown as {
        props: import('@/components/sessions/selection/SessionChooserModal').SessionChooserModalProps;
    };
    expect(chooser.testID).toBe('store.botTemplate:copies');
    const page = await chooser.readPage!.read(null, new AbortController().signal);
    expect(page.rows.map(row => row.address.sessionId).sort()).toEqual([bot.id, anotherCopy.id].sort());
    const selected = page.rows.find(row => row.address.sessionId === anotherCopy.id)!;
    await chooser.onSelectSession(selected.address);
    expect(open.mock.lastCall).toEqual([buildScopedSessionRouteHref(selected.address)]);
    expect(snapshotReads).toBe(2);
    await listing.unmount();
    expect(boundary.list().map(row => row.id)).toEqual([copy.id]);
});

it('opens a Store Workflow without an Agent as a draft, keeps its source once saved, and keeps the chosen Agent on update', async () => {
    const { answer, fixture, serve, sourceId } = await setup('workflow-no-agent', 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
    const { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
    const { setWorkflowDefaultField } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const { saveWorkflowEditorDefinition } = await import('@/components/workflows/editor/saveWorkflowEditorDefinition');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate } = await import('./community/storeCopyUpdate');
    const itemId = 'custom-agent-review';
    const acceptedWrites: number[] = [];
    serve(async (path, init) => {
        if (path !== `/v1/community-index/listings/${itemId}/use` || init?.method !== 'POST') return null;
        acceptedWrites.push(fixture.boundary.list().length);
        return Response.json({ recorded: true });
    });
    const authorAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'my-agent' };
    const publicAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
    const chosenAgent = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const listing = (version: string, text: string, agentTarget: typeof authorAgent | typeof publicAgent = authorAgent) => ({ fetchedAt: 1,
        summary: { sourceId, kind: 'workflow' as const, itemId, version, title: 'Custom review' },
        payload: freezeRegistryWorkflowV1({ version, definition: { version: 1, inputs: [], defaults: { agentTarget },
            blocks: [{ kind: 'step', id: 'review', document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }] } }) });
    const original = listing('1', 'Review it');
    // The Store leaves out the author's own Agent, so the published definition names none.
    expect(original.payload?.definition.defaults).toEqual({});
    const listingPath = `/v1/community-index/listings/${itemId}`;
    const offer = (release: ReturnType<typeof listing>) => {
        const { summary } = release;
        answer(listingPath, { body: { status: 'live', summary, markdownDescription: '', galleryKeys: [], cover: null,
            creatorAccountId: null, versions: [{ version: summary.version, changelog: null, createdAt: 1 }] } });
        answer(`${listingPath}/versions/${summary.version}`, { body: release });
    };
    offer(original);
    const opened: unknown[] = [];
    let state: ListingState = { kind: 'unavailable' };
    await renderScreen(<StoreListingController reference={{ type: 'registryItem', ...original.summary }}
        onClose={() => {}} onOpen={href => { opened.push(href); }}>{value => { state = value; return null; }}</StoreListingController>);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'workflow', item: expect.anything() }));
    const selected = state as ListingState;
    if (selected.kind !== 'workflow' || !selected.item || !selected.config.detailFooter) throw new Error('Expected the Workflow Use action');
    const useWorkflow = selected.config.detailFooter(selected.item).primary.onPress;
    await act(async () => { await useWorkflow(); });
    expect(fixture.boundary.list()).toEqual([]);
    expect(acceptedWrites).toEqual([]);
    expect(opened).toMatchObject([{ pathname: '/workflows/new', params: { definitionDraftSeedId: expect.any(String) } }]);
    const recipient = captureActiveServerAccountScopeLifetime()!;
    const seed = readWorkflowDefinitionDraftSeed((opened[0] as { params: { definitionDraftSeedId: string } }).params.definitionDraftSeedId, recipient.scope);
    if (!seed?.definition) throw new Error('Expected the Workflow draft');
    const empty = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', ...seed, definition: seed.definition });
    expect(validateWorkflowEditorDraft(empty).issues).toMatchObject([{ code: 'target_unavailable' }]);
    const draft = setWorkflowDefaultField(empty, 'agentTarget', chosenAgent);
    const saved = await saveWorkflowEditorDefinition({ draft, description: '', definition: validateWorkflowEditorDraft(draft).normalizedDefinition!,
        saved: null, baseline: { draft: empty, description: '' }, pendingCreate: null, retainCreate: () => {},
        accountLifetime: recipient, onStoreCopySaved: seed.onStoreCopySaved, isCurrent: () => true, acknowledge: () => {} });
    await waitForHomeGovernance(() => expect(acceptedWrites).toEqual([1]));
    const copy = await getWorkflowDefinition({ definitionId: saved!.definitionId, accountLifetime: recipient });
    expect(copy.metadata.storeCopy?.lineage.source).toEqual({ sourceId, itemId, version: '1' });

    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows');
    const machineId = 'recipient-machine';
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition: copy.definition,
        context: { source: { kind: 'inline', sourceArtifactId: copy.definitionId }, inputs: {}, machineId,
            executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
            workspaceTarget: { project: { machineId, directory: '/recipient', checkoutRootPath: '/recipient' } } },
        admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true },
    });
    expect(accepted).toMatchObject({ ok: true, snapshot: { materializedLeaves: [
        { blockId: 'review', selection: { agentTarget: chosenAgent } },
    ] } });

    const replaceOffered = async (release: ReturnType<typeof listing>) => {
        offer(release);
        const savedCopy = await getWorkflowDefinition({ definitionId: copy.definitionId, accountLifetime: recipient });
        const update = await checkStoreCopyUpdate({ kind: 'workflow', definitionId: copy.definitionId,
            lineage: savedCopy.metadata.storeCopy!.lineage, definition: savedCopy.definition, recipient });
        expect(update).toMatchObject({ state: 'needs_choice', latestVersion: release.summary.version });
        if (update?.state !== 'needs_choice') throw new Error('Expected the edited Workflow to offer a choice');
        expect(await applyStoreCopyWorkflowUpdate({ definitionId: copy.definitionId, expectedRevision: savedCopy.revision,
            latestVersion: update.latestVersion, mode: 'replace_confirmed', recipient })).toMatchObject({ kind: 'replaced' });
    };
    await replaceOffered(listing('2', 'Review it twice'));
    const updated = await getWorkflowDefinition({ definitionId: copy.definitionId, accountLifetime: recipient });
    expect(updated.definition.blocks).toMatchObject([{ document: { text: 'Review it twice' } }]);
    expect(updated.definition.defaults.agentTarget).toEqual(chosenAgent);

    // An Agent the person set on the step itself stays too.
    const { defaults: _defaults, ...onStep } = updated.definition;
    await updateWorkflowDefinition({ definitionId: copy.definitionId, expectedRevision: updated.revision,
        definition: { ...onStep, defaults: {}, blocks: [{ ...onStep.blocks[0], execution: { agentTarget: chosenAgent } }] },
        metadata: updated.metadata, accountLifetime: recipient });
    await replaceOffered(listing('2.1', 'Review it slowly'));
    const onAgent = await getWorkflowDefinition({ definitionId: copy.definitionId, accountLifetime: recipient });
    expect(onAgent.definition.blocks).toMatchObject([{ document: { text: 'Review it slowly' }, execution: { agentTarget: chosenAgent } }]);

    // So does a Role they picked for it instead.
    await updateWorkflowDefinition({ definitionId: copy.definitionId, expectedRevision: onAgent.revision,
        definition: { ...onAgent.definition, blocks: [{ ...onStep.blocks[0], execution: { roleId: 'assistant' } }] },
        metadata: onAgent.metadata, accountLifetime: recipient });
    await replaceOffered(listing('2.2', 'Review it calmly'));
    const kept = await getWorkflowDefinition({ definitionId: copy.definitionId, accountLifetime: recipient });
    expect(kept.definition.blocks).toMatchObject([{ document: { text: 'Review it calmly' }, execution: { roleId: 'assistant' } }]);

    // The chosen Agent stays the person's own change: a version that brings an Agent asks before it replaces theirs.
    offer(listing('3', 'Review it again', publicAgent));
    expect(await applyStoreCopyWorkflowUpdate({ definitionId: copy.definitionId, expectedRevision: kept.revision,
        latestVersion: '3', mode: 'replace_unedited', recipient })).toMatchObject({ kind: 'needs_choice' });
    expect((await getWorkflowDefinition({ definitionId: copy.definitionId, accountLifetime: recipient })).definition.blocks)
        .toMatchObject([{ execution: { roleId: 'assistant' } }]);

    // Copying the just-saved Workflow makes an ordinary Workflow, as it does after reopening.
    const duplicate = await saveWorkflowEditorDefinition({ draft, description: '', definition: validateWorkflowEditorDraft(draft).normalizedDefinition!,
        saved: { definitionId: kept.definitionId, revision: kept.revision }, baseline: { draft, description: '' }, copying: true,
        pendingCreate: null, retainCreate: () => {}, accountLifetime: recipient, onStoreCopySaved: seed.onStoreCopySaved, isCurrent: () => true, acknowledge: () => {} });
    expect((await getWorkflowDefinition({ definitionId: duplicate!.definitionId, accountLifetime: recipient })).metadata.storeCopy).toBeUndefined();
    expect(acceptedWrites).toEqual([1]);
});

it.each([
    { scenario: 'recovers an unsaved draft and saves its Workflow and Prompt', mode: 'unsaved' },
    { scenario: 'updates the same Workflow after a lost reply, reload and edit', mode: 'lost' },
    { scenario: 'keeps a newer edit made elsewhere after a lost reply', mode: 'edited-elsewhere' },
    { scenario: 'refuses a Prompt ID already held by an unrelated Prompt', mode: 'collision' },
    { scenario: 'explains why a withdrawn listing cannot be saved', mode: 'withdrawn' },
])('Store Workflow setup $scenario', async ({ mode }) => {
    const { answer, fixture, serve, sourceId } = await setup(`workflow-agent-prompt-${mode}`, 'workflow');
    const { freezeRegistryWorkflowV1, readStoreWorkflowPromptCandidatesV1 } = await import('@happier-dev/protocol/registries');
    const { buildMentionRefForKindV1, MENTION_KIND_V1 } = await import('@happier-dev/protocol/runtime/input/mentionRefV1');
    const { formatInlineReferenceTokenV1 } = await import('@happier-dev/protocol/runtime/input/inlineReferenceTokenV1');
    const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
    const { buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } = await import('@/sync/domains/workflows/workflowAuthoring');
    const { setWorkflowDefaultField } = await import('@happier-dev/protocol/workflows/workflowDefinitionEditV1');
    const { saveWorkflowEditorDefinition } = await import('@/components/workflows/editor/saveWorkflowEditorDefinition');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');

    const source = { sourceId, itemId: 'release-review', version: '1' };
    const sourceRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const prompt = { sourceRef, key: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f', title: 'Release checklist', markdown: 'Check the release notes.' };
    const kind = MENTION_KIND_V1.artifact;
    const ref = buildMentionRefForKindV1(kind, sourceRef);
    const token = formatInlineReferenceTokenV1({ label: prompt.title, ref });
    const target = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' } };
    const payload = freezeRegistryWorkflowV1({ version: source.version, definition: { version: 1, inputs: [],
        defaults: { agentTarget: { ...target, definitionId: 'publisher-agent' } },
        blocks: [{ kind: 'step', id: 'check', document: { text: token, references: [{ kind, ref, token }], attachments: [] },
            input: [], result: { kind: 'text' } }] }, prompts: [prompt],
        automations: [{ name: 'Daily review', triggers: [{ kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' } }] }] });
    if (!payload) throw new Error('Expected the frozen Workflow bundle');
    expect(payload.definition.defaults).toEqual({});
    const versionPath = '/v1/community-index/listings/release-review/versions/1';
    answer(versionPath, { body: { fetchedAt: 1,
        summary: { ...source, kind: 'workflow', title: 'Release review' }, payload } });
    const opened: { params: { definitionDraftSeedId: string } }[] = [];
    let state: ListingState = { kind: 'unavailable' };
    await renderScreen(<StoreListingController reference={{ type: 'registryItem', kind: 'workflow', ...source }}
        onClose={() => {}} onOpen={route => { if (typeof route === 'object' && 'params' in route) opened.push(route as typeof opened[number]); }}>
        {value => { state = value; return null; }}</StoreListingController>);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'workflow', item: expect.anything() }));
    const selected = state as ListingState;
    if (selected.kind !== 'workflow' || !selected.item || !selected.config.detailFooter) throw new Error('Expected the Workflow Add action');
    const add = selected.config.detailFooter(selected.item).primary.onPress;
    const recipient = captureActiveServerAccountScopeLifetime()!;
    await act(async () => { await add(); });
    expect(fixture.boundary.list()).toEqual([]);
    // Leave the first draft without saving and open a fresh one.
    await act(async () => { await add(); });
    expect(fixture.boundary.list()).toEqual([]);
    const seed = readWorkflowDefinitionDraftSeed(opened[1]!.params.definitionDraftSeedId, recipient.scope);
    if (!seed?.definition) throw new Error('Expected a recipient draft');
    const empty = buildWorkflowEditorDraftFromDefinition({ draftId: '6916eaa6-b8fa-4394-90ed-9783edc76094', ...seed, definition: seed.definition });
    expect(validateWorkflowEditorDraft(empty).issues).toMatchObject([{ code: 'target_unavailable' }]);
    const chosenAgent = { ...target, definitionId: 'recipient-agent' };
    const draft = setWorkflowDefaultField(empty, 'agentTarget', chosenAgent);
    const { useWorkflowDeviceDraft } = await import('@/components/workflows/screens/useWorkflowDeviceDraft');
    const deviceKey = 'new:store-workflow-setup';
    const mounted = await renderHook(() => useWorkflowDeviceDraft(recipient, deviceKey));
    await act(async () => mounted.getCurrent().write({ baseRevision: null, snapshot: {
        draft, description: 'Edited while choosing the Agent', projectTarget: null, executionTarget: 'session',
        triggers: { rows: [], project: null, inputs: {} }, incompleteTriggers: { pending: [], edits: {} },
    } }));
    const save = (editable: typeof draft, description: string, isCurrent = () => true) =>
        saveWorkflowEditorDefinition({ draft: editable, description, definition: validateWorkflowEditorDraft(editable).normalizedDefinition!,
            saved: null, baseline: { draft: empty, description: '' }, pendingCreate: null, retainCreate: () => {},
            accountLifetime: recipient, isCurrent, acknowledge: () => {} });
    if (mode === 'lost' || mode === 'edited-elsewhere') {
        // The Home commits, but the editor closes before it can record the receipt.
        expect(await save(draft, 'Edited while choosing the Agent', () => false)).toBeNull();
        expect(fixture.boundary.list()).toHaveLength(2);
    } else {
        expect(fixture.boundary.list()).toEqual([]);
    }
    await mounted.unmount();

    const reopened = await renderHook(() => useWorkflowDeviceDraft(recipient, deviceKey));
    const recovered = reopened.getCurrent().recovered;
    if (!recovered) throw new Error('Expected the editor to recover the device draft');
    expect(recovered.snapshot.draft.defaults.agentTarget).toEqual(chosenAgent);
    expect(recovered.snapshot.description).toBe('Edited while choosing the Agent');
    await act(async () => reopened.getCurrent().write(null));
    await reopened.unmount();
    if (mode === 'collision') {
        const { ARTIFACT_CREATE_ACTION_ID_V1 } = await import('@happier-dev/protocol/artifacts/artifactActionIdsV1');
        const { PROMPT_DOC_ARTIFACT_KIND_V2 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const artifactId = recovered.snapshot.draft.storeBundle!.promptIds[prompt.key]!;
        const body = JSON.stringify({ v: 1, markdown: 'My personal checklist.', createdAtMs: 1, updatedAtMs: 1 });
        const header = { kind: PROMPT_DOC_ARTIFACT_KIND_V2, v: 1, title: 'Personal notes', origin: 'imported' };
        expect(await scopedHomeActionExecutor(recipient.scope).confirmed(ARTIFACT_CREATE_ACTION_ID_V1, { artifactId, header, body },
            { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
        await expect(save(recovered.snapshot.draft, recovered.snapshot.description)).rejects.toMatchObject({ rawCode: 'currentness_conflict' });
        expect(fixture.boundary.list()).toHaveLength(1);
        expect(fixture.boundary.readPlainBody(artifactId)).toBe(body);
        return;
    }
    if (mode === 'edited-elsewhere') {
        const { updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
        const elsewhere = await getWorkflowDefinition({ definitionId: draft.draftId, accountLifetime: recipient });
        await updateWorkflowDefinition({ definitionId: draft.draftId, expectedRevision: elsewhere.revision, definition: elsewhere.definition,
            metadata: { ...elsewhere.metadata, title: 'Edited on another device' }, accountLifetime: recipient });
        await expect(save({ ...recovered.snapshot.draft, name: 'Older draft' }, recovered.snapshot.description))
            .rejects.toMatchObject({ rawCode: 'currentness_conflict' });
        expect((await getWorkflowDefinition({ definitionId: draft.draftId, accountLifetime: recipient })).metadata.title).toBe('Edited on another device');
        return;
    }
    if (mode === 'withdrawn') {
        const { t } = await import('@/text');
        const { formatWorkflowProblemMessage } = await import('@/components/workflows/presentation/workflowProblemPresentation');
        serve(async path => path.split('?')[0] === versionPath
            ? Response.json({ error: 'listing_unavailable' }, { status: 404 }) : null);
        const problem = await save(recovered.snapshot.draft, recovered.snapshot.description).catch((error: unknown) => error);
        expect(formatWorkflowProblemMessage(problem)).toBe(t('capabilities.store.listing.removedBody'));
        expect(fixture.boundary.list()).toEqual([]);
        return;
    }
    const edited = mode === 'lost' ? { ...recovered.snapshot.draft, name: 'Release review checklist' } : recovered.snapshot.draft;
    const saved = await save(edited, recovered.snapshot.description);
    const copy = await getWorkflowDefinition({ definitionId: saved!.definitionId, accountLifetime: recipient });
    if (mode === 'lost') {
        expect(saved!.definitionId).toBe(draft.draftId);
        expect(copy.metadata.title).toBe(edited.name);
        expect(copy.revision.headerVersion).toBeGreaterThan(1);
    }
    const promptIds = [...readStoreWorkflowPromptCandidatesV1(copy.definition)];
    expect(fixture.boundary.list()).toHaveLength(2);
    expect(promptIds).toHaveLength(1);
    expect(promptIds[0]).not.toBe(sourceRef);
    expect(promptIds[0]).not.toBe(prompt.key);
    expect(JSON.parse(fixture.boundary.readPlainBody(promptIds[0]!)!).markdown).toBe(prompt.markdown);
    expect(copy.definition.defaults.agentTarget).toEqual(chosenAgent);
    expect(copy.metadata.storeCopy).toMatchObject({ lineage: { source }, automations: [{ name: 'Daily review' }] });
    expect(fixture.requests.filter(request => request.path.startsWith('/v3/automations'))).toEqual([]);
});

it.each(['missing Agent', 'positional Always'] as const)('explains why a Store Workflow member with %s cannot be added', async problem => {
    const { answer, fixture, sourceId } = await setup('workflow-inner-agent', 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const { t } = await import('@/text');
    const source = { sourceId, itemId: 'nested-review', version: '1' };
    const memberRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const wait = { kind: 'wait' as const, id: 'work', document: { text: 'Review', references: [], attachments: [] } };
    const payload = freezeRegistryWorkflowV1({ version: source.version, definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'workflow', id: 'child', workflowRef: memberRef, input: {} }] },
        members: [{ sourceRef: memberRef, key: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f', title: 'Review', definition: { version: 1, inputs: [], defaults: {},
            blocks: problem === 'positional Always' ? [wait, { ...wait, id: 'cleanup', runWhen: 'always' }]
                : [{ kind: 'step', id: 'review', document: wait.document, input: [], result: { kind: 'text' } }] } }] });
    answer(`/v1/community-index/listings/${source.itemId}/versions/1`, { body: { fetchedAt: 1, summary: { ...source, kind: 'workflow', title: 'Nested' }, payload } });
    let state: ListingState = { kind: 'unavailable' };
    await renderScreen(<StoreListingController reference={{ type: 'registryItem', kind: 'workflow', ...source }}
        onClose={() => {}}>{value => { state = value; return null; }}</StoreListingController>);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'workflow', item: expect.anything() }));
    const selected = state as ListingState;
    if (selected.kind !== 'workflow' || !selected.item || !selected.config.detailFooter) throw new Error('Expected the Workflow Use action');
    const { primary } = selected.config.detailFooter(selected.item);
    const reason = t(problem === 'positional Always' ? 'workflows.issue.legacy_run_when_requires_manual_migration'
        : 'capabilities.store.community.listing.workflowNeedsMoreThanCopy');
    if (problem === 'positional Always') expect.soft(primary.disabledReason).toBe(reason);
    await expect(primary.onPress()).rejects.toThrow(reason);
    expect(fixture.boundary.list()).toEqual([]);
});

it('browses, installs, updates and reports the same Community Workflow through its source Home', async () => {
    const { answer, fixture, serve, sourceId } = await setup('workflow-journey', 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate } = await import('./community/storeCopyUpdate');
    const { reportCommunityListing } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');
    const itemId = 'weekly-review';
    const listingPath = `/v1/community-index/listings/${itemId}`;
    const publication = (version: string, text: string) => ({
        summary: { sourceId, kind: 'workflow' as const, itemId, version, title: 'Weekly review' },
        payload: freezeRegistryWorkflowV1({ version, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'wait', id: 'review', document: { text, references: [], attachments: [] } }] } }),
        fetchedAt: 1,
    });
    const original = publication('1', 'Original review');
    const update = publication('2', 'Updated review');
    expect(original.payload).not.toBeNull();
    expect(update.payload).not.toBeNull();
    answer('/v1/community-index/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [{ summary: original.summary }] } });
    answer(`${listingPath}/versions/1`, { body: original });
    let listed: string[] = [];
    function Browse() {
        const catalog = useRegistryItems({ kind: 'workflow', sourceIds: [sourceId] }, true);
        listed = catalog.items.map(item => item.itemId);
        return null;
    }
    const browse = await renderScreen(<Browse />);
    await waitForHomeGovernance(() => expect(listed).toContain(itemId));
    await browse.unmount();

    const reference = { type: 'registryItem' as const, ...original.summary };
    let state: ListingState = { kind: 'unavailable' };
    const detail = await renderScreen(<StoreListingController reference={reference} onClose={() => {}}>
        {value => { state = value; return null; }}
    </StoreListingController>);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'workflow', item: expect.anything() }));
    const selected = state as ListingState;
    if (selected.kind !== 'workflow' || !selected.item || !selected.config.detailFooter) throw new Error('Expected the Workflow Use action');
    const install = selected.config.detailFooter(selected.item).primary.onPress;
    await act(async () => { await install(); });
    await detail.unmount();
    const [copy] = fixture.boundary.list();
    if (!copy) throw new Error('Expected the installed Workflow');
    const recipient = captureActiveServerAccountScopeLifetime();
    if (!recipient) throw new Error('Expected the recipient Account');
    const saved = await getWorkflowDefinition({ definitionId: copy.id, accountLifetime: recipient });
    const lineage = saved.metadata.storeCopy?.lineage;
    expect(lineage?.source).toEqual({ sourceId, itemId, version: '1' });
    if (!lineage) throw new Error('Expected the installed Workflow to keep its source');

    answer(listingPath, { body: { status: 'live', summary: update.summary,
        markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
        versions: [{ version: '2', changelog: null, createdAt: 1 }] } });
    answer(`${listingPath}/versions/2`, { body: update });
    const check = await checkStoreCopyUpdate({ kind: 'workflow', definitionId: copy.id, lineage, definition: saved.definition, recipient });
    expect(check).toMatchObject({ state: 'update_available', latestVersion: '2' });
    await applyStoreCopyWorkflowUpdate({ definitionId: copy.id, expectedRevision: saved.revision,
        latestVersion: '2', mode: 'replace_unedited', recipient });
    const updated = await getWorkflowDefinition({ definitionId: copy.id, accountLifetime: recipient });
    expect(updated.metadata.storeCopy?.lineage.source.version).toBe('2');
    expect(updated.definition.blocks).toMatchObject([{ document: { text: 'Updated review' } }]);
    expect(fixture.boundary.list().map(artifact => artifact.id)).toEqual([copy.id]);

    const retained = publication('3', 'Retained review');
    if (!retained.payload) throw new Error('Expected the retained Workflow');
    const retainedDefinition = retained.payload.definition;
    const cleanup = { kind: 'wait' as const, id: 'cleanup', runWhen: 'always' as const,
        document: { text: 'Clean up', references: [], attachments: [] } };
    answer(`${listingPath}/versions/3`, { body: { ...retained, payload: { ...retained.payload,
        definition: { ...retainedDefinition, blocks: [...retainedDefinition.blocks, cleanup] } } } });
    await expect(applyStoreCopyWorkflowUpdate({ definitionId: copy.id, expectedRevision: updated.revision,
        latestVersion: '3', mode: 'copy_separate', recipient })).rejects.toMatchObject({
        code: 'legacy_run_when_requires_manual_migration', effectAttempted: false,
    });
    expect(fixture.boundary.list().map(artifact => artifact.id)).toEqual([copy.id]);
    await expect(getWorkflowDefinition({ definitionId: copy.id, accountLifetime: recipient })).resolves.toEqual(updated);

    const report = { kind: 'abuse' as const, details: 'Unexpected advertising.' };
    const receivedReports: unknown[] = [];
    serve(async (path, init) => {
        if (path !== `${listingPath}/reports` || init?.method !== 'POST') return null;
        receivedReports.push(JSON.parse(String(init.body)));
        return Response.json({ id: 'report-weekly-review' }, { status: 201 });
    });
    expect(await reportCommunityListing({ kind: 'governed', scope: recipient.scope }, itemId, report)).toEqual({ ok: true, value: { id: 'report-weekly-review' } });
    expect(receivedReports).toEqual([report]);
});

it('sends a report for the Home’s advertised public catalog through the authenticated Home Action', async () => {
    const publicOrigin = 'https://store-reports-public.test';
    const foreignOrigin = 'https://store-reports-other.test';
    const { createEmptyActionAutomationIndexHttpResponse } = await import('@/dev/testkit/fixtures/actionAutomationIndex');
    const reports: { authorized: boolean; body: unknown }[] = [];
    async function handleReport(path: string, init?: RequestInit) {
        if (path !== '/v1/community-index/listings/hello/reports' || init?.method !== 'POST') return null;
        reports.push({ authorized: new Headers(init.headers).has('authorization'), body: JSON.parse(String(init.body)) });
        return Response.json({ id: 'report-home-hello' }, { status: 201 });
    }
    const { serverUrl, serverIdentityId, serve } = await setup('report-alias', 'asset', async (url, init) => {
        const requested = new URL(url);
        if (requested.origin !== publicOrigin) return null;
        return await handleReport(requested.pathname, init) ?? createEmptyActionAutomationIndexHttpResponse(requested.pathname);
    });
    serve(handleReport);
    const { reconcileServerProfileHomeConnectionDescriptor } = await import('@/sync/domains/server/serverProfiles');
    expect((await reconcileServerProfileHomeConnectionDescriptor({
        serverUrl, observedServerIdentityId: serverIdentityId,
        descriptor: { v: 1, revision: 1, homeServerIdentityId: serverIdentityId,
            canonicalServerUrl: serverUrl, endpoints: [{ kind: 'https', url: publicOrigin }] },
    })).kind).toBe('applied');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const recipient = captureActiveServerAccountScopeLifetime();
    if (!recipient) throw new Error('Expected the reporting Account');
    const { resolveCommunityReportTarget } = await import('./community/useCommunityReportScope');
    const { reportCommunityListing } = await import('@/sync/api/communityIndex/apiCommunityIndexPublisher');
    const target = resolveCommunityReportTarget(`${publicOrigin}/v1/community-index/catalog.json`, recipient.scope);
    expect(target).toEqual({ kind: 'governed', scope: recipient.scope });
    if (!target) throw new Error('Expected the report target');
    const report = { kind: 'abuse' as const, details: 'Unexpected advertising.' };
    expect(await reportCommunityListing(target, 'hello', report)).toEqual({ ok: true, value: { id: 'report-home-hello' } });
    expect(reports).toEqual([{ authorized: true, body: report }]);
    const foreign = `${foreignOrigin}/v1/community-index/catalog.json`;
    expect(resolveCommunityReportTarget(foreign, recipient.scope)).toEqual({ kind: 'public', catalogUrl: foreign });
});

it.each([
    { found: '2', updates: true },
    { found: '3', updates: false },
])('says that a reviewed update could not be checked, keeps the copy openable, and offers version 2 again only while it is the latest ($found)', async ({ found, updates }) => {
    const { answer, serve, fixture, sourceId } = await setup(`prompt-check-failed-${found}`, 'workflow', undefined, undefined, ['prompt']);
    const itemId = 'release-review';
    const listingPath = `/v1/community-index/listings/${itemId}`;
    for (const version of ['1', '2']) {
        answer(`${listingPath}/versions/${version}`, { body: { fetchedAt: 1,
            summary: { sourceId, kind: 'prompt', itemId, version, title: 'Release review' },
            payload: { kind: 'prompt', version, artifactKind: 'prompt_doc.v2', header: { v: 1, kind: 'prompt_doc.v2', title: 'Release review' },
                body: JSON.stringify({ v: 1, markdown: `Review ${version}.`, createdAtMs: 1, updatedAtMs: 1 }) } } });
    }
    let reachable = false;
    let checks = 0;
    serve(async (path, init) => {
        if (path !== COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 || init?.method !== 'POST') return null;
        checks += 1;
        return reachable
            ? createCommunityIndexUpdatesFixtureResponse(JSON.parse(String(init.body)), slug =>
                slug === itemId ? { slug, status: 'live', kind: 'prompt', version: found } : undefined)
            : Response.json({ error: 'unavailable' }, { status: 503 });
    });
    const { t: copy } = await import('@/text');
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { adoptStoreWave2Artifact } = await import('./community/adoptStoreItem');
    const artifactId = await adoptStoreWave2Artifact('prompt', { sourceId, itemId, version: '1' }, captureActiveServerAccountScopeLifetime()!);
    const account = await captureLazyActionAccountContext(fixture.home.id);
    try {
        const held = await account.fetchArtifact(artifactId!);
        storage.getState().applyArtifacts([held!], storage.getState().artifacts, ['prompt_doc.v2']);
    } finally { account.dispose(); }

    const { router } = await import('expo-router');
    router.setParams({ storeCopy: artifactId! });
    try {
        const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'prompt', sourceId, itemId, version: '2' }}
            presentation="pane" onClose={() => {}} />);
        const primary = () => screen.findAll(node => node.props.testID === 'store.prompt:primary' && typeof node.props.title === 'string')[0]?.props;
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.prompt:retry-update')).not.toBeNull());
        expect(screen.getTextContent()).toContain(copy('promptLibrary.registriesStatus.unreachableSource', { source: 'Catalog' }));
        expect(screen.findByTestId('store.prompt:primary')?.props.disabled).toBe(false);
        expect(primary()?.title).toBe(copy('common.open'));
        await screen.pressByTestIdAsync('store.prompt:primary');
        expect(router.push).toHaveBeenLastCalledWith(`/settings/prompts/docs/${artifactId}?serverId=${encodeURIComponent(fixture.home.id)}`);

        reachable = true;
        const before = checks;
        await screen.pressByTestIdAsync('store.prompt:retry-update');
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.prompt:retry-update')).toBeNull());
        expect(checks).toBeGreaterThan(before);
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('store.prompt:primary')?.props.disabled).toBe(false);
            expect(primary()?.title).toBe(copy(updates ? 'common.update' : 'common.open'));
        });
        const text = screen.getTextContent();
        expect(text.includes(copy('capabilities.store.community.listing.updatesCopy', { version: '1' }))).toBe(updates);
        await screen.unmount();
    } finally { router.setParams({ storeCopy: undefined }); }
});

it('updates the copy a person already has from its listing, and asks before losing their changes', async () => {
    const { answer, fixture, sourceId } = await setup('prompt-update', 'workflow', undefined, undefined, ['prompt']);
    const itemId = 'release-review';
    for (const [version, markdown] of [['1', 'Review the release.'], ['2', 'Review the release notes.'], ['3', 'Review everything.'], ['4', 'Review the final release.']] as const) {
        answer(`/v1/community-index/listings/${itemId}/versions/${version}`, { body: { fetchedAt: 1,
            summary: { sourceId, kind: 'prompt', itemId, version, title: 'Release review' },
            payload: { kind: 'prompt', version, artifactKind: 'prompt_doc.v2', header: { v: 1, kind: 'prompt_doc.v2', title: 'Release review' },
                body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) } } });
    }
    const { t: copy } = await import('@/text');
    const { Modal } = await import('@/modal');
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    /** This fixture has a signed Home but no connected Sync: publish what its real HTTP read returns. */
    const readBack = async () => {
        const account = await captureLazyActionAccountContext(fixture.home.id);
        try {
            const rows = await Promise.all(fixture.boundary.list().map(row => account.fetchArtifact(row.id)));
            const before = storage.getState();
            before.applyArtifacts(rows.filter(row => row !== null), before.artifacts, STORE_COPY_UPDATE_ARTIFACT_KINDS_V1);
            return rows.map(row => ({ id: row!.id, markdown: JSON.parse(String(row!.body)).markdown as string }));
        } finally { account.dispose(); }
    };
    const press = async (version: string) => {
        const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'prompt', sourceId, itemId, version }}
            presentation="pane" onClose={() => {}} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.prompt:primary')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.payload.exact')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.prompt:primary')?.props.disabled).toBe(false));
        const text = screen.getTextContent();
        await screen.pressByTestIdAsync('store.prompt:primary');
        await screen.unmount();
        return text;
    };
    expect(await readBack()).toHaveLength(0);
    const unheld = await press('1');
    expect(unheld).toContain(copy('capabilities.store.community.listing.useCopies'));
    // A listing's copy already is public; only Publish says what becomes public.
    expect(unheld).toContain(copy('capabilities.store.community.listing.publicContent'));
    const [first] = await readBack();
    expect(first?.markdown).toBe('Review the release.');

    // Its listing then opens that copy instead of adding a second one, also when the listing is opened again.
    const { router } = await import('expo-router');
    expect(await press('1')).toContain(`${copy('capabilities.store.added')} · ${copy('capabilities.store.community.mine.versionLabel')}`);
    expect(router.push).toHaveBeenLastCalledWith(`/settings/prompts/docs/${first!.id}?serverId=${encodeURIComponent(fixture.home.id)}`);
    expect(await readBack()).toHaveLength(1);

    // Its row says so too, and offers no second one.
    const { StoreDirectory } = await import('./discover/StoreDirectorySection');
    const row = (id: string) => ({ id, key: id, sourceId, kind: 'prompt' as const, title: 'Release review', description: null,
        reference: { type: 'registryItem' as const, kind: 'prompt' as const, sourceId, itemId: id } });
    const rows = await renderScreen(<StoreDirectory testID="prompts" accessibilityLabel="Prompts" showKind={false}
        sections={[{ key: 'prompts', title: 'Prompts', items: [row(itemId), row('another')] }]} onOpen={() => {}} onAdd={() => {}} />);
    expect(rows.findAllByTestId(`prompts.${itemId}.add.added`).length).toBeGreaterThan(0);
    expect(rows.findAllByTestId('prompts.another.add.added')).toHaveLength(0);
    await rows.unmount();

    // The Updates page finds the newer version of that copy and leads to its listing.
    answer(`/v1/community-index/listings/${itemId}`, { body: { status: 'live',
        summary: { sourceId, kind: 'prompt', itemId, version: '2', title: 'Release review' },
        markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
        versions: [{ version: '2', changelog: null, createdAt: 1 }] } });
    const { StoreUpdatesScreen } = await import('./updates/StoreUpdatesScreen');
    const { buildStoreListingRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const reviewUpdate = async (expected: boolean) => {
        const updates = await renderScreen(<StoreUpdatesScreen />);
        const row = `store.updates.copy.${first!.id}`;
        await waitForHomeGovernance(() => expect(updates.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
        expect(updates.findByTestId(row)).toBeNull();
        await updates.pressByTestIdAsync('store.updates.checkNow');
        await waitForHomeGovernance(() => expect(updates.findByTestId('store.updates.checkNow')?.props.disabled).toBe(false));
        if (expected) {
            await waitForHomeGovernance(() => expect(updates.findByTestId(row)).not.toBeNull());
            expect(updates.getTextContent()).toContain('1 → 2');
            await updates.pressByTestIdAsync(`${row}.review`);
        } else expect(updates.findByTestId(row)).toBeNull();
        await updates.unmount();
    };
    await reviewUpdate(true);
    expect(router.push).toHaveBeenLastCalledWith(buildStoreListingRoute(
        { type: 'registryItem', kind: 'prompt', sourceId, itemId, version: '2' }, null, undefined, null, null, first!.id));

    expect(await press('2')).toContain(copy('capabilities.store.community.listing.updatesCopy', { version: '1' }));
    expect(await readBack()).toEqual([{ id: first!.id, markdown: 'Review the release notes.' }]);
    await reviewUpdate(false);

    // Reopening a historical listing must leave the newer copy intact.
    expect(await press('1')).not.toContain(copy('capabilities.store.community.listing.updatesCopy', { version: '2' }));
    expect(await readBack()).toEqual([{ id: first!.id, markdown: 'Review the release notes.' }]);
    expect(router.push).toHaveBeenLastCalledWith(`/settings/prompts/docs/${first!.id}?serverId=${encodeURIComponent(fixture.home.id)}`);

    const account = await captureLazyActionAccountContext(fixture.home.id);
    const held = await account.fetchArtifact(first!.id);
    account.dispose();
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    expect(await scopedHomeActionExecutor({ serverId: fixture.home.id, accountId: 'alice' }).confirmed('prompt_doc.update', {
        artifactId: first!.id, title: 'Release review', markdown: 'My own checklist.',
        expectedRevision: { headerVersion: held!.headerVersion, bodyVersion: held!.bodyVersion } },
    { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    await readBack();
    answer(`/v1/community-index/listings/${itemId}`, { body: { status: 'live',
        summary: { sourceId, kind: 'prompt', itemId, version: '3', title: 'Release review' },
        markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
        versions: [{ version: '3', changelog: null, createdAt: 1 }] } });
    const ask = vi.spyOn(Modal, 'alertAsync').mockImplementation(async () => {});
    try {
        await press('3');
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
        expect((await readBack())[0]?.markdown).toBe('My own checklist.');
        ask.mockImplementation(async (_title, _message, buttons) => { buttons?.find(button => button.style === 'destructive')?.onPress?.(); });
        await press('3');
        await vi.waitFor(async () => expect(await readBack()).toEqual([{ id: first!.id, markdown: 'Review everything.' }]));
    } finally { ask.mockRestore(); }

    // With a second, earlier copy the listing means the current one, unless Review opened it for that earlier one.
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { adoptStoreWave2Artifact } = await import('./community/adoptStoreItem');
    const earlier = await adoptStoreWave2Artifact('prompt', { sourceId, itemId, version: '1' }, captureActiveServerAccountScopeLifetime()!);
    const both = (markdown: string) => expect.arrayContaining([{ id: first!.id, markdown: 'Review everything.' }, { id: earlier, markdown }]);
    expect(await readBack()).toEqual(both('Review the release.'));
    expect(await press('3')).toContain(copy('capabilities.store.added'));
    try {
        router.setParams({ storeCopy: earlier });
        expect(await press('3')).toContain(copy('capabilities.store.community.listing.updatesCopy', { version: '1' }));
        await vi.waitFor(async () => expect(await readBack()).toEqual(both('Review everything.')));
        await press('3');
        expect(router.push).toHaveBeenLastCalledWith(`/settings/prompts/docs/${earlier}?serverId=${encodeURIComponent(fixture.home.id)}`);

        // Review named one copy: while that one isn't read yet nothing can be pressed, and another copy never stands in.
        vi.mocked(router.push).mockClear();
        router.setParams({ storeCopy: 'a-copy-that-is-gone' });
        const known = storage.getState();
        storage.setState({ artifactsLoaded: false, artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [] });
        const unread = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'prompt', sourceId, itemId, version: '3' }}
            presentation="pane" onClose={() => {}} />);
        await waitForHomeGovernance(() => expect(unread.findByTestId('store.prompt:primary')?.props)
            .toMatchObject({ disabled: true, accessibilityHint: copy('common.loading') }));
        expect(unread.getTextContent()).not.toContain(copy('capabilities.store.added'));
        await unread.unmount();
        expect(fixture.boundary.list()).toHaveLength(2);
        storage.setState({ artifactsLoaded: known.artifactsLoaded, artifactInventoryKindsLoaded: known.artifactInventoryKindsLoaded,
            artifactInventoryKindsPartial: known.artifactInventoryKindsPartial });
        const gone = await press('3');
        expect(gone).not.toContain(copy('capabilities.store.added'));
        expect(gone).toContain(copy('capabilities.store.community.listing.useCopies'));
        expect(router.push).not.toHaveBeenCalled();
        expect(fixture.boundary.list()).toHaveLength(3);
    } finally { router.setParams({ storeCopy: undefined }); }

    // Review explicitly addresses the locally edited copy, then Keep Both adds the newer Prompt.
    const currentAccount = await captureLazyActionAccountContext(fixture.home.id);
    const edited = await currentAccount.fetchArtifact(first!.id);
    currentAccount.dispose();
    expect(await scopedHomeActionExecutor({ serverId: fixture.home.id, accountId: 'alice' }).confirmed('prompt_doc.update', {
        artifactId: first!.id, title: 'Release review', markdown: 'My final checklist.',
        expectedRevision: { headerVersion: edited!.headerVersion, bodyVersion: edited!.bodyVersion },
    }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    const copyIds = new Set((await readBack()).map(row => row.id));
    answer(`/v1/community-index/listings/${itemId}`, { body: { status: 'live',
        summary: { sourceId, kind: 'prompt', itemId, version: '4', title: 'Release review' },
        markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
        versions: [{ version: '4', changelog: null, createdAt: 1 }] } });
    router.setParams({ storeCopy: first!.id });
    const keepBoth = vi.spyOn(Modal, 'alertAsync').mockImplementation(async (_title, _message, buttons) => {
        buttons?.find(button => button.text === copy('capabilities.store.community.listing.addSeparateCopy'))?.onPress?.();
    });
    try {
        await press('4');
        await vi.waitFor(() => expect(fixture.boundary.list()).toHaveLength(copyIds.size + 1));
        const added = fixture.boundary.list().find(row => !copyIds.has(row.id))!;
        expect(await readBack()).toEqual(expect.arrayContaining([
            { id: first!.id, markdown: 'My final checklist.' }, { id: added.id, markdown: 'Review the final release.' },
        ]));
        const reader = await captureLazyActionAccountContext(fixture.home.id);
        try {
            expect((await reader.fetchArtifact(added.id))!.title)
                .toBe(copy('roles.settings.duplicateName', { name: 'Release review' }));
        } finally { reader.dispose(); }
    } finally {
        keepBoth.mockRestore();
        router.setParams({ storeCopy: undefined });
    }
});

it('describes an exact Prompt from a configured catalog without claiming it is public', async () => {
    const { answer, sourceId } = await setup('private-prompt', 'starter', undefined, undefined, ['prompt']);
    const { t } = await import('@/text');
    const itemId = 'private-checklist';
    const version = '1';
    answer('/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [{
        summary: { sourceId, kind: 'prompt', itemId, version, title: 'Private checklist' },
        payload: { kind: 'prompt', version, artifactKind: 'prompt_doc.v2', header: { v: 1, kind: 'prompt_doc.v2', title: 'Private checklist' },
            body: JSON.stringify({ v: 1, markdown: 'Check the internal release.', createdAtMs: 1, updatedAtMs: 1 }) },
    }] } });
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'prompt', sourceId, itemId, version }}
        presentation="pane" onClose={() => {}} />);
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.payload.exact')).not.toBeNull());
        expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.listing.publicContent'));
        await screen.pressByTestIdAsync('store.payload.exact');
        expect(screen.getTextContent()).toContain('Check the internal release.');
    } finally { await screen.unmount(); }
});

it.each(['prompt', 'projectSetup', 'role'] as const)('opens a new encrypted %s through the Account Artifact store', async kind => {
    const { randomBytes } = await import('node:crypto');
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { createServedHomeAccountToken, installRealActionExecutorModuleLoader, serveActionHomes } =
        await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { storage } = await import('@/sync/domains/state/storage');
    const { router } = await import('expo-router');
    const { Modal } = await import('@/modal');
    const { t } = await import('@/text');
    const { EditPromptDocPage } = await import('@/app/(app)/settings/prompts/docs/[id]');
    const { MarkdownCodeEditorField } = await import('@/components/ui/markdown/editor/MarkdownCodeEditorField');
    const accountId = 'prompt-copy-owner';
    const serverUrl = 'https://store-encrypted-prompt.test';
    const sourceUrl = `${serverUrl}/v1/community-index/catalog.json`;
    const sourceId = deriveMarketplaceSourceId(sourceUrl);
    const itemId = 'release-prompt';
    const listingPath = `/v1/community-index/listings/${itemId}`;
    const versions = ['Review the release.', 'Review the release notes.', 'Review everything.'];
    let latest = 1;
    const listingKind = kind === 'projectSetup' ? kind : 'prompt';
    const summary = (version: string) => ({ sourceId, kind: listingKind, itemId, version, title: 'Release review' });
    const { emptyPromptLibraryRecordV1 } = await import('@happier-dev/protocol/prompts/library/promptLibraryCatalogV1');
    const { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryCatalogKeyV1Schema, sealPromptLibraryContentV1 } =
        await import('@happier-dev/protocol/prompts/library/promptLibraryRowsV1');
    const { createE2eeAccountScopedStorageFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } =
        await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
    const { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } = await import('@happier-dev/protocol/account/encryptionMode');
    const serverIdentityId = 'srv_store_encrypted_prompt';
    const secret = randomBytes(32);
    const credentials = { token: createServedHomeAccountToken(accountId, true), secret: secret.toString('base64url') };
    const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId: serverIdentityId, secret });
    const sealing = createE2eeAccountScopedStorageFixture(credentials);
    const rows = PromptLibraryCatalogKeyV1Schema.options.map(key => ({
        key, revision: 1,
        content: sealPromptLibraryContentV1({ ...sealing, record: key === 'registry-sources'
            ? { key, value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Catalog', url: sourceUrl,
                format: 'happier-catalog', kinds: [listingKind], enabled: true, addedAt: 1 }] } }
            : emptyPromptLibraryRecordV1(key) }),
    }));
    const features = createRootLayoutFeaturesResponse();
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'e2ee' });
    onTestFinished(await installRealActionExecutorModuleLoader());
    const served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl, serverIdentityId, accountId, accountMode: 'e2ee', currentAccount: true,
            credentials, encryptionCurrentness: () => currentness }],
        async route({ path, url, method, headers, body }) {
            if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json(currentness);
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                return Response.json({ ...features, features: { ...features.features, communityIndex: { enabled: true } } });
            }
            if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) {
                const keys = url.searchParams.get('keys')?.split(',');
                return Response.json({ status: 'listed', rows: keys ? rows.filter(row => keys.includes(row.key)) : rows });
            }
            if (path.startsWith(`${PROMPT_LIBRARY_ROWS_ROUTE_V1}/`)) {
                const row = rows.find(({ key }) => path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/${key}`);
                return Response.json(row ? { status: 'present', revision: row.revision, content: row.content } : { status: 'absent' });
            }
            if (path === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 && method === 'POST') {
                return createCommunityIndexUpdatesFixtureResponse(body, slug =>
                    slug === itemId ? { slug, status: 'live', kind: listingKind, version: String(latest) } : undefined);
            }
            if (path === listingPath) return Response.json({ status: 'live', summary: summary(String(latest)),
                markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
                versions: versions.slice(0, latest).map((_, index) => ({ version: String(index + 1), changelog: null, createdAt: 1 })) });
            if (path.startsWith(`${listingPath}/versions/`)) {
                const version = path.slice(listingPath.length + '/versions/'.length);
                if (kind === 'projectSetup') return Response.json({ fetchedAt: 1, summary: summary(version), payload: {
                    kind, version, artifactKind: 'project_setup.v1', header: { kind: 'project_setup.v1' },
                    body: JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 1 } }),
                } });
                return Response.json({ fetchedAt: 1, summary: summary(version),
                    payload: { kind: 'prompt', version, artifactKind: 'prompt_doc.v2', header: { v: 1, kind: 'prompt_doc.v2', title: 'Release review' },
                        body: JSON.stringify({ v: 1, markdown: versions[Number(version) - 1], createdAtMs: 1, updatedAtMs: 1 }) } });
            }
            const init = { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
            return await boundary.handle(path + url.search, init)
                ?? createEmptyAccountBootstrapHttpResponse(path, init)
                ?? undefined;
        },
    });
    onTestFinished(async () => { router.setParams({ id: undefined, serverId: undefined }); await served.dispose(); await standardCleanup(); });
    const serverId = served.homes.home!.id;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    if (kind !== 'prompt') {
        const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
        const { STORE_ADOPT_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
        const { ARTIFACT_GET_ACTION_ID_V1 } = await import('@happier-dev/protocol/artifacts/artifactActionIdsV1');
        const { BUILT_IN_ROLES_V1 } = await import('@happier-dev/protocol/prompts/roles/builtInRolesV1');
        const execute = scopedHomeActionExecutor({ serverId, accountId });
        const context = { surface: 'ui', authority: 'present_user' } as const;
        const created = kind === 'projectSetup'
            ? await execute(STORE_ADOPT_ACTION_ID_V1, { kind, source: { sourceId, itemId, version: '1' } }, context)
            : await execute('roles.create', { role: { ...BUILT_IN_ROLES_V1.builder, name: 'Release reviewer' } }, context);
        expect(created).toMatchObject({ ok: true });
        if (!created.ok) throw new Error(created.errorCode);
        const artifactId = (created.result as { artifactId?: string; roleId?: string }).artifactId
            ?? (created.result as { roleId?: string }).roleId;
        if (!artifactId) throw new Error('Expected the saved Artifact ID');
        const { recognizesOwnedLibraryArtifactIdV1 } = await import('@happier-dev/protocol/artifacts/idScope');
        const { deriveAccountContentRootV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        expect(await execute(ARTIFACT_GET_ACTION_ID_V1, { artifactId }, context)).toMatchObject({
            ok: true, result: { artifact: { header: { kind: kind === 'role' ? 'role.v1' : 'project_setup.v1' } } },
        });
        expect(recognizesOwnedLibraryArtifactIdV1(deriveAccountContentRootV2(secret), artifactId)).toBe(kind === 'role');
        return;
    }
    // The test Home has no live socket. Read its inventory through the production Account reader.
    const refreshInventory = async () => {
        const account = await captureLazyActionAccountContext(serverId);
        try {
            const rows = await account.readArtifactHeaders(boundary.list().map(row => row.id), { fresh: true });
            storage.getState().applyArtifacts(rows.flatMap(row => row.status === 'fulfilled' && row.value ? [row.value] : []),
                storage.getState().artifacts, ['prompt_doc.v2']);
        } finally { account.dispose(); }
    };
    const press = async (label: string, version = latest) => {
        const screen = await renderScreen(<StoreListingBody
            reference={{ type: 'registryItem', kind: 'prompt', sourceId, itemId, version: String(version) }}
            presentation="pane" onClose={() => {}} />);
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain(label);
            expect(screen.findByTestId('store.prompt:primary')?.props.disabled).toBe(false);
        });
        vi.mocked(router.push).mockClear();
        await screen.pressByTestIdAsync('store.prompt:primary');
        await screen.unmount();
        return vi.mocked(router.push).mock.lastCall?.[0];
    };
    await refreshInventory();
    const reportUseFailure = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    onTestFinished(() => { reportUseFailure.mockRestore(); });
    await press(t('common.use'));
    await waitForHomeGovernance(() => {
        expect(reportUseFailure).not.toHaveBeenCalled();
        expect(boundary.list()).toHaveLength(1);
    });
    reportUseFailure.mockRestore();
    const [created] = boundary.list();
    expect(created).toMatchObject({ bodyVersion: 1, encryptionMode: 'e2ee' });
    if (!created) throw new Error('Expected the copied Prompt');
    await refreshInventory();

    const reopen = async (expected: string, version = latest, cold = false) => {
        const href = await press(t('common.open'), version);
        if (typeof href !== 'string') throw new Error('Expected the Store to open a route');
        const address = new URL(href, serverUrl);
        expect(address.pathname).toBe(`/settings/prompts/docs/${created.id}`);
        expect(address.searchParams.get('serverId')).toBe(serverId);
        if (cold) {
            storage.setState({ artifacts: {}, artifactsLoaded: false, artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [] });
        }
        const requestsBeforeOpen = served.httpRequests.length;
        router.setParams({ id: address.pathname.split('/').at(-1), serverId: address.searchParams.get('serverId') ?? undefined });
        const editor = await renderScreen(<EditPromptDocPage />);
        try {
            await waitForHomeGovernance(() => expect(editor.findByType(MarkdownCodeEditorField).props.value).toBe(expected));
            if (cold) {
                expect(served.httpRequests.slice(requestsBeforeOpen)).toContainEqual(expect.objectContaining({
                    path: '/v1/artifacts/read',
                    body: expect.objectContaining({ artifactIds: [created.id] }),
                }));
            }
        } finally { await editor.unmount(); }
        if (cold) await refreshInventory();
    };
    await reopen(versions[0]!);

    latest = 2;
    await press(t('common.update'));
    await waitForHomeGovernance(() => expect(boundary.list()).toMatchObject([{ id: created.id, bodyVersion: 2 }]));
    // The exact reader must see the commit even when the previous body was read in this process.
    await reopen(versions[1]!);
    await reopen(versions[1]!, 2, true);

    const { updatePromptDoc } = await import('@/sync/ops/promptLibrary/promptDocs');
    const account = await captureLazyActionAccountContext(serverId);
    try {
        const document = await account.readArtifactContent(created.id);
        if (!document) throw new Error('Expected the current Prompt revision');
        await updatePromptDoc({ artifactId: created.id, title: 'Release review', markdown: 'My checklist.',
            expectedRevision: document.revision, serverId, expectedAccountId: accountId });
    } finally { account.dispose(); }
    expect(boundary.list()).toMatchObject([{ id: created.id, bodyVersion: 3 }]);

    latest = 3;
    const ask = vi.spyOn(Modal, 'alertAsync').mockResolvedValue(undefined);
    try {
        await press(t('common.update'));
        await waitForHomeGovernance(() => expect(ask).toHaveBeenCalledOnce());
        await reopen('My checklist.', 2);
        await reopen('My checklist.', 2, true);
        ask.mockImplementation(async (_title, _message, buttons) => {
            buttons?.find(button => button.style === 'destructive')?.onPress?.();
        });
        await press(t('common.update'));
        await waitForHomeGovernance(() => expect(boundary.list()).toMatchObject([{ id: created.id, bodyVersion: 4 }]));
    } finally { ask.mockRestore(); }
    await reopen(versions[2]!);

    await reopen(versions[2]!, 3, true);
});

it.each(['reviewed', 'cold'] as const)('protects the %s listing while its held copy is unresolved', async (entry) => {
    const sourceUrl = 'https://artifact-demand.example.test/v1/community-index/catalog.json';
    const sourceId = deriveMarketplaceSourceId(sourceUrl);
    const itemId = 'patch-review';
    const listingPath = `/v1/community-index/listings/${itemId}/versions/`;
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Catalog', url: sourceUrl,
            format: 'happier-catalog', kinds: ['prompt'], enabled: true, addedAt: 1 }] } }] });
    const { createArtifactInventoryDemandHarness } = await import('@/dev/testkit/harness/artifactInventoryDemandHarness');
    const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async (url, init) => {
        if (url.pathname === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 && init?.method === 'POST') {
            return createCommunityIndexUpdatesFixtureResponse(JSON.parse(String(init.body)), slug =>
                slug === itemId ? { slug, status: 'live', kind: 'prompt', version: '2' } : undefined);
        }
        if (url.pathname === `/v1/community-index/listings/${itemId}`) return Response.json({ status: 'live',
            summary: { sourceId, kind: 'prompt', itemId, version: '2', title: 'Patch review' },
            markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
            versions: [{ version: '2', changelog: null, createdAt: 1 }] });
        if (!url.pathname.startsWith(listingPath)) return catalog.handle(url.pathname + url.search, init);
        const version = url.pathname.slice(listingPath.length);
        return Response.json({ fetchedAt: 1, summary: { sourceId, kind: 'prompt', itemId, version, title: 'Patch review' },
            payload: { kind: 'prompt', version, artifactKind: 'prompt_doc.v2', header: { v: 1, kind: 'prompt_doc.v2', title: 'Patch review' },
                body: JSON.stringify({ v: 1, markdown: `Review version ${version}.`, createdAtMs: 1, updatedAtMs: 1 }) } });
    } });
    const { router } = await import('expo-router');
    onTestFinished(async () => { router.setParams({ storeCopy: undefined }); await fixture.dispose(); });
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { adoptStoreWave2Artifact } = await import('./community/adoptStoreItem');
    const { t } = await import('@/text');
    const boundary = createArtifactStoreBoundary({ ownerAccountId: () => fixture.accountId, encryptionMode: 'plain' });
    fixture.artifactStore = boundary;
    const recipient = captureActiveServerAccountScopeLifetime();
    if (!recipient) throw new Error('Expected the signed-in Store Account');
    const artifactId = await adoptStoreWave2Artifact('prompt', { sourceId, itemId, version: '1' }, recipient);
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState({ artifacts: {}, artifactsLoaded: false, artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [] });
    fixture.listFailure = entry === 'reviewed' ? 403 : null;
    let releaseList = () => {};
    if (entry === 'cold') {
        const pending = new Promise<void>(resolve => { releaseList = resolve; });
        fixture.holdList = () => pending;
        onTestFinished(releaseList);
    }
    router.setParams({ storeCopy: entry === 'reviewed' ? artifactId : undefined });
    const open = () => renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'prompt', sourceId, itemId, version: '2' }}
        presentation="pane" onClose={() => {}} />);
    const listing = await open();
    const primary = () => listing.findByTestId('store.prompt:primary');
    if (entry === 'reviewed') {
        await waitForHomeGovernance(() => expect(primary()?.props.accessibilityHint, listing.getTextContent()).toBe(t('artifacts.browser.loadFailedTitle')));
    } else {
        await waitForHomeGovernance(() => expect(fixture.pages.length).toBeGreaterThan(0));
        await waitForHomeGovernance(() => expect(primary()).not.toBeNull());
    }
    expect(primary()?.props.disabled).toBe(true);
    expect(boundary.list().map(row => row.id)).toEqual([artifactId]);

    if (entry === 'reviewed') {
        fixture.listFailure = null;
        await listing.pressByTestIdAsync('store.prompt:retry-copy');
    } else {
        await act(async () => releaseList());
    }
    await waitForHomeGovernance(() => expect(listing.getTextContent()).toContain(t('common.update')));
    expect(primary()?.props.disabled).toBe(false);
    await listing.pressByTestIdAsync('store.prompt:primary');
    await waitForHomeGovernance(() => expect(boundary.list()[0]?.bodyVersion).toBe(2));
    expect(boundary.list().map(row => row.id)).toEqual([artifactId]);
    await listing.unmount();

    if (entry === 'cold') return;
    router.setParams({ storeCopy: 'deleted-store-copy' });
    const deleted = await open();
    await waitForHomeGovernance(() => expect(deleted.getTextContent()).toContain(t('common.use')));
    expect(deleted.findByTestId('store.prompt:primary')?.props.disabled).toBe(false);
    expect(deleted.findByTestId('store.prompt:retry-copy')).toBeNull();
});

async function adoptStoreBundleUpdateFixture(suffix: string, upstreamText = 'New upstream') {
    const { answer, serve, sourceId } = await setup(suffix, 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const { parseWorkflowDefinitionRefV1 } = await import('@happier-dev/protocol/workflows/workflowDefinitionRefV1');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { adoptStoreWorkflow } = await import('./community/adoptStoreItem');
    const source = { sourceId, itemId: 'bundle', version: '1' };
    const memberRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const memberKey = '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f';
    const memberDefinition = (text: string) => ({ version: 1 as const, inputs: [], defaults: {},
        blocks: [{ kind: 'wait' as const, id: 'review', document: { text, references: [], attachments: [] } }] });
    const publication = (version: string, text: string) => ({
        summary: { ...source, version, kind: 'workflow', title: 'Review bundle' },
        payload: freezeRegistryWorkflowV1({ version, definition: { version: 1, inputs: [], defaults: {},
            blocks: [{ kind: 'workflow', id: 'member', workflowRef: memberRef, input: {} }] },
            members: [{ sourceRef: memberRef, key: memberKey, title: 'Member', definition: memberDefinition(text) }],
        }),
        fetchedAt: 1,
    });
    answer('/v1/community-index/listings/bundle/versions/1', { body: publication('1', 'Original') });
    const upstream = publication('2', upstreamText);
    answer('/v1/community-index/listings/bundle', { body: { status: 'live', summary: upstream.summary,
        markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
        versions: [{ version: '2', changelog: null, createdAt: 1 }] } });
    answer('/v1/community-index/listings/bundle/versions/2', { body: upstream });
    const recipient = captureActiveServerAccountScopeLifetime();
    if (!recipient) throw new Error('Expected the recipient Account');
    const definitionId = await adoptStoreWorkflow(source, recipient);
    const root = await getWorkflowDefinition({ definitionId, accountLifetime: recipient });
    const lineage = root.metadata.storeCopy?.lineage;
    const block = root.definition.blocks[0];
    const ref = block?.kind === 'workflow' ? parseWorkflowDefinitionRefV1(block.workflowRef) : null;
    if (!lineage || ref?.kind !== 'artifact') throw new Error('Expected an adopted bundle with private copy lineage');
    const member = await getWorkflowDefinition({ definitionId: ref.artifactId, accountLifetime: recipient });
    const memberLineage = member.metadata.storeCopy?.lineage;
    if (!memberLineage?.memberKey) throw new Error('Expected private member lineage');
    return { definitionId, root, lineage, member, memberLineage, memberDefinition, recipient, serve, publication };
}

it('keeps the private Workflow readable after recording its Store publication', async () => {
    const { fixture, serverUrl } = await setup('workflow-publication-link', 'workflow');
    const { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { WorkflowDefinitionArtifactHeaderV1Schema } = await import('@happier-dev/protocol/workflows/workflowDefinitionV1');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { createWorkflowDefinition, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { recordArtifactPublishedAs } = await import('./publish/freezeArtifactForStore');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    onTestFinished(() => account.dispose());
    const { accountLifetime } = account;
    const definitionId = 'c2d5a77e-3c7d-41c5-8740-3de3aa6c630b';
    const metadata = { title: 'Private review', description: 'Retain the private source description.' };
    const created = await createWorkflowDefinition({ definitionId, accountLifetime, metadata,
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
            document: { text: 'Read the source notes', references: [], attachments: [] } }] } });
    const publishedAs = { indexUrl: serverUrl, listingId: 'published-review' };
    const saved = fixture.boundary.read(definitionId);
    if (!saved) throw new Error('Expected the committed Workflow Artifact');
    const header = WorkflowDefinitionArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(saved.header));
    const laterClientRow = { ...saved, header: encodePlainArtifactStoredContent({ ...header,
        metadata: { ...header.metadata, laterClientNote: 'Retain the future metadata.' } }) };

    fixture.boundary.replaceStoredRow(laterClientRow);
    await expect(recordArtifactPublishedAs(accountLifetime.scope, definitionId, publishedAs)).resolves.toBe(true);
    const published = fixture.boundary.read(definitionId);
    if (!published) throw new Error('Expected the published Workflow Artifact');
    expect(decodePlainArtifactStoredContent(published.header)).toMatchObject({
        metadata: { ...metadata, publishedAs, laterClientNote: 'Retain the future metadata.' },
    });

    const reopened = await getWorkflowDefinition({ definitionId, accountLifetime });
    expect(reopened).toMatchObject({ definitionId, definition: created.definition, metadata: { ...metadata, publishedAs } });
    expect(reopened.revision).toEqual({ headerVersion: created.revision.headerVersion + 1, bodyVersion: created.revision.bodyVersion + 1 });
    expect(fixture.boundary.read(definitionId)?.body).toBe(saved.body);
});

it('checks an unchanged Store Workflow copy without reading the publication body or catalog', async () => {
    const { definitionId, root, lineage, recipient, serve, publication } = await adoptStoreBundleUpdateFixture('workflow-check-cost');
    const { checkStoreCopyUpdate } = await import('./community/storeCopyUpdate');
    const listingPath = '/v1/community-index/listings/bundle';
    const current = publication('1', 'Original');
    const reads: string[] = [];
    serve(async (path, init) => {
        if (!path.startsWith('/v1/community-index/')) return null;
        reads.push(`${init?.method ?? 'GET'} ${path}`);
        if (path === COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 && init?.method === 'POST') {
            return createCommunityIndexUpdatesFixtureResponse(JSON.parse(String(init.body)), slug =>
                slug === current.summary.itemId
                    ? { slug, status: 'live', kind: current.summary.kind, version: current.summary.version } : undefined);
        }
        if (path === `${listingPath}/versions`) return Response.json(current);
        return null;
    });

    await expect(checkStoreCopyUpdate({ kind: 'workflow', definitionId, lineage, definition: root.definition, recipient }))
        .resolves.toMatchObject({ state: 'up_to_date' });
    expect(reads).toEqual([`POST ${COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1}`]);
});

it('requires a choice before replacing a Store Workflow bundle with a locally edited member', async () => {
    const { definitionId, root, lineage, member, memberDefinition, recipient } = await adoptStoreBundleUpdateFixture('workflow-member-update');
    const { updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate } = await import('./community/storeCopyUpdate');
    const input = { kind: 'workflow' as const, definitionId, lineage, definition: root.definition, recipient };
    expect(await checkStoreCopyUpdate(input)).toMatchObject({ state: 'update_available', latestVersion: '2' });

    await updateWorkflowDefinition({ definitionId: member.definitionId, expectedRevision: member.revision,
        definition: memberDefinition('My local edit'), metadata: member.metadata, accountLifetime: recipient });
    expect(await applyStoreCopyWorkflowUpdate({ definitionId, expectedRevision: root.revision,
        latestVersion: '2', mode: 'replace_unedited', recipient }))
        .toMatchObject({ kind: 'needs_choice', update: { state: 'needs_choice', latestVersion: '2' } });
    expect(await checkStoreCopyUpdate(input)).toMatchObject({ state: 'needs_choice', latestVersion: '2' });
});

it('compares a description-only Workflow bundle member edit before replacing the copy', async () => {
    const { definitionId, root, lineage, member, recipient } = await adoptStoreBundleUpdateFixture('workflow-member-description', 'Original');
    const { updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { buildWorkflowEditorDraftFromDefinition } = await import('@/sync/domains/workflows/workflowAuthoring');
    const { listWorkflowDraftDifferences } = await import('@/sync/domains/workflows/workflowDraftDifferences');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate, readStoreCopyWorkflowVersion } = await import('./community/storeCopyUpdate');
    const check = () => checkStoreCopyUpdate({ kind: 'workflow', definitionId, lineage, definition: root.definition, recipient });
    expect(await check()).toMatchObject({ state: 'update_available', latestVersion: '2' });

    const description = 'Review the deployment checklist before publishing.';
    await updateWorkflowDefinition({ definitionId: member.definitionId, expectedRevision: member.revision,
        definition: member.definition, metadata: { ...member.metadata, description }, accountLifetime: recipient });
    const upstream = await readStoreCopyWorkflowVersion({ definitionId, latestVersion: '2', recipient });
    const draft = buildWorkflowEditorDraftFromDefinition({ draftId: definitionId, name: root.metadata.title, definition: root.definition });
    expect(listWorkflowDraftDifferences(draft, draft, undefined, upstream.comparison).members).toEqual([
        expect.objectContaining({ definitionId: member.definitionId, kind: 'changed',
            differences: expect.objectContaining({ description: { local: description, current: '' }, blocks: [] }) }),
    ]);
    expect(await check()).toMatchObject({ state: 'needs_choice', latestVersion: '2' });
    expect(await applyStoreCopyWorkflowUpdate({ definitionId, expectedRevision: root.revision,
        latestVersion: '2', mode: 'replace_unedited', recipient })).toMatchObject({ kind: 'needs_choice' });
});

it('asks before replacing a Workflow bundle whose member the person only renamed', async () => {
    const { definitionId, root, lineage, member, recipient } = await adoptStoreBundleUpdateFixture('workflow-member-title', 'Original');
    const { updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate, readStoreCopyWorkflowVersion } = await import('./community/storeCopyUpdate');
    const check = () => checkStoreCopyUpdate({ kind: 'workflow', definitionId, lineage, definition: root.definition, recipient });
    expect(await check()).toMatchObject({ state: 'update_available', latestVersion: '2' });

    await updateWorkflowDefinition({ definitionId: member.definitionId, expectedRevision: member.revision,
        definition: member.definition, metadata: { ...member.metadata, title: 'My member' }, accountLifetime: recipient });
    expect(await check()).toMatchObject({ state: 'needs_choice', latestVersion: '2' });
    expect(await applyStoreCopyWorkflowUpdate({ definitionId, expectedRevision: root.revision,
        latestVersion: '2', mode: 'replace_unedited', recipient })).toMatchObject({ kind: 'needs_choice' });
    expect((await readStoreCopyWorkflowVersion({ definitionId, latestVersion: '2', recipient })).comparison?.members)
        .toMatchObject([{ local: { title: 'My member' }, current: { title: 'Member' } }]);
});

it('keeps bundled Workflow updates on the root instead of replacing an opened member with the root', async () => {
    const { member, memberLineage, recipient } = await adoptStoreBundleUpdateFixture('workflow-member-keeps-role');
    const { getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { applyStoreCopyWorkflowUpdate, checkStoreCopyUpdate } = await import('./community/storeCopyUpdate');
    const check = await checkStoreCopyUpdate({ kind: 'workflow', definitionId: member.definitionId, lineage: memberLineage, definition: member.definition, recipient });
    const apply = applyStoreCopyWorkflowUpdate({ definitionId: member.definitionId, expectedRevision: member.revision,
        latestVersion: '2', mode: 'replace_confirmed', recipient });
    await expect(apply).rejects.toMatchObject({ code: 'listing_unavailable' });
    expect(check).toBeNull();
    const saved = await getWorkflowDefinition({ definitionId: member.definitionId, accountLifetime: recipient });
    expect(saved.definition).toEqual(member.definition);
});

it('records a Store copy only after the Action saves it to the requesting Home', async () => {
    const { answer, serve, sourceId, fixture } = await setup('asset-adoption-owner', 'asset', undefined, undefined, [], true);
    const source = { sourceId, itemId: 'hello', version: '2' };
    const acceptedWrites: { path: string; storedCopies: number }[] = [];
    let canSave = false;
    serve(async (path, init) => {
        if (path === '/v1/artifacts' && init?.method === 'POST' && !canSave) {
            return Response.json({ error: 'storage_quota_exceeded' }, { status: 413 });
        }
        if (path === '/v1/community-index/listings/hello/use' && init?.method === 'POST') {
            acceptedWrites.push({ path, storedCopies: fixture.boundary.list().length });
            return Response.json({ recorded: true });
        }
        return null;
    });
    answer('/v1/community-index/listings/hello/versions/2', { body: { fetchedAt: 1,
        summary: { ...source, kind: 'asset', title: 'Hello',
            assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
        payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave',
            mediaType: 'image/png',
            contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] },
    } });
    const { STORE_ADOPT_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const take = () => scopedHomeActionExecutor({ serverId: fixture.home.id, accountId: 'alice' })(
        STORE_ADOPT_ACTION_ID_V1, { kind: 'asset', source }, { surface: 'ui', authority: 'present_user' });
    expect(await take()).toMatchObject({ ok: false });
    expect(acceptedWrites).toEqual([]);

    canSave = true;
    expect(await take()).toMatchObject({ ok: true });
    expect(acceptedWrites).toEqual([{ path: '/v1/community-index/listings/hello/use', storedCopies: 1 }]);
});

it('shows every picture of only the selected asset pack version on the shared listing', async () => {
    const reads: string[] = [];
    const { answer, serve, sourceId } = await setup('asset-gallery', 'asset');
    serve(async path => {
        if (path.startsWith('/v1/community-index/')) reads.push(path);
        return null;
    });
    const itemId = 'hello';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=';
    const packs = [
        { version: '2', labels: ['Wave', 'Hello again'] },
        { version: '3', labels: ['New wave'] },
    ].map(({ version, labels }) => ({
        summary: { sourceId, kind: 'asset', itemId, title: 'Hello', version,
            iconUrl: 'https://artwork.test/pack-summary.png',
            assetPackMetadata: { itemType: 'sticker', itemCount: labels.length } },
        payload: { kind: 'asset', itemType: 'sticker', version, items: labels.map((label, index) => ({
            id: `item-${index}`, label, mediaType: 'image/png', contentBase64: png,
        })) },
    }));
    for (const pack of packs) answer(`/v1/community-index/listings/${itemId}/versions/${pack.summary.version}`,
        { body: { ...pack, fetchedAt: 1 } });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId, version: '2' } as const;
    const { storeKinds } = await import('./catalog/storeKinds');
    // The pinned listing goes through the same kind binding as browsing and Installed.
    const Listing = storeKinds.asset.openListing;
    expect(Listing).toBeTypeOf('function');
    const { CapabilityListingDetail } = await import('@/components/capabilities/add/CapabilityAddModal');
    const onClose = () => {};
    const screen = await renderScreen(<Listing reference={reference} size="details" pushed={false}
        presented onClose={onClose}>
        {state => state.kind === 'asset' && state.item
            ? <CapabilityListingDetail config={state.config} item={state.item} onClose={onClose} pushed={false} /> : null}
    </Listing>);

    await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.gallery')).not.toBeNull());
    const named = (label: string) => screen.findAll(node => node.props.testID === 'store.asset.gallery.picture'
        && node.props.accessibilityLabel === label).length > 0;
    expect(['Wave', 'Hello again', 'New wave'].map(named)).toEqual([true, true, false]);
    const { MediaPicture } = await import('@/components/ui/media/MediaPicture');
    const mark = screen.findAllByType(MediaPicture).find(picture => picture.props.testID === 'store.asset.mark');
    expect(mark?.props.uri).toBe(`data:image/png;base64,${png}`);
    await waitForHomeGovernance(() => expect(reads).toEqual([
        '/v1/community-index/listings/hello/versions/2?creatorProfile=1&listingDetails=1',
        '/v1/community-index/listings/hello/engagement',
    ]));
});

it('opens a kind a Community Index gained after it was added, without adding the Index again', async () => {
    // The recorded kinds are ['workflow']: the Index held only a Workflow when it was added.
    const { answer, sourceId } = await setup('asset-later', 'workflow');
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
    answer('/v1/community-index/listings/hello/versions/2', { body: { fetchedAt: 1,
        summary: { sourceId, kind: 'asset', itemId: 'hello', title: 'Hello', version: '2',
            assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
        payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [
            { id: 'item-0', label: 'Wave', mediaType: 'image/png', contentBase64: png }] } } });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'hello', version: '2' } as const;
    const { storeKinds } = await import('./catalog/storeKinds');
    const Listing = storeKinds.asset.openListing;
    const { CapabilityListingDetail } = await import('@/components/capabilities/add/CapabilityAddModal');
    const onClose = () => {};
    const screen = await renderScreen(<Listing reference={reference} size="details" pushed={false}
        presented onClose={onClose}>
        {state => state.kind === 'asset' && state.item
            ? <CapabilityListingDetail config={state.config} item={state.item} onClose={onClose} pushed={false} /> : null}
    </Listing>);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.gallery')).not.toBeNull());
    expect(screen.findByTestId('store.listing.failed')).toBeNull();
});

it('revalidates the Community list on return to the Store', async () => {
    const { serve, sourceId } = await setup('warm-community-list', 'workflow',
        async () => Response.json({ v: 1, kind: 'happier-catalog', items: [] }));
    const listing = (itemId: string, title: string) => ({
        summary: { sourceId, kind: 'workflow', itemId, title, version: '1' },
    });
    let items = [listing('old', 'Old checklist'), listing('kept', 'Kept checklist')];
    serve(async path => path === '/v1/community-index/catalog.json'
        ? Response.json({ v: 1, kind: 'happier-catalog', items }) : null);
    const { StoreKindPage } = await import('./StoreKindPage');
    const open = () => renderStoreRoute({ view: 'kind', kind: 'workflow' }, <StoreKindPage kind="workflow" presented />);

    const first = await open();
    await waitForHomeGovernance(() => expect(first.screen.getTextContent()).toContain('Old checklist'));
    await first.screen.unmount();

    items = [listing('new', 'New checklist'), listing('kept', 'Kept checklist')];
    const returned = await open();
    await waitForHomeGovernance(() => expect(returned.screen.getTextContent()).toContain('New checklist'));
    expect(returned.screen.getTextContent()).toContain('Kept checklist');
    expect(returned.screen.getTextContent()).not.toContain('Old checklist');
});

it('lists a kind a Community Index gained after it was added', async () => {
    // The built-in Community Index answers too; it holds nothing here.
    const { answer, sourceId } = await setup('asset-listed-later', 'workflow',
        async () => Response.json({ v: 1, kind: 'happier-catalog', items: [] }));
    answer('/v1/community-index/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [
        { summary: { sourceId, kind: 'asset', itemId: 'line-icons', title: 'Line icons', version: '1',
            assetPackMetadata: { itemType: 'icon', itemCount: 4 } } }] } });
    const { StoreKindPage } = await import('./StoreKindPage');
    const { screen } = await renderStoreRoute({ view: 'kind', kind: 'asset' }, <StoreKindPage kind="asset" presented />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Line icons'));
});

it('shows all bundled asset packs on a cold Store page while Community is still loading', async () => {
    const { APP_HAPPIER_COMMUNITY_SOURCE: community } = await import('@/registries/appRegistrySources');
    const { StoreKindPage } = await import('./StoreKindPage');
    const held = createDeferred<Response>();
    onTestFinished(() => held.resolve(new Response(null, { status: 404 })));
    const { serve } = await setup('cold-bundled-assets', 'asset', async url => url === community.url
        ? held.promise : Response.json({ v: 1, kind: 'happier-catalog', items: [] }),
    undefined, [], true, false, []);
    let homeRequested = false;
    serve(async path => {
        if (path !== '/v1/community-index/catalog.json') return null;
        homeRequested = true;
        return held.promise;
    });

    const { screen } = await renderStoreRoute({ view: 'kind', kind: 'asset' }, <StoreKindPage kind="asset" presented />);
    await waitForHomeGovernance(() => expect(homeRequested).toBe(true));
    await waitForHomeGovernance(() => {
        const titles = ['Humaaans', 'Open Peeps', 'Open Doodles', 'IRA Design'];
        const text = screen.getTextContent();
        expect(titles.filter(title => text.includes(title))).toEqual(titles);
    });
});

it.each(['theme', 'asset'] as const)('shows a cold %s shelf before a Community catalog with editorial content answers', async kind => {
    const { BUILT_IN_REGISTRY_SOURCES_V1, HAPPIER_PICKS_SOURCE_ID } = await import('@happier-dev/protocol/registries');
    const { APP_HAPPIER_COMMUNITY_SOURCE: community } = await import('@/registries/appRegistrySources');
    const { Directory, StoreKindPage } = await import('./StoreKindPage');
    const picks = BUILT_IN_REGISTRY_SOURCES_V1.find(source => source.id === HAPPIER_PICKS_SOURCE_ID)!;
    const openVsx = new URL(BUILT_IN_REGISTRY_SOURCES_V1.find(source => source.format === 'open-vsx')!.url);
    const held = createDeferred<Response>();
    onTestFinished(() => held.resolve(new Response(null, { status: 404 })));
    const titles = kind === 'asset' ? ['Humaaans', 'Open Peeps', 'Open Doodles', 'IRA Design'] : ['Palette'];
    let communityRequested = false;
    const { serve } = await setup(`cold-${kind}`, kind, async url => {
        if (url === community.url) return held.promise;
        if (url === picks.url) return Response.json({ v: 1, kind: 'happier-catalog', items: [] });
        const target = new URL(url);
        if (target.origin !== openVsx.origin || target.pathname !== `${openVsx.pathname}/-/search`) return null;
        return Response.json({ offset: 0, totalSize: 1, extensions: [{
            namespace: 'publisher', name: 'palette', version: '1.0.0', displayName: 'Palette',
        }] });
    }, undefined, ['plugin']);
    serve(async path => {
        if (path !== '/v1/community-index/catalog.json') return null;
        communityRequested = true;
        return held.promise;
    });
    const { screen } = await renderStoreRoute({ view: 'kind', kind }, <StoreKindPage kind={kind} presented />);
    await waitForHomeGovernance(() => expect(communityRequested).toBe(true));
    await waitForHomeGovernance(() => {
        const directory = screen.root.findByType(Directory);
        expect(directory.props.rows.map((row: { title: string }) => row.title))
            .toEqual(titles);
        expect(directory.props.list.loading).toBe(true);
    });
});

it('browses each kind people publish as its own category, on its page and in Search', async () => {
    // The built-in Community Index answers too; it holds nothing here.
    const { answer, sourceId } = await setup('library-kinds', 'crew',
        async () => Response.json({ v: 1, kind: 'happier-catalog', items: [] }), undefined, ['prompt']);
    answer('/v1/community-index/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [
        { summary: { sourceId, kind: 'prompt', itemId: 'release-review', title: 'Release review', version: '1' } },
        { summary: { sourceId, kind: 'crew', itemId: 'release-crew', title: 'Release crew', version: '1' } }] } });
    const { StoreKindPage } = await import('./StoreKindPage');
    const prompts = await renderStoreRoute({ view: 'kind', kind: 'prompt' }, <StoreKindPage kind="prompt" presented />);
    await waitForHomeGovernance(() => expect(prompts.screen.getTextContent()).toContain('Release review'));
    expect(prompts.screen.getTextContent()).not.toContain('Release crew');
    await prompts.screen.unmount();
    const crews = await renderStoreRoute({ view: 'kind', kind: 'crew' }, <StoreKindPage kind="crew" presented />);
    await waitForHomeGovernance(() => expect(crews.screen.getTextContent()).toContain('Release crew'));
    await crews.screen.unmount();
    const { StoreSearchPage } = await import('./StoreSearchPage');
    const { Directory } = await import('./StoreKindPage');
    const search = await renderStoreRoute({ view: 'search', q: 'Release' }, <StoreSearchPage presented />);
    await waitForHomeGovernance(() => expect(search.screen.root.findByType(Directory).props.rows
        .map((row: { group: string; title: string }) => [row.group, row.title])).toEqual(
        expect.arrayContaining([['prompt', 'Release review'], ['crew', 'Release crew']])));
});

it('ranks every loaded pack by its uses under Most used, past the section previews, and returns to the catalogs', async () => {
    const pack = (sourceId: string, itemId: string, uses: number) => ({ summary: { sourceId, kind: 'asset', itemId, title: itemId, version: '1',
        assetPackMetadata: { itemType: 'icon', itemCount: 4 }, adoption: { uses, likes: 0, followers: 0 } } });
    // Six packs in the built-in Index: its section previews four, and the most used one stands after them.
    const community = ['one', 'two', 'three', 'four', 'five', 'six'].map((id, index) => pack('builtin:happier-community', id, index));
    const { answer, sourceId } = await setup('asset-most-used', 'asset',
        async () => Response.json({ v: 1, kind: 'happier-catalog', items: community }));
    answer('/v1/community-index/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [pack(sourceId, 'team', 3)] } });
    const { StoreKindPage } = await import('./StoreKindPage');
    const { screen } = await renderStoreRoute({ view: 'kind', kind: 'asset' }, <StoreKindPage kind="asset" presented />);
    const { Collection } = await import('@happier-dev/plugin-ui');
    const shown = () => (screen.findByType(Collection).props.model.keys as string[]).map(key => key.split('|')[2]);
    const bundled = ['humaaans', 'open-peeps', 'open-doodles', 'ira-design'];
    await waitForHomeGovernance(() => expect(new Set(shown())).toEqual(new Set(['one', 'two', 'three', 'four', 'team', ...bundled])));
    const catalogOrder = shown();
    await screen.pressByTestIdAsync('store.kind.order.mostUsed');
    expect(shown().slice(0, 3)).toEqual(['six', 'five', 'four']);
    expect(new Set(shown())).toEqual(new Set(['one', 'two', 'three', 'four', 'five', 'six', 'team', ...bundled]));
    expect(shown()).toHaveLength(11);
    await screen.pressByTestIdAsync('store.kind.order.catalog');
    expect(shown()).toEqual(catalogOrder);
});

it('names a restricted Community listing and its reason instead of a retryable failure', async () => {
    const { serve } = await setup('asset-restricted', 'asset');
    serve(async path => path.startsWith('/v1/community-index/listings/hello')
        ? Response.json({ status: 'restricted', reason: 'Under review for impersonation.' }, { status: 403 }) : null);
    const reference = { type: 'registryItem', kind: 'asset', sourceId: deriveMarketplaceSourceId(
        'https://store-parity-asset-restricted.test/v1/community-index/catalog.json'), itemId: 'hello', version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);

    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.restricted')).not.toBeNull());
    expect(screen.getTextContent()).toContain('Under review for impersonation.');
    expect(screen.findByTestId('store.listing.failed')).toBeNull();
});

it.each(['asset', 'theme'] as const)('says a withdrawn %s listing left the Store, with the way back and no Retry', async kind => {
    const { t } = await import('@/text');
    const { serve } = await setup(`${kind}-withdrawn`, kind);
    let status = 404;
    serve(async path => path.startsWith('/v1/community-index/listings/hello')
        ? Response.json({ error: status === 404 ? 'not_found' : 'unavailable' }, { status }) : null);
    const reference = { type: 'registryItem', kind, sourceId: deriveMarketplaceSourceId(
        `https://store-parity-${kind}-withdrawn.test/v1/community-index/catalog.json`), itemId: 'hello', version: '2' } as const;
    const onClose = vi.fn();
    const listing = () => <StoreListingBody reference={reference} presentation="pane" onClose={onClose} />;
    const screen = await renderScreen(listing());

    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.removed')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('capabilities.store.listing.removedCopies'));
    expect(screen.getTextContent()).not.toMatch(/retry/);
    await screen.pressByTestIdAsync('store.listing.removed-action');
    expect(onClose).toHaveBeenCalledOnce();
    await screen.unmount();

    status = 503;
    const unreachable = await renderScreen(listing());
    await waitForHomeGovernance(() => expect(unreachable.getTextContent()).toMatch(/retry/));
    expect(unreachable.findByTestId('store.listing.removed')).toBeNull();
});

it.each([
    ['asset', 'restricted'], ['asset', 'removed'], ['asset', 'offline'],
    ['theme', 'restricted'], ['theme', 'removed'], ['theme', 'offline'],
] as const)('replaces an open %s listing once its refresh finds it %s, and shows it again when it is back', async (kind, outcome) => {
    const { serve, sourceId } = await setup(`${kind}-refresh-${outcome}`, kind);
    const itemId = kind === 'theme' ? 'aurora' : 'hello';
    const path = `/v1/community-index/listings/${itemId}`;
    let available = true;
    serve(async requested => {
        if (requested === `${path}/engagement`) return Response.json({ liked: false, following: false });
        if (requested === `${path}/like`) {
            available = false;
            return Response.json({ recorded: true });
        }
        if (requested.split('?')[0] !== `${path}/versions/2`) return null;
        if (available) return Response.json(kind === 'theme' ? communityThemeListing(sourceId) : engagementListing(sourceId).body);
        return outcome === 'restricted' ? Response.json({ status: 'restricted', reason: 'Under review' }, { status: 403 })
            : outcome === 'removed' ? Response.json({ error: 'not_found' }, { status: 404 })
                : Response.json({ error: 'unavailable' }, { status: 503 });
    });
    const reference = { type: 'registryItem', kind, sourceId, itemId, version: '2' } as const;
    const listing = () => <StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />;
    const screen = await renderScreen(listing());
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')).not.toBeNull());
    expect(screen.findByTestId('store.listing.byline')).not.toBeNull();
    await screen.pressByTestIdAsync('store.listing.like');
    if (outcome === 'offline') {
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true));
        await flushHookEffects();
        expect(screen.findByTestId('store.listing.byline')).not.toBeNull();
        return;
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId(`store.listing.${outcome}`)).not.toBeNull());
    expect(screen.findByTestId('store.listing.like')).toBeNull();
    expect(screen.findByTestId('store.listing.byline')).toBeNull();
    expect(screen.findByTestId(`store.${kind}:primary`)).toBeNull();
    await screen.unmount();

    available = true;
    const reopened = await renderScreen(listing());
    await waitForHomeGovernance(() => expect(reopened.findByTestId('store.listing.byline')).not.toBeNull());
    expect(reopened.findByTestId(`store.listing.${outcome}`)).toBeNull();
});

it('reports a live Community listing to its own Home from the listing’s menu', async () => {
    const { answer, sourceId } = await setup('asset-report', 'asset');
    answer('/v1/community-index/listings/hello/versions/2', { body: { fetchedAt: 1,
        summary: { sourceId, kind: 'asset', itemId: 'hello', title: 'Hello', version: '2',
            assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
        payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
            contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] } } });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'hello', version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const restorePopover = withPopoverWebGlobals();
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.header.menu.trigger')).not.toBeNull());
        await screen.pressByTestIdAsync('store.asset.header.menu.trigger');
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.report')).not.toBeNull());
        await screen.pressByTestIdAsync('store.listing.report');
        await waitForHomeGovernance(() => expect(dialogs.show).toHaveBeenCalledTimes(1));
        expect(dialogs.show.mock.calls[0]![0]).toMatchObject({ props: { slug: 'hello', name: 'Hello' } });
    } finally { restorePopover(); }
});

it('reports a Community listing through its foreign public Index without forwarding Home credentials', async () => {
    const firstForeignOrigin = 'https://foreign-community-index-one.test';
    const secondForeignOrigin = 'https://foreign-community-index-two.test';
    const slug = 'unsafe-template';
    const received: Array<Readonly<{ url: string; init: RequestInit | undefined }>> = [];
    const listingReads: string[] = [];
    const { sourceId } = await setup('asset-public-report', 'asset', async (url, init) => {
        const read = new URL(url);
        const readAt = `${read.origin}${read.pathname}`;
        if (readAt === `${firstForeignOrigin}/v1/community-index/listings/${slug}/versions/2`
            || readAt === `${secondForeignOrigin}/v1/community-index/listings/${slug}/versions/2`) {
            listingReads.push(readAt);
            return Response.json({ fetchedAt: 1,
            summary: { sourceId: deriveMarketplaceSourceId(`${firstForeignOrigin}/v1/community-index/catalog.json`), kind: 'asset', itemId: slug, title: 'Unsafe template', version: '2',
                assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
            payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
                contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] } });
        }
        if (url === `${secondForeignOrigin}/v1/community-index/listings/${slug}/report`) {
            received.push({ url, init });
            return Response.json({ id: 'report-foreign' }, { status: 201 });
        }
        return null;
    }, firstForeignOrigin);
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: slug, version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const restorePopover = withPopoverWebGlobals();
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.header.menu.trigger')).not.toBeNull());
        const { storage } = await import('@/sync/domains/state/storage');
        const { applyPromptLibraryCatalogAcknowledgedRecord, getPromptLibraryCatalogValue } =
            await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        const scope = storage.getState().settingsScope;
        const snapshot = getPromptLibraryCatalogValue(scope, 'registry-sources');
        if (!scope || !snapshot.value || typeof snapshot.revision !== 'number') throw new Error('Expected the live registry-source setting');
        await act(async () => applyPromptLibraryCatalogAcknowledgedRecord(scope, { key: 'registry-sources', value: {
            ...snapshot.value,
            sources: snapshot.value.sources.map(source => source.id === sourceId
                ? { ...source, url: `${secondForeignOrigin}/v1/community-index/catalog.json` }
                : source),
        } }, snapshot.revision + 1, true));
        await waitForHomeGovernance(() => expect(listingReads).toContain(
            `${secondForeignOrigin}/v1/community-index/listings/${slug}/versions/2`));
        await screen.pressByTestIdAsync('store.asset.header.menu.trigger');
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.report')).not.toBeNull());
        await screen.pressByTestIdAsync('store.listing.report');
        await waitForHomeGovernance(() => expect(dialogs.show).toHaveBeenCalledTimes(1));
        const modal = dialogs.show.mock.calls[0]![0]!;
        let footer: React.ReactNode = null;
        const report = await renderScreen(React.createElement(modal.component, {
            ...modal.props,
            onClose: () => {},
            setChrome: (chrome: { footer?: React.ReactNode }) => { footer = chrome.footer ?? null; },
        }));
        try {
            report.changeTextByTestId('store.report.details', 'Collects credentials.');
            await report.pressByTestIdAsync('store.report.kind:malware');
            await waitForHomeGovernance(() => expect(footer).not.toBeNull());
            const controls = await renderScreen(<>{footer}</>);
            try {
                await controls.pressByTestIdAsync('store.report.send');
            } finally { await controls.unmount(); }
            await waitForHomeGovernance(() => expect(received).toHaveLength(1));
            expect(received[0]).toMatchObject({
                url: `${secondForeignOrigin}/v1/community-index/listings/${slug}/report`,
                init: { method: 'POST', credentials: 'omit' },
            });
            expect(new Headers(received[0]!.init?.headers).get('Authorization')).toBeNull();
            expect(JSON.parse(String(received[0]!.init?.body))).toEqual({ kind: 'malware', details: 'Collects credentials.' });
            await waitForHomeGovernance(() => expect(report.findByTestId('store.report.sent')).not.toBeNull());
        } finally { await report.unmount(); }
    } finally {
        restorePopover();
        await screen.unmount();
    }
});

it.each([true, false])('opens and uses the connected Store with Home link present = %s', async linked => {
    const endpoint = 'https://linked-store-engagement.test';
    const serverIdentityId = 'srv_linked_store_engagement';
    const directoryAccountId = 'reader-at-store';
    const slug = 'connected-pack';
    const prefix = '/v1/community-index';
    const listingPath = `${prefix}/listings/${slug}`;
    const publisherCredentialPath = '/v1/account-directory/community-index/publisher-credential';
    const sourceId = deriveMarketplaceSourceId(`${endpoint}${prefix}/catalog.json`);
    const summary = { sourceId, kind: 'asset', itemId: slug, title: 'Linked icons', version: '2',
        publisher: { name: 'Ana Ruiz', accountId: 'creator-ana' },
        assetPackMetadata: { itemType: 'sticker', itemCount: 1 } };
    const payload = { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave',
        mediaType: 'image/png', contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] };
    const effects: Array<Readonly<{ path: string; body: unknown }>> = [];
    let engagement = { liked: false, following: false };
    let linkReads = 0;
    let mints = 0;
    let homeOffline = false;
    const { fixture, serve } = await setup('asset-linked-engagement', 'asset', async (url, init) => {
        const { origin, pathname: path } = new URL(url);
        if (origin !== endpoint) return null;
        const auth = new Headers(init?.headers).get('Authorization');
        if (path === `${listingPath}/versions/2`) {
            expect(auth).toBeNull();
            return Response.json({ fetchedAt: 1, summary, payload });
        }
        if (path === publisherCredentialPath) {
            mints++;
            expect(auth === `Bearer ${directoryToken}`).toBe(true);
            return Response.json({ token: 'linked-engagement-test-credential' });
        }
        if (!path.startsWith(prefix)) return null;
        expect(auth === 'Bearer linked-engagement-test-credential').toBe(true);
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
        effects.push({ path, body });
        if (path === `${listingPath}/engagement`) return Response.json(engagement);
        if (path === `${prefix}/following`) return Response.json({ listings: engagement.following ? [summary] : [] });
        if (path === `${listingPath}/like`) engagement = { ...engagement, liked: body.liked };
        if (path === `${prefix}/creators/creator-ana/follow`) engagement = { ...engagement, following: body.following };
        if (path === `${listingPath}/use`) expect(fixture.boundary.list()).toHaveLength(1);
        return Response.json({ recorded: true });
    }, endpoint, [], true, true);
    const { buildAccountDirectoryLinkHttpPathV1 } = await import('@happier-dev/protocol/auth/accountDirectory');
    serve(async (path) => {
        if (path === `${prefix}/following`) return homeOffline
            ? new Response(null, { status: 503 }) : Response.json({ listings: [] });
        if (path !== buildAccountDirectoryLinkHttpPathV1(serverIdentityId)) return null;
        linkReads++;
        return linked ? Response.json({ v: 1, issuerSubjectId: directoryAccountId }) : new Response(null, { status: 404 });
    });
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createServedHomeAccountToken } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { getAccountServiceEndpointSnapshot, setAccountServiceEndpoint, DEFAULT_ACCOUNT_SERVICE_ENDPOINT } =
        await import('@/sync/domains/server/serverProfiles');
    const service = getAccountServiceEndpointSnapshot();
    const target = { endpoint, serverIdentityId };
    const directoryToken = createServedHomeAccountToken(directoryAccountId);
    await setAccountServiceEndpoint({ url: endpoint, serverIdentityId, source: 'user' });
    await TokenStorage.accountDirectoryAuthCredentials.set(target, { token: directoryToken });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: slug, version: '2' } as const;
    const { StoreFollowingSection } = await import('./community/StoreFollowingSection');
    const open = () => renderScreen(<><StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />
        {linked ? <StoreFollowingSection /> : null}</>);
    try {
        const screen = await open();
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset:primary')).not.toBeNull());
        await waitForHomeGovernance(() => expect(linkReads).toBeGreaterThan(0));
        if (linked) {
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')).not.toBeNull());
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.following.empty')).not.toBeNull());
            homeOffline = true;
            await screen.pressByTestIdAsync('store.listing.like');
            await screen.pressByTestIdAsync('store.listing.follow');
            await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')?.props['aria-pressed']).toBe(true));
            await waitForHomeGovernance(() => expect(screen.findByTestId(`store.following.row.${slug}`)).not.toBeNull());
            expect(screen.findByTestId('store.following.error')).not.toBeNull();
            expect(engagement).toEqual({ liked: true, following: true });
        } else {
            expect(screen.findByTestId('store.listing.like')).toBeNull();
            expect(screen.findByTestId('store.listing.follow')).toBeNull();
        }
        await screen.pressByTestIdAsync('store.asset:primary');
        await waitForHomeGovernance(() => expect(fixture.boundary.list()).toHaveLength(1));
        if (linked) {
            await waitForHomeGovernance(() => expect(effects).toContainEqual({ path: `${listingPath}/use`, body: {} }));
            expect(effects).toContainEqual({ path: `${listingPath}/like`, body: { liked: true } });
            expect(effects).toContainEqual({ path: `${prefix}/creators/creator-ana/follow`, body: { following: true } });
        } else {
            await waitForHomeGovernance(() => expect(linkReads).toBeGreaterThan(1));
            expect(mints).toBe(0);
            expect(effects).toEqual([]);
        }
        await screen.unmount();
        if (linked) {
            const reopened = await open();
            await waitForHomeGovernance(() => expect(reopened.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true));
            expect(reopened.findByTestId('store.listing.follow')?.props['aria-pressed']).toBe(true);
            await waitForHomeGovernance(() => expect(reopened.findByTestId(`store.following.row.${slug}`)).not.toBeNull());

            await reopened.pressByTestIdAsync('store.listing.follow');
            await waitForHomeGovernance(() => expect(reopened.findByTestId('store.listing.follow')?.props['aria-pressed']).toBe(false));
            await waitForHomeGovernance(() => expect(reopened.findByTestId(`store.following.row.${slug}`)).toBeNull());
            expect(reopened.findByTestId('store.following.error')).not.toBeNull();
            expect(reopened.findByTestId('store.following.empty')).toBeNull();
            expect(effects).toContainEqual({ path: `${prefix}/creators/creator-ana/follow`, body: { following: false } });
            await reopened.unmount();
        }
    } finally {
        await TokenStorage.accountDirectoryAuthCredentials.remove(target);
        await setAccountServiceEndpoint(service ?? DEFAULT_ACCOUNT_SERVICE_ENDPOINT);
    }
});

it('sends Like and Follow through the listing source’s typed Community Actions', async () => {
    const { answer, serve, sourceId } = await setup('asset-engagement', 'asset');
    const requests: Array<Readonly<{ path: string; body: unknown }>> = [];
    let engagement = { liked: false, following: false };
    serve(async (path, init) => {
        if (path === '/v1/community-index/listings/hello/engagement') {
            requests.push({ path, body: null });
            return Response.json(engagement);
        }
        if (path !== '/v1/community-index/listings/hello/like'
            && path !== '/v1/community-index/creators/creator-ana/follow') return null;
        const body = JSON.parse(String(init?.body ?? 'null'));
        if (path === '/v1/community-index/listings/hello/like') engagement = { ...engagement, liked: Boolean(body.liked) };
        else engagement = { ...engagement, following: Boolean(body.following) };
        requests.push({ path, body });
        return Response.json({ recorded: true });
    });
    answer('/v1/community-index/listings/hello/versions/2', { body: { fetchedAt: 1,
        summary: { sourceId, kind: 'asset', itemId: 'hello', title: 'Hello', version: '2',
            publisher: { name: 'Ana Ruiz', accountId: 'creator-ana' },
            assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
        payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
            contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] } } });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'hello', version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const restorePopover = withPopoverWebGlobals();
    try {
        await waitForHomeGovernance(() => expect(requests).toContainEqual({ path: '/v1/community-index/listings/hello/engagement', body: null }));
        // Lab store:detail: Like sits beside Use and Follow is the byline's sibling button, both visible, not behind ⋯.
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')).not.toBeNull());
        expect(screen.findByTestId('store.listing.byline')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Ana Ruiz');
        await screen.pressByTestIdAsync('store.listing.like');
        await waitForHomeGovernance(() => expect(requests).toContainEqual({ path: '/v1/community-index/listings/hello/like', body: { liked: true } }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true));
        await screen.pressByTestIdAsync('store.listing.like');
        await waitForHomeGovernance(() => expect(requests).toContainEqual({ path: '/v1/community-index/listings/hello/like', body: { liked: false } }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')).not.toBeNull());
        const { t: copy } = await import('@/text');
        expect(screen.findByTestId('store.listing.follow')?.props['aria-pressed']).toBe(false);
        await screen.pressByTestIdAsync('store.listing.follow');
        await waitForHomeGovernance(() => expect(requests).toContainEqual({ path: '/v1/community-index/creators/creator-ana/follow', body: { following: true } }));
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')?.props['aria-pressed']).toBe(true));
        expect(screen.getTextContent()).toContain(copy('session.follow.following'));
        await screen.pressByTestIdAsync('store.listing.follow');
        await waitForHomeGovernance(() => expect(requests).toContainEqual({ path: '/v1/community-index/creators/creator-ana/follow', body: { following: false } }));
        const { storage } = await import('@/sync/domains/state/storage');
        const { getPromptLibraryCatalogValue } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        const { writePromptLibraryRecord } = await import('@/sync/api/account/apiPromptLibraryCatalog');
        const scope = storage.getState().settingsScope;
        const snapshot = getPromptLibraryCatalogValue(scope, 'registry-sources');
        if (!scope || !snapshot.value || typeof snapshot.revision !== 'number') throw new Error('Expected the live registry-source setting');
        const { value, revision } = snapshot;
        await act(async () => {
            const receipt = await writePromptLibraryRecord(scope, {
                expectedRevision: revision,
                record: { key: 'registry-sources', value: { ...value,
                    // Moving the user catalog frees the generated Home source with the old ID. Retire that source too.
                    disabledSourceIds: [...value.disabledSourceIds, sourceId],
                    sources: value.sources.map(source => source.id === sourceId
                        ? { ...source, url: 'https://another-home.example.test/v1/community-index/catalog.json' }
                        : source),
                } },
            });
            expect(receipt.status).toBe('updated');
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')).toBeNull());
        expect(screen.findByTestId('store.listing.follow')).toBeNull();
        expect(requests.filter(request => request.path === '/v1/community-index/listings/hello/engagement')).toHaveLength(1);
        expect(requests).toHaveLength(5);
    } finally { restorePopover(); }
});

function engagementListing(sourceId: string) {
    return { body: { fetchedAt: 1,
        summary: { sourceId, kind: 'asset', itemId: 'hello', title: 'Hello', version: '2',
            publisher: { name: 'Ana Ruiz', accountId: 'creator-ana' }, adoption: { uses: 12, likes: 4, followers: 3 },
            assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
        payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
            contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] } } };
}

/** A node whose own text states `copy`. */
const states = (copy: string) => (node: Readonly<{ children: ReadonlyArray<unknown> }>) =>
    node.children.some(child => typeof child === 'string' && child.includes(copy));

async function fourLikesCopy() {
    const { t: copy } = await import('@/text');
    const fourLikes = copy('capabilities.store.community.listing.likes', { count: 4, shown: '4' });
    return { fourLikes, occurrences: (text: string) => text.split(fourLikes).length - 1 };
}

it('keeps the Index’s public Like count in the byline when this viewer’s private engagement read fails', async () => {
    const { fourLikes, occurrences } = await fourLikesCopy();
    const { answer, serve, sourceId } = await setup('asset-likes-unread', 'asset');
    let failedReads = 0;
    serve(async path => {
        if (path !== '/v1/community-index/listings/hello/engagement') return null;
        failedReads += 1;
        return Response.json({ error: 'unavailable' }, { status: 503 });
    });
    answer('/v1/community-index/listings/hello/versions/2', engagementListing(sourceId));
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'asset', sourceId,
        itemId: 'hello', version: '2' }} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(failedReads).toBe(1));
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.byline')).not.toBeNull());
    await flushHookEffects();
    expect(screen.findByTestId('store.listing.like')).toBeNull();
    expect(occurrences(screen.getTextContent())).toBe(1);
    expect(screen.findByTestId('store.listing.byline')?.findAll(states(fourLikes)).length).toBeGreaterThan(0);
});

it('offers Retry when this viewer’s own Like and Follow could not be read, and reads only those again', async () => {
    const { answer, serve, sourceId } = await setup('asset-engagement-retry', 'asset');
    const engagementRequests: string[] = [];
    let listingReads = 0;
    serve(async (path, init) => {
        if (path !== '/v1/community-index/listings/hello/engagement') return null;
        engagementRequests.push(init?.method ?? 'GET');
        return engagementRequests.length < 3 ? Response.json({ error: 'unavailable' }, { status: 503 })
            : Response.json({ liked: true, following: true });
    });
    answer('/v1/community-index/listings/hello/versions/2', { select: () => { listingReads += 1; return engagementListing(sourceId); } });
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'asset', sourceId,
        itemId: 'hello', version: '2' }} presentation="pane" onClose={() => {}} />);
    for (const reads of [1, 2]) {
        await waitForHomeGovernance(() => expect(engagementRequests).toHaveLength(reads));
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.engagement.retry')).not.toBeNull());
        expect(screen.findByTestId('store.listing.like')).toBeNull();
        expect(screen.findByTestId('store.listing.follow')).toBeNull();
        await screen.pressByTestIdAsync('store.listing.engagement.retry');
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true));
    expect(screen.findByTestId('store.listing.follow')?.props['aria-pressed']).toBe(true);
    expect(screen.findByTestId('store.listing.engagement.retry')).toBeNull();
    expect(engagementRequests).toEqual(['GET', 'GET', 'GET']);
    expect(listingReads).toBe(1);
});

it('retains the current viewer engagement when the same publisher refreshes the listing', async () => {
    const { answer, serve, sourceId } = await setup('asset-engagement-same-publisher-refresh', 'asset');
    let engagementReads = 0;
    let listingReads = 0;
    serve(async path => {
        if (path !== '/v1/community-index/listings/hello/engagement') return null;
        engagementReads += 1;
        return Response.json({ liked: true, following: true });
    });
    answer('/v1/community-index/listings/hello/versions/2', { select: () => {
        listingReads += 1;
        const { body } = engagementListing(sourceId);
        const title = listingReads === 1 ? 'Hello' : 'Renamed pack';
        return { body: { ...body, summary: { ...body.summary, title } } };
    } });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'hello', version: '2' } as const;
    const { storeKinds } = await import('./catalog/storeKinds');
    const { CapabilityListingDetail } = await import('@/components/capabilities/add/CapabilityAddModal');
    const Listing = storeKinds.asset.openListing;
    const onClose = () => {};
    let refresh: (() => Promise<void>) | undefined;
    const screen = await renderScreen(<Listing reference={reference} size="details" pushed={false}
        presented onClose={onClose}>
        {state => {
            if (state.kind !== 'asset' || !state.item) return null;
            refresh = state.refresh;
            return <CapabilityListingDetail config={state.config} item={state.item} onClose={onClose} pushed={false} />;
        }}
    </Listing>);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true));
    expect(engagementReads).toBe(1);
    expect(refresh).toEqual(expect.any(Function));
    await act(async () => { await refresh?.(); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Renamed pack'));
    await flushHookEffects();
    expect(listingReads).toBe(2);
    expect(engagementReads).toBe(1);
    expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true);
});

it('names the Like toggle by the Index’s public count, stated once, when the engagement read answers', async () => {
    const { fourLikes, occurrences } = await fourLikesCopy();
    const { answer, serve, sourceId } = await setup('asset-likes-read', 'asset');
    serve(async path => path === '/v1/community-index/listings/hello/engagement'
        ? Response.json({ liked: true, following: false }) : null);
    answer('/v1/community-index/listings/hello/versions/2', engagementListing(sourceId));
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'asset', sourceId,
        itemId: 'hello', version: '2' }} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true));
    // The public aggregate, not this viewer's arithmetic on it: still 4 though this viewer likes it.
    expect(occurrences(screen.getTextContent())).toBe(1);
    const like = screen.findByTestId('store.listing.like');
    expect(like?.props.accessibilityLabel).toBeUndefined();
    expect(like?.findAll(states(fourLikes)).length).toBeGreaterThan(0);
});

it('renders the Index’s new public counts in the open listing after engagement and Use', async () => {
    const { answer, serve, sourceId } = await setup('asset-live-engagement-counts', 'asset');
    const { t: copy } = await import('@/text');
    const labels = (likes: number, followers: number, uses: number) => ({
        likes: copy('capabilities.store.community.listing.likes', { count: likes, shown: String(likes) }),
        followers: copy('capabilities.store.community.listing.followers', { count: followers, shown: String(followers) }),
        uses: copy('capabilities.store.community.listing.uses', { count: uses, shown: String(uses) }),
    });
    let adoption = { uses: 12, likes: 4, followers: 3 };
    let liked = false;
    let following = false;
    serve(async (path, init) => {
        if (path === '/v1/community-index/listings/hello/engagement') return Response.json({ liked, following });
        if (path === '/v1/community-index/listings/hello/like') {
            liked = JSON.parse(String(init?.body)).liked;
            adoption = { ...adoption, likes: liked ? 7 : 6 };
        } else if (path === '/v1/community-index/creators/creator-ana/follow') {
            following = JSON.parse(String(init?.body)).following;
            adoption = { ...adoption, followers: 5 };
        } else if (path === '/v1/community-index/listings/hello/use') {
            adoption = { ...adoption, uses: 15 };
        } else {
            return null;
        }
        return Response.json({ recorded: true });
    });
    answer('/v1/community-index/listings/hello/versions/2', { select: () => {
        const { body } = engagementListing(sourceId);
        return { body: { ...body, summary: { ...body.summary, adoption } } };
    } });
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'asset', sourceId,
        itemId: 'hello', version: '2' }} presentation="pane" onClose={() => {}} />);
    const shows = (label: string) => expect(screen.getTextContent()).toContain(label);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(false);
        shows(labels(4, 3, 12).likes);
    });
    await screen.pressByTestIdAsync('store.listing.like');
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true);
        shows(labels(7, 3, 12).likes);
    });
    await screen.pressByTestIdAsync('store.listing.like');
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(false);
        shows(labels(6, 3, 12).likes);
    });
    await screen.pressByTestIdAsync('store.listing.follow');
    await waitForHomeGovernance(() => shows(labels(6, 5, 12).followers));
    await screen.pressByTestIdAsync('store.asset:primary');
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.asset.installed')).not.toBeNull();
        shows(labels(6, 5, 15).uses);
    });
});

it('keeps the open Workflow preview payload when Like refreshes the listing', async () => {
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const { StorePayloadPreview } = await import('./catalog/StorePayloadPreviewView');
    const { t } = await import('@/text');
    const { answer, serve, sourceId } = await setup('workflow-engagement-preview', 'workflow');
    let liked = false;
    const makePayload = (name: string, instructions: string) => freezeRegistryWorkflowV1({ version: '2', definition: {
        version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'draft', name: 'Draft the notes',
                document: { text: 'Write the notes.', references: [], attachments: [] } },
            { kind: 'wait', id: 'approve', name,
                document: { text: instructions, references: [], attachments: [] } },
        ],
    } });
    let payload = makePayload('Approve the notes', 'Ship these notes?');
    serve(async path => {
        if (path === '/v1/community-index/listings/hello/engagement') return Response.json({ liked, following: false });
        if (path !== '/v1/community-index/listings/hello/like') return null;
        liked = !liked;
        return Response.json({ recorded: true });
    });
    answer('/v1/community-index/listings/hello/versions/2', { select: () => {
        const { body } = engagementListing(sourceId);
        const { assetPackMetadata: _assetPackMetadata, ...summary } = body.summary;
        return { body: { ...body, summary: { ...summary, kind: 'workflow',
            adoption: { ...summary.adoption, likes: liked ? 7 : 4 } }, payload } };
    } });
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'workflow',
        sourceId, itemId: 'hello', version: '2' }} presentation="pane" onClose={() => {}} />);
    try {
        const previewPayload = () => screen.findByType(StorePayloadPreview).props.payload;
        const expectLikes = async (count: number) => {
            await waitForHomeGovernance(() => expect(screen.getTextContent())
                .toContain(t('capabilities.store.community.listing.likes', { count, shown: String(count) })));
        };
        await expectLikes(4);
        const initialPreview = previewPayload();
        expect(initialPreview).toEqual(payload);

        await screen.pressByTestIdAsync('store.listing.like');
        await expectLikes(7);
        expect(previewPayload()).toBe(initialPreview);

        payload = makePayload('Approve the announcement', 'Send these notes to the team?');
        await screen.pressByTestIdAsync('store.listing.like');
        await expectLikes(4);
        await waitForHomeGovernance(() => expect(previewPayload()).toEqual(payload));
    } finally {
        await screen.unmount();
        await flushHookEffects();
    }
});

it('holds Like and Follow pending on their own buttons while both Index replies are outstanding', async () => {
    const { answer, serve, sourceId } = await setup('asset-engagement-overlap', 'asset');
    let resolveLike!: (response: Response) => void;
    let resolveFollow!: (response: Response) => void;
    const writes: string[] = [];
    serve(async path => {
        if (path === '/v1/community-index/listings/hello/engagement') return Response.json({ liked: false, following: false });
        if (path === '/v1/community-index/listings/hello/like') {
            writes.push('like');
            return new Promise<Response>(resolve => { resolveLike = resolve; });
        }
        if (path === '/v1/community-index/creators/creator-ana/follow') {
            writes.push('follow');
            return new Promise<Response>(resolve => { resolveFollow = resolve; });
        }
        return null;
    });
    answer('/v1/community-index/listings/hello/versions/2', engagementListing(sourceId));
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'asset', sourceId,
        itemId: 'hello', version: '2' }} presentation="pane" onClose={() => {}} />);
    const busy = (testID: string) => Boolean(screen.findByTestId(testID)?.props['aria-busy']);
    const pressed = (testID: string) => screen.findByTestId(testID)?.props['aria-pressed'];
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')).not.toBeNull());
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')).not.toBeNull());

    await act(async () => { screen.pressByTestId('store.listing.like'); });
    await waitForHomeGovernance(() => expect(writes).toEqual(['like']));
    await waitForHomeGovernance(() => expect(busy('store.listing.like')).toBe(true));
    // Follow starts while Like is still waiting; neither takes the other's pending state.
    await act(async () => { screen.pressByTestId('store.listing.follow'); });
    await waitForHomeGovernance(() => expect(writes).toEqual(['like', 'follow']));
    await waitForHomeGovernance(() => expect(busy('store.listing.follow')).toBe(true));
    expect(busy('store.listing.like')).toBe(true);

    // Like settles on its own while Follow keeps waiting.
    await act(async () => { resolveLike(Response.json({ recorded: true })); });
    await waitForHomeGovernance(() => expect(pressed('store.listing.like')).toBe(true));
    await waitForHomeGovernance(() => expect(busy('store.listing.like')).toBe(false));
    expect(busy('store.listing.follow')).toBe(true);
    expect(pressed('store.listing.follow')).toBe(false);

    await act(async () => { resolveFollow(Response.json({ recorded: true })); });
    await waitForHomeGovernance(() => expect(pressed('store.listing.follow')).toBe(true));
    await waitForHomeGovernance(() => expect(busy('store.listing.follow')).toBe(false));
    expect(pressed('store.listing.like')).toBe(true);
});

it('does not let a retired Account engagement receipt choose the current Account’s listing mutation', async () => {
    const { answer, fixture, serve, sourceId, serverIdentityId, serverUrl } = await setup('asset-engagement-account-change', 'asset');
    let resolveAlice!: (response: Response) => void;
    let resolveBob!: (response: Response) => void;
    let engagementReads = 0;
    const mutations: Array<Readonly<{ path: string; body: unknown }>> = [];
    serve(async (path, init) => {
        if (path === '/v1/community-index/listings/hello/engagement') {
            engagementReads += 1;
            return new Promise<Response>(resolve => {
                if (engagementReads === 1) resolveAlice = resolve;
                else resolveBob = resolve;
            });
        }
        if (path === '/v1/community-index/listings/hello/like') {
            mutations.push({ path, body: JSON.parse(String(init?.body ?? 'null')) });
            return Response.json({ recorded: true });
        }
        return null;
    });
    answer('/v1/community-index/listings/hello/versions/2', { body: { fetchedAt: 1,
        summary: { sourceId, kind: 'asset', itemId: 'hello', title: 'Hello', version: '2',
            publisher: { name: 'Ana', accountId: 'creator-ana' }, assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
        payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
            contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] } } });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'hello', version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    const { storage } = await import('@/sync/domains/state/storage');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const originalScope = storage.getState().settingsScope;
    const originalProfileScope = storage.getState().profileScope;
    const restorePopover = (await import('@/dev/testkit/harness/popoverHarness')).withPopoverWebGlobals();
    let switched: Awaited<ReturnType<typeof TokenStorage.setCredentialsForServerUrlWithRollback>> = null;
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.header.menu.trigger')).not.toBeNull());
        await waitForHomeGovernance(() => expect(engagementReads).toBe(1));
        switched = await TokenStorage.setCredentialsForServerUrlWithRollback(serverUrl, { serverId: fixture.home.id }, {
            token: createAccountTokenForTests('bob', { currentAccount: true }),
        });
        if (!switched) throw new Error('Expected a test Account credential switch');
        await act(async () => storage.setState({ settingsScope: { serverId: serverIdentityId, accountId: 'bob' },
            profileScope: { serverId: serverIdentityId, accountId: 'bob' } }));
        await waitForHomeGovernance(() => expect(engagementReads).toBe(2));
        await act(async () => { resolveAlice(Response.json({ liked: true, following: true })); });
        await flushHookEffects();
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')).toBeNull());
        await act(async () => { resolveBob(Response.json({ liked: false, following: false })); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')).not.toBeNull());
        await screen.pressByTestIdAsync('store.listing.like');
        await waitForHomeGovernance(() => expect(mutations).toContainEqual({ path: '/v1/community-index/listings/hello/like', body: { liked: true } }));
    } finally {
        await switched?.rollback();
        await act(async () => storage.setState({ settingsScope: originalScope, profileScope: originalProfileScope }));
        restorePopover();
    }
});

it('does not let an old same-Account Follow acknowledgment alter a revised listing', async () => {
    const { answer, serve, sourceId } = await setup('asset-engagement-listing-change', 'asset');
    let listingReads = 0;
    let engagementReads = 0;
    let resolveCurrent!: (response: Response) => void;
    let resolveOldFollow!: (response: Response) => void;
    const followRequests: Array<Readonly<{ path: string; body: unknown }>> = [];
    serve(async (path, init) => {
        if (path === '/v1/community-index/listings/hello/engagement') {
            engagementReads += 1;
            if (engagementReads === 1) return Response.json({ liked: false, following: false });
            return new Promise<Response>(resolve => { resolveCurrent = resolve; });
        }
        if (path === '/v1/community-index/creators/creator-ana/follow') return new Promise<Response>(resolve => { resolveOldFollow = resolve; });
        if (path === '/v1/community-index/creators/creator-revised/follow') {
            followRequests.push({ path, body: JSON.parse(String(init?.body ?? 'null')) });
            return Response.json({ recorded: true });
        }
        return null;
    });
    answer('/v1/community-index/listings/hello/versions/2', { select: () => {
        listingReads += 1;
        return { body: { fetchedAt: listingReads,
            summary: { sourceId, kind: 'asset', itemId: 'hello', title: listingReads === 1 ? 'Hello' : 'Revised', version: '2',
                publisher: { name: 'Ana', accountId: listingReads === 1 ? 'creator-ana' : 'creator-revised' }, assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
            payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
                contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] } } };
    } });
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'hello', version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    const restorePopover = (await import('@/dev/testkit/harness/popoverHarness')).withPopoverWebGlobals();
    try {
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.header.menu.trigger')).not.toBeNull());
        await waitForHomeGovernance(() => expect(engagementReads).toBe(1));
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')).not.toBeNull());
        await act(async () => { screen.pressByTestId('store.listing.follow'); });
        await waitForHomeGovernance(() => expect(resolveOldFollow).toEqual(expect.any(Function)));
        const { storage } = await import('@/sync/domains/state/storage');
        const { applyPromptLibraryCatalogAcknowledgedRecord, getPromptLibraryCatalogValue } =
            await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
        const scope = storage.getState().settingsScope;
        const snapshot = getPromptLibraryCatalogValue(scope, 'registry-sources');
        if (!scope || !snapshot.value || typeof snapshot.revision !== 'number') throw new Error('Expected the live registry-source setting');
        await act(async () => applyPromptLibraryCatalogAcknowledgedRecord(scope, { key: 'registry-sources', value: {
            ...snapshot.value,
            sources: snapshot.value.sources.map(source => source.id === sourceId ? { ...source, title: 'Revised catalog' } : source),
        } }, snapshot.revision + 1, true));
        await waitForHomeGovernance(() => expect(listingReads).toBe(2));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Revised'));
        await waitForHomeGovernance(() => expect(engagementReads).toBe(2));
        await act(async () => { resolveCurrent(Response.json({ liked: false, following: false })); });
        await act(async () => { resolveOldFollow(Response.json({ recorded: true })); });
        await flushHookEffects();
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')).not.toBeNull());
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')?.props['aria-pressed']).toBe(false));
        await screen.pressByTestIdAsync('store.listing.follow');
        await waitForHomeGovernance(() => expect(followRequests).toContainEqual({
            path: '/v1/community-index/creators/creator-revised/follow', body: { following: true },
        }));
    } finally { restorePopover(); }
});

it('opens a Community Workflow detail on its frozen copy with the byline and factual counts', async () => {
    const { answer, sourceId } = await setup('workflow-detail', 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const payload = freezeRegistryWorkflowV1({ version: '2', definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review the summary', references: [], attachments: [] } }] } });
    answer('/v1/community-index/listings/daily-summary/versions/2', { body: { fetchedAt: 1, payload,
        summary: { sourceId, kind: 'workflow', itemId: 'daily-summary', title: 'Summarize', version: '2',
            publisher: { name: 'Ana Ruiz' }, adoption: { uses: 1200, likes: 4, followers: 380 } } } });
    const reference = { type: 'registryItem', kind: 'workflow', sourceId, itemId: 'daily-summary', version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);

    await waitForHomeGovernance(() => expect(screen.findByTestId('store.payload.preview')).not.toBeNull());
    const text = screen.getTextContent();
    expect(text).toContain('Ana Ruiz');
    const { t } = await import('@/text');
    expect(text).toContain(t('capabilities.store.community.listing.uses', { count: 1200, shown: '1.2k' }));
    expect(text).toContain(t('capabilities.store.community.listing.followers', { count: 380, shown: '380' }));
    // The listing closes on its facts, after what the copy holds, and names the source it came from.
    const order = screen.findAll(node => ['store.payload.preview', 'store.workflow.facts'].includes(node.props.testID))
        .map(node => node.props.testID);
    expect(order.indexOf('store.workflow.facts')).toBeGreaterThan(order.lastIndexOf('store.payload.preview'));
    expect(text).toContain(t('settingsPlugins.surfaces.listingSource'));
    // A Workflow copy runs with the person's own connections: Use carries the lab's one caution line.
    expect(text).toContain(t('capabilities.store.community.listing.useWorkflowCaution'));
});

async function openWorkflowWithPictures(suffix: string, galleryKeys: readonly string[]) {
    const { serve, sourceId, serverUrl } = await setup(suffix, 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const payload = freezeRegistryWorkflowV1({ version: '2', definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review the summary', references: [], attachments: [] } }] } });
    serve(async path => {
        const url = new URL(path, serverUrl);
        if (url.pathname !== '/v1/community-index/listings/daily-summary/versions/2') return null;
        return Response.json({ fetchedAt: 1, payload,
            summary: { sourceId, kind: 'workflow', itemId: 'daily-summary', title: 'Summarize', version: '2' },
            ...(url.searchParams.has('listingDetails') ? { listingDetails: { markdownDescription: 'Reads the day', tags: ['calm'], galleryKeys } } : {}) });
    });
    const reference = { type: 'registryItem', kind: 'workflow', sourceId, itemId: 'daily-summary', version: '2' } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('calm'));
    const { StoredImagePicture } = await import('@/components/ui/media/StoredImagePicture');
    const pictures = () => screen.findAllByType(StoredImagePicture).filter(node => node.props.testID === 'store.listing.gallery.image');
    return { screen, pictures, address: (key: string) => `${serverUrl}/v1/community-index/listings/daily-summary/assets/${key}` };
}

it("shows a Community listing's pictures in the publisher's order and opens them all in the picture viewer", async () => {
    const keys = ['c', 'a', 'b'].map(letter => letter.repeat(64));
    const { screen, pictures, address } = await openWorkflowWithPictures('listing-gallery', keys);

    expect(pictures().map(node => node.props.uri)).toEqual(keys.map(address));
    // The Workflow's own preview stays first; the pictures come before the facts.
    const order = screen.findAll(node => ['store.payload.preview', 'store.listing.gallery', 'store.workflow.facts'].includes(node.props.testID))
        .map(node => node.props.testID);
    expect(order.indexOf('store.listing.gallery')).toBeGreaterThan(order.lastIndexOf('store.payload.preview'));
    expect(order.indexOf('store.workflow.facts')).toBeGreaterThan(order.lastIndexOf('store.listing.gallery'));

    const { HappierPressable } = await import('@happier-dev/plugin-ui/presentation');
    const press = async (index: number) => {
        const tiles = screen.findAllByType(HappierPressable).filter(node => node.props.testID === 'store.listing.gallery.picture');
        await act(async () => { tiles[index]!.props.onPress({}); });
        return dialogs.show.mock.calls.at(-1)![0] as unknown as { props: { initialIndex: number;
            items: readonly { source: { source: { uri: string } } }[] } };
    };
    const opened = await press(1);
    expect(opened.props.initialIndex).toBe(1);
    expect(opened.props.items.map(item => item.source.source.uri)).toEqual(keys.map(address));

    // A picture that can't load leaves neither a frame nor a page in the viewer.
    await act(async () => { pictures()[0]!.props.onError('404'); });
    expect(pictures().map(node => node.props.uri)).toEqual(keys.slice(1).map(address));
    const reopened = await press(1);
    expect(reopened.props.initialIndex).toBe(1);
    expect(reopened.props.items.map(item => item.source.source.uri)).toEqual(keys.slice(1).map(address));
    await act(async () => { pictures()[1]!.props.onError('404'); });
    await act(async () => { pictures()[0]!.props.onError('404'); });
    expect(screen.findByTestId('store.listing.gallery')).toBeNull();
});

it('draws nothing for a Community listing without pictures', async () => {
    const { screen } = await openWorkflowWithPictures('listing-gallery-none', []);
    expect(screen.findByTestId('store.listing.gallery')).toBeNull();
});

const themeListingPath = '/v1/community-index/listings/aurora';
const themeListingVersionPath = `${themeListingPath}/versions/2`;
function communityThemeListing(sourceId: string) {
    const listing = { includes: [{ key: 'dark', label: 'Dark', mode: 'dark' }] };
    const raw = { schemaVersion: 1, id: 'aurora', name: 'Aurora', createdAt: '2026-11-17', updatedAt: '2026-11-17',
        base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: { 'background.canvas': '#172033' } }, assetAppearance: 'dark' };
    return {
        fetchedAt: 1,
        summary: { sourceId, kind: 'theme', itemId: 'aurora', title: 'Aurora', version: '2', description: 'Short palette summary',
            publisher: { name: 'Ana Ruiz', accountId: 'creator-ana' } },
        payload: { kind: 'theme', state: 'ready', version: '2', listing, ref: { kind: 'version', version: '2' },
            themes: [{ ...listing.includes[0], document: { raw, profile: raw, compatibility: {} } }] },
    };
}

it('opens a Community Theme with the exact rich description, Like, Follow and Report, then reopens it after restriction', async () => {
    const { serve, sourceId, serverUrl } = await setup('theme-community-detail', 'theme');
    const details = { markdownDescription: '**Warm highlights** at night', tags: [], galleryKeys: ['b'.repeat(64), 'a'.repeat(64)] };
    let restricted = false;
    let liked = false;
    serve(async (path, init) => {
        const url = new URL(path, serverUrl);
        if (url.pathname === themeListingVersionPath) {
            if (restricted) return Response.json({ status: 'restricted', reason: 'Under review' }, { status: 403 });
            return Response.json({ ...communityThemeListing(sourceId),
                ...(url.searchParams.get('listingDetails') === '1' ? { listingDetails: details } : {}) });
        }
        if (path === `${themeListingPath}/engagement`) return Response.json({ liked, following: false });
        if (path === `${themeListingPath}/like`) {
            liked = JSON.parse(String(init?.body)).liked;
            return Response.json({ recorded: true });
        }
        return null;
    });
    const reference = { type: 'registryItem', kind: 'theme', sourceId, itemId: 'aurora', version: '2' } as const;
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    onTestFinished(withPopoverWebGlobals());
    const open = () => renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    const screen = await open();
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.follow')).not.toBeNull());
    expect(screen.getTextContent()).toContain('Short palette summary');
    expect(screen.findAllByType('EnrichedMarkdownText').map(node => node.props.markdown)).toEqual([details.markdownDescription]);
    const { StoredImagePicture } = await import('@/components/ui/media/StoredImagePicture');
    expect(screen.findAllByType(StoredImagePicture).map(node => node.props.uri))
        .toEqual(details.galleryKeys.map(key => `${serverUrl}${themeListingPath}/assets/${key}`));
    await screen.pressByTestIdAsync('store.listing.like');
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.like')?.props['aria-pressed']).toBe(true));
    await screen.pressByTestIdAsync('store.theme.header.menu.trigger');
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.listing.report')).not.toBeNull());
    await screen.pressByTestIdAsync('store.listing.report');
    await waitForHomeGovernance(() => expect(dialogs.show).toHaveBeenCalledTimes(1));
    expect(dialogs.show.mock.calls[0]?.[0]).toMatchObject({ props: { slug: 'aurora', name: 'Aurora' } });
    await screen.unmount();
    restricted = true;
    const reopened = await open();
    await waitForHomeGovernance(() => expect(reopened.findByTestId('store.listing.restricted')).not.toBeNull());
    expect(reopened.getTextContent()).toContain('Under review');
    expect(reopened.findByTestId('store.listing.follow')).toBeNull();
    expect(reopened.findByTestId('store.listing.like')).toBeNull();
    expect(reopened.findByTestId('store.theme.header.menu.trigger')).toBeNull();
});

it.each(['install', 'keep'] as const)('records Community Theme use after a successful %s through its Action', async method => {
    const { answer, serve, sourceId, fixture } = await setup(`theme-community-${method}`, 'theme');
    answer(themeListingVersionPath, { body: communityThemeListing(sourceId) });
    let canSave = false;
    const recorded: boolean[] = [];
    const installedAtUse: number[] = [];
    serve(async (path, init) => {
        if (path === '/v1/artifacts' && init?.method === 'POST' && !canSave) return Response.json({ error: 'storage_quota_exceeded' }, { status: 413 });
        if (path !== `${themeListingPath}/use` || init?.method !== 'POST') {
            return createEmptyAccountBootstrapHttpResponse(new URL(path, 'https://home.test').pathname, init);
        }
        installedAtUse.push(fixture.boundary.list().length);
        const first = recorded.length === 0;
        recorded.push(first);
        return Response.json({ recorded: first });
    });
    const { THEME_ACTION_IDS } = await import('@happier-dev/protocol/actions/themeActionIdsV1');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const { getThemeTryOnOwner } = await import('@/theme/profiles/themeTryOnRuntime');
    const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
    const syncBridge = await loadSyncSingletonForTests();
    onTestFinished(syncBridge.dispose);
    const { switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    expect(await switchConnectionToActiveServer()).not.toBeNull();
    onTestFinished(disconnectActiveServerConnection);
    const owner = getThemeTryOnOwner();
    onTestFinished(() => { const snapshot = owner.read(); if (snapshot) owner.revert(snapshot.previewRef); });
    const execute = scopedHomeActionExecutor({ serverId: fixture.home.id, accountId: 'alice' });
    const context = { surface: 'ui', authority: 'present_user' } as const;
    const listing = { sourceId, itemId: 'aurora', version: '2' };
    const prepare = async () => {
        const opened = await execute(THEME_ACTION_IDS.storeGet, { listing }, context);
        expect(opened, opened.ok ? undefined : JSON.stringify(opened)).toMatchObject({ ok: true });
        if (method === 'install') return () => execute(THEME_ACTION_IDS.install, { listing }, context);
        const tried = await execute(THEME_ACTION_IDS.tryOn, { document: (opened as { result: { faces: unknown[] } }).result.faces[0],
            origin: { kind: 'store', listing: { sourceId, itemId: listing.itemId } }, mode: 'dark' }, context);
        expect(tried, tried.ok ? undefined : JSON.stringify(tried)).toMatchObject({ ok: true });
        const previewRef = owner.read()!.previewRef;
        return () => execute(THEME_ACTION_IDS.keep, { previewRef }, context);
    };
    const fail = await prepare();
    expect(installedAtUse).toEqual([]);
    const failed = await fail();
    expect(failed, JSON.stringify(failed)).toMatchObject({ ok: false, errorCode: 'theme_install_partial' });
    expect(installedAtUse).toEqual([]);
    canSave = true;
    const save = await prepare();
    const saved = await save();
    expect(saved, saved.ok ? undefined : JSON.stringify(saved)).toMatchObject({ ok: true });
    expect(installedAtUse).toEqual([1]);
    const repeat = await prepare();
    expect(await repeat()).toMatchObject({ ok: true });
    expect(installedAtUse).toEqual([1, 1]);
    expect(recorded).toEqual([true, false]);
});

it('renders a published Workflow description as formatted Markdown and its tags from the exact version read', async () => {
    const { serve, sourceId, serverUrl } = await setup('workflow-listing-details', 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const version = '2';
    const itemId = 'daily-summary';
    const payload = freezeRegistryWorkflowV1({ version, definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review the summary', references: [], attachments: [] } }] } });
    const details = { markdownDescription: '**Review** the daily release', tags: ['release-ops', 'human-check'] };
    serve(async path => {
        const url = new URL(path, serverUrl);
        if (url.pathname !== `/v1/community-index/listings/${itemId}/versions/${version}`) return null;
        return Response.json({ fetchedAt: 1, payload,
            summary: { sourceId, itemId, version, kind: 'workflow', title: 'Summarize', description: 'Short summary' },
            ...(url.searchParams.get('listingDetails') === '1' ? { listingDetails: details } : {}) });
    });
    const reference = { type: 'registryItem', kind: 'workflow', sourceId, itemId, version } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.payload.preview')).not.toBeNull());
    // The publisher writes Markdown, so the shared Markdown reader draws it, not plain text.
    await waitForHomeGovernance(() => expect(screen.findAllByType('EnrichedMarkdownText').map(node => node.props.markdown))
        .toEqual([details.markdownDescription]));
    for (const tag of details.tags) expect(screen.getTextContent()).toContain(tag);
});

it('shows a Design listing its published description and tags', async () => {
    const { serve, sourceId, serverUrl } = await setup('design-listing-details', 'workflow', undefined, undefined, ['designSystem']);
    const version = '20261220';
    const details = { markdownDescription: 'A **warm** palette', tags: ['warm', 'serif'] };
    serve(async path => {
        const url = new URL(path, serverUrl);
        if (url.pathname !== `/v1/community-index/listings/warm/versions/${version}`) return null;
        return Response.json({ fetchedAt: 1,
            payload: { kind: 'designSystem', state: 'published', version, contentBase64: 'IyBXYXJt' },
            summary: { sourceId, kind: 'designSystem', itemId: 'warm', title: 'Warm', version },
            ...(url.searchParams.get('listingDetails') === '1' ? { listingDetails: details } : {}) });
    });
    const reference = { type: 'registryItem', kind: 'designSystem', sourceId, itemId: 'warm', version } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.designSystem.facts')).not.toBeNull());
    for (const tag of details.tags) expect(screen.getTextContent()).toContain(tag);
});

it('opens a Workflow listing from an Index that refuses the listing details selector, without a description or tags', async () => {
    const { serve, sourceId, serverUrl } = await setup('workflow-listing-older-index', 'workflow');
    const { freezeRegistryWorkflowV1 } = await import('@happier-dev/protocol/registries');
    const version = '2';
    const itemId = 'daily-summary';
    const payload = freezeRegistryWorkflowV1({ version, definition: { version: 1, inputs: [], defaults: {},
        blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review the summary', references: [], attachments: [] } }] } });
    const reads: string[] = [];
    serve(async path => {
        const url = new URL(path, serverUrl);
        if (url.pathname !== `/v1/community-index/listings/${itemId}/versions/${version}`) return null;
        reads.push(url.search);
        // An Index from before listing details validates its query strictly.
        if (url.searchParams.has('listingDetails')) return Response.json({ error: 'invalid-params' }, { status: 400 });
        return Response.json({ fetchedAt: 1, payload,
            summary: { sourceId, itemId, version, kind: 'workflow', title: 'Summarize', description: 'Short summary' } });
    });
    const reference = { type: 'registryItem', kind: 'workflow', sourceId, itemId, version } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.payload.preview')).not.toBeNull());
    const { t } = await import('@/text');
    expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.descriptionLabel'));
    expect(screen.getTextContent()).not.toContain(t('capabilities.store.community.publish.tagsLabel'));
    expect(reads.some(search => search.includes('listingDetails=1'))).toBe(true);
});

const pinnedDesignCommit = 'f263c872e7ca1d41581cfee762df0017ce9018cc';
it.each([
    { name: 'omits the Git commit a Design System is pinned to', version: pinnedDesignCommit, stated: false,
        payload: { kind: 'designSystem', state: 'listing', itemId: 'warm',
            ref: { kind: 'gitTree', repo: 'happier-dev/designs', path: 'warm', commit: pinnedDesignCommit, treeSha: pinnedDesignCommit } } },
    { name: 'states a published version that reads like a commit', version: '20261220', stated: true,
        payload: { kind: 'designSystem', state: 'published', version: '20261220', contentBase64: 'IyBXYXJt' } },
])('a Design System listing $name', async ({ version, stated, payload }) => {
    const { answer, sourceId } = await setup(`design-version-${stated}`, 'workflow', undefined, undefined, ['designSystem']);
    answer(`/v1/community-index/listings/warm/versions/${version}`, { body: { fetchedAt: 1, payload,
        summary: { sourceId, kind: 'designSystem', itemId: 'warm', title: 'Warm', version } } });
    const reference = { type: 'registryItem', kind: 'designSystem', sourceId, itemId: 'warm', version } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.designSystem.facts')).not.toBeNull());
    expect(screen.getTextContent().includes(version)).toBe(stated);
    expect(screen.findByTestId('store.payload.preview') !== null).toBe(stated);
});

it('opens a pinned Git Design System as a preview without offering a copy', async () => {
    const { ArtifactReadOnlyPreview } = await import('@/components/artifacts/ArtifactReadOnlyPreview');
    const { answer, sourceId } = await setup('git-design-preview', 'workflow', undefined, undefined, ['designSystem']);
    const ref = { kind: 'gitTree', repo: 'happier-dev/designs', path: 'warm', commit: pinnedDesignCommit, treeSha: pinnedDesignCommit };
    const tokensCss = ':root { --color-store-coral: #d34b61; }';
    const version = pinnedDesignCommit;
    answer(`/v1/community-index/listings/warm/versions/${version}`, { body: { fetchedAt: 1,
        summary: { sourceId, kind: 'designSystem', itemId: 'warm', title: 'Warm', version },
        payload: { kind: 'designSystem', state: 'ready', itemId: 'warm', ref, files: [],
            designMarkdown: '# Warm', tokensCss } } });
    const reference = { type: 'registryItem', kind: 'designSystem', sourceId, itemId: 'warm', version } as const;
    const screen = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('store.designSystem.facts')).not.toBeNull());
    await waitForHomeGovernance(() => {
        const [preview] = screen.findAllByType(ArtifactReadOnlyPreview);
        expect(preview?.props.artifact.body).toContain('"--sc-color-store-coral":"#d34b61"');
    });
    expect(screen.findByTestId('store.designSystem:primary')).toBeNull();
});

it.each([true, false])('R6 Add reaches the existing install Action and preserves permission consent (%s)', async accepted => {
    dialogs.confirm.mockResolvedValue(accepted);
    const { answer, serve, sourceId, sourceUrl, serverUrl, serverIdentityId } = await setup(`extension-${accepted}`, 'browserExtension');
    const extensionId = 'a'.repeat(32);
    answer('/catalog.json', { body: { ...createRegistryPluginCatalogFixture({ sourceUrl, entries: [] }),
        browserExtensions: [{ itemId: 'passwords', title: 'Passwords', extension: { kind: 'webStore', extensionId } }] } });
    const machineId = 'machine-a';
    const review = { version: '1.0', permissions: ['storage'], hostPermissions: ['https://example.com/*'] };
    const requests: unknown[] = [];
    // The canonical boundary keeps own-Account admission and external Action transport real.
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'alice',
        machineId, actionId: 'browser.extensions.install', tokenEpoch: 0, requesterInvocation: 'none',
        execute: (input, { target }) => {
        expect(target).toEqual({ kind: 'machine', machineId });
        requests.push(input);
        return requests.length === 1 ? { status: 'needs_review', review, restartRequired: true } : {
            status: 'updated', restartRequired: true, entry: { profileId: 'work', restartRequired: true, extension: {
                id: extensionId, name: 'Passwords', ...review, enabled: true, directory: '/browser/extensions/passwords',
                source: { kind: 'webStore', extensionId },
            } },
        };
    } });
    serve((path, init) => boundary.handle(new URL(path, serverUrl), init));
    let state: ListingState = { kind: 'unavailable' };
    await renderScreen(<StoreListingController reference={{ type: 'registryItem', kind: 'browserExtension', sourceId, itemId: 'passwords' }}
        onClose={() => {}}>{value => { state = value; return null; }}</StoreListingController>);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'browserExtension', item: expect.anything() }));
    // Keep this check at the controller's public detail contract: no internal hook or Action executor is mocked.
    const selected = state as Extract<ListingState, { kind: 'browserExtension' }>;
    if (!selected.item || !selected.config.detailFooter) throw new Error('Expected the selected extension and its action');
    const installExtension = selected.config.detailFooter(selected.item).primary.onPress;
    await act(async () => { await installExtension(); });
    const presented = dialogs.show.mock.calls.at(-1)?.[0] as unknown as { props: { form: ActionInputForm } };
    const form = presented.props.form;
    expect(form.getFields().map(field => field.path)).toEqual(['machineId', 'profileId']);
    form.replaceInput({ ...form.getInput(), machineId, profileId: 'work' });
    let outcome: Awaited<ReturnType<typeof form.submit>> | undefined;
    let submission: ReturnType<typeof form.submit>;
    await act(async () => { submission = form.submit(); });
    await waitForHomeGovernance(() => expect(dialogs.show.mock.calls.at(-1)?.[0]).toMatchObject({ props: { review } }));
    const permissionReview = dialogs.show.mock.calls.at(-1)![0] as unknown as { props: { onDecision: (accepted: boolean) => void } };
    await act(async () => { permissionReview.props.onDecision(accepted); outcome = await submission!; });
    expect(outcome).toMatchObject({ kind: 'settled', outcome: { ok: accepted } });
    expect(requests[0], JSON.stringify(outcome)).toMatchObject({ machineId, profileId: 'work', source: { kind: 'webStore', extensionId } });
    expect(requests).toHaveLength(accepted ? 2 : 1);
    if (accepted) expect(requests[1]).toMatchObject({ reviewedPermissions: review });
    expect(dialogs.confirm).not.toHaveBeenCalled();
});

it.each(['page', 'pane'] as const)('opens one exact plugin catalog owner on a Store %s', async presentation => {
    const { answer, sourceId, sourceUrl } = await setup(`exact-plugin-${presentation}`, 'plugin');
    answer('/catalog.json', { body: createRegistryPluginCatalogFixture({ sourceUrl,
        entries: [{ pluginId: 'some.plugin', title: 'Pinned Plugin', version: '1.2.3' }] }) });
    const { StorePluginListing } = await import('./StorePluginListing');
    const { PluginListingPane, PluginListingScreen, PluginListingView } = await import('@/components/settings/plugins/listing/PluginListingScreen');
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'plugin',
        sourceId, itemId: 'some.plugin', version: '1.2.3' }} presentation={presentation} onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('settings.plugins.listing.header')).toBeTruthy());
    const view = screen.findAllByType(PluginListingView)[0];
    expect(view?.props).toMatchObject({ sourceId, pluginId: 'some.plugin', version: '1.2.3' });
    // Both native containers use the same composed listing. These components
    // own catalog acquisition; PluginListingView itself only presents it.
    expect(screen.findAllByType(StorePluginListing).length + screen.findAllByType(PluginListingPane).length
        + screen.findAllByType(PluginListingScreen).length).toBe(1);
});

it('R8/H5 uses the same catalog identity fallback in Store, Settings and Discover', async () => {
    const { answer, sourceId, sourceUrl } = await setup('plugin-identity', 'plugin');
    answer('/catalog.json', { body: createRegistryPluginCatalogFixture({ sourceUrl,
        entries: [{ pluginId: 'some.plugin', title: 'Some Plugin' }] }) });
    const reference = { type: 'registryItem', kind: 'plugin', sourceId, itemId: 'some.plugin' } as const;
    let listing: ReturnType<typeof useRegistryItem> | undefined;
    function ListingMark() {
        const { type: _type, ...pointer } = reference;
        listing = useRegistryItem(pointer);
        return listing.item ? <StoreItemMark facts={{ kind: 'plugin', title: listing.item.summary.title,
            brand: admitRegistrySummaryMark(listing.item.summary).brandMark }} size={26} /> : null;
    }
    const screen = await renderScreen(<><ListingMark /><PluginMark title="Some Plugin" pluginId="some.plugin" />
        <DiscoverMarkFromListing item={{ key: 'some.plugin', id: 'some.plugin', sourceId, reference,
            kind: 'plugin', title: 'Old name', description: null }} /></>);
    await waitForHomeGovernance(() => expect(listing?.item, JSON.stringify(listing)).toMatchObject({ summary: { title: 'Some Plugin' } }));
    const marks = screen.findAllByType(HappierBrandMark);
    expect(marks).toHaveLength(3);
    await waitForHomeGovernance(() => expect(screen.findAllByType(HappierBrandMark).map(mark => mark.props.brand))
        .toEqual(Array.from({ length: 3 }, () => ({ displayName: 'Some Plugin' }))));
});

it('H5 resolves Discover artwork through the same selected catalog and mark owners as the listing', async () => {
    const { answer, sourceId } = await setup('artwork', 'mcpServer');
    const reference = { type: 'registryItem', kind: 'mcpServer', sourceId, itemId: 'example', version: '1.0' } as const;
    answer('/catalog.json/v0.1/servers/example/versions/1.0', { body: { server: {
        name: 'example', title: 'Example', description: 'Example server', version: '1.0',
        icons: [{ src: 'https://artwork.test/example.png' }], remotes: [{ type: 'streamable-http', url: 'https://example.test/mcp' }],
    } } });
    answer('/catalog.json/v0.1/servers?limit=100&version=latest', { body: { servers: [{ server: {
        name: 'example', title: 'Example', description: 'Example server', version: '1.0',
        icons: [{ src: 'https://artwork.test/example.png' }], remotes: [{ type: 'streamable-http', url: 'https://example.test/mcp' }],
    } }], metadata: { count: 1 } } });
    let listing: ReturnType<typeof useRegistryItem> | undefined;
    function ListingMark() {
        const { type: _type, ...pointer } = reference;
        const selected = useRegistryItem(pointer);
        listing = selected;
        return selected.item ? <StoreItemMark facts={{ kind: 'mcpServer', title: selected.item.summary.title,
            brand: admitRegistrySummaryMark(selected.item.summary).brandMark }} size={26} /> : null;
    }
    const screen = await renderScreen(<><ListingMark /><DiscoverMarkFromListing item={{ key: 'example', id: 'example', sourceId,
        reference, kind: 'mcpServer', title: 'Example', description: null }} /></>);
    await waitForHomeGovernance(() => expect(listing?.item, JSON.stringify(listing)).toMatchObject({ summary: { iconUrl: 'https://artwork.test/example.png' } }));
    await waitForHomeGovernance(() => expect(screen.findAllByType(HappierBrandMark)).toHaveLength(2));
    const marks = screen.findAllByType(HappierBrandMark);
    expect(marks[0].props.brand).toEqual(marks[1].props.brand);
    expect(marks[1].props.brand.light).toEqual({ uri: 'https://artwork.test/example.png' });
});

it.each([
    { itemId: 'uptime-kuma', title: 'Uptime Kuma', logo: 'svgs/uptime-kuma.svg' },
    { itemId: 'healthchecks', title: 'Healthchecks', logo: 'svgs/healthchecks.webp' },
])('H5 retains the native Coolify artwork for $title in catalog rows, listing and Discover', async ({ itemId, title, logo }) => {
    const commit = 'a'.repeat(40);
    const sourceId = 'builtin:compose-catalog';
    const { useRegistryItems } = await import('@/registries/useRegistryItems');
    const { answer } = await setup(`native-${itemId}`, 'app', async url => {
        if (url === 'https://api.github.com/repos/coollabsio/coolify/commits/HEAD') return Response.json({ sha: commit });
        if (url === `https://raw.githubusercontent.com/coollabsio/coolify/${commit}/templates/service-templates.json`)
            return Response.json({ [itemId]: { name: title, slogan: 'Monitoring', logo } });
        if (url === `https://raw.githubusercontent.com/coollabsio/coolify/${commit}/templates/compose/${itemId}.yaml`)
            return new Response('services:\n  monitor:\n    image: example/monitor:1\n');
        return null;
    });
    answer('/catalog.json', { body: { schemaVersion: 1, apps: [] } });
    const reference = { type: 'registryItem', kind: 'app', sourceId, itemId } as const;
    let listing: ReturnType<typeof useRegistryItem> | undefined;
    function CatalogMarks() {
        const rows = useRegistryItems({ kind: 'app', sourceIds: [sourceId] });
        listing = useRegistryItem({ kind: 'app', sourceId, itemId });
        const row = rows.items.find(item => item.itemId === itemId);
        return <>{row ? <StoreItemMark facts={{ kind: 'app', title: row.title, brand: row.brandMark }} size={26} /> : null}
            {listing.item ? <StoreItemMark facts={{ kind: 'app', title: listing.item.summary.title,
                brand: admitRegistrySummaryMark(listing.item.summary).brandMark }} size={26} /> : null}</>;
    }
    // A retained workspace destination has its own presentation owner. The enclosing native
    // navigator can be unfocused while this Store pane remains visible.
    const screen = await renderScreen(<><CatalogMarks />
        <NavigationContext.Provider value={createNavigationPropMock({ isFocused: () => false })}>
            <DestinationInstanceContext.Provider value={{ tabId: 'store', ref: { kind: 'store', params: {} },
                pathname: '/plugins', focused: true, visible: true, isFocused: () => true,
                navigation: { push: () => {}, replace: () => {}, back: () => {} } }}>
                <DiscoverMarkFromListing item={{ key: itemId, id: itemId, sourceId,
                    reference, kind: 'app', title, description: null }} />
            </DestinationInstanceContext.Provider>
        </NavigationContext.Provider></>);
    const iconUrl = `https://raw.githubusercontent.com/coollabsio/coolify/${commit}/public/${logo}`;
    await waitForHomeGovernance(() => expect(listing?.item, JSON.stringify(listing)).toMatchObject({ summary: { iconUrl } }));
    await waitForHomeGovernance(() => expect(screen.findAllByType(HappierBrandMark).map(mark => mark.props.brand.light))
        .toEqual(Array.from({ length: 3 }, () => ({ uri: iconUrl }))));
});

it('opens the browser extension dependency form from a pasted link on an Account with no Machines', async () => {
    await setup('extension-link-no-machine', 'browserExtension');
    const { StoreKindPage } = await import('./StoreKindPage');
    const { StoreMachineSelectionProvider } = await import('@/components/settings/plugins/model/useStoreMachineScope');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { storage } = await import('@/sync/domains/state/storage');
    const extensionId = 'c'.repeat(32);
    const navigation = { push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} };
    const screen = await renderScreen(<DestinationInstanceHost tabId="browser-extensions"
        ref={{ kind: 'plugins', params: { view: 'kind', kind: 'browserExtension', q: extensionId } }}
        pathname="/plugins" focused visible navigation={navigation}>
        <AppPaneProvider>
            <StoreMachineSelectionProvider presented accountScope={storage.getState().settingsScope}>
                <StoreKindPage kind="browserExtension" presented />
            </StoreMachineSelectionProvider>
        </AppPaneProvider>
    </DestinationInstanceHost>);
    expect(screen.findByTestId('store.kind.browserExtension.needsMachine')).not.toBeNull();
    expect(screen.findByTestId('store.kind.browserExtension.needsMachine-details-toggle')).toBeNull();
    await waitForHomeGovernance(() => {
        const add = screen.findHostByTestId('store.browserExtension.link.add');
        expect(add).not.toBeNull();
        expect(add?.props.accessibilityState?.disabled).not.toBe(true);
    });
    await screen.pressByTestIdAsync('store.browserExtension.link.add');
    const presented = dialogs.show.mock.calls.at(-1)?.[0] as unknown as { props: { form: ActionInputForm } };
    expect(presented.props.form.getFields().map(field => field.path)).toEqual(['machineId', 'profileId']);
    expect(presented.props.form.getInput()).toEqual({});
});

it.each(['somebody else', 'the person'] as const)('opens both extension forms on the only computer online when %s holds it', async holder => {
    const { answer, sourceId, sourceUrl, fixture } = await setup(`extension-seed-${holder === 'the person' ? 'own' : 'shared'}`, 'browserExtension');
    const extensionId = 'c'.repeat(32);
    answer('/catalog.json', { body: { ...createRegistryPluginCatalogFixture({ sourceUrl, entries: [] }),
        browserExtensions: [{ itemId: 'reader', title: 'Reader', extension: { kind: 'webStore', extensionId } }] } });
    const { StoreBrowserExtensionLinkResult } = await import('./StoreBrowserExtensionLinkResult');
    const { useStoreMachineScope } = await import('@/components/settings/plugins/model/useStoreMachineScope');
    const { storage } = await import('@/sync/domains/state/storage');
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    await fixture.hydrateAccountSettings();
    const custodian = holder === 'the person' ? 'alice' : 'friend';
    await publishMachineInventoryForTest(storage.getState().settingsScope!, [createMachineFixture({ id: 'only-online', activeAt: Date.now(),
        presenceProtocolVersion: 1, isShared: custodian === 'friend',
        access: { custodian: { accountId: custodian, displayName: custodian }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } })]);
    let state: ListingState = { kind: 'unavailable' };
    let shown: string | undefined;
    function Doors() {
        shown = useStoreMachineScope()?.machineId;
        return <><StoreBrowserExtensionLinkResult query={extensionId} />
            <StoreListingController reference={{ type: 'registryItem', kind: 'browserExtension', sourceId, itemId: 'reader' }} onClose={() => {}}>
                {value => { state = value; return null; }}</StoreListingController></>;
    }
    const { screen } = await renderStoreRoute({ view: 'search' }, <Doors />);
    await waitForHomeGovernance(() => expect(shown).toBe('only-online'));
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'browserExtension', item: { summary: { title: 'Reader' } } }));
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('store.browserExtension.link.add')?.props.accessibilityState?.disabled).not.toBe(true));
    // Opening the form asks its computer for the browser profiles there, so a shared one waits for the person's pick.
    const presented = () => (dialogs.show.mock.calls.at(-1)?.[0] as unknown as { props: { form: ActionInputForm } }).props.form.getInput();
    const expected = holder === 'the person' ? { machineId: 'only-online' } : {};
    dialogs.show.mockClear();
    await screen.pressByTestIdAsync('store.browserExtension.link.add');
    expect(presented()).toEqual(expected);
    dialogs.show.mockClear();
    const selected = state as Extract<ListingState, { kind: 'browserExtension' }>;
    await act(async () => { await selected.config.detailFooter!(selected.item!).primary.onPress(); });
    expect(presented()).toEqual(expected);
});

it('a pasted Chrome Web Store link in Store search installs that extension through the same install form', async () => {
    dialogs.confirm.mockResolvedValue(true);
    const { serve, serverUrl, serverIdentityId } = await setup('extension-link', 'browserExtension');
    const { StoreBrowserExtensionLinkResult } = await import('./StoreBrowserExtensionLinkResult');
    const extensionId = 'c'.repeat(32);
    const machineId = 'machine-a';
    const requests: unknown[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId, accountId: 'alice',
        machineId, actionId: 'browser.extensions.install', tokenEpoch: 0, requesterInvocation: 'none',
        execute: input => {
            requests.push(input);
            return { status: 'updated', restartRequired: true, entry: { profileId: 'work', restartRequired: true, extension: {
                id: extensionId, name: 'Reader', version: '2.0', enabled: true, permissions: [], hostPermissions: [],
                directory: '/browser/extensions/reader', source: { kind: 'webStore', extensionId } } } };
        } });
    serve((path, init) => boundary.handle(new URL(path, serverUrl), init));
    // Ordinary search text is not a link and adds nothing.
    const plain = await renderScreen(<StoreBrowserExtensionLinkResult query="Reader" />);
    expect(plain.findHostByTestId('store.browserExtension.link.add')).toBeNull();
    await plain.unmount();
    const screen = await renderScreen(<StoreBrowserExtensionLinkResult query={` https://chromewebstore.google.com/detail/reader/${extensionId}?hl=en `} />);
    await waitForHomeGovernance(() => expect(screen.findHostByTestId('store.browserExtension.link.add')?.props.accessibilityState?.disabled).not.toBe(true));
    await screen.pressByTestIdAsync('store.browserExtension.link.add');
    const presented = dialogs.show.mock.calls.at(-1)?.[0] as unknown as { props: { form: ActionInputForm } };
    const form = presented.props.form;
    expect(form.getFields().map(field => field.path)).toEqual(['machineId', 'profileId']);
    form.replaceInput({ ...form.getInput(), machineId, profileId: 'work' });
    let outcome: Awaited<ReturnType<typeof form.submit>> | undefined;
    await act(async () => { outcome = await form.submit(); });
    expect(outcome).toMatchObject({ kind: 'settled', outcome: { ok: true } });
    expect(requests).toEqual([expect.objectContaining({ machineId, profileId: 'work', source: { kind: 'webStore', extensionId } })]);
});

it('DJ41 reads a starter listing through its registry owner rather than declaring it unavailable', async () => {
    const { answer, sourceId } = await setup('starter-detail', 'starter');
    const { readFileSync } = await import('node:fs');
    answer('/catalog.json', { body: JSON.parse(readFileSync(new URL('../../../../../packages/plugins/deployment-templates/resources/registry/starters.json', import.meta.url), 'utf8')) });
    let state: ListingState = { kind: 'unavailable' };
    await renderScreen(<StoreListingController reference={{ type: 'registryItem', kind: 'starter', sourceId, itemId: 'static-website' }}
        onClose={() => {}}>{value => { state = value; return null; }}</StoreListingController>);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'starter', item: { summary: { title: 'Static website' } } }));
    const selected = state as Extract<ListingState, { kind: 'starter' }>;
    if (!selected.item) throw new Error('Expected the starter read');
    const detail = await renderScreen(<>{selected.config.renderDetail(selected.item)}</>);
    expect(detail.getTextContent()).toContain('Static website');
});

it('carries the reviewed Starter version from both Store Use doors into New App', async () => {
    const { answer, sourceId } = await setup('starter-use-version', 'starter');
    const { useStoreOpenReference } = await import('./catalog/useStoreOpenReference');
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockImplementation(() => 'new-app');
    onTestFinished(() => { show.mockRestore(); });
    const catalogEntry = (title: string, version: string) => ({
        summary: { sourceId, kind: 'starter', itemId: 'site', title, version },
        payload: { kind: 'starter', starter: { title, description: 'A small website',
            repository: 'https://github.com/happier/site', tags: ['website'], buildGoal: 'Build a website.' },
            ref: { kind: 'version', version } },
    });
    const reviewed = catalogEntry('Reviewed starter', '1.0.0');
    const { summary } = reviewed;
    answer('/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [reviewed] } });
    const reference = { type: 'registryItem', kind: 'starter', sourceId, itemId: summary.itemId, version: summary.version } as const;
    let state: ListingState = { kind: 'unavailable' };
    const open: { reference?: ReturnType<typeof useStoreOpenReference> } = {};
    function Doors() {
        open.reference = useStoreOpenReference();
        return <StoreListingController reference={reference} onClose={() => {}}>
            {value => { state = value; return null; }}
        </StoreListingController>;
    }
    await renderScreen(<Doors />);
    await waitForHomeGovernance(() => expect(state).toMatchObject({ kind: 'starter', item: { summary } }));
    const selected = state as ListingState;
    const useReference = open.reference;
    if (selected.kind !== 'starter' || !selected.item || !selected.config.detailFooter || !useReference) {
        throw new Error('Expected both Starter Use doors');
    }
    const useListing = selected.config.detailFooter(selected.item).primary.onPress;
    answer('/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [catalogEntry('Current starter', '2.0.0')] } });
    await act(async () => { await useListing(); useReference(reference); });
    expect(show.mock.calls.map(([modal]) => modal.props)).toEqual([
        expect.objectContaining({ starter: { kind: 'starter', sourceId, itemId: summary.itemId, version: summary.version, title: summary.title } }),
        expect.objectContaining({ starter: { sourceId, itemId: summary.itemId, version: summary.version } }),
    ]);
});

/** A cold Starters kind page on the route, whose search the test moves the way the route's `q` moves. */
async function renderStarterPage(suffix: string) {
    const { answer } = await setup(suffix, 'starter');
    const { readFileSync } = await import('node:fs');
    answer('/catalog.json', { body: JSON.parse(readFileSync(new URL('../../../../../packages/plugins/deployment-templates/resources/registry/starters.json', import.meta.url), 'utf8')) });
    const { StoreKindPage } = await import('./StoreKindPage');
    const page = await renderStoreRoute({ view: 'kind', kind: 'starter' }, <StoreKindPage kind="starter" presented />);
    await waitForHomeGovernance(() => expect(page.screen.getTextContent()).toContain('Expo blank'));
    await flushHookEffects();
    return page;
}

/** A Store page on its route, whose search the test moves the way the route's `q` moves. */
async function renderStoreRoute(params: Readonly<Record<string, string>>, page: React.ReactElement) {
    const { StoreMachineSelectionProvider } = await import('@/components/settings/plugins/model/useStoreMachineScope');
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { storage } = await import('@/sync/domains/state/storage');
    const navigation = { push: () => {}, replace: () => {}, back: () => {}, setParams: () => {} };
    const route = { search: (_query: string) => {} };
    function Host() {
        const [query, setQuery] = React.useState('');
        route.search = setQuery;
        return <DestinationInstanceHost tabId="store" ref={{ kind: 'plugins', params: { ...params, ...(query ? { q: query } : {}) } }}
            pathname="/plugins" focused visible navigation={navigation}>
            <AppPaneProvider>
                <StoreMachineSelectionProvider presented accountScope={storage.getState().settingsScope}>
                    {page}
                </StoreMachineSelectionProvider>
            </AppPaneProvider>
        </DestinationInstanceHost>;
    }
    const screen = await renderScreen(<Host />);
    return { screen, search: async (query: string) => { await act(async () => route.search(query)); await flushHookEffects(); } };
}

it('lists a catalog’s Workflows and Designs & templates on their own Browse pages and in Search', async () => {
    // The built-in catalogs are down, as Happier Community can be: the Account's own catalog still lists.
    const { answer, sourceId } = await setup('made-kinds', 'workflow', async () => new Response(null, { status: 503 }), undefined, ['designTemplate']);
    const workflow = { sourceId, kind: 'workflow', itemId: 'launch-checklist', version: '1', title: 'Launch checklist' } as const;
    const template = { sourceId, kind: 'designTemplate', itemId: 'launch-page', version: '1', title: 'Launch page' } as const;
    answer('/v1/community-index/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [{ summary: workflow }, { summary: template }] } });
    const { StoreKindPage } = await import('./StoreKindPage');
    const { StoreSearchPage } = await import('./StoreSearchPage');

    const search = await renderStoreRoute({ view: 'search', q: 'Launch' }, <StoreSearchPage presented />);
    await waitForHomeGovernance(() => {
        expect(search.screen.getTextContent()).toContain('Launch checklist');
        expect(search.screen.getTextContent()).toContain('Launch page');
    });
    await search.screen.unmount();

    const workflows = await renderStoreRoute({ view: 'kind', kind: 'workflow' }, <StoreKindPage kind="workflow" presented />);
    await waitForHomeGovernance(() => expect(workflows.screen.getTextContent()).toContain('Launch checklist'));
    expect(workflows.screen.getTextContent()).not.toContain('Launch page');
    await workflows.screen.unmount();

    const templates = await renderStoreRoute({ view: 'kind', kind: 'designTemplate' }, <StoreKindPage kind="designTemplate" presented />);
    await waitForHomeGovernance(() => expect(templates.screen.getTextContent()).toContain('Launch page'));
    expect(templates.screen.getTextContent()).not.toContain('Launch checklist');
});

it('brings back every kind of a catalog that was down with one Retry in Search', async () => {
    const { answer, sourceId } = await setup('kinds-retry', 'workflow', async () => new Response(null, { status: 503 }), undefined, ['designTemplate']);
    answer('/v1/community-index/catalog.json', { body: { broken: true } });
    const { StoreSearchPage } = await import('./StoreSearchPage');
    const { screen } = await renderStoreRoute({ view: 'search', q: 'Kestrel' }, <StoreSearchPage presented />);
    const outages = () => screen.findAllByType(RegistrySourcesUnavailable).flatMap(line => line.props.failures).filter(failure => failure.key === sourceId);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.kind.search.failure.retry')).toBeTruthy();
        expect(outages()).toHaveLength(1);
    });
    const summary = { sourceId, version: '1' };
    answer('/v1/community-index/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [
        { summary: { ...summary, kind: 'designTemplate', itemId: 'kestrel-tokens', title: 'Kestrel tokens' } },
        { summary: { ...summary, kind: 'workflow', itemId: 'kestrel-review', title: 'Kestrel review' } },
    ] } });
    await screen.pressByTestIdAsync('store.kind.search.failure.retry');
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('Kestrel tokens');
        expect(screen.getTextContent()).toContain('Kestrel review');
    });
    expect(outages()).toHaveLength(0);
});

async function observeSourceListDispatches(): Promise<string[]> {
    const actionFrontDoor = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    const reads: string[] = [];
    const createExecute = actionFrontDoor.createFrontDoorActionExecute;
    // Counts canonical dispatches without replacing Action logic or its prepare port.
    const observation = vi.spyOn(actionFrontDoor, 'createFrontDoorActionExecute').mockImplementation((...args) => {
        const execute = createExecute(...args);
        return Object.assign((...invocation: Parameters<typeof execute>) => {
            if (invocation[0] === 'registries.sources.list') reads.push(JSON.stringify(invocation[1]));
            return execute(...invocation);
        }, { prepare: execute.prepare, confirmed: execute.confirmed });
    });
    onTestFinished(() => observation.mockRestore());
    return reads;
}

it('reads the fallback catalog only after a Directory source fails', async () => {
    const { sourceId } = await setup('directory-source-names', 'botTemplate');
    const { Directory } = await import('./StoreKindPage');
    const reads = await observeSourceListDispatches();
    const row = { key: 'local', title: 'Local template', description: null, mark: null, group: 'local', open: () => {} };
    const rows = [row];
    const onRetry = vi.fn(async () => {});
    let showFailure = () => {};
    function TestDirectory() {
        const [failed, setFailed] = React.useState(false);
        showFailure = () => setFailed(true);
        return <Directory kind="bot" rows={rows} groups={[]} query="" sourceTitle={null}
            list={{ loading: false, hasNextPage: false,
                sourceFailures: failed ? [{ sourceId, message: 'Unavailable', onRetry }] : [] }} />;
    }
    const { screen } = await renderStoreRoute({ view: 'kind', kind: 'bot' }, <TestDirectory />);
    await flushHookEffects();
    expect(screen.getTextContent()).toContain(row.title);
    expect(reads).toEqual([]);

    await act(async () => showFailure());
    await waitForHomeGovernance(() => {
        const outages = screen.findAllByType(RegistrySourcesUnavailable).flatMap(line => line.props.failures);
        expect(outages).toEqual([expect.objectContaining({ key: sourceId })]);
        expect(reads).toEqual(['{}']);
    });
    await screen.pressByTestIdAsync('store.kind.bot.failure.retry');
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.getTextContent()).toContain(row.title);
});

it('reads the Account’s catalogs once for a cold kind page’s search and filter fields, beside its own kind’s chips', async () => {
    const reads = await observeSourceListDispatches();
    await renderStarterPage('cold-source-reads');
    const byInput = Object.fromEntries([...new Set(reads)].map(input => [input, reads.filter(read => read === input).length]));
    // The directories below name catalogs from the search's own read. The Account list is read by the search, its filter
    // fields and Discover's curation above it; only the chips read their kind's catalogs.
    expect(byInput).toEqual({ '{}': 3, '{"kind":"starter"}': 1 });
});

it('keeps a kind page’s rows built while typing leaves the same results', async () => {
    const { screen, search } = await renderStarterPage('typing-row-builds');
    const community = await import('./catalog/storeCommunityFacts');
    await search('Static w');
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain('Static website');
        expect(screen.getTextContent()).not.toContain('Expo blank');
    });
    await flushHookEffects();
    // A row's facts are built once per row build; each keystroke's loading publication must not rebuild them.
    const builds = vi.spyOn(community, 'storeCommunityFacts');
    onTestFinished(() => builds.mockRestore());
    for (const query of ['Static we', 'Static web', 'Static webs']) await search(query);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Static website'));
    expect(builds).not.toHaveBeenCalled();
});

// Captured on #164 from the owned supplier (store-rows-malformed-supplier-response.json): metadata is
// listable, but archive=47 makes its executable declaration unreadable. No install is attempted.
const capturedAcpRegistry = {
    "version": "1.0.0",
    "agents": [
        {
            "id": "sweep164-agent-a983871e",
            "name": "SWEEP164 owned Agent a983871e",
            "version": "1.1.0",
            "description": "Inert owned QA --version-only binary; no model/session execution.",
            "distribution": {
                "binary": {
                    "linux-x86_64": {
                        "archive": "https://node3-5-36-33.example123.ts.net/sweep164-owned-a983871e/agent-1.1.0.tar.gz",
                        "cmd": "sweep164-agent-a983871e",
                        "args": [],
                        "sha256": "51483f518796607d8f31ebb09b09d178eb63d88a0abaa7517aab01c049bbad72"
                    }
                }
            }
        },
        {
            "id": "sweep164-malformed-a983871e",
            "name": "SWEEP164 malformed sibling a983871e",
            "version": "1.1.0",
            "distribution": {
                "binary": {
                    "linux-x86_64": {
                        "archive": 47,
                        "cmd": "inert-never-run"
                    }
                }
            },
            "description": "Owned malformed distribution; no executable declaration is admitted."
        }
    ]
};
const capturedMalformedAgent = capturedAcpRegistry.agents[1]!;
it.each(['page', 'pane'] as const)('keeps the unreadable listed Agent and its recovery distinct from withdrawal (%s)', async presentation => {
    const { answer, sourceId } = await setup(`malformed-agent-${presentation}`, 'agent');
    answer('/catalog.json', { body: capturedAcpRegistry });
    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'agent',
        sourceId, itemId: capturedMalformedAgent.id, version: capturedMalformedAgent.version }}
        presentation={presentation} onClose={() => {}} />);
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('store.listing.loading')).toBeFalsy();
        expect(screen.findAllByType(RegistrySourcesUnavailable)).toHaveLength(1);
    });
    expect(screen.findByTestId('store.listing.removed')).toBeFalsy();
    const failure = screen.findAllByType(RegistrySourcesUnavailable)[0]!;
    expect(failure.props.failures).toMatchObject([{ key: sourceId, onRetry: expect.any(Function) }]);
    expect(failure.props.failures[0].message).toContain('Catalog');
    expect(screen.findByTestId('agents.add.detail.header')).toBeFalsy();
    // Repair the external supplier, then use the existing read owner's Retry, without re-opening the listing.
    answer('/catalog.json', { body: { version: '1.0.0', agents: [{ ...capturedMalformedAgent,
        distribution: { binary: { 'linux-x86_64': { archive: 'https://example.test/owned-inert.tar.gz', cmd: 'inert-never-run' } } },
    }] } });
    await act(async () => { await failure.props.failures[0].onRetry(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('agents.add.detail.header')).toBeTruthy());
    expect(screen.findAllByType(RegistrySourcesUnavailable)).toHaveLength(0);
    expect(screen.findByTestId('store.listing.removed')).toBeFalsy();
});

it.each(['delayed', 'refused'] as const)('settles the installed pack inventory before offering Use (%s)', async outcome => {
    const { ASSET_PACK_ARTIFACT_KIND_V1, LAUNCH_PROFILE_ARTIFACT_KIND_V1 } =
        await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { hashRegistryCopyContentV1, projectRegistryAssetPackListingV1, RegistryAssetPackPayloadV1Schema } =
        await import('@happier-dev/protocol/registries');
    const { buildLaunchProfileArtifactHeaderV1, LaunchProfileArtifactV1Schema } =
        await import('@happier-dev/protocol/launchProfiles/launchProfileArtifactV1');
    const { createArtifactInventoryDemandHarness } = await import('@/dev/testkit/harness/artifactInventoryDemandHarness');
    const { storage } = await import('@/sync/domains/state/storage');
    const { t } = await import('@/text');
    const sourceUrl = 'https://artifact-demand.example.test/v1/community-index/catalog.json';
    const sourceId = deriveMarketplaceSourceId(sourceUrl);
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [{ id: sourceId, title: 'Catalog', url: sourceUrl,
            format: 'happier-catalog', kinds: ['asset', 'launchProfile'], enabled: true, addedAt: 1 }] } }] });
    const pack = engagementListing(sourceId).body;
    const preset = LaunchProfileArtifactV1Schema.parse({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profile: {
        v: SESSION_PRESET_BODY_VERSION, id: 'release-review', name: 'Release review', createdAt: 1, updatedAt: 1,
    } });
    const presetListing = {
        fetchedAt: 1,
        summary: { sourceId, kind: 'launchProfile', itemId: 'review', title: 'Release review', version: '1' },
        payload: { kind: 'launchProfile', version: '1', artifactKind: LAUNCH_PROFILE_ARTIFACT_KIND_V1,
            header: buildLaunchProfileArtifactHeaderV1(preset), body: JSON.stringify(preset) },
    };
    const pending = createDeferred<void>();
    const selectsPacks = (url?: URL) => url?.searchParams.get('kinds')?.includes(JSON.stringify(ASSET_PACK_ARTIFACT_KIND_V1)) === true;
    let refusePack = outcome === 'refused';
    let packReads = 0;
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async (url, init) => {
        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({ features: { communityIndex: { enabled: true } } }));
        }
        if (url.pathname === '/v1/community-index/listings/hello/versions/2') return Response.json(pack);
        if (url.pathname === '/v1/community-index/listings/review/versions/1') return Response.json(presetListing);
        if (url.pathname === '/v1/artifacts' && (!init?.method || init.method === 'GET') && selectsPacks(url)) {
            packReads++;
            if (refusePack) return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
        }
        return catalog.handle(url.pathname + url.search, init);
    } });
    onTestFinished(async () => { pending.resolve(); await standardCleanup(); await fixture.dispose(); });
    const payload = RegistryAssetPackPayloadV1Schema.parse(pack.payload);
    const source = { sourceId, itemId: pack.summary.itemId, version: payload.version };
    const title = pack.summary.title;
    fixture.inventory = [createPlainArtifactHttpFixture({
        id: '11111111-1111-4111-8111-000000020006', title, isDecrypted: true,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', ownerAccountId: fixture.accountId,
        rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title, assetPackMetadata: projectRegistryAssetPackListingV1(payload),
            storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(payload) } } },
        body: JSON.stringify(payload),
    }, fixture.accountId)];
    storage.setState({ artifacts: {}, artifactsLoaded: false, artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [] });
    if (outcome === 'delayed') fixture.holdList = (_signal, url) =>
        selectsPacks(url) ? pending.promise : Promise.resolve();

    const presetScreen = await renderScreen(<StoreListingBody
        reference={{ type: 'registryItem', kind: 'launchProfile', sourceId, itemId: 'review', version: '1' }}
        presentation="pane" onClose={() => {}} />);
    const presetPrimary = () => presetScreen.findByTestId('store.launchProfile:primary');
    await waitForHomeGovernance(() => expect(presetPrimary()?.props.disabled).toBe(false));

    const screen = await renderScreen(<StoreListingBody reference={{ type: 'registryItem', kind: 'asset', ...source }}
        presentation="pane" onClose={() => {}} />);
    const primary = () => screen.findByTestId('store.asset:primary');
    const retry = 'store.asset:retry-copy';
    await waitForHomeGovernance(() => expect(packReads).toBeGreaterThan(0));
    expect(presetPrimary()?.props.disabled).toBe(false);
    expect(presetScreen.findByTestId('store.launchProfile:retry-copy')).toBeNull();
    await waitForHomeGovernance(() => expect(primary(), screen.getTextContent()).not.toBeNull());
    if (outcome === 'delayed') {
        expect(primary()?.props.disabled).toBe(true);
        expect(primary()?.props.accessibilityHint).toBe(t('common.loading'));
        expect(screen.findByTestId(retry)).toBeNull();
    } else {
        await waitForHomeGovernance(() => expect(screen.findByTestId(retry)).not.toBeNull());
        expect(primary()?.props.disabled).toBe(true);
        expect(primary()?.props.accessibilityHint).toBe(t('artifacts.browser.loadFailedTitle'));
    }

    let offeredUse = false;
    const stopObserving = screen.subscribe(() => {
        if (primary()?.props.disabled === false) offeredUse = true;
    });
    try {
        if (outcome === 'delayed') {
            await act(async () => { pending.resolve(); });
        } else {
            refusePack = false;
            await screen.pressByTestIdAsync(retry);
        }
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.installed')).not.toBeNull());
    } finally { stopObserving(); }
    expect(offeredUse).toBe(false);
    expect(primary()).toBeNull();
    expect(screen.findByTestId(retry)).toBeNull();
});

it.each(['icon', 'illustration', 'photo', 'sticker', 'emoji'] as const)(
    'reopens an installed %s pack from a configured catalog with its original item ID',
    async itemType => {
        const suffix = `generic-pack-${itemType}`;
        const url = `https://store-parity-${suffix}.test/catalog.json`;
        const sourceId = deriveMarketplaceSourceId(url);
        const { answer, fixture } = await setup(suffix, 'asset', undefined, undefined, [], false, false, [
            { id: sourceId, title: 'Catalog', url, format: 'happier-catalog', kinds: ['asset'], enabled: true, addedAt: 1 },
        ]);
        const { projectRegistryAssetPackListingV1 } = await import('@happier-dev/protocol/registries');
        const version = '1';
        const itemId = 'Example.Pack';
        const contentBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=';
        const payload = {
            kind: 'asset' as const, itemType, version,
            items: [
                { id: 'img', label: 'Cover', mediaType: 'image/png' as const, contentBase64 },
                { id: '.', label: 'Detail', mediaType: 'image/png' as const, contentBase64 },
            ],
        };
        answer('/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [{
            summary: { sourceId, itemId, version, kind: 'asset', title: 'Example pack',
                assetPackMetadata: projectRegistryAssetPackListingV1(payload) },
            payload,
        }] } });
        const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId, version } as const;
        const open = () => renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
        const listing = await open();
        try {
            await waitForHomeGovernance(() => expect(listing.findByTestId('store.asset:primary')).not.toBeNull());
            await listing.pressByTestIdAsync('store.asset:primary');
            await waitForHomeGovernance(() => expect(fixture.boundary.list()).toHaveLength(1));
        } finally { await listing.unmount(); }
        const reopened = await open();
        try {
            await waitForHomeGovernance(() => expect(reopened.findByTestId('store.asset.installed')).not.toBeNull());
            expect(reopened.findByTestId('store.asset:primary')).toBeNull();
            expect(fixture.boundary.list()).toHaveLength(1);
        } finally { await reopened.unmount(); }
    },
);

it('says Added for the held version on its listing, Store row and posted sticker', async () => {
    const { answer, serve, sourceId, fixture } = await setup('asset-added', 'asset');
    const { ASSET_PACK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { hashRegistryCopyContentV1, projectRegistryAssetPackListingV1 } = await import('@happier-dev/protocol/registries');
    const payload = (version: string) => ({ kind: 'asset' as const, itemType: 'sticker' as const, version,
        items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png' as const,
            contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] });
    const held = payload('2');
    const id = '11111111-1111-4111-8111-000000020006';
    const title = 'Crew faces';
    const source = { sourceId, itemId: 'crew', version: held.version };
    fixture.boundary.replaceStoredRow(createPlainArtifactHttpFixture({ id, title, isDecrypted: true,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', ownerAccountId: 'alice',
        rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title, assetPackMetadata: projectRegistryAssetPackListingV1(held),
            storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(held) } } },
        body: JSON.stringify(held),
    }, 'alice'));
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { storage } = await import('@/sync/domains/state/storage');
    const account = await captureLazyActionAccountContext(fixture.home.id);
    try {
        // This fixture has a signed Home but no connected Sync. Publish the exact copy after its real HTTP read.
        const copy = await account.fetchArtifact(id);
        if (!copy) throw new Error('Expected the held Store asset copy from its Home');
        const before = storage.getState();
        before.applyArtifacts([copy], before.artifacts, [ASSET_PACK_ARTIFACT_KIND_V1]);
    } finally { account.dispose(); }
    serve(async path => path === '/v1/community-index/listings/crew/engagement'
        ? Response.json({ liked: false, following: false }) : null);
    for (const version of ['2', '3']) {
        const pack = payload(version);
        answer(`/v1/community-index/listings/crew/versions/${version}`, { body: { fetchedAt: 1,
            summary: { sourceId, kind: 'asset', itemId: 'crew', title, version, assetPackMetadata: projectRegistryAssetPackListingV1(pack) },
            payload: pack } });
    }
    const { View } = await import('react-native');
    const { t: copy } = await import('@/text');
    const { StoreDirectory } = await import('./discover/StoreDirectorySection');
    const { PackListingCallout } = await import('@/components/expressions/PackListingCallout');
    const { buildPluginsHomeRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { promptRegistriesRouterPushSpy } = await import('@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers');
    const reference = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'crew', version: '2' } as const;
    const row = (version?: string) => {
        const key = `crew-${version ?? 'unversioned'}`;
        return { id: key, key, sourceId, kind: 'asset' as const, title: 'Crew faces', description: null,
            reference: { type: 'registryItem' as const, kind: 'asset' as const, sourceId, itemId: 'crew',
                ...(version ? { version } : {}) } };
    };
    const sections = [{ key: 'packs', title: 'Packs', items: [row('2'), row('3'), row()] }];
    const ignore = () => {};
    const onClose = vi.fn();
    function PostedSticker() {
        const anchor = React.useRef<React.ElementRef<typeof View>>(null);
        return <View ref={anchor}><PackListingCallout testID="sticker:pack" listing={reference} anchorRef={anchor} onClose={onClose} /></View>;
    }
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<>
            <StoreListingBody reference={reference} presentation="pane" onClose={ignore} />
            <StoreDirectory testID="packs" accessibilityLabel="Packs" sections={sections} showKind={false} onOpen={ignore} onAdd={ignore} />
            <PostedSticker />
        </>);
        const added = (version: string) => screen.findAllByTestId(`packs.crew-${version}.add.added`).length > 0;
        await waitForHomeGovernance(() => expect(screen.findByTestId('store.asset.installed')).not.toBeNull());
        expect([added('2'), added('3'), added('unversioned')]).toEqual([true, false, false]);
        // Use and its sentence are gone; Like keeps its place and Uninstall is the one way on.
        expect(screen.findByTestId('store.asset:primary')).toBeNull();
        expect(screen.findByTestId('store.asset.uninstall')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(copy('capabilities.store.community.listing.useAddsPack'));
        expect(screen.getTextContent()).toContain(`${copy('capabilities.store.added')} · ${copy('capabilities.store.community.mine.versionLabel')}`);
        expect(screen.findByTestId('store.listing.like')).not.toBeNull();
        const newer = await renderScreen(<StoreListingBody reference={{ ...reference, version: '3' }}
            presentation="pane" onClose={ignore} />);
        await waitForHomeGovernance(() => expect(newer.findByTestId('store.asset:primary')).not.toBeNull());
        expect(newer.findByTestId('store.asset:primary')!.props.disabled).not.toBe(true);
        expect(newer.findByTestId('store.asset.installed')).not.toBeNull();
        expect(newer.getTextContent()).toContain(`${copy('capabilities.store.added')} · ${copy('capabilities.store.community.mine.versionLabel')}`);
        expect(screen.findByTestId('sticker:pack:get')).toBeNull();
        expect(screen.findByTestId('sticker:pack:detail')!.props.children)
            .toBe(`${copy('agentInput.expressions.packSticker')} · ${copy('capabilities.store.added')}`);
        await screen.pressByTestIdAsync('sticker:pack:manage');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(promptRegistriesRouterPushSpy).toHaveBeenLastCalledWith(buildPluginsHomeRoute('app', { view: 'installed', kind: 'asset' }));

    } finally { restorePopover(); }
});

it('names a posted sticker’s pack from its exact listing, never the sticker, and Get pack opens that listing', async () => {
    const { answer, sourceId } = await setup('asset-callout', 'asset');
    answer('/v1/community-index/listings/crew/versions/2', { body: { fetchedAt: 1,
        summary: { sourceId, kind: 'asset', itemId: 'crew', title: 'Crew faces', version: '2',
            assetPackMetadata: { itemType: 'sticker', itemCount: 1 } },
        payload: { kind: 'asset', itemType: 'sticker', version: '2', items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png',
            contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] } } });
    const { View } = await import('react-native');
    const { PackListingCallout } = await import('@/components/expressions/PackListingCallout');
    const { buildStoreListingRoute } = await import('@/components/settings/plugins/model/pluginsSurfaceRoutes');
    const { promptRegistriesRouterPushSpy } = await import('@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers');
    const listing = { type: 'registryItem', kind: 'asset', sourceId, itemId: 'crew', version: '2' } as const;
    const onClose = vi.fn();
    function PostedSticker() {
        const anchor = React.useRef<React.ElementRef<typeof View>>(null);
        return <View ref={anchor}><PackListingCallout testID="sticker:pack" listing={listing} anchorRef={anchor} onClose={onClose} /></View>;
    }
    const { withPopoverWebGlobals } = await import('@/dev/testkit/harness/popoverHarness');
    const restorePopover = withPopoverWebGlobals();
    try {
        const screen = await renderScreen(<PostedSticker />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('sticker:pack:title')).not.toBeNull());
        expect(screen.findByTestId('sticker:pack:title')!.props.children).toBe('Crew faces');
        expect(screen.getTextContent()).not.toContain('Wave');

        await screen.pressByTestIdAsync('sticker:pack:get');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(promptRegistriesRouterPushSpy).toHaveBeenLastCalledWith(buildStoreListingRoute(listing));
    } finally { restorePopover(); }
});

/** A prop the component under this testID was given; the shared lookup returns the host it painted. */
const declared = (screen: Pick<Awaited<ReturnType<typeof renderScreen>>, 'findAll'>, testID: string, prop: string) =>
    screen.findAll(node => node.props.testID === testID && node.props[prop] !== undefined)[0]?.props[prop];

/** A test renderer never lays out, so the Browse list's rows are read and opened through its real Collection model, as a row does. */
const browseRows = (screen: Pick<Awaited<ReturnType<typeof renderScreen>>, 'find'>) => screen.find(node =>
    node.props.testID === 'crews.browse:collection' && typeof node.props.model?.actions?.open === 'function').props.model;
const rowKey = (screen: Parameters<typeof browseRows>[0]): string | undefined => browseRows(screen).keys.find((key: string) => key.includes('website-launch'));

/** A Crew really created and frozen for the Store in this Home, then listed by its Community index. */
async function publishCrew(suffix: string) {
    // Browse also asks Happier's own public Index, which has no Crews here.
    const { answer, fixture, sourceId } = await setup(suffix, 'crew',
        async () => Response.json({ v: 1, kind: 'happier-catalog', items: [] }));
    const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    onTestFinished(await installRealActionExecutorModuleLoader());
    const { BUILT_IN_ROLES_V1 } = await import('@happier-dev/protocol/prompts/roles/builtInRolesV1');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const { freezeArtifactForStore } = await import('./publish/freezeArtifactForStore');
    const scope = { serverId: fixture.home.id, accountId: 'alice' };
    const rows = new Map<string, ProfileRowV1>();
    answer('/v1/account/entity-rows/profiles', { select: () => ({ body: {
        status: 'listed', rows: [...rows.values()], nextCursor: null, complete: true, diagnostics: [],
        referenceGuardRevision: rows.size || 'absent', transferControl: { status: 'absent' },
    } }) });
    answer('POST ' + PROFILE_RECORDS_ROUTE_V1, { select: input => {
        const mutation = ProfileRowMutationV1Schema.parse(input);
        const held = rows.get(mutation.id)?.revision;
        if ((held ?? 'absent') !== mutation.expectedRevision) return { body: { status: 'conflict', revision: held ?? 'absent' } };
        const revision = (held ?? 0) + 1;
        rows.set(mutation.id, { id: mutation.id, revision, content: mutation.content });
        return { body: { status: 'updated', revision, cursor: rows.size, referenceGuardRevision: rows.size } };
    } });
    answer('POST ' + PROFILE_RECORD_READ_ROUTE_V1, { select: input => {
        const { id, includeTransferControl } = ProfileRowReadRequestV1Schema.parse(input);
        const held = rows.get(id);
        const row = held ? { status: 'present', revision: held.revision, content: held.content } : { status: 'absent' };
        return { body: includeTransferControl ? { row, transferControl: { status: 'absent' } } : row };
    } });
    answer('/v1/account/entity-rows/profiles/transfer', { body: { status: 'absent' } });
    answer('/v1/account/entity-rows/profiles/reference-guard', { select: () => ({ body: { status: 'ready', revision: rows.size || 'absent' } }) });
    const run = async (id: 'roles.create' | 'crews.create' | 'launch_profiles.create', input: unknown) => {
        const result = await scopedHomeActionExecutor(scope).confirmed(id, input,
            { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
        if (!result.ok) throw new Error(`${id} refused: ${result.errorCode}`);
        return result.result as { roleId: string; crewId: string };
    };
    const { roleId } = await run('roles.create', { role: { ...BUILT_IN_ROLES_V1.builder, name: 'UI builder' } });
    const presetName = 'Launch review settings';
    const presetId = 'website-launch-settings';
    const preset = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: presetId, name: presetName,
        createdAt: 1, updatedAt: 1, startsAs: { kind: 'role', roleId } });
    const savedPreset = await run('launch_profiles.create', { expectedRevision: 'absent', profile: preset });
    expect(savedPreset).toMatchObject({ status: 'updated', id: presetId });
    const { crewId } = await run('crews.create', { crew: {
        name: 'Website launch', description: 'Plans, builds and checks a site.',
        lead: { rowId: 'plan', as: 'session', roleId, job: 'Plan the pages',
            setup: { kind: 'preset', presetId, presetName } },
        members: [{ rowId: 'words', as: 'subagent', label: 'Copywriter', job: 'Write the words' }],
        needs: { software: [], mcpServers: [], connectedAccounts: [{ key: 'github', name: 'GitHub', serviceId: 'github',
            requirement: 'required', purpose: 'Open each page as a pull request', skipConsequence: '' }] },
    } });
    const frozen = await freezeArtifactForStore(scope, crewId, new AbortController().signal);
    if (frozen?.publication.payload.kind !== 'crew') throw new Error('Expected the Crew to freeze for the Store');
    const { payload } = frozen.publication;
    const summary = { sourceId, kind: 'crew' as const, itemId: 'website-launch', version: payload.version, title: 'Website launch',
        publisher: { name: 'Ana Ruiz' }, adoption: { uses: 310, likes: 4, followers: 12 } };
    answer('/v1/community-index/catalog.json', { body: { v: 1, kind: 'happier-catalog', items: [{ summary }] } });
    answer(`/v1/community-index/listings/website-launch/versions/${payload.version}`, { body: { fetchedAt: 1, summary, payload } });
    const profile = (connectedAccountsV4: unknown[]) => answer('/v1/account/profile', { body: { id: 'alice', connectedAccountsV4 } });
    profile([]);
    return { fixture, scope, crewId, presetId, presetName, rows, publication: frozen.publication, profile, answer,
        reference: { type: 'registryItem', kind: 'crew', sourceId, itemId: 'website-launch', version: payload.version } as const };
}

it('browses the Store from the Crews home, opens a listing as a draft and opens the saved copy the next time', async () => {
    const { fixture, scope, crewId: published, profile, presetId, presetName, rows, answer, reference } = await publishCrew('crew-browse');
    const useRoute = '/v1/community-index/listings/website-launch/use';
    answer('POST ' + useRoute, { body: { recorded: true } });
    const recordedUses = () => fixture.requests.filter(request => request.method === 'POST' && request.path === useRoute);
    const { CrewSettingsHome } = await import('@/components/settings/crews/CrewSettingsHome');
    const { CrewDetailScreen } = await import('@/components/settings/crews/CrewDetailScreen');
    const { CrewCollectionContext, useCrewCatalog, useScopedCrewActions } = await import('@/components/settings/crews/useCrewCollection');
    const { promptRegistriesRouterPushSpy: push } = await import('@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers');
    const Home = () => <CrewCollectionContext.Provider value={useCrewCatalog(useScopedCrewActions(scope.serverId), scope.serverId)}>
        <CrewSettingsHome />
    </CrewCollectionContext.Provider>;
    /** Presses Browse the Store on the home, once its crews are listed, and mounts the dialog it presents. */
    async function browse(listed: readonly string[]) {
        const home = await renderScreen(<Home />);
        await waitForHomeGovernance(() => expect((declared(home, 'settings.crews.group.yours', 'items') ?? [])
            .map((item: { crewId: string }) => item.crewId).sort()).toEqual([...listed].sort()));
        const browseAll = declared(home, 'settings.crews.starters', 'browseAll');
        expect(browseAll).toBeTruthy();
        await act(async () => { browseAll.onPress(); });
        const { component: Dialog, props } = dialogs.show.mock.calls.at(-1)![0] as unknown as
            { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const onClose = vi.fn();
        const dialog = await renderScreen(<Dialog {...props} onClose={onClose} />);
        await waitForHomeGovernance(() => expect(rowKey(dialog)).toBeDefined());
        return { home, dialog, onClose };
    }
    const writes = () => fixture.boundary.list().length;
    const before = writes();

    const first = await browse([published]);
    expect(first.dialog.getTextContent()).toContain('crews.pluginCrewsChooseMachine');
    const starterRows = () => browseRows(first.dialog).keys.filter((key: string) => key.startsWith('starter:')).length;
    expect(starterRows()).toBeGreaterThan(0);
    // The person's remembered Agents computer is offline. The other sources still answer.
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1, persistMachineAdministrationTargetSelection } =
        await import('@/sync/domains/machines/administration/selectionPreferences');
    const { resolvePortableServerIdentityForRoutingId } = await import('@/sync/domains/server/resolvePortableServerIdentityForRoutingId');
    const { storage } = await import('@/sync/domains/state/storage');
    await fixture.hydrateAccountSettings();
    const settingsScope = storage.getState().settingsScope!;
    const selectMachine = (target: Parameters<typeof persistMachineAdministrationTargetSelection>[0]['target']) =>
        persistMachineAdministrationTargetSelection({ target, selectionKey: MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents,
            expectedSettingsScope: settingsScope });
    const machineId = 'offline-crews-computer';
    await act(async () => {
        await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({ id: machineId, accountId: scope.accountId,
            machine: { active: false, activeAt: 1 } })]);
        expect(selectMachine({ serverIdentityId: resolvePortableServerIdentityForRoutingId(scope.serverId)!, machineId })).toBe(true);
    });
    await waitForHomeGovernance(() => expect(first.dialog.getTextContent()).toContain('crews.pluginCrewsLoadFailed'));
    expect(rowKey(first.dialog)).toBeDefined();
    expect(starterRows()).toBeGreaterThan(0);
    await act(async () => { selectMachine(null); });
    // A search narrows Happier's own crews and the Store together, and says when nothing matches.
    await act(async () => first.dialog.changeTextByTestId('crews.browse:search', 'kubernetes'));
    await waitForHomeGovernance(() => expect(first.dialog.findByTestId('crews.browse.empty')).not.toBeNull());
    await first.dialog.pressByTestIdAsync('crews.browse.clear');
    await waitForHomeGovernance(() => expect(rowKey(first.dialog)).toBeDefined());
    expect(starterRows()).toBeGreaterThan(0);

    await act(async () => { browseRows(first.dialog).actions.open(rowKey(first.dialog)); });
    await waitForHomeGovernance(() => expect(first.dialog.findByTestId('crews.browse.contents.row.row-1')).not.toBeNull());
    expect([declared(first.dialog, 'crews.browse.contents.row.row-1', 'title'), declared(first.dialog, 'crews.browse.contents.row.row-1', 'subtitle')]).toEqual(['UI builder', 'Plan the pages']);
    expect([declared(first.dialog, 'crews.browse.contents.row.row-2', 'title'), declared(first.dialog, 'crews.browse.contents.row.row-2', 'subtitle')]).toEqual(['Copywriter', 'Write the words']);
    expect(declared(first.dialog, 'crews.browse.contents.roles', 'title')).toBe('UI builder');
    await waitForHomeGovernance(() => expect(declared(first.dialog, 'crews.browse.contents.needs.connectedAccounts.github', 'detail'))
        .toBe('crews.notConnected'));
    await first.dialog.pressByTestIdAsync('crews.browse:primary');
    await waitForHomeGovernance(() => expect(push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/settings/crews/new' })));
    expect(first.onClose).toHaveBeenCalledOnce();
    expect(writes()).toBe(before);
    expect(recordedUses()).toHaveLength(0);
    const { crewDraftId } = push.mock.calls.at(-1)![0].params;
    await first.dialog.unmount();
    await first.home.unmount();

    // The draft offers to connect what it works best with, and saving never waits for it.
    const draft = await renderScreen(<CrewDetailScreen serverId={scope.serverId} crewId={null} crewDraftId={crewDraftId} />);
    await waitForHomeGovernance(() => expect(draft.findByTestId('crew.needs.connectedAccounts.github.connect')).not.toBeNull());
    expect(draft.getTextContent()).toContain('crews.fromListingBy');
    expect([...new Set(draft.findAll(node => node.props.mode === 'info' && node.props.testID?.startsWith('crew.copied.'))
        .map(node => node.props.title))]).toEqual(['UI builder', presetName]);
    await draft.pressByTestIdAsync('crew.row.row-1');
    const setup = 'crew.row.row-1.setup';
    await waitForHomeGovernance(() => expect(draft.findByTestId(`${setup}.trigger`)?.props.accessibilityLabel)
        .toMatch(new RegExp(`^crews.setup: ${presetName}(,|$)`)));
    expect(draft.findByTestId('crew.row.row-1.setupProblem')).toBeNull();
    // The copy's own Preset is chosen in the row's picker although the Home doesn't hold it yet.
    await draft.pressByTestIdAsync(`${setup}.trigger`);
    await waitForHomeGovernance(() => expect(draft.findAll(node => String(node.props.testID).startsWith(`${setup}:preset:`)).length).toBeGreaterThan(0));
    await draft.pressByTestIdAsync(`${setup}.trigger`);
    expect([...rows.keys()]).toEqual([presetId]);
    await draft.pressByTestIdAsync('crew.needs.later');
    expect(draft.findByTestId('crew.needs.connectedAccounts.github')).toBeNull();
    await draft.pressByTestIdAsync('crew.create');
    await waitForHomeGovernance(() => expect(writes()).toBe(before + 2));
    await waitForHomeGovernance(() => expect(recordedUses()).toHaveLength(1));
    await draft.unmount();

    const { createCrewEditorActions } = await import('@/components/settings/crews/crewEditorActions');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const saved = await createCrewEditorActions((id, input) => scopedHomeActionExecutor(scope)(id, input, { surface: 'ui', authority: 'present_user' })).list();
    if (!saved.ok) throw new Error(saved.errorCode);
    const copy = saved.value.items.find(item => item.crewId !== published)!;
    const savedCopy = await createCrewEditorActions((id, input) =>
        scopedHomeActionExecutor(scope)(id, input, { surface: 'ui', authority: 'present_user' })).get(copy.crewId);
    if (!savedCopy.ok) throw new Error(savedCopy.errorCode);
    const copiedSetup = savedCopy.value.crew.lead?.setup;
    expect(copiedSetup).toMatchObject({ kind: 'preset', presetName: presetName + ' (2)' });
    if (copiedSetup?.kind !== 'preset') throw new Error('Expected the saved Crew to address its own Preset');
    expect(copiedSetup.presetId).not.toBe(presetId);
    expect(rows.has(copiedSetup.presetId)).toBe(true);
    const reopened = await renderScreen(<CrewDetailScreen serverId={scope.serverId} crewId={copy.crewId} />);
    await waitForHomeGovernance(() => expect(reopened.findByTestId('crew.row.row-1')).not.toBeNull());
    await reopened.pressByTestIdAsync('crew.row.row-1');
    await waitForHomeGovernance(() => expect(reopened.findByTestId(`${setup}.trigger`)?.props.accessibilityLabel)
        .toContain(`crews.setup: ${presetName} (2)`));
    await reopened.pressByTestIdAsync(`${setup}.trigger`);
    await waitForHomeGovernance(() => expect(reopened.findByTestId(`${setup}:preset:${copiedSetup.presetId}`)).not.toBeNull());
    await reopened.unmount();
    const second = await browse([published, copy.crewId]);
    await act(async () => { browseRows(second.dialog).actions.open(rowKey(second.dialog)); });
    await waitForHomeGovernance(() => expect(second.dialog.findByTestId('crews.browse.another')).not.toBeNull());
    await second.dialog.pressByTestIdAsync('crews.browse:primary');
    expect(JSON.stringify(push.mock.calls.at(-1))).toContain(copy.crewId);
    expect(writes()).toBe(before + 2);
    expect(recordedUses()).toHaveLength(1);
    await second.dialog.unmount();
    await second.home.unmount();

    const openedListing = vi.fn();
    const listing = await renderScreen(<StoreListingBody reference={reference} presentation="pane"
        onClose={() => {}} onOpen={openedListing} />);
    await waitForHomeGovernance(() => expect(listing.findByTestId('store.crew:primary')).not.toBeNull());
    await waitForHomeGovernance(() => expect(listing.getTextContent()).toContain('crews.alreadyYours'));
    await listing.pressByTestIdAsync('store.crew:primary');
    const { crewRoute, crewSettingsHref } = await import('@/components/settings/crews/crewCollectionRoutes');
    expect(openedListing).toHaveBeenLastCalledWith(crewSettingsHref(crewRoute(copy.crewId), scope.serverId));
    expect(listing.findByTestId('store.crew.another')).not.toBeNull();
    await listing.unmount();

    // With an earlier copy, the same listing leads with the newer version and still opens the copy.
    const { CrewBrowseModal } = await import('@/components/settings/crews/openCrewBrowseModal');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const copiedFrom = copy.storeCopy!;
    const earlier = { ...copy, storeCopy: { ...copiedFrom, lineage: { ...copiedFrom.lineage,
        source: { ...copiedFrom.lineage.source, version: '0' } } } };
    const onOpen = vi.fn();
    const newer = await renderScreen(<CrewBrowseModal binding={captureActiveServerAccountScopeLifetime()!} saved={[earlier]}
        onMakeOwn={vi.fn()} onOpen={onOpen} onClose={vi.fn()} />);
    await waitForHomeGovernance(() => expect(rowKey(newer)).toBeDefined());
    await act(async () => { browseRows(newer).actions.open(rowKey(newer)); });
    await waitForHomeGovernance(() => expect(newer.findByTestId('crews.browse.another')).not.toBeNull());
    expect(newer.getTextContent()).toContain('crews.newerHint');
    await newer.pressByTestIdAsync('crews.browse.another');
    expect(onOpen).toHaveBeenCalledWith(copy.crewId);
    await newer.unmount();

    const authorApi = createCrewEditorActions((id, input) =>
        scopedHomeActionExecutor(scope)(id, input, { surface: 'ui', authority: 'present_user' }));
    const current = await authorApi.get(published);
    if (!current.ok) throw new Error(current.errorCode);
    const description = 'Includes updated instructions';
    const changed = await authorApi.update(published, current.value.revision, { ...current.value.crew, description });
    if (!changed.ok) throw new Error(changed.errorCode);
    const { freezeArtifactForStore } = await import('./publish/freezeArtifactForStore');
    const latest = await freezeArtifactForStore(scope, published, new AbortController().signal);
    if (latest?.publication.payload.kind !== 'crew') throw new Error('Expected the later Crew version');
    const version = latest.publication.payload.version;
    expect(version).not.toBe(reference.version);
    const { kind, sourceId, itemId } = reference;
    const updatedSummary = { sourceId, kind, itemId, version, title: 'Website launch' };
    const updatedListing = { fetchedAt: 2, summary: updatedSummary, payload: latest.publication.payload };
    answer(`/v1/community-index/listings/${itemId}/versions`, { body: updatedListing });
    answer(`/v1/community-index/listings/${itemId}/versions/${version}`, { body: updatedListing });

    const newestListing = await renderScreen(<StoreListingBody reference={{ ...reference, version }} presentation="pane"
        onClose={() => {}} onOpen={openedListing} />);
    await waitForHomeGovernance(() => expect(newestListing.getTextContent()).toContain('crews.newerHint'));
    await newestListing.pressByTestIdAsync('store.crew.another');
    expect(openedListing).toHaveBeenLastCalledWith(crewSettingsHref(crewRoute(copy.crewId), scope.serverId));
    await newestListing.pressByTestIdAsync('store.crew:primary');
    await waitForHomeGovernance(() => expect(push).toHaveBeenLastCalledWith(expect.objectContaining({
        pathname: '/settings/crews/new',
    })));
    expect(writes()).toBe(before + 2);
    await newestListing.unmount();

    const observed = { update: null as ReturnType<typeof useCrewStoreUpdate> };
    const installedCopy = savedCopy.ok ? savedCopy.value.storeCopy : undefined;
    function SavedCopyRead() {
        observed.update = useCrewStoreUpdate(installedCopy, scope);
        return null;
    }
    const offer = await renderScreen(<SavedCopyRead />);
    await waitForHomeGovernance(() => expect(observed.update).toEqual({ sourceId, itemId, version }));
    const update = observed.update;
    if (!update) throw new Error('Expected a pinned Update offer');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { prepareStoreCrewDraft } = await import('./community/adoptStoreItem');
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        expect((await prepareStoreCrewDraft(update, account.accountLifetime)).crew.description).toBe(description);
        const installed = await authorApi.get(copy.crewId);
        expect(installed).toMatchObject({ ok: true, value: { storeCopy: { lineage: { source: {
            sourceId, itemId, version: reference.version,
        } } } } });
        expect(writes()).toBe(before + 2);
    } finally { account.dispose(); }
    await offer.unmount();
    await second.home.unmount();

    // Saved, the crew names only the account that is still missing, and stops once it is connected.
    const unfinished = await renderScreen(<CrewDetailScreen serverId={scope.serverId} crewId={copy.crewId} />);
    await waitForHomeGovernance(() => expect(unfinished.findByTestId('crew.needs.connectedAccounts.github')).not.toBeNull());
    expect(unfinished.getTextContent()).toContain('crews.fromListingBy');
    expect(unfinished.findAll(node => node.props.testID?.startsWith?.('crew.copied.'))).toEqual([]);
    // A later version is offered beside where the copy came from, and opens that listing at the later version.
    await waitForHomeGovernance(() => expect(unfinished.findByTestId('crew.storeUpdate')).not.toBeNull());
    const offerLink = unfinished.find(node => node.props.testID === 'crew.storeUpdate' && node.findAll(child => typeof child.props.onPress === 'function').length > 0)
        .find(child => typeof child.props.onPress === 'function');
    await act(async () => { offerLink.props.onPress(); });
    expect(JSON.stringify(push.mock.calls.at(-1))).toContain(version);
    expect(JSON.stringify(push.mock.calls.at(-1))).toContain(itemId);
    expect(writes()).toBe(before + 2);
    await unfinished.unmount();
    const { resolveQualifiedConnectedAccountServiceKey } = await import('@/sync/domains/connectedServices/connectedServiceRegistry');
    const { parseQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const reads = () => fixture.requests.filter(request => request.path === '/v1/account/profile').length;
    const priorReads = reads();
    profile([{ ref: { service: parseQualifiedPluginContributionKey(resolveQualifiedConnectedAccountServiceKey('github')), accountId: 'octo' },
        status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz',
        configurationReady: true, configurationRevision: null, displayName: 'octo', scopes: [] }]);
    const finished = await renderScreen(<CrewDetailScreen serverId={scope.serverId} crewId={copy.crewId} />);
    await waitForHomeGovernance(() => expect(finished.findByTestId('crew.row.row-1')).not.toBeNull());
    await waitForHomeGovernance(() => expect(reads()).toBeGreaterThan(priorReads));
    await flushHookEffects();
    expect(finished.findByTestId('crew.needs.connectedAccounts.github')).toBeNull();
});

it('offers what a Crew uses to the person it was just shared with, and shares only what is chosen', async () => {
    const { fixture, scope, crewId, presetName } = await publishCrew('crew-share');
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const crew = await scopedHomeActionExecutor(scope)('crews.get', { crewId }, { surface: 'ui', authority: 'present_user' });
    if (!crew.ok) throw new Error(crew.errorCode);
    const { roleId } = (crew.result as { crew: { lead: { roleId: string } } }).crew.lead;
    const { DocumentShareSheet } = await import('@/components/sharing/documents/DocumentShareSheet');
    const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
    const sheet = await renderScreen(<DocumentShareSheet artifactId={crewId} kind="crew.v1" scope={scope} />);
    const shared = () => sheet.findAllByType(ShareSheet)[0]!.props;
    const offer = () => shared().adapter.sections({ idPrefix: '', editable: true, onExpand: () => {}, directoryKind: null })
        .leading?.find((section: { id: string }) => section.id === 'linked-documents');
    const row = (title: string) => offer()?.options.find((option: { label: string }) => option.label === title);
    const grantsOf = (artifactId: string) => fixture.boundary.readGrants(artifactId).map(({ principal, accessLevel }) => ({ principal, accessLevel }));
    const granted = [{ principal: { kind: 'account', accountId: 'bob' }, accessLevel: 'view' }];
    await waitForHomeGovernance(() => expect(shared().model.editable).toBe(true));
    expect(offer()).toBeUndefined();

    await act(async () => { shared().actions.addPrincipal({ kind: 'account', accountId: 'bob' }); });
    await waitForHomeGovernance(() => expect(offer()?.options.map((option: { label: string }) => option.label))
        .toEqual(['shareSheet.documents.usedByCrew.shareAll', 'UI builder', presetName]));
    // Sharing the Crew shared only the Crew.
    expect(grantsOf(crewId)).toEqual(granted);
    expect(grantsOf(roleId)).toEqual([]);

    await act(async () => { row('UI builder').onSelect(); });
    await waitForHomeGovernance(() => expect(grantsOf(roleId)).toEqual(granted));
    await waitForHomeGovernance(() => expect(row('UI builder').onSelect).toBeUndefined());

    // The Session preset lives in this Account's own list: it becomes a document of its own, then that one is shared.
    const before = new Set(fixture.boundary.list().map(artifact => artifact.id));
    await waitForHomeGovernance(() => expect(row(presetName).onSelect).toBeDefined());
    await act(async () => { row(presetName).onSelect(); });
    await waitForHomeGovernance(() => {
        const published = fixture.boundary.list().filter(artifact => !before.has(artifact.id));
        expect(published).toHaveLength(1);
        expect(grantsOf(published[0]!.id)).toEqual(granted);
    });
    await sheet.unmount();
});

it('shares what a Crew uses only with people who still have the Crew', async () => {
    const { fixture, scope, crewId } = await publishCrew('crew-share-removed');
    const { DocumentShareSheet } = await import('@/components/sharing/documents/DocumentShareSheet');
    const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
    const sheet = await renderScreen(<DocumentShareSheet artifactId={crewId} kind="crew.v1" scope={scope} />);
    const shared = () => sheet.findAllByType(ShareSheet)[0]!.props;
    const offer = () => shared().adapter.sections({ idPrefix: '', editable: true, onExpand: () => {}, directoryKind: null })
        .leading?.find((section: { id: string }) => section.id === 'linked-documents');
    const recipients = (artifactId: string) => fixture.boundary.readGrants(artifactId).map(grant => grant.principal);
    const stays = { kind: 'account', accountId: 'bob' };
    const removed = { kind: 'account', accountId: 'carol' };
    await waitForHomeGovernance(() => expect(shared().model.editable).toBe(true));
    for (const principal of [stays, removed]) await act(async () => { shared().actions.addPrincipal(principal); });
    await waitForHomeGovernance(() => expect(recipients(crewId)).toEqual([stays, removed]));
    await waitForHomeGovernance(() => expect(offer()?.options).toHaveLength(3));
    await waitForHomeGovernance(() => expect(shared().model.grants).toHaveLength(2));
    await act(async () => { shared().actions.requestRemove(removed); });
    await act(async () => { shared().actions.confirmRemove(removed); });
    await waitForHomeGovernance(() => expect(shared().model.grants).toHaveLength(1));

    const used = () => fixture.boundary.list().filter(artifact => artifact.id !== crewId && recipients(artifact.id).length > 0);
    await act(async () => { offer().options[0].onSelect(); });
    // Share all: the Role, then the Session preset once it is a document of its own.
    await waitForHomeGovernance(() => expect(used()).toHaveLength(2));
    await waitForHomeGovernance(() => expect(offer().options.every((option: { onSelect?: unknown }) => option.onSelect === undefined)).toBe(true));
    expect(used().map(artifact => recipients(artifact.id))).toEqual([[stays], [stays]]);
    await sheet.unmount();
});

it('shows who is in a Crew on its Store listing and on the sheet that publishes it', async () => {
    const { scope, crewId, reference, publication } = await publishCrew('crew-listing');
    const listing = await renderScreen(<StoreListingBody reference={reference} presentation="pane" onClose={() => {}} />);
    await waitForHomeGovernance(() => expect(listing.findByTestId('store.crew.contents.row.row-1')).not.toBeNull());
    expect(declared(listing, 'store.crew.contents.row.row-2', 'title')).toBe('Copywriter');
    expect(declared(listing, 'store.crew.contents.roles', 'title')).toBe('UI builder');
    // The copy is read for people here; its raw document is for the author, who is about to make it public.
    expect(listing.findByTestId('store.payload.preview')).toBeNull();
    await listing.unmount();

    const { StorePublishSheet } = await import('./publish/StorePublishSheet');
    const sheet = await renderScreen(<StorePublishSheet scope={scope} name="Website launch" publication={publication} onClose={() => {}} />);
    expect(declared(sheet, 'store.publish.crew.row.row-1', 'title')).toBe('UI builder');
    expect(declared(sheet, 'store.publish.crew.needs.connectedAccounts.github', 'subtitle')).toContain('Open each page as a pull request');
    // The author rewrites a need here: their own Crew keeps it, and the copy about to be public says the same.
    await sheet.pressByTestIdAsync('bot-template-need:connectedAccounts:github');
    await act(async () => { sheet.changeTextByTestId('bot-template-need-field:github:purpose', 'Merge each page'); });
    await act(async () => { sheet.findByTestId('bot-template-need-field:github:purpose')?.props.onBlur(); });
    await waitForHomeGovernance(() => expect(declared(sheet, 'store.publish.crew.needs.connectedAccounts.github', 'subtitle'))
        .toContain('Merge each page'));
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const edited = await scopedHomeActionExecutor(scope)('crews.get', { crewId }, { surface: 'ui', authority: 'present_user' });
    expect(edited).toMatchObject({ ok: true, result: { crew: { name: 'Website launch',
        needs: { connectedAccounts: [{ key: 'github', purpose: 'Merge each page' }] } } } });
    expect(sheet.findByTestId('store.publish.content')).not.toBeNull();
});
