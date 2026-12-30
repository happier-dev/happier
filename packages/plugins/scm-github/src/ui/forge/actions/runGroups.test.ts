// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createForgeCiConformanceVectorsV1 } from '@happier-dev/triage-protocol/ci/testing/v1';
import { githubActionsRunGroupKeyV1, githubActionsRunsWindowV1, useGithubLocalDayStartMsV1 } from './runGroups.js';

const translate = (_key: string, fallback: string) => fallback;

describe('the Actions runs window', () => {
  it('offers the read owner’s next page as the list’s continuation while GitHub has more', () => {
    const loadMore = vi.fn();
    const window = githubActionsRunsWindowV1({ continuation: 'cursor-2', incomplete: null }, translate, { loadMore, busy: true });
    expect(window.kind).toBe('partial');
    if (window.kind !== 'partial') return;
    expect(window.continuations).toHaveLength(1);
    expect(window.continuations[0]?.busy).toBe(true);
    window.continuations[0]?.load();
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it('stays honestly incomplete, with nothing to press, when the page was cut short without a cursor', () => {
    const window = githubActionsRunsWindowV1({ continuation: null, incomplete: 'projection_truncated' }, translate, { loadMore: vi.fn(), busy: false });
    expect(window.kind).toBe('unavailable');
  });

  it('is complete when GitHub returned every run', () => {
    expect(githubActionsRunsWindowV1({ continuation: null, incomplete: null }, translate, null).kind).toBe('complete');
  });
});

describe('the Actions local day', () => {
  it.each([[2, 8], [10, 1]])('rolls over at local midnight and groups a run from the previous day (%s/%s)', (month, day) => {
    const at = (date: number, hour = 0, minute = 0) => new Date(2026, month, date, hour, minute).getTime();
    const run = createForgeCiConformanceVectorsV1().github.run;
    const finished = { ...run, state: { phase: 'completed', outcome: 'success', outcomeBucket: 'passed', nativeLabel: 'success' } as const };
    const flag = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousFlag = flag.IS_REACT_ACT_ENVIRONMENT;
    flag.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(at(day, 23, 59));
    const host = document.createElement('div');
    const root = createRoot(host);
    function Heading() { return String(useGithubLocalDayStartMsV1()); }
    try {
      act(() => root.render(createElement(Heading)));
      expect(host.textContent).toBe(String(at(day)));
      act(() => { vi.advanceTimersByTime(60_000); });
      expect.soft(host.textContent).toBe(String(at(day + 1)));
      expect.soft(githubActionsRunGroupKeyV1({ ...finished, createdAtMs: at(day, 0, 30) }, at(day + 1))).toBe('yesterday');
      expect(githubActionsRunGroupKeyV1({ ...finished, createdAtMs: at(day - 1, 23, 30) }, at(day + 1))).toBe('week');
    } finally {
      act(() => root.unmount());
      vi.useRealTimers();
      flag.IS_REACT_ACT_ENVIRONMENT = previousFlag;
    }
  });
});
