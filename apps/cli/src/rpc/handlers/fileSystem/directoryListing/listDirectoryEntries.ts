import { join } from 'node:path'

import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency'
import type { ScmBackendRegistry } from '@/scm/registry'

import type { DirectoryListingEntry, DirectoryListingEntryType, DirectoryListingResult } from './directoryListingTypes'
import type { FilesystemDirectoryContinuation } from '@happier-dev/protocol/actions/filesystemActionFamily'

import { compareDirectoryEntries, sortDirectoryEntries } from './sortDirectoryEntries'
import { currentWorkspaceSource, workspacePathApi, type WorkspaceDirent } from '@/workspaces/source/workspaceSource'

type ListDirectoryEntriesInput = Readonly<{
  directoryPath: string
  includeFiles: boolean
  maxEntries: number | null
  statConcurrency: number
  continuation?: FilesystemDirectoryContinuation | null
  includeGitIgnore?: boolean
  scmRegistry?: ScmBackendRegistry
}>

function resolveEntryType(entry: Pick<WorkspaceDirent, 'isDirectory' | 'isFile'>): DirectoryListingEntryType {
  if (entry.isDirectory()) return 'directory'
  if (entry.isFile()) return 'file'
  return 'other'
}

async function resolveGitIgnoredNames(input: Readonly<{
  directoryPath: string
  entries: readonly Readonly<{ name: string; type: DirectoryListingEntryType }>[]
  scmRegistry?: ScmBackendRegistry
}>): Promise<ReadonlySet<string> | null> {
  try {
    const classifyWith = async (registry: ScmBackendRegistry): Promise<ReadonlySet<string> | null> => {
      const selected = await registry.selectBackend({ cwd: input.directoryPath, workingDirectory: input.directoryPath })
      const classify = selected?.backend.workspaceIntegration?.classifyDirectoryIgnores
      return classify ? await classify({ cwd: input.directoryPath, entries: input.entries }) : null
    }
    if (input.scmRegistry) {
      return await classifyWith(input.scmRegistry)
    }
    const { runWithScmBackendRegistryLease } = await import('@/scm/scmBackendCatalog')
    return await runWithScmBackendRegistryLease(undefined, classifyWith)
  } catch {
    // Availability is observable in the response; callers retain the complete raw listing.
    return null
  }
}

export async function listDirectoryEntries(input: ListDirectoryEntriesInput): Promise<DirectoryListingResult> {
  const source = currentWorkspaceSource()
  const joinEntry = source.kind === 'target' ? workspacePathApi(input.directoryPath).join : join
  const dirents = await source.readdir(input.directoryPath)

  const continuation = input.continuation
  const listedEntries = dirents
    .map((dirent) => {
      const type = resolveEntryType(dirent)
      return {
        name: dirent.name,
        absolutePath: joinEntry(input.directoryPath, dirent.name),
        type,
        stats: dirent.stats,
      }
    })
    .filter((entry) => {
      return (input.includeFiles || entry.type === 'directory')
        && (!continuation || compareDirectoryEntries(entry, continuation) > 0)
    })

  const sortedEntries = sortDirectoryEntries(listedEntries)
  const normalizedMaxEntries =
    typeof input.maxEntries === 'number' && Number.isFinite(input.maxEntries) && input.maxEntries > 0
      ? Math.floor(input.maxEntries)
      : null
  const truncated = normalizedMaxEntries != null && sortedEntries.length > normalizedMaxEntries
  const visibleEntries = truncated ? sortedEntries.slice(0, normalizedMaxEntries) : sortedEntries

  const boundary = truncated && continuation !== undefined ? visibleEntries.at(-1) : undefined
  const page = { truncated, ...(boundary ? { nextContinuation: { type: boundary.type, name: boundary.name } } : {}) }

  const statPromise = mapWithConcurrency(visibleEntries, input.statConcurrency, async ({ stats: listedStats, ...entry }) => {
    if (listedStats === null) return entry
    try {
      const stats = listedStats ?? await source.stat(entry.absolutePath)
      return {
        ...entry,
        size: stats.size,
        modified: stats.mtime.getTime(),
      } satisfies DirectoryListingEntry
    } catch {
      return entry
    }
  })

  if (input.includeGitIgnore === true) {
    const [entries, ignored] = await Promise.all([
      statPromise,
      resolveGitIgnoredNames({
        directoryPath: input.directoryPath,
        entries: visibleEntries,
        scmRegistry: input.scmRegistry,
      }),
    ])
    if (ignored !== null) {
      return {
        entries: entries.map((entry) => ({ ...entry, gitIgnored: ignored.has(entry.name) })),
        ...page,
        gitIgnoreAvailable: true,
      }
    }
    return { entries, ...page, gitIgnoreAvailable: false }
  }

  const entries = await statPromise
  return { entries, ...page }
}
