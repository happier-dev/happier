import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineFixture, invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { createThemeFixture } from '@/dev/testkit/fixtures/themeFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useMachineAttention } from '@/sync/domains/machines/resources/useMachineAttention';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';

import { MachinesNeedsYouList } from './MachinesNeedsYouList';
import type { MachineAttentionEntry } from './collectMachineAttention';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
afterEach(async () => { await standardCleanup(); });

function entry(level: 'needs_you' | 'look'): MachineAttentionEntry {
    return {
        key: level, serverId: 'home-a', machineId: level, name: `build-box ${level}`, online: true, lastAutomaticAction: null,
        attention: { level, reasons: [{ key: 'memory', metric: 'memory', kind: 'memory_pressure', since: 1, level,
            pressure: level === 'needs_you' ? 'critical' : 'elevated', swapping: false }] },
    } as MachineAttentionEntry;
}

const theme = createThemeFixture() as unknown as { colors: { state: { attention: { textForeground: string }; danger: { textForeground: string } } } };
const colorsOf = (node: { props: { style?: unknown } }): unknown[] => [node.props.style].flat(Infinity as 1)
    .map(style => (style as { color?: unknown } | null)?.color).filter(Boolean);
const listProps = (subjects: readonly MachineAttentionEntry[]) => ({
    keys: subjects.map(entry => entry.key), entriesByKey: new Map(subjects.map(entry => [entry.key, entry])),
});

describe('Machines needing you', () => {
    it('renders each same-named Machine with a separate visible identifier on a phone', async () => {
        const before = storage.getState();
        await selectActiveTestHomeForTests();
        const accountScope = { serverId: getActiveServerSnapshot().serverId, accountId: 'attention-account' };
        const name = 'Shared workshop · Build desk with a long title';
        const ids = ['2c7e0000-0000-4000-8000-000000000001', '50600000-0000-4000-8000-000000000002'];
        const machines = ids.map(id => {
            const machine = createMachineFixture({ id, active: true, activeAt: Date.now() });
            return {
                ...machine,
                metadata: { ...machine.metadata!, host: 'shared-host', displayName: name },
                daemonState: { resources: {
                    v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 },
                    attention: entry('needs_you').attention,
                } },
            };
        });
        function AttentionPage() {
            const attention = useMachineAttention([{
                ...accountScope, accountScope, serverName: 'Attention Home', machines, status: 'idle',
            }]);
            return <MachinesNeedsYouList keys={attention.lookKeys} entriesByKey={attention.entriesByKey} compact onOpen={() => {}} />;
        }
        try {
            await publishMachineInventoryForTest(accountScope, machines);
            const screen = await renderScreen(<AttentionPage />);
            for (const id of ids) {
                const row = screen.findHostByTestId(`machines.needs-you.${accountScope.serverId}.${id}`);
                expect(row?.props.accessibilityLabel).toContain(`${name} · ${id.slice(0, 4)}`);
            }
            const text = screen.findAllByType('Text').map(node => node.props.children);
            expect(text).toContain('2c7e');
            expect(text).toContain('5060');
        } finally {
            await act(async () => { storage.setState(before); });
        }
    });

    it.each([860, 390])('windows the attention header at %i px and reveals the latest row and action', async (width) => {
        const subjects = Array.from({ length: 40 }, (_, index) => ({
            ...entry('needs_you'), key: `m${index}`, machineId: `m${index}`, name: `Machine ${index}`,
        }));
        const changed = { ...subjects[36]!, name: 'Updated machine', attention: { level: 'needs_you', reasons: [{
            key: 'disk', level: 'needs_you', since: 1, metric: 'disk', kind: 'disk_full',
            volumeId: 'data', volumeLabel: 'New data disk',
        }] } } as MachineAttentionEntry;
        const sentences = await import('@/components/machines/summary/machineResourceSentences');
        const prepare = vi.spyOn(sentences, 'describeMachineLookDetail');
        const opened = vi.fn();
        const row = 'machines.needs-you.home-a.m36';
        const compact = width === 390;
        const page = (entries: readonly MachineAttentionEntry[]) => <ItemList testID="machine-page">
            <MachinesNeedsYouList {...listProps(entries)} compact={compact} onOpen={opened} />
        </ItemList>;
        let offset = 0;
        const node = { getBoundingClientRect: () => ({ top: -offset, left: 0, width, height: 2400 }) };
        const screen = await renderScreen(page(subjects), { createNodeMock: (element) => {
            if (element.props.testID === 'machine-page') return { getInnerViewNode: () => node };
            if (element.props.testID === 'machines.needs-you.rows') return node;
            return null;
        } });
        try {
            const scroller = screen.findHostByTestId('machine-page');
            await act(async () => invokeTestInstanceHandler(scroller, 'onLayout', {
                nativeEvent: { layout: { x: 0, y: 0, width, height: 180 } },
            }));
            expect.soft(screen.findAll(node => typeof node.type === 'string'
                && /^machines\.needs-you\.home-a\.m\d+$/.test(String(node.props.testID))).length).toBeLessThan(20);
            expect.soft(screen.findByTestId(row) !== null, 'offscreen detail mounted').toBe(false);
            prepare.mockClear();
            await screen.update(page(subjects.map(entry => entry.key === changed.key ? changed : entry)));
            expect.soft(prepare, 'detail preparation during an offscreen receipt').not.toHaveBeenCalled();
            await act(async () => {
                offset = 1750;
                invokeTestInstanceHandler(scroller, 'onScroll', { nativeEvent: { contentOffset: { x: 0, y: offset } } });
            });
            expect(screen.findHostByTestId(row)?.props.accessibilityLabel).toContain('Updated machine');
            await screen.pressByTestIdAsync(compact ? row : `${row}.action`);
            expect(opened).toHaveBeenLastCalledWith(changed, { id: 'storage', prepare: 'lowDisk', volumeId: 'data' });
        } finally {
            await screen.unmount();
            prepare.mockRestore();
        }
    });

    it('draws the reason word in the one attention amber at both levels, never the failure rose', async () => {
        const screen = await renderScreen(<MachinesNeedsYouList {...listProps([entry('needs_you'), entry('look')])} nowMs={Date.now()} onOpen={() => {}} />);
        const words = screen.findAllByType('Text').filter(node => /memory/i.test(String(node.props.children)) && colorsOf(node).length > 0);
        expect(words.length).toBeGreaterThanOrEqual(2);
        for (const word of words) {
            expect(colorsOf(word)).toContain(theme.colors.state.attention.textForeground);
            expect(colorsOf(word)).not.toContain(theme.colors.state.danger.textForeground);
        }
    });

    it('shows failing services without Vitals and removes the shortcut when services recover', async () => {
        const before = storage.getState();
        await selectActiveTestHomeForTests();
        const accountScope = { serverId: getActiveServerSnapshot().serverId, accountId: 'attention-account' };
        const machine = createMachineFixture({
            id: 'eadc', active: true, activeAt: Date.now(), daemonStateVersion: 1,
            daemonState: { managedServices: { failing: 8 } },
        });
        const opened = vi.fn();
        let reportingCount: number | undefined;
        function AttentionPage() {
            const attention = useMachineAttention([{
                ...accountScope, accountScope, serverName: 'Attention Home', machines: [machine], status: 'idle',
            }]);
            reportingCount = attention.reportingCount;
            return <MachinesNeedsYouList keys={attention.lookKeys} entriesByKey={attention.entriesByKey} onOpen={opened} />;
        }
        try {
            await publishMachineInventoryForTest(accountScope, [machine]);
            const screen = await renderScreen(<AttentionPage />);
            const rowId = `machines.needs-you.${accountScope.serverId}.${machine.id}`;
            expect(screen.findByTestId(rowId)).not.toBeNull();
            expect(reportingCount).toBe(0);
            await screen.pressByTestIdAsync(`${rowId}.action`);
            expect(opened).toHaveBeenLastCalledWith(expect.objectContaining({ machineId: machine.id }), { id: 'services' });
            await act(async () => storage.getState().applyMachines([{ ...machine, daemonStateVersion: 2,
                daemonState: { managedServices: { failing: 0 } } }], true,
            { sourceServerId: accountScope.serverId, sourceAccountId: accountScope.accountId }));
            expect(screen.findByTestId(rowId)).toBeNull();
            await screen.unmount();
        } finally {
            await act(async () => { storage.setState(before); });
        }
    });

    it('says a machine\'s failing services beside its resource reason, so they are counted where it is listed (TH MB-2)', async () => {
        const both = { ...entry('look'), key: 'eadc', machineId: 'eadc', name: 'eadc', failingServices: 8 } as MachineAttentionEntry;
        const screen = await renderScreen(<MachinesNeedsYouList {...listProps([both])} nowMs={Date.now()} onOpen={() => {}} />);
        const row = screen.findByTestId('machines.needs-you.home-a.eadc');
        expect(row).not.toBeNull();
        expect(String(row!.props.accessibilityLabel)).toContain('machineAttention.words.servicesFailing');
    });

    it('on a phone keeps each row light: the row opens its reason\'s tab and no bordered button stands under it', async () => {
        const opened: unknown[] = [];
        const screen = await renderScreen(<MachinesNeedsYouList {...listProps([entry('needs_you'), entry('look')])} nowMs={Date.now()} compact
            onOpen={(_entry, tab) => opened.push(tab)} />);
        expect(screen.findByTestId('machines.needs-you.home-a.needs_you.action')).toBeNull();
        await screen.pressByTestIdAsync('machines.needs-you.home-a.needs_you');
        expect(opened).toEqual([{ id: 'processes', sort: 'memory' }]);
    });
});
