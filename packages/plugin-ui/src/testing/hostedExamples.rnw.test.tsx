import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { activate, manifest } from '../../../plugin-sdk/examples/automation-event-source/src/index.js';

async function useHostedPage(path: string) {
  const page = await readFile(resolve(process.cwd(), '../plugin-sdk/examples', path), 'utf8');
  document.body.innerHTML = new DOMParser().parseFromString(page, 'text/html').body.innerHTML;
  vi.resetModules();
}

function installHostedContext(context: unknown) {
  vi.doMock('@happier-dev/plugin-sdk/ui/client', async (importOriginal) => ({
    ...await importOriginal<typeof import('@happier-dev/plugin-sdk/ui/client')>(),
    // The test supplies the browser sandbox bootstrap; subsequent Host API calls are real.
    createPluginUiRenderContext: async () => context,
  }));
}

afterEach(() => {
  document.body.replaceChildren();
  vi.doUnmock('@happier-dev/plugin-sdk/ui/client');
});

it('submits the saved repository through the hosted picker without typing', async () => {
  const plugin = await createPluginTestkit({ manifest, module: { manifest, activate } });
  await useHostedPage('automation-event-source/.happier-plugin/ui/hosted-web/repository-picker/index.html');
  const results: unknown[] = [];
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'repository-picker', mountNonce: 'repository-picker-mount' },
    authorPlugin: { id: manifest.id, version: manifest.version },
    surface: () => null,
    surfaceContext: createSurfaceContextFixture(),
    launchInput: { observerMachineId: 'machine-1', initialInput: { repository: 'sample/existing-repository' } },
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: {
      settleEphemeralInput: async ({ settlement }) => {
        if (settlement.kind === 'completed') {
          results.push(await plugin.invokeAction('setup-repository', settlement.input, { surface: 'plugin' }));
        }
      },
    },
  });
  installHostedContext(fixture.context);
  try {
    await import('../../../plugin-sdk/examples/automation-event-source/ui/repositoryPicker.web.js');
    const input = document.querySelector<HTMLInputElement>('#repository')!;
    await vi.waitFor(() => expect(input.value).toBe('sample/existing-repository'));
    document.querySelector<HTMLButtonElement>('#complete')!.click();
    await vi.waitFor(() => expect(results).toEqual([
      expect.objectContaining({ sourceConfig: { repository: 'sample/existing-repository' } }),
    ]));
  } finally { await fixture.dispose(); await plugin.dispose(); }
});

const reviewHtml = 'public-authoring/.happier-plugin/ui/hosted-web/review-web/index.html';
const reviewPlugin = { id: 'examples.public-sdk-review-assistant', version: '0.1.0' };
const reviewMounts = [{
  kind: 'destination', container: 'detailsTab',
  destination: { pluginId: reviewPlugin.id, localId: 'review-session-status-details' },
}, {
  kind: 'embedded', role: 'widget', presentation: 'content',
}] as const;

it.each(reviewMounts)('reports a failed empty-status refresh in the hosted $kind mount', async (mount) => {
  await useHostedPage(reviewHtml);
  let summary = '';
  let unavailable = false;
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: mount.kind, mountNonce: `${mount.kind}-hosted-refresh` },
    authorPlugin: reviewPlugin,
    surface: () => null,
    surfaceContext: createSurfaceContextFixture({ mount, target: { kind: 'session', sessionId: 'session-1' } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { readResource: async () => {
      if (unavailable) throw new Error('Temporary Resource failure');
      return {
        contentType: 'text/plain',
        digest: `sha256:${(summary ? 'b' : 'a').repeat(64)}`,
        bytes: new TextEncoder().encode(summary),
      };
    } },
  });
  installHostedContext(fixture.context);
  const status = () => document.querySelector('[data-role="status"]')?.textContent;
  const refresh = () => document.querySelector<HTMLButtonElement>('[data-role="summarize"]')!.click();
  try {
    await import('../../../plugin-sdk/examples/public-authoring/ui/reviewPanel.web.js');
    await vi.waitFor(() => expect(status()).toBe('No review status'));
    unavailable = true;
    refresh();
    await vi.waitFor(() => expect(status()).toBe('Review status is unavailable'));
    unavailable = false;
    summary = 'Review status recovered.';
    refresh();
    await vi.waitFor(() => expect(status()).toBe('Current review status'));
    expect(document.querySelector('[data-role="guide"]')?.textContent).toBe(summary);
  } finally { await fixture.dispose(); }
});

it.each([
  { mount: reviewMounts[1], view: 'summary', lineClamp: '3' },
  { mount: reviewMounts[1], view: 'detail', lineClamp: '' },
  { mount: reviewMounts[0], view: 'summary', lineClamp: '' },
])('honors the $view display for the hosted $mount.kind mount', async ({ mount, view, lineClamp }) => {
  await useHostedPage(reviewHtml);
  const summary = 'One line. Two lines. Three lines. Four lines. Five lines.';
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: mount.kind, mountNonce: `${mount.kind}-hosted-display` },
    authorPlugin: reviewPlugin,
    surface: () => null,
    launchInput: { view },
    surfaceContext: createSurfaceContextFixture({ mount, target: { kind: 'session', sessionId: 'session-1' } }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    handlers: { readResource: async () => ({
      contentType: 'text/plain', digest: `sha256:${'a'.repeat(64)}`, bytes: new TextEncoder().encode(summary),
    }) },
  });
  installHostedContext(fixture.context);
  try {
    await import('../../../plugin-sdk/examples/public-authoring/ui/reviewPanel.web.js');
    const guide = document.querySelector<HTMLElement>('[data-role="guide"]')!;
    await vi.waitFor(() => expect(guide.textContent).toBe(summary));
    expect(guide.style.getPropertyValue('-webkit-line-clamp')).toBe(lineClamp);
  } finally { await fixture.dispose(); }
});

it.each([
  'hosted-web/index.html',
  'hosted-web/.happier-plugin/ui/hosted-web/panel-web/index.html',
])('starts and follows host context from %s with no save control', async (path) => {
  await useHostedPage(path);
  const surfaceContext = createSurfaceContextFixture({ locale: 'en', direction: 'ltr' });
  const fixture = await createPluginUiTestkit({
    identity: { instanceId: 'hosted', mountNonce: 'hosted-context' },
    authorPlugin: { id: 'examples.hosted-web', version: '0.1.0' },
    surface: () => null,
    surfaceContext,
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
  });
  installHostedContext(fixture.context);
  try {
    await import('../../../plugin-sdk/examples/hosted-web/ui/panel.web.js');
    const root = document.querySelector<HTMLElement>('#root')!;
    await vi.waitFor(() => expect(root.querySelector('[data-role="status"]')?.textContent).toBe('Ready'));
    await fixture.updateSurface({ ...surfaceContext, locale: 'ar', direction: 'rtl' });
    await vi.waitFor(() => expect([root.lang, root.dir]).toEqual(['ar', 'rtl']));
    expect(root.querySelector('button')).toBeNull();
  } finally { await fixture.dispose(); }
});
