import { describe, expect, it, vi } from 'vitest';

import { buildDiscussionCheckInMenuAction } from './discussionCheckInMenu';

function settings(
  overrides: Partial<
    Parameters<typeof buildDiscussionCheckInMenuAction>[0]['settings']
  > = {},
) {
  return {
    status: 'ready' as const,
    override: undefined,
    saving: false,
    canManage: true,
    ...overrides,
  };
}

describe('Discussion check-in menu action', () => {
  it('is absent for a reader who cannot manage the Discussion', () => {
    expect(
      buildDiscussionCheckInMenuAction({
        settings: settings({ canManage: false }),
        onSetOverride: vi.fn(),
      }),
    ).toBeNull();
  });

  it('leaves the inherited choice to the receiving Session, then stops pausing this Discussion only', () => {
    const onSetOverride = vi.fn();
    const action = buildDiscussionCheckInMenuAction({
      settings: settings(),
      onSetOverride,
    })!;
    expect(action.checked).toBe(false);
    expect(action.disabled).toBe(false);
    expect(action.subtitle).toBeUndefined();
    action.onSelect();
    expect(onSetOverride).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('shows Never as checked and clears the override when chosen again', () => {
    const onSetOverride = vi.fn();
    const action = buildDiscussionCheckInMenuAction({
      settings: settings({ override: { afterTurns: null } }),
      onSetOverride,
    })!;
    expect(action.checked).toBe(true);
    action.onSelect();
    expect(onSetOverride).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('names a Discussion-specific count, which is not Never, and replaces it with Never', () => {
    const onSetOverride = vi.fn();
    const action = buildDiscussionCheckInMenuAction({
      settings: settings({ override: { afterTurns: 3 } }),
      onSetOverride,
    })!;
    expect(action.checked).toBe(false);
    expect(action.subtitle).toContain('3');
    action.onSelect();
    expect(onSetOverride).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('cannot be chosen while the setting is unread, unavailable or saving', () => {
    for (const state of [
      settings({ status: 'loading' }),
      settings({ status: 'unavailable' }),
      settings({ saving: true }),
    ]) {
      const action = buildDiscussionCheckInMenuAction({
        settings: state,
        onSetOverride: vi.fn(),
      })!;
      expect(action.disabled).toBe(true);
      expect(action.checked).toBeUndefined();
    }
    expect(
      buildDiscussionCheckInMenuAction({
        settings: settings({ saving: true }),
        onSetOverride: vi.fn(),
      })!.loading,
    ).toBe(true);
  });
});
