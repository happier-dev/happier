// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TextInput, View } from 'react-native';
import { HappierApprovalFirstFactContext } from '@happier-dev/plugin-ui/presentation';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const mock = createReanimatedModuleMock();
    const animated = { ...mock.default, View, ScrollView, Text };
    return { ...mock, ...animated, default: animated };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
vi.mock('@hugeicons/react-native', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { HugeiconsIcon: (props: { size?: number }) =>
        React.createElement(View, { style: { width: props.size ?? 16, height: props.size ?? 16 } }) };
});

/** A private entry's parts at one text size, in pixels: the real tray and the real card chrome lay them out. */
type Parts = Readonly<{ summary: string; field: number; line: number; consent: number; decision: number }>;
let parts: Parts;

// The signed credential form needs a Home and a Machine; its tray geometry only needs its parts' heights.
vi.mock('@/components/tools/shell/approvals/ApprovalPromptCard', async () => {
    const { ApprovalPromptChrome } = await import('@/components/tools/shell/approvals/ApprovalPromptChrome');
    function Field() {
        const reportFirstFact = React.useContext(HappierApprovalFirstFactContext);
        return <View onLayout={({ nativeEvent: { layout } }) => reportFirstFact?.(layout.y + layout.height)}>
            <View style={{ height: parts.line }} />
            <TextInput testID="field" style={{ height: parts.field }} />
        </View>;
    }
    // A second request, with no consent block and no field.
    const Ordinary = () => <ApprovalPromptChrome testID="ordinary" chrome="inline" tone="attention" title="Run a command"
        footer={<View testID="ordinary-decision" style={{ height: parts.decision }} />}>
        <View style={{ height: 400 }} />
    </ApprovalPromptChrome>;
    // A request that ran and failed: no decision to keep in view, closed from its head.
    const Failed = () => <ApprovalPromptChrome testID="failed" chrome="inline" tone="danger" title="Couldn't finish" titleNumberOfLines={1}
        mark={<View testID="failed-mark" style={{ width: 16, height: 16 }} />}
        headerAccessory={<View testID="failed-dismiss" style={{ width: 60, height: 28 }} />}>
        <View testID="failed-facts" style={{ height: 500 }} />
    </ApprovalPromptChrome>;
    return { ApprovalPromptCard: (props: { artifact: { id: string } }) => props.artifact.id === 'failed' ? <Failed /> : props.artifact.id === 'ordinary' ? <Ordinary /> : <ApprovalPromptChrome testID="card" chrome="inline" tone="attention" title="Request a secret" subtitle={parts.summary}
        decisionContext={{ content: <View testID="consent" style={{ height: parts.consent }} />, reveal: false }}
        footer={<View testID="decision" style={{ height: parts.decision }} />}>
        <View style={{ gap: 8 }}>
            <View style={{ height: parts.line }} /><View style={{ height: parts.line * 2 }} />
            <Field />
            <View style={{ height: parts.line * 2 }} />
        </View>
    </ApprovalPromptChrome> };
});

installWebLayoutBridge({ sizeChangesOnly: true });
await import('@/components/tools/shell/approvals/ApprovalPromptCard');
const { AgentInputPermissionRequests } = await import('./AgentInputPermissionRequests');
const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
const { createReadOnlySessionTranscriptSource } = await import('@/components/sessions/transcript/source/readOnlySessionTranscriptSource');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

type Approvals = React.ComponentProps<typeof AgentInputPermissionRequests>['approvalRequests'];
const openRequests = (...ids: string[]) => ids.map((id) => ({ artifact: { id }, approval: { status: 'open' } })) as unknown as Approvals;
const NO_LOCATIONS = new Map();
const SOURCE = createReadOnlySessionTranscriptSource({ sessionId: 's1', messages: [], agentState: null, metadata: null, reducerState: null });
const noop = () => {};
/** Boxes that share an edge can differ by a fraction of a pixel. */
const SUBPIXEL = 0.5;
/** The chrome's own insets: one pointer target of facts, and the card inset under a decision. */
const ONE_CONTROL_PX = 24;
const CARD_INSET_PX = 12;

async function renderTray(room: Readonly<{ share: number; ceiling: number }>, approvals: Approvals = openRequests('private-entry')) {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 390 });
    window.dispatchEvent(new Event('resize'));
    if (!host) {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    }
    await act(async () => { root!.render(<AppPaneProvider><SessionTranscriptSourceProvider source={SOURCE}><AgentInputPermissionRequests sessionId="s1" permissionRequests={[]}
        approvalRequests={approvals} permissionLocationsById={NO_LOCATIONS} metadata={null} canApprovePermissions
        maxHeightPx={room.share} maxHeightCeilingPx={room.ceiling}
        onContentSizeChange={noop} onLayout={noop} onScroll={noop} /></SessionTranscriptSourceProvider></AppPaneProvider>); });
    return await measure();
}
const measure = () => measureWebLayout(host!, { viewport: { width: 390, height: 844 }, settle: (replay) => act(replay) });

const NORMAL: Parts = { summary: 'Read an authorized test value', field: 30, line: 18, consent: 56, decision: 28 };
const DOUBLE: Parts = { summary: 'Read an authorized test value that takes several lines at twice the text size, as German does on a phone', field: 40, line: 36, consent: 166, decision: 84 };

describe('a private entry in the composer tray, as a browser lays it out', () => {
    it.each([['1x', NORMAL], ['2x', DOUBLE]])('opens with its field, its consent and its decision in view at %s', async (_scale, size) => {
        parts = size;
        const layout = await renderTray({ share: 248, ceiling: 640 });
        const tray = layout.rect('agentInput.permissionRequests.scroll');
        const facts = layout.rect('card-facts');
        const field = layout.rect('field');
        expect(field.top).toBeGreaterThanOrEqual(facts.top);
        expect(field.bottom).toBeLessThanOrEqual(facts.bottom + SUBPIXEL);
        // Beside the decision, not scrolled away among the facts.
        const consent = layout.rect('consent');
        expect(consent.top).toBeGreaterThanOrEqual(facts.bottom - SUBPIXEL);
        expect(consent.bottom).toBeLessThanOrEqual(layout.rect('decision').top + SUBPIXEL);
        expect(layout.rect('decision').bottom).toBeLessThanOrEqual(tray.bottom + SUBPIXEL);
    });

    it.each([['1x', NORMAL], ['2x', DOUBLE]])('shows the whole focused field when the keyboard cuts the tray short at %s', async (_scale, size) => {
        parts = size;
        await renderTray({ share: 248, ceiling: 640 });
        await act(async () => { host!.querySelector<HTMLElement>('[data-testid="field"]')!.focus(); });
        const layout = await renderTray({ share: 149, ceiling: 149 });
        const tray = layout.rect('agentInput.permissionRequests.scroll');
        const facts = layout.rect('card-facts');
        const field = layout.rect('field');
        expect(tray.height).toBeLessThanOrEqual(149);
        expect(field.top).toBeGreaterThanOrEqual(Math.max(tray.top, facts.top) - SUBPIXEL);
        expect(field.bottom).toBeLessThanOrEqual(Math.min(tray.bottom, facts.bottom) + SUBPIXEL);
        expect(field.receivesPointer).toBe(true);
    });

    it('keeps each card\'s decision reachable while the keyboard is open and the person turns to the next card', async () => {
        parts = NORMAL;
        const both = openRequests('private-entry', 'ordinary');
        const roomy = await renderTray({ share: 248, ceiling: 640 }, both);
        const roomyTray = roomy.rect('agentInput.permissionRequests.scroll');
        // Waiting requests show one at a time, whole, with a pager to the others (7e10a1caeed).
        expect(roomy.rect('decision').bottom).toBeLessThanOrEqual(roomyTray.bottom + SUBPIXEL);
        expect(host!.querySelector('[data-testid="ordinary-decision"]')).toBeNull();

        await act(async () => { host!.querySelector<HTMLElement>('[data-testid="field"]')!.focus(); });
        let layout = await renderTray({ share: 149, ceiling: 149 }, both);
        expect(layout.rect('field').receivesPointer).toBe(true);
        const scroller = host!.querySelector<HTMLElement>('[data-testid="agentInput.permissionRequests.scroll"]')!;
        for (const id of ['decision', 'ordinary-decision']) {
            if (id === 'ordinary-decision') {
                await act(async () => { host!.querySelector<HTMLElement>('[data-testid="agentInput.permissionRequests.next"]')!.click(); });
                layout = await measure();
            }
            // The person scrolls the tray to it; the focused field does not pull the tray back.
            scroller.scrollTop += Math.max(0, layout.rect(id).bottom - layout.rect('agentInput.permissionRequests.scroll').bottom);
            layout = await measure();
            expect(layout.rect(id).receivesPointer).toBe(true);
            expect(layout.rect(id).bottom).toBeLessThanOrEqual(layout.rect('agentInput.permissionRequests.scroll').bottom + 1);
        }
    });

    it('keeps a failed request with its Details open to the tray\'s share, with Dismiss on its title\'s line', async () => {
        const failed = [{ artifact: { id: 'failed' }, approval: { status: 'failed' } }] as unknown as Approvals;
        const layout = await renderTray({ share: 248, ceiling: 640 }, failed);
        expect(layout.rect('agentInput.permissionRequests.scroll').height).toBeCloseTo(248, 0);
        // The rest scrolls in the tray.
        expect(layout.rect('failed-facts').height).toBeCloseTo(500, 0);
        const centre = (id: string) => layout.rect(id).top + layout.rect(id).height / 2;
        expect(centre('failed-dismiss')).toBeCloseTo(centre('failed-mark'), 0);
    });

    it('gives a request without a consent block the height it had: its share, never less than its head and decision', async () => {
        parts = NORMAL;
        const roomy = await renderTray({ share: 248, ceiling: 640 }, openRequests('ordinary'));
        expect(roomy.rect('agentInput.permissionRequests.scroll').height).toBeCloseTo(248, 0);
        const short = await renderTray({ share: 60, ceiling: 640 }, openRequests('ordinary'));
        const least = short.rect('ordinary-head').height + ONE_CONTROL_PX + parts.decision + CARD_INSET_PX;
        expect(short.rect('ordinary').height).toBeCloseTo(least, 0);
    });
});
