/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from '@/components/ui/popover/popoverTestHelpers';

installPopoverCommonModuleMocks({
    reactNative: async () => {
        const native = await vi.importActual<typeof import('react-native')>('react-native-web');
        const dimensions = () => ({ width: 1440, height: 1000, scale: 1, fontScale: 1 });
        return { ...native, useWindowDimensions: dimensions, Dimensions: { get: dimensions, addEventListener: native.Dimensions.addEventListener.bind(native.Dimensions) } };
    },
});

const { PopoverPortalTargetProvider } = await import('@/components/ui/popover/PopoverPortalTargetProvider');
const { AgentInputContentPopover } = await import('./AgentInputContentPopover');
const { AgentInputSelectionListPopover } = await import('./AgentInputSelectionListPopover');
const { PermissionModePicker } = await import('./PermissionModePicker');

const styles = {
    overlaySection: {}, overlaySectionTitle: {}, overlayOptionRow: {}, overlayOptionRowPressed: {},
    overlayOptionLabel: {}, overlayOptionLabelSelected: {}, overlayOptionLabelUnselected: {}, overlayOptionDescription: {},
} satisfies React.ComponentProps<typeof PermissionModePicker>['styles'];
const MODES = [{ id: 'build', label: 'Build' }, { id: 'plan', label: 'Plan' }, { id: 'ask', label: 'Ask first' }];

type Place = Readonly<{ open: boolean; anchorRef: React.RefObject<HTMLButtonElement | null>; onRequestClose: () => void }>;
let unmount: (() => Promise<void>) | null = null;
afterEach(async () => { await unmount?.(); unmount = null; });

/** A composer button that holds the keyboard, pressed with Enter. */
async function openFromTheKeyboard(popover: (place: Place) => React.ReactNode) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    unmount = async () => { await act(async () => root.unmount()); container.remove(); };
    function Composer() {
        const anchorRef = React.useRef<HTMLButtonElement>(null);
        const [open, setOpen] = React.useState(false);
        return <PopoverPortalTargetProvider>
            <button ref={anchorRef} data-testid="chip" onClick={() => setOpen(true)}>Chip</button>
            {popover({ open, anchorRef, onRequestClose: () => setOpen(false) })}
        </PopoverPortalTargetProvider>;
    }
    await act(async () => root.render(<Composer />));
    const chip = container.querySelector<HTMLButtonElement>('[data-testid="chip"]')!;
    chip.focus();
    await act(async () => chip.click());
    return chip;
}
const focused = () => document.activeElement?.textContent ?? '';
const key = (name: string) => act(async () => {
    const target = document.activeElement!;
    for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }));
});

it('takes the keyboard to the current choice of a list without a search, and Escape gives it back to the button', async () => {
    const chip = await openFromTheKeyboard((place) => <AgentInputSelectionListPopover {...place} selectedOptionId="plan" onSelect={() => undefined}
        rootStep={{ id: 'modes', sections: [{ kind: 'static', id: 'modes', options: MODES }] }} />);
    // Left on the button, Tab would close the list before any choice could be reached.
    await vi.waitFor(() => expect(focused()).toContain('Plan'));
    await key('ArrowDown');
    expect(focused()).toContain('Ask first');
    await key('Escape');
    await vi.waitFor(() => expect(document.activeElement).toBe(chip));
});

it('opens the permission list on the chosen mode, moves with the arrows and chooses only when pressed', async () => {
    const onSelect = vi.fn();
    await openFromTheKeyboard((place) => <AgentInputContentPopover {...place} autoFocusOnOpen content={<PermissionModePicker
        title="Permission mode" selected="read-only" onSelect={onSelect} styles={styles} options={[
            { value: 'default', label: 'Default', description: '' },
            { value: 'read-only', label: 'Read only', description: '' },
            { value: 'yolo', label: 'YOLO', description: '' },
        ]} />} />);
    await vi.waitFor(() => expect(focused()).toBe('Read only'));
    await key('ArrowDown');
    expect(focused()).toBe('YOLO');
    expect(onSelect).not.toHaveBeenCalled();
    await key('Enter');
    expect(onSelect).toHaveBeenCalledWith('yolo');
});
