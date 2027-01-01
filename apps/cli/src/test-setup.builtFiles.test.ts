import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { BUILT_FILES_READ_BY, resolveIntegrationBuild } from './test-setup.integration'

describe('what an integration run builds first', () => {
  it('builds nothing for tests that read no built files', () => {
    expect(resolveIntegrationBuild(['src/rpc/handlers/capabilities.integration.test.ts'])).toEqual([])
  })

  it('builds the packages its tests name, each once', () => {
    expect(resolveIntegrationBuild([
      'src/utils/externalSessionsRuntimeImport.integration.test.ts',
      'src/utils/protocolBugReportsRuntimeImport.integration.test.ts',
      'src/rpc/handlers/capabilities.integration.test.ts',
    ])).toEqual(['@happier-dev/protocol'])
  })

  it('prepares the bundled CLI before tests that inspect its build output', () => {
    expect(resolveIntegrationBuild(['scripts/buildOutputs.spawnHooks.integration.test.ts'])).toBe('full')
  })

  it('builds nothing for slow tests, which start the command line from source', () => {
    expect(resolveIntegrationBuild(['src/mcp/servers/probeMcpStdioServerTools.slow.test.ts', 'src/cli/runtime/update/runtimeReexec.wiring.slow.test.ts'])).toEqual([])
  })

  it('names only tests that exist', () => {
    expect(Object.keys(BUILT_FILES_READ_BY).filter(file => !existsSync(resolve(file)))).toEqual([])
  })
})
