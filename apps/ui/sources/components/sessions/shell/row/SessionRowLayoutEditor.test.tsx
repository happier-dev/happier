import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { act } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { t } from '@/text';
import { StyleSheet } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX } from '@happier-dev/plugin-ui/presentation/pageMetrics';

const viewport = vi.hoisted(() => ({ klass: 'medium' as 'compact' | 'medium' }));
// The window size is the platform boundary that makes this a phone.
vi.mock('@/utils/platform/useViewportClass', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/platform/useViewportClass')>()),
  useViewportClass: () => viewport.klass,
}));

const { SessionRowLayoutEditor } = await import('./SessionRowLayoutEditor');
const { SESSION_ROW_SLOT_LABELS, SessionRowLayoutPreview } = await import('./SessionRowLayoutPreview');
const { SessionRowProgressChip } = await import('./SessionRowReportsChip');
const { SessionRowChangesStat, SessionRowPullRequestChip } = await import('./SessionRowScmDetails');
const { resolveSessionRowPreviewSamples } = await import('./sessionRowPreviewSamples');
const { resolveSessionRowLayout } = await import('@/components/ui/lists/collection/collectionDisplaySettings');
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

/** The words a rendered subtree draws, one host text per line. */
const textOf = (root: ReactTestInstance) => root.findAll((node) => typeof node.type === 'string')
  .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string')).join('\n');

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
    // Each tile previews the row itself with the picker's own words (the draft previews draw sample Sessions).
    expect(
      screen.getTextContent().split(t('sessionRowLayout.previewTitle')).length - 1,
    ).toBe(4);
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
      return { frame: frame!, rows };
    };
    for (const surface of ['sidebar', 'phone'] as const) {
      expect(previewOf(surface).rows.every((row) => row.props.layout.preset === 'calm')).toBe(true);
    }
    expect(StyleSheet.flatten(previewOf('sidebar').frame.props.style).width).toBe(HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX);
    await screen.pressByTestIdAsync('session-row-layout-preset:detailed');
    for (const surface of ['sidebar', 'phone'] as const) {
      expect(previewOf(surface).rows.every((row) => row.props.layout.preset === 'detailed')).toBe(true);
    }
  });

  it('lets the phone preview progress chip yield to the title when app text is enlarged', async () => {
    const { CollectionRowBadges } = await import('@/components/ui/lists/collection/CollectionRowContent');
    const original = resolveSessionRowPreviewSamples()[0]!;
    const sample = { ...original, parts: {}, changes: undefined };
    const screen = await renderScreen(<SessionRowLayoutPreview layout={{ preset: 'calm' }}
      mark="none" words={false} phone sample={sample} />);
    const badgeCount = () => screen.findAllByType(CollectionRowBadges)
      .flatMap(badges => badges.findAll(node => typeof node.type === 'string'
        && node.props.testID?.startsWith('session-row-progress-chip:'))).length;
    expect(badgeCount()).toBe(0);
    await act(async () => storage.getState().applyLocalSettings({ uiFontScale: 1.5 }, { persist: false }));
    expect(screen.findAllByType(SessionRowProgressChip)).toHaveLength(1);
    expect(badgeCount()).toBe(1);
  });

  // UI system boundary review BR-4: the draft is drawn with Sessions as the list will show them, not with slot names.
  it('draws the draft with sample Sessions that carry real values, never the slot names the tiles use', async () => {
    const screen = await renderEditor();
    await screen.pressByTestIdAsync('session-row-layout-preset:detailed');
    const samples = resolveSessionRowPreviewSamples();
    // The slots the chosen layout draws below the title, read from the layout owner.
    const { middle, bottom } = resolveSessionRowLayout({ preset: 'detailed' });
    const shown = [...middle, ...bottom].filter((slot) => slot !== 'spacer');
    expect(new Set(samples.map((sample) => sample.title)).size).toBe(samples.length);
    for (const surface of ['sidebar', 'phone'] as const) {
      const text = textOf(screen.findByTestId(`session-row-layout-draft-preview:${surface}`)!);
      for (const sample of samples) {
        expect(text).toContain(sample.title);
        for (const slot of shown) {
          const part = sample.parts[slot as keyof typeof sample.parts];
          if (part) expect(text).toContain(part.text);
        }
      }
      for (const slot of shown) expect(text).not.toContain(t(SESSION_ROW_SLOT_LABELS[slot as keyof typeof SESSION_ROW_SLOT_LABELS]));
    }
    // The picker's tiles keep naming the slots: they say where things go, not what a Session holds.
    expect(screen.getTextContent()).toContain(t(SESSION_ROW_SLOT_LABELS[shown[0] as keyof typeof SESSION_ROW_SLOT_LABELS]));
  });

  it('puts the mark and the status words back with the layout on Reset, and shows it before saving', async () => {
    storage.setState((state) => ({ settings: { ...state.settings, sessionListIdentityDisplay: 'none',
      sessionListStatusWords: !settingsDefaults.sessionListStatusWords,
      collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'detailed' } } } } }));
    let footerNode: React.ReactNode = null;
    const screen = await renderScreen(<SessionRowLayoutEditor lifetime={null} onClose={vi.fn()}
      setChrome={(chrome) => { footerNode = chrome && 'footer' in chrome ? chrome.footer : null; }} />);
    const draft = () => screen.findAllByType(SessionRowLayoutPreview)[0]!.props;
    expect(draft()).toMatchObject({ mark: 'none', words: !settingsDefaults.sessionListStatusWords, layout: { preset: 'detailed' } });
    const footer = await renderScreen(<>{footerNode}</>);
    await footer.pressByTestIdAsync('session-row-layout-reset');
    expect(draft()).toMatchObject({ mark: settingsDefaults.sessionListIdentityDisplay, words: settingsDefaults.sessionListStatusWords, layout: { preset: 'calm' } });
  });

  it('draws the sample Sessions differently where they hold different things', async () => {
    const screen = await renderEditor();
    await screen.pressByTestIdAsync('session-row-layout-preset:detailed');
    const [, , finished] = resolveSessionRowPreviewSamples();
    const frameText = textOf(screen.findByTestId('session-row-layout-draft-preview:sidebar')!);
    // Only the calm Session draws its age.
    expect(frameText.split(finished!.age!)).toHaveLength(2);
  });

  // UI system boundary review BR-7: the count, pull request and changes are the list's own chips, not redrawn as text.
  it('mounts the real progress, pull request and changes chips from the samples\' typed values', async () => {
    const screen = await renderEditor();
    await screen.pressByTestIdAsync('session-row-layout-preset:detailed');
    const samples = resolveSessionRowPreviewSamples();
    const frame = screen.findByTestId('session-row-layout-draft-preview:sidebar')!;
    const within = (type: React.ComponentType<never>) => screen.findAllByType(type).filter((node) => {
      for (let up = node.parent; up; up = up.parent) if (up === frame) return true;
      return false;
    });
    expect(within(SessionRowPullRequestChip).map((node) => node.props.pullRequest))
      .toEqual(samples.flatMap((sample) => (sample.pullRequest ? [sample.pullRequest] : [])));
    expect(within(SessionRowChangesStat).map((node) => node.props.changes))
      .toEqual(samples.flatMap((sample) => (sample.changes ? [sample.changes] : [])));
    expect(within(SessionRowProgressChip).map((node) => node.props.progress))
      .toEqual(samples.flatMap((sample) => (sample.progress ? [sample.progress] : [])));
  });

  it('draws the draft once on a phone, as the phone list, where the sheet has no Sessions column beside it', async () => {
    viewport.klass = 'compact';
    const screen = await renderEditor();
    expect(screen.findByTestId('session-row-layout-draft-preview:sidebar')).toBeNull();
    expect(screen.findByTestId('session-row-layout-draft-preview:phone')).not.toBeNull();
    // Four picker tiles plus the phone frame's sample Sessions.
    expect(screen.findAllByType(SessionRowLayoutPreview)).toHaveLength(4 + resolveSessionRowPreviewSamples().length);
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

  // UI system boundary review BR-8/BR-10: the editor is a page-anatomy body, so Arrange's explanation reads under its title
  // and before its lanes (the page section's description), not as the sheet's footer.
  it('reads the Arrange explanation under its title, before the lanes', async () => {
    const screen = await renderEditor();
    await screen.pressByTestIdAsync('session-row-layout-preset:custom');
    const text = textOf(screen.findByTestId('session-row-layout-editor')!);
    const order = [t('sessionRowLayout.arrange'), t('sessionRowLayout.arrangeDescription'), t('sessionRowLayout.keepLines')]
      .map((words) => text.indexOf(words));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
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
