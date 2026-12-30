// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { freezeRegistryWorkflowV1 } from '@happier-dev/protocol/registries';

import { ArtifactReadOnlyPreview } from '@/components/artifacts/ArtifactReadOnlyPreview.web';
import { resolveArtifactReadOnlyViewer } from '@/components/artifacts/artifactReadOnlyViewer.web';

import { openStorePayloadPreview } from './storePayloadPreview';

// jsdom lays nothing out, so the browser's size observer has nothing to report.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());

it('opens a frozen Store Workflow in the shared viewer and keeps its exact public text', async () => {
  const payload = freezeRegistryWorkflowV1({
    version: '7',
    definition: {
      version: 1,
      inputs: [],
      defaults: {},
      blocks: [
        {
          kind: 'wait',
          id: 'ship',
          name: 'Confirm the release',
          document: {
            text: 'Ping ops@acme.test before shipping',
            references: [],
            attachments: [],
          },
        },
      ],
    },
  });
  const opened = await openStorePayloadPreview(payload!, 'Release flow');
  expect(opened?.exactText).toContain('Ping ops@acme.test before shipping');

  // The viewer chunk loads on open; warm it so the wait measures the mount, not the first transform.
  await resolveArtifactReadOnlyViewer(opened?.artifact?.rawHeader?.kind)!();
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ArtifactReadOnlyPreview artifact={opened!.artifact!}>
          <p>fallback</p>
        </ArtifactReadOnlyPreview>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.textContent).toContain('Confirm the release'),
    );
    expect(host.textContent).not.toContain('fallback');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('opens selected Design Template bytes as a viewer-registered frozen preview', async () => {
  const work = {
    v: 1,
    kind: 'design_work.v1',
    roots: ['frame'],
    nodes: { frame: { kind: 'frame', title: 'Pricing', children: [] } },
    frames: {
      frame: {
        frameId: 'frame',
        frameRevision: 1,
        stylesheet: '',
        styles: {},
        layerTree: { roots: [], nodes: {} },
      },
    },
    viewports: [],
    themeModes: [],
    assets: [],
  };
  const { freezePublishedDesignTemplateV1 } =
    await import('@happier-dev/plugins-design/published-content');
  const bytes = freezePublishedDesignTemplateV1(work as never, undefined);
  const opened = await openStorePayloadPreview(
    {
      kind: 'designTemplate',
      version: '4',
      contentBase64: encodeBase64(bytes),
    },
    'Pricing kit',
  );
  expect(resolveArtifactReadOnlyViewer(opened?.artifact?.rawHeader?.kind)).toBeDefined();
  expect(opened?.exactText).toContain('Pricing');
});


it('renders the pinned Git System color in the Store preview', async () => {
  const commit = 'a'.repeat(40);
  const opened = await openStorePayloadPreview({
    kind: 'designSystem', state: 'ready', itemId: 'warm',
    ref: { kind: 'gitTree', repo: 'https://github.com/happier-dev/designs', path: 'warm', commit, treeSha: commit },
    designMarkdown: '# Warm',
    tokensCss: ':root { --color-store-coral: #d34b61; }',
    files: [{ path: 'DESIGN.md', blobSha: 'b'.repeat(40) }, { path: 'tokens.css', blobSha: 'c'.repeat(40) }],
  }, 'Warm');
  const artifact = opened?.artifact;
  expect(artifact).toBeTruthy();
  await resolveArtifactReadOnlyViewer(artifact?.rawHeader?.kind)!();
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ArtifactReadOnlyPreview artifact={artifact!} />));
    const findTokens = () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Tokens');
    await vi.waitFor(() => expect(findTokens()).toBeDefined());
    await act(async () => findTokens()!.click());
    const swatchRow = [...host.querySelectorAll('span')].find(row => row.textContent === 'color-store-coral#d34b61');
    expect(swatchRow?.querySelector('i')?.style.backgroundColor).toBe('rgb(211, 75, 97)');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
