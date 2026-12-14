/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

// The OS view boundary uses RNW elements so the first painted frame is real DOM.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

import { AppShellColumn } from './AppShellColumn';

describe('app shell column first paint', () => {
  it('holds a demand-loaded column with loading rows until its module arrives, never a blank column', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      // A cold deep link into Settings: the column's module has not loaded yet in this first frame.
      act(() =>
        root.render(
          <AppShellColumn column={{ kind: 'builtin', id: 'settings' }} />,
        ),
      );
      const column = container.querySelector(
        '[data-testid="app-shell-column:settings"]',
      );
      expect(column).not.toBeNull();
      expect(
        column!.querySelector('[data-testid="app-shell-column-loading"]'),
      ).not.toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });
});
