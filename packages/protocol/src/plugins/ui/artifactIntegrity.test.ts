import { utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';

import {
  computePluginUiArtifactFileSetSha256DigestV1,
  computePluginUiArtifactSha256DigestV1,
  isPluginUiHermesBytecodeArtifactV1,
  PluginUiArtifactDigestV1Schema,
  verifyPluginUiArtifactFileSetIntegrityV1,
  verifyPluginUiArtifactBytesIntegrityV1,
} from './artifactIntegrity';

describe('plugin UI artifact byte integrity', () => {
  it('gives the same verdicts with an asynchronous platform digest', async () => {
    const files = [{ relativePath: 'entry.js', bytes: utf8ToBytes('export {};') }];
    const sha256 = async (bytes: Uint8Array) => new Uint8Array(
      await webcrypto.subtle.digest('SHA-256', new Uint8Array(bytes)),
    );
    const integrity = { digest: computePluginUiArtifactFileSetSha256DigestV1(files),
      pluginId: 'acme.preview', contributionId: 'preview-web', artifactKind: 'hostedWebAsset' };
    const changed = [{ relativePath: 'entry.js', bytes: utf8ToBytes('export { };') }];

    for (const input of [
      { files, integrity },
      { files: changed, integrity },
      { files, integrity: { ...integrity, digest: 'sha256:short' as typeof integrity.digest } },
    ]) {
      await expect(verifyPluginUiArtifactFileSetIntegrityV1(input, sha256))
        .resolves.toEqual(verifyPluginUiArtifactFileSetIntegrityV1(input));
    }
    await expect(verifyPluginUiArtifactFileSetIntegrityV1({ files: changed, integrity }, sha256))
      .resolves.toMatchObject({ ok: false, reasonCode: 'digest_mismatch' });
  });

  it('uses an asynchronous platform digest with the identical canonical file-set encoding', async () => {
    const files = [
      { relativePath: 'assets/é.js', bytes: utf8ToBytes('😀') },
      { relativePath: 'entry.cjs', bytes: utf8ToBytes('exports.renderSurface = () => null;') },
    ];
    const sha256 = vi.fn(async (bytes: Uint8Array) => new Uint8Array(
      await webcrypto.subtle.digest('SHA-256', new Uint8Array(bytes)),
    ));
    const expected = computePluginUiArtifactFileSetSha256DigestV1(files);

    // Native hashing must receive the same path-bound bytes as the build owner.
    await expect(computePluginUiArtifactFileSetSha256DigestV1([...files].reverse(), sha256)).resolves.toBe(expected);
    expect(sha256).toHaveBeenCalledOnce();
    await expect(computePluginUiArtifactSha256DigestV1(files[0].bytes, sha256)).resolves.toBe(
      computePluginUiArtifactSha256DigestV1(files[0].bytes),
    );
  });

  it('accepts only canonical sha256 hex digest identifiers at schema boundaries', () => {
    expect(PluginUiArtifactDigestV1Schema.safeParse(`sha256:${'a'.repeat(64)}`).success).toBe(true);
    expect(PluginUiArtifactDigestV1Schema.safeParse('sha256:bundle').success).toBe(false);
    expect(PluginUiArtifactDigestV1Schema.safeParse(`sha256:${'A'.repeat(64)}`).success).toBe(false);
    expect(PluginUiArtifactDigestV1Schema.safeParse(`sha512:${'a'.repeat(128)}`).success).toBe(false);
  });

  it('verifies artifact bytes against a real sha256 digest', () => {
    const bytes = utf8ToBytes('bundle bytes');
    const digest = computePluginUiArtifactSha256DigestV1(bytes);

    expect(verifyPluginUiArtifactBytesIntegrityV1({
      bytes,
      integrity: {
        digest,
        pluginId: 'acme.preview',
        contributionId: 'native-preview',
        artifactKind: 'reactNativeBundle',
      },
    })).toEqual({
      ok: true,
      digest,
    });
  });

  it('rejects mismatched or non-verifiable artifact digests', () => {
    const bytes = utf8ToBytes('bundle bytes');

    expect(verifyPluginUiArtifactBytesIntegrityV1({
      bytes,
      integrity: {
        digest: `sha256:${'0'.repeat(64)}`,
        pluginId: 'acme.preview',
        contributionId: 'native-preview',
        artifactKind: 'reactNativeBundle',
      },
    })).toEqual({
      ok: false,
      reasonCode: 'digest_mismatch',
      actualDigest: computePluginUiArtifactSha256DigestV1(bytes),
    });

    expect(verifyPluginUiArtifactBytesIntegrityV1({
      bytes,
      integrity: {
        digest: 'sha256:bundle',
        pluginId: 'acme.preview',
        contributionId: 'native-preview',
        artifactKind: 'reactNativeBundle',
      },
    })).toEqual({
      ok: false,
      reasonCode: 'unsupported_digest',
    });
  });

  it('verifies multi-file artifact roots with path-bound file-set digests', () => {
    const files = [
      { relativePath: 'hosted-web/preview/index.html', bytes: utf8ToBytes('<html></html>') },
      { relativePath: 'hosted-web/preview/assets/index.js', bytes: utf8ToBytes('console.log("preview");') },
    ];
    const digest = computePluginUiArtifactFileSetSha256DigestV1(files);

    expect(verifyPluginUiArtifactFileSetIntegrityV1({
      files: [...files].reverse(),
      integrity: {
        digest,
        pluginId: 'acme.preview',
        contributionId: 'preview-web',
        artifactKind: 'hostedWebAsset',
      },
    })).toEqual({
      ok: true,
      digest,
    });

    expect(verifyPluginUiArtifactFileSetIntegrityV1({
      files: [
        files[0],
        { relativePath: 'hosted-web/preview/assets/renamed.js', bytes: files[1].bytes },
      ],
      integrity: {
        digest,
        pluginId: 'acme.preview',
        contributionId: 'preview-web',
        artifactKind: 'hostedWebAsset',
      },
    })).toMatchObject({
      ok: false,
      reasonCode: 'digest_mismatch',
    });
  });
});

describe('isPluginUiHermesBytecodeArtifactV1', () => {
  it('recognizes the Hermes bytecode magic regardless of the artifact file name', () => {
    const hermes = new Uint8Array([
      0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f,
      0x5b, 0x00, 0x00, 0x00,
    ]);

    expect(isPluginUiHermesBytecodeArtifactV1(hermes)).toBe(true);
  });

  it('accepts plain JavaScript bundles and refuses to guess from a truncated prefix', () => {
    const plainJs = new TextEncoder().encode('export function renderSurface() { return null; }');
    const truncatedMagic = new Uint8Array([0xc6, 0x1f, 0xbc, 0x03]);
    const nearMissMagic = new Uint8Array([
      0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1e,
    ]);

    expect(isPluginUiHermesBytecodeArtifactV1(plainJs)).toBe(false);
    expect(isPluginUiHermesBytecodeArtifactV1(truncatedMagic)).toBe(false);
    expect(isPluginUiHermesBytecodeArtifactV1(nearMissMagic)).toBe(false);
    expect(isPluginUiHermesBytecodeArtifactV1(new Uint8Array())).toBe(false);
  });
});
