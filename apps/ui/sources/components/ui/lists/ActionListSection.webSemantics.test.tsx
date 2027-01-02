/** @vitest-environment jsdom */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { installUiListsCommonModuleMocks } from './uiListsTestHelpers';

installUiListsCommonModuleMocks({ reactNative: async () => await vi.importActual('react-native-web') });

it('moves focus across composer action sections and presses only the focused action', async () => {
    const { AgentInputActionMenuPopoverContent } = await import(
        '@/components/sessions/agentInput/components/AgentInputActionMenuPopoverContent'
    );
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const attach = vi.fn();
    const customize = vi.fn();
    try {
        await act(async () => root.render(<AgentInputActionMenuPopoverContent actionMenuActions={[
            { id: 'attach', label: 'Attach', section: 'add', onPress: attach },
            { id: 'disabled', label: 'Unavailable', section: 'add', disabled: true, onPress: vi.fn() },
        ]} onCustomizeComposer={customize}><button>Child picker</button></AgentInputActionMenuPopoverContent>));
        const first = host.querySelector<HTMLElement>('[aria-label="Attach"]')!;
        const last = host.querySelector<HTMLElement>('[data-testid="agent-input-action-menu-customize"]')!;
        const menu = first.closest('[role="menu"]');
        expect(menu?.getAttribute('aria-label')).toBeTruthy();
        expect(menu?.querySelector('button')).toBeNull();
        expect(first.getAttribute('role')).toBe('menuitem');
        expect(last.getAttribute('role')).toBe('menuitem');
        expect(first.tabIndex).toBe(0);
        expect(last.tabIndex).toBe(-1);
        await act(async () => first.focus());
        const press = async (key: string) => {
            await act(async () => {
                const target = document.activeElement;
                for (const type of ['keydown', 'keyup']) {
                    target?.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
                }
            });
        };
        await press('End');
        expect(document.activeElement).toBe(last);
        await press('ArrowUp');
        expect(document.activeElement).toBe(first);
        await press('ArrowDown');
        expect(document.activeElement).toBe(last);
        await press('Home');
        expect(document.activeElement).toBe(first);
        await press('End');
        await press('Enter');
        expect(customize).toHaveBeenCalledOnce();
        expect(attach).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('exposes checked semantics on a grouping radio and pressed semantics on a toggle', async () => {
    const { ActionListSection } = await import('./ActionListSection');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ActionListSection actions={[
            { id: 'group', label: 'Group by project', selected: true, singleChoice: true, onPress: () => {} },
            { id: 'toggle', label: 'Show archived', selected: true, onPress: () => {} },
        ]} />));
        const radio = host.querySelector('[role="radio"]');
        const toggle = host.querySelector('[role="button"]');
        expect(radio?.getAttribute('aria-checked')).toBe('true');
        expect(toggle?.getAttribute('aria-pressed')).toBe('true');
        expect(radio?.getAttribute('aria-pressed')).toBeNull();
        expect(toggle?.getAttribute('aria-checked')).toBeNull();
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
