#!/usr/bin/env node
// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { compareMobileNativeRuntime, generateProjectFingerprintHash } from './project-fingerprint.mjs';

const { values } = parseArgs({ options: { 'base-dir': { type: 'string' }, 'head-dir': { type: 'string', default: '.' } } });
if (!values['base-dir']) throw new Error('--base-dir is required');
const baseDir = path.resolve(values['base-dir']);
const headDir = path.resolve(values['head-dir']);
const runtimeAt = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'apps/ui/package.json'), 'utf8')).happierExpoRuntimeVersion;
const results = [];
for (const platform of ['android', 'ios']) {
  const fingerprintAt = (dir) => generateProjectFingerprintHash({
    uiDir: path.join(dir, 'apps/ui'), platform, profile: 'production', purpose: 'native-comparison',
    env: { ...process.env, APP_ENV: 'production', NODE_ENV: 'production', EXPO_TOKEN: '' },
    capture: (command, args, extra) => execFileSync(command, args, { ...extra, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  });
  const baseFingerprint = await fingerprintAt(baseDir);
  const currentFingerprint = await fingerprintAt(headDir);
  const result = compareMobileNativeRuntime({ baseFingerprint, currentFingerprint, baseRuntimeVersion: runtimeAt(baseDir), currentRuntimeVersion: runtimeAt(headDir) });
  results.push({ platform, ...result });
}
console.log(JSON.stringify({ platforms: results, storeBuildRequired: results.some((result) => result.storeBuildRequired) }));
