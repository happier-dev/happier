import { afterEach, expect, it, vi } from 'vitest';
import { DiscussionDetailsResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { buildDiscussionMessageReactionsPathV1, MessageReactionMutationV1Schema } from '@happier-dev/protocol/expressions/reactionsV1';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';

import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { sync } from '@/sync/sync';
import { createPluginSurfaceHostApi } from './createPluginSurfaceHostApi';
import { createHostedExpressionHandlers } from './hostedExpressionHandlers';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach(cleanup => cleanup()));

it('adds an authenticated Studio reaction only from the active mounted page', async () => {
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
    const home = await serveAccountHomes({ homes: [{ key: 'studio', serverUrl: 'https://studio-reactions.test',
        accountId, currentAccount: true }], route: request => {
        if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({ features: { sharing: { session: { enabled: true } } } }));
        }
        if (request.path === memberPath) return Response.json(details);
        if (request.path === reactionPath && request.method === 'PUT') {
            const mutation = MessageReactionMutationV1Schema.parse(request.body);
            if (mutation.operation !== 'add' || request.accountId !== accountId) return new Response(null, { status: 403 });
            return Response.json({ facts: [{ actorId: accountId, targetKind: 'discussion_message', targetId: messageId,
                equalityToken: mutation.equalityToken, encryptedPayload: mutation.encryptedPayload }] });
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
        const request = { version: 1, requestId: 'studio-reaction', surface, method: 'mutateDiscussionReaction',
            payload: { discussionId, messageId, change: { operation: 'add', reaction } } } satisfies PluginUiHostApiRequestEnvelopeV1;
        expect(await api.handleRequest(request)).toMatchObject({ code: 'inactive_surface' });
        expect(home.requests.filter(row => row.path === reactionPath)).toHaveLength(0);
        const result = await api.handleRequest(request, { activeHostedWebUi: true });
        expect(home.httpRequests.filter(row => row.path === reactionPath).map(({ method, accountId }) => ({ method, accountId })))
            .toEqual([{ method: 'PUT', accountId }]);
        expect(result).toMatchObject({ ok: true,
            reactions: [{ actorId: accountId, reaction }] });
    } finally { retireActiveServerAccountScopeLifetime(); await home.dispose(); }
});

it('resolves a posted Studio GIF only with the mounted Home consent and provider admission', async () => {
    const media = createGifMediaSourceFixture();
    cleanups.push(media.cleanup);
    const scope = { serverId: media.serverId, accountId: 'studio-viewer' };
    const exact: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const other: ServerAccountScopeLifetime = { ...exact, scope: { ...scope, accountId: 'different-viewer' } };
    saveAccountSettings(scope, { ...settingsDefaults, askBeforeLoadingExternalGifs: true }, 1);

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
    expect(await resolve(false)).toEqual({ kind: 'consent_required' });
    expect(media.execute).not.toHaveBeenCalled();
    expect(await resolve(true)).toEqual({ kind: 'linked_gif', url: 'https://media.example/party-parrot.gif',
        alt: 'Party parrot', attribution: 'Gifly' });
    media.publishBuiltInContentServices(false);
    expect(await resolve(true)).toEqual({ kind: 'unavailable' });
    expect(media.execute).toHaveBeenCalledTimes(1);
});
