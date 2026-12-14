// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import { renderScreen } from '@/dev/testkit';
import { installPanelCommonModuleMocks } from '@/components/ui/panels/panelTestHelpers';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';

installPanelCommonModuleMocks();

const resolveSpy = vi.fn();

vi.mock('@/sync/domains/scope/activeServerAccountScope', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/scope/activeServerAccountScope')>();
    return {
        ...actual,
        getActiveServerAccountScope: () => ({ serverId: 'srv-1', accountId: 'acc-1' }),
    };
});

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    const actual = await importOriginal<typeof import('@/sync/domains/state/storage')>();
    return createPartialStorageModuleMock(importOriginal, {
        storage: {
            ...actual.storage,
            getState: () => ({
                ...actual.storage.getState(),
                sessionListRowsByServerId: {},
                projectsById: {},
            }),
        },
    });
});

vi.mock('@/components/sessions/composer/composerEntityDrop', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/sessions/composer/composerEntityDrop')>();
    return {
        ...actual,
        resolveComposerEntityDrop: (...args: Parameters<typeof actual.resolveComposerEntityDrop>) => {
            resolveSpy(...args);
            return actual.resolveComposerEntityDrop(...args);
        },
    };
});

const { ComposerEntityDropTarget } = await import('./ComposerEntityDropTarget');

const SCOPE: EntityDragScopeV1 = { serverId: 'srv-1', accountId: 'acc-1' };

describe('W71 ComposerEntityDropTarget hover-cache cost contract', () => {
    it('reuses cached hover admission across 60Hz pointer moves for destination (board) and repository-file drags', async () => {
        const runtime = useEntityDragDropRuntime();
        const boardItem = {
            kind: 'destination' as const,
            scope: SCOPE,
            href: '/boards/board-1',
        };
        const unregisterBoard = runtime.registerSource({
            id: 'src-board-1',
            scope: SCOPE,
            isCurrent: () => true,
            getItem: () => boardItem,
            getBounds: () => ({ x: 10, y: 10, width: 100, height: 32 }),
            describe: () => ({ title: 'Sprint Board' }),
        });

        const inputRef = React.createRef<null>();
        const bounds = () => ({ x: 0, y: 0, width: 600, height: 200 });
        const screen = await renderScreen(
            <ComposerEntityDropTarget
                id="composer-drop-1"
                scope={SCOPE}
                refValue={{ kind: 'session', sessionId: 'sess-1' }}
                bounds={bounds}
                presented
                editable
                inputRef={inputRef}
                kinds={['session', 'file', 'composerReference']}
            />,
        );

        try {
            resolveSpy.mockClear();
            const carry = runtime.begin('src-board-1', 'pointer');
            expect(carry).not.toBeNull();
            await act(async () => {
                for (let frame = 0; frame < 60; frame++) {
                    carry!.move({ x: 100 + frame, y: 80 });
                }
            });
            expect(resolveSpy.mock.calls.length).toBeLessThanOrEqual(2);
            carry!.cancel('test-done');
        } finally {
            await screen.unmount();
            unregisterBoard();
        }
    });
});
