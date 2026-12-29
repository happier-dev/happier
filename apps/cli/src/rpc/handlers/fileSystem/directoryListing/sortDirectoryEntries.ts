import type { DirectoryListingEntry } from './directoryListingTypes'

const compareNames = new Intl.Collator(undefined, { sensitivity: 'base' }).compare

export function compareDirectoryEntries(
  left: Pick<DirectoryListingEntry, 'type' | 'name'>,
  right: Pick<DirectoryListingEntry, 'type' | 'name'>,
): number {
  const folderFirst = Number(right.type === 'directory') - Number(left.type === 'directory')
  if (folderFirst) return folderFirst
  const byName = compareNames(left.name.normalize('NFKC'), right.name.normalize('NFKC'))
  // ICU may collate distinct filenames equally. Raw names give the cursor a strict position.
  return byName || (left.name < right.name ? -1 : Number(left.name > right.name))
}

export function sortDirectoryEntries<T extends Pick<DirectoryListingEntry, 'type' | 'name'>>(entries: readonly T[]): T[] {
  return [...entries].sort(compareDirectoryEntries)
}
