/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';

// The field is a real RNW text input, so web key delivery to the disclosure is exercised.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { MainScreenHeader, useMainScreenSearch } = await import('./MainScreenHeader');
const { CompactSearchField } = await import('@/components/ui/forms/CompactSearchField');

function SessionsSearch() {
    const [value, setValue] = React.useState('');
    const search = { value, onChangeText: setValue, placeholder: 'Search sessions...', testID: 'sessions-search' };
    const disclosure = useMainScreenSearch(search);
    return (
        <>
            <button data-testid="toggle" onClick={disclosure.toggle}>Search</button>
            {disclosure.open ? (
                <CompactSearchField testID={search.testID} value={value} onChangeText={setValue} placeholder={search.placeholder}
                    autoFocus={disclosure.focusOnOpen} onKeyPress={disclosure.onKeyPress} />
            ) : null}
        </>
    );
}

function typeInto(input: HTMLInputElement, text: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('a main screen search on web', () => {
    it.each([[true, true], [false, false]])('puts the cursor in a field that stands open (%s) when / is pressed', async (open, focused) => {
        // A computer with a mouse: keys are only named where there is a keyboard.
        vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: fine)', addEventListener: () => {}, removeEventListener: () => {} }));
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(<MainScreenHeader title="Discover"
                search={{ value: '', onChangeText: () => {}, placeholder: 'Search the Store', testID: 'store-search', open }} />));
            // The field says the key that reaches it, and only where the key works.
            expect(container.querySelector('[data-testid="store-search:shortcut"]')?.textContent ?? null).toBe(open ? '/' : null);
            const press = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
            await act(async () => { document.body.dispatchEvent(press); });
            expect(press.defaultPrevented).toBe(focused);
            expect(document.activeElement === container.querySelector('input')).toBe(focused);
        } finally {
            vi.unstubAllGlobals();
            await act(async () => root.unmount());
            container.remove();
        }
    });
    it.each(['', 'workspace'])('keeps only a search with a query open after focus moves to a project row (%j)', async (query) => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        function Projects() {
            const [value, onChangeText] = React.useState('');
            return <>
                <MainScreenHeader title="Projects" search={{ value, onChangeText, placeholder: 'Search', testID: 'projects-search' }} />
                <button data-testid="project-row">Workspace</button>
            </>;
        }
        try {
            await act(async () => root.render(<Projects />));
            const magnifier = container.querySelector<HTMLElement>('[data-testid="projects-search:toggle"]')!;
            await act(async () => magnifier.click());
            const input = container.querySelector<HTMLInputElement>('input')!;
            await act(async () => {
                input.focus();
                if (query) typeInto(input, query);
            });
            expect(input.value).toBe(query);
            const row = container.querySelector<HTMLButtonElement>('[data-testid="project-row"]')!;
            await act(async () => row.focus());
            expect(document.activeElement).toBe(row);
            expect(container.querySelector<HTMLInputElement>('input')?.value ?? null).toBe(query || null);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('Escape in the field with a query clears it and folds the field away', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => root.render(<SessionsSearch />));
            await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="toggle"]')!.click());
            const input = container.querySelector<HTMLInputElement>('input')!;
            expect(input).not.toBeNull();
            await act(async () => typeInto(input, '/'));
            expect(container.querySelector<HTMLInputElement>('input')!.value).toBe('/');
            input.focus();
            await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
            expect(container.querySelector('input')).toBeNull();
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });
});
