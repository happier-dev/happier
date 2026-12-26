import { relative } from 'node:path'

import type { TestProject } from 'vitest/node'

import { setup, type CliTestBuildMode } from './test-setup'

/**
 * Integration tests run from source. These few also read built files of the packages named here.
 */
export const BUILT_FILES_READ_BY: Readonly<Record<string, readonly string[]>> = {
  'src/cli/commands/plugins.runtimeCatalog.integration.test.ts': ['@happier-dev/plugin-sdk', '@happier-dev/triage-protocol', '@happier-dev/triage-sources'],
  'src/daemon/agentRuntime/runnerManagedProviderPublicHandoff.composed.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/mcp/startHappyServer.agentComposition.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/bundleDaemonRuntime.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/sourceModule.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/toolchain.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/packaging/pack.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/scaffold/scaffold.integration.test.ts': ['@happier-dev/plugin-sdk', '@happier-dev/plugin-ui'],
  'src/utils/externalSessionsRuntimeImport.integration.test.ts': ['@happier-dev/protocol'],
  'src/utils/protocolBugReportsRuntimeImport.integration.test.ts': ['@happier-dev/protocol'],
}

export function resolveIntegrationBuild(files: readonly string[]): CliTestBuildMode {
  if (files.includes('scripts/buildOutputs.spawnHooks.integration.test.ts')) return 'full'
  return [...new Set(files.flatMap(file => BUILT_FILES_READ_BY[file] ?? []))]
}

export default async function globalSetup(project: TestProject) {
  const files = project.vitest.state.getPaths().map(file => relative(project.config.root, file).replaceAll('\\', '/'))
  await setup({ buildMode: resolveIntegrationBuild(files) })
}
