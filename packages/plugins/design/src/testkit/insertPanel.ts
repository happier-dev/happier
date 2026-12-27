import { act } from 'react';

import type { DesignInsertCategory } from '../ui/editor/DesignInsertPanel.js';

/** The open Insert panel (docked, or the phone sheet), on one category. Opens it from the tool pill when it is closed. */
export async function openInsertPanel(host: ParentNode, category: DesignInsertCategory): Promise<HTMLElement> {
  const panel = () => host.querySelector<HTMLElement>('.dci');
  if (!panel()) {
    // A press anywhere else closes the quick menu the last opening left behind.
    await act(async () => host.querySelector('button')?.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true })));
    const open = host.querySelector<HTMLButtonElement>('button[aria-label="Insert"]')
      ?? [...host.querySelectorAll<HTMLButtonElement>('.dce-tpill button')].find(button => button.textContent === 'Insert');
    if (!open) throw new Error('This Studio offers no Insert.');
    await act(async () => open.click());
  }
  const tab = panel()?.querySelector<HTMLButtonElement>(`[role="tab"][data-category="${category}"]`);
  if (!tab) throw new Error(`Insert offers no ${category}: ${[...panel()?.querySelectorAll('[role=tab]') ?? []].map(item => item.textContent).join(', ')}`);
  if (tab.getAttribute('aria-selected') !== 'true') await act(async () => tab.click());
  return panel()!;
}

/** The panel's tile, shape or button whose name starts with `name`. */
export function insertChoice(panel: ParentNode, name: string): HTMLButtonElement {
  const choice = [...panel.querySelectorAll<HTMLButtonElement>('.dci-pane button')]
    .find(button => (button.getAttribute('aria-label') ?? button.textContent ?? '').startsWith(name));
  if (!choice) throw new Error(`Insert shows no “${name}”: ${panel.textContent}`);
  return choice;
}
