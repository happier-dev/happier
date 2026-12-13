import { describe, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit';

import { useSessionSectionMenu } from './useSessionSectionMenu';

const noop = () => {};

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
