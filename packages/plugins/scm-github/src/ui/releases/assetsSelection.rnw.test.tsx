// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, usePluginHostApi } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createForgeReleaseV1Fixture } from '@happier-dev/triage-protocol/releases/testing/v1';
import { ReleaseAssets } from './ReleaseStory.js';
import { createReleaseAssetDownloadsV1 } from './downloads.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let fixture: PluginUiTestkit | undefined;
afterEach(async () => { await act(async () => { await fixture?.dispose(); }); });
it('downloads the selected assets through the download owner and retains each receiver result', async () => {
  const base = createForgeReleaseV1Fixture();
  const assets = ['one', 'two'].map(assetId => ({ assetId, name: `${assetId}.zip`, label: null, contentType: 'application/zip', state: 'uploaded', size: 32 }));
  const release = { ...base, assets: { ...base.assets, rows: assets } };
  const calls: unknown[] = [];
  function Body() {
    const host = usePluginHostApi();
    const controller = React.useMemo(() => createReleaseAssetDownloadsV1(host), [host]);
    React.useEffect(() => () => controller.dispose(), [controller]);
    const downloads = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
    return <ReleaseAssets release={release} locale="en" downloads={downloads} onDownload={asset => controller.download(release, asset)} />;
  }
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'asset-bulk', mountNonce: 'asset-bulk' }, authorPlugin: { id: 'happier.scm.github', version: '0.0.0' },
      surface: defineUiSurface(() => <Body />), surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { downloadFile: async request => {
        calls.push(request);
        return calls.length === 1 ? { success: true, status: 'completed', transferId: 'transfer-one', destinationId: 'destination-one', name: 'one.zip', sizeBytes: 32, sha256: 'a'.repeat(64) }
          : { success: false, status: 'failed', errorCode: 'EACCES', error: 'Destination is read-only' };
      }, notify: async () => {}, presentActionFailure: async () => ({ reason: 'Destination is read-only', nextStep: null, technicalDetails: [] }) },
    });
  });
  const row = document.querySelector('[data-testid="github-release-asset:one"]')!;
  await act(async () => {
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
  });
  await fixture!.getByText('2 selected');
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Download selected' })); });
  expect(calls).toHaveLength(2);
  expect(calls).toMatchObject([{ request: { input: { assetId: 'one' } } }, { request: { input: { assetId: 'two' } } }]);
  await fixture!.getByText('Destination is read-only');
  expect(document.querySelectorAll('[data-testid="happier-list-selection-bar"]')).toHaveLength(0);
});
