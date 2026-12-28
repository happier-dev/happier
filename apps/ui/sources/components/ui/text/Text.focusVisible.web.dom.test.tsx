/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// The marker must survive the real RNW prop filter to reach forced-colors CSS.
vi.mock('react-native', async () => vi.importActual('react-native-web'));

// Keep the real settings hook/store; vitestSetup owns the in-memory persistence boundaries.
const { Text, TextInput } = await import('./Text');

it('marks real single-line and multiline inputs for the shared forced-colors focus rule', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<>
            <TextInput testID="core-field" accessibilityLabel="Name" value="Draft" onChangeText={() => {}} />
            <TextInput testID="core-multiline" accessibilityLabel="Notes" value="Notes" multiline onChangeText={() => {}} />
        </>));
        for (const testId of ['core-field', 'core-multiline']) {
            const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-testid="${testId}"]`);
            expect(input).not.toBeNull();
            expect(input!.getAttribute('data-happier-text-input')).toBe('true');
            expect(getComputedStyle(input!).outlineWidth).toBe('0px');
        }
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('paints a field above its card\'s positioned background, and keeps a position the caller sets', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<>
            <TextInput testID="plain" value="Refund plan" onChangeText={() => {}} />
            <TextInput testID="placed" style={{ position: 'absolute' }} value="" onChangeText={() => {}} />
        </>));
        const position = (testId: string) => getComputedStyle(container.querySelector(`[data-testid="${testId}"]`)!).position;
        expect(position('plain')).toBe('relative');
        expect(position('placed')).toBe('absolute');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('names the direction of long text in a multiline field, so the browser does not detect it for every line', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const direction = async (value: string) => {
        await act(async () => root.render(<TextInput testID="notes" multiline value={value} onChangeText={() => {}} />));
        return container.querySelector('textarea')?.getAttribute('dir');
    };
    try {
        expect(await direction('A short note')).toBe('auto');
        expect(await direction('A long note. '.repeat(20_000))).toBe('ltr');
        expect(await direction('הערה ארוכה. '.repeat(20_000))).toBe('rtl');
        expect(await direction('ملاحظة طويلة. '.repeat(20_000))).toBe('rtl');
        expect(await direction('A long note.\nהערה ארוכה.\n'.repeat(20_000))).toBe('auto');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('keeps scaling opt-outs and caller markers on real web text and inputs', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(<>
            <Text testID="pre-scaled-label" disableUiFontScaling dataSet={{ surface: 'preview' }}>Preview</Text>
            <TextInput testID="pre-scaled-field" disableUiFontScaling dataSet={{ surface: 'editor' }} />
            <Text testID="ordinary-label">Name</Text>
        </>));
        const label = container.querySelector('[data-testid="pre-scaled-label"]');
        const field = container.querySelector('[data-testid="pre-scaled-field"]');
        expect(label?.getAttribute('data-happier-ui-font-scaling')).toBe('disabled');
        expect(label?.getAttribute('data-surface')).toBe('preview');
        expect(field?.getAttribute('data-happier-ui-font-scaling')).toBe('disabled');
        expect(field?.getAttribute('data-surface')).toBe('editor');
        expect(field?.getAttribute('data-happier-text-input')).toBe('true');
        expect(container.querySelector('[data-testid="ordinary-label"]')?.hasAttribute('data-happier-ui-font-scaling')).toBe(false);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
