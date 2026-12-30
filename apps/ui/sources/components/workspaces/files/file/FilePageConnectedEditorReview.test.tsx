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

it('reveals the exact editor destination beside Download and waits for Open before invoking the launch', async () => {
    const launch = vi.fn();
    const rows = buildFilePageMenuActions(fileMenu, 'page', { connectedEditors: [{
        id: 'editor-connection',
        editor: 'Office on our LAN',
        server: 'http://office.example.test:8080/documents',
        fileName: 'Prices.xlsx',
        fileFacts: '24 KB',
        onOpen: launch,
    }] });
    expect(rows.map(row => row.category)).toEqual(['share', 'share']);
    const [download, editor] = rows;
    expect(download?.id).toBe('download');
    expect(editor).toBeDefined();
    const screen = await renderScreen(<ModalProvider>{null}</ModalProvider>);

    await act(async () => { await editor!.onSelect(); });
    expect(screen.findByTestId('connected-editor-server')).toBeTruthy();
    expect(screen.getTextContent()).toContain('http://office.example.test:8080/documents');
    expect(screen.getTextContent()).toContain('Prices.xlsx');
    expect(screen.getTextContent()).toContain(t('files.pane.page.connectedEditorReads', { editor: 'Office on our LAN' }));
    expect(launch).not.toHaveBeenCalled();

    await screen.pressByTestIdAsync('connected-editor-cancel');
    expect(launch).not.toHaveBeenCalled();
    await act(async () => { await editor!.onSelect(); });
    await screen.pressByTestIdAsync('connected-editor-open');
    expect(launch).toHaveBeenCalledOnce();
});
