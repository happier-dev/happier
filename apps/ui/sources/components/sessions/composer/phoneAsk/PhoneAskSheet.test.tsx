import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
  const { createReactNativeNativeMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeNativeMock(
    { platformOS: 'ios' },
    { useWindowDimensions: () => ({ width: 390, height: 844 }) },
  );
});

const { View } = await import('react-native');
const { PhoneAskSheet } = await import('./PhoneAskSheet');
const { PhoneAskSheetFrame } = await import('./PhoneAskSheetFrame');
const { PhoneAskSheetProvider, usePhoneAskSheetState, usePhoneAskSheet } =
  await import('./phoneAskSheetState');
const { useAskSessionReveal } =
  await import('@/components/ui/code/selection/useAskSessionReveal');
type SessionComposerModel =
  import('@/components/sessions/composer/sessionComposerModel').SessionComposerModel;

type Harness = Readonly<{ reveal: () => void; accept: () => void; phase: () => string | null }>;

const contentNodes = new Set<object>();
/** The composer's rendered content: one node identity for as long as it stays mounted. */
function ComposerContent() {
  const identity = React.useRef({}).current;
  React.useEffect(() => {
    contentNodes.add(identity);
  }, [identity]);
  return <View testID="session-composer-content" />;
}

function composerModel(
  sending: boolean,
  focus: () => void,
): SessionComposerModel {
  return {
    content: <ComposerContent />,
    ref: { kind: 'session', sessionId: 's1' },
    address: { serverId: 'srv', sessionId: 's1' },
    sending,
    focus,
  };
}

/** The File page's Ask (reveal) and the Session screen's composer slot under one phone cockpit state. */
function Cockpit(
  props: Readonly<{
    sending: boolean;
    focus: () => void;
    harness: { current: Harness | null };
  }>,
) {
  const state = usePhoneAskSheetState(true);
  return (
    <PhoneAskSheetProvider value={state}>
      <FilePageAsk harness={props.harness} />
      <PhoneAskSheet composer={composerModel(props.sending, props.focus)} />
    </PhoneAskSheetProvider>
  );
}

function FilePageAsk(
  props: Readonly<{ harness: { current: Harness | null } }>,
) {
  const reveal = useAskSessionReveal();
  const sheet = usePhoneAskSheet();
  props.harness.current = { reveal, accept: () => sheet?.sent(), phase: () => sheet?.phase ?? null };
  return null;
}

describe('PhoneAskSheet', () => {
  it('reserves the full docked frame, including space for the keyboard and bottom chrome', async () => {
    const reportDockedHeight = vi.fn();
    const screen = await renderScreen(
      <PhoneAskSheetFrame raised={false} docked onDockedHeightChange={reportDockedHeight}>
        <View />
      </PhoneAskSheetFrame>,
    );
    try {
      const dock = screen.tree.findAllByProps({ testID: 'phone-office-composer' })[0]!;
      await act(async () => dock.props.onLayout?.({ nativeEvent: { layout: { height: 236 } } }));
      expect(reportDockedHeight).toHaveBeenLastCalledWith(236);
    } finally {
      await screen.unmount();
    }
  });

  it('turns the one Session composer slot into the Ask sheet in place, collapses on Send, and never remounts it', async () => {
    contentNodes.clear();
    const focus = vi.fn();
    const harness: { current: Harness | null } = { current: null };
    const screen = await renderScreen(
      <Cockpit sending={false} focus={focus} harness={harness} />,
    );
    const contentCount = () =>
      screen.tree.findAllByProps({ testID: 'session-composer-content' }).length;
    const sheetCount = () =>
      screen.tree.findAllByProps({ testID: 'phone-ask-sheet.slot' }).length;

    // Closed: the composer stays in the Session screen's ordinary slot.
    expect(sheetCount()).toBe(0);
    expect(contentCount()).toBe(1);

    // Ask from the File page: the same content becomes the sheet, with its grabber, and takes the caret.
    await act(async () => {
      harness.current!.reveal();
    });
    expect(harness.current!.phase()).toBe('open');
    expect(sheetCount()).toBeGreaterThan(0);
    expect(contentCount()).toBe(1);
    expect(
      screen.tree
        .findAllByProps({ testID: 'phone-ask-sheet.slot' })[0]!
        .findAllByProps({ testID: 'session-composer-content' }),
    ).toHaveLength(1);
    expect(
      screen.tree.findAllByProps({ testID: 'phone-ask-sheet.grabber' }).length,
    ).toBeGreaterThan(0);
    expect(focus).toHaveBeenCalledTimes(1);

    await screen.update(<Cockpit sending focus={focus} harness={harness} />);
    expect(harness.current!.phase()).toBe('open');
    expect(sheetCount()).toBeGreaterThan(0);
    await screen.update(<Cockpit sending={false} focus={focus} harness={harness} />);
    expect(harness.current!.phase()).toBe('open');

    await act(async () => harness.current!.accept());
    expect(harness.current!.phase()).toBe('working');
    expect(sheetCount()).toBe(0);
    expect(contentCount()).toBe(1);
    expect(contentNodes.size).toBe(1);
    await screen.unmount();
  });

  it('returns the composer to the screen when the sheet is dismissed without sending', async () => {
    const harness: { current: Harness | null } = { current: null };
    let close: (() => void) | null = null;
    function CloseProbe() {
      close = usePhoneAskSheet()?.close ?? null;
      return null;
    }
    function Host() {
      const state = usePhoneAskSheetState(true);
      return (
        <PhoneAskSheetProvider value={state}>
          <FilePageAsk harness={harness} />
          <CloseProbe />
          <PhoneAskSheet composer={composerModel(false, () => {})} />
        </PhoneAskSheetProvider>
      );
    }
    const screen = await renderScreen(<Host />);
    await act(async () => {
      harness.current!.reveal();
    });
    expect(
      screen.tree.findAllByProps({ testID: 'phone-ask-sheet.slot' }).length,
    ).toBeGreaterThan(0);
    await act(async () => {
      close!();
    });
    expect(harness.current!.phase()).toBe('closed');
    expect(
      screen.tree.findAllByProps({ testID: 'phone-ask-sheet.slot' }),
    ).toHaveLength(0);
    expect(
      screen.tree.findAllByProps({ testID: 'session-composer-content' }),
    ).toHaveLength(1);
    await screen.unmount();
  });
});
