import { Fragment } from 'react';
import { View } from 'react-native';
import { describe, expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierModalCardFooterActions } from './ModalCardFooterActions.js';

function actionsDirection(count: number): string {
  const view = mountThroughReactNativeWeb(<HappierModalCardFooterActions phoneSheet gap={8}>
    {Array.from({ length: count }, (_, index) => <View key={index} testID={`action-${index}`} />)}
    {null}
  </HappierModalCardFooterActions>);
  const row = view.container.querySelector<HTMLElement>('[data-testid="action-0"]')!.parentElement!.parentElement!;
  return getComputedStyle(row).flexDirection;
}

describe('HappierModalCardFooterActions on a phone sheet', () => {
  // SOS-SURFACES-1112 / FIX-RERUN-1113: three full-width actions in one phone row clip their labels ("Initialize rep…").
  it('stacks two or more non-dismiss actions at the sheet width', () => {
    expect(actionsDirection(2)).toBe('column');
    expect(actionsDirection(3)).toBe('column');
  });

  it('puts the primary first while dismissal stays in the head', () => {
    const view = mountThroughReactNativeWeb(<HappierModalCardFooterActions phoneSheet gap={8}
      cancel={<View testID="dismiss" />}>
      <View testID="secondary" /><View testID="primary" />
    </HappierModalCardFooterActions>);
    expect(view.container.querySelector('[data-testid="dismiss"]')).toBeNull();
    const primary = view.container.querySelector<HTMLElement>('[data-testid="primary"]')!;
    const row = primary.parentElement!.parentElement!;
    expect(row.firstElementChild).toBe(primary.parentElement);
    expect(getComputedStyle(row).alignItems).toBe('stretch');
  });

  it('keeps Cancel left of the one main action when a sheet asks for it, and last under several', () => {
    const slots = (count: number) => {
      const view = mountThroughReactNativeWeb(<HappierModalCardFooterActions phoneSheet phoneCancel gap={8}
        cancel={<View testID="dismiss" />}>
        {Array.from({ length: count }, (_, index) => <View key={index} testID={`action-${index}`} />)}
      </HappierModalCardFooterActions>);
      const row = view.container.querySelector<HTMLElement>('[data-testid="dismiss"]')!.parentElement!.parentElement!;
      return { style: getComputedStyle(row), order: [...row.children].map(slot => (slot.firstElementChild as HTMLElement).dataset.testid) };
    };
    const one = slots(1);
    expect(one.order).toEqual(['dismiss', 'action-0']);
    // Too long for one line, the main action goes above Cancel and neither is cut.
    expect([one.style.flexDirection, one.style.flexWrap]).toEqual(['row', 'wrap-reverse']);
    const two = slots(2);
    expect(two.order).toEqual(['action-1', 'action-0', 'dismiss']);
    expect(two.style.flexDirection).toBe('column');
  });

  // UISYS-FOOTER-FRAGMENT-1211: what counts as one footer action is decided here. A pair a plugin groups in a Fragment is
  // two actions, stacked with the primary first, exactly as when it supplies them separately.
  it('counts actions grouped in a Fragment one by one', () => {
    const view = mountThroughReactNativeWeb(<HappierModalCardFooterActions phoneSheet gap={8}>
      <Fragment>{null}<Fragment><View testID="secondary" />{false}</Fragment><View testID="primary" /></Fragment>
    </HappierModalCardFooterActions>);
    const primary = view.container.querySelector<HTMLElement>('[data-testid="primary"]')!;
    const row = primary.parentElement!.parentElement!;
    expect(getComputedStyle(row).flexDirection).toBe('column');
    expect(row.children).toHaveLength(2);
    expect(row.firstElementChild).toBe(primary.parentElement);
  });
});
