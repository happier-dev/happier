// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ShareSheetActions, ShareSheetModel } from './shareSheetTypes';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installModalComponentCommonModuleMocks({ reactNative: async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
} });
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { KeyboardAvoidingView: View };
});
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const { Dimensions } = await import('react-native');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
const { SHARE_SHEET_HOST } = await import('./shareSheetHost');
const { presentShareSheet } = await import('./presentShareSheet');
const { createDocumentShareAdapter } = await import('./documents/documentShareAdapter');

const noop = () => {};
const model: ShareSheetModel = {
    revision: 0, editable: true, stale: false, owner: null, grants: [],
    directory: { query: '', sections: [{ kind: 'account', title: 'People', status: 'idle',
        candidates: [], cursor: null, hasMore: false, loadingMore: false }] },
};
const actions: ShareSheetActions = {
    setQuery: noop, retryDirectory: noop, loadMore: noop, addPrincipal: noop, retryMutation: noop,
    setAccessLevel: noop, requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop,
};
const adapter = { ...createDocumentShareAdapter({ artifactId: 'board', kind: 'work-board.v1',
    grants: [], loading: false, readOnly: false, retryContent: noop }), composition: 'people' as const };

function BoardShare({ onClose, hostFieldFirst }: CustomModalInjectedProps & Readonly<{ hostFieldFirst: boolean }>) {
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => {
        const ready = () => setReady(true);
        window.addEventListener('directory-ready', ready);
        return () => window.removeEventListener('directory-ready', ready);
    }, []);
    return <ShareSheet host={SHARE_SHEET_HOST} model={ready ? model : { ...model, directory: { query: '', sections: [] } }} actions={actions} adapter={adapter}
        presentation="full" onRequestClose={onClose} testID="board-share" hostFieldFirst={hostFieldFirst} />;
}

it.each([{ width: 1440, rests: false }, { width: 375, rests: true }, { width: 1440, rests: true, hostFieldFirst: true }])(
    'gives Board Share search initial focus only on a wide web viewport without a field of its host’s own ($width px, $hostFieldFirst)', async ({ width, rests, hostFieldFirst = false }) => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, fontScale: 1, scale: 1 });
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        const trigger = React.createRef<HTMLButtonElement>();
        const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const size = { x: 20, y: 80, width: this.isConnected ? 80 : 0, height: this.isConnected ? 32 : 0 };
            return { ...size, top: size.y, left: size.x, right: size.x + size.width, bottom: size.y + size.height, toJSON: () => ({}) };
        });
        try {
            await act(async () => root.render(<ModalProvider>
                <button ref={trigger} onClick={() => presentShareSheet({
                    component: BoardShare, props: { hostFieldFirst }, title: 'Share Board', testID: 'board-share-modal',
                    anchor: { kind: 'view', ref: trigger },
                })}>Share Board</button>
            </ModalProvider>));
            await act(async () => {
                trigger.current!.focus();
                trigger.current!.click();
            });
            await act(async () => window.dispatchEvent(new Event('directory-ready')));
            const search = await vi.waitFor(() => {
                const input = document.querySelector<HTMLElement>('[data-testid="board-share:document-share-search"]');
                expect(input).not.toBeNull();
                return input;
            });
            expect(search).toBeInstanceOf(HTMLInputElement);
            if (rests) {
                expect(document.activeElement).not.toBe(search);
                await act(async () => search!.focus());
            }
            expect(document.activeElement).toBe(search);
        } finally {
            await act(async () => root.unmount());
            measure.mockRestore();
            dimensions.mockRestore();
            container.remove();
        }
    },
);
