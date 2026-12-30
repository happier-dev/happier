import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { McpServerCatalogEntryV1Schema, type McpServerCatalogEntryV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installValueRefsCommonModuleMocks } from '@/components/ui/forms/valueRefs/valueRefsTestHelpers';

installValueRefsCommonModuleMocks({
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
});
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal),
);

const { View } = await import('react-native');
const { Modal, ModalProvider } = await import('@/modal');
const { ValueRefRowsEditor } = await import('@/components/ui/forms/valueRefs/ValueRefRowsEditor');
const { McpServerConfigurationSection } = await import('./McpServerConfigurationSection');

afterEach(async () => {
    await act(async () => { Modal.hideAll(); });
    standardCleanup();
});

const cases = [
    { field: 'env', transport: 'stdio', existingName: 'REGION', newName: 'FALLBACK_REGION' },
    { field: 'headers', transport: 'http', existingName: 'X-Region', newName: 'X-Fallback-Region' },
] as const;

async function mount({ field, transport, existingName }: typeof cases[number], width: number) {
    const existing = { [existingName]: { t: 'literal', v: 'existing value' } };
    let current = McpServerCatalogEntryV1Schema.parse({
        id: 'example',
        name: 'example',
        transport,
        createdAt: 1,
        updatedAt: 1,
        env: field === 'env' ? existing : {},
        ...(transport === 'stdio'
            ? { stdio: { command: 'serve', args: [] } }
            : { remote: { url: 'https://example.test/mcp', headers: existing } }),
    });
    const onCommit = vi.fn();
    function Configuration() {
        const [server, setServer] = React.useState(current);
        const changeServer = (update: (server: McpServerCatalogEntryV1) => McpServerCatalogEntryV1) => {
            current = update(current);
            setServer(current);
        };
        return <McpServerConfigurationSection draftServer={server} secrets={[]} onChangeServer={changeServer} onCommit={onCommit} />;
    }
    const screen = await renderScreen(<ModalProvider><Configuration /></ModalProvider>);
    const rows = screen.findByType(ValueRefRowsEditor).findAllByType(View)[0]!;
    await act(async () => {
        rows.props.onLayout!({ nativeEvent: { layout: { x: 0, y: 0, width, height: 100 } } } as LayoutChangeEvent);
    });
    return {
        screen, onCommit, existing,
        entries: () => field === 'env' ? current.env : current.remote?.headers,
    };
}

describe('MCP configuration value rows', () => {
    it.each(cases)('carries a pending $field name into Edit, keeps it on dismissal, and saves once', async (fixture) => {
        const { screen, onCommit, existing, entries } = await mount(fixture, 640);
        const prefix = 'mcp.server.' + fixture.field;
        const pending = prefix + '.row.new.name';
        const modalName = 'mcp.valueRefEditor.key';
        const openEdit = async () => {
            await screen.pressByTestIdAsync(prefix + '.row.new.more.trigger');
            await vi.waitFor(() => expect(screen.findByTestId('dropdown-option-edit')).not.toBeNull());
            await screen.pressByTestIdAsync('dropdown-option-edit');
            await vi.waitFor(() => expect(screen.findByTestId(modalName)).not.toBeNull());
        };

        await screen.pressByTestIdAsync(prefix + '.add');
        await act(async () => { screen.changeTextByTestId(pending, fixture.existingName); });
        await act(async () => { screen.findAllByTestId(pending).find((node) => typeof node.props.onBlur === 'function')!.props.onBlur(); });

        await openEdit();
        expect(screen.findByTestId(modalName)?.props.value).toBe(fixture.existingName);
        await act(async () => { Modal.hideAll(); });
        expect(screen.findByTestId(pending)?.props.value).toBe(fixture.existingName);
        expect(onCommit).not.toHaveBeenCalled();

        await openEdit();
        await act(async () => { screen.changeTextByTestId('mcp.valueRefEditor.literal', 'new value'); });
        await screen.pressByTestIdAsync('mcp.valueRefEditor.save');
        expect(screen.findByTestId(modalName)?.props.value).toBe(fixture.existingName);
        expect(screen.findByTestId(pending)?.props.value).toBe(fixture.existingName);
        expect(entries()).toEqual(existing);
        expect(onCommit).not.toHaveBeenCalled();

        await act(async () => { screen.changeTextByTestId(modalName, fixture.newName); });
        await screen.pressByTestIdAsync('mcp.valueRefEditor.save');
        expect(entries()).toEqual({ ...existing, [fixture.newName]: { t: 'literal', v: 'new value' } });
        expect(onCommit).toHaveBeenCalledOnce();
        expect(screen.findByTestId(modalName)).toBeNull();
        expect(screen.findByTestId(pending)).toBeNull();
    });

    it('opens a blank editor from Add when the value rows are narrow', async () => {
        const { screen, onCommit } = await mount(cases[0], 320);
        await screen.pressByTestIdAsync('mcp.server.env.add');
        expect(screen.findByTestId('mcp.valueRefEditor.key')?.props.value).toBe('');
        expect(screen.findByTestId('mcp.valueRefEditor.literal')?.props.value).toBe('');
        expect(onCommit).not.toHaveBeenCalled();
    });
});
