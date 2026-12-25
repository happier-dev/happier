export const BUNDLED_MANIFEST_GRAPH = Object.freeze({
  id: 'bundled-plugin-manifests',
  entry: 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts',
  cwd: '.',
  preparationComponent: 'apps/cli',
  conditions: ['happier-source'],
  args: ['--root', '.', '--mode', 'check', '--daemon-projections'],
  // The generator reads bundled Plugin sources, the Action catalog and the
  // daemon declaration and help projections it compares against them.
  commitInputs: {
    paths: [
      /^packages\/plugins\//u,
      /^apps\/cli\/(?:package\.json$|assets\/bundled-plugin-manifests\/)/u,
      /^apps\/cli\/scripts\/(?:build-owned\/|pluginHostSharedRuntimePackages\.mjs$)/u,
      /^apps\/cli\/src\/(?:plugins\/|cli\/(?:actions\/|commandDescriptors\.ts$|pluginCommandDeclarations\.ts$))/u,
      /^scripts\/(?:plugins\/publishable\.mjs$|workspaces\/bundledPluginPublicationFailure\.mjs$)/u,
      /^apps\/stack\/scripts\/perf\/(?:entry-graphs|entry-load)\.mjs$/u,
      /^(?:package\.json$|pnpm-(?:lock|workspace)\.yaml$|\.npmrc$|\.github\/feature-policy\/|patches\/)/u,
    ],
    workspaceRoots: /^packages\/(?:plugins\/[^/]+|agents|cli-common|plugin-sdk|protocol)$/u,
  },
});

export const ACTION_TYPE_MAP_GRAPH = Object.freeze({
  id: 'plugin-sdk-action-type-map',
  entry: 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs',
  cwd: 'packages/plugin-sdk',
  args: ['--check'],
});

// What has to load. The two above compare generated files instead; after a landing those are refreshed by
// scripts/landed, so on a landed commit they may well be older than their sources.
// Source imports use the same entry owners as the existing per-package probes.
// UI needs its canonical native-platform boundary harness; SDK needs browser
// bundling/evaluation rather than Node's different export conditions.
export const ENTRY_GRAPHS = Object.freeze([
  { id: 'daemon-entry-preparation', entry: 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts', cwd: 'apps/cli', tsconfig: 'apps/cli/tsconfig.runtime.json' },
  { id: 'daemon', entry: 'apps/cli/src/daemon/startDaemon.ts', cwd: 'apps/cli', tsconfig: 'apps/cli/tsconfig.runtime.json' },
  { id: 'cli', entry: 'apps/cli/src/index.ts', cwd: 'apps/cli', tsconfig: 'apps/cli/tsconfig.runtime.json' },
  { id: 'voice-inference-worker', entry: 'apps/cli/src/daemon/inference/worker/workerEntry.ts', cwd: 'apps/cli', tsconfig: 'apps/cli/tsconfig.runtime.json' },
  { id: 'server', entry: 'apps/server/sources/flavors/light/main.ts', cwd: 'apps/server', tsconfig: 'apps/server/tsconfig.json' },
  { id: 'ui-catalog', entry: 'apps/ui/sources/agents/catalog/catalog.test.ts', cwd: 'apps/ui',
    testFiles: ['sources/agents/catalog/catalog.test.ts', 'sources/voice/registry/providerRegistry.test.ts'] },
  { id: 'source-plugin-ui-producer', entry: 'apps/ui/scripts/prepareSourcePluginUiArtifacts.mjs', cwd: '.', preparationComponent: 'apps/ui',
    conditions: ['happier-source'] },
  { id: 'stack-browser-start', entry: 'apps/stack/scripts/repo_local.mjs', cwd: '.', preparationComponent: 'apps/stack',
    args: ['dev-targets', 'browser', 'start', 'entry-load', '--dry-run'] },
  { id: 'protocol-service-placement-actions', entry: 'packages/protocol/src/actions/specs/projectServicePlacement.ts', cwd: 'packages/protocol' },
  { id: 'protocol-managed-credential-delivery', entry: 'packages/protocol/src/machines/managed/credentialDeliveryV1.ts', cwd: 'packages/protocol' },
  { id: 'protocol-service-placement', entry: 'packages/protocol/src/workspaces/projectServicePlacementV1.ts', cwd: 'packages/protocol' },
  { id: 'protocol-import-cycles', entry: 'apps/cli/scripts/importCycleGuard.mjs', cwd: '.', preparationComponent: 'apps/cli', args: ['--protocol'],
    diagnosticSourceRoot: 'packages/protocol/src' },
  { id: 'sdk-browser', entry: 'packages/sdk/scripts/validateBrowserConsumer.mjs', cwd: 'packages/sdk' },
]);
