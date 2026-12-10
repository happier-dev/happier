import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import renderer, { act } from 'react-test-renderer';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Session } from '@/sync/domains/state/storageTypes';

import {
  SessionBotRowHoverCard,
  type SessionBotRowHoverFacts,
} from './SessionBotRowHoverCard';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).installTextModuleMock({
    translate: (key, params) =>
      params?.count != null ? `${key}:${params.count}` : key,
  })(),
);

// Overlay boundaries: the Popover portal and the floating surface render their content in place.
vi.mock('@/components/ui/popover', async () => ({
  ...(await import('@/components/ui/popover/modalAwareFloatingPopoverPortalOptions')),
  Popover: (props: any) =>
    React.createElement(
      'Popover',
      props,
      props.open
        ? typeof props.children === 'function'
          ? props.children({ maxHeight: 480, maxWidth: 320 })
          : props.children
        : null,
    ),
}));
vi.mock('@/components/ui/overlays/FloatingOverlay', () => ({
  FloatingOverlay: (
    props: Record<string, unknown> & { children?: React.ReactNode },
  ) => React.createElement('FloatingOverlay', props, props.children),
}));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).installReactNativeWebMock({
    View: (props: Record<string, unknown> & { children?: React.ReactNode }) =>
      React.createElement('View', props, props.children),
    Pressable: (
      props: Record<string, unknown> & { children?: React.ReactNode },
    ) => React.createElement('Pressable', props, props.children),
  })(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).installUnistylesMock()(),
);

const NOW = Date.now();
const QUESTION = 'Who gets 0.3.0-rc.2 (build 412) on TestFlight?';

function botFacts(): SessionBotRowHoverFacts {
  const session = createSessionFixture({
    id: 'bot-rc',
    active: true,
    metadata: {
      path: '/src/happier',
      host: 'mac.local',
      homeDir: '/Users/lee',
      machineId: 'machine-1',
      name: 'Release captain',
      flavor: 'claude',
    },
    managedSessions: {
      total: 6,
      working: 2,
      needsYou: 2,
      stalled: 0,
      finished: 2,
      attentionPrimary: null,
    },
  } as Partial<Session>);
  return {
    session,
    serverId: null,
    name: 'Release captain',
    awareness: {
      nowLine: 'Store screenshots',
      nowLineKind: 'task',
    } as SessionBotRowHoverFacts['awareness'],
    request: {
      id: 'ask-testflight',
      kind: 'user_action',
      tool: 'AskUserQuestion',
      arguments: {
        questions: [
          {
            header: 'TestFlight group',
            question: QUESTION,
            multiSelect: false,
            options: [
              { label: 'All 38 testers', description: 'Everyone tonight.' },
              { label: 'Internal team only', description: '6 people.' },
            ],
          },
        ],
      },
      createdAt: NOW - 2 * 60_000,
    },
  };
}

function textOf(node: renderer.ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

describe('SessionBotRowHoverCard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('previews the Bot after the pointer rests on its row, stays while the pointer moves onto it, and closes when it leaves', async () => {
    const onOpen = vi.fn();
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(
        <SessionBotRowHoverCard
          facts={botFacts()}
          onOpen={onOpen}
          testID="bot-hover"
        >
          <React.Fragment>row</React.Fragment>
        </SessionBotRowHoverCard>,
      );
    });
    const trigger = tree!.root.findAll(
      (node) => typeof node.props.onPointerEnter === 'function',
    )[0]!;
    const card = () =>
      tree!.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'bot-hover:card');

    // Passing over the row opens nothing; resting on it opens the preview.
    await act(async () => {
      trigger.props.onPointerEnter();
    });
    expect(card()).toHaveLength(0);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(card()).toHaveLength(1);
    const body = textOf(card()[0]!);
    expect(body).toContain('Release captain');
    expect(body).toContain('TestFlight group');
    expect(body).toContain(QUESTION);
    expect(body).toContain('Store screenshots');
    expect(body).toContain('sessionWork.strip.needsYou:2');
    expect(body).toContain('sessionWork.strip.stillWorking:2');

    // The pointer leaving the row for the card keeps it open (no flicker on the way over).
    await act(async () => {
      trigger.props.onPointerLeave();
      card()[0]!.props.onPointerEnter();
    });
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(card()).toHaveLength(1);

    // Open opens the Session and the preview gives way.
    await act(async () => {
      tree!.root.findByProps({ testID: 'bot-hover:open' }).props.onPress();
    });
    expect(onOpen).toHaveBeenCalledOnce();
    expect(card()).toHaveLength(0);

    // Resting again and leaving for good closes it after the leave grace.
    await act(async () => {
      trigger.props.onPointerEnter();
    });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(card()).toHaveLength(1);
    await act(async () => {
      trigger.props.onPointerLeave();
    });
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(card()).toHaveLength(0);
    await act(async () => tree?.unmount());
  });

  it('gives way when the row itself is pressed', async () => {
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
      tree = renderer.create(
        <SessionBotRowHoverCard
          facts={botFacts()}
          onOpen={() => {}}
          testID="bot-hover"
        >
          <React.Fragment>row</React.Fragment>
        </SessionBotRowHoverCard>,
      );
    });
    const trigger = tree!.root.findAll(
      (node) => typeof node.props.onPointerEnter === 'function',
    )[0]!;
    await act(async () => {
      trigger.props.onPointerEnter();
    });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(
      tree!.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'bot-hover:card'),
    ).toHaveLength(1);
    await act(async () => {
      trigger.props.onPointerDown();
    });
    expect(
      tree!.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'bot-hover:card'),
    ).toHaveLength(0);
    await act(async () => tree?.unmount());
  });
});
