import assert from 'node:assert/strict';
import { accessSync, chmodSync, constants, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { resolveHsetupPath } from './hsetupPath';

test('materializes a non-executable bundled hsetup into the host cache', async () => {
    if (process.platform === 'win32') return;
    const root = mkdtempSync(join(tmpdir(), 'happier-electron-hsetup-path-'));
    const source = join(root, 'hsetup-source');
    const cacheDir = join(root, 'cache');
    writeFileSync(source, '#!/bin/sh\nexit 0\n');
    chmodSync(source, 0o600);

    const resolved = await resolveHsetupPath({ explicitPath: source, cacheDir, platform: process.platform });

    assert.notEqual(resolved, source);
    accessSync(resolved, constants.X_OK);
    assert.equal(await resolveHsetupPath({ explicitPath: source, cacheDir, platform: process.platform }), resolved);
    rmSync(root, { recursive: true, force: true });
});

test('an explicit missing hsetup path fails closed instead of falling back', async () => {
    const root = mkdtempSync(join(tmpdir(), 'happier-electron-hsetup-missing-'));
    await assert.rejects(
        () => resolveHsetupPath({ explicitPath: join(root, 'missing'), cacheDir: join(root, 'cache') }),
        /Configured hsetup executor does not exist/u,
    );
    rmSync(root, { recursive: true, force: true });
});

test('automatic discovery skips foreign executables and materializes a matching gzip once', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'happier-electron-hsetup-foreign-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const binaries = join(root, 'binaries');
    const cacheDir = join(root, 'cache');
    const filename = 'hsetup-x86_64-unknown-linux-gnu';
    mkdirSync(binaries, { recursive: true });
    writeFileSync(join(root, filename), Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
    const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00]);
    writeFileSync(join(binaries, filename + '.gz'), gzipSync(elf));
    const options = { resourcesPath: root, cacheDir, platform: 'linux', arch: 'x64' } as const;

    const resolved = await resolveHsetupPath(options);

    assert.deepEqual(readFileSync(resolved), elf);
    assert.equal(await resolveHsetupPath(options), resolved);
});
