import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { ModalCardFooterActions } from './ModalCardFooterActions';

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
});
