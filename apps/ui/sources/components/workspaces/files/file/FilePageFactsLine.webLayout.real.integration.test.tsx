// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

/** An open file's name, folders and author, as a browser fits them into a narrow pane and a phone. */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
  const mock = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
  const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return { ...mock, default: { ...mock.default, View: native.View, Text: native.Text, ScrollView: native.ScrollView } };
});

installWebLayoutBridge();

const LONG_FOLDERS = 'this-is-a-long-fixture-path-to-check-the-authorship/another-long-directory/modal/authorship.txt';
const REPOSITORY_FOLDERS = 'apps/ui/sources/components/settings/modal/authorship.txt';

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function measureHeader(width: number, filePath: string, phone = false, added = 0) {
  const { DetailsTabHeader } = await import('@/components/appShell/panes/details/header/DetailsTabHeader');
  const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
  const { FilePageBreadcrumb, buildFilePageCrumbs, readFilePageCrumbsText } = await import('./FilePageBreadcrumb');
  const { FilePageAttributionFact } = await import('./FilePageAttributionFact');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <View testID="pane" style={{ width }}>
      <SurfaceStateSizeProvider size={phone ? 'phone' : undefined}>
        <DetailsTabHeader testID="header" title="authorship.txt"
          leading={<View style={{ width: 18, height: 18 }} />}
          metaLeading={<FilePageBreadcrumb filePath={filePath} onOpenFolder={() => {}} testID="folders" />}
          metaLeadingText={readFilePageCrumbsText(filePath)}
          meta={[{ key: 'status', text: 'New, not tracked yet' },
            ...(added ? [{ key: 'stat', kind: 'diffStat' as const, added, removed: 0 }] : [])]}
          metaTrailing={<FilePageAttributionFact testID="author" agentName="Claude" requesterName={null} updatedAt={Date.now()} separated />}
          menu={<View testID="actions" style={{ width: 28, height: 28 }} />}
        />
      </SurfaceStateSizeProvider>
    </View>,
  ));
  const layout = await measureWebLayout(host, { viewport: { width: Math.max(width, 400), height: 300 }, settle: (replay) => act(replay) });
  return { layout, lastFolder: `folders-${buildFilePageCrumbs(filePath).length - 1}` };
}

describe("an open file's facts line", () => {
  it.each([
    { width: 370, filePath: LONG_FOLDERS }, { width: 600, filePath: LONG_FOLDERS },
    { width: 370, filePath: REPOSITORY_FOLDERS }, { width: 390, filePath: LONG_FOLDERS, phone: true },
  ])('shortens the folders before the author and keeps the last folder ($width px, $filePath)', async ({ width, filePath, phone }) => {
    const { layout, lastFolder } = await measureHeader(width, filePath, phone);
    const author = layout.rect('author');
    const folders = layout.rect('folders');
    // Whole: its box is as wide as its words, inside the pane, and on nobody else.
    expect(author.text).toBe('Updated by Claude just now');
    expect(author.scrollWidth!).toBeLessThanOrEqual(author.clientWidth!);
    expect(author.width).toBeGreaterThan(100);
    expect(author.right).toBeLessThanOrEqual(layout.rect('pane').right - 8);
    if (!phone) {
      expect(author.right).toBeLessThanOrEqual(layout.rect('actions').left + 0.5);
      expect(folders.right).toBeLessThanOrEqual(author.left + 0.5);
    }
    // The last folder reads whole; the ones before it end in dots.
    const last = layout.rect(lastFolder);
    expect(last.width).toBeGreaterThan(25);
    expect(last.right).toBeLessThanOrEqual(folders.right + 0.5);
    expect(folders.right).toBeLessThanOrEqual(layout.rect('pane').right - 8);
  });

  // A phone clips the facts to whole lines, so a row past the last one is as unread as one cut in half.
  it.each([
    { width: 390, added: 0 }, { width: 390, added: 1 }, { width: 390, added: 1284 }, { width: 360, added: 1284 },
  ])('shows every row of a phone file\'s facts whole ($width px, +$added)', async ({ width, added }) => {
    const { layout } = await measureHeader(width, LONG_FOLDERS, true, added);
    const shown = layout.rect('header.subtitle');
    const author = layout.rect('author');
    expect(author.text).toBe('Updated by Claude just now');
    expect(author.scrollWidth!).toBeLessThanOrEqual(author.clientWidth!);
    expect(author.right).toBeLessThanOrEqual(shown.right + 0.5);
    for (const fact of ['folders', 'author']) {
      expect(layout.rect(fact).top).toBeGreaterThanOrEqual(shown.top - 0.5);
      expect(layout.rect(fact).bottom).toBeLessThanOrEqual(shown.bottom + 0.5);
    }
  });

  it('ends the author in dots, inside the pane, once the folders have no room left to give', async () => {
    const { layout } = await measureHeader(210, LONG_FOLDERS);
    const author = layout.rect('author');
    expect(author.right).toBeLessThanOrEqual(layout.rect('actions').left + 0.5);
    // Its own one-line box is what gave way, and that box ends its words in dots; a wrapper would cut them.
    expect(author.scrollWidth!).toBeGreaterThan(author.clientWidth!);
    expect(author.width).toBeGreaterThan(20);
  });
});
