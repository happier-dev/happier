import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import type { IconName } from '@/components/ui/icons/Icon';
import { WelcomeWays } from '@/components/onboarding/preAuth/WelcomeActionCard';
import { t } from '@/text';

import { StepWaysRow } from './StepFormParts';

// The window: a 320 px phone (the signed-out compact composition) or a computer.
const windowSize = { width: 320 };
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    Dimensions: {
      get: () => ({ width: windowSize.width, height: 844, scale: 2, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/ui/popover/Popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

afterEach(standardCleanup);

const ICONS: readonly IconName[] = ['caret-left', 'key', 'link', 'qr-code', 'camera', 'sparkle', 'arrow-right', 'dots-three'];

function declaredWays(onPress: (index: number) => void) {
  return ICONS.map((iconName, index) => ({
    testID: `way-${index + 1}`,
    title: `Way ${index + 1}`,
    iconName,
    onPress: () => onPress(index + 1),
  }));
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;

/** The row is as wide as its column: a 320 px phone's column, or a computer's. */
function layOut(screen: Screen, width: number) {
  act(() => {
    screen.findByTestId('step-ways-fit')?.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 44 } } });
  });
}

function shownWays(screen: Screen) {
  return ICONS.map((_, index) => `way-${index + 1}`).filter((id) => screen.findByTestId(id) !== null);
}

function moreMenu(screen: Screen) {
  const more = screen.root.findAll((node) => node.props.testID === 'step-ways-more' && node.props.accessibilityLabel != null)[0];
  return { more, menu: screen.findAllByType(DropdownMenu as never)[0] };
}

describe('the sign-in ways row', () => {
  // VISUAL-E round 12: on a 320 px phone eight 44 px wells pushed New account (the last way) off-screen.
  it('keeps every way reachable on a narrow phone: the ways that fit, then the rest behind More in their declared order', async () => {
    windowSize.width = 320;
    const pressed: number[] = [];
    const screen = await renderScreen(<StepWaysRow label="Ways in" ways={declaredWays((index) => pressed.push(index))} />);

    // Five 44 px wells and More fit 320 px with at least an s8 gap; six and More do not.
    layOut(screen, 320);
    expect(shownWays(screen)).toEqual(['way-1', 'way-2', 'way-3', 'way-4', 'way-5']);
    const { more, menu } = moreMenu(screen);
    expect(more?.props.accessibilityLabel).toBe(t('settingsAccount.accountServiceMoreWays'));
    expect((menu?.props.items as { id: string; title: string }[]).map((item) => [item.id, item.title]))
      .toEqual([['way-6', 'Way 6'], ['way-7', 'Way 7'], ['way-8', 'Way 8']]);

    // Choosing a folded way runs that way's own action.
    await act(async () => { menu?.props.onSelect('way-8'); });
    expect(pressed).toEqual([8]);
  });

  // On a computer the row may reach past the doors' column (owner 2026-11-19), so a 380 px column folds nothing.
  it('keeps every way on the line on a computer, whatever its column measures', async () => {
    windowSize.width = 1440;
    const screen = await renderScreen(<StepWaysRow label="Ways in" ways={declaredWays(() => {})} />);
    layOut(screen, 380);
    expect(shownWays(screen)).toHaveLength(ICONS.length);
    expect(moreMenu(screen).more).toBeUndefined();
  });

  it('folds the welcome ways the same way, and a folded way is admitted like a well', async () => {
    const pressed: number[] = [];
    windowSize.width = 320;
    const screen = await renderScreen(<WelcomeWays compact label="Ways in" ways={declaredWays((index) => pressed.push(index))} />);
    layOut(screen, 320);
    expect(shownWays(screen)).toEqual(['way-1', 'way-2', 'way-3', 'way-4', 'way-5']);
    const { menu } = moreMenu(screen);
    await act(async () => { menu?.props.onSelect('way-6'); });
    expect(pressed).toEqual([6]);
  });
});
