import * as React from 'react';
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
});
