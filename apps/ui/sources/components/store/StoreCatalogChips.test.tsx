import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

const { StoreCatalogChips } = await import('./StoreCatalogChips');

afterEach(standardCleanup);

const sources = [
  { id: 'happier', title: 'Happier' },
  { id: 'community', title: 'Happier Community' },
  { id: 'acme', title: 'Acme index' },
];

it('switches the catalog with one press: every source is its own chip, no chooser to open first (lab store-shell-sources)', async () => {
  const changes: (string | null)[] = [];
  function Host() {
    const [sourceId, setSourceId] = React.useState<string | null>(null);
    return (
      <StoreCatalogChips
        testIDPrefix="store.kind.app.catalog"
        sources={sources}
        sourceId={sourceId}
        onSourceChange={(id) => {
          changes.push(id);
          setSourceId(id);
        }}
      />
    );
  }
  const screen = await renderScreen(<Host />);
  expect(
    screen.findByTestId('store.kind.app.catalog:all')?.props['aria-checked'],
  ).toBe(true);
  // Nothing in the row opens a menu.
  expect(
    screen.findAll(
      (node) =>
        node.props['aria-haspopup'] !== undefined &&
        node.props['aria-haspopup'] !== false,
    ),
  ).toHaveLength(0);
  await screen.pressByTestIdAsync('store.kind.app.catalog:community');
  expect(changes).toEqual(['community']);
  expect(
    screen.findByTestId('store.kind.app.catalog:community')?.props[
      'aria-checked'
    ],
  ).toBe(true);
  expect(
    screen.findByTestId('store.kind.app.catalog:all')?.props['aria-checked'],
  ).toBe(false);
  await screen.pressByTestIdAsync('store.kind.app.catalog:all');
  expect(changes).toEqual(['community', null]);
});
