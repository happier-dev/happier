import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OpenedMessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Platform: {
      OS: 'web',
      select: (values: Record<string, unknown>) => values.web ?? values.default,
    },
  });
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});

const notices = vi.hoisted(() => [] as unknown[]);
vi.mock(
  '@/components/sessions/presentation/presentationNotices',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    publishPresentationNotice: (notice: unknown) => {
      notices.push(notice);
    },
  }),
);

const token = (seed: string) => `${seed.repeat(42).slice(0, 42)}A`;
const reactions: OpenedMessageReactionV1[] = [
  {
    actorId: 'me',
    reaction: { kind: 'unicode', emoji: '👍' },
    equalityToken: token('a'),
  },
  {
    actorId: 'sam',
    reaction: { kind: 'unicode', emoji: '👍' },
    equalityToken: token('b'),
  },
  {
    actorId: 'ari',
    reaction: { kind: 'unicode', emoji: '🚀' },
    equalityToken: token('c'),
  },
  // A private Team pack emoji the reader cannot open stays its label (Owner Q1).
  {
    actorId: 'ari',
    reaction: {
      kind: 'pack_asset',
      packId: 'team-pack',
      assetId: 'ship',
      version: '1',
      label: 'acme-ship-it',
    },
    equalityToken: token('d'),
  },
];

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const pill = (screen: Screen, key: string) =>
  screen.findByTestId(`reactions:pill:${key}`);
const pressed = (screen: Screen, key: string) =>
  pill(screen, key)?.props['aria-pressed'];
const count = (screen: Screen, key: string) =>
  pill(screen, key)?.props.accessibilityValue?.text;

async function renderReactions(
  mutate: (change: unknown) => Promise<{ kind: string }>,
) {
  const { MessageReactions } = await import('./MessageReactions');
  return renderScreen(
    <MessageReactions
      testID="reactions"
      messageId="m1"
      reactions={reactions}
      viewerAccountId="me"
      mutate={mutate}
    />,
  );
}

describe('MessageReactions', () => {
  // The shared presentation package is large; load it once outside the per-test budget.
  beforeAll(async () => {
    await import('./MessageReactions');
  }, 180_000);
  afterEach(() => {
    notices.length = 0;
    standardCleanup();
  });

  it('draws one pill per expression, marks the viewer pill pressed, and shows a pack emoji outsider label', async () => {
    const screen = await renderReactions(async () => ({ kind: 'succeeded' }));
    expect(pressed(screen, 'unicode:👍')).toBe(true);
    expect(count(screen, 'unicode:👍')).toBe('2');
    expect(pressed(screen, 'unicode:🚀')).toBe(false);
    expect(screen.getTextContent()).toContain(':acme-ship-it:');
  });

  it('withdraws the viewer reaction at once, then settles it from the owner', async () => {
    const answer = createDeferred<{ kind: string }>();
    const mutate = vi.fn((_change: unknown) => answer.promise);
    const screen = await renderReactions(mutate);
    await act(async () => {
      void pill(screen, 'unicode:👍')?.props.onPress();
    });
    expect(mutate).toHaveBeenCalledExactlyOnceWith({
      operation: 'remove',
      equalityToken: token('a'),
    });
    expect(pressed(screen, 'unicode:👍')).toBe(false);
    expect(count(screen, 'unicode:👍')).toBe('1');
    await act(async () => {
      answer.resolve({ kind: 'succeeded' });
      await answer.promise;
    });
    expect(notices).toEqual([]);
  });

  it('adds to another pill and restores it with one notice when the owner refuses', async () => {
    const mutate = vi.fn(async (_change: unknown) => ({ kind: 'failed' }));
    const screen = await renderReactions(mutate);
    await act(async () => {
      await pill(screen, 'unicode:🚀')?.props.onPress();
    });
    expect(mutate).toHaveBeenCalledExactlyOnceWith({
      operation: 'add',
      reaction: { kind: 'unicode', emoji: '🚀' },
    });
    expect(pressed(screen, 'unicode:🚀')).toBe(false);
    expect(notices).toEqual([
      expect.objectContaining({
        severity: 'error',
        message: 'committedMessageActions.reactionFailed',
      }),
    ]);
  });

  it.each([
    ['discussion_content_unavailable', 'common.unavailable'],
    ['session_content_unavailable', 'session.access.unavailable'],
  ])('shows the existing unavailable label for %s when a reaction is refused', async (errorCode, message) => {
    const screen = await renderReactions(async () => ({ kind: 'failed', errorCode }));
    await act(async () => {
      await pill(screen, 'unicode:🚀')?.props.onPress();
    });
    expect(pressed(screen, 'unicode:🚀')).toBe(false);
    expect(notices).toEqual([expect.objectContaining({ severity: 'error', code: errorCode, message })]);
  });

  it('renders an authorized custom-emoji glyph payload when resolved and falls back to label otherwise (E-R-04)', async () => {
    const { MessageReactions } = await import('./MessageReactions');
    const screen = await renderScreen(
      <MessageReactions
        testID="reactions"
        messageId="m1"
        reactions={reactions}
        viewerAccountId="me"
        mutate={async () => ({ kind: 'succeeded' })}
        resolveAssetUri={(reaction) =>
          reaction.packId === 'team-pack' && reaction.assetId === 'ship'
            ? 'data:image/png;base64,iVBORw0KGgo='
            : null
        }
      />,
    );
    const { messageReactionKey } = await import('./messageReactionSummary');
    const customPill = pill(
      screen,
      messageReactionKey({
        kind: 'pack_asset',
        packId: 'team-pack',
        assetId: 'ship',
        version: '1',
        label: 'acme-ship-it',
      }),
    );
    expect(customPill).toBeTruthy();
    const image = customPill?.findAll(
      (node) => typeof node.type === 'string' && node.props.accessibilityRole === 'image'
        && node.props.source?.uri === 'data:image/png;base64,iVBORw0KGgo=',
    );
    expect(image?.length).toBe(1);
    const imageStyle = StyleSheet.flatten(image?.[0]?.props.style);
    expect(imageStyle).toMatchObject({ width: 18, height: 18 });
    expect(imageStyle?.opacity).not.toBe(0);
    expect(screen.getTextContent()).not.toContain(':acme-ship-it:');
  });

  it('passes through distinct typed failure causes and preserves uncertainty instead of collapsing to one generic notice (E-R-05)', async () => {
    const mutate = vi
      .fn<
        (change: unknown) => Promise<{ kind: string; errorCode?: string; message?: string }>
      >()
      .mockResolvedValueOnce({ kind: 'failed', errorCode: 'discussion_content_unavailable' })
      .mockResolvedValueOnce({ kind: 'failed', errorCode: 'outcome_unknown' })
      .mockResolvedValueOnce({ kind: 'failed', errorCode: 'canceled' });
    const screen = await renderReactions(mutate);
    await act(async () => {
      await pill(screen, 'unicode:🚀')?.props.onPress();
    });
    await act(async () => {
      await pill(screen, 'unicode:🚀')?.props.onPress();
    });
    await act(async () => {
      await pill(screen, 'unicode:🚀')?.props.onPress();
    });
    expect(notices).toHaveLength(2);
    expect(notices[0]).toMatchObject({
      severity: 'error',
      code: 'discussion_content_unavailable',
    });
    expect(notices[1]).toMatchObject({
      severity: 'warning',
      code: 'outcome_unknown',
    });
    expect((notices[0] as { message: string }).message).not.toBe(
      (notices[1] as { message: string }).message,
    );
  });
});
