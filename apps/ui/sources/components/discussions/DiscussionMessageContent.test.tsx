import * as React from 'react';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/triage-protocol/v1';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { buildMentionRefV1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';

import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { t } from '@/text';
import { act, renderScreen } from '@/dev/testkit';
import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { resolvePublicPackAssetStoreReference } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import type { MarkdownInlineReferences } from '@/components/markdown/MarkdownView';

const routerPushSpy = vi.fn();
let capturedInlineReferences: MarkdownInlineReferences | undefined;

vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
    useRouter: () => ({ push: routerPushSpy }),
}));

vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: (props: { inlineReferences?: MarkdownInlineReferences; markdown: string; testID?: string }) => {
        capturedInlineReferences = props.inlineReferences;
        return React.createElement('MarkdownView', { testID: props.testID, markdown: props.markdown });
    },
}));

// Placement belongs to the Popover owner; inline here so the pack callout's contents are reachable.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

vi.mock('@/components/expressions/LinkedGifView', () => ({
    LinkedGifView: (props: { testID?: string }) => React.createElement('LinkedGifView', { testID: props.testID }),
}));

import { DiscussionMessageContent } from './DiscussionMessageContent';

describe('DiscussionMessageContent public sticker pack tap (E-C7)', () => {
    beforeEach(() => {
        routerPushSpy.mockReset();
        capturedInlineReferences = undefined;
    });

    it('keeps the posted title, words and edition links without a Task link when the reader lacks Task access', async () => {
        const copies = [
            { artifactId: '11111111-1111-4111-8111-111111112933', title: 'Delivery prices' },
            { artifactId: '11111111-1111-4111-8111-111111112934', title: 'Delivery regions' },
        ];
        const screen = await renderScreen(<DiscussionMessageContent
            serverId="srv-1"
            resolveTaskSource={() => null}
            onOpenTaskSource={routerPushSpy}
            message={{
                id: 'returned-task',
                producerV1: { v: 1, kind: 'agent', sessionId: 'worker' },
                content: { v: 1, parts: [
                    { t: 'triage_entry', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-id', 'task-owner') } },
                    { t: 'text', text: '[Task title at finish](https://example.test/task)' },
                    { t: 'text', text: '\n\nThe returned words.' },
                    ...copies.map(({ artifactId, title }) => ({ t: 'reference' as const, reference: {
                        kind: 'happier.artifactEdition', ref: buildMentionRefV1('artifact-edition', `${artifactId}/1`),
                        token: title, label: title,
                    } })),
                ] },
            }}
        />);
        const markdown = screen.findByTestId('session-discussion-message-content-returned-task')?.props.markdown;
        expect(screen.findByTestId('session-discussion-message-content-returned-task-task-title')?.props.children)
            .toBe('[Task title at finish](https://example.test/task)');
        expect(markdown).not.toContain('example.test');
        expect(markdown).toContain('The returned words.');
        expect(capturedInlineReferences).toBeUndefined();
        expect(routerPushSpy).not.toHaveBeenCalled();
        for (const [index, copy] of copies.entries()) {
            expect(screen.getTextContent()).toContain(copy.title);
            const testId = 'session-discussion-message-content-returned-task-returned' + (index === 0 ? '' : `-${index}`);
            await screen.pressByTestIdAsync(testId);
            expect(routerPushSpy).toHaveBeenLastCalledWith(artifactViewRoute(copy.artifactId, { serverId: 'srv-1', bodyVersion: 1 }));
        }
    });

    it('classifies public community pack refs and rejects private Artifact UUID packs', () => {
        expect(resolvePublicPackAssetStoreReference({
            kind: 'pack_asset',
            packId: 'party-pack',
            assetId: 'ship',
            version: '2',
            label: 'Ship it',
        })).toEqual({
            type: 'registryItem',
            kind: 'asset',
            sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
            itemId: 'party-pack',
            version: '2',
        });

        expect(resolvePublicPackAssetStoreReference({
            kind: 'pack_asset',
            packId: '11111111-1111-4111-8111-111111111111',
            assetId: 'secret-wave',
            version: '3',
            label: 'Secret wave',
        })).toBeNull();
    });

    it.each([
        { packId: 'party-pack', sourceId: HAPPIER_COMMUNITY_SOURCE_ID },
        { packId: 'community:configured/party-pack', sourceId: 'community:configured' },
    ])('names the pack of a posted sticker from $packId and opens its exact Store listing from Get pack', async ({ packId, sourceId }) => {
        const screen = await renderScreen(
            <DiscussionMessageContent
                serverId="srv-1"
                message={{
                    id: 'msg-public',
                    content: {
                        v: 1,
                        parts: [
                            {
                                t: 'expression',
                                attachment: {
                                    v: 1,
                                    instanceId: 'expr-public-1',
                                    attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
                                    key: 'pack:party-pack:2:ship',
                                    value: {
                                        kind: 'pack_asset',
                                        packId,
                                        assetId: 'ship',
                                        version: '2',
                                        label: 'Ship it',
                                    },
                                    presentation: { label: 'Ship it', typeLabel: 'Sticker' },
                                },
                            },
                        ],
                    },
                }}
            />,
        );

        expect(capturedInlineReferences?.onPress).toBeTypeOf('function');
        await act(async () => { capturedInlineReferences?.onPress?.('expression:0'); });

        // The sticker opens its pack callout in place; only Get pack leaves for the Store.
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('session-discussion-message-content-msg-public-pack')).not.toBeNull();
        await screen.pressByTestIdAsync('session-discussion-message-content-msg-public-pack:get');

        expect(routerPushSpy).toHaveBeenCalledTimes(1);
        expect(routerPushSpy).toHaveBeenCalledWith(
            buildStoreListingRoute({
                type: 'registryItem',
                kind: 'asset',
                sourceId,
                itemId: 'party-pack',
                version: '2',
            }),
        );
    });


    it('opens the Store on the Account that owns the posted sticker', async () => {
        const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const home = await serveAccountHomes({
            homes: [
                { key: 'posted', serverUrl: 'https://sticker-posted.test', accountId: 'sticker-author', accountMode: 'plain', currentAccount: true },
                { key: 'focused', serverUrl: 'https://sticker-focused.test', accountId: 'other-person', accountMode: 'plain', currentAccount: true },
            ],
            route: () => new Response(null, { status: 404 }),
        });
        onTestFinished(home.dispose);
        const binding = await resolveServerCredentialAccountScope(home.homes.posted!.id);
        if (binding.kind !== 'bound') throw new Error('Expected posted Account binding');
        const lifetime = captureServerCredentialAccountScopeLifetime(binding);
        const sticker = { kind: 'pack_asset' as const, packId: 'party-pack', assetId: 'ship', version: '2', label: 'Ship it' };
        const screen = await renderScreen(<DiscussionMessageContent serverId={home.homes.posted!.id}
            accountLifetime={lifetime} message={{ id: 'other-home', content: { v: 1, parts: [{ t: 'expression', attachment: {
                v: 1, instanceId: 'expr-posted', attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
                key: 'pack:party-pack:2:ship', value: sticker, presentation: { label: 'Ship it', typeLabel: 'Sticker' },
            } }] } }} />);
        const activeAtNavigation: string[] = [];
        routerPushSpy.mockImplementation(() => activeAtNavigation.push(getActiveServerSnapshot().serverId));
        expect(getActiveServerSnapshot().serverId).toBe(home.homes.focused!.id);
        await act(async () => { capturedInlineReferences?.onPress?.('expression:0'); });
        await screen.pressByTestIdAsync('session-discussion-message-content-other-home-pack:get');
        await vi.waitFor(() => expect(activeAtNavigation).toEqual([home.homes.posted!.id]));
    });

    it('does not route a private Artifact pack sticker to a public Store listing', async () => {
        const screen = await renderScreen(
            <DiscussionMessageContent
                serverId="srv-1"
                message={{
                    id: 'msg-private',
                    content: {
                        v: 1,
                        parts: [
                            {
                                t: 'expression',
                                attachment: {
                                    v: 1,
                                    instanceId: 'expr-private-1',
                                    attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
                                    key: 'pack:11111111-1111-4111-8111-111111111111:3:secret-wave',
                                    value: {
                                        kind: 'pack_asset',
                                        packId: '11111111-1111-4111-8111-111111111111',
                                        assetId: 'secret-wave',
                                        version: '3',
                                        label: 'Secret wave',
                                    },
                                    presentation: { label: 'Secret wave', typeLabel: 'Sticker' },
                                },
                            },
                        ],
                    },
                }}
            />,
        );

        expect(capturedInlineReferences?.onPress).toBeTypeOf('function');
        await act(async () => { capturedInlineReferences?.onPress?.('expression:0'); });

        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('session-discussion-message-content-msg-private-pack')).toBeNull();
    });

    it('draws a sticker and a GIF sent on their own as pictures in a thread, not as chips in the text', async () => {
        const part = (instanceId: string, value: Record<string, string>, typeLabel: string) => ({
            t: 'expression' as const,
            attachment: { v: 1 as const, instanceId, attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
                key: instanceId, value, presentation: { label: value.label!, typeLabel } },
        });
        const id = 'session-discussion-message-content-msg-thread';
        const screen = await renderScreen(
            <DiscussionMessageContent serverId="srv-1" profile="transcript" message={{ id: 'msg-thread', content: { v: 1, parts: [
                part('sticker', { kind: 'pack_asset', packId: 'community:configured/party-pack', assetId: 'ship', version: '2', label: 'Ship it' }, 'Sticker'),
                part('gif', { kind: 'linked_gif', providerId: 'klipy', vendorId: 'thumbs', label: 'Thumbs up', attribution: 'Klipy' }, 'GIF'),
            ] } }} />,
        );

        // Neither carries a file, and neither leaves a text row behind.
        expect(screen.findByTestId(id)).toBeNull();
        expect(screen.findByTestId(`${id}-expression-1`)).not.toBeNull();
        await screen.pressByTestIdAsync(`${id}-expression-0`);
        await screen.pressByTestIdAsync(`${id}-expression-0:pack:get`);
        expect(routerPushSpy).toHaveBeenCalledWith(buildStoreListingRoute({
            type: 'registryItem', kind: 'asset', sourceId: 'community:configured', itemId: 'party-pack', version: '2',
        }));
    });
});

it('draws a version returned to a Task under its sentence, and opens exactly that version', async () => {
    routerPushSpy.mockReset();
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const screen = await renderScreen(<DiscussionMessageContent serverId="srv-1" message={{ id: 'returned', content: { v: 1, parts: [
        { t: 'text', text: 'The drop starts on step two.' },
        { t: 'reference', reference: { kind: 'happier.artifactEdition', ref: buildMentionRefV1('artifact-edition', `${artifactId}/1`),
            token: 'Checkout report', label: 'Checkout report' } },
    ] } }} />);
    // The version is a row of its own; the sentence doesn't repeat its name.
    expect(screen.find(node => String(node.type) === 'MarkdownView').props.markdown.trim()).toBe('The drop starts on step two.');
    expect(screen.getTextContent()).toContain('Checkout report');
    expect(screen.getTextContent()).toContain(t('sessionWork.cameBack.toTask.reported'));
    await screen.pressByTestIdAsync('session-discussion-message-content-returned-returned');
    expect(routerPushSpy).toHaveBeenCalledWith(artifactViewRoute(artifactId, { serverId: 'srv-1', bodyVersion: 1 }));
});

it('says nothing about a report or a review where somebody posted a version by itself', async () => {
    const screen = await renderScreen(<DiscussionMessageContent serverId="srv-1" message={{ id: 'snapshot', content: { v: 1, parts: [
        { t: 'reference', reference: { kind: 'happier.artifactEdition',
            ref: buildMentionRefV1('artifact-edition', '11111111-1111-4111-8111-111111111111/1'), token: 'Stock list', label: 'Stock list, Wednesday, December 30' } },
    ] } }} />);
    expect(screen.getTextContent()).toContain('Stock list, Wednesday, December 30');
    expect(screen.getTextContent()).not.toContain(t('sessionWork.cameBack.toTask.reported'));
});
