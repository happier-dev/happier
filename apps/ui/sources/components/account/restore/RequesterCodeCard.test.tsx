import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { RequesterCodeCard } from './RequesterCodeCard';
import { PAIRING_QR_PALETTE } from '@/components/auth/pairing/pairingQrPalette';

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

const LINK = 'happier://pair?v=2&code=approve-from-a-device';

describe('RequesterCodeCard', () => {
  it('mounts the focal frame while the requester is generating and keeps it when the code arrives', async () => {
    const screen = await renderScreen(
      <RequesterCodeCard link={null} qrAvailable={false} expiresAtMs={null} approved={false} />,
    );
    const frame = screen.findHostByTestId('restore-requester-qr-pending');
    expect(frame).toBeTruthy();
    expect(screen.findHostByTestId('restore-requester-qr')).toBeNull();
    const pill = screen.findHostByTestId('restore-requester-status');
    expect(pill).toBeTruthy();

    await act(async () => screen.update(
      <RequesterCodeCard link={LINK} qrAvailable expiresAtMs={Date.now() + 290_000} approved={false} />,
    ));
    const ready = screen.findHostByTestId('restore-requester-qr');
    expect(ready).toBe(frame);
    expect(ready?.props).toMatchObject({
      accessible: true,
      accessibilityRole: 'image',
      accessibilityLabel: expect.stringMatching(/\S/),
    });
    expect(ready?.props.accessibilityLabel).not.toContain(LINK);
    expect(screen.findHostByTestId('restore-requester-status')).toBe(pill);
  });

  // M4: approval keeps the code where it was under a check, and the one status line says so in place.
  it('keeps the shown code under a check and turns the wait into Approved in the same status line', async () => {
    const screen = await renderScreen(
      <RequesterCodeCard
        link={LINK}
        qrAvailable
        expiresAtMs={Date.now() + 290_000}
        approved={false}
      />,
    );
    expect(screen.findHostByTestId('restore-requester-countdown')).toBeTruthy();
    expect(screen.findHostByTestId('restore-requester-approved-check')).toBeFalsy();

    await act(async () => screen.update(
      <RequesterCodeCard link={LINK} qrAvailable expiresAtMs={null} approved />,
    ));

    expect(screen.findHostByTestId('restore-requester-qr')).toBeTruthy();
    expect(
      screen.findHostByTestId('restore-requester-approved-check'),
    ).toBeTruthy();
    expect(screen.findHostByTestId('restore-requester-approved')).toBeTruthy();
    expect(screen.findHostByTestId('restore-requester-countdown')).toBeFalsy();
    expect(screen.findAllHostsByTestId('restore-requester-status')).toHaveLength(1);
  });

  it('draws the Approved check with at least 3:1 contrast against its disc', async () => {
    const screen = await renderScreen(
      <RequesterCodeCard link={LINK} qrAvailable expiresAtMs={null} approved />,
    );
    const check = screen.findHostByTestId('restore-requester-approved-check');
    const disc = check?.findAll((node) => typeof node.type === 'string'
      && typeof flattenStyle(node.props.style)?.backgroundColor === 'string')[0];
    const discColor = flattenStyle(disc?.props.style)?.backgroundColor as string;
    expect(contrastRatio(discColor, PAIRING_QR_PALETTE.paper)).toBeGreaterThanOrEqual(3);
  });
});

function flattenStyle(style: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
  return style && typeof style === 'object' ? style as Record<string, unknown> : undefined;
}

function contrastRatio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
