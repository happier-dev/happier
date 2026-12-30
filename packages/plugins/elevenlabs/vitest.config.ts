import { resolveVitestWorkers } from '../../../scripts/testing/vitestWorkers';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

import { createWorkspacePackageSourcesPlugin, readHostWorkspacePackageSpecs } from '../../../scripts/testing/vitestWorkspacePackageResolution';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const packageRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: packageRoot,
  resolve: {
    alias: {
      '@': resolve(repoRoot, 'apps/ui/sources'),
      'react-native-mmkv': resolve(repoRoot, 'apps/ui/sources/dev/reactNativeMmkvStub.ts'),
    },
  },
  plugins: [createWorkspacePackageSourcesPlugin(
    readHostWorkspacePackageSpecs(
      repoRoot, packageRoot,
      readHostWorkspacePackageSpecs(repoRoot, resolve(repoRoot, 'apps/ui')),
    ),
    'happier-elevenlabs-workspace-package-sources',
  )],
  test: {
    ...resolveVitestWorkers(),
    environment: 'node',
    include: ['src/**/*.{spec,test}.{ts,tsx}'],
    env: { HAPPIER_FEATURE_POLICY_ENV: '' },
    server: {
      // Keep the installed SDK real while allowing its external LiveKit room
      // transport to be replaced by the composed connection keeper.
      deps: { inline: [/^@happier-dev\/(?:plugin-sdk|protocol)(?:\/|$)/, /@elevenlabs\/client(?:\/|$)/] },
    },
  },
});
