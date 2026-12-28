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
