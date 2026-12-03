import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { act } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

const { SessionRowLayoutEditor } = await import('./SessionRowLayoutEditor');

const initial = storage.getState();
afterEach(() => {
  standardCleanup();
  storage.setState(initial, true);
});

const lifetime = {
  scope: null,
  isCurrent: () => true,
  onRetire: () => ({ dispose: () => {} }),
} as never;

async function renderEditor() {
  storage.setState((state) => ({
    settings: {
      ...state.settings,
      collectionDisplayPreferencesV1: {
        sessionWork: { rowLayout: { preset: 'calm' } },
      },
    },
  }));
  return renderScreen(
    <SessionRowLayoutEditor
      lifetime={lifetime}
      onClose={vi.fn()}
      {...({} as never)}
    />,
  );
}

const tileChecked = (
  screen: Awaited<ReturnType<typeof renderEditor>>,
  id: string,
) =>
  screen.findByTestId(`session-row-layout-preset:${id}`)?.props
    .accessibilityState?.checked;

describe('SessionRowLayoutEditor', () => {
  it('offers each layout as a tile of the real row, the saved layout chosen', async () => {
    const screen = await renderEditor();
    for (const id of ['compact', 'calm', 'detailed', 'custom']) {
      expect(
        screen.findByTestId(`session-row-layout-preset:${id}`),
      ).not.toBeNull();
    }
    expect(tileChecked(screen, 'calm')).toBe(true);
    expect(tileChecked(screen, 'detailed')).toBe(false);
    // Each tile previews the row itself, so the row's title appears once per layout.
    expect(
      screen.getTextContent().split(t('sessionRowLayout.previewTitle')).length - 1,
    ).toBe(4);
  });

  it('chooses a preset from its tile, and Custom opens the lane editor', async () => {
    const screen = await renderEditor();
    expect(screen.findByTestId('session-row-lane-top')).toBeNull();
    await screen.pressByTestIdAsync('session-row-layout-preset:detailed');
    expect(tileChecked(screen, 'detailed')).toBe(true);
    expect(tileChecked(screen, 'calm')).toBe(false);
    expect(screen.findByTestId('session-row-lane-top')).toBeNull();
    await screen.pressByTestIdAsync('session-row-layout-preset:custom');
    expect(tileChecked(screen, 'custom')).toBe(true);
    expect(screen.findByTestId('session-row-lane-top')).not.toBeNull();
  });

  it('moves a slot to another line from its chip, and adds and removes a spacer on a line', async () => {
    const { SelectionListFilterChip } = await import('@/components/ui/selectionList/SelectionListFilterChips');
    const screen = await renderEditor();
    await screen.pressByTestIdAsync('session-row-layout-preset:custom');
    const chip = (testID: string) => screen.findAllByType(SelectionListFilterChip)
      .find((node) => node.props.filter.testID === testID)?.props.filter;
    const inLane = (lane: string, testID: string) =>
      screen.findByTestId(`session-row-lane-${lane}`)?.findAll((node) => node.props.testID === testID).length ?? 0;
    expect(inLane('top', 'session-row-move-status')).toBeGreaterThan(0);
    await act(async () => chip('session-row-move-status')!.onChange('middle'));
    expect(inLane('top', 'session-row-move-status')).toBe(0);
    expect(inLane('middle', 'session-row-move-status')).toBeGreaterThan(0);
    // The title stays on the top line: its chip offers no other line.
    expect(chip('session-row-move-title')!.options.filter((option: { disabled?: boolean }) => !option.disabled)
      .map((option: { id: string }) => option.id)).toEqual(['top']);
    await act(async () => chip('session-row-add-spacer-bottom')!.onPress());
    expect(chip('session-row-move-spacer:0')).toBeDefined();
    await act(async () => chip('session-row-move-spacer:0')!.onChange('remove'));
    expect(chip('session-row-move-spacer:0')).toBeUndefined();
  });
});
