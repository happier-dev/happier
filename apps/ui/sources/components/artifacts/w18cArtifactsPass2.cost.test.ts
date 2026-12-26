import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, invokeTestInstanceHandler, renderHook, renderScreen } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock().module;
});
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock().module;
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import * as useArtifactOperationsModule from './useArtifactOperations';
import { ArtifactsBrowser } from './ArtifactsBrowserScreen';
import {
  admitDocEditOperation,
  holdDocEditApproval,
  releaseDocEditOperation,
  resetDocEditOperationsForTests,
  settleDocEditUndo,
  subscribeDocEditOperation,
  useDocEditOperation,
  useDocEditRestoredVersion,
} from './docEditOperation';
import type { ArtifactActionsClient } from './artifactActionsClient';

afterEach(() => {
  resetDocEditOperationsForTests();
  vi.restoreAllMocks();
});

function makeArtifacts(count: number): DecryptedArtifact[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `art-${index}`,
    title: `Document ${index}`,
    isDecrypted: true,
    header: { title: `Document ${index}` },
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    body: `Body ${index}`,
    createdAt: 100000 - index * 1000,
    updatedAt: 100000 - index * 1000,
    access: 'owner',
    storageMode: 'plain',
  }));
}

describe('W18-C UI Artifacts & Collaborative Docs Pass 2 cost contracts', () => {
  it('hoists useArtifactOperations out of CollectionRow so mounting N rows does not call it N times', async () => {
    const N = 20;
    const artifacts = makeArtifacts(N);
    const opsSpy = vi.spyOn(useArtifactOperationsModule, 'useArtifactOperations');

    const screen = await renderScreen(
      React.createElement(InjectedAuthProvider, {
        credentials: null,
        children: React.createElement(AppPaneProvider, {
          children: React.createElement(ArtifactsBrowser, {
            artifacts,
            folders: null,
            loaded: true,
            loadFailed: false,
            onRetry: () => {},
            usage: null,
          }),
        }),
      }),
    );
    try {
      await act(async () => {
        invokeTestInstanceHandler(screen.findHostByTestId('artifacts:collection:stage'), 'onLayout', {
          nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 800 } },
        });
      });
      // Old code mounted useArtifactOperations inside every CollectionRow (>= 20+ calls).
      // Hoisted code mounts it only at the browser + selection bar (<= 4 calls across initial + layout commits).
      expect(opsSpy.mock.calls.length).toBeLessThanOrEqual(6);
    } finally {
      await screen.unmount();
    }
  });

  it('isolates docEditOperation listeners and hooks per proposal key (0 unrelated wakes)', async () => {
    const unrelatedListener = vi.fn();
    const targetListener = vi.fn();
    const unsubOther = subscribeDocEditOperation('srv:acct:proposal-1', unrelatedListener);
    const unsubTarget = subscribeDocEditOperation('srv:acct:proposal-0', targetListener);
    const renderCounts = Array.from({ length: 16 }, () => 0);
    function Probe({ index }: Readonly<{ index: number }>) {
      renderCounts[index] = (renderCounts[index] ?? 0) + 1;
      useDocEditOperation(`srv:acct:proposal-${index}`);
      return null;
    }

    const screen = await renderScreen(
      React.createElement(
        React.Fragment,
        null,
        ...Array.from({ length: 16 }, (_, index) => React.createElement(Probe, { key: index, index })),
      ),
    );
    try {
      const baseline = [...renderCounts];
      await act(async () => {
        admitDocEditOperation('srv:acct:proposal-0', 'accept');
        holdDocEditApproval('srv:acct:proposal-0', 'approval-1');
        settleDocEditUndo('srv:acct:proposal-0', { headerVersion: 2, bodyVersion: 3 });
        releaseDocEditOperation('srv:acct:proposal-0');
      });
      // Only key 0 listeners fire; unrelated keys receive 0 notifications and 0 extra renders.
      expect(targetListener).toHaveBeenCalledTimes(4);
      expect(unrelatedListener).toHaveBeenCalledTimes(0);
      for (let i = 1; i < 16; i += 1) {
        expect(renderCounts[i]).toBe(baseline[i]);
      }
    } finally {
      unsubOther();
      unsubTarget();
      await screen.unmount();
    }
  });

  it('does not re-fetch listRevisions on every subsequent doc edit once accepted+1 is already checked', async () => {
    const listRevisions = vi.fn(async () => ({
      ok: true as const,
      value: {
        artifactId: 'doc-1',
        retentionCount: 10,
        revisions: [{ bodyVersion: 16, body: 'Other edit', createdAt: 100, sizeBytes: 10 }],
      },
    }));
    const client = { listRevisions } as unknown as ArtifactActionsClient;

    let bodyVersion = 17;
    const hook = await renderHook(() =>
      useDocEditRestoredVersion(client, 'doc-1', 14, 15, {
        revision: { headerVersion: bodyVersion, bodyVersion },
      }),
    );
    try {
      await flushHookEffects();
      expect(listRevisions).toHaveBeenCalledTimes(1);
      expect(hook.getCurrent()).toBeNull();

      // Subsequent edits (18, 19, 20, 21) cannot retroactively turn superseded version 16 into an Undo.
      for (const nextVersion of [18, 19, 20, 21]) {
        bodyVersion = nextVersion;
        await hook.rerender();
        await flushHookEffects();
      }
      expect(listRevisions).toHaveBeenCalledTimes(1);
    } finally {
      await hook.unmount();
    }
  });
});
