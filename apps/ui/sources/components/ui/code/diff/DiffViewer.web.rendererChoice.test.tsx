import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { storage } from '@/sync/domains/state/storageStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

// The external renderer SDK's chunk is the boundary: count whether a surface requests it at all.
const pierreChunk = vi.hoisted(() => ({ requested: 0 }));
vi.mock('@pierre/diffs', () => {
  pierreChunk.requested += 1;
  return new Promise(() => {});
});
const { HappierUnifiedDiffViewer } = await import('./happier/HappierUnifiedDiffViewer');
const unifiedViewerType = Reflect.get(HappierUnifiedDiffViewer, 'type') ?? HappierUnifiedDiffViewer;
const initialState = storage.getState();

/** A plugin's value change (the Workbench Review's cell diff): no file, two lines. */
const VALUE_DIFF = '--- status\n+++ status\n@@ -1 +1 @@\n-draft\n+published\n';

describe('DiffViewer (web) renderer choice with the Pierre preference', () => {
  let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;

  beforeEach(async () => {
    browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
    vi.stubGlobal('Worker', class Worker {});
    storage.setState({ settings: { ...storage.getState().settings, filesDiffRendererMode: 'pierre' } });
  });

  afterEach(() => {
    standardCleanup();
    storage.setState(initialState, true);
    browser?.restore();
  });

  it('draws a pathless inline value diff with the canonical line renderer and never requests the Pierre chunk', async () => {
    const { DiffViewer } = await import('./DiffViewer.web');
    const screen = await renderScreen(<DiffViewer mode="unified" unifiedDiff={VALUE_DIFF} showLineNumbers wrapLines />);
    // Long enough for a requested renderer graph to reach the SDK import (the control below takes far less).
    await new Promise(resolve => setTimeout(resolve, 3_000));
    const code = screen.findByType(unifiedViewerType);
    expect(code?.props.unifiedDiff).toBe(VALUE_DIFF);
    expect(pierreChunk.requested).toBe(0);
    await screen.unmount();
  });

  it('keeps Pierre for a code diff with a file', async () => {
    const { DiffViewer } = await import('./DiffViewer.web');
    const screen = await renderScreen(<DiffViewer mode="unified" unifiedDiff={VALUE_DIFF} filePath="a.ts" />);
    await vi.waitFor(() => expect(pierreChunk.requested).toBe(1));
    await screen.unmount();
  });
});
