import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';

import { useSessionSectionMenu } from './useSessionSectionMenu';

const noop = () => {};

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

async function readMenu(kind: 'section' | 'folder') {
  const hook = await renderHook(() =>
    useSessionSectionMenu({
      kind,
      icon: null,
      displayLocked: false,
      memberCount: 3,
      onRename: noop,
      onChangeIcon: noop,
      onRemove: noop,
      onNewSession: noop,
      onNewFolder: noop,
      onArchiveAll: noop,
      onMoveUp: noop,
      onMoveDown: noop,
    }),
  );
  const items = hook.getCurrent().items;
  await hook.unmount();
  return items;
}

describe('a Section’s and a folder’s "…" menu (lab fFolders-secmenu, fFolders-folmenu)', () => {
  it('enables Archive All when the mounted menu receives a complete nonempty count', async () => {
    let memberCount: number | undefined;
    const onArchiveAll = vi.fn();
    const hook = await renderHook(() => useSessionSectionMenu({
      kind: 'folder', icon: null, displayLocked: false, memberCount,
      onRename: noop, onChangeIcon: noop, onRemove: noop, onArchiveAll,
    }));
    try {
      expect(hook.getCurrent().items).toContainEqual(expect.objectContaining({ id: 'archive-all', disabled: true }));
      await hook.getCurrent().onSelect('archive-all');
      expect(onArchiveAll).not.toHaveBeenCalled();
      memberCount = 3;
      await hook.rerender();
      expect(hook.getCurrent().items).toContainEqual(expect.objectContaining({ id: 'archive-all', disabled: false }));
      await hook.getCurrent().onSelect('archive-all');
      expect(onArchiveAll).toHaveBeenCalledOnce();
    } finally {
      await hook.unmount();
    }
  });

  it('explains why Archive All is unavailable while assignment coverage loads', async () => {
    function MenuHarness({ count }: { count?: number }) {
      const menu = useSessionSectionMenu({
        kind: 'folder', icon: null, displayLocked: false, memberCount: count,
        onRename: noop, onChangeIcon: noop, onRemove: noop, onArchiveAll: noop,
      });
      return <DropdownMenu open onOpenChange={noop} items={menu.items} trigger={null}
        onSelect={(itemId) => { void menu.onSelect(itemId); }} />;
    }
    const unavailable = t('sessionsList.folderRemoveCountUnavailable');
    const screen = await renderScreen(<MenuHarness />);
    try {
      expect(screen.getTextContent()).toContain(unavailable);
      await screen.update(<MenuHarness count={0} />);
      expect(screen.getTextContent()).not.toContain(unavailable);
    } finally {
      await screen.unmount();
    }
  });

  it('opens Move to only for a folder, even when a Section receives the same callback', async () => {
    const onMove = vi.fn();
    const mount = (kind: 'section' | 'folder') => renderHook(() => useSessionSectionMenu({
      kind, icon: null, displayLocked: false,
      onRename: noop, onChangeIcon: noop, onRemove: noop, onMove,
    }));

    const section = await mount('section');
    expect(section.getCurrent().items.find(item => item.id === 'move-to')).toBeUndefined();
    await section.getCurrent().onSelect('move-to');
    expect(onMove).not.toHaveBeenCalled();
    await section.unmount();

    const folder = await mount('folder');
    expect(folder.getCurrent().items).toContainEqual(expect.objectContaining({ id: 'move-to', disabled: false }));
    await folder.getCurrent().onSelect('move-to');
    expect(onMove).toHaveBeenCalledOnce();
    await folder.unmount();
  });
  it('creates first, edits next, and ends with archive and the destructive remove', async () => {
    const section = await readMenu('section');
    expect(section.map((item) => [item.id, item.category ?? ''])).toEqual([
      ['new-session', 'create'],
      ['new-folder', 'create'],
      ['rename', 'edit'],
      ['icon', 'edit'],
      ['move-up', 'edit'],
      ['move-down', 'edit'],
      ['archive-all', 'remove'],
      ['remove', 'remove'],
    ]);
    expect(section.find((item) => item.id === 'remove')).toMatchObject({
      destructive: true,
    });
    expect(
      section.find((item) => item.id === 'remove')?.subtitle,
    ).toBeUndefined();
  });

  it('gives a folder no icon of its own and names its rename, archive and delete as the folder’s', async () => {
    const [section, folder] = [
      await readMenu('section'),
      await readMenu('folder'),
    ];
    expect(folder.map((item) => item.id)).toEqual([
      'new-session',
      'new-folder',
      'rename',
      'move-up',
      'move-down',
      'archive-all',
      'remove',
    ]);
    expect(folder.find((item) => item.id === 'remove')).toMatchObject({
      destructive: true,
    });
    for (const id of ['rename', 'archive-all', 'remove']) {
      expect(folder.find((item) => item.id === id)?.title).not.toBe(
        section.find((item) => item.id === id)?.title,
      );
    }
  });
});
