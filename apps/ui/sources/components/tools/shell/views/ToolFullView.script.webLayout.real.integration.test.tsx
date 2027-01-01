/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installWebLayoutBridge();
await initializeRealAppRuntimeForTests();

it.each([390, 1440])('starts every section title of a Script page at one edge, clear of the header (%i wide)', async (width) => {
    const { ToolFullView } = await import('./ToolFullView');
    const { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
    const tool: ToolCall = {
        id: 'script-page', name: 'Script', state: 'completed', input: { code: 'return 1;', origin: 'native' },
        description: null, createdAt: 10, startedAt: 10, completedAt: 6410,
        result: { output: 'done', stdout: 'printed' },
    };
    const messages: Message[] = [{
        kind: 'tool-call', id: 'inner', localId: null, createdAt: 11, children: [],
        tool: {
            id: 'inner-command', name: 'Bash', state: 'completed', input: { command: 'git status --short' },
            result: { stdout: 'clean' }, description: null, createdAt: 11, startedAt: 11, completedAt: 12,
        },
    }];
    const calls = t('tools.script.toolCallsCount', { count: 1 });
    const source = t('tools.script.scriptDisclosure');
    const titles = [calls, t('tools.script.returned'), source, t('tools.script.outputDisclosure')];
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(wrapWithSessionTranscriptSource(
            <div style={{ width, height: 844, display: 'flex', flexDirection: 'column' }}>
                <ToolFullView tool={tool} messages={messages} owningMessageId="script-row" metadata={null}
                    header={() => <div data-testid="page-header" style={{ height: 40, flexShrink: 0 }} />} />
            </div>,
            createTestSessionTranscriptSource(),
        )));
        const layout = await measureWebLayout(host, { viewport: { width, height: 844 }, texts: titles, settle: replay => act(replay) });
        const boxes = titles.map(title => {
            const found = layout.textRects(title);
            expect(found, title).toHaveLength(1);
            return found[0]!;
        });
        const rows = layout.rect('script-view-calls');
        for (const box of boxes) expect(box.left).toBeCloseTo(rows.left, 0);
        expect(boxes[0]!.top - layout.rect('page-header').bottom).toBeGreaterThanOrEqual(20);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
