import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { ModalProvider } from '@/modal';
import { t } from '@/text';

import { buildFilePageMenuActions } from './FilePageHeader';
import type { FileMenuContext } from './fileMenus';

const fileMenu: FileMenuContext = {
    machineReachable: true,
    unavailableReason: '',
    hasCachedContent: true,
    platform: 'web',
    download: () => {},
};

afterEach(standardCleanup);

it('keeps Download available when the File page has no connected editor', () => {
    expect(buildFilePageMenuActions(fileMenu, 'page', { connectedEditors: [] }).map(row => row.id))
        .toEqual(['download']);
});

it('shows the file and the server it goes to, and waits for Send it and open before invoking the launch', async () => {
    const launch = vi.fn();
    const rows = buildFilePageMenuActions(fileMenu, 'page', { connectedEditors: [{
        id: 'editor-connection',
        editor: 'Office on our LAN',
        server: 'https://office.example.test:8080/documents',
        file: { name: 'Prices.xlsx', format: 'xlsx', bytes: new Uint8Array() },
        onOpen: launch,
    }] });
    expect(rows.map(row => row.title)).toEqual([t('files.repositoryTree.actions.download'), t('files.pane.page.connectedEditorOpenInYours')]);
    const [download, editor] = rows;
    expect(download?.id).toBe('download');
    expect(editor).toBeDefined();
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);

    await act(async () => { await editor!.onSelect(); });
    expect(screen.findByTestId('connected-editor-server')).toBeTruthy();
    expect(screen.getTextContent()).toContain('office.example.test:8080');
    expect(screen.findByTestId('office-file-picture')?.props.accessibilityLabel).toBe('Prices.xlsx');
    expect(launch).not.toHaveBeenCalled();

    await screen.pressByTestIdAsync('connected-editor-cancel');
    expect(launch).not.toHaveBeenCalled();
    await act(async () => { await editor!.onSelect(); });
    await screen.pressByTestIdAsync('connected-editor-open');
    expect(launch).toHaveBeenCalledOnce();
});

it('opens the file there only while nothing typed here waits for Save, Cancel or an answer', () => {
    const connectedEditors = [{
        id: 'editor-connection', editor: 'Office on our LAN', server: 'https://office.example.test', onOpen: () => {},
        file: { name: 'Prices.xlsx', format: 'xlsx' as const, bytes: new Uint8Array() },
    }];
    const offered = (mode: 'view' | 'editing' | 'saving' | 'asks') => buildFilePageMenuActions(fileMenu, 'page', { connectedEditors, hostedHead: { head: { mode }, press: () => {} } })
        .some(row => row.category === 'editor');
    expect(offered('view')).toBe(true);
    for (const mode of ['editing', 'saving', 'asks'] as const) expect(offered(mode), mode).toBe(false);
});

it('names the connections only when there are several, above what takes the file away', () => {
    const connection = (editor: string) => ({
        id: editor, editor, server: 'https://office.example.test', onOpen: () => {},
        file: { name: 'Prices.xlsx', format: 'xlsx' as const, bytes: new Uint8Array() },
    });
    const rows = buildFilePageMenuActions({ ...fileMenu, discardEdits: () => {} }, 'page', { connectedEditors: [connection('Studio'), connection('Shop')] });
    const titles = rows.map(row => row.title);
    expect(titles.filter(title => /Studio|Shop/u.test(title))).toHaveLength(2);
    expect(rows.at(-1)?.category).toBe('change');
});
