/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { usePaneRegionFocusBoundary } from '@/components/appShell/panes/paneRegion';
import { AppShellMaterialFrame } from './AppShellMaterialFrame';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    document.body.replaceChildren();
});

function MainPane() {
    const boundary = usePaneRegionFocusBoundary('main', true);
    return <section {...boundary} tabIndex={-1}><button data-testid="main-action">Main action</button></section>;
}

it('puts a focus-revealed skip link before chrome and moves focus through the main region owner', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<AppShellMaterialFrame showChrome dragEnabled={false} leftOffsetPx={0}
        sidebarWidth={320} titleStrip={<button>Title action</button>} rail={<button>Rail action</button>}
        column={null} peek={null}><MainPane /></AppShellMaterialFrame>));
    const link = container.querySelector<HTMLAnchorElement>('a')!;
    expect(link).not.toBeNull();
    expect(container.querySelector('a, button, [tabindex="0"]')).toBe(link);
    expect(link.textContent).toBeTruthy();
    expect(link.style.clip).not.toBe('');
    const mainAction = container.querySelector<HTMLButtonElement>('[data-testid="main-action"]')!;
    await act(async () => mainAction.focus());
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })); });
    await act(async () => link.focus());
    expect(document.activeElement).toBe(link);
    expect(link.style.clip).toBe('');
    const activation = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => { link.dispatchEvent(activation); });
    expect(activation.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(mainAction);
    expect(link.style.clip).not.toBe('');
});

it('keeps a native anchor to the focusable main landmark on pages without a pane host', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<AppShellMaterialFrame showChrome dragEnabled={false} leftOffsetPx={0}
        sidebarWidth={0} titleStrip={<button>Title action</button>} rail={null} column={null} peek={null}><div>Simple page</div></AppShellMaterialFrame>));
    const link = container.querySelector<HTMLAnchorElement>('a')!;
    expect(link).not.toBeNull();
    const main = container.querySelector<HTMLElement>('[role="main"]')!;
    expect(link.hash).toBe(`#${main.id}`);
    expect(main.tabIndex).toBe(-1);
    const activation = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => { link.dispatchEvent(activation); });
    expect(activation.defaultPrevented).toBe(false);
});

it('offers no skip link when no chrome stands before the page (signed-out Welcome)', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(<AppShellMaterialFrame showChrome={false} dragEnabled={false} leftOffsetPx={0}
        sidebarWidth={0} titleStrip={null} rail={null} column={null} peek={null}><button>Page action</button></AppShellMaterialFrame>));
    expect(container.querySelector('[role="main"]')).not.toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('a, button')?.textContent).toBe('Page action');
});
