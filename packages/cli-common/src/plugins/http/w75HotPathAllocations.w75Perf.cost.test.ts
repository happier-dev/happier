import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readCredentialRedactionValues } from './credentialRedactionValues.js';
import { projectRecipientOperationResponseBody } from './recipientOperationResponse.js';
import { generatePkceCodes } from '../../connectedAccounts/pkce.js';
import { parseConnectedAccountTokenEndpointFailure } from '../../connectedAccounts/tokenEndpointFailure.js';
import { parseHomeTargetInput } from '../../homeTarget/homeTarget.js';
import { parsePersonalHomeBackupManifest, PERSONAL_HOME_BACKUP_FORMAT, PERSONAL_HOME_BACKUP_VERSION } from '../../firstPartyRuntime/personalHome/manifest.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W75 cli-common hot-path allocation & structural equality contracts', () => {
  it('hoists TextEncoder and TextDecoder across hot cli-common helpers (0 per-call instantiations)', async () => {
    const OrigEncoder = globalThis.TextEncoder;
    const OrigDecoder = globalThis.TextDecoder;
    let encoderNews = 0;
    let decoderNews = 0;
    globalThis.TextEncoder = class CountingTextEncoder extends OrigEncoder {
      constructor() {
        super();
        encoderNews += 1;
      }
    } as typeof TextEncoder;
    globalThis.TextDecoder = class CountingTextDecoder extends OrigDecoder {
      constructor(...args: ConstructorParameters<typeof TextDecoder>) {
        super(...args);
        decoderNews += 1;
      }
    } as typeof TextDecoder;

    try {
      const basic = encodeBase64(new OrigEncoder().encode('user:s3cr3t-pass'), 'base64');
      for (let i = 0; i < 20; i += 1) {
        readCredentialRedactionValues({ authorizationValue: `Basic ${basic}` });
        projectRecipientOperationResponseBody(
          { maxBytes: 4096, contentTypes: ['application/json'] },
          new OrigEncoder().encode('{"ok":true}'),
          ['top-secret'],
        );
        parseConnectedAccountTokenEndpointFailure({
          status: 400,
          body: new OrigEncoder().encode('{"error":"invalid_grant"}'),
        });
        parseHomeTargetInput({
          kind: 'https_url',
          url: 'https://home.example.com',
          webappUrl: 'https://app.example.com',
        });
      }
      await generatePkceCodes({
        randomBytes: (len) => new Uint8Array(len).fill(7),
        sha256: async (bytes) => bytes.slice(0, 32),
      });

      expect(encoderNews).toBe(0);
      expect(decoderNews).toBe(0);
    } finally {
      globalThis.TextEncoder = OrigEncoder;
      globalThis.TextDecoder = OrigDecoder;
    }
  });

  it('parsePersonalHomeBackupManifest avoids per-entry Object.keys().sort().join() churn', () => {
    const hash = 'a'.repeat(64);
    const entries = [
      { path: 'database/home.sqlite', size: 1024, sha256: hash },
      { path: 'secrets/handy-master-secret.txt', size: 64, sha256: hash },
      { path: 'configuration/home.env.json', size: 128, sha256: hash },
      ...Array.from({ length: 200 }, (_, i) => ({
        path: `files/public/item-${String(i).padStart(4, '0')}.bin`,
        size: 16 + i,
        sha256: hash,
      })),
    ];
    const manifest = {
      format: PERSONAL_HOME_BACKUP_FORMAT,
      version: PERSONAL_HOME_BACKUP_VERSION,
      createdAt: '2026-12-10T00:00:00.000Z',
      happierVersion: '0.3.0',
      schemaVersion: '1',
      homeServerIdentityId: 'home-1',
      masterSecretFingerprint: hash,
      databaseProvider: 'sqlite',
      filesProvider: 'local',
      sourcePlatform: 'linux',
      sourceRuntimeMode: 'user',
      entries,
    };

    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    const parsed = parsePersonalHomeBackupManifest(manifest);
    expect(parsed.entries).toHaveLength(203);
    expect(sortSpy.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it('eliminates JSON.stringify(a) ===/!== JSON.stringify(b) equality pairs in plugins/http/service.ts and homeTarget.ts', () => {
    const rx = /JSON\.stringify\([^)]+\)\s*[!=]==?\s*JSON\.stringify\(/;
    for (const rel of [
      'packages/cli-common/src/plugins/http/service.ts',
      'packages/cli-common/src/homeTarget/homeTarget.ts',
    ]) {
      const src = fs.readFileSync(path.resolve(REPO_ROOT, rel), 'utf8');
      expect(rx.test(src), rel).toBe(false);
    }
  });
});
