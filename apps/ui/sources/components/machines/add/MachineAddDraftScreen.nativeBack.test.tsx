import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';

/** The navigation boundary: the newest removal guard, as React Navigation calls it. */
type RemovalCallback = (event: { data: { action: unknown }; repeat: () => void }) => void;
const removal = {
  prevented: false,
  callback: (() => undefined) as RemovalCallback,
  letPass: vi.fn(),
};
installApprovalCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
  reactNavigation: async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock({
      usePreventRemove: (prevented, callback) => {
        removal.prevented = prevented;
        removal.callback = callback;
        return removal.letPass;
      },
    }),
});
// Load the real route graph outside the per-test budget, as the managed Add test does.
await import('./MachineAddDraftScreen');
beforeEach(() => {
  removal.prevented = false;
  removal.letPass.mockClear();
});
afterEach(() => standardCleanup());

describe('Add machine opened from a composer: native Back', () => {
  async function pressBack(os: 'ios' | 'web', returning: boolean) {
    const { useNativeBackReturnsToComposer } = await import('./MachineAddDraftScreen');
    const { Platform } = await import('react-native');
    const platformOs = Platform.OS;
    (Platform as { OS: string }).OS = os;
    const onReturn = vi.fn();
    const repeat = vi.fn();
    const returningRef = { current: returning };
    function Host() {
      useNativeBackReturnsToComposer(true, returningRef, onReturn);
      return null;
    }
    try {
      const screen = await renderScreen(<Host />);
      const guarded = removal.prevented;
      if (guarded) await act(async () => removal.callback({ data: { action: { type: 'GO_BACK' } }, repeat }));
      const guardedAfter = removal.prevented;
      await screen.unmount();
      return { guarded, guardedAfter, onReturn, repeat };
    } finally {
      (Platform as { OS: string }).OS = platformOs;
    }
  }

  it('returns to the composer once instead of popping to the settings page beneath, then lets the return pass', async () => {
    const back = await pressBack('ios', false);
    expect(back.guarded).toBe(true);
    expect(back.onReturn).toHaveBeenCalledOnce();
    expect(removal.letPass).toHaveBeenCalledOnce();
    expect(back.guardedAfter).toBe(false);
  });

  it('lets a return the screen started itself pass, so it keeps the machine it carries', async () => {
    const back = await pressBack('ios', true);
    expect(back.repeat).toHaveBeenCalledOnce();
    expect(back.onReturn).not.toHaveBeenCalled();
  });

  it('leaves Back alone on the web', async () => {
    const back = await pressBack('web', false);
    expect(back.guarded).toBe(false);
  });
});

describe('Back to a docked composer (native, nested settings stack)', () => {
  it('hands the draft back to the host and leaves the nested stack through its parent, not inside it', async () => {
    const { leaveToDockedComposer } = await import('./MachineAddDraftScreen');
    const order: string[] = [];
    const parentBack = vi.fn(() => order.push('parent.goBack'));
    const back = vi.fn();
    leaveToDockedComposer({
      applyToHost: () => order.push('applyToHost'),
      navigation: { getParent: () => ({ canGoBack: () => true, goBack: parentBack }) },
      back,
    });
    expect(order).toEqual(['applyToHost', 'parent.goBack']);
    expect(back).not.toHaveBeenCalled();
  });

  it('falls back to its own Back when there is no parent to leave through', async () => {
    const { leaveToDockedComposer } = await import('./MachineAddDraftScreen');
    const back = vi.fn();
    leaveToDockedComposer({ applyToHost: vi.fn(), navigation: { getParent: () => undefined }, back });
    expect(back).toHaveBeenCalledOnce();
  });
});
