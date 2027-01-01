import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { DiscussionDetailsResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { buildDiscussionMessageReactionsPathV1, MessageReactionMutationV1Schema, type MessageReactionChangeV1, type ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { hashRegistryCopyContentV1, makeRegistryPublishedAssetPackIdV1, projectRegistryAssetPackListingV1 } from '@happier-dev/protocol/registries';
import { PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1 } from '@happier-dev/protocol/plugins/ui';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '@happier-dev/plugin-sdk/testing';
import type { PluginHostedWebBridgeEnvelopeV1, PluginUiHostApiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';

import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { Modal } from '@/modal';
import type { ModalShowConfig } from '@/modal/types';
import { renderScreen } from '@/dev/testkit';
import { ExpressionPicker } from '@/components/expressions/ExpressionPicker';
import { readExpressionRecents, recordExpressionRecent } from '@/components/expressions/expressionRecents';
import { buildPluginsHomeRoute, buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { sync } from '@/sync/sync';
import { createPluginHostedWebHostApiBridgeHandler } from '../hostApi/hostedWebAdapter';
import { createPluginSurfaceHostApi } from './createPluginSurfaceHostApi';
import { createPluginDiscussionHostReadStore } from './pluginDiscussionHostRead';
import { readPluginResourceStoreSnapshot } from './pluginSurfaceResourceRead';
import { createHostedExpressionHandlers } from './hostedExpressionHandlers';
import { createPluginSurfaceActionHostApi } from './pluginSurfaceActionDispatch';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const pushRoute = vi.fn();
vi.mock('@/components/appShell/workspace/destinationRoute', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/appShell/workspace/destinationRoute')>(),
    useRouter: () => ({ push: pushRoute }),
}));

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it('adds an authenticated Studio reaction and opens the expression picker only from the active hosted page', async () => {
    const accountId = 'studio-viewer';
    const discussionId = 'studio-discussion';
    const messageId = 'studio-comment';
    const reaction = { kind: 'unicode', emoji: '👍' } as const;
    const memberPath = `/v1/discussions/${discussionId}`;
    const reactionPath = buildDiscussionMessageReactionsPathV1(discussionId, messageId);
    const details = DiscussionDetailsResponseV1Schema.parse({ discussion: {
        id: discussionId, ownerAccountId: accountId, encryptionMode: 'plain', anchor: null, access: 'owner',
        keyReadiness: true, dataEncryptionKey: null, creationLocalId: null,
        titleContent: { t: 'plain', v: { v: 1, title: 'Studio comments' } }, messageSeq: 1,
        latestMessage: { id: messageId, localId: null, seq: 1, authorAccountId: null,
            accountActor: null, producerV1: null, createdAt: 1 },
        lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
            sendToSession: true, manageAccess: true, leave: false },
    } });
    let facts: ReactionFactV1[] = [];
    const home = await serveAccountHomes({ homes: [{ key: 'studio', serverUrl: 'https://studio-reactions.test',
        accountId, currentAccount: true }], route: request => {
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({ features: { sharing: { session: { enabled: true } } } }));
        }
        if (request.path === memberPath) return Response.json(details);
        if (request.path === reactionPath && request.method === 'PUT') {
            const mutation = MessageReactionMutationV1Schema.parse(request.body);
            if (request.accountId !== accountId) return new Response(null, { status: 403 });
            if (mutation.operation === 'add') {
                facts = [{ actorId: accountId, targetKind: 'discussion_message', targetId: messageId,
                    equalityToken: mutation.equalityToken, encryptedPayload: mutation.encryptedPayload }];
            } else {
                facts = facts.filter(fact => fact.equalityToken !== mutation.equalityToken);
            }
            return Response.json({ facts });
        }
        return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, { method: request.method }) ?? undefined;
    } });
    try {
        const { id, serverUrl } = home.homes.studio!;
        publishAppliedActiveServerSnapshot({ serverId: id, serverUrl, generation: 0 });
        await sync.awaitBootstrapForegroundAcquisition();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Missing Studio test Account');
        const media = createGifMediaSourceFixture();
        cleanups.push(media.cleanup);
        const hosted = createHostedExpressionHandlers({ accountLifetime: lifetime, isCurrent: () => true,
            readMediaContext: () => media.context });
        cleanups.push(hosted.dispose);
        const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: hosted.handlers });
        const identity = { instanceId: 'studio-instance', mountNonce: 'studio-mount' };
        const context = {
            mount: { kind: 'destination', destination: { pluginId: surface.pluginId, localId: surface.contributionId }, container: 'rightPane' },
            target: { kind: 'app' }, accountEncryptionMode: 'plain', theme: SURFACE_CONTEXT_THEME_FIXTURE,
            platform: 'web', locale: 'en', direction: 'ltr', colorScheme: 'light', contrast: 'normal',
            textScale: 1, reducedMotion: false, screenReaderEnabled: false,
            safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 }, translations: {},
        } satisfies PluginUiHostApiSurfaceContextV1;
        const methods = ['mutateDiscussionReaction', 'openExpressionPicker', 'quickReactions'] as const;
        const bridge = createPluginHostedWebHostApiBridgeHandler({
            identity, surface, requestIdPrefix: 'studio',
            canonicalHostApi: { identity, surface: context, methods, activity: { active: false } },
            handleRequest: api.handleRequest,
        });
        cleanups.push(bridge.dispose);
        let sequence = 0;
        const send = (kind: PluginHostedWebBridgeEnvelopeV1['kind'], payload: PluginHostedWebBridgeEnvelopeV1['payload']) =>
            bridge({ version: 1, identity, sequence: ++sequence, kind, payload });
        const mutate = (requestId: string, change: MessageReactionChangeV1 = { operation: 'add', reaction }) => send('hostApi', {
            wireVersion: 1, identity, kind: 'request', requestId, method: 'mutateDiscussionReaction',
            payload: { discussionId, messageId, change },
        });
        const pick = (requestId: string, payload: import('@happier-dev/protocol/plugins/ui/client').PluginUiJsonValueV1 = null) => send('hostApi', {
            wireVersion: 1, identity, kind: 'request', requestId, method: 'openExpressionPicker',
            payload,
        });
        const quick = (requestId: string, payload: PluginHostedWebBridgeEnvelopeV1['payload']) => send('hostApi', {
            wireVersion: 1, identity, kind: 'request', requestId, method: 'quickReactions', payload,
        });
        const showModal = vi.fn((_config: ModalShowConfig) => 'studio-picker');
        cleanups.push(Modal.registerProvider({ isRoot: true, showModal, updateCustomModalProps: () => {}, hideModal: () => {}, hideAllModals: () => {} }));
        await send('ready', { ready: true });
        await expect(send('hostApi', { wireVersion: 1, identity, kind: 'negotiate', apiRange: PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1 }))
            .resolves.toMatchObject({ payload: { kind: 'negotiated', methods: expect.arrayContaining([...methods]) } });
        const inactive = { payload: { kind: 'error', error: { code: 'inactive_surface' } } };
        await expect(mutate('inactive-reaction')).resolves.toMatchObject(inactive);
        await expect(pick('inactive-picker')).resolves.toMatchObject(inactive);
        await expect(quick('inactive-quick', { op: 'read' })).resolves.toMatchObject(inactive);
        expect(home.requests.filter(row => row.path === reactionPath)).toHaveLength(0);
        expect(showModal).not.toHaveBeenCalled();

        const summary = createPluginDiscussionHostReadStore({ lifetime }).getEntry({ hostRead: 'discussion.get', input: { discussionId } });
        await expect(readPluginResourceStoreSnapshot(summary)).resolves.toMatchObject({ value: expect.anything() });
        const beforeReactions = home.httpRequests.length;
        bridge.pushSurfaceContext(context, { active: true });
        const recent = { kind: 'unicode', emoji: '🌊' } as const;
        const studioPick = { kind: 'unicode', emoji: '🧭' } as const;
        const otherScope = { ...lifetime.scope, accountId: 'other-reaction-account' };
        const otherPick = { kind: 'unicode', emoji: '🪁' } as const;
        recordExpressionRecent(lifetime.scope, recent);
        recordExpressionRecent(otherScope, otherPick);
        const firstQuick = await quick('quick-read', { op: 'read' });
        expect(firstQuick).toMatchObject({ payload: { kind: 'result', result: expect.any(Array) } });
        expect(firstQuick?.payload).toMatchObject({ result: [recent, expect.anything(), expect.anything(),
            expect.anything(), expect.anything(), expect.anything()] });
        await expect(quick('quick-record', { op: 'record', reaction: studioPick }))
            .resolves.toMatchObject({ payload: { kind: 'result', result: null } });
        expect(readExpressionRecents(lifetime.scope)[0]).toEqual(studioPick);
        expect(readExpressionRecents(otherScope)).toEqual([otherPick]);
        const added = { payload: { kind: 'result', result: { ok: true, reactions: [{ actorId: accountId, reaction }] } } };
        await expect(mutate('add')).resolves.toMatchObject(added);
        await expect(mutate('remove', { operation: 'remove', equalityToken: facts[0]!.equalityToken }))
            .resolves.toMatchObject({ payload: { kind: 'result', result: { ok: true, reactions: [] } } });
        await expect(mutate('add-again')).resolves.toMatchObject(added);
        expect(home.httpRequests.slice(beforeReactions).filter(row => row.path.startsWith('/v1/discussions'))
            .map(({ path, method, accountId }) => ({ path, method, accountId }))).toEqual(
            Array.from({ length: 3 }, () => ({ path: reactionPath, method: 'PUT', accountId })),
        );
        const picker = pick('active-picker');
        await vi.waitFor(() => expect(showModal).toHaveBeenCalledWith(
            expect.objectContaining({ chrome: expect.objectContaining({ testID: 'hosted-expression-picker' }) }),
        ));
        hosted.dispose();
        await expect(picker).resolves.toMatchObject({ payload: { kind: 'result', result: null } });

        const sameRef = { kind: 'pack_asset', packId: 'release-pack', assetId: 'ship', version: '2', label: 'ready' } as const;
        for (const delivery of ['draft', 'send'] as const) {
            showModal.mockClear();
            const request = pick(`compose-${delivery}`, { mode: 'compose' });
            await vi.waitFor(() => expect(showModal).toHaveBeenCalled());
            const config = showModal.mock.lastCall?.[0];
            if (config?.type !== 'custom') throw new Error('Expected the hosted picker modal');
            const screen = await renderScreen(React.createElement(config.component, {
                ...config.props, onClose: () => undefined,
            }));
            await act(async () => screen.root.findByType(ExpressionPicker).props.onPick(sameRef, delivery));
            await expect(request).resolves.toMatchObject({
                payload: { kind: 'result', result: { kind: 'compose', choice: sameRef, delivery } },
            });
            await act(async () => screen.unmount());
        }

    } finally { retireActiveServerAccountScopeLifetime(); await home.dispose(); }
});

it('resolves a posted Studio GIF only with the mounted Home consent and provider admission', async () => {
    const media = createGifMediaSourceFixture();
    cleanups.push(media.cleanup);
    const scope = { serverId: media.serverId, accountId: 'studio-viewer' };
    const exact: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const other: ServerAccountScopeLifetime = { ...exact, scope: { ...scope, accountId: 'different-viewer' } };
    const preference = { ...settingsDefaults, askBeforeLoadingExternalGifs: true };
    const cache = getPersistenceStorage();
    const cacheKey = `account-settings:v2:${serverAccountScopeKeySuffix(scope)}`;
    cache.set(cacheKey, JSON.stringify({ settings: preference, version: null }));
    cleanups.push(() => cache.delete(cacheKey));

    let mediaLifetime = other;
    const hosted = createHostedExpressionHandlers({
        accountLifetime: exact,
        isCurrent: () => true,
        readMediaContext: () => ({ ...media.context, accountLifetime: mediaLifetime }),
    });
    cleanups.push(hosted.dispose);
    const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio',
        placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const,
        resourceScope: [], diagnostics: [] };
    const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: hosted.handlers });
    const expression = { kind: 'linked_gif', providerId: media.sourceId, vendorId: 'party-parrot',
        label: 'Party parrot', attribution: 'Gifly' };
    const resolve = (consent: boolean) => api.handleRequest({
        version: 1, requestId: String(consent), surface, method: 'resolveExpression', payload: { expression, consent },
    });

    expect(await resolve(true)).toEqual({ kind: 'unavailable' });
    mediaLifetime = exact;
    const linked = { kind: 'linked_gif', url: 'https://media.example/party-parrot.gif',
        alt: 'Party parrot', attribution: 'Gifly' };
    expect(await resolve(false)).toEqual({ kind: 'consent_required' });
    expect(media.execute).not.toHaveBeenCalled();
    expect(await resolve(true)).toEqual(linked);
    expect(media.execute).toHaveBeenCalledTimes(1);

    saveAccountSettings(scope, preference, 1);
    expect(await resolve(false)).toEqual({ kind: 'consent_required' });
    expect(media.execute).toHaveBeenCalledTimes(1);
    expect(await resolve(true)).toEqual(linked);

    cache.set(cacheKey, JSON.stringify({ settings: {}, version: 2 }));
    expect(await resolve(false)).toEqual(linked);
    expect(media.execute).toHaveBeenCalledTimes(3);
    media.publishBuiltInContentServices(false);
    expect(await resolve(true)).toEqual({ kind: 'unavailable' });
    expect(media.execute).toHaveBeenCalledTimes(3);
});

it.each([
    { action: 'get', legacy: false },
    { action: 'manage', legacy: false },
    { action: 'get', legacy: true },
] as const)('opens a posted Studio sticker’s pack on the viewer’s Home ($action, legacy: $legacy)', async ({ action, legacy }) => {
    pushRoute.mockClear();
    const accounts = { studio: 'sticker-reader', focused: 'different-account' };
    const installedHome = action === 'manage' ? 'studio' : 'focused';
    const inventory = createArtifactStoreBoundary({ ownerAccountId: () => accounts[installedHome], encryptionMode: 'plain' });
    const pack = { kind: 'asset' as const, itemType: 'sticker' as const, version: '2', items: [{ id: 'ship', label: 'Ship it',
        mediaType: 'image/png' as const, contentBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=' }] };
    const title = 'Party Pack';
    const studioUrl = 'https://studio-stickers.test';
    const catalogUrl = `${studioUrl}/v1/community-index/catalog.json`;
    const source = { sourceId: deriveMarketplaceSourceId(catalogUrl), itemId: 'party-pack', version: '2' };
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2,
        sources: [{ id: source.sourceId, title: 'Sticker Store', url: catalogUrl, format: 'happier-catalog',
            kinds: ['asset'], enabled: true, addedAt: 1 }], disabledSourceIds: [],
    } }] });
    inventory.replaceStoredRow(createPlainArtifactHttpFixture({
        id: '11111111-1111-4111-8111-000000020006', title, isDecrypted: true,
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, access: 'owner', ownerAccountId: accounts[installedHome],
        rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title, assetPackMetadata: projectRegistryAssetPackListingV1(pack),
            storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(pack) } } },
        body: JSON.stringify(pack),
    }, accounts[installedHome]));
    const otherHome = createArtifactStoreBoundary({ ownerAccountId: () => accounts[installedHome === 'studio' ? 'focused' : 'studio'], encryptionMode: 'plain' });
    const browser = await installBrowserRuntimeForTests({ url: 'https://app.stickers.test' });
    cleanups.push(browser.restore);
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
        await import('@/sync/domains/scope/serverCredentialAccountScope');
    const homes = await serveAccountHomes({
        homes: [
            { key: 'studio', serverUrl: studioUrl, accountId: accounts.studio, accountMode: 'plain', currentAccount: true },
            { key: 'focused', serverUrl: 'https://focused-stickers.test', accountId: accounts.focused, accountMode: 'plain', currentAccount: true },
        ],
        route: async request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ features: {} }));
            }
            if (request.home === 'studio' && request.path === '/v1/community-index/listings/party-pack/versions/2') {
                return Response.json({ fetchedAt: 1, summary: { ...source, kind: 'asset', title,
                    assetPackMetadata: projectRegistryAssetPackListingV1(pack) }, payload: pack });
            }
            if (request.home === 'studio' && request.path === '/v1/community-index/assets/party-pack/versions/2/ship') {
                return new Response(Uint8Array.from(atob(pack.items[0].contentBase64), char => char.charCodeAt(0)), {
                    headers: { 'content-type': 'image/png' },
                });
            }
            const catalogResponse = request.home === 'studio' && await catalog.handle(request.path, { method: request.method, headers: request.headers });
            if (catalogResponse) return catalogResponse;
            return await (request.home === installedHome ? inventory : otherHome).handle(request.url.pathname + request.url.search,
                { method: request.method, headers: request.headers })
                ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method })
                ?? new Response(null, { status: 404 });
        },
    });
    cleanups.push(homes.dispose);
    const binding = await resolveServerCredentialAccountScope(homes.homes.studio!.id);
    if (binding.kind !== 'bound') throw new Error('Missing Studio viewer');
    const accountLifetime = captureServerCredentialAccountScopeLifetime(binding);
    const hosted = createHostedExpressionHandlers({ accountLifetime, isCurrent: () => true,
        readMediaContext: () => { throw new Error('A sticker does not use a GIF provider'); } });
    cleanups.push(hosted.dispose);
    const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio',
        placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
    const identity = { instanceId: 'sticker-instance', mountNonce: 'sticker-mount' };
    const context = {
        mount: { kind: 'destination', destination: { pluginId: surface.pluginId, localId: surface.contributionId }, container: 'rightPane' },
        target: { kind: 'app' }, accountEncryptionMode: 'plain', theme: SURFACE_CONTEXT_THEME_FIXTURE,
        platform: 'web', locale: 'en', direction: 'ltr', colorScheme: 'light', contrast: 'normal',
        textScale: 1, reducedMotion: false, screenReaderEnabled: false,
        safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 }, translations: {},
    } satisfies PluginUiHostApiSurfaceContextV1;
    const mount = (viewer?: typeof accountLifetime) => {
        const api = createPluginSurfaceActionHostApi({
            surfaceContext: surface,
            callerPageOrigin: { kind: 'account' },
            ...(viewer ? { accountLifetime: viewer, mountedHostApiHandlers: hosted.handlers } : {}),
            isCurrent: () => true,
        });
        cleanups.push(() => api.dispose?.());
        const bridge = createPluginHostedWebHostApiBridgeHandler({
            identity, surface, requestIdPrefix: 'studio-sticker',
            canonicalHostApi: { identity, surface: context, methods: viewer ? ['resolveExpression', 'openResource'] : ['openResource'],
                activity: { active: true } },
            handleRequest: (request, options) => api.handleRequest(request, {
                ...options, getHostedFrameBounds: async () => ({ x: 100, y: 200, width: 400, height: 300 }),
            }),
        });
        cleanups.push(bridge.dispose);
        let sequence = 0;
        const send = (kind: PluginHostedWebBridgeEnvelopeV1['kind'], payload: PluginHostedWebBridgeEnvelopeV1['payload']) =>
            bridge({ version: 1, identity, sequence: ++sequence, kind, payload });
        return {
            async ready() {
                await send('ready', { ready: true });
                await send('hostApi', { wireVersion: 1, identity, kind: 'negotiate', apiRange: PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1 });
                bridge.pushSurfaceContext(context, { active: true });
            },
            request(method: 'resolveExpression' | 'openResource', payload: PluginHostedWebBridgeEnvelopeV1['payload']) {
                return send('hostApi', { wireVersion: 1, identity, kind: 'request', requestId: String(sequence), method, payload });
            },
        };
    };
    const showModal = vi.fn((_config: ModalShowConfig) => 'sticker-callout');
    cleanups.push(Modal.registerProvider({ isRoot: true, showModal, updateCustomModalProps: () => {}, hideModal: () => {}, hideAllModals: () => {} }));
    const viewer = mount(accountLifetime);
    await viewer.ready();
    expect(getActiveServerSnapshot().serverId).toBe(homes.homes.focused!.id);
    const packId = legacy ? source.itemId : makeRegistryPublishedAssetPackIdV1(source);
    if (!packId) throw new Error('Missing published pack identity');
    const expression = { kind: 'pack_asset', packId, assetId: 'ship', version: '2', label: 'Ship it' };
    const privateExpression = { ...expression, packId: '7d858a53-4679-41b5-ade6-58ca8e9ae465' };
    await expect(viewer.request('resolveExpression', { expression, includePackAction: true })).resolves.toMatchObject({
        payload: { kind: 'result', result: { canOpenPack: true } },
    });
    if (legacy) {
        expect(homes.requests.some(request => request.home === 'studio'
            && request.path === '/v1/community-index/assets/party-pack/versions/2/ship')).toBe(true);
    }
    const privateResult = await viewer.request('resolveExpression', { expression: privateExpression, includePackAction: true });
    expect(privateResult).toMatchObject({ payload: { kind: 'result' } });
    expect(privateResult?.payload).toHaveProperty('result', { kind: 'unavailable' });
    const open = (packId: string) => ({ kind: 'expression_pack', packId, version: '2', anchor: {
        rect: { x: 20, y: 30, width: 60, height: 40 }, viewport: { width: 800, height: 600 },
    } });
    await viewer.request('openResource', open(privateExpression.packId));
    const guest = mount();
    await guest.ready();
    await guest.request('openResource', open(expression.packId));
    expect(showModal).not.toHaveBeenCalled();
    await expect(viewer.request('openResource', open(expression.packId))).resolves.toMatchObject({
        payload: { kind: 'result', result: null },
    });
    const config = showModal.mock.lastCall?.[0];
    if (config?.type !== 'custom') throw new Error('Expected the sticker pack callout');
    expect(config.chrome).toMatchObject({ anchor: {
        kind: 'rect', rect: { left: 110, top: 215, width: 30, height: 20 }, coordinateSpace: 'window',
    } });
    const onClose = vi.fn();
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    cleanups.push(() => alert.mockRestore());
    const screen = await renderScreen(React.createElement(config.component, { ...config.props, onClose }));
    const activeAtNavigation: string[] = [];
    pushRoute.mockImplementation(() => activeAtNavigation.push(getActiveServerSnapshot().serverId));
    await act(async () => vi.waitFor(() => expect(homes.requests.some(request =>
        request.home === 'studio' && request.path === '/v1/community-index/listings/party-pack/versions/2')).toBe(true)));
    expect(screen.findByTestId('hosted-expression-pack:title')?.props.children).toBe(title);
    expect(Boolean(screen.findByTestId(`hosted-expression-pack:${action}`))).toBe(true);
    await screen.pressByTestIdAsync(`hosted-expression-pack:${action}`);
    expect(onClose).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
        expect(alert).not.toHaveBeenCalled();
        expect(activeAtNavigation).toEqual([homes.homes.studio!.id]);
    });
    expect(pushRoute).toHaveBeenLastCalledWith(action === 'manage'
        ? buildPluginsHomeRoute('app', { view: 'installed', kind: 'asset' })
        : buildStoreListingRoute({ type: 'registryItem', kind: 'asset', ...source }));
    await act(async () => screen.unmount());
});
