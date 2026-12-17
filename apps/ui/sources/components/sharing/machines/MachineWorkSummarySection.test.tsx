import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
  text: async () => vi.importActual<typeof import('@/text')>('@/text'),
});
afterEach(() => standardCleanup());

describe('MachineWorkSummarySection', () => {
  it('describes the mixed script and run count as neutral active work', async () => {
    const { describeMachineWorkCounts } = await import('./MachineWorkSummarySection');
    expect(
      describeMachineWorkCounts({ sessions: 2, tasks: 1, terminals: 1 }),
    ).toBe('2 sessions · 1 active work item · 1 terminal');
    expect(
      describeMachineWorkCounts({ sessions: 1, tasks: 0, terminals: 0 }),
    ).toBe('1 session');
  });

  it('counts the people at work, without navigation or a zero for unavailable work', async () => {
    const { MachineWorkSummarySection } = await import('./MachineWorkSummarySection');
    const unavailable = await renderScreen(
      <MachineWorkSummarySection
        testID="work"
        machineName="devbox"
        state={{ kind: 'summary', summary: { kind: 'unavailable' } }}
        onRetry={() => undefined}
      />,
    );
    expect(unavailable.findByTestId('work.unavailable')).not.toBeNull();
    expect(unavailable.findByTestId('work.empty')).toBeNull();
    expect(unavailable.findByTestId('work.retry')).not.toBeNull();
    // Nobody is counted while the work is unknown.
    expect(unavailable.findByTestId('work.people')).toBeNull();
    await act(async () => { unavailable.tree.unmount(); });

    // The machine page is a page list: its section headers carry the title accessory.
    const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
    const current = await renderScreen(
      <ListPresentationProvider value="page"><MachineWorkSummarySection
        testID="work"
        machineName="devbox"
        state={{
          kind: 'summary',
          summary: {
            kind: 'current',
            requesters: [
              {
                accountId: 'bob',
                displayName: 'Bob',
                sessions: 0,
                tasks: 2,
                terminals: 0,
              },
              {
                accountId: 'ana',
                displayName: 'Ana Ruiz',
                sessions: 2,
                tasks: 1,
                terminals: 1,
              },
              {
                accountId: 'idle',
                displayName: 'Idle',
                sessions: 0,
                tasks: 0,
                terminals: 0,
              },
            ],
          },
        }}
      /></ListPresentationProvider>,
    );
    expect(current.findByTestId('work.ana')).not.toBeNull();
    expect(current.findByTestId('work.bob')).not.toBeNull();
    // The title counts people (lab m-share A "In use by others 2"); each row says how much.
    const people = current.findByTestId('work.people');
    expect(people?.findAll((node) => node.children.includes('2')).length ?? 0).toBeGreaterThan(0);
    expect(current.getTextContent()).not.toContain('active ·');
    for (const accountId of ['ana', 'bob']) {
      const row = current.findByTestId(`work.${accountId}`);
      expect(row?.props.onPress).toBeUndefined();
      expect(row?.props.onClick).toBeUndefined();
    }
    expect(current.findByTestId('work.idle')).toBeNull();
  });

  it('says nobody else is at work in the section line, with no sheet around a lone small state line (1202 §3)', async () => {
    const { MachineWorkSummarySection } = await import('./MachineWorkSummarySection');
    const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
    const { t } = await import('@/text');
    const screen = await renderScreen(<MachineWorkSummarySection testID="work" machineName="devbox"
      state={{ kind: 'summary', summary: { kind: 'current', requesters: [] } }} />);
    expect(screen.findByTestId('work.empty')).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('machineWork.empty', { machine: 'devbox' }));
    expect(screen.findAllByType(SurfaceStateCard)).toHaveLength(0);
    expect(screen.findByTestId('work.people')).toBeNull();
    await act(async () => { screen.tree.unmount(); });
  });

  it('keeps last-known rows readable with an explicit freshness line', async () => {
    const { MachineWorkSummarySection } = await import('./MachineWorkSummarySection');
    const screen = await renderScreen(<MachineWorkSummarySection testID="work" machineName="devbox"
      state={{ kind: 'summary', summary: { kind: 'current', requesters: [{ accountId: 'bob', displayName: 'Bob', sessions: 1, tasks: 0, terminals: 0 }] }, stale: 'unavailable', asOf: 1 }}
      onRetry={() => undefined} />);
    expect(screen.findByTestId('work.bob')).not.toBeNull();
    expect(screen.findByTestId('work.stale')).not.toBeNull();
    expect(screen.findByTestId('work.empty')).toBeNull();
  });

  it('does not advertise a retained empty count as current when a refresh is unavailable', async () => {
    const { MachineWorkSummarySection } = await import('./MachineWorkSummarySection');
    const screen = await renderScreen(<MachineWorkSummarySection testID="work" machineName="devbox"
      state={{ kind: 'summary', summary: { kind: 'current', requesters: [] }, stale: 'unavailable', asOf: 1 }} />);
    expect(screen.findByTestId('work.empty') !== null).toBe(false);
    expect(screen.findByTestId('work.unavailable') !== null).toBe(true);
    expect(screen.findByTestId('work.stale') !== null).toBe(false);
  });
});
