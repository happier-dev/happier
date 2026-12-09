// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
  const actual = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return { ...actual, Platform: { ...actual.Platform, OS: 'web' } };
});

import * as dragDropModule from '../presentation/interaction/dragDrop.js';
import { HappierRowOperationContext } from '../presentation/collection/rowOperation.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { DragSource, DropTarget } from './EntityDragDrop.js';

describe('W57-A plugin-ui EntityDragDrop hosted perf contracts', () => {
  it('preserves HappierRowOperationContext identity and skips chooser section builds while closed', async () => {
    const context = createSurfaceContext();
    const hostApi = createHostApiStub(context);
    const chooserSpy = vi.spyOn(dragDropModule, 'resolveHappierDropChooserSections');
    const capturedOps: unknown[] = [];

    function RowOpProbe() {
      const op = React.useContext(HappierRowOperationContext);
      capturedOps.push(op);
      return <div data-testid="row-op-probe">item</div>;
    }

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = (tick: number) => (
      <PluginUiProvider hostApi={hostApi} context={context}>
        <DropTarget targetId="board" input={{ list: 'board' }} testID="hosted-target">
          <DragSource sourceId="issue" reference={{ id: '1' }} testID="hosted-source">
            <RowOpProbe />
            <span>{tick}</span>
          </DragSource>
        </DropTarget>
      </PluginUiProvider>
    );

    try {
      await act(async () => root.render(render(0)));
      const firstOp = capturedOps.at(-1);
      expect(firstOp).toBeTruthy();

      chooserSpy.mockClear();
      await act(async () => root.render(render(1)));
      await act(async () => root.render(render(2)));
      const lastOp = capturedOps.at(-1);

      // BEFORE: fresh rowOperation object every render + resolveHappierDropChooserSections called on every render!
      // AFTER: identical reference and 0 chooser section builds while closed!
      expect(lastOp).toBe(firstOp);
      expect(chooserSpy).toHaveBeenCalledTimes(0);
    } finally {
      chooserSpy.mockRestore();
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
