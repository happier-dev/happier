import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { t } from '@/text';
import type { ScheduledWorkflowRow } from '@/components/workflows/triggers/scheduledWorkflowRows';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { describeOpenTerminals } = await import('./MachineTerminalsSummaryRow');
const { selectNextMachineRun } = await import('../runs/MachineRunsSummaryRow');
const { describeMachineIsolationTileDetail } = await import('../security/isolation/machineIsolationSummary');
const { describeMemoryGuardTile } = await import('../guard/guardPresentation');
const { SessionsNeedYouLine } = await import('./MachineWorkHereSection');
const { describeMachineSandboxNames } = await import('./machineThisMachineSummaries');
const { renderScreen } = await import('@/dev/testkit');

it('says how many Sessions need the person beside those working', async () => {
    const screen = await renderScreen(React.createElement(SessionsNeedYouLine, { working: '3 working', needsYou: 1 }));
    expect(screen.getTextContent()).toBe(`3 working · ${t('machineDetailPage.workHere.needYou', { count: 1 })}`);
});

it('names the sandboxes it knows and leaves out one without launch facts', () => {
    expect(describeMachineSandboxNames([{ launch: { name: 'web' } }, {}, { launch: { name: 'ios' } }])).toBe('web · ios');
    expect(describeMachineSandboxNames([{}])).toBeNull();
});

it('names the folders of the running terminals once and leaves ended ones out', () => {
    expect(describeOpenTerminals([
        { cwd: '/home/leeroy/storefront', ended: false },
        { cwd: 'C:\\work\\billing-api', ended: false },
        { cwd: '/home/leeroy/storefront/', ended: false },
        { cwd: '/home/leeroy/old', ended: true },
    ])).toBe(`${t('machineDetailPage.workHere.terminalsOpen', { count: 3 })} · storefront, billing-api`);
    expect(describeOpenTerminals([{ cwd: '/home/leeroy/old', ended: true }])).toBe(t('machineDetailPage.workHere.terminalsNone'));
});

it('takes the next scheduled run of this computer only, never one that is due or runs elsewhere', () => {
    const row = (key: string, machineId: string, nextRunAt: number | null) => ({ key, set: { placements: [{ machineId, directory: '/work' }] },
        trigger: { nextRunAt } }) as unknown as ScheduledWorkflowRow; // The selector reads placement and time only.
    const rows = [row('due', 'here', 90), row('elsewhere', 'there', 110), row('next', 'here', 120), row('later', 'here', 130)];
    expect(selectNextMachineRun(rows, 'here', 100)?.key).toBe('next');
    expect(selectNextMachineRun(rows, 'other', 100)).toBeNull();
});

it('says how long a sandbox is kept only when every kind of work agrees, and a separate user only once it is in effect', () => {
    const sandbox = (lifecycle: 'fresh' | 'persistent') => ({ kind: 'sandbox' as const, configuredSandboxId: 'box', lifecycle });
    const policy = (sessions: unknown, rest: unknown) => ({ workKinds: { sessions, botsChannels: rest, automationsWorkflows: rest } }) as never;
    const authority = (placement: string | null, kind: string | null) => ({ separateUsers: { placement }, isolation: kind && { kind } }) as never;
    const none = authority('daemon', null);
    const directly = { kind: 'directly' as const };
    expect(describeMachineIsolationTileDetail({ policy: policy(sandbox('fresh'), sandbox('fresh')), authority: none })).toBe(t('machineDetailPage.isolation.newEachTime'));
    expect(describeMachineIsolationTileDetail({ policy: policy(sandbox('fresh'), directly), authority: none })).toBeNull();
    expect(describeMachineIsolationTileDetail({ policy: policy(directly, directly), authority: none })).toBeNull();
    expect(describeMachineIsolationTileDetail({ policy: policy(directly, directly), authority: authority('member', 'applying') })).toBeNull();
    expect(describeMachineIsolationTileDetail({ policy: policy(directly, directly), authority: authority('member', 'effective') }))
        .toBe(t('machineDetailPage.setupTiles.separateUser'));
});

it('promises that Guard frees memory only where the machine reports pressure and the rule is on now', () => {
    const memoryGuard = (over: object) => ({ memoryGuard: { enabled: true, actAt: 'critical', pausedUntil: null, ...over } }) as never;
    expect(describeMemoryGuardTile(memoryGuard({}), true, 100)).toBe(t('machineDetailPage.setupTiles.guardAtCritical'));
    expect(describeMemoryGuardTile(memoryGuard({ actAt: 'elevated' }), true, 100)).toBe(t('machineDetailPage.setupTiles.guardAtElevated'));
    expect(describeMemoryGuardTile(memoryGuard({}), false, 100)).toBeNull();
    expect(describeMemoryGuardTile(memoryGuard({ enabled: false }), true, 100)).toBeNull();
    expect(describeMemoryGuardTile(memoryGuard({ pausedUntil: 200 }), true, 100)).toBeNull();
    expect(describeMemoryGuardTile(memoryGuard({ pausedUntil: 90 }), true, 100)).toBe(t('machineDetailPage.setupTiles.guardAtCritical'));
});
