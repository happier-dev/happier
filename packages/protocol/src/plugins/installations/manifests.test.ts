import { describe, expect, it, vi } from 'vitest';

import { writePluginInstallationManifestCanonicalJsonV1 } from './manifests.js';
import { packCollectionWriterManifestClaimV1, unpackCollectionWriterClaimBodyV1 } from '../availability/collectionWriterClaimWire.js';

import {
  PluginInstallationManifestPublisherProofV1Schema,
  createPluginInstallationManifestPublisherSigningInputV1,
  stringifyPluginInstallationManifestCanonicalJsonV1,
} from '../../index.js';

describe('plugin installation manifest contracts', () => {
  it('keeps publisher signing identity strict and signature-free', () => {
    const proof = {
      v: 1,
      alg: 'ml-dsa-65-machine-installation-v1',
      machineId: 'machine_1',
      installationId: 'install_1',
      issuedAt: 1,
      nonce: 'nonce_1',
      method: 'POST',
      path: '/v1/plugins/permissions/grants/request',
      bodySha256Base64Url: 'body-digest',
      signatureBase64Url: 'a'.repeat(4_412),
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
    // Array-index keys sort numerically first, other keys lexicographically, __proto__ omitted.
    const withIndices = JSON.parse('{"b":1,"10":"ten","2":"two","0":"zero","01":"padded","__proto__":{"x":1},"a":[1,null,"😀"]}');
    expect(stringifyPluginInstallationManifestCanonicalJsonV1(withIndices))
      .toBe('{"0":"zero","2":"two","10":"ten","01":"padded","a":[1,null,"😀"],"b":1}');
    expect(stringifyPluginInstallationManifestCanonicalJsonV1([undefined, -0, Number.POSITIVE_INFINITY, () => {}]))
      .toBe('[null,0,null,null]');
    expect(stringifyPluginInstallationManifestCanonicalJsonV1(undefined)).toBe('null');
  });

  it('shares the exact manifest fragment emitted for a signed Collection claim', async () => {
    const manifest = { version: '1.0.0', contributes: { schemas: { 10: true, 2: false } }, id: 'com.acme.tools' };
    const envelope = { claims: [{ manifest }, { pluginId: 'com.acme.other', manifestDigestSha256: 'digest-only' }] };
    const observed: Array<{ manifest: object; canonicalJson: string }> = [];
    const chunks: string[] = [];
    await writePluginInstallationManifestCanonicalJsonV1(
      envelope, (chunk) => chunks.push(chunk), async () => {},
      wireManifest => {
        const parts: string[] = [];
        return {
          write: part => parts.push(part),
          finish: snapshot => {
            expect(snapshot).toEqual(manifest);
            observed.push({ manifest: wireManifest, canonicalJson: parts.join('') });
          },
        };
      },
    );
    expect(chunks.join('')).toBe(stringifyPluginInstallationManifestCanonicalJsonV1(envelope));
    expect(observed).toEqual([{ manifest, canonicalJson: stringifyPluginInstallationManifestCanonicalJsonV1(manifest) }]);
    expect(observed[0]?.manifest).toBe(manifest);
  });

  it('yields during an exact Collection claim and supplies the same bytes to both digests', async () => {
    const manifest = JSON.parse('{"id":"com.acme.tools","contributes":{"actions":[{"id":"a","schema":{"2":1,"10":2}},{"id":"b"}],"__proto__":{"ignored":true}},"version":"1.0.0"}');
    const claim = { prepare: true, manifest };
    for (const body of [claim, { claims: [claim] }]) {
      const bodyChunks: string[] = [];
      const manifestChunks: string[] = [];
      let yieldedWhileWriting = false;
      await writePluginInstallationManifestCanonicalJsonV1(body, chunk => bodyChunks.push(chunk), async () => {
        yieldedWhileWriting ||= manifestChunks.length > 0
          && manifestChunks.join('') !== stringifyPluginInstallationManifestCanonicalJsonV1(manifest);
      }, wireManifest => {
        expect(wireManifest).toBe(manifest);
        return { write: (chunk: string) => manifestChunks.push(chunk), finish: () => {} };
      });
      expect(bodyChunks.join('')).toBe(stringifyPluginInstallationManifestCanonicalJsonV1(body));
      expect(manifestChunks.join('')).toBe(stringifyPluginInstallationManifestCanonicalJsonV1(manifest));
      expect(yieldedWhileWriting).toBe(true);
    }
  });

  it('admits an exact GET publisher proof for bodyless machine-owned reads', () => {
    expect(PluginInstallationManifestPublisherProofV1Schema.parse({
      v: 1,
      alg: 'ml-dsa-65-machine-installation-v1',
      machineId: 'machine_1',
      installationId: 'install_1',
      issuedAt: 1,
      nonce: 'nonce_get_1',
      method: 'GET',
      path: '/v3/automations/worker/assignments',
      bodySha256Base64Url: 'null-body-digest',
      signatureBase64Url: 'a'.repeat(4_412),
    })).toMatchObject({ method: 'GET' });
  });

  it('memoizes shared object subtrees within one canonical JSON stringify/write pass', async () => {
    let getterReads = 0;
    const sharedSchema: Record<string, unknown> = {
      type: 'object',
      additionalProperties: false,
      properties: {
        name: { type: 'string', minLength: 1 },
        mode: { type: 'string', enum: ['a', 'b', 'c'] },
      },
    };
    Object.defineProperty(sharedSchema, 'title', {
      enumerable: true,
      get() {
        getterReads += 1;
        return 'SharedSchema';
      },
    });
    const actions = Array.from({ length: 20 }, (_, i) => ({
      id: `action_${i}`,
      inputSchema: sharedSchema,
      resultSchema: sharedSchema,
    }));
    const claim = {
      claims: [{
        manifest: {
          schemaVersion: 2,
          id: 'demo.plugin',
          version: '1.0.0',
          contributes: { actions },
        },
      }],
    };

    const stringified = stringifyPluginInstallationManifestCanonicalJsonV1(claim);
    expect(getterReads).toBe(1);

    getterReads = 0;
    const chunks: string[] = [];
    const observedChunks: string[] = [];
    let finishedManifest: unknown;
    await writePluginInstallationManifestCanonicalJsonV1(
      claim,
      (chunk) => chunks.push(chunk),
      async () => {},
      () => ({
        write: (chunk) => observedChunks.push(chunk),
        finish: (normalized) => { finishedManifest = normalized; },
      }),
    );
    expect(chunks.join('')).toBe(stringified);
    expect(finishedManifest).toBeDefined();
    expect(getterReads).toBe(1);
    expect(observedChunks.join('')).toBe(stringifyPluginInstallationManifestCanonicalJsonV1(claim.claims[0]!.manifest));
  });

  it('packs shared Action schemas without calling JSON.stringify on container subtrees', () => {
    const sharedLeaf = {
      type: 'object',
      additionalProperties: false,
      properties: {
        projectId: { type: 'string', minLength: 1 },
        environment: { type: 'string', enum: ['production', 'preview'] },
      },
      required: ['projectId'],
    };
    const sharedParent = {
      type: 'object',
      additionalProperties: false,
      properties: { target: sharedLeaf, force: { type: 'boolean' } },
      required: ['target'],
    };
    const manifest = {
      schemaVersion: 2,
      id: 'demo.pack',
      version: '1.0.0',
      contributes: {
        actions: Array.from({ length: 12 }, (_, i) => ({
          id: `op.${i}`,
          inputSchema: sharedParent,
          resultSchema: sharedLeaf,
        })),
      },
    };
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const packed = packCollectionWriterManifestClaimV1({ manifest: manifest as never });
      expect(packed).not.toBeNull();
      const objectStringifyCalls = stringifySpy.mock.calls.filter(([arg]) => arg !== null && typeof arg === 'object');
      expect(objectStringifyCalls).toHaveLength(0);
      const unpacked = unpackCollectionWriterClaimBodyV1(JSON.parse(JSON.stringify(packed)), {
        batch: false,
        maxDecodedBytes: 1_000_000,
        utf8Bytes: (text) => Buffer.byteLength(text, 'utf8'),
      });
      expect(unpacked).toEqual({ body: { manifest } });
    } finally {
      stringifySpy.mockRestore();
    }
  });

  it('avoids JSON.stringify calls for printable ASCII keys and strings while preserving exact escaping and ordering', async () => {
    const manifest = {
      id: 'acme.ascii',
      version: '1.0.0',
      contributes: {
        actions: [
          { id: 'run', title: 'Run check', inputSchema: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' } } } },
        ],
      },
      extra: { b: 2, a: 1, '10': 'ten', '2': 'two', __proto__: { ignored: true } },
    };
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    let canonical = '';
    let stringifyCalls = -1;
    try {
      canonical = stringifyPluginInstallationManifestCanonicalJsonV1(manifest);
      stringifyCalls = stringifySpy.mock.calls.length;
    } finally {
      stringifySpy.mockRestore();
    }
    expect(stringifyCalls).toBe(0);
    expect(JSON.parse(canonical)).toEqual({
      id: 'acme.ascii',
      version: '1.0.0',
      contributes: {
        actions: [
          { id: 'run', title: 'Run check', inputSchema: { additionalProperties: false, properties: { name: { type: 'string' } }, type: 'object' } },
        ],
      },
      extra: { '2': 'two', '10': 'ten', a: 1, b: 2 },
    });

    // Escaped quotes, backslashes, control chars, and non-ASCII still produce exact JSON.stringify output.
    const tricky = { msg: 'line1\n"quoted"\\slash\u0000雪' };
    expect(stringifyPluginInstallationManifestCanonicalJsonV1(tricky)).toBe(JSON.stringify(tricky));
  });
});
