import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  SessionListHeaderItemWithFacts,
  SessionListRowFactsProvider,
  SessionListRowOrderWithFacts,
  type SessionListRowFacts,
} from './sessionListRowFacts';

const headerRenderCounts = new Map<string, number>();

vi.mock('./sessionListHeaderItem', () => ({
  SessionListHeaderItem: React.memo((props: { item: { groupKey?: string }; projectHeaderViewModel?: unknown; projectHeaderViewModelByGroupKey?: unknown }) => {
    const key = props.item.groupKey ?? 'unknown';
    headerRenderCounts.set(key, (headerRenderCounts.get(key) ?? 0) + 1);
    return null;
  }),
}));

vi.mock('@/components/ui/lists/collection/useCollectionListExtensions', () => ({
  useCollectionListExtensions: () => ({ details: [] }),
}));

describe('sessionListRowFacts render isolation', () => {
  afterEach(() => {
    headerRenderCounts.clear();
    vi.restoreAllMocks();
    standardCleanup();
  });

  it('re-renders only the 1 changed project header when 1 of 5 project header view models updates', async () => {
    const makeVm = (groupKey: string, title: string) => ({
      collapseKey: groupKey,
      legacyWorkspaceKey: groupKey,
      displayTitle: title,
      hasCustomLabel: false,
      scopeHint: null,
      seedSessionId: null,
      workspaceRefId: null,
    }) as any;

    const groupKeys = ['proj-1', 'proj-2', 'proj-3', 'proj-4', 'proj-5'];
    const initialMap = new Map(groupKeys.map((key) => [key, makeVm(key, key)]));

    const makeFacts = (map: ReadonlyMap<string, any>): SessionListRowFacts => ({
      reachableSessionDisplayById: new Map(),
      reachableSessionDisplayByKey: new Map(),
      projectHeaderViewModelState: {
        projectHeaderViewModelByGroupKey: map,
        projectDisplayByKey: new Map(),
        groupProjectByGroupKey: new Map(),
      } as any,
      agentSwitchingByServerId: {},
      pinnedSessionKeys: new Set<string>(),
      nativeContextMenuRowId: null,
      draggedTreeRowId: null,
      webPointerDragActive: false,
      sessionTags: {},
      attentionStandingPolicy: { defaultStanding: false, overridesBySessionKey: {} },
      selection: { sessionId: null, serverId: null, unscopedSelectionIsUnique: true },
    });

    const headerProps = {
      collapsedKeys: {},
      onOpenProject: () => {},
      onCreateSessionFromWorkspaceScope: () => {},
      onAddFolderToWorkspace: () => {},
      onRenameWorkspace: () => {},
      onResetWorkspaceName: () => {},
      onToggleCollapse: () => {},
    };
    const items = groupKeys.map((key) => ({ type: 'header' as const, headerKind: 'project' as const, groupKey: key, title: key }));

    let setFactsRef!: (next: SessionListRowFacts) => void;
    function Harness() {
      const [facts, setFacts] = React.useState(() => makeFacts(initialMap));
      setFactsRef = setFacts;
      return (
        <SessionListRowFactsProvider value={facts}>
          {items.map((item) => (
            <SessionListHeaderItemWithFacts key={item.groupKey} item={item as any} {...headerProps} />
          ))}
        </SessionListRowFactsProvider>
      );
    }

    const screen = await renderScreen(<Harness />);
    try {
      expect(headerRenderCounts.get('proj-1')).toBe(1);
      expect(headerRenderCounts.get('proj-2')).toBe(1);
      headerRenderCounts.clear();

      // Update only proj-2 in a new Map; proj-1, proj-3, proj-4, proj-5 keep identical VM references
      const nextMap = new Map(initialMap);
      nextMap.set('proj-2', makeVm('proj-2', 'Project 2 Updated'));
      await act(async () => {
        setFactsRef(makeFacts(nextMap));
      });

      expect(headerRenderCounts.get('proj-2')).toBe(1);
      expect(headerRenderCounts.get('proj-1') ?? 0).toBe(0);
      expect(headerRenderCounts.get('proj-3') ?? 0).toBe(0);
      expect(headerRenderCounts.get('proj-4') ?? 0).toBe(0);
      expect(headerRenderCounts.get('proj-5') ?? 0).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it('memoizes SessionListRowOrderWithFacts with primitive nextSessionId/nextServerId props', async () => {
    const childRender = vi.fn(() => null);
    const StableChild = React.memo(childRender);
    const facts: SessionListRowFacts = {
      reachableSessionDisplayById: new Map(),
      reachableSessionDisplayByKey: new Map(),
      projectHeaderViewModelState: {
        projectHeaderViewModelByGroupKey: new Map(),
        projectDisplayByKey: new Map(),
        groupProjectByGroupKey: new Map(),
      } as any,
      agentSwitchingByServerId: {},
      pinnedSessionKeys: new Set<string>(),
      nativeContextMenuRowId: null,
      draggedTreeRowId: null,
      webPointerDragActive: false,
      sessionTags: {},
      attentionStandingPolicy: { defaultStanding: false, overridesBySessionKey: {} },
      selection: { sessionId: 'other', serverId: 's1', unscopedSelectionIsUnique: true },
    };

    let triggerParent!: () => void;
    const childEl = <StableChild />;
    function Harness() {
      const [, setTick] = React.useState(0);
      triggerParent = () => setTick((t) => t + 1);
      return (
        <SessionListRowFactsProvider value={facts}>
          <SessionListRowOrderWithFacts followed nextSessionId="sess-2" nextServerId="s1">
            {childEl}
          </SessionListRowOrderWithFacts>
        </SessionListRowFactsProvider>
      );
    }

    const screen = await renderScreen(<Harness />);
    try {
      expect(childRender).toHaveBeenCalledTimes(1);
      await act(async () => { triggerParent(); });
      expect(childRender).toHaveBeenCalledTimes(1);
    } finally {
      await screen.unmount();
    }
  });
});
