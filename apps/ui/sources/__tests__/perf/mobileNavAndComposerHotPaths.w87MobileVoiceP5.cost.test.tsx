import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import {
  buildSessionSwitcherAddressIndex,
  readSessionSwitcherRows,
} from '@/components/navigation/mobile/chrome/lateralSwipe/sessionSwitcherRows';
import { buildServerScopedSessionKey } from '@/sync/domains/session/navigation/sessionNavigationOrder';
import {
  createEphemeralComposerDocumentOwner,
  readComposerDraftDocumentChanges,
} from '@/components/sessions/composer/composerDocumentOwner';
import { collectUserMessageHistoryEntries } from '@/hooks/session/userMessageHistory';
import {
  approvalArtifactSubjectIndexedKindV1,
} from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import {
  projectArtifactInventoryIndex,
  selectNewestOpenApprovalSubjectId,
} from '@/sync/store/domains/artifactInventoryIndex';
import { useUserMessageHistoryEntries } from '@/hooks/session/useUserMessageHistoryEntries';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { storage } from '@/sync/domains/state/storageStore';
import {
  DetailPhoneMoreMenu,
  useDetailPhoneBarPresentation,
  useDetailPhonePlacement,
} from '@/components/navigation/mobile/chrome/bars/detailPhoneNavigation';
import * as voiceSettingsModule from '@/sync/domains/settings/voiceSettings';
import { VoiceDiagnosticsIndicator } from '@/voice/diagnostics/VoiceDiagnosticsIndicator';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/utils/web/reactDomCjs', () => ({ requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }) }));

afterEach(() => {
  standardCleanup();
});

describe('W87 Mobile Navigation, Composer & Store Cost Contracts', () => {
  it('caches Session Switcher address index per immutable server rows object instead of O(N) scanning on every touch start', () => {
    const serverRows: Record<string, unknown> = {};
    for (let i = 0; i < 1_500; i += 1) {
      serverRows[`sess-${i}`] = createSessionFixture({ id: `sess-${i}`, serverId: 'home-a' });
    }
    let ownKeysCalls = 0;
    const trackedRows = new Proxy(serverRows, {
      ownKeys(target) {
        ownKeysCalls += 1;
        return Reflect.ownKeys(target);
      },
    });
    const state = {
      sessionListRowsByServerId: {
        'home-a': trackedRows as never,
      },
    };

    const first = buildSessionSwitcherAddressIndex(state, []);
    expect(first.size).toBe(1_500);
    const key0 = buildServerScopedSessionKey('sess-0', 'home-a');
    expect(first.get(key0)).toEqual({ serverId: 'home-a', sessionId: 'sess-0' });

    ownKeysCalls = 0;
    // 10 repeated gesture touch-starts on the same immutable rows snapshot must hit the cache (0 rescans).
    for (let i = 0; i < 10; i += 1) {
      const next = buildSessionSwitcherAddressIndex(state, [
        { serverId: 'home-a', sessionId: 'extra-sess' },
      ]);
      expect(next.get(key0)).toEqual({ serverId: 'home-a', sessionId: 'sess-0' });
      expect(next.get(buildServerScopedSessionKey('extra-sess', 'home-a'))).toEqual({
        serverId: 'home-a',
        sessionId: 'extra-sess',
      });
    }
    expect(ownKeysCalls).toBe(0);

    // Behavioral parity for row reading
    const rows = readSessionSwitcherRows({
      entries: [{ key: key0, section: 'recent', sessionKey: key0, tabId: null }],
      state: state as never,
      addressByKey: first,
      tabsById: new Map(),
      draftScope: null,
      nowMs: Date.now(),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.target).toMatchObject({ kind: 'session', sessionId: 'sess-0', serverId: 'home-a' });
  });

  it('keeps closed DetailPhoneMoreMenu at 0 re-renders when parent cockpit bar re-renders with spread placement and inline select', async () => {
    const items = [
      {
        id: 'chat',
        title: 'Chat',
        icon: 'chat-circle' as const,
        phonePlacement: 'bar' as const,
        navigation: { kind: 'page' as const, page: 'chat' },
        allowedPlacements: ['pinned'] as const,
      },
      {
        id: 'files',
        title: 'Files',
        icon: 'folder' as const,
        phonePlacement: 'bar' as const,
        navigation: { kind: 'page' as const, page: 'files' },
      },
      {
        id: 'git',
        title: 'Git',
        icon: 'git-branch' as const,
        phonePlacement: 'more' as const,
        navigation: { kind: 'companion' as const, tab: 'git' },
      },
    ];

    const originalMemoType = (DetailPhoneMoreMenu as unknown as { type: (...args: any[]) => any }).type;
    let moreMenuRenderCount = 0;
    const renderSpy = vi.spyOn(DetailPhoneMoreMenu as unknown as { type: (...args: any[]) => any }, 'type')
      .mockImplementation((...args: any[]) => {
        moreMenuRenderCount += 1;
        return originalMemoType(...args);
      });

    function Harness(props: Readonly<{ tick: number }>) {
      void props.tick;
      const placement = useDetailPhonePlacement(items, 'sessionTabBar', 'session');
      // Mirrors ProjectCockpitTabBar & DiscussionCockpitTabBar spreading placement + inline select arrow
      const spreadPlacement = { ...placement };
      const presentation = useDetailPhoneBarPresentation({
        items,
        placement: spreadPlacement,
        address: 'sessionTabBar',
        pageKind: 'session',
        activeId: 'chat',
        select: () => undefined,
        onCustomize: () => undefined,
        native: false,
      });
      return presentation.menu;
    }

    try {
      const screen = await renderScreen(<Harness tick={0} />);
      expect(moreMenuRenderCount).toBe(1);
      moreMenuRenderCount = 0;

      for (let tick = 1; tick <= 8; tick += 1) {
        await screen.update(<Harness tick={tick} />);
      }
      // Old code re-rendered closed DetailPhoneMoreMenu 8/8 times because input.select and spread placement busted memo.
      expect(moreMenuRenderCount).toBe(0);
    } finally {
      renderSpy.mockRestore();
    }
  });

  it('reuses canonical empty arrays and avoids double deep equality checks per composer keystroke', () => {
    const owner = createEphemeralComposerDocumentOwner({
      ref: { kind: 'participantMessage', sessionId: 's-1', instanceId: 'i-1' },
      capabilities: { text: true, references: true, attachments: true, submit: true },
      initialDocument: {
        text: 'hello',
        structuredInputMentions: [],
        composerAttachments: [],
      },
    });

    const initialDoc = owner.read().document;
    for (let i = 0; i < 50; i += 1) {
      owner.replaceDocument({
        text: `hello ${i}`,
        // Callers commonly pass fresh empty array literals on every keystroke.
        structuredInputMentions: [],
        composerAttachments: [],
      });
      const currentDoc = owner.read().document;
      expect(currentDoc.structuredInputMentions).toBe(initialDoc.structuredInputMentions);
      expect(currentDoc.composerAttachments).toBe(initialDoc.composerAttachments);
    }

    // With non-empty mentions, a text + changed-mention replacement should compare mentions once, not twice.
    let mentionPropertyReads = 0;
    const mentionProxy = new Proxy({
      kind: 'partner.reference',
      ref: 'partner:issue-42',
      tokenText: '@issue',
      start: 6,
      end: 12,
      label: 'Issue #42',
    }, {
      ownKeys(target) {
        mentionPropertyReads += 1;
        return Reflect.ownKeys(target);
      },
    });
    owner.replaceDocument({
      text: 'check @issue',
      structuredInputMentions: [mentionProxy as never],
      composerAttachments: [],
    });
    mentionPropertyReads = 0;
    // Keystroke changing both text and mention value (genuinely different mention object).
    const changedMentionProxy = new Proxy({
      kind: 'partner.reference',
      ref: 'partner:issue-99',
      tokenText: '@other',
      start: 6,
      end: 12,
      label: 'Issue #99',
    }, {
      ownKeys(target) {
        mentionPropertyReads += 1;
        return Reflect.ownKeys(target);
      },
    });
    owner.replaceDocument({
      text: 'check @other',
      structuredInputMentions: [changedMentionProxy as never],
      composerAttachments: [],
    });
    // Old code ran pluginJsonValuesEqual inside reconcileComposerDraftDocumentTextReplacement AND AGAIN in readComposerDraftDocumentChanges.
    // On clean HEAD jsonSchemaValues.ts, 1 pluginJsonValuesEqual pass on 2 objects performs 6 ownKeys traps (12 for 2 passes).
    expect(mentionPropertyReads).toBeLessThanOrEqual(6);
    expect(owner.read().document.structuredInputMentions).toEqual([
      expect.objectContaining({ ref: 'partner:issue-99', tokenText: '@other' }),
    ]);

    const changes = readComposerDraftDocumentChanges(
      { text: 'a', structuredInputMentions: [], composerAttachments: [] },
      { text: 'b', structuredInputMentions: [], composerAttachments: [] },
    );
    expect(changes).toEqual({ text: true, structuredInputMentions: false, composerAttachments: false });
  });

  it('skips blank messages before sorting in collectUserMessageHistoryEntries', () => {
    const messages = [
      ...Array.from({ length: 400 }, (_, i) => ({
        kind: 'user-text',
        createdAt: 1_000 + i,
        text: '   \n\t  ',
      })),
      { kind: 'user-text', createdAt: 5_000, text: 'second real prompt' },
      { kind: 'user-text', createdAt: 2_000, text: 'first real prompt' },
    ];

    let compareCalls = 0;
    const originalSort = Array.prototype.sort;
    const sortSpy = vi.spyOn(Array.prototype, 'sort').mockImplementation(function (this: unknown[], compareFn?: (a: any, b: any) => number) {
      if (compareFn) {
        return originalSort.call(this, (a, b) => {
          compareCalls += 1;
          return compareFn(a, b);
        });
      }
      return originalSort.call(this);
    });

    try {
      const entries = collectUserMessageHistoryEntries({
        scope: 'perSession',
        sessionId: 's-1',
        messagesBySessionId: { 's-1': messages as never },
      });
      expect(entries).toEqual(['second real prompt', 'first real prompt']);
      // Only 2 non-blank messages should be sorted (<= 3 comparisons), not 402 messages (> 2000 comparisons).
      expect(compareCalls).toBeLessThanOrEqual(5);
    } finally {
      sortSpy.mockRestore();
    }
  });

  it('selects newest open approval subject ID in a single O(N) pass without sorting all rows', () => {
    const artifacts: Record<string, DecryptedArtifact> = {};
    const changedIds: string[] = [];
    const subjectKey = 'managed_machine_start:m-1';
    for (let i = 0; i < 800; i += 1) {
      const id = `art-${i}`;
      changedIds.push(id);
      const header = {
        kind: 'approval_request.v1',
        approvalStatus: 'open',
        subjectIndexKey: subjectKey,
      };
      artifacts[id] = {
        id,
        header,
        rawHeader: header,
        title: `Approval ${i}`,
        createdAt: i === 612 ? 999_999 : 1_000 + i,
        updatedAt: 2_000 + i,
        seq: i + 1,
        headerVersion: 1,
        bodyVersion: 1,
        isDecrypted: true,
        draft: false,
      } as unknown as DecryptedArtifact;
    }

    const index = projectArtifactInventoryIndex(new Map(), {}, artifacts, changedIds);
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    try {
      const newestId = selectNewestOpenApprovalSubjectId(
        { artifacts, artifactInventoryIndex: index },
        approvalArtifactSubjectIndexedKindV1(subjectKey),
      );
      expect(newestId).toBe('art-612');
      expect(sortSpy).not.toHaveBeenCalled();
    } finally {
      sortSpy.mockRestore();
    }
  });

  it('retains stable snapshot reference in useUserMessageHistoryEntries across unrelated parent re-renders', async () => {
    const hook = await renderHook(
      ({ tick }: Readonly<{ tick: number }>) => {
        void tick;
        return useUserMessageHistoryEntries({
          scope: 'perSession',
          sessionId: 's-hist',
          enabled: true,
        });
      },
      { initialProps: { tick: 0 } },
    );
    const firstSnapshot = hook.getCurrent();
    await hook.rerender({ tick: 1 });
    const secondSnapshot = hook.getCurrent();
    // Old hook returned an unmemoized `{ ...data, loadMore, retry, stop }` object on every render.
    expect(secondSnapshot).toBe(firstSnapshot);
  });

  it('memoizes voiceSettingsParse in VoiceDiagnosticsIndicator across unrelated parent re-renders', async () => {
    const parseSpy = vi.spyOn(voiceSettingsModule, 'voiceSettingsParse');
    storage.setState({
      settings: {
        ...storage.getState().settings,
      },
    });

    function Wrapper(props: Readonly<{ tick: number }>) {
      void props.tick;
      return <VoiceDiagnosticsIndicator sessionId="s-diag" />;
    }

    try {
      const screen = await renderScreen(<Wrapper tick={0} />);
      const initialParses = parseSpy.mock.calls.length;
      expect(initialParses).toBeGreaterThanOrEqual(1);
      parseSpy.mockClear();

      for (let tick = 1; tick <= 6; tick += 1) {
        await screen.update(<Wrapper tick={tick} />);
      }
      // Unrelated parent re-renders with identical rawVoice setting must perform 0 redundant voiceSettingsParse calls.
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }
  });
});
