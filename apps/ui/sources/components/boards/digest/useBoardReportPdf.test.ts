import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freezePluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { createWorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createWidgetSnapshotCaptureSlot, type WidgetSnapshotCapture, type WidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';

import { BoardSettingsButton } from '../header/BoardSettingsPopover';

const modal = vi.hoisted(() => ({ confirm: vi.fn(async () => true), alert: vi.fn() }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: modal }).module;
});
// Saving a file is the platform's own effect.
const files = vi.hoisted(() => ({ saveFileBytes: vi.fn(async (_input: { fileName: string; mimeType: string; bytes: Uint8Array }) => 'saved') }));
vi.mock('@/sync/runtime/files/saveFileBytes', () => files);

const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useBoardReportPdf } = await import('./useBoardReportPdf');

const accountId = 'owner';
const ref = { surface: { serverId: 'home', accountId, owner: { kind: 'workBoard' as const, boardId: 'b1' } }, instanceId: 'orders' };
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;

afterEach(async () => {
    await served?.dispose();
    served = null;
    vi.clearAllMocks();
    await standardCleanup();
});

async function serveReportHome(accountMode: 'plain' | 'e2ee') {
    const renders: unknown[] = [];
    served = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, accountMode, currentAccount: true }],
        route: request => {
            if (request.path !== '/v1/reports/board-digest/render') return undefined;
            renders.push(request.body);
            return Response.json({ html: '<p>Orders</p>', attachments: [
                { cid: 'c', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' },
                { filename: 'Sales 2026-12-21.pdf', mime: 'application/pdf', bytesBase64: 'JVBERi0=' },
            ] });
        },
    });
    const credentials = await TokenStorage.getCredentialsForServerUrl(served.homes.home!.serverUrl);
    return { credentials, renders };
}

async function mount(accountMode: 'plain' | 'e2ee') {
    const { credentials, renders } = await serveReportHome(accountMode);
    const hook = await renderHook(() => useBoardReportPdf(), {
        wrapper: ({ children }) => React.createElement(InjectedAuthProvider, { credentials, children }),
    });
    const press = (...captures: WidgetSnapshotCaptureSlot[]) => hook.getCurrent().download({ name: 'Sales', boardId: 'b1', wait: true,
        revision: { headerVersion: 1, bodyVersion: 2 }, widgets: captures.map((capture, index) => ({ ref: { ...ref, instanceId: `w${index}` }, title: `Widget ${index}`, capture })) });
    return { hook, renders, press, download: async (shown: WidgetSnapshotCapture) => { await act(async () => { await press(card(shown)); }); } };
}

function card(shown: WidgetSnapshotCapture | null) {
    const slot = createWidgetSnapshotCaptureSlot();
    if (shown) slot.register({ read: () => shown, subscribe: () => () => {} });
    return slot;
}

const loading = () => shown({
    document: { version: 1, root: { kind: 'stack', children: [] } }, current: false, ...{ documentSourcePending: true },
});

const shown = (overrides: Partial<WidgetSnapshotCapture> = {}): WidgetSnapshotCapture => ({
    document: { version: 1, root: { kind: 'metric', label: 'Orders', data: { kind: 'value', value: { n: 42 } }, value: { path: ['n'], type: 'number' } } },
    frozenByPath: new Map(), digests: [], readIdentity: 'orders', readAuthorized: true, current: true, refresh: async () => undefined, ...overrides,
});

describe('useBoardReportPdf', () => {
    it('saves the PDF the Home draws from what the Board shows', async () => {
        const { renders, download } = await mount('plain');
        await download(shown());

        expect(modal.confirm).not.toHaveBeenCalled();
        expect(renders).toEqual([{ shownSnapshot: expect.objectContaining({
            board: { id: 'b1', name: 'Sales', revision: { headerVersion: 1, bodyVersion: 2 } },
            widgets: [expect.objectContaining({ kind: 'snapshot', title: 'Widget 0' })],
        }) }]);
        expect(JSON.stringify(renders)).toContain('42');
        expect(files.saveFileBytes).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'Sales 2026-12-21.pdf', mimeType: 'application/pdf' }));
        expect(new TextDecoder().decode(files.saveFileBytes.mock.calls[0]![0].bytes)).toBe('%PDF-');
    });

    it('downloads the stale values on the Board without reading the changed source', async () => {
        const { renders, press } = await mount('plain');
        const refreshed = shown({ document: { ...shown().document, root: {
            kind: 'metric', label: 'Orders', data: { kind: 'value', value: { n: 97 } },
            value: { path: ['n'], type: 'number' },
        } } });
        const slot = createWidgetSnapshotCaptureSlot();
        let displayed = shown({ current: false, refresh: async () => { displayed = refreshed; } });
        slot.register({ read: () => displayed, subscribe: () => () => {} });

        await act(async () => { await press(slot); });

        expect(displayed.current).toBe(false);
        expect(renders).toEqual([{ shownSnapshot: expect.objectContaining({
            widgets: [expect.objectContaining({ kind: 'snapshot', title: 'Widget 0' })],
        }) }]);
        expect(JSON.stringify(renders)).toContain('42');
        expect(JSON.stringify(renders)).not.toContain('97');
        expect(files.saveFileBytes).toHaveBeenCalledOnce();
    });

    it('asks nothing more of an encrypted Account: the entry says what the press means', async () => {
        const { renders, download } = await mount('e2ee');
        await download(shown());
        expect(modal.confirm).not.toHaveBeenCalled();
        expect(renders).toHaveLength(1);
    });

    it('waits for a widget still loading, names it, and includes it', async () => {
        const { hook, renders, press } = await mount('plain');
        const late = card(loading());
        let done: Promise<void> = Promise.resolve();
        await act(async () => { done = press(card(shown()), late); });
        expect(hook.getCurrent().waitingFor).toEqual(['Widget 1']);
        expect(renders).toEqual([]);
        // The body is mounted, but its numbers are not read yet.
        let current = shown({ document: { version: 1, root: { kind: 'metric', label: 'Orders', data: { kind: 'resource', resource: { localId: 'orders' } }, value: { path: ['n'], type: 'number' } } } as never });
        let changed = () => {};
        await act(async () => { late.register({ read: () => current, subscribe: listener => { changed = listener; return () => {}; } }); });
        expect(hook.getCurrent().waitingFor).toEqual(['Widget 1']);
        await act(async () => { current = shown(); changed(); await done; });
        expect(hook.getCurrent().waitingFor).toEqual([]);
        expect(renders).toEqual([{ shownSnapshot: expect.objectContaining({ widgets: [expect.objectContaining({ kind: 'snapshot' }), expect.objectContaining({ kind: 'snapshot' })] }) }]);
    });

    it('makes nothing when the menu closes while waiting', async () => {
        const { hook, renders, press } = await mount('plain');
        const slots = [card(shown()), card(null)];
        let done: Promise<void> = Promise.resolve();
        await act(async () => { done = press(...slots); });
        await act(async () => { hook.getCurrent().giveUp(); await done; });
        expect(renders).toEqual([]);
        expect(modal.alert).not.toHaveBeenCalled();
    });

    it('saves one PDF when the person presses the rendered Download PDF control again while waiting', async () => {
        const { credentials, renders } = await serveReportHome('plain');
        const board = createWorkBoardV1({ id: 'b1', name: 'Sales' });
        const widgets = [card(shown()), card(loading())].map((capture, index) => ({
            ref: { ...ref, instanceId: `w${index}` }, title: `Widget ${index}`, capture,
        }));
        const close = vi.fn();
        const layout = { createNodeMock: () => ({
            getBoundingClientRect: () => ({ left: 100, top: 50, right: 180, bottom: 82, width: 80, height: 32 }),
            measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(100, 50, 80, 32),
        }) };
        function Settings() {
            const { download, waitingFor } = useBoardReportPdf();
            return React.createElement(BoardSettingsButton, {
                board, homes: { activeServerId: null, mountedServerIds: [], isHomeMounted: () => false },
                pickedCards: [], canvasAvailable: true, dispatch: async () => ({ status: 'applied' as const, boards: { v: 1 as const, boards: [] } }),
                onRemoveItem: () => {}, onDeleted: () => {}, open: true, onOpenChange: close, onAddByHand: () => {},
                pdfWaitingFor: waitingFor,
                onDownloadPdf: () => download({ name: board.name, boardId: board.id, wait: true,
                    revision: { headerVersion: 1, bodyVersion: 2 }, widgets }),
            });
        }
        const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials, children: React.createElement(Settings) }), layout);
        const control = () => screen.findHostByTestId('board-settings.download-pdf');
        await pressTestInstanceAsync(control());
        expect(screen.getTextContent()).toContain('Widget 1');
        expect(renders).toEqual([]);
        expect(control()?.props.disabled).toBe(false);
        await pressTestInstanceAsync(control());
        await vi.waitFor(() => expect(close).toHaveBeenCalledWith(false));
        expect(renders).toEqual([{ shownSnapshot: expect.objectContaining({
            widgets: [expect.objectContaining({ kind: 'snapshot' }), expect.objectContaining({ kind: 'failure', title: 'Widget 1' })],
        }) }]);
        expect(files.saveFileBytes).toHaveBeenCalledOnce();
    });

    it('sends one report for two displayed pages of a wide table', async () => {
        const { renders, download } = await mount('plain');
        const columns = Array.from({ length: 14 }, (_, column) => ({
            label: `Field ${column}`,
            field: { path: [String(column)], type: 'string' as const },
        }));
        const page = (pageIndex: number) => Array.from({ length: 60 }, (_, row) =>
            Object.fromEntries(columns.map((_, column) => [
                String(column),
                column === 0 ? `Wide row ${pageIndex * 60 + row + 1} end`
                    : 'Reviewed and approved for the quarterly operations report.'.repeat(8),
            ])));
        const table = {
            kind: 'table' as const,
            columns,
            rows: [],
            data: { kind: 'value' as const, value: page(0) },
        };
        await download(shown({
            document: { version: 1, root: table },
            frozenByPath: new Map([['root', freezePluginDeclarativeDataNodeV1({
                ...table, data: { kind: 'value', value: [...page(0), ...page(1)] },
            }, undefined)]]),
        }));
        expect(renders).toHaveLength(1);
        const sent = JSON.stringify(renders[0]);
        for (let row = 1; row <= 120; row += 1) {
            expect(sent.match(new RegExp(`Wide row ${row} end`, 'gu'))).toHaveLength(1);
        }
    });

    it('says so and sends nothing when the person may no longer read the source', async () => {
        const { renders, download } = await mount('plain');
        await download(shown({ readAuthorized: false }));
        expect(renders).toEqual([]);
        expect(modal.alert).toHaveBeenCalledWith(t('boards.digest.downloadPdf'), t('boards.digest.pdfEmpty'));
    });
});
