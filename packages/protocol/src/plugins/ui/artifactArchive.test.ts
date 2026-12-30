import { describe, expect, it, vi } from 'vitest';

import { writeZipEntriesV1 } from '../../archives/zipEntriesV1.js';
import { encodeBase64 } from '../../crypto/base64.js';
import {
  computePluginUiArtifactFileSetSha256DigestV1,
  computePluginUiArtifactSha256DigestV1,
} from './artifactIntegrity.js';
import {
  createPluginUiArtifactArchiveV1,
  decodePluginUiArtifactArchiveBodyV1,
  encodePluginUiArtifactArchiveBodyV1,
  openPluginUiArtifactArchive,
  openPluginUiArtifactArchiveV1,
  preparePluginUiArtifactArchive,
} from './artifactArchive.js';

const pluginId = 'com.acme.hosted';
const entryBytes = new TextEncoder().encode('entry');
const assetBytes = new TextEncoder().encode('asset');

function artifactGraph() {
  return {
    artifactId: 'hosted',
    tier: 'hostedWeb' as const,
    entry: 'hosted-web/hosted/index.html',
    files: [
      {
        relativePath: 'hosted-web/hosted/index.html',
        digest: computePluginUiArtifactSha256DigestV1(entryBytes),
        byteSize: entryBytes.byteLength,
      },
      {
        relativePath: 'hosted-web/hosted/assets/icon.svg',
        digest: computePluginUiArtifactSha256DigestV1(assetBytes),
        byteSize: assetBytes.byteLength,
      },
    ],
    digest: computePluginUiArtifactFileSetSha256DigestV1([
      { relativePath: 'hosted-web/hosted/index.html', bytes: entryBytes },
      { relativePath: 'hosted-web/hosted/assets/icon.svg', bytes: assetBytes },
    ]),
    builtWith: { staging: 'staticDirectory' as const },
    hostUiApiRange: '^1.0.0',
  };
}

describe('Plugin UI Artifact archive codec', () => {
  it('round-trips one strict logical file graph and binds it to the expected outer digest', async () => {
    const graph = artifactGraph();
    const archive = createPluginUiArtifactArchiveV1({
      pluginId,
      artifactGraph: graph,
      files: [
        { relativePath: 'hosted-web/hosted/index.html', bytes: entryBytes },
        { relativePath: 'hosted-web/hosted/assets/icon.svg', bytes: assetBytes },
      ],
    });
    expect(archive).not.toBeNull();
    if (!archive) throw new Error('Expected archive');

    const encoded = encodePluginUiArtifactArchiveBodyV1(archive.body);
    expect(decodePluginUiArtifactArchiveBodyV1(encoded)).toEqual(archive.body);

    const opened = openPluginUiArtifactArchiveV1({
      pluginId,
      expectedArtifactDigest: graph.digest,
      header: archive.header,
      body: encoded,
    });
    expect(opened?.artifactGraph).toEqual(graph);
    expect(opened?.files.get('hosted-web/hosted/index.html')).toEqual(entryBytes);
    expect(opened?.files.get('hosted-web/hosted/assets/icon.svg')).toEqual(assetBytes);
    const retainedBody = { ...archive.body, retired: true,
      files: archive.body.files.map(file => ({ ...file, retired: true })) };
    const retainedHeader = { ...archive.header, retired: true, artifactGraph: { ...graph, retired: true,
      files: graph.files.map(file => ({ ...file, retired: true })) } };
    expect(decodePluginUiArtifactArchiveBodyV1(JSON.stringify(retainedBody))).toEqual(archive.body);
    expect(openPluginUiArtifactArchiveV1({ pluginId, expectedArtifactDigest: graph.digest,
      header: retainedHeader, body: retainedBody })).toEqual(opened);
    expect(openPluginUiArtifactArchiveV1({ pluginId, expectedArtifactDigest: graph.digest,
      header: retainedHeader, body: JSON.stringify(retainedBody) })).toEqual(opened);
    await expect(openPluginUiArtifactArchive({ pluginId, expectedArtifactDigest: graph.digest,
      header: retainedHeader, body: JSON.stringify(retainedBody) })).resolves.toEqual(opened);
    expect(openPluginUiArtifactArchiveV1({ pluginId, expectedArtifactDigest: graph.digest,
      header: retainedHeader, body: '{' })).toBeNull();
    expect(() => encodePluginUiArtifactArchiveBodyV1(retainedBody)).toThrow();
    expect(openPluginUiArtifactArchiveV1({ pluginId, expectedArtifactDigest: graph.digest,
      header: retainedHeader, body: { ...retainedBody, files: [...retainedBody.files,
        { relativePath: 'hosted-web/extra.js', bytesBase64: 'ZXh0cmE=' }] } })).toBeNull();
  });

  it('compresses the exact hosted files and refuses wrong bytes, sizes, and paths', async () => {
    const graph = artifactGraph();
    const files = [
      { relativePath: graph.entry, bytes: entryBytes },
      { relativePath: graph.files[1]!.relativePath, bytes: new Uint8Array(4096).fill(61) },
    ];
    graph.files[1] = {
      relativePath: files[1]!.relativePath,
      digest: computePluginUiArtifactSha256DigestV1(files[1]!.bytes),
      byteSize: files[1]!.bytes.byteLength,
    };
    graph.digest = computePluginUiArtifactFileSetSha256DigestV1(files);
    const prepared = preparePluginUiArtifactArchive({ pluginId, artifactGraph: graph, files });
    if (!prepared) throw new Error('Expected verified source archive');
    const body = await prepared.encodeBody({ compression: 'zip' });
    const originalBody = await prepared.encodeBody();
    expect(body.length).toBeLessThan(originalBody.length);

    const input = { pluginId, expectedArtifactDigest: graph.digest, header: prepared.header };
    const opened = await openPluginUiArtifactArchive({ ...input, body });
    expect(opened?.artifactGraph).toEqual(graph);
    expect(opened?.files).toEqual(new Map(files.map(file => [file.relativePath, file.bytes])));
    expect(opened?.encodeBodyV1?.()).toBe(originalBody);

    const asset = files[1]!;
    const alteredFiles = [
      { path: asset.relativePath, bytes: new Uint8Array(asset.bytes.byteLength).fill(62) },
      { path: asset.relativePath, bytes: asset.bytes.subarray(1) },
      { path: '../index.html', bytes: asset.bytes },
    ];
    for (const altered of alteredFiles) {
      const zip = await writeZipEntriesV1([{ path: graph.entry, bytes: entryBytes }, altered], { compression: 'deflate' });
      await expect(openPluginUiArtifactArchive({
        ...input,
        body: JSON.stringify({ v: 2, zipBase64: encodeBase64(zip, 'base64') }),
      })).resolves.toBeNull();
    }
    await expect(openPluginUiArtifactArchive({ ...input, expectedArtifactDigest: `sha256:${'f'.repeat(64)}`, body }))
      .resolves.toBeNull();
  });

  it('opens the same archive where the system orders paths differently', () => {
    const files = [
      { relativePath: 'hosted-web/hosted/Item.js', bytes: assetBytes },
      { relativePath: 'hosted-web/hosted/index.html', bytes: entryBytes },
    ];
    const localeCompare = String.prototype.localeCompare;
    const inLocale = <T>(locale: string, operation: () => T): T => {
      const collation = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other) {
        return localeCompare.call(this, other, locale);
      });
      try {
        return operation();
      } finally {
        collation.mockRestore();
      }
    };
    expect(files[0]!.relativePath.localeCompare(files[1]!.relativePath, 'en')).toBeGreaterThan(0);
    expect(files[0]!.relativePath.localeCompare(files[1]!.relativePath, 'tr')).toBeLessThan(0);

    const graph = {
      ...artifactGraph(),
      files: files.map(({ relativePath, bytes }) => ({
        relativePath, byteSize: bytes.byteLength, digest: computePluginUiArtifactSha256DigestV1(bytes),
      })),
      digest: inLocale('en', () => computePluginUiArtifactFileSetSha256DigestV1(files)),
    };
    const archive = inLocale('en', () => createPluginUiArtifactArchiveV1({ pluginId, artifactGraph: graph, files }));
    if (!archive) throw new Error('Expected archive');
    const opened = inLocale('tr', () => openPluginUiArtifactArchiveV1({
      pluginId, expectedArtifactDigest: graph.digest, header: archive.header, body: archive.body,
    }));
    expect(opened?.files.get(files[0]!.relativePath)).toEqual(assetBytes);
    expect(opened?.files.get(files[1]!.relativePath)).toEqual(entryBytes);
  });

  it('fails closed on a tampered file or a different outer link digest', () => {
    const graph = artifactGraph();
    const archive = createPluginUiArtifactArchiveV1({
      pluginId,
      artifactGraph: graph,
      files: [
        { relativePath: 'hosted-web/hosted/index.html', bytes: entryBytes },
        { relativePath: 'hosted-web/hosted/assets/icon.svg', bytes: assetBytes },
      ],
    });
    if (!archive) throw new Error('Expected archive');

    expect(openPluginUiArtifactArchiveV1({
      pluginId,
      expectedArtifactDigest: `sha256:${'f'.repeat(64)}`,
      header: archive.header,
      body: archive.body,
    })).toBeNull();

    expect(openPluginUiArtifactArchiveV1({
      pluginId,
      expectedArtifactDigest: graph.digest,
      header: archive.header,
      body: {
        ...archive.body,
        files: archive.body.files.map((file) => file.relativePath === 'hosted-web/hosted/index.html'
          ? { ...file, bytesBase64: 'dGFtcGVyZWQ=' }
          : file),
      },
    })).toBeNull();
  });
});
