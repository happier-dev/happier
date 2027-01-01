// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { PageEditorAgentTurn } from '@/sync/domains/browser/pageEdits/types';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { PageEditorPanel } = await import('./PageEditorPanel');
const { PageEditorFoot } = await import('./PageEditorFoot');
const { usePageEditorScreen } = await import('./pageEditorScreen');
const { PageEditorSay } = await import('./PageEditorStage');
const { createTestPage, pagePart } = await import('./pageEditorTestEditor.testHelpers');

afterEach(standardCleanup);

function open(page: ReturnType<typeof createTestPage>, phone = false) {
    function Panel() {
        const screen = usePageEditorScreen(page.useEditor());
        return <>{phone ? <PageEditorFoot screen={screen} say={null} /> : null}<PageEditorPanel screen={screen} phone={phone} /></>;
    }
    return renderScreen(<Panel />);
}
describe('a wish that needs the app’s code', () => {
    const turn: PageEditorAgentTurn = { sessionId: 'session-1', agentId: 'claude', turnId: 'turn-1', state: 'needsCode', currentStep: null,
        answer: 'I haven’t begun.', wish: 'A page of its own for summer.', pageAddress: 'https://shop.example.com/newsletter' };
    it.each([['build', [turn]], ['leave', []]] as const)('%s puts the answer away, and only building goes on to the code', async (press, built) => {
        const page = createTestPage();
        const onward: PageEditorAgentTurn[] = [];
        function Say() {
            const [away, setAway] = React.useState<string | null>(null);
            const screen = usePageEditorScreen({ ...page.useEditor(), agentTurn: away === turn.turnId ? null : turn, putAwayTurn: setAway });
            return <PageEditorSay screen={screen} say={{ agentId: 'claude', agentName: 'Claude', files: null, send: async () => true, stop: null, buildInCode: (asked) => { onward.push(asked); } }} />;
        }
        const screen = await renderScreen(<Say />);
        expect(screen.getTextContent()).toContain('I haven’t begun.');
        await screen.pressByTestIdAsync(`page-editor.needs-code.${press}`);
        expect(screen.findByTestId('page-editor.needs-code')).toBeNull();
        expect(onward).toEqual(built);
        expect(screen.findByTestId('page-editor.composer')).not.toBeNull();
    });
});

const payloads = (page: ReturnType<typeof createTestPage>) => page.entries().map((entry) => entry.payload);

describe('changing a pressed part by hand', () => {
    it('writes one line for the words and undoes only the line that is asked for', async () => {
        const page = createTestPage();
        const screen = await open(page);
        await act(async () => page.press(pagePart('.buy', { styles: { 'border-radius': '10px' } })));
        await act(async () => screen.changeTextByTestId('page-editor.part.words', 'Take'));
        await act(async () => screen.changeTextByTestId('page-editor.part.words', 'Take it with you'));
        await screen.pressByTestIdAsync('page-editor.part.hide');
        expect(payloads(page)).toEqual([expect.objectContaining({ kind: 'text', text: 'Take it with you' }), expect.objectContaining({ kind: 'hidden', hidden: true })]);

        await screen.pressByTestIdAsync('page-editor.tab:changes');
        await screen.pressByTestIdAsync(`page-change.${page.entries()[0]!.id}.undo`);
        expect(payloads(page)).toEqual([expect.objectContaining({ kind: 'hidden', hidden: true })]);
    });

    it('leaves out a line of several looks, and one step back brings all of it again', async () => {
        const look = (id: string, property: string, value: string) => ({ id, by: { kind: 'person' as const }, hidden: false, device: 'both' as const, partKind: 'button' as const, partName: null, payload: { kind: 'style' as const, target: pagePart('.buy').target, property, value } });
        const page = createTestPage([look('fill', 'background-color', 'rgb(181, 70, 46)'), look('corners', 'border-radius', '24px')]);
        const screen = await open(page);
        await screen.pressByTestIdAsync('page-editor.tab:changes');
        await screen.pressByTestIdAsync('page-change.fill.hide');
        expect(page.entries().map((entry) => entry.hidden)).toEqual([true, true]);
        await act(async () => page.undo());
        expect(page.entries().map((entry) => entry.hidden)).toEqual([false, false]);
    });

    it('keeps the page in sight on a phone until the person asks for the controls', async () => {
        const page = createTestPage();
        const screen = await open(page, true);
        expect(screen.findByTestId('page-editor.panel')).toBeNull();
        await screen.pressByTestIdAsync('page-editor.foot.open');
        expect(screen.findByTestId('page-editor.panel')).not.toBeNull();
        await screen.pressByTestIdAsync('page-editor.sheet');
        expect(screen.findByTestId('page-editor.panel')).toBeNull();
    });
});
