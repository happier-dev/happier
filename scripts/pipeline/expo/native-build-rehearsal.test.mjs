import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SOURCE_RUNNER_PUBLIC_KEY_EXPO_ENV } from '../release/lib/source-runner-trust-root.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const producer = path.join(root, 'scripts/pipeline/run.mjs');

for (const rehearsal of [false, true]) {
  test(`publicdev iOS build uses ${rehearsal ? 'local rehearsal' : 'release'} versioning`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-eas-native-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const ui = path.join(dir, 'apps/ui');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(ui, { recursive: true });
    fs.mkdirSync(bin);
    const configSource = fs.readFileSync(path.join(root, 'apps/ui/eas.json'), 'utf8');
    fs.writeFileSync(path.join(ui, 'eas.json'), configSource);
    fs.copyFileSync(path.join(root, 'apps/ui/package.json'), path.join(ui, 'package.json'));
    const executable = (name, body) => fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\n${body}\n`, { mode: 0o700 });
    for (const manager of ['pnpm', 'yarn']) executable(manager, "console.log(JSON.stringify({ hash: 'raw', sources: [] }));");
    for (const tool of ['fastlane', 'pod']) executable(tool, '');
    executable('npx', `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[2] !== 'build' || !args.includes('--local')) throw new Error('expected a local EAS build');
      fs.writeFileSync(process.env.EAS_BUILD_EVIDENCE, JSON.stringify({
        config: JSON.parse(fs.readFileSync('eas.json', 'utf8')),
        sourceRunnerKey: process.env[${JSON.stringify(SOURCE_RUNNER_PUBLIC_KEY_EXPO_ENV)}],
        frozen: args.includes('--freeze-credentials'),
        capabilitySyncDisabled: process.env.EXPO_NO_CAPABILITY_SYNC,
        sentryUploadDisabled: process.env.SENTRY_DISABLE_AUTO_UPLOAD,
      }));
      fs.writeFileSync(args[args.indexOf('--output') + 1], Buffer.alloc(1_100_000));
    `);
    const evidence = path.join(dir, 'eas-build.json');
    const child = spawnSync(process.execPath, [
      producer, 'ui-mobile-release', '--environment', 'dev', '--action', 'native', '--platform', 'ios', '--profile', 'publicdev',
      '--native-build-mode', 'local', '--interactive', 'false', '--secrets-source', 'env',
      '--build-json', path.join(dir, 'build.json'), '--out-dir', path.join(dir, 'output'),
      ...(rehearsal ? ['--rehearsal'] : []),
    ], {
      cwd: dir, encoding: 'utf8',
      env: {
        ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, EXPO_TOKEN: 'synthetic-eas-token',
        EAS_BUILD_EVIDENCE: evidence, HAPPIER_PIPELINE_REPO_ROOT: dir, HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: '0',
        [SOURCE_RUNNER_PUBLIC_KEY_EXPO_ENV]: 'source-only-value',
      },
    });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    const build = JSON.parse(fs.readFileSync(evidence, 'utf8'));
    for (const profile of Object.values(build.config.build)) {
      for (const value of Object.values(profile.env ?? {})) {
        assert.notEqual(value, '', 'EAS build profile env rejects empty strings');
      }
    }
    assert.equal(build.sourceRunnerKey, '');
    assert.equal(build.config.cli.appVersionSource, rehearsal ? 'local' : 'remote');
    assert.equal(build.config.build.publicdev.autoIncrement, !rehearsal);
    assert.equal(build.frozen, rehearsal);
    if (rehearsal) {
      assert.equal(build.capabilitySyncDisabled, '1');
      assert.equal(build.sentryUploadDisabled, 'true');
    }
    assert.equal(fs.readFileSync(path.join(ui, 'eas.json'), 'utf8'), configSource);
  });
}
