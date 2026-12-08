import { act } from 'react';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';

/**
 * The list toolbar's pickers and its overflow are shared `Dropdown`/`Menu`/
 * `Select` menus. A semantic mount made with the RNW adapter's `overlays`
 * option presents an open menu inline, so a test reaches a row the way a
 * reader does: press the trigger, then the row.
 *
 * A trigger is named by its field ("Filter", "Order", "More") and, when it has
 * one, its current choice or count after a colon ("Order: Newest", "Filter: 2");
 * the prefix match keeps a test independent of which choice is current.
 */
export async function openToolbarMenu(shell: PluginUiTestkit, field: string): Promise<void> {
  const triggers = await shell.getAllByRole('button');
  const trigger = triggers.find((candidate) => (
    candidate.name === field || candidate.name?.startsWith(`${field}:`) === true
  ));
  if (trigger === undefined) throw new Error(`No toolbar menu trigger named ${field}`);
  // An already open menu stays open; pressing its trigger again would close it.
  if (trigger.state?.expanded === true) return;
  await act(async () => { await shell.press(trigger); });
}

/** Open a toolbar menu and press one of its rows. */
export async function pressToolbarMenuItem(
  shell: PluginUiTestkit,
  field: string,
  role: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox',
  name: string,
): Promise<void> {
  await openToolbarMenu(shell, field);
  const item = await shell.getByRole(role, { name });
  await act(async () => { await shell.press(item); });
}

/** Open a toolbar menu and find one of its rows (the rest of the query is the testkit's). */
export async function toolbarMenuItem(
  shell: PluginUiTestkit,
  field: string,
  role: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox',
  options: Parameters<PluginUiTestkit['getByRole']>[1],
): Promise<Awaited<ReturnType<PluginUiTestkit['getByRole']>>> {
  await openToolbarMenu(shell, field);
  return await shell.getByRole(role, options);
}

/**
 * The lens facets (Source, Type, Scope, State, Attention, …) are conditions of the one shared filter menu, opened by
 * the funnel named **Filter** at the search field's end ("Filter: 2" while two facets narrow the list) at every
 * width: anchored under the field on a wide page, the shared sheet on a phone. A reader reaches a value by typing its
 * words into the menu's "Add filter…" search; each match is a checkbox row said with its property ("Open · State").
 * Option names are unique across the facets these fixtures plan.
 */
export async function filterFacetOption(
  shell: PluginUiTestkit,
  facet: string,
  options: Parameters<PluginUiTestkit['getByRole']>[1] & Readonly<{ name: string }>,
): Promise<Awaited<ReturnType<PluginUiTestkit['getByRole']>>> {
  await openToolbarMenu(shell, 'Filter');
  await typeFilterSearch(options.name);
  return await shell.getByRole('menuitemcheckbox', { ...options, name: `${options.name} · ${facet}` });
}

/** Type into the open filter menu's "Add filter…" search (the semantic testkit has no typing action: the real DOM input). */
export async function typeFilterSearch(value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('input[placeholder="Add filter…"]');
  if (input === null) throw new Error('The filter menu is not open: no "Add filter…" search');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/**
 * Open the filter menu and find one of its own rows (a saved view, "Save current filters as a view…", Update this view,
 * Rename, Delete): the search is emptied first, since a query left from picking a value narrows the rows.
 */
export async function filterMenuItem(
  shell: PluginUiTestkit,
  role: 'menuitem' | 'menuitemradio' | 'menuitemcheckbox',
  options: Parameters<PluginUiTestkit['getByRole']>[1],
): Promise<Awaited<ReturnType<PluginUiTestkit['getByRole']>>> {
  await openToolbarMenu(shell, 'Filter');
  await typeFilterSearch('');
  return await shell.getByRole(role, options);
}

/** Close the filter menu the way a reader does, by pressing its funnel again, so the list behind it is read. */
export async function closeFilters(shell: PluginUiTestkit): Promise<void> {
  const trigger = (await shell.getAllByRole('button')).find((candidate) => (
    candidate.name === 'Filter' || candidate.name?.startsWith('Filter:') === true
  ));
  if (trigger?.state?.expanded !== true) return;
  await act(async () => { await shell.press(trigger); });
}

/** Open the filter menu and press one facet value. */
export async function pressFilterFacetOption(shell: PluginUiTestkit, facet: string, name: string): Promise<void> {
  const option = await filterFacetOption(shell, facet, { name });
  await act(async () => { await shell.press(option); });
}
