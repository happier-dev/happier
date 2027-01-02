import { ComposerAttachmentAuthorValueV1Schema, ComposerAttachmentInputV1Schema } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { expect, test, vi } from 'vitest';

import { activate, manifest } from '../src/manifest.js';
import { addOfficeSelectionToMessage } from '../src/office/composer/addOfficeSelectionToMessage.js';
import type { OfficeSelectionAttachmentValue } from '../src/office/composer/officeSelectionAttachment.js';

test('uses the chooser from Project Files even while another Session is focused', async () => {
    const ref = { kind: 'session' as const, sessionId: 'other-session' };
    const selection: OfficeSelectionAttachmentValue = {
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'riverbank', machineId: 'machine', path: 'prices.xlsx' },
            sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'B6' }, label: 'Prices B6' },
        cells: [{ ref: 'B6', value: 24, text: '€24', name: 'Porcelain' }], outline: ['Prices'],
    };
    const outcome = { status: 'refused', reason: { code: 'target_scope_mismatch', message: 'Another Home' } } as const;
    const applyComposer = vi.fn<PluginUiHostApi['applyComposer']>().mockResolvedValue({ status: 'applied', revision: 2 });
    const updateEntityDragDrop = vi.fn<PluginUiHostApi['updateEntityDragDrop']>(async command =>
        command.kind === 'mentionInComposer' ? { accepted: true, outcome } : { accepted: true });
    const host = {
        activeComposer: async () => ref,
        readComposer: vi.fn<PluginUiHostApi['readComposer']>().mockResolvedValue({ status: 'ready', snapshot: {
            revision: 1, ref, text: '', references: [], attachments: [], layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
        } }),
        applyComposer,
        focusComposer: vi.fn<PluginUiHostApi['focusComposer']>().mockResolvedValue({ status: 'focused' }),
        updateEntityDragDrop,
    };
    const target = { kind: 'project', projectKey: 'riverbank' } as const;

    await expect(addOfficeSelectionToMessage(host, selection, target)).resolves.toEqual(outcome);
    expect(applyComposer).not.toHaveBeenCalled();
    expect(updateEntityDragDrop).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'mountSource', reference: { key: expect.any(String), value: selection },
    }));
});

test('gives the Agent every cell of a wide sheet, also those the piece has no room for', async ({ onTestFinished }) => {
    const kit = await createPluginTestkit({ manifest, module: { activate } });
    onTestFinished(() => kit.dispose());
    const ref = { kind: 'session' as const, sessionId: 'session' };
    const applyComposer = vi.fn<PluginUiHostApi['applyComposer']>().mockResolvedValue({ status: 'applied', revision: 2 });
    const host = {
        activeComposer: async () => ref,
        readComposer: vi.fn<PluginUiHostApi['readComposer']>().mockResolvedValue({ status: 'ready', snapshot: {
            v: 1, ref, revision: 1, text: '', state: { editable: true }, attachments: [], references: [],
        } as never }),
        applyComposer,
        focusComposer: vi.fn<PluginUiHostApi['focusComposer']>().mockResolvedValue({ status: 'focused' }),
    };
    const rows = Array.from({ length: 10 }, (_, index) => index + 1);
    await addOfficeSelectionToMessage(host, {
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'riverbank', machineId: 'machine', path: 'prices.xlsx' },
            sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range: 'A1:XFD1048576' }, label: 'Prices, the whole sheet' },
        cells: rows.flatMap(row => [{ ref: `A${row}`, value: `Clay ${row}`, text: `Clay ${row}` },
            ...['B', 'C', 'D', 'E', 'F'].map(column => ({ ref: `${column}${row}`, value: row, text: `€${row}`, name: `Clay ${row}` }))]),
        outline: ['Prices'],
    }, ref);
    const operation = applyComposer.mock.lastCall?.[1].operations[0];
    if (operation?.kind !== 'attachment.add') throw new Error('Expected the page to attach the sheet');
    const result = await kit.registration('composerAttachments', 'office-selection')!.resolveForDispatch!({ sessionId: ref.sessionId, localId: 'office-selection',
        attachments: [{ value: operation.value.value, key: operation.value.key, instanceId: 'sheet' }] }, {} as never);
    const context = result.attachments[0]!.status === 'ready' ? result.attachments[0]!.context : '';
    expect(rows.map(row => `F${row} Clay ${row}: €${row} (stored value ${row})`).filter(line => !context.split('\n').includes(line))).toEqual([]);
    expect(context).not.toContain('more cells');
});

test.each([
    ['lets people choose', { status: 'applied' }, { status: 'applied' }],
    ['says that none is there', { status: 'refused', reason: { code: 'composerUnavailable', message: 'Unavailable' } }, { status: 'composerUnavailable' }],
] as const)('asks the App for a message when the Session of a file has none on the screen, and %s', async (_what, outcome, answer) => {
    const ref = { kind: 'session' as const, sessionId: 'session' };
    const selection: OfficeSelectionAttachmentValue = {
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'riverbank', machineId: 'machine', path: 'letter.docx' },
            sha256: 'a'.repeat(64), place: { format: 'docx', paragraph: 2, text: 'Dear shops' }, label: 'The second paragraph' },
        cells: [], outline: [],
    };
    const applyComposer = vi.fn<PluginUiHostApi['applyComposer']>();
    const host = {
        activeComposer: async () => null,
        readComposer: async () => ({ status: 'unavailable' as const, reason: 'scopeClosed' as const, requestId: 'read' }),
        applyComposer,
        focusComposer: vi.fn<PluginUiHostApi['focusComposer']>(),
        updateEntityDragDrop: vi.fn<PluginUiHostApi['updateEntityDragDrop']>(async command =>
            command.kind === 'mentionInComposer' ? { accepted: true, outcome } : { accepted: true }),
    };

    await expect(addOfficeSelectionToMessage(host, selection, ref)).resolves.toEqual(answer);
    expect(applyComposer).not.toHaveBeenCalled();
});

test('addresses two places independently and reopens the remaining sent attachment with its label and address', async ({ onTestFinished }) => {
    const kit = await createPluginTestkit({ manifest, module: { activate } });
    onTestFinished(() => kit.dispose());
    expect(manifest.contributes?.composerAttachments?.find(attachment => attachment.id === 'office-selection')?.display).toMatchObject({
        kind: 'surface', sizing: 'content', renderer: { renderer: 'office-selection-cutout' },
    });
    expect(manifest.contributes?.ui?.renderers?.find(renderer => renderer.id === 'office-selection-cutout')).toMatchObject({
        kind: 'reactNative', artifact: 'office-selection',
    });
    const resolveForDispatch = kit.registration('composerAttachments', 'office-selection')?.resolveForDispatch;
    expect(resolveForDispatch).toBeDefined();
    const selection = (range: string, value: number): OfficeSelectionAttachmentValue => ({
        address: { v: 1, source: { kind: 'workspaceFile', workspaceId: 'riverbank', machineId: 'machine', path: 'prices.xlsx' },
            sha256: 'a'.repeat(64), place: { format: 'xlsx', sheet: 'Prices', range }, label: `Prices ${range}` },
        cells: [{ ref: range, value, text: `€${value}`, name: 'Porcelain' }], outline: ['Prices', 'Delivery', 'Glazes'],
    });
    const ref = { kind: 'session' as const, sessionId: 'session' };
    const applyComposer = vi.fn<PluginUiHostApi['applyComposer']>().mockResolvedValue({ status: 'applied', revision: 2 });
    const focusComposer = vi.fn<PluginUiHostApi['focusComposer']>().mockResolvedValue({ status: 'focused' });
    const host = { activeComposer: async () => ({ kind: 'session' as const, sessionId: 'other-session' }),
        readComposer: vi.fn<PluginUiHostApi['readComposer']>().mockResolvedValue({ status: 'ready', snapshot: {
            v: 1, ref, revision: 1, text: '', state: { editable: true }, attachments: [], references: [],
        } as never }), applyComposer, focusComposer };
    const first = selection('B4', 14);
    const second = selection('B6', 24);
    await addOfficeSelectionToMessage(host, first, ref);
    await addOfficeSelectionToMessage(host, second, ref);
    expect(focusComposer).toHaveBeenLastCalledWith(ref);

    const [a, b] = applyComposer.mock.calls.map(([, transaction]) => {
        const [operation] = transaction.operations;
        if (operation?.kind !== 'attachment.add') throw new Error('Expected the page to add a composer attachment');
        return operation.value;
    });
    expect(a!.key).not.toBe(b!.key);
    expect(a?.presentation.label).toBe('Prices B4');
    expect(b?.presentation.label).toBe('Prices B6');

    // The host removes attachments by instance. Round-trip the remaining sent record through its persisted protocol.
    const reopened = ComposerAttachmentInputV1Schema.parse(JSON.parse(JSON.stringify({ v: 1,
        instanceId: 'selected-b6', attachment: { pluginId: manifest.id, localId: 'office-selection' },
        key: b!.key, value: b!.value, presentation: { ...b!.presentation, typeLabel: 'Office selection' },
    })));
    expect(reopened).toMatchObject({
        presentation: {
            label: 'Prices B6',
            openFile: {
                kind: 'workspace_file', workspaceId: 'riverbank', machineId: 'machine', path: 'prices.xlsx',
                filePosition: { pluginId: manifest.id, position: second.address.place },
            },
        },
        value: second,
    });
    const result = await resolveForDispatch!({ sessionId: ref.sessionId, localId: 'office-selection', attachments: [reopened] }, {} as never);
    expect(result.attachments).toEqual([{ instanceId: 'selected-b6', status: 'ready', data: second, context: expect.stringContaining('Prices B6') }]);
    expect(result.attachments[0]).toMatchObject({ context: expect.stringContaining(JSON.stringify(second.address)) });
    expect(result.attachments[0]).toMatchObject({ context: expect.stringContaining('Prices, Delivery, Glazes') });
    expect(result.attachments[0]).toMatchObject({ context: expect.stringContaining('\nB6 Porcelain: €24 (stored value 24)\n') });
    expect(result.attachments[0]).toMatchObject({ context: expect.stringContaining('Action happier.document-previews/actions/office/edit') });
    expect(result.attachments[0]).toMatchObject({ context: expect.stringContaining('Action happier.document-previews/actions/office/inspect') });
    expect(result.attachments[0]).not.toMatchObject({ context: expect.stringContaining('Prices B4') });

    const large = {
        ...second,
        address: { ...second.address, label: 'Prices, B4 to B9000',
            place: { format: 'xlsx' as const, sheet: 'Prices', range: 'B4:B9000' } },
        cells: Array.from({ length: 8997 }, (_, index) => ({
            ref: `B${index + 4}`, name: 'Porcelain', text: '€24', value: 24,
        })),
    };
    await addOfficeSelectionToMessage(host, large, ref);
    const operation = applyComposer.mock.lastCall?.[1].operations[0];
    if (operation?.kind !== 'attachment.add') throw new Error('Expected the page to attach the large selection');
    const authored = ComposerAttachmentAuthorValueV1Schema.parse(operation.value);
    const excerpt = authored.value;
    expect(authored.presentation.label).toBe(large.address.label);
    expect(excerpt).toMatchObject({ address: large.address });
    const resolved = await resolveForDispatch!({ sessionId: ref.sessionId, localId: 'office-selection',
        attachments: [{ value: excerpt, key: authored.key, instanceId: 'large-selection' }] }, {} as never);
    expect(resolved.attachments[0]).toMatchObject({ context: expect.stringMatching(/\d+ more cells/), data: excerpt });
});
