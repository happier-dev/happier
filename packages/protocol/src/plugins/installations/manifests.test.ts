import { describe, expect, it } from 'vitest';

import { writePluginInstallationManifestCanonicalJsonV1 } from './manifests.js';

import {
  PluginInstallationManifestPublisherProofV1Schema,
  createPluginInstallationManifestPublisherSigningInputV1,
  stringifyPluginInstallationManifestCanonicalJsonV1,
} from '../../index.js';

describe('plugin installation manifest contracts', () => {
  it('keeps publisher signing identity strict and signature-free', () => {
    const proof = {
      v: 1,
      alg: 'ed25519-machine-installation-v1',
      machineId: 'machine_1',
      installationId: 'install_1',
      issuedAt: 1,
      nonce: 'nonce_1',
      method: 'POST',
      path: '/v1/plugins/permissions/grants/request',
      bodySha256Base64Url: 'body-digest',
      signatureBase64Url: 'signature',
    } as const;

    expect(PluginInstallationManifestPublisherProofV1Schema.parse(proof)).toEqual(proof);
    expect(PluginInstallationManifestPublisherProofV1Schema.safeParse({
      ...proof,
      xFutureManifestRoot: { preservedByManifestSchema: true },
    }).success).toBe(false);

    const signingInput = new TextDecoder().decode(createPluginInstallationManifestPublisherSigningInputV1({
      proof: {
        v: proof.v,
        alg: proof.alg,
        machineId: proof.machineId,
        installationId: proof.installationId,
        issuedAt: proof.issuedAt,
        nonce: proof.nonce,
        method: proof.method,
        path: proof.path,
        bodySha256Base64Url: proof.bodySha256Base64Url,
      },
    }));

    expect(signingInput).toContain('happier.pluginInstallationManifestPublisher.v1\u0000');
    expect(signingInput).toContain('"bodySha256Base64Url":"body-digest"');
    expect(signingInput).not.toContain('signatureBase64Url');
    expect(signingInput).not.toContain('xFutureManifestRoot');
  });

  it('canonicalizes hash inputs deterministically without adding undefined fields', () => {
    expect(stringifyPluginInstallationManifestCanonicalJsonV1({
      z: undefined,
      b: 2,
      a: {
        d: Number.NaN,
        c: true,
      },
    })).toBe('{"a":{"c":true,"d":null},"b":2}');
  });

  it('shares the exact manifest fragment emitted for a signed Collection claim', async () => {
    const manifest = { version: '1.0.0', contributes: { schemas: { 10: true, 2: false } }, id: 'com.acme.tools' };
    const envelope = { claims: [{ manifest }, { pluginId: 'com.acme.other', manifestDigestSha256: 'digest-only' }] };
    const observed: Array<{ manifest: object; canonicalJson: string }> = [];
    const chunks: string[] = [];
    await writePluginInstallationManifestCanonicalJsonV1(
      envelope, (chunk) => chunks.push(chunk), async () => {},
      (wireManifest, _normalizedManifest, canonicalJson) => observed.push({ manifest: wireManifest, canonicalJson }),
    );
    expect(chunks.join('')).toBe(stringifyPluginInstallationManifestCanonicalJsonV1(envelope));
    expect(observed).toEqual([{ manifest, canonicalJson: stringifyPluginInstallationManifestCanonicalJsonV1(manifest) }]);
    expect(observed[0]?.manifest).toBe(manifest);
    expect(chunks).toContain(observed[0]?.canonicalJson);
  });

  it('admits an exact GET publisher proof for bodyless machine-owned reads', () => {
    expect(PluginInstallationManifestPublisherProofV1Schema.parse({
      v: 1,
      alg: 'ed25519-machine-installation-v1',
      machineId: 'machine_1',
      installationId: 'install_1',
      issuedAt: 1,
      nonce: 'nonce_get_1',
      method: 'GET',
      path: '/v3/automations/worker/assignments',
      bodySha256Base64Url: 'null-body-digest',
      signatureBase64Url: 'signature',
    })).toMatchObject({ method: 'GET' });
  });
});
