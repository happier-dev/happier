import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { mintReleaseAppToken } from '../github/mint-release-app-token.mjs';
import { createReleaseOutputRedactor } from '../lib/release-output-redaction.mjs';
import { loadSecrets } from './load-secrets.mjs';

test('Keychain PEMs can mint a token and stay redacted when logged line by line', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-keychain-pem-'));
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const apple = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const minisign = 'untrusted comment: fixture\nline with literal \\n';
  const stored = {
    RELEASE_BOT_APP_ID: '123',
    RELEASE_BOT_PRIVATE_KEY: rsa.replaceAll('\n', '\\n'),
    APPLE_API_PRIVATE_KEY: apple.replaceAll('\n', '\\n'),
    MINISIGN_SECRET_KEY: minisign,
    OPAQUE: 'literal\\ntext',
  };
  await writeFile(join(dir, 'security'), `#!/bin/sh
if [ "$#" -gt 0 ]; then printf '%s' '${JSON.stringify(stored)}'; fi
`, { mode: 0o755 });
  process.env.PATH = dir;
  t.mock.method(globalThis, 'fetch', async (url) => url.endsWith('/installation')
    ? Response.json({ id: 123 })
    : Response.json({ token: 'fixture-installation', expires_at: new Date(Date.now() + 3600000).toISOString() }));

  const { env, secretValues } = loadSecrets({ baseEnv: {}, secretsSource: 'keychain', keychainService: 'fixture' });
  assert.equal((await mintReleaseAppToken('fixture/repo', env, 'write')).token, 'fixture-installation');
  assert.equal(createPrivateKey(env.APPLE_API_PRIVATE_KEY).asymmetricKeyType, 'ec');
  assert.equal(env.MINISIGN_SECRET_KEY, minisign);
  assert.equal(env.OPAQUE, stored.OPAQUE);
  const bodyLines = apple.trimEnd().split('\n').slice(1, -1);
  const input = [stored.RELEASE_BOT_PRIVATE_KEY, rsa, ...bodyLines.map((line) => `logged: ${line}`), 'ordinary output'].join('\n');
  const output = await Readable.from([input]).pipe(createReleaseOutputRedactor(secretValues)).toArray();
  assert.equal(output.join(''), ['[REDACTED]', '[REDACTED]', ...bodyLines.map(() => 'logged: [REDACTED]'), 'ordinary output'].join('\n'));
});

test('loadSecrets (auto) falls back to env when Keychain is unavailable', () => {
  const previousPath = process.env.PATH;
  try {
    // Force `execFileSync('security', ...)` to behave like it would on Linux runners (ENOENT).
    process.env.PATH = '';

    const baseEnv = { FOO: 'bar' };
    const { env, usedKeychain } = loadSecrets({
      baseEnv,
      secretsSource: 'auto',
      keychainService: 'happier/pipeline',
      keychainAccount: undefined,
    });

    assert.deepEqual(env, baseEnv);
    assert.equal(usedKeychain, false);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  }
});

test('loadSecrets (keychain) errors with a clear message when Keychain is unavailable', () => {
  const previousPath = process.env.PATH;
  try {
    process.env.PATH = '';

    assert.throws(() => {
      loadSecrets({
        baseEnv: {},
        secretsSource: 'keychain',
        keychainService: 'happier/pipeline',
        keychainAccount: undefined,
      });
    }, /keychain|security|macos/i);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  }
});

