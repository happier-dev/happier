import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { act } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { StyleSheet } from 'react-native';
import { HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX } from '@happier-dev/plugin-ui/presentation/pageMetrics';

const viewport = vi.hoisted(() => ({ klass: 'medium' as 'compact' | 'medium' }));
// The window size is the platform boundary that makes this a phone.
vi.mock('@/utils/platform/useViewportClass', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/platform/useViewportClass')>()),
  useViewportClass: () => viewport.klass,
}));

const { SessionRowLayoutEditor } = await import('./SessionRowLayoutEditor');
const { SessionRowLayoutPreview } = await import('./SessionRowLayoutPreview');
const { SelectionTiles } = await import('@/components/ui/forms/SelectionTiles');
const { SelectionListFilterChip } = await import('@/components/ui/selectionList/SelectionListFilterChips');

const initial = storage.getState();
afterEach(() => {
  viewport.klass = 'medium';
  standardCleanup();
  storage.setState(initial, true);
});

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
      lifetime={null}
      onClose={vi.fn()}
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
    // Each tile previews the row itself, and the draft is previewed twice more (Sidebar, Phone), so the row's title
    // appears once per tile and once per preview.
    expect(
      screen.getTextContent().split(t('sessionRowLayout.previewTitle')).length - 1,
    ).toBe(6);
  });

  // UI system R1 R3-1 (Plan 02 U2, lab t3 round 3): the person sees the real row at the widths it is drawn at.
  it('previews the draft as the real row at the sidebar column width and at phone width, following the chosen layout', async () => {
    const screen = await renderEditor();
    const previewOf = (surface: 'sidebar' | 'phone') => {
      const frame = screen.findByTestId(`session-row-layout-draft-preview:${surface}`);
      expect(frame).not.toBeNull();
      // The testkit's screen query resolves memo components; scope it to this frame by its ancestry.
      const rows = screen.findAllByType(SessionRowLayoutPreview).filter((row) => {
        for (let node = row.parent; node; node = node.parent) if (node === frame) return true;
        return false;
      });
      expect(rows).toHaveLength(1);
      return { frame: frame!, layout: rows[0]!.props.layout };
    };
    expect(previewOf('sidebar').layout).toEqual({ preset: 'calm' });
    expect(previewOf('phone').layout).toEqual({ preset: 'calm' });
    expect(StyleSheet.flatten(previewOf('sidebar').frame.props.style).width).toBe(HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX);
    await screen.pressByTestIdAsync('session-row-layout-preset:detailed');
    expect(previewOf('sidebar').layout).toEqual({ preset: 'detailed' });
    expect(previewOf('phone').layout).toEqual({ preset: 'detailed' });
  });

  it('leaves the preview to the tiles on a phone, where each tile is already a row at the list width', async () => {
    viewport.klass = 'compact';
    const screen = await renderEditor();
    expect(screen.findByTestId('session-row-layout-draft-preview:sidebar')).toBeNull();
    expect(screen.findByTestId('session-row-layout-draft-preview:phone')).toBeNull();
    expect(screen.findAllByType(SessionRowLayoutPreview)).toHaveLength(4);
  });

  it('draws each preset tile wide enough for the real row to read untruncated (one sidebar column)', async () => {
    const screen = await renderEditor();
    const tiles = screen.findByType(SelectionTiles);
    expect(tiles.props.minimumTileWidth).toBe(HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX);
  });

  it('gives every slot chip a leading glyph, so a line reads by icon before word', async () => {
    const screen = await renderEditor();
    await screen.pressByTestIdAsync('session-row-layout-preset:custom');
    const slotChips = screen.findAllByType(SelectionListFilterChip)
      .map((node) => node.props.filter)
      .filter((filter) => filter.testID?.startsWith('session-row-move-') && !filter.testID.startsWith('session-row-move-spacer'));
    expect(slotChips.length).toBeGreaterThan(8);
    for (const filter of slotChips) expect(filter.icon, filter.testID).toBeTruthy();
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
