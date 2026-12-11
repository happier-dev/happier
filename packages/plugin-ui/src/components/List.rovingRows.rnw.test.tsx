import { act, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../surfaceFixture.testSupport.js';
import { Button } from './Button.js';
import { List } from './List.js';
import { PluginUiProvider } from './PluginUiProvider.js';

/**
 * A `rovingFocus` List's rows that hold their own controls and have no row `onPress` (a picker whose Enter must
 * never commit): the row is the roving stop, and arrows from it or from a control inside it move between rows.
 */
const ROWS = ['alpha', 'beta', 'gamma'] as const;

function mount(children: ReactNode) {
  const context = createSurfaceContext();
  return mountThroughReactNativeWeb(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      {children}
    </PluginUiProvider>,
  );
}

function rows(
  onAttach: (row: string) => void,
  onViewDetails: (row: string) => void,
) {
  return (
    <List<string>
      accessibilityLabel="Entries"
      items={ROWS}
      keyForItem={(row) => row}
      rovingFocus={{}}
      renderItem={(row) => (
        <List.Item
          title={row}
          accessibilityLabel={row}
          accessoryOutsidePressable
          accessory={
            <>
              <Button
                title="Attach"
                accessibilityLabel={`Attach ${row}`}
                variant="plain"
                onPress={() => onAttach(row)}
              />
              <Button
                title="View details"
                accessibilityLabel={`View details ${row}`}
                variant="plain"
                onPress={() => onViewDetails(row)}
              />
            </>
          }
        />
      )}
    />
  );
}

function rowStop(container: HTMLElement, name: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(
    `[aria-label="${name}"]`,
  );
  if (!element) throw new Error(`missing row ${name}`);
  return element;
}

function control(container: HTMLElement, name: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(
    `[role="button"][aria-label="${name}"]`,
  );
  if (!element) throw new Error(`missing control ${name}`);
  return element;
}

function focus(target: HTMLElement) {
  act(() => target.focus());
}

function press(target: HTMLElement, key: string) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });
}

describe('List rovingFocus over rows with no onPress', () => {
  it('moves focus from row to row, and from a control inside a row to the adjacent row, committing nothing', async () => {
    const attach = vi.fn();
    const viewDetails = vi.fn();
    const view = mount(rows(attach, viewDetails));
    try {
      await act(async () => {});
      const alpha = rowStop(view.container, 'alpha');
      const beta = rowStop(view.container, 'beta');
      const gamma = rowStop(view.container, 'gamma');

      // One Tab stop for the whole list: the first row.
      const rowTabStops = [alpha, beta, gamma].filter(
        (row) => row.tabIndex === 0,
      );
      expect(rowTabStops).toEqual([alpha]);

      focus(alpha);
      expect(document.activeElement).toBe(alpha);
      press(alpha, 'ArrowDown');
      expect(document.activeElement).toBe(beta);
      press(beta, 'ArrowUp');
      expect(document.activeElement).toBe(alpha);
      press(alpha, 'End');
      expect(document.activeElement).toBe(gamma);
      press(gamma, 'Home');
      expect(document.activeElement).toBe(alpha);
      press(alpha, 'j');
      expect(document.activeElement).toBe(beta);
      press(beta, 'k');
      expect(document.activeElement).toBe(alpha);

      // From a control inside the row, the same keys reach the adjacent row.
      const attachBeta = control(view.container, 'Attach beta');
      focus(attachBeta);
      press(attachBeta, 'ArrowDown');
      expect(document.activeElement).toBe(gamma);
      const detailsGamma = control(view.container, 'View details gamma');
      focus(detailsGamma);
      press(detailsGamma, 'ArrowUp');
      expect(document.activeElement).toBe(beta);

      // The roving stop follows the reader, and the rows stay one Tab stop.
      expect([alpha, beta, gamma].filter((row) => row.tabIndex === 0)).toEqual([
        beta,
      ]);

      // Enter and Space on a row commit nothing.
      press(beta, 'Enter');
      press(beta, ' ');
      expect(attach).not.toHaveBeenCalled();
      expect(viewDetails).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it("keeps the row's own controls ordinary: they press, and the row names itself", async () => {
    const attach = vi.fn();
    const view = mount(rows(attach, vi.fn()));
    try {
      await act(async () => {});
      act(() => control(view.container, 'Attach alpha').click());
      expect(attach).toHaveBeenCalledWith('alpha');
      expect(rowStop(view.container, 'alpha').getAttribute('role')).not.toBe(
        'button',
      );
    } finally {
      view.unmount();
    }
  });
});
