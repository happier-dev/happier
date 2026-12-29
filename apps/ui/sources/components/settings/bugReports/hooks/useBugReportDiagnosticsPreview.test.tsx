import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { installBugReportHooksCommonModuleMocks } from './bugReportHooksTestHelpers';

const alert = vi.hoisted(() => vi.fn(async () => {}));
const show = vi.hoisted(() => vi.fn(() => 'preview'));
installBugReportHooksCommonModuleMocks({
  modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { alert, show } }).module,
});
const { useBugReportDiagnosticsPreview } = await import('./useBugReportDiagnosticsPreview');
afterEach(async () => { await standardCleanup(); alert.mockClear(); show.mockClear(); });

describe('diagnostic preview collection lifecycle', () => {
  it.each(['success', 'failure'] as const)('leaves the composer before collection %s', async (outcome) => {
    type Collection = Awaited<ReturnType<Parameters<typeof useBugReportDiagnosticsPreview>[0]['collectDiagnosticsArtifacts']>>;
    const collection = createDeferred<Collection>();
    const hook = await renderHook(() => useBugReportDiagnosticsPreview({
      disabled: false, includeDiagnostics: true, selectedKinds: ['ui-mobile'],
      collectDiagnosticsArtifacts: () => collection.promise,
    }));
    let preview: Promise<void> | undefined;
    await act(async () => { preview = hook.getCurrent().handlePreview(); });
    expect(hook.getCurrent().previewing).toBe(true);
    await hook.unmount();
    await act(async () => {
      if (outcome === 'success') collection.resolve({
        artifacts: [], environment: { appVersion: '1.0', platform: 'web', deploymentType: 'cloud' },
      });
      else collection.reject(new Error('Collection failed'));
      await preview;
    });
    expect(show).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('does not present an obsolete preview or error when the report selection supersedes collection', async () => {
    const superseded = Object.assign(new Error('bug_report_diagnostics_superseded'), { name: 'AbortError' });
    const hook = await renderHook(() => useBugReportDiagnosticsPreview({
      disabled: false, includeDiagnostics: true, selectedKinds: ['ui-mobile'],
      collectDiagnosticsArtifacts: async () => { throw superseded; },
    }));
    await act(async () => hook.getCurrent().handlePreview());
    expect(show).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
    expect(hook.getCurrent().previewing).toBe(false);
  });
});
