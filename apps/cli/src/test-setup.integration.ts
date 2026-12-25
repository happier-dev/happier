import { relative } from 'node:path'

import type { TestProject } from 'vitest/node'

import { setup, type CliTestBuildMode } from './test-setup'

/**
 * Integration tests run from source. These few also read built files: of the packages named here,
 * or of the CLI itself (`cli`).
 */
export const BUILT_FILES_READ_BY: Readonly<Record<string, readonly string[] | 'cli'>> = {
  'scripts/build-owned/generateBundledPluginEntries.integration.test.ts': ['@happier-dev/agents'],
  'src/cli/commands/plugins.runtimeCatalog.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/daemon/hsetup.sshTrust.real.integration.test.ts': 'cli',
  'src/mcp/startHappyServer.agentComposition.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/bundleDaemonRuntime.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/sourceModule.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/authoring/toolchain.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/packaging/pack.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/plugins/scaffold/scaffold.integration.test.ts': ['@happier-dev/plugin-sdk'],
  'src/utils/externalSessionsRuntimeImport.integration.test.ts': ['@happier-dev/protocol'],
  'src/utils/protocolBugReportsRuntimeImport.integration.test.ts': ['@happier-dev/protocol'],
}

export function resolveIntegrationBuild(files: readonly string[]): CliTestBuildMode {
  const needs = files.map(file => BUILT_FILES_READ_BY[file] ?? [])
  return needs.includes('cli') ? 'full' : [...new Set(needs.flat())]
}

export default async function globalSetup(project: TestProject) {
  const files = project.vitest.state.getPaths().map(file => relative(project.config.root, file).replaceAll('\\', '/'))
  await setup({ buildMode: resolveIntegrationBuild(files) })
}
