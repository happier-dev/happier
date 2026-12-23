import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { freezePublishedDesignArtifactV1 } from '@happier-dev/plugins-design/published-content';
import { runWithReactScheduler } from '@/dev/testkit/render/renderWithAppProviders';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import '@/sync/ops/actions/defaultActionExecutor';
import { buildHostedHtmlDocument } from '@/components/plugins/hostedWeb/buildHostedHtmlDocument';

import { StoreFrozenDesignGalleryCapture } from './StoreFrozenDesignGalleryCapture.native';

const native = vi.hoisted(() => ({
  registerInlineDocument: vi.fn(async () => ({ kind: 'registered' })),
  unregisterInlineDocument: vi.fn(() => true),
  view: vi.fn((_props: Readonly<{ onLoadError?: (event: unknown) => void }>) => null),
}));

// Exercise the real native frame through its Expo adapter using the Node renderer.
vi.mock('@/components/plugins/hostedWeb/PluginHostedWebFrame', () =>
  import('@/components/plugins/hostedWeb/PluginHostedWebFrame.native'),
);
vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => null,
  requireNativeModule: () => native,
  requireNativeViewManager: () => native.view,
}));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }),
);

it('preserves the typed native frame load refusal during a frozen Work capture', async () => {
  // Transform the actual native frame before rendering its lazy host.
  await import('@/components/plugins/hostedWeb/PluginHostedWebFrame');
  await buildHostedHtmlDocument(artifactHtmlBundleFromBodyV1('<p>Capture fixture</p>'), {
    identity: { instanceId: 'native-test-frame', mountNonce: 'native-test-mount' },
    frameOrigin: 'null', hostOrigin: 'https://app.example.test',
  });
  const restoreAuth = installSignedOutAuthForTest();
  let root: renderer.ReactTestRenderer | undefined;
  try {
    const work = {
      v: 1, kind: 'design_work.v1', roots: ['first'],
      nodes: { first: { kind: 'frame', title: 'First frame', children: [] } },
      frames: {
        first: { frameId: 'first', frameRevision: 1, stylesheet: '', styles: {},
          layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Amber palette' } } } },
      },
      viewports: [], themeModes: [], assets: [],
    };
    const contentBase64 = Buffer.from(freezePublishedDesignArtifactV1('designTemplate', {
      header: { kind: work.kind }, body: JSON.stringify(work),
    })).toString('base64');
    const onComplete = vi.fn();
    const onFailure = vi.fn();
    await act(async () => {
      root = renderer.create(<StoreFrozenDesignGalleryCapture
        contentBase64={contentBase64} onComplete={onComplete} onFailure={onFailure} />);
    });
    const reportNativeLoadError = await runWithReactScheduler(() => vi.waitFor(() => {
      const report = native.view.mock.calls.at(-1)?.[0].onLoadError;
      expect(report).toBeTypeOf('function');
      return report!;
    }));
    await act(async () => {
      reportNativeLoadError({ nativeEvent: { code: 'hosted_web_profile_isolation_unavailable' } });
    });
    expect(onFailure).toHaveBeenCalledExactlyOnceWith('hosted_web_profile_isolation_unavailable');
    expect(onComplete).not.toHaveBeenCalled();
  } finally {
    await act(async () => { root?.unmount(); });
    restoreAuth();
  }
});
