#!/usr/bin/env node

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import { createRequire } from 'module';

import { importPreparedRuntimeEntrypoint } from './_importRuntimeEntrypoint.mjs';

function buildRuntimeInvocationEnv() {
  const invokedPath = String(process.argv[1] ?? '').trim();
  const invokerName = invokedPath
    ? invokedPath.split(/[\\/]/).pop()?.replace(/\.m?js$/i, '').replace(/\.exe$/i, '').trim() ?? ''
    : '';

  return {
    ...process.env,
    ...(invokedPath ? { HAPPIER_CLI_INVOKED_PATH: invokedPath } : {}),
    ...(invokerName ? { HAPPIER_CLI_INVOKER_NAME: invokerName } : {}),
  };
}

function hasBuiltDistManifest(projectRoot) {
  return existsSync(join(projectRoot, 'dist', '.build-manifest.json'))
    || existsSync(join(projectRoot, 'package-dist', '.build-manifest.json'));
}

function isModuleResolutionFailure(error) {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return error.code === 'MODULE_NOT_FOUND'
    || error.code === 'ERR_MODULE_NOT_FOUND'
    || error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED';
}

function preflightRequiredDependencies() {
  const cliRequire = createRequire(import.meta.url);
  let protocolEntryPath;
  try {
    protocolEntryPath = cliRequire.resolve('@happier-dev/protocol');
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED')
    ) {
      console.error('Missing bundled package: @happier-dev/protocol');
      console.error('Reinstall @happier-dev/cli to repair your installation.');
      process.exit(1);
    }
    throw error;
  }

  const protocolRequire = createRequire(protocolEntryPath);

  // `tweetnacl` is a direct runtime dependency of the CLI.
  // `base64-js` and `@noble/hashes/*` are runtime dependencies of `@happier-dev/protocol` and may be
  // vendored under the bundled protocol package's node_modules when installed via `npm`.
  const required = [
    { name: 'tweetnacl', resolveWith: cliRequire },
    { name: 'base64-js', resolveWith: protocolRequire },
    { name: '@noble/hashes/hmac.js', resolveWith: protocolRequire },
    { name: '@noble/hashes/sha2.js', resolveWith: protocolRequire },
  ];

  for (const dep of required) {
    try {
      dep.resolveWith.resolve(dep.name);
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'MODULE_NOT_FOUND') {
        console.error(`Missing required dependency: ${dep.name}`);
        console.error('Reinstall @happier-dev/cli to repair your installation.');
        process.exit(1);
      }
      throw error;
    }
  }
}

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const shouldRunEagerPreflight = process.env.HAPPIER_CLI_DIST_INTEGRITY_PROBE === '1'
  || !hasBuiltDistManifest(projectRoot);
if (shouldRunEagerPreflight) {
  preflightRequiredDependencies();
}
Object.assign(process.env, buildRuntimeInvocationEnv());

try {
  await importPreparedRuntimeEntrypoint(projectRoot, 'index.mjs');
} catch (error) {
  if (!shouldRunEagerPreflight && isModuleResolutionFailure(error)) {
    preflightRequiredDependencies();
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
