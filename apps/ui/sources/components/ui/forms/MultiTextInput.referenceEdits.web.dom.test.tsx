/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { installFormsCommonModuleMocks } from './formsTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
installFormsCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });

// Vitest's default resolver selects the native file; choose the real web owner
// exactly as Metro does, keeping the editor and every consumer's logic real.
vi.mock('@/components/ui/forms/MultiTextInput', async () => await import('./MultiTextInput.web'));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const rangeRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
const rangeBounds = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
const scrollBy = window.scrollBy;

beforeAll(() => {
    // jsdom has no layout engine. Only supply the browser geometry boundary;
    // ProseMirror selection, DOM observation and text transactions stay real.
    const rect = new DOMRect(0, 0, 1, 16);
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true,
        value: () => Object.assign([rect], { item: (index: number) => index === 0 ? rect : null }) });
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => rect });
    window.scrollBy = () => {};
});

afterAll(() => {
    if (rangeRects) Object.defineProperty(Range.prototype, 'getClientRects', rangeRects);
    else Reflect.deleteProperty(Range.prototype, 'getClientRects');
    if (rangeBounds) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeBounds);
    else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    window.scrollBy = scrollBy;
});

afterEach(async () => {
    await act(async () => root?.unmount());
    container?.remove();
    root = null;
    container = null;
});

async function render(element: React.ReactElement) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(element));
    return container;
}

describe('structured MultiTextInput web consumers', () => {
    it('saves and reopens a Workflow prompt with the Session reference after replacing only surrounding text', async () => {
        const { WorkflowStepPrompt } = await import('@/components/workflows/editor/WorkflowStepEditor');
        const { createWorkflowAuthoringComposerCustody } = await import('@/components/sessions/authoring/authoringComposerCustody');
        const sessionRef = 'session:cmv35zdl300n7m2tgnj0yd98z';
        const label = 'Nightly quiet check';
        const token = formatInlineReferenceTokenV1({ label, ref: sessionRef });
        const reference = { kind: 'happier.session', ref: sessionRef, token, label };
        const before = `Open ${token} too`;
        const after = `Inspect ${token} too`;
        type Step = React.ComponentProps<typeof WorkflowStepPrompt>['step'];
        let saved: Step['document'] = { text: before, references: [reference], attachments: [] };
        function Prompt() {
            const [document, setDocument] = React.useState(saved);
            const [custody] = React.useState(() => createWorkflowAuthoringComposerCustody('reference-edits').entryFor('step'));
            return <WorkflowStepPrompt
                step={{ kind: 'step', id: 'step', name: 'Step', input: [], document, result: { kind: 'text' } }}
                custody={custody} composerScope={{ kind: 'machine', serverId: 'home-a', machineId: null }}
                testID="prompt" accessibilityLabel="Prompt" editable editing
                onChangeDocument={next => { saved = next; setDocument(next); }}
                onChangeInput={() => {}} onFocusPrompt={() => {}}
            />;
        }

        const page = await render(<Prompt key="first" />);
        const input = page.querySelector<HTMLElement>('.ProseMirror[contenteditable="true"]')!;
        const prefix = input.querySelector('[data-composer-chip]')?.previousSibling;
        expect(prefix).toBeInstanceOf(Text);
        if (!(prefix instanceof Text)) throw new Error('Expected editable text followed by a Session chip');

        input.focus();
        window.getSelection()!.setBaseAndExtent(prefix, 0, prefix, 4);
        await act(async () => {
            // jsdom has no editing default action. Apply the same text-node
            // mutation that ProseMirror observes after a browser replacement.
            prefix.replaceData(0, 4, 'Inspect');
            window.getSelection()!.collapse(prefix, 7);
            input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Inspect' }));
            await Promise.resolve();
        });
        expect(saved).toEqual({ text: after, references: [expect.objectContaining({ ref: sessionRef, token })], attachments: [] });
        await act(async () => root!.render(<Prompt key="reopen" />));
        expect(page.querySelector('[data-composer-chip]')?.textContent).toBe(label);
    });
});
