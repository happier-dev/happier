// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { Text } from '@/components/ui/text/Text';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { getStorage } from '@/sync/domains/state/storage';
import { WorkflowRunFoldHeader } from './WorkflowRunFoldHeader';
import { describeWorkflowTriggerRunFold } from './workflowTriggerRunFoldPresentation';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));

installWebLayoutBridge();

it.each([
    { width: 900, scale: 1, session: false },
    { width: 340, scale: 1.5, session: true },
    { width: 346, scale: 1, session: false },
])('shows the full waiting state beside controls in a closed $width px run row', async ({ width, scale, session }) => {
    const title = 'Review the complete accessibility, design and implementation of every Workflow step '.repeat(5).trim();
    const projected = describeWorkflowTriggerRunFold({
        catalogRef: null, workflowTitle: title, turnCount: 12, run: { state: 'waiting_for_review', workflowCustodyState: null },
        result: null, inputs: null, secondOpinionDisagreed: null, trigger: null,
    });
    const status = projected.runState!.label;
    const presentation = session ? projected : { ...projected, details: [status, 'One step in progress'] };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const localSettings = getStorage().getState().localSettings;
    try {
        await act(async () => {
            getStorage().setState({ localSettings: { ...localSettings, uiFontScale: scale } });
            root.render(<View style={{ width }}>
                <WorkflowRunFoldHeader runId="waiting" presentation={presentation}
                    disclosure={{ expanded: false, headerProps: { accessibilityRole: 'button', accessibilityState: { expanded: false }, onPress: () => {} } }}
                    onOpen={() => {}} actions={<Text testID="secondary-action">Another round</Text>} />
            </View>);
        });
        const statusText = width === 900 ? ` · ${status}` : status;
        const layout = await measureWebLayout(host, { viewport: { width, height: 300 }, texts: [statusText, title], settle: replay => act(replay) });
        const toggle = layout.rect('workflow-run-fold-toggle:waiting');
        const open = layout.rect('workflow-run-fold-open:waiting');
        const word = layout.textRects(statusText)[0];
        expect(word).toBeDefined();
        expect(word!.clipped).toBe(false);
        expect(word!.textFragments!.length).toBeGreaterThan(0);
        for (const fragment of word!.textFragments!) {
            expect(fragment.left).toBeGreaterThanOrEqual(toggle.left);
            expect(fragment.right).toBeLessThanOrEqual(Math.min(toggle.right, open.left) + 1);
            expect(fragment.bottom).toBeLessThanOrEqual(toggle.bottom + 1);
        }
        if (width !== 900) {
            // On a phone the title keeps the line, and the state stands whole under it.
            const heading = layout.textRects(title)[0]!;
            expect(heading.right - heading.left).toBeGreaterThan((toggle.right - toggle.left) * 0.75);
            expect(word!.textFragments![0]!.top).toBeGreaterThanOrEqual(heading.bottom - 1);
        }
        expect(layout.rect('secondary-action').right).toBeLessThanOrEqual(width);
    } finally {
        await act(async () => root.unmount());
        getStorage().setState({ localSettings });
        host.remove();
    }
});
