import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { SelectionListPaginationFooter } from './SelectionListPaginationFooter';

const pagination = {
  hasMore: true,
  loadingMore: false,
  requestKey: null,
  loadingLabel: 'Loading…',
  moreLabel: 'Show 50 more',
  retryLabel: 'Try again',
  endReachedLabel: '',
} as const;

describe('SelectionListPaginationFooter', () => {
  it('draws a counted window as one bar: the count on the left, the more link at its end (f-b3)', async () => {
    const onEndReached = vi.fn();
    const screen = await renderScreen(
      <SelectionListPaginationFooter rootTestID="source" a11yPattern="listbox" onRetry={() => {}}
        pagination={{ ...pagination, onEndReached, countLabel: 'Showing 50 of 288 · type to narrow' }} />,
    );
    const bar = screen.findHostByTestId('source:pagination:bar');
    expect(bar).toBeTruthy();
    expect(screen.getTextContent()).toContain('Showing 50 of 288 · type to narrow');
    expect(screen.getTextContent().indexOf('Showing 50 of 288')).toBeLessThan(screen.getTextContent().indexOf('Show 50 more'));
    // The bar replaces the full-width "more" row.
    expect(screen.findHostByTestId('source:pagination:more')).toBeFalsy();
    await screen.pressByTestIdAsync('source:pagination:more-link');
    expect(onEndReached).toHaveBeenCalledOnce();
  });
});
