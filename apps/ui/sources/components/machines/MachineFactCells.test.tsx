import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

// The device class is a platform boundary; each case names the one it draws.
const device = vi.hoisted(() => ({ type: 'phone' as 'phone' | 'desktop' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
  useDeviceType: () => device.type,
}));

const { MachineFactCells } = await import('./MachineFactCells');

afterEach(() => standardCleanup());

describe('MachineFactCells', () => {
  // D6-6: a phone's Limits read "Limits · Open files 1% · Terminals 14 of 4,096", the value under its own detail line.
  it.each(['phone', 'desktop'] as const)('reads name, value, then detail on a %s', async (type) => {
    device.type = type;
    const screen = await renderScreen(
      <MachineFactCells cells={[{ key: 'limits', testID: 'limits', label: 'Limits', value: 'Terminals 14 of 4,096', detail: 'Open files 1%' }]} />,
    );
    const text = screen.getTextContent();
    const order = ['Limits', 'Terminals 14 of 4,096', 'Open files 1%'].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});
