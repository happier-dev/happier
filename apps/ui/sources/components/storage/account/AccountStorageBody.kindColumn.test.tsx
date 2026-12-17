import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { StorageInventoryItemV1, StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';

import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit');
  return createExpoRouterMock({ pathname: () => '/settings/storage', params: () => ({}) }).module;
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit');
  return createModalModuleMock({ confirmResult: true }).module;
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit');
  return createTextModuleMock();
});

import { AccountStorageBody } from './AccountStorageView';
import { projectAccountStorageItems, type AccountStorageItemFilter } from './accountStorageModel';

const DAY = 86_400_000;
const INVENTORY: StorageInventoryV1 = {
  totalBytes: 40_000_000,
  artifactLimitBytes: null,
  unmeasuredKinds: [],
  byKind: { artifacts: 30_000_000, pluginArtifacts: 0, discussionAttachments: 10_000_000, accountPets: 0, pluginCollections: 0 },
  kinds: {
    artifacts: { storedSizeBytes: 30_000_000, itemCount: 2 },
    discussionAttachments: { storedSizeBytes: 10_000_000, itemCount: 2 },
  },
};
const UNNAMED = '33333333-3333-4333-8333-00000000000a';
const PAGE: StorageInventoryItemV1[] = [
  { id: UNNAMED, kind: 'artifacts', storedSizeBytes: 30_000_000, createdAt: Date.now() - DAY,
    location: { kind: 'artifact', artifactId: UNNAMED } },
  { id: 'blob-a', kind: 'discussionAttachments', storedSizeBytes: 6_000_000, createdAt: Date.now() - 2 * DAY,
    location: { kind: 'discussion', discussionId: 'd1', messageId: 'm1', attachmentId: 'blob-a' } },
  { id: 'blob-b', kind: 'discussionAttachments', storedSizeBytes: 4_000_000, createdAt: Date.now() - 3 * DAY,
    location: { kind: 'discussion', discussionId: 'd1', messageId: 'm2', attachmentId: 'blob-b' } },
];
// The Artifact's header batch settled without a readable header.
const ITEMS = projectAccountStorageItems(PAGE, new Map([[UNNAMED, null]]));
const KIND_HEAD = 'artifacts.browser.storageView.items.kind';
const ARTIFACT_KIND = 'artifacts.browser.storageView.kinds.itemNames.artifacts';
const UNTITLED = 'artifacts.untitled';

function textOf(node: ReactTestInstance | null): string {
  if (node === null) return '';
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('|');
}

async function renderTable(filter: AccountStorageItemFilter) {
  const items = filter === 'all' ? ITEMS : ITEMS.filter((item) => item.kind === filter);
  const screen = await renderScreen(
    <AppPaneProvider>
      <AccountStorageBody inventory={INVENTORY} status="ready" onRetry={() => {}} items={items}
        filter={filter} onFilter={() => {}} onMore={null} />
    </AppPaneProvider>,
  );
  await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
  await act(async () => {
    invokeTestInstanceHandler(screen.findHostByTestId('storage:collection:stage'), 'onLayout',
      { nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } } });
  });
  return screen;
}

describe('Settings › Storage, Biggest items table (VISUAL-PASS-RELAUNCH3 D2)', () => {
  // The UI SYSTEM ORCH ruling of 2026-12-17 17:47 UTC amends the D2 table fallback.
  it('names an unnamed Artifact Untitled and shows its kind once in the table', async () => {
    const screen = await renderTable('all');
    try {
      await vi.waitFor(() => expect(textOf(screen.findHostByTestId(`storage:item:${UNNAMED}`))).toContain(ARTIFACT_KIND));
      expect(screen.getTextContent()).toContain(KIND_HEAD);
      const row = textOf(screen.findHostByTestId(`storage:item:${UNNAMED}`)).split('|');
      expect(row).toContain(UNTITLED);
      expect(row.filter((text) => text === ARTIFACT_KIND)).toHaveLength(1);
      expect(row.indexOf(UNTITLED)).toBeLessThan(row.indexOf(ARTIFACT_KIND));
    } finally {
      await screen.unmount();
    }
  });

  it('drops the Kind column where the filter leaves one single-item kind, and keeps it for Artifacts', async () => {
    const attachments = await renderTable('discussionAttachments');
    try {
      await vi.waitFor(() => expect(screen(attachments, 'storage:item:discussionAttachments-blob-a')).not.toBeNull());
      expect(attachments.getTextContent()).not.toContain(KIND_HEAD);
    } finally {
      await attachments.unmount();
    }
    const artifacts = await renderTable('artifacts');
    try {
      await vi.waitFor(() => expect(screen(artifacts, `storage:item:${UNNAMED}`)).not.toBeNull());
      expect(artifacts.getTextContent()).toContain(KIND_HEAD);
    } finally {
      await artifacts.unmount();
    }
  });
});

function screen(rendered: Awaited<ReturnType<typeof renderScreen>>, testID: string) {
  return rendered.findHostByTestId(testID);
}
