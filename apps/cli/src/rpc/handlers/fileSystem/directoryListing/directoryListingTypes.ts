import type { FilesystemDirectoryContinuation } from '@happier-dev/protocol/actions/filesystemActionFamily'

export type DirectoryListingEntryType = FilesystemDirectoryContinuation['type']

export type DirectoryListingEntry = Readonly<{
  name: string
  absolutePath: string
  type: DirectoryListingEntryType
  size?: number
  modified?: number
  gitIgnored?: boolean
}>

export type DirectoryListingResult = Readonly<{
  entries: DirectoryListingEntry[]
  truncated: boolean
  nextContinuation?: FilesystemDirectoryContinuation
  gitIgnoreAvailable?: boolean
}>
