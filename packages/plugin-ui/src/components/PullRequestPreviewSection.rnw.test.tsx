import { act } from 'react';
import { expect, it, onTestFinished } from 'vitest';

import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';
import { PluginUiProvider } from './PluginUiProvider.js';
import { PullRequestPreviewSection } from './PullRequestPreviewSection.js';

it('opens an admitted provider preview when the pull request has no Happier child', async () => {
  const context = createSurfaceContext();
  const opened: string[] = [];
  const hostApi = createHostApiStub(context, {
    openExternalLink: async url => { opened.push(url); },
  });
  const nativeUrl = 'https://branch-preview.example.test/';
  const surface = (providerPreviews: Array<{ providerDeploymentId: string; url: string }>) => {
    const result = { kind: 'preview' as const, headSha: '328bbd80', previews: [], providerPreviews };
    return <PluginUiProvider hostApi={hostApi} context={context}>
      <PullRequestPreviewSection result={result} closed={false} serverId="home"
        retry={() => undefined} text={(_key, fallback) => fallback ?? ''} />
    </PluginUiProvider>;
  };

  const mount = mountThroughReactNativeWeb(surface([{ providerDeploymentId: 'native-1', url: nativeUrl }]));
  onTestFinished(() => mount.unmount());
  expect(mount.container.textContent).toContain('branch-preview.example.test');
  const open = Array.from(mount.container.querySelectorAll<HTMLElement>('[role="button"], button'))
    .find(button => button.textContent === 'Open' || button.getAttribute('aria-label') === 'Open');
  expect(open).toBeDefined();
  await act(async () => { open?.click(); });
  expect(opened).toEqual([nativeUrl]);

  await mount.render(surface([]));
  expect(mount.container.querySelector('[role="button"], button')).toBeNull();
});

it('marks a matched provider preview without claiming it is ready or hiding a teardown', async () => {
  const context = createSurfaceContext();
  const hostApi = createHostApiStub(context);
  const providerPreviews = [{ providerDeploymentId: 'native-1', url: 'https://branch-preview.example.test/' }];
  const surface = (withReceipt: boolean) => <PluginUiProvider hostApi={hostApi} context={context}>
    <PullRequestPreviewSection presentation="badge" result={{
      kind: 'preview', headSha: '328bbd80', providerPreviews,
      previews: withReceipt ? [{ kind: 'preview', environmentId: 'own', deploymentId: 'cleanup',
        operation: 'teardown', servingSha: 'older', state: 'failed', targetUrl: null }] : [],
    }} closed={false} serverId="home" retry={() => undefined} text={(_key, fallback) => fallback ?? ''} />
  </PluginUiProvider>;

  const mount = mountThroughReactNativeWeb(surface(false));
  onTestFinished(() => mount.unmount());
  expect(mount.container.textContent).toBe('Hosted preview');

  await mount.render(surface(true));
  expect(mount.container.textContent).toBe('Preview cleanup stopped');
});
