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
