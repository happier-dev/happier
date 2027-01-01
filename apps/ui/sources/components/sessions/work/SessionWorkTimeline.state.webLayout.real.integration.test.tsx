// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildHappierWorkTimeline, HappierWorkStatusWord, HappierWorkTimelineView } from '@happier-dev/plugin-ui/presentation';

import { useWorkTheme, WORK_HOST } from '@/components/work/workTheme';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
    await act(async () => root?.unmount());
    host?.remove();
    root = null;
    host = null;
});

const DETAIL = 'Wants approval: Run the whole set of checks once more';

function Timeline(props: Readonly<{ name: string; state: string; width: number; size: 'phone' | 'page' }>) {
    const theme = useWorkTheme();
    const timeline = buildHappierWorkTimeline<never>({
        lead: { key: 'lead', title: 'Lead', agentId: null, startedAtMs: 0 }, events: [],
        branches: [{ key: 'helper', title: props.name, agentId: null, starterKey: 'lead', startedAtMs: 5, end: { kind: 'ongoing' } }],
    });
    return (
        <View style={{ width: props.width }}>
            <HappierWorkTimelineView<never> timeline={timeline} size={props.size} live width={props.width} formatTime={() => '14:20'} unknownTimeLabel="Time unknown"
                theme={theme} host={WORK_HOST} renderMark={() => null} accessibilityLabel="Timeline" testIDPrefix="timeline"
                describe={item => item.kind === 'now' && item.line
                    ? { title: [{ name: props.name }], detail: DETAIL,
                        trailing: <HappierWorkStatusWord testID="state" tone="attention" theme={theme} host={WORK_HOST}>{props.state}</HappierWorkStatusWord> }
                    : { title: ['Lead'] }} />
        </View>
    );
}

describe('how a helper stands on the Timeline', () => {
    it.each([
        ['phone', 358, 'Print desk', 'Permission required'],
        ['phone', 358, 'Kundenbewertungen der Druckerei', 'Permission required'],
        ['page', 760, 'Print desk', 'Permission required'],
        ['page', 760, 'The print desk that looks through every letter and card of the last two years again before they go out', 'Permission required'],
    ] as const)('keeps its state beside its name on one line (%s, %s px, %s)', async (size, width, name, state) => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => root!.render(<Timeline name={name} state={state} width={width} size={size} />));
        const layout = await measureWebLayout(host, { viewport: { width: 900, height: 500 }, texts: [name, DETAIL], settle: replay => act(replay) });
        const row = layout.rect('timeline-row:now:helper');
        const stands = layout.rect('state');
        const named = layout.textRects(name).at(-1)!;
        const detail = layout.textRects(DETAIL)[0]!;
        const middle = (box: { top: number; bottom: number }) => (box.top + box.bottom) / 2;
        expect(Math.abs(middle(stands) - middle(named))).toBeLessThanOrEqual(3);
        // The state is said whole, on one line, inside the row; a long name ends before it.
        expect(stands.clipped ?? false).toBe(false);
        expect(stands.height).toBeLessThanOrEqual(21);
        expect(stands.right).toBeLessThanOrEqual(row.right + 0.5);
        if (size === 'phone') {
            expect(detail.top).toBeGreaterThanOrEqual(named.bottom - 1);
            // What it wants has the whole width under both.
            expect(detail.right).toBeGreaterThan(stands.left);
        }
    }, 120_000);
});
