import * as React from 'react';
import { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
afterEach(standardCleanup);

const { CollectionNavigationRow } = await import('./CollectionList');
const { CollectionRowMenu } = await import('./CollectionRowMenu');
const { Item } = await import('@/components/ui/lists/Item');

function treeRow(key: string, webTabIndex: 0 | -1) {
  return (
    <CollectionNavigationRow
      selected={false}
      key={key}
      testID={`row:${key}`}
      title={`Project ${key}`}
      onPress={() => {}}
      treeItem={{ webRole: 'treeitem', webTabIndex, accessibilityLevel: 1 }}
      rowMenu={
        <CollectionRowMenu testID={`row:${key}:menu`} renderMenu={() => null} />
      }
    />
  );
}

describe('a tree row and its ⋯ in the keyboard order (web)', () => {
  it("keeps only the roving row's ⋯ in the tab order, so Tab leaves the tree after one row", async () => {
    const screen = await renderScreen(
      <>
        {treeRow('a', 0)}
        {treeRow('b', -1)}
        {treeRow('c', -1)}
      </>,
    );
    const menuTabIndex = (key: string) =>
      screen.root.findAll(
        (node) =>
          node.props?.testID === `row:${key}:menu` && 'tabIndex' in node.props,
      )[0]?.props.tabIndex;
    // The roving row: Tab reaches its ⋯ after the row itself, then leaves the tree.
    expect(menuTabIndex('a')).not.toBe(-1);
    // Every other row's ⋯ stays out of the tab order; arrows reach those rows, and their ⋯ once they hold the stop.
    expect(menuTabIndex('b')).toBe(-1);
    expect(menuTabIndex('c')).toBe(-1);
  });
});

describe('the ⋯ under a precise pointer (web)', () => {
  const drawn = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
    for (let node = screen.findByTestId('menu'); node; node = node.parent)
      if (StyleSheet.flatten(node.props.style)?.opacity === 0) return false;
    return true;
  };
  const menu = <CollectionRowMenu testID="menu" renderMenu={() => null} />;

  it('waits for the pointer in a row, which reports it', async () => {
    const screen = await renderScreen(
      <Item testID="row" title="Project" onPress={() => {}} rightElementOutsidePressable rightElement={menu} />,
    );
    expect(drawn(screen)).toBe(false);
    await act(async () => { screen.findByTestId('row')!.props.onHoverIn(); });
    expect(drawn(screen)).toBe(true);
  });

  it('stands at rest on a card, where no row ever reports the pointer', async () => {
    expect(drawn(await renderScreen(menu))).toBe(true);
  });
});
