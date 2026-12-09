import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { ScmWorkingSnapshot, Session } from '@/sync/domains/state/storageTypes';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
installNewSessionComponentsCommonModuleMocks();

const { SameFolderWorktreeHint } = await import('./SameFolderWorktreeHint');

describe('SameFolderWorktreeHint W53-C render cost contract', () => {
  afterEach(() => storage.setState({ sessions: {}, isDataReady: false }));

  it('triggers 0 re-renders across 50 unrelated session updates while reacting immediately to same-folder working changes', async () => {
    const now = Date.now();
    const initialSessions: Record<string, Session> = {};
    for (let i = 0; i < 20; i += 1) {
      initialSessions[`other-${i}`] = createSessionFixture({
        id: `other-${i}`,
        serverId: 'home',
        active: true,
        thinking: false,
        activeAt: now,
        updatedAt: now,
        metadata: { path: `/w/unrelated-${i}`, host: 'mac', machineId: 'm1' } as never,
      });
    }
    const sameFolderSession = createSessionFixture({
      id: 'same-folder',
      serverId: 'home',
      active: true,
      thinking: false,
      activeAt: now,
      updatedAt: now,
      metadata: { path: '/w/app', host: 'mac', machineId: 'm1' } as never,
    });
    initialSessions[sameFolderSession.id] = sameFolderSession;
    storage.setState({ sessions: initialSessions, isDataReady: true });

    const quickCreateWorktreeRef = { current: vi.fn() };
    const sameFolderSelectedRef = { current: null };
    const snapshot = { repo: { isRepo: true, backendId: 'git' }, branch: { head: 'main' } } as ScmWorkingSnapshot;

    let commitCount = 0;
    const screen = await renderScreen(
      <React.Profiler id="same-folder-hint" onRender={() => { commitCount += 1; }}>
        <SameFolderWorktreeHint
          serverId="home"
          machineId="m1"
          path="/w/app"
          machineHomeDir={null}
          machinePlatform="linux"
          snapshot={snapshot}
          checkoutCreationDraft={null}
          quickCreateWorktreeRef={quickCreateWorktreeRef}
          sameFolderSelectedRef={sameFolderSelectedRef}
        />
      </React.Profiler>,
    );

    expect(screen.findByTestId('same-folder-own-worktree')).toBeNull();
    const baselineCommits = commitCount;

    for (let tick = 1; tick <= 50; tick += 1) {
      const targetId = `other-${tick % 20}`;
      await act(async () => {
        const current = storage.getState().sessions;
        storage.setState({
          sessions: {
            ...current,
            [targetId]: {
              ...current[targetId]!,
              thinking: tick % 2 === 0,
              thinkingAt: now + tick * 1000,
              activeAt: now + tick * 1000,
              updatedAt: now + tick * 1000,
            },
          },
        });
      });
    }

    const unrelatedCommits = commitCount - baselineCommits;
    expect(unrelatedCommits).toBe(0);

    await act(async () => {
      const current = storage.getState().sessions;
      storage.setState({
        sessions: {
          ...current,
          [sameFolderSession.id]: {
            ...current[sameFolderSession.id]!,
            thinking: true,
            thinkingAt: now + 60_000,
            activeAt: now + 60_000,
            updatedAt: now + 60_000,
          },
        },
      });
    });
    expect(screen.findByTestId('same-folder-own-worktree')).toBeTruthy();

    await screen.unmount();
  });
});
