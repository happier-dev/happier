// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    // The words whose width decides what fits; the second type is as long as the longest language's.
    translate: (key: string) => ({ 'common.yes': 'Yes', 'common.no': 'No', 'workflows.inputs.noDefault': 'No default',
        'workflows.inputs.typeBoolean': 'Yes or no', 'workflows.inputs.typeParticipants': 'Структурированные данные' })[key] ?? key,
}));

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

/**
 * An optional input's default beside its label in a phone's Settings pane at large text
 * (FIN-QA-LARGETEXT F8: the field ran 29 px past a 195 px screen).
 */
it.each([150, 420])('keeps an optional input\'s default field inside the pane (%spx)', async (width) => {
    const { WorkflowInputsEditor } = await import('./WorkflowInputsEditor');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
        <View testID="pane" style={{ width }}>
            <WorkflowInputsEditor testIDPrefix="editor" onChange={() => {}}
                inputs={[{ name: 'summary', valueType: 'json', required: false, default: { summary: 'Release notes' } }]} />
        </View>,
    ));
    const layout = await measureWebLayout(host, { viewport: { width: Math.max(width, 400), height: 600 }, settle: replay => act(replay) });
    const pane = layout.rect('pane');
    const field = layout.rect('editor-input-0-default');
    expect(field.left).toBeGreaterThanOrEqual(pane.left - 0.5);
    expect(field.right).toBeLessThanOrEqual(pane.right + 0.5);
});

/** No default, Yes and No stand in the Default column of the table, or the card's line, and never over what follows. */
it.each([['table', 680], ['table', 1000], ['cards', 400], ['cards', 350]] as const)('keeps a Yes or no default inside its place in the %s (%spx)', async (presentation, width) => {
    const { WorkflowInputsEditor } = await import('./WorkflowInputsEditor');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
        <View testID="pane" style={{ width }}>
            <WorkflowInputsEditor testIDPrefix="editor" onChange={() => {}} presentation={presentation}
                inputs={[{ name: 'ready', valueType: 'boolean', required: false, default: true, description: 'Is the greenhouse ready?' }]} />
        </View>,
    ));
    const layout = await measureWebLayout(host, { viewport: { width: 1100, height: 600 }, settle: replay => act(replay), texts: ['Yes'] });
    const pane = layout.rect('pane');
    const yes = layout.textRects('Yes')[0]!;
    expect(yes.clipped).toBe(false);
    const choice = [...layout.rects.keys()].filter((id) => id.startsWith('editor-input-0-default')).flatMap((id) => layout.rects.get(id)!);
    const right = presentation === 'table' ? layout.rect('editor-input-0-description').left : pane.right;
    expect(choice.length).toBeGreaterThan(0);
    for (const part of choice) expect(part.right).toBeLessThanOrEqual(right + 0.5);
});

it('shows a phone\'s input type whole beside its name', async () => {
    const { WorkflowInputsEditor } = await import('./WorkflowInputsEditor');
    const { WorkflowDocumentGridContext } = await import('./workflowEditorStyles');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    // The table's width on a 390 px phone.
    await act(async () => root!.render(
        <WorkflowDocumentGridContext.Provider value="compact">
            <View style={{ width: 316 }}>
                <WorkflowInputsEditor testIDPrefix="editor" onChange={() => {}} inputs={[
                    { name: 'ready', valueType: 'boolean', required: false },
                    { name: 'reviewers', valueType: 'json', inputType: { hostType: 'agentParticipant' }, multiple: true, required: false },
                ]} />
            </View>
        </WorkflowDocumentGridContext.Provider>,
    ));
    const types = [0, 1].map((index) => host!.querySelector(`[data-testid="editor-input-${index}-type-trigger"]`)?.textContent ?? '');
    const layout = await measureWebLayout(host, { viewport: { width: 390, height: 600 }, settle: replay => act(replay), texts: types });
    for (const type of types) {
        expect(type).not.toBe('');
        const [words] = layout.textRects(type);
        expect(words, type).toMatchObject({ clipped: false });
    }
    // A short type stays on one line.
    expect(layout.textRects(types[0]!)[0]!.height).toBeLessThan(layout.rect('editor-input-0').height / 1.5);
});
