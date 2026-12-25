import { afterEach, expect, it, vi } from 'vitest';
import { DiscussionDetailsResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { buildDiscussionMessageReactionsPathV1, MessageReactionMutationV1Schema, type MessageReactionChangeV1, type ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginHostedWebBridgeEnvelopeV1, PluginUiHostApiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';

import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { Modal } from '@/modal';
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

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()));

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
            target: { kind: 'app' },
            platform: 'web', locale: 'en', direction: 'ltr', colorScheme: 'light', contrast: 'normal',
            textScale: 1, reducedMotion: false, screenReaderEnabled: false,
            safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 }, translations: {},
        } satisfies PluginUiHostApiSurfaceContextV1;
        const methods = ['mutateDiscussionReaction', 'openExpressionPicker'] as const;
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
        const pick = (requestId: string) => send('hostApi', {
            wireVersion: 1, identity, kind: 'request', requestId, method: 'openExpressionPicker',
            payload: null,
        });
        const showModal = vi.fn(() => 'studio-picker');
        cleanups.push(Modal.registerProvider({ isRoot: true, showModal, hideModal: () => {}, hideAllModals: () => {} }));
        await send('ready', { ready: true });
        await expect(send('hostApi', { wireVersion: 1, identity, kind: 'negotiate', apiRange: PLUGIN_UI_HOST_API_COMPATIBLE_RANGE_V1 }))
            .resolves.toMatchObject({ payload: { kind: 'negotiated', methods: expect.arrayContaining([...methods]) } });
        const inactive = { payload: { kind: 'error', error: { code: 'inactive_surface' } } };
        await expect(mutate('inactive-reaction')).resolves.toMatchObject(inactive);
        await expect(pick('inactive-picker')).resolves.toMatchObject(inactive);
        expect(home.requests.filter(row => row.path === reactionPath)).toHaveLength(0);
        expect(showModal).not.toHaveBeenCalled();

        const summary = createPluginDiscussionHostReadStore({ lifetime }).getEntry({ hostRead: 'discussion.get', input: { discussionId } });
        await expect(readPluginResourceStoreSnapshot(summary)).resolves.toMatchObject({ value: expect.anything() });
        const beforeReactions = home.httpRequests.length;
        bridge.pushSurfaceContext(context, { active: true });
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
    expect(await resolve(false)).toMatchObject({ kind: 'linked_gif', url: 'https://media.example/party-parrot.gif' });
    expect(media.execute).toHaveBeenCalledTimes(1);
    media.execute.mockClear();

    saveAccountSettings(scope, preference, 1);
    expect(await resolve(false)).toEqual({ kind: 'consent_required' });
    expect(media.execute).not.toHaveBeenCalled();
    expect(await resolve(true)).toEqual({ kind: 'linked_gif', url: 'https://media.example/party-parrot.gif',
        alt: 'Party parrot', attribution: 'Gifly' });
    media.publishBuiltInContentServices(false);
    expect(await resolve(true)).toEqual({ kind: 'unavailable' });
    expect(media.execute).toHaveBeenCalledTimes(1);
});
