import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen } from '@/dev/testkit';
import { lightTheme } from '@/theme';

import { ModalCardFooterActions } from './ModalCardFooterActions';
import { SheetDismissProvider } from './sheetDragDismiss';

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
});
