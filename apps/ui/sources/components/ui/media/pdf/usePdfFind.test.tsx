// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { storage } from '@/sync/domains/state/storage';
import { createPdfFindModel } from './pdfFindModel';
import { usePdfFind } from './usePdfFind';

// Real browser focus and keyboard dispatch require the platform's RNW boundary.
vi.mock('react-native', async () => await import('react-native-web'));

describe('mounted PDF shared Find registration', () => {
    it('steps PDF matches and restores focus after either Find close path', async () => {
        Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
        const settings = storage.getState().settings;
        storage.setState({ settings: { ...settings,
            keyboardShortcutDisabledCommandIdsV1: [], keyboardShortcutOverridesV1: {} } });
        const revealed: number[] = [];
        const model = createPdfFindModel({ reveal: match => revealed.push(match.start) });
        model.setDocument({ numPages: 1, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: 'retry retry retry' }] }) }) });
        const container = document.createElement('div'); document.body.appendChild(container);
        const root = createRoot(container);
        function Surface() {
            const origin = React.useRef<HTMLButtonElement | null>(null);
            const scope = React.useRef<HTMLDivElement | null>(null);
            const field = React.useRef<HTMLInputElement | null>(null);
            const find = usePdfFind({ surfaceId: 'pdf:test', active: true, document: null, controller: model,
                containsFocus: () => Boolean(scope.current?.contains(document.activeElement)),
                isInputFocused: () => document.activeElement === field.current,
                focusInput: () => field.current?.focus(), reveal: () => {} });
            return <div ref={scope}>
                <button ref={origin}>PDF</button><input ref={field} />
                <button onClick={find.controller.close}>Close</button>
            </div>;
        }
        const key = async (key: string, code: string, shiftKey = false) => {
            const event = new KeyboardEvent('keydown', { key, code, metaKey: key !== 'Escape', shiftKey, bubbles: true, cancelable: true });
            await act(async () => { document.activeElement!.dispatchEvent(event); }); return event;
        };
        try {
            await act(async () => { root.render(<KeyboardShortcutProvider handlers={{}}><PluginSurfaceFocusEligibilityProvider active><Surface /></PluginSurfaceFocusEligibilityProvider></KeyboardShortcutProvider>); });
            await act(async () => { container.querySelector('button')!.focus(); });
            expect((await key('f', 'KeyF')).defaultPrevented).toBe(true);
            expect(model.getSnapshot().open).toBe(true);
            await act(async () => { model.setQuery('retry'); await model.whenSettled(); });
            await key('g', 'KeyG'); await key('g', 'KeyG', true);
            expect(model.status).toMatchObject({ current: 1, total: 3 });
            expect(revealed).toEqual([0, 6, 0]);
            expect(document.activeElement).toBe(container.querySelector('input'));
            await key('Escape', 'Escape');
            expect(model.getSnapshot().open).toBe(false);
            expect(document.activeElement).toBe(container.querySelector('button'));
            await key('f', 'KeyF');
            expect(model.getSnapshot().open).toBe(true);
            await act(async () => { container.querySelectorAll('button')[1]!.click(); });
            expect(model.getSnapshot().open).toBe(false);
            expect(document.activeElement).toBe(container.querySelector('button'));
        } finally { await act(async () => { root.unmount(); }); container.remove(); storage.setState({ settings }); }
    });
});
