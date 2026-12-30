import { compareFilesystemDirectoryPositions } from '@happier-dev/protocol/actions/filesystemActionFamily'

import type { DirectoryListingEntry } from './directoryListingTypes'

export { compareFilesystemDirectoryPositions as compareDirectoryEntries }

export function sortDirectoryEntries<T extends Pick<DirectoryListingEntry, 'type' | 'name'>>(entries: readonly T[]): T[] {
  return [...entries].sort(compareFilesystemDirectoryPositions)
}
