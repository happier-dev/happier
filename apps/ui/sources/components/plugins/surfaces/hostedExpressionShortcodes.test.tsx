// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import {
    DiscussionPostResultV1Schema,
    DiscussionReadResultV1Schema,
    DiscussionReplyInputV1Schema,
} from '@happier-dev/protocol/discussions/actions';
import {
    PLUGIN_UI_HOST_API_VERSION_V1,
    PluginUiResolveExpressionResultV1Schema,
    PluginUiSuggestExpressionsResultV1Schema,
    type PluginUiHostApiRequestMethodV1,
    type PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui/client';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { SURFACE_CONTEXT_THEME_FIXTURE } from '@happier-dev/plugin-sdk/testing';

import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPricingWork, layerIdByName } from '../../../../../../packages/plugins/design/src/testkit/pricingWork';
import { mountDesignPageFixture } from '../../../../../../packages/plugins/design/src/testkit/mountDesignPageFixture';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

await initializeArtifactInventoryDemandHarness();
const { createPluginSurfaceHostApi } = await import('./createPluginSurfaceHostApi');
const { createHostedExpressionHandlers } = await import('./hostedExpressionHandlers');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');

it.each(['emoji', 'sticker'] as const)('uses the cold inventory to post a Studio %s shortcode and reopens its exact reply', async (itemType) => {
    const fixture = await createArtifactInventoryDemandHarness();
    const packId = itemType === 'emoji' ? '11111111-1111-4111-8111-000000030001' : '11111111-1111-4111-8111-000000030002';
    const label = 'docklaunch';
    const imageBytes = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGMQ2bKGJMQwqmFUw/DVAAAsZ3QQNLEpCgAAAABJRU5ErkJggg==';
    fixture.inventory.push(createPlainArtifactHttpFixture({
        id: packId, isDecrypted: true, title: 'Release pack',
        rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Release pack' },
        headerVersion: 1, bodyVersion: 2, seq: 1, createdAt: 1, updatedAt: 2,
        body: JSON.stringify({ kind: 'asset', version: '2', itemType, items: [
            { id: 'release-ship', label, mediaType: 'image/png', contentBase64: imageBytes },
        ] }),
    }, fixture.accountId));
    const host = document.createElement('main');
    host.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(host);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let lifetime = new AbortController();
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the Studio Account lifetime');
        const { serverId, accountId } = accountLifetime.scope;
        const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        const { handlers } = createHostedExpressionHandlers({ accountLifetime, isCurrent: () => !lifetime.signal.aborted,
            readMediaContext: () => ({ accountLifetime, readProjection: () => null }) });
        const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers, accountLifetime });
        let sequence = 0;
        const request = (method: PluginUiHostApiRequestMethodV1, payload: PluginUiJsonValueV1, signal?: AbortSignal) =>
            api.handleRequest({ version: 1, method, requestId: String(++sequence), surface, payload },
                { activeHostedWebUi: true, signal });
        const expressionHost: Pick<PluginUiHostApi, 'suggestExpressions' | 'resolveExpression' | 'version'> = {
            version: () => ({ apiVersion: PLUGIN_UI_HOST_API_VERSION_V1, wireVersion: 1, methods: api.installedMethods.filter((method) => method !== 'proposeAnswer') }),
            suggestExpressions: async (payload, options) => PluginUiSuggestExpressionsResultV1Schema.parse(
                await request('suggestExpressions', payload, options?.signal)),
            resolveExpression: async (payload, options) => PluginUiResolveExpressionResultV1Schema.parse(
                await request('resolveExpression', payload, options?.signal)),
        };
        const work = createPricingWork();
        const discussionId = 'studio-shortcode-thread';
        const ref = { serverId, artifactId: 'scratch' };
        const revision = { headerVersion: 1, bodyVersion: 1 };
        const frame = work.frames['pricing-page']!;
        const node = { v: 1, ref, baseRevision: revision, frameId: frame.frameId,
            nodeId: layerIdByName(work, frame.frameId, 'Start a Team'), frameRevision: frame.frameRevision } as const;
        const firstMessage: DiscussionOpenedMessageV1 = {
            id: 'first', seq: 1, discussionId, createdAt: 1, localId: null, authorAccountId: accountId,
            accountActor: null, producerV1: null, mentionedAccountIds: [],
            messageRef: { kind: 'discussion', discussion: { serverId, discussionId }, messageId: 'first' },
            content: { kind: 'canvas_node_comment', node, content: { v: 1, parts: [{ t: 'text', text: 'Looks good' }] } },
        };
        let reply: DiscussionOpenedMessageV1 | undefined;
        const messagePage = () => DiscussionReadResultV1Schema.parse({
            v: 1, serverId, discussionId, messageSeq: reply ? 2 : 1, hasMoreOlder: false, incomplete: false,
            messages: reply ? [firstMessage, reply] : [firstMessage],
        });
        // The Home Action boundary stores its input verbatim, so reopening reads what the real Studio composer sent.
        const executeAction = vi.fn(async (id: string, value: unknown) => {
            if (id === 'artifact.get') return { artifact: { artifactId: ref.artifactId, header: { kind: work.kind, title: 'Scratch' },
                body: JSON.stringify(work), revision, ownerAccountId: accountId, access: 'owner', seq: 1, createdAt: 1, updatedAt: 1 } };
            if (id === 'discussion.list') return { v: 1, serverId, nextCursor: null, incomplete: false, discussions: [{
                id: discussionId, ownerAccountId: accountId, encryptionMode: 'plain', title: 'Review',
                anchor: { kind: 'canvas', canvas: { ref, revision } }, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                creationLocalId: null, messageSeq: reply ? 2 : 1, lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0,
                recentAuthorAccountIds: [], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true,
                    restore: true, askAgent: true, sendToSession: true, manageAccess: true, leave: false },
                latestMessage: { id: 'first', seq: 1, localId: null, authorAccountId: accountId, accountActor: null,
                    producerV1: null, createdAt: 1 }, firstMessage,
            }] };
            if (id === 'discussion.read') return messagePage();
            if (id !== 'discussion.reply') throw new Error(id);
            const input = DiscussionReplyInputV1Schema.parse(value);
            reply = { ...firstMessage, id: 'reply', seq: 2, content: input.content,
                messageRef: { kind: 'discussion', discussion: { serverId, discussionId }, messageId: 'reply' } };
            return DiscussionPostResultV1Schema.parse({ v: 1, serverId, messageSeq: 2, message: reply });
        });
        const open = async () => {
            await act(async () => mountDesignPageFixture({ subPath: 'work/scratch', signal: lifetime.signal,
                surface: { mount: { kind: 'page' }, target: { kind: 'app' }, accountScope: accountLifetime.scope,
                    colorScheme: 'light', theme: SURFACE_CONTEXT_THEME_FIXTURE },
                hostApi: { ...expressionHost, executeAction, watchResource: async () => ({ dispose() {} }) },
            }));
            await act(async () => host.querySelector<HTMLButtonElement>('.dce-pin')!.click());
            const thread = host.querySelector<HTMLElement>('.dce-thread')!;
            expect(thread.textContent).toContain('Looks good');
            return thread;
        };
        const thread = await open();
        expect(fixture.bodyReads.flat()).not.toContain(packId);
        const commentMode = [...thread.querySelectorAll('button')].find(button => button.textContent === 'Comment on design');
        await act(async () => commentMode?.click());
        const field = thread.querySelector<HTMLTextAreaElement>('textarea')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Ready to deploy :dockl');
            field.setSelectionRange(field.value.length, field.value.length);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const option = await vi.waitFor(() => {
            const row = thread.querySelector<HTMLButtonElement>('[role="option"]');
            expect(row?.textContent?.trim()).toBe(':docklaunch:');
            return row!;
        }, { timeout: 30_000 });
        await act(async () => option.click());
        expect(field.value).toBe('Ready to deploy ');
        if (itemType === 'emoji') {
            expect(executeAction.mock.calls.map(([id]) => id)).not.toContain('discussion.reply');
            await act(async () => thread.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click());
        }
        await vi.waitFor(() => {
            expect(executeAction.mock.calls.map(([id]) => id)).toContain('discussion.reply');
        });
        expect(field.value).toBe(itemType === 'emoji' ? '' : 'Ready to deploy ');
        const input = DiscussionReplyInputV1Schema.parse(executeAction.mock.calls.find(([id]) => id === 'discussion.reply')?.[1]);
        expect(input.discussionId).toBe(discussionId);
        expect(input.content).toMatchObject({ kind: 'canvas_node_comment',
            content: { parts: [...(itemType === 'emoji' ? [{ t: 'text', text: 'Ready to deploy ' }] : []), { t: 'expression', attachment: {
                value: { kind: 'pack_asset', packId, assetId: 'release-ship', version: '2', label },
                presentation: { expressionItemType: itemType },
            } }] } });
        expect(reply?.id).toBe('reply');
        await act(async () => lifetime.abort());
        lifetime = new AbortController();
        const reopened = await open();
        await vi.waitFor(() => {
            expect(reopened.querySelector('.msg:last-child')?.textContent?.includes('Ready to deploy')).toBe(itemType === 'emoji');
            expect(reopened.querySelector<HTMLImageElement>('.msg:last-child img')?.src).toBe(`data:image/png;base64,${imageBytes}`);
        }, { timeout: 30_000 });
    } finally {
        await act(async () => lifetime.abort());
        host.remove();
        vi.unstubAllGlobals();
        await fixture.dispose();
    }
}, 120_000);
