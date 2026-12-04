import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { lightTheme } from '@/theme';

import { ModalCardFooterActions } from './ModalCardFooterActions';
import { SheetDismissProvider } from './sheetDragDismiss';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

describe('ModalCardFooterActions', () => {
  it('keeps the note and continues it with the quiet way out on one line when both are given (f-e5 reopen)', async () => {
    const startOver = vi.fn();
    const screen = await renderScreen(
      <ModalCardFooterActions note="Kept from before you closed" noteTestID="note"
        noteAction={{ label: 'Start over', onPress: startOver, testID: 'start-over' }} />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('Kept from before you closed');
    expect(text).toContain(' · ');
    expect(text.indexOf('Kept from before you closed')).toBeLessThan(text.indexOf('Start over'));
    await screen.pressByTestIdAsync('start-over');
    expect(startOver).toHaveBeenCalledOnce();
  });

  it('shows the way out alone when there is no note', async () => {
    const screen = await renderScreen(
      <ModalCardFooterActions noteAction={{ label: 'Or ask an agent to set it up', onPress: () => {}, testID: 'ask' }} />,
    );
    expect(screen.getTextContent()).toContain('Or ask an agent to set it up');
    expect(screen.getTextContent()).not.toContain(' · ');
  });
  it('draws Back as the lab\'s ghost button: padded like its sibling, in the secondary ink, no fill (deploy-flow-final)', async () => {
    const screen = await renderScreen(
      <ModalCardFooterActions cancel={{ onPress: () => {}, title: 'Back', testID: 'back' }} />,
    );
    const label = screen.findByTestId('back')!.findAll(node => String(node.type) === 'Text' && node.props.children === 'Back')[0]!;
    expect(flattenTestStyle(label.props.style).color).toBe(lightTheme.colors.text.secondary);
    let node = label.parent;
    while (node && flattenTestStyle(node.props.style).borderRadius !== 9999) node = node.parent;
    expect(flattenTestStyle(node!.props.style).paddingHorizontal ?? 0).toBeGreaterThan(0);
  });
  it('keeps a phone sheet\'s one-line note, centred on its own line above the full-width primary (deploy-flow-final f-*-390)', async () => {
    const screen = await renderScreen(
      <SheetDismissProvider isBottomSheet onDismiss={() => {}}>
        <ModalCardFooterActions note="Deploys main on vps-1 · free" noteTestID="note" />
      </SheetDismissProvider>,
    );
    expect(screen.getTextContent()).toContain('Deploys main on vps-1 · free');
    const note = screen.findByTestId('note')!;
    expect(flattenTestStyle(note.props.style).textAlign).toBe('center');
  });
  // JOURNEYS-PARTS5-ACCEPT-1204 A1: a phone sheet drops Cancel (the head's X closes) but never the footer's lead (the
  // Connect trust line, a Review start's Machine chip): it stands centred on its own line above the primary.
  it('keeps a phone sheet\'s lead centred on its own line above the actions, and leaves Cancel to the head', async () => {
    const { View } = await import('react-native');
    const screen = await renderScreen(
      <SheetDismissProvider isBottomSheet onDismiss={() => {}}>
        <ModalCardFooterActions lead={<View testID="lead" />} cancel={{ onPress: () => {}, testID: 'cancel' }}>
          <View testID="primary" />
        </ModalCardFooterActions>
      </SheetDismissProvider>,
    );
    const lead = screen.findByTestId('lead');
    expect(lead).not.toBeNull();
    expect(screen.findByTestId('primary')).not.toBeNull();
    expect(screen.findByTestId('cancel')).toBeNull();
    let line = lead!.parent;
    while (line && flattenTestStyle(line.props.style).alignSelf !== 'center') line = line.parent;
    expect(line).not.toBeNull();
  });

  // JOURNEYS-A-ACCEPT-4-1204 R2: a real account name makes the primary wide; the lead is never cut to fit beside it.
  it('moves a wide footer\'s lead to its own full-width line above the actions when it cannot fit beside them, whole', async () => {
    const { View } = await import('react-native');
    const { Text } = await import('@/components/ui/text/Text');
    const { act } = await import('react');
    const screen = await renderScreen(
      <ModalCardFooterActions lead={<Text testID="lead">Only your machines use it.</Text>} cancel={{ onPress: () => {}, testID: 'cancel' }}>
        <View testID="primary-use-leeroybrun-gmailcom-s-projects" />
      </ModalCardFooterActions>,
    );
    const layout = async (testID: string, width: number) => {
      await act(async () => { screen.findHostByTestId(testID)!.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 18 } } }); });
    };
    const ownLine = () => screen.findByTestId('modal-card-footer:lead-line');
    // Room beside Cancel and the long primary (w274) is narrower than the note at its natural width (w168).
    await layout('modal-card-footer:lead-natural', 168);
    await layout('modal-card-footer:lead-room', 110);
    expect(ownLine()).not.toBeNull();
    expect(ownLine()!.findAll((node) => node.props?.testID === 'lead').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain('Only your machines use it.');
    expect(screen.findByTestId('cancel')).not.toBeNull();
    // Wider again: the note returns beside the actions.
    await layout('modal-card-footer:lead-room', 240);
    expect(ownLine()).toBeNull();
    expect(screen.findByTestId('lead')).not.toBeNull();
  });
  it('settles an overflowing web lead before asynchronous layout events arrive', async () => {
    const { Text, View } = await import('react-native');
    const screen = await renderScreen(
      <ModalCardFooterActions lead={<Text>Only your machines use it.</Text>}>
        <View testID="primary" />
      </ModalCardFooterActions>,
      { createNodeMock: element => {
        // Browser element geometry is the platform boundary; no onLayout event has arrived yet.
        const width = element.props.testID === 'modal-card-footer:lead-room' ? 110
          : element.props.testID === 'modal-card-footer:lead-natural' ? 168 : 0;
        return { getBoundingClientRect: () => ({ width }) };
      } },
    );
    expect(screen.findByTestId('modal-card-footer:lead-line')).not.toBeNull();
    await screen.unmount();
  });

  it('settles the lead before paint when the loaded account widens the primary', async () => {
    const { Text, View } = await import('react-native');
    const { act } = await import('react');
    let room = 240;
    const footer = (loaded: boolean) => <ModalCardFooterActions lead={<Text>Only your machines use it.</Text>}>
      <View testID={loaded ? 'primary-use-long-account-name' : 'primary-loading'} />
    </ModalCardFooterActions>;
    const screen = await renderScreen(footer(false), { createNodeMock: element => ({
      // The DOM changes with the button; its asynchronous onLayout has not arrived.
      getBoundingClientRect: () => ({ width: element.props.testID === 'modal-card-footer:lead-room' ? room : 168 }),
    }) });
    expect(screen.findByTestId('modal-card-footer:lead-line')).toBeNull();
    room = 110;
    await act(async () => { screen.update(footer(true)); });
    expect(screen.findByTestId('modal-card-footer:lead-line')).not.toBeNull();
    await screen.unmount();
  });

});
