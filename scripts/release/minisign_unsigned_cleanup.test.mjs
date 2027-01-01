import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { signReleaseFile } from '../pipeline/release/lib/minisign-sign.mjs';

const KEY = 'untrusted comment: minisign secret key\nKEY-ONE\n';
const KEY2 = 'untrusted comment: minisign2 secret key\nKEY-TWO\n';
const FILE = 'checksums-happier-v1.2.3.txt';

/** Signatures of an earlier build lie beside the file; `minisign` is the program boundary. */
async function withFile(minisign, run) {
  const root = await mkdtemp(join(tmpdir(), 'happier-minisign-sign-'));
  try {
    const [dir, bin] = [join(root, 'assets'), join(root, 'bin')];
    await Promise.all([mkdir(dir), mkdir(bin)]);
    for (const name of [FILE, `${FILE}.minisig`, `${FILE}.minisig2`]) await writeFile(join(dir, name), 'earlier build\n');
    await writeFile(join(bin, 'minisign'), `#!/bin/sh\nset -eu\n${minisign}\n`);
    await chmod(join(bin, 'minisign'), 0o755);
    const { MINISIGN_SECRET_KEY: _1, MINISIGN_PASSPHRASE: _2, MINISIGN2_SECRET_KEY: _3, MINISIGN2_PASSPHRASE: _4, ...env } = process.env;
    await run({ dir, sign: (keys) => signReleaseFile({
      path: join(dir, FILE), trustedComment: 'happier 1.2.3 stable', env: { ...env, PATH: `${bin}:${env.PATH}`, ...keys },
    }) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// Records the passphrase, the key and the arguments in the signature it writes.
const RECORDING_MINISIGN = `IFS= read -r passphrase; args="$*"
while [ "$#" -gt 0 ]; do case "$1" in -s) key="$2"; shift;; -x) out="$2"; shift;; esac; shift; done
{ echo "$passphrase"; tail -n 1 "$key"; echo "$args"; } > "$out"`;

test('a release file gets both signatures, each with its own key and passphrase', async () => {
  await withFile(RECORDING_MINISIGN, async ({ dir, sign }) => {
    assert.deepEqual(
      await sign({ MINISIGN_SECRET_KEY: KEY, MINISIGN_PASSPHRASE: 'one', MINISIGN2_SECRET_KEY: KEY2, MINISIGN2_PASSPHRASE: 'two' }),
      { signaturePath: join(dir, `${FILE}.minisig`), signature2Path: join(dir, `${FILE}.minisig2`) },
    );
    assert.match(await readFile(join(dir, `${FILE}.minisig`), 'utf8'), /^one\nKEY-ONE\n.*happier 1\.2\.3 stable/);
    assert.match(await readFile(join(dir, `${FILE}.minisig2`), 'utf8'), /^two\nKEY-TWO\n.*happier 1\.2\.3 stable/);
  });
});

test('without any key nothing is signed and earlier signatures are removed', async () => {
  await withFile(RECORDING_MINISIGN, async ({ dir, sign }) => {
    assert.equal(await sign({}), null);
    assert.deepEqual(await readdir(dir), [FILE]);
  });
});

test('with only one of the two keys signing is refused and no signature stays', async () => {
  for (const [keys, missing] of [[{ MINISIGN_SECRET_KEY: KEY }, /MINISIGN2_SECRET_KEY is missing/], [{ MINISIGN2_SECRET_KEY: KEY2 }, /MINISIGN_SECRET_KEY is missing/]]) {
    await withFile(RECORDING_MINISIGN, async ({ dir, sign }) => {
      await assert.rejects(sign(keys), missing);
      assert.deepEqual(await readdir(dir), [FILE]);
    });
  }
});

test('when the second signature fails the first one does not stay behind', async () => {
  await withFile(`case "$*" in *.minisig2*) echo 'Wrong password for that key' >&2; exit 2;; esac\n${RECORDING_MINISIGN}`, async ({ dir, sign }) => {
    await assert.rejects(sign({ MINISIGN_SECRET_KEY: KEY, MINISIGN_PASSPHRASE: '', MINISIGN2_SECRET_KEY: KEY2, MINISIGN2_PASSPHRASE: '' }),
      /MINISIGN2_SECRET_KEY exited with status 2: Wrong password/);
    assert.deepEqual(await readdir(dir), [FILE]);
  });
});
