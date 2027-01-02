// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { parseWorkflowLiteralEngineSelectionV1 } from '@happier-dev/plugin-sdk/automations';

import * as controls from './DesignWorkControls.js';

beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const containers: HTMLElement[] = [];
afterEach(() => {
    for (const container of containers.splice(0)) container.remove();
});

const ENGINES = [
    { value: 'agent:happier.agent.gemini/gemini', label: 'Gemini CLI · Gemini 3 Pro' },
    { value: 'agent:happier.agent.codex/codex', label: 'Codex · GPT-5.5' },
    { value: 'agent:happier.agent.claude/claude', label: 'Claude Code · Opus 5.5', session: true as const },
    { value: 'agent:happier.agent.cursor/cursor', label: 'Cursor · Composer 2', disabled: true, description: 'Not signed in on dev-box-2' },
];

const button = (name: string) => [...document.querySelectorAll('button')].find((candidate) =>
    (candidate.getAttribute('aria-label') ?? candidate.textContent ?? '').includes(name));

describe('Keep improving setup', () => {
    it('starts from the model that drew the design reviewed by the Session’s, and keeps the sheet with the reason when the start fails', async () => {
        const Sheet = (controls as Record<string, unknown>).DesignImproveSheet;
        expect(typeof Sheet).toBe('function');
        const DesignImproveSheet = Sheet as typeof controls.DesignImproveSheet;
        const container = document.createElement('div');
        document.body.append(container);
        containers.push(container);
        const start = vi.fn<controls.DesignImproveSetup['start']>()
            .mockRejectedValueOnce(new Error('Approve the request to keep improving.'))
            .mockResolvedValue(undefined);
        const onClose = vi.fn();
        const root = createRoot(container);
        // The card that opens the sheet has read the models already; the sheet shows that one read.
        await act(async () => root.render(<DesignImproveSheet onClose={onClose} models={{ engines: ENGINES, failed: undefined, retry: vi.fn() }} setup={{
            // The Panel run keeps the engine as the Workflow owner parsed it, not as the listed key.
            name: 'Plan picker', drewWith: parseWorkflowLiteralEngineSelectionV1(ENGINES[0]!.value).data,
            machine: 'dev-box-2', start,
        }} />));

        await act(async () => button('Start 3 rounds')!.click());
        expect(start).toHaveBeenLastCalledWith({
            engine: ENGINES[0]!.value, judge: ENGINES[2]!.value, rounds: 3,
            engineLabels: { improve: ENGINES[0]!.label, judge: ENGINES[2]!.label },
        });
        expect(container.querySelector('[role=alert]')?.textContent).toContain('Approve the request to keep improving.');
        expect(onClose).not.toHaveBeenCalled();

        await act(async () => button('Improve with: Gemini CLI')!.click());
        // A model that can't run here stays in the list, unchosen.
        expect(button('Cursor · Composer 2')?.disabled).toBe(true);
        await act(async () => button('Codex · GPT-5.5')!.click());
        await act(async () => (container.querySelector<HTMLElement>('[role=radiogroup][aria-label="Rounds, at most"] [role=radio]:last-child'))!.click());
        await act(async () => button('Start 5 rounds')!.click());
        expect(start).toHaveBeenLastCalledWith({
            engine: ENGINES[1]!.value, judge: ENGINES[2]!.value, rounds: 5,
            engineLabels: { improve: ENGINES[1]!.label, judge: ENGINES[2]!.label },
        });
        // Another model than the one that drew it is named under the field.
        expect(container.textContent).toContain('Another model than the one that drew it (Gemini CLI · Gemini 3 Pro)');
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => root.unmount());
    });

    it.each(['Escape', 'Cancel', 'Close', 'backdrop'])('keeps the submitted setup through %s until the start settles', async (dismiss) => {
        const container = document.createElement('div');
        document.body.append(container);
        containers.push(container);
        const root = createRoot(container);
        const pending = Promise.withResolvers<void>();
        const start = vi.fn<controls.DesignImproveSetup['start']>()
            .mockReturnValueOnce(pending.promise).mockResolvedValueOnce(undefined);
        const onClose = vi.fn();
        try {
            await act(async () => root.render(<controls.DesignImproveSheet setup={{ name: 'Plan picker', start }}
                models={{ engines: ENGINES, failed: undefined, retry: vi.fn() }} onClose={onClose} />));
            const dialog = container.querySelector<HTMLElement>('[role=dialog]')!;
            await act(async () => button('Start 3 rounds')!.click());
            expect(button('Start 3 rounds')?.disabled).toBe(true);
            await act(async () => {
                if (dismiss === 'Escape') dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                else if (dismiss === 'backdrop') dialog.click();
                else button(dismiss)!.click();
            });
            expect.soft(onClose).not.toHaveBeenCalled();
            await act(async () => pending.reject(new Error('The model could not start.')));
            expect(dialog.querySelector('[role=alert]')?.textContent).toContain('The model could not start.');
            expect(button('Start 3 rounds')?.disabled).toBe(false);
            expect(button('Cancel')?.disabled).toBe(false);
            await act(async () => button('Start 3 rounds')!.click());
            expect(onClose).toHaveBeenCalledTimes(1);
        } finally {
            await act(async () => root.unmount());
        }
    });

    it('waits for the catalog after a reconnect and submits only usable model choices', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        containers.push(container);
        const root = createRoot(container);
        const [gemini, codex, session] = ENGINES;
        const drawn = { value: 'agent:happier.agent.opencode/opencode', label: 'OpenCode · GPT-5.5' };
        const refreshed = Promise.withResolvers<Awaited<ReturnType<controls.DesignWorkPanel['listEngines']>>>();
        const listEngines = vi.fn<controls.DesignWorkPanel['listEngines']>()
            .mockResolvedValueOnce([...ENGINES, drawn])
            .mockReturnValueOnce(refreshed.promise);
        const watchReconnect = vi.fn<NonNullable<controls.DesignWorkPanel['watchReconnect']>>()
            .mockResolvedValue({ dispose: vi.fn() });
        const start = vi.fn<controls.DesignImproveSetup['start']>().mockResolvedValue(undefined);
        const setup = { name: 'Plan picker', drewWith: parseWorkflowLiteralEngineSelectionV1(drawn.value).data, start };
        function Sheet() {
            const models = controls.useDesignPanelEngines(listEngines, undefined, watchReconnect);
            return <controls.DesignImproveSheet setup={setup} models={models} onClose={vi.fn()} />;
        }

        try {
            await act(async () => root.render(<Sheet />));
            await act(async () => button(`Improve with: ${drawn.label}`)!.click());
            await act(async () => button(codex!.label)!.click());
            await act(async () => button(`Review with: ${session!.label}`)!.click());
            await act(async () => button(gemini!.label)!.click());
            expect(button('Start 3 rounds')?.disabled).toBe(false);

            await act(async () => watchReconnect.mock.calls[0]![0]());
            expect(button('Cancel')?.disabled).toBe(false);
            expect.soft(button('Start 3 rounds')?.disabled).toBe(true);
            await act(async () => button('Start 3 rounds')!.click());
            expect.soft(start).not.toHaveBeenCalled();

            await act(async () => refreshed.resolve([drawn, session!, { ...gemini!, disabled: true }]));
            expect(button('Start 3 rounds')?.disabled).toBe(false);
            await act(async () => button('Start 3 rounds')!.click());
            expect(start).toHaveBeenLastCalledWith({
                engine: drawn.value, judge: session!.value, rounds: 3,
                engineLabels: { improve: drawn.label, judge: session!.label },
            });
        } finally {
            await act(async () => root.unmount());
        }
    });

    it('starts from the Session’s model when nothing says which one drew the design', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        containers.push(container);
        const root = createRoot(container);
        await act(async () => root.render(<controls.DesignImproveSheet onClose={vi.fn()} models={{ engines: ENGINES, failed: undefined, retry: vi.fn() }}
            setup={{ name: 'Plan picker', start: vi.fn() }} />));
        expect(button(`Improve with: ${ENGINES[2]!.label}`)).toBeDefined();
        await act(async () => root.unmount());
    });
});

const READ_ONLY = 'This Agent can’t be limited to reading files. Choose another Agent.';
const MIXED = [
    { value: 'agent:happier.agent.gemini/gemini', label: 'Gemini', disabled: true, description: READ_ONLY },
    { value: 'agent:happier.agent.claude/claude', label: 'Claude' },
    { value: 'agent:happier.agent.cursor/cursor', label: 'Cursor', disabled: true, description: 'Not installed on dev-box-2' },
    { value: 'agent:happier.agent.grok/grok', label: 'Grok', disabled: true, description: READ_ONLY },
    { value: 'agent:happier.agent.codex/codex', label: 'Codex' },
];
const count = (text: string | null | undefined, part: string) => (text ?? '').split(part).length - 1;
const namedBy = (group: Element | null) => document.getElementById(group?.getAttribute('aria-labelledby') ?? '')?.textContent;

/** The Agents a person can choose come first; a reason several others share is said once, for the group it explains. */
function expectTidy(list: Element, rows: string) {
    const all = [...list.querySelectorAll<HTMLButtonElement>(rows)];
    expect(all.map(row => [row.textContent, row.disabled])).toEqual([
        ['Claude', false], ['Codex', false], ['CursorNot installed on dev-box-2', true], ['Gemini', true], ['Grok', true],
    ]);
    expect(count(list.textContent, READ_ONLY)).toBe(1);
    const shared = all[3]!.closest('[role=group][aria-labelledby]');
    expect(namedBy(shared)).toBe(READ_ONLY);
    expect(shared?.contains(all[4]!)).toBe(true);
    expect(shared?.contains(all[2]!)).toBe(false);
}

describe('Agents that can’t be chosen', () => {
    it('follow the choices in Start a Design panel, with a shared reason said once', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        containers.push(container);
        const root = createRoot(container);
        await act(async () => root.render(<controls.DesignPanelStartSheet onClose={vi.fn()} panel={{
            frames: [{ frameId: 'hero', title: 'Hero' }], listEngines: async () => MIXED, start: vi.fn(),
        }} />));
        expectTidy(container.querySelector('[role=group][aria-label=Models]')!, '[role=checkbox]');
        await act(async () => root.unmount());
    });

    it('follow the choices in both Keep improving lists, with a shared reason said once', async () => {
        const container = document.createElement('div');
        document.body.append(container);
        containers.push(container);
        const root = createRoot(container);
        await act(async () => root.render(<controls.DesignImproveSheet onClose={vi.fn()} models={{ engines: MIXED, failed: undefined, retry: vi.fn() }}
            setup={{ name: 'Plan picker', start: vi.fn() }} />));
        for (const field of ['Improve with', 'Review with']) {
            await act(async () => button(`${field}: Claude`)!.click());
            expectTidy(container.querySelector(`[role=menu][aria-label="${field}"]`)!, '[role=menuitemradio]');
            await act(async () => button(`${field}: Claude`)!.click());
        }
        await act(async () => root.unmount());
    });
});
