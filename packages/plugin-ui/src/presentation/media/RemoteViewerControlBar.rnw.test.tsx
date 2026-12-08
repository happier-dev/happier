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
import { useRemoteViewerActions, type RemoteViewerModifier } from './useRemoteViewerActions.js';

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
  StateLine: (props) => <Text testID={props.testID}>{props.text}</Text>,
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
};

function Bar(
  props: Readonly<{
    gestures: HappierLiveStreamInputGesture[];
    handBack?: RemoteViewerControlBarProps['handBack'];
    mode?: 'direct' | 'trackpad';
    supportedModifiers?: readonly RemoteViewerModifier[];
    keyboard?: boolean;
  }>,
) {
  const [focused, setFocused] = React.useState(false);
  const actions = useRemoteViewerActions({
    keyboard: props.keyboard === false ? undefined : {
      available: true, focused,
      showKeyboard: () => setFocused(true),
      hideKeyboard: () => setFocused(false),
    },
    enabled: true,
    supportedModifiers: props.supportedModifiers,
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

const KEY = { width: 50, height: 36 } as const;

/**
 * Where a key stands on its row: the row's cells share its width by their flex weight (on an equal basis), so a
 * key's column is the weight before its cell over the row's whole weight. `width` is the rows' width.
 */
function columnOf(container: HTMLElement, rowTestID: string, keyTestID: string) {
  const row = query(container, rowTestID)!;
  const cells = [...row.children] as HTMLElement[];
  const weights = cells.map((cell) => Number(cell.style.flexGrow || 0));
  expect(cells.every((cell) => /^0(px|%)?$/.test(cell.style.flexBasis)), 'every cell starts from an equal basis').toBe(true);
  const index = cells.findIndex((cell) => cell.querySelector(`[data-testid="${keyTestID}"]`));
  expect(index, keyTestID).toBeGreaterThanOrEqual(0);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const before = weights.slice(0, index).reduce((sum, weight) => sum + weight, 0);
  return { start: before / total, span: weights[index]! / total, columns: total, cell: cells[index]! };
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

  it('shows and hides the phone keyboard from its sixth cell', async () => {
    const mounted = mountThroughReactNativeWeb(<Bar gestures={[]} />);
    try {
      const { container } = mounted;
      expect(query(container, 'bar-row')!.children).toHaveLength(6);
      expect(query(container, 'bar-keyboard')!.getAttribute('aria-label')).toBe('Show keyboard');
      await act(async () => { query(container, 'bar-keyboard')!.click(); });
      expect(query(container, 'bar-keyboard')!.getAttribute('aria-label')).toBe('Hide keyboard');
      expect(query(container, 'bar-keyboard')!.getAttribute('aria-selected')).toBe('true');
      await act(async () => { query(container, 'bar-keyboard')!.click(); });
      expect(query(container, 'bar-keyboard')!.getAttribute('aria-label')).toBe('Show keyboard');
      expect(query(container, 'bar-keyboard')!.getAttribute('aria-selected')).toBe('false');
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

  it('keeps the pointer mode and zoom in the touch drawer', async () => {
    const mounted = mountThroughReactNativeWeb(<Bar gestures={[]} mode="trackpad" />);
    try {
      const { container } = mounted;
      await act(async () => {
        query(container, 'bar-tabs:touch')!.click();
      });
      expect(query(container, 'bar-mode:trackpad')!.getAttribute('aria-selected')).toBe('true');
      expect(query(container, 'bar-mode:direct')!.getAttribute('aria-selected')).not.toBe('true');
      expect(query(container, 'bar-reset-zoom')).not.toBeNull();
      expect(query(container, 'bar-presence')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  it('rests as the presence capsule while this viewer holds the picture, every other key folded behind Touch', async () => {
    let handedBack = 0;
    const gestures: HappierLiveStreamInputGesture[] = [];
    const mounted = mountThroughReactNativeWeb(
      <Bar gestures={gestures} mode="trackpad"
        handBack={{ title: 'You have control', label: 'Hand back', onPress: () => { handedBack += 1; } }} />,
    );
    try {
      const { container } = mounted;
      // One row at rest: the keyboard, the state's words, Hand back and Touch; no second row of keys.
      const presence = query(container, 'bar-presence')!;
      expect(query(container, 'bar-state')!.textContent).toBe('You have control');
      const handBack = query(container, 'bar-surface-hand-back')!;
      expect(handBack.textContent).toBe('Hand back');
      expect(handBack.getAttribute('data-accent')).toBe('true');
      for (const id of ['keyboard', 'state', 'surface-hand-back', 'tabs:touch'])
        expect(presence.querySelector(`[data-testid="bar-${id}"]`), id).not.toBeNull();
      for (const id of ['row', 'drawer', 'key-Escape', 'tabs:modifiers', 'mode:direct'])
        expect(query(container, `bar-${id}`), id).toBeNull();
      expect(query(container, 'bar-tabs:touch')!.getAttribute('aria-expanded')).toBe('false');
      await act(async () => { handBack.click(); });
      expect(handedBack).toBe(1);

      // Touch unfolds every other key in one row above the capsule; the capsule keeps its place at the foot.
      await act(async () => { query(container, 'bar-tabs:touch')!.click(); });
      expect(query(container, 'bar-tabs:touch')!.getAttribute('aria-expanded')).toBe('true');
      const keys = query(container, 'bar-row')!;
      expect(keys.compareDocumentPosition(query(container, 'bar-presence')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      for (const id of ['key-Escape', 'tabs:modifiers', 'tabs:arrows', 'tabs:clipboard', 'mode:direct', 'mode:trackpad', 'reset-zoom'])
        expect(keys.querySelector(`[data-testid="bar-${id}"]`), id).not.toBeNull();
      expect(query(container, 'bar-mode:trackpad')!.getAttribute('aria-selected')).toBe('true');
      expect(query(container, 'bar-keyboard')!.closest('[data-testid="bar-presence"]')).not.toBeNull();

      // A drawer rises above the keys row and its keys still send.
      await act(async () => { query(container, 'bar-tabs:modifiers')!.click(); });
      const drawer = query(container, 'bar-drawer')!;
      expect(drawer.compareDocumentPosition(keys) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      await act(async () => { query(container, 'bar-key-Tab')!.click(); });
      expect(gestures).toEqual([{ kind: 'keyboard_key', key: 'Tab' }]);

      // Touch folds the keys and their drawer away again.
      await act(async () => { query(container, 'bar-tabs:touch')!.click(); });
      expect(query(container, 'bar-row')).toBeNull();
      expect(query(container, 'bar-drawer')).toBeNull();
      expect(query(container, 'bar-state')).not.toBeNull();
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

  it('stands every short drawer on the icon row\'s own columns, from its leading edge; Arrows keeps its eight', async () => {
    const mounted = mountThroughReactNativeWeb(
      <Bar gestures={[]} supportedModifiers={['shift', 'control', 'alt', 'meta']} />,
    );
    try {
      const { container } = mounted;
      const main = (id: string) => columnOf(container, 'bar-row', `bar-${id}`).start;
      const drawer = (id: string) => columnOf(container, 'bar-drawer', `bar-${id}`);
      expect(columnOf(container, 'bar-row', 'bar-keyboard').columns).toBe(6);

      await act(async () => { query(container, 'bar-tabs:clipboard')!.click(); });
      expect(drawer('paste').start).toBe(main('keyboard'));
      expect(drawer('copy').start).toBe(main('key-Escape'));
      expect(drawer('paste').span).toBe(1 / 6);

      await act(async () => { query(container, 'bar-tabs:touch')!.click(); });
      expect(drawer('mode:direct').start).toBe(main('keyboard'));
      expect(drawer('mode:trackpad').start).toBe(main('key-Escape'));
      expect(drawer('reset-zoom').start).toBe(main('tabs:modifiers'));

      await act(async () => { query(container, 'bar-tabs:modifiers')!.click(); });
      expect(drawer('key-Tab').start).toBe(main('keyboard'));
      // ⇧ stands exactly over the ⌘ that opened its drawer, and ⌘ over the last column.
      expect(drawer('modifier-shift').start).toBe(main('tabs:modifiers'));
      expect(drawer('modifier-meta').start).toBe(main('tabs:touch'));

      await act(async () => { query(container, 'bar-tabs:arrows')!.click(); });
      expect(drawer('key-ArrowUp').columns).toBe(8);
      expect(drawer('key-PageDown').start).toBe(7 / 8);
    } finally {
      mounted.unmount();
    }
  });

  it.each([5, 6])('aligns the Touch drawer exactly with the %i-column row', async (columns) => {
    const mounted = mountThroughReactNativeWeb(<Bar gestures={[]} keyboard={columns === 6} />);
    try {
      const { container } = mounted;
      await act(async () => { query(container, 'bar-tabs:touch')!.click(); });
      const row = query(container, 'bar-row')!;
      expect(row.children).toHaveLength(columns);
      expect(query(container, 'bar-keyboard') === null).toBe(columns === 5);
      const mainIds = columns === 6
        ? ['keyboard', 'key-Escape', 'tabs:modifiers']
        : ['key-Escape', 'tabs:modifiers', 'tabs:arrows'];
      for (const [index, id] of ['mode:direct', 'mode:trackpad', 'reset-zoom'].entries()) {
        const main = columnOf(container, 'bar-row', `bar-${mainIds[index]}`);
        const drawer = columnOf(container, 'bar-drawer', `bar-${id}`);
        expect(drawer.columns).toBe(columns);
        expect((drawer.start - main.start) * 8 * KEY.width).toBe(0);
        expect(drawer.span).toBe(main.span);
      }
    } finally {
      mounted.unmount();
    }
  });

  it.each([true, false])('stands Hand back over two columns of the capsule and Touch in its last (keyboard: %s)', async (keyboard) => {
    const mounted = mountThroughReactNativeWeb(
      <Bar gestures={[]} keyboard={keyboard} handBack={{ title: 'You have control', label: 'Hand back', onPress: () => {} }} />,
    );
    try {
      const { container } = mounted;
      const touch = columnOf(container, 'bar-presence', 'bar-tabs:touch');
      const slot = columnOf(container, 'bar-presence', 'bar-surface-hand-back');
      const state = columnOf(container, 'bar-presence', 'bar-state');
      // The capsule stands on the widest drawer's grid, so it is exactly as wide as every row that rises above it.
      expect(touch.columns).toBe(8);
      expect([touch.start, touch.span]).toEqual([7 / 8, 1 / 8]);
      expect([slot.start, slot.span]).toEqual([5 / 8, 2 / 8]);
      expect([state.start, state.span]).toEqual(keyboard ? [1 / 8, 4 / 8] : [0, 5 / 8]);
      // Flex-item padding would be deducted from shared free space before flexGrow divides it, shrinking every
      // sibling column. The Hand back cell carries zero horizontal padding; its trailing inset lives inside it and
      // ends where a key centred in its second column ends.
      expect(slot.cell.style.paddingRight || '').toBe('');
      expect([state.cell.style.paddingLeft || '', state.cell.style.paddingRight || '']).toEqual(['', '']);
      const column = 8 * KEY.width / 8;
      const insetBox = slot.cell.firstElementChild as HTMLElement;
      const percent = Number.parseFloat(insetBox.style.paddingRight) / 100;
      const keyBox = insetBox.firstElementChild as HTMLElement;
      const trailingInset = (2 * column) * percent + Number.parseFloat(keyBox.style.marginRight || '0');
      expect(trailingInset).toBe(column / 2 - KEY.width / 2);
    } finally {
      mounted.unmount();
    }
  });

  it('opens a drawer above the icon row inside the same surface, so the icon row stays at the bar\'s foot', async () => {
    const mounted = mountThroughReactNativeWeb(<Bar gestures={[]} />);
    try {
      const { container } = mounted;
      const row = query(container, 'bar-row')!;
      expect(row.nextElementSibling).toBeNull();
      await act(async () => { query(container, 'bar-tabs:arrows')!.click(); });
      expect(query(container, 'bar-row')).toBe(row);
      expect(row.previousElementSibling).toBe(query(container, 'bar-drawer'));
      expect(row.nextElementSibling).toBeNull();
    } finally {
      mounted.unmount();
    }
  });
});
