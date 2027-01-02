import { act, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierRowActionRevealSlot } from './RowActionRevealSlot.js';

/** A row's "…" whose menu is drawn in the page's body, as every row menu is. */
function Row(): ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <HappierRowActionRevealSlot revealed={false} testID="slot">
        <button id="more" onClick={() => setOpen(true)}>More</button>
        {open ? createPortal(<button id="select" onClick={() => setOpen(false)}>Select</button>, document.body) : null}
      </HappierRowActionRevealSlot>
      <button id="row">Row</button>
    </>
  );
}

it('hides a row\'s "…" again once its menu is gone and the focus is elsewhere', () => {
  const view = mountThroughReactNativeWeb(<Row />);
  const opacity = () => getComputedStyle(view.container.querySelector('[data-testid="slot"]')!).opacity;
  const button = (id: string) => document.getElementById(id)!;
  try {
    expect(opacity()).toBe('0');
    act(() => button('more').focus());
    act(() => button('more').click());
    act(() => button('select').focus());
    // The menu belongs to the "…": it stays in sight while the focus is in there.
    expect(opacity()).toBe('1');
    act(() => button('select').click());
    act(() => button('row').focus());
    expect(opacity()).toBe('0');
  } finally {
    view.unmount();
  }
});
