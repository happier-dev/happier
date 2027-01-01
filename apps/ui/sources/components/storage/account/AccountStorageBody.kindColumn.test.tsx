import * as React from 'react';
import { Dimensions } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { StorageInventoryItemV1, StorageInventoryV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import { invokeTestInstanceHandler, renderScreen } from '@/dev/testkit';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { createInboxApprovalArtifactFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import { createAccountNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit');
  return createExpoRouterMock({ pathname: () => '/settings/storage', params: () => ({}), router: { push } }).module;
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit');
  return createModalModuleMock({ confirmResult: true }).module;
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

import { AccountStorageBody } from './AccountStorageView';
import { projectAccountStorageItems, type AccountStorageArtifactHeader, type AccountStorageItemFilter } from './accountStorageModel';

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
const VIEW_ONLY_HEADER = {
  id: UNNAMED, title: null, isDecrypted: true,
  rawHeader: { kind: REVIEW_ARTIFACT_KIND_V1 }, headerVersion: 1, seq: 1, createdAt: 0, updatedAt: 0,
} satisfies AccountStorageArtifactHeader;
const PAGE: StorageInventoryItemV1[] = [
  { id: UNNAMED, kind: 'artifacts', storedSizeBytes: 30_000_000, createdAt: Date.now() - DAY,
    location: { kind: 'artifact', artifactId: UNNAMED } },
  { id: 'blob-a', kind: 'discussionAttachments', storedSizeBytes: 6_000_000, createdAt: Date.now() - 2 * DAY,
    location: { kind: 'discussion', discussionId: 'd1', messageId: 'm1', attachmentId: 'blob-a' } },
  { id: 'blob-b', kind: 'discussionAttachments', storedSizeBytes: 4_000_000, createdAt: Date.now() - 3 * DAY,
    location: { kind: 'discussion', discussionId: 'd1', messageId: 'm2', attachmentId: 'blob-b' } },
];
const KIND_HEAD = 'artifacts.browser.storageView.items.kind';
const ARTIFACT_KIND = 'artifacts.browser.storageView.kinds.itemNames.artifacts';
const DOCUMENT_KIND = 'artifacts.browser.kindOne.document';
const UNTITLED = 'artifacts.untitled';

function textOf(node: ReactTestInstance | null): string {
  if (node === null) return '';
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('|');
}

async function renderTable(filter: AccountStorageItemFilter, header: AccountStorageArtifactHeader = null, width = 1200) {
  const projected = projectAccountStorageItems(PAGE, new Map([[UNNAMED, header]]));
  const items = filter === 'all' ? projected : projected.filter((item) => item.kind === filter);
  const screen = await renderScreen(
    <AppPaneProvider>
      <AccountStorageBody inventory={INVENTORY} status="ready" onRetry={() => {}} items={items}
        filter={filter} onFilter={() => {}} onMore={null} />
    </AppPaneProvider>,
  );
  await vi.waitFor(() => expect(screen.findHostByTestId('storage:collection:stage')).not.toBeNull());
  await act(async () => {
    invokeTestInstanceHandler(screen.findHostByTestId('storage:collection:stage'), 'onLayout',
      { nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } } });
  });
  return screen;
}

describe('Settings › Storage, Biggest items table (VISUAL-PASS-RELAUNCH3 D2)', () => {
  // The UI SYSTEM ORCH ruling of 2026-12-17 17:47 UTC amends the D2 table fallback.
  it.each([
    { source: 'omitted', header: null },
    { source: 'view-only', header: VIEW_ONLY_HEADER },
  ])('shows an unnamed Artifact kind in the table with an $source header', async ({ header }) => {
    const screen = await renderTable('all', header);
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

  it('names an Artifact the browser does not list (an Account notice) by its title and fills Kind', async () => {
    // Every new Account holds Account notices: readable headers with a title and no Artifact browser row.
    const notice = { ...VIEW_ONLY_HEADER, title: 'Welcome to Happier', rawHeader: { kind: 'account_notice.v1' } };
    const screen = await renderTable('all', notice);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(`storage:item:${UNNAMED}`)).not.toBeNull());
      const row = textOf(screen.findHostByTestId(`storage:item:${UNNAMED}`)).split('|');
      expect(row).toContain('Welcome to Happier');
      expect(row.filter((text) => text === ARTIFACT_KIND)).toHaveLength(1);
    } finally {
      await screen.unmount();
    }
  });

  it('names what another person’s check told you without that person’s words', async () => {
    const notice = createAccountNoticeArtifactFixture({ id: UNNAMED, header: { title: 'Your alert is above 5', page: undefined,
      source: { kind: 'host', topic: 'shared_chart_check', event: 'noticed', occurredAtMs: 1, chartRef: { artifactId: 'chart-1' } } } });
    const screen = await renderTable('all', notice);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(`storage:item:${UNNAMED}`)).not.toBeNull());
      const row = textOf(screen.findHostByTestId(`storage:item:${UNNAMED}`)).split('|');
      expect(row).toContain('sharedChecks.noticed');
      expect(row).not.toContain('Your alert is above 5');
    } finally {
      await screen.unmount();
    }
  });

  it('opens a stored Account notice on its Inbox page', async () => {
    const notice = createAccountNoticeArtifactFixture({ id: UNNAMED, header: { page: undefined } });
    const screen = await renderTable('all', notice);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(`storage:item:${UNNAMED}`)).not.toBeNull());
      await screen.pressByTestIdAsync(`storage:item:${UNNAMED}`);
      expect(push).toHaveBeenLastCalledWith(expect.stringMatching(new RegExp(`^/inbox\\?item=.*${UNNAMED}$`)));
    } finally {
      await screen.unmount();
    }
  });

  it('opens a stored approval request on its Inbox page', async () => {
    const artifact = createInboxApprovalArtifactFixture({ id: UNNAMED });
    const screen = await renderTable('all', artifact);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(`storage:item:${UNNAMED}`)).not.toBeNull());
      push.mockClear();
      await screen.pressByTestIdAsync(`storage:item:${UNNAMED}`);
      expect(push).toHaveBeenLastCalledWith(expect.stringMatching(new RegExp(`^/inbox\\?item=approval.*${UNNAMED}$`)));
    } finally {
      await screen.unmount();
    }
  });

  it('names that Account notice the same way on a phone, with its kind on the line (J56)', async () => {
    vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
    const notice = { ...VIEW_ONLY_HEADER, title: 'Welcome to Happier', rawHeader: { kind: 'account_notice.v1' } };
    const screen = await renderTable('all', notice, 358);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(`storage:item:${UNNAMED}:line`)).not.toBeNull());
      expect(textOf(screen.findHostByTestId(`storage:item:${UNNAMED}`)).split('|')).toContain('Welcome to Happier');
      expect(textOf(screen.findHostByTestId(`storage:item:${UNNAMED}:line`))).toBe(ARTIFACT_KIND);
    } finally {
      await screen.unmount();
      vi.restoreAllMocks();
    }
  });

  it('names that Account notice the same way on the Map', async () => {
    const notice = { ...VIEW_ONLY_HEADER, title: 'Welcome to Happier', rawHeader: { kind: 'account_notice.v1' } };
    const screen = await renderTable('all', notice);
    try {
      await screen.pressByTestIdAsync('storage:shape:map');
      const findMap = () => screen.findHostByTestId('storage:map');
      await vi.waitFor(() => expect(findMap()).not.toBeNull());
      const mapStage = findMap()!.findAll(node => typeof node.type === 'string' && typeof node.props.onLayout === 'function')[0];
      await act(async () => {
        invokeTestInstanceHandler(mapStage, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 320 } } });
      });
      await vi.waitFor(() => expect(textOf(findMap())).toContain('Welcome to Happier'));
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the authored title of a document whose name matches its kind label', async () => {
    const screen = await renderTable('all', { ...VIEW_ONLY_HEADER, title: DOCUMENT_KIND, rawHeader: {} });
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(`storage:item:${UNNAMED}`)).not.toBeNull());
      const row = textOf(screen.findHostByTestId(`storage:item:${UNNAMED}`)).split('|');
      expect(row).toContain(DOCUMENT_KIND);
      expect(row).not.toContain(UNTITLED);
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
