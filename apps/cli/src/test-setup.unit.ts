import type { TestProject } from 'vitest/node'

import { setup } from './test-setup'
import { resolveProjectBuild } from './test-setup.integration'

export default async function globalSetup(project: TestProject) {
  const buildMode = resolveProjectBuild(project)
  await setup({ buildMode: buildMode.length ? buildMode : 'none' })
}
