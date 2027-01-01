import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({
      width: 1440,
      height: 900,
      scale: 2,
      fontScale: 1,
    }),
  }),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      pathname: '/boards',
    }).module,
);

import {
  CollectionList,
  CollectionListGroupLabel,
  CollectionNavigationRow,
  CollectionRows,
  CollectionShellColumnScope,
} from './CollectionList';

const noop = () => {};

/** Two-line rows (a title and a line under it): the rule's own case. */
function rows(selectedIndex: number | null, count: number, lines: 1 | 2 = 2) {
  return Array.from({ length: count }, (_, index) => (
    <CollectionNavigationRow
      key={index}
      testID={`row-${index}`}
      title={`Row ${index}`}
      {...(lines === 2 ? { subtitle: `Line under row ${index}` } : {})}
      selected={index === selectedIndex}
      onPress={noop}
    />
  ));
}

/** The rows under which the list draws its rule, by the row's testID. */
function ruledRows(
  screen: Awaited<ReturnType<typeof renderScreen>>,
  count: number,
): number[] {
  const ruled: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = screen.tree.root.findAll(
      (node) => node.props?.testID === `row-${index}`,
    )[0];
    let frame = row?.parent ?? null;
    // The rule is drawn inside the row's own frame, as an overlay at its foot.
    for (let depth = 0; frame && depth < 6; depth += 1, frame = frame.parent) {
      if (
        frame.findAll((node) => node.props?.testID === 'happier-list-row-rule')
          .length > 0
      ) {
        const inOtherRow =
          frame.findAll(
            (node) =>
              typeof node.props?.testID === 'string' &&
              /^row-\d+$/.test(node.props.testID) &&
              node.props.testID !== `row-${index}`,
          ).length > 0;
        if (!inOtherRow) ruled.push(index);
        break;
      }
    }
  }
  return ruled;
}

describe("the rule between a column's rows (owner 2026-11-15: inset hairlines in every list and column)", () => {
  it('keeps the rule of a row with its own menu inside that row, so a plain page does not draw it at its foot', async () => {
    const screen = await renderScreen(
      <CollectionRows>
        {[0, 1].map((index) => (
          <CollectionNavigationRow key={index} surface="page" testID={`row-${index}`} title={`Row ${index}`}
            subtitle="Its line" selected={false} rowMenu={<React.Fragment>menu</React.Fragment>} onPress={noop} />
        ))}
      </CollectionRows>,
    );
    try {
      const rules = screen.tree.root.findAll((node) => typeof node.type === 'string' && node.props?.testID === 'happier-list-row-rule');
      expect(rules).toHaveLength(1);
      let frame = rules[0]!.parent;
      while (frame && typeof frame.type !== 'string') frame = frame.parent;
      const rowsInFrame = frame?.findAll((node) => typeof node.type === 'string' && /^row-\d$/.test(String(node.props?.testID))) ?? [];
      expect(rowsInFrame.map((node) => node.props.testID)).toEqual(['row-0']);
    } finally {
      await screen.unmount();
    }
  });

  it('draws one under every row another row follows, never after the last', async () => {
    const screen = await renderScreen(
      <CollectionList title="Boards">
        <CollectionRows>{rows(null, 4)}</CollectionRows>
      </CollectionList>,
    );
    try {
      expect(ruledRows(screen, 4)).toEqual([0, 1, 2]);
    } finally {
      await screen.unmount();
    }
  });

  it('leaves out the lines on both sides of the selected row', async () => {
    const screen = await renderScreen(
      <CollectionList title="Boards">
        <CollectionRows>{rows(1, 4)}</CollectionRows>
      </CollectionList>,
    );
    try {
      expect(ruledRows(screen, 4)).toEqual([2]);
    } finally {
      await screen.unmount();
    }
  });

  it('orders a column\'s own rows between its group labels, with no rule above a label', async () => {
    const screen = await renderScreen(
      <CollectionList title="Store">
        {rows(null, 2)}
        <CollectionListGroupLabel title="Browse" />
        <CollectionNavigationRow testID="row-2" title="Row 2" subtitle="Line" selected={false} onPress={noop} />
        <CollectionNavigationRow testID="row-3" title="Row 3" subtitle="Line" selected={false} onPress={noop} />
      </CollectionList>,
    );
    try {
      expect(ruledRows(screen, 4)).toEqual([0, 2]);
    } finally {
      await screen.unmount();
    }
  });

  it('parts one-line rows by spacing alone (owner 2026-11-15 ~20:40Z)', async () => {
    const screen = await renderScreen(
      <CollectionList title="Workflows"><CollectionRows>{rows(null, 4, 1)}</CollectionRows></CollectionList>,
    );
    try {
      expect(screen.tree.root.findAll((node) => node.props?.testID === 'happier-list-row-rule')).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  // Owner ruling 2026-11-17 23:52Z (DESIGN.md 2026-11-15): a row is ruled only when it has two or more lines, so a list
  // that mixes them rules its two-line rows and leaves its one-line rows unruled.
  it('rules only the two-line rows of a list that mixes one-line and two-line rows', async () => {
    const mixed = [0, 1, 2, 3].map((index) => (
      <CollectionNavigationRow key={index} testID={`row-${index}`} title={`Row ${index}`}
        {...(index % 2 === 0 ? { subtitle: `Line under row ${index}` } : {})} selected={false} onPress={noop} />
    ));
    const screen = await renderScreen(
      <CollectionList title="Workflows"><CollectionRows>{mixed}</CollectionRows></CollectionList>,
    );
    try {
      expect(ruledRows(screen, 4)).toEqual([0, 2]);
    } finally {
      await screen.unmount();
    }
  });

  it('draws none for a row no list orders', async () => {
    const screen = await renderScreen(<CollectionNavigationRow testID="row-0" title="Row 0" selected={false} onPress={noop} />);
    try {
      expect(screen.tree.root.findAll((node) => node.props?.testID === 'happier-list-row-rule')).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });

  it('draws none in the app shell\'s sidebar column, where rows part by space alone (owner 2026-12-10)', async () => {
    const screen = await renderScreen(
      <CollectionShellColumnScope>
        <CollectionList title="Workflows">
          <CollectionRows>{rows(null, 4)}</CollectionRows>
          {rows(null, 2).map((row, index) => React.cloneElement(row, { key: `own-${index}`, testID: `own-${index}` }))}
        </CollectionList>
      </CollectionShellColumnScope>,
    );
    try {
      expect(screen.tree.root.findAll((node) => node.props?.testID === 'happier-list-row-rule')).toHaveLength(0);
    } finally {
      await screen.unmount();
    }
  });
});
