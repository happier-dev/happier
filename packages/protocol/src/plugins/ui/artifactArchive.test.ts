import { describe, expect, it, vi } from 'vitest';

import {
  computePluginUiArtifactFileSetSha256DigestV1,
  computePluginUiArtifactSha256DigestV1,
} from './artifactIntegrity.js';
import {
  createPluginUiArtifactArchiveV1,
  decodePluginUiArtifactArchiveBodyV1,
  encodePluginUiArtifactArchiveBodyV1,
  openPluginUiArtifactArchiveV1,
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
  it('round-trips one strict logical file graph and binds it to the expected outer digest', () => {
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
    expect(openPluginUiArtifactArchiveV1({ pluginId, expectedArtifactDigest: graph.digest,
      header: retainedHeader, body: '{' })).toBeNull();
    expect(() => encodePluginUiArtifactArchiveBodyV1(retainedBody)).toThrow();
    expect(openPluginUiArtifactArchiveV1({ pluginId, expectedArtifactDigest: graph.digest,
      header: retainedHeader, body: { ...retainedBody, files: [...retainedBody.files,
        { relativePath: 'hosted-web/extra.js', bytesBase64: 'ZXh0cmE=' }] } })).toBeNull();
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
