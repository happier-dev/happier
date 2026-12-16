import test from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadSecrets } from './load-secrets.mjs';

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


test('Keychain loading decodes escaped PEM line breaks while preserving other values', { skip: process.platform === 'win32' }, () => {
  const bin = mkdtempSync(join(tmpdir(), 'happier-keychain-fixture-'));
  const previousPath = process.env.PATH;
  const pem = '-----BEGIN PRIVATE KEY-----\nsynthetic-payload\n-----END PRIVATE KEY-----\n';
  const stored = pem.replaceAll('\n', '\\n');
  try {
    writeFileSync(join(bin, 'security'), `#!/bin/sh
if [ "$1" = find-generic-password ]; then
  printf '%s\n' '${JSON.stringify({ APP_KEY: stored, LITERAL: 'one\\ntwo' })}'
fi
`, { mode: 0o700 });
    process.env.PATH = bin;
    const result = loadSecrets({ baseEnv: {}, secretsSource: 'keychain', keychainService: 'fixture' });
    assert.equal(result.env.APP_KEY, pem);
    assert.equal(result.env.LITERAL, 'one\\ntwo');
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(bin, { recursive: true, force: true });
  }
});
