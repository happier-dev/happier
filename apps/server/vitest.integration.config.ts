import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import { serverWorkspacePackageSourcesPlugin } from './vitestWorkspacePackageResolution';
import { workspacePackageSourcesPlugin as cliWorkspacePackageSourcesPlugin } from '../cli/scripts/vitestWorkspacePackageResolution';
import { createTestHomeEnvironment } from '../../scripts/testing/testHomeEnvironment.mjs';
import { generatedFilesPlugin } from '../../scripts/testing/vitestGeneratedFiles';

const __dirname = dirname(fileURLToPath(import.meta.url));
const homeIrohRealIntegrationTest = 'sources/app/iroh/homeIrohEndpoint.composed.real.integration.test.ts';
const dbProvider = (process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? 'sqlite').toLowerCase();

export default defineConfig({
  server: { fs: { allow: [resolve(__dirname, '../..')] } },
  test: {
    globals: true,
    environment: 'node',
    // Composed specs run CLI modules that load packages through Node's own resolver. Resolve those
    // from source there too, as the CLI tests do, because test workers have no built packages.
    execArgv: ['--conditions=happier-source', '--import',
      pathToFileURL(resolve(__dirname, '../../packages/cli-common/registerSourceRuntime.mjs')).href],
    setupFiles: [resolve(__dirname, '../../scripts/testing/vitestHomeSetup.mjs'), './sources/configureZodLocale.ts', './sources/testkit/reportUnexpectedErrors.ts'],
    globalSetup: ['./scripts/prepareIntegrationRedis.ts'],
    sequence: { setupFiles: 'list' },
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    include: [
      'sources/**/*.integration.spec.ts',
      'sources/**/*.integration.test.ts',
      'sources/**/*.real.integration.test.ts',
      'scripts/**/*.integration.spec.ts',
      'scripts/**/*.integration.test.ts',
      'scripts/**/*.real.integration.test.ts',
      // Share these contracts with the PostgreSQL and MySQL database lane.
      ...(dbProvider === 'sqlite' ? ['sources/app/economics/operatorEconomics.dbcontract.spec.ts',
        'sources/app/discussions/commentKeysAtConversion.dbcontract.spec.ts'] : []),
    ],
    exclude: [
            'sources/app/api/routes/share/publicShareGuestReactions.sqlite.composed.integration.spec.ts',
      'sources/app/reviews/comments/scopeAttribution.sqlite.composed.integration.spec.ts',
      'sources/app/api/routes/actions/sessionOrganizationAppearance.sqlite.composed.integration.spec.ts',
      'sources/app/api/routes/actions/guestNotificationChannels.sqlite.composed.integration.spec.ts',
      ...resolveVitestFeatureTestExcludeGlobs(),
      // The public integration lane runs this with the UI's native/Expo boundary harness.
      'sources/app/api/routes/account/accountEncryptionAbsentSettings.sqlite.composed.integration.spec.ts',
      'sources/app/api/routes/auth/accountSecurity.clientProof.composed.integration.spec.ts',
      'sources/app/kv/accountKvAppHeldIdentity.sqlite.composed.integration.spec.ts',
      'sources/app/session/organization/sessionOrganizationReseal.sqlite.composed.integration.spec.ts',
      'sources/app/session/sessionOwnerOpenAttestationTuple.sqlite.composed.integration.spec.ts',
      'sources/app/artifacts/artifactInventoryPublications.composed.integration.spec.ts',
      'sources/app/api/routes/connect/qualifiedConnectedAccounts/usagePageProjection.composed.integration.spec.ts',
      'sources/app/session/sessionSharedActionConfirmation.sqlite.composed.integration.spec.ts',
      'sources/app/api/routes/session/sessionReadBatch.sqlite.composed.integration.spec.ts',
      'sources/app/api/routes/session/sessionManagerDrop.sqlite.composed.integration.spec.ts',
      'sources/app/automations/automationCrudService.composed.integration.spec.ts',
      'sources/app/automations/savedHealthMemberView.sqlite.composed.integration.spec.ts',
      'sources/app/api/routes/machines/machinesRoutes.requesterCustody.sqlite.composed.integration.spec.ts',
      'sources/app/workflows/workflowRunAttention.composed.integration.spec.ts',
      'sources/app/discussions/discussionExternalComposer.sqlite.composed.integration.spec.ts',
      'sources/app/iroh/startupDiscovery.ui.integration.spec.ts',
      'sources/app/api/routes/discussions/discussionAttachmentTransport.sqlite.composed.integration.spec.ts',
      ...(process.env.HAPPIER_IROH_REQUIRE_NODE_ADDON === '1' ? [] : [homeIrohRealIntegrationTest]),
    ],
    isolate: true,
    env: {
      ...createTestHomeEnvironment().env,
      HAPPIER_FEATURE_POLICY_ENV: '',
      S3_HOST: 'localhost',
      S3_PORT: '9000',
      S3_USE_SSL: 'false',
      S3_ACCESS_KEY: 'test',
      S3_SECRET_KEY: 'test',
      S3_BUCKET: 'test'
    }
  },
  // The Data direct-client integration test imports the UI-owned adapter through
  // its real source boundary. `vite-tsconfig-paths` selects the nearest project
  // for each importer, so server, UI, and CLI `@/` aliases remain separate owners.
  plugins: [
    generatedFilesPlugin,
    serverWorkspacePackageSourcesPlugin,
    // Composed Action/approval specs consume the CLI's production wiring; use
    // its manifest-derived source closure instead of externalizing stale dist.
    cliWorkspacePackageSourcesPlugin,
    tsconfigPaths({
      projects: [
        // Test import resolution includes composed specs; production compilation
        // keeps its own expensive-fixture exclusion in the base project.
        resolve(__dirname, './tsconfig.vitest.json'),
        resolve(__dirname, '../ui/tsconfig.json'),
        resolve(__dirname, '../cli/tsconfig.vitest.json'),
      ],
    }),
  ]
});
