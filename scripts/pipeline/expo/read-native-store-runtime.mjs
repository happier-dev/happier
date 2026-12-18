// @ts-check
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const sourceManifest = path.join(process.cwd(), 'package.json');
const requireFromSource = createRequire(sourceManifest);
const { happierExpoRuntimeVersion: manifestRuntimeVersion } = requireFromSource(sourceManifest);
const variantPath = path.join(process.cwd(), 'appVariantConfig.cjs');
const { resolveFixedExpoRuntime } = existsSync(variantPath) ? requireFromSource(variantPath) : {};
if (typeof resolveFixedExpoRuntime !== 'function') {
  if (!process.argv.includes('--historical')) throw new Error('Candidate App is missing the fixed runtime resolver.');
  // Earlier store binaries use the manifest runtime without a signing suffix.
  process.stdout.write(manifestRuntimeVersion);
} else {
  const { resolveExpoUpdatesProject } = requireFromSource('./appProjectConfig.cjs');
  const result = resolveFixedExpoRuntime({
    manifestRuntimeVersion,
    appEnvironment: 'production',
    ...resolveExpoUpdatesProject({}),
  });
  process.stdout.write(result.runtimeVersion);
}
