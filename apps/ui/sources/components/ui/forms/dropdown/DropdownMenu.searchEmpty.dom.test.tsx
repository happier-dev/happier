/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// Use real RNW pressables and real modal/menu/selection owners; only native
// styling, keyboard, and CJS platform adapters cross the test boundary.
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsRealModule } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsRealModule();
});
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props),
}));

import { DropdownMenu } from './DropdownMenu';
import { t } from '@/text';

it('says a search found nothing in the search\'s own words, and keeps its empty text for a list with nothing at all', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    const menu = (items: readonly Readonly<{ id: string; title: string }>[]) => (
        <DropdownMenu open onOpenChange={() => {}} onSelect={() => {}} search emptyLabel="No scope yet"
            trigger={<button data-testid="menu-trigger">Scope</button>} items={items} />
    );
    try {
        await act(async () => { root.render(menu([{ id: 'mine', title: 'Mine' }, { id: 'team', title: 'Team' }])); });
        const input = await vi.waitFor(() => {
            const found = document.querySelector<HTMLInputElement>('input');
            expect(found).not.toBeNull();
            return found!;
        });
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'zzz');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await vi.waitFor(() => expect(document.body.textContent).toContain(t('common.noMatches')));
        expect(document.body.textContent).not.toContain('No scope yet');
        // With nothing to offer at all, the list's own words still say so.
        await act(async () => { root.render(menu([])); });
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await vi.waitFor(() => expect(document.body.textContent).toContain('No scope yet'));
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});
