// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

import type { ChatTranscriptListItem } from '../chatListTypes';
import {
    focusRegisteredWebTranscriptKeyboardViewport,
    registerWebTranscriptKeyboardOwner,
} from '../viewport/lifecycle/webTranscriptKeyboardOwner';
import {
    createTranscriptCellStore,
    TranscriptLegendCell,
} from '../viewport/shell/renderer/legend/cellStore';
import { createRendererDeps, createRendererProps } from './transcriptItemRendererTestkit';
import { useTranscriptItemRenderer } from './useTranscriptRowHost';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

it.each(['action', 'composer'] as const)(
    'preserves keyboard continuity on a status-only Check Again success with focus on the %s',
    async (focus) => {
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const item: ChatTranscriptListItem = {
            id: 'external-session-operation:operation-check-again',
            kind: 'external-session-operation',
            createdAt: 0,
            presentation: {
                v: 1,
                operationId: 'operation-check-again',
                revision: 1,
                kind: 'materialize',
                status: 'discarded',
                phase: 'importing',
            },
            progress: null,
        };
        const items = [item];
        const store = createTranscriptCellStore<ChatTranscriptListItem>();
        const retry = createDeferred<void>();
        let scroller: HTMLDivElement | null = null;
        const deps = createRendererDeps(createRendererProps());
        const unregisterKeyboardOwner = registerWebTranscriptKeyboardOwner({
            document,
            resolveScroller: () => scroller,
            onViewportKeyboardInput: () => undefined,
        });
        const returnFocusToTranscriptViewport = () => {
            if (scroller) focusRegisteredWebTranscriptKeyboardViewport({ document, scroller });
        };
        const checkAgain = vi.fn(() => retry.promise);
        function Transcript() {
            const [recoveryAvailable, setRecoveryAvailable] = React.useState(true);
            const { renderItem } = useTranscriptItemRenderer({
                ...deps,
                listData: items,
                props: {
                    ...deps.props,
                    onCheckAgainExternalSessionOperation: recoveryAvailable ? async () => {
                        await checkAgain();
                        setRecoveryAvailable(false);
                        return true;
                    } : null,
                },
                returnFocusToTranscriptViewport,
            });
            // Legend publishes after the parent commit; the subscribed cell then commits its updated DOM.
            store.update({
                data: items,
                keyExtractor: (row) => row.id,
                renderCell: (row, index) => <>{renderItem({ item: row, index })}</>,
                inputs: [renderItem],
            });
            React.useLayoutEffect(() => store.publish(), [renderItem]);
            return (
                <>
                    <div ref={(node) => { scroller = node; }}>
                        <TranscriptLegendCell store={store} itemKey={item.id} />
                    </div>
                    <textarea aria-label="Composer" />
                </>
            );
        }

        try {
            await act(async () => root.render(<Transcript />));
            const button = container.querySelector<HTMLElement>('[data-testid="external-session-operation-action-check-again"]')!;
            const composer = container.querySelector('textarea')!;
            await act(async () => {
                button.focus();
                button.click();
            });
            expect(checkAgain).toHaveBeenCalledOnce();
            expect(document.activeElement).toBe(button);
            if (focus === 'composer') await act(async () => composer.focus());

            await act(async () => retry.resolve());
            expect(button.isConnected).toBe(false);
            expect(container.querySelector('[data-testid="external-session-operation-shared-card"]')).not.toBeNull();
            expect(document.activeElement).toBe(focus === 'composer' ? composer : scroller);
        } finally {
            unregisterKeyboardOwner();
            await act(async () => root.unmount());
            container.remove();
        }
    },
);
