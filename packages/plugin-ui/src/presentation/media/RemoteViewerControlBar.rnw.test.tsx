import * as React from 'react';
import { act } from 'react';
import { Pressable, Text, View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import type { HappierLiveStreamInputGesture } from './inputGesture.js';
import {
  RemoteViewerControlBar,
  type RemoteViewerControlBarHost,
  type RemoteViewerControlBarProps,
} from './RemoteViewerControlBar.js';
import { useRemoteViewerActions } from './useRemoteViewerActions.js';

// The host's leaves are the seam: each host draws its own glass and buttons. These plain leaves expose
// exactly what the shared bar hands them, so the bar's own panels, order and input intent run for real.
const host: RemoteViewerControlBarHost = {
  Surface: (props) => <View testID={props.testID}>{props.children}</View>,
  IconButton: (props) => (
    <Pressable
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      aria-expanded={props.expanded}
      aria-selected={props.selected}
      dataSet={{ accent: props.accent ? 'true' : 'false', hint: props.accessibilityHint }}
      onPress={props.onPress}
    >
      <Text>
        {'iconName' in props && props.iconName
          ? props.iconName
          : props.keyLabel}
      </Text>
    </Pressable>
  ),
};

const labels: RemoteViewerControlBarProps['labels'] = {
  directMode: 'Direct',
  trackpadMode: 'Trackpad',
  resetZoom: 'Reset zoom',
  sendClipboard: 'Send clipboard',
  receiveClipboard: 'Receive clipboard',
  touch: 'Touch',
  modifiers: 'Modifiers',
  arrows: 'Arrows',
  clipboard: 'Clipboard',
  hideKeyboard: 'Hide keyboard',
  showKeyboard: 'Show keyboard',
  escape: 'Escape',
};

function Bar(
  props: Readonly<{
    gestures: HappierLiveStreamInputGesture[];
    handBack?: RemoteViewerControlBarProps['handBack'];
    mode?: 'direct' | 'trackpad';
  }>,
) {
  const actions = useRemoteViewerActions({
    enabled: true,
    sendGesture: (gesture) => {
      props.gestures.push(gesture);
    },
  });
  return (
    <RemoteViewerControlBar
      actions={actions}
      enabled
      testID="bar"
      host={host}
      labels={labels}
      handBack={props.handBack}
      controls={{
        mode: props.mode ?? 'direct',
        setMode: () => {},
        resetZoom: () => {},
      }}
      spacing={{ inset: 12, gap: 8, key: { width: 50, height: 36 } }}
    />
  );
}

function query(container: HTMLElement, testID: string) {
  return container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
}

describe('remote viewer control bar', () => {
  it('stands as one row of icons and opens one drawer of keys at a time above it', async () => {
    const mounted = mountThroughReactNativeWeb(<Bar gestures={[]} />);
    try {
      const { container } = mounted;
      for (const panel of ['touch', 'modifiers', 'arrows', 'clipboard'])
        expect(query(container, `bar-tabs:${panel}`)).not.toBeNull();
      expect(query(container, 'bar-keyboard')).not.toBeNull();
      expect(query(container, 'bar-key-Escape')).not.toBeNull();
      // Collapsed at rest: no drawer stands above the row.
      expect(query(container, 'bar-drawer')).toBeNull();
      expect(query(container, 'bar-mode:direct')).toBeNull();

      await act(async () => {
        query(container, 'bar-tabs:modifiers')!.click();
      });
      expect(
        query(container, 'bar-tabs:modifiers')!.getAttribute('aria-expanded'),
      ).toBe('true');
      const drawer = query(container, 'bar-drawer')!;
      const row = query(container, 'bar-row')!;
      // The drawer grows above the row it came from.
      expect(
        drawer.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      for (const id of [
        'key-Tab',
        'key-Enter',
        'modifier-shift',
        'modifier-control',
        'modifier-alt',
        'modifier-meta',
        'modifier-fn',
      ]) {
        expect(
          drawer.querySelector(`[data-testid="bar-${id}"]`),
          id,
        ).not.toBeNull();
      }

      await act(async () => {
        query(container, 'bar-tabs:arrows')!.click();
      });
      expect(query(container, 'bar-modifier-meta')).toBeNull();
      for (const key of [
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ]) {
        expect(query(container, `bar-key-${key}`), key).not.toBeNull();
      }

      // The open drawer's own icon closes it again.
      await act(async () => {
        query(container, 'bar-tabs:arrows')!.click();
      });
      expect(query(container, 'bar-drawer')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  it('sends Escape from the row at once, carrying a held modifier', async () => {
    const gestures: HappierLiveStreamInputGesture[] = [];
    const mounted = mountThroughReactNativeWeb(<Bar gestures={gestures} />);
    try {
      const { container } = mounted;
      await act(async () => {
        query(container, 'bar-tabs:modifiers')!.click();
      });
      await act(async () => {
        query(container, 'bar-modifier-control')!.click();
      });
      await act(async () => {
        query(container, 'bar-key-Escape')!.click();
      });
      expect(gestures).toEqual([
        { kind: 'keyboard_key', key: 'Escape', modifiers: ['control'] },
      ]);
    } finally {
      mounted.unmount();
    }
  });

  it('keeps the pointer mode, zoom and the offered hand back in the touch drawer', async () => {
    let handedBack = 0;
    const mounted = mountThroughReactNativeWeb(
      <Bar
        gestures={[]}
        mode="trackpad"
        handBack={{
          title: 'You have control',
          label: 'Hand back',
          onPress: () => {
            handedBack += 1;
          },
        }}
      />,
    );
    try {
      const { container } = mounted;
      expect(query(container, 'bar-surface-hand-back')).toBeNull();
      await act(async () => {
        query(container, 'bar-tabs:touch')!.click();
      });
      expect(
        query(container, 'bar-mode:trackpad')!.getAttribute('aria-selected'),
      ).toBe('true');
      expect(
        query(container, 'bar-mode:direct')!.getAttribute('aria-selected'),
      ).not.toBe('true');
      expect(query(container, 'bar-reset-zoom')).not.toBeNull();
      // Hand back is one of the bar's own keys: its words in the bar's accent ink, no second material.
      const handBack = query(container, 'bar-surface-hand-back')!;
      expect(handBack.textContent).toBe('Hand back');
      expect(handBack.getAttribute('data-accent')).toBe('true');
      expect(handBack.getAttribute('data-hint')).toBe('You have control');
      expect(query(container, 'bar-drawer')!.contains(handBack)).toBe(true);
      await act(async () => {
        handBack.click();
      });
      expect(handedBack).toBe(1);
    } finally {
      mounted.unmount();
    }
  });

  it('sends and receives the clipboard from two quiet keys of the drawer grid', async () => {
    const mounted = mountThroughReactNativeWeb(<Bar gestures={[]} />);
    try {
      const { container } = mounted;
      await act(async () => {
        query(container, 'bar-tabs:clipboard')!.click();
      });
      const send = query(container, 'bar-paste')!;
      const receive = query(container, 'bar-copy')!;
      expect([send.textContent, send.getAttribute('aria-label')]).toEqual(['clipboard-arrow-out', 'Send clipboard']);
      expect([receive.textContent, receive.getAttribute('aria-label')]).toEqual(['clipboard-arrow-in', 'Receive clipboard']);
      expect(send.getAttribute('data-accent')).toBe('false');
      // Left-aligned like Tab and Return: send first, then receive, then the drawer's free room.
      expect(send.compareDocumentPosition(receive) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      mounted.unmount();
    }
  });
});
