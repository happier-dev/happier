import { describe, expect, it } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { createDesignPackageAssetV1, type DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { decodeDesignRepoActionMedia, encodeDesignRepoActionMediaForEnvelope } from './designRepoContracts.js';
import { copyDesignWorkToRepo, openDesignRepoWork, saveDesignRepoWork, type DesignRepoCheckout } from './designRepoWork.js';

function createMemoryDesignCheckout(): DesignRepoCheckout {
  const files = new Map<string, Uint8Array>();
  return {
    async readFiles(paths) { return paths.map((p) => files.get(p)); },
    async replaceFile(input) {
      files.set(input.path, input.bytes);
      return { success: true as const, hash: computeSha256HexDigest(input.bytes) };
    },
    async listDirectory() { return []; },
  };
}

it.each([2, 16])('measures a Repo open response fixed projection once while packing %i inline assets', count => {
  const assets = Array.from({ length: count }, (_, index) =>
    createDesignPackageAssetV1('image/png', new Uint8Array([137, 80, 78, 71, index])),
  );
  let titleReads = 0;
  const frame = new Proxy({ title: 'Preview 😀' }, {
    getOwnPropertyDescriptor(target, key) {
      if (key === 'title') titleReads += 1;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  const media = encodeDesignRepoActionMediaForEnvelope({ work: { frames: [frame] } }, { assets });

  expect([...decodeDesignRepoActionMedia(media).assets.values()]).toEqual(assets);
  expect(titleReads).toBe(1);
});

describe('W71 designRepoWork O(F) fontFaces and O(A) asset lookup cost contracts', () => {
  it('deduplicates and diffs 80 fontFaces and looks up 80 assets in linear O(N) property reads instead of O(N^2)', async () => {
    const checkout = createMemoryDesignCheckout();
    const COUNT = 80;
    const imageAssets = Array.from({ length: COUNT }, (_, index) =>
      createDesignPackageAssetV1('image/png', new Uint8Array([137, 80, 78, 71, index, index >> 1, 1, 2])),
    );
    const fontAssets = Array.from({ length: COUNT }, (_, index) =>
      createDesignPackageAssetV1('font/woff2', new Uint8Array([119, 79, 70, 50, index, index >> 1, 3, 4])),
    );
    const allAssets = [...imageAssets, ...fontAssets];
    const ref = { kind: 'repo', workspaceId: 'site', machineId: 'laptop', path: '.happier/designs/perf/work.json' } as const;

    let faceAssetIdReads = 0;
    const makeTrackedFaces = (offset: number): DesignPackageFontFaceV1[] =>
      fontAssets.map((asset, index) => {
        const base: DesignPackageFontFaceV1 = {
          family: `FontFamily-${index + offset}`,
          assetId: asset.assetId,
          weight: String(100 + (index % 8) * 100),
          style: 'normal',
        };
        return new Proxy(base, {
          get(target, prop, receiver) {
            if (prop === 'assetId') faceAssetIdReads += 1;
            return Reflect.get(target, prop, receiver);
          },
        });
      });

    const initialWork: DesignWorkV1 = DesignWorkV1Schema.parse({
      v: 1,
      kind: 'design_work.v1',
      roots: ['F1'],
      breakpoints: [1200],
      nodes: { F1: { kind: 'frame', title: 'F1', children: [] } },
      frames: {
        F1: {
          frameId: 'F1',
          frameRevision: 1,
          styles: {},
          stylesheet: '',
          layerTree: {
            roots: imageAssets.slice(0, 40).map((_, i) => `img-${i}`),
            nodes: Object.fromEntries(imageAssets.slice(0, 40).map((asset, i) => [
              `img-${i}`,
              { kind: 'element', namespace: 'html', tag: 'img', attributes: {}, styles: {}, children: [], assetId: asset.assetId },
            ])),
          },
        },
      },
      viewports: [],
      themeModes: [],
      assets: allAssets.map((a) => a.assetId),
    });

    await copyDesignWorkToRepo(checkout, {
      ref,
      title: 'Perf Design',
      work: initialWork,
      media: { assets: allAssets, fontFaces: makeTrackedFaces(0) },
    });
    expect(faceAssetIdReads).toBeLessThan(600);

    const opened = await openDesignRepoWork(checkout, ref, { includeAssets: true });
    faceAssetIdReads = 0;

    let assetIdReads = 0;
    const trackedAssets = allAssets.map((asset) =>
      new Proxy(asset, {
        get(target, prop, receiver) {
          if (prop === 'assetId') assetIdReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      }),
    );

    const nextWork: DesignWorkV1 = {
      ...opened.work,
      frames: {
        F1: {
          ...opened.work.frames.F1!,
          frameRevision: opened.work.frames.F1!.frameRevision + 1,
          layerTree: {
            roots: imageAssets.slice(40).map((_, i) => `img-${i}`),
            nodes: Object.fromEntries(imageAssets.slice(40).map((asset, i) => [
              `img-${i}`,
              { kind: 'element', namespace: 'html', tag: 'img', attributes: {}, styles: {}, children: [], assetId: asset.assetId },
            ])),
          },
        },
      },
    };

    const nextFaces = makeTrackedFaces(0);
    nextFaces[COUNT - 1] = { family: 'FontFamily-Updated', assetId: fontAssets[COUNT - 1]!.assetId, weight: '700', style: 'normal' };

    await saveDesignRepoWork(checkout, {
      ref,
      repoSaveBasis: opened.repoSaveBasis,
      before: opened.work,
      work: nextWork,
      media: { assets: trackedAssets, fontFaces: nextFaces },
    });

    expect(faceAssetIdReads).toBeLessThan(800);
    expect(assetIdReads).toBeLessThan(500);
  });
});
