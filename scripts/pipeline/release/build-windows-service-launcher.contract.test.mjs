import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./build-windows-service-launcher.mjs', import.meta.url));

test('launcher build consumes a separate source tree and writes one verified artifact at the runner path', {
  skip: process.platform === 'win32' ? 'uses a POSIX stub for the native compiler boundary' : false,
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shared-launcher-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tree = join(dir, 'source');
  const source = join(tree, 'packages/cli-common/native/windows/service-launcher.cpp');
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(source, 'fixture source');
  const artifact = join(dir, 'artifacts', 'launcher.exe');
  const preload = join(dir, 'platform.mjs');
  writeFileSync(preload, "Object.defineProperty(process, 'platform', { value: 'win32' });");
  writeFileSync(join(dir, 'cl.exe'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (!args.includes(process.env.FIXTURE_SOURCE)) process.exit(2);
const file = args.find(arg => arg.startsWith('/OUT:')).slice(5);
const bytes = Buffer.alloc(512);
bytes.writeUInt16LE(0x5a4d);
bytes.writeUInt32LE(64, 0x3c);
bytes.writeUInt32LE(0x4550, 64);
bytes.writeUInt16LE(0x8664, 68);
bytes.writeUInt16LE(0x20b, 88);
bytes.writeUInt16LE(2, 156);
bytes.write('HAPPIER_SERVICE_LAUNCHER_V1', 256);
fs.writeFileSync(file, bytes);
`, { mode: 0o755 });
  const result = spawnSync(process.execPath, ['--import', preload, cli, '--source-tree', tree, '--out', artifact], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FIXTURE_SOURCE: source },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(readFileSync(artifact).includes(Buffer.from('HAPPIER_SERVICE_LAUNCHER_V1')));
  assert.equal(existsSync(join(dirname(source), 'bin')), false);
});
