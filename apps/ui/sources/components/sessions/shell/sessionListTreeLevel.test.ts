import { describe, expect, it } from 'vitest';

import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionSectionGroupKey } from '@/sync/domains/session/organization/sections';

import { isSessionListHeaderDirectlyUnderParent, resolveSessionListTreeLevel } from './sessionListTreeLevel';

type Header = Extract<SessionListIndexItem, { type: 'header' }>;
type Row = Extract<SessionListIndexItem, { type: 'session' }>;

const workspace = {
  t: 'workspaceScope',
  serverId: 'srv',
  machineId: 'm',
  rootPath: '/repo',
} as unknown as NonNullable<Header['workspace']>;
const header = (fields: Partial<Header>): Header => ({
  type: 'header',
  title: 'x',
  ...fields,
});
const row = (fields: Partial<Row>): Row => ({
  type: 'session',
  sessionId: 's',
  serverId: 'srv',
  ...fields,
});

/**
 * Owner rule (UI system pass, 2026-12-01): a section label (Needs you, Sessions, a named section) does not indent its
 * rows; a folder (a Project group such as Storefront, and its subfolders) indents its children one step per level.
 */
describe('session list tree level', () => {
  it('indents the folder heading at each level under the Section edge', () => {
    const groupKey = buildSessionSectionGroupKey({ serverId: 'srv', sectionId: 'nested' });
    expect(resolveSessionListTreeLevel(header({ headerKind: 'folder', groupKey, folderDepth: 1 }))).toBe(1);
    expect(resolveSessionListTreeLevel(row({ groupKind: 'folder', groupKey, folderDepth: 2 }))).toBe(2);
    expect(resolveSessionListTreeLevel(header({ headerKind: 'folder', groupKey, folderDepth: 2 }))).toBe(2);
    expect(resolveSessionListTreeLevel(row({ groupKind: 'folder', groupKey, folderDepth: 3 }))).toBe(3);
  });
  it('keeps section labels and their rows flush', () => {
    expect(
      resolveSessionListTreeLevel(header({ headerKind: 'sessions' })),
    ).toBe(0);
    expect(
      resolveSessionListTreeLevel(header({ headerKind: 'attention' })),
    ).toBe(0);
    expect(resolveSessionListTreeLevel(row({ groupKind: 'attention' }))).toBe(
      0,
    );
    expect(resolveSessionListTreeLevel(row({ groupKind: 'active' }))).toBe(0);
    expect(resolveSessionListTreeLevel(row({}))).toBe(0);
    const sectionKey = buildSessionSectionGroupKey({
      serverId: 'srv',
      sectionId: 'sec',
    } as Parameters<typeof buildSessionSectionGroupKey>[0]);
    expect(
      resolveSessionListTreeLevel(
        header({ headerKind: 'folder', groupKey: sectionKey, folderDepth: 0 }),
      ),
    ).toBe(0);
    expect(
      resolveSessionListTreeLevel(
        row({
          groupKind: 'folder',
          groupKey: sectionKey,
          folderDepth: 1,
          workspace,
        }),
      ),
    ).toBe(0);
  });

  it('indents a Project group’s rows one step and each subfolder level one more', () => {
    expect(resolveSessionListTreeLevel(header({ headerKind: 'project' }))).toBe(
      0,
    );
    expect(resolveSessionListTreeLevel(row({ groupKind: 'project' }))).toBe(1);
    expect(
      resolveSessionListTreeLevel({
        type: 'workflow_run',
        runId: 'r',
        serverId: 'srv',
        groupKind: 'project',
      }),
    ).toBe(1);
    // With the Project's folders laid out: its root rows, a top folder, that folder's rows, a subfolder's rows.
    expect(
      resolveSessionListTreeLevel(
        row({ groupKind: 'folder', groupKey: 'g', folderDepth: 0, workspace }),
      ),
    ).toBe(1);
    expect(
      resolveSessionListTreeLevel(
        header({
          headerKind: 'folder',
          groupKey: 'g',
          folderDepth: 0,
          workspace,
        }),
      ),
    ).toBe(1);
    expect(
      resolveSessionListTreeLevel(
        row({ groupKind: 'folder', groupKey: 'g', folderDepth: 1, workspace }),
      ),
    ).toBe(2);
    expect(
      resolveSessionListTreeLevel(
        header({
          headerKind: 'folder',
          groupKey: 'g',
          folderDepth: 1,
          workspace,
        }),
      ),
    ).toBe(2);
    expect(
      resolveSessionListTreeLevel(
        row({ groupKind: 'folder', groupKey: 'g', folderDepth: 2, workspace }),
      ),
    ).toBe(3);
  });

  it('sits a heading tight under its parent label, never under a sibling or a row', () => {
    const key = (sectionId: string) => buildSessionSectionGroupKey({ serverId: 'srv', sectionId });
    const release = header({ headerKind: 'folder', groupKey: key('release'), folderDepth: 0 });
    const hotfixes = header({ headerKind: 'folder', groupKey: key('hotfixes'), folderDepth: 1 });
    const relay = header({ headerKind: 'folder', groupKey: key('relay'), folderDepth: 2 });
    const sibling = header({ headerKind: 'folder', groupKey: key('drafts'), folderDepth: 2 });
    expect(isSessionListHeaderDirectlyUnderParent(release, hotfixes)).toBe(true);
    expect(isSessionListHeaderDirectlyUnderParent(hotfixes, relay)).toBe(true);
    expect(isSessionListHeaderDirectlyUnderParent(relay, sibling)).toBe(false);
    expect(isSessionListHeaderDirectlyUnderParent(row({ groupKind: 'folder', groupKey: key('hotfixes'), folderDepth: 1 }), relay)).toBe(false);
    // A Project's folder under the Project label, and a Project label under a section label.
    const project = header({ headerKind: 'project', workspace });
    expect(isSessionListHeaderDirectlyUnderParent(project, header({ headerKind: 'folder', workspace, folderDepth: 0 }))).toBe(true);
    expect(isSessionListHeaderDirectlyUnderParent(header({ headerKind: 'sessions' }), project)).toBe(true);
    expect(isSessionListHeaderDirectlyUnderParent(undefined, hotfixes)).toBe(false);
  });
});
