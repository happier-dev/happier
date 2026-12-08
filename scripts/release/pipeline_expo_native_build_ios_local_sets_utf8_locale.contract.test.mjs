import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const PIPELINE_TEST_TIMEOUT_MS = 120_000;

function writeExecutable(filePath, content) {
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o700 });
}

test('expo native-build local iOS forces UTF-8 locale env for CocoaPods', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-pipeline-eas-ios-locale-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  // Satisfy commandExists('fastlane') and commandExists('pod') checks.
  writeExecutable(path.join(binDir, 'fastlane'), ['#!/usr/bin/env bash', 'exit 0', ''].join('\n'));
  writeExecutable(path.join(binDir, 'pod'), ['#!/usr/bin/env bash', 'exit 0', ''].join('\n'));
  // Repository setup is an OS boundary, not part of the CocoaPods locale contract.
  writeExecutable(path.join(binDir, 'git'), [
    '#!/bin/sh',
    'case "$*" in',
    '  "init -q"|"rev-parse --verify HEAD") exit 0 ;;',
    '  *) echo "unexpected Git invocation: $*" >&2; exit 1 ;;',
    'esac',
    '',
  ].join('\n'));

  const outJson = path.join(dir, 'out.json');
  const artifactOut = path.join(dir, 'app.ipa');

  // Fingerprinting runs through the installed package manager, separately from EAS.
  writeExecutable(path.join(binDir, 'pnpm'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'if [ "$*" != "exec fingerprint fingerprint:generate --platform ios" ]; then exit 1; fi',
    'printf \'{"hash":"fp-ios-locale-test","sources":[],"fileHookTransformConfig":{}}\\n\'',
    '',
  ].join('\n'));

  writeExecutable(
    path.join(binDir, 'npx'),
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'echo "LANG=$LANG"',
      'echo "LC_ALL=$LC_ALL"',
      'if [ "${LANG:-}" != "en_US.UTF-8" ]; then echo "BAD_LANG" >&2; exit 1; fi',
      'if [ "${LC_ALL:-}" != "en_US.UTF-8" ]; then echo "BAD_LC_ALL" >&2; exit 1; fi',
      // Simulate `eas build --local --output <path>` by creating the output file.
      'out=""',
      'for ((i=1;i<=$#;i++)); do',
      '  if [ "${!i}" = "--output" ]; then',
      '    j=$((i+1))',
      '    out="${!j}"',
      '  fi',
      'done',
      'if [ -z "${out}" ]; then echo "missing --output" >&2; exit 1; fi',
      'mkdir -p "$(dirname "${out}")"',
      'head -c 1000001 /dev/zero > "${out}"',
      'exit 0',
      '',
    ].join('\n'),
  );

  const env = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    EXPO_TOKEN: 'test-token',
    HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: '',
  };

  const stdout = execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'scripts', 'pipeline', 'expo', 'native-build.mjs'),
      '--platform',
      'ios',
      '--profile',
      'production',
      '--out',
      outJson,
      '--build-mode',
      'local',
      '--artifact-out',
      artifactOut,
    ],
    { cwd: repoRoot, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: PIPELINE_TEST_TIMEOUT_MS },
  );

  assert.match(stdout, /LANG=en_US\.UTF-8/);
  assert.match(stdout, /LC_ALL=en_US\.UTF-8/);
  assert.ok(fs.existsSync(artifactOut), 'expected local build artifact to be created');
});
