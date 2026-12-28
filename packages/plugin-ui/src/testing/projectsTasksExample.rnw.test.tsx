import { act, cloneElement, type ReactElement } from 'react';
import { it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { renderSurface } from '../../../plugin-sdk/examples/projects-tasks/ui/panel.tsx';
import { createUnavailablePluginUiAccountKv } from '../data/accountKv.js';
import type { PluginUiCollectionQuerySnapshot, PluginUiDataClient } from '../data/types.js';

const dueAt = '2026-01-03T12:00:00.000Z';

async function mountProjectsTasks() {
  let resolveRemembered!: (value: string | null) => void;
  const remembered = new Promise<string | null>(resolve => { resolveRemembered = resolve; });
  let firstRead = true;
  let completed = false;
  const client: PluginUiDataClient = {
    accountKv: {
      ...createUnavailablePluginUiAccountKv(),
      async get<TValue extends JsonValue>() {
        if (!firstRead) return null;
        firstRead = false;
        const value = await remembered;
        // The Account KV host stores text under this example's remembered-project key.
        return value === null ? null : { version: 1, value: value as TValue };
      },
      async set() { return { version: 1 }; },
    },
    collection: () => ({
      async get(rowId: string) {
        return { rowId, revision: 1, value: { id: rowId, title: `Task for ${rowId}`, status: 'open', dueAt, projectId: rowId } };
      },
      async put() {
        completed = true;
        throw Object.assign(new Error('The reply was lost'), { code: 'plugin_collection_outcome_unknown' });
      },
      // Unused methods are outside this fixture's Account Data boundary.
    }) as ReturnType<PluginUiDataClient['collection']>,
    async openCollectionQuery({ parameters, collectionId }) {
      const rowId = String(parameters.projectId);
      const snapshot = (): PluginUiCollectionQuerySnapshot => ({
        status: 'ready', hasMore: false,
        rows: completed ? [] : [{
          context: { collection: { pluginId: 'examples.projects-tasks', collectionId }, rowId, revision: 1 },
          fields: { id: rowId, status: 'open', dueAt },
        }],
      });
      let current = snapshot();
      let update = () => {};
      return {
        getSnapshot: () => current,
        subscribe(listener) { update = listener; return () => { update = () => {}; }; },
        async refresh() { current = snapshot(); update(); },
        async loadMore() {},
        dispose() {},
      };
    },
    async watchAccountData() { return { dispose() {} }; },
  };
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'projects-and-tasks', mountNonce: 'projects-and-tasks-mount' },
    authorPlugin: { id: 'examples.projects-tasks', version: '0.1.0' },
    surface: context => cloneElement(renderSurface(context) as ReactElement<{ dataClient: PluginUiDataClient }>, { dataClient: client }),
    surfaceContext: createSurfaceContextFixture(),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
  });
  return { fixture, resolveRemembered };
}

it('keeps the typed project and task list when the remembered project arrives late', async () => {
  const { fixture, resolveRemembered } = await mountProjectsTasks();
  try {
    await fixture.getByRole('textbox', { label: 'Project ID', value: '' });
    const field = document.querySelector('input[aria-label="Project ID"]');
    if (!(field instanceof HTMLInputElement)) throw new Error('Project ID input missing');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setValue) throw new Error('Browser input value setter missing');
    await act(async () => {
      setValue.call(field, 'project-b');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await fixture.press(await fixture.getByRole('button', { name: 'Show open tasks' }));
    await vi.waitFor(() => fixture.getByText('Task for project-b'));
    await act(async () => resolveRemembered('project-a'));
    await fixture.getByRole('textbox', { label: 'Project ID', value: 'project-b' });
    await fixture.getByText('Task for project-b');
  } finally { await fixture.dispose(); }
});

it('refreshes an applied completion whose reply was lost', async () => {
  const { fixture, resolveRemembered } = await mountProjectsTasks();
  try {
    await act(async () => resolveRemembered('project-a'));
    await fixture.press(await fixture.findByRole('button', { name: 'Mark Task for project-a complete' }));
    await vi.waitFor(() => fixture.getByText('Task completion could not be confirmed. Refresh tasks to check its status.'));
    await fixture.press(await fixture.getByRole('button', { name: 'Refresh tasks' }));
    await vi.waitFor(() => fixture.getByText('No open tasks'));
  } finally { await fixture.dispose(); }
});
