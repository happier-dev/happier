import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { readHomeClientCertificateIdentity, readProtectedHomeConnectionFailure } from './homeClientCertificateFiles';

/** What `openssl pkcs12` writes in front of each block when it exports a certificate or key. */
const exportedText = 'Bag Attributes\n    friendlyName: work laptop\n    localKeyID: 01 02 03\nsubject=CN=work laptop\nissuer=CN=Company CA\n';

describe('certificate and key files with text around their blocks', () => {
  let fixture: Awaited<ReturnType<typeof createEphemeralTlsServerFixture>>;
  let other: Awaited<ReturnType<typeof createEphemeralTlsServerFixture>>;
  beforeAll(async () => { [fixture, other] = await Promise.all([createEphemeralTlsServerFixture(), createEphemeralTlsServerFixture()]); });
  afterAll(async () => { await Promise.all([fixture.cleanup(), other.cleanup()]); });

  async function read(certificate: string, key: string) {
    return await withTempDir('happier-home-certificate-files-', async directory => {
      const files = { origin: 'https://home.test', certificatePath: join(directory, 'chain.pem'), keyPath: join(directory, 'key.pem') };
      await Promise.all([writeFile(files.certificatePath, certificate), writeFile(files.keyPath, key)]);
      return await readHomeClientCertificateIdentity(files);
    });
  }

  it('reads an exported chain and key, and still refuses a cut-off block or another key', async () => {
    const [leaf, ca, key, otherKey] = await Promise.all([fixture.leafCertificatePath, fixture.caCertificatePath,
      fixture.privateKeyPath, other.privateKeyPath].map(path => readFile(path, 'utf8')));
    const chain = `${exportedText}${leaf}\n${exportedText}${ca}\n`;
    await expect(read(chain, `${exportedText}${key}`)).resolves.toMatchObject({ validTo: expect.any(Number) });
    await expect(read(`${exportedText}${leaf}\n${ca!.slice(0, ca!.length / 2)}`, key!)).rejects.toMatchObject({ reason: 'invalid_chain' });
    await expect(read(exportedText, key!)).rejects.toMatchObject({ reason: 'invalid_chain' });
    await expect(read(chain, `${exportedText}${otherKey}`)).rejects.toMatchObject({ reason: 'key_mismatch' });
  });
});

describe('Home TLS certificate alerts', () => {
  it('reads the new alert spelling only in an unconfigured Home observation', () => {
    const cause = Object.assign(new Error('TLS alert'), { code: 'ERR_SSL_TLSV1_ALERT_CERTIFICATE_REQUIRED' });
    const error = new Error('fetch failed', { cause });
    expect(readProtectedHomeConnectionFailure(error, false)).toMatchObject({ reason: 'missing' });
    expect(readProtectedHomeConnectionFailure(error)).toBeUndefined();
  });

  it('preserves the protected interpretation of the existing alert spelling', () => {
    const error = Object.assign(new Error('TLS alert'), { code: 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED' });
    expect(readProtectedHomeConnectionFailure(error, false)).toMatchObject({ reason: 'missing' });
    expect(readProtectedHomeConnectionFailure(error)).toMatchObject({ reason: 'rejected' });
  });

  it('keeps an unexplained reset distinct from a missing certificate', () => {
    const error = Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    expect(readProtectedHomeConnectionFailure(error, false)).toBeUndefined();
    expect(readProtectedHomeConnectionFailure(error, true)).toMatchObject({ reason: 'handshake_closed' });
  });
});
