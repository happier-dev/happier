import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compareMobileNativeRuntimeRefs } from './project-fingerprint.mjs';

test('store comparison installs exact unique source snapshots and uses each platform store baseline', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-native-refs-'));
  const repo = path.join(root, 'repo'); fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (name, value) => { const file = path.join(repo, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  const commit = () => { git('add', '.'); git('commit', '-qm', 'native source fixture'); return git('rev-parse', 'HEAD'); };
  const manifest = (runtime, version = '1') => JSON.stringify({ version, happierExpoRuntimeVersion: runtime });
  const normalizer = fs.readFileSync(new URL('../../../apps/ui/fingerprint.config.js', import.meta.url), 'utf8');
  const installs = [];
  const yarnReady = new Set();
  const fingerprints = [];
  // Only process boundaries for package installation and Expo's installed fingerprint CLI
  // are replaced. Git refs, exact snapshots, profile resolution and runtime comparison stay real.
  const capture = async (command, args, { cwd }) => {
    if (args.some((arg) => arg.endsWith('setup-pnpm.mjs'))) return '';
    if (command === 'corepack') {
      assert.deepEqual(args, ['enable', 'yarn']);
      yarnReady.add(cwd);
      return '';
    }
    if (args.includes('install') || args.some((arg) => arg.endsWith('yarn-install-with-retry.sh'))) {
      if (command === 'bash') assert.ok(yarnReady.has(cwd), 'historical source activates Yarn before installation');
      assert.equal(fs.existsSync(path.join(cwd, 'node_modules')), false);
      fs.mkdirSync(path.join(cwd, 'node_modules'));
      installs.push({ command, args, cwd });
      return '';
    }
    assert.ok(args.includes('fingerprint:generate'), `${command} ${args.join(' ')}`);
    const source = path.resolve(cwd, '../..');
    assert.equal(fs.existsSync(path.join(source, 'node_modules')), true);
    assert.equal(fs.readFileSync(path.join(cwd, 'fingerprint.config.js'), 'utf8'), normalizer);
    const manager = fs.existsSync(path.join(source, 'pnpm-lock.yaml')) ? 'pnpm' : 'yarn';
    assert.equal(command, manager);
    const platform = args[args.indexOf('--platform') + 1];
    fingerprints.push({ source, platform });
    const native = JSON.parse(fs.readFileSync(path.join(cwd, 'native-input.json'), 'utf8'));
    return JSON.stringify({ hash: 'a'.repeat(40), sources: [{ type: 'contents', id: 'native', hash: native[platform] }, { type: 'file', filePath: 'app.config.js', reasons: ['expoConfigPlugins'], hash: JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).version }] });
  };
  try {
    git('init', '-q'); git('config', 'user.name', 'Native fixture'); git('config', 'user.email', 'native@example.test');
    write('package.json', '{}'); write('yarn.lock', '');
    write('scripts/ci/yarn-install-with-retry.sh', '#!/bin/sh\n');
    write('apps/ui/package.json', manifest('runtime-a'));
    for (const file of ['apps/ui/appVariantConfig.cjs', 'apps/ui/appProjectConfig.cjs', 'packages/release-runtime/releaseRings.cjs']) {
      write(file, fs.readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8'));
    }
    write('apps/ui/eas.json', JSON.stringify({ build: { production: { env: { APP_ENV: 'production' } } } }));
    write('apps/ui/fingerprint.config.js', '// historical normalization\n');
    write('apps/ui/native-input.json', JSON.stringify({ android: 'android-a', ios: 'ios-a' }));
    const android = commit();
    write('apps/ui/native-input.json', JSON.stringify({ android: 'android-a', ios: 'ios-b' }));
    const ios = commit();
    fs.rmSync(path.join(repo, 'yarn.lock'));
    write('pnpm-lock.yaml', ''); write('scripts/ci/setup-pnpm.mjs', '');
    write('apps/ui/package.json', manifest('runtime-a', '2'));
    const head = commit();
    write('apps/ui/native-input.json', JSON.stringify({ android: 'dirty', ios: 'dirty' }));
    const baselines = { android: { sourceSha: android, runId: '10' }, ios: { sourceSha: ios, runId: '11' } };
    const result = await compareMobileNativeRuntimeRefs({ repositoryRoot: repo, head, baselines, capture });
    assert.equal(result.storeBuildRequired, false);
    assert.equal(result.platforms.length, 2);
    for (const platform of result.platforms) {
      assert.equal(platform.baseSourceSha, baselines[platform.platform].sourceSha);
      assert.equal(platform.currentSourceSha, head);
      assert.equal(platform.baseFingerprint, platform.currentFingerprint);
    }
    assert.equal(installs.length, 3, 'one independent install per unique exact source');
    assert.equal(fingerprints.length, 4, 'only each relevant platform/source pair is fingerprinted');
    assert.ok(installs.some(({ command }) => command === 'pnpm'));
    assert.ok(installs.some(({ command }) => command === 'bash'));
    assert.ok(installs.every(({ cwd }) => !fs.existsSync(cwd)), 'owned comparison sources are removed');
    const installedBeforeSharedBaseline = installs.length;
    const sharedBaseline = { sourceSha: ios, runId: '11' };
    const shared = await compareMobileNativeRuntimeRefs({ repositoryRoot: repo, head, baselines: { android: sharedBaseline, ios: sharedBaseline }, capture });
    assert.equal(shared.storeBuildRequired, false);
    assert.equal(installs.length - installedBeforeSharedBaseline, 2, 'shared Android/iOS baseline installs once beside the candidate');
    write('apps/ui/native-input.json', JSON.stringify({ android: 'native-change', ios: 'ios-b' }));
    const incompatible = commit();
    await assert.rejects(compareMobileNativeRuntimeRefs({ repositoryRoot: repo, head: incompatible, baselines, capture }), { code: 'NATIVE_RUNTIME_BUMP_REQUIRED' });
    assert.ok(installs.every(({ cwd }) => !fs.existsSync(cwd)), 'refusal also removes owned sources');
    write('apps/ui/package.json', manifest('runtime-b'));
    const bumped = commit();
    const changed = await compareMobileNativeRuntimeRefs({ repositoryRoot: repo, head: bumped, baselines, capture });
    assert.equal(changed.storeBuildRequired, true);
    assert.equal(changed.platforms[0].nativeChanged, true);
    assert.equal(changed.platforms[0].runtimeBumped, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
