import { relative } from 'node:path'

import type { TestProject } from 'vitest/node'

import { setup, type CliTestBuildMode } from './test-setup'

/**
 * Source tests that also read built files of the packages named here.
 */
export const BUILT_FILES_READ_BY: Readonly<Record<string, readonly string[]>> = {
  'scripts/__tests__/artifactPublicationChain.test.ts': ['@happier-dev/cli-common'],
  'scripts/__tests__/bundleWorkspaceDeps.test.ts': ['@happier-dev/cli-common'],
  'scripts/__tests__/runPkgrollBuild.test.ts': ['@happier-dev/cli-common', '@happier-dev/sdk'],
  'scripts/build.test.ts': ['@happier-dev/agents'],
  'src/cli/commands/plugins.runtimeCatalog.integration.test.ts': ['@happier-dev/plugin-sdk', '@happier-dev/triage-protocol', '@happier-dev/triage-sources'],
  'src/daemon/agentRuntime/runnerManagedProviderPublicHandoff.composed.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/deployments/deploymentReviewParity.composed.integration.spec.ts': ['@happier-dev/plugins-deploy-railway', '@happier-dev/plugins-machine-railway'],
  'src/mcp/startHappyServer.agentComposition.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/bundleDaemonRuntime.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/sourceModule.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/toolchain.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/packaging/pack.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/scaffold/scaffold.integration.test.ts': ['@happier-dev/plugin-sdk', '@happier-dev/plugin-ui'],
  'src/providers/settings/catalogStore.test.ts': [
    '@happier-dev/plugins-deepseek', '@happier-dev/plugins-ollama', '@happier-dev/plugins-openrouter', '@happier-dev/plugins-zai',
  ],
  'src/utils/externalSessionsRuntimeImport.integration.test.ts': ['@happier-dev/protocol'],
  'src/utils/protocolBugReportsRuntimeImport.integration.test.ts': ['@happier-dev/protocol'],
}

/** These start the packaged command line, or are run only where it is built. */
export const PACKAGED_CLI_READ_BY: ReadonlySet<string> = new Set([
  'scripts/buildOutputs.spawnHooks.integration.test.ts',
  'src/cli/commands/plugins.sessionAgentCanary.real.integration.test.ts',
  'src/cli/runtime/update/runtimeReexec.wiring.slow.test.ts',
  'src/daemon/daemon.integration.test.ts',
  'src/daemon/daemon.spawnStop.stress.slow.test.ts',
  'src/daemon/peer/iroh/workspaceMachineCarrierLane08.real.integration.test.ts',
  'src/daemon/peer/iroh/workspaceMachineCarrierMutagen.real.integration.test.ts',
  'src/daemon/startup/createDaemonWorkspaceSyncRuntime.real.integration.test.ts',
  'src/deployments/targets/ownServer/privateServiceReferenceRecovery.real.integration.test.ts',
  'src/workspaces/sync/transport/workspaceSyncBroker.go.real.integration.test.ts',
])

export function resolveIntegrationBuild(files: readonly string[]): CliTestBuildMode {
  if (files.some(file => PACKAGED_CLI_READ_BY.has(file))) return 'full'
  return [...new Set(files.flatMap(file => BUILT_FILES_READ_BY[file] ?? []))]
}

export function resolveProjectBuild(project: TestProject): CliTestBuildMode {
  return resolveIntegrationBuild(project.vitest.state.getPaths().map(file => relative(project.config.root, file).replaceAll('\\', '/')))
}

export default async function globalSetup(project: TestProject) {
  await setup({ buildMode: resolveProjectBuild(project) })
}
