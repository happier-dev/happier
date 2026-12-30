import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { buildStoreListingRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('expo-router', async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: navigation }).module,
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
// The Popover's placement is its own owner's concern; here it renders inline so the callout's contents are reachable.
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key) => key,
  }),
);

const { ComposerAttachmentFallbackRow } =
  await import('./ComposerAttachmentFallbackRow');
const { ComposerExpressionRow } = await import('./ComposerExpressionRow');
const { resolveMessageComposerAttachments, resolveMessageComposerExpressions } =
  await import('./messageComposerAttachments');

afterEach(() => standardCleanup());

// Committed Session metadata as the composer persists it: a sticker and a GIF sent as expressions,
// beside a plugin attachment whose value must never be read.
const persistedMeta = JSON.stringify({
  happierStructuredInputV1: {
    v: 1,
    composerAttachments: [
      {
        v: 1,
        instanceId: 'sticker',
        attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
        key: 'pack:ship-it',
        value: {
          kind: 'pack_asset',
          packId: 'happier-crew',
          assetId: 'ship-it',
          version: '1.0.0',
          label: 'ship-it',
        },
        presentation: { label: 'ship-it', typeLabel: 'Sticker' },
      },
      {
        v: 1,
        instanceId: 'gif',
        attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1,
        key: 'gif:thumbs',
        value: {
          kind: 'linked_gif',
          providerId: 'klipy',
          vendorId: 'thumbs',
          label: 'Thumbs up',
          attribution: 'Klipy',
        },
        presentation: { label: 'Thumbs up', typeLabel: 'GIF' },
      },
      {
        v: 1,
        instanceId: 'review',
        attachment: { pluginId: 'com.acme.review', localId: 'review' },
        key: 'review-42',
        value: { reviewId: '42', apiToken: 'secret-token' },
        presentation: { label: 'Review #42', typeLabel: 'Review comment' },
      },
    ],
  },
});

describe('committed Session expression presentation', () => {
  it('names a posted public sticker\'s pack and opens its exact Store listing only from Get pack', async () => {
    navigation.push.mockClear();
    const { serveAccountHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
    const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
    const home = await serveAccountHomes({
      homes: [{ key: 'transcript', serverUrl: 'https://transcript-sticker.test', accountId: 'sticker-reader', accountMode: 'plain', currentAccount: true }],
      route: () => new Response(null, { status: 404 }),
    });
    onTestFinished(home.dispose);
    const serverId = home.homes.transcript!.id;
    expect((await resolveServerCredentialAccountScope(serverId)).kind).toBe('bound');
    const meta = JSON.parse(persistedMeta);
    const [sticker] = meta.happierStructuredInputV1.composerAttachments;
    sticker.value.packId = 'community:configured/crew-stickers';
    meta.happierStructuredInputV1.composerAttachments.push({
      ...sticker,
      instanceId: 'emoji',
      key: 'pack:wave',
      value: { ...sticker.value, packId: 'community:configured/crew-emoji', assetId: 'wave', label: 'wave' },
      presentation: { label: 'wave', typeLabel: 'Emoji', expressionItemType: 'emoji' },
    });
    const screen = await renderScreen(
      <ComposerExpressionRow
        sessionId="session-1"
        serverId={serverId}
        messageId="m1"
        expressions={resolveMessageComposerExpressions(meta)}
      />,
    );
    expect(screen.findByTestId('transcript-composer-expression:m1:sticker:pack')).toBeNull();
    expect(screen.findByTestId('transcript-composer-expression:m1:emoji')).not.toBeNull();
    expect(screen.getTextContent()).toContain(':wave:');
    expect(screen.findAll(node => node.props.testID === 'transcript-composer-expression:m1:emoji'
      && node.props.accessibilityRole === 'button')).toHaveLength(0);

    await screen.pressByTestIdAsync('transcript-composer-expression:m1:sticker');

    // Pressing the sticker opens the pack callout; it never leaves the transcript by itself.
    expect(navigation.push).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(screen.findByTestId('transcript-composer-expression:m1:sticker:pack:get')).not.toBeNull());

    await screen.pressByTestIdAsync('transcript-composer-expression:m1:sticker:pack:get');

    await vi.waitFor(() => expect(navigation.push).toHaveBeenCalledWith(buildStoreListingRoute({
      type: 'registryItem',
      kind: 'asset',
      sourceId: 'community:configured',
      itemId: 'crew-stickers',
      version: '1.0.0',
    })));
    expect(screen.findByTestId('transcript-composer-expression:m1:sticker:pack')).toBeNull();
  });

  it('draws posted expressions through the core expression owners and leaves plugin attachments on the flat fallback', async () => {
    const meta = JSON.parse(persistedMeta);
    const screen = await renderScreen(
      <>
        <ComposerAttachmentFallbackRow
          messageId="m1"
          attachments={resolveMessageComposerAttachments(meta)}
        />
        <ComposerExpressionRow
          sessionId="session-1"
          serverId="srv_home"
          messageId="m1"
          expressions={resolveMessageComposerExpressions(meta)}
        />
      </>,
    );
    await flushHookEffects();

    // The GIF is the media-source owner's frame: with no admitted source it says so and fetches nothing.
    const gif = screen.findByTestId('transcript-composer-expression:m1:gif');
    expect(gif).not.toBeNull();
    expect(screen.getTextContent()).toContain(
      'agentInput.expressions.gifUnavailable',
    );
    // The sticker keeps its authored :label: until its exact member opens; it is not a generic pill.
    expect(
      screen.findByTestId('transcript-composer-expression:m1:sticker'),
    ).not.toBeNull();
    expect(screen.getTextContent()).toContain(':ship-it:');
    expect(
      screen.findByTestId('transcript-composer-attachment:m1:sticker'),
    ).toBeNull();
    expect(
      screen.findByTestId('transcript-composer-attachment:m1:gif'),
    ).toBeNull();
    // The plugin attachment still replays from its immutable presentation, without its value.
    expect(
      screen.findByTestId('transcript-composer-attachment:m1:review'),
    ).not.toBeNull();
    expect(screen.getTextContent()).toContain('Review #42');
    expect(screen.getTextContent()).not.toContain('secret-token');
  });
});
